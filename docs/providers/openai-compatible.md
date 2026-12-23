# OpenAI-compatible generation provider

> **Status:** built for milestone M6 (EP-15); it is not in release 0.1.0. Provider ids, the
> `openai-chat` settings and key below, streaming, usage, timings, stop reasons, token counts from
> the server, attribution pass 2, local-only mode and comparing two models all work. The design is
> in [ARCHITECTURE.md](../ARCHITECTURE.md), §19 and §12.8.

The inspector can generate and attribute with any OpenAI-compatible Chat Completions endpoint, not
only the Claude Messages API. The first target is a local `llama.cpp` `llama-server`, but any server
that serves `/v1/chat/completions` works.

## Configuring a provider

A generation provider is chosen by a `kind:model` id, like an embedding provider:

| Provider id                | Provider                                                  |
| -------------------------- | --------------------------------------------------------- |
| `claude:claude-sonnet-5-5` | Claude Messages API (the default)                         |
| `claude-sonnet-5-5`        | The same. An id with no `kind:` is a Claude model, as in release 0.1.0. |
| `openai-chat:qwen3.5-4b`   | OpenAI-compatible Chat Completions                        |

```json
{
  "model": "openai-chat:qwen3.5-4b",
  "localOnly": true,
  "generationProviders": {
    "openai-chat": {
      "baseURL": "http://127.0.0.1:7070/v1",
      "timeoutMs": 600000,
      "traceHeader": "x-jalingo-trace-id",
      "extraHeaders": { "x-llmtap-agent": "rag-inspector" }
    }
  }
}
```

| Option          | Default           | Meaning                                                                                |
| --------------- | ----------------- | -------------------------------------------------------------------------------------- |
| `baseURL`       | required          | The endpoint, including `/v1`. Must be `https:` unless the host is loopback or listed in `insecureHttpHosts`. |
| `timeoutMs`     | `600000` (10 min) | Deadline for one answer. A CPU-only model at a few tokens per second needs it.          |
| `contextWindow` | from the server   | Context size in tokens, used when the server does not report one.                      |
| `traceHeader`   | none              | Header name that carries the run's id, so a capture proxy's records join with the run. |
| `extraHeaders`  | none              | Fixed headers. Names must start with `x-`. Values are settings, never content.         |

Most local servers need no key. If yours does, set `RPI_OPENAI_CHAT_API_KEY` in the environment. It
cannot go in the config file, must be at least 16 characters, and is masked in logs, responses and
exports.

The inspector calls only the `baseURL` you configured and does not follow redirects.

## What "the prompt sent" means here

The two message strings the inspector sends are byte-identical to the system prompt and user
message shown in Panel 2. The inspector does **not** see the final token string: a server that
applies its own chat template turns the messages into tokens on its side. Panel 2 says so for this
provider.

![A run on a local model in local-only mode: the header says nothing is sent to a public endpoint, a warning says the prompt plus maxTokens exceeds the 100-token context window, Panel 2 notes that the server applies its own chat template and counts 76 tokens by the server's tokeniser, and Panel 3 offers Attribution pass 2 on the next run](../images/local-model.png)

## Token counts and context headroom

When the server offers them, the inspector uses the server's own tokeniser and context size instead
of the estimate of about 4 characters per token:

- `POST /tokenize` gives the token count of the prompt text.
- `GET /props` gives the context window (`default_generation_settings.n_ctx`, for example 8192).

The count is labelled with its source. It does not include the few tokens the server's chat
template adds, and the label says so. If either endpoint is missing, the inspector falls back to the
estimate and to `contextWindow`, and labels the figure "≈ server tokeniser unavailable".

| Situation                                     | What the inspector does                                      |
| --------------------------------------------- | ------------------------------------------------------------ |
| Prompt above 80% of the window                | Warns on the gauge.                                          |
| Prompt plus `maxTokens` above the window      | Warns that the answer may be cut short.                      |
| Prompt above the window                       | Does not send it. Chunks and prompt are still shown. Lower the threshold or Top K, or the budget for a [remote pipeline](../adapters/remote-pipeline.md), and re-run. |

With a remote pipeline, the budget slider uses the remote side's token counts and the gauge uses
this provider's. They are different tokenisers unless both sides run the same model, so each figure
names its source and they are never added together.

## Attribution on a small model

Pass 1 (matching direct quotes) always runs and does not depend on the provider. Pass 2 uses the
server's JSON-schema output (`response_format: {"type":"json_schema", …}`) in place of Claude's tool
use. On a small local model pass 2 is slower and less reliable, so it is **off by default** for
non-Claude providers. Turn it on with the toggle in Panel 3 or `attribution.llmPass: "always"`. When
it runs on a local model, the response carries a warning that attribution may be unreliable.

Pass 2 runs on the same provider as generation unless `attributionModel` names another one.

## Streaming, timings and stop reasons

Answers stream into Panel 3 as they arrive. Token usage is read from the final chunk when the
server sends it. `llama-server` may also send a `timings` object with tokens per second; the
inspector shows it, labelled as reported by the server, when it is present. Some builds leave it
out. A `finish_reason` of `"length"` is shown as a truncation warning.

## Local-only mode

Set `localOnly: true` (or `--local-only`, or `RPI_LOCAL_ONLY=1`) to make the inspector refuse every
public endpoint: generation, embeddings, remote pipelines and vector stores. Claude, Voyage and
hosted OpenAI cannot be used in this mode. Loopback and private addresses can; a host name counts as
private only if you list it in `privateHosts`. See [configuration](../configuration.md).

## Comparing two models

In Compare, choose the same adapter and settings on both sides and a different provider on each.
Each side is a normal run. If both prompts are identical, the view says that only the generator
differs; if they are not, it says so.

![Compare with the same adapter and settings on both sides, Claude on the left and openai-chat:test-model on the right; the view says the prompt is the same on both sides and only the generator differs](../images/compare-providers.png)

## Troubleshooting

The wording below is planned and will be checked against the code when the provider is built.

| Symptom                                                          | Likely cause                                                |
| ---------------------------------------------------------------- | ----------------------------------------------------------- |
| `GENERATION_FAILED`, "Is llama-server running on 127.0.0.1:7070?" | Server not started, or wrong port.                          |
| Start-up stops naming `localOnly` and an endpoint                | A configured endpoint is public while local-only mode is on. |
| `LOCAL_ONLY_VIOLATION` on a run                                  | The run asked for a public provider while local-only is on. |
| Token gauge says "≈ server tokeniser unavailable"                | `/tokenize` or `/props` is not available on this build.     |
| Prompt refused before sending                                    | The counted tokens exceed the context window; reduce chunks. |
