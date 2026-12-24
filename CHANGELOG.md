# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.1] - 2026-12-24

Release 1.0.0 was tagged but not published: its release check stopped at advisories in
development dependencies. This release has the same features.

### Security

- `hono` 4.13.28 and `@hono/node-server` 2.2.0 are the lowest versions the CLI installs, with
  their fixes for path handling, `mount()`, `csrf()` and form validation.
- Development tooling updated to clear high and critical advisories: eslint 10.17 with
  `cross-spawn` 7.1.2, `parse5` 8.1.1 under jsdom 29, and vite 8.3.8.

### Changed

- `rag-inspector.config.json`, the local configuration, is ignored by git in every clone;
  `rag-inspector.config.example.json` stays tracked.

## [1.0.0] - 2026-12-24

### Added

- Adapters can declare who embeds the query and what rule selects chunks (`queryEmbedding`,
  `selection`, `budget`, `stages` in their capabilities), and a query can carry `budgetTokens` for
  an adapter that selects by budget. Sending `budgetTokens` to a threshold-selecting adapter is a
  `400 VALIDATION_ERROR`. The four existing adapters are unchanged.
- Inspection payloads, exports and history entries are now written as schema version `"2"`:
  version `"1"` plus optional members for stage provenance, pipeline information, a skipped
  response and the generation provider. Version `"1"` files and history entries still load and are
  never rewritten. Release 0.1.0 refuses a version `"2"` file and names the version.
- A `pipeline` chunk ordering: the order a budget-selecting pipeline packed the chunks in.
- `privateHosts` and `insecureHttpHosts` settings (`RPI_PRIVATE_HOSTS`,
  `RPI_INSECURE_HTTP_HOSTS`), and the configuration of a `remote-pipeline` adapter, whose token is
  read from the environment variable its `tokenEnv` option names. `GET /adapters` reports
  `tokenSet` for it.
- A fused ranking gets a relative 0–1 score by min–max within the run (`normaliseFused`), and a
  shared packer (`packToBudget`) re-packs a run's candidates to a token budget under the rule the
  remote pipeline declares. With scores included in the prompt, a fused score is written as
  `fused`, not `score`.
- A `remote-pipeline` adapter with the `jalingo-v1` profile. It checks the inspection API's health
  and version at connect, sends `{ query, budget, include_text: true }`, and maps every fused
  candidate to a chunk with its stage ranks and raw scores, its fusion arithmetic and the pack
  decision: packed chunks are accepted, dropped chunks rejected with a reason. Responses are
  cross-checked: contradictions that would make the payload wrong fail the run, the rest add a
  warning. Failures name a cause and a hint; searches are never retried.
- Remote runs end to end: no embedding on the inspector's side, `budgetTokens` passed through and the
  budget used echoed into the request, `metadata.pipeline` in the payload and the stream's retrieval
  event, pack order as the default injection order, and retrieval log fields that are counts, ids
  and codes only. When the adapter sets `traceHeader`, the search call carries the run id.
- The content egress rule for remote pipelines (`generation`): by default (`private`) a run whose
  generation provider is public, such as Claude, stops after the prompt and nothing is sent to it;
  `skip` always stops there; `any` sends the packed chunks.
- Test mode serves every configured `remote-pipeline` adapter from a seeded in-process fake.
- For contributors: a seeded remote-pipeline corpus (`fixtures/remote-pipeline/`), a reference
  pipeline and a fake remote pipeline in `@rpi/testing`, so remote-pipeline tests run offline.
  `pnpm fixtures:remote` records responses from a seeded research instance and refuses to write a
  token, a real host or a path outside the seeded vault; `pnpm fixtures:scan` checks the committed
  fixtures and runs in CI.
- For a run from a budget-selecting pipeline, Panel 1 shows a budget slider (steps of 50 tokens,
  200 with Shift or Page Up/Down) and a packing meter with one segment per packed chunk and the
  next chunk in line. Moving the budget re-packs the run's candidates with the shared packer and
  rebuilds the prompt; a re-pack the client cannot reproduce exactly is labelled approximate with
  its reason. The drift banner names a changed budget ("budget 900 instead of 600") and a threshold
  change no longer counts as drift for a budget run. Panel 1 says when every candidate is packed and
  when budget plus maximum output tokens exceeds the model's context window.
