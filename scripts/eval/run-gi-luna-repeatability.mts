import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { investigationOutputText } from "../../lib/openai/investigation-output";
import { conclusionConsistencyIssues } from "../../lib/gap-investigation/conclusion-consistency";
import { EvaluationRequestJournal, evaluationResponseReservation, trackedEvaluationFetch } from "./ambiguous-requests";
import { loadDotEnvLocal } from "./env";

const root = process.cwd();
const approval = "pr17-gi-luna-repeatability-v1";
const approvedHash = "3c5560f1ede7c32886a7175ec418d9ad6901ec63c2e3d4f6ed31b5b9442730ca";
const area = join(root, "scripts/eval/reports", approval);
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const bytes = readFileSync(join(area, "manifest.json"));
assert.equal(hash(bytes), approvedHash);
const manifest = JSON.parse(bytes.toString());
const ceiling = 170_000_000;
const carry = 16_179_375;
const endpoint = "https://api.openai.com/v1/responses";
assert.equal(manifest.approvalId, approval);
assert.equal(manifest.approvedCeilingNanoUsd, ceiling);
assert.equal(manifest.carriedGi03NanoUsd, carry);
assert.equal(manifest.endpoint, endpoint);
for (const [path, fingerprint] of Object.entries(manifest.fingerprints)) {
  assert.equal(hash(readFileSync(path)), fingerprint, path);
}
const journal = new EvaluationRequestJournal(root);
const pending = journal.unresolved();
assert.equal(pending.length, 1);
assert.equal(pending[0].attemptId, "pr17-phase1-quality-gi03-luna-repeat1-followup");
assert.equal(pending[0].holdNanoUsd, carry);
const previous = JSON.parse(readFileSync(journal.file, "utf8")).attempts as {
  approvalId: string; fingerprint: string; settlement?: object;
}[];
assert.ok(!previous.some(row => row.approvalId === approval));
const sequence = [1, 2, 3].flatMap(repeat => ["GI-01", "GI-05", "GI-06"].map(scenario => ({ scenario, repeat })));
assert.equal(manifest.maximumRequests, 9);
assert.deepEqual([manifest.retries, manifest.uploads, manifest.judges, manifest.metadataRequests], [0, 0, 0, 0]);
assert.equal(new Set(manifest.slots.map((slot: { plan: { fingerprint: string } }) => slot.plan.fingerprint)).size, 9);
for (const fixture of manifest.cases) {
  assert.equal(hash(readFileSync(fixture.fixture)), fixture.fixtureSha256);
  const resume = readFileSync(fixture.resume);
  assert.equal(hash(resume), fixture.resumeSha256);
  assert.equal(resume.length, fixture.resumeBytes);
  assert.ok(previous.some(row => row.settlement && row.fingerprint === fixture.sourceFingerprint));
}
assert.equal(manifest.slots.length, sequence.length);
let maximum = carry;
for (const [index, { scenario, repeat }] of sequence.entries()) {
  const model = "gpt-6-luna";
  const slot = manifest.slots[index];
  const { plan } = slot;
  assert.ok(slot.scenario.startsWith(scenario + "-"));
  assert.equal(slot.repeat, repeat);
  assert.equal(plan.attemptId, `${approval}:${scenario}:${repeat}`);
  assert.equal(plan.approvalId, approval);
  assert.equal(plan.model, model);
  assert.equal(plan.approvedCeilingNanoUsd, ceiling);
  assert.equal(plan.preserveLegacyHold, true);
  assert.equal(plan.deadlineMs, 60_000);
  assert.equal(plan.outputTokenCap, 4096);
  assert.equal(hash(slot.body), plan.fingerprint);
  const fixture = manifest.cases.find((item: { id: string }) => item.id === slot.scenario);
  assert.ok(fixture);
  assert.equal(plan.inputTokenUpperBound, Buffer.byteLength(slot.body) + fixture.resumeBytes + 4096);
  const body = JSON.parse(slot.body);
  assert.equal(body.model, model);
  assert.deepEqual(body.reasoning, { effort: "none" });
  assert.equal(body.service_tier, "default");
  assert.equal(body.store, false);
  assert.deepEqual(body.metadata, { cm_eval_slot: hash(plan.attemptId).slice(0, 32) });
  assert.deepEqual(body.input.flatMap((message: { content: { type: string; file_id?: string }[] }) =>
    message.content.flatMap(part => part.type === "input_file" ? [part.file_id] : [])), [fixture.fileId]);
  assert.equal(body.max_output_tokens, 4096);
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.text.format.strict, true);
  const reservation = evaluationResponseReservation(plan.model, plan.inputTokenUpperBound, plan.outputTokenCap);
  assert.equal(reservation, slot.holdNanoUsd);
  maximum += reservation;
}
assert.equal(maximum, manifest.maximumNanoUsd);
assert.ok(maximum <= ceiling);

