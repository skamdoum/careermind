import assert from "node:assert/strict";
import { test } from "node:test";
import OpenAI from "openai";
import { PilotGuard } from "../eval/pilot-guard";
import { analyzeSchemaOutput, reconstructFollowup, validateSchemaSubset } from "../eval/reconstruct-followup";
import { readFileSync } from "node:fs";
import type { AgentTurnOutput } from "../../lib/gap-investigation/agent";

const url = "https://api.openai.com/v1/responses";
const schema = { type: "object", properties: { action: { type: "string", enum: ["ask_question"] } }, required: ["action"], additionalProperties: false };
const body = (model = "gpt-6-luna") => ({ method: "POST", body: JSON.stringify({ model, reasoning: { effort: "none" }, max_output_tokens: 4096, input: "Synthetic frozen input", text: { format: { type: "json_schema", name: "synthetic", strict: true, schema } } }) });
const receipt = (model: string, status = "completed") => Response.json({ object: "response", id: "synthetic", model, status,
  incomplete_details: status === "incomplete" ? { reason: "max_output_tokens" } : null,
  usage: { input_tokens: 100, output_tokens: 100, output_tokens_details: { reasoning_tokens: 0 } },
  output: [{ type: "message", content: [{ type: "output_text", text: '{"action":"ask_question"}' }] }],
});
const setup = () => { const g = new PilotGuard(1049, 1, false, true); g.beginScenario("GI-01-strong-hidden-evidence"); return g; };

test("pair reservation covers exactly two models and one upload below $1", () => {
  const g = setup(); assert.ok(g.maximumUsd() < 0.4); assert.equal(g.limits.judgeCalls, 0); assert.equal(g.limits.agentCalls, 2);
  assert.equal(g.maximumUsd(), g.bound("gpt-6-luna") + g.bound("gpt-6-sol") + 0.01);
  assert.throws(() => new PilotGuard(1049, 0.01, false, true), /Worst-case/);
  assert.throws(() => new PilotGuard(1049, 2, false, true), /threshold/);
});

test("one incomplete Luna result can be followed by exactly one Sol result without retry", async () => {
  const g = setup(); let calls = 0;
  const fetcher = g.wrap(async (_url, init) => { calls++; const model = JSON.parse(String(init?.body)).model; return receipt(model, model === "gpt-6-luna" ? "incomplete" : "completed"); });
  const client = new OpenAI({ apiKey: "synthetic", maxRetries: 0, fetch: fetcher });
  for (const model of ["gpt-6-luna", "gpt-6-sol"]) await client.responses.create(JSON.parse(String(body(model).body)));
  assert.equal(calls, 2); assert.equal(g.receipts.length, 2); assert.equal(g.stopped, null);
  assert.equal(g.receipts[0].providerStatus, "incomplete");
  assert.ok(g.estimatedUsd > 0);
  await assert.rejects(fetcher(url, body()), /exactly one/); assert.equal(calls, 2);
});

test("changed prompt/schema/input/cap/effort, duplicate model and judges fail before dispatch", async () => {
  for (const change of ["input", "schema", "cap", "effort", "duplicate", "judge"]) {
    const g = setup(); let calls = 0; const f = g.wrap(async () => { calls++; return receipt("gpt-6-luna"); });
    await f(url, body()); const second = JSON.parse(String(body("gpt-6-sol").body));
    if (change === "input") second.input = "Changed";
    if (change === "schema") second.text.format.name = "changed";
    if (change === "cap") second.max_output_tokens = 2048;
    if (change === "effort") second.reasoning.effort = "low";
    if (change === "duplicate") second.model = "gpt-6-luna";
    if (change === "judge") second.model = "gpt-4.1-mini";
    await assert.rejects(f(url, { method: "POST", body: JSON.stringify(second) })); assert.equal(calls, 1);
  }
});

test("unexpected HTTP and transport errors stop the pair permanently without a Sol call", async () => {
  for (const failure of [async () => new Response("fail", { status: 500 }), async () => { throw Error("transport"); }]) {
    const g = setup(); let calls = 0; const f = g.wrap(async () => { calls++; return failure(); });
    await assert.rejects(f(url, body())); await assert.rejects(f(url, body("gpt-6-sol"))); assert.equal(calls, 1);
    assert.ok(g.reservedUsd > 0);
  }
});

test("strict whole-output validation rejects trailing repetition and invalid schema values", () => {
  const output = (text: string) => [{ type: "message", content: [{ type: "output_text", text }] }];
  validateSchemaSubset(schema);
  assert.equal(analyzeSchemaOutput(output('{"action":"ask_question"}'), schema).exactlyOneSchemaObject, true);
  assert.equal(analyzeSchemaOutput(output('{"action":"ask_question"} unrelated {"action":"ask_question"}'), schema).exactlyOneSchemaObject, false);
  assert.equal(analyzeSchemaOutput(output('{"action":"wrong"}'), schema).exactlyOneSchemaObject, false);
  assert.equal(analyzeSchemaOutput(output('{"action":"ask_question","extra":true}'), schema).exactlyOneSchemaObject, false);
  assert.throws(() => validateSchemaSubset({ ...schema, unsupported: true }));
});

test("offline production reconstruction reuses saved GI-01 kickoff and simulated answer, with no network", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw Error("Offline reconstruction forbids network"); };
  // CI-independent synthetic kickoff. All downstream production context,
  // schema, system instructions and simulator rules are the existing code.
  const dimension = { status: "partial", notes: "Synthetic" };
  const kickoff = {
    action: "ask_question", reasoning_note: "Synthetic", next_question: "What did you own?", next_question_target_dimension: "ownership", candidate_evidence: [],
    dimension_coverage: { ownership: dimension, scope: dimension, complexity: dimension, outcome: dimension, target_role_fit: dimension },
    decision_state: { current_conclusion: { underlying_capability: "partial", resume_evidence: "partial", target_role_fit: "partial" }, decision_confidence: "low", material_uncertainty: "Ownership", would_next_question_change_conclusion: true, hypothesis_status: "intact" },
    stop_assessment: { confident_enough: false, diminishing_returns: false, reason: "Synthetic" },
    conclusion: { underlying_capability: "partial", resume_evidence: "partial", target_role_fit: "partial", residual_gap: "", classification: "partial_evidence", summary: "", remaining_uncertainty: "" },
  } as AgentTurnOutput;
  try {
    const scenario = JSON.parse(readFileSync("scripts/eval/scenarios/GI-01-strong-hidden-evidence.json", "utf8"));
    const expected = scenario.user_simulation.answer_rules[0].answer;
    const request = await reconstructFollowup(kickoff, expected);
    assert.equal(request.model, "gpt-6-luna"); assert.deepEqual(request.reasoning, { effort: "none" });
    assert.equal(request.max_output_tokens, 4096);
    assert.ok(JSON.stringify(request.input).includes(expected));
    assert.ok(JSON.stringify(request.input).includes("What did you own?"));
    assert.equal(request.text?.format?.type, "json_schema");
  } finally { globalThis.fetch = originalFetch; }
});
