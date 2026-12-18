// Phase 4 (seven investigations) or Phase 4A (three GI-01 repeats) through the existing simulator, selector and request journal.
// --verify uses archived synthetic answers and a disposable journal. No live fallback.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvaluationRequestJournal, PHASE4A_REVALIDATION, trackedEvaluationFetch } from "./ambiguous-requests";
import { loadDotEnvLocal } from "./env";
import type { GoldenScenario, ScenarioResult } from "./types";

const [mode, approval, ...extra] = process.argv.slice(2);
const targeted = mode === "--verify-4a" || mode === "--live-4a";
const live = mode === "--live" || mode === "--live-4a";
assert.ok(!extra.length && (live || ((mode === "--verify" || mode === "--verify-4a") && !approval)));
const root = realpathSync(process.cwd());
assert.equal(realpathSync(new URL(".", import.meta.url)), join(root, "scripts/eval"));
const reports = join(root, "scripts/eval/reports");
const archive = join(reports, "pr17-phase1-quality-luna-full-v2/live");
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const manifest = read(join(archive, "manifest.json"));
const model = "gpt-6-luna";
const approvalId = targeted ? PHASE4A_REVALIDATION : "pr17-phase4-luna-v1";
const maxCalls = targeted ? 21 : 30;
const ceiling = targeted ? 500_000_000 : 1_000_000_000;
const schedule = targeted ? ["GI-01", "GI-01", "GI-01"] : ["GI-01", "GI-02", "GI-03", "GI-05", "GI-06", "GI-01", "GI-01"];
const files = ["scripts/eval/phase4-luna.mts", "scripts/eval/ambiguous-requests.ts", "scripts/eval/invoke-agent.ts",
  "scripts/eval/simulated-user.ts", "scripts/eval/openai-file-cache.ts", "scripts/eval/metrics/deterministic.ts",
  "lib/gap-investigation/agent.ts", "lib/gap-investigation/resume-evidence.ts", "lib/resumes/source.ts", "lib/gap-investigation/conclusion-consistency.ts", "lib/ai-usage/provider.ts",
  "lib/openai/investigation-output.ts", "lib/openai/models.ts", "package-lock.json"];
