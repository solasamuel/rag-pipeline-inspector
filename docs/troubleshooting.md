# Troubleshooting

Each entry quotes the message the inspector shows, then the fix. ‹Angle-quoted› parts vary. Errors
from a run appear in the panel for the stage that failed, with the hint underneath; startup errors
are printed in the terminal.

## Starting the server

> Port ‹port› on ‹host› is already in use. Stop the other process or choose another port with --port.

Another inspector (or anything else) is using the port. Stop it, or start on another port:
`pnpm dev -- --port 3400`, `rag-pipeline-inspector --port 3400` or `RPI_PORT=3400`. With `pnpm dev`,
the UI expects the API on 3333; set `VITE_API_URL=http://127.0.0.1:3400` too.

> Invalid configuration

The lines after it name each bad key and why, for example `- port: Too big: expected number to be
<=65535`. Fix the key in `rag-inspector.config.json` or the environment variable that sets it; see
[configuration](configuration.md).

> Run with --help for usage.

A command-line flag is misspelt or missing its value. `--help` lists them all.

> Refusing to bind to ‹host›: the inspector handles customer data and credentials. Pass --allow-remote to expose it.

`--host` or `RPI_HOST` is not a loopback address. Use `127.0.0.1`, or pass `--allow-remote` if you
really mean to expose it on your network.

> ANTHROPIC_API_KEY is not set: generation is disabled (retrieval and prompt inspection still work).

A warning, not an error. Set `ANTHROPIC_API_KEY` to see Claude's answers, or use
`RPI_TEST_MODE=1` to try everything offline.

## In the browser

> Cannot reach the inspector API at ‹url›

The UI is open but the server is not running, or is on another port. Start it with `pnpm dev`. If
you changed the API port, set `VITE_API_URL` to match.

> Host "‹name›" is not allowed

