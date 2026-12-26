/* eslint-disable @typescript-eslint/no-explicit-any -- Mock only SDK transport, fixture upload and database boundary; real parser and scenario driver execute. */
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import OpenAI from "openai";
import { textSource } from "../../lib/resumes/source";
import { PilotGuard, diagnosticJSON } from "../eval/pilot-guard";
import type { AgentTurnInput, AgentTurnOutput } from "../../lib/gap-investigation/agent";

// No real network, keys, resume upload, model metadata calls, or database access.
globalThis.fetch = async () => { throw Error("Offline regression forbids network"); };
let payloads: unknown[] = [], calls = 0;
let lastRequest: OpenAI.Responses.ResponseCreateParams;
let responseOverrides: Record<string, unknown> = {};
class OfflineOpenAI extends OpenAI {
  constructor() {
    super({ apiKey: "synthetic", maxRetries: 0, fetch: async (_url, init) => {
      lastRequest = JSON.parse(String(init?.body));
      calls++;
      assert.ok(payloads.length, "Unexpected extra API call");
      return Response.json({ id: `synthetic-${calls}`, object: "response", status: "completed",
        model: "gpt-6-luna", usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
        output: payloads.shift(), ...responseOverrides }, { headers: { "x-request-id": "req-synthetic" } });
    } });
  }
}
const require = createRequire(import.meta.url);
const load = (Module as any)._load;
(Module as any)._load = function(name: string, ...args: unknown[]) {
  if (name === "server-only") return {};
  if (/lib\/supabase\/admin(?:\.ts)?$/.test(name)) return { supabaseAdmin: {} };
  if (name === "openai") return OfflineOpenAI;
  if (name === "./openai-file-cache") return { uploadOrReuseResume: async () => ({ file_id: "file-synthetic" }) };
  return load.call(this, name, ...args);
};
const { runScenarioAgent } = require("../eval/invoke-agent.ts");
const { runAgentTurnFull } = require("../../lib/gap-investigation/agent.ts") as typeof import("../../lib/gap-investigation/agent");
const { aiResponse, providerContext } = require("../../lib/ai-usage/provider.ts") as typeof import("../../lib/ai-usage/provider");
(Module as any)._load = load;
const scenario = require("../eval/scenarios/GI-01-strong-hidden-evidence.json");
// Exact message text from the synthetic Phase 1 receipt, with provider IDs removed.
const luna = require("./fixtures/luna-gi01-completed.json");
const finalText = luna.output[1].content[0].text as string;
const followup: AgentTurnInput = {
  context: {
    gap: { gap_code: null, gap_title: "Ownership", gap_description: "Synthetic", recommended_fix: null, severity: null },
    target: { role: "PM", level: "Senior" },
    analysis: { id: "synthetic", positioning_summary: null, related_signals: [] },
    resume: { id: null, file_name: null },
  },
  transcript: [], evidence: [], turn_count: 1, is_kickoff: false, openai_resume_file_id: null,
  prior_dimension_coverage: null, prior_decision_state: null,
};
function turn(action: AgentTurnOutput["action"] = "ask_question"): AgentTurnOutput {
  const dimension = { status: "partial" as const, notes: "Synthetic fixture" };
  return {
    action, reasoning_note: "Synthetic", next_question: "What did you personally own?", next_question_target_dimension: "ownership",
    candidate_evidence: [], dimension_coverage: { ownership: dimension, scope: dimension, complexity: dimension, outcome: dimension, target_role_fit: dimension },
    decision_state: { current_conclusion: { underlying_capability: "partial", resume_evidence: "partial", target_role_fit: "partial" }, decision_confidence: "medium", material_uncertainty: "Ownership", would_next_question_change_conclusion: action === "ask_question", hypothesis_status: "intact" },
    stop_assessment: { confident_enough: false, diminishing_returns: false, reason: "Synthetic" },
    conclusion: { underlying_capability: "partial", resume_evidence: "partial", target_role_fit: "partial", residual_gap: "Synthetic ownership uncertainty", classification: "partial_evidence", summary: "Synthetic conclusion", remaining_uncertainty: "Ownership" },
  };
}
function message(content: unknown) { return [{ type: "message", role: "assistant", status: "completed", content }]; }
function text(value: unknown) { return message([{ type: "output_text", text: JSON.stringify(value), annotations: [] }]); }
async function run(second: unknown) {
  calls = 0; payloads = [text(turn()), second];
  return runScenarioAgent({ scenario, modelOverride: "gpt-6-luna", reasoningEffort: "none", scenarioHardMax: 6 });
}