assert.deepEqual(process.argv.slice(2), process.argv[2] === "--verify" ? ["--verify"] : ["--live", approvedHash]);
if (process.argv[2] === "--verify") {
  console.log(JSON.stringify({ verified: true, maximum, plannedCalls: sequence.length }));
  process.exit(0);
}

loadDotEnvLocal(root);
const key = process.env.OPENAI_API_KEY;
assert.ok(key, "Missing API credentials");
const destination = join(area, "live");
mkdirSync(destination, { mode: 0o700 });
const rows: Record<string, unknown>[] = [];
const save = () => writeFileSync(join(destination, "results.json"), JSON.stringify(rows, null, 2) + "\n", { mode: 0o600 });
try {
  for (const { scenario, repeat, plan, body } of manifest.slots) {
    const row: Record<string, unknown> = { scenario, repeat, model: plan.model, attemptId: plan.attemptId };
    rows.push(row);
    save();
    const started = performance.now();
    try {
      const response = await trackedEvaluationFetch(journal, plan, fetch)(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body,
      });
      row.httpStatus = response.status;
      row.providerRequestId = response.headers.get("x-request-id");
      const receipt = await response.json();
      row.receipt = receipt;
      const usage = receipt.usage;
      const detail = usage.input_tokens_details;
      const cached = detail?.cached_tokens ?? 0;
      const writes = detail?.cache_write_tokens ?? 0;
      const w30 = detail?.cache_write_tokens_details?.ttl_30m_tokens ?? 0;
      const w12 = detail?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
      assert.ok([cached, writes, w30, w12].every(value => Number.isSafeInteger(value) && value >= 0));
      assert.equal(writes, w30 + w12);
      assert.ok(cached + writes <= usage.input_tokens);
      row.estimatedUsd = ((usage.input_tokens - cached - writes) * 0.1 + cached * 0.01 +
        w30 * 0.125 + w12 * 0.25 + usage.output_tokens * 0.5) / 1e6;
      const selected = investigationOutputText(receipt, JSON.parse(body).text.format.schema);
      row.selector = selected ? "accepted" : "rejected";
      assert.ok(selected, `Structured output rejected (${receipt.status}, ${receipt.incomplete_details?.reason ?? "no reason"})`);
      const output = JSON.parse(selected);
      row.output = output;
      assert.ok(output.action !== "ask_question" || output.decision_state.would_next_question_change_conclusion,
        "Output would require stopping-gate coercion");
      const issues = conclusionConsistencyIssues(output);
      row.validatorIssues = issues;
      assert.deepEqual(issues, [], "Conclusion validator rejected output");
      row.accepted = true;
    } finally {
      row.latencyMs = performance.now() - started;
      save();
    }
  }
} catch (error) {
  rows.at(-1)!.error = error instanceof Error ? error.message : "Unknown run failure";
  save();
  console.error(rows.at(-1)!.error);
  process.exitCode = 1;
}
