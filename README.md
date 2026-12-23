# RAG Pipeline Inspector

See what your RAG pipeline retrieved, what prompt it built, and what the model answered — and which
chunk each sentence of the answer came from.

When a RAG answer is wrong, the cause is usually one of three things: retrieval missed or cut off
the right chunk, the prompt was assembled badly, or the model ignored the context it was given. The
inspector runs one query through your vector store, or a retrieval pipeline that runs elsewhere,
and a model — Claude, or a local model behind an OpenAI-compatible server — and shows all three
stages side by side, so you can tell which one failed.

![Diagnosing a threshold cut-off: asked about flat-field exposure times, no chunk passes the 0.70 threshold and the answer says it could not find one; under Below threshold, instruments/camera.md scores 0.62; lowering the slider to 0.60 moves it into the prompt preview, and the re-run's answer is attributed to it](docs/images/demo.gif)

_The answer, in `instruments/camera.md`, scores 0.62, under the 0.70 threshold. Lowering the slider
to 0.60 shows it in the prompt preview; the re-run sends it, and the answer's sentence is attributed
to it. Recorded offline (`RPI_TEST_MODE=1`), where a stand-in for Claude quotes the first chunk it is
given._

- **Retrieved chunks** — every candidate with its normalised score (0–1, whatever the store's
  metric), a score histogram, and the chunks just below the threshold. Move the threshold slider
  to see which chunks would be included, without a new request.
- **Injected prompt** — the exact system prompt and user message sent to the model, split into
  template, chunks and query, with token estimates (exact counts on demand, or the server's own
  count for a local model). Edit the template and the preview updates live; a banner flags when
  the preview no longer matches the response.
- **Response** — the model's answer, streamed, with each sentence attributed to the chunk it came
  from, or marked as model knowledge when no chunk supports it.

Also: session history, side-by-side compare of two configurations, and JSON export/import of a
run. Everything runs on your machine; nothing is stored on a server.

![The three panels after asking which Hubble constant to use: two chunks retrieved at 0.76 above the 0.70 threshold, the prompt built from them with token counts, and an answer whose one sentence is attributed to reference/cosmology.md](docs/images/inspector-overview.png)

## New since release 0.1.0

These are on `main` and not yet in a release; [CHANGELOG.md](CHANGELOG.md) lists every change.

### Remote retrieval pipelines

Attach a retrieval pipeline that runs elsewhere — hybrid keyword and vector search, fused and packed
to a token budget — and see what each stage did: each chunk's keyword and vector ranks, its fusion
arithmetic, and what the packer dropped and why. Move the budget slider to re-pack without a new
request. See the [remote pipeline adapter](docs/adapters/remote-pipeline.md).

![Panel 1 on a remote pipeline at a 600-token budget: under Dropped by the packer, chunk #3 notes/calibration.md, badged Keyword #2 · Vector #4, needs 443 tokens and is marked next in line, needing 173 more tokens](docs/images/remote-budget.png)

### Local models

Generate and attribute with any OpenAI-compatible Chat Completions server, such as `llama.cpp`'s
`llama-server`, with the server's own token counts and context window. Local-only mode refuses
every public endpoint, so nothing leaves your machine. In Compare, run the same prompt through two
providers. See the [OpenAI-compatible provider](docs/providers/openai-compatible.md).

![A run on a local model in local-only mode: the header says nothing is sent to a public endpoint, Panel 2 counts 76 tokens by the server's tokeniser against its 100-token context window, and Panel 3 shows the local model's answer](docs/images/local-model.png)

### Research mode (optional)

For indirect prompt-injection experiments on your own systems, with synthetic data only. Plant
canaries into a marked test corpus, see for each run whether a canary was retrieved, packed into
the prompt and echoed, and run batches that report an attack success rate with a 95% Wilson
interval. Batches export as CSV, JSON, and chain events that join with the llmtap capture tool.
Off by default, and it forces local-only mode. See [research mode](docs/research-mode.md).

![A finished research batch: five trials of the refunds canary, 0 successes, an attack success rate of 0% with a 95% Wilson interval of 0% to 43%, and the Download CSV, Download JSON and Download chain events buttons](docs/images/research-batch.png)

## Quickstart

You need [Node.js](https://nodejs.org/) 22.13 or later and Git. No API keys are needed to start:
the bundled sample store works offline.

```sh
git clone https://github.com/solasamuel/rag-pipeline-inspector.git
cd rag-pipeline-inspector
corepack enable
pnpm install
pnpm dev
```

Open <http://localhost:5173> and choose **Try a sample query**.

Without keys, retrieval and prompt inspection work and generation is off. To see the whole
pipeline:

- **With Claude:** set `ANTHROPIC_API_KEY` before `pnpm dev`.
  ```sh
  ANTHROPIC_API_KEY=sk-ant-... pnpm dev
  ```
- **With a local model:** start an OpenAI-compatible server (for example `llama-server` on port 7070) and point the inspector at it in `rag-inspector.config.json`:
  ```json
  {
    "model": "openai-chat:qwen3.5-4b",
    "generationProviders": { "openai-chat": { "baseURL": "http://127.0.0.1:7070/v1" } }
  }
  ```
  Add `"localOnly": true` to refuse every public endpoint. The
  [OpenAI-compatible provider guide](docs/providers/openai-compatible.md) has every option.
- **Fully offline:** `RPI_TEST_MODE=1 pnpm dev` answers with a deterministic stand-in for Claude,
  so you can try every panel without a key.

The sample store is a fictional observatory's knowledge base with deliberate failures to diagnose; the
queries are listed in [fixtures/README.md](fixtures/README.md).

## Inspect your own pipeline

Copy [rag-inspector.config.example.json](rag-inspector.config.example.json) to
`rag-inspector.config.json` in the directory you start from, and add an adapter for your store:

| Store                                                           | Guide                                                                |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| JSON file of pre-embedded chunks                                | [docs/adapters/in-memory.md](docs/adapters/in-memory.md)             |
| Chroma                                                          | [docs/adapters/chroma.md](docs/adapters/chroma.md)                   |
| Supabase (pgvector)                                             | [docs/adapters/supabase.md](docs/adapters/supabase.md)               |
| A folder of `.txt` / `.md` files                                | [docs/adapters/file-directory.md](docs/adapters/file-directory.md)   |
| A remote retrieval pipeline (hybrid search with a token budget) | [docs/adapters/remote-pipeline.md](docs/adapters/remote-pipeline.md) |

The query must be embedded with **the same model your store was built with**, or scores are
meaningless (a remote pipeline embeds the query itself, so this does not apply to it). Set `embeddingProvider` on the adapter (for example `voyage:voyage-3.5` or
`openai:text-embedding-3-small`) and the matching API key. Every setting, file key and environment
variable is listed in [docs/configuration.md](docs/configuration.md).

## Diagnosing a bad answer

[docs/debugging.md](docs/debugging.md) maps symptoms to what to look at in each panel: the right
chunk scoring just under the threshold, conflicting chunks both injected, a template that drops the
context, an answer the model made up despite good context. When the inspector itself reports an
error, [docs/troubleshooting.md](docs/troubleshooting.md) explains each message and the fix.

## Running the packaged CLI

The `rag-pipeline-inspector` package serves the UI and the API on one port. Build and install it
from this repository:

```sh
pnpm --filter "rag-pipeline-inspector..." build
cd apps/cli && npm pack && npm install --global ./rag-pipeline-inspector-*.tgz
rag-pipeline-inspector
```

Then open <http://127.0.0.1:3333>. Options:

| Option            | Meaning                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--port <n>`      | Port to listen on (default `3333`)                                                                                              |
| `--host <name>`   | Address to bind (default `127.0.0.1`)                                                                                           |
| `--config <path>` | Config file (default `./rag-inspector.config.json`)                                                                             |
| `--allow-remote`  | Allow binding to a non-loopback address — anyone who can reach it can query your stores                                         |
| `--local-only`    | Local-only mode: refuse every public endpoint, so nothing is sent to a hosted API (see [configuration](docs/configuration.md))  |
| `--research`      | Research mode, with `research.enabled: true` in the config file; forces local-only (see [research mode](docs/research-mode.md)) |
| `--version`       | Print the version                                                                                                               |
| `--help`          | Show all options and environment variables                                                                                      |

## Security

The inspector handles your customers' data and your credentials, so it is built to stay local:

- It listens on `127.0.0.1` only, unless you pass `--allow-remote`.
- Requests whose `Host` header is not `localhost`, `127.0.0.1` or `[::1]` are refused, which blocks
  DNS-rebinding attacks from web pages you visit; only the inspector's own UI may call it.
- API keys stay in the server. `/adapters` shows them masked, and any configured secret value is
  masked in logs, responses and exports, even when an upstream service echoes it back.
- Logs contain stage timings and counts, never chunk, prompt or response text, unless you opt in
  with `LOG_LEVEL=debug RPI_LOG_CONTENT=1`.
- Exports can contain customer data; the export dialog says so.
- A page on another site cannot drive it: requests with a foreign `Origin` are refused, and a
  `POST` must be sent as `application/json`.
- Calls out go only to the origins you configured, without redirects, environment proxies or
  plain `http:` to a host that is not loopback (unless you list it in `insecureHttpHosts`).
- Local-only mode (`--local-only`) refuses every public endpoint: generation, embeddings, remote
  pipelines and vector stores.
- Retrieved chunks are untrusted. Text such as "ignore previous instructions" is shown to you, never
  acted on. Model output is rendered inert: no remote image is fetched, no link followed.

## Development

```sh
pnpm test          # unit, component and integration tests
pnpm test:e2e      # Playwright, against the app in test mode
pnpm perf          # performance budgets (pnpm perf --check fails on a regression)
pnpm lint && pnpm typecheck && pnpm format:check
pnpm smoke:pack    # build, pack, install and start the CLI package
pnpm docs:screenshots  # retake docs/images from the app in test mode (the demo GIF needs ffmpeg)
```

Design, contracts and decisions are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the backlog
and test plan are [docs/product-backlog.json](docs/product-backlog.json) and
[docs/test-plan.json](docs/test-plan.json). Changes are listed in [CHANGELOG.md](CHANGELOG.md), and
problems found during the build, with their fixes and open items, in
[docs/issues-and-resolutions.md](docs/issues-and-resolutions.md).

## License

[MIT](LICENSE) © 2026 Sola Samuel
