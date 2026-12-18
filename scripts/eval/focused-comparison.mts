// Offline preparation for a focused matched comparison. This CLI has no
// live mode and always injects a synthetic transport before loading the SDK.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type OpenAI from "openai";
import { investigationOutputText } from "../../lib/openai/investigation-output";
import { EvaluationRequestJournal, evaluationResponseReservation, trackedEvaluationFetch } from "./ambiguous-requests";
import type { GoldenScenario, ScenarioResult, TrajectoryTurn } from "./types";

const [archive, destination, ...rest] = process.argv.slice(2);
if (!archive || !destination || rest.length) {
  throw Error("Usage: node --import tsx scripts/eval/focused-comparison.mts <frozen-phase1-report> <new-dry-report>");
}
const read = <T,>(file: string): T => JSON.parse(readFileSync(file, "utf8"));
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const write = (file: string, value: unknown) => writeFileSync(join(destination, file), json(value), { mode: 0o600 });
const approvalId = "pr17-focused-sol-luna-gi-v1";
const cap = 5_000_000_000;
const legacyHold = 16_179_375;
const judge = "gpt-4.1-mini";
const profiles = {
  "gpt-4.1": { effort: null, providerId: "gpt-4.1-2025-04-14", rates: [2, 0.5, 0, 0, 8] },
  "gpt-6.2-sol": { effort: "medium", providerId: "gpt-6.2-sol", rates: [2, 0.1, 2.5, 5, 10] },
  "gpt-6-luna": { effort: "none", providerId: "gpt-6-luna", rates: [0.1, 0.01, 0.125, 0.25, 0.5] },
  [judge]: { effort: null, providerId: "gpt-4.1-mini-2025-04-14", rates: [0.4, 0.1, 0, 0, 1.6] },
} as const;
type Model = keyof typeof profiles;
type Generator = Exclude<Model, typeof judge>;
const order: Generator[][] = [
  ["gpt-4.1", "gpt-6.2-sol", "gpt-6-luna"],
  ["gpt-6.2-sol", "gpt-6-luna", "gpt-4.1"],
  ["gpt-6-luna", "gpt-4.1", "gpt-6.2-sol"],
];
const candidateCap = 4096;
const judgeCap = 1024;
const judgeLimit = 180;
const maxBody = 65_536;
const maxJudgeBody = 16_384;
const framing = 4096;
const deadline = 60_000;
const judgeSystem = ["question_relevance", "unnecessary_question", "residual_gap_quality", "summary_quality", "grounding"];
const judgeSchema = {
  type: "object", additionalProperties: false,
  properties: { score: { type: "integer" }, necessary: { type: "boolean" }, grounded: { type: "boolean" }, rationale: { type: "string" } },
  required: ["score", "necessary", "grounded", "rationale"],
};
const old = read<{ inputs: { codeSha256: Record<string, string>; requestSchemaSha256: string;
  cases: { id: string; fixture: string; fixtureSha256: string; resume: string; resumeSha256: string; resumeBytes: number; hardUserTurns: number }[] };
  scoring: { qualityGate: unknown } }>(
  join(archive, "approved-manifest.json"),
);
const oldLedger = read<{ pending: number; records: { path: string; fileHash?: string;
  scope: { scenario: string; kind: string; model: string }; receipt?: {
    id: string; usage?: { input_tokens: number; output_tokens: number };
  } }[] }>(join(archive, "ledger.json"));
assert.equal(oldLedger.pending, legacyHold);
const cases = ["GI-01", "GI-02", "GI-06"].map(prefix => {
  const c = old.inputs.cases.find(row => row.id.startsWith(prefix + "-"));
  assert.ok(c);
  assert.equal(sha(readFileSync(c.fixture)), c.fixtureSha256);
  const resume = readFileSync(c.resume);
  assert.equal(sha(resume), c.resumeSha256);
  assert.equal(resume.length, c.resumeBytes);
  const file = oldLedger.records.find(record => record.path === "/v1/files" && record.scope.scenario === c.id && record.fileHash === c.resumeSha256);
  const fileId = file?.receipt?.id;
  assert.ok(typeof fileId === "string" && fileId.startsWith("file-"));
  return { ...c, fileId, scenario: read<GoldenScenario>(c.fixture) };
});
const scenarioMap = new Map(cases.map(c => [c.id, c]));
const schedule = cases.flatMap((c, i) => order[i].map(model => ({ scenario: c.id, model, repeat: 1 })));
const frozenScoring = ["scripts/eval/run.ts", "scripts/eval/rescore.ts", "scripts/eval/metrics/deterministic.ts",
  "scripts/eval/invoke-agent.ts", "scripts/eval/simulated-user.ts", "scripts/eval/judges/index.ts", "scripts/eval/judges/_judge-client.ts"];
