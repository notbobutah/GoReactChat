# lumi-go

A derivative of [`lumi-neo`](../lumi-neo) that keeps the chat behaviour and
replaces the transport and the runtime: **Go backend, gRPC streaming, React
(Next.js) client**.

The difference that motivates the project: in the Next-based stack the chat API
is integrated into the Next app and written in TypeScript. Here the Next app is
a pure client — every byte of chat logic lives in the Go service, and the
browser reaches it over the contract in `proto/`.

It runs **two agents, built the opposite way round**, and the contrast is the
part worth reading (§4, §11). The chat's tool-use loop is hand-written in Go,
because the exact sequencing there is the product. The news watcher owns no loop
at all: one request declares the tools and the loop executes inside **xAI's
Agent Tools**, roughly fifteen web searches per scan, none of them dispatched
here — a hosted agent framework in production, not a plan to adopt one. Its
results reach the browser as a push over a streaming RPC, because a scan takes
about a minute and cannot be returned in a response.

---

## 1. Build environment

### Toolchain

| Tool | Version here | Why it's needed |
|---|---|---|
| Go | 1.26.6 | The backend. Installed at `~/.local/go` (no root needed). |
| buf | 1.72.0 | Compiles and lints protos, drives codegen. Replaces `protoc` — no C++ toolchain. |
| protoc-gen-go | latest | Generates Go message types. |
| protoc-gen-connect-go | latest | Generates the Connect handler + client. |
| protoc-gen-es | 2.14 (npm) | Generates TypeScript types **and** the service descriptor. |
| Node | 24.16.0 | Builds and serves the Next client. |
| npm | 11.13.0 | Client dependency management. |
| Docker | 28.2.2 | Local Postgres via `docker compose`. |
| psql | 16.13 | Applies migrations (through the container). |

Go tools live in `~/go/bin`, the Go SDK in `~/.local/go/bin`. Both are on
`PATH` via `~/.bashrc`:

```bash
export PATH=$PATH:/usr/local/go/bin:$HOME/.local/go/bin:$GOPATH/bin:/snap/bin
```

### Installing from scratch

```bash
# Go SDK (no sudo required)
curl -sSLO https://go.dev/dl/go1.26.6.linux-amd64.tar.gz
tar -C ~/.local -xzf go1.26.6.linux-amd64.tar.gz
export PATH=$PATH:$HOME/.local/go/bin:$HOME/go/bin

# codegen toolchain
go install github.com/bufbuild/buf/cmd/buf@latest
go install google.golang.org/protobuf/cmd/protoc-gen-go@latest
go install connectrpc.com/connect/cmd/protoc-gen-connect-go@latest

# backend + client dependencies
cd server && go mod download && cd ..
cd web && npm install && cd ..
```

Verify the environment before touching code:

```bash
buf lint          # proto contract
make build        # go build ./...
make vet          # go vet ./...
make web-build    # next build (includes a full TypeScript check)
```

### Runtime dependencies

| Dependency | Version | Role |
|---|---|---|
| `connectrpc.com/connect` | v1.20.0 | Serves gRPC + gRPC-Web + Connect from one handler. |
| `github.com/anthropics/anthropic-sdk-go` | v1.63.1 | Streaming model calls. |
| `github.com/jackc/pgx/v5` | v5.10.0 | Postgres driver + pool. |
| `google.golang.org/protobuf` | v1.36.12 | Generated message runtime. |
| `golang.org/x/net` | v0.58.0 | `h2c` — plaintext HTTP/2 for local gRPC clients. |
| `@connectrpc/connect-web` | 2.1.2 | Browser transport (streaming over `fetch`). |
| `@bufbuild/protobuf` | 2.14 | Generated TypeScript runtime. |
| Next.js / React | 16.3.1 / 19.2.8 | Client app (App Router, Tailwind v4). |
| Postgres | 16-alpine | Conversation + message storage. |

### Ports

| Port | Process | Notes |
|---|---|---|
| 8080 | Go service | RPC + `GET /health`. Configurable via `PORT`. |
| 3000 | Next dev server | Origin must appear in `ALLOWED_ORIGINS`. |
| 5433 | Postgres (Docker) | Deliberately not 5432, so it can't collide with a local Postgres. |

---

## 2. Code generation

`proto/lumi/chat/v1/chat.proto` is the single source of truth. `buf.gen.yaml`
fans it out to both languages in one pass:

```
proto/lumi/chat/v1/chat.proto
        │
        ├── protoc-gen-go          ──▶ server/gen/lumi/chat/v1/chat.pb.go
        ├── protoc-gen-connect-go  ──▶ server/gen/lumi/chat/v1/chatv1connect/chat.connect.go
        └── protoc-gen-es          ──▶ web/src/gen/lumi/chat/v1/chat_pb.ts
```

```bash
make generate     # regenerate both sides
make lint-proto   # buf lint
```

Generated code is **committed**, so a fresh clone builds without the codegen
toolchain installed. Never hand-edit anything under `gen/` — change the proto
and regenerate. Because both sides come from the same file, a contract change
that breaks the client is a compile error rather than a runtime surprise.

Connect-ES v2 consumes the protobuf-es output directly, so there is no separate
TypeScript service generator — `ChatService` in `chat_pb.ts` is both the type
and the descriptor `createClient` needs.

`buf.yaml` disables one lint rule, `RPC_RESPONSE_STANDARD_NAME`: `SendMessage`
streams a union of chat events, and naming that `SendMessageResponse` would
describe the RPC shape at the cost of describing what the client receives.

---

## 3. Repository layout

