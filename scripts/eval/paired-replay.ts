import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import OpenAI from "openai";
import { loadDotEnvLocal } from "./env";
import { PilotGuard, installPilot, diagnosticJSON } from "./pilot-guard";
import { reconstructFollowup, analyzeSchemaOutput, validateSchemaSubset } from "./reconstruct-followup";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
let guard: PilotGuard | undefined;
async function main() {
  loadDotEnvLocal();
  if (!process.argv.includes("--live")) throw Error("Paired replay requires explicit --live authorization");
  const source = "scripts/eval/reports/2026-11-15T14-10-49-387Z-gpt-6-luna";
  const control = JSON.parse(fs.readFileSync(`${source}/pilot-control.json`, "utf8"));
  const partial = JSON.parse(fs.readFileSync(`${source}/partial-trajectory.json`, "utf8"));
  const kickoff = partial.trajectory[0].structured;
  assert.deepEqual(kickoff, JSON.parse(control.receipts[0].rawOutput[0].content[0].text));
  const base = await reconstructFollowup(kickoff, partial.trajectory[1].content);
  assert.equal(base.text?.format?.type, "json_schema");
  const format = base.text!.format as OpenAI.Responses.ResponseFormatTextJSONSchemaConfig;
  validateSchemaSubset(format.schema);
  assert.equal(hash(format.schema), "925a62c03ad3dc10c8e7c28f7eb0962723b635c2865fd0d0f631f12a57eed355", "Production schema changed from reconstructed diagnostic");
  const resume = fs.readFileSync("scripts/eval/resumes/GI-01-growth-analytics-thin.txt");
  assert.equal(resume.length, 1049);
  guard = new PilotGuard(resume.length, Number(process.env.EVAL_SPEND_LIMIT_USD ?? 1), false, true);
  installPilot(guard);
  const reportDir = path.join("scripts/eval/reports", `${new Date().toISOString().replace(/[:.]/g, "-")}-gi01-paired-replay`);
  fs.mkdirSync(reportDir, { recursive: false });
  guard.reportPath = path.join(reportDir, "pilot-control.json"); guard.save();
  console.log(`[paired] maximum $${guard.maximumUsd().toFixed(6)}, threshold $${guard.threshold}; ${reportDir}`);
  const client = new OpenAI({ maxRetries: 0, timeout: 60000 });
  for (const model of ["gpt-6-luna", "gpt-6-sol"]) { await client.models.retrieve(model); console.log(`[paired] access verified: ${model}`); }
  guard.beginScenario("GI-01-strong-hidden-evidence");
  const file = await client.files.create({ file: new File([resume], "GI-01-growth-analytics-thin.txt", { type: "text/plain" }), purpose: "user_data" });
  assert.ok(Array.isArray(base.input));
  for (const item of base.input) if (item.type === "message" || "role" in item) {
    if (Array.isArray(item.content)) for (const part of item.content) if (part.type === "input_file") part.file_id = file.id;
  }
  base.max_output_tokens = 4096; base.service_tier = "default";
  const frozenJSON = JSON.stringify({ ...base, model: undefined });
  fs.writeFileSync(path.join(reportDir, "frozen-request.json"), diagnosticJSON({ source, fixtureSha256: createHash("sha256").update(resume).digest("hex"), schemaHash: hash(format.schema), frozenBodyHash: hash(JSON.parse(frozenJSON)), request: JSON.parse(frozenJSON), options: { maxRetries: 0, timeout: 60000 } }));
  const results = [];
  for (const model of ["gpt-6-luna", "gpt-6-sol"]) {
    const response = await client.responses.create({ ...JSON.parse(frozenJSON), model });
    const analysis = analyzeSchemaOutput(response.output, format.schema);
    results.push({ model, status: response.status, incompleteDetails: response.incomplete_details, usage: response.usage, analysis });
    fs.writeFileSync(path.join(reportDir, "comparison.json"), diagnosticJSON(results));
    console.log(`[paired] ${model}: ${response.status}; schema-valid=${analysis.exactlyOneSchemaObject}`);
  }
  console.log(`[paired] complete; estimated token cost $${guard.estimatedUsd.toFixed(7)}`);
}
main().catch(error => {
  guard?.recordFailure(error);
  console.error(diagnosticJSON(error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error));
  process.exitCode = 1;
});
