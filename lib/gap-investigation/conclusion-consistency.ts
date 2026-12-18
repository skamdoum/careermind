import { AIUsageError } from "../ai-usage/provider";
import type { AgentTurnOutput } from "./agent";

type ConclusionTurn = Pick<AgentTurnOutput, "action" | "conclusion">;

export type ConclusionConsistencyIssue =
  | "evidence_gap_resume_demonstrates"
  | "evidence_gap_residual_missing";

export function conclusionConsistencyIssues(turn: ConclusionTurn): ConclusionConsistencyIssue[] {
  if (turn.action !== "stop_and_conclude" || turn.conclusion.classification !== "evidence_gap") {
    return [];
  }

  const issues: ConclusionConsistencyIssue[] = [];
  if (turn.conclusion.resume_evidence === "demonstrates") {
    issues.push("evidence_gap_resume_demonstrates");
  }
  if (!turn.conclusion.residual_gap.trim()) {
    issues.push("evidence_gap_residual_missing");
  }
  return issues;
}

export function assertConclusionConsistency(turn: ConclusionTurn) {
  if (conclusionConsistencyIssues(turn).length > 0) {
    throw new AIUsageError(502, "AI_PROVIDER_INCONSISTENT_CONCLUSION");
  }
}
