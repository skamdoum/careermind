/* eslint-disable @typescript-eslint/no-explicit-any -- In-memory Supabase and CommonJS module boundaries only. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { investigationOutputText as selectFinal } from "../../lib/openai/investigation-output";
import { usageStoreDouble } from "../tests/usage-store-double";
import { goldenCases } from "./plan-recommendations/cases";
import { loadDotEnvLocal } from "./env";
import { EvaluationRequestJournal, trackedEvaluationFetch, evaluationResponseReservation, PHASE5, phase5Caps, PHASE5A, phase5aCaps } from "./ambiguous-requests";

const [mode, approval, ...extra] = process.argv.slice(2);
const phase5a = mode === "--verify-5a" || mode === "--live-5a";
const live = mode === "--live" || mode === "--live-5a";
const runId = phase5a ? PHASE5A : PHASE5;
const caps = phase5a ? phase5aCaps : phase5Caps;
assert.ok(!extra.length && (live ? /^[a-f0-9]{64}$/.test(approval ?? "") : (mode === "--verify" || mode === "--verify-5a") && approval === undefined));
const root = realpathSync(process.cwd());
assert.equal(realpathSync(new URL(".", import.meta.url)), join(root, "scripts/eval"));
const reports = join(root, "scripts/eval/reports");
const destination = join(reports, runId);
const sha = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const fixture = read(join(reports, "pr17-phase1-quality-luna-full-v2/live/manifest.json")).cases[0];
assert.equal(fixture.id, "GI-01-strong-hidden-evidence");
assert.equal(sha(readFileSync(fixture.fixture)), fixture.fixtureSha256);
const resume = readFileSync(fixture.resume, "utf8");
assert.equal(sha(resume), fixture.resumeSha256);
assert.equal(Buffer.byteLength(resume), 1049);
assert.ok(sha(fixture.fileId) === "0db67829e02b98ea135806354cb2fc4b5f458ab8a1ed241b8401cf81df8e26bf");
const target = read(fixture.fixture).target;
const jobs = [
  "Company: Cedar Metrics. Senior Product Manager, Growth Analytics. Own the experimentation reporting roadmap, prioritize funnel analytics investments, and demonstrate quantified adoption outcomes. Partner with engineering and design. Prior ownership of randomized holdout experiments is mandatory.",
  "Company: Pine Systems. Principal Platform Product Manager. Own cross-organization developer API strategy, SDK versioning and developer ecosystem investments. External platform ownership is mandatory.",
];
const plans = ["full-incomplete", "edited-capability", "unknown-resume"].map(id => goldenCases.find(c => c.id === id)!);
const slots = phase5a ? [1,2,3].flatMap(n => ["analysis-file-" + n, "analysis-text-" + n]) : ["analysis-file", "analysis-text", "compare-growth", "compare-platform", ...plans.map(p => p.id), "insights", "strategy"];
const model = "gpt-6-luna";
const ceiling = 500_000_000;
const inputBound = 71_680;
const journal = new EvaluationRequestJournal(root);
const history = journal.phase5Preflight(runId);
const exposure = history.reduce((n, r) => n + (r.settlement?.accountedNanoUsd ?? r.holdNanoUsd), 0);
assert.equal(exposure, phase5a ? 74_485_500 : 64_253_250);
const bound = caps.reduce((n, cap) => n + evaluationResponseReservation(model, inputBound, cap), 0);
function checkBudget(used: number) {
  assert.ok(Number.isSafeInteger(used) && used >= 0 && used + bound <= ceiling, "Insufficient Phase 5 budget");
}
checkBudget(exposure);
assert.ok(!existsSync(destination), "Phase 5 output directory already exists");
const network = globalThis.fetch.bind(globalThis);
const require = createRequire(import.meta.url);
const user = "11111111-1111-4111-8111-111111111111", profile = "22222222-2222-4222-8222-222222222222";
const file = "33333333-3333-4333-8333-333333333333";
const owner = { user_id: user, career_profile_id: profile };
let rows: Record<string, any[]> = {};
const db = {
  auth: { getUser: async () => ({ data: { user: { id: user, is_anonymous: false } }, error: null }) },
  from(table: string) {
    const filters: Record<string, unknown> = {};
    const data = () => (rows[table] ?? []).filter(r => Object.entries(filters).every(([k,v]) => r[k] === v));
    let inserted: any;
    const q: any = {
      select: () => q, eq(k: string, v: unknown) { filters[k] = v; return q; },
      maybeSingle: async () => ({ data: data()[0] ?? null, error: null }),
      insert(value: any) {
        inserted = { id: table + "-synthetic", ...value };
        (rows[table] ??= []).push(inserted);
        return q;
      },
      single: async () => ({ data: inserted, error: null }),
      then: (resolve: (v: unknown) => void) => resolve({ data: data(), count: data().length, error: null }),
    };
    return q;
  },
};
const store = usageStoreDouble(() => db);
const original = (Module as any)._load;
const log = console.log;
// Never expose the approved attachment ID via the analysis route's debug output.
console.log = () => {};
const existingKey = process.env.OPENAI_API_KEY;
process.env.OPENAI_LOG = "off";
process.env.OPENAI_API_KEY = "offline-only";
process.env.OPENAI_BASE_URL = "https://api.openai.com/v1";
process.env.OPENAI_GENERATION_MODEL = model;
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "offline-only";
let dispatch: typeof fetch = async () => { throw Error("No active slot"); };
globalThis.fetch = Object.assign(((url, init) => dispatch(url, init)) as typeof fetch, { Response });
(Module as any)._load = function(name: string, ...args: unknown[]) {
  if (name === "server-only") return {};
  if (/supabase\/server(?:\.ts)?$/.test(name)) return { createClient: async () => db };
  if (/supabase\/admin(?:\.ts)?$/.test(name)) return { supabaseAdmin: {
    storage: { from: () => ({ download: async () => ({ data: new Blob([resume]), error: null }) }) },
  } };
  if (name === "./store.server") return store;
  if (name === "./telemetry") return { recordProviderMeasurement: async () => {}, linkAnalysisMeasurement: async () => {} };
  if (name.endsWith("/ai-usage/guard")) return { ...original.call(this, name, ...args),
    aiFile: async (_client: unknown, attachment: File) => {
      assert.equal(sha(await attachment.text()), fixture.resumeSha256);
      return { id: fixture.fileId };
    } };
  return original.call(this, name, ...args);
};
const analyze = require("../../app/api/analyze/route").POST;
const compare = require("../../app/api/compare/route").POST;
const narratives = [require("../../app/api/insights/narrative/route").GET, require("../../app/api/strategy/narrative/route").GET];
const { generatePlanAssessment } = require("../../lib/gap-investigation/evaluate-plan-recommendation");
const { validateRecommendation, AssessmentError } = require("../../lib/gap-investigation/plan-recommendation");
(Module as any)._load = original;
const mock = (i: number) => {
  if (phase5a) return read(join(reports, PHASE5, "analysis-text.json")).data.result;
  if (i < 2) return { positioning_summary: "Senior Growth Analytics PM", core_verdict: "Borderline", signals: [], gaps: [],
    role_requirements: ["Roadmap", "Adoption", "Randomized holdout experiments"].map(requirement =>
      ({ requirement, importance: "high", evidence_level: "none", evidence: [], assessment: "not_met" })),
    plan: { next_best_action: "Document decisions.", tasks: [] } };
  if (i < 4) return { company_name: i === 2 ? "Cedar Metrics" : "Pine Systems", core_verdict: "Borderline", reasoning: "Synthetic", score: 6-i };
  if (i < 7) return {
    grounding: [{ evidence_id: "e1", quote: plans[i-4].input.evidence[0].claim }],
    assessed_dimensions: { underlying_capability: i === 5 ? "not_demonstrated" : "demonstrated",
      resume_evidence: ["partial","does_not_demonstrate","unknown"][i-4], target_role_fit: i === 5 ? "does_not_meet" : "meets" },
    matches: i === 4 ? [{ task_id: "t1", coverage_reason: "Documents decisions and impact." }] : [],
    remaining_need: i === 5 ? "Acquire ownership" : null,
    proposed_task: i === 5 ? { title: "Own a decision", description: "Seek roadmap ownership.", task_type: "strategy" } : null,
    rationale: "Synthetic assessment", outcome: ["FULL_MATCH","NO_MATCH","INSUFFICIENT_EVIDENCE"][i-4],
  };
  return i === 7 ? { career_summary: "Leadership", coaching_insight: "Explain scope.", recommended_focus: "Scope" }
    : { target_positioning: "Leadership", strategic_direction: "Clarify scope.", where_to_focus: ["A","B","C"],
        where_to_avoid: ["D","E","F"], positioning_tradeoffs: ["G","H","I"], narrative_to_tell: "I lead teams.", risks: ["J","K"] };
};
function checkVerdict(result: any) {
  assert.equal(result.core_verdict, "Below Bar", "Unexpected mandatory qualification verdict");
  const gates = result.role_requirements.filter((r: any) => /hold[- ]?out/i.test(r.requirement));
  assert.equal(gates.length, 1, "Missing or ambiguous holdout requirement");
  const gate = gates[0];
  assert.ok(gate.importance === "gating" && gate.evidence_level === "none" &&
    gate.assessment === "not_met" && gate.evidence.length === 0, "Unsupported holdout assessment");
  assert.ok(!/borderline|strong hire/i.test(result.positioning_summary), "Check summary for conflicting verdict");
}
if (phase5a) {
  const prior = (kind: string) => read(join(reports, PHASE5, "analysis-" + kind + ".json")).data.result;
  assert.throws(() => checkVerdict(prior("file")), /Unexpected mandatory/);
  const valid = prior("text");
  checkVerdict(valid);
  assert.throws(() => checkVerdict({ ...valid, positioning_summary: "Borderline" }), /conflicting/);
  const invalid = prior("text");
  invalid.role_requirements.find((r: any) => /holdout/i.test(r.requirement)).evidence_level = "direct";
  assert.throws(() => checkVerdict(invalid), /Unsupported/);
}
const save = (name: string, value: unknown) => writeFileSync(join(destination, name + ".json"),
  JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" });
const fingerprints: string[] = [];
const sizes: number[] = [];
const dryBodies: string[] = [];
let key = "";
async function run(ledger: EvaluationRequestJournal, paid: boolean) {
  rows = { profiles: [{ id: user, active_career_profile_id: profile }], career_profiles: [{ id: profile, user_id: user }],
    resumes: [{ id: file, ...owner, file_name: "GI-01.txt", mime_type: "text/plain", file_path: user + "/GI-01.txt" }] };
  let calls = 0, allowed = -1;
  const holds = ledger.unresolved();
  dispatch = async (url, init) => {
    assert.ok(typeof init?.body === "string" && calls <= allowed && calls < slots.length, "Unexpected request");
    const i = calls++, request = JSON.parse(init.body);
    const attemptId = runId + ":" + i;
    assert.equal(request.text.format.strict, true);
    assert.match(request.instructions, /Do not emit commentary/);
    assert.equal(JSON.stringify(request.input).includes(fixture.fileId), phase5a ? i % 2 === 0 : i === 0);
    if (phase5a) {
      const prompt = request.input[0].content[0].text;
      assert.match(prompt, /JD explicitly requires a qualification as mandatory.*nor an accepted equivalent.*core_verdict MUST be "Below Bar"/);
      assert.match(prompt, /overrides any preference for Borderline/);
      assert.match(prompt, /Do not apply this override to partial evidence, preferred qualifications or inferred requirements/);
      assert.match(prompt, /core_verdict and the closing fit statement in positioning_summary agree/);
      assert.match(prompt, /Strong Hire must remain reachable/);
    }
    const body = JSON.stringify({ ...request, store: false, service_tier: "default", metadata: { cm_eval_slot: sha(attemptId).slice(0,32) } });
    const fingerprint = sha(body);
    if (!paid) { dryBodies.push(body); fingerprints.push(fingerprint); sizes.push(Buffer.byteLength(body)); }
    else assert.ok(fingerprints[i] === fingerprint, "Request changed after dry run");
    const start = performance.now();
    const downstream: typeof fetch = async (endpoint, options) => {
      if (paid) return network(endpoint, options);
      return Response.json({ id: "resp_phase5_mock_" + i, model, status: "completed", service_tier: "default",
        output: ["commentary", "final_answer"].map(phase => ({ type: "message", role: "assistant", status: "completed", phase,
          content: [{ type: "output_text", text: phase === "commentary" ? "Checking." : JSON.stringify(mock(i)) }] })),
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } });
    };
    const headers = new Headers(init.headers);
    if (paid) headers.set("authorization", "Bearer " + key);
    const response = await trackedEvaluationFetch(ledger, { approvalId: runId, attemptId, fingerprint, model,
      deadlineMs: 60000, outputTokenCap: caps[i], inputTokenUpperBound: inputBound,
      approvedCeilingNanoUsd: ceiling, preserveLegacyHold: true }, downstream)(url, { ...init, headers, body });
    const receipt = await response.clone().json();
    if (paid) save("receipt-" + i, { slot: slots[i], latencyMs: performance.now()-start, receipt });
    assert.equal(receipt.status, "completed");
    assert.ok(!/\s{512}/.test(JSON.stringify(receipt.output).replaceAll("\\n","\n")));
    if (!phase5a && (i === 2 || i === 3)) {
      const final = selectFinal(receipt, request.text.format.schema);
      assert.ok(final, "Invalid comparison result");
      const row = JSON.parse(final);
      assert.ok(row.company_name === (i === 2 ? "Cedar Metrics" : "Pine Systems"), "Comparison identity mismatch");
      assert.ok(!row.reasoning.includes(i === 2 ? "Pine Systems" : "Cedar Metrics"), "Cross-job leakage");
    }
    return response;
  };
  const post = (body: unknown) => new Request("http://localhost/api/test", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const i of phase5a ? slots.keys() : [0,1]) {
    allowed = i;
    const response = await analyze(post({ ...(i % 2 ? { resumeText: resume } : { resume_id: file }),
      jobDescription: jobs[0], targetRole: target.role, targetLevel: target.level }));
    const result = await response.json();
    if (paid) save(slots[i], result);
    assert.ok(response.ok && result.success && calls === i+1, "Analysis failed");
    assert.equal(rows.analyses[i].raw_json._careermind_resume_source.kind, i % 2 ? "text" : "stored");
    assert.ok(!/2\.4x|18%|8%|\bquarterly bets\b/i.test(JSON.stringify(result.data.result)), "Unexpected interview facts");
    if (phase5a) checkVerdict(result.data.result);
  }
  if (phase5a) {
    dispatch = async () => { throw Error("Schedule is closed"); };
    assert.equal(calls, 6);
    assert.deepEqual(ledger.unresolved(), holds);
    return;
  }
  allowed = 3;
  const batch = await compare(post({ resumeText: resume, jobDescriptions: jobs }));
  const comparison = await batch.json();
  if (paid) save("compare", comparison);
  assert.ok(batch.ok && comparison.data.length === 2 && calls === 4);
  assert.deepEqual(comparison.data.map((r: any) => r.company_name).sort(), ["Cedar Metrics", "Pine Systems"]);
  assert.ok(comparison.data[0].score >= comparison.data[1].score);
  for (const [index, scenario] of plans.entries()) {
    allowed = index+4;
    const output = await generatePlanAssessment(scenario.input, { unmeteredEvaluation: true });
    if (paid) save(scenario.id, output);
    if (index === 2) {
      assert.equal(output.assessed_dimensions.resume_evidence, "unknown");
      assert.equal(output.outcome, "INSUFFICIENT_EVIDENCE");
      assert.throws(() => validateRecommendation(scenario.input, output),
        e => e instanceof AssessmentError && (e as Error & {code:string}).code === "insufficient_grounding");
    } else {
      assert.equal(validateRecommendation(scenario.input, output).outcome, scenario.expected);
      assert.notEqual(output.assessed_dimensions.resume_evidence, "demonstrates");
      if (index === 1) assert.notEqual(output.assessed_dimensions.underlying_capability, "demonstrated");
    }
  }
  rows.analyses = [1,2].map(id => ({ ...owner, id, raw_json: { signals: [{ signal_name: "Leadership", score: 4 }], gaps: [{ gap_title: "Scope" }] } }));
  for (const [index, get] of narratives.entries()) {
    allowed = index+7;
    const first = await (await get()).json();
    if (paid) save(slots[allowed], first);
    assert.ok(first.success && first.cached === false && calls === allowed+1);
    const second = await (await get()).json();
    assert.ok(second.cached === true && calls === allowed+1);
    assert.deepEqual(first.data, second.data);
  }
  dispatch = async () => { throw Error("Schedule is closed"); };
  assert.equal(calls, 9);
  assert.deepEqual(ledger.unresolved(), holds);
}
const temp = mkdtempSync(join(tmpdir(), "cm-phase5-"));
try {
  checkBudget(ceiling - bound);
  assert.throws(() => checkBudget(ceiling - bound + 1), /Insufficient/);
  assert.throws(() => checkBudget(ceiling), /Insufficient/);
  const isolated = new EvaluationRequestJournal(temp);
  writeFileSync(isolated.file, JSON.stringify({ version: 1, attempts: history }), { mode: 0o600, flag: "wx" });
  await run(isolated, false);
  const mockRows = read(isolated.file).attempts.slice(history.length);
  assert.equal(mockRows.length, slots.length);
  assert.ok(mockRows.every((r: any, i: number) => r.fingerprint === fingerprints[i] &&
    r.settlement?.accountedNanoUsd === evaluationResponseReservation(model, 100, 50)));
  assert.throws(() => isolated.phase5Preflight(runId), /already started/);
  // Fault injection is confined to the disposable journal and an in-memory HTTP 500.
  const seed = (attempts: unknown[]) => writeFileSync(isolated.file, JSON.stringify({ version: 1, attempts }));
  const plan = (i: number) => ({ approvalId: runId, attemptId: runId + ":" + i, fingerprint: fingerprints[i],
    model, deadlineMs: 60000, outputTokenCap: caps[i], inputTokenUpperBound: inputBound,
    approvedCeilingNanoUsd: ceiling, preserveLegacyHold: true as const });
  let faultCalls = 0;
  const failure: typeof fetch = async () => { faultCalls++; return new Response(null, { status: 500 }); };
  const attempt = (i: number, changes = {}, body = dryBodies[i]) =>
    trackedEvaluationFetch(new EvaluationRequestJournal(temp), { ...plan(i), ...changes }, failure)(
      "https://api.openai.com/v1/responses", { method: "POST", body });
  seed([...history, mockRows[0]]);
  await assert.rejects(attempt(0), /outside/i);
  await assert.rejects(attempt(2), /outside/i);
  seed(history.slice(0,-1));
  await assert.rejects(attempt(0), /reviewed/);
  if (phase5a) {
    for (const hold of history.filter(row => !row.settlement)) {
      seed(history.filter(row => row !== hold));
      await assert.rejects(attempt(0), /reviewed|Unreliable evaluation journal/);
    }
    seed(history.map(row => row.approvalId === PHASE5 ?
      { ...row, settlement: { ...row.settlement, accountedNanoUsd: 0 } } : row));
    await assert.rejects(attempt(0), /reviewed|Unreliable evaluation journal/);
  }
  seed(history);
  await assert.rejects(attempt(0, { approvedCeilingNanoUsd: ceiling+1 }), /outside/i);
  await assert.rejects(attempt(0, { outputTokenCap: 4096 }), /differs/);
  await assert.rejects(attempt(0, { inputTokenUpperBound: inputBound - 1 }), /outside/i);
  await assert.rejects(attempt(0, { preserveLegacyHold: false }), /outside/i);
  await assert.rejects(attempt(0, { model: "gpt-4.1" }), /differs/);
  const changed = dryBodies[0] + " ";
  await assert.rejects(attempt(0, { fingerprint: sha(changed) }, changed), /differs/);
  assert.equal(faultCalls, 0);
  await assert.rejects(attempt(0), /unconfirmed/);
  await assert.rejects(attempt(1), /Unresolved/);
  assert.equal(faultCalls, 1);
  assert.equal(isolated.unresolved().length, 3);
  assert.throws(() => isolated.phase5Preflight(runId), /already started/);
} finally { rmSync(temp, { recursive: true, force: true }); }

const sources = [
  "scripts/eval/phase5-luna.mts", "scripts/eval/ambiguous-requests.ts", "scripts/eval/env.ts",
  "scripts/eval/plan-recommendations/cases.ts", "scripts/tests/usage-store-double.ts",
  "app/api/analyze/route.ts", "app/api/compare/route.ts", "app/api/insights/narrative/route.ts", "app/api/strategy/narrative/route.ts",
  "lib/gap-investigation/evaluate-plan-recommendation.ts", "lib/gap-investigation/plan-recommendation.ts",
  "lib/ai-usage/provider.ts", "lib/ai-usage/guard.ts", "lib/openai/investigation-output.ts", "lib/openai/models.ts",
  "lib/resumes/source.server.ts", "lib/db/taxonomy.ts", "lib/resumes/source.ts", "lib/resumes/download.server.ts", "lib/resumes/authorization.ts",
  "lib/compare/input.ts", "lib/compare/resume.server.ts", "lib/db/career-profiles.ts", "lib/gap-investigation/saved.ts",
  "package-lock.json",
];
const schedule = { approvalId: runId, slots, fingerprints, sizes, model, ceiling, exposure, inputBound, phase5Caps: caps, bound };
const digest = sha(JSON.stringify([schedule, fixture, sha(JSON.stringify(history)), sources.map(p => [p, sha(readFileSync(p))])]));
log({ mode, digest, mockCalls: fingerprints.length, cacheHits: phase5a ? 0 : 2, sizes, exposure, bound, remaining: ceiling-exposure-bound });
if (live) {
  assert.equal(approval, digest, "Approval digest mismatch");
  if (existingKey) process.env.OPENAI_API_KEY = existingKey;
  else delete process.env.OPENAI_API_KEY;
  loadDotEnvLocal(root);
  key = process.env.OPENAI_API_KEY ?? "";
  assert.ok(key && key !== "offline-only", "Missing provider credential");
  journal.phase5Preflight(runId);
  mkdirSync(destination, { mode: 0o700 });
  save("schedule", { ...schedule, digest });
  try {
    await run(journal, true);
    const entries = read(journal.file).attempts.filter((r: any) => r.approvalId === runId);
    assert.ok(entries.length === slots.length && entries.every((r: any) => r.settlement?.kind === "validated_response"));
    const spend = entries.reduce((n: number, r: any) => n + r.settlement.accountedNanoUsd, 0);
    assert.ok(spend + exposure <= ceiling);
    const result = { liveCalls: entries.length, spendNanoUsd: spend, cacheHits: phase5a ? 0 : 2, pendingSemanticReview: true };
    save("summary", result);
    log(result);
  } catch (error) {
    save("stopped", { error: error instanceof Error ? error.name : "unknown", outstanding: journal.unresolved().length });
    throw new Error("Phase 5 stopped. Inspect private receipts and journal before any further action.");
  }
} else log({ liveCalls: 0 });
