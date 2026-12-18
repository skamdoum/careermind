import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";

const PROVIDER_URL = "https://api.openai.com/v1/responses";
const LEGACY_ATTEMPT = "pr17-phase1-quality-gi03-luna-repeat1-followup";
const LEGACY_HASH = "30c07d6d69bbab5bc7e2f83bea1b154f1544b0d53e93aeece33a90841c6e7a61";
const LEGACY_HOLD = 16_179_375;
const settleReceived = Symbol("settleReceived");

type Trace = {
  elapsedMs: number;
  headersElapsedMs?: number;
  abortSource?: "deadline" | "upstream_signal";
  error?: { name: string; message: string; code?: string }[];
  providerRequestId?: string;
  responseId?: string;
  httpStatus?: number;
};

type Settlement = {
  accountedNanoUsd: number;
  kind: "validated_response" | "provider_confirmed_charge" | "provider_confirmed_no_charge";
  evidence: string;
  reviewer?: string;
};

type Entry = {
  attemptId: string;
  approvalId: string;
  model: string;
  fingerprint: string;
  holdNanoUsd: number;
  approvedCeilingNanoUsd?: number;
  deadlineMs: number;
  clientRequestId?: string;
  reservedAt?: string;
  trace?: Trace;
  settlement?: Settlement;
};