```
lumi-go/
├── proto/lumi/chat/v1/chat.proto   the wire contract
├── buf.yaml  buf.gen.yaml          codegen + lint config
├── data/                           résumé + job description (grounding, §5)
│   └── reference/                  fetched Go docs (gitignored, `make refs`)
├── migrations/                     0001 schema … 0004 prompt-cache columns
├── docker-compose.yml              local Postgres on :5433
├── Makefile                        every workflow command
├── .github/workflows/
│   ├── publish-image.yml           build + push both images to ghcr.io
│   └── deploy-dev.yml              apply deploy/, restart, smoke-test
├── server/
│   ├── Dockerfile                  backend image (build context is the repo root)
│   ├── cmd/lumid/main.go           composition root
│   ├── cmd/pdf2md/main.go          PDF résumé → structured markdown
│   ├── cmd/fetchrefs/main.go       tip.golang.org → cached plain text
│   ├── gen/                        generated (Go)
│   └── internal/
│       ├── config/                 env parsing, fail-fast validation
│       ├── auth/                   Verifier seam + Connect interceptor
│       ├── service/                generated-handler adapter
│       ├── corpus/                 document loading (pdf, eml, md) + prompt
│       ├── rag/                    chunking, embedding, vector search, cache
│       ├── reference/              Go documentation corpus + its own tool
│       ├── chat/                   one turn: session.go, title.go
│       ├── orchestrator/           loop.go, types.go, models.go, ratelimit.go
│       ├── model/                  anthropic.go, echo.go
│       ├── budget/                 service-wide token cap, persisted
│       ├── newsagent/              the xAI agent: request, prompt, schema
│       ├── newswatch/              when a scan may run, and who is told
│       └── store/                  store.go, postgres.go, memory.go
├── deploy/                         Kubernetes manifests (§12)
└── web/
    └── src/
        ├── gen/                    generated (TypeScript)
        ├── lib/chat-client.ts      transport, auth headers, conversation id
        ├── components/chat.tsx     the chat surface
        ├── components/news-panel.tsx  subscribes to the agent's push stream
        └── app/page.tsx
```

---

## 4. Architecture

### Shape

```
browser (Next.js)                          Go service (:8080)
┌──────────────────────┐                  ┌──────────────────────────────────┐
│ components/chat.tsx  │  SendMessage     │ h2c ▸ CORS ▸ connect handler     │
│ lib/chat-client.ts   │ ── Connect ────▶ │   └─ auth.Interceptor            │
│  @connectrpc/        │   HTTP/1.1       │        └─ service.ChatService    │
│  connect-web         │   or HTTP/2      │             ├─ chat.Session      │
│                      │                  │             │    ├─ orchestrator │──▶ Anthropic
│ components/          │  WatchNews       │             │    ├─ model        │    (loop runs HERE)
│ news-panel.tsx       │ ◀── stream ───── │             │    └─ store        │
└──────────────────────┘  (server push)   │             └─ newswatch.Watcher │
                                          │                  └─ newsagent    │──▶ xAI Agent Tools
   other Go services ── native gRPC ────▶ │                                  │    (loop runs THERE)
                                          └──────────────────────────────────┘
```

One `http.Handler` speaks **gRPC, gRPC-Web and Connect** at once. The browser
uses the Connect protocol, which gives real server streaming over `fetch` with
no proxy and no sidecar; a backend service can dial the same address as
ordinary gRPC. `h2c` is wired so a local gRPC client works over plaintext
HTTP/2 — in production TLS terminates upstream.

### Dependency direction

Dependencies point inward, and every arrow crosses an interface:

```
cmd/lumid ─▶ config, auth, service, chat, orchestrator, model, store
service   ─▶ chat, store, auth, gen            (translation only)
chat      ─▶ orchestrator, store
orchestrator ─▶ (nothing internal)             defines StreamingClient, Store is not visible here
model     ─▶ orchestrator                      implements StreamingClient
store     ─▶ (nothing internal)
```

`orchestrator` is the innermost package: it defines the `StreamingClient`
interface and `model` implements it, so the loop never imports a provider SDK.
Swapping Anthropic for another provider is one new file in `model/`.

### Package responsibilities

| Package | Owns | Deliberately does not |
|---|---|---|
| `cmd/lumid` | Composition: read config, build store/client/session, mount the handler, graceful shutdown. | Contain logic — if it isn't wiring, it belongs in a package. |
| `internal/config` | Env parsing and fail-fast validation with a list of what's missing. | Read `.env` files — injection is the process manager's job, so config has one source in production. |
| `internal/auth` | `Verifier` seam, `DevBearerVerifier`, the Connect interceptor, identity-on-context. | Authorize resources — that's the store's scoped SQL. |
| `internal/service` | Proto ⇄ domain translation, argument validation, error→Connect-code mapping. | Business logic. |
| `internal/chat` | One turn end to end, plus auto-titling. | Know about proto or HTTP. |
| `internal/orchestrator` | The streaming tool-use loop, model-client seam, tier→model resolution, rate limiting. | Know about persistence or surfaces. |
| `internal/model` | Provider adaptation: SDK params in, normalized `StreamEvent`s out. | Decide anything about a turn. |
| `internal/store` | Conversation + message persistence, tenant scoping, idempotent creates. | Interpret content. |
| `internal/budget` | The service-wide spend cap: restore at boot, count a billable equivalent, refuse when spent. | Decide what a token costs — the multipliers are the provider's, on `orchestrator.Usage`. |
| `internal/corpus` `internal/rag` `internal/reference` | Loading, chunking, embedding and searching the grounding documents (§5). | Talk to a model — retrieval is a tool the loop calls. |
| `internal/newsagent` | The xAI agent: one request, the prompt, the enforced response schema (§11). | Run a loop. That is the point — the loop executes on xAI. |
| `internal/newswatch` | When a scan may run, one at a time, and fanning the result out to subscribers. | Know about proto or HTTP — the service package adapts it to `WatchNews`. |

### The lifecycle of one turn

`SendMessage` is a server-streaming RPC. Start to finish:

1. **Interceptor** (`auth`) reads `Authorization` (+ `X-Workspace-Id`), verifies it, and puts an `Identity` on the context. Failure → `unauthenticated`, no handler runs.
2. **Handler** (`service`) pulls the verified scope off the context, validates `conversation_id` and "text or attachments", and calls the session with a callback that writes each event to the stream.
3. **Session** (`chat`) loads the conversation or creates it under the verified scope, snapshots whether this is the first message on an untitled thread, then **appends the user message first** so it survives a failed model call.
4. **Auto-titling** starts in a goroutine on the fast tier if this is a first message. The fallback (trimmed first message) always succeeds, so the row is never blank.
5. **History** is loaded and projected into model messages — persisted canvas blocks are display state and are dropped here.
6. **Loop** (`orchestrator`) runs rounds: rate-limit gate → stream from the model, accumulating text and tool calls → no tool calls means done; otherwise execute the tools, emit results, and loop. A `maxToolRounds` cap (8) stops runaway loops.
7. **Translation** turns loop events into surface events: `text_delta`→`token`, `thinking`→`block`, `discard_buffer` passes through, `message_end`→`done`, `error`→`error`. Tool events are silent at the surface.
8. **Title** is awaited just before `done`, so `conversation_titled` and the turn's final paint land together.
9. **Persist** the assistant text plus any blocks — **skipped when the turn errored**, so a blocked or partial response never enters canonical history.

