import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { usageFingerprint } from "@/lib/ai-usage/guard";
import type { InvestigationBundle } from "@/lib/db/gap-investigations";

type Claim = { id: string; fingerprint: string; request_key: string };
type RecordState = Claim & {
  state: string;
  call_pending: boolean;
  lease_until: string;
  steps: {
    "response:0"?: { status?: string; output_invalid?: boolean; rejected?: boolean };
    "persist:assistant_turn"?: { id: string };
  };
  result?: { body?: { data?: { code?: string } } };
};

export type RecoveryState = "retry" | "resume" | "waiting" | "uncertain" | "support" | "ready";
type Recovery = { state: RecoveryState; resume?: Claim; input?: { investigation: string; retry: string } };

// Only inspect the private ledger after the caller has loaded the owned, active-profile bundle.
// Never send a request key, fingerprint, receipt or recorded operation result to the browser.
export async function investigationRecovery(bundle: InvestigationBundle): Promise<Recovery> {
  const { investigation, turns } = bundle;
  const last = turns.at(-1);
  if (investigation.status !== "active") return { state: "ready" };
  const assistant = last?.role === "assistant";
  const route = !last || (assistant && last.turn_index === 0) ? "kickoff" : "turn";
  const input = { investigation: investigation.id, retry: last?.id ?? "kickoff" };
  const fingerprint = usageFingerprint(route, input);
  const query = () => supabaseAdmin.from("ai_usage_operations")
    .select("id,request_key,fingerprint,state,call_pending,lease_until,steps,result")
    .eq("user_id", investigation.user_id).eq("route", route);

  // One canonical replacement per saved answer / kickoff, independent of browser and headers.
  const replacement = assistant ? { data: null, error: null } : await query().eq("fingerprint", fingerprint).maybeSingle();
  if (replacement.error) throw new Error("Recovery status unavailable");
  const checkpoint = last
    ? { [assistant ? "persist:assistant_turn" : "persist:user_turn"]: { id: last.id, investigation_id: investigation.id } }
    : { "persist:investigation": { id: investigation.id } };
  const source = replacement.data ? replacement : await query().contains("steps", checkpoint).maybeSingle();
  if (source.error) throw new Error("Recovery status unavailable");
  const op = source.data as RecordState | null;
  if (!op || op.state === "complete") return { state: assistant ? "ready" : "support" };
  if (op.state === "uncertain") return { state: "uncertain" };
  if (op.state === "failed") {
    const receipt = op.steps["response:0"];
    const knownFailure = receipt && (receipt.status === "incomplete" || receipt.status === "failed"
      || receipt.rejected || (receipt.status === "completed" && (receipt.output_invalid
        || op.result?.body?.data?.code === "AI_PROVIDER_INCONSISTENT_CONCLUSION")));
    if (replacement.data || assistant || op.call_pending || op.steps["persist:assistant_turn"] || !knownFailure)
      return { state: "support" };
    return { state: "retry", input };
  }
  if (Date.parse(op.lease_until) > Date.now()) return { state: "waiting" };
  if (op.call_pending) return { state: "uncertain" };
  if (!["retryable", "running", "reserved"].includes(op.state)) return { state: "support" };
  // The claim RPC checks the lease again and restores all steps, including a settled response.
  return { state: "resume", resume: { id: op.id, fingerprint: op.fingerprint, request_key: op.request_key } };
}
