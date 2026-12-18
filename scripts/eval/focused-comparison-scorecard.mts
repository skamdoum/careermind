// Offline report assembly. Preserve the frozen rescore and never infer human
// judgments from the automated grounding or literal rubric.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { conclusionConsistencyIssues } from "../../lib/gap-investigation/conclusion-consistency";
import type { ScenarioResult } from "./types";

type Scheduled = { scenario: string; model: string; repeat: number };
type Attempt = Pick<Scheduled, "scenario" | "model"> & { repeat?: number; run?: number };
type LedgerCall = {
  model?: string;
  path?: string;
  scope: { scenario: string; model: string; kind: "trajectory" | "judge"; run: number };
  latencyMs?: number;
  receipt?: { status?: string; usage?: {
    input_tokens: number; output_tokens: number;
    output_tokens_details?: { reasoning_tokens?: number };
  } };
  estimatedUsd?: number | null;
  selector?: string;
  reused?: boolean;
};
type Ledger = {
  records: LedgerCall[];
  evidence?: string;
  pending?: number;
  settled?: number;
  peakExposure?: number;
  stopped?: unknown;
};
type Manifest = {
  models: { id: string; effort: string | null }[];
  schedule: Scheduled[];
};

const [directory, mode, ...extra] = process.argv.slice(2);
assert.ok(directory && (!mode || mode === "--blind") && !extra.length,
  "Usage: node --import tsx scripts/eval/focused-comparison-scorecard.mts <report-directory> [--blind]");
const path = (name: string) => join(directory, name);
const read = <T,>(name: string): T => JSON.parse(readFileSync(path(name), "utf8"));
const readOptional = <T,>(name: string, fallback: T): T => existsSync(path(name)) ? read<T>(name) : fallback;
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const manifest = read<Manifest>("manifest.json");
const recordedLedger = readOptional<Ledger>("ledger.json", { records: [] });
const mockOnly = recordedLedger.evidence === "offline_mock_only";
if (mode === "--blind") assert.ok(!mockOnly, "Offline mock trajectories are ineligible for human quality scoring");
const attempts = mockOnly ? [] : readOptional<Attempt[]>("attempts.json", []);
const rows = mockOnly ? [] : readOptional<ScenarioResult[]>("rescored-raw.json", []);
const ledger: Ledger = mockOnly ? { records: [] } : recordedLedger;
const scenarioKey = (scenario: string, model: string, repeat: number) => JSON.stringify([scenario, model, repeat]);
const key = (row: Scheduled) => scenarioKey(row.scenario, row.model, row.repeat);
const keys = new Set(manifest.schedule.map(key));
assert.equal(keys.size, manifest.schedule.length, "Duplicate manifest slots");
const attempted = new Set(attempts.map(row => scenarioKey(row.scenario, row.model, row.repeat ?? (row.run ?? 0) + 1)));
assert.equal(attempts.length, attempted.size, "Duplicate attempted slots");
assert.ok([...attempted].every(id => keys.has(id)), "Attempt outside the manifest");
const rowsByKey = new Map(rows.map(row => [scenarioKey(row.scenario_id, row.model, row.run_index + 1), row]));
assert.equal(rowsByKey.size, rows.length, "Duplicate rescored rows");
assert.ok([...rowsByKey.keys()].every(id => attempted.has(id)), "Scored result without a matching attempt");

function summarize(values: (number | undefined | null)[]) {
  const measured = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
  return { count: measured.length, total: measured.length ? measured.reduce((sum, value) => sum + value, 0) : null };
}
const mean = (sample: ReturnType<typeof summarize>) => sample.total === null ? null : sample.total / sample.count;
const completed = (row?: ScenarioResult) => row?.trajectory.at(-1)?.structured?.action === "stop_and_conclude";
const isGeneration = (call: LedgerCall) => call.scope.kind === "trajectory" && call.model === call.scope.model
  && (!call.path || call.path === "/v1/responses");