### Wire contract

| RPC | Kind | Purpose |
|---|---|---|
| `SendMessage` | server streaming | One turn. |
| `ListConversations` | unary | Left-rail list, scoped and recency-ordered. |
| `GetMessages` | unary | History replay. |
| `RenameConversation` / `ArchiveConversation` / `DeleteConversation` | unary | Conversation management. |

`ChatEvent` is a `oneof` — a closed union mirroring lumi-neo's `SurfaceEvent`:

| Variant | Client behaviour |
|---|---|
| `token` | Append to the current buffer. |
| `block` | Render a completed canvas block (`kind` + `rendered` markdown + free-form `data`). |
| `discard_buffer` | Drop the current buffer (see the recall guard rail below). |
| `conversation_titled` | Update the rail row's label in place. |
| `error` | Show and stop. |
| `done` | Commit the buffer as a message. |

`BlockEvent.data` is a `google.protobuf.Struct`, so a new block kind ships
without a proto change; only the renderer needs to learn about it.

### Invariants worth protecting

- **Scope comes from auth, never from the request.** `SendMessageRequest` has no user or workspace field by design. Every store query carries the verified triple in its `WHERE`, so a conversation id from another tenant reads as absent and writes affect zero rows. `ErrNotFound` covers "doesn't exist" and "belongs to someone else" identically — the difference is not observable to a caller.
- **The recall guard rail.** When the model calls a recall tool it usually streams a "let me check…" preamble and then restates the same content after the tool returns. The loop emits `discard_buffer`; the client drops its buffer and the session drops it from what gets persisted. A non-trivial preamble (≥20 chars) is preserved as a `thinking` block first, so the reasoning is visible rather than merely deleted.
- **Persist only on a clean end.** An errored turn writes no assistant row.
- **Idempotent conversation creation.** `INSERT … ON CONFLICT DO NOTHING` plus a scoped re-select, so a double-send is harmless and a foreign id can't be probed.
- **Counters can't drift.** `AppendMessage` bumps `message_count`/`last_message_at` and inserts in one transaction; the scoped `UPDATE` returning zero rows *is* the authorization check.
- **The stream has no write timeout.** A turn is long-lived; `ReadHeaderTimeout` and `IdleTimeout` are set, `WriteTimeout` deliberately is not.

### Extension seams

Each is an interface with a real second implementation, so tests never need the network or a database:

| Seam | Production | Alternate | Add next |
|---|---|---|---|
| `auth.Verifier` | — | `DevBearerVerifier` (insecure stub) | Expona-minted panel token verifier. |
| `orchestrator.StreamingClient` | `model.AnthropicClient` | `model.EchoClient` | Another provider. |
| `store.Store` | `PostgresStore` | `MemoryStore` | — |
| `orchestrator.ToolDef` | `search_documents`, `search_go_docs` (when `RAG=on`) | — | Capability tools; `Recall`/`Writes` flags already drive the guard rails. |
| `orchestrator.TokenBudget` | `budget.Counter` (persisted) | `budget.Unlimited` | — |
| `newswatch.Scanner` | `newsagent.Agent` (loop runs on xAI) | fake scanner in tests | Another hosted agent provider. |
| `newswatch.Store` | `store.PostgresStore` | nil — the watcher runs unpersisted | — |

### Two agent implementations, and why they differ

This service runs two agents, deliberately built the opposite way round. The
contrast is the design decision worth reading, not either one on its own.

**The chat loop is hand-written** (`internal/orchestrator/loop.go`). What
matters in a turn here is product behaviour, not generic plumbing: the recall
guard rail, thinking-block emission, persist-only-on-clean-end, tenant scope
threaded through every call. A framework would either duplicate that loop or
force those semantics through someone else's abstraction, and adding a
capability means adding a `ToolDef`, not adopting a runtime. It is also the
half where the exact sequencing is the product — the discard of a preamble
happens at one specific point between a tool returning and the next round
streaming, and that point is not a configuration option.

**The news watcher uses a hosted agent framework** — xAI's Agent Tools (§11).
One request to `/v1/responses` declares the tools; the searching, reading and
iterating then run on xAI's infrastructure, roughly fifteen web searches per
scan, none of them dispatched here. There is no local loop for it, and no extra
service was deployed to get one.

The rule that separates them is ownership of the sequence. Where the order of
operations *is* the product, the loop stays here. Where the work is open-ended
retrieval and only the finished answer matters, running the loop is undifferentiated
effort and someone else's infrastructure does it better — the whole apparatus of
retries, partial state and runaway-iteration limits stops being ours to get right.

What moving the loop away actually costs is worth being precise about, because
it is not nothing: latency stops being controllable (a scan takes about a
minute, so the result cannot be returned in a response and arrives over a
streaming subscription instead), and billing changes shape — per tool call
rather than per token, which is why the service-wide token budget does not bound
it and a frequency limit does. Both consequences are handled in
`internal/newswatch`, and both are consequences of the choice rather than
surprises after it.

If the hand-written side ever outgrows a `for` loop — multi-agent fan-out,
delegation, branching pipelines — the options worth weighing are
`anthropic-sdk-go/toolrunner` (first-party tool loop), `cloudwego/eino` (typed
graph orchestration), or Managed Agents (Anthropic runs the loop and hosts the
sandbox). For tool interop specifically, an MCP client maps onto the existing
`ToolDef` seam without a framework at all.

---

## 5. Grounding: documents and retrieval

The chat is grounded in two documents in `data/` — a résumé and the job
description it is being discussed against — so the conversation is about the
candidate's actual experience against a specific role, not generic advice.

### Ingest

| Format | How it is read |
|---|---|
| `.md` / `.txt` | Read as-is. **Preferred** when several formats share a filename. |
| `.pdf` | Pure-Go text layer extraction (`ledongthuc/pdf`). No system dependency, so it works in the distroless image; a scanned PDF yields nothing and is skipped with a reason. |
| `.eml` | MIME walk preferring `text/plain`, falling back to stripped HTML. Subject/From/Date are kept — the subject usually carries the role title. |

A document's role is inferred from its filename: `resume`/`cv` → résumé,
`.eml` or `job`/`role`/`position`/`posting` → job description, anything else →
supporting context. Deliberately dumb and documented, so the outcome is
predictable.

