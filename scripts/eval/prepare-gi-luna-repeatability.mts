import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conclusionConsistencyIssues } from "../../lib/gap-investigation/conclusion-consistency";
import { investigationOutputText } from "../../lib/openai/investigation-output";
import { EvaluationRequestJournal, evaluationResponseReservation, trackedEvaluationFetch } from "./ambiguous-requests";
import { reconstructInvestigationRequest } from "./reconstruct-followup";
import type OpenAI from "openai";
import type { GoldenScenario, ScenarioResult, TrajectoryTurn } from "./types";

assert.equal(process.argv.length, 2, "Preparation only");
const root = process.cwd();
const reports = join(root, "scripts/eval/reports");
const approvalId = "pr17-gi-luna-repeatability-v1";
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const pinnedJson = (file: string, digest: string) => {
  const bytes = readFileSync(file);
  assert.equal(sha(bytes), digest);
  return JSON.parse(bytes.toString());
};
const selectionDir = join(reports, "pr17-gi01-gi05-model-selection-v1");
const selection = pinnedJson(join(selectionDir, "manifest.json"),
  "e813ce08257cb58fa8fc0977c8729a8cdadabae560a257d90e6025c985ab8090");
const phaseDir = join(reports, "pr17-phase1-quality-luna-full-v2");
const phase = pinnedJson(join(phaseDir, "manifest.json"),
  "b0a83cd798d9d5bc6e82e9f7d14d61170836fe6553e451b4edcfa83d5dc56c4b");
const journal = new EvaluationRequestJournal(root);
const legacy = 16_179_375;
assert.deepEqual(journal.unresolved().map(row => [row.attemptId, row.holdNanoUsd]),
  [["pr17-phase1-quality-gi03-luna-repeat1-followup", legacy]]);
const journalRows = read(journal.file).attempts;
const model = "gpt-6-luna";
const instruction = "\nReturn the final structured JSON immediately. Keep field values concise. Do not emit commentary or extra whitespace.";
type FrozenCase = {
  id: string; fixture: string; fixtureSha256: string; resume: string;
  resumeSha256: string; resumeBytes: number; fileId: string;
};
type Request = OpenAI.Responses.ResponseCreateParamsNonStreaming;
const caseInputs: { key: string; fixture: FrozenCase; expected: GoldenScenario["expected"];
  sourceFingerprint: string; body: Request }[] = [];
