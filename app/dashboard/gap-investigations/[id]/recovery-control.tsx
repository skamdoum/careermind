"use client";

import { useRef, useState } from "react";
import type { RecoveryState } from "@/lib/gap-investigation/recovery.server";

type Props = { id: string; target: string; state: RecoveryState; saved?: boolean };

export default function RecoveryControl({ id, target, state, saved }: Props) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const allowed = state === "retry" || state === "resume";
  async function recover() {
    if (!allowed || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const response = await fetch(`/api/gap-investigations/${id}/turns`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recover: target }),
      });
      const result = await response.json();
      if (response.ok && result.success) {
        window.location.reload();
        return;
      }
      setError(result.error || "Reload to check your progress.");
    } catch {
      setError("We couldn't confirm the result. Reload before trying again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-2" aria-live="polite">
    {saved && <p>Your answer is saved. You don’t need to enter it again.</p>}
    {state === "retry" && saved && <p>We couldn’t finish the assessment. Retrying uses your saved answer and may use one additional AI unit.</p>}
    {target === "kickoff" && <p>This investigation has not finished initializing.</p>}
    {state === "waiting" && <p>The assessment is still in progress. Reload in a moment.</p>}
    {(state === "uncertain" || state === "support") && <p>We couldn’t safely continue. If reloading doesn’t help, contact support.</p>}
    {error ? <p role="alert">{error}</p> : allowed && (
      <button type="button" className="rounded-md bg-[color:var(--color-accent-ink)] px-4 py-2 text-white"
        disabled={busy} onClick={recover}>
        {busy ? "Continuing…" : state === "resume" ? "Resume investigation" : "Retry investigation"}
      </button>
    )}
  </div>;
}