**Format precedence matters.** `data/` holds both the source PDF and the
markdown converted from it; only the markdown loads, and the PDF is logged as
superseded. Markdown wins because it is the curated copy — the converter writes
it once and a human fixes what the converter got wrong.

```bash
make resume-md PDF=../data/Your-Resume.pdf   # PDF → markdown
```

`cmd/pdf2md` exists because PDF extraction emits one line per *visual* line and
splits again at every styled span — a bold "25+ years" mid-sentence becomes its
own line. The output has no paragraphs and no headings, which chunks terribly.
The converter reflows prose, rebuilds heading levels, and rejoins hyphenated
line breaks. It is **best-effort**: review the output, because a PDF's visual
layout does not always say which bullets belong to which role.

### Retrieval

Documents are chunked (~600 chars, section-aware), embedded **locally**, and
searched in process. The model reaches them through one recall tool,
`search_documents`. Locally the embedder is Ollama (`nomic-embed-text`); in the
cluster it is the vectorlab sidecar (`all-MiniLM-L6-v2`, `EMBEDDER=vectorlab`),
which already runs in the API pod for the playgrounds.

```bash
ollama serve && ollama pull nomic-embed-text   # once
make rag-check                                  # see what retrieval returns
```

| Decision | Reason |
|---|---|
| In-process vector store, not Chroma | ChromaDB has no embedded mode outside Python; from Go it would mean a container. At tens of chunks a linear cosine scan is exact and microseconds — an ANN index would add a dependency and recall error for nothing. Swap the scan behind `Search` if the corpus ever grows past a few thousand chunks. |
| Local embeddings (Ollama, or the vectorlab sidecar) | The résumé is personal data. Local embedding keeps it off a vendor's servers and needs no API key. In the cluster the sidecar does it inside the pod, so there is no Ollama to run. MiniLM is the smaller model (384 dimensions against 768); on `make rag-check`'s seven questions the two models each placed a better passage first on about two, and MiniLM indexed in 13 s against 46 s. |
| Index built after boot | Embedding ~1,350 passages takes minutes on a pod's CPU budget and the API deploys with `Recreate`, so blocking boot on it would be minutes of downtime per deploy. The service starts with the documents inlined and swaps in the retrieval prompt and tools when each index is ready (`chat.Grounding`). |
| Chunks ~600 chars | An embedding averages everything in the passage, so a big chunk answers every query mediocrely. The whole 8.8k-char résumé as one chunk lost every query to the job description; splitting it fixed that. |
| `Recall: true` on the tool | Marks it a silent context loader, so the orchestrator drops the "let me look that up…" preamble and keeps a substantial one as a thinking block (§4). |
| Results balanced across documents | Pure relevance ranking is the wrong objective for a comparison. A posting saturated with "Go" beats a résumé that lists Go once, so "do I have the Go experience they want?" would retrieve only the demand side. Each document gets a quota of the top-k; an explicit `document` filter overrides it. |
| Boilerplate stripped at ingest | A trademark footer that outranks a job requirement is a retrieval bug. Inline-image placeholders, tracking links and legal footers are dropped. |

Retrieval degrades rather than fails. If the embedder is unreachable, the log
says so and the full documents stay inlined in the system prompt — at
this corpus size that is a legitimate fallback, costing tokens rather than
answers. `RAG=off` forces it.

### The project as evidence

This README is itself indexed, as a `project` document alongside the résumé and
job description — so "what has this candidate actually built in Go?" is
answerable from a primary artifact rather than from a résumé bullet. The
codebase it describes is public; a reader can go and check it.

It is loaded from the repo root (`PROJECT_DOC`, default `../README.md`), not
copied into `data/`, so it can never drift from the code it describes.

The distinction the prompt enforces: the résumé is authority on **dates,
employers and titles**; the project document is authority on **what was built
and which decisions were made**. Neither substitutes for the other, and the Go
documentation (below) is authority on neither — it describes the language, not
the candidate.

This also changes retrieval balance: three document kinds now share the top-k
quota, so a fit question sees the résumé, the role, and the delivered work
rather than whichever one happens to share the most vocabulary with the query.

### Go reference documentation

The Go documentation from **tip.golang.org** is fetched, cached, chunked and
embedded into a *second* index, searchable with its own tool, `search_go_docs`:

```bash
make refs        # fetch into data/reference/ (~480 KB of text, 7 documents)
```

| Source | Why it is in the set |
|---|---|
| Language Specification | Normative answer to "what does Go do here?" |
| The Go Memory Model | Concurrency guarantees — the questions that are easiest to get wrong from memory |
| Effective Go | Idiom and rationale |
| Go FAQ | Design reasoning, the "why is it like that" questions |
| Go 1.26 Release Notes | Version-specific behaviour |
| Developing Go Modules | Module and versioning semantics |
| Returning and Handling Errors | Added after a retrieval check: "error wrapping idiom" returned unrelated spec sections, because that idiom lives in the `errors` package docs — and `tip.golang.org/pkg/*` redirects off-site to pkg.go.dev |

**Two indexes, two tools, on purpose.** The reference material is deliberately
*not* in the same index as the résumé. The grounding rule the assistant rests on
is that the résumé is the only authority on what the candidate has done; the Go
docs are authority on what Go does. One blended index would let a passage about
goroutines surface as though it were evidence of experience with them. The tool
description says so explicitly, and so does the prompt.

Fetching is a separate step, not something the server does at boot — a chat
service should not need six external HTTP calls to start, and the content
changes on the order of weeks. `data/reference/` is gitignored: it is fetched
content, reproducible with one command.

> `tip.golang.org` is the **in-development** documentation and can be ahead of
> the released toolchain (the spec currently reports go1.27 while the release
> notes are go1.26). The tool description tells the model to flag that when a
> detail is version-sensitive.

### Embedding cache

Embedding ~1,130 reference passages takes about 15 seconds, and the Go
documentation does not change between restarts — so vectors are cached to
`data/.embeddings/` keyed by content hash **and** model name. Changing
`EMBED_MODEL` misses rather than silently mixing two vector spaces.

| Boot | Time to `listening` |
|---|---|
| Cold (empty cache) | ~15 s |
| Warm | **0.07 s** |

The cache is an optimisation, never load-bearing: an unreadable, stale, or
wrong-model cache file is discarded and re-embedded.

### The prompt is the product

