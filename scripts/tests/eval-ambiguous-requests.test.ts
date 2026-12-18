import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  EvaluationRequestJournal, evaluationResponseReservation, trackedEvaluationFetch,
} from "../eval/ambiguous-requests";

const url = "https://api.openai.com/v1/responses";
const body = JSON.stringify({
  model: "gpt-6-luna", reasoning: { effort: "none" }, input: "Synthetic", max_output_tokens: 4096, service_tier: "default", store: false,
});
const plan = {
  attemptId: "dry-attempt",
  approvalId: "dry-approval",
  model: "gpt-6-luna",
  fingerprint: createHash("sha256").update(body).digest("hex"),
  deadlineMs: 20,
  inputTokenUpperBound: 4096 + Buffer.byteLength(body),
  outputTokenCap: 4096,
  approvedCeilingNanoUsd: 310_000_000,
};
const options = { method: "POST", body, headers: { Authorization: "Bearer synthetic-secret" } };
const secondBody = JSON.stringify({ ...JSON.parse(body), input: "Second synthetic request" });
const secondOptions = { ...options, body: secondBody };
const secondPlan = {
  ...plan, attemptId: "second-attempt",
  fingerprint: createHash("sha256").update(secondBody).digest("hex"),
  inputTokenUpperBound: 4096 + Buffer.byteLength(secondBody),
};
const make = (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "careermind-eval-journal-"));
  const journal = new EvaluationRequestJournal(root);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const incident = journal.unresolved()[0];
  const clearFixture = () => journal.reconcile(incident.attemptId, {
    fingerprint: incident.fingerprint, disposition: "provider_confirmed_no_charge", actualNanoUsd: 0,
    evidence: "synthetic-provider-evidence#1", reviewer: "Synthetic test reviewer",
  });
  return { journal, root, incident, clearFixture };
};

const known = () => Response.json({
  id: "resp_synthetic", model: "gpt-6-luna", service_tier: "default", status: "completed",
  usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
}, { headers: { "x-request-id": "req_synthetic" } });

test("historical ambiguity blocks a new report before dispatch", async t => {
  const { journal, root, incident } = make(t);
  assert.equal(incident.holdNanoUsd, 16_179_375);
  let calls = 0;
  const fetcher = trackedEvaluationFetch(journal, plan, async () => { calls++; return known(); });
  await assert.rejects(fetcher(url, options), /Unresolved/);
  assert.deepEqual(new EvaluationRequestJournal(root).unresolved(), [incident]);
  assert.equal(calls, 0);
});

test("opt-in recovery admits a distinct request and carries the legacy hold in the shared ceiling", async t => {
  const { journal, root, incident } = make(t);
  const hold = evaluationResponseReservation("gpt-6-luna", plan.inputTokenUpperBound, 4096);
  const bounds = { ...plan, preserveLegacyHold: true as const, approvedCeilingNanoUsd: hold + incident.holdNanoUsd };
  assert.throws(() => journal.reserve({ ...bounds, fingerprint: incident.fingerprint, holdNanoUsd: hold }), /cannot be redispatched/);
  let calls = 0;
  const dispatch = async () => { calls++; return known(); };
  await assert.rejects(trackedEvaluationFetch(journal, { ...bounds, approvedCeilingNanoUsd: bounds.approvedCeilingNanoUsd - 1 }, dispatch)(url, options), /remaining/);
  assert.equal(calls, 0);
  assert.equal((await trackedEvaluationFetch(journal, bounds, dispatch)(url, options)).status, 200);
  const restarted = new EvaluationRequestJournal(root);
  assert.deepEqual(restarted.unresolved(), [incident]);
  await assert.rejects(trackedEvaluationFetch(restarted, { ...bounds, attemptId: "alternate" }, dispatch)(url, options), /body was already dispatched/);
  await assert.rejects(trackedEvaluationFetch(restarted, {
    ...secondPlan, preserveLegacyHold: true, approvedCeilingNanoUsd: bounds.approvedCeilingNanoUsd,
  }, dispatch)(url, secondOptions), /remaining/);
  assert.equal(calls, 1);
});

test("opt-in recovery still blocks every new ambiguous request across report restarts", async t => {
  const { journal, root, incident } = make(t);
  const bounds = { ...plan, preserveLegacyHold: true as const };
  const fetcher = trackedEvaluationFetch(journal, bounds, async () => { throw new Error("Synthetic connection failure"); });
  await assert.rejects(fetcher(url, options), /Synthetic connection failure/);
  const restarted = new EvaluationRequestJournal(root);
  assert.equal(restarted.unresolved().length, 2);
  assert.deepEqual(restarted.unresolved()[0], incident);
  let calls = 0;
  await assert.rejects(trackedEvaluationFetch(restarted, { ...secondPlan, preserveLegacyHold: true }, async () => {
    calls++;
    return known();
  })(url, secondOptions), /Unresolved/);
  assert.equal(calls, 0);
});