const trials = manifest.schedule.map(slot => {
  const row = rowsByKey.get(key(slot));
  const terminal = row?.trajectory.at(-1)?.structured;
  const calls = ledger.records.filter(call => call.scope.model === slot.model && call.scope.scenario === slot.scenario
    && call.scope.run + 1 === slot.repeat);
  const generated = calls.filter(isGeneration);
  const fresh = generated.filter(call => !call.reused);
  return {
    ...slot,
    status: completed(row) ? "terminal_output" : attempted.has(key(slot)) ? "no_terminal_output" : "unattempted",
    stopReason: row?.stop_reason ?? null,
    literalPass: completed(row) ? row!.overall_pass : null,
    classification: row?.actual.classification ?? null,
    classificationMatch: completed(row) ? row!.deterministic.classification_match : null,
    resumeEvidence: row?.actual.resume_evidence ?? null,
    resumeEvidenceMatch: completed(row) ? row!.deterministic.resume_evidence_match : null,
    residualGap: row?.actual.residual_gap ?? null,
    residualRequiredButMissing: completed(row) ? row!.deterministic.residual_gap_required_but_missing : null,
    automatedResidualQuality: row?.judges?.residual_gap_quality ?? null,
    deterministicGroundingViolations: row?.deterministic.grounding_violations ?? null,
    automatedGrounding: row?.judges ? { pass: row.judges.grounding_pass, total: row.judges.grounding_total } : null,
    groundingRejects: row?.grounding_rejects ?? [],
    consistencyIssues: terminal ? conclusionConsistencyIssues(terminal) : [],
    frozenFailureReasons: row?.fail_reasons ?? [],
    harnessErrors: row?.harness_errors ?? [],
    generationAttempts: generated.length,
    receivedCompletedGenerationResponses: generated.filter(call => call.receipt?.status === "completed").length,
    receivedGenerationResponses: generated.filter(call => call.receipt).length,
    generationOutcomes: generated.map(call => ({
      responseReceived: Boolean(call.receipt), status: call.receipt?.status ?? null,
      selector: call.selector ?? null, latencyMs: call.latencyMs ?? null,
    })),
    freshGenerationLatencyMs: summarize(fresh.map(call => call.latencyMs)),
    freshEstimatedGenerationUsd: summarize(fresh.map(call => call.estimatedUsd)),
    freshEstimatedJudgeUsd: summarize(calls.filter(call => call.scope.kind === "judge" && !call.reused).map(call => call.estimatedUsd)),
  };
});

const arms = manifest.models.map(model => {
  const data = trials.filter(row => row.model === model.id);
  const liveCalls = ledger.records.filter(call => call.scope.model === model.id && !call.reused);
  const generation = liveCalls.filter(isGeneration);
  const terminal = data.filter(row => row.status === "terminal_output");
  return {
    model: model.id, effort: model.effort,
    planned: data.length,
    attempted: data.filter(row => row.status !== "unattempted").length,
    terminal: terminal.length,
    literalPasses: terminal.filter(row => row.literalPass === true).length,
    classificationMatches: terminal.filter(row => row.classificationMatch === true).length,
    resumeEvidenceMatches: terminal.filter(row => row.resumeEvidenceMatch === true).length,
    missingResiduals: terminal.filter(row => row.residualRequiredButMissing === true).length,
    meanAutomatedResidualQuality: mean(summarize(data.map(row => row.automatedResidualQuality))),
    groundPass: terminal.reduce((sum, row) => sum + (row.automatedGrounding?.pass ?? 0), 0),
    groundTotal: terminal.reduce((sum, row) => sum + (row.automatedGrounding?.total ?? 0), 0),
    liveGenerationRequests: generation.length,
    liveGenerationReceipts: generation.filter(call => call.receipt).length,
    completedGenerationReceipts: generation.filter(call => call.receipt?.status === "completed").length,
    selectorAcceptedGenerationResponses: generation.filter(call => call.selector === "accepted").length,
    meanLiveGenerationLatencyMs: mean(summarize(generation.map(call => call.latencyMs))),
    inputTokens: summarize(generation.map(call => call.receipt?.usage?.input_tokens)),
    outputTokens: summarize(generation.map(call => call.receipt?.usage?.output_tokens)),
    reasoningTokens: summarize(generation.map(call => call.receipt?.usage?.output_tokens_details?.reasoning_tokens)),
    estimatedGenerationCostUsd: summarize(generation.map(call => call.estimatedUsd)),
    estimatedJudgeCostUsd: summarize(liveCalls.filter(call => call.scope.kind === "judge").map(call => call.estimatedUsd)),
    humanSemanticPasses: null,
  };
});