`corpus.GroundingRules` is the part that decides whether this is useful or
dangerous. It is the same principle as the guard rails inherited from lumi-neo:
that codebase blocks an assistant claiming "saved!" with no write behind it,
and this one blocks an assistant claiming experience with no résumé line behind
it. **A fabricated bullet point is worse than a missing one, because the
candidate has to defend it in an interview.** The rules require citing the
source section, forbid inventing employers/titles/dates/metrics, and require
naming real gaps rather than papering over them.

> **Privacy.** `data/` holds a real résumé (name, email, phone) and a real
> recruiter's email. It is committed to the repo, so a public GitHub repo would
> publish both. The container image does **not** include it — the build context
> is `server/` — so mount it at runtime (`-v ./data:/data -e DATA_DIR=/data`)
> rather than baking personal data into a registry.

---

## 6. Data model

```sql
lumi.conversations (id, user_id, workspace_id, project_id, title, status,
                    persona_mode, message_count, last_message_at,
                    created_at, updated_at)
lumi.messages      (id, conversation_id → conversations ON DELETE CASCADE,
                    role, content, metadata jsonb, created_at)
```

Its own schema rather than lumi-neo's `assist.*`: both services can run side by
side without a bug in one writer corrupting the other's live data. The column
shape tracks `assist.assist_conversations` closely enough that a later backfill
is a straight `INSERT … SELECT`. `metadata.blocks` holds the canvas blocks
emitted during a turn, so a reload reproduces the layout the user first saw.

Indexes match the two real queries: `(user_id, workspace_id, last_message_at DESC)`
for the rail, `(conversation_id, created_at)` for replay.

---

## 7. Configuration

Read from the environment only — see `.env.example`.

| Variable | Default | Notes |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `8080` | Bind address. |
| `ALLOWED_ORIGINS` | `http://localhost:3000` | CORS allow-list for the browser client. |
| `AUTH_MODE` | `dev` | **Dev only.** `prod` refuses to boot until the real verifier lands. |
| `DEFAULT_WORKSPACE_ID` | `local-workspace` | Used when a dev request sends no workspace header. |
| `STORE` | `postgres` | `memory` for a throwaway run. |
| `DATABASE_URL` | — | Required when `STORE=postgres`. |
| `MODEL_CLIENT` | `anthropic` | `echo` streams a canned reply; no API key needed. |
| `ANTHROPIC_API_KEY` | — | Required when `MODEL_CLIENT=anthropic`. |
| `STRONG_MODEL` | `claude-opus-5` | Main reasoning tier. |
| `FAST_MODEL` | `claude-haiku-4-5` | Auto-titling and other helpers. |
| `EFFORT` | `medium` | Thinking depth / token spend. Raise to `high`/`xhigh` for harder work. |
| `RATE_LIMIT` / `RATE_LIMIT_WINDOW_SECONDS` | `6` / `60` | Per caller (user × workspace × tier). |
| `GLOBAL_RATE_LIMIT` | `10` | Per window across **all** callers. |
| `TOKEN_BUDGET` | `2000000` | Total tokens the deployment may ever spend, billable-equivalent. `0` disables. |
| `PROMPT_CACHING` | `on` | Cache the tools+system prefix at the provider. `off` disables (§8). |
| `MAX_INPUT_CHARS` | `2000` | Per-message ceiling, rejected before any model call. |
| `MAX_MESSAGES_PER_CONVERSATION` | `40` | Per-thread ceiling. |
| `GROK_API_KEY` | — | xAI credential. **Enables the news agent** (§11) — its tool loop runs on xAI. Unset means no watcher and `WatchNews` reports `Unimplemented`; nothing else is affected. |
| `GROK_BASE_URL` | `https://api.x.ai` | `/v1/responses` is appended. |
| `NEWS_MODEL` | `grok-4.6` | The model with server-side agent tools. |
| `NEWS_INTERVAL_MINUTES` | `240` | Minimum time between scans — the cost control that binds, since a scan bills per tool call rather than per token (§11). |
| `NEWS_TIMEOUT_SECONDS` | `240` | Bounds one scan. |
| `NEWS_MAX_TURNS` / `NEWS_MAX_ITEMS` | `12` / `6` | Rounds of server-side tool use, and digest size. |
| `DATA_DIR` | `../data` | Grounding documents (§5). |
| `PROJECT_DOC` | `../README.md` | Delivered-work document indexed as evidence (§5). Empty disables it. |
| `RAG` | `on` | `off` inlines the documents instead of retrieving them. |
| `EMBEDDER` | `ollama` | `ollama` or `vectorlab` (the sidecar at `VECTORLAB_URL`, `all-MiniLM-L6-v2`). The cache keys on the model, so switching re-embeds. |
| `OLLAMA_HOST` / `EMBED_MODEL` | `http://localhost:11434` / `nomic-embed-text` | Local embedder for retrieval. |
| `EMBED_CACHE_DIR` | `../data/.embeddings` | Persisted vectors. Empty disables caching. |

`.env` holds live credentials and is gitignored — keep it that way, and keep
real values out of `.env.example`.

`AUTH_MODE=dev` is an insecure stub: the bearer token **is** the user id. It
exists so the chat path is runnable before the real verifier lands, and the
service logs a warning at boot.

---

## 8. Limits

The application is a public link funded by one API key, and by design it has no
login — anyone with the URL can use it. The limits are therefore the whole
defence, in three layers: per-request ceilings cap how *large* a single call
can be, rate limiting caps how *fast* calls arrive, and the token budget caps
how *many* tokens exist at all.

### Rate limiting

Two limiters, composed — a request must pass both:

| Limiter | Default | Bounds |
|---|---|---|
| Per caller | 6 / minute | One visitor cannot take the whole allowance |
| Global (all callers pooled) | 10 / minute | Several visitors together still cannot |

With one or two readers the global limit is the one that binds. The per-caller
limiter only starts mattering once real per-visitor identities exist — today
every visitor shares one dev identity, so they share one bucket.

### Per-request ceilings

The site is public and deliberately has no login, so the limits are the defence
— and a budget is only as strong as the largest single request allowed against
it.

| Limit | Default | Stops |
|---|---|---|
| `MAX_INPUT_CHARS` | 2,000 | One pasted wall of text spending a large slice of the budget. Rejected before any model call, counted in runes so a multi-byte language is not penalised for its encoding. |
| `MAX_MESSAGES_PER_CONVERSATION` | 40 | An endless thread. Every turn resends the whole history, so cost per turn grows with length; this bounds the curve without needing to know who the visitor is. |

