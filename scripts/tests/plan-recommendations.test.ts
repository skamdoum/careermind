import { structuredResponse } from "./structured-response";
import { usageStoreDouble } from "./usage-store-double";
/* eslint-disable @typescript-eslint/no-explicit-any -- Network-boundary doubles only; production reader/evaluator/validator/route/UI execute unchanged. */
import assert from "node:assert/strict";
import { createRequire, default as Module } from "node:module";
import { test } from "node:test";
import { normalizeEvidence, validateRecommendation } from "../../lib/gap-investigation/plan-recommendation";
import { goldenCases } from "../eval/plan-recommendations/cases";

const require = createRequire(import.meta.url);
let client: any, output: any, providerCalls = 0, providerOptions: any, providerRequest: any;
class Provider {
  constructor(options: unknown) { providerOptions = options; }
  responses = { create: async (request: any) => { providerCalls++; providerRequest = request; return structuredResponse(typeof output === "function" ? output() : output); } };
}
const loader = (Module as any)._load;
(Module as any)._load = function(name: string, ...args: unknown[]) {
  if (/(?:ai-usage\/|\.\/)store\.server(?:\.ts)?$/.test(name)) return usageStoreDouble(()=>client);
  if (name === "server-only") return {};
  if (name === "openai") return Provider;
  if (/lib\/supabase\/server(?:\.ts)?$/.test(name)) return { createClient: async () => client };
  if (/lib\/supabase\/admin(?:\.ts)?$/.test(name)) throw new Error("Read-only evaluator must not import admin client");
  return loader.call(this, name, ...args);
};
const { POST } = require("../../app/api/gap-investigations/[id]/action-plan-recommendation/route.ts");
(Module as any)._load = loader;
const React = require("react"), { renderToStaticMarkup } = require("react-dom/server");
const { default: Section, RecommendationResult } = require("../../app/dashboard/gap-investigations/[id]/plan-recommendation.tsx");
let db: Record<string, any[]>, queries: string[], failTable: string | null;
const baseInput = goldenCases[0].input;
const review = (task_id: string, coverage = "direct") => ({
  task_id, coverage, coverage_reason: coverage === "unrelated" ? "Separate deliverable" : "Documents ownership decisions and outcomes",
});
const extraWork = () => ({ need: "Clarify integration boundaries", task: {
  title: "Check scope", description: "Identify any cross-team API integration decisions.", task_type: "story",
} });
function model() {
  return { work_status: "actionable", task_review: [review("t1")], uncovered_work: null,
    rationale: "Existing task covers documentation without establishing resolution.",
    grounding: [{ evidence_id: "e1", quote: baseInput.evidence[0].claim }] };
}
function reset() {
  providerCalls = 0; queries = []; failTable = null; output = model();
  db = {
    profiles: [{ id: "owner", active_career_profile_id: "profile" }], career_profiles: [{ id: "profile", user_id: "owner" }],
    gap_investigations: [{ id: "inv", user_id: "owner", career_profile_id: "profile", status: "concluded", seed_analysis_id: "analysis", context_snapshot: { target: baseInput.target, gap: { gap_title: baseInput.finding.title } }, ...baseInput.finding.reported_dimensions, residual_gap: baseInput.finding.reported_residual_gap }],
    analyses: [{ id: "analysis", user_id: "owner", career_profile_id: "profile", raw_json: { role_requirements: baseInput.target.requirements.map(requirement => ({ requirement, evidence: ["Unconfirmed old assessment"], assessment: "met" })) } }],
    plans: [{ id: "p1", analysis_id: "analysis", user_id: "owner" }],
    plan_tasks: baseInput.plans[0].tasks.map(task => ({ ...task, user_id: "owner" })),
    gap_investigation_evidence: [{ id: "e1", investigation_id: "inv", user_id: "owner", user_status: "confirmed", user_edit: null, claim: baseInput.evidence[0].claim, source_type: "user" }],
  };
  client = { auth: { getUser: async () => ({ data: { user: { id: "owner" } }, error: null }) }, from: (table: string) => {
    queries.push(table); const filters: Array<(row: any) => boolean> = []; let range = [0, Infinity];
    const run = () => ({ data: structuredClone((db[table] ?? []).filter(row => filters.every(filter => filter(row))).sort((a,b) => a.id.localeCompare(b.id)).slice(range[0], range[1] + 1)), error: failTable === table ? { message: "outage" } : null });
    const q: any = { select: () => q, eq: (k: string, v: unknown) => { filters.push(row => row[k] === v); return q; }, in: (k: string, v: unknown[]) => { filters.push(row => v.includes(row[k])); return q; }, order: () => q, range: (a: number,b: number) => { range=[a,b]; return q; }, maybeSingle: async () => { const result=run(); return { ...result, data: result.data[0] ?? null }; }, then: (resolve: any,reject: any) => Promise.resolve(run()).then(resolve,reject) };
    // Deliberately no insert/update/delete/RPC methods: any write fails the test.
    return q;
  } };
}
const invoke = () => POST(new Request("http://localhost/api/recommend", { method: "POST", body: JSON.stringify({ plan_id: "foreign", profile_id: "foreign", evidence: ["invented"] }) }), { params: Promise.resolve({ id: "inv" }) });

