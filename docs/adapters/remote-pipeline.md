# Remote pipeline adapter

**Status:** new in milestone M6; not in release 0.1.0. Connecting, searching, the payload, the
content egress rule, the error messages below, and the budget, stage and compare views in the UI
work now. A local generation provider comes next (EP-15); the sections that depend on it say so. The design is in
[ARCHITECTURE.md](../ARCHITECTURE.md), §18 and §12.8.

Attaches to a retrieval pipeline that runs somewhere else and exposes a read-only inspection API.
The remote side embeds the query, ranks, fuses and packs; the inspector shows what each stage did.
The inspector only reads; it never writes to the remote index, and it does not embed the query.

The first supported API is JALINGO's (`profile: "jalingo-v1"`): keyword top 20 (SQLite FTS5 BM25) and
vector top 20, combined by reciprocal rank fusion, boosted for linked notes, then packed to a token
budget. What that API must return is listed in
[jalingo-inspection-api-requirements.md](../jalingo-inspection-api-requirements.md).

```json
{
  "adapters": [
    {
      "id": "jalingo",
      "kind": "remote-pipeline",
      "options": {
        "url": "https://envy.example-tailnet.ts.net",
        "profile": "jalingo-v1",
        "tokenEnv": "JALINGO_INSPECT_TOKEN"
      }
    }
  ]
}
```

```sh
export JALINGO_INSPECT_TOKEN='…'   # the inspection API's own token
rag-pipeline-inspector
```

