# PR #17 · Gap Investigation recovery and Phase 4 preflight

The selected Luna configuration uses reasoning effort `none`, the existing 4,096-token allowance and the November concise instruction on both investigation paths. Other prompts, semantic scoring, schemas and model defaults are unchanged.

## Recovery

Opening a conversation only reads saved state. An explicit POST to the existing turns endpoint carries `{"recover":"kickoff"}` or the current saved turn ID in `recover`. No client-supplied answer, ledger key or receipt is needed. The server checks authentication, active profile, investigation ownership, frozen source and current conversation position. It checks the saved position again after claiming the usage lease.

| Saved state | Action |
|---|---|
| A settled failure with an incomplete, failed, rejected, invalid or inconsistent response | Offer one explicit replacement using a deterministic operation for this investigation and saved step. Charge the replacement through normal quota, budget and receipt checks. |
| Interrupted persistence or expired work with no pending provider call | Resume the original operation and its checkpoints. Reuse an existing successful response. |
| Active lease | Ask the customer to reload later. |
| Uncertain call | Keep the hold and block generation. Follow the [operator procedure](../ai-usage-recovery.md). |
| Already advanced conversation | Load the saved result without another call. |
| Missing failure evidence or exhausted replacement | Keep the saved conversation and direct the customer to support. |

Completed and failed usage records are eligible for cleanup after 24 hours. A saved answer alone cannot establish whether another provider call is safe. A longer self-service window would require durable evidence beyond the current retention period. No migration or historical ledger change is included.

## Phase 4

From the repository root, run the offline preflight with `node --import tsx scripts/eval/phase4-luna.mts --verify`. It drives the existing simulator and production request builder with archived synthetic responses, a temporary request journal and no network dispatch. The digest binds the reviewed source and November full-v2 manifest. Do not substitute a changed digest without review.

Only after separate live approval, use the reviewed command below.

```sh
node --import tsx scripts/eval/phase4-luna.mts --live 489e9354d671039cb24abddf71193d05b5e54c8ddfb3d6b69583af6f3798ad2f
```

The run covers GI-01 three times and GI-02, GI-03, GI-05 and GI-06 once each. It requires the original private reports, file cache and shared journal, uses existing synthetic attachments, and permits no uploads, judges or automatic retries. The historical GI-03 hold of $0.016179375 remains inside the $1 operational ceiling. The maximum is 30 generation calls. Expected new spend is $0.01–$0.04 at November rates. Attachment availability and current pricing remain unverified online.

Use the exclusive, ignored pr17-phase4-luna-v1 report directory. Preserve partial results on failure. Never reset the journal or rerun a stopped approval. Review seven completed trajectories, original residual wording flags, classification and evidence quality, repeated dimensions, whitespace, individual usage receipts and average duration (proposed target 30 seconds). Require zero invalid or incomplete outputs, inconsistent conclusions, timeouts, coercions, duplicate dispatches and new unresolved holds. All three GI-01 cases must retain the résumé-only evidence gap. The simulator does not exercise database recovery or customer UI. Verify those separately before beta.
