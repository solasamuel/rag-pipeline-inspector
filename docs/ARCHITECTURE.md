# RAG Pipeline Inspector — Software Architecture

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 2026-10-31 |
| Source spec | *RAG Pipeline Inspector — Spec v1.0 (May 2026)*, Sola Samuel / Spearhead Finance Ltd |
| Status | Baseline for implementation |
| Companion docs | [`product-backlog.json`](./product-backlog.json) · [`test-plan.json`](./test-plan.json) |

---

## 1. Purpose and scope

RAG Pipeline Inspector is a **local-first web application** that instruments every stage of a retrieval-augmented generation (RAG) pipeline — retrieval, prompt construction, generation and attribution — and exposes each stage for inspection in a three-panel UI. Its job is to turn "Claude hallucinated" into a concrete, diagnosable retrieval or prompt-construction problem.

This document defines:

- the system context, containers and components;
- the contracts between them (adapter interface, inspection payload, HTTP API);
- the algorithms that carry the engineering risk (score normalisation, attribution, embedding cache, client-side threshold filtering);
- cross-cutting concerns (configuration, security, errors, observability, performance);
- the decisions taken, including where this document deliberately **deviates from or corrects** the source spec (§13).

**Out of scope for v1:** multi-user hosting, authentication, persistent server-side databases, writing to customer vector stores, and evaluation metrics beyond what is listed in the backlog.

### 1.1 Quality goals (ranked)

| # | Quality goal | What it means here |
|---|---|---|
| 1 | **Transparency / fidelity** | What the UI shows as "the prompt sent to Claude" must be byte-identical to what was sent. No hidden transformation. |
| 2 | **Time-to-first-insight** | From `git clone` to inspecting a query in < 5 minutes using the in-memory adapter and bundled sample data. Running a query against a connected store yields a full payload in < 30 s. |
| 3 | **Adapter extensibility** | Adding a new vector store = one new file implementing `VectorStoreAdapter` + one registry entry. No changes to orchestration or UI. |
| 4 | **Honesty about uncertainty** | Approximate outputs (token estimates, attribution) are labelled as approximate with a confidence indicator. |
| 5 | **Safety of customer data** | Runs on localhost; credentials never reach the browser or logs; read-only against customer stores. |

### 1.2 Constraints

- TypeScript end to end; React (Vite) frontend; Hono API server on port **3333**.
- Claude API for generation and attribution.
- Vector stores: in-memory JSON, Chroma, Supabase pgvector, file directory.
- Build budget of 3–4 evenings → favour simple, well-bounded components over infrastructure.

---

## 2. System context

```mermaid
flowchart LR
    U["Engineer (FDE / AI engineer)"] -->|browser, localhost| RPI["RAG Pipeline Inspector<br/>(local web app)"]
    RPI -->|Messages API| CL["Claude API<br/>(Anthropic)"]
    RPI -->|Embeddings API| EMB["Embedding provider<br/>(Voyage AI / OpenAI-compatible)"]
    RPI -->|HTTP| CH["Chroma<br/>(local or remote)"]
    RPI -->|PostgREST rpc()| SB["Supabase pgvector"]
    RPI -->|fs read| FS["Local files<br/>(.txt / .md / .json)"]
```

| External system | Interaction | Direction | Notes |
|---|---|---|---|
| Claude API | Generation (`messages.create`, streaming), attribution pass 2, optional exact token counting | Outbound | API key server-side only |
| Embedding provider | Embed queries (all adapters that need it) and documents (file adapter) | Outbound | Pluggable — see §13, D-01 |
| Chroma | `collection.query()` | Outbound, read-only | Distance metric read from collection metadata |
| Supabase | `rpc("match_documents")` | Outbound, read-only | Requires user to install SQL function (§7.4) |
| Local filesystem | Read source docs; read/write embedding cache in `.rag-inspector/` | Local | Path confinement enforced |

---

## 3. Container view

```mermaid
flowchart TB
    subgraph Browser
        WEB["apps/web<br/>React + Vite SPA<br/>(three-panel inspector)"]
    end
    subgraph "Node.js process (localhost:3333)"
        API["apps/server<br/>Hono HTTP API"]
        CORE["packages/core<br/>orchestration, adapters,<br/>embeddings, attribution"]
    end
    SHARED["packages/shared<br/>types, zod schemas,<br/>prompt builder, normaliser,<br/>token estimator, histogram"]
    CACHE[(".rag-inspector/<br/>embeddings-cache.json")]

    WEB -- "HTTP JSON / SSE" --> API
    API --> CORE
    WEB -. imports .-> SHARED
    CORE -. imports .-> SHARED
    CORE --> CACHE
```

### 3.1 Why a `shared` package

Two features require the frontend to reproduce server logic **exactly**:

- the **threshold slider** recomputes the included chunk set, the chunks block and the token estimate client-side (spec §3.4);
- the **template editor** re-renders the prompt preview client-side without re-querying (spec Commit 3).

