# In-memory adapter: a JSON file of pre-embedded chunks

Use this when you can export your chunks and their vectors, or to try the inspector with no
database. The bundled `sample` store is one of these.

```json
{
  "adapters": [
    {
      "id": "exported",
      "kind": "in-memory",
      "options": { "path": "./exports/chunks.json" },
      "embeddingProvider": "voyage:voyage-3.5"
    }
  ]
}
```

`path` is resolved against the config file's directory.

## File format

An array of chunks. Every vector must have the same number of dimensions, and `id`s must be unique.

```json
[
  {
    "id": "reference/cosmology.md#0",
    "text": "Use a Hubble constant value of 67.4 km/s per megaparsec, from the Planck 2018 microwave background data.",
    "source": "reference/cosmology.md",
    "embedding": [0.0123, -0.0456, 0.0789],
    "metadata": { "section": "Cosmological parameters" }
  }
]
```

`metadata` is optional and shown with each chunk. `source` is what the prompt cites
(`[Source: reference/cosmology.md]`) and what attribution links back to.

## Embeddings

Set `embeddingProvider` to the model that produced the `embedding` arrays. The query is embedded
with it and compared by cosine similarity, so scores are already in 0–1 for normalised vectors. If
the dimensions differ you get `EMBEDDING_DIMENSION_MISMATCH`; see
[troubleshooting](../troubleshooting.md#the-query-embedding-has-the-wrong-number-of-dimensions).

The sample store was built with `fake:256`, an offline provider, by `pnpm fixtures:sample` from
[fixtures/sample-source.json](../../fixtures/sample-source.json).

## What it checks at startup

The file is read when the adapter is first used. A file that is not valid JSON, an item without a
field, mixed dimensions, an all-zero vector or a duplicate id fails with the item number, for
example `fixtures/mine.json: item 12 has 768 dimensions, expected 1024`.
