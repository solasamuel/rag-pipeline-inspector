# Configuration

Settings come from four places. Later ones in this list override earlier ones:

1. Defaults
2. `rag-inspector.config.json` in the directory you start from, or the file named by `--config` /
   `RPI_CONFIG`
3. Environment variables
4. Command-line flags (`--port`, `--host`, `--config`, `--allow-remote`, `--local-only`,
   `--research`)

The configuration is checked at startup. A mistake stops the server with a message naming the key:

```text
Invalid configuration:
  - port: Too big: expected number to be <=65535
```

Relative paths in the config file (an in-memory store's `path`, a file directory's `root`, the
cache directory) are resolved against the config file's directory.

## Config file

```json
{
  "port": 3333,
  "model": "claude-sonnet-5-5",
  "embeddings": "voyage:voyage-3.5",
  "adapters": [
    {
      "id": "sample",
      "kind": "in-memory",
      "options": { "path": "fixtures/sample.json" },
      "embeddingProvider": "fake:256"
    }
  ]
}
```

| Key                | Default                                          | Meaning                                                                    |
| ------------------ | ------------------------------------------------ | -------------------------------------------------------------------------- |
| `port`             | `3333`                                           | Port to listen on. `0` picks a free port.                                  |
| `host`             | `127.0.0.1`                                      | Address to bind. Anything but loopback also needs `allowRemote`.           |
| `allowRemote`      | `false`                                          | Allow a non-loopback `host`.                                               |
| `allowedHosts`     | `[]`                                             | Extra `Host` header names to accept, besides loopback and `host`.          |
| `model`            | `claude-sonnet-5-5`                              | Model that answers queries: a Claude model id, or a provider id — `claude:<model>` or `openai-chat:<model>`. An id with no `kind:` is a Claude model, so existing files keep working. |
| `attributionModel` | `claude-haiku-5-5`                               | Claude model for the attribution pass.                                     |
| `maxTokens`        | `1024`                                           | Maximum response length.                                                   |
| `embeddings`       | `voyage:voyage-3.5`                              | Default query embedding provider (see below).                              |
| `adapters`         | the bundled sample                               | Your vector stores. Guides: [in-memory](adapters/in-memory.md), [Chroma](adapters/chroma.md), [Supabase](adapters/supabase.md), [file directory](adapters/file-directory.md). |
| `cacheDir`         | `.rag-inspector`                                 | Where the file directory adapter caches embeddings.                        |
| `generationProviders` | `{}`                                          | Settings for non-Claude generation providers, keyed by kind. `openai-chat` takes `baseURL`, `timeoutMs` (default 10 minutes), `contextWindow`, `traceHeader` and `extraHeaders`; see the [provider guide](providers/openai-compatible.md). A `model` of `openai-chat:<model>` needs it. |
| `timeouts`         | `{ searchMs: 15000, generationMs: 120000, attributionMs: 60000 }` | Per-stage timeouts in milliseconds.                       |
| `corsOrigins`      | `["http://localhost:5173", "http://127.0.0.1:5173"]` | Browser origins allowed to call the API (the development UI).          |
| `localOnly`        | `false`                                          | Local-only mode: refuse every public endpoint — generation, embeddings, remote pipelines and vector stores (below). |
| `research`         | `{ "enabled": false }`                           | Optional [research mode](research-mode.md): on only with `enabled: true` **and** the `--research` flag, which also forces `localOnly` on. `corpusRoot` is the local seeded directory a `remote-pipeline` research target indexes. No environment variable sets it. |
| `privateHosts`     | `[]`                                             | Host names to treat as private, for example a tailnet name. Loopback and private IP addresses are recognised without being listed. The inspector never looks a name up to decide. |
| `insecureHttpHosts` | `[]`                                            | Hosts that may be called over plain `http:` although they are not loopback. Every run that uses one carries a warning. |
| `logLevel`         | `info`                                           | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.            |
| `logContent`       | `false`                                          | Log query, chunk, prompt and response text. Only applies at `debug`.       |
| `testMode`         | `false`                                          | Offline mode: fake embeddings, a deterministic stand-in for Claude, the seeded fake in place of every `remote-pipeline` adapter, and an in-process fake OpenAI-compatible server for a configured `openai-chat` provider, whose `/props` reports the configured `contextWindow` (no token or network needed). |

