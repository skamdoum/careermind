"use client";

import { useState, useRef, useEffect } from "react";
import type { RecoveryState } from "@/lib/gap-investigation/recovery.server";
import { evidenceGroups, includedInPlanCheck, reviewSnapshot, reviewSummary } from "@/lib/gap-investigation/evidence-review";
import RecoveryControl from "./recovery-control";
import PlanRecommendationSection from "./plan-recommendation";
import Card from "@/app/components/ui/Card";
import Badge from "@/app/components/ui/Badge";
import SessionIdentity from "../session-identity";
import type {
  InvestigationBundle,
  GapInvestigationEvidenceRow,
  ResumeEvidenceStatus,
  TargetRoleFitStatus,
  UnderlyingCapabilityStatus,
  UserEvidenceStatus,
  InvestigationConclusion,
} from "@/lib/db/gap-investigations";

type Props = {
  initialBundle: InvestigationBundle;
  recovery?: RecoveryState;
};

// Internal label — stored for evaluation and shown as a small debug
// annotation, NOT as the primary user-facing message. The dimension
// trio + residual gap carry the main story.
const CONCLUSION_LABEL: Record<InvestigationConclusion, string> = {
  evidence_gap: "Evidence gap",
  partial_evidence: "Partial evidence",
  capability_gap: "Capability gap",
  scope_mismatch: "Scope mismatch",
};

const UNDERLYING_CAPABILITY_LABEL: Record<UnderlyingCapabilityStatus, string> = {
  demonstrated: "Demonstrated",
  partial: "Partial",
  not_demonstrated: "Not demonstrated",
};

const RESUME_EVIDENCE_LABEL: Record<ResumeEvidenceStatus, string> = {
  demonstrates: "Demonstrates",
  partial: "Partial",
  does_not_demonstrate: "Does not demonstrate",
};

const TARGET_ROLE_FIT_LABEL: Record<TargetRoleFitStatus, string> = {
  meets: "Meets",
  partial: "Partial",
  does_not_meet: "Does not meet",
};

const SOURCE_LABEL = {
  resume: "From résumé",
  user: "From your answer",
  inference: "Interpretation",
} as const;

