import { AIUsageError } from "../ai-usage/provider";
import type { AgentTurnInput, AgentTurnOutput } from "./agent";

const rank = { does_not_demonstrate: 0, partial: 1, demonstrates: 2 };
const normalize = (text: string) => text.trim().replace(/\s+/g, " ");
type Evidence = AgentTurnOutput["candidate_evidence"][number];

function resumeQuote(item: Evidence) {
  return item.source_type === "resume" && item.origin_user_turn_index === -1
    ? normalize(item.resume_excerpt) : "";
}

// A new interview answer can establish capability without changing the document.
// Restrict generation before sampling, never by rewriting a rejected response.
export function hasOnlySupportingResumeEvidence(input: AgentTurnInput, originalText?: string) {
  if (input.is_kickoff || input.prior_decision_state?.current_conclusion.resume_evidence !== "partial") return false;
  const first = input.transcript[0];
  if (first?.role !== "assistant") return false;
  const kickoff = first.structured as AgentTurnOutput | null;
  const passages = kickoff?.candidate_evidence?.filter(item => resumeQuote(item)) ?? [];
  if (!passages.length || passages.some(item => item.evidence_level === "direct")) return false;

  // Files can only be reassessed from kickoff citations. With pasted text the
  // candidate may also point out a previously overlooked verbatim passage.
  if (originalText !== undefined) {
    const original = normalize(originalText);
    for (const turn of input.transcript) {
      if (turn.role !== "user") continue;
      const quotes = turn.content.matchAll(/["“]([^"”\n]+)["”]/gu);
      const excerpts = [...turn.content.split(/\r?\n/u), ...Array.from(quotes, match => match[1])];
      if (excerpts.some(value => {
        const excerpt = normalize(value);
        return /\S+\s+\S+/u.test(excerpt) && original.includes(excerpt)
          && !passages.some(item => resumeQuote(item).includes(excerpt));
      })) return false;
    }
  }
  return true;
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
