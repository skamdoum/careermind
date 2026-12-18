// Offline only. Freeze the terminal GI-01 request from the previously completed
// synthetic Luna trajectory. This program has no live execution mode.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type OpenAI from "openai";
import type { ScenarioResult } from "./types";
import { evaluationResponseReservation } from "./ambiguous-requests";
import { reconstructInvestigationRequest } from "./reconstruct-followup";

const scenario = "GI-01-strong-hidden-evidence";
const resume = "scripts/eval/resumes/GI-01-growth-analytics-thin.txt";
const cap = 310_000_000;
const maxRequestBytes = 65_536;
const framingTokens = 4096;
const maxOutputTokens = 4096;
const deadlineMs = 60_000;
const approvalId = "pr17-gi01-terminal-consistency-v1";
const hashes = {
  promptSource: "lib/gap-investigation/agent.ts",
  validatorSource: "lib/gap-investigation/conclusion-consistency.ts",
  outputSelectorSource: "lib/openai/investigation-output.ts",
  providerSource: "lib/ai-usage/provider.ts",
  scenario: `scripts/eval/scenarios/${scenario}.json`,
  resume,
  simulator: "scripts/eval/simulated-user.ts",
  requestBuilder: "scripts/eval/reconstruct-followup.ts",
  journalSource: "scripts/eval/ambiguous-requests.ts",
  sdkLock: "package-lock.json",
};
const [archive, destination, ...extra] = process.argv.slice(2);
if (!archive || !destination || extra.length) {
  throw Error("Usage: node --import tsx scripts/eval/prepare-gi01-terminal-replay.mts <quality-report-directory> <new-manifest.json>");
}
function digest(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}
function readArtifact<T>(file: string): T {
  return JSON.parse(readFileSync(join(archive, file), "utf8"));
}

const approved = readArtifact<{ inputs: { requestSchemaSha256: string; cases: { id: string; resumeSha256: string; fixtureSha256: string }[] } }>("approved-manifest.json");
const fixture = approved.inputs.cases.find(entry => entry.id === scenario);
assert.ok(fixture);
const bytes = readFileSync(resume);
assert.equal(digest(bytes), fixture.resumeSha256);
assert.equal(digest(readFileSync(hashes.scenario)), fixture.fixtureSha256);
const rows = readArtifact<ScenarioResult[]>("raw.json");
const luna = rows.find(row => row.scenario_id === scenario && row.model === "gpt-6-luna" && row.run_index === 0);
const baseline = rows.find(row => row.scenario_id === scenario && row.model === "gpt-4.1" && row.run_index === 0);
assert.ok(luna && baseline);
const [kickoff, first, followup, second, terminal] = luna.trajectory;
assert.equal(luna.trajectory.length, 5);
assert.equal(terminal.structured?.action, "stop_and_conclude");
assert.equal(kickoff.structured?.action, "ask_question");
assert.equal(followup.structured?.action, "ask_question");
assert.equal(first.role, "user");
assert.equal(second.role, "user");
assert.deepEqual(baseline.trajectory.filter(turn => turn.role === "user").map(turn => turn.content), [first.content, second.content]);
const ledger = readArtifact<{ records: { path: string; fileHash?: string; scope: { scenario: string; model: string; kind: string; run: number }; receipt?: { id: string; usage?: { input_tokens: number; output_tokens: number } } }[] }>("ledger.json");
const upload = ledger.records.find(record => record.path === "/v1/files" && record.fileHash === fixture.resumeSha256
  && record.scope.scenario === scenario);
const attachmentId = upload?.receipt?.id;
assert.ok(typeof attachmentId === "string" && attachmentId.startsWith("file-"));

// Force all attempts onto the mock SDK transport, even if a transitive import
// bypasses the reconstruction stub. Never load local provider credentials.
globalThis.fetch = async () => { throw Error("Offline preparation blocks network"); };
process.env.OPENAI_API_KEY = "offline-reconstruction";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "offline-reconstruction";
const captured = await reconstructInvestigationRequest([kickoff.structured, followup.structured], [first.content, second.content]);
assert.equal(captured.max_output_tokens, maxOutputTokens);
assert.equal(captured.text?.format?.type, "json_schema");
assert.equal(captured.text.format.strict, true);
assert.equal(digest(JSON.stringify(captured.text.format.schema)), approved.inputs.requestSchemaSha256);
assert.ok(Array.isArray(captured.input));
const attachments = captured.input.flatMap(item => "content" in item && Array.isArray(item.content)
  ? item.content.filter(part => part.type === "input_file") : []);
