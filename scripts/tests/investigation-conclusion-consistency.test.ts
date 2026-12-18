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
