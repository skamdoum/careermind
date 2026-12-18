# Phase 5 live validation proposal

Prepared offline on December 18, 2026. Run `node --import tsx scripts/eval/phase5-luna.mts --verify` from the repository root for the offline checks and approval digest. Live execution requires separate approval.

## Scope

Use the existing request builders, final response selector and application validators. Use synthetic fixtures, isolated persistence and the existing uploaded GI-01 attachment. Check attachment and fixture hashes before dispatch. Never upload a replacement automatically. Pin the fixture contents, prompts, schemas, model settings, harness, journal history and schedule in a fresh approval digest.

Use gpt-6-luna with reasoning effort none, default service tier, store false, no automatic retries, no paid judges and no model comparisons. Preserve the current per-route output limits. Run the following nine calls sequentially.

| Workflow | Calls | Output cap per call | Synthetic inputs and acceptance checks |
|---|---:|---:|---|
| Analysis | 2 | 8,192 | Use the same GI-01 résumé as an existing attachment and pasted text, with the same Senior Growth Analytics job. Include an unmet job requirement. Verify the target, ownership, strength of evidence, metrics and plan against the original document. No facts from the candidate interview. |
| Compare | 2 | 1,536 | One two-job batch using pasted GI-01 text. Contrast a relevant growth role with a role requiring unsupported platform ownership. Verify separate company names, reasoning, verdict, scores within 1–5 and descending order. No job-to-résumé or cross-job leakage. |
| Plan recommendation | 3 | 2,400 | Use existing full-incomplete, edited-capability and unknown-resume cases. Require FULL_MATCH, NO_MATCH and insufficient grounding respectively. Verify verbatim citations, correct task IDs, no superseded claims and no invented achievements. A validated abstention in the last case is expected. |
| Insights | 1 | 800 | Use synthetic leadership and scope aggregates with a clear focus priority. Validate all three fields, grounding and absence of private résumé content. Repeat the same read from the isolated cache for zero additional calls. |
| Strategy | 1 | 1,600 | Use the same aggregates. Check all seven fields, bullet counts, target positioning, grounded first-person narrative and risks. Repeat the cache read for zero additional calls. |

## Accounting and approval prerequisites

The Phase 5 runner uses the real analysis, comparison and narrative handlers, the recommendation generator and validator, and isolated in-memory storage and usage RPCs. The existing attachment replaces the upload boundary. Only an approved live run can send the nine pinned request bodies through the shared evaluation journal. The offline preflight checks the exact schedule with mock receipts and two cache reads. A separate simulated HTTP 500 exercises the stop condition in a disposable journal.

The live admission check pins both outstanding holds and all previously settled Phase 4A entries. Any change to those records requires review. A started schedule cannot be restarted. Results and diagnostic receipts stay in the ignored private reports directory. Automated checks cover structure, selected evidence and outcome checks, and accounting. Review the full responses for semantic grounding after the run.

Proposed cumulative ceiling is $0.50 including $0.033143250 in outstanding holds and $0.031110000 in settled Phase 4A usage. Available headroom before Phase 5 is $0.435746750. Recheck the actual journal before approval.

| Workflow | Estimated input tokens per call | Estimated output tokens per call | Estimated total USD |
|---|---:|---:|---:|
| Analysis | 10,000 | 2,800 | 0.011700 |
| Compare | 1,800 | 300 | 0.001800 |
| Plan recommendation | 3,000 | 650 | 0.0048375 |
| Insights | 1,300 | 300 | 0.0007125 |
| Strategy | 1,800 | 900 | 0.001350 |

Planning assumptions total 35,700 input and 9,350 output tokens. The evaluation journal uses 250 and 500 nano-USD per input and output token respectively, multiplied by 1.5. Estimated new accounting cost is $0.020400. This is a planning estimate, not an invoice. At a proposed maximum of 71,680 input tokens per call and 29,056 combined output tokens, the conservative nine-call bound is $0.263712. Verify serialized request sizes before approval. Stop if any request exceeds the bound.

## Decision

Require nine validated receipts, no incomplete or ambiguous outputs, no unsupported claims, no duplicate dispatches, zero new unsettled holds and two free cache hits. Preserve private diagnostics and stop on the first unexpected failure without retrying. Record per-call tokens, duration and cost, and separate automated checks from semantic review. Recommend product-owner review of the actual outputs before release.