test("session auth is required before data reads or AI", async () => {
  reset(); client.auth.getUser = async () => ({ data: { user: null }, error: null }); assert.equal((await invoke()).status,401); assert.equal(queries.length,0); assert.equal(providerCalls,0);
});
for (const field of ["user_id","career_profile_id","status","seed_analysis_id"]) test(`investigation rejects invalid ${field} without AI`,async()=>{
  reset(); db.gap_investigations[0][field] = field === "status" ? "active" : field === "seed_analysis_id" ? null : "foreign";
  assert.ok([404,409].includes((await invoke()).status)); assert.equal(providerCalls,0);
});
for (const kind of ["missing-pointer","foreign-profile","missing-seed","foreign-seed","other-profile-seed"]) test(`scope fails closed: ${kind}`,async()=>{
  reset();
  if(kind === "missing-pointer") db.profiles[0].active_career_profile_id=null;
  if(kind === "foreign-profile") db.career_profiles[0].user_id="other";
  if(kind === "missing-seed") db.analyses=[];
  if(kind === "foreign-seed") db.analyses[0].user_id="other";
  if(kind === "other-profile-seed") db.analyses[0].career_profile_id="other";
  assert.equal((await invoke()).status,409); assert.equal(providerCalls,0);
});
test("only exact seed-analysis owned plans/tasks are read, including done tasks and all plans",async()=>{
  reset(); db.plan_tasks[0].status="done";
  db.plans.push({ id:"p2",analysis_id:"analysis",user_id:"owner" },{id:"foreign-plan",analysis_id:"analysis",user_id:"other"},{id:"other-analysis-plan",analysis_id:"different-analysis",user_id:"owner"});
  db.plan_tasks.push({...db.plan_tasks[0],id:"t2",plan_id:"p2"},{...db.plan_tasks[0],id:"foreign-task",user_id:"other"},{...db.plan_tasks[0],id:"other-task",plan_id:"other-analysis-plan"});
  output.task_review.push(review("t2", "supporting"));
  const before=JSON.stringify(db); const response=await invoke(); assert.equal(response.status,200);
  const result=(await response.json()).data; assert.equal(result.matches[0].task_id,"t1");assert.equal(result.matches[0].status,"done"); assert.equal(result.matches[0].plan_id,"p1");
  const sent=JSON.parse(providerRequest.input[1].content); assert.deepEqual(sent.plans.map((p:any)=>p.id),["p1","p2"]);
  const serialized=JSON.stringify(sent);for(const term of ["foreign-task","foreign-plan","other-analysis-plan","other-task","Unconfirmed old assessment"])assert.ok(!serialized.includes(term));
  assert.equal(JSON.stringify(db),before); assert.equal(providerOptions.maxRetries,0); assert.equal(providerOptions.timeout,60000);
});
test("edited text replaces the old claim; old dimensions/residual and pending/rejected evidence never reach the model",async()=>{
  reset(); db.gap_investigation_evidence[0].user_status="edited";db.gap_investigation_evidence[0].claim="SUPERSEDED CLAIM";db.gap_investigation_evidence[0].user_edit=baseInput.evidence[0].claim;
  db.gap_investigation_evidence.push({...db.gap_investigation_evidence[0],id:"pending",user_status:"pending",user_edit:null,claim:"UNCONFIRMED CLAIM"},{...db.gap_investigation_evidence[0],id:"rejected",user_status:"rejected",user_edit:null,claim:"REJECTED CLAIM"});
  assert.equal((await invoke()).status,200);const sent=JSON.parse(providerRequest.input[1].content);
  assert.equal(sent.finding.reported_dimensions,null);assert.equal(sent.finding.reported_residual_gap,null);
  for(const term of ["SUPERSEDED CLAIM","UNCONFIRMED CLAIM","REJECTED CLAIM"])assert.ok(!JSON.stringify(sent).includes(term));
});
test("no validated evidence and empty edited claims return explicit grounding errors before AI",async()=>{
  for(const invalid of ["pending","edited"]) {reset();db.gap_investigation_evidence[0].user_status=invalid;db.gap_investigation_evidence[0].user_edit="";const response=await invoke();assert.equal(response.status,422);assert.equal((await response.json()).error,"insufficient_grounding");assert.equal(providerCalls,0);}
});
test("missing/empty plans produce a read-only no-match proposal",async()=>{
  for(const missing of [true,false]) { reset();if(missing)db.plans=[];else db.plan_tasks=[];output={...model(),task_review:[],uncovered_work:extraWork()};
    const response=await invoke();assert.equal(response.status,200);assert.equal((await response.json()).data.plan_availability,missing?"missing":"empty"); }
});
test("source changes during generation reject stale output",async()=>{
  reset();output=()=>{db.plan_tasks[0].status="done";return model();};const response=await invoke();assert.equal(response.status,409);assert.equal((await response.json()).error,"assessment_stale");
});
test("database errors fail closed before provider work",async()=>{reset();failTable="plans";assert.equal((await invoke()).status,503);assert.equal(providerCalls,0);});

