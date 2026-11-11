# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0]

First release.

### Added

- Three-panel inspector: retrieved chunks with scores, the exact prompt sent to Claude, and the
  response with sentence-level attribution back to chunks.
- Vector store adapters: in-memory JSON (with a bundled sample store), Chroma, Supabase pgvector
  and a directory of `.txt`/`.md` files with a content-addressed embedding cache.
- Embedding providers: Voyage AI, OpenAI-compatible endpoints and an offline fake provider.
- Score normalisation across store metrics, a score histogram, rejected candidates and a
  client-side threshold slider that flags drift from the executed run.
- Prompt template editor with live preview, token breakdown and exact token counts from Claude.
- Streaming runs (`POST /query/stream`), session history, side-by-side compare and JSON
  export/import.
- Local-first security: loopback bind by default, `Host` allowlist, CORS limited to the UI,
  request limits, and secret values masked in logs, responses and streams.
- Structured JSON logs with per-stage timings; content logging only at opt-in debug level.
- Performance budgets checked in CI.
- `rag-pipeline-inspector` CLI that serves the UI and API on one port.
