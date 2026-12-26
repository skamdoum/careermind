import { usageStoreDouble } from "./usage-store-double";
/* eslint-disable @typescript-eslint/no-explicit-any -- Network and React-hook boundaries only; real readers, handlers and components run. */
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { existingActiveProfile, readSavedInvestigations, readSavedAnswerCounts, investigationsForGap } from "../../lib/gap-investigation/saved";

const require = createRequire(import.meta.url);
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
let client: any, db: Record<string, any[]>, failure: string | null, calls: number, writes: number, agentFailure: boolean;
let navigations: string[] = [];
let answerReads: Array<{ columns: string; userId: unknown; role: unknown; ids: unknown[]; offset: number }> = [];
const load = (Module as any)._load;
(Module as any)._load = function(name: string, ...args: unknown[]) {
  if (/(?:ai-usage\/|\.\/)store\.server(?:\.ts)?$/.test(name)) return usageStoreDouble(()=>client);
  if (name === "server-only") return {};
  if (/lib\/supabase\/server(?:\.ts)?$/.test(name)) return { createClient: async () => client };
  if (/lib\/supabase\/admin(?:\.ts)?$/.test(name)) return { supabaseAdmin: { from: (table: string) => client.from(table) } };
  if (/gap-investigation\/agent(?:\.ts)?$/.test(name)) return {
    assertAgentInputSize:()=>{},
    AGENT_MODEL_NAME: "test",
    uploadResumeFileForInvestigation: async () => { calls++; throw new Error("Unexpected upload"); },
    runAgentTurn: async () => { calls++; if (agentFailure) throw new Error("Fixture agent failure"); return { action: "ask_question", next_question: "Saved first question", candidate_evidence: [] }; },
  };
  if (name === "next/navigation") return { useRouter: () => ({ push: (url: string) => navigations.push(url) }), redirect: (url: string) => { throw new Error(`redirect:${url}`); } };
  return load.call(this, name, ...args);
};
const { RESUME_SOURCE_KEY, textSource } = require("../../lib/resumes/source.server.ts");
const { POST } = require("../../app/api/gap-investigations/route.ts");
const { GET } = require("../../app/api/gap-investigations/[id]/route.ts");
const { PATCH: approveEvidence } = require("../../app/api/gap-investigations/[id]/evidence/route.ts");
const { PATCH: reviewEvidence } = require("../../app/api/gap-investigations/[id]/evidence/[eid]/route.ts");
const { default: DetailPage } = require("../../app/dashboard/gap-investigations/[id]/page.tsx");
const { default: AnalysisPage } = require("../../app/dashboard/[id]/page.tsx");
// Hook stub lets us invoke the actual click callback twice before a rerender.
// This is not browser hydration coverage; JSX rendering still uses real React.
(Module as any)._load = function(name: string, ...args: unknown[]) {
  if (name === "next/navigation") return { useRouter: () => ({ push: (url: string) => navigations.push(url) }) };
  if (name === "react") return { ...React, useRef: (value: unknown) => ({ current: value }), useState: (value: unknown) => [value, () => {}] };
  return load.call(this, name, ...args);
};
// AnalysisPage has already cached this module with real hooks. Reload only it.
delete require.cache[require.resolve("../../app/dashboard/[id]/investigate-gap-button.tsx")];
const { default: Button } = require("../../app/dashboard/[id]/investigate-gap-button.tsx");
let effects: Array<() => void> = [];
let hookValues: any[] = [], hookIndex = 0;
(Module as any)._load = function(name: string, ...args: unknown[]) {
  if (name === "react") return { ...React,
    useState: (initial: unknown) => { const index = hookIndex++; if (!(index in hookValues)) hookValues[index] = initial; return [hookValues[index], (value: any) => { hookValues[index] = typeof value === "function" ? value(hookValues[index]) : value; }]; },
    useRef: (initial: unknown) => { const index = hookIndex++; hookValues[index] ??= { current: initial }; return hookValues[index]; },
    useEffect: (effect: () => void) => { effects.push(effect); },
  };
  return load.call(this, name, ...args);
};
// Page keeps its real-hook component reference; only this test instance uses
// deterministic hook boundaries to exercise scroll effects and submission.
delete require.cache[require.resolve("../../app/dashboard/gap-investigations/[id]/investigation-client.tsx")];
const { default: HookClient } = require("../../app/dashboard/gap-investigations/[id]/investigation-client.tsx");
(Module as any)._load = load;

