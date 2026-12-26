# CareerMind · First five beta participants

The product owner manages enrollment. The roster controls reporting only. It does not grant access or restrict public registration.

## Before outreach

1. Confirm that the production deployment includes the latest internal roster. Verify that GI-01 is internal/test and the previous internal account remains listed.
2. Select two PMs actively applying, two senior or principal PMs and one person changing roles. Approve each recipient and message before sending. Use the [five drafts](beta-wave-one-invitations.md) individually.
3. Keep a private tracker with an invite reference, consent date, signup status, cohort verification date and follow-up date. Keep emails and account IDs out of Git. Never request passwords, résumé attachments or private screenshots by email.

## Enroll after signup

1. Ask each participant to confirm signup from the email they used. Match it privately to one confirmed, non-anonymous Supabase Auth account on the CareerMind production project. Use the Auth user UUID. A career profile or job search ID will not work.
2. Read both current Production Vercel rosters. Stop on ambiguous identity, synthetic metadata or internal membership. Internal/test wins any overlap. Do not infer eligibility from a registration alone.
3. Batch verified additions into the existing JSON array in `BETA_SCORECARD_EXTERNAL_IDS`. Deduplicate and preserve all previous members. Recheck for concurrent changes before saving. Leave `BETA_SCORECARD_INTERNAL_IDS`, Preview and Development untouched.
4. Obtain approval for the production configuration change and deployment. Read the saved arrays back and compare membership privately. Confirm the new production deployment is Ready, serves the intended revision and was created after the change.
5. Verify each participant resolves to external beta, both internal accounts remain internal and unmatched users stay unclassified. Use the scorecard's no-send dry run for the latest completed week to check rendering. A dry run alone cannot verify individual membership.

## First week

- Check failures, pending charges and spend daily. Investigate at $5 against the $10 daily budget. Pause expansion for duplicate charges, sensitive-data exposure or unresolved usage.
- After 48 hours ask where participants got stuck. After seven days count first analyses, investigations started, useful recommendations and return visits. Ask what they actually changed.
- Review the Monday 9 a.m. New York scorecard for the preceding completed week. Compare verified external activity separately from internal and unclassified activity. Flag missing cost data. The report uses current membership for both weeks, so late edits can change comparisons.
- On withdrawal, stop outreach and remove the participant from the external roster through the same reviewed process. Handle any data deletion request separately.
