/* eslint-disable @typescript-eslint/no-explicit-any -- Temporary SDK/upload/database boundary doubles capture real production request construction offline. */
import Module, { createRequire } from "node:module";
import assert from "node:assert/strict";
import type OpenAI from "openai";
import type { AgentTurnOutput } from "../../lib/gap-investigation/agent";

// No kickoff generation or full scenario is executed against OpenAI. Drive the
// existing builder using the saved kickoff, capture the follow-up, then stop.
export async function reconstructFollowup(kickoff: AgentTurnOutput, expectedAnswer: string) {
  return reconstructInvestigationRequest([kickoff], [expectedAnswer]);
}

// Capture the next request after replaying a frozen assistant/user prefix.
export async function reconstructInvestigationRequest(prefix: readonly AgentTurnOutput[], expectedAnswers: readonly string[], scenarioId = "GI-01-strong-hidden-evidence") {
  assert.ok(prefix.length > 0);
  assert.equal(prefix.length, expectedAnswers.length);
  assert.ok(["GI-01-strong-hidden-evidence", "GI-05-participation-vs-ownership", "GI-06-altitude-senior-to-principal"].includes(scenarioId));
  const require = createRequire(import.meta.url);
  const captured: OpenAI.Responses.ResponseCreateParamsNonStreaming[] = [];
  // Each capture needs a fresh agent singleton bound to this invocation's mock.
  const modules = ["./invoke-agent.ts", "../../lib/gap-investigation/agent.ts"]
    .map(path => require.resolve(path));
  const previousModules = modules.map(path => require.cache[path]);
  for (const path of modules) delete require.cache[path];
  const load = (Module as any)._load;
  (Module as any)._load = function(name: string, ...args: unknown[]) {
    if (name === "server-only") return {};
    if (/lib\/supabase\/admin(?:\.ts)?$/.test(name)) return { supabaseAdmin: {} };
    if (name === "./openai-file-cache") return { uploadOrReuseResume: async () => ({ file_id: "file-reconstructed-placeholder" }) };
    if (name === "openai") return class {
      responses = { create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => {
        captured.push(structuredClone(body));
        const prior = prefix[captured.length - 1];
        if (!prior) throw Error("Offline follow-up capture complete");
        const text = JSON.stringify(prior);
        return {
          status: "completed", output_text: text,
          output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] }],
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
        };
      } };
    };
    return load.call(this, name, ...args);
  };
  try {
    const { runScenarioAgent } = require("./invoke-agent.ts");
    const scenario = require(`./scenarios/${scenarioId}.json`);
    const outcome = await runScenarioAgent({ scenario, modelOverride: "gpt-6-luna", reasoningEffort: "none", scenarioHardMax: scenario.expected.hard_max_turns });
    assert.equal(captured.length, prefix.length + 1, "Exactly the frozen prefix and next request must be constructed offline");
    assert.deepEqual(outcome.trajectory.filter((turn: { role: string }) => turn.role === "user").map((turn: { content: string }) => turn.content),
      expectedAnswers, "Reconstructed simulator answers differ from the saved trajectory");
    for (const request of captured.slice(1)) {
      assert.deepEqual(captured[0].text, request.text, "Schema must be identical across turns");
      assert.deepEqual((captured[0].input as any[])[0], (request.input as any[])[0], "System instructions must be identical");
    }
    return captured[captured.length - 1];
  } finally {
    (Module as any)._load = load;
    modules.forEach((path, index) => {
      const previous = previousModules[index];
      if (previous) require.cache[path] = previous;
      else delete require.cache[path];
    });
  }
}

// The production schema uses only this simple subset. Reject unsupported schema
// keywords before spending, so the comparison never silently skips validation.
export function validateSchemaSubset(schema: any) {
  for (const key of Object.keys(schema)) if (!["type", "properties", "required", "additionalProperties", "items", "enum"].includes(key)) throw Error(`Unsupported diagnostic schema keyword: ${key}`);
  for (const item of Object.values(schema.properties ?? {})) validateSchemaSubset(item);
  if (schema.items) validateSchemaSubset(schema.items);
}
export function analyzeSchemaOutput(output: unknown, schema: any) {
  let text = "";
  let phases: unknown[] = [];
  const errors: string[] = [];
  function validate(value: any, rule: any, path = "$") {
    const valid = rule.type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value) : rule.type === "array" ? Array.isArray(value) : rule.type === "integer" ? Number.isInteger(value) : typeof value === rule.type;
    if (!valid) { errors.push(`${path}:type`); return; }
    if (rule.enum && !rule.enum.includes(value)) errors.push(`${path}:enum`);
    if (rule.type === "object") {
      for (const key of rule.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}:missing`);
      for (const [key, item] of Object.entries(value)) {
        if (rule.properties?.[key]) validate(item, rule.properties[key], `${path}.${key}`);
        else if (rule.additionalProperties === false) errors.push(`${path}.${key}:extra`);
      }
    }
    if (rule.type === "array") value.forEach((item: unknown, i: number) => validate(item, rule.items, `${path}[${i}]`));
  }
  let jsonError: string | null = null;
  try {
    if (!Array.isArray(output)) throw Error("Output must be an array");
    const messages = output.filter(item => item?.type === "message");
    phases = messages.map(item => item.phase ?? null);
    text = messages.flatMap(item => {
      if (!Array.isArray(item.content)) throw Error("Message content must be an array");
      return item.content;
    }).filter(item => item?.type === "output_text").map(item => {
      if (typeof item.text !== "string") throw Error("Output text must be a string");
      return item.text;
    }).join("");
    validate(JSON.parse(text), schema);
  } catch (error) { jsonError = error instanceof Error ? error.message : String(error); }
  return { exactlyOneSchemaObject: !jsonError && errors.length === 0, jsonError, schemaErrors: errors,
    textLength: text.length, actionKeyOccurrences: (text.match(/"action"\s*:/g) ?? []).length, phases };
}