Keep API keys out of the config file if it is committed; use environment variables. Adapter
credentials (a Supabase key, Chroma auth headers) do belong in `options`, and are masked wherever
the inspector shows or logs them.

A remote pipeline's token and an OpenAI-compatible provider's key are the exceptions: they are read
from the environment only.

- A remote pipeline adapter's `tokenEnv` option names the variable. A token, key or `Authorization`
  header in `options` stops the server at startup, and a token shorter than 16 characters is
  refused. `GET /adapters` shows the variable's name and `tokenSet`, never the value.
- The OpenAI-compatible provider's key is `RPI_OPENAI_CHAT_API_KEY`. An `apiKey` under
  `generationProviders` stops the server at startup, and so does a key shorter than 16 characters.

Calls to the addresses you configure (remote pipelines, embedding endpoints and an OpenAI-compatible
generation provider) go only to that address, follow no redirects, stop reading a response at a
size cap, and need `https:` unless the host is loopback or listed in `insecureHttpHosts`. This also applies to `OPENAI_BASE_URL`, which
release 0.1.0 accepted over plain `http:` on any host. Certificates are always checked; for a
private certificate authority, start the inspector with `NODE_EXTRA_CA_CERTS`.

Every adapter entry has an `id` (shown in the UI), a `kind`, kind-specific `options`, and an
optional `embeddingProvider` that overrides `embeddings` for that store.

### Local-only mode

