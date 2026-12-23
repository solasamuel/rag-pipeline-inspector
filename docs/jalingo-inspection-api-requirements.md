# JALINGO inspection API: what the inspector needs

This is the contract between the JALINGO indexer's read-only inspection API and the inspector's
`remote-pipeline` adapter (profile `jalingo-v1`). It is written for whoever implements the API: each
row is one thing to build or confirm, and the last column says what the adapter does when it is
missing.

- The adapter and its design: [adapters/remote-pipeline.md](adapters/remote-pipeline.md) and
  [ARCHITECTURE.md](ARCHITECTURE.md), §18.
- The adapter is planned for milestone M6 and is not built yet. Field names below are the ones the
  `jalingo-v1` profile will read.
- The requirements were written from a short description of the API, not from its schema. Section 7
  lists what still has to be confirmed.

"Must" means the adapter fails or shows something wrong without it. "Should" means the adapter
works but warns or loses a feature.

## 1. Endpoints and transport

| Id   | Level  | Requirement                                                                                   | If not met                                       |
| ---- | ------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| T-01 | Must   | `GET /inspect/v1/health` and `POST /inspect/v1/search`, both requiring the inspection token as `Authorization: Bearer …`. | Connect fails.                                   |
| T-02 | Must   | Serve over HTTPS at the machine's tailnet name (`https://<machine>.<tailnet>.ts.net[:port]`) with a certificate for that name (`tailscale cert` or `tailscale serve`), bound to the tailnet interface only. | Connect fails. The inspector refuses plain `http:` off loopback unless the host is explicitly listed, and cannot skip certificate checks. |
| T-03 | Must   | Never answer with a redirect.                                                                 | The call fails; redirects are refused.           |
| T-04 | Must   | `Content-Type: application/json; charset=utf-8` on every response.                           | The response is rejected.                        |
| T-05 | Must   | Keep a default response (40 candidates with text) well under 2 MiB. The inspector stops reading at its cap (default 2 MiB, at most 8 MiB) and accepts at most 200 fused candidates and 100 000 characters per chunk. | The run fails naming the cap.                    |
| T-06 | Must   | A separate inspection token, not the tools' token, at least 16 characters (32 or more random bytes recommended), read-only in scope. | Shorter tokens are refused by the inspector.     |
| T-07 | Must   | Never echo the `Authorization` header or the token in any body.                              | The inspector masks it, but the API must not rely on that. |
| T-08 | Must   | Errors as JSON `{ "error": { "code", "message" } }` with the right status: 401 for a missing or wrong token, 400 for a bad request, 429 with `Retry-After` when rate limited, 503 while re-indexing. | The user sees a generic failure without a useful hint. |
| T-09 | Should | Accept and log an `x-jalingo-trace-id` request header on `search`. The inspector sends its run id there when configured, so retrieval and generation records can be joined. | No join key in the indexer's log.                |

## 2. Health document

`GET /inspect/v1/health` returns:

```json
{
  "api_version": "1.1",
  "index_version": "2027-01-04T09:12:44Z-3f2a",
  "embedding_model": "…",
  "pipeline": {
    "keyword": { "engine": "fts5", "metric": "bm25", "limit": 20 },
    "vector": { "metric": "cosine", "limit": 20 },
    "fusion": { "method": "rrf", "k": 60, "boosts": ["link"], "final": "rrf + link_boost" },
    "pack": {
      "strategy": "greedy_skip",
      "overhead_tokens": 0,
      "tokeniser": "…",
      "default_budget": 600,
      "min_budget": 100,
      "max_budget": 4000
    }
  }
}
```

The numbers in the example are placeholders except the limits of 20, `k` of 60 and the default
budget of 600.

A build that does not use one of the lists still declares the stage, with limit 0. The inspector
accepts it at connect and in every run, and describes the pipeline by the stages in use: a
keyword-only build is shown as keyword-only retrieval with no vector list, not as hybrid retrieval
with a list of 0.

