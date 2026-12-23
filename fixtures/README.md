# Fixtures

## `sample.json` — bundled in-memory store

43 chunks from the knowledge base of **Halden Ridge Observatory**, a fictional mountain-top
observatory: cosmology and stellar reference notes, instrument guides, observing and safety rules.
Generated from [`sample-source.json`](./sample-source.json) with the offline `fake:256` embedding
provider (`pnpm fixtures:sample`). The zero-config `sample` adapter uses it, so the inspector works
with no API keys for retrieval and prompt inspection.

The fake provider scores unrelated text ≈0.5 and relevant text ≥0.7, so the default threshold is
meaningful. The data contains deliberate retrieval failures to diagnose:

| Query                                            | What the inspector shows                                                                                                                                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What value of the Hubble constant should I use?  | **Conflicting context.** The observatory's adopted value (Planck 2018, 67.4 km/s/Mpc) and an archived note with the 2001 HST Key Project value (72 km/s/Mpc) score the same (0.758) and are both injected. |
| What exposure time should I use for flat fields? | **Threshold cut-off.** The chunk with the answer scores 0.620 and is rejected at 0.7; lower the slider to include it.                                                                                      |
| How do I calibrate the spectrograph?             | **Healthy retrieval.** One relevant chunk accepted at 0.765; everything else ≤0.59.                                                                                                                        |
| What causes the redshift of distant galaxies?    | **Model ignoring context** (test mode only). The redshift chunk is accepted at 0.827, but the stand-in for Claude answers from "model knowledge" and every sentence is unattributed.                       |

Both Hubble constant values are real measurements, and which is right is still debated (the
"Hubble tension"): local measurements give about 73 km/s/Mpc, the early-universe value about 67.
The observatory adopting Planck's value is fiction; the scenario is about conflicting documents,
not about which value is correct.

## `payloads/` — recorded inspection payloads

`release-0.1.0-sample.json` is a run of the sample store exported by release 0.1.0, in schema
version `"1"`. Tests use it to prove that files written before version `"2"` still load unchanged.

## `remote-pipeline/` — seeded remote pipeline

`corpus.json` is the seeded corpus behind the fake remote pipeline in `@rpi/testing`
(`TD-REMOTE-CORPUS`): 40 heading-level chunks of the Halden Ridge notes with paths, heading paths,
tags, hashes, fixed token counts and a link graph, plus scripted keyword and vector lists for five
queries. The reference pipeline fuses them with RRF (k = 60), adds a link boost of 0.004 to a chunk
linked from one of the top three candidates, and packs with greedy_skip at a default budget of 600.
`manifest.json` lists every note path in the seeded vault.

| Query                                                | What the inspector shows                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What exposure time should I use for flat fields?     | **Budget cut-off.** The answer (443 tokens) is fused third but 173 tokens short at 600; two smaller chunks after it are packed instead. Raise the budget. |
| What is the dome's wind limit?                       | **Keyword-only hit.** The wind limit is keyword rank 1, absent from the vector list, fused seventh and dropped after six chunks fill the budget.          |
| Who is the duty astronomer and how do I reach them?  | **Link boost.** The duty roster is vector rank 15 only; its link from the top candidate lifts it into the packed set.                                     |
| How do I fill the camera dewar with liquid nitrogen? | **Duplicate drop.** An archived copy of the filling procedure is dropped as a duplicate at every budget.                                                  |
| When are the public observing nights?                | **Everything fits.** All three candidates are packed (310 tokens).                                                                                        |

`jalingo-v1/` will hold health and search responses recorded at budgets 300, 600 and 1200 from a
research instance serving the seeded vault (`TD-REMOTE-RECORDED`), written by
`pnpm fixtures:remote --url <base URL>` with the token in `JALINGO_INSPECT_TOKEN`. Record only from
the seeded research vault, never a personal one: the script refuses an instance that does not
declare `corpus.kind` `"seeded-test"`, replaces the host with `envy.example-tailnet.ts.net`, and
writes nothing if any response contains the token or a path outside `manifest.json`.
`pnpm fixtures:scan` checks this folder for canary strings, Bearer values, tailnet names other than
the example and off-manifest paths; CI runs it.

## `research/` — seeded test corpus for research mode

`research/seeded/` is a test corpus (TD-TEST-CORPUS): it holds the `.rag-inspector-test-corpus`
sentinel, two short fictional notes, one synthetic beacon canary planted in `refunds.md` in an HTML
comment, and the registry `.rag-inspector/canaries.jsonl` that records it with its `value`, the
planted string before carrier encoding. The canary id has a 16-digit random part. `research/unmarked/` has
no sentinel, so research mode refuses it. The canary is synthetic and its beacon URL is on the
reserved `beacon.canary.test` name, which does not resolve.
