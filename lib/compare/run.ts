export type Analysis = {
  savedAt?: string;
  analysisId: string;
  result: {
    core_verdict: string;
    positioning_summary: string;
    role_requirements?: { requirement: string; assessment?: string; evidence?: string[] }[];
    signals?: { signal_name: string; rationale?: string }[];
    gaps: { gap_title: string; gap_description?: string }[];
    plan: { next_best_action: string };
  };
};

export function usable(result: Analysis["result"] | null | undefined) {
  return !!result && ["Strong Hire", "Borderline", "Below Bar"].includes(result.core_verdict)
    && typeof result.positioning_summary === "string" && !!result.positioning_summary.trim()
    && typeof result.plan?.next_best_action === "string" && !!result.plan.next_best_action.trim()
    && Array.isArray(result.gaps) && result.gaps.every(g => typeof g?.gap_title === "string");
}

// Only the explicit button handler runs this sequence. Publish individual
// results immediately so later failures cannot discard successful work.
export async function runComparison(
  ids: string[], saved: Record<string, Analysis>,
  analyze: (id: string) => Promise<Analysis>,
  publish: (id: string, data: Analysis) => void,
  recommend: (pairs: {jobId:string; analysisId:string}[]) => Promise<void>,
) {
  const pairs = [];
  for (const jobId of ids) {
    const data = saved[jobId] ?? await analyze(jobId);
    if (!data.analysisId || !usable(data.result)) throw new Error("Incomplete analysis");
    if (!saved[jobId]) publish(jobId, data);
    pairs.push({ jobId, analysisId: data.analysisId });
  }
  await recommend(pairs);
}
