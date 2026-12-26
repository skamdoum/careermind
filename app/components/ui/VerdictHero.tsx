import * as React from "react";
import Card from "./Card";

export type Verdict = "Strong Hire" | "Borderline" | "Below Bar" | string;

type VerdictHeroProps = {
  verdict: Verdict | null | undefined;
  summary?: React.ReactNode;
  eyebrow?: string;
  className?: string;
};

/**
 * Map a verdict word to a Card intent. The verdict IS the badge — no
 * separate pill. Falls back to `default` if the verdict is missing or
 * unrecognized so we never render an unstyled hole.
 */
export function verdictIntent(verdict: Verdict | null | undefined) {
  switch (verdict) {
    case "Strong Hire":
      return "success";
    case "Borderline":
      return "caution";
    case "Below Bar":
      return "danger";
    default:
      return "default";
  }
}

/**
 * Full-width intelligence surface. The verdict word is the visual
 * anchor. The explanation stays in the normal reading color.
 */
export default function VerdictHero({
  verdict,
  summary,
  eyebrow = "Verdict",
  className = "",
}: VerdictHeroProps) {
  const intent = verdictIntent(verdict);
  const accent = {
    default: "",
    success: "border-l-4 border-l-[color:var(--color-success-accent)]",
    caution: "border-l-4 border-l-[color:var(--color-caution-accent)]",
    danger: "border-l-4 border-l-[color:var(--color-danger-accent)]",
  };
  const label = verdict || "No verdict available";

  return (
    <Card intent={intent} padding="lg" className={`${accent[intent]} ${className}`}>
      <div className="space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-[0.06em]">
          {eyebrow}
        </div>
        <div className="text-[32px] leading-none font-semibold tracking-[-0.02em]">
          {label}
        </div>
        {summary && (
          <p className="text-[15px] leading-[1.6] text-[color:var(--color-body)]">
            {summary}
          </p>
        )}
      </div>
    </Card>
  );
}