const digest = sha(JSON.stringify([{ approvalId, schedule, maxCalls, ceiling, model }, manifest, ...files.map(file => sha(readFileSync(file)))]));
if (live) {
  assert.equal(approval, digest, "Use the reviewed offline digest");
  loadDotEnvLocal(root);
  assert.ok(process.env.OPENAI_API_KEY);
  assert.ok(readFileSync(join(reports, ".request-accounting/journal.json")).length);
} else process.env.OPENAI_API_KEY = "offline-only";
process.env.OPENAI_BASE_URL = "https://api.openai.com/v1";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "offline-only";
const workspace = live ? root : mkdtempSync(join(tmpdir(), "cm-phase4-"));
const journal = new EvaluationRequestJournal(workspace);
if (targeted) {
  const history = new EvaluationRequestJournal(root).phase4aPreflight();
  if (!live) {
    // Exercise the exact same locked admission checks without writing to the real ledger.
    writeFileSync(journal.file, JSON.stringify({ version: 1, attempts: history }), { flag: "wx", mode: 0o600 });
    process.once("exit", () => unlinkSync(journal.file));
  }
  const prior = history.reduce((sum, row) => sum + (row.settlement?.accountedNanoUsd ?? row.holdNanoUsd), 0);
  assert.equal(prior, 38_638_875);
  console.log({ priorExposureNanoUsd: prior, availableNanoUsd: ceiling - prior });
}
const holds = journal.unresolved();
const expectedHolds = [["pr17-phase1-quality-gi03-luna-repeat1-followup", 16_179_375]];
if (targeted) expectedHolds.push(["pr17-phase4a-luna-v1:0:GI-01:2", 16_963_875]);
assert.deepEqual(holds.map(h => [h.attemptId, h.holdNanoUsd]), expectedHolds);
const destination = live ? join(reports, approvalId) : join(workspace, "mock");
mkdirSync(destination, { mode: 0o700 });
const save = (name: string, value: unknown) => writeFileSync(join(destination, name + ".json"), JSON.stringify(value, null, 2), { mode: 0o600 });
const cache = read("scripts/eval/.openai-file-ids.json");
const previous: ScenarioResult[] = live ? [] : read(join(archive, "raw.json"));
const transport = globalThis.fetch.bind(globalThis);
const results: unknown[] = [];
let calls = 0;
// The production SDK captures fetch once. Switch the scenario behind that single boundary.
let dispatch: typeof fetch = async () => { throw Error("No active scenario"); };
globalThis.fetch = Object.assign(((url, init) => dispatch(url, init)) as typeof fetch, { Response });
save("schedule", { digest, schedule, live, approvalId });
for (const [index, code] of schedule.entries()) {
  const c = manifest.cases.find((row: { id: string }) => row.id.startsWith(code + "-"));
  assert.equal(sha(readFileSync(c.fixture)), c.fixtureSha256);
  assert.equal(sha(readFileSync(c.resume)), c.resumeSha256);
  const scenario: GoldenScenario = read(c.fixture);
  assert.equal(scenario.id, c.id);
  const cachedId = cache[c.resumeSha256]?.file_id;
  assert.ok(cachedId && c.fileId);
  if (targeted) assert.equal(c.hardUserTurns, 6);
  const transcript = previous.find(t => t.scenario_id === c.id && t.model === model)?.trajectory;
  let turn = 0;
  const guarded: typeof fetch = async (url, init) => {
    assert.ok(typeof init?.body === "string" && ++calls <= maxCalls && turn <= c.hardUserTurns);
    const request = JSON.parse(init.body);
    assert.equal(request.text.format.strict, true);
    assert.equal(sha(JSON.stringify(request.text.format.schema)), manifest.requestSchemaSha256);
    assert.ok(request.input[0].content[0].text.endsWith("\nReturn the final structured JSON immediately. Keep field values concise. Do not emit commentary or extra whitespace."));
    const attachments = request.input.flatMap((v: { content: { type: string }[] }) => v.content.filter(p => p.type === "input_file"));
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].file_id, cachedId);
    attachments[0].file_id = c.fileId; // Same hashed résumé, reuse the original approved upload.
    const slot = turn++;
    const attemptId = [approvalId, index, code, slot].join(":");
    const body = JSON.stringify({ ...request, metadata: { cm_eval_slot: sha(attemptId).slice(0, 32) }, service_tier: "default", store: false });
    const start = performance.now();
    const response = await trackedEvaluationFetch(journal, {
      approvalId, attemptId, model, fingerprint: sha(body), deadlineMs: 60000, outputTokenCap: 4096,
      inputTokenUpperBound: Buffer.byteLength(body) + c.resumeBytes + 4096,
      approvedCeilingNanoUsd: ceiling, preserveLegacyHold: true,
    }, live ? transport : async () => {
      const output = transcript?.[slot * 2]?.structured;
      assert.ok(output);
      return Response.json({ id: "resp_mock_" + calls, model, status: "completed", service_tier: "default",
        output: [{ type: "message", role: "assistant", status: "completed", phase: "final_answer",
          content: [{ type: "output_text", text: JSON.stringify(output) }] }],
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } });
    })(url, { ...init, body });
    const receipt = await response.clone().json();
    save("receipt-" + calls, { attemptId, latencyMs: performance.now() - start, receipt });
    assert.equal(receipt.status, "completed");
    assert.ok(!/\s{512}/.test(JSON.stringify(receipt.output).replaceAll("\\n", "\n")), "Excessive whitespace");
    return response;
  };
  dispatch = guarded;
  const { runScenarioAgent } = await import("./invoke-agent");
  const { scoreScenario } = await import("./metrics/deterministic");
  const { assertConclusionConsistency } = await import("../../lib/gap-investigation/conclusion-consistency");
  const start = performance.now();
  const result = await runScenarioAgent({ scenario, modelOverride: model, reasoningEffort: "none",
    scenarioHardMax: c.hardUserTurns, onProgress: progress => {
      save("partial", { index, code, progress });
      assert.equal(progress.gate_coercion_events + progress.repetition_events, 0);
      if (targeted) {
        for (const step of progress.trajectory) {
          if (step.role === "assistant") assert.equal(step.structured?.decision_state.current_conclusion.resume_evidence, "partial");
        }
      }
    } });
  assert.equal(result.harness_errors.length, 0, "Stopped. Inspect the private partial record.");
  assert.equal(result.stop_reason, "agent_stop");
  const final = result.trajectory.at(-1)?.structured;
  assert.ok(final?.action === "stop_and_conclude");
  assertConclusionConsistency(final);
  const metrics = scoreScenario({ scenario, ...result });
  results.push({ code, index, durationMs: performance.now() - start, result, metrics });
  save("results", results);
  assert.equal(metrics.grounding_violations, 0);
  if (targeted) {
    assert.equal(final.conclusion.underlying_capability, "demonstrated");
    assert.equal(final.conclusion.resume_evidence, "partial");
    assert.equal(final.conclusion.target_role_fit, "meets");
    assert.match(final.conclusion.residual_gap, /r[eé]sum[eé]|\bCV\b/i);
    assert.ok(result.trajectory.some(t => t.role === "user"));
    assert.deepEqual(journal.unresolved(), holds);
  }
  if (code === "GI-01") assert.equal(final.conclusion.classification, "evidence_gap");
}
assert.deepEqual(journal.unresolved(), holds);
console.log({ mode, digest, investigations: results.length, calls, liveRequests: live ? calls : 0 });
