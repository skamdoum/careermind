# PR #17 · Gap Investigation parser compatibility

**Passed on 2026-11-22 for the frozen GI-01 first follow-up.** Gap Investigation quality and production release remain open.

The guarded live replay used exactly six interleaved Responses calls. The production selector accepted three Luna/none responses with one `final_answer` message each and three GPT-4.1 responses with one unphased message each. For all six calls, the production provider wrapper settled usage and returned the same result from the isolated receipt store without another provider call. Cache-aware estimated API spend was $0.03254227. The cumulative pre-dispatch reservation was $0.50818838 of the $1 authorization. No judges, retries, uploads, or other provider requests ran.

The original multi-message failure remains in [the synthetic regression fixture](../../scripts/tests/fixtures/luna-gi01-completed.json). It preserves the exact commentary and final-answer text. The real SDK test reproduces the invalid concatenated JSON and verifies that the production selector accepts the single schema-valid final answer. Separate controls reject incomplete, refused, ambiguous, or invalid answers. The multi-message anomaly did not recur in the live sample.

Detailed per-call evidence is in the local evaluation report `scripts/eval/reports/pr17-gi01-parser-replay/`. This gate contributes zero trajectories to the matched Phase 1 quality evaluation.
