## Summary

CareerMind defaults to GPT-6 Luna with reasoning effort `none` for résumé analysis, comparison, gap investigation, plan recommendations, insights and strategy narratives. The evaluation judge defaults to Luna independently. Existing narrative cache keys and stored results remain usable.

- Select a single complete structured answer and settle metered responses before rejecting invalid output. Disable automatic provider retries.
- Preserve candidate answers after an interruption. Resume saved work or offer one explicit replacement after an eligible failure. Block redispatch when the provider outcome is uncertain.
- Keep interview evidence separate from résumé evidence. Give an explicitly mandatory qualification with no evidence or accepted equivalent precedence over a Borderline preference.
- Remove résumé identifiers, candidate text and raw errors from the affected generation logs. Keep private evaluation reports outside Git and TypeScript source discovery.

## Verification

December 18, 2026 — 557 offline tests and 15 metric assertions passed. TypeScript, the Next.js production build and Git whitespace checks passed. Next.js still warns about the deprecated middleware convention.

Earlier synthetic validation found and then retested two issues. After the evidence correction, all three GI-01 investigations concluded `evidence_gap`. Phase 5 completed nine calls across the other five workflows, but uploaded and pasted analyses gave different verdicts. After the prompt clarification, all three uploaded and three pasted analyses returned Below Bar for the same missing mandatory requirement. The résumé alone lacked evidence that the interview later supplied.

These targeted checks cover one synthetic plain-text résumé and a specific role. They do not establish consistency for every résumé format or role. The follow-up inspection was technical. No new independent human review or paid validation took place during release preparation.

## Rollout and rollback

Follow the [beta release checklist](docs/evaluations/pr17-release-checklist.md). Confirm the model-receipt migration, environment overrides and usage limits before admitting traffic. Pause new generation if accounting, recovery or grounding fails. Preserve receipts, unresolved holds and saved results.