test("Sol medium and fixed Mini use their own reasoning, output, and pricing constraints", async t => {
  const { journal, incident } = make(t);
  const arm = (model: "gpt-6.2-sol" | "gpt-4.1-mini", outputTokenCap: number, reasoning?: { effort: string }) => {
    const body = JSON.stringify({ model, input: "Synthetic", reasoning, max_output_tokens: outputTokenCap,
      store: false, service_tier: "default" });
    return {
      bounds: { ...plan, attemptId: model, model, preserveLegacyHold: true as const,
        fingerprint: createHash("sha256").update(body).digest("hex"), outputTokenCap,
        inputTokenUpperBound: Buffer.byteLength(body) + 4096 },
      options: { ...options, body },
    };
  };
  let calls = 0;
  const provider = (model: string) => async () => {
    calls++;
    return Response.json({
      id: `resp_${model}`, model, service_tier: "default", status: "completed",
      usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
    });
  };
  for (const bad of [arm("gpt-6.2-sol", 4096, { effort: "none" }), arm("gpt-4.1-mini", 4096)]) {
    await assert.rejects(trackedEvaluationFetch(journal, bad.bounds, provider(bad.bounds.model))(url, bad.options), /approved bounded/);
  }
  assert.equal(calls, 0);
  const sol = arm("gpt-6.2-sol", 4096, { effort: "medium" });
  assert.equal((await trackedEvaluationFetch(journal, sol.bounds, provider("gpt-6.2-sol"))(url, sol.options)).status, 200);
  const mini = arm("gpt-4.1-mini", 1024);
  assert.equal((await trackedEvaluationFetch(journal, mini.bounds, provider("gpt-4.1-mini-2025-04-14"))(url, mini.options)).status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(journal.unresolved(), [incident]);
  const stored = JSON.parse(readFileSync(journal.file, "utf8"));
  assert.equal(stored.attempts[1].settlement.accountedNanoUsd, 1_050_000);
  assert.equal(stored.attempts[2].settlement.accountedNanoUsd, 108_000);
});

test("deadline before headers records original error, client ID, elapsed, and survives restart", async t => {
  const { journal, root, clearFixture } = make(t);
  clearFixture();
  let calls = 0;
  let clientId: string | null = null;
  const fetcher = trackedEvaluationFetch(journal, plan, async (_input, init) => {
    calls++;
    clientId = new Headers(init?.headers).get("x-client-request-id");
    const pending = journal.unresolved()[0];
    assert.equal(pending.clientRequestId, clientId);
    return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
  });
  await assert.rejects(fetcher(url, options), { name: "TimeoutError" });
  const restarted = new EvaluationRequestJournal(root);
  const pending = restarted.unresolved()[0];
  assert.ok(clientId);
  assert.equal(pending.clientRequestId, clientId);
  assert.equal(pending.trace?.abortSource, "deadline");
  assert.equal(pending.trace?.error?.[0].name, "TimeoutError");
  assert.equal(pending.trace?.httpStatus, undefined);
  assert.ok(pending.trace!.elapsedMs > 0);
  assert.equal(pending.deadlineMs, 20);
  const replacement = trackedEvaluationFetch(restarted, { ...plan, attemptId: "new-report" }, async () => { calls++; return known(); });
  await assert.rejects(replacement(url, options), /Unresolved/);
  assert.equal(calls, 1);
});

test("caller cancellation remains distinguishable from the configured deadline", async t => {
  const { journal, clearFixture } = make(t);
  clearFixture();
  const caller = new AbortController();
  const original = new Error("Caller cancelled", { cause: new Error("original cause") });
  const fetcher = trackedEvaluationFetch(journal, plan, async (_input, init) => {
    caller.abort(original);
    throw init?.signal?.reason;
  });
  await assert.rejects(fetcher(url, { ...options, signal: caller.signal }), err => err === original);
  const trace = journal.unresolved()[0].trace;
  assert.equal(trace?.abortSource, "upstream_signal");
  assert.equal(trace?.error?.[1].message, "original cause");
});

test("body failure preserves headers, elapsed, and hold without leaking authorization", async t => {
  const { journal, clearFixture } = make(t);
  clearFixture();
  const fetcher = trackedEvaluationFetch(journal, plan, async () => new Response(
    new ReadableStream({ start(controller) { controller.error(new Error("read failed synthetic-secret")); } }),
    { headers: { "x-request-id": "req_headers" } },
  ));
  await assert.rejects(fetcher(url, options), /read failed/);
  const pending = journal.unresolved()[0];
  assert.equal(pending.trace?.providerRequestId, "req_headers");
  assert.equal(pending.trace?.httpStatus, 200);
  assert.equal(pending.holdNanoUsd, evaluationResponseReservation("gpt-6-luna", plan.inputTokenUpperBound, 4096));
  assert.doesNotMatch(readFileSync(journal.file, "utf8"), /synthetic-secret/);
  assert.throws(() => journal.reconcile(pending.attemptId, {
    fingerprint: pending.fingerprint, clientRequestId: "unmatched-id",
    disposition: "provider_confirmed_no_charge", actualNanoUsd: 0,
    evidence: "synthetic-evidence-for-a-different-request", reviewer: "Synthetic review",
  }), /does not identify/);
  assert.deepEqual(journal.unresolved(), [pending]);
});

test("validated receipts settle once, duplicate sends fail, and settled spend survives restart", async t => {
  const { journal, root, clearFixture } = make(t);
  clearFixture();
  let calls = 0;
  const dispatch = async () => { calls++; return known(); };
  const hold = evaluationResponseReservation("gpt-6-luna", plan.inputTokenUpperBound, 4096);
  const limited = { ...plan, approvedCeilingNanoUsd: hold };
  const fetcher = trackedEvaluationFetch(journal, limited, dispatch);
  assert.equal((await fetcher(url, options)).status, 200);
  const restart = new EvaluationRequestJournal(root);
  assert.deepEqual(restart.unresolved(), []);
  await assert.rejects(trackedEvaluationFetch(restart, limited, dispatch)(url, options), /already dispatched/);
  await assert.rejects(trackedEvaluationFetch(restart, { ...limited, attemptId: "renamed-attempt" }, dispatch)(url, options), /body was already dispatched/);
  await assert.rejects(trackedEvaluationFetch(restart, { ...secondPlan, approvedCeilingNanoUsd: hold }, dispatch)(url, secondOptions), /remaining/);
  assert.equal(calls, 1);
});

test("manual reconciliation requires reviewed evidence for the exact attempt and is idempotent", t => {
  const { journal, incident, clearFixture } = make(t);
  const proof = {
    fingerprint: incident.fingerprint, disposition: "provider_confirmed_no_charge" as const,
    actualNanoUsd: 0, evidence: "synthetic-provider-evidence#1", reviewer: "Synthetic test reviewer",
  };
  assert.throws(() => journal.reconcile(incident.attemptId, { ...proof, evidence: "" }), /evidence/);
  assert.throws(() => journal.reconcile(incident.attemptId, { ...proof, fingerprint: plan.fingerprint }), /does not identify/);
  assert.throws(() => journal.reconcile(incident.attemptId, { ...proof, disposition: "provider_confirmed_charge", actualNanoUsd: incident.holdNanoUsd + 1 }), /outside/);
  assert.equal(journal.unresolved().length, 1);
  assert.equal(clearFixture(), true);
  assert.equal(clearFixture(), false);
  assert.throws(() => journal.reconcile(incident.attemptId, { ...proof, evidence: "conflicting-proof" }), /Conflicting/);
  assert.deepEqual(journal.unresolved(), []);
});

test("wrong usage or retry retains the existing reservation or blocks before dispatch", async t => {
  const { journal, clearFixture } = make(t);
  clearFixture();
  let calls = 0;
  const fetcher = trackedEvaluationFetch(journal, plan, async () => {
    calls++;
    return Response.json({
      id: "resp_wrong", model: "gpt-6-luna", service_tier: "default",
      usage: { input_tokens: 100, output_tokens: 2, total_tokens: 101 },
    });
  });
  await assert.rejects(fetcher(url, { ...options, headers: { "x-stainless-retry-count": "1" } }), /prohibits retries/);
  await assert.rejects(fetcher(url, options), /Unreliable provider usage/);
  assert.equal(journal.unresolved()[0].trace?.responseId, "resp_wrong");
  assert.equal(calls, 1);
});

test("late response from a transport that ignores the deadline cannot settle the hold", async t => {
  const { journal, clearFixture } = make(t);
  clearFixture();
  const fetcher = trackedEvaluationFetch(journal, plan, async () => {
    await new Promise(resolve => setTimeout(resolve, 40));
    return known();
  });
  await assert.rejects(fetcher(url, options), { name: "TimeoutError" });
  const pending = journal.unresolved()[0];
  assert.equal(pending.trace?.abortSource, "deadline");
  assert.equal(pending.trace?.providerRequestId, "req_synthetic");
  assert.equal(pending.trace?.httpStatus, 200);
  assert.equal(pending.settlement, undefined);
});

test("provider response evidence is only usable for one attempted request", async t => {
  const { journal, clearFixture } = make(t);
  clearFixture();
  let calls = 0;
  const dispatch = async () => { calls++; return known(); };
  await trackedEvaluationFetch(journal, plan, dispatch)(url, options);
  await assert.rejects(trackedEvaluationFetch(journal, { ...plan, attemptId: "alternate-name" }, dispatch)(url, options), /body was already dispatched/);
  assert.equal(calls, 1);
  await assert.rejects(trackedEvaluationFetch(journal, secondPlan, dispatch)(url, secondOptions), /already used/);
  assert.equal(journal.unresolved()[0].attemptId, secondPlan.attemptId);
  assert.equal(journal.unresolved()[0].trace?.responseId, "resp_synthetic");
});
