# Supabase (pgvector) adapter

Calls a Postgres function through Supabase's REST API (PostgREST). The inspector only reads.

## 1. Install the match function

Run [sql/match_documents.sql](../../sql/match_documents.sql) in the Supabase SQL editor. First
replace every `1536` with your embedding model's dimension. It creates, if they don't exist:

- a `documents` table (`id`, `content`, `metadata`, `embedding vector(N)`) — skip this part if your
  table exists, and point the function at your table and columns instead;
- an HNSW cosine index;
- a read-only row-level-security policy for the `anon` role;
- the function the adapter calls:

```sql
create or replace function match_documents(
  query_embedding vector(1536),   -- your model's dimension
  match_threshold float,
  match_count int
)
returns table (id bigint, content text, metadata jsonb, similarity float)
```

The adapter always sends `match_threshold: -1` and applies the threshold itself. That way the
chunks just under your threshold come back too, and the inspector can show you what was cut off.
The function must return a `similarity` column (cosine similarity, higher is better).

## 2. Configure the adapter

```json
{
  "adapters": [
    {
      "id": "docs-supabase",
      "kind": "supabase",
      "options": {
        "url": "https://YOUR-PROJECT.supabase.co",
        "key": "YOUR-ANON-KEY",
        "embeddingDimensions": 1536
      },
      "embeddingProvider": "openai:text-embedding-3-small"
    }
  ]
}
```

| Option                | Default             | Meaning                                                                                       |
| --------------------- | ------------------- | --------------------------------------------------------------------------------------------- |
| `url`                 | required            | Project URL from Settings → API.                                                              |
| `key`                 | required            | The project's **anon** (publishable) key. Masked in the UI and logs.                         |
| `embeddingDimensions` | required            | Must equal the `vector(N)` in the function and your model's output.                           |
| `rpcName`             | `match_documents`   | Name of the function, if yours is different.                                                  |
| `scoreMapping`        | `clamp`             | `clamp`: negative similarities become 0. `rescale`: maps −1…1 onto 0…1, so unrelated chunks score about 0.5. |

Use the anon key with the RLS read policy. A service-role key works but bypasses row-level
security, and the inspector warns on every run when it sees one.

## 3. Check it

When the adapter connects (on its first query) it calls the function once with a zero vector. That
checks the URL, the key and the function's signature together, and a failure is reported with a
hint. After fixing it, reload the page and run the query again: a failed adapter is retried on its
next query.

Common failures — function missing, wrong dimension, rejected key — are in
[troubleshooting](../troubleshooting.md#supabase).