function reset() {
  answerReads = []; failure = null; calls = 0; writes = 0; agentFailure = false; navigations = [];
  db = {
    profiles: [{ id: "owner", active_career_profile_id: "profile" }],
    career_profiles: [{ id: "profile", user_id: "owner" }],
    analyses: [{ id: "analysis", user_id: "owner", career_profile_id: "profile", raw_json: { [RESUME_SOURCE_KEY]: textSource("Synthetic original resume"), gaps: [{ gap_title: "Ownership", severity: "High" }] } }],
    gaps: [{ id: "gap", user_id: "owner", analysis_id: "analysis", priority: 1, gap_title: "Ownership" }],
    gap_investigations: [{ id: "saved", user_id: "owner", career_profile_id: "profile", seed_gap_id: "gap", seed_analysis_id: "analysis", status: "concluded", created_at: "2026-10-28", context_snapshot: { gap: { gap_title: "Ownership" } }, conclusion: "capability_gap", conclusion_summary: "Saved conclusion" }],
    gap_investigation_turns: [{ id: "turn", investigation_id: "saved", user_id: "owner", role: "assistant", turn_index: 0, content: "Saved first question" }],
    gap_investigation_evidence: [{ id: "evidence", investigation_id: "saved", user_id: "owner", user_status: "edited", claim: "Old claim", user_edit: "Corrected evidence" }],
  };
  client = { auth: { getUser: async () => ({ data: { user: { id: "owner" } }, error: null }) }, from: (table: string) => {
    const filters: Array<(row: any) => boolean> = [], sorts: any[] = [];
    let range = [0, Infinity], inserted: any[] | null = null;
    let columns = ""; const values: Record<string, unknown> = {};
    let patch: Record<string, unknown> | undefined;
    const run = () => {
      if (table === "gap_investigation_turns" && columns === "id,investigation_id") answerReads.push({ columns, userId: values.user_id, role: values.role, ids: values.investigation_id as unknown[], offset: range[0] });
      if (failure === table) return { data: null, error: { message: "fixture read failure" } };
      if (inserted) { db[table] ??= []; db[table].push(...inserted); inserted = null; }
      const data = (db[table] ?? []).filter(row => filters.every(f => f(row))).sort((a, b) => {
        for (const [key, ascending] of sorts) { const n = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0; if (n) return ascending ? n : -n; } return 0;
      }).slice(range[0], range[1] + 1);
      if (patch) for (const row of data) Object.assign(row, patch);
      return { data: structuredClone(data), error: null };
    };
    const q: any = {
      contains: (key: string, value: Record<string, Record<string, unknown>>) => {
        filters.push(row => Object.entries(value).every(([step, props]) =>
          Object.entries(props).every(([k, v]) => row[key]?.[step]?.[k] === v)));
        return q;
      },
      select: (selected: string) => { columns = selected; return q; }, eq: (key: string, value: unknown) => { values[key] = value; filters.push(r => r[key] === value); return q; },
      in: (key: string, list: unknown[]) => { values[key] = list; filters.push(r => list.includes(r[key])); return q; },
      order: (key: string, options?: { ascending?: boolean }) => { sorts.push([key, options?.ascending !== false]); return q; },
      limit: (n: number) => { range = [0, n - 1]; return q; }, range: (from: number, to: number) => { range = [from, to]; return q; },
      insert: (row: any) => { writes++; inserted = [{ ...row, id: `created-${writes}` }]; return q; },
      maybeSingle: async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; },
      single: async () => { const r = run(); return { ...r, data: r.data?.at(-1) ?? null }; },
      then: (yes: any, no: any) => Promise.resolve(run()).then(yes, no),
      update: (values: Record<string, unknown>) => {
        assert.equal(table, "gap_investigation_evidence");
        writes++; patch = values; return q;
      },
    }; return q;
  } };
}
const post = () => POST(new Request("http://localhost/api/gap-investigations", { method: "POST", headers:{"content-type":"application/json"}, body: JSON.stringify({ gap_id: "gap" }) }));
const get = () => GET(new Request("http://localhost/api/gap-investigations/saved"), { params: Promise.resolve({ id: "saved" }) });

