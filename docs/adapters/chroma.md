# Chroma adapter

Queries an existing Chroma collection over HTTP. The inspector only reads; it never writes to the
collection.

```json
{
  "adapters": [
    {
      "id": "docs-chroma",
      "kind": "chroma",
      "options": {
        "url": "http://localhost:8000",
        "collection": "docs"
      },
      "embeddingProvider": "openai:text-embedding-3-small"
    }
  ]
}
```

| Option       | Default      | Meaning                                                                                           |
| ------------ | ------------ | ------------------------------------------------------------------------------------------------- |
| `url`        | required     | Chroma server URL.                                                                                |
| `collection` | required     | Collection name.                                                                                  |
| `tenant`     | Chroma's     | Tenant, for Chroma Cloud or multi-tenant servers.                                                 |
| `database`   | Chroma's     | Database name.                                                                                    |
| `headers`    | none         | Extra HTTP headers, e.g. `{ "X-Chroma-Token": "…" }` or `{ "Authorization": "Bearer …" }`. Masked in the UI and logs. |
| `embedVia`   | `"provider"` | `"provider"` embeds the query with `embeddingProvider`. `"server"` sends the query text and lets the collection's own embedding function embed it. |

## Running Chroma locally

```sh
docker run -p 8000:8000 chromadb/chroma
# or
pip install chromadb && chroma run --path ./chroma-data
```

## Embeddings

With the default `embedVia: "provider"`, `embeddingProvider` must be the model the collection was
built with. If the collection was created with a Chroma embedding function and you don't have that
model as a provider, use `embedVia: "server"`.

## Scores

Chroma returns **distances**, not similarities, in the collection's space (`hnsw:space`, default
`l2`). The adapter reads the space from the collection and converts:

| Space    | Raw value shown       | Converted to a 0–1 score by                          |
| -------- | --------------------- | ---------------------------------------------------- |
| `cosine` | cosine distance       | `1 − distance`, clamped to 0–1                        |
| `ip`     | dot product (`1 − distance`) | `(dot + 1) / 2`, clamped; a warning if vectors are not unit length |
| `l2`     | squared L2 distance   | `1 − distance / 4`, clamped (unit vectors are at most 4 apart squared) |

The raw value is kept and shown next to the score. The same pair of texts gets different scores in
different spaces, so compare chunks within one store, and set the threshold per store.

## Common errors

- Chroma not running → `Cannot reach Chroma at localhost:8000`.
- Wrong collection name → the error lists the collections that do exist.

See [troubleshooting](../troubleshooting.md#chroma).