for (const outcome of ["FULL_MATCH", "PARTIAL_MATCH", "NO_MATCH", "NO_ACTION_NEEDED"]) test("server derives " + outcome, () => {
  const resolved = outcome === "NO_ACTION_NEEDED";
  const input = resolved ? goldenCases.find(c => c.id === "nothing-remains")!.input : baseInput;
  const raw = { ...model(), grounding: [{ evidence_id: "e1", quote: input.evidence[0].claim }],
    work_status: resolved ? "resolved" : "actionable",
    task_review: [review("t1", resolved || outcome === "NO_MATCH" ? "unrelated" : "direct")],
    uncovered_work: ["PARTIAL_MATCH","NO_MATCH"].includes(outcome) ? extraWork() : null };
  const result = validateRecommendation(input, raw);
  assert.equal(result.outcome, outcome);
  assert.equal(result.investigation_id, "inv");
  assert.match(result.source_hash, /^[a-f0-9]{64}$/);
  assert.equal(result.remaining_need, raw.uncovered_work?.need ?? null);
  assert.deepEqual(result.proposed_task, raw.uncovered_work?.task ?? null);
});
const badCases = {
  foreignTask: { task_review: [review("foreign")] },
  duplicate: { task_review: [review("t1"), review("t1")] },
  missing: { task_review: [] },
  foreignEvidence: { grounding: [{ evidence_id: "foreign", quote: baseInput.evidence[0].claim }] },
  invented: { grounding: [{ evidence_id: "e1", quote: "Invented achievement" }] },
  noCitations: { grounding: [] },
  unplanned: { task_review: [review("t1", "unrelated")] },
  forgedStatus: { task_review: [{ ...review("t1"), status: "done" }] },
  unknownCoverage: { task_review: [review("t1", "maybe")] },
  forgedOutcome: { outcome: "FULL_MATCH" },
  regrade: { assessed_dimensions: { resume_evidence: "does_not_demonstrate" } },
  legacyReview: { proposal_review: [] },
  inventedPlan: { plan_id: "attacker" },
  incompleteWork: { uncovered_work: { need: "Show ownership" } },
  resolvedWithMatch: { work_status: "resolved" },
  resolvedWithProposal: { work_status: "resolved", task_review: [review("t1","unrelated")], uncovered_work: extraWork() },
  unresolvedFinding: { work_status: "resolved", task_review: [review("t1","unrelated")] },
};
for (const [name, change] of Object.entries(badCases)) test("rejects " + name, () => {
  assert.throws(() => validateRecommendation(baseInput, { ...model(), ...change }), { code: "invalid_assessment" });
});
test("normalizer excludes pending/rejected and cannot fall back from blank edited text",()=>{
  assert.deepEqual(normalizeEvidence([{id:"e",claim:"Original",user_status:"edited",user_edit:"Corrected text",source_type:"user"},{id:"p",claim:"Not established",user_status:"pending",user_edit:null,source_type:"user"}]),[{id:"e",claim:"Corrected text",source_type:"user"}]);
  assert.throws(()=>normalizeEvidence([{id:"e",claim:"Original",user_status:"edited",user_edit:"",source_type:"user"}]));
});
test("UI initially makes no request and exposes no accept or mutation controls",()=>{
  let calls=0;const prior=globalThis.fetch;globalThis.fetch=(async()=>{calls++;throw new Error("No auto generation");}) as typeof fetch;
  try {const html=renderToStaticMarkup(React.createElement(Section,{investigationId:"inv"}));assert.match(html,/Check existing actions/);assert.match(html,/Action Plan has not been modified/);assert.ok(!html.includes("Accept"));assert.equal(calls,0);}finally{globalThis.fetch=prior;}
});
test("result UI shows actual done status without declaring the gap resolved",()=>{
  const input=structuredClone(baseInput);input.plans[0].tasks[0].status="done";const result=validateRecommendation(input,model());
  const html=renderToStaticMarkup(React.createElement(RecommendationResult,{result}));assert.match(html,/Done/);assert.match(html,/does not establish that the career gap is resolved/);assert.ok(!html.includes("Suggested task:"));
});