test("discovery selects exact user/profile/analysis/gap and keeps all historical statuses", async () => {
  reset(); const original = db.gap_investigations[0];
  db.gap_investigations.push(...["user_id", "career_profile_id", "seed_analysis_id", "seed_gap_id"].map(key => ({ ...original, id: key, [key]: "foreign" })));
  db.gap_investigations.push({ ...original, id: "abandoned", status: "abandoned" });
  const result = investigationsForGap(await readSavedInvestigations(client, "owner", "profile", "analysis"), "gap");
  assert.deepEqual(result.history.map(r => r.id), ["saved", "abandoned"]); assert.equal(result.primary?.id, "saved");
});
test("active first, then newest concluded; ties use descending ID; input is unchanged", () => {
  reset(); const rows = [{ ...db.gap_investigations[0], id: "z", status: "active", created_at: "2026-10-01" }, { ...db.gap_investigations[0], id: "a", status: "active", created_at: "2026-10-01" }, db.gap_investigations[0]];
  const before = JSON.stringify(rows); assert.equal(investigationsForGap(rows, "gap").primary?.id, "z"); assert.equal(JSON.stringify(rows), before);
});
test("discovery paginates so older history is not silently hidden", async () => {
  reset(); db.gap_investigations.push(...Array.from({ length: 103 }, (_, i) => ({ ...db.gap_investigations[0], id: `history-${i}` })));
  assert.equal((await readSavedInvestigations(client, "owner", "profile", "analysis")).length, 104);
});
for (const status of ["active", "concluded"]) test(`creation POST reuses ${status} with no AI or writes`, async () => {
  reset(); db.gap_investigations[0].status = status; const before = JSON.stringify(db);
  const response = await post(); assert.equal(response.status, 200); assert.equal((await response.json()).data.investigation_id, "saved");
  assert.equal(calls, 0); assert.equal(writes, 0); assert.equal(JSON.stringify(db), before);
});
test("reload returns the same saved turns, conclusion and edited/confirmed evidence", async () => {
  reset(); db.gap_investigation_evidence.push({ ...db.gap_investigation_evidence[0], id: "confirmed", user_status: "confirmed", user_edit: null });
  const before = JSON.stringify(db), first = await (await get()).json(), second = await (await get()).json();
  assert.deepEqual(first, second); assert.deepEqual(first.data.turns, db.gap_investigation_turns);
  assert.deepEqual(first.data.evidence, [...db.gap_investigation_evidence].sort((a,b) => a.id.localeCompare(b.id))); assert.equal(first.data.investigation.conclusion_summary, "Saved conclusion");
  assert.equal(calls, 0); assert.equal(writes, 0); assert.equal(JSON.stringify(db), before);
});
for (const field of ["user_id", "career_profile_id"]) test(`saved detail and GET reject foreign ${field}`, async () => {
  reset(); db.gap_investigations[0][field] = "foreign"; assert.equal((await get()).status, 404);
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) })); assert.match(html, /Investigation not found/); assert.ok(!html.includes("Saved conclusion"));
});
test("missing/foreign active pointer never creates a profile or opens saved data", async () => {
  for (const value of [null, "foreign"]) { reset(); db.profiles[0].active_career_profile_id = value;
    assert.equal(await existingActiveProfile(client, "owner"), null); assert.equal((await get()).status, 404); assert.equal((await post()).status, 409); assert.equal(calls, 0); assert.equal(writes, 0); }
});
test("unauthenticated callers cannot read, create or navigate to saved data", async () => {
  reset(); client.auth.getUser = async () => ({ data: { user: null }, error: null });
  assert.equal((await post()).status, 401); assert.equal((await get()).status, 401);
  await assert.rejects(DetailPage({ params: Promise.resolve({ id: "saved" }) }), /redirect:\/login/); assert.equal(calls, 0);
});
test("incomplete initialization is preserved and produces an explicit reload path without AI", async () => {
  reset(); db.gap_investigation_turns = []; const before = JSON.stringify(db);
  assert.equal((await post()).status, 409); assert.equal((await get()).status, 409);
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.match(html, /has not finished initializing/); assert.match(html, /Reload investigation/); assert.ok(!html.includes("Type your answer"));
  assert.equal(JSON.stringify(db), before); assert.equal(calls, 0); assert.equal(writes, 0);
});
test("failed discovery does not offer creation as though there were no saved records", async () => {
  reset(); failure = "gap_investigations";
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  assert.match(html, /Saved investigations could not be loaded/); assert.ok(!html.includes("Investigate this gap"));
  assert.equal((await post()).status, 500); assert.equal(calls, 0); assert.equal(writes, 0);
});
test("analysis page renders saved navigation rather than a creation button", async () => {
  reset(); const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  assert.match(html, /View completed investigation/); assert.match(html, /href="\/dashboard\/gap-investigations\/saved"/); assert.ok(!html.includes("Investigate this gap")); assert.equal(calls, 0);
});
test("saved controls link directly, expose abandoned history and perform no requests", () => {
  reset(); const rows = [db.gap_investigations[0], { ...db.gap_investigations[0], id: "abandoned", status: "abandoned" }];
  const html = renderToStaticMarkup(React.createElement(Button, { gapId: "gap", saved: investigationsForGap(rows, "gap") }));
  assert.match(html, /View completed investigation/); assert.match(html, /abandoned/); assert.match(html, /Investigation history \(2\)/); assert.ok(!html.includes("<button"));
  rows[0].status = "active"; assert.match(renderToStaticMarkup(React.createElement(Button, { gapId: "gap", saved: investigationsForGap(rows, "gap") })), /Continue investigation/);
});
test("rapid clicks before rerender send one POST and navigate once", async () => {
  reset(); let requests = 0, finish: any; const original = globalThis.fetch;
  globalThis.fetch = (() => { requests++; return new Promise(resolve => { finish = resolve; }); }) as typeof fetch;
  try {
    const tree = Button({ gapId: "gap", saved: { primary: null, history: [] } });
    const button = tree.props.children.find((child: any) => child?.type === "button"); assert.ok(button);
    const first = button.props.onClick(); await button.props.onClick(); assert.equal(requests, 1);
    finish(new Response(JSON.stringify({ success: true, data: { investigation_id: "saved" } }))); await first;
    assert.deepEqual(navigations, ["/dashboard/gap-investigations/saved"]);
  } finally { globalThis.fetch = original; }
});
test("failed creation permits an explicit retry", async () => {
  reset(); const original = globalThis.fetch; let requests = 0;
  globalThis.fetch = (async () => { requests++; return new Response(JSON.stringify({ success: false, error: "Temporary error" }), { status: 503 }); }) as typeof fetch;
  try { const tree = Button({ gapId: "gap", saved: { primary: null, history: [] } }); const button = tree.props.children.find((child: any) => child?.type === "button"); await button.props.onClick(); await button.props.onClick(); assert.equal(requests, 2); }
  finally { globalThis.fetch = original; }
});
test("new investigations still persist the first turn and a retry reuses that record", async () => {
  reset(); db.gap_investigations = []; db.gap_investigation_turns = [];
  const first = await (await post()).json(); assert.equal(first.success, true); assert.equal(calls, 1); assert.equal(writes, 2);
  const second = await (await post()).json(); assert.equal(second.data.investigation_id, first.data.investigation_id); assert.equal(calls, 1); assert.equal(writes, 2);
});
test("kickoff failure keeps the row and subsequent retries do not silently regenerate", async () => {
  reset(); db.gap_investigations = []; db.gap_investigation_turns = []; agentFailure = true;
  assert.equal((await post()).status, 502); assert.equal(db.gap_investigations.length, 1); assert.equal(calls, 1);
  assert.equal((await post()).status, 409); assert.equal(calls, 1); assert.equal(writes, 1);
});
test("abandoned-only history stays visible without being resumed", () => {
  reset(); db.gap_investigations[0].status = "abandoned";
  const saved = investigationsForGap(db.gap_investigations, "gap"); assert.equal(saved.primary, null);
  const html = renderToStaticMarkup(React.createElement(Button, { gapId: "gap", saved }));
  assert.match(html, /Investigate this gap/); assert.match(html, /abandoned/); assert.match(html, /\/dashboard\/gap-investigations\/saved/);
});
test("analysis with no history offers investigation creation", async () => {
  reset(); db.gap_investigations = [];
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  assert.match(html, /Investigate this gap/); assert.ok(!html.includes("View completed investigation")); assert.equal(calls, 0); assert.equal(writes, 0);
});
for (const kind of ["foreign-gap", "foreign-analysis", "other-profile-analysis"]) test(`creation rejects ${kind} before reuse or AI`, async () => {
  reset(); if (kind === "foreign-gap") db.gaps[0].user_id = "foreign";
  if (kind === "foreign-analysis") db.analyses[0].user_id = "foreign";
  if (kind === "other-profile-analysis") db.analyses[0].career_profile_id = "other";
  assert.equal((await post()).status, 404); assert.equal(calls, 0); assert.equal(writes, 0);
});
test("profile lookup failures do not fall back or expose saved bundles", async () => {
  reset(); failure = "career_profiles";
  assert.equal((await get()).status, 500); assert.equal((await post()).status, 500); assert.equal(calls, 0); assert.equal(writes, 0);
});
test("deleted seed-gap references stay accessible as analysis history without gap substitution", async () => {
  reset(); db.gap_investigations[0].seed_gap_id = null;
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  assert.match(html, /Other saved investigations from this analysis \(1\)/);
  assert.match(html, /\/dashboard\/gap-investigations\/saved/); assert.match(html, /Investigate this gap/);
});
test("concluded and abandoned detail pages render saved content without starting AI", async () => {
  for (const status of ["concluded", "abandoned"]) {
    reset(); db.gap_investigations[0].status = status;
    const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
    assert.match(html, /Saved first question/); assert.match(html, /Corrected evidence/);
    assert.ok(!html.includes("Type your answer"));
    if (status === "concluded") assert.match(html, /Saved conclusion/);
    else assert.match(html, /This investigation is abandoned/);
    assert.equal(calls, 0); assert.equal(writes, 0);
  }
});