type State = { version: 1; attempts: Entry[] };

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isFingerprint = (hash: string) => /^[a-f0-9]{64}$/.test(hash);
const positive = (n: number) => isCount(n) && n > 0;
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export class EvaluationRequestJournal {
  readonly file: string;
  private readonly lock: string;

  // Always address the original workspace, even when running an isolated snapshot
  // or writing a report to a new directory.
  constructor(workspaceRoot: string) {
    if (!isAbsolute(workspaceRoot)) throw new Error("Use the absolute original workspace path");
    const directory = join(workspaceRoot, "scripts/eval/reports/.request-accounting");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = join(directory, "journal.json");
    this.lock = join(directory, "journal.lock");
  }

  private read(): State {
    if (!existsSync(this.file)) return {
      version: 1,
      attempts: [{
        // This incident predates request IDs in the evaluation transport. Keep
        // its original report immutable and carry its hold into new journals.
        attemptId: LEGACY_ATTEMPT, approvalId: "pr17-phase1-quality",
        model: "gpt-6-luna", fingerprint: LEGACY_HASH, holdNanoUsd: LEGACY_HOLD, deadlineMs: 60_000,
      }],
    };
    const state = JSON.parse(readFileSync(this.file, "utf8")) as State;
    if (state.version !== 1 || !Array.isArray(state.attempts)
      || !state.attempts.some(row => row.attemptId === LEGACY_ATTEMPT && row.fingerprint === LEGACY_HASH && row.holdNanoUsd === LEGACY_HOLD)
      || new Set(state.attempts.map(row => row.attemptId)).size !== state.attempts.length
      || state.attempts.some(row => !positive(row.holdNanoUsd)
        || (row.settlement && (!isCount(row.settlement.accountedNanoUsd) || row.settlement.accountedNanoUsd > row.holdNanoUsd)))) {
      throw new Error("Unreliable evaluation journal");
    }
    return state;
  }

  private update<T>(change: (state: State) => T): T {
    // A stale lock must be reviewed rather than deleted automatically. A crash
    // can happen between reserving a request and recording its outcome.
    const lock = openSync(this.lock, "wx", 0o600);
    const temporary = this.file + "." + randomUUID() + ".tmp";
    try {
      const state = this.read();
      const result = change(state);
      const file = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(file, JSON.stringify(state, null, 2) + "\n");
        fsyncSync(file);
      } finally { closeSync(file); }
      renameSync(temporary, this.file);
      const directory = openSync(join(this.file, ".."), "r");
      try { fsyncSync(directory); }
      finally { closeSync(directory); }
      return result;
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
      closeSync(lock);
      unlinkSync(this.lock);
    }
  }

  unresolved(): ReadonlyArray<Readonly<Entry>> {
    return this.read().attempts.filter(entry => !entry.settlement);
  }

  reserve(args: Pick<Entry, "attemptId" | "approvalId" | "model" | "fingerprint" | "holdNanoUsd" | "deadlineMs"> & {
    approvedCeilingNanoUsd: number;
    preserveLegacyHold?: true;
  }): string {
    return this.update(state => {
      if (!args.attemptId || !args.approvalId || !isFingerprint(args.fingerprint)
        || !positive(args.holdNanoUsd) || !positive(args.deadlineMs) || args.deadlineMs > 60_000
        || !positive(args.approvedCeilingNanoUsd)) throw new Error("Invalid approved request reservation");
      const unresolved = state.attempts.filter(entry => !entry.settlement);
      if (unresolved.some(entry => args.preserveLegacyHold !== true || entry.attemptId !== LEGACY_ATTEMPT))
        throw new Error("Unresolved evaluation reservation blocks dispatch");
      if (state.attempts.some(entry => entry.attemptId === args.attemptId)) throw new Error("Evaluation attempt was already dispatched");
      if (args.fingerprint === LEGACY_HASH) throw new Error("The original GI-03 request cannot be redispatched");
      const calls = state.attempts.filter(entry => entry.approvalId === args.approvalId);
      if (calls.some(entry => entry.fingerprint === args.fingerprint))
        throw new Error("Evaluation request body was already dispatched under this approval");
      if (calls.some(entry => entry.approvedCeilingNanoUsd !== args.approvedCeilingNanoUsd))
        throw new Error("Approved budget changed across an existing run");
      const spent = calls.reduce((sum, entry) => sum + entry.settlement!.accountedNanoUsd, 0);
      // Carry the original unresolved GI-03 exposure into the new cap. An
      // opt-in admission neither settles its historical row nor releases it.
      const retained = unresolved.reduce((sum, entry) => sum + entry.holdNanoUsd, 0);
      const used = spent + retained;
      if (!isCount(used) || used > args.approvedCeilingNanoUsd - args.holdNanoUsd)
        throw new Error("Request would exceed the remaining evaluation authorization");
      const clientRequestId = randomUUID();
      state.attempts.push({ ...args, clientRequestId, reservedAt: new Date().toISOString() });
      return clientRequestId;
    });
  }

  note(attemptId: string, trace: Trace) {
    this.update(state => {
      const entry = state.attempts.find(row => row.attemptId === attemptId && !row.settlement);
      if (!entry) throw new Error("Could not find outstanding reservation");
      entry.trace = trace;
    });
  }

  [settleReceived](attemptId: string, trace: Trace, actualNanoUsd: number) {
    if (attemptId === LEGACY_ATTEMPT || !trace.responseId?.startsWith("resp_")) throw new Error("Provider response identifier is missing or requires manual reconciliation");
    this.settle(attemptId, {
      accountedNanoUsd: actualNanoUsd, kind: "validated_response", evidence: trace.responseId,
    }, trace);
  }

  // This is a manual operator action. Evidence must independently establish
  // the disposition of this exact attempt. The code cannot attest to its origin.
  reconcile(attemptId: string, proof: {
    fingerprint: string; clientRequestId?: string; evidence: string; reviewer: string;
    disposition: "provider_confirmed_charge" | "provider_confirmed_no_charge"; actualNanoUsd: number;
  }) {
    if (!proof.evidence.trim() || !proof.reviewer.trim()
      || !["provider_confirmed_charge", "provider_confirmed_no_charge"].includes(proof.disposition)
      || (proof.disposition === "provider_confirmed_no_charge" && proof.actualNanoUsd !== 0))
      throw new Error("Authoritative disposition and reviewer evidence are required");
    return this.settle(attemptId, {
      accountedNanoUsd: proof.actualNanoUsd, kind: proof.disposition, evidence: proof.evidence, reviewer: proof.reviewer,
    }, undefined, proof);
  }

  private settle(attemptId: string, settlement: Settlement, trace?: Trace, proof?: { fingerprint: string; clientRequestId?: string }) {
    return this.update(state => {
      const entry = state.attempts.find(row => row.attemptId === attemptId);
      if (!entry || (proof && (entry.fingerprint !== proof.fingerprint || entry.clientRequestId !== proof.clientRequestId)))
        throw new Error("Evidence does not identify this evaluation attempt");
      if (entry.settlement) {
        const existing = entry.settlement;
        if (existing.kind === settlement.kind && existing.accountedNanoUsd === settlement.accountedNanoUsd
          && existing.evidence === settlement.evidence && existing.reviewer === settlement.reviewer) return false;
        throw new Error("Conflicting evaluation settlement");
      }
      if (!isCount(settlement.accountedNanoUsd) || settlement.accountedNanoUsd > entry.holdNanoUsd)
        throw new Error("Cannot settle usage outside the retained reservation");
      if (state.attempts.some(row => row.attemptId !== attemptId && row.settlement?.evidence === settlement.evidence))
        throw new Error("Provider evidence was already used for another attempt");
      entry.settlement = settlement;
      if (trace) entry.trace = trace;
      return true;
    });
  }
}

