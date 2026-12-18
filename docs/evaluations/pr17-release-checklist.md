# PR #17 controlled beta release checklist

## Verified locally on December 18, 2026

- [x] All six generation workflows use the shared Luna default with reasoning disabled.
- [x] Offline tests cover disabled usage, settlement, replay, explicit recovery, evidence provenance and rollback on disposable databases.
- [x] TypeScript and the production build pass. Historical reports remain ignored.
- [x] Reviewed the checkpoint for credentials, private reports, provider receipts and candidate data. The GI-01 regression fixture is synthetic.

## Before enabling traffic

- [ ] Obtain publication approval. Check whether a push triggers a preview. Verify the published head matches the approved checkpoint and update the draft PR with the [prepared description](pr17-description.md).
- [ ] Review CI, the final diff and the product owner's release decision. Obtain separate merge and deployment authorization.
- [ ] Confirm the target database has [the receipt migration](../../supabase/migrations/20261115000001_openai_model_receipts.sql) and restricted RPC grants before Luna handles traffic. Verify the service role can settle Luna receipts.
- [ ] Verify the effective generation model is `gpt-6-luna`. Check the independent judge override separately. Keep credentials out of logs and release notes.
- [ ] Confirm the operator, daily budget, per-route limits, pause control and recovery access using the [usage guide](../ai-usage-guard.md). Keep both historical evaluation holds reserved until reconciled.

## During an authorized rollout

- [ ] Start with a limited cohort. Check actual receipt models, latency, errors, settlement and cache hits. Require separate approval for any paid smoke tests.
- [ ] Check saved results and recovery after refresh. Investigate contradictory verdicts, unsupported evidence, repeated generation or unexpected spend before expanding access.

## If a safeguard fails

- [ ] Pause generation using `ai_usage_settings.enabled=false` through the approved operator process. Verify new calls are blocked and saved results remain accessible.
- [ ] Preserve checkpoints, caches, receipts and uncertain holds. Follow the [recovery procedure](../ai-usage-recovery.md). Never retry an ambiguous call to test whether it succeeded.
- [ ] Restore only a verified compatible application version and an available, metered model. Confirm settlement and replay before authorizing reactivation. Do not rely on continued GPT-4.1 availability.