function savedConversation(status = "active") {
  reset(); db.gap_investigations[0].status = status; db.gap_investigations[0].turn_count = 2;
  const contents = ["First saved question?", "First saved answer.", "Second saved question?", "Second saved answer.", "Current saved question?"];
  db.gap_investigation_turns = contents.map((content, index) => ({ id: `turn-${index}`, investigation_id: "saved", user_id: "owner", role: index % 2 ? "user" : "assistant", turn_index: index, created_at: `2026-10-28T12:00:0${index}Z`, content })).reverse();
  return contents;
}
test("active page restores all persisted questions and answers in order with one current question", async () => {
  const contents = savedConversation(), before = JSON.stringify(db);
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  let previous = -1;
  for (const content of contents) { const index = html.indexOf(content); assert.ok(index > previous); previous = index; assert.equal(html.split(content).length - 1, 1); }
  assert.match(html, /2 saved answers/); assert.equal(html.split("CareerMind · Current question").length - 1, 1);
  assert.ok(html.indexOf("Current saved question?") < html.indexOf("Type your answer"));
  assert.match(html, /You · Saved response/); assert.equal(JSON.stringify(db), before); assert.equal(calls, 0); assert.equal(writes, 0);
});
test("page reload and GET restore the identical full saved transcript", async () => {
  savedConversation(); const first = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  const second = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.equal(first, second); const body = await (await get()).json(); assert.equal(body.data.turns.length, 5);
  assert.deepEqual(body.data.turns.map((t: any) => t.turn_index), [0, 1, 2, 3, 4]); assert.equal(calls, 0); assert.equal(writes, 0);
});
for (const status of ["concluded", "abandoned"]) test(`${status} page displays the whole multi-turn transcript read-only`, async () => {
  const contents = savedConversation(status);
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  for (const content of contents) assert.ok(html.includes(content));
  assert.ok(!html.includes("Type your answer")); assert.ok(!html.includes("Current question")); assert.match(html, /Corrected evidence/);
  if (status === "concluded") assert.match(html, /Saved conclusion/);
  assert.equal(calls, 0); assert.equal(writes, 0);
});
test("transcripts never include turns from another investigation or user", async () => {
  savedConversation(); db.gap_investigation_turns.push({ ...db.gap_investigation_turns[0], id: "foreign", investigation_id: "different", content: "OTHER CONVERSATION" }, { ...db.gap_investigation_turns[0], id: "foreign-user", user_id: "other", content: "OTHER USER" });
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.ok(!html.includes("OTHER CONVERSATION")); assert.ok(!html.includes("OTHER USER")); assert.match(html, /First saved answer/);
});
test("transcript retrieval failure shows recoverable error and preserves all persisted rows", async () => {
  savedConversation(); const before = JSON.stringify(db); failure = "gap_investigation_turns";
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.match(html, /Conversation could not be loaded/); assert.match(html, /Reload investigation/); assert.ok(!html.includes("Type your answer"));
  assert.equal((await get()).status, 500); assert.equal(JSON.stringify(db), before); assert.equal(calls, 0); assert.equal(writes, 0);
});
test("reader loads every turn page and uses stable index/created/id ordering", async () => {
  savedConversation(); db.gap_investigations[0].turn_count = 102;
  db.gap_investigation_turns = Array.from({ length: 205 }, (_, index) => ({ ...db.gap_investigation_turns[0], id: `turn-${index}`, turn_index: index, role: index % 2 ? "user" : "assistant", content: `Persisted turn ${index}.` })).reverse();
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.match(html, /Persisted turn 0\./); assert.match(html, /Persisted turn 204\./);
  assert.equal((await (await get()).json()).data.turns.length, 205);
  // Equal legacy indexes still render deterministically; no rows are discarded.
  db.gap_investigation_turns[0].turn_index = 0;
  assert.deepEqual((await (await get()).json()).data.turns.slice(0, 2).map((t: any) => t.id), ["turn-0", "turn-204"]);
});
test("a missing persisted answer is not silently presented as a fresh investigation", async () => {
  savedConversation(); db.gap_investigation_turns = db.gap_investigation_turns.filter(t => t.role === "assistant");
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.match(html, /Conversation could not be loaded/); assert.ok(!html.includes("No answers saved yet")); assert.equal(calls, 0);
});
test("a saved answer without the next question preserves history but disables further submission", async () => {
  savedConversation(); db.gap_investigation_turns = db.gap_investigation_turns.filter(t => t.turn_index !== 4);
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.match(html, /Second saved answer/); assert.match(html, /Your answer is saved/); assert.match(html, /Reload investigation/);
  assert.ok(!html.includes("Type your answer")); assert.equal(calls, 0); assert.equal(writes, 0);
});
test("new investigation is labeled distinctly from restored multi-answer history", async () => {
  reset(); db.gap_investigations[0].status = "active";
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.match(html, /No answers saved yet/); assert.match(html, /Current question/); assert.match(html, /Type your answer/);
});
test("detail page keys client state by exact investigation ID", async () => {
  savedConversation(); const first = await DetailPage({ params: Promise.resolve({ id: "saved" }) });
  assert.equal(first.props.children.at(-1).key, "saved");
  db.gap_investigations.push({ ...db.gap_investigations[0], id: "other", turn_count: 0 });
  db.gap_investigation_turns.push({ ...db.gap_investigation_turns[0], id: "other-turn", turn_index: 0, investigation_id: "other", content: "Other saved question" });
  const next = await DetailPage({ params: Promise.resolve({ id: "other" }) }); assert.equal(next.props.children.at(-1).key, "other");
  const html = renderToStaticMarkup(next); assert.match(html, /Other saved question/); assert.ok(!html.includes("First saved answer"));
});
function findButton(node: any): any {
  if (!node) return null;
  if (Array.isArray(node)) return node.map(findButton).find(Boolean);
  if (node.type === "button" && node.props.onClick) return node;
  return findButton(node.props?.children);
}