### Token budget

`TOKEN_BUDGET` is a hard ceiling on input + output tokens for the whole
deployment, across every conversation, for all time.

- **Checked per model call, not per turn.** A tool-using turn makes several
  calls, and the cap should stop the next call rather than only the next turn.
- **Persisted in Postgres** (`lumi.token_usage`, one row per call). A restart —
  or a crash loop, which is when you least want the meter reset — resumes where
  it stopped. Boot fails rather than starting with a zeroed budget if the total
  cannot be read.
- **Counted from the provider's own numbers**, taken off the `message_delta`
  event's cumulative usage, not estimated.
- **Overshoots by at most one call.** The check cannot know a call's cost
  before making it, so treat the cap as "stop starting new work", not an exact
  stop.
- When exhausted, a turn ends with an `error` event carrying
  `budget_exhausted` — distinct from `rate_limited`, because waiting will not
  help.

A failed usage write is logged, not returned: the turn already happened, and
losing the record must not also fail the reader's response. The in-memory total
still counts it for the life of the process.

---

### Prompt caching

The grounding documents are inlined in the system prompt and identical on every
turn, so each turn was paying full price to reprocess the same ~30,000 tokens.
One cache breakpoint on the system block caches the whole stable prefix (tools +
system); only the conversation after it differs.

Measured on this deployment, per turn:

| | input | output | cache write | cache read | billable |
|---|---|---|---|---|---|
| Before | 29,889 | 1,761 | — | — | **31,650** |
| Turn 1 (writes the cache) | 12 | 574 | 29,823 | — | **37,865** |
| Turn 2+ (reads it) | 589 | 779 | — | 29,823 | **4,350** |

A cached read is billed at a tenth, a write at a premium — so the **first turn
of a conversation costs about 20% more** and every turn after it costs about
**86% less**. Break-even is the second turn; a five-turn conversation costs
roughly a third of what it did. That trade is right for this page, where the
suggestion chips exist to invite follow-up questions — but it is a genuine trade,
and a visitor who asks exactly one question and leaves costs slightly more than
before.

`PROMPT_CACHING=off` disables it.

**The accounting had to change with it.** With caching on, the provider reports
cached tokens *separately and excludes them from `input_tokens`* — so the
existing budget, which summed input plus output, would have silently stopped
counting the bulk of every prompt. The cap would have become several times
weaker than it reads as, with nothing appearing wrong. The budget now counts a
billable equivalent (`orchestrator.Usage.BillableInputTokens`), and
`lumi.token_usage` stores the raw components so that figure stays checkable
rather than asserted.

---

## 9. Running

No database, no API key:

```bash
make dev-offline    # backend on :8080, in-memory store, canned replies
make dev-web        # client on :3000
```

Full stack:

```bash
cp .env.example .env                       # fill in ANTHROPIC_API_KEY
cp web/.env.local.example web/.env.local
make db-up && make migrate                 # Postgres on :5433
set -a; source .env; set +a
make dev-server
make dev-web
```

### Make targets

| Target | Does |
|---|---|
| `generate` / `lint-proto` | Regenerate both languages / lint the proto module. |
| `build` / `vet` / `test` | Go build, vet, tests. |
| `db-up` / `db-down` / `migrate` | Local Postgres lifecycle and schema. |
| `dev-server` / `dev-offline` / `dev-web` | Run the backend (Postgres / in-memory) and the client. |
| `web-build` | Production client build, including the TypeScript check. |
| `refs` | Fetch the Go documentation into `data/reference/`. |
| `resume-md` / `rag-check` | PDF → markdown; print what retrieval returns for sample questions. |
| `image` / `image-web` / `image-run` / `image-web-run` / `image-push` / `image-push-multi` | Container build, local run, and registry push (§10). |
| `deploy-dry-run` / `deploy` | Validate or apply `deploy/` against the `dev-next` cluster (§12). |

### Calling it by hand

```bash
# streaming RPC — Connect framing is a 1-byte flag + 4-byte big-endian length
python3 - > /tmp/frame.bin <<'PY'
import json, struct, sys
b = json.dumps({"conversationId": "11111111-1111-1111-1111-111111111111", "text": "hello"}).encode()
sys.stdout.buffer.write(b"\x00" + struct.pack(">I", len(b)) + b)
PY

curl -sN -X POST localhost:8080/lumi.chat.v1.ChatService/SendMessage \
  -H "Content-Type: application/connect+json" \
  -H "Connect-Protocol-Version: 1" \
  -H "Authorization: Bearer rob:acme" \
  --data-binary @/tmp/frame.bin

# unary RPCs take plain JSON
curl -s -X POST localhost:8080/lumi.chat.v1.ChatService/ListConversations \
  -H "Content-Type: application/json" -H "Connect-Protocol-Version: 1" \
  -H "Authorization: Bearer rob:acme" -d '{"limit":10}'
```

---

## 10. Container image

Two images, one per process:

| Image | Dockerfile | Context | Contents |
|---|---|---|---|
| `…/lumid` | `server/Dockerfile` | repository root | static Go binary on distroless + the `data/` corpus + this README |
| `…/web` | `web/Dockerfile` | `web/` | Next.js standalone bundle on `node:alpine` |

```bash
make image                       # backend, this host's architecture
make image-web                   # client
make image-run                   # run the backend: in-memory store, canned replies, :8080
make image-web-run               # run the client read-only, :3000
make image-push TAG=v0.1.0       # single-arch push
make image-push-multi TAG=v0.1.0 # linux/amd64 + linux/arm64 in one manifest
```

Default names: `ghcr.io/notbobutah/goreactchat/{lumid,web}` — lowercased,
because ghcr.io rejects uppercase in image names. Override with `IMAGE=…` /
`WEB_IMAGE=…`. `TAG` defaults to the short commit SHA.

**The backend image builds from the repository root, not from `server/`.** It
was `server/` while the image only had to carry a binary. It no longer does:
this service answers questions about documents, and a container with no `data/`
boots into the generic prompt and quietly stops being the thing it advertises.
The corpus is part of the artifact, so it has to be inside the build context;
`.dockerignore` at the root keeps `web/` and its `node_modules` out, so the
context stays small. `DATA_DIR` and `PROJECT_DOC` are set to absolute paths in
the image, since their defaults are relative to running out of `server/`.

