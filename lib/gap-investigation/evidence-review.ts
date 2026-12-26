import type { GapInvestigationEvidenceRow as Evidence } from "@/lib/db/gap-investigations";

export function includedInPlanCheck(row: Evidence) {
  return row.user_status === "confirmed" || row.user_status === "edited";
}

// Group only for display. A passage or answer may establish several different
// facts, each retaining its own wording, provenance, status and review controls.
export function evidenceGroups(rows: Evidence[]) {
  const groups = new Map<string, Evidence[]>();
  for (const row of [...rows].reverse()) {
    const passage = row.source_type === "resume"
      ? row.resume_excerpt?.trim().replace(/\s+/g, " ")
      : null;
    const answer = row.source_type === "user" ? row.origin_turn_id : null;
    const key = JSON.stringify([
      row.investigation_id, row.user_id, row.source_type,
      passage || answer ? "source" : "individual", passage || answer || row.id,
    ]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return Array.from(groups, ([key, items]) => ({ key, items }));
}

// Keep prior decisions visible. Never promote a sibling just because another
// version of the same source was approved, edited or rejected.
export function reviewSummary(rows: Evidence[]) {
  return evidenceGroups(rows).flatMap(({ items }) => {
    const included = items.filter(includedInPlanCheck);
    if (included.length || items.some(item => item.user_status === "rejected")) return included;
    const draft = items.find(item => item.user_edit);
    return [draft ?? items[0]];
  });
}

export function reviewSnapshot(rows: Evidence[], selected: ReadonlySet<string>) {
  const displayed = new Set(reviewSummary(rows).map(row => row.id));
  return rows.map(row => {
    const approve = row.user_status === "pending" && displayed.has(row.id) && selected.has(row.id);
    return {
      id: row.id, updated_at: row.updated_at, user_status: row.user_status, approve,
      ...(approve ? { wording: row.user_edit ?? row.claim } : {}),
    };
  });
}