| Id   | Level  | Requirement                                                                                   | If not met                                       |
| ---- | ------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| H-01 | Must   | `api_version` as `"major.minor"`. The adapter pins the major.                                | Connect fails.                                   |
| H-02 | Must   | `index_version`, changing whenever chunking, embeddings or indexed content change.           | Compare and history cannot tell two indexes apart. |
| H-03 | Must   | `pipeline.keyword` and `pipeline.vector` with metric and limit. A limit is a whole number from 0; a stage with limit 0 is declared but not in use, as a keyword-only build reports `vector.limit` 0, and its list in the search response is empty. | Connect fails: the adapter builds its stage list from them. A negative or fractional limit fails at connect. |
| H-04 | Must   | `pipeline.fusion` with `method`, `k`, `boosts` and the formula for `final`.                  | Connect fails.                                   |
| H-05 | Must   | `pipeline.pack` with `strategy` (`greedy_skip` or `greedy_stop`), `overhead_tokens`, `default_budget`, `min_budget` and `max_budget`. See P-01. `min_budget` and `default_budget` are at most 32 000, the inspector's budget limit. | Connect fails: the budget slider's range and the client-side packer read these. A `min_budget` or `default_budget` above 32 000 fails at connect; a larger `max_budget` is accepted and the slider stops at 32 000. |
| H-06 | Should | `embedding_model` and `pipeline.pack.tokeniser`, for display.                                | Shown as unknown.                                |

## 3. Search request

`POST /inspect/v1/search` with `{ "query": "…", "budget": 600, "include_text": true }`.

| Id   | Level | Requirement                                                                                    | If not met                                       |
| ---- | ----- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Q-01 | Must  | Accept `budget` as an optional integer; use the default when it is omitted.                    | Runs without a budget fail.                      |
| Q-02 | Must  | Reject an out-of-range `budget` with 400. Do not clamp silently.                              | The inspector would show a budget that was not used. |
| Q-03 | Must  | Honour `include_text: true` (see S-06).                                                       | The run fails: text is missing.                  |
| Q-04 | Must  | Accept a query of at least 4 000 characters, or document a lower limit and return 400 above it. | Long queries fail without explanation.           |

## 4. Search response

```json
{
  "api_version": "1.1",
  "index_version": "2027-01-04T09:12:44Z-3f2a",
  "query": "…",
  "budget_tokens": 600,
  "tokens_used": 561,
  "keyword": [{ "chunk_id": "c17", "rank": 1, "bm25": -7.31 }],
  "vector": [{ "chunk_id": "c17", "rank": 3, "cosine": 0.71 }],
  "fused": [{ "chunk_id": "c17", "rrf": 0.032266, "link_boost": 0.0, "final": 0.032266 }],
  "packed": [{ "chunk_id": "c17", "tokens": 180, "running_total": 180 }],
  "dropped": [{ "chunk_id": "c09", "reason": "budget" }],
  "chunks": {
    "c17": {
      "text": "…",
      "path": "notes/flat-fields.md",
      "heading_path": ["Calibration", "Flat fields"],
      "tags": ["calibration"],
      "hash": "…",
      "tokens": 180
    }
  }
}
```

