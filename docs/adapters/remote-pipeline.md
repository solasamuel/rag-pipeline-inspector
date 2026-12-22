# Remote pipeline adapter

> **Status:** planned for milestone M6 (EP-13). It is not in release 0.1.0. The design is in
> [ARCHITECTURE.md](../ARCHITECTURE.md), §18 and §12.8.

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

If you run with local-only mode on, add the tailnet name to `privateHosts`. The inspector does not
look a name up to decide whether it is private. See [configuration](../configuration.md).

## Embeddings

None on the inspector's side. The remote pipeline embeds the query with the model its index was
built with, so no embedding provider or key is needed, and the query is not sent to an embedding
API. The UI shows "Query embedded by the remote pipeline".

## Generation

A remote pipeline usually sits in front of private notes, so the adapter decides where the packed
chunks may go:

| `generation`          | What happens                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `"private"` (default) | The chunks are sent to the generation provider only if it is on a loopback or private address, such as a [local model server](../providers/openai-compatible.md). With Claude as the provider, nothing is sent and Panel 3 says why. |
| `"skip"`              | Retrieval and prompt only. Nothing is sent to any model.                                  |
| `"any"`               | The chunks are sent to whichever provider is configured, including Claude.               |

Panel 2 always shows the prompt the inspector builds from the packed chunks. It is the inspector's
prompt, not the one the remote assistant builds for its own model.

## What is accepted and what is rejected

There is no threshold and no Top K. The remote packer decides:

- **Packed** chunks are the accepted ones. They are what the pipeline would put in the context.
- **Dropped** chunks are the rejected ones, each with a reason: over the budget, a duplicate,
  filtered, or another reason the API gives.

The query bar shows **Budget (tokens)** instead of Top K and Threshold. Leave it empty to use the
remote default (600 for JALINGO).

Moving the budget slider in Panel 1 re-packs the candidates already returned, without calling the
API, and marks the result as a preview. Re-run to have the remote side pack at that budget. A larger
budget cannot bring in chunks the pipeline never returned: the candidate lists are fixed at 20
keyword and 20 vector.

If the inspector's packer does not reproduce the remote packer's result for a run, the preview is
labelled "approximate" and the run carries a warning. The packed set shown for the executed budget
is always the remote side's own.

Token counts in the slider and the packing meter are the remote side's. The context gauge in
Panel 2 counts the whole prompt with the generation model's own counter, so the two figures can
differ; each is labelled with its source.

## Scores

Each chunk shows where it came from:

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

A chunk in only one list is marked "Keyword only" or "Vector only". Those are often the interesting
ones: an exact term the vector search missed, or a paraphrase the keyword search missed.

## Comparing

- **Two budgets:** in Compare, choose this adapter on both sides with different budgets. The view
  lists the chunks packed on one side only and the tokens used on each.
- **Against a file directory adapter over the same notes:** chunk boundaries differ, so chunks are
  paired by id, then identical text, then overlapping text from the same file ("overlaps"). The two
  sides score on different scales; the view shows ranks.
- **Two models on the same retrieval:** choose the same adapter and budget on both sides and a
  different generation provider on each. The view says whether the two prompts were identical.

If the index changed between the two runs, the view says so.

## Exports

Exports are version `"2"`. A run from this adapter contains the text, paths, tags and content
hashes of every candidate, packed or not. It does not contain the URL or the token. An inspector
older than this adapter will refuse the file and name the version.

## Joining with other logs

Set `traceHeader` to have the inspector send each run's id with the search call. If the generation
provider sets the same header, the remote pipeline's log, a proxy in front of the model and the
inspector's export can all be joined on that id.

## Common errors

The wording below is planned and will be checked against the code when the adapter is built.

- Tailscale not connected, or the remote machine is off → `Cannot reach the inspection API at
  ‹host›` with the hint to check `tailscale status`.
- Token variable not set → `‹VAR› is not set`. Set it in the shell that starts the inspector.
- Wrong or rotated token → `The inspection API rejected the token in ‹VAR›`.
- Certificate does not match the name → `TLS verification failed for ‹host›`. Issue a certificate
  for the tailnet name; the inspector will not connect without one.
- `The inspection API redirected; redirects are refused` → set `url` to the final address.
- `Response exceeded ‹n› bytes` → raise `maxResponseBytes`, up to 8 MiB.
- `Unexpected response from the inspection API: ‹paths›` → the API is newer or older than the
  profile. Check `apiVersion` and the inspector's version.

See also [troubleshooting](../troubleshooting.md).