export default function InvestigationClient({ initialBundle, recovery = "ready" }: Props) {
  const [bundle, setBundle] = useState<InvestigationBundle>(initialBundle);
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingSavedAnswer, setLoadingSavedAnswer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollAfterAnswer = useRef(false);

  const { investigation, turns, evidence } = bundle;
  const concluded = investigation.status === "concluded";
  const active = investigation.status === "active";
  const lastTurn = turns.at(-1);
  const currentQuestionId = active && lastTurn?.role === "assistant" ? lastTurn.id : null;
  const canAnswer = active && recovery === "ready" && currentQuestionId !== null;
  const savedAnswers = turns.filter(turn => turn.role === "user").length;

  useEffect(() => {
    // Reopening starts at the saved history. Only an explicit answer submission
    // moves the viewport to the newly saved response/question.
    if (scrollAfterAnswer.current) {
      scrollAfterAnswer.current = false;
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [turns]);

  async function submitTurn() {
    const trimmed = content.trim();
    if (!trimmed || sending || savingEvidence || loadingSavedAnswer || !canAnswer) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/gap-investigations/${investigation.id}/turns`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: trimmed, parent_turn_id: [...bundle.turns].reverse().find(turn=>turn.role === "assistant")?.id }),
        }
      );
      const json = await res.json();
      if (!res.ok || !json?.success) {
        if (json?.data?.answer_saved === true) {
          // Read the authoritative transcript and recovery eligibility. Never replay the POST.
          setLoadingSavedAnswer(true);
          setContent("");
          window.location.reload();
          return;
        }
        setError(json?.error || "We couldn't confirm your answer. Reload to check your progress.");
        return;
      }
      scrollAfterAnswer.current = true;
      setBundle(json.data as InvestigationBundle);
      setContent("");
    } catch {
      setError("We couldn't confirm your answer. Reload to check your progress.");
    } finally {
      setSending(false);
    }
  }

  const [savingEvidence, setSavingEvidence] = useState(false);
  const [reviewNotice, setReviewNotice] = useState("");
  const included = evidence.filter(includedInPlanCheck);
  const [reviewError, setReviewError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const summary = reviewSummary(evidence);
  const candidates = summary.filter(row => row.user_status === "pending");
  const selected = new Set(candidates.filter(row => choices[row.id] ?? (
    !row.user_edit && (row.source_type === "resume" ? !!row.resume_excerpt?.trim()
      : row.source_type === "user" && turns.some(t => t.id === row.origin_turn_id && t.role === "user"))
  )).map(row => row.id));
  const rejected = evidence.filter(row => row.user_status === "rejected");

  async function approveSelection() {
    if (!concluded || !selected.size || savingEvidence || editingId || reviewError) return;
    setSavingEvidence(true);
    setReviewNotice("");
    try {
      const response = await fetch(`/api/gap-investigations/${investigation.id}/evidence`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reviewSnapshot(evidence, selected)),
      });
      if (response.status === 409) {
        setReviewError("Evidence changed. Reload before reviewing the latest statements.");
        return;
      }
      const result = await response.json();
      if (!response.ok || !result.success || !Array.isArray(result.data)) throw new Error();
      const saved = new Map<string, GapInvestigationEvidenceRow>(
        result.data.map((row: GapInvestigationEvidenceRow) => [row.id, row])
      );
      if (saved.size !== selected.size || [...selected].some(id => {
        const row = saved.get(id);
        return !row || !includedInPlanCheck(row);
      })) throw new Error();
      setBundle(prev => ({ ...prev, evidence: prev.evidence.map(row => saved.get(row.id) ?? row) }));
      setReviewNotice("Selection saved. You can check your Action Plan separately.");
    } catch {
      setReviewError("Couldn’t verify the save. Reload to check your evidence before continuing.");
    } finally {
      setSavingEvidence(false);
    }
  }

  async function updateEvidence(
    ev: GapInvestigationEvidenceRow,
    nextStatus: UserEvidenceStatus,
    userEdit?: string
  ) {
    setSavingEvidence(true);
    setReviewNotice("");
    try {
      const res = await fetch(
        `/api/gap-investigations/${investigation.id}/evidence/${ev.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_status: nextStatus, user_edit: userEdit, updated_at: ev.updated_at }),
        }
      );
      if (res.status === 409) setReviewError("Evidence changed. Reload to review the latest statements.");
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Failed to update evidence");
      }
      setBundle((prev) => ({
        ...prev,
        evidence: prev.evidence.map((e) =>
          e.id === ev.id ? (json.data as GapInvestigationEvidenceRow) : e
        ),
      }));
      setChoices(prev => ({ ...prev, [ev.id]: false }));
      setReviewNotice(nextStatus === "pending" ? "Restored to pending. Review before including it."
        : nextStatus === "rejected" ? "Moved to rejected evidence."
        : "Included in your next Action Plan check.");
    } finally {
      setSavingEvidence(false);
    }
  }

  if (loadingSavedAnswer) {
    return (
      <div role="status" className="text-[13px]">
        Your answer is saved. Loading the updated conversation…{" "}
        <a className="underline" href={`/dashboard/gap-investigations/${investigation.id}`}>Reload investigation</a>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
      {/* Conversation column */}
      <div className="md:col-span-2 space-y-4">
        <SessionIdentity investigation={{ ...investigation, saved_answer_count: savedAnswers }} />
        {concluded && investigation.conclusion && (
          <Card intent="info" padding="lg">
            <div className="space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] opacity-80">
                Investigation concluded
              </div>

              {(investigation.underlying_capability ||
                investigation.resume_evidence ||
                investigation.target_role_fit) && (
                <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {investigation.underlying_capability && (
                    <div className="rounded-[6px] border border-[color:var(--color-border-subtle)] bg-[color:var(--color-surface)] px-3 py-2">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[color:var(--color-text-muted)]">
                        Underlying capability
                      </dt>
                      <dd className="text-[14px] font-semibold text-[color:var(--color-text-primary)] mt-0.5">
                        {UNDERLYING_CAPABILITY_LABEL[investigation.underlying_capability]}
                      </dd>
                    </div>
                  )}
                  {investigation.resume_evidence && (
                    <div className="rounded-[6px] border border-[color:var(--color-border-subtle)] bg-[color:var(--color-surface)] px-3 py-2">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[color:var(--color-text-muted)]">
                        Resume evidence
                      </dt>
                      <dd className="text-[14px] font-semibold text-[color:var(--color-text-primary)] mt-0.5">
                        {RESUME_EVIDENCE_LABEL[investigation.resume_evidence]}
                      </dd>
                    </div>
                  )}
                  {investigation.target_role_fit && (
                    <div className="rounded-[6px] border border-[color:var(--color-border-subtle)] bg-[color:var(--color-surface)] px-3 py-2">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[color:var(--color-text-muted)]">
                        Target-role fit
                      </dt>
                      <dd className="text-[14px] font-semibold text-[color:var(--color-text-primary)] mt-0.5">
                        {TARGET_ROLE_FIT_LABEL[investigation.target_role_fit]}
                      </dd>
                    </div>
                  )}
                </dl>
              )}

              {investigation.residual_gap && (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[color:var(--color-text-muted)]">
                    Remaining gap
                  </div>
                  <p className="text-[14px] leading-[1.6] text-[color:var(--color-text-primary)] mt-0.5">
                    {investigation.residual_gap}
                  </p>
                </div>
              )}

              {investigation.conclusion_summary && (
                <p className="text-[14px] leading-[1.6] text-[color:var(--color-text-primary)] whitespace-pre-wrap">
                  {investigation.conclusion_summary}
                </p>
              )}

              {investigation.remaining_uncertainty && (
                <p className="text-[13px] text-[color:var(--color-text-secondary)]">
                  <span className="font-semibold">
                    What would still close this fully:
                  </span>{" "}
                  {investigation.remaining_uncertainty}
                </p>
              )}

              <div className="text-[11px] text-[color:var(--color-text-muted)] pt-1">
                Internal classification: {CONCLUSION_LABEL[investigation.conclusion]}
              </div>
            </div>
          </Card>
        )}

        {concluded && (
          <PlanRecommendationSection
            key={JSON.stringify([
              investigation.id,
              investigation.updated_at,
              evidence.map((row) => [
                row.id,
                row.user_status,
                row.user_edit,
                row.updated_at,
              ]),
            ])}
            investigationId={investigation.id}
            includedCount={included.length}
            savingEvidence={savingEvidence || !!editingId || !!reviewError}
          />
        )}

        <section
          className="space-y-3"
          aria-label="Investigation conversation"
        >
          <div>
            <h2 className="text-[14px] font-semibold">
              Saved conversation
            </h2>
            <p className="text-[12px] text-[color:var(--color-text-muted)]">
              {savedAnswers === 0
                ? canAnswer
                  ? "No answers saved yet. Start with the question below."
                  : "No user responses were saved."
                : `${savedAnswers} saved ${
                    savedAnswers === 1 ? "answer" : "answers"
                  } · Questions and responses are shown in order.`}
            </p>
          </div>
          {turns.map((t) => (
            <div
              key={t.id}
              className={
                t.role === "assistant"
                  ? "rounded-[6px] border border-[color:var(--color-border-subtle)] bg-[color:var(--color-surface)] px-4 py-3"
                  : "rounded-[6px] bg-[color:var(--color-surface-elevated)] px-4 py-3 ml-6"
              }
            >
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[color:var(--color-text-muted)] mb-1">
                {t.role === "assistant" ? t.id === currentQuestionId ? "CareerMind · Current question" : "CareerMind" : "You · Saved response"}
              </div>
              <p className="text-[14px] leading-[1.6] text-[color:var(--color-text-primary)] whitespace-pre-wrap">
                {t.content}
              </p>
            </div>
          ))}
          <div ref={bottomRef} />
        </section>

        {!active && !concluded && <p className="text-[13px]">This investigation is abandoned. Its saved conversation remains available.</p>}
        {active && !canAnswer && (
          <div role="alert" className="text-[13px] space-y-2">
            {lastTurn && <RecoveryControl id={investigation.id} target={lastTurn.id} state={recovery} saved={lastTurn.role === "user"} />}
            <a className="underline" href={`/dashboard/gap-investigations/${investigation.id}`}>Reload investigation</a>
          </div>
        )}
        {canAnswer && (
          <div className="space-y-2">
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              disabled={sending || savingEvidence}
              rows={4}
              placeholder="Type your answer…"
              className="w-full rounded-[6px] border border-[color:var(--color-border-standard)] bg-[color:var(--color-surface)] px-3 py-2 text-[14px] leading-[1.6] text-[color:var(--color-text-primary)] focus:outline-none focus:ring-1 focus:ring-[color:var(--color-accent-ink)]"
              onKeyDown={(e) => {
                if (
                  (e.ctrlKey || e.metaKey) &&
                  e.key === "Enter" &&
                  !sending
                ) {
                  e.preventDefault();
                  submitTurn();
                }
              }}
            />
            <div className="flex items-center justify-between gap-2">
              <div className="text-[12px] text-[color:var(--color-text-muted)]">
                Turn {turns.filter((t) => t.role === "user").length + 1}
                {" · "}
                Cmd/Ctrl+Enter to send
              </div>
              <button
                onClick={submitTurn}
                disabled={sending || savingEvidence || content.trim().length === 0}
                className="inline-flex items-center rounded-[6px] bg-[color:var(--color-accent-ink)] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {sending ? "Thinking…" : "Send"}
              </button>
            </div>
            {error && (
              <div className="text-[13px] text-[color:var(--color-danger-text)]">
                {error}{" "}
                <a className="underline" href={`/dashboard/gap-investigations/${investigation.id}`}>Reload investigation</a>
              </div>
            )}
          </div>
        )}
      </div>

      <section id="evidence-review" aria-labelledby="evidence-title" className="min-w-0 space-y-3 scroll-mt-6 text-[13px] [overflow-wrap:anywhere]">
        <h2 id="evidence-title" className="text-[14px] font-semibold">Evidence review</h2>
        <p className="text-[color:var(--color-text-secondary)]">
          {!evidence.length ? "Evidence will appear here as the investigation progresses." :
            concluded ? "Check the wording below. Uncheck anything you don’t want to add. Only approved statements inform your Action Plan check."
            : "You can review individual sources now or wait for the conclusion."}
        </p>
        {concluded && (["resume", "user", "inference"] as const).map(source => {
          const rows = summary.filter(row => row.source_type === source);
          if (!rows.length) return null;
          return <div key={source} className="space-y-2">
            <h3 className="font-semibold">{SOURCE_LABEL[source]}</h3>
            <ul className="space-y-2">
              {rows.map(row => (
                <li key={row.id}>
                  {includedInPlanCheck(row) ? (
                    <div><span className="font-medium text-[12px]">✓ Included · </span>{row.user_edit ?? row.claim}</div>
                  ) : (
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1 shrink-0" checked={selected.has(row.id)}
                        disabled={savingEvidence || !!reviewError || !!editingId}
                        onChange={event => {
                          const checked = event.currentTarget.checked;
                          setChoices(prev => ({ ...prev, [row.id]: checked }));
                        }} />
                      <span>{row.user_edit ?? row.claim}</span>
                    </label>
                  )}
                </li>
              ))}
            </ul>
          </div>;
        })}
        {concluded && candidates.length > 0 && (
          <div className="space-y-2">
            <button type="button" disabled={savingEvidence || !selected.size || !!editingId || !!reviewError}
              className="rounded-md bg-[color:var(--color-accent-ink)] px-3 py-2 text-white disabled:opacity-50"
              onClick={approveSelection}>Approve selected ({selected.size})</button>
            <p className="text-[12px]">Only checked statements will be added. Approval runs no AI check and leaves your conclusion unchanged.</p>
          </div>
        )}
        <p role="status" className="text-[12px]">{savingEvidence ? "Saving…" : reviewNotice}</p>
        {reviewError && <p role="alert">{reviewError} <a className="underline" href={`/dashboard/gap-investigations/${investigation.id}`}>Reload investigation</a></p>}
        {([
          ["View sources and edit statements", evidence.filter(row => row.user_status !== "rejected")],
          ["Rejected evidence", rejected],
        ] as const).map(([label, rows]) => {
          if (!rows.length) return null;
          const list = evidenceGroups(rows).map(({ key, items }) => {
            const cards = items.map(ev => (
              <EvidenceCard key={ev.id} ev={ev} onUpdate={updateEvidence}
                answer={ev.source_type === "resume" ? undefined : turns.find(t => t.id === ev.origin_turn_id && t.role === "user")?.content}
                editing={editingId === ev.id} setEditing={value => setEditingId(value ? ev.id : null)}
                disabled={sending || savingEvidence || !!reviewError || (!!editingId && editingId !== ev.id)} />
            ));
            if (items.length === 1) return cards;
            const source = items[0].source_type === "user" ? "answer" : "passage";
            return (
              <details key={key} className="group rounded-md border border-[color:var(--color-border-subtle)]">
                <summary className="cursor-pointer p-3">
                  <span className="group-open:hidden">{items[0].user_edit || items[0].claim}</span>
                  <span className="hidden group-open:inline">Hide details</span>
                  {items.length > 1 && <span className="block mt-1 text-[12px] font-medium">{items.length} claims from this {source}</span>}
                </summary>
                {cards}
              </details>
            );
          });
          return (
            <details key={label} className="space-y-2">
              <summary className="cursor-pointer py-2 font-semibold">{label}{label === "Rejected evidence" && ` · ${rows.length}`}</summary>
              {label !== "Rejected evidence" && <p>Related wording stays here for reference. Confirming or saving an edit includes just that statement.</p>}
              {list}
            </details>
          );
        })}
      </section>
    </div>
  );
}

