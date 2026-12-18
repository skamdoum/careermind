import { AIUsageError } from "../ai-usage/provider";
import type { AgentTurnInput, AgentTurnOutput } from "./agent";

const rank = { does_not_demonstrate: 0, partial: 1, demonstrates: 2 };
const normalize = (text: string) => text.trim().replace(/\s+/g, " ");
type Evidence = AgentTurnOutput["candidate_evidence"][number];

function resumeQuote(item: Evidence) {
  return item.source_type === "resume" && item.origin_user_turn_index === -1
    ? normalize(item.resume_excerpt) : "";
}

export function assertResumeEvidence(
  turn: AgentTurnOutput,
  prior: AgentTurnInput["prior_decision_state"],
  transcript: AgentTurnInput["transcript"],
  originalText?: string,
) {
  const current = turn.decision_state.current_conclusion.resume_evidence;
  const previous = prior?.current_conclusion.resume_evidence;
  const reject = () => { throw new AIUsageError(502, "AI_PROVIDER_INCONSISTENT_CONCLUSION"); };
  // Ask-turn conclusion fields are schema placeholders, never the working assessment.
  if (turn.action === "stop_and_conclude" && turn.conclusion.resume_evidence !== current) reject();
  if (previous && rank[current] <= rank[previous]) return;
  if (!previous && current !== "demonstrates") return;
  const initial = !previous && transcript.length === 0;

  // Uploaded files have no local text. Only trust excerpts recorded before any answer,
  // never a candidate edit or an excerpt introduced in the interview.
  const first = transcript[0];
  const kickoff = first?.role === "assistant" ? first.structured as AgentTurnOutput | null : null;
  const original = originalText === undefined ? undefined : normalize(originalText);
  const supported = turn.candidate_evidence.some(item => {
    const quote = resumeQuote(item);
    if (!quote || !item.claim.trim()) return false;
    if (item.evidence_level !== "direct" &&
        !(current === "partial" && item.evidence_level === "supporting")) return false;
    if (initial) return true; // No interview answers exist yet. Kickoff may paraphrase.
    if (original !== undefined) return /\S+\s+\S+/u.test(quote) && original.includes(quote);
    return kickoff?.candidate_evidence?.some(source =>
      resumeQuote(source) === quote && (source.evidence_level === "direct" ||
        (current === "partial" && source.evidence_level === "supporting")));
  });
  if (!supported) reject();
}