test("incomplete target context fails with a grounding error before AI",async()=>{
  reset();db.analyses[0].raw_json.role_requirements=null;const response=await invoke();assert.equal(response.status,422);assert.equal(providerCalls,0);
});
test("shortened or spliced quotations are not accepted as verbatim support",()=>{
  const raw=model();raw.grounding[0].quote="I independently owned an API product roadmap ... measured adoption outcome.";
  assert.throws(()=>validateRecommendation(baseInput,raw));
});
test("fully satisfied dimensions cannot return a full-match result instead of no-action",()=>{
  const input = goldenCases.find(c => c.id === "nothing-remains")!.input;
  assert.throws(() => validateRecommendation(input, { ...model(), grounding: [{ evidence_id: "e1", quote: input.evidence[0].claim }] }));
});
test("bounded evaluator rejects oversized inputs without provider work",async()=>{
  reset();db.gap_investigation_evidence[0].claim="x".repeat(61000);const response=await invoke();assert.equal(response.status,413);assert.equal(providerCalls,0);
});
test("all task pages are included, not only the first response page",async()=>{
  reset();db.plan_tasks.push(...Array.from({length:101},(_,index)=>({...db.plan_tasks[0],id:`extra-${index}`})));
  output.task_review = db.plan_tasks.map(task => review(task.id));
  assert.equal((await invoke()).status,200);assert.equal(JSON.parse(providerRequest.input[1].content).plans[0].tasks.length,102);
});

test("task status never enters model input, but server returns the current status",async()=>{
  reset();db.plan_tasks[0].status="done";const response=await invoke();assert.equal(response.status,200);
  const sent=JSON.parse(providerRequest.input[1].content);assert.equal(sent.plans[0].tasks[0].status,undefined);assert.equal((await response.json()).data.matches[0].status,"done");
});
test("empty task set requires an uncovered deliverable for actionable work", async () => {
  reset(); db.plans = [];
  output = { ...model(), task_review: [], uncovered_work: extraWork() };
  assert.equal((await invoke()).status, 200);
  assert.equal(JSON.parse(providerRequest.input[1].content).plans.length, 0);
  assert.throws(() => validateRecommendation({ ...baseInput, plans: [] }, model()));
});

test("endpoint rejects invalid/unsupported model output without returning a recommendation",async()=>{
  reset();output={...model(),task_review:[review("another-analysis-task")]};
  const response=await invoke(),body=await response.json();assert.equal(response.status,502);assert.equal(body.error,"invalid_assessment");assert.equal(body.data,undefined);
});
test("provider failures are sanitized and perform no database writes",async()=>{
  reset();const before=JSON.stringify(db);output=()=>{throw new Error("sensitive provider details");};
  const response=await invoke(),body=await response.json();assert.equal(response.status,503);assert.ok(!JSON.stringify(body).includes("sensitive"));assert.equal(JSON.stringify(db),before);
});

