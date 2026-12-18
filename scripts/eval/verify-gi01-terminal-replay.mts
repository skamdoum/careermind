// Mock SDK transport only. The synthetic reconciliation below uses a private
// temporary workspace and cannot release the historical live reservation.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import OpenAI from "openai";
import { aiResponse } from "../../lib/ai-usage/provider";
import type { AgentTurnOutput } from "../../lib/gap-investigation/agent";
import { assertConclusionConsistency } from "../../lib/gap-investigation/conclusion-consistency";
import { EvaluationRequestJournal, trackedEvaluationFetch } from "./ambiguous-requests";

const [archive, manifestPath, ...rest] = process.argv.slice(2);
if (!archive || !manifestPath || rest.length) throw Error("Pass the archived report directory and proposed manifest.");
type Body = OpenAI.Responses.ResponseCreateParamsNonStreaming;
const manifest: {
  state: string; approvedRequestCount: number; proposedRequestCount: number; approvalId: string;
  deadlineMs: number; maxOutputTokens: number; maxAuthorizedNanoUsd: number; scenario: string;
  calls: { model: string; attemptId: string; body: Body; bodySha256: string; inputTokenUpperBound: number }[];
} = JSON.parse(readFileSync(manifestPath, "utf8"));
assert.equal(manifest.approvedRequestCount, 0);
assert.equal(manifest.proposedRequestCount, 2);
assert.equal(manifest.calls.length, 2);
const ledger = JSON.parse(readFileSync(join(archive, "ledger.json"), "utf8")) as {
  records: { path: string; scope: { scenario: string; model: string; kind: string; run: number };
    requestId?: string; receipt?: OpenAI.Responses.Response }[];
};
const temporary = mkdtempSync(join(tmpdir(), "cm-gi01-replay-proof-"));
let dispatches = 0;
try {
  const journal = new EvaluationRequestJournal(temporary);
  const [historical] = journal.unresolved();
  assert.equal(historical.holdNanoUsd, 16_179_375);
  for (const call of manifest.calls) {
    const archived = ledger.records.filter(record => record.path === "/v1/responses" && record.scope.kind === "trajectory"
      && record.scope.scenario === manifest.scenario && record.scope.model === call.model && record.scope.run === 0).at(-1);
    assert.ok(archived?.receipt);
    const client = new OpenAI({ apiKey: "offline-only", maxRetries: 0, fetch: trackedEvaluationFetch(journal, {
      approvalId: manifest.approvalId, attemptId: call.attemptId, model: call.model,
      fingerprint: call.bodySha256, deadlineMs: manifest.deadlineMs, inputTokenUpperBound: call.inputTokenUpperBound,
      outputTokenCap: manifest.maxOutputTokens, approvedCeilingNanoUsd: manifest.maxAuthorizedNanoUsd,
    }, async (_url, init) => {
      dispatches++;
      assert.match(new Headers(init?.headers).get("x-client-request-id") ?? "", /^[0-9a-f-]{36}$/);
      return Response.json(archived.receipt, { headers: { "x-request-id": archived.requestId ?? "req-offline" } });
    }) });
    if (dispatches === 0) {
      await assert.rejects(aiResponse(client, call.body, "turn", true), /Connection error/);
      assert.equal(dispatches, 0);
      assert.equal(journal.unresolved()[0].holdNanoUsd, historical.holdNanoUsd);
      journal.reconcile(historical.attemptId, {
        fingerprint: historical.fingerprint, evidence: "synthetic-proof-in-temporary-journal-only",
        reviewer: "offline-test-only", disposition: "provider_confirmed_no_charge", actualNanoUsd: 0,
      });
    }
    const response = await aiResponse(client, call.body, "turn", true);
    const answer: AgentTurnOutput = JSON.parse(response.output_text);
    if (call.model === "gpt-4.1") assert.doesNotThrow(() => assertConclusionConsistency(answer));
    else assert.throws(() => assertConclusionConsistency(answer), { code: "AI_PROVIDER_INCONSISTENT_CONCLUSION" });
    assert.equal(journal.unresolved().length, 0, "The receipt must settle even when the terminal outcome is inconsistent");
    const before = dispatches;
    await assert.rejects(aiResponse(client, call.body, "turn", true), /Connection error/);
    assert.equal(dispatches, before);
  }
  assert.equal(dispatches, 2);
  console.log("Offline exact-body proof passed. Historical hold blocked dispatch, both mock receipts settled, archived Luna rejected, and duplicate attempts dispatched zero calls.");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