function EvidenceCard({
  answer, editing, setEditing,
  ev,
  onUpdate,
  disabled,
}: {
  answer?: string;
  editing: boolean;
  setEditing: (value: boolean) => void;
  ev: GapInvestigationEvidenceRow;
  onUpdate: (
    ev: GapInvestigationEvidenceRow,
    status: UserEvidenceStatus,
    userEdit?: string
  ) => Promise<void>;
  disabled: boolean;
}) {
  const [saveError, setSaveError] = useState("");
  async function save(status: UserEvidenceStatus, edit?: string) {
    setSaveError("");
    try {
      await onUpdate(ev, status, edit);
      setEditing(false);
    } catch {
      setSaveError("Couldn’t save this change. Check your connection and try again.");
    }
  }
  const [editText, setEditText] = useState(ev.user_edit || ev.claim);

  const statusVariant: "success" | "danger" | "info" | "neutral" =
    ev.user_status === "confirmed"
      ? "success"
      : ev.user_status === "rejected"
      ? "danger"
      : ev.user_status === "edited"
      ? "info"
      : "neutral";

  return (
    <div className="rounded-[6px] border border-[color:var(--color-border-subtle)] bg-[color:var(--color-surface)] px-3 py-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[color:var(--color-text-muted)]">
          {SOURCE_LABEL[ev.source_type]}
          {ev.evidence_level ? ` · ${ev.evidence_level}` : ""}
        </div>
        <Badge className="shrink-0 whitespace-nowrap" variant={statusVariant}>{ev.user_status}</Badge>
      </div>

      {!editing ? (
        <p className="text-[13px] leading-[1.5] text-[color:var(--color-text-primary)]">
          {ev.user_edit || ev.claim}
        </p>
      ) : (
        <textarea
          aria-label="Edit evidence"
          value={editText}
          onChange={(e) => setEditText(e.target.value)}
          rows={3}
          className="w-full rounded-[6px] border border-[color:var(--color-border-standard)] bg-[color:var(--color-surface)] px-2 py-1 text-[13px] leading-[1.5]"
        />
      )}

      {answer && !editing && (
        <details className="text-[12px]">
          <summary className="cursor-pointer">Your original answer</summary>
          <blockquote className="whitespace-pre-wrap">{answer}</blockquote>
        </details>
      )}
      {ev.resume_excerpt && !editing && (
        <p className="text-[12px] italic text-[color:var(--color-text-muted)] border-l-2 border-[color:var(--color-border-subtle)] pl-2">
          {ev.source_type === "resume" ? "Résumé excerpt" : "Supporting text"} · {ev.resume_excerpt}
        </p>
      )}

      {ev.dimensions && !editing && (
        <details className="text-[12px] text-[color:var(--color-text-muted)]">
          <summary className="cursor-pointer">Ownership / scope / complexity / outcome</summary>
          <ul className="mt-1 space-y-0.5">
            <li>
              <span className="font-semibold">Ownership:</span>{" "}
              {ev.dimensions.ownership || "—"}
            </li>
            <li>
              <span className="font-semibold">Scope:</span>{" "}
              {ev.dimensions.scope || "—"}
            </li>
            <li>
              <span className="font-semibold">Complexity:</span>{" "}
              {ev.dimensions.complexity || "—"}
            </li>
            <li>
              <span className="font-semibold">Outcome:</span>{" "}
              {ev.dimensions.outcome || "—"}
            </li>
          </ul>
        </details>
      )}

      {saveError && <p role="alert">{saveError}</p>}
      <div className="flex flex-wrap gap-1.5 pt-1">
        {ev.user_status === "rejected" ? (
          <button disabled={disabled} onClick={() => save("pending")} className="underline disabled:opacity-50">
            Restore to pending
          </button>
        ) : editing ? (
          <>
            <button
              disabled={disabled || !editText.trim()}
              onClick={() => save("edited", editText.trim())}
              className="rounded-[6px] bg-[color:var(--color-accent-ink)] px-2.5 py-1 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              Save edit
            </button>
            <button
              disabled={disabled}
              onClick={() => {
                setEditing(false);
                setEditText(ev.user_edit || ev.claim);
              }}
              className="rounded-[6px] border border-[color:var(--color-border-standard)] px-2.5 py-1 text-[12px] font-medium text-[color:var(--color-text-secondary)] hover:bg-[color:var(--color-surface-elevated)]"
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            <button
              disabled={disabled || includedInPlanCheck(ev)}
              onClick={() => ev.user_edit ? save("edited", ev.user_edit) : save("confirmed")}
              className="rounded-[6px] border border-[color:var(--color-border-standard)] px-2.5 py-1 text-[12px] font-medium text-[color:var(--color-text-secondary)] hover:bg-[color:var(--color-surface-elevated)] disabled:opacity-50"
            >
              {ev.user_edit ? "Confirm edit" : "Confirm"}
            </button>
            <button
              disabled={disabled}
              onClick={() => {
                setEditText(ev.user_edit || ev.claim);
                setEditing(true);
              }}
              className="rounded-[6px] border border-[color:var(--color-border-standard)] px-2.5 py-1 text-[12px] font-medium text-[color:var(--color-text-secondary)] hover:bg-[color:var(--color-surface-elevated)]"
            >
              Edit
            </button>
            <button
              disabled={disabled}
              onClick={() => save("rejected")}
              className="rounded-[6px] border border-[color:var(--color-border-standard)] px-2.5 py-1 text-[12px] font-medium text-[color:var(--color-text-secondary)] hover:bg-[color:var(--color-surface-elevated)] disabled:opacity-50"
            >
              Reject
            </button>
          </>
        )}
      </div>
    </div>
  );
}