assert.equal(attachments.length, 1);
assert.equal(attachments[0].file_id, "file-reconstructed-placeholder");
attachments[0].file_id = attachmentId;

const { reasoning, ...fixed } = captured;
assert.deepEqual(reasoning, { effort: "none" });
const calls = (["gpt-4.1", "gpt-6-luna"] as const).map(model => {
  const body: OpenAI.Responses.ResponseCreateParamsNonStreaming = {
    ...fixed, model, ...(model === "gpt-6-luna" ? { reasoning } : {}), service_tier: "default", store: false,
  };
  const exactBody = JSON.stringify(body);
  const inputBytes = Buffer.byteLength(exactBody);
  assert.ok(inputBytes <= maxRequestBytes);
  const inputTokenUpperBound = inputBytes + bytes.length + framingTokens;
  const reservation = evaluationResponseReservation(model, inputTokenUpperBound, maxOutputTokens);
  const prior = ledger.records.filter(record => record.path === "/v1/responses" && record.scope.kind === "trajectory"
    && record.scope.scenario === scenario && record.scope.model === model && record.scope.run === 0).at(-1)?.receipt?.usage;
  assert.ok(prior);
  return {
    model, body, bodySha256: digest(exactBody), inputBytes, inputTokenUpperBound, reservationNanoUsd: reservation,
    attemptId: `${approvalId}-${model}`,
    expectedProviderModel: model === "gpt-4.1" ? "gpt-4.1-2025-04-14" : "gpt-6-luna",
    expectedUncachedUsd: (prior.input_tokens * (model === "gpt-4.1" ? 2 : 0.1)
      + prior.output_tokens * (model === "gpt-4.1" ? 8 : 0.5)) / 1e6,
  };
});
const aggregate = calls.reduce((sum, call) => sum + call.reservationNanoUsd, 0);
assert.ok(aggregate <= cap);

writeFileSync(destination, JSON.stringify({
  state: "awaiting_explicit_paid_approval_and_authoritative_hold_reconciliation",
  purpose: "GI-01 terminal conclusion-consistency smoke, not a quality gate",
  scenario, ordering: "GPT-4.1 then Luna/none, identical terminal context from saved Luna first repeat",
  method: "POST", endpoint: "https://api.openai.com/v1/responses",
  approvalId,
  approvedRequestCount: 0, proposedRequestCount: 2, judges: 0, uploads: 0, metadataRequests: 0, retries: 0,
  deadlineMs, maxOutputTokens, maxRequestBytes, framingTokens,
  maxAuthorizedNanoUsd: cap,
  frozenBodiesReservationNanoUsd: aggregate,
  expectedUncachedUsd: calls.reduce((sum, call) => sum + call.expectedUncachedUsd, 0),
  fingerprints: Object.fromEntries(Object.entries(hashes).map(([name, file]) => [name, digest(readFileSync(file))])),
  requestSchemaSha256: approved.inputs.requestSchemaSha256,
  preconditions: [
    "Use the durable request journal with the historical GI-03 hold imported. Preserve the hold and block dispatch until authoritative reconciliation.",
    "Obtain explicit approval. Dry-run the exact bytes, the two-request schedule and the budget against mock transport.",
    "Reuse the verified synthetic upload. Stop if unavailable, with no replacement upload or repeat.",
    "Use the production phase selector and terminal validator. Require the expected provider snapshot, completed receipt, strict schema and accounted usage.",
  ],
  acceptance: [
    "Both terminal answers must stop and conclude with evidence_gap, demonstrated capability, partial resume evidence, meets target fit and a substantive resume-only residual.",
    "Preserve raw receipts, settle once and record any failure. Stop immediately on provider rejection, ambiguity, invalid output, accounting or trace loss, or the spending limit.",
    "Assess the substantive residual separately. A two-call smoke is not release authorization or a completed quality comparison.",
  ],
  calls,
}, null, 2) + "\n", { flag: "wx", mode: 0o600 });
console.log(`Frozen two requests offline. Reservation: $${(aggregate / 1e9).toFixed(6)}.`);
