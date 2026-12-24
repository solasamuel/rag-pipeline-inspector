# Issues and resolutions

Problems found while building milestones M4 (history, compare, export) and M5 (release hardening),
what caused them, how they were fixed, and what now guards against them coming back. Open items
are at the end; they include what the design work for milestones M6 and M7 found in the code and
documents of release 0.1.0.

## Product defects

### A credential echoed by an upstream service could leak

- **Found by:** TC-SEC-006 (canary secrets), using a fake upstream that echoes request headers
  in its error body.
- **Cause:** error messages from Claude, Voyage, Supabase and Chroma are passed to the user
  unchanged, so an upstream that echoed a key put it in the run payload, the stream, the export
  file and the logs.
- **Resolution:** every configured secret value (API keys and secret-looking adapter options) is
  masked in every JSON response, every stream event and every log line. Log fields such as
  `authorization` and `apiKey` are also censored by name.
- **Guarded by:** `apps/server/test/logging.test.ts`. Disabling the masking makes it fail.

### `pnpm dev -- --port 4000` was rejected

- **Cause:** pnpm passes the `--` separator through, and the argument parser treated everything
  after it as a positional argument.
- **Resolution:** a leading `--` is dropped before parsing.
- **Guarded by:** `apps/server/test/main.test.ts`.

### Startup crashed with a stack trace when the port was taken

- **Cause:** the server's listen error was never handled.
- **Resolution:** an in-use port, a privileged port or an address that doesn't exist on this
  machine is now a one-line message suggesting `--port`, with exit code 1.
- **Guarded by:** `apps/server/test/main.test.ts`.

### A mistyped flag crashed with a stack trace

- **Resolution:** the parser's error is reported in one line ending "Run with --help for usage".
  `--help` and `--version` were added.
- **Guarded by:** `apps/server/test/main.test.ts`.

### Requests refused by the Host check were not logged

- **Cause:** the request logger ran after the Host allowlist, so a refused request never reached it.
- **Resolution:** the logger (and secret masking) now runs first.
- **Guarded by:** `apps/server/test/security.test.ts`.

### The body limit applied to some endpoints only

- **Resolution:** the 1 MB limit now applies to every `POST`.
- **Guarded by:** TC-SEC-004.

### File-directory `include` patterns could point outside the root

- **Cause:** patterns such as `../**/*.md` matched nothing, so nothing leaked, but they failed
  without saying anything.
- **Resolution:** absolute patterns and patterns containing `..` are ignored with a warning.
  Symlinks out of the root were already blocked.
- **Guarded by:** TC-SEC-009.

### The packaged UI called the wrong address

- **Cause:** the web client defaulted to `http://127.0.0.1:3333`, which is wrong when the CLI
  serves the UI on another port.
- **Resolution:** a production build calls its own origin, and the "cannot reach the API" hint
  matches the packaged app.
- **Guarded by:** `apps/web/test/base-url.test.ts` and `pnpm smoke:pack`.

### A run could send a template edit made less than 100 ms earlier (M4)

- **Cause:** the template editor debounces edits, and clicking Run within the debounce window
  sent the previous template.
- **Resolution:** a pending edit is applied as soon as focus leaves the editor.
- **Guarded by:** a regression test in the template editor tests.

### A page on another site could start a run (M6)

- **Found by:** reading `apps/server/src/app.ts` for the M6 design.
- **Cause:** `POST` routes parsed the body with `c.req.json()` whatever its `Content-Type`, and no
  middleware checked `Origin`. A page on any site could make the browser send a `text/plain`
  `POST /query` to `127.0.0.1:3333`. The `Host` allowlist passed it, because this is not DNS
  rebinding, and CORS only stops the page reading the reply, so the query still ran and used the
  configured keys.
- **Resolution:** a request whose `Origin` is neither the server's own nor in `corsOrigins` gets
  `403 ORIGIN_NOT_ALLOWED`, and a `POST` whose body is not declared as `application/json` gets
  `415`, both before any route runs (FT-13.10, decision D-25). A `POST` with no body, such as
  `/adapters/:id/connect`, needs no `Content-Type`.
- **Guarded by:** TC-RMT-058 and TC-RMT-059 in `apps/server/test/security.test.ts`.

### An option named `tokenEnv` would have been masked, and a short credential would not (M6)

- **Found by:** reading `apps/server/src/redact.ts` for the M6 design.
- **Cause:** the key pattern `/key|secret|token|password|connection/i` matches `tokenEnv`, so
  `GET /adapters` would have masked the variable's *name*, and `secretsOf()` would have scrubbed
  that name from every response and log line. `secretsOf()` also ignores values shorter than 8
  characters, so a short credential would not have been masked at all. Release 0.1.0 had no such
  option, so nothing was wrong in it.
