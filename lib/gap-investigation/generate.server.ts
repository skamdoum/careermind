import "server-only";
import { NextResponse } from "next/server";
import { AIUsageError, persistAIRecords } from "@/lib/ai-usage/guard";
import { persistCandidateEvidence, type InvestigationContextSnapshot } from "@/lib/db/gap-investigations";
import { runAgentTurn, type AgentTurnInput } from "@/lib/gap-investigation/agent";
import { assertConclusionConsistency } from "./conclusion-consistency";

export async function generateInvestigationTurn(input: AgentTurnInput) {
  try {
    return await runAgentTurn(input);
  } catch (error) {
    if (error instanceof AIUsageError) throw error;
    // Never expose SDK errors. Pending calls remain uncertain in ai_usage_end.
    throw new AIUsageError(502, "AI_INVESTIGATION_INTERRUPTED");
  }
}

// Recovery uses the original investigation and attachment, without a second upload.
export async function finishKickoff(
  id: string, userId: string, contextSnapshot: InvestigationContextSnapshot, openaiResumeFileId: string | null,
) {
  const agentOut = await generateInvestigationTurn({
      context: contextSnapshot,
      transcript: [],
      evidence: [],
      turn_count: 0,
      openai_resume_file_id: openaiResumeFileId,
      is_kickoff: true,
      prior_dimension_coverage: null,
      prior_decision_state: null,
    });
  assertConclusionConsistency(agentOut);

  // Persist first assistant turn.
  const assistantContent =
    agentOut.action === "ask_question"
      ? agentOut.next_question
      : agentOut.conclusion?.summary || "(investigation concluded)";

  await persistAIRecords("assistant_turn", {
      investigation_id: id,
      user_id: userId,
      role: "assistant",
      content: assistantContent,
      structured: agentOut,
      turn_index: 0,
    });

  // Persist any kickoff evidence (typically source_type = "resume").
  // Kickoff transcript is empty from the model's POV; only the assistant
  // turn just written exists, and there are no user turns to reference.
  await persistCandidateEvidence({
    investigationId: id,
    userId,
    transcriptTurnIds: [],
    transcript: [],
    candidateEvidence: agentOut.candidate_evidence,
  });

  // If the agent stopped on kickoff (unusual but permitted), transition.
  if (agentOut.action === "stop_and_conclude") {
    await persistAIRecords("investigation_update", { id,
        status: "concluded",
        conclusion: agentOut.conclusion.classification,
        conclusion_summary: agentOut.conclusion.summary,
        remaining_uncertainty: agentOut.conclusion.remaining_uncertainty,
        underlying_capability: agentOut.conclusion.underlying_capability,
        resume_evidence: agentOut.conclusion.resume_evidence,
        target_role_fit: agentOut.conclusion.target_role_fit,
        residual_gap: agentOut.conclusion.residual_gap,
        updated_at: new Date().toISOString(),
      });
  }

  return NextResponse.json({
    success: true,
    data: {
      investigation_id: id,
    },
  });
}
