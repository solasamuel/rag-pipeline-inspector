# Fixtures

## `sample.json` — bundled in-memory store

43 chunks from the help centre of **Larkspur Outfitters**, a fictional outdoor-gear retailer.
Generated from [`sample-source.json`](./sample-source.json) with the offline `fake:256` embedding
provider (`pnpm fixtures:sample`). The zero-config `sample` adapter uses it, so the inspector works
with no API keys for retrieval and prompt inspection.

The fake provider scores unrelated text ≈0.5 and relevant text ≥0.7, so the default threshold is
meaningful. The data contains deliberate retrieval failures to diagnose:

| Query                                                   | What the inspector shows                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| How many days do I have to return an item for a refund? | **Conflicting context.** The current 30-day policy and the archived 14-day policy score the same (0.789) and are both injected. |
| How long does express shipping take?                    | **Threshold cut-off.** The chunk with the answer scores 0.625 and is rejected at 0.7; lower the slider to include it.           |
| How do I reset my password?                             | **Healthy retrieval.** One relevant chunk accepted at 0.795; everything else ≈0.5.                                              |