test("FV-005F accepts full coverage with exclusions and exposes only contributing tasks", () => {
  const input = goldenCases.find(c => c.id === "combined-coverage")!.input;
  const ids = input.plans.flatMap(p => p.tasks.map(t => t.id));
  const raw = { ...model(), task_review: [review(ids[0]), review(ids[1], "unrelated")] };
  const result = validateRecommendation(input, raw);
  assert.equal(result.outcome, "FULL_MATCH");
  assert.deepEqual(result.matches.map(m => m.task_id), [ids[0]]);
  assert.equal(result.proposed_task, null);
  assert.ok(!("task_review" in result));
  assert.throws(() => validateRecommendation(input, { ...raw, grounding: [{ evidence_id: "e1", quote: "Separate deliverable" }] }));
});

test("edited capability shortfall cannot be relabeled as resolved while proposing development", () => {
  const input = goldenCases.find(c => c.id === "edited-capability")!.input;
  const raw = { ...model(), task_review: [review("t1","unrelated")], grounding: [{ evidence_id: "e1", quote: input.evidence[0].claim }],
    uncovered_work: { need: "Acquire ownership", task: { title: "Own a decision", description: "Seek roadmap ownership.", task_type: "strategy" } } };
  assert.equal(validateRecommendation(input, raw).outcome, "NO_MATCH");
  assert.throws(() => validateRecommendation(input, { ...raw, work_status: "resolved" }));
});

function directResumeFixture() {
  reset();
  const answer = db.gap_investigation_evidence[0];
  Object.assign(answer, { user_status: "edited", user_edit: "I owned API compatibility decisions." });
  db.gap_investigations[0].resume_evidence = "demonstrates";
  const resume = { ...answer, id: "document", source_type: "resume", evidence_level: "direct",
    claim: "Owned the product roadmap and release decisions. API ownership is omitted.",
    user_status: "confirmed", user_edit: null };
  db.gap_investigation_evidence.push(resume);
  output = { ...model(), grounding: [{ evidence_id: answer.id, quote: answer.user_edit },
    { evidence_id: resume.id, quote: "Owned the product roadmap and release decisions." }] };
  return resume;
}

test("FV-005C an answer edit preserves only a supported broad document reference", async () => {
  directResumeFixture();
  assert.equal((await invoke()).status, 200);
  const sent = JSON.parse(providerRequest.input[1].content);
  assert.deepEqual(sent.finding.reported_dimensions, { underlying_capability: null, resume_evidence: "demonstrates", target_role_fit: null });
  assert.deepEqual(sent.finding.direct_resume_ids, ["document"]);
  assert.equal(sent.finding.reported_residual_gap, null);
  assert.ok(!JSON.stringify(sent).includes(baseInput.evidence[0].claim));
});

for (const status of ["pending", "rejected", "edited"]) test(`FV-005C ${status} résumé source cannot anchor a historical rating`, async () => {
  const resume = directResumeFixture();
  Object.assign(resume, { user_status: status, user_edit: status === "edited" ? "I contributed research only." : null });
  output.grounding.pop();
  output.work_status = "insufficient_evidence";
  assert.equal((await invoke()).status, 422);
  const sent = JSON.parse(providerRequest.input[1].content);
  assert.deepEqual(sent.finding.direct_resume_ids, []);
  assert.equal(sent.finding.reported_dimensions, null);
  assert.ok(!JSON.stringify(sent).includes(resume.claim));
  assert.equal(sent.evidence.length, status === "edited" ? 2 : 1);
});

test("FV-005F conflicting evidence abstains and missing direct citation fails validation", async () => {
  directResumeFixture();
  output.work_status = "insufficient_evidence";
  const conflict = await invoke();
  assert.equal(conflict.status, 422);
  assert.equal((await conflict.json()).error, "insufficient_grounding");
  assert.equal(providerCalls, 1);
  directResumeFixture();
  output.grounding.pop();
  assert.equal((await invoke()).status, 502);
  assert.equal(providerCalls, 1);
});