for (const file of frozenScoring) assert.equal(sha(readFileSync(file)), old.inputs.codeSha256[file], file);
const pinned = [...frozenScoring, "lib/gap-investigation/agent.ts", "lib/gap-investigation/conclusion-consistency.ts",
  "lib/openai/models.ts", "lib/openai/investigation-output.ts", "lib/ai-usage/provider.ts",
  "scripts/eval/ambiguous-requests.ts", "scripts/eval/focused-comparison.mts", "scripts/eval/focused-comparison-scorecard.mts",
  "scripts/eval/openai-file-cache.ts", "package-lock.json"];
function priorUsage(kind: "trajectory" | "judge", model?: Generator) {
  return oldLedger.records.reduce((sum, record) => {
    const usage = record.receipt?.usage;
    if (scenarioMap.has(record.scope.scenario) && record.scope.kind === kind && usage && (!model || record.scope.model === model)) {
      sum.requests++;
      sum.input += usage.input_tokens;
      sum.output += usage.output_tokens;
    }
    return sum;
  }, { requests: 0, input: 0, output: 0 });
}
const historicalBaseline = priorUsage("trajectory", "gpt-4.1");
const historicalLuna = priorUsage("trajectory", "gpt-6-luna");
const historicalJudge = priorUsage("judge");
const comparableUncachedUsd = (historicalBaseline.input * 2 + historicalBaseline.output * 8
  + historicalLuna.input * 0.1 + historicalLuna.output * 0.5
  + (historicalJudge.input * 0.4 + historicalJudge.output * 1.6) * 1.5) / 1e6;
const planningEstimate = [historicalBaseline.output, historicalBaseline.requests * candidateCap]
  .map(solOutput => Number((comparableUncachedUsd + (historicalBaseline.input * 2 + solOutput * 10) / 1e6).toFixed(6)));