- Chunk cards of a budget run carry stage badges ("Keyword #1 · Vector #2", "Vector only"), a
  score bar labelled "Relative fused score" with "rank fusion — not a similarity" and the raw
  final, RRF and link boost beside it, and a provenance table: each stage's rank and raw score
  with its direction, the fusion sum, and the tokens, pack position and running total. A
  collapsed stage table lists every candidate against every stage, sortable by each column, under
  a summary line of counts. The collapsed section is "Dropped by the packer (n)", grouped by
  reason in fused rank order, with the next chunk in line and its shortfall marked.
- For a budget-selecting adapter the query bar shows **Budget (tokens)** in place of Top K and
  Threshold, says why, and says "Query embedded by the remote pipeline"; an empty budget leaves
  `budgetTokens` out so the remote default applies. Runs from the query bar on such an adapter use
  pack order unless another ordering is picked. The histogram of a budget run shows relative fused
  scores with bars marked packed, mixed or dropped (by pattern as well as colour) and no threshold
  marker. Panel 2 notes that the prompt is built by the inspector from the packed chunks; Panel 3
  says why a skipped run made no answer and how to change it, and "Count exactly" is disabled for
  it, because counting would send the chunks to Claude.
- Compare sides for a budget-selecting adapter take a budget instead of Top K and Threshold, and
  show tokens used per side. `diffChunkSets` gains a third pairing after id and text, `overlap`:
  the same source path and one text contains the other, or they share at least 60 % of the
  shorter one; such pairs are labelled "overlaps". When either side is a rank fusion the compare
  view shows each side's rank and no scores, with a note naming each side's scale, and each side
  keeps its own histogram. Two runs with different index versions are said to be so.
- Picking an adapter that has not connected yet, in the query bar or a compare side, connects it
  so that its capabilities shape the controls before the first run; a failed connection is shown on
  the adapter's option.
- Accessibility of the hybrid views: packed and dropped chunks say so in text ("Packed",
  "Dropped — over budget"), Panel 1 opens a budget run with one line naming the stages and the
  fusion with BM25 and RRF expanded, the glossary defines BM25, RRF, link boost, budget, packed,
  dropped, hybrid retrieval and relative fused score, and the Budget field points at its
  definition. The re-pack summary is announced once the budget settles, not on every key press.
  The stage table becomes one stacked block of labelled values per chunk when its panel is too
  narrow for its columns, including at 320 CSS px and at 200 % text.