**Build decisions and why:**

| Decision | Reason |
|---|---|
| Multi-stage, `golang:1.26-alpine` → `distroless/static-debian12:nonroot` | ~20 MB image with no shell, no package manager, and nothing to exec into. |
| `CGO_ENABLED=0`, `-trimpath`, `-ldflags "-s -w"` | Static binary that runs on a libc-less base; no absolute build paths in it. |
| `--platform=$BUILDPLATFORM` + `GOARCH=$TARGETARCH` | Go cross-compiles, so an arm64 image costs a second compile rather than a QEMU-emulated build. |
| `ENV HOST=0.0.0.0` | The server binds `127.0.0.1` by default — right for a local run, unreachable inside a container. |
| `USER nonroot` (uid 65532) | No root in the container; nothing in the image is writable by it. |
| No `HEALTHCHECK` | There is no shell or curl to run one. Point the orchestrator's probe at `GET /health`. |
| `-X main.version` | The boot log carries the version, so a running container traces back to its commit. |
| Client image: `output: "standalone"` | Traces the exact files the server needs, so the runtime image ships no `node_modules` tree and no build toolchain. |
| Client image: no `NEXT_PUBLIC_LUMI_URL` at build time | `NEXT_PUBLIC_*` is inlined into the bundle by `next build`. Baking a hostname would mean one image per environment; unset, the client resolves its base URL same-origin. |
| Client image: `public/` and `.next/static` copied in explicitly | The standalone bundle omits both by design — the docs assume a CDN fronts them. Nothing fronts this deployment. |

Configuration is entirely environment-driven (§7), so the same image runs in
every environment:

```bash
docker run --rm -p 8080:8080 \
  -e DATABASE_URL="postgres://…" \
  -e ANTHROPIC_API_KEY="sk-ant-…" \
  -e ALLOWED_ORIGINS="https://app.example.com" \
  ghcr.io/notbobutah/goreactchat/lumid:v0.1.0
```

### Publishing to GitHub Container Registry

`.github/workflows/publish-image.yml` builds and pushes on every push to
`main` and every `v*` tag. It authenticates with the built-in `GITHUB_TOKEN`
(`packages: write`) — no PAT to create or rotate.

| Trigger | Tags produced |
|---|---|
| push to `main` | `main`, `sha-<commit>`, `latest` |
| tag `v1.2.3` | `1.2.3`, `1.2`, `sha-<commit>` |
| pull request | builds only — **never pushes** |

Pull requests deliberately don't push: a fork's token can't write packages, and
an unreviewed branch shouldn't be able to publish a tag someone might pull. The
workflow also runs `go build`, `go vet` and `go test` before building the image,
and attaches a signed provenance attestation to each published digest:

```bash
gh attestation verify oci://ghcr.io/notbobutah/goreactchat/lumid:latest \
  --repo notbobutah/GoReactChat
```

**First publish:** the package is created private and inherits the repository's
permissions. To let other machines pull it anonymously, set the package to
public once under *Packages → lumid → Package settings* on GitHub.

Pushing by hand (CI is the normal path):

```bash
make ghcr-login                  # uses the gh CLI's token
# or: echo $CR_PAT | docker login ghcr.io -u <user> --password-stdin
#     with a classic PAT carrying write:packages
make image-push-multi TAG=v0.1.0
```

The workflow runs as two jobs, `backend` and `web`, so a Go change and a client
change don't wait on each other and a failure names which half broke. The client
job type-checks and lints before building; the backend job runs `go build`,
`go vet` and `go test`.

---

## 11. The news agent

A second agent lives beside the chat: it watches Go, gRPC and Protobuf for
releases, advisories and accepted proposals, and pushes what it finds to the UI.

**Its loop does not run here.** The usual shape for this is a local agent
framework — you own a loop that calls a model, reads the tool calls it asks for,
executes the searches, feeds results back, and repeats. That loop is most of the
code and all of the operational risk. xAI's Agent Tools move it server-side:
one request to `/v1/responses` declares which tools the model may use, and the
searching, reading and iterating happen on their infrastructure. A scan here
routinely runs a dozen or more web searches; this process dispatches none of
them.

What is left is the part that is genuinely ours, and it is the interesting part:

| Ours | Where | Why |
|---|---|---|
| What to ask for | `internal/newsagent/prompt.go` | What counts as news, primary sources over articles, and the standing rule that every claim carries a link somebody can open. An unverifiable claim presented as news is the one failure mode of a research agent that matters. |
| What shape the answer takes | the same file | A `strict` JSON schema, enforced by the provider — the digest arrives parseable or not at all. No prose to strip, no partial JSON to repair. |
| When it may run | `internal/newswatch` | Cost control. See below. |
| Who hears about it | `WatchNews`, a server-streaming RPC | A scan takes about a minute, which is far too long to hold a request open for. The result has to arrive as a notification. |

### Notification, not polling

`rpc WatchNews(WatchNewsRequest) returns (stream NewsEvent)`. The client
subscribes and the server pushes: the current state on connect, a state change
when a scan starts, the digest when it lands, an error if it fails. The first
event on any stream is always a snapshot, so a client that connects mid-scan or
hours later renders immediately instead of waiting for the next change.

The browser side (`web/src/components/news-panel.tsx`) reconnects with capped
backoff. A subscription is open-ended and the ingress closes an idle connection
at ten minutes, so the stream ending is the normal case, not a failure —
without reconnection the panel silently stops updating and looks fine while
being wrong.

### What bounds the spend

The token budget (§8) does not, and that is the point worth understanding: a
scan is billed per server-side tool call, and the tokens barely move the number.
So the controls are about *frequency*, not size:

- **It scans only while somebody is subscribed.** An unopened page costs nothing.
- **At most one scan per `NEWS_INTERVAL_MINUTES`** (four hours in production —
  at most six scans a day regardless of traffic).
- **Exactly one scan at a time**, however many people are watching. Ten
  simultaneous visitors cost one scan.
- **The last digest is persisted**, so a restart restores instead of rescanning.
  Without that, a crash loop is a scan loop.
- **A failed scan starts the interval too.** Restarting it only on success would
  retry a broken provider on every page load, which is the expensive way to
  discover an outage.

The digest carries its own `tool_calls` and token count, and the UI displays
them. An autonomous agent whose cost is invisible is one nobody notices running
away.