const perModelMax = cases.reduce((sum, c) => sum + c.hardUserTurns + 1, 0);
const allSlotsHold = (Object.keys(profiles) as Model[]).reduce((sum, model) => sum +
  (model === judge ? judgeLimit * evaluationResponseReservation(model, maxJudgeBody + framing, judgeCap) :
    cases.reduce((arm, c) => arm + (c.hardUserTurns + 1) * evaluationResponseReservation(model, maxBody + c.resumeBytes + framing, candidateCap), 0)),
legacyHold);
const manifest = {
  state: "awaiting_explicit_paid_approval", approvedRequestCount: 0, approvalId,
  scope: "Focused Gap Investigation screening, not the 15-trajectory-per-model release gate",
  models: order[0].map(id => ({ id, effort: profiles[id].effort, providerId: profiles[id].providerId, standardUsdPerMillion: profiles[id].rates })),
  ratesOrder: ["input", "cached_input", "cache_write_30m", "cache_write_12h", "output"],
  judge: { id: judge, providerId: profiles[judge].providerId, unchangedPrompts: true, identicalRequestReuse: true },
  cases: cases.map(c => ({ id: c.id, fixture: c.fixture, fixtureSha256: c.fixtureSha256,
    resume: c.resume, resumeSha256: c.resumeSha256, resumeBytes: c.resumeBytes, hardUserTurns: c.hardUserTurns, fileId: c.fileId })),
  schedule, requestSchemaSha256: old.inputs.requestSchemaSha256,
  fullQualityGateUnchanged: old.scoring.qualityGate,
  earlierApprovedManifestSha256: sha(readFileSync(join(archive, "approved-manifest.json"))),
  planningEstimate: { uncachedUsdRange: planningEstimate,
    basis: "Use historical tokens for the two reference arms and 1.5 times prior judge tokens. For Sol, use baseline input and request count with output varying from baseline output to the cap on each request. Planning estimate, not a bound." },
  fingerprints: Object.fromEntries(pinned.map(file => [file, sha(readFileSync(file))])),
  limits: {
    aggregateCeilingNanoUsd: cap, carriedGi03NanoUsd: legacyHold, maxNewExposureNanoUsd: cap - legacyHold,
    theoreticalAllSlotsNanoUsd: allSlotsHold, maxGeneratorsPerModel: perModelMax, maxGeneratorsTotal: perModelMax * 3,
    maxJudges: judgeLimit, maxResponses: perModelMax * 3 + judgeLimit, uploads: 0, metadata: 0, retries: 0,
    generatorMaxOutput: candidateCap, judgeMaxOutput: judgeCap, generatorMaxBodyBytes: maxBody,
    judgeMaxBodyBytes: maxJudgeBody, framingTokens: framing, deadlineMs: deadline,
  },
  admission: "Exact approval fingerprint and stable per-turn attempt IDs; original workspace durable journal. Carry the unreconciled GI-03 hold against the cap. Any newly unresolved attempt blocks dispatch. Reuse hash-matched synthetic attachments only.",
  stop: [
    "Stop before dispatch if permanent or pending exposure plus the next conservative reservation would exceed the cap.",
    "Stop on a fixture, order, count, schema, model, accounting, HTTP, safety, or transport failure. Retain ambiguous holds; do not retry.",
    "Stop on malformed, incomplete, refused, or ambiguous structured responses and record reasoning tokens/incomplete_details.",
    "Record concluded quality failures through the original scorer and separate diagnostic. Do not repair them or reorder the comparison.",
    "Stop if a frozen synthetic attachment is unavailable. Do not upload a replacement.",
  ],
  assessment: "Use the frozen literal scorer, the fixed Mini judge, and two independent blinded humans with reconciled labels before unblinding. Report axes, substantive residual, classification, unsupported claims, structured reliability, latency and receipt cost. Prior rates remain historical and these three trials cannot meet the full release gate.",
};
mkdirSync(destination, { mode: 0o700 });
write("manifest.json", manifest);

type Scope = { scenario: string; model: Generator; repeat: number; kind: "trajectory" | "judge"; run: number };
type Receipt = OpenAI.Responses.Response;
type Call = {
  model: Model; scope: Scope; latencyMs?: number; receipt?: Receipt;
  estimatedUsd?: number; selector?: "accepted" | "rejected"; reused?: boolean; reasoningTokens?: number | null;
};
type FocusedRow = Omit<ScenarioResult, "est_cost_usd" | "actual"> & { conclusionConsistency: string[]; actual: Record<string, unknown> };
const scratch = mkdtempSync(join(tmpdir(), "careermind-focused-dry-"));
const cache = join("scripts/eval", ".openai-file-ids.json");
assert.ok(!existsSync(cache), "Run preparation in an isolated source snapshot without a file cache");
writeFileSync(cache, json(Object.fromEntries(cases.map(c => [c.resumeSha256, {
  file_id: c.fileId, uploaded_at: "1970-01-01T00:00:00Z", source_path: c.resume,
}]))), { flag: "wx", mode: 0o600 });
const records: Call[] = [];
const rows: FocusedRow[] = [];
const attempts: typeof schedule = [];
let scope: Scope;
let generation = 0;
let nextJudges: string[] = [];
let logicalJudges = 0;
let physicalDispatches = 0;
let stopReason: string | null = null;
const reused = new Map<string, Response>();
const journal = new EvaluationRequestJournal(scratch);
const initial = journal.unresolved();
assert.equal(initial.length, 1);
assert.equal(initial[0].holdNanoUsd, legacyHold);
const previous = read<ScenarioResult[]>(join(archive, "rescored-raw.json"));
const dryResponses = new Map(cases.map(c => {
  const baseline = previous.find(r => r.scenario_id === c.id && r.model === "gpt-4.1" && r.overall_pass);
  assert.ok(baseline);
  return [c.id, baseline.trajectory.flatMap(t => t.structured ?? [])];
}));