| Option             | Default               | Meaning                                                                                  |
| ------------------ | --------------------- | ---------------------------------------------------------------------------------------- |
| `url`              | required              | Base URL of the inspection API. Must be `https:` unless the host is `localhost` / `127.0.0.1` or listed in `insecureHttpHosts`. |
| `profile`          | required              | Which API this is. `jalingo-v1`.                                                         |
| `tokenEnv`         | required              | **Name** of the environment variable holding the bearer token. The token cannot go in the config file. |
| `apiVersion`       | the profile's (`"1"`) | API major version to require. Connecting fails if the remote side reports another.       |
| `timeoutMs`        | `timeouts.searchMs`   | Timeout per request. Cannot be longer than `timeouts.searchMs`.                          |
| `maxResponseBytes` | `2097152` (2 MiB)     | Largest response accepted, 64 KiB to 8 MiB.                                              |
| `generation`       | `"private"`           | Where the packed chunks may be sent. See [Generation](#generation).                      |
| `traceHeader`      | none                  | Header name that carries the run's id on the search call, e.g. `x-jalingo-trace-id`.     |

Do not set `embeddingProvider` on this adapter; it is rejected at startup.

## The token

Put the token in the environment, not in `rag-inspector.config.json`. A `token`, `key` or
`Authorization` header in `options` stops the server at startup, so a token cannot be committed by
accident. The token must be at least 16 characters.

`GET /adapters` shows the variable's name and whether it is set, never the value. The value is
masked in logs, responses and exports, even if the remote API echoes it in an error.

Use the inspection API's own token, not the one the assistant's tools use.

## Reaching it over Tailscale

The inspector's server makes the calls, so the machine running the inspector must be on the tailnet.
Serve the API over HTTPS at the machine's tailnet name, with a certificate for that name:

```sh
tailscale cert envy.example-tailnet.ts.net        # on the machine that serves the API
# or let Tailscale terminate TLS in front of a local port:
tailscale serve --bg --https=443 http://127.0.0.1:8787
```

The inspector checks the certificate and has no setting to skip that check. For a private
certificate authority, start the inspector with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`.

The inspector calls only the `url` you configured. It does not follow redirects, and it stops
reading a response at `maxResponseBytes`.

Add the tailnet name to `privateHosts` so the inspector treats it as private; it does not look a
name up to decide. Local-only mode (planned, EP-15) will rely on this. See
[configuration](../configuration.md).

## Embeddings

None on the inspector's side. The remote pipeline embeds the query with the model its index was
built with, so no embedding provider or key is needed, and the query is not sent to an embedding
API. The adapter reports `queryEmbedding: "remote"` in its capabilities, and the query bar says "Query
embedded by the remote pipeline".

## Generation

A remote pipeline usually sits in front of private notes, so the adapter decides where the packed
chunks may go:

| `generation`          | What happens                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `"private"` (default) | The chunks are sent to the generation provider only if it is on a loopback or private address, such as a [local model server](../providers/openai-compatible.md) (EP-15). With Claude as the provider, nothing is sent: the run stops after the prompt and the response records why (`skipped: provider_not_private`). |
| `"skip"`              | Retrieval and prompt only. Nothing is sent to any model (`skipped: adapter_retrieval_only`). |
| `"any"`               | The chunks are sent to whichever provider is configured, including Claude.               |

Panel 2 always shows the prompt the inspector builds from the packed chunks. It is the inspector's
prompt, not the one the remote assistant builds for its own model. Its chunks are in the order the
pipeline packed them, unless the run names another ordering.

## What is accepted and what is rejected

There is no threshold and no Top K. The remote packer decides:

- **Packed** chunks are the accepted ones. They are what the pipeline would put in the context.
- **Dropped** chunks are the rejected ones, each with a reason: over the budget, a duplicate,
  filtered, or another reason the API gives.

Send `budgetTokens` with a query to choose the budget; leave it out to use the remote default (600
for JALINGO). The budget the pipeline used is recorded in the run's request. A budget outside the
range the pipeline declares is refused before anything is sent.

When you pick this adapter, the inspector connects to it and the query bar shows **Budget
(tokens)** instead of Top K and Threshold; leave it empty for the remote default. Runs from the
query bar inject the chunks in the order the pipeline packed them unless you pick another order.

Panel 1 shows a budget slider (steps of 50 tokens; 200 with Shift or Page Up/Down) and a packing
meter: one segment per packed chunk against the budget, and the next chunk in line with how many
more tokens it needs. Moving the slider re-packs the candidates already returned, without calling
the API, and the drift banner says the preview is not what the remote pipeline packed. Re-run to
have the remote side pack at that budget. A larger budget cannot bring in chunks the pipeline never
returned: the candidate lists are fixed at 20 keyword and 20 vector, and Panel 1 says so when every
candidate is packed.

The chunks left out are under **Dropped by the packer**, grouped by reason in fused rank order,
with their token counts; the first one over the budget is marked "next in line" with its shortfall.
The histogram shows the relative fused scores with each bar marked packed, mixed or dropped; it has
no threshold marker, because a budget decides.

![Panel 1 on a remote pipeline at a 600-token budget: under Dropped by the packer, Over budget, chunk #3 notes/calibration.md, badged Keyword #2 · Vector #4, needs 443 tokens and is marked next in line, needing 173 more tokens](../images/remote-budget.png)

If the inspector's packer does not reproduce the remote packer's result for a run, the preview is
labelled "approximate" and the run carries a warning. The packed set shown for the executed budget
is always the remote side's own.

Token counts in the slider and the packing meter are the remote side's. The context gauge in
Panel 2 counts the whole prompt with the generation model's own counter, so the two figures can
differ; each is labelled with its source. Panel 1 advises, without blocking, when the budget plus
the maximum output tokens is more than the model's context window.

When a run was skipped by the content egress rule, Panel 3 says why and how to change it, and
"Count exactly" is disabled: counting would send the chunks to Claude.

## Scores

Every chunk of a run carries where it came from (`provenance` in the payload). Panel 1 shows it on
each chunk, in a **Provenance** table under the card:

| Stage   | Raw value shown                 | Notes                                                                                        |
| ------- | ------------------------------- | -------------------------------------------------------------------------------------------- |
| Keyword | rank, BM25                      | SQLite's BM25 is negative, and **lower is better**. It is shown as returned, never rescaled. |
| Vector  | rank, cosine similarity         | −1 to 1, higher is better.                                                                   |
| Fusion  | RRF, link boost, final          | `final = RRF + link boost`. With k = 60, RRF values are small: 0.0125 to 0.0328.             |
| Pack    | tokens, position, running total | Token counts are the remote side's, not the inspector's estimate.                            |

The 0–1 bar is the **relative fused score**: the final fused score rescaled so that the best
candidate of this run is 1 and the last is 0. It is a rank-fusion score, not a similarity. Use it to
see the order and the gaps within one run. Do not compare it across queries or with another
adapter's scores; compare ranks instead. The raw values are always shown next to it.

Each chunk is badged with the lists that found it ("Keyword #3 · Vector #11"), or marked "Keyword
only" or "Vector only". Those are often the interesting ones: an exact term the vector search
missed, or a paraphrase the keyword search missed.

![The Provenance table of a dropped chunk, facilities/site.md, marked Keyword only: keyword rank 1 with BM25 −9.400, lower is better; not in the vector top 20; RRF 0.0164 with no link boost; 60 tokens, dropped because it did not fit the budget](../images/remote-provenance.png)

The **Stage table** under the chunks lists every candidate against keyword rank, BM25, vector rank,
cosine, RRF, boost, final, fused rank, tokens and decision, with a summary line of counts. Sort it
by any column; a chunk absent from a list sorts last either way. When Panel 1 is too narrow for
eleven columns, each chunk is shown as a block of labelled values instead.

![The stage table sorted by keyword rank, shown as blocks of labelled values: the wind-limit chunk is keyword #1 but absent from the vector list, fused rank 7, and dropped over budget; the dome-operations chunk below it is keyword #2 and vector #1](../images/remote-stage-table.png)

## Comparing

- **Two budgets:** in Compare, choose this adapter on both sides with different budgets. The view
  lists the chunks packed on one side only and the tokens used on each.
- **Against a file directory adapter over the same notes:** chunk boundaries differ, so chunks are
  paired by id, then identical text, then overlapping text from the same file ("overlaps"). The two
  sides score on different scales, so the view shows each side's rank and no scores, with a note
  naming each side's scale.
- **Two models on the same retrieval** (with the generation providers, EP-15): choose the same
  adapter and budget on both sides and a different generation provider on each. The view says
  whether the two prompts were identical.

If the index changed between the two runs, the view says so.

## Exports

Exports are version `"2"`. A run from this adapter contains the text, paths, tags and content
hashes of every candidate, packed or not. It does not contain the URL or the token. An inspector
older than this adapter will refuse the file and name the version.

## Joining with other logs

Set `traceHeader` to have the inspector send each run's id with the search call; the health check
never carries it. Once generation providers can set the same header (EP-15), the remote pipeline's
log, a proxy in front of the model and the inspector's export can all be joined on that id.

## Common errors

Each message is quoted as the inspector shows it; ‹angle-quoted› parts vary. Connection errors
appear when the adapter connects (`ADAPTER_CONNECT_FAILED`) or when a run searches
(`RETRIEVAL_FAILED`); the hint is shown underneath. A search is never retried automatically.

> ‹VAR› is not set

> Set ‹VAR› in the environment that starts the inspector

The variable `tokenEnv` names is empty in the shell that started the inspector. The same hint
follows "‹VAR› must be at least ‹n› characters": the token is shorter than 16 characters, which is
refused because it could not be masked in logs.

> Cannot reach ‹host›

> Is Tailscale connected on this machine? (`tailscale status`)

The machine running the inspector is not on the tailnet, or the remote machine is off.

> TLS verification failed for ‹host› (‹code›)

> Serve the API with a certificate for this name (`tailscale cert`)

The certificate does not match the name in `url`. There is no setting to skip the check; for a
private authority, set `NODE_EXTRA_CA_CERTS`.

> The inspection API rejected the token in ‹VAR›

The API answered 401 or 403: the token is wrong or was rotated. Update the variable and restart.

> No inspection API v‹n› at this URL; check `url` and `apiVersion`

The API answered 404. Check the path prefix in `url`.

> The inspection API reports version ‹version›; this adapter is pinned to major ‹n›

The remote API's major version differs from `apiVersion`. A newer minor version is accepted.

> ‹host› answered with a redirect (HTTP ‹status›); redirects are refused

> Redirects are refused; set `url` to the final address

> Response from ‹host› exceeded ‹n› bytes

> Raise maxResponseBytes (now ‹n›) if the pipeline returns more candidates

> The response does not match profile ‹profile› at ‹paths›

> The API may be newer than profile ‹profile›; check apiVersion and the inspection API version

At most three paths are named, never values. The same hint follows "is not JSON".

> The inspection API must be called with include_text and return chunks{} with text, path and tokens for every fused chunk

> No complete response from ‹host› within ‹n› ms

> Raise timeoutMs (now ‹n› ms, at most timeouts.searchMs) or check the remote pipeline's load

> The inspection API is rate limiting requests

Shown as `RATE_LIMITED`, with the `Retry-After` delay when the API sends one.

> budgetTokens must be between ‹min› and ‹max› for this pipeline; got ‹n›

Warnings on a run that still succeeded:

> The remote index changed since connect (‹old› → ‹new›); compare and history entries from before refer to the old index

> Budget preview is approximate: ‹detail›

The inspector's packer does not reproduce the remote packer for this run; the packed set shown is
still the remote side's own.

See also [troubleshooting](../troubleshooting.md).

## Live check before a release

Run against a research instance serving the seeded vault (never a personal one) over the tailnet:

1. Configure the adapter, start the inspector, and connect: the API and index versions are shown.
2. Run three queries at the default budget and one at 1200. Compare the packed ids and
   `tokens_used` with the indexer's own log for the same queries; `pipeline.repack` is `exact`.
3. Disconnect Tailscale and run again: the run fails with the `tailscale status` hint. Reconnect.
4. Rotate the token and run again: it fails with the token hint until the variable is updated.
5. Search the inspector's logs at info level and an export for the token and the host name: neither
   is there.
