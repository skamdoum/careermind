# Gap Investigation blinded human review

The Phase 1 kit contains six completed trajectories, frozen case materials, the review criteria, and a blank CSV. The kit and current status live under `scripts/eval/reports/2026-11-22-pr17-phase1-quality/`. Human adjudication remains pending.

A coordinator with access to the local artifacts should distribute only `blinded-review-kit.zip` to two distinct human reviewers who have not seen model-attributed results. Keep the attribution key, execution manifest, judge scores, usage, and latency outside the review workspace. Each reviewer completes the included CSV independently before seeing the other review. Each row needs a decision for every flag, a turn or field, and the principal reason based on evidence available at that turn.

Run the helper from the repository root. Work in a private directory with copies of the blinded packet and reviewer files. Use the attestation flag only after receiving an explicit attestation from that human reviewer. The tool records attestation and validates the workflow. It does not authenticate reviewer identities or provide judgments.

```sh
python3 scripts/eval/blinded_review.py freeze --packet "$review_dir/blind-review.json" \
  --reviewer "$reviewer_one_id" --attest-human-independent-blinded \
  --labels "$review_dir/one.csv" --out "$review_dir/one.frozen.json"

python3 scripts/eval/blinded_review.py freeze --packet "$review_dir/blind-review.json" \
  --reviewer "$reviewer_two_id" --attest-human-independent-blinded \
  --labels "$review_dir/two.csv" --out "$review_dir/two.frozen.json"

python3 scripts/eval/blinded_review.py diff --packet "$review_dir/blind-review.json" \
  --review-one "$review_dir/one.frozen.json" --review-two "$review_dir/two.frozen.json"
```

Keep the two submission digests printed by `freeze` and confirm that `diff` reports the same digests before reconciliation. After both submissions are frozen, have the two humans discuss differences by opaque trajectory ID and inspect the cited turn, field, and source. Record one row per ID in a reconciled CSV with the same columns plus `reconciliation_reason` at the end. Give a reason for each row with a disputed decision. Keep agreed decisions intact. If the reviewers cannot agree, the review remains open with the key sealed.

Both reviewers confirm the exact reconciled CSV while blinded. Record their confirmations outside the kit and create an attestation object with these fields.

| Field | Value |
|---|---|
| `packet_sha256` | Packet digest from `diff` |
| `review_sha256` | Ordered frozen submission digests from `diff` |
| `reviewers` | The same two reviewer IDs, in the same order |
| `reconciled_labels_sha256` | SHA-256 of the exact agreed CSV |
| `both_reviewers_attest_reconciled_while_blinded` | JSON `true` after receiving both confirmations |

```sh
shasum -a 256 "$review_dir/reconciled.csv"
python3 scripts/eval/blinded_review.py lock --packet "$review_dir/blind-review.json" \
  --review-one "$review_dir/one.frozen.json" --review-two "$review_dir/two.frozen.json" \
  --labels "$review_dir/reconciled.csv" --attestations "$review_dir/attestations.json" \
  --out "$review_dir/reconciled.lock.json"
```

Keep the printed lock digest with the review record. The helper accepts no attribution-key input. A coordinator may open the separate key only after verifying the lock and both attestations. This workflow supplies no human labels before reviewers participate. The frozen rubric, grounding results, and gate criteria continue to apply.