test("FV-005E complementary coverage needs no extra task and a proposal must account for every other task", () => {
  const input = goldenCases.find(row => row.id === "combined-coverage")!.input;
  const tasks = input.plans.flatMap(p => p.tasks);
  const task_review = tasks.map(t => review(t.id, "supporting"));
  const result = validateRecommendation(input, { ...model(), task_review });
  assert.equal(result.outcome, "FULL_MATCH");
  assert.equal(result.matches.length, 2);
  const partial = { ...model(), task_review, uncovered_work: extraWork() };
  assert.equal(validateRecommendation(input, partial).outcome, "PARTIAL_MATCH");
  assert.throws(() => validateRecommendation(input, { ...partial, task_review: task_review.slice(1) }));
  for (const task of tasks) {
    const renamed = { ...extraWork().task, description: task.description!.toUpperCase() + "!" };
    assert.throws(() => validateRecommendation(input, { ...partial, uncovered_work: { need: "Extra", task: renamed } }), { code: "invalid_assessment" });
  }
});

test("FV-005C/E seven-claim rehearsal recognizes joint coverage and exposes only incremental work", async () => {
  directResumeFixture();
  const claims = [
    "I managed developer API versions.",
    "The resume lists REST tools.",
    "The resume describes a platform launch.",
    "The resume mentions scale tradeoffs.",
    "The resume describes a product rollout.",
  ];
  for (const [index, claim] of claims.entries()) {
    db.gap_investigation_evidence.push({ id: "extra" + index, investigation_id: "inv", user_id: "owner",
      user_status: "confirmed", source_type: index ? "resume" : "user", claim, user_edit: null });
  }
  const titles = ["Document API ownership", "Prepare a cross-team strategy case", "Describe retrieval work", "Show developer onboarding"];
  db.plan_tasks = titles.map((title, index) => ({ ...db.plan_tasks[0], id: "t" + index, title, description: title }));
  output.task_review = [review("t0"), review("t1", "supporting"), review("t2", "supporting"), review("t3", "unrelated")];
  output.uncovered_work = extraWork();
  output.rationale = "The resume establishes product ownership. The API example and two supporting tasks leave integration policy unclear.";
  const saved = JSON.stringify(db);
  const response = await invoke();
  assert.equal(response.status, 200);
  const result = (await response.json()).data;
  assert.equal(providerCalls, 1);
  assert.equal(providerOptions.maxRetries, 0);
  assert.equal(providerRequest.model, "gpt-6-luna");
  assert.equal(providerRequest.reasoning.effort, "none");
  assert.equal(providerRequest.max_output_tokens, 2400);
  assert.deepEqual(providerRequest.text.format.schema.required, ["grounding", "work_status", "task_review", "uncovered_work", "rationale"]);
  assert.match(providerRequest.input[0].content, /Do not regrade/);
  const sent = JSON.parse(providerRequest.input[1].content);
  assert.equal(sent.evidence.length, 7);
  assert.equal(sent.plans[0].tasks.length, 4);
  assert.equal(result.matches.length, 3);
  assert.equal(result.proposed_task.title, output.uncovered_work.task.title);
  assert.ok(!("task_review" in result));
  assert.equal(JSON.stringify(db), saved);
});

test("FV-005F reproduces the previous four-task coverage pattern without a second candidate verdict", async () => {
  directResumeFixture();
  db.plan_tasks = ["Document API ownership", "Build a strategy case", "Clarify retrieval experience", "Describe onboarding"]
    .map((title, index) => ({ ...db.plan_tasks[0], id: "t" + index, title, description: title }));
  output.task_review = db.plan_tasks.map((task, i) => review(task.id, i ? "unrelated" : "direct"));
  output.rationale = "The existing task covers documenting API decisions. Broader integration scope remains uncertain.";
  const before = JSON.stringify(db);
  const response = await invoke();
  const { data } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.outcome, "FULL_MATCH");
  assert.deepEqual(data.matches.map((task: { task_id: string }) => task.task_id), ["t0"]);
  assert.equal(data.proposed_task, null);
  assert.equal(data.remaining_need, null);
  assert.equal("assessed_dimensions" in data, false);
  assert.equal(JSON.stringify(db), before);
  assert.equal(providerCalls, 1);
});