| Id   | Level | Requirement                                                                                    | If not met                                       |
| ---- | ----- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| S-01 | Must  | Echo `query` verbatim and the budget actually used as `budget_tokens`, a whole number from 1 to 32 000. | A different budget: warning on the run. A `budget_tokens` outside 1 to 32 000: the run fails. |
| S-02 | Must  | `keyword[]` with `chunk_id`, `rank` and `bm25`; `vector[]` with `chunk_id`, `rank` and `cosine`. Ranks are 1-based and dense within each list. | The run fails.                                   |
| S-03 | Must  | `fused[]` contains every chunk in `keyword[]` ∪ `vector[]`, each once, with `rrf`, `link_boost` and `final`. | The run fails on a repeated or unknown id.       |
| S-04 | Must  | `fused[]` sorted by `final` descending with a stated, deterministic tie-break (for example `chunk_id` ascending). | Warning; the adapter sorts.                      |
| S-05 | Must  | Every fused chunk appears in exactly one of `packed[]` or `dropped[]`.                         | Warning; the chunk is shown as dropped, reason "other". |
| S-06 | Must  | With `include_text`, a top-level `chunks` object keyed by `chunk_id` with `text`, `path`, `heading_path`, `tags`, `hash` and `tokens` for **every** fused candidate, packed or dropped. | The run fails. Without text the inspector cannot show what was lost; without tokens the budget slider cannot re-pack. |
| S-07 | Must  | `packed[]` in pack order with `tokens` and `running_total`; `tokens_used` equals the last `running_total` and is at most `budget_tokens`. | Warning on the run.                              |
| S-08 | Must  | `dropped[].reason` from a documented closed set that separates the budget from everything else: at least `budget`, `duplicate`, `filtered`. | Unknown values are shown verbatim under "other" and are not re-packed. |
| S-09 | Must  | All numbers finite.                                                                            | The run fails.                                   |
| S-10 | Must  | Deterministic: the same query, budget and `index_version` give a byte-identical response.      | Compare, history and recorded test fixtures become unreliable. |

## 5. Score and packing rules to state

| Id   | Level | Requirement                                                                                    | If not met                                       |
| ---- | ----- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| P-01 | Must  | State the packing rule exactly: candidates are taken in fused order; whether packing stops at the first chunk that does not fit (`greedy_stop`) or skips it and continues (`greedy_skip`); any per-chunk overhead tokens counted against the budget; and whether `running_total` includes that overhead. | Budget previews are labelled "approximate" on every run. |
| P-02 | Must  | `bm25` is SQLite FTS5's `bm25()` as returned: negative, lower is better.                       | Shown with the wrong direction.                  |
| P-03 | Must  | `cosine` is cosine similarity in [−1, 1].                                                      | The small vector bar is wrong.                   |
| P-04 | Must  | `final = rrf + link_boost`, or the real formula in `pipeline.fusion.final`.                    | Warning on every run.                            |

## 6. Versioning

| Id   | Level | Requirement                                                                                    | If not met                                       |
| ---- | ----- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| V-01 | Must  | Additive fields bump the minor version and stay on `/inspect/v1`. Removing a field or changing its meaning moves to `/inspect/v2`. | The adapter misreads the response.               |
| V-02 | Must  | The additions in this document (health endpoint, `chunks`, `include_text`) make the API version 1.1. | —                                                |

## 7. Still to confirm

These were assumed, because no schema was available when the adapter was designed. Confirm each or
say what is true instead.

- [ ] A health endpoint exists or will be added (T-01).
- [ ] The pack strategy, skip or stop, and any per-chunk overhead (P-01).
- [ ] The values of `dropped[].reason` (S-08).
- [ ] That `final` is `rrf + link_boost` (P-04).
- [ ] The format of `api_version` (H-01).
- [ ] Whether `heading_path` is a string or an array. The profile accepts both.

## 8. Optional

| Id   | Requirement                                                                                    | What it enables                                  |
| ---- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| O-01 | `timings_ms` with `embed`, `keyword`, `vector`, `fuse` and `pack`.                            | The inspector shows where time goes on a CPU-bound machine. |
| O-02 | `boosted_by: [chunk_id]` on each boosted fused entry.                                         | The UI can say why a link boost was applied.     |
| O-03 | A research instance that serves the seeded test vault with a manifest of its paths.           | Test fixtures can be recorded and proven not to come from a real vault. |
| O-04 | On a research instance only, `corpus: { "kind": "seeded-test", "id": "…" }` in the health document. | The inspector's optional research mode accepts the instance as a target ([research-mode.md](research-mode.md)). A real vault must never report this. |