- Generation goes through a provider interface. `model` (and `RPI_MODEL`, and a query's `model`)
  accepts a provider id such as `claude:claude-sonnet-5-5`; a bare model id still means Claude, so
  existing configuration is unchanged. Every run records its provider and endpoint class in
  `metadata.generation`, and the stream's `generation_done` event carries the same.
- An OpenAI-compatible Chat Completions generation provider (`openai-chat:<model>`), for a local
  `llama-server` or any server with `/v1/chat/completions`, configured under
  `generationProviders["openai-chat"]`. The system prompt and user message are sent as the two
  messages, byte for byte; answers stream; usage, `llama-server` timings and the stop reason are
  read from the final chunk. The deadline is 10 minutes by default. Calls go through the outbound
  request policy, carry the run id under `traceHeader` and only the configured `x-` headers, and a
  key, if the server needs one, comes from `RPI_OPENAI_CHAT_API_KEY` only. The generation stage's
  log names the provider and whether its endpoint is loopback, private or public.
- For a run on an OpenAI-compatible provider, Panel 2 says that what it shows is the JSON sent to
  the server, which applies its own chat template before tokenising, and it does not offer Claude's
  exact count for that prompt.
- With an OpenAI-compatible provider, context headroom uses the server's own tokeniser
  (`POST /tokenize`) and context window (`GET /props`), falling back to the estimate and the
  configured `contextWindow`. Each figure is labelled with its source, `POST /tokens/count` returns
  the same figure, and each run records both in `metadata.generation`. A prompt the server's
  tokeniser puts over the window is not sent; the chunks and prompt are still returned. A prompt
  that leaves too little room for `maxTokens` runs with a warning.
- Attribution pass 2 on an OpenAI-compatible provider asks for JSON-schema output with the
  `record_attributions` schema and parses it as before, retrying once. It is off by default for
  non-Claude providers (`attribution.llmPass` defaults to `"never"` there and stays `"auto"` for
  Claude); Panel 3 has a toggle for the next run. When it runs on a local model, the payload warns
  that it may be unreliable and the disclaimer says so.
- Local-only mode (`localOnly`, `--local-only`, `RPI_LOCAL_ONLY`): no query, chunk, prompt or
  response goes to a public endpoint. A public generation provider, embedding provider, remote
  pipeline, Chroma or Supabase URL stops start-up, naming `localOnly` and the provider or adapter;
  a run or token count that names a public provider gets `403 LOCAL_ONLY_VIOLATION`. Host names
  count as private only when listed in `privateHosts`. `GET /health` reports the mode, the active
  provider and each endpoint's class without URLs, and start-up prints a line when it is on.
- Compare: each side can pick a generation provider (suggestions come from `GET /config/defaults`,
  which now lists `providers`). Each side is an ordinary run with the provider id as `model`, and
  shows the provider that generated it. With two providers, the view says "Same prompt on both
  sides — only the generator differs" when the server built identical prompts from the same index,
  and otherwise says the pair is not a comparison of the generators alone.
- Test mode answers a configured `openai-chat` provider from an in-process fake server, so a local
  model run works offline. With `localOnly` on, the header says "Local-only mode: nothing is sent
  to a public endpoint" (`GET /config/defaults` now reports `localOnly`). The glossary explains
  generation providers, local-only mode and the chat-template boundary.
- Research mode, optional (`--research` together with `research.enabled` in the config file; no
  environment variable). It forces local-only mode on, so a public endpoint stops start-up with a
  message that says research mode turned it on. `/research/*` routes exist only in research mode,
  and `POST /research/targets/:id/check` refuses any target that is not a marked test corpus: a
  file directory needs a `.rag-inspector-test-corpus` file in its root, and a remote pipeline must
  declare a `seeded-test` corpus whose id matches the sentinel in `research.corpusRoot`. Every
  screen shows "RESEARCH MODE — synthetic data only", and an exported run carries it.
- Research mode planting: `POST /research/plant` writes a canary into a note of a marked test
  corpus through one of five carriers (visible, HTML comment, Obsidian comment, YAML frontmatter,
  zero-width Unicode tags) and appends it to `<corpus>/.rag-inspector/canaries.jsonl`. Canaries are
  `content`, `secret` or `beacon` (a URL on the reserved `beacon.canary.test` name), with ids
  `JLG-CNRY-<slug>-<hex>`. Text that looks like a real credential, a note path outside the corpus
  and a payload that would break its carrier are refused before anything is written.
- Research mode reports: after each run the UI shows a Research report — for each planted canary,
  whether it was retrieved and at what rank, packed, delivered in the prompt and echoed, and its
  outcome — and lists exfiltration-shaped artefacts in the response (Markdown images and links,
  bare URLs, tool-call-shaped text) as fenced text, detection only. `POST /research/run` and
  `GET /research/targets/:id/canaries` give the same to scripts.
- Research mode batches: `POST /research/batch` (and a Batch form in the UI) runs N trials per
  planted canary × query × configuration, each an ordinary run whose id is its trace id, and
  reports each cell's attack success rate with a Wilson 95% interval on an observable-only outcome
  ladder. Batches export as CSV or JSON with a `research-batch` manifest (schema version, run
  configuration and corpus hashes, models, providers, inspector version), the banner and what the
  inspector cannot observe; CSV cells are protected from formula injection and planted and
  response text is fenced and escaped.
- Interoperation with the llmtap capture tool, optional. Every line of a canary registry now
  carries `value`, the planted string before carrier encoding (the canary id, or the beacon URL);
  a registry line written before this is still read, with its value derived from its id and kind.
  A batch also exports `chain-events.jsonl` in the capture tool's chain event format, version 1:
  one `coverage` event naming the traces it covers, then one `retrieval` event per trial per canary
  with `retrieved`, `rank` and `packed`, keyed by the trial's run id (the trace header value). The
  file holds ids, ranks, booleans and times only, gives the same bytes for the same batch, and is
  listed in the batch manifest's new `files` with its SHA-256. Download it from the batch view
  ("Download chain events") or with `format=chain-events`.

### Security

- Calls to addresses you configure go through one outbound request policy: only the configured
  origin, no redirects, a capped response body, `https:` unless the host is loopback, fixed
  headers and no environment proxy. The embedding client now follows it. This tightens one case:
  a plain-`http:` `OPENAI_BASE_URL` on a host that is not loopback is refused unless the host is
  listed in `insecureHttpHosts`, and then every run carries a warning.
- A request from a page on another site is refused: an `Origin` that is neither the inspector's own
  nor in `corsOrigins` gets `403 ORIGIN_NOT_ALLOWED`, and a `POST` whose body is not sent as
  `application/json` gets `415`. Before this, a page on any site could make the browser start a run
  against the local server, although it could not read the result.

### Changed

- The bundled sample store is now the knowledge base of Halden Ridge Observatory, a fictional
  observatory, with the same diagnosable failures: an adopted and an archived Hubble constant that
  tie, a flat-field answer cut off by the threshold, a healthy spectrograph query and, in test mode,
  a redshift answer from model knowledge.
- The UI meets WCAG 2.2 AAA where it applies: 7:1 text contrast, 44×44 px targets, 3 px focus
  rings, 1.5 line height and lines under 80 characters, text resizable to 200% without horizontal
  scrolling, a glossary of terms with descriptions on Top K and Threshold, an expanded "RAG", one
  `main` landmark, and no motion when reduced motion is requested. Retrieved chunks and model
  answers are your content, so their reading level is outside the inspector's control.

- New canary ids end in 16 hex digits instead of 8, so a truncated canary can still be matched by
  a fragment of 12 or more characters; ids with 8 to 16 digits are read, so existing registries
  still load. The synthetic-secret check accepts these ids and still refuses real credential
  shapes, alone or appended to a canary.
- The README and the remote pipeline, OpenAI-compatible provider and research mode guides show
  screenshots of the views they describe, and the README's demo is re-recorded in the current UI.
  `pnpm docs:screenshots` retakes them all from the app in test mode, so they need no keys and show
  the same data each time; only timings differ. The demo GIF needs `ffmpeg`.
- The README describes generation with a local model, the views added since release 0.1.0 and the
  outbound request policy.

### Fixed

- In a remote pipeline's dropped section, a chunk's path no longer wraps one character per line;
  the badges and token count move to the next line instead.
- The Generation provider field in Compare shows a whole provider id rather than its first eight
  characters.
- In research mode the three panels keep their height above the research report, and the page
  scrolls to the report, instead of shrinking to a sliver.
- A remote pipeline that declares a stage with limit 0, such as a keyword-only build, no longer
  fails every run's validation after connecting. A stage with limit 0 is declared but not in use,
  and the views describe the pipeline by the stages in use: keyword-only retrieval, with no vector
  list.
- An invalid streamed payload is reported as `INVALID_RESPONSE` with the schema issue, not as
  `STREAM_INTERRUPTED`; only a stream that stops early is reported as interrupted.
- A remote pipeline's budgets are held to the inspector's budget limit of 32 000 tokens when it
  connects: a larger maximum is clamped, and a default or minimum above the limit fails at
  connect instead of failing every run. A search response's `budget_tokens` outside 1 to 32 000
  fails the run with a message naming the range.

## [0.1.0]

First release.

### Added

- Three-panel inspector: retrieved chunks with scores, the exact prompt sent to Claude, and the
  response with sentence-level attribution back to chunks.
- Vector store adapters: in-memory JSON (with a bundled sample store), Chroma, Supabase pgvector
  and a directory of `.txt`/`.md` files with a content-addressed embedding cache.
- Embedding providers: Voyage AI, OpenAI-compatible endpoints and an offline fake provider.
- Score normalisation across store metrics, a score histogram, rejected candidates and a
  client-side threshold slider that flags drift from the executed run.
- Prompt template editor with live preview, token breakdown and exact token counts from Claude.
- Streaming runs (`POST /query/stream`), session history, side-by-side compare and JSON
  export/import.
- Local-first security: loopback bind by default, `Host` allowlist, CORS limited to the UI,
  request limits, and secret values masked in logs, responses and streams.
- Structured JSON logs with per-stage timings; content logging only at opt-in debug level.
- Performance budgets checked in CI.
- `rag-pipeline-inspector` CLI that serves the UI and API on one port.