for (const confirmed of [true, false]) test(`failed submission reloads only on confirmed persistence (saved=${confirmed})`, async () => {
  reset();
  db.gap_investigations[0].status = "active";
  const bundle = (await (await get()).json()).data;
  hookValues = [];
  const render = () => {
    hookIndex = 0;
    effects = [];
    return HookClient({ initialBundle: bundle });
  };
  render();
  hookValues[1] = "Synthetic answer";
  const original = globalThis.fetch;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  let posts = 0, reloads = 0;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { reload: () => reloads++ } } });
  globalThis.fetch = async () => {
    posts++;
    return Response.json({ success: false, error: "Assessment unavailable", data: confirmed ? { answer_saved: true } : {} }, { status: 502 });
  };
  try {
    await findButton(render()).props.onClick();
    const html = renderToStaticMarkup(render());
    assert.equal(posts, 1);
    assert.equal(reloads, confirmed ? 1 : 0);
    if (confirmed) {
      assert.match(html, /Your answer is saved/);
      assert.doesNotMatch(html, /No answers saved|Current question|textarea|Send|Retry investigation/);
    } else {
      assert.match(html, /Synthetic answer/);
      assert.doesNotMatch(html, /Your answer is saved/);
    }
  } finally {
    globalThis.fetch = original;
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("restoration does not scroll away from history; explicit successful submission still scrolls", async () => {
  savedConversation(); const bundle = (await (await get()).json()).data;
  hookValues = []; hookIndex = 0; effects = []; let scrolled = 0;
  HookClient({ initialBundle: bundle }); hookValues[5].current = { scrollIntoView: () => { scrolled++; } };
  effects.forEach(effect => effect()); assert.equal(scrolled, 0);
  hookValues[1] = "A new explicit answer"; hookIndex = 0; effects = [];
  const tree = HookClient({ initialBundle: bundle });
  const original = globalThis.fetch; let requestCount = 0;
  globalThis.fetch = (async (_url: string, options: RequestInit) => {
    requestCount++; assert.equal(JSON.parse(options.body as string).content, "A new explicit answer");
    return new Response(JSON.stringify({ success: true, data: { ...bundle, turns: [...bundle.turns, { ...bundle.turns[0], id: "new-answer", role: "user", turn_index: 5, content: "A new explicit answer" }, { ...bundle.turns[0], id: "new-question", role: "assistant", turn_index: 6, content: "Next explicit question?" }] } }));
  }) as typeof fetch;
  try {
    await findButton(tree).props.onClick(); hookIndex = 0; effects = [];
    const updated = HookClient({ initialBundle: bundle }); effects.forEach(effect => effect());
    assert.equal(requestCount, 1); assert.equal(scrolled, 1);
    const html = renderToStaticMarkup(updated); assert.match(html, /First saved answer/); assert.match(html, /Next explicit question/);
  } finally { globalThis.fetch = original; }
});

const activeSessionId = "11111111-1111-4111-8111-111111111111";
const completedSessionId = "22222222-2222-4222-8222-222222222222";
function multipleSessions() {
  savedConversation("concluded");
  db.gap_investigations[0].id = completedSessionId;
  db.gap_investigations[0].created_at = "2026-10-27T14:30:00Z";
  db.gap_investigation_turns.forEach(turn => { turn.investigation_id = completedSessionId; });
  db.gap_investigations.push({ ...db.gap_investigations[0], id: activeSessionId, status: "active", turn_count: 0, created_at: "2026-10-28T16:00:00Z" });
  db.gap_investigation_turns.push({ ...db.gap_investigation_turns[0], id: "opening", investigation_id: activeSessionId, role: "assistant", turn_index: 0, content: "Active first question?" });
}
test("zero-answer active session stays primary with explicit progress and a prominent completed link", async () => {
  multipleSessions(); const before = JSON.stringify(db);
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  const visible = html.slice(0, html.indexOf("<details"));
  assert.match(visible, /Not started — 0 answers saved/); assert.match(visible, /Continue investigation/); assert.match(visible, /View completed investigation/);
  assert.match(visible, new RegExp(`href="/dashboard/gap-investigations/${activeSessionId}"`));
  assert.match(visible, new RegExp(`href="/dashboard/gap-investigations/${completedSessionId}"`));
  assert.ok(visible.indexOf(activeSessionId) < visible.indexOf(completedSessionId));
  assert.match(visible, /2 answers saved/); assert.match(visible, /Session 11111111/); assert.match(visible, /Session 22222222/);
  assert.equal(calls, 0); assert.equal(writes, 0); assert.equal(JSON.stringify(db), before);
});
test("active progress counts persisted user rows even when turn_count lags", async () => {
  savedConversation(); db.gap_investigations[0].turn_count = 0;
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  assert.match(html, /2 answers saved/); assert.ok(!html.includes("Not started"));
  assert.equal(answerReads.length, 1); assert.equal(answerReads[0].columns, "id,investigation_id");
  assert.equal(answerReads[0].role, "user"); assert.equal(answerReads[0].userId, "owner");
});
test("latest concluded session gets the prominent link and all older sessions stay in sorted history", async () => {
  multipleSessions(); const old = { ...db.gap_investigations[0], id: "older-completed", created_at: "2026-10-20T10:00:00Z" };
  const abandoned = { ...old, id: "abandoned-session", status: "abandoned", created_at: "2026-10-21T10:00:00Z" };
  const tied = { ...db.gap_investigations[0], id: "ffffffff-ffff-ffff-ffff-ffffffffffff" };
  db.gap_investigations.push(old, abandoned, tied);
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  const historyStart = html.indexOf("<details"), visible = html.slice(0, historyStart), history = html.slice(historyStart);
  assert.ok(visible.includes(`/dashboard/gap-investigations/${tied.id}`)); assert.ok(!visible.includes(`/dashboard/gap-investigations/${completedSessionId}`));
  assert.match(history, /Investigation history \(5\)/);
  for (const id of [activeSessionId, tied.id, completedSessionId, abandoned.id, old.id]) assert.ok(history.includes(`/dashboard/gap-investigations/${id}`));
  assert.ok(history.indexOf(tied.id) < history.indexOf(completedSessionId)); assert.ok(history.indexOf(abandoned.id) < history.indexOf(old.id));
  assert.match(history, /Created Oct 27, 2026, 2:30 PM UTC/); assert.match(history, /Concluded/); assert.match(history, /Abandoned/); assert.match(history, /0 answers saved/);
});
test("concluded-only navigation shows one prominent completed link without changing selection", async () => {
  savedConversation("concluded"); const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  const visible = html.slice(0, html.indexOf("<details")); assert.equal(visible.split("View completed investigation").length - 1, 1);
  assert.match(visible, /2 answers saved/); assert.ok(!visible.includes("Continue investigation")); assert.ok(!visible.includes("Not started"));
});
test("batched progress reads count only allowed IDs and owned user answers, never assistant messages", async () => {
  multipleSessions(); db.gap_investigation_turns.push({ ...db.gap_investigation_turns[0], id: "foreign-user-answer", user_id: "foreign", role: "user" }, { ...db.gap_investigation_turns[0], id: "other-session-answer", investigation_id: "other-session", role: "user" });
  const rows = await readSavedInvestigations(client, "owner", "profile", "analysis");
  const counts = await readSavedAnswerCounts(client, "owner", rows.map(row => row.id));
  assert.equal(counts.get(completedSessionId), 2); assert.equal(counts.get(activeSessionId), 0); assert.equal(counts.has("other-session"), false);
  assert.equal(answerReads.length, 1); assert.deepEqual(answerReads[0].ids, [activeSessionId, completedSessionId]);
  assert.ok(!answerReads[0].columns.includes("content"));
});
test("progress queries batch investigations and paginate answer rows without N+1", async () => {
  reset(); const ids = Array.from({ length: 102 }, (_, i) => `session-${i}`);
  db.gap_investigation_turns = ids.flatMap((id, i) => Array.from({ length: i === 0 ? 7 : 5 }, (_, j) => ({ id: `${id}-answer-${j}`, investigation_id: id, user_id: "owner", role: "user" })));
  const counts = await readSavedAnswerCounts(client, "owner", ids);
  assert.equal(counts.get("session-0"), 7); assert.equal(counts.get("session-101"), 5);
  assert.equal(answerReads.length, 3); assert.deepEqual(answerReads.map(row => row.ids.length), [100, 100, 2]);
  assert.deepEqual(answerReads.map(row => row.offset), [0, 500, 0]);
  const previous = answerReads.length; assert.equal((await readSavedAnswerCounts(client, "owner", [])).size, 0); assert.equal(answerReads.length, previous);
});
test("foreign profile/user/analysis histories and their progress never appear on the analysis page", async () => {
  multipleSessions();
  for (const field of ["user_id", "career_profile_id", "seed_analysis_id"]) db.gap_investigations.push({ ...db.gap_investigations[0], id: `foreign-${field}`, [field]: "foreign" });
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  for (const field of ["user_id", "career_profile_id", "seed_analysis_id"]) { assert.ok(!html.includes(`foreign-${field}`)); assert.ok(!answerReads[0].ids.includes(`foreign-${field}`)); }
  assert.equal(calls, 0); assert.equal(writes, 0);
});
test("detail identity reports the exact session and persisted answer count without changing the transcript", async () => {
  multipleSessions();
  const active = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: activeSessionId }) }));
  assert.match(active, /Session 11111111/); assert.match(active, /Active/); assert.match(active, /Created Oct 28, 2026, 4:00 PM UTC/); assert.match(active, /Not started — 0 answers saved/);
  assert.match(active, /Active first question/); assert.ok(!active.includes("First saved answer")); assert.match(active, /Type your answer/);
  const concluded = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: completedSessionId }) }));
  assert.match(concluded, /Session 22222222/); assert.match(concluded, /2 answers saved/); assert.match(concluded, /First saved answer/); assert.ok(!concluded.includes("Type your answer"));
  assert.equal(calls, 0); assert.equal(writes, 0);
});
test("unavailable counts are not labeled zero and do not block saved navigation", async () => {
  multipleSessions(); failure = "gap_investigation_turns";
  const html = renderToStaticMarkup(await AnalysisPage({ params: Promise.resolve({ id: "analysis" }) }));
  assert.match(html, /Saved answer counts are unavailable/); assert.match(html, /Answer count unavailable/); assert.match(html, /Continue investigation/); assert.match(html, /View completed investigation/);
  assert.ok(!html.includes("Not started")); assert.ok(!html.includes("0 answers saved")); assert.equal(calls, 0); assert.equal(writes, 0);
});

