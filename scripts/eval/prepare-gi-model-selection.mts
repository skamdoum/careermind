import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { investigationOutputText } from "../../lib/openai/investigation-output";
import { conclusionConsistencyIssues } from "../../lib/gap-investigation/conclusion-consistency";
import { responseModelSettings } from "../../lib/openai/models";
import { EvaluationRequestJournal, evaluationResponseReservation, trackedEvaluationFetch } from "./ambiguous-requests";
import { reconstructInvestigationRequest } from "./reconstruct-followup";
import type { TrajectoryTurn } from "./types";

assert.equal(process.argv.length, 2, "Preparation only");
const root = process.cwd();
const reports = join(root, "scripts/eval/reports");
const previous = join(reports, "pr17-phase1-quality-luna-full-v2");
const approvalId = "pr17-gi01-gi05-model-selection-v1";
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const parse = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const frozen = readFileSync(join(previous, "manifest.json"));
assert.equal(sha(frozen), "b0a83cd798d9d5bc6e82e9f7d14d61170836fe6553e451b4edcfa83d5dc56c4b");
const original = new EvaluationRequestJournal(root);
const legacy = 16_179_375;
assert.deepEqual(original.unresolved().map(row => row.holdNanoUsd), [legacy]);
const journal = parse(original.file);
const historical = parse(join(previous, "live/raw.json"));
const endpoint = "https://api.openai.com/v1/responses";
const concise = "\nReturn the final structured JSON immediately. Keep field values concise. Do not emit commentary or extra whitespace.";
const slots = [];
for (const key of ["GI-01", "GI-05"]) {
  const fixture = JSON.parse(frozen.toString()).cases.find((c: { id: string }) => c.id.startsWith(key));
  assert.ok(fixture);
  assert.equal(sha(readFileSync(fixture.fixture)), fixture.fixtureSha256);
  const resume = readFileSync(fixture.resume);
  assert.equal(sha(resume), fixture.resumeSha256);
  assert.equal(resume.length, fixture.resumeBytes);
  const prefix: TrajectoryTurn[] = key === "GI-01"
    ? parse(join(previous, "live/partial.json")).progress.trajectory
    : historical.find((row: { scenario_id: string; model: string }) =>
      row.scenario_id === fixture.id && row.model === "gpt-6-luna").trajectory.slice(0, -1);
  const assistant = prefix.flatMap(turn => turn.structured ? [turn.structured] : []);
  const answers = prefix.filter(turn => turn.role === "user").map(turn => turn.content);
  const base = await reconstructInvestigationRequest(assistant, answers, fixture.id);
  assert.ok(Array.isArray(base.input));
  const input = structuredClone(base.input);
  let attachmentCount = 0;
  for (const item of input) {
    if (!("content" in item) || !Array.isArray(item.content)) continue;
    for (const part of item.content) if (part.type === "input_file") {
      assert.equal(part.file_id, "file-reconstructed-placeholder");
      part.file_id = fixture.fileId;
      attachmentCount++;
    }
  }
  assert.equal(attachmentCount, 1);
  const oldId = `pr17-phase1-quality-luna-full-v2:${fixture.id}:gpt-6-luna:${key === "GI-01" ? 2 : 1}:trajectory:${assistant.length}`;
  const wire = (request: typeof base, attemptId: string) => JSON.stringify({
    ...request, metadata: { cm_eval_slot: sha(attemptId).slice(0, 32) }, service_tier: "default", store: false,
  });
  const historicalFingerprint = sha(wire({ ...base, input }, oldId));
  assert.ok(journal.attempts.some((row: { attemptId: string; fingerprint: string; settlement?: object }) =>
    row.attemptId === oldId && row.fingerprint === historicalFingerprint && row.settlement), "Archived dispatch fingerprint mismatch");
  assert.ok(base.text?.format?.type === "json_schema" && base.text.format.strict);
  assert.equal(sha(JSON.stringify(base.text.format.schema)), JSON.parse(frozen.toString()).requestSchemaSha256);
  assert.equal(base.max_output_tokens, 4096);
  const models = key === "GI-01" ? ["gpt-6.2-sol", "gpt-6-luna"] as const : ["gpt-6-luna", "gpt-6.2-sol"] as const;
  for (const model of models) {
    const messages = structuredClone(input);
    if (model === "gpt-6-luna") {
      const system = messages[0];
      assert.ok("role" in system && system.role === "system" && Array.isArray(system.content));
      const part = system.content[0];
      assert.ok(part.type === "input_text");
      part.text += concise;
    }
    const attemptId = `${approvalId}:${key}:${model}`;
    const body = wire({ ...base, input: messages, ...responseModelSettings(model, model === "gpt-6-luna" ? "none" : "medium") }, attemptId);
    const inputTokenUpperBound = Buffer.byteLength(body) + fixture.resumeBytes + 4096;
    const plan = { model, approvalId, attemptId, fingerprint: sha(body), deadlineMs: 60_000,
      inputTokenUpperBound, outputTokenCap: 4096, preserveLegacyHold: true as const };
    slots.push({ scenario: fixture.id, historicalFingerprint, body, plan,
      holdNanoUsd: evaluationResponseReservation(model, inputTokenUpperBound, 4096) });
  }
}
const maximumNanoUsd = slots.reduce((sum, slot) => sum + slot.holdNanoUsd, legacy);
const approvedCeilingNanoUsd = Math.ceil(maximumNanoUsd / 10_000_000) * 10_000_000;
const scratch = mkdtempSync(join(tmpdir(), "cm-model-selection-"));
try {
  const mock = new EvaluationRequestJournal(scratch);
  let dispatches = 0;
  const sample = parse("scripts/tests/fixtures/luna-gi01-completed.json");
  for (const slot of slots) {
    const options = { method: "POST", body: slot.body };
    const dispatch: typeof fetch = async (_, init) => {
      assert.ok(new Headers(init?.headers).get("x-client-request-id"));
      return Response.json({ ...sample, model: slot.plan.model, id: `resp_selection_mock_${++dispatches}`, service_tier: "default" });
    };
    if (!dispatches) {
      await assert.rejects(trackedEvaluationFetch(mock, { ...slot.plan,
        approvedCeilingNanoUsd: slot.holdNanoUsd + legacy - 1 }, dispatch)(endpoint, options), /remaining evaluation authorization/);
      assert.equal(dispatches, 0);
    }
    const plan = { ...slot.plan, approvedCeilingNanoUsd };
    const response = await trackedEvaluationFetch(mock, plan, dispatch)(endpoint, options);
    const format = JSON.parse(slot.body).text.format;
    const selected = investigationOutputText(await response.json(), format.schema);
    assert.ok(selected);
    assert.deepEqual(conclusionConsistencyIssues(JSON.parse(selected)), []);
    await assert.rejects(trackedEvaluationFetch(mock, plan, dispatch)(endpoint, options), /already dispatched/);
  }
  assert.equal(dispatches, 4);
  assert.deepEqual(mock.unresolved().map(row => row.holdNanoUsd), [legacy]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

const files = ["scripts/eval/prepare-gi-model-selection.mts", "scripts/eval/reconstruct-followup.ts",
  "scripts/eval/ambiguous-requests.ts", "scripts/eval/invoke-agent.ts", "scripts/eval/simulated-user.ts",
  "lib/openai/models.ts", "lib/openai/investigation-output.ts", "lib/gap-investigation/conclusion-consistency.ts",
  "lib/gap-investigation/agent.ts", "scripts/tests/fixtures/luna-gi01-commentary-incomplete.json", "package-lock.json"];
const manifest = {
  state: "awaiting_approval", approvalId, endpoint, maximumNanoUsd, approvedCeilingNanoUsd, carriedGi03NanoUsd: legacy,
  maximumRequests: 4, retries: 0, uploads: 0, judges: 0, metadataRequests: 0,
  expectedApiUsd: { low: 0.035, high: 0.06, basis: "Historical Luna and Sol Standard receipt usage; cache and output variation expected" },
  stopConditions: ["Before dispatch: digest, schedule, fixture, body, cap, reservation, or accounting mismatch; any unapproved request; next reservation over remaining ceiling.",
    "After dispatch: transport, receipt, safety, incomplete/ambiguous/invalid structured output or conclusion validator rejection. Preserve receipt and unresolved hold and stop immediately.",
    "Score ordinary semantic or frozen rubric misses without retrying or terminating. No automatic resume."],
  scoring: "Preserve frozen case criteria. Evaluate final action, classification, resume evidence, underlying capability, role fit, residual, and material support against turn-local sources. Independently blind new outputs before any human adjudication.",
  fingerprints: Object.fromEntries(files.map(file => [file, sha(readFileSync(file))])),
  slots: slots.map(slot => ({ ...slot, plan: { ...slot.plan, approvedCeilingNanoUsd } })),
};
const destination = join(reports, approvalId);
mkdirSync(destination, { recursive: true, mode: 0o700 });
const serialized = JSON.stringify(manifest, null, 2) + "\n";
writeFileSync(join(destination, "manifest.json"), serialized, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ manifestSha256: sha(serialized), maximumNanoUsd, approvedCeilingNanoUsd,
  holds: slots.map(slot => slot.holdNanoUsd), mockDispatches: 4, providerDispatches: 0 }));
