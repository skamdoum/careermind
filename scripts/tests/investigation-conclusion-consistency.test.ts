import type { AgentTurnInput } from "../../lib/gap-investigation/agent";
import { assertResumeEvidence } from "../../lib/gap-investigation/resume-evidence";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  assertConclusionConsistency,
  conclusionConsistencyIssues,
} from "../../lib/gap-investigation/conclusion-consistency";
import type { AgentTurnOutput } from "../../lib/gap-investigation/agent";

type ConclusionTurn = Pick<AgentTurnOutput, "action" | "conclusion">;
const archived = JSON.parse(readFileSync(new URL("./fixtures/gi01-phase1-conclusions.json", import.meta.url), "utf8")) as {
  pairedGI01: Record<"gpt-4.1" | "gpt-6-luna", AgentTurnOutput>;
  controls: Record<string, ConclusionTurn>;
};

test("the archived Luna final GI-01 conclusion is rejected without modifying the raw turn", () => {
  const turn = structuredClone(archived.pairedGI01["gpt-6-luna"]);
  assert.deepEqual(conclusionConsistencyIssues(turn), [
    "evidence_gap_resume_demonstrates",
    "evidence_gap_residual_missing",
  ]);
  assert.throws(() => assertConclusionConsistency(turn), {
    status: 502,
    code: "AI_PROVIDER_INCONSISTENT_CONCLUSION",
  });
  assert.deepEqual(turn, archived.pairedGI01["gpt-6-luna"]);
});

test("the matched GPT-4.1 GI-01 conclusion is valid despite meeting target fit", () => {
  assert.deepEqual(conclusionConsistencyIssues(archived.pairedGI01["gpt-4.1"]), []);
  assert.doesNotThrow(() => assertConclusionConsistency(archived.pairedGI01["gpt-4.1"]));
});

test("an evidence gap accepts does_not_demonstrate when the resume omission is populated", () => {
  const { action, conclusion } = archived.pairedGI01["gpt-4.1"];
  assert.deepEqual(conclusionConsistencyIssues({
    action, conclusion: { ...conclusion, resume_evidence: "does_not_demonstrate" },
  }), []);
});

test("contradictory resume evidence fails even when the residual is populated", () => {
  const { action, conclusion } = archived.pairedGI01["gpt-4.1"];
  assert.deepEqual(conclusionConsistencyIssues({
    action, conclusion: { ...conclusion, resume_evidence: "demonstrates" },
  }), ["evidence_gap_resume_demonstrates"]);
});

test("an evidence gap cannot use whitespace in place of a resume-only residual", () => {
  const { action, conclusion } = archived.pairedGI01["gpt-4.1"];
  assert.deepEqual(conclusionConsistencyIssues({
    action, conclusion: { ...conclusion, residual_gap: " \t\n" },
  }), ["evidence_gap_residual_missing"]);
});

test("ask-turn conclusion placeholders do not become terminal diagnostics", () => {
  const { conclusion } = archived.pairedGI01["gpt-6-luna"];
  assert.deepEqual(conclusionConsistencyIssues({
    action: "ask_question",
    conclusion: {
      ...conclusion, classification: "partial_evidence", underlying_capability: "partial",
      resume_evidence: "partial", target_role_fit: "partial", summary: "",
    },
  }), []);
  assert.deepEqual(conclusionConsistencyIssues({ action: "ask_question", conclusion }), []);
});

for (const [caseId, turn] of Object.entries(archived.controls)) {
  test(`GI-${caseId} retains its existing ${turn.conclusion.classification} conclusion`, () => {
    assert.equal(turn.action, "stop_and_conclude");
    assert.deepEqual(conclusionConsistencyIssues(turn), []);
  });
}


const captured = JSON.parse(readFileSync(new URL("./fixtures/gi01-phase4-provenance.json", import.meta.url), "utf8")) as {
  resume: string; answers: string[]; kickoff: AgentTurnOutput["decision_state"];
  followup: AgentTurnOutput; terminal: AgentTurnOutput;
};
const inconsistent = { code: "AI_PROVIDER_INCONSISTENT_CONCLUSION" };

test("GI-01 interview ownership and 2.4x impact establish capability and fit only", () => {
  const { kickoff, followup, terminal, resume } = structuredClone(captured);
  assert.throws(() => assertResumeEvidence(followup, kickoff, [], resume), inconsistent);
  assert.throws(() => assertResumeEvidence(terminal, kickoff, [], resume), inconsistent);
  assert.throws(() => assertConclusionConsistency(terminal), inconsistent);
  followup.decision_state.current_conclusion.resume_evidence = "partial";
  terminal.decision_state.current_conclusion.resume_evidence = "partial";
  assert.throws(() => assertResumeEvidence(terminal, followup.decision_state, [], resume), inconsistent);
  terminal.conclusion.resume_evidence = "partial";
  assertResumeEvidence(followup, kickoff, [], resume);
  assertResumeEvidence(terminal, followup.decision_state, [], resume);
  assertConclusionConsistency(terminal);
  assert.equal(terminal.conclusion.classification, "evidence_gap");
  assert.equal(terminal.conclusion.underlying_capability, "demonstrated");
  assert.equal(terminal.conclusion.target_role_fit, "meets");
  assert.match(terminal.conclusion.residual_gap, /resume omits/i);
});