test("saved investigation GET and server-to-client props omit private frozen source",async()=>{
  reset();db.gap_investigations[0].context_snapshot.resume={id:null,file_name:null,source:textSource("PRIVATE SYNTHETIC ORIGINAL")};
  const before=JSON.stringify(db);const r=await get();assert.equal(r.status,200);
  assert.equal(JSON.stringify(await r.json()).includes("PRIVATE SYNTHETIC ORIGINAL"),false);
  const tree=await DetailPage({params:Promise.resolve({id:"saved"})});
  const clientBundles: any[]=[];
  const visit=(node:any)=>{if(Array.isArray(node)){node.forEach(visit);return;}if(node?.props){if(node.props.initialBundle)clientBundles.push(node.props.initialBundle);visit(node.props.children);}};
  visit(tree);assert.equal(clientBundles.length,1);
  assert.equal(JSON.stringify(clientBundles).includes("PRIVATE SYNTHETIC ORIGINAL"),false);
  assert.equal(JSON.stringify(db),before);assert.equal(calls,0);assert.equal(writes,0);
});

test("reload only offers a recovery action for a known failed response", async () => {
  savedConversation();
  db.gap_investigation_turns = db.gap_investigation_turns.filter(t => t.turn_index !== 4);
  const operation = { user_id: "owner", route: "turn", state: "failed", call_pending: false,
    lease_until: "2020-01-01", steps: {
      "persist:user_turn": { id: "turn-3", investigation_id: "saved" },
      "response:0": { status: "incomplete", raw_output: "private receipt" },
    } };
  db.ai_usage_operations = [operation];
  const render = async () => renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  const html = await render();
  assert.match(html, /Retry investigation/);
  assert.doesNotMatch(html, /private receipt|Type your answer/);
  operation.steps["response:0"].status = "completed";
  db.ai_usage_operations = [{ ...operation, result: { body: { data: { code: "AI_PROVIDER_INCONSISTENT_CONCLUSION" } } } }];
  const rejected = await render();
  assert.match(rejected, /Your answer is saved/);
  assert.match(rejected, /one additional AI unit/);
  assert.match(rejected, /Retry investigation/);
  assert.doesNotMatch(rejected, /No answers saved|Current question|Type your answer|private receipt|AI_PROVIDER/);
  db.ai_usage_operations = [operation];
  operation.state = "uncertain";
  assert.doesNotMatch(await render(), /Retry investigation|Resume investigation/);
  operation.state = "running";
  operation.lease_until = "2099-01-01";
  assert.match(await render(), /still in progress/);
  assert.equal(calls + writes, 0);
});

