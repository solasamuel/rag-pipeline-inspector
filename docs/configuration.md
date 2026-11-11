# Configuration

Settings come from four places. Later ones in this list override earlier ones:

1. Defaults
2. `rag-inspector.config.json` in the directory you start from, or the file named by `--config` /
   `RPI_CONFIG`
3. Environment variables
4. Command-line flags (`--port`, `--host`, `--config`, `--allow-remote`)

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
| `model`            | `claude-sonnet-5-5`                              | Claude model that answers queries.                                         |
| `attributionModel` | `claude-haiku-5-5`                               | Claude model for the attribution pass.                                     |
| `maxTokens`        | `1024`                                           | Maximum response length.                                                   |
| `embeddings`       | `voyage:voyage-3.5`                              | Default query embedding provider (see below).                              |
| `adapters`         | the bundled sample                               | Your vector stores. Guides: [in-memory](adapters/in-memory.md), [Chroma](adapters/chroma.md), [Supabase](adapters/supabase.md), [file directory](adapters/file-directory.md). |
| `cacheDir`         | `.rag-inspector`                                 | Where the file directory adapter caches embeddings.                        |
| `timeouts`         | `{ searchMs: 15000, generationMs: 120000, attributionMs: 60000 }` | Per-stage timeouts in milliseconds.                       |
| `corsOrigins`      | `["http://localhost:5173", "http://127.0.0.1:5173"]` | Browser origins allowed to call the API (the development UI).          |
| `logLevel`         | `info`                                           | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.            |
| `logContent`       | `false`                                          | Log query, chunk, prompt and response text. Only applies at `debug`.       |
| `testMode`         | `false`                                          | Offline mode: fake embeddings and a deterministic stand-in for Claude.     |

Keep API keys out of the config file if it is committed; use environment variables. Adapter
credentials (a Supabase key, Chroma auth headers) do belong in `options`, and are masked wherever
the inspector shows or logs them.

Every adapter entry has an `id` (shown in the UI), a `kind`, kind-specific `options`, and an
optional `embeddingProvider` that overrides `embeddings` for that store.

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
| `RPI_CONFIG`                 | Config file path              |
| `RPI_PORT`                   | `port`                        |
| `RPI_HOST`                   | `host`                        |
| `RPI_ALLOWED_HOSTS`          | `allowedHosts`, comma-separated |
| `RPI_CORS_ORIGINS`           | `corsOrigins`, comma-separated |
| `RPI_MODEL`                  | `model`                       |
| `RPI_ATTRIBUTION_MODEL`      | `attributionModel`            |
| `RPI_MAX_TOKENS`             | `maxTokens`                   |
| `RPI_EMBEDDINGS`             | `embeddings`                  |
| `RPI_CACHE_DIR`              | `cacheDir`                    |
| `RPI_SEARCH_TIMEOUT_MS`      | `timeouts.searchMs`           |
| `RPI_GENERATION_TIMEOUT_MS`  | `timeouts.generationMs`       |
| `RPI_ATTRIBUTION_TIMEOUT_MS` | `timeouts.attributionMs`      |
| `LOG_LEVEL`                  | `logLevel`                    |
| `RPI_LOG_CONTENT`            | `logContent` (`1` or `true`)  |
| `RPI_TEST_MODE`              | `testMode` (`1` or `true`)    |

## Logs

The server writes one JSON object per line to stdout:

- `request`: method, path, status and duration of each HTTP request.
- `stage_start` / `stage_end`: each pipeline stage (`retrieval`, `prompt`, `generation`,
  `attribution`) with its duration, and counts such as chunks retrieved and accepted, model and
  token counts, or an error code.
- `stage_content`: the query, chunks, prompt and response. Written only with `LOG_LEVEL=debug` and
  `RPI_LOG_CONTENT=1`, because it is your customers' data.

Configured secret values never appear in logs, even inside an upstream error message.
