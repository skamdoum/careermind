# Gap Investigation terminal validation and replay

The evidence-gap consistency check runs on finalized Gap Investigation turns after existing server coercion. The assistant conclusion and evidence writes follow validation. The usage receipt is settled first and retains the original Responses output items for a strict investigation call. It stays in the existing service-role-only usage record and follows existing cleanup rules. If a terminal conclusion fails, the API returns a controlled error. An already-saved user answer or kickoff reservation remains available under the existing failure semantics.

Run the read-only diagnostic to show terminal consistency separately from the frozen literal and grounding results.

```sh
node --import tsx scripts/eval/conclusion-diagnostics.ts "$quality_report/rescored-raw.json"
```

Prepare and exercise the proposed two-call replay offline from the workspace root.

```sh
node --import tsx scripts/eval/prepare-gi01-terminal-replay.mts "$quality_report" "$new_manifest"
node --import tsx scripts/eval/verify-gi01-terminal-replay.mts "$quality_report" "$new_manifest"
```

The manifest contains exact request bodies and hashes and stays inside the local ignored evaluation report directory. The offline verifier uses SDK responses from the saved synthetic evaluation with a temporary journal. Its synthetic reconciliation cannot affect the original workspace or authorize a request.

## Evaluation accounting and reconciliation

Any future authorized terminal replay must use `EvaluationRequestJournal` with the absolute **original workspace** path, including when using an isolated source snapshot or a new report directory. Use `trackedEvaluationFetch` for the exact approved body and stable manifest attempt ID. The existing pilot and standalone evaluation drivers are historical tools and lack this restart protection.

The journal starts with the unreconciled Phase 1 GI-03 Luna hold even if the shared journal file has not been created. The terminal replay uses the default behavior, which refuses new dispatch with any unresolved attempt. The separately scoped focused comparison can explicitly carry that original hold under its aggregate ceiling. A new unresolved attempt blocks that comparison. The journal rejects a reused attempt ID, a reused request body under the same approval, and the original GI-03 request fingerprint. Use the exact approval ID from the approved manifest. Preserve any stale journal lock for review. Correlation headers identify requests for provider support and provide no provider idempotency guarantee.

An authorized reviewer must establish that the provider evidence identifies the exact attempt before using the module's `reconcile` method. Record the provider response or support evidence reference, the approved accounting disposition, reviewer identity, and exact attempt fingerprint and client request ID where one exists. The historical GI-03 request has no captured client or response ID. Aggregate token or billing totals alone do not establish what happened to it. Conflicting evidence leaves the hold intact. Retain the original ledger, report, and incident history.

The live replay requires separate explicit authorization and resolution of the historical hold. Keep provider receipt artifacts private. The two-call result is a terminal consistency smoke and does not complete Phase 1 quality or human adjudication.