test("review groups by source without merging distinct claims or exposing excluded evidence to plan checks", async () => {
  reset();
  const row = { ...db.gap_investigation_evidence[0], source_type: "resume", user_status: "pending", user_edit: null };
  db.gap_investigation_evidence = [
    { ...row, id: "a", claim: "Owned roadmap", resume_excerpt: "Owned the roadmap" },
    { ...row, id: "b", claim: "Set direction", resume_excerpt: " Owned  the roadmap " },
    { ...row, id: "c", claim: "First decision", source_type: "user", origin_turn_id: "one" },
    { ...row, id: "d", claim: "Second decision", source_type: "user", origin_turn_id: "one" },
    { ...row, id: "e", claim: "Separate answer", source_type: "user", origin_turn_id: "two" },
    { ...row, id: "f", claim: "Uncertain interpretation", source_type: "inference", origin_turn_id: "one" },
    { ...row, id: "g", claim: "Rejected claim", user_status: "rejected", resume_excerpt: "Owned the roadmap" },
  ];
  const html = renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  assert.match(html, /2 claims from this passage/);
  assert.match(html, /2 claims from this answer/);
  assert.match(html, /View sources and edit statements/);
  assert.doesNotMatch(html, /[0-9]+ pending/);
  const preview = html.split("View sources and edit statements")[0];
  assert.match(preview, /Uncertain interpretation/);
  assert.doesNotMatch(preview, /Owned roadmap|Set direction|First decision/);
  assert.match(preview, /Second decision/);
  assert.match(preview, /Approve selected \(0\)/);
  assert.match(html, /Rejected evidence · 1/);
  assert.match(html, /Restore to pending/);
  assert.match(html, /<button disabled=""[^>]*>Check existing actions/);
  assert.match(html, /href="#evidence-review"/);
  for (const item of db.gap_investigation_evidence) assert.ok(html.includes(item.claim));
  assert.ok(html.indexOf("Separate answer") < html.indexOf("First decision"));
  assert.equal(calls + writes, 0);
});