type DispatchPlan = Omit<Parameters<EvaluationRequestJournal["reserve"]>[0], "holdNanoUsd"> & {
  inputTokenUpperBound: number;
  outputTokenCap: number;
};

const rate = {
  "gpt-4.1": { input: 2000, output: 8000, ids: ["gpt-4.1-2025-04-14"], effort: undefined },
  "gpt-4.1-mini": { input: 400, output: 1600, ids: ["gpt-4.1-mini-2025-04-14"], effort: undefined },
  "gpt-6-luna": { input: 250, output: 500, ids: ["gpt-6-luna"], effort: "none" },
  // Conservatively reserve all input at the Standard 12-hour cache-write rate.
  "gpt-6.2-sol": { input: 5000, output: 10_000, ids: ["gpt-6.2-sol"], effort: "medium" },
} as const;

export function evaluationResponseReservation(model: keyof typeof rate, input: number, output: number) {
  return Math.ceil((input * rate[model].input + output * rate[model].output) * 1.5);
}

function errorDetails(error: unknown, headers: Headers): NonNullable<Trace["error"]> {
  const authorization = headers.get("authorization");
  const secrets = [authorization, authorization?.replace(/^Bearer\s+/i, ""), process.env.OPENAI_API_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY]
    .filter((value): value is string => Boolean(value));
  const scrub = (value: string) => secrets.reduce((safe, secret) => safe.replaceAll(secret, "<redacted>"), value)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer <redacted>").slice(0, 1024);
  const errors: NonNullable<Trace["error"]> = [];
  let current = error;
  while (current instanceof Error && errors.length < 5) {
    const code = (current as Error & { code?: unknown }).code;
    errors.push({ name: scrub(current.name), message: scrub(current.message), code: typeof code === "string" ? scrub(code) : undefined });
    current = current.cause;
  }
  return errors;
}