Measured on a real scan: ~15 web searches, ~128k tokens, about a minute of wall
clock.

### Configuration

`GROK_API_KEY` enables it. With no key there is no watcher, `WatchNews` reports
`Unimplemented`, and the panel renders nothing — the rest of the service is
unaffected. `NEWS_MODEL`, `NEWS_INTERVAL_MINUTES`, `NEWS_TIMEOUT_SECONDS`,
`NEWS_MAX_TURNS` and `NEWS_MAX_ITEMS` tune the rest (§7).

---

## 12. Deployment

Deployed to the **`dev-next`** namespace at **https://rob.expona.ai**.
`deploy/` holds the manifests and is the single source of truth — CI applies
them, nothing is patched in place, and there is no second copy in the
infrastructure repository to drift away from this one. `deploy/README.md` has
the bootstrap steps and the operational detail; this section is the shape.

```
                   rob.expona.ai (nginx ingress, cert-manager TLS)
                                │
           ┌────────────────────┴────────────────────┐
   /lumi.chat.v1.ChatService                        /
   /health                                          │
           │                                        │
     lumi-go-api:8080                        lumi-go-web:3000
     (Go, ConnectRPC over h2c)               (Next.js standalone)
           │
           └──── Neon Postgres (external, TLS)
```

One host, split by path. The browser loads the page and then streams from the
Connect endpoint on the **same origin**: no CORS preflight in front of every
turn, one certificate, and a client image with no hostname compiled into it.
TLS terminates at the ingress, which is why the Go server speaks h2c.

| Concern | Decision | Reason |
|---|---|---|
| Replicas (API) | 1, `strategy: Recreate` | The rate limiter and the in-memory half of the token budget are per-process. A second pod hands out the full per-minute allowance independently, so the global cap silently doubles — and a rolling update does exactly that for the length of the rollout. Scaling out means moving the limiter behind Redis first (§8). |
| Auth | none, `AUTH_MODE=dev` | It is a résumé; a login in front of it defeats the purpose. The limits in `deploy/configmap.yaml` are what stands in for authentication (§8) — treat them as the security boundary, not as tuning. |
| Retrieval | `RAG=on`, `EMBEDDER=vectorlab` | Embedded by the vectorlab sidecar inside the pod (there is no Ollama here). The index builds after boot, so the service is up at once with the documents inlined; `search_documents` arrives about a minute later and `search_go_docs` a few minutes after that. The image build fetches the Go documentation, which is gitignored (§5). |
| Filesystem | read-only root, both pods | Nothing is written at runtime. The client gets one `emptyDir` at `.next/cache`, which `next/image` needs to optimize the sidebar image. |
| Streaming | `proxy-buffering: "off"` on the ingress | With buffering on, nginx holds the response until the handler finishes: the stream still works, it just stops being a stream. |
| Secrets | created imperatively, never in a file | The repository is public. `deploy/secret.example.yaml` is a template that documents the two keys and deliberately contains neither. |

### The manifests are the Kubernetes evidence

Everything below is committed and readable in the repository — this is not a
description of infrastructure kept somewhere private. Each file is a small,
reviewable artifact, and each carries the reasoning for its non-obvious choices
in comments rather than in someone's memory:

| File | What it is | What it demonstrates |
|---|---|---|
| `deploy/api.yaml` | Go backend Deployment + Service | Hardened pod: `runAsNonRoot` (uid 65532), `readOnlyRootFilesystem`, all capabilities dropped, `seccompProfile: RuntimeDefault`. Requests *and* limits set. Readiness, liveness and startup probes, the last sized for a boot that loads a corpus and reads a persisted counter. Single replica with `strategy: Recreate`, for a stated reason. |
| `deploy/web.yaml` | Next.js Deployment + Service | Same hardening, plus the one `emptyDir` a read-only root actually requires — `next/image` writes optimized output to `.next/cache`, so without it the page 500s. |
| `deploy/ingress.yaml` | nginx Ingress + cert-manager Certificate | Path-based split of one host across two backends, TLS terminated at the edge with an automatically issued certificate, and `proxy-buffering: "off"` — the annotation without which a server-streaming RPC silently stops being a stream. |
| `deploy/configmap.yaml` | Non-secret runtime config | The limits that stand in for authentication on a public deployment, each with the reasoning attached. |
| `deploy/secret.example.yaml` | Secret template | Documents the required keys and deliberately contains none of their values, with the imperative commands to create the real one. The repository is public. |
| `deploy/README.md` | Operator documentation | Bootstrap order, what is shared with the rest of the namespace, and the constraints someone changing this needs to know first. |
| `.github/workflows/deploy-dev.yml` | Continuous deployment | Applies the manifests, restarts both rollouts, waits for them, then smoke-tests `/health` and `/` *through the ingress* — because a ready pod proves a process started, not that the deployment is reachable. |
| `migrations/*.sql` | Schema | Idempotent and applied in filename order, by `make migrate` locally or `make migrate-remote` against a hosted database. |

```bash
make deploy-dry-run   # server-side validation against the real API server
make deploy           # apply + restart both rollouts + wait
```

`.github/workflows/deploy-dev.yml` does the same on every green build of `main`,
then smoke-tests `/health` and `/` through the ingress. Both deployments track
`:latest`, a tag that never changes — so `apply` alone tells Kubernetes nothing
and the rollout restart is what gives `imagePullPolicy: Always` something to act
on. It needs one repository secret, `KUBE_CONFIG_DEV` (base64 kubeconfig).

---

## 13. Relationship to lumi-neo

| lumi-neo (TypeScript) | lumi-go (Go) |
|---|---|
| WebSocket frames (`send`, `rename_conversation`, …) | RPCs on `ChatService` |
| `SurfaceEvent` union | `ChatEvent` oneof |
| `src/orchestrator/streaming-loop.ts` | `internal/orchestrator/loop.go` |
| `src/surface/session.ts` | `internal/chat/session.go` |
| `src/memory/conversation-store.ts` | `internal/store` |
| `src/gateway/auth.ts` | `internal/auth` |
| `assist.assist_conversations` | `lumi.conversations` |

**Deliberately absent for now**, with their seams already in place: capability
tools, memory recall and post-turn extraction, entity context, canvas emission
tools (`emit_brief`, `emit_picker`), generation callbacks, and the activity
rail. Real token verification replaces `DevBearerVerifier`; Go tests for the
loop's guard rails and the store's tenant isolation are the next thing to add.
