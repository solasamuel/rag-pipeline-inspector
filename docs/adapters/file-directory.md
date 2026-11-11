# File directory adapter

Indexes a folder of `.txt` and `.md` files, so you can inspect retrieval over your docs before you
have a vector database. Files are chunked by paragraph and embedded once; the embeddings are
cached on disk, so later starts only embed what changed.

```json
{
  "adapters": [
    {
      "id": "local-docs",
      "kind": "file-directory",
      "options": { "root": "./my-docs" },
      "embeddingProvider": "voyage:voyage-3.5"
    }
  ]
}
```

| Option         | Default                       | Meaning                                                           |
| -------------- | ----------------------------- | ----------------------------------------------------------------- |
| `root`         | required                      | Folder to index. Relative to the config file's directory.         |
| `include`      | `["**/*.txt", "**/*.md"]`     | Glob patterns, relative to `root`.                                |
| `chunking`     | `{ "minChars": 100, "maxChars": 500 }` | Paragraph chunk sizes (below).                          |
| `maxFileBytes` | `5242880` (5 MB)              | Larger files are skipped.                                         |

## What gets read

Only files inside `root` (after resolving symlinks) with a `.txt` or `.md` extension that match
`include`. The adapter never reads outside `root`:

- Symlinks pointing outside `root` are skipped.
- `include` patterns that are absolute or contain `..` are ignored.
- Hidden files and folders (starting with `.`), including the cache folder, are skipped.

Every skipped file is listed in the run's warnings, so you can see why a document is missing.

## Chunking

1. Split on blank lines into paragraphs.
2. Merge paragraphs shorter than `minChars` with the next one.
3. Split paragraphs longer than `maxChars` at sentence boundaries.
4. Fold a short final piece into the previous chunk when the result stays within 1.2 × `maxChars`.

Chunk ids are `path#n`, for example `guides/returns.md#2`. Each chunk's metadata includes its
character range in the file.

## Embedding cache

Embeddings are stored in `.rag-inspector/embeddings-cache.json` (set `cacheDir` to move it). Entries
are keyed by the text and the provider, so editing a file re-embeds only the changed chunks, and
switching models never reuses the other model's vectors. The folder is scanned when the adapter
first connects; to pick up edits, restart the server or call
`curl -X POST http://127.0.0.1:3333/adapters/local-docs/connect`. Thanks to the cache, a re-scan only
embeds new text. The cache folder is in `.gitignore`.