function systemText(body: Request) {
  assert.ok(Array.isArray(body.input));
  const system = body.input[0];
  assert.ok("role" in system && system.role === "system" && Array.isArray(system.content));
  const part = system.content[0];
  assert.ok(part.type === "input_text");
  return part;
}
for (const key of ["GI-01", "GI-05", "GI-06"]) {
  const fixture: FrozenCase | undefined = phase.cases.find((item: { id: string }) => item.id.startsWith(key + "-"));
  assert.ok(fixture);
  const scenario = pinnedJson(fixture.fixture, fixture.fixtureSha256);
  const resume = readFileSync(fixture.resume);
  assert.equal(sha(resume), fixture.resumeSha256);
  assert.equal(resume.length, fixture.resumeBytes);
  const archivedSlot = selection.slots.find((slot: { scenario: string; plan: { model: string } }) =>
    slot.scenario === fixture.id && slot.plan.model === model);
  let body: Request;
  let sourceFingerprint: string;
  if (archivedSlot) {
    sourceFingerprint = archivedSlot.plan.fingerprint;
    assert.equal(sha(archivedSlot.body), sourceFingerprint);
    body = JSON.parse(archivedSlot.body);
  } else {
    assert.equal(key, "GI-06");
    const rows: ScenarioResult[] = read(join(phaseDir, "live/raw.json"));
    const row = rows.find(entry => entry.model === model && entry.scenario_id === fixture.id);
    assert.equal(row?.trajectory.at(-1)?.structured?.action, "stop_and_conclude");
    assert.ok(row);
    const prefix: TrajectoryTurn[] = row.trajectory.slice(0, -1);
    const assistant = prefix.flatMap(turn => turn.structured ? [turn.structured] : []);
    const answers = prefix.filter(turn => turn.role === "user").map(turn => turn.content);
    const request = await reconstructInvestigationRequest(assistant, answers, fixture.id);
    assert.ok(Array.isArray(request.input));
    let attachments = 0;
    for (const item of request.input) {
      if (!("content" in item) || !Array.isArray(item.content)) continue;
      for (const part of item.content) if (part.type === "input_file") {
        assert.equal(part.file_id, "file-reconstructed-placeholder");
        part.file_id = fixture.fileId;
        attachments++;
      }
    }
    assert.equal(attachments, 1);
    const sourceId = `pr17-phase1-quality-luna-full-v2:${fixture.id}:${model}:1:trajectory:${assistant.length}`;
    body = { ...request, metadata: { cm_eval_slot: sha(sourceId).slice(0, 32) }, service_tier: "default", store: false };
    sourceFingerprint = sha(JSON.stringify(body));
    systemText(body).text += instruction;
  }
  assert.ok(journalRows.some((row: { fingerprint: string; settlement?: object }) => row.fingerprint === sourceFingerprint && row.settlement));
  assert.equal(body.model, model);
  assert.deepEqual(body.reasoning, { effort: "none" });
  assert.equal(body.max_output_tokens, 4096);
  assert.equal(body.service_tier, "default");
  assert.equal(body.store, false);
  assert.ok(Array.isArray(body.input));
  assert.deepEqual(body.input.flatMap(message => "content" in message && Array.isArray(message.content)
    ? message.content.flatMap(part => part.type === "input_file" ? [part.file_id] : []) : []), [fixture.fileId]);
  assert.ok(systemText(body).text.endsWith(instruction));
  assert.ok(body.text?.format?.type === "json_schema");
  assert.equal(body.text.format.strict, true);
  assert.equal(sha(JSON.stringify(body.text.format.schema)), phase.requestSchemaSha256);
  caseInputs.push({ key, fixture, expected: scenario.expected, sourceFingerprint, body });
}
const slots = [1, 2, 3].flatMap(repeat => caseInputs.map(({ key, fixture, body: template }) => {
  const attemptId = `${approvalId}:${key}:${repeat}`;
  const body = JSON.stringify({ ...template, metadata: { cm_eval_slot: sha(attemptId).slice(0, 32) } });
  const inputTokenUpperBound = Buffer.byteLength(body) + fixture.resumeBytes + 4096;
  const plan = { model, approvalId, attemptId, fingerprint: sha(body), deadlineMs: 60_000, inputTokenUpperBound,
    outputTokenCap: 4096, preserveLegacyHold: true as const };
  return { scenario: fixture.id, repeat, body, plan, holdNanoUsd: evaluationResponseReservation(model, inputTokenUpperBound, 4096) };
}));
assert.equal(new Set(slots.map(slot => slot.plan.fingerprint)).size, 9);
const maximumNanoUsd = slots.reduce((sum, slot) => sum + slot.holdNanoUsd, legacy);
const approvedCeilingNanoUsd = Math.ceil(maximumNanoUsd / 10_000_000) * 10_000_000;
const endpoint = "https://api.openai.com/v1/responses";
const scratch = mkdtempSync(join(tmpdir(), "cm-luna-repeatability-"));
let mockDispatches = 0;
try {
  const mock = new EvaluationRequestJournal(scratch);
  const sample = read("scripts/tests/fixtures/luna-gi01-completed.json");
  const incomplete = read("scripts/tests/fixtures/luna-gi01-commentary-incomplete.json");
  const dispatch: typeof fetch = async (_, options) => {
    assert.ok(new Headers(options?.headers).get("x-client-request-id"));
    return Response.json({ ...sample, model, id: `resp_repeat_mock_${++mockDispatches}`, service_tier: "default" });
  };
  const first = slots[0];
  const firstOptions = { method: "POST", body: first.body };
  await assert.rejects(trackedEvaluationFetch(mock, { ...first.plan, approvedCeilingNanoUsd: legacy + first.holdNanoUsd - 1 },
    dispatch)(endpoint, firstOptions), /remaining evaluation authorization/);
  assert.equal(mockDispatches, 0);
  for (const slot of slots) {
    const format = JSON.parse(slot.body).text.format;
    const plan = { ...slot.plan, approvedCeilingNanoUsd };
    const options = { method: "POST", body: slot.body };
    const response = await trackedEvaluationFetch(mock, plan, dispatch)(endpoint, options);
    const selected = investigationOutputText(await response.json(), format.schema);
    assert.ok(selected);
    assert.deepEqual(conclusionConsistencyIssues(JSON.parse(selected)), []);
    assert.equal(investigationOutputText(incomplete, format.schema), undefined);
    await assert.rejects(trackedEvaluationFetch(mock, plan, dispatch)(endpoint, options), /already dispatched/);
  }
  assert.equal(mockDispatches, 9);
  assert.deepEqual(mock.unresolved().map(row => row.holdNanoUsd), [legacy]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
const files = ["scripts/eval/prepare-gi-luna-repeatability.mts", "scripts/eval/reconstruct-followup.ts",
  "scripts/eval/ambiguous-requests.ts", "scripts/eval/invoke-agent.ts", "scripts/eval/simulated-user.ts",
  "scripts/eval/metrics/deterministic.ts", "lib/openai/models.ts", "lib/openai/investigation-output.ts",
  "lib/gap-investigation/conclusion-consistency.ts", "lib/gap-investigation/agent.ts",
  "scripts/tests/fixtures/luna-gi01-commentary-incomplete.json", "scripts/tests/fixtures/gi01-phase1-conclusions.json", "package-lock.json"];
const manifest = { state: "awaiting_approval", approvalId, endpoint, maximumNanoUsd, approvedCeilingNanoUsd,
  carriedGi03NanoUsd: legacy, maximumRequests: 9, retries: 0, uploads: 0, judges: 0, metadataRequests: 0,
  scope: "Nine independent fixed terminal-turn replays. Each uses the recorded prefix; no new kickoff or adaptive interview calls.",
  expectedApiUsd: { low: 0.006, high: 0.014, basis: "Observed Luna matched terminal and concise smoke costs, with cache variability." },
  qualityGate: { selectorAccepted: 9, validatorAccepted: 9, correctClassifications: 9, caseSpecificSemanticPasses: 9,
    materialUnsupportedClaims: 0, requiredResiduals: "Apply frozen literal checks unchanged and report them separately. Require substantive case-specific residuals and exact expected structured axes. Apply existing human criteria to literal-only findings." },
  stopConditions: ["Before dispatch: digest, fixture, schedule, cap, reservation or accounting mismatch, or next reservation over ceiling.",
    "After dispatch: transport, receipt, safety, incomplete/ambiguous/invalid structured output, would-be stopping coercion or conclusion validator rejection. Preserve evidence and holds and stop immediately.",
    "Ordinary semantic and frozen literal misses remain evidence. No retries or automatic resume."],
  accounting: "Use the exact body SHA and stable attempt ID in the original workspace journal; reserve before dispatch, settle once from validated provider usage, block duplicate bodies and attempts, carry only the historical GI-03 hold.",
  fingerprints: Object.fromEntries(files.map(file => [file, sha(readFileSync(file))])),
  cases: caseInputs.map(({ fixture, expected, sourceFingerprint }) => ({ ...fixture, expected, sourceFingerprint })),
  slots: slots.map(slot => ({ ...slot, plan: { ...slot.plan, approvedCeilingNanoUsd } })),
};
const output = join(reports, approvalId);
mkdirSync(output, { recursive: true, mode: 0o700 });
const bytes = JSON.stringify(manifest, null, 2) + "\n";
writeFileSync(join(output, "manifest.json"), bytes, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ sha256: sha(bytes), maximumNanoUsd, approvedCeilingNanoUsd, mockDispatches, providerDispatches: 0 }));