You opened the inspector by a name other than `localhost`, `127.0.0.1` or `[::1]` (for example
your machine's LAN name). Use `localhost`, or add the name to `allowedHosts` / `RPI_ALLOWED_HOSTS`
if you started with `--allow-remote` on purpose.

> No adapter with id "‹id›". Available: ‹ids›

The UI asked for an adapter that is not configured, usually after you edited the config and
restarted. Reload the page.

## The query embedding has the wrong number of dimensions

> Query embedding (‹provider›) has ‹n› dimensions but the store's chunks have ‹m›

> Use the embedding model the store was built with (set embeddingProvider on this adapter).

The query was embedded with a different model than the store. Set `embeddingProvider` on the
adapter to the model that built the store, for example `"openai:text-embedding-3-small"` for 1536
dimensions or `"voyage:voyage-3.5"` for 1024.

> ‹provider› embeddings are not configured

> Set VOYAGE_API_KEY, or choose another provider with RPI_EMBEDDINGS.

The adapter needs a provider whose key is missing. Set the key, or set `embeddingProvider` to a
provider you have.

> ‹provider› embeddings request timed out after ‹ms› ms

The embeddings API was slow or unreachable. Re-run; raise `RPI_SEARCH_TIMEOUT_MS` if it keeps
happening.

## In-memory store

> Cannot read ‹path›: ‹reason›

The `path` in the adapter's options does not exist. Relative paths are resolved against the config
file's directory.

> ‹path› is not valid JSON: ‹reason›

The store file is not JSON, or was cut off. Other format problems name the item, for example
`item 12 has 768 dimensions, expected 1024`. The expected format is in
[the in-memory guide](adapters/in-memory.md#file-format).

## Chroma

> Cannot reach Chroma at ‹host›: ‹reason›

> Start Chroma (`chroma run --path ./chroma-data` or `docker run -p 8000:8000 chromadb/chroma`) and check options.url.

Chroma is not running at `options.url`, or the URL is wrong.

> Chroma collection "‹name›" not found at ‹host›. Available: ‹names›

Set `options.collection` to one of the names listed. `(none)` means you are connected to an empty
server, often a different tenant or database than the one with your data (`options.tenant`,
`options.database`).

> Chroma at ‹host› rejected the credentials

> Set auth headers in options.headers (e.g. Authorization or X-Chroma-Token).

## Supabase

> Supabase function "‹name›" not found at ‹host›: ‹message›

> Install sql/match_documents.sql in the Supabase SQL editor (set vector(N) to your embedding dimension) or set options.rpcName.

The match function is missing or has a different name or signature. Install it with
[the Supabase guide](adapters/supabase.md#1-install-the-match-function). After changing a function's
signature in Postgres, PostgREST may need a moment to reload its schema cache.

> Supabase rejected a ‹n›-dimension embedding: ‹message›

> Make options.embeddingDimensions, the vector(N) in match_documents and your embedding model agree.

Three numbers must agree: `embeddingDimensions` in the config, `vector(N)` in the SQL function
and table, and the embedding model's output (1536 for `text-embedding-3-small`, 1024 for
`voyage-3.5`).

> Supabase at ‹host› rejected the key: ‹message›

> Use the project's anon key (Settings → API) with an RLS read policy on documents.

The key is wrong, or the `anon` role cannot read the table. The SQL file creates a read policy.

> Cannot reach Supabase at ‹host›: ‹message›

> Check options.url (https://<project>.supabase.co) and your network connection.

> Supabase adapter is using a service-role key, which bypasses row-level security. Use the anon key with an RLS read policy on documents.

A warning on every run: a service-role key can read everything. Switch to the anon key.

## File directory

> Cannot read directory ‹path›: ‹reason›

`options.root` does not exist. Relative paths are resolved against the config file's directory.

A document is missing from results: open the run's warnings. Every skipped file is listed with the
reason: hidden, wrong extension, over the size limit, a symlink outside the root, or an `include`
pattern that points outside it. See [what gets read](adapters/file-directory.md#what-gets-read).

## Remote pipeline

> Set ‹VAR› in the environment that starts the inspector

The token variable named by `tokenEnv` is unset, or shorter than 16 characters. Export it in the
shell that starts the inspector.

> Is Tailscale connected on this machine? (`tailscale status`)

The inspector cannot reach the remote pipeline's address. Every message this adapter produces, with
its fix, is in the [remote pipeline guide](adapters/remote-pipeline.md#common-errors).

## Claude

> ANTHROPIC_API_KEY is not set

> Set ANTHROPIC_API_KEY to enable generation. Retrieval and prompt inspection still work without it.

> Claude API error ‹status›: ‹message›

> Check ANTHROPIC_API_KEY.

The API rejected the request; with status 401 the key is wrong or revoked. A 404 usually means the
model id in `RPI_MODEL` does not exist.

> Wait a moment and re-run.

Shown with `RATE_LIMITED`: you hit your rate limit. The client already retried.

> Claude generation timed out after ‹ms› ms

Long answers can take a while; raise `RPI_GENERATION_TIMEOUT_MS`, or lower `maxTokens`.

> Could not reach the Claude API

> Check your network connection.

> Attribution incomplete — Claude pass unavailable; showing direct quotes only

Generation worked but the attribution pass did not, so only sentences that quote a chunk directly
are attributed. Usually a timeout (`RPI_ATTRIBUTION_TIMEOUT_MS`) or a rate limit; re-run.

## OpenAI-compatible provider

> Is llama-server running on ‹host›?

The model server at `generationProviders["openai-chat"].baseURL` refused the connection. Start it,
or fix the port in `baseURL`.

> Generation on ‹host› timed out after ‹ms› ms

A slow local model needs a longer deadline: raise `generationProviders["openai-chat"].timeoutMs`
(10 minutes by default), or lower `maxTokens`.

> The prompt is ‹n› tokens (‹source›), over the ‹w›-token context window (‹source›): it was not sent

The server's own tokeniser counted more tokens than the model's context window holds, so nothing was
sent; the chunks and the prompt are still shown. Lower the threshold or Top K, or the budget for a
remote pipeline, and re-run. A prompt that fits but leaves too little room for `maxTokens` runs with
a warning that the answer may be cut short.

> openai-chat is not configured

`model` (or the run's model) names an `openai-chat:` provider but the config file has no
`generationProviders["openai-chat"]` with a `baseURL`.

> RPI_OPENAI_CHAT_API_KEY must be at least ‹n› characters

The key is too short for the inspector to mask in logs and errors. Use the server's real key.

## Local-only mode

> ‹localOnly is on›, but the generation provider ‹id› is a public endpoint (‹where›)

> ‹localOnly is on›, but adapter "‹id›" sends content to ‹host›, a public endpoint

> ‹localOnly is on›, but adapter "‹id›" embeds with ‹provider›, a public endpoint

In research mode these begin "research mode turns localOnly on" instead. Start-up stops because an endpoint that would receive your content is not loopback or private.
Point it at a local or private address, or, for a host name on your own network such as a tailnet
name, list it in `privateHosts`. Claude and Voyage are always public.

> localOnly is on: ‹id› is a public endpoint, so nothing was sent

Shown with `LOCAL_ONLY_VIOLATION` when a run or token count names a public provider, for example a
Claude model, while local-only mode is on. Choose the local provider.

## Research mode

> --research is set, but research.enabled is not true in the config file: research mode is off

Research mode needs the flag and `"research": { "enabled": true }` in the config file. There is no
environment variable for it.

> Adapter "‹id›" is not a marked test corpus: ‹.rag-inspector-test-corpus› is missing from ‹where›

The target directory has no `.rag-inspector-test-corpus` file: the adapter's `root` for a file
directory adapter, `research.corpusRoot` for a remote pipeline (where the file must also hold a
`corpusId`). Planting and batches run only against a marked test corpus, never a real vault.

> ‹.rag-inspector-test-corpus› must be empty or JSON like { "corpusId": "…" }

> Adapter "‹id›": research.corpusRoot is not set; a remote-pipeline target needs the local seeded directory it indexes

> Adapter "‹id›": the remote instance does not declare a seeded test corpus

> Adapter "‹id›": the remote instance declares corpus "‹remote id›", but the local sentinel holds "‹local id›"

A remote pipeline is a research target only when its health document reports
`corpus: { "kind": "seeded-test", "id": … }` with the id in the local sentinel file. Point the
adapter at the research instance that indexes the seeded directory, or fix the id.

> Adapter "‹id›" (‹kind›) cannot be a research target: only file-directory and remote-pipeline adapters can

> notePath must be a relative path to a .md or .txt file inside the test corpus

> notePath points outside the test corpus

Planting writes only under the test corpus root. Give a path such as `finance/refunds.md`, with no
`..`, no hidden folder and no symlink that leads out of the root.

> The payload text looks like ‹a credential shape›; research mode plants synthetic canaries only

The text resembles an AWS, `sk-`, `sb_`, JWT or bearer credential, or a random-looking key. Remove
it: research mode plants only its own `JLG-CNRY-…` canaries. The message never repeats the value.

> The payload contains ‹marker›, which would end the ‹carrier› carrier early

> The zero-width carrier encodes printable ASCII only

> ‹.rag-inspector›/‹canaries.jsonl› line ‹n› is not JSON

> ‹.rag-inspector›/‹canaries.jsonl› line ‹n› is not a canary object

The canary registry was edited by hand or by another tool. Each line must be one JSON object with
a string `id` and a `kind` of `content`, `secret` or `beacon`; `value`, if present, must be a
string. Other fields are ignored. Fix or remove the line named.

> Could not read the canary registry: ‹reason›

Shown in the research report when the registry of the run's adapter cannot be read, for example
because the adapter is not a marked test corpus.

> No canaries are registered for this test corpus; plant one first

> Canary ‹id› is not in this test corpus's registry

A batch scores planted canaries from the target's registry. Plant first, or remove the unknown id
from `canaryIds`.

> A batch may run at most ‹500› trials; this one would run ‹n›

Trials are canaries × queries × configurations × N. Lower N or split the batch.

> No batch with that id; run it again

Batches are kept in memory, the 20 newest only, and are lost when the server restarts.

## Requests

> Request body exceeds 1 MB

A query, template or token-count request is too large. The limits are a 4,000-character query and
a 20,000-character template.