test("no ownership in resume: neither an answer, inference nor falsely attributed quote upgrades it", () => {
  const { kickoff, followup, answers } = structuredClone(captured);
  kickoff.current_conclusion.resume_evidence = "does_not_demonstrate";
  const resume = "Participated in planning.";
  followup.decision_state.current_conclusion.resume_evidence = "does_not_demonstrate";
  assertResumeEvidence(followup, kickoff, [], resume);
  followup.decision_state.current_conclusion.resume_evidence = "partial";
  const item = followup.candidate_evidence.find(e => e.source_type === "user")!;
  followup.candidate_evidence = [item];
  item.resume_excerpt = answers[0];
  for (const source of ["user", "inference", "resume"] as const) {
    item.source_type = source;
    assert.throws(() => assertResumeEvidence(followup, kickoff, [], resume), inconsistent);
  }
  item.origin_user_turn_index = -1;
  assert.throws(() => assertResumeEvidence(followup, kickoff, [], resume), inconsistent);
});

test("overlooked direct ownership can be reassessed from frozen text or a pre-answer file citation", () => {
  const { kickoff, followup } = structuredClone(captured);
  const item = followup.candidate_evidence[0];
  item.claim = item.resume_excerpt = "Owned roadmap decisions across teams.";
  item.evidence_level = "direct";
  followup.candidate_evidence = [item];
  assertResumeEvidence(followup, kickoff, [], "PM role. Owned roadmap decisions\nacross teams.");
  const transcript = [{role:"assistant", structured:{candidate_evidence:[{...item}]}}] as AgentTurnInput["transcript"];
  assertResumeEvidence(followup, kickoff, transcript);
  const weaker = [{role:"assistant", structured:{candidate_evidence:[{...item, evidence_level:"supporting"}]}}] as AgentTurnInput["transcript"];
  assert.throws(() => assertResumeEvidence(followup, kickoff, weaker), inconsistent);
  item.resume_excerpt = "Owned a separate product.";
  assert.throws(() => assertResumeEvidence(followup, kickoff, transcript), inconsistent);
  item.resume_excerpt = " ";
  assert.throws(() => assertResumeEvidence(followup, kickoff, [], "PM role."), inconsistent);
});

test("kickoff cannot claim demonstrates using only interview or supporting items", () => {
  assert.throws(() => assertResumeEvidence(captured.followup, null, []), inconsistent);
});

test("a scope mismatch cannot contradict the working resume assessment at stop", () => {
  const { terminal, kickoff } = structuredClone(captured);
  kickoff.current_conclusion.resume_evidence = "demonstrates";
  const axes = { underlying_capability: "demonstrated", resume_evidence: "demonstrates", target_role_fit: "partial" } as const;
  terminal.decision_state.current_conclusion = axes;
  terminal.conclusion = { ...archived.controls["03"].conclusion, ...axes, resume_evidence: "does_not_demonstrate" };
  assert.throws(() => assertResumeEvidence(terminal, kickoff, []), inconsistent);
  assert.equal(terminal.conclusion.resume_evidence, "does_not_demonstrate");
  terminal.conclusion.resume_evidence = "demonstrates";
  assertResumeEvidence(terminal, kickoff, []);
  assertConclusionConsistency(terminal);
});

for (const [id, distinction, classification, capability, resume] of [
  ["02", "no product ownership", "capability_gap", "not_demonstrated", "does_not_demonstrate"],
  ["06", "Senior versus Principal", "scope_mismatch", "demonstrated", "demonstrates"],
  ["03", "API feature versus platform strategy", "scope_mismatch", "demonstrated", "demonstrates"],
  ["05", "decision support versus ownership", "capability_gap", "not_demonstrated", "does_not_demonstrate"],
] as const) test("preserves " + distinction, () => {
  const { terminal, kickoff } = structuredClone(captured);
  terminal.conclusion = structuredClone(archived.controls[id].conclusion);
  const c = terminal.conclusion;
  assert.deepEqual([c.classification, c.underlying_capability, c.resume_evidence], [classification, capability, resume]);
  assert.notEqual(c.target_role_fit, "meets");
  kickoff.current_conclusion.resume_evidence = resume;
  terminal.decision_state.current_conclusion = { underlying_capability: capability, resume_evidence: resume, target_role_fit: c.target_role_fit };
  assertResumeEvidence(terminal, kickoff, []);
  assertConclusionConsistency(terminal);
});