- **Resolution:** option keys ending in `Env` are names, not secrets (TK-13.04.03). Credentials
  added in M6 are read from the environment only and must be at least 16 characters; a shorter one
  is refused at startup with a warning that names the variable, never the value (TK-13.04.02,
  decision D-21). Resolved tokens are in `secretsOf()`, so the scrubber masks them everywhere.
- **Guarded by:** `apps/server/test/redact.test.ts` and TC-RMT-016 to TC-RMT-019 in
  `apps/server/test/remote-config.test.ts`. TC-RMT-020, the end-to-end scan for the token through
  the adapter, is added with the adapter.

## Test and tooling issues

### TC-ATT-005 failed about one run in four

- **Cause:** the timing included JIT compilation, which pushed p95 over 20 ms when the machine
  was busy.
- **Resolution:** the test now does warm-up runs before timing.

### The slider budget was missed on the development server

- **Cause:** Playwright ran against Vite's dev server, which uses development React. The first
  steps, with about 70 chunks accepted, took 15–20 ms against a 16 ms budget.
- **Resolution:** the browser performance tests run against the production build (`vite
  preview`). There the slider's p95 is 1.7 ms and the template preview's is 4.5 ms.

### The slider timing test hung

- **Cause:** two problems:
  - React schedules a programmatic `input` event as a normal task, so polling with microtasks
    starved it.
  - The slider's 0.05 step snapped values such as 0.33, so the expected text never appeared.
- **Resolution:** the test waits with a MutationObserver, and only uses values on the 0.05 grid.

### Benchmark noise would have made a regression gate flaky

- **Cause:** file-system timings varied by up to 45% between runs.
- **Resolution:** `pnpm perf --check` re-measures a failing case twice and keeps its best p95, and
  scales the baseline by a CPU calibration loop so a slower CI machine isn't read as a
  regression. A deliberate slowdown of search was still caught at +122%.

### Vitest bench doesn't report p95

- **Resolution:** a small harness in `perf/` (decision D-15 in [ARCHITECTURE.md](ARCHITECTURE.md)).

### E2E requests watched only `/query` (M4)

- **Cause:** after streaming was added, the UI calls `/query/stream` first.
- **Resolution:** tests match either endpoint.

### Gate runs failed under heavy machine load

- **Cause:** with a load average above 20, Vitest workers failed to start and Playwright's web
  server timed out.
- **Resolution:** none was needed in the code; a rerun passed.

### Layouts squeezed at 1440 × 900, found by the documentation screenshots

- **Cause:** three layouts that the axe scans and the target-size checks could not see. In a
  remote pipeline's dropped section, a chunk's path had no minimum width, so the badges and token
  count beside it left room for one character per line. The compare provider field took the
  5rem width meant for Top K and Threshold. In research mode the report shared the page's fixed
  height with the three panels, which shrank to about 25 px.
- **Resolution:** a chunk header wraps its badges to a new line before the path drops below 12
  characters; the provider field spans its side; the panels keep at least 28rem and the page
  scrolls to the report. TC-HYB-031, TC-LGN-032 and TC-ATK-027 check each at 1440 × 900.

### A keyword-only pipeline connected, then every run failed validation

- **Cause:** the jalingo-v1 profile accepted a stage limit of 0 from the health document, as a
  keyword-only build reports its vector stage, but the shared `StageDescriptorSchema` required a
  limit of at least 1. Connect succeeded and every run's payload then failed the client's schema
  check. The views would also have called the pipeline hybrid retrieval with a vector list of 0.
- **Resolution:** one rule in both places: a limit is a whole number from 0, and 0 means declared
  but not in use. The views leave such a stage out of the stage lists, badges, provenance and stage
  table, and a pipeline with one list in use is described as, for example, keyword-only
  retrieval. The fake remote pipeline serves a keyword-only build (`keywordOnlyRemoteCorpus()`)
  and `fixtures/payloads/remote-keyword-only-600.json` records one of its runs. TC-RMT-062,
  TC-RMT-063, TC-RMT-064 and TC-HYB-032.

### An invalid streamed payload was reported as an interrupted stream

- **Cause:** in `queryStream`, an error thrown while handling a stream event, such as
  `INVALID_RESPONSE` from validating the `done` payload, escaped the parser into the catch around
  the read loop, which discarded it. With no payload, the client then reported
  `STREAM_INTERRUPTED`, hiding the schema issue.