for (const [label, second] of [
  ["malformed JSON", message([{ type: "output_text", text: "{invalid", annotations: [] }])],
  ["completed refusal with empty output_text", message([{ type: "refusal", refusal: "Synthetic refusal" }])],
] as const) test(`offline hypothesis: ${label} produces two completed calls then harness_error`, async () => {
  const outcome = await run(second);
  assert.equal(calls, 2); assert.equal(outcome.stop_reason, "harness_error");
  assert.equal(outcome.turn_count, 1); assert.deepEqual(outcome.trajectory.map((t: any) => t.role), ["assistant", "user"]);
  assert.match(outcome.harness_errors.join("\n"), /Agent call failed on turn 2/);
  assert.match(outcome.harness_errors.join("\n"), /AI_PROVIDER_INVALID_OUTPUT/);
  assert.match(outcome.harness_errors.join("\n"), /gap-investigation\/agent\.ts/);
  // Current production parser throws before returning failed-turn usage.
  assert.equal(outcome.usage_totals.input_tokens, 10);
  assert.equal(outcome.usage_totals.output_tokens, 20);
});

test("offline hypothesis: malformed SDK output envelope can also produce the same harness_error", async () => {
  const outcome = await run(message(null));
  assert.equal(calls, 2); assert.equal(outcome.stop_reason, "harness_error");
  assert.match(outcome.harness_errors.join("\n"), /not iterable/);
  assert.match(outcome.harness_errors.join("\n"), /ResponsesParser/);
});

test("valid conclusion after two completed calls ends normally", async () => {
  const outcome = await run(text(turn("stop_and_conclude")));
  assert.equal(calls, 2); assert.equal(outcome.stop_reason, "agent_stop");
  assert.deepEqual(outcome.harness_errors, []); assert.equal(outcome.usage_totals.input_tokens, 20);
});

test("a schema-invalid question fails at the provider boundary before reaching the simulator", async () => {
  const outcome = await run(text({ ...turn(), next_question: 123, next_question_target_dimension: "complexity" }));
  assert.equal(calls, 2);
  assert.equal(outcome.stop_reason, "harness_error");
  assert.match(outcome.harness_errors.join("\n"), /AI_PROVIDER_INVALID_OUTPUT/);
});

