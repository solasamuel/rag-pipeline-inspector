# Debugging playbook

Start with the query that produced the bad answer, run it against the store your app uses, and read
the three panels left to right. Each section below starts from a symptom in the **Response** panel
and says what to check where.

The sample store has a query for most of these; see [fixtures/README.md](../fixtures/README.md).

## The answer says "I don't know" (or is vague) but the docs cover it

**Retrieved chunks:** is the chunk with the answer there?

- **It's under "Below threshold".** Retrieval found it but the threshold cut it. Note its score.
  Drag the threshold slider just below it: the chunk moves into the accepted list and the
  **Injected prompt** preview shows it, with a "Preview — not what was sent to Claude" banner.
  Choose **Re-run with these settings** to confirm the answer changes. Then lower the threshold in
  your app, or improve the chunk's wording so it scores higher.
- **It's accepted but a note says it was "left out by Top K".** Raise Top K.
- **It's not there at all.** Retrieval missed it. Check the embedding model matches the one the
  store was built with (`embeddingProvider`), then look at chunking: the answer may be split across
  two chunks, or buried in a long chunk about something else.

Sample: *What exposure time should I use for flat fields?* — the answer scores 0.620 and the default threshold
is 0.70.

## The answer is confidently wrong, or mixes two versions

**Retrieved chunks:** look for two accepted chunks that disagree, for example an old and a new
policy with similar scores. Both reach the prompt, and the model picks one or blends them.

**Response:** the attribution shows which chunk each sentence came from, so you can see which
version won.

Fix the data (remove or mark the outdated document), or add metadata filtering in your app.

Sample: *What value of the Hubble constant should I use?* — the observatory's adopted Planck 2018 value and
an archived note with the 2001 HST Key Project value both score 0.758.

## The model ignores good context

**Retrieved chunks:** the right chunks are accepted with high scores. **Injected prompt:** they are
in the prompt. **Response:** most sentences are grey ("Not found in the retrieved chunks (model
knowledge)"), the summary reads something like `0/3 sentences attributed`, and a "Low grounding"
note appears.

Look at the system prompt template in the **Injected prompt** panel: does it tell the model to
answer from the context? Template warnings flag an instruction that contradicts using it
("Contradicts using the retrieved context: …"). Tighten the instructions and re-run.

Sample, in test mode (`RPI_TEST_MODE=1`): *What causes the redshift of distant galaxies?*

## The prompt doesn't look like what you expected

**Injected prompt** shows the exact system prompt and user message, split into template, chunks and
query sections.

- "No {{chunks}} placeholder: retrieved chunks are added to the user message instead." — your
  template never says where the chunks go.
- "Unknown placeholder …" — a typo such as `{{chunk}}`; the warning suggests the right name.
- The ordering diagram shows where each chunk sits in the prompt. Models attend most to the start
  and end of long contexts; try **Chunk order** "reverse score (best last)" and compare.
- The token breakdown shows how much of the context window the chunks use. **Count exactly** asks
  Claude for the real count (needs `ANTHROPIC_API_KEY`).

Edit the template in the panel; the preview updates as you type without calling Claude. Re-run when
it looks right.

## The answer changes between runs or configurations

Use **Compare**: run the same query with two configurations side by side (threshold, Top K,
template or a different store). The overlap line shows which chunks both sides used and which only
one did.

**History** keeps the last 10 runs in your browser; **Export** saves a run as JSON to share with a
colleague, who can **Import** it without access to your store or keys.

## Scores look wrong

- Every chunk scores about the same: the query was probably embedded with a different model than
  the store. Set `embeddingProvider` on the adapter.
- Chroma scores all look low: Chroma's default `l2` space gives lower scores than cosine for the
  same match. Compare chunks within one store, and set the threshold per store. See
  [Chroma scores](adapters/chroma.md#scores).
- Supabase unrelated chunks score 0.5: you set `scoreMapping: "rescale"`. The default `clamp` scores
  them near 0.

When the inspector itself reports an error instead of a result, see
[troubleshooting](troubleshooting.md).
