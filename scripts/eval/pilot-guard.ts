// Opt-in, evaluation-only transport guard. Estimates are operational controls,
// not a provider billing guarantee. No prompts or scoring are changed.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyzeSchemaOutput, validateSchemaSubset } from "./reconstruct-followup";

export const PILOT_LIMITS = {
  scenarios: 5, runs: 1, agentTurns: 8, agentCalls: 35, judgeCalls: 200,
  agentBytes: 65536, judgeBytes: 16384, agentOutput: 4096, judgeOutput: 1024,
  uploads: 5, margin: 1.5,
};
export const GI01_DIAGNOSTIC_LIMITS = { ...PILOT_LIMITS, scenarios: 1, agentTurns: 7, agentCalls: 7, judgeCalls: 40, uploads: 1 };
export const PAIRED_REPLAY_LIMITS = { ...PILOT_LIMITS, scenarios: 1, agentTurns: 2, agentCalls: 2, judgeCalls: 0, uploads: 1 };
const pilotScenarioIds = new Set([
  "GI-01-strong-hidden-evidence",
  "GI-02-genuine-capability-gap",
  "GI-03-scope-mismatch-platform-api",
  "GI-05-participation-vs-ownership",
  "GI-06-altitude-senior-to-principal",
]);
export function validatePilotSelection(args: { ids: string[]; runs: number; candidate?: string; judge?: string; effort?: string; skipJudges: boolean; diagnostic: boolean }) {
  const validIds = args.diagnostic
    ? args.ids.length === 1 && args.ids[0] === "GI-01-strong-hidden-evidence"
    : new Set(args.ids).size === pilotScenarioIds.size && args.ids.length === pilotScenarioIds.size
      && args.ids.every(id => pilotScenarioIds.has(id));
  const selection = args.diagnostic ? "GI-01 only" : "exactly GI-01, GI-02, GI-03, GI-05 and GI-06";
  if (!validIds || args.runs !== 1 || args.candidate !== "gpt-6-luna" || args.judge !== "gpt-4.1-mini" || args.effort !== "none" || args.skipJudges) {
    throw Error(`Invalid bounded pilot selection: requires ${selection}, one run, Luna/none and GPT-4.1 mini judges`);
  }
}
// Keep stack frames and synthetic output, but omit secrets and machine identity.
export function diagnosticJSON(value: unknown) {
  const secrets = [process.env.OPENAI_API_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY].filter((v): v is string => !!v);
  return JSON.stringify(value, (_key, item) => {
    if (typeof item !== "string") return item;
    let safe = item.replaceAll(process.cwd(), "<workspace>");
    if (process.env.HOME) safe = safe.replaceAll(process.env.HOME, "<home>");
    for (const secret of secrets) safe = safe.replaceAll(secret, "<redacted>");
    return safe.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer <redacted>");
  }, 2);
}
export function inspectOutput(output: unknown) {
  try {
    if (!Array.isArray(output)) return { stage: "sdk_interpretation", error: "output is not an array" };
    const content = output.filter(item => item?.type === "message").flatMap(item => {
      if (!Array.isArray(item.content)) throw Error("message content is not an array");
      return item.content;
    });
    const text = content.filter(item => item.type === "output_text").map(item => item.text).join("");
    const refusal = content.some(item => item.type === "refusal");
    try { const parsed = JSON.parse(text); return { stage: "json_parsed", refusal, textLength: text.length, parsedType: parsed === null ? "null" : typeof parsed, keys: parsed && typeof parsed === "object" ? Object.keys(parsed) : [] }; }
    catch (error) { return { stage: "json_parsing", refusal, textLength: text.length, error: error instanceof Error ? error.message : String(error) }; }
  } catch (error) { return { stage: "sdk_interpretation", error: error instanceof Error ? error.message : String(error) }; }
}
export class PilotGuard {
  stopped: string | null = null;
  failure?: unknown;
  agentCalls = 0; judgeCalls = 0; uploads = 0;
  reservedUsd = 0; estimatedUsd = 0;
  receipts: Array<{ model: string; input: number; output: number; estimatedUsd: number; latencyMs: number; responseId?: string; rawOutput?: unknown; providerStatus?: string; reportedModel?: string; requestId?: string | null; diagnostics?: unknown; rawUsage?: unknown; incompleteDetails?: unknown; rawResponse?: unknown }> = [];
  private scenarioCalls = 0;
  private replayModels = new Set<string>();
  private replayBody?: string;
  private scenarios = new Set<string>();
  private uploadedFileIds = new Set<string>();
  reportPath?: string;
  constructor(readonly resumeBytes: number, readonly threshold = 5, readonly diagnostic = false, readonly paired = false) {
    if (!Number.isFinite(threshold) || threshold <= 0 || threshold > (diagnostic || paired ? 1 : 5)) throw Error(`Pilot threshold must be > 0 and <= $${diagnostic || paired ? 1 : 5}`);
    if (!Number.isSafeInteger(resumeBytes) || resumeBytes < 0 || resumeBytes > 2048) throw Error("Pilot requires synthetic text fixtures <= 2048 bytes");
    if (this.maximumUsd() >= threshold) throw Error(`Worst-case estimate $${this.maximumUsd().toFixed(4)} is not below threshold`);
  }
  get limits() { return this.paired ? PAIRED_REPLAY_LIMITS : this.diagnostic ? GI01_DIAGNOSTIC_LIMITS : PILOT_LIMITS; }
  cost(model: string, input: number, output: number) {
    if (model === "gpt-6-luna") return (input * 0.1 + output * 0.5) / 1e6;
    if (model === "gpt-6-sol" && this.paired) return (input * 2 + output * 10) / 1e6;
    if (model === "gpt-4.1-mini") return (input * 0.4 + output * 1.6) / 1e6;
    throw Error("Unapproved pilot model");
  }
  bound(model: string) {
    const agent = model !== "gpt-4.1-mini";
    // Byte upper bound for text tokens, plus file bytes and framing/schema slack.
    return this.cost(model, (agent ? this.limits.agentBytes : this.limits.judgeBytes) + this.resumeBytes + 4096,
      agent ? this.limits.agentOutput : this.limits.judgeOutput) * this.limits.margin;
  }
  maximumUsd() {
    if (this.paired) return this.bound("gpt-6-luna") + this.bound("gpt-6-sol") + 0.01;
    // Uploads have no generation charge; reserve an extra cent per upload anyway.
    return this.limits.agentCalls * this.bound("gpt-6-luna") + this.limits.judgeCalls * this.bound("gpt-4.1-mini") + this.limits.uploads * 0.01;
  }
  assertHealthy() { if (this.stopped) throw Error(this.stopped); }
  stop(reason: string): never { this.stopped = reason; this.save(); throw Error(reason); }
  beginScenario(id: string) {
    this.assertHealthy();
    if ((this.diagnostic || this.paired) && id !== "GI-01-strong-hidden-evidence") this.stop("Diagnostic permits GI-01 only");
    if (this.scenarios.has(id) || this.scenarios.size >= this.limits.scenarios) this.stop("Pilot scenario/run limit");
    this.scenarios.add(id); this.scenarioCalls = 0;
  }
  save() {
    if (this.reportPath) writeFileSync(this.reportPath, diagnosticJSON({ limits: this.limits, thresholdUsd: this.threshold,
      maximumEstimatedUsd: this.maximumUsd(), reservedUsd: this.reservedUsd, estimatedUsd: this.estimatedUsd, failure: this.failure,
      agentCalls: this.agentCalls, judgeCalls: this.judgeCalls, uploads: this.uploads, stopped: this.stopped, receipts: this.receipts }));
  }
  recordFailure(error: unknown) {
    this.failure = { ...(this.failure && typeof this.failure === "object" ? this.failure : {}), exception: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : { message: String(error) } };
    this.stopped ??= "Unexpected diagnostic runner failure";
    this.save();
  }
  checkScenario(outcome: { harness_errors: string[] }) {
    // Save partial progress even when a transport failure has already tripped
    // the guard. Preserve that original stop reason instead of replacing it.
    if (this.stopped || outcome.harness_errors.length) {
      if (this.reportPath) writeFileSync(join(dirname(this.reportPath), "interrupted-outcome.json"), diagnosticJSON(outcome));
      this.assertHealthy();
      this.stop(`Pilot agent compatibility/harness error: ${outcome.harness_errors.join("\n")}`);
    }
  }
  wrap(fetcher: typeof fetch): typeof fetch {
    const guarded: typeof fetch = async (url, init) => {
      this.assertHealthy();
      const target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
      if (target.origin !== "https://api.openai.com") this.stop("Pilot blocks non-OpenAI network access");
      const method = init?.method ?? "GET";
      if (Number(new Headers(init?.headers).get("x-stainless-retry-count") ?? 0) !== 0) this.stop("Pilot blocks automatic retries");
      let model = "", reservation = 0, outputCap = 0;
      let outputSchema: unknown;
      let uploadingFixture = false;
      if (method === "POST" && target.pathname === "/v1/responses") {
        if (typeof init?.body !== "string") this.stop("Uninspectable evaluation request");
        const body = JSON.parse(init.body);
        model = body.model;
        if (body.text?.format?.type === "json_schema") {
          outputSchema = body.text.format.schema;
          validateSchemaSubset(outputSchema);
        }
        if (!(this.paired ? ["gpt-6-luna", "gpt-6-sol"] : ["gpt-6-luna", "gpt-4.1-mini"]).includes(model)) this.stop("Unapproved pilot model");
        const agent = model !== "gpt-4.1-mini";
        type InputPart = { type?: string; content?: unknown; file_id?: string; file_data?: unknown; file_url?: unknown };
        const input: InputPart[] = Array.isArray(body.input) ? body.input : [];
        const content = input.flatMap((item): InputPart[] =>
          Array.isArray(item?.content) ? item.content : [item],
        );
        const files = content.filter(part => part?.type === "input_file");
        if (files.length > 1 || files.some(part => !agent || !part.file_id || !this.uploadedFileIds.has(part.file_id)
            || part.file_data != null || part.file_url != null)) this.stop("Pilot requires a single guarded fixture reference");
        if (content.some(part => part?.type !== "input_file" && part?.type !== "input_text")) {
          this.stop("Unsupported pilot input content");
        }
        if (agent && body.reasoning?.effort !== "none") this.stop("Pilot requires reasoning none");
        if (body.tools?.length || body.stream || body.background || body.previous_response_id || body.conversation || body.prompt_cache_retention || body.service_tier && body.service_tier !== "default") this.stop("Unsupported pilot request options");
        outputCap = agent ? this.limits.agentOutput : this.limits.judgeOutput;
        body.max_output_tokens = Math.min(body.max_output_tokens ?? outputCap, outputCap);
        body.service_tier = "default";
        if (this.paired) {
          if (body.max_output_tokens !== 4096 || this.replayModels.has(model)) this.stop("Paired replay permits exactly one 4096-token request per model");
          const frozen = JSON.stringify({ ...body, model: undefined });
          if (this.replayBody && this.replayBody !== frozen) this.stop("Paired replay request parameters differ");
          this.replayBody = frozen; this.replayModels.add(model);
        }
        const serialized = JSON.stringify(body);
        if (Buffer.byteLength(serialized) > (agent ? this.limits.agentBytes : this.limits.judgeBytes)) this.stop("Pilot input byte limit");
        if (!this.scenarios.size) this.stop("Pilot scenario not started");
        if (agent) {
          if (++this.agentCalls > this.limits.agentCalls || ++this.scenarioCalls > this.limits.agentTurns) this.stop("Pilot agent turn limit");
        } else if (++this.judgeCalls > this.limits.judgeCalls) this.stop("Pilot judge call limit");
        reservation = this.bound(model);
        init = { ...init, body: serialized };
      } else if (method === "POST" && target.pathname === "/v1/files") {
        const file = init?.body instanceof FormData ? init.body.get("file") : null;
        if (!(file instanceof Blob) || file.size > this.resumeBytes || file.type !== "text/plain" || (init!.body as FormData).get("purpose") !== "user_data" || ++this.uploads > this.limits.uploads) this.stop("Pilot upload limit");
        reservation = 0.01;
        uploadingFixture = true;
      } else if (!(method === "GET" && (this.paired ? /^\/v1\/models\/(gpt-6-luna|gpt-6-sol)$/ : /^\/v1\/models\/(gpt-6-luna|gpt-4\.1-mini)$/).test(target.pathname))) this.stop("Unapproved pilot API endpoint");
      if (this.reservedUsd + reservation > this.threshold) this.stop("Pilot spending threshold");
      // Retain reservations even on ambiguous failures; never refund and retry.
      this.reservedUsd += reservation; this.save();
      const started = performance.now();
      try {
        const response = await fetcher(url, { ...init, redirect: "error" });
        if (!response.ok) {
          let providerError: unknown;
          try { providerError = (await response.clone().json()).error; } catch { providerError = "Non-JSON provider error"; }
          this.failure = { stage: "provider_http", status: response.status, requestId: response.headers.get("x-request-id"), error: providerError };
          this.stop(`Pilot provider HTTP ${response.status} at ${target.pathname}`);
        }
        if (uploadingFixture) {
          const receipt = await response.clone().json();
          if (typeof receipt?.id !== "string" || !receipt.id) this.stop("Invalid pilot fixture upload receipt");
          this.uploadedFileIds.add(receipt.id);
        }
        if (model) {
          const receipt = await response.clone().json();
          const input = receipt.usage?.input_tokens, output = receipt.usage?.output_tokens;
          const metadata = { rawResponse: receipt, responseId: receipt.id, rawOutput: receipt.output, providerStatus: receipt.status,
            reportedModel: receipt.model, requestId: response.headers.get("x-request-id"), rawUsage: receipt.usage,
            incompleteDetails: receipt.incomplete_details, diagnostics: inspectOutput(receipt.output), latencyMs: performance.now() - started };
          const validUsage = Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0;
          if (validUsage) {
            // Incomplete responses are billable too. Account known usage before
            // enforcing the stop; retain both the receipt and its reservation.
            const cost = this.cost(model, input, output);
            this.estimatedUsd += cost;
            this.receipts.push({ model, input, output, estimatedUsd: cost, ...metadata });
            this.save();
            if (cost * this.limits.margin > reservation) {
              this.failure = { stage: "provider_receipt", ...metadata };
              this.stop("Provider usage exceeded conservative reservation");
            }
          }
          if (!(receipt.status === "completed" || this.paired && receipt.status === "incomplete") || !validUsage || output > outputCap) {
            this.failure = { stage: "provider_receipt", ...metadata };
            this.stop("Incomplete or invalid provider receipt");
          }
          if (!this.paired && outputSchema) {
            const structured = analyzeSchemaOutput(receipt.output, outputSchema);
            if (!structured.exactlyOneSchemaObject) {
              this.failure = { stage: "structured_output", ...metadata, structured };
              this.stop("Malformed or schema-invalid structured output");
            }
          }
        }
        return response;
      } catch (error) {
        if (this.stopped) throw error;
        this.stop("Pilot network/provider error; no further requests permitted");
      }
    };
    // SDK multipart detection accepts this constructor instead of fetch(data:,).
    return Object.assign(guarded, { Response });
  }
}
export let activePilot: PilotGuard | undefined;
export function installPilot(guard: PilotGuard) {
  if (activePilot) throw Error("Pilot already installed");
  activePilot = guard; globalThis.fetch = guard.wrap(globalThis.fetch);
}