export function trackedEvaluationFetch(journal: EvaluationRequestJournal, plan: DispatchPlan, downstream: typeof fetch) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== PROVIDER_URL || init?.method !== "POST" || typeof init.body !== "string")
      throw new Error("Unapproved evaluation transport request");
    if (!Object.hasOwn(rate, plan.model)) throw new Error("Unexpected evaluation model");
    const model = plan.model as keyof typeof rate;
    const effort = rate[model].effort;
    const maxBytes = model === "gpt-4.1-mini" ? 16_384 : 65_536;
    const approvedSmokeArmB = plan.approvalId === "pr17-gi01-luna-reliability-smoke"
      && /^pr17-gi01-luna-reliability-smoke:B:[1-3]$/.test(plan.attemptId)
      && plan.approvedCeilingNanoUsd === 210_000_000 && plan.preserveLegacyHold === true
      && plan.deadlineMs === 60_000 && model === "gpt-6-luna";
    const maxOutput = approvedSmokeArmB ? 8192 : model === "gpt-4.1-mini" ? 1024 : 4096;
    const maxAttachmentBytes = model === "gpt-4.1-mini" ? 0 : 2048;
    const body = JSON.parse(init.body);
    const bodyBytes = Buffer.byteLength(init.body);
    if (createHash("sha256").update(init.body).digest("hex") !== plan.fingerprint
      || body.model !== model || body.max_output_tokens !== plan.outputTokenCap || plan.outputTokenCap !== maxOutput
      || bodyBytes > maxBytes || !positive(plan.inputTokenUpperBound) || plan.inputTokenUpperBound < bodyBytes + 4096
      || plan.inputTokenUpperBound > maxBytes + maxAttachmentBytes + 4096 || body.service_tier !== "default" || body.store !== false
      || body.prompt_cache_retention != null || body.tools?.length || body.background || body.stream
      || body.previous_response_id != null || body.conversation != null
      || (effort ? JSON.stringify(body.reasoning) !== JSON.stringify({ effort }) : body.reasoning != null))
      throw new Error("Evaluation request differs from the approved bounded request");
    const headers = new Headers(init.headers);
    if (Number(headers.get("x-stainless-retry-count") ?? 0) !== 0) throw new Error("Evaluation transport prohibits retries");
    if (init.signal?.aborted) throw init.signal.reason;

    const holdNanoUsd = evaluationResponseReservation(model, plan.inputTokenUpperBound, plan.outputTokenCap);
    const clientRequestId = journal.reserve({ ...plan, holdNanoUsd });
    headers.set("X-Client-Request-Id", clientRequestId);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new DOMException("Evaluation request timed out", "TimeoutError")), plan.deadlineMs);
    const upstreamSignal = init.signal;
    const signal = upstreamSignal ? AbortSignal.any([upstreamSignal, deadline.signal]) : deadline.signal;
    const start = performance.now();
    const trace: Trace = { elapsedMs: 0 };
    try {
      const response = await downstream(input, { ...init, signal, headers, redirect: "error" });
      trace.headersElapsedMs = performance.now() - start;
      trace.elapsedMs = trace.headersElapsedMs;
      trace.httpStatus = response.status;
      trace.providerRequestId = response.headers.get("x-request-id") ?? undefined;
      journal.note(plan.attemptId, trace);
      if (!response.ok) throw new Error("Provider returned an unconfirmed evaluation outcome");
      signal.throwIfAborted();
      const receipt = await response.clone().json();
      trace.responseId = typeof receipt.id === "string" ? receipt.id : undefined;
      signal.throwIfAborted();
      const usage = receipt.usage;
      assert((rate[model].ids as readonly string[]).includes(receipt.model) && receipt.service_tier === "default"
        && isCount(usage?.input_tokens) && isCount(usage?.output_tokens)
        && usage.input_tokens <= plan.inputTokenUpperBound && usage.output_tokens <= plan.outputTokenCap
        && usage.total_tokens === usage.input_tokens + usage.output_tokens, "Unreliable provider usage receipt");
      trace.elapsedMs = performance.now() - start;
      const cost = evaluationResponseReservation(model, usage.input_tokens, usage.output_tokens);
      journal[settleReceived](plan.attemptId, trace, cost);
      return response;
    } catch (error) {
      trace.elapsedMs = performance.now() - start;
      trace.abortSource = signal.aborted && signal.reason === deadline.signal.reason ? "deadline" : upstreamSignal?.aborted ? "upstream_signal" : undefined;
      trace.error = errorDetails(error, headers);
      try { journal.note(plan.attemptId, trace); }
      catch (traceError) { throw new AggregateError([error, traceError], "Evaluation trace failed; hold retained"); }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}