const overview = {
  evidence: attempts.length ? "attempted_results_unreviewed" : "no_paid_evidence",
  humanReview: "pending_independent_reconciled_labels",
  spentEstimateUsd: summarize(ledger.records.filter(call => !call.reused).map(call => call.estimatedUsd)),
  ledger: { pendingNanoUsd: ledger.pending ?? null, settledNanoUsd: ledger.settled ?? null,
    peakExposureNanoUsd: ledger.peakExposure ?? null, stop: ledger.stopped ?? null },
  arms, trials,
};
writeFileSync(path("scorecard.json"), json(overview));

const ratio = (n: number, denominator: number) => denominator ? `${n}/${denominator}` : "—";
const dollars = (amount: number | null) => amount === null ? "—" : `$${amount.toFixed(6)}`;
const latency = (ms: number | null) => ms === null ? "—" : `${(ms / 1000).toFixed(2)}s`;
const markdown = [
  "# Focused Gap Investigation comparison",
  "",
  attempts.length ? "Human semantic review is pending. Observed results are not release authorization." : "No paid results. The scorecard is staged for the matched pilot.",
  "",
  "| Model | Attempted / planned | Terminal outputs | Frozen literal pass | Exact classification | Exact resume evidence | Missing residual | Mean residual quality (Mini, 1–5) | Automated grounding | Selector accepted / attempted generation | Completed / received generation | Mean generation API latency | Estimated generation spend |",
  "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ...arms.map(arm => [
    arm.model, ratio(arm.attempted, arm.planned), arm.terminal,
    ratio(arm.literalPasses, arm.terminal), ratio(arm.classificationMatches, arm.terminal),
    ratio(arm.resumeEvidenceMatches, arm.terminal), ratio(arm.missingResiduals, arm.terminal),
    arm.meanAutomatedResidualQuality?.toFixed(2) ?? "—",
    ratio(arm.groundPass, arm.groundTotal), ratio(arm.selectorAcceptedGenerationResponses, arm.liveGenerationRequests),
    ratio(arm.completedGenerationReceipts, arm.liveGenerationReceipts),
    latency(arm.meanLiveGenerationLatencyMs), dollars(arm.estimatedGenerationCostUsd.total),
  ].join(" | ")).map(row => `| ${row} |`),
  "",
  "Receipt-only latency and spend exclude records with missing measurements. Machine grounding results do not adjudicate material unsupported claims.",
  "The structured-output selector, literal rubric and human semantic review are separate evidence.",
  "",
  "See scorecard.json for each trial’s stop, output selector, grounding rejects, terminal consistency and frozen failure reasons.",
];
writeFileSync(path("scorecard.md"), markdown.join("\n") + "\n");

if (mode === "--blind") {
  const eligible = rows.filter(completed);
  assert.ok(eligible.length, "No terminal trajectories to review");
  assert.ok(!existsSync(path("blind-review.json")) && !existsSync(path("blind-key.json")),
    "Do not replace the active blinded packet or attribution key");
  const pairs = eligible.map(row => ({ id: randomBytes(12).toString("hex"), row })).sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(path("blind-key.json"), json(pairs.map(({ id, row }) => ({
    id, scenario: row.scenario_id, model: row.model, repeat: row.run_index + 1,
  }))), { mode: 0o600, flag: "wx" });
  writeFileSync(path("blind-review.json"), json(pairs.map(({ id, row }) => ({
    id, scenario: row.scenario_id,
    trajectory: row.trajectory.map(({ index, role, content, structured }) => ({ index, role, content, structured })),
  }))), { mode: 0o600, flag: "wx" });
}