- **Resolution:** errors from handling an event are kept and rethrown with their own code and
  message. A complete event whose data is not JSON is `INVALID_RESPONSE`. Only a body that stops
  early, before `done` or in the middle of an event, is `STREAM_INTERRUPTED`. TC-API-017.

### Budgets the profile accepted but a run could not record

- **Cause:** the jalingo-v1 profile put no upper bound on the health document's
  `default_budget`, `min_budget` and `max_budget`, and accepted a search response's
  `budget_tokens` of 0, while the shared schemas hold every budget a run records to 1..32 000.
  A pipeline with a default budget of 40 000 connected, then every run at the default failed the
  client's payload check; a slider above 32 000 got `400 VALIDATION_ERROR`.
- **Resolution:** the profile applies the same limit. A `max_budget` above 32 000 is clamped, so
  the slider stops there; a `min_budget` or `default_budget` above it fails at connect, naming the
  field; a `budget_tokens` outside 1 to 32 000 fails the run at the profile, naming the range.
  TC-RMT-065 and TC-RMT-066.

### Release 1.0.0 stopped at the dependency audit

- **Cause:** the release workflow runs `pnpm audit --audit-level high`, which found two critical
  and three high advisories, all in development tooling: the vite dev server, eslint's
  `cross-spawn` and jsdom's `parse5`. None reached the published package, whose dependencies
  stay external and install at their latest patched versions. The tag `v1.0.0` was pushed, but no
  release was made.
- **Resolution:** release 1.0.1 updates them. Two easier routes failed. Vite 8.4 allows one dev
  server per project, and the e2e suite starts three, so vite stays on 8.3.8, which has the fix,
  with one version across the workspace: a second vite gave vitest two copies, and jsdom's
  matchers lost their types in one. jsdom 31 needs Node 22.22 or later and failed to start on
  Node 23, so jsdom stays on 29 with `parse5` overridden to 8.1.1, inside its declared range.

## Documentation corrections

The first drafts had errors, now fixed:

- The guides mentioned a **Reconnect** button that the UI doesn't have. They now say what really
  happens: a failed adapter is retried on its next query, and a folder can be re-scanned with
  `POST /adapters/:id/connect`.
- The Chroma score table gave the wrong formulas for the `l2` and `ip` spaces. It now matches
  `normaliseScore`.
- The demo GIF is recorded in offline test mode, where the stand-in for Claude quotes the first
  chunk it is given. The caption says so instead of implying the answer is Claude's.

Corrected in version 1.1 of [ARCHITECTURE.md](ARCHITECTURE.md):

- Section 12.6 said "WCAG AA contrast". The backlog (FT-09.06) and the CHANGELOG commit to WCAG 2.2
  AAA, and the section now says so.
- Section 6.1 left out the third parameter of `search()`, `context?: SearchContext`, which the code
  has.
- Two diagrams did not parse in Mermaid: the system context (parentheses in the label
  `PostgREST rpc()`) and the query flow (a semicolon in the last message). The label is now quoted
  and the semicolon is a comma.

`test/docs.test.ts` now checks four things:

- Links in the README and docs resolve.
- Every CLI flag and environment variable is documented.
- Every error message quoted in troubleshooting exists in the code.
- The license is declared consistently.

## Open items

- **Not run against real APIs:** exact token counts, streaming, and the four live smoke tests
  (TC-LIVE-001 to TC-LIVE-004).
- **Not checked against real stores:** the adapter guides have not been followed against real
  Chroma and Supabase instances (TC-REL-002). Only the quoted messages are checked automatically.
- **Release workflow:** it has never run; it needs a `v*` tag pushed (TC-REL-004). npm publishing
  also needs an `NPM_TOKEN` secret and an available package name.
- **Untagged cases:** four test-plan cases from earlier milestones have no test tagged with their
  id (TC-FND-001, TC-PRM-008, TC-UI-002, TC-UI-011).
- **Development build speed:** the slider is slow on the dev server with about 70 accepted chunks.
  This is fine in production, but chunk cards could be memoised if it gets in the way.
- **Launch content:** the article and community posts (FT-12.03) are not written.
- **Focus ring width is stated two ways:** FT-09.06 in the backlog says "2px focus rings at 3:1";
  the CHANGELOG and ARCHITECTURE.md §12.6 say 3 px. The backlog entry for a shipped epic was left as
  written; the code should be checked and the two brought into line.
- **Suite headers in the test plan are incomplete:** a few suites hold cases at a level or for an
  epic that the suite's own `levels` and `epicIds` do not list (TS-API, TS-PROMPT, TS-UI,
  TS-SECURITY and TS-PERF). The traceability section is generated from the cases and is correct.
