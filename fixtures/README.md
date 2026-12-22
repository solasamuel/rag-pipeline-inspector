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
