import { createHash } from "node:crypto";
import { z } from "zod";
import type { PlanRecommendation, RecommendationInput } from "./plan-recommendation-types";

export class AssessmentError extends Error {
  constructor(public code: string, message: string, public status = 422) { super(message); }
}

// Normalization is deliberately separate from the legacy bundle helper, whose
// module initializes an admin client. This path only consumes session-scoped reads.
export function normalizeEvidence(rows: Array<{ id: string; claim: string; user_status: string; user_edit: string | null; source_type: string }>) {
  return rows.filter(row => row.user_status === "confirmed" || row.user_status === "edited").map(row => {
    const claim = (row.user_status === "edited" ? row.user_edit : row.claim)?.trim();
    if (!claim) throw new AssessmentError("insufficient_grounding", "Confirm or edit the supporting evidence before checking your plan.");
    return { id: row.id, claim, source_type: row.source_type };
  });
}

const text = z.string().trim().min(1).max(3000);
export const modelAssessmentSchema = z.object({
  grounding: z.array(z.object({
    evidence_id: text,
    quote: z.string().trim().min(10).max(3000).describe("One contiguous exact quote from this approved evidence claim."),
  }).strict()).max(30),
  work_status: z.enum(["actionable", "resolved", "insufficient_evidence"]),
  task_review: z.array(z.object({
    task_id: text,
    coverage: z.enum(["direct", "supporting", "unrelated"]),
    coverage_reason: text,
  }).strict()).describe("Review each supplied task exactly once. Only direct and supporting entries count toward coverage."),
  uncovered_work: z.object({
    need: text,
    task: z.object({
      title: text, description: text,
      task_type: z.enum(["resume", "story", "interview_prep", "application", "networking", "strategy"]),
    }).strict(),
  }).strict().nullable().describe("Only the distinct deliverable still missing after combining tasks, otherwise null."),
  rationale: text,
}).strict();

export function validateRecommendation(input: RecommendationInput, raw: unknown): PlanRecommendation {
  const result = modelAssessmentSchema.safeParse(raw);
  if (!result.success) throw new AssessmentError("invalid_assessment", "The recommendation could not be validated. Please try again.", 502);
  const model = result.data;
  if (!input.evidence.length || model.work_status === "insufficient_evidence") {
    throw new AssessmentError("insufficient_grounding", "The included evidence is insufficient or conflicts with the finding. Review the relevant statements before checking your plan.");
  }
  const invalid = () => { throw new AssessmentError("invalid_assessment", "The recommendation contained unsupported or contradictory information. Please try again.", 502); };
  if (!model.grounding.length) invalid();
  for (const citation of model.grounding) {
    const evidence = input.evidence.find(row => row.id === citation.evidence_id);
    if (!evidence || !evidence.claim.includes(citation.quote)) invalid();
  }
  const direct = input.finding.direct_resume_ids ?? [];
  if (direct.length) {
    const citedDirect = model.grounding.some(c => direct.includes(c.evidence_id) &&
      input.evidence.some(e => e.id === c.evidence_id && e.source_type === "resume"));
    if (!citedDirect) invalid();
  }
  const tasks = input.plans.flatMap(plan => plan.tasks);
  const byId = new Map(tasks.map(task => [task.id, task]));
  const matches: PlanRecommendation["matches"] = [];
  for (const review of model.task_review) {
    const task = byId.get(review.task_id);
    if (!task) return invalid();
    byId.delete(task.id);
    if (review.coverage === "unrelated") continue;
    matches.push({ task_id: task.id, plan_id: task.plan_id, title: task.title,
      description: task.description, status: task.status, coverage_reason: review.coverage_reason });
  }
  if (byId.size) invalid();

  const dimensions = input.finding.reported_dimensions;
  const unresolved = (dimensions?.underlying_capability && dimensions.underlying_capability !== "demonstrated") ||
    (dimensions?.resume_evidence && dimensions.resume_evidence !== "demonstrates") ||
    (dimensions?.target_role_fit && dimensions.target_role_fit !== "meets");
  const satisfied = dimensions?.underlying_capability === "demonstrated" &&
    dimensions.resume_evidence === "demonstrates" && dimensions.target_role_fit === "meets";
  const work = model.uncovered_work;
  let outcome: PlanRecommendation["outcome"];
  if (model.work_status === "resolved") {
    if (unresolved || matches.length || work) invalid();
    outcome = "NO_ACTION_NEEDED";
  } else {
    if (satisfied || (!matches.length && !work)) invalid();
    outcome = !work ? "FULL_MATCH" : matches.length ? "PARTIAL_MATCH" : "NO_MATCH";
  }
  if (work) {
    const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const proposal = work.task;
    const description = normalize(proposal.description);
    if (!description || tasks.some(task =>
      normalize(task.description ?? "") === description ||
      normalize(`${task.title} ${task.description ?? ""}`) === normalize(`${proposal.title} ${proposal.description}`))) invalid();
  }
  return {
    outcome,
    investigation_id: input.investigation_id,
    seed_analysis_id: input.seed_analysis_id,
    source_hash: createHash("sha256").update(JSON.stringify(input)).digest("hex"),
    plan_availability: !input.plans.length ? "missing" : tasks.length ? "available" : "empty",
    matches, remaining_need: work?.need ?? null, proposed_task: work?.task ?? null, rationale: model.rationale,
    supporting_evidence_ids: [...new Set(model.grounding.map(row => row.evidence_id))],
  };
}