test("parser failures retain their stack and reach the pilot stop diagnostic", async () => {
  const outcome = await run(message([{ type: "output_text", text: "{invalid", annotations: [] }]));
  const root = mkdtempSync(join(tmpdir(), "cm-pilot-diagnostic-"));
  try {
    const g = new PilotGuard(1232); g.reportPath = join(root, "pilot-control.json");
    assert.throws(() => g.checkScenario(outcome), /AI_PROVIDER_INVALID_OUTPUT/);
    assert.match(outcome.harness_errors.join("\n"), /agent\.ts/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, "interrupted-outcome.json"), "utf8")), JSON.parse(diagnosticJSON(outcome)));
    assert.match(JSON.parse(readFileSync(g.reportPath, "utf8")).stopped, /Agent call failed on turn 2/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("an already-stopped transport still saves partial outcome before rethrowing", () => {
  const root = mkdtempSync(join(tmpdir(), "cm-pilot-interrupted-"));
  try {
    const g = new PilotGuard(1232); g.reportPath = join(root, "pilot-control.json");
    assert.throws(() => g.stop("Pilot provider HTTP 400"));
    const outcome = { harness_errors: ["Synthetic SDK error"], trajectory: [{ role: "assistant", content: "Synthetic question" }] };
    assert.throws(() => g.checkScenario(outcome), /HTTP 400/);
    assert.ok(existsSync(join(root, "interrupted-outcome.json")));
    assert.deepEqual(JSON.parse(readFileSync(join(root, "interrupted-outcome.json"), "utf8")), JSON.parse(diagnosticJSON(outcome)));
    assert.equal(g.stopped, "Pilot provider HTTP 400");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function metered(output: unknown, overrides: Record<string, unknown> = {}) {
  const steps: Record<string, unknown> = {};
  const actions: string[] = [];
  const context: import("../../lib/ai-usage/provider").Context = {
    op: { id: "synthetic", owner: "synthetic", steps }, call: 0, upload: 0, providerError: false,
    step: async (action, key, receipt) => {
      actions.push(action);
      if (action === "response") steps[key] = JSON.parse(JSON.stringify(receipt));
    },
  };
  calls = 0;
  payloads = [output];
  const run = () => {
    context.call = 0;
    responseOverrides = overrides;
    return providerContext.run(context, () => runAgentTurnFull(followup)).finally(() => { responseOverrides = {}; });
  };
  return { run, steps, actions };
}

test("saved Luna response reproduces the SDK parse failure and succeeds through metered final selection", async () => {
  const sdk = new OpenAI({
    apiKey: "offline", maxRetries: 0, fetch: async () => Response.json(luna),
  });
  const raw = await sdk.responses.create({ model: "gpt-6-luna", input: "Synthetic" });
  assert.equal(raw.output_text.length, 6845);
  assert.throws(() => JSON.parse(raw.output_text), SyntaxError);

  const { run, steps, actions } = metered(luna.output, { usage: luna.usage });
  const accepted = await run();
  assert.deepEqual(accepted.output, JSON.parse(finalText));
  assert.deepEqual(accepted.usage, { input_tokens: 5632, output_tokens: 1273, total_tokens: 6905 });
  assert.deepEqual(steps["response:0"], {
    request_id: "req-synthetic", id: "synthetic-1", model: "gpt-6-luna", status: "completed",
    output_text: finalText, usage: luna.usage, raw_output: luna.output,
  });
  assert.deepEqual(await run(), accepted);
  assert.deepEqual(actions, ["begin", "response"]);
  assert.equal(calls, 1);
});

const [commentary, final] = luna.output;
const withFinalText = (text: string) => ({ ...final, content: [{ type: "output_text", text }] });
test("text fragments inside the sole final message can form one JSON object", async () => {
  const result = { ...JSON.parse(finalText), reasoning_note: 'Synthetic string containing "action": { }.' };
  const text = JSON.stringify(result);
  const { run } = metered([commentary, { ...final, content: [text.slice(0, 10), text.slice(10)].map(part => (
    { type: "output_text", text: part }
  )) }]);
  assert.deepEqual((await run()).output, result);
});

const invalid: Array<[string, unknown[], Record<string, unknown>?]> = [
  ["commentary only", [commentary]],
  ["duplicate final answers", [commentary, final, final]],
  ["mixed phased and unphased output", [{ ...commentary, phase: null }, final]],
  ["commentary after final", [final, commentary]],
  ["unknown phase", [{ ...final, phase: "future" }]],
  ["non-assistant message", [{ ...final, role: "user" }]],
  ["unfinished commentary", [{ ...commentary, status: "incomplete" }, final]],
  ["unfinished final answer", [commentary, { ...final, status: "in_progress" }]],
  ["unfinished reasoning", [{ type: "reasoning", status: "incomplete" }, final]],
  ["refusal followed by final answer", [{ ...commentary, content: [{ type: "refusal", refusal: "Synthetic" }] }, final]],
  ["multiple objects across final content parts", [{ ...final, content: [...final.content, ...final.content] }]],
  ["a second object in the final text", [withFinalText(finalText + finalText)]],
  ["trailing prose in the final text", [withFinalText(finalText + " trailing")]],
  ["wrong required-field type", [withFinalText(JSON.stringify({ ...JSON.parse(finalText), next_question: 123 }))]],
  ["missing required fields", [withFinalText('{"action":"ask_question"}')]],
  ["unexpected nested field", [withFinalText(finalText.replace('"conclusion":{', '"conclusion":{"extra":true,'))]],
  ["unexpected prototype key", [withFinalText(finalText.replace('"conclusion":{', '"conclusion":{"__proto__":{},'))]],
  ["duplicate key with equivalent escape", [withFinalText('{"\\u0061ction":"stop_and_conclude",' + finalText.slice(1))]],
  ["duplicate nested key", [withFinalText(finalText.replace('"conclusion":{', '"conclusion":{"summary":"Duplicate",'))]],
  ["contradictory completion details", [final], { incomplete_details: { reason: "max_output_tokens" } }],
  ["contradictory response error", [final], { error: { code: "server_error", message: "Synthetic" } }],
];
for (const [name, output, overrides] of invalid) {
  test(`invalid structured response settles once and stays terminal on replay: ${name}`, async () => {
    const { run, steps, actions } = metered(output, overrides);
    await assert.rejects(run(), { code: "AI_PROVIDER_INVALID_OUTPUT" });
    assert.deepEqual(steps["response:0"], {
      request_id: "req-synthetic", id: "synthetic-1", model: "gpt-6-luna", status: "completed", output_text: "",
      output_invalid: true, usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 }, raw_output: output,
    });
    await assert.rejects(run(), { code: "AI_PROVIDER_INVALID_OUTPUT" });
    assert.deepEqual(actions, ["begin", "response"]);
    assert.equal(calls, 1);
  });
}

test("an incomplete response settles and fails even with a valid-looking final answer", async () => {
  const { run, actions } = metered([final], { status: "incomplete" });
  await assert.rejects(run(), { code: "AI_PROVIDER_INCOMPLETE" });
  await assert.rejects(run(), { code: "AI_PROVIDER_INCOMPLETE" });
  assert.deepEqual(actions, ["begin", "response"]);
  assert.equal(calls, 1);
});

test("archived Luna token exhaustion settles once and cannot replay as a conclusion", async () => {
  const archived = require("./fixtures/luna-gi01-commentary-incomplete.json");
  const sdk = new OpenAI({ apiKey: "offline", maxRetries: 0, fetch: async () => Response.json(archived) });
  const raw = await sdk.responses.create({ model: "gpt-6-luna", input: "Synthetic" });
  assert.equal(raw.status, "incomplete");
  assert.equal(raw.incomplete_details?.reason, "max_output_tokens");
  assert.equal(raw.usage?.output_tokens, 4096);
  assert.equal(raw.output_text.length, 18114);
  assert.deepEqual(raw.output.map(item => item.type === "message" && item.phase), ["commentary"]);

  const { run, steps, actions } = metered(archived.output, archived);
  await assert.rejects(run(), { code: "AI_PROVIDER_INCOMPLETE" });
  await assert.rejects(run(), { code: "AI_PROVIDER_INCOMPLETE" });
  assert.deepEqual(actions, ["begin", "response"]);
  const receipt = steps["response:0"] as Record<string, unknown>;
  assert.deepEqual(receipt.raw_output, archived.output);
  assert.equal(receipt.status, "incomplete");
  assert.equal(calls, 1);
});

test("GPT-4.1 unphased output and legacy text-only receipts still work", async () => {
  const { run, steps, actions } = metered([{ ...final, phase: null }], { model: "gpt-4.1-2025-04-14" });
  assert.deepEqual((await run()).output, JSON.parse(finalText));
  steps["response:0"] = { model: "gpt-4.1-2025-04-14", output_text: finalText };
  assert.deepEqual((await run()).output, JSON.parse(finalText));
  assert.deepEqual(actions, ["begin", "response"]);
  assert.equal(calls, 1);
});

for (const route of ["analysis", "compare", "recommendation", "insights", "strategy"] as const) {
  test(route + " selects one final JSON message, settles invalid responses and never redispatches on replay", async () => {
    const format = { type: "json_schema", name: "synthetic", strict: true, schema: {
      type: "object", additionalProperties: false, properties: { result: { type: "string" } }, required: ["result"],
    } } as const;
    const valid = '{"result":"ok"}';
    for (const [output, expected] of [
      [[luna.output[0], withFinalText(valid)], "ok"],
      [[withFinalText(valid), withFinalText(valid)], "invalid"],
      [[withFinalText('{"result":"a","result":"b"}')], "invalid"],
      [[withFinalText('{}')], "invalid"],
      [[withFinalText('{')], "invalid"],
      [[luna.output[0]], "invalid"],
      [[withFinalText(valid)], "incomplete"],
    ] as const) {
      let dispatched = 0;
      const sdk = new OpenAI({ apiKey: "offline", maxRetries: 0, fetch: async (_url, init) => {
      lastRequest = JSON.parse(String(init?.body));
        dispatched++;
        return Response.json({ ...luna, status: expected === "incomplete" ? "incomplete" : "completed", output });
      } });
      const steps: Record<string, any> = {};
      const run = () => providerContext.run({
        op: { id: "test", owner: "fixture", steps }, call: 0, upload: 0, providerError: false,
        step: async (action, key, value) => { if (action === "response") steps[key] = value; },
      }, () => aiResponse(sdk, { model: "gpt-6-luna", input: "Synthetic", text: { format } }, route));
      for (let i = 0; i < 2; i++) {
        if (expected === "ok") assert.equal((await run()).output_text, valid);
        else await assert.rejects(run(), { code: expected === "incomplete" ? "AI_PROVIDER_INCOMPLETE" : "AI_PROVIDER_INVALID_OUTPUT" });
      }
      assert.equal(dispatched, 1);
      assert.deepEqual(steps["response:0"].usage, luna.usage);
      assert.equal(steps["response:0"].raw_output, undefined);
    }
  });
}

test("Phase 4 GI-01 stops at the unsupported intermediate upgrade, preserving the answer without retry", async () => {
  const captured = require("./fixtures/gi01-phase4-provenance.json");
  const outcome = await run(text(captured.followup));
  assert.equal(calls, 2);
  assert.equal(outcome.stop_reason, "harness_error");
  assert.match(outcome.harness_errors.join("\n"), /AI_PROVIDER_INCONSISTENT_CONCLUSION/);
  assert.deepEqual(outcome.trajectory.map((t: {role: string}) => t.role), ["assistant", "user"]);
});

const passage = "Drove analytics product improvements across funnel insights and experimentation reporting.";
const ownership = "Owned roadmap decisions across teams.";
function ownershipTurn(answer: string, original = passage): AgentTurnInput {
  const kickoff = turn();
  kickoff.candidate_evidence = [{
    source_type: "resume", claim: "Drove improvements", resume_excerpt: passage,
    evidence_level: "supporting", origin_user_turn_index: -1,
    dimensions: { ownership: "partial", scope: "", complexity: "", outcome: "" },
  }];
  const row = { investigation_id: "GI-01", user_id: "synthetic", created_at: "" };
  return {
    ...followup,
    context: { ...followup.context, resume: { id: null, file_name: null, source: textSource(original) } },
    transcript: [
      { ...row, id: "question", turn_index: 0, role: "assistant", content: kickoff.next_question, structured: kickoff },
      { ...row, id: "answer", turn_index: 1, role: "user", content: answer, structured: null },
    ],
    prior_decision_state: kickoff.decision_state,
  };
}

function ratings() {
  const format = lastRequest.text?.format;
  assert.equal(format?.type, "json_schema");
  assert.equal(format.strict, true);
  const properties = format.schema.properties as Record<string, any>;
  return [
    properties.decision_state.properties.current_conclusion.properties.resume_evidence.enum,
    properties.conclusion.properties.resume_evidence.enum,
  ];
}

for (const fit of ["meets", "partial"] as const) {
  test(`GI-01 saved answer: unsupported résumé upgrade cannot be generated on an ask turn with ${fit} fit`, async () => {
    const input = ownershipTurn("I owned the roadmap. My résumé omits that decision.");
    const question = turn();
    const axes = question.decision_state.current_conclusion;
    axes.underlying_capability = "demonstrated";
    axes.target_role_fit = fit;
    axes.resume_evidence = "demonstrates";
    question.candidate_evidence = (input.transcript[0].structured as AgentTurnOutput).candidate_evidence;
    calls = 0;
    payloads = [text(question)];
    await assert.rejects(runAgentTurnFull(input, { unmeteredEvaluation: true }), { code: "AI_PROVIDER_INVALID_OUTPUT" });
    assert.equal(calls, 1);
    for (const allowed of ratings()) assert.deepEqual(allowed, ["partial", "does_not_demonstrate"]);
    assert.equal(axes.resume_evidence, "demonstrates");

    // An independent valid generation can advance the interview with the same saved answer.
    axes.resume_evidence = "partial";
    payloads = [text(question)];
    const { output } = await runAgentTurnFull(input, { unmeteredEvaluation: true });
    assert.deepEqual(output, question);
    assert.equal(calls, 2);
  });
}

test("GI-01 accepts a consistent stop, but a quoted interview claim cannot unlock a résumé upgrade", async () => {
  const terminal: AgentTurnOutput = structuredClone(require("./fixtures/gi01-phase4-provenance.json").terminal);
  terminal.decision_state.current_conclusion.resume_evidence = "partial";
  terminal.conclusion.resume_evidence = "partial";
  for (const quote of [ownership, passage]) {
    const input = ownershipTurn(`My résumé says “${quote}”`);
    payloads = [text(terminal)];
    const { output } = await runAgentTurnFull(input, { unmeteredEvaluation: true });
    assert.deepEqual(output, terminal);
    for (const allowed of ratings()) assert.ok(!allowed.includes("demonstrates"));
  }
});

test("an overlooked pasted passage still requires direct evidence and never changes the next request's schema", async () => {
  const input = ownershipTurn(`My résumé says “${ownership}”`, passage + " " + ownership);
  const question = turn();
  question.decision_state.current_conclusion.resume_evidence = "demonstrates";
  payloads = [text(question)];
  await assert.rejects(runAgentTurnFull(input, { unmeteredEvaluation: true }), { code: "AI_PROVIDER_INCONSISTENT_CONCLUSION" });
  const kickoff = input.transcript[0].structured as AgentTurnOutput;
  question.candidate_evidence = [{ ...kickoff.candidate_evidence[0], claim: ownership, resume_excerpt: ownership, evidence_level: "direct" }];
  payloads = [text(question)];
  assert.deepEqual((await runAgentTurnFull(input, { unmeteredEvaluation: true })).output, question);
  for (const allowed of ratings()) assert.ok(allowed.includes("demonstrates"));
  payloads = [text(turn())];
  await runAgentTurnFull(ownershipTurn("Interview only"), { unmeteredEvaluation: true });
  for (const allowed of ratings()) assert.ok(!allowed.includes("demonstrates"));
});

test("uploaded résumé reassessment uses the pre-answer citation level, never a quote supplied by the interview", async () => {
  const input = ownershipTurn(`“${ownership}”`);
  input.context.resume = { id: "stored", file_name: "synthetic.pdf" };
  input.openai_resume_file_id = "file-synthetic";
  const kickoff = input.transcript[0].structured as AgentTurnOutput;
  const direct = { ...kickoff.candidate_evidence[0], claim: ownership, resume_excerpt: ownership, evidence_level: "direct" as const };
  const question = turn();
  question.decision_state.current_conclusion.resume_evidence = "demonstrates";
  question.candidate_evidence = [direct];
  payloads = [text(question)];
  await assert.rejects(runAgentTurnFull(input, { unmeteredEvaluation: true }), { code: "AI_PROVIDER_INVALID_OUTPUT" });
  for (const allowed of ratings()) assert.ok(!allowed.includes("demonstrates"));

  kickoff.candidate_evidence.push(direct);
  payloads = [text(question)];
  assert.deepEqual((await runAgentTurnFull(input, { unmeteredEvaluation: true })).output, question);
  for (const allowed of ratings()) assert.ok(allowed.includes("demonstrates"));
});