If the frontend re-implemented the prompt builder, the preview would drift from what is actually sent. Therefore the prompt builder, token estimator, score normaliser and histogram builder are **pure functions in `packages/shared`**, imported by both server and web. This is the single most important structural decision for fidelity (quality goal #1).

### 3.2 Repository layout

```
rag-pipeline-inspector/
├── apps/
│   ├── server/                 # Hono app: routes, middleware, config bootstrap
│   │   └── src/
│   │       ├── index.ts        # serve() on 127.0.0.1:3333
│   │       ├── app.ts          # Hono app factory (testable without listening)
│   │       ├── routes/         # query.ts, adapters.ts, health.ts, config.ts
│   │       └── middleware/     # error handler, request id, logging, cors
│   ├── cli/                    # published package: bundles server + built web UI (§12.7)
│   └── web/                    # React + Vite
│       └── src/
│           ├── App.tsx
│           ├── api/            # typed client for the server
│           ├── state/          # inspection reducer, history store
│           ├── components/
│           │   ├── QueryBar/
│           │   ├── ChunksPanel/      # ScoreBar, Histogram, ThresholdSlider, RejectedSection
│           │   ├── PromptPanel/      # SectionedPrompt, TokenBreakdown, TemplateEditor, OrderingViz
│           │   ├── ResponsePanel/    # AttributedText, ConfidenceLegend
│           │   ├── Compare/
│           │   └── History/
│           └── styles/
├── packages/
│   ├── shared/                 # zero-dependency (except zod) pure TS
│   │   └── src/
│   │       ├── types.ts        # RetrievedChunk, InspectionPayload, ...
│   │       ├── schemas.ts      # zod schemas mirroring types (runtime validation)
│   │       ├── normalise.ts
│   │       ├── prompt-builder.ts
│   │       ├── tokens.ts
│   │       ├── histogram.ts
│   │       └── sentences.ts    # sentence segmentation shared by attributor + UI
│   └── core/                   # server-only logic (has network/fs deps)
│       └── src/
│           ├── adapters/       # in-memory.ts, chroma.ts, supabase.ts, file-directory.ts, registry.ts
│           ├── embeddings/     # provider interface, voyage.ts, openai-compatible.ts, cache.ts
│           ├── generation/     # claude-client.ts
│           ├── attribution/    # substring-pass.ts, llm-pass.ts, merge.ts
│           ├── chunking/       # paragraph-chunker.ts
│           └── pipeline.ts     # runInspection(): the orchestrator
├── fixtures/                   # sample in-memory JSON, sample docs dir
├── sql/match_documents.sql
├── docs/
└── .rag-inspector/             # runtime cache (gitignored)
```

Tooling: **pnpm workspaces**, TypeScript `strict`, **Vitest** (unit/integration), **Playwright** (E2E), **MSW** for HTTP mocking in web tests, ESLint + Prettier, GitHub Actions CI.

---

## 4. Component view (server)

| Component | Module | Responsibility | Depends on |
|---|---|---|---|
| HTTP layer | `apps/server/routes/*` | Parse + validate requests (zod), call pipeline, map errors to HTTP | `core/pipeline`, `shared/schemas` |
| Pipeline orchestrator | `core/pipeline.ts` | Run the 9-step query flow (§5), time each stage, assemble `InspectionPayload` | all below |
| Adapter registry | `core/adapters/registry.ts` | Hold configured adapter instances by id; lazy `connect()`; expose capabilities | adapters |
| Vector store adapters | `core/adapters/*.ts` | Implement `VectorStoreAdapter`; translate store-native results to `RetrievedChunk` | embeddings, `shared/normalise` |
| Embedding client | `core/embeddings/*` | `EmbeddingProvider` interface; batching, retry, dimension reporting | provider SDK / fetch |
| Embedding cache | `core/embeddings/cache.ts` | Content-addressed disk cache; atomic writes | fs |
| Chunker | `core/chunking/paragraph-chunker.ts` | Paragraph split with min/max length bounds | — |
| Prompt builder | `shared/prompt-builder.ts` | Deterministic prompt assembly with section offsets | — |
| Token estimator | `shared/tokens.ts` | ~4 chars/token approximation per section; optional exact count via Claude `count_tokens` (server) | — |
| Claude client | `core/generation/claude-client.ts` | Streaming generation, usage capture, retries, timeouts | `@anthropic-ai/sdk` |
| Chunk attributor | `core/attribution/*` | Two-pass sentence → chunk mapping with confidence | Claude client, `shared/sentences` |
| Config loader | `apps/server/config.ts` | Load + validate env / `rag-inspector.config.json` | zod |

### 4.1 Component view (web)

| Component | Responsibility |
|---|---|
| `QueryBar` | Query text, adapter selector, topK, threshold, Run button, run state |
| `ChunksPanel` | Accepted chunk list (score bar, source, first 100 chars, expand to full text + metadata + raw score), histogram, threshold slider, collapsed "Below threshold" section |
| `PromptPanel` | Template editor, sectioned prompt (system / chunks / query coloured and boundary-marked), per-section token breakdown, ordering visualisation, "preview differs from executed prompt" banner |
| `ResponsePanel` | Response text with sentence-level attribution colouring, hover → chunk, null-attribution gray, confidence → opacity, "attribution is approximate" disclaimer, model + token usage |
| `Compare` | Side-by-side runs (evening 4) |
| `History` | Last 10 payloads in `localStorage` (evening 4) |
| `state/inspection` | `useReducer` store: `{ payload, threshold, template, status, error }` + derived selectors (memoised) |

State management uses React state + `useReducer` + context. No Redux (spec). Derived values (filtered chunks, rebuilt prompt, token counts) are computed with `useMemo` from `payload + threshold + template` — never stored — so they cannot go stale.

---

## 5. Runtime view — query flow

```mermaid
sequenceDiagram
    autonumber
    participant UI as React UI
    participant API as Hono /query
    participant P as Pipeline
    participant E as EmbeddingProvider
    participant A as Adapter
    participant PB as PromptBuilder
    participant C as Claude API
    participant AT as Attributor

    UI->>API: POST /query {query, adapterId, topK, threshold, systemPromptTemplate}
    API->>API: zod validate → 400 on failure
    API->>P: runInspection(req)
    P->>A: search(query, {topK, threshold, includeRejected:true})
    A->>E: embed(query)
    E-->>A: number[]
    A-->>P: RetrievedChunk[] (normalised, rejected flagged)
    Note over P: searchDurationMs recorded
    P->>PB: build(template, acceptedChunks, query)
    PB-->>P: {systemPrompt, chunksBlock, userQuery, fullPrompt, sections, tokenEstimate}
    P->>C: messages.stream(system, user)
    C-->>P: text deltas … final usage
    Note over P: generationDurationMs recorded
    P->>AT: attribute(response, acceptedChunks)
    AT-->>P: Attribution[]
    P-->>API: InspectionPayload
    API-->>UI: 200 JSON
    UI->>UI: render 3 panels; slider/template edits recompute client-side
```

### 5.1 Stage contract and failure behaviour

The pipeline is **fail-soft after retrieval**: the inspector's purpose is diagnosis, so partial payloads are more valuable than a generic 500.

| Stage | On failure | Payload effect |
|---|---|---|
| Validation | 400 `VALIDATION_ERROR` | none |
| Adapter connect | 502 `ADAPTER_CONNECT_FAILED` | none |
| Query embedding / search | 502 `RETRIEVAL_FAILED` | none |
| Prompt build | 500 `PROMPT_BUILD_FAILED` (programming error) | none |
| Generation | 200 with `response.error` set | chunks + prompt still returned |
| Attribution pass 2 | 200 with `attribution` from pass 1 only and `attributionStatus: "partial"` | everything else intact |
| Attribution parse failure | same as above, with warning | — |

Each stage is wrapped in a timer; durations go into `metadata.timings` (superset of the spec's `searchDurationMs` / `generationDurationMs`).

### 5.2 Streaming

Spec step 6 streams the Claude response but step 8 returns a single payload. v1 resolves this as:

- **`POST /query`** — server consumes the stream internally (avoids SDK HTTP timeouts on long outputs) and returns one JSON `InspectionPayload`. This is the MVP contract.
- **`POST /query/stream`** (backlog, should-have) — Server-Sent Events: `retrieval` → `prompt` → `delta`* → `generation_done` → `attribution` → `done`. Lets the UI paint panels 1 and 2 before generation completes.

Both endpoints share `runInspection()`; the streaming variant passes an event sink.

Event data (types and the client-side assembler live in `shared/stream.ts`):

| Event | Data |
|---|---|
| `retrieval` | `id`, `createdAt`, `query`, resolved `request`, `retrievedChunks`, adapter metadata, `searchDurationMs`, `scoreHistogram`, search warnings |
| `prompt` | `prompt` (the exact prompt that will be sent), prompt warnings |
| `delta` | `text` — one streamed text fragment |
| `generation_done` | the response without attribution (including `error` when generation failed), `generationDurationMs`, generation warnings |
| `attribution` | `attribution`, `attributionStatus`, `attributionDurationMs`, attribution warnings |
| `done` | the complete `InspectionPayload`, identical to what the events assemble to |
| `error` | the error envelope's `error` object; the stream then closes |

Request validation fails before the stream opens, as a normal JSON 400. A client disconnect aborts the pipeline's signal, which cancels the Claude stream. The web client prefers the stream and assembles a provisional payload, so Panels 1 and 2 render after retrieval and Panel 3 grows with each delta.

---

## 6. Data model and contracts

All types live in `packages/shared/src/types.ts`, with matching zod schemas in `schemas.ts` that are used to validate (a) incoming requests on the server, (b) server responses in web tests, and (c) imported JSON (in-memory files, exported payloads).

### 6.1 Adapter interface

```ts
type DistanceMetric = "cosine_similarity" | "cosine_distance" | "l2" | "inner_product";

interface AdapterConfig {
  id: string;                         // user-chosen, e.g. "acme-docs-chroma"
  kind: "in-memory" | "chroma" | "supabase" | "file-directory";
  options: Record<string, unknown>;   // kind-specific, validated by each adapter's zod schema
}

interface AdapterCapabilities {
  nativeMetric: DistanceMetric;
  supportsRejected: boolean;          // can return below-threshold candidates
  maxTopK: number;
  embeddingDimensions?: number;
}

interface VectorStoreAdapter {
  readonly name: string;
  readonly kind: AdapterConfig["kind"];
  connect(config: AdapterConfig): Promise<void>;          // parse config, test connectivity, idempotent
  search(query: string, options: SearchOptions): Promise<RetrievedChunk[]>;
  capabilities(): AdapterCapabilities;
  dispose?(): Promise<void>;
}

interface SearchOptions {
  topK: number;            // accepted chunks to keep (default 5, 1..50)
  threshold: number;       // 0..1 on the normalised scale (default 0.7)
  includeRejected: boolean;
  candidateMultiplier?: number;  // over-fetch factor for rejected visibility (default 3)
}

interface RetrievedChunk {
  id: string;
  text: string;
  score: number;           // normalised 0..1, 1 = most similar
  rawScore: number;        // store-native value
  rawMetric: DistanceMetric;
  rank: number;            // 1-based rank by score among all candidates
  source: string;          // filename, URL or document id
  metadata: Record<string, unknown>;
  rejected: boolean;       // score < threshold (strict)
}
```

**Adapter invariants** (enforced by a shared contract test suite run against every adapter — see test plan `TS-ADAPTER-CONTRACT`):

1. Returned chunks are sorted by `score` descending; `rank` is 1..n.
2. `score ∈ [0, 1]`, finite, never `NaN`.
3. `rejected === (score < threshold)`.
4. At most `topK` chunks have `rejected === false`. Accepted chunks beyond `topK` are not returned as rejected — they are dropped (rejection means *below threshold*, not *beyond topK*).
5. If `includeRejected` is false, no rejected chunks are returned.
6. `id` is unique within one result set.
7. Errors are thrown as `AdapterError { code, adapterKind, cause }`, never raw driver errors.

### 6.2 Query request

```ts
interface QueryRequest {
  query: string;                    // 1..4000 chars
  adapterId: string;
  topK?: number;                    // default 5
  threshold?: number;               // default 0.7
  systemPromptTemplate?: string;    // default template; must contain {{chunks}} or chunks are appended
  model?: string;                   // default from config
  maxTokens?: number;               // default 1024
  chunkOrdering?: "score" | "document" | "reverse_score"; // default "score"
  attribution?: { enabled: boolean; llmPass: "auto" | "always" | "never" }; // default {true, "auto"}
}
```

### 6.3 Inspection payload

Superset of spec §2.4. Fields marked *(added)* are additions with rationale.

```ts
interface InspectionPayload {
  schemaVersion: "1";                       // (added) export/import compatibility
  id: string;                               // (added) uuid, for history/compare
  createdAt: string;                        // (added) ISO-8601
  query: string;
  request: Required<Omit<QueryRequest, "query">>; // (added) exact params used — needed to detect preview drift
  retrievedChunks: RetrievedChunk[];        // including rejected
  prompt: {
    systemPrompt: string;
    chunksBlock: string;
    userQuery: string;
    userMessage: string;                    // (added) exact user message content sent to Claude
    fullPrompt: string;                     // canonical rendering of system + user, see §8.1
    sections: PromptSection[];              // (added) offsets for highlighting
    tokenEstimate: number;
    tokenBreakdown: { system: number; chunks: number; query: number }; // (added)
    includedChunkIds: string[];             // (added) order as injected
  };
  response: {
    text: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    stopReason: string | null;              // (added) e.g. "max_tokens" explains truncation
    attribution: Attribution[];
    attributionStatus: "complete" | "partial" | "skipped" | "failed"; // (added)
    error?: { code: ErrorCode; message: string; hint?: string }; // (added) fail-soft generation
  };
  metadata: {
    adapterName: string;
    adapterKind: string;                    // (added)
    nativeMetric: DistanceMetric;           // (added)
    searchDurationMs: number;
    generationDurationMs: number;
    attributionDurationMs: number;          // (added)
    scoreHistogram: number[];               // length 10, buckets [0,0.1),…,[0.9,1.0]
    warnings: string[];                     // (added) e.g. "embedding dimension mismatch", "token estimate is approximate"
  };
}

interface PromptSection {
  kind: "system" | "chunks" | "chunk" | "query";
  start: number; end: number;               // offsets into prompt.fullPrompt
  chunkId?: string;
  tokenEstimate: number;
}

interface Attribution {
  sentence: string;
  sentenceIndex: number;
  start: number; end: number;               // offsets into response.text
  chunkIndex: number | null;                // index into prompt.includedChunkIds (spec field)
  chunkId: string | null;                   // (added) stable reference
  method: "substring" | "llm" | "none";
  confidence: number;                       // 0..1, drives opacity in UI
  matchedSpan?: string;                     // substring pass evidence
}
```

### 6.4 HTTP API

| Method | Path | Purpose | Success | Errors |
|---|---|---|---|---|
| `GET` | `/health` | Liveness + config sanity (API keys present, adapters configured) | 200 | — |
| `GET` | `/adapters` | List configured adapters, kind, connection status, capabilities | 200 | — |
| `POST` | `/adapters/:id/connect` | Force (re)connect / test connection | 200 | 404, 502 |
| `GET` | `/config/defaults` | Default template, topK, threshold, model | 200 | — |
| `POST` | `/query` | Run full inspection | 200 `InspectionPayload` | 400, 404, 502, 504 |
| `POST` | `/query/stream` | SSE variant | 200 `text/event-stream` | as above |
| `POST` | `/tokens/count` | Optional exact token count via Claude `count_tokens` | 200 | 502 |

Error envelope (all non-2xx):

```json
{ "error": { "code": "ADAPTER_CONNECT_FAILED", "message": "Chroma at http://localhost:8000 unreachable", "requestId": "…", "details": {} } }
```

Error codes: `VALIDATION_ERROR`, `ADAPTER_NOT_FOUND`, `ADAPTER_CONNECT_FAILED`, `RETRIEVAL_FAILED`, `EMBEDDING_FAILED`, `EMBEDDING_DIMENSION_MISMATCH`, `GENERATION_FAILED`, `UPSTREAM_TIMEOUT`, `RATE_LIMITED`, `HOST_NOT_ALLOWED` (403, `Host` header not on the allowlist), `NOT_FOUND` (404, no such route or file), `INTERNAL_ERROR`.

---

## 7. Vector store adapters

### 7.1 In-memory adapter

- **Input:** JSON file `Array<{ id, text, source, embedding: number[], metadata? }>`, validated by zod on load.
- **Search:** embed query → cosine similarity against every chunk (brute force, O(n·d); fine up to ~50k chunks) → normalise (`cosine_similarity`) → sort → split accepted/rejected.
- **Checks:** all embeddings share one dimension; query embedding dimension equals it, else `EMBEDDING_DIMENSION_MISMATCH` with both numbers in the message (this is a top real-world RAG failure, so it must be explicit).
- Pre-computes vector norms at load time.

### 7.2 Chroma adapter

- `chromadb` npm client (v3); options `{ url, collection, tenant?, database?, headers?, embedVia: "provider" (default) | "server" }`. `connect()` sends a heartbeat, then opens the collection; a missing collection error lists the available ones.
- **Metric discovery:** read `collection.configuration.hnsw.space` (Chroma ≥ 1.0; `spann.space` on Chroma Cloud), falling back to legacy `collection.metadata["hnsw:space"]`, else `l2`. Chroma's `query()` returns **distances**, not similarities, for every space — see §13, D-03.
  - `cosine` → `cosine_distance` (sim = 1 − d); `rawScore` is the distance
  - `l2` → `l2` (squared L2 in Chroma, normalised with `squared: true`)
  - `ip` → Chroma distance = 1 − dot → `rawScore` is converted back to the dot product, then `inner_product`
- Over-fetch `nResults = topK × candidateMultiplier`; include `documents`, `metadatas`, `distances`.
- `source` resolved from metadata keys in order: `source`, `filename`, `url`, `doc_id`, else chunk id.

### 7.3 Supabase pgvector adapter

- `@supabase/postgrest-js` (the PostgREST client `supabase-js` uses for `rpc()`; auth, storage and realtime are not needed); options `{ url, key, rpcName = "match_documents", embeddingDimensions, scoreMapping = "clamp" }`. `connect()` probes the function with a zero vector and `match_count: 1`, which checks reachability, the key and the function signature together. **Service-role keys** (a JWT whose `role` is `service_role`, or an `sb_secret_` key) **are accepted but warned about** in every run's warnings; anon key + RLS read policy is recommended.
- Errors: `PGRST202` (function missing) → hint at `sql/match_documents.sql`; vector size errors → `EMBEDDING_DIMENSION_MISMATCH`; invalid key → anon-key hint. The query embedding's size is checked against `embeddingDimensions` before the RPC is called.
- Calls `rpc(rpcName, { query_embedding, match_threshold: -1, match_count: topK × candidateMultiplier })`.
  - `match_threshold: -1` (not `0` as in the spec) so negative cosine similarities are not silently excluded (§13, D-04).
- The `similarity` column is cosine similarity in [−1, 1]. By default the adapter maps it with `cosine_similarity` (clamp to [0, 1]) for parity with Chroma's cosine space. `scoreMapping: "rescale"` switches to `(s + 1) / 2`. Clamp is the default because rescaling makes an unrelated chunk (sim 0) look 0.5-relevant and misleads threshold tuning.
- Thresholding done in the adapter, not in SQL, so rejected chunks are visible.

### 7.4 Required SQL (shipped as `sql/match_documents.sql` with the table, HNSW index and anon RLS read policy; referenced in README)

```sql
create or replace function match_documents(
  query_embedding vector(1536),   -- MUST equal your embedding model's dimension
  match_threshold float,
  match_count int
)
returns table (id bigint, content text, metadata jsonb, similarity float)
language sql stable
as $$
  select id, content, metadata,
         1 - (embedding <=> query_embedding) as similarity
  from documents
  where 1 - (embedding <=> query_embedding) > match_threshold
  order by embedding <=> query_embedding   -- order by distance so the index is usable
  limit match_count;
$$;
```

Change from spec: `ORDER BY embedding <=> query_embedding` instead of `ORDER BY similarity DESC` — equivalent ordering but lets pgvector use an HNSW/IVFFlat index.

### 7.5 File directory adapter

- Options `{ root, include = ["**/*.txt", "**/*.md"], chunking: { minChars: 100, maxChars: 500 }, maxFileBytes = 5 MB }`. A relative `root` resolves against the config file's directory.
- **Path confinement:** `root` resolved with `realpath`; every file path must stay under it (no symlink escape). Hidden dirs and `.rag-inspector/` excluded. Every skipped file (symlink escape, hidden path, wrong extension, over the size limit) is reported in the run's warnings.
- **Chunking (paragraph strategy):**
  1. Normalise line endings (`\r\n` → `\n`), split on `/\n{2,}/`, trim.
  2. Merge consecutive paragraphs shorter than `minChars` with the next until ≥ `minChars`.
  3. Split paragraphs longer than `maxChars` on sentence boundaries (`shared/sentences`), falling back to hard split at `maxChars` on whitespace.
  4. A trailing fragment < `minChars` merges into the previous chunk if the result ≤ `maxChars × 1.2`, else stands alone.
  5. Chunk id = `${relativePath}#${ordinal}`; metadata `{ path, ordinal, charStart, charEnd }`.
- Embeds via the cache (§9). Index built lazily on first `connect()` and held in memory; a `reindex` call re-scans (only changed content re-embeds thanks to content addressing).
- Search is then identical to the in-memory adapter (shared `BruteForceIndex`).

---

## 8. Prompt construction

### 8.1 Message structure

Claude's Messages API takes `system` and `messages[]` separately, so "the full prompt" is really two strings. To honour quality goal #1:

- `prompt.systemPrompt` → sent verbatim as `system`.
- `prompt.chunksBlock + "\n\n" + prompt.userQuery` → sent verbatim as the single `user` message, **unless** the template places `{{chunks}}` in the system prompt, in which case the chunks block is inside `system`.
- `prompt.fullPrompt` = canonical rendering: `"[SYSTEM]\n" + system + "\n\n[USER]\n" + user`. The UI marks the system/user boundary at this point. A unit test asserts the request body sent to the SDK equals the parts of `fullPrompt`.

### 8.2 Template

Default template (editable in UI):

```
You are a helpful assistant. Answer the user's question using only the context below.
If the context does not contain the answer, say so.

<context>
{{chunks}}
</context>
```

Placeholders: `{{chunks}}`, `{{query}}` (optional; if absent the query is the user message). Unknown `{{x}}` placeholders are left literally and produce a warning. Rendering is pure string replacement (no eval, no HTML).

The editor (`TemplateEditor`, debounced 100 ms) lints as you type with `shared/template-lint.ts`: unknown placeholders with a "did you mean" suggestion (edit distance ≤ 2), a missing `{{chunks}}` (chunks then go to the user message), and instructions that contradict using the context ("ignore the context", "answer from your own knowledge"), which are also marked in Panel 2's system text. The edited template persists in `localStorage` and is sent with every run; reverting drift remounts the editor so a pending edit cannot resurface.

### 8.3 Chunk block format

```
[Source: handbook/refunds.md] (chunk 1, score 0.83)
<chunk text>

[Source: faq.txt] (chunk 2, score 0.78)
<chunk text>
```

The `(chunk n, score s)` suffix is toggleable (`includeScoresInPrompt`, default off — scores in the prompt can bias the model; showing the option is itself diagnostic).

### 8.4 Ordering strategies

`score` (default), `reverse_score` (most relevant last — tests recency bias), `document` (by `source` then `metadata.ordinal`). The ordering visualisation renders injected position vs. score rank so non-score ordering is obvious.

### 8.5 Token estimation

- Default: `ceil(chars / 4)` per section, labelled "≈".
- Optional exact count: `POST /tokens/count` calls Claude's token counting endpoint for the current system + user strings; UI shows exact vs. estimate and the delta.
- Context-window gauge: estimate ÷ model context window (from config map) with warning at > 80 %.

---

## 9. Embeddings and cache

### 9.1 Provider abstraction

```ts
interface EmbeddingProvider {
  readonly id: string;           // e.g. "voyage:voyage-3.5"
  readonly dimensions: number;
  embed(texts: string[], kind: "query" | "document"): Promise<number[][]>;
}
```

Implementations: `VoyageEmbeddingProvider` (default — Anthropic's recommended embeddings partner), `OpenAICompatibleEmbeddingProvider` (any `/v1/embeddings` endpoint, e.g. `text-embedding-3-small`, local Ollama), `FakeEmbeddingProvider` (deterministic hash-based vectors for tests and offline demo). Batching (default 64 texts/request), exponential backoff on 429/5xx, 30 s timeout.

**The query must be embedded with the same model the store was built with.** Each adapter config may pin its own `embeddingProvider`; the pipeline warns when the provider id differs from the one recorded in store metadata (where available).

### 9.2 Disk cache

- Location: `.rag-inspector/embeddings-cache.json` (gitignored), configurable.
- Key: `sha256(providerId + "\u0000" + chunkText)` — includes the provider/model id so switching models never returns stale vectors of the wrong dimension (§13, D-05).
- Value: `{ embedding: number[], text, source, providerId, dimensions, createdAt }`.
- In-memory `Map` loaded once at startup; writes batched and flushed atomically (write `*.tmp` then `rename`) after each indexing run, so a crash never corrupts the file.
- Corrupt/unparseable cache → renamed to `*.corrupt-<ts>`, warning logged, start empty.
- Misses are embedded in batches, not one-by-one (the spec's `getOrEmbedChunk` loop is kept as the logical contract; implementation is `getOrEmbedMany`).
- Stats exposed in `/adapters` as `embeddingCache: { hits, misses, entries, bytes }`.

---

## 10. Retrieval analysis

### 10.1 Score normalisation

Single pure function in `shared/normalise.ts`. Output always finite and in [0, 1], 1 = most similar.

| Metric | Native range | Mapping | Notes |
|---|---|---|---|
| `cosine_similarity` | [−1, 1] | `clamp(s, 0, 1)` | Negative = dissimilar → 0 |
| `cosine_distance` | [0, 2] | `clamp(1 − d, 0, 1)` | Chroma `cosine` space |
| `l2` | [0, ∞) | `clamp(1 − d / 2, 0, 1)` | Assumes unit-normalised vectors (d ≤ 2). If Chroma's squared L2: `clamp(1 − d / 4, 0, 1)`; flag `squared: true` |
| `inner_product` | (−∞, ∞) | `clamp((s + 1) / 2, 0, 1)` | Exact for unit vectors; warning emitted once per run if \|s\| > 1 (vectors not normalised) |

Non-finite input → score 0 + warning. Unknown metric → **throws** (the spec's `default: return rawScore` silently passes un-normalised values through; §13, D-02).

### 10.2 Histogram

`buildHistogram(scores, buckets = 10)` → counts for `[0,0.1), … ,[0.9,1.0]`; score `1.0` lands in the last bucket. Computed server-side for the payload and recomputable client-side. The UI overlays the current threshold as a vertical line and colours buckets accepted/rejected.

### 10.3 Threshold slider — client-side filtering

- Range 0–1, step 0.05 (keyboard arrows step 0.05, shift+arrow 0.1).
- Because adapters over-fetch (`topK × candidateMultiplier`) and return rejected chunks, moving the slider re-partitions the existing candidate set without a network call: `accepted = candidates.filter(c => c.score >= t).slice(0, topK)`.
- The prompt preview and token breakdown are recomputed via `shared/prompt-builder` from the new accepted set.
- **Drift indicator:** when the client threshold or template differs from `payload.request`, PromptPanel shows "Preview — differs from the prompt that produced this response. Re-run to generate with these settings." The response panel is never silently presented as the answer to the preview prompt.
- Slider limitation surfaced in UI: lowering the threshold cannot reveal chunks the store never returned (beyond the over-fetch pool); a hint suggests increasing `candidateMultiplier`.

---

## 11. Chunk attribution

### 11.1 Sentence segmentation

`shared/sentences.ts`: `Intl.Segmenter("en", { granularity: "sentence" })` with fallbacks; Markdown list items and code blocks treated as single units; returns `{ text, start, end }` offsets into the response so UI highlighting is exact.

### 11.2 Pass 1 — substring matching

For each sentence × included chunk: find the longest common substring after whitespace/case normalisation; a match of **≥ 20 chars** (configurable) attributes the sentence. Ties → highest-scoring chunk. Confidence = `min(1, 0.6 + 0.4 × matchLen / sentenceLen)`. Implementation: rolling-hash of 20-char windows per chunk for O(total chars) lookup, then extend.

### 11.3 Pass 2 — Claude attribution

- Triggered when `llmPass = "always"`, or `"auto"` and pass 1 attributed < 50 % of sentences.
- Sends numbered chunks + **numbered sentences** (not the raw response — numbering removes the need for Claude to reproduce sentences exactly, which is the main source of mismatches in the spec's prompt).
- Uses **tool use with a JSON schema** (`record_attributions`, sent with `strict: true`) so output is structurally valid; result: `[{ sentence, chunk, confidence: "high"|"medium"|"low" }]` with 1-based numbers as shown in the prompt and `chunk: 0` for "no chunk", mapped to 0-based `chunkIndex | null` and confidence 0.9/0.6/0.3. Integers rather than a nullable field keep the strict schema simple.
- `tool_choice` stays `auto` and the prompt says to call the tool: forced tool choice returns a 400 on Claude Sonnet 5.5, Opus 5.5 and Fable 5.1, and the attribution model is configurable. A response without the tool call counts as malformed (one retry). Content blocks are read by type, since models with adaptive thinking may return thinking blocks first.
- Validation: zod-parse; out-of-range `chunkIndex` → null; unknown `sentenceIndex` dropped; malformed output → one retry, then `attributionStatus: "partial"` with pass-1 results and a warning. Never throws to the user.
- Merge: pass-1 attributions win where present (they are evidence-backed); pass 2 fills the rest.
- Uses a configurable (cheaper/faster) model, default `claude-haiku-5-5`, with **no sampling parameters**: `temperature` other than the default returns a 400 on Haiku 5.5 and other current models. `max_tokens` = min(8192, 1024 + 48 × sentences), leaving room for adaptive thinking.
- Status (`attributionStatus`): `skipped` when attribution is disabled, generation failed or the response is empty; `complete` when the Claude pass succeeded, or was not needed (`auto` with ≥ 50 % quoted), or `never` left no gaps; `partial` when the Claude pass failed or was unavailable but pass 1 attributed something, or `never` left gaps; `failed` when the Claude pass failed and pass 1 attributed nothing.

### 11.4 UI presentation

Each included chunk gets a stable colour from a colour-blind-safe palette (Okabe–Ito, by injection index; ≥ ΔE 15 apart under protan/deutan/tritan simulation). Attributed sentences get that background with `opacity = 0.35 + 0.65 × confidence`, applied as a tint of at most 60 % over the panel so body text keeps ≥ 4.5:1 contrast on every colour; a `[n]` badge and the underline style (solid = direct quote, dashed = inferred by Claude) carry the same information without colour; null attribution → gray text; hover/focus shows chunk source, method and confidence and highlights the chunk in Panel 1. A persistent note reads **"Attribution is approximate — LLMs paraphrase and combine sources."** Summary line: "7/10 sentences attributed · 3 from model knowledge".

---

## 12. Cross-cutting concerns

### 12.1 Configuration

Precedence: CLI flags → env vars → `rag-inspector.config.json` → defaults. Validated with zod at startup; invalid config fails fast with a readable message.

| Key | Env | Default |
|---|---|---|
| Port / host | `RPI_PORT` / `RPI_HOST` | `3333` / `127.0.0.1` |
| Claude API key | `ANTHROPIC_API_KEY` | required for generation |
| Generation model | `RPI_MODEL` | `claude-sonnet-5-5` (spec named `claude-sonnet-4-6`; any valid model id works) |
| Attribution model | `RPI_ATTRIBUTION_MODEL` | `claude-haiku-5-5` |
| Embedding provider | `RPI_EMBEDDINGS` + `VOYAGE_API_KEY` / `OPENAI_API_KEY` | `voyage:voyage-3.5` |
| Adapters | config file `adapters[]` | sample in-memory adapter on `fixtures/sample.json` |
| Cache dir | `RPI_CACHE_DIR` | `.rag-inspector` |
| Timeouts | `RPI_*_TIMEOUT_MS` | search 15 s, generation 120 s, attribution 60 s |
| Logging | `LOG_LEVEL`, `RPI_LOG_CONTENT` | `info`; content off |
| Remote access | `--allow-remote`, `allowedHosts` / `RPI_ALLOWED_HOSTS` | off; loopback names only |

### 12.2 Security

This is a local tool that handles **customer data and credentials**; treat it accordingly.

- Server binds to `127.0.0.1` by default; binding elsewhere requires an explicit flag and logs a warning.
- CORS restricted to the Vite dev origin and same-origin build; `Host` header checked against an allowlist to blunt DNS-rebinding attacks from malicious web pages. The allowlist is `localhost`, `127.0.0.1`, `[::1]` (any port), the bind host, and `allowedHosts` / `RPI_ALLOWED_HOSTS`; anything else gets `403 HOST_NOT_ALLOWED` before CORS or any route runs. The body limit applies to every `POST`.
- Secrets (API keys, Supabase keys, connection strings) live server-side only; `/adapters` returns redacted options (`key: "sk-…abcd"`). Secrets never written to logs, payloads, exports or the embedding cache.
- Customer stores accessed read-only; no adapter exposes write operations.
- File adapter: path confinement (§7.5), size limit per file (default 5 MB), extension allowlist. `include` patterns that are absolute or contain `..` are ignored with a warning, since matching is relative to `realpath(root)`.
- Request limits: body ≤ 1 MB, query ≤ 4000 chars, template ≤ 20 000 chars, topK ≤ 50.
- Rendering: all chunk/response text rendered as text nodes (no `dangerouslySetInnerHTML`); Markdown, if added, sanitised. Retrieved chunks are untrusted content and may contain prompt-injection payloads — that is shown to the user, not executed.
- Exports may contain customer data; export dialog states this. Imports are capped at 10 MB and validated against `InspectionPayloadSchema`; a file from another `schemaVersion` is rejected with the version named, and the current view is left unchanged.
- Dependencies: `pnpm audit` in CI; lockfile committed.

### 12.3 Error handling

Typed error hierarchy (`AppError` → `AdapterError`, `EmbeddingError`, `GenerationError`, `ValidationError`) mapped centrally in Hono `onError`. Upstream errors are wrapped with the provider name and a remediation hint (e.g. "Chroma returned 404 for collection 'docs' — check the collection name; available: […]").

### 12.4 Observability

- Structured JSON logs (pino) with `requestId`, stage, duration, adapter, model — never prompt/chunk content at `info` level; `debug` level may include content and is opt-in.
  - `request` — method, path, status, `durationMs`, one per HTTP request.
  - `stage_start` / `stage_end` — for `retrieval`, `prompt`, `generation` and `attribution`, with `durationMs`, `ok`, and counts, ids and codes only (adapter, chunk counts, model, token counts, stop reason, error code, attribution status).
  - `stage_content` — query, chunks, prompt and response for each stage. Written only when `LOG_LEVEL=debug` **and** `RPI_LOG_CONTENT=1`; the logger drops these entries otherwise, whatever the level.
  - Every configured secret value (API keys, secret-looking adapter options) is masked in every log line, JSON response and stream event, so an upstream error that echoes a credential cannot leak it. Credential fields (`apiKey`, `key`, `authorization`, …) are censored by path as well.
- Stage timings in every payload (`metadata.*DurationMs`).
- `/health` reports configured adapters, connection status, API key presence (boolean only).

### 12.5 Performance budgets

| Operation | Budget (p95, local) |
|---|---|
| In-memory search, 10k chunks × 1024 dims | < 50 ms (excluding query embedding) |
| Threshold slider → re-render (100 candidates) | < 16 ms (one frame) |
| Template edit → preview update | < 50 ms, debounced 100 ms |
| File adapter cold index, 200 files, cached | < 2 s |
| `/query` overhead excluding upstream calls | < 100 ms |

How they are measured:

- **Node cases** (search, cold index, `/query` overhead) live in `perf/cases.ts`; `pnpm perf` times each after warm-up runs and reports p50/p95. `pnpm perf --check` (a CI job) fails when a p95 is over its budget or more than 25% (and more than 1 ms) slower than `perf/baseline.json`. Each run also times a fixed CPU workload, and the baseline is scaled by the ratio, so a slower CI machine is not read as a regression. A failing case is re-measured twice and keeps its best p95, so one noisy run does not fail the gate. Refresh the baseline with `pnpm perf --update-baseline` after an intended change.
- **Browser cases** (slider, template preview) are Playwright tests in `e2e/performance.spec.ts` against the production build (`vite preview`); development React is several times slower and would measure the wrong thing.

### 12.6 Accessibility

Panels are landmark regions; slider is a native `<input type="range">` with `aria-valuetext`; a stale (drifted) response is shown in greyscale with a dashed border rather than faded, so it stays readable; axe-core scans the empty, running, success, drifted and error states in Playwright; attribution colour is never the only signal (chunk number badge on hover/focus, underline style); WCAG AA contrast; full keyboard operation of the query → inspect loop.

### 12.7 Packaging and release

- `apps/cli` is the published package, `rag-pipeline-inspector`. Its build bundles `apps/server` and the workspace packages into one ESM file (`dist/cli.js`, esbuild) and copies in the built web UI (`dist/web`), the sample store (`dist/fixtures/sample.json`) and `sql/`. npm dependencies (Hono, the Anthropic SDK, pino, zod, the Chroma and PostgREST clients) stay external and are installed with the package.
- In the package, one server serves the API and the UI: built files from `dist/web` (fingerprinted `/assets/*` cached as immutable), and `index.html` for any other page request that has no file extension (SPA fallback). Other unknown paths get a JSON `404 NOT_FOUND`. A production build of the UI calls its own origin; `vite dev` calls `http://127.0.0.1:3333`.
- `pnpm smoke:pack` (CI job `package`) builds, runs `npm pack`, installs the tarball into an empty prefix, starts the binary from an empty directory and checks `/health`, `/`, a client route, an asset and a zero-config query (TC-REL-003).
- Pushing a `v*` tag runs `.github/workflows/release.yml`: the tag must equal the package version; lint, typecheck, tests, audit and the pack smoke test run; the GitHub release gets the tarball and notes from `CHANGELOG.md` plus generated notes. A tag with a `-` is a pre-release. npm publish runs only when an `NPM_TOKEN` secret exists.

---

## 13. Architectural decisions and spec corrections

| ID | Decision | Rationale |
|---|---|---|
| **D-01** | **Embeddings go through a pluggable `EmbeddingProvider`, default Voyage AI.** | The spec refers to "Claude's embeddings API"; Anthropic does not offer a first-party embeddings endpoint and recommends Voyage AI. The spec also names `text-embedding-3-small` (OpenAI). An abstraction supports both plus local/fake providers, and — crucially — lets the user match the model their store was built with. |
| **D-02** | `normaliseScore` clamps every branch to [0,1], adds `cosine_distance`, and throws on unknown metrics. | Spec version leaves `inner_product` unclamped and passes unknown metrics through un-normalised, breaking the "0–1 regardless of store" guarantee. |
| **D-03** | Chroma scores are treated as **distances** and mapped based on the collection's `hnsw:space`. | Spec states Chroma returns cosine similarity; `collection.query()` returns distances (default space is L2). Treating distance as similarity would invert rankings shown to the user. |
| **D-04** | Supabase RPC called with `match_threshold: -1`, ordering by distance in SQL, cosine similarity clamped (not rescaled) by default. | `> 0` in the spec silently drops negatively-similar rows, hiding rejected candidates; rescaling would make unrelated chunks look 0.5-relevant. |
| **D-05** | Embedding cache key includes provider/model id. | Spec keys by content hash only; changing models would return vectors of the wrong model/dimension. |
| **D-06** | Prompt builder, normaliser, token estimator and histogram live in a shared isomorphic package. | Guarantees client-side previews equal server behaviour (§3.1). |
| **D-07** | Adapters over-fetch `topK × 3` candidates. | Without over-fetch there are no rejected chunks to show and the slider can only remove chunks, never add them. |
| **D-08** | Client-side preview drift is explicitly flagged. | Slider/template edits change the preview without re-generating; presenting the old response beside a new prompt would mislead the diagnosis. |
| **D-09** | Attribution pass 2 uses numbered sentences + tool-use JSON schema. | Removes exact-sentence-reproduction failures and JSON parse failures inherent in the free-text prompt. |
| **D-10** | Pipeline is fail-soft after retrieval. | Diagnosis tool: a payload with chunks + prompt but a generation error is still useful. |
| **D-11** | `/query` returns a single JSON payload; SSE is an additive endpoint. | Keeps the MVP contract simple and testable while allowing progressive rendering later. |
| **D-12** | Session history and compare are client-side (`localStorage`), capped at 10 payloads / ~5 MB. | No server persistence needed; keeps customer data on the engineer's machine. |
| **D-13** | Generation model is configuration, not code. | Model ids change; the spec's id is honoured if configured, default is the current Sonnet. |
| **D-14** | Attribution pass 2 sends no `temperature` and uses `tool_choice: auto` with a strict tool, retrying once when the tool is not called. | The backlog asked for temperature 0 and a forced tool call. Current models reject both (Haiku 5.5 rejects non-default sampling parameters; Sonnet/Opus 5.5 reject forced tool choice), so the call would 400 on the default model. The strict schema keeps the output structurally valid. |
| **D-15** | Performance budgets use a small p95 harness (`perf/`) rather than `vitest bench`. | The test plan named Vitest bench, but it reports mean and p99 rather than the p95 the budgets are written in, and has no machine-independent baseline. The harness reports p95, scales baselines by a calibration loop and re-measures before failing. |

---

## 14. Testing strategy (summary)

Full plan with cases linked to backlog epics/features/tasks: [`test-plan.json`](./test-plan.json).

| Level | Tooling | Focus |
|---|---|---|
| Unit | Vitest | Normaliser, histogram, prompt builder, tokens, sentences, chunker, substring pass, cache, schemas |
| Contract | Vitest, parameterised | Every adapter against the invariants in §6.1 |
| Integration | Vitest + Testcontainers (Chroma, Postgres+pgvector) + MSW/nock for Claude & embeddings | Pipeline end-to-end on server, error mapping, fail-soft |
| Component | Vitest + React Testing Library | Panels, slider, histogram, template editor, attribution rendering |
| E2E | Playwright against server with `FakeEmbeddingProvider` + recorded Claude responses | Golden diagnostic journeys from spec §5.3 |
| Non-functional | Vitest bench, axe-core, `pnpm audit`, manual security checklist | Budgets in §12.5, a11y §12.6, security §12.2 |
| Live smoke (manual / nightly, opt-in) | Real Claude + Voyage keys | Catches upstream API drift |

Determinism: all automated tests run with no network and no API keys, using fake embeddings and fixture responses.

---

## 15. Delivery mapping

| Evening | Scope (backlog epics) | Commit |
|---|---|---|
| 1 | EP-01 foundation, EP-02 server, EP-03 in-memory adapter, EP-06 prompt builder, EP-07 generation, EP-09 shell + basic panels | `feat: server scaffold, three-panel React UI, in-memory adapter` |
| 2 | EP-03 Chroma + Supabase, EP-05 normalisation/histogram/threshold/rejected, EP-06 token estimation | `feat: Chroma and Supabase adapters with threshold controls and score histogram` |
| 3 | EP-04 embeddings + cache, EP-03 file adapter, EP-08 attribution, EP-09 attribution rendering + template editor | `feat: file directory adapter with caching, chunk attribution, and prompt template editor` |
| 4 (optional) | EP-10 compare, history, export | `feat: comparison mode, session history and JSON export` |
| Ongoing | EP-11 quality/security/observability, EP-12 docs & distribution | — |

---

## 16. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Embedding model mismatch between query and store | High | Garbage retrieval that looks like a tool bug | Dimension check, provider id warnings, docs |
| Attribution perceived as ground truth | Medium | Wrong diagnosis | Confidence opacity, disclaimer, method shown |
| Chroma/Supabase client API changes | Medium | Adapter breaks | Pinned versions, contract tests with containers in CI |
| Upstream latency/rate limits during live demos | Medium | Poor demo | Timeouts, retries, fail-soft, export/import of recorded payloads for offline demo |
| Customer data leakage via logs/exports | Low | High | Redaction, content-free info logs, localhost binding |
| Token estimate inaccurate for non-English/code | High | Misjudged context usage | "≈" labelling, optional exact count endpoint |

## 17. Glossary

- **Candidate** — any chunk returned by the store for a query (accepted or rejected).
- **Accepted chunk** — candidate with `score ≥ threshold`, within `topK`; injected into the prompt.
- **Rejected chunk** — candidate with `score < threshold`; shown, never injected.
- **Drift** — the client preview (threshold/template) differs from the request that produced the displayed response.
- **Attribution** — best-effort mapping of a response sentence to an included chunk, with method and confidence.
