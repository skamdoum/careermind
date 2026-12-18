// Read-only side report. Frozen literal rubrics and judge scores stay in their
// original reports, including for trajectories with consistency findings.
import { readFileSync } from "node:fs";
import { conclusionConsistencyIssues } from "../../lib/gap-investigation/conclusion-consistency";
import type { ScenarioResult } from "./types";

const source = process.argv[2];
if (!source || process.argv.length !== 3) {
  throw new Error("Usage: node --import tsx scripts/eval/conclusion-diagnostics.ts <raw-or-rescored-report.json>");
}

const rows: ScenarioResult[] = JSON.parse(readFileSync(source, "utf8"));
if (!Array.isArray(rows)) throw new Error("Expected an array of frozen scenario results");
const diagnostics = rows.map(row => {
  const terminal = row.trajectory.at(-1)?.structured;
  const issues = terminal?.action === "stop_and_conclude" ? conclusionConsistencyIssues(terminal) : null;
  return {
    model: row.model,
    scenario: row.scenario_id,
    repeat: row.run_index + 1,
    status: issues === null ? "not_scored" : issues.length ? "inconsistent" : "no_issues",
    issues,
  };
});

console.log(JSON.stringify({ diagnostic: "terminal_evidence_gap_consistency", diagnostics }, null, 2));