test("reject and restore preserve edited text without silently validating it", async () => {
  reset();
  const row = db.gap_investigation_evidence[0];
  const patch = (user_status: string, user_edit?: string) => reviewEvidence(
    new Request("http://localhost/api/test", { method: "PATCH", body: JSON.stringify({ user_status, user_edit }) }),
    { params: Promise.resolve({ id: "saved", eid: row.id }) }
  );
  const render = async () => renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: "saved" }) }));
  row.source_type = "user";
  assert.match(await render(), /1 claim included/);
  for (const state of ["rejected", "pending"]) {
    assert.equal((await patch(state, "Untrusted replacement")).status, 200);
    assert.equal(row.user_status, state);
    assert.equal(row.user_edit, "Corrected evidence");
    const html = await render();
    assert.match(html, /Corrected evidence/);
    assert.match(html, /<button disabled=""[^>]*>Check existing actions/);
    assert.match(html, state === "pending" ? /Confirm edit/ : /Restore to pending/);
  }
  assert.equal((await patch("edited", "Corrected evidence")).status, 200);
  assert.match(await render(), /1 claim included/);
  assert.equal(row.claim, "Old claim");
  assert.equal(calls, 0);
});

test("batch approval checks visible choices, omits hidden wording and reports stale saves without AI", async () => {
  reset();
  const { reviewSnapshot } = await import("../../lib/gap-investigation/evidence-review");
  const id = "10000000-0000-4000-8000-000000000000";
  const [older, newer, interpretation] = ["1", "2", "3"].map(n => id.slice(0,-1) + n);
  const row = { investigation_id:id, user_id:"owner", user_status:"pending", source_type:"resume",
    resume_excerpt:"Launched integrations", updated_at:"2026-12-24T12:30:00.000000+00:00" };
  const rows = db.gap_investigation_evidence = [
    { ...row, id:older, claim:"Earlier wording" },
    { ...row, id:newer, claim:"Latest wording" },
    { ...row, id:interpretation, source_type:"inference", claim:"Possible interpretation" },
  ];
  const body = reviewSnapshot(db.gap_investigation_evidence, new Set([older, newer]));
  assert.deepEqual(body.map(item => item.approve), [false,true,false]);
  assert.equal(body[1].wording, rows[1].claim);
  assert.ok(!JSON.stringify(body).includes("Earlier wording"));
  const send = (items: unknown) => approveEvidence(new Request("http://localhost/api/test",
    {method:"PATCH", body:JSON.stringify(items)}), {params:Promise.resolve({id})});
  let saves = 0;
  client.rpc = async (name: string, input: unknown) => {
    assert.equal(name, "review_investigation_evidence");
    assert.deepEqual(input,{p_investigation:id,p_review:body});
    saves++;
    return {error:{code:"P0001"}};
  };
  assert.equal((await send([{...body[0],approve:true,wording:"Earlier wording"},...body.slice(1)])).status,409);
  assert.equal((await send([])).status,400);
  assert.equal(saves,0);
  assert.equal((await send(body)).status,409);
  assert.equal(saves,1);
  assert.equal(calls,0);
});