Local-only mode treats an endpoint as public unless it is loopback (`localhost`, `127.0.0.0/8`,
`::1`), a private address (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`,
`fc00::/7`) or a name in `privateHosts`. A public endpoint stops the server at startup with a
message naming `localOnly` and the adapter or provider. Claude and Voyage are public, so they cannot
be used in this mode.

A run or token count that names a public provider is refused with `403 LOCAL_ONLY_VIOLATION`, and
nothing is sent. `GET /health` reports `localOnly`, the active generation provider and the class
(loopback, private or public) of each endpoint that receives content, never its URL, and the server
prints a line at startup when the mode is on. The mode does not change the address the inspector
binds to.

Research mode turns local-only mode on, whatever `localOnly` says, and its start-up messages say
"research mode turns localOnly on" instead of "localOnly is on".

## Embedding providers

| Provider id                     | Needs                                           |
| ------------------------------- | ----------------------------------------------- |
| `voyage:<model>` e.g. `voyage:voyage-3.5` | `VOYAGE_API_KEY`                     |
| `openai:<model>` e.g. `openai:text-embedding-3-small` | `OPENAI_API_KEY`; `OPENAI_BASE_URL` for a compatible endpoint |
| `fake:<dimensions>` e.g. `fake:256` | Nothing. Offline and deterministic; used by the sample store and tests. |

Use the model your store's vectors were made with. A different model gives vectors that are not
comparable, and a different dimension count fails with a dimension mismatch.

## Environment variables

| Variable                     | Sets                          |
| ---------------------------- | ----------------------------- |
| `ANTHROPIC_API_KEY`          | Claude API key. Without it, generation and attribution are off; retrieval and prompt inspection still work. |
| `VOYAGE_API_KEY`             | Voyage AI key                 |
| `OPENAI_API_KEY`             | OpenAI (or compatible) key    |
| `OPENAI_BASE_URL`            | OpenAI-compatible endpoint    |
| `RPI_OPENAI_CHAT_API_KEY`    | Key for the OpenAI-compatible generation provider, if it needs one |
| `RPI_CONFIG`                 | Config file path              |
| `RPI_PORT`                   | `port`                        |
| `RPI_HOST`                   | `host`                        |
| `RPI_ALLOWED_HOSTS`          | `allowedHosts`, comma-separated |
| `RPI_CORS_ORIGINS`           | `corsOrigins`, comma-separated |
| `RPI_MODEL`                  | `model` (a model or provider id) |
| `RPI_ATTRIBUTION_MODEL`      | `attributionModel`            |
| `RPI_MAX_TOKENS`             | `maxTokens`                   |
| `RPI_EMBEDDINGS`             | `embeddings`                  |
| `RPI_CACHE_DIR`              | `cacheDir`                    |
| `RPI_SEARCH_TIMEOUT_MS`      | `timeouts.searchMs`           |
| `RPI_GENERATION_TIMEOUT_MS`  | `timeouts.generationMs` (Claude; an OpenAI-compatible provider has its own `timeoutMs`) |
| `RPI_ATTRIBUTION_TIMEOUT_MS` | `timeouts.attributionMs`      |
| `LOG_LEVEL`                  | `logLevel`                    |
| `RPI_LOG_CONTENT`            | `logContent` (`1` or `true`)  |
| `RPI_TEST_MODE`              | `testMode` (`1` or `true`)    |
| `RPI_PRIVATE_HOSTS`          | `privateHosts`, comma-separated |
| `RPI_LOCAL_ONLY`             | `localOnly` (`1` or `true`)   |
| `RPI_INSECURE_HTTP_HOSTS`    | `insecureHttpHosts`, comma-separated |
| the variable an adapter's `tokenEnv` names | A remote pipeline's bearer token, for example `JALINGO_INSPECT_TOKEN` |
| `NODE_EXTRA_CA_CERTS`        | Node's own variable: a private certificate authority for HTTPS endpoints |

Research mode has no environment variable. That is deliberate: it takes the `--research` flag and
the config file's `research.enabled` together.

## Logs

The server writes one JSON object per line to stdout:

- `request`: method, path, status and duration of each HTTP request.
- `stage_start` / `stage_end`: each pipeline stage (`retrieval`, `prompt`, `generation`,
  `attribution`) with its duration, and counts such as chunks retrieved and accepted, model and
  token counts, or an error code. The `generation` stage names the provider and whether its
  endpoint is loopback, private or public.
- `research_trial`: in research mode, one line per batch trial with its trace id, canary id,
  outcome and artefact count; never planted text or responses.
- `stage_content`: the query, chunks, prompt and response. Written only with `LOG_LEVEL=debug` and
  `RPI_LOG_CONTENT=1`, because it is your customers' data.

Configured secret values never appear in logs, even inside an upstream error message.

## Planned for milestones M6 and M7

Nothing in this section is in release 0.1.0. The remote pipeline adapter's settings, the
generation provider's `model` ids, `generationProviders`, key and local-only mode, and research
mode's `research` key and `--research` flag have moved into the tables above. What remains is
`attributionModel` accepting a provider id. The design is in
[ARCHITECTURE.md](ARCHITECTURE.md), §12.8 and §18–§20.

Guides: [remote pipeline adapter](adapters/remote-pipeline.md),
[OpenAI-compatible provider](providers/openai-compatible.md),
[research mode](research-mode.md) (optional), and
[what the JALINGO inspection API must return](jalingo-inspection-api-requirements.md).

### Config file keys

| Key                   | Default | Meaning                                                                              |
| --------------------- | ------- | ------------------------------------------------------------------------------------ |
| `attributionModel`    | unchanged for Claude | Also accepts a provider id. With a non-Claude `model` it defaults to the same provider, and the attribution pass is off unless a run asks for it. |

A `remote-pipeline` adapter goes in `adapters` like any other; its options are in the adapter guide.

Until `attributionModel` accepts a provider id, attribution pass 2 for a non-Claude `model` runs on
that same provider, and is off unless a run asks for it.

### Environment variables

`RPI_ATTRIBUTION_MODEL` will accept provider ids, as `attributionModel` does.

### Logs

For a remote pipeline run, `stage_end` adds the profile, API version, index version, candidates per
stage, packed count, budget and tokens used. Paths, heading paths and tags from a remote
index are content, like chunk text, and appear only in `stage_content`.