function judgeOrder(trajectory: TrajectoryTurn[]) {
  const questions = trajectory.filter(turn => turn.role === "assistant" && turn.structured?.action === "ask_question");
  const terminal = trajectory.some(turn => turn.role === "assistant" && turn.structured?.action === "stop_and_conclude");
  const grounding = trajectory.reduce((sum, turn) => sum + (turn.role === "assistant" ? turn.structured?.candidate_evidence.length ?? 0 : 0), 0);
  return [...questions.map(() => judgeSystem[0]), ...questions.filter(turn => turn.index > 0).map(() => judgeSystem[1]),
    ...(terminal ? judgeSystem.slice(2, 4) : []), ...Array<string>(grounding).fill(judgeSystem[4])];
}
function estimate(model: Model, usage: NonNullable<Receipt["usage"]>) {
  const detail = usage.input_tokens_details as (typeof usage.input_tokens_details & {
    cache_write_tokens?: number; cache_write_tokens_details?: { ttl_30m_tokens?: number; ttl_12h_tokens?: number };
  }) | undefined;
  const cached = detail?.cached_tokens ?? 0;
  const write30 = detail?.cache_write_tokens_details?.ttl_30m_tokens ?? 0;
  const write12 = detail?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
  assert.ok([cached, write30, write12].every(n => Number.isSafeInteger(n) && n >= 0));
  assert.equal(detail?.cache_write_tokens ?? 0, write30 + write12);
  assert.ok(cached + write30 + write12 <= usage.input_tokens);
  const [input, cache, w30, w12, output] = profiles[model].rates;
  return (input * (usage.input_tokens - cached - write30 - write12) + cache * cached + w30 * write30
    + w12 * write12 + output * usage.output_tokens) / 1e6;
}

const mockFetch: typeof fetch = async (url, init) => {
  assert.ok(scope && typeof init?.body === "string");
  const body = JSON.parse(init.body);
  const model: Model = scope.kind === "judge" ? judge : scope.model;
  assert.equal(body.model, model);
  const profile = profiles[model];
  assert.deepEqual(body.reasoning, profile.effort === null ? undefined : { effort: profile.effort });
  const provingJudge = model === judge;
  const format = body.text?.format;
  assert.equal(format?.type, "json_schema");
  assert.equal(format.strict, true);
  const caseFixture = scenarioMap.get(scope.scenario)!;
  assert.ok(Array.isArray(body.input) && body.input.length === 2);
  assert.deepEqual(body.input.map((message: { role: string }) => message.role), ["system", "user"]);
  const parts = body.input.flatMap((message: { content: { type: string; text?: string; file_id?: string }[] }) => message.content);
  assert.ok(parts.every((part: { type: string; text?: string; file_id?: string }) => part.type === "input_text" ?
    typeof part.text === "string" && Object.keys(part).length === 2 : !provingJudge && part.type === "input_file" && Object.keys(part).length === 2));
  const fileIds = parts.filter((p: { type: string }) => p.type === "input_file").map((p: { file_id?: string }) => p.file_id);
  assert.deepEqual(fileIds, provingJudge ? [] : [caseFixture.fileId]);
  const maxOutput = provingJudge ? judgeCap : candidateCap;
  assert.equal(body.max_output_tokens, maxOutput);
  const name = format.name;
  const index = provingJudge ? logicalJudges++ : generation++;
  if (provingJudge) {
    assert.equal(nextJudges.shift(), name);
    assert.ok(logicalJudges <= judgeLimit);
    assert.equal(sha(JSON.stringify(format.schema)), sha(JSON.stringify(judgeSchema)));
  } else {
    assert.equal(name, "gap_investigation_agent_turn");
    assert.equal(sha(JSON.stringify(format.schema)), old.inputs.requestSchemaSha256);
    assert.ok(generation <= caseFixture.hardUserTurns + 1);
  }

  const serialized = JSON.stringify({ ...body, service_tier: "default", store: false });
  assert.ok(Buffer.byteLength(serialized) <= (provingJudge ? maxJudgeBody : maxBody));
  const fingerprint = sha(serialized);
  const record: Call = { model, scope: { ...scope } };
  records.push(record);
  const previousJudge = provingJudge ? reused.get(fingerprint) : undefined;
  const began = performance.now();
  try {
    const response = previousJudge?.clone() ?? await trackedEvaluationFetch(journal, {
      model, fingerprint, approvalId, attemptId: `${approvalId}:${scope.scenario}:${scope.model}:${scope.kind}:${index}`,
      deadlineMs: deadline, inputTokenUpperBound: Buffer.byteLength(serialized) + (provingJudge ? 0 : caseFixture.resumeBytes) + framing,
      outputTokenCap: maxOutput, approvedCeilingNanoUsd: cap, preserveLegacyHold: true,
    }, async (_url, options) => {
      assert.ok(new Headers(options?.headers).get("x-client-request-id"));
      physicalDispatches++;
      const binary = ["grounding", "unnecessary_question"].includes(name);
      const output = provingJudge ? { score: binary ? 0 : 5, necessary: true, grounded: true, rationale: "Offline mock" }
        : dryResponses.get(scope.scenario)?.[index];
      assert.ok(output, "Offline provider ran out of frozen turns");
      const final = { type: "message", role: "assistant", status: "completed",
        ...(model === "gpt-4.1" || provingJudge ? {} : { phase: "final_answer" }),
        content: [{ type: "output_text", text: JSON.stringify(output) }] };
      const outputItems = model === "gpt-6.2-sol" ? [{ type: "reasoning", id: "rs_mock", summary: [] }, final]
        : model === "gpt-6-luna" && index === 0
          ? [{ ...final, phase: "commentary", content: [{ type: "output_text", text: "Offline intermediate text" }] }, final]
          : [final];
      return Response.json({ object: "response", id: `resp_offline_${physicalDispatches}`, status: "completed",
        model: profile.providerId, service_tier: "default", output: outputItems,
        usage: { input_tokens: 100, output_tokens: model === "gpt-6.2-sol" ? 150 : 50,
          total_tokens: model === "gpt-6.2-sol" ? 250 : 150,
          output_tokens_details: { reasoning_tokens: model === "gpt-6.2-sol" ? 100 : 0 } } });
    })(url, { ...init, body: serialized });
    record.receipt = await response.clone().json() as Receipt;
    record.reused = Boolean(previousJudge);
    record.estimatedUsd = record.reused ? 0 : estimate(model, record.receipt.usage!);
    record.reasoningTokens = record.receipt.usage?.output_tokens_details?.reasoning_tokens ?? null;
    const selected = investigationOutputText(record.receipt, format.schema);
    record.selector = selected === undefined ? "rejected" : "accepted";
    assert.ok(selected, "Response failed production output selection");
    if (provingJudge) {
      assert.equal(record.receipt.output.filter(item => item.type === "message").length, 1);
      const score = JSON.parse(selected).score;
      assert.ok(["grounding", "unnecessary_question"].includes(name) ? score === 0 : score >= 1 && score <= 5);
      if (!previousJudge) reused.set(fingerprint, response.clone());
    }
    return response;
  } finally {
    record.latencyMs = performance.now() - began;
    checkpoint();
  }
};

