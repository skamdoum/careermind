import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { investigationOutputText } from "../../lib/openai/investigation-output";
import { conclusionConsistencyIssues } from "../../lib/gap-investigation/conclusion-consistency";
import { EvaluationRequestJournal, evaluationResponseReservation, trackedEvaluationFetch } from "./ambiguous-requests";
import { loadDotEnvLocal } from "./env";
import { reconstructInvestigationRequest } from "./reconstruct-followup";

const [mode] = process.argv.slice(2);
assert.ok(mode === "--mock" || mode === "--live");
const live = mode === "--live";
const root = process.cwd();
const reports = join(root, "scripts/eval/reports");
const source = join(reports, "pr17-phase1-quality-luna-full-v2");
const approvalId = "pr17-gi01-luna-reliability-smoke";
const ceiling = 210_000_000;
const legacy = 16_179_375;
const endpoint = "https://api.openai.com/v1/responses";
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
assert.equal(sha(readFileSync("scripts/tests/fixtures/luna-gi01-commentary-incomplete.json")),
  "eb2bd03c5e25ae0e7703e0751a898519babb7938de70a6603a9373f7f5320cae");
const priorManifest = readFileSync(join(source, "manifest.json"));
assert.equal(sha(priorManifest), "b0a83cd798d9d5bc6e82e9f7d14d61170836fe6553e451b4edcfa83d5dc56c4b");
const fixture = JSON.parse(priorManifest.toString()).cases[0];
assert.equal(sha(readFileSync(fixture.fixture)), fixture.fixtureSha256);
assert.equal(sha(readFileSync(fixture.resume)), fixture.resumeSha256);
const original = new EvaluationRequestJournal(root);
const state = read(original.file);
const oldId = `pr17-phase1-quality-luna-full-v2:${fixture.id}:gpt-6-luna:2:trajectory:2`;
const old = state.attempts.find((row: { attemptId: string }) => row.attemptId === oldId);
assert.ok(old?.settlement);
const prefix = read(join(source, "live/partial.json")).progress.trajectory;
const base = await reconstructInvestigationRequest(
  prefix.filter((t: { role: string }) => t.role === "assistant").map((t: { structured: never }) => t.structured),
  prefix.filter((t: { role: string }) => t.role === "user").map((t: { content: string }) => t.content),
);
assert.ok(Array.isArray(base.input));
const input = structuredClone(base.input);
let attachments = 0;
for (const item of input) {
  if (!("content" in item) || !Array.isArray(item.content)) continue;
  for (const part of item.content) if (part.type === "input_file") {
    assert.equal(part.file_id, "file-reconstructed-placeholder");
    part.file_id = fixture.fileId;
    attachments++;
  }
}
assert.equal(attachments, 1);
const schema = base.text?.format;
assert.ok(schema?.type === "json_schema" && schema.strict);
const originalBody = JSON.stringify({ ...base, input, metadata: { cm_eval_slot: sha(oldId).slice(0, 32) },
  service_tier: "default", store: false });
assert.equal(sha(originalBody), old.fingerprint, "Reconstructed request must match the failed dispatch");
const slots = Array.from({ length: 6 }, (_, index) => {
  const arm = index % 2 ? "B" : "A";
  const attemptId = `${approvalId}:${arm}:${Math.floor(index / 2) + 1}`;
  const messages = structuredClone(input);
  if (arm === "A") {
    const system = messages[0];
    assert.ok("role" in system && system.role === "system" && Array.isArray(system.content));
    const part = system.content[0];
    assert.equal(part.type, "input_text");
    if (part.type !== "input_text") throw new Error("Missing system text");
    part.text += "\nReturn the final structured JSON immediately. Keep field values concise. Do not emit commentary or extra whitespace.";
  }
  const outputTokenCap = arm === "A" ? 4096 : 8192;
  const body = JSON.stringify({ ...base, input: messages, max_output_tokens: outputTokenCap,
    metadata: { cm_eval_slot: sha(attemptId).slice(0, 32) }, service_tier: "default", store: false });
  const inputTokenUpperBound = Buffer.byteLength(body) + fixture.resumeBytes + 4096;
  const plan = { model: "gpt-6-luna" as const, fingerprint: sha(body), approvalId, attemptId, deadlineMs: 60_000,
    inputTokenUpperBound, outputTokenCap, approvedCeilingNanoUsd: ceiling, preserveLegacyHold: true as const };
  return { arm, body, plan, holdNanoUsd: evaluationResponseReservation(plan.model, inputTokenUpperBound, outputTokenCap) };
});
const maximum = slots.reduce((sum, slot) => sum + slot.holdNanoUsd, legacy);
assert.ok(maximum <= ceiling);
assert.deepEqual(original.unresolved().map(row => row.holdNanoUsd), [legacy]);
assert.ok(!state.attempts.some((row: { approvalId: string }) => row.approvalId === approvalId));
const area = join(reports, approvalId);
mkdirSync(area, { recursive: true, mode: 0o700 });
const manifest = JSON.stringify({ approvalId, ceiling, legacy, maximum, originalFingerprint: old.fingerprint, slots }, null, 2) + "\n";
const manifestPath = join(area, "manifest.json");
const originalFetch = globalThis.fetch.bind(globalThis);
const options = (slot: typeof slots[number], key?: string) => ({
  method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: slot.body,
});