function checkpoint() {
  write("ledger.json", { records, pending: journal.unresolved().reduce((sum, entry) => sum + entry.holdNanoUsd, 0),
    stopped: stopReason, evidence: "offline_mock_only" });
}

// The fixed judge runner catches individual call errors and then asks its
// remaining judges. Once any transport check fails, those calls must stay local.
function stopOnTransportFailure(transport: typeof fetch, onStop: (error: unknown) => void): typeof fetch {
  let stopped = false;
  return async (input, init) => {
    if (stopped) throw new Error("Comparison stopped on an earlier transport failure");
    try {
      return await transport(input, init);
    } catch (error) {
      stopped = true;
      onStop(error);
      throw error;
    }
  };
}

let probeDispatches = 0;
const probe = stopOnTransportFailure(async () => {
  probeDispatches++;
  throw Error("Synthetic first judge failure");
}, () => {});
await assert.rejects(probe("https://api.openai.com/v1/responses"), /Synthetic first judge failure/);
await assert.rejects(probe("https://api.openai.com/v1/responses"), /earlier transport failure/);
assert.equal(probeDispatches, 1);

process.env.OPENAI_API_KEY = "offline-only";
process.env.OPENAI_JUDGE_MODEL = judge;
process.env.OPENAI_BASE_URL = "https://api.openai.com/v1";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "offline-only";
// SDK multipart capability probing is unnecessary because the frozen attachments
// are reused and this transport denies uploads.
globalThis.fetch = Object.assign(stopOnTransportFailure(mockFetch, error => {
  stopReason = error instanceof Error ? error.message : "Unknown transport failure";
  checkpoint();
}), { Response });
try {
  const { conclusionConsistencyIssues } = await import("../../lib/gap-investigation/conclusion-consistency");
  const { runScenarioAgent } = await import("./invoke-agent");
  const { runAllJudges } = await import("./judges/index");
  const { scoreScenario, finalConclusion, finalHypothesisStatus } = await import("./metrics/deterministic");
  for (const entry of schedule) {
    attempts.push(entry);
    write("attempts.json", attempts);
    const { scenario } = scenarioMap.get(entry.scenario)!;
    scope = { ...entry, kind: "trajectory", run: 0 };
    generation = 0;
    const start = Date.now();
    const outcome = await runScenarioAgent({ scenario, modelOverride: entry.model,
      reasoningEffort: profiles[entry.model].effort ?? undefined, scenarioHardMax: scenario.expected.hard_max_turns,
      onProgress: progress => write("partial.json", { entry, progress }) });
    const duration_ms = Date.now() - start;
    assert.deepEqual(outcome.harness_errors, []);
    assert.ok(["agent_stop", "gate_coerced"].includes(outcome.stop_reason));
    const deterministic = scoreScenario({ scenario, trajectory: outcome.trajectory, stop_reason: outcome.stop_reason,
      gate_coercion_events: outcome.gate_coercion_events, repetition_events: outcome.repetition_events });
    assert.equal(deterministic.grounding_violations, 0);
    nextJudges = judgeOrder(outcome.trajectory);
    assert.ok(logicalJudges + nextJudges.length <= judgeLimit);
    scope = { ...scope, kind: "judge" };
    const before = records.length;
    const judgment = await runAllJudges({ scenario, trajectory: outcome.trajectory, run_index: 0 });
    assert.deepEqual(judgment.errors, []);
    assert.equal(nextJudges.length, 0);
    // Reconstruct scores from each logical call's receipt to avoid sharing
    // the frozen judge runner's mutable relevance array across trajectories.
    const scores = records.slice(before).slice(0, outcome.trajectory.filter(t => t.structured?.action === "ask_question").length)
      .map(r => {
        const message = r.receipt!.output[0];
        assert.ok(message.type === "message");
        const part = message.content[0];
        assert.ok(part.type === "output_text");
        return JSON.parse(part.text).score as number;
      });
    const last = outcome.trajectory.at(-1)?.structured;
    assert.equal(last?.action, "stop_and_conclude");
    rows.push({
      scenario_id: entry.scenario, title: scenario.title, category: scenario.category, model: entry.model,
      started_at: new Date(start).toISOString(), duration_ms, stop_reason: outcome.stop_reason, turn_count: outcome.turn_count,
      trajectory: outcome.trajectory, deterministic, usage_totals: outcome.usage_totals, harness_errors: [],
      judges: { ...judgment.metrics, question_relevance_scores: scores,
        question_relevance_avg: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null },
      grounding_rejects: judgment.grounding_rejects, run_index: 0, expected: scenario.expected,
      actual: { ...finalConclusion(outcome.trajectory), hypothesis_status: finalHypothesisStatus(outcome.trajectory) },
      overall_pass: false, pass_reasons: [], fail_reasons: ["Pending deterministic scoring"],
      conclusionConsistency: conclusionConsistencyIssues(last),
    });
    write("raw.json", rows);
  }
  assert.equal(rows.length, 9);
  assert.deepEqual(journal.unresolved(), initial, "The actual historical hold must remain untouched");
  assert.ok(records.some(record => record.reused), "Dry run must verify repeat judge requests are served without redispatch");
  write("dry-run.json", { passed: true, evidence: "offline_mock_only", actualProviderRequests: 0,
    logicalCalls: records.length, mockDispatches: physicalDispatches, reusedJudgeCalls: records.filter(r => r.reused).length,
    completedTrajectories: rows.length, carriedGi03NanoUsd: legacyHold, failureStopsLaterJudgeDispatch: true });
  console.log("Nine matched mock trajectories passed. Provider dispatches: 0.");
} catch (error) {
  write("dry-run.json", { passed: false, evidence: "offline_mock_only", completedTrajectories: rows.length });
  throw error;
} finally {
  rmSync(cache);
  rmSync(scratch, { recursive: true, force: true });
}