if (!live) {
  const scratch = mkdtempSync(join(tmpdir(), "cm-gi01-smoke-"));
  try {
    const mock = new EvaluationRequestJournal(scratch);
    let dispatches = 0;
    const first = slots[0];
    const impossible = { ...first.plan, approvedCeilingNanoUsd: first.holdNanoUsd + legacy - 1 };
    const sample = read("scripts/tests/fixtures/luna-gi01-completed.json");
    const dispatch: typeof fetch = async (_, init) => {
      assert.ok(new Headers(init?.headers).get("x-client-request-id"));
      return Response.json({ ...sample, id: `resp_mock_${++dispatches}`, service_tier: "default" });
    };
    await assert.rejects(trackedEvaluationFetch(mock, impossible, dispatch)(endpoint, options(first)), /remaining evaluation authorization/);
    assert.equal(dispatches, 0);
    for (const slot of slots) {
      const response = await trackedEvaluationFetch(mock, slot.plan, dispatch)(endpoint, options(slot));
      assert.ok(investigationOutputText(await response.json(), schema.schema));
    }
    assert.equal(dispatches, 6);
    await assert.rejects(trackedEvaluationFetch(mock, first.plan, dispatch)(endpoint, options(first)), /already dispatched/);
    assert.equal(dispatches, 6);
    assert.deepEqual(mock.unresolved().map(row => row.holdNanoUsd), [legacy]);
    writeFileSync(manifestPath, manifest, { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ manifestSha256: sha(manifest), maximum, holds: slots.map(slot => slot.holdNanoUsd), mockDispatches: dispatches }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
} else {
  assert.equal(readFileSync(manifestPath, "utf8"), manifest);
  assert.equal(process.argv[3], sha(manifest), "Live smoke requires the verified manifest digest");
  loadDotEnvLocal(root);
  const key = process.env.OPENAI_API_KEY;
  assert.ok(key, "Missing OpenAI API credentials");
  const destination = join(area, "live");
  mkdirSync(destination, { mode: 0o700 });
  const rows: Record<string, unknown>[] = [];
  const checkpoint = () => writeFileSync(join(destination, "results.json"), JSON.stringify(rows, null, 2), { mode: 0o600 });
  try {
    for (const slot of slots) {
      const row: Record<string, unknown> = { arm: slot.arm, attemptId: slot.plan.attemptId, cap: slot.plan.outputTokenCap };
      rows.push(row);
      const started = performance.now();
      try {
        const response = await trackedEvaluationFetch(original, slot.plan, originalFetch)(endpoint, options(slot, key));
        row.httpStatus = response.status;
        const receipt = await response.json();
        row.receipt = receipt;
        row.status = receipt.status;
        row.phases = receipt.output?.map((item: { type: string; phase?: string; status?: string }) =>
          ({ type: item.type, phase: item.phase, status: item.status }));
        const usage = receipt.usage;
        const detail = usage.input_tokens_details;
        const cached = detail?.cached_tokens ?? 0;
        const cacheWrites = detail?.cache_write_tokens ?? 0;
        const w30 = detail?.cache_write_tokens_details?.ttl_30m_tokens ?? 0;
        const w12 = detail?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
        assert.ok([cached, cacheWrites, w30, w12].every(value => Number.isSafeInteger(value) && value >= 0));
        assert.equal(cacheWrites, w30 + w12);
        assert.ok(cached + cacheWrites <= usage.input_tokens);
        row.estimatedUsd = ((usage.input_tokens - cached - cacheWrites) * 0.1 + cached * 0.01 +
          w30 * 0.125 + w12 * 0.25 + usage.output_tokens * 0.5) / 1e6;
        const selected = investigationOutputText(receipt, schema.schema);
        row.selector = selected ? "accepted" : "rejected";
        assert.ok(selected, `Structured output rejected (${receipt.status}, ${receipt.incomplete_details?.reason ?? "no reason"})`);
        // Fixed-turn smoke never repairs outputs. A would-be server coercion
        // is a safety stop, so consistency is checked on finalized output only.
        const output = JSON.parse(selected);
        row.action = output.action;
        assert.ok(output.action !== "ask_question" || output.decision_state.would_next_question_change_conclusion,
          "Output would require stopping-gate coercion");
        row.validatorIssues = conclusionConsistencyIssues(output);
        assert.deepEqual(row.validatorIssues, [], "Conclusion validator rejected output");
        row.accepted = true;
      } finally {
        row.latencyMs = performance.now() - started;
        checkpoint();
      }
    }
  } catch (error) {
    rows.at(-1)!.error = error instanceof Error ? error.message : "Unknown smoke failure";
    checkpoint();
    console.error(rows.at(-1)!.error);
    process.exitCode = 1;
  }
}
