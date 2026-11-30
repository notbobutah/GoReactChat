// Command lumid is the lumi-go chat backend.
//
// It serves one Connect handler that speaks gRPC, gRPC-Web and the Connect
// protocol on a single port: the browser talks Connect (server streaming over
// fetch, no proxy), other backend services can dial it as native gRPC.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"connectrpc.com/connect"
	"golang.org/x/net/http2"
	"golang.org/x/net/http2/h2c"

	"github.com/expona-ai/lumi-go/server/gen/lumi/chat/v1/chatv1connect"
	"github.com/expona-ai/lumi-go/server/internal/auth"
	"github.com/expona-ai/lumi-go/server/internal/budget"
	"github.com/expona-ai/lumi-go/server/internal/chat"
	"github.com/expona-ai/lumi-go/server/internal/config"
	"github.com/expona-ai/lumi-go/server/internal/corpus"
	"github.com/expona-ai/lumi-go/server/internal/model"
	"github.com/expona-ai/lumi-go/server/internal/newsagent"
	"github.com/expona-ai/lumi-go/server/internal/newswatch"
	"github.com/expona-ai/lumi-go/server/internal/orchestrator"
	"github.com/expona-ai/lumi-go/server/internal/rag"
	"github.com/expona-ai/lumi-go/server/internal/reference"
	"github.com/expona-ai/lumi-go/server/internal/service"
	"github.com/expona-ai/lumi-go/server/internal/store"
	"github.com/expona-ai/lumi-go/server/internal/vectors"
	"github.com/expona-ai/lumi-go/server/internal/video"
)

// version is stamped at build time (-ldflags "-X main.version=…") and logged at
// boot, so a running container can be traced back to the commit that built it.
var version = "dev"

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	if err := run(logger); err != nil {
		logger.Error("fatal", "error", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// --- store ---------------------------------------------------------------
	var st store.Store
	switch cfg.StoreKind {
	case "memory":
		logger.Warn("STORE=memory — conversations are lost on restart; not a production configuration")
		st = store.NewMemoryStore()
	default:
		pg, err := store.NewPostgresStore(ctx, cfg.DatabaseURL)
		if err != nil {
			return err
		}
		st = pg
	}
	defer st.Close()

	// --- model client --------------------------------------------------------
	modelConfig := orchestrator.ModelConfig{Strong: cfg.StrongModel, Fast: cfg.FastModel}
	var client orchestrator.StreamingClient
	if cfg.ModelClient == "echo" {
		logger.Warn("MODEL_CLIENT=echo — replies are canned; no model is called")
		client = &model.EchoClient{Delay: 25 * time.Millisecond}
	} else {
		client = model.NewAnthropicClient(cfg.AnthropicKey, cfg.Effort)
	}

	// Two limiters: one per caller so a single visitor cannot take the whole
	// allowance, and one shared so several visitors together still cannot. With
	// one or two readers the global limit is the one that binds.
	rateLimiter := orchestrator.NewCompositeRateLimiter(
		orchestrator.NewWindowRateLimiter(cfg.RateLimit, cfg.RateLimitWin),
		orchestrator.NewFixedKeyRateLimiter(
			orchestrator.NewWindowRateLimiter(cfg.GlobalRateLimit, cfg.RateLimitWin)),
	)

	// Service-wide spend ceiling. Rate limiting bounds how fast tokens go; this
	// bounds how many exist. Persisted through the store when there is one, so a
	// restart cannot hand out a fresh budget.
	var budgetStore budget.Store
	if pg, ok := st.(*store.PostgresStore); ok {
		budgetStore = pg
	}
	tokens, err := budget.New(ctx, cfg.TokenBudget, budgetStore, logger)
	if err != nil {
		return err
	}
	if used, limit := tokens.Used(); limit > 0 {
		logger.Info("token budget", "used", used, "limit", limit,
			"remaining", limit-used, "persisted", budgetStore != nil)
	} else {
		logger.Warn("TOKEN_BUDGET is unset — total spend is uncapped")
	}

	// --- grounding documents -------------------------------------------------
	// The résumé and job description are small and relevant to every turn, so
	// they are inlined in the system prompt rather than fetched by a tool. A
	// missing data directory is not fatal — the service falls back to the
	// generic prompt so an offline run and a container with nothing mounted
	// both still work.
	docs, skipped, err := corpus.Load(cfg.DataDir)
	if err != nil {
		return err
	}
	for _, s := range skipped {
		logger.Warn("skipped document", "detail", s, "dir", cfg.DataDir)
	}
	// The project README is evidence of delivered work, indexed with the
	// candidate's documents rather than with the external reference material:
	// unlike the Go docs, it describes something this candidate actually built.
	if doc, err := corpus.LoadFile(cfg.ProjectDoc, corpus.KindProject,
		"lumi-go README (codebase the candidate designed and shipped)"); err != nil {
		logger.Warn("project document unreadable — continuing without it",
			"path", cfg.ProjectDoc, "error", err)
	} else if doc != nil {
		docs.Add(*doc)
	}

	if docs.Empty() {
		logger.Warn("no grounding documents loaded — using the generic assistant prompt",
			"data_dir", cfg.DataDir)
	} else {
		logger.Info("grounding documents loaded", "data_dir", cfg.DataDir, "documents", docs.Summary())
	}

	// --- retrieval -----------------------------------------------------------
	// Documents are chunked, embedded locally, and searched in process. Nothing
	// leaves the machine (or, in the cluster, the pod): the résumé is personal
	// data, and a local embedder keeps it off a vendor's servers. Locally that
	// is Ollama; in the cluster it is the vectorlab sidecar (EMBEDDER).
	//
	// The service starts with the documents inlined in the system prompt and
	// builds the index in the background, swapping in the retrieval prompt and
	// search tools when it is ready (chat.Grounding). Embedding ~1,350 passages
	// takes minutes on the pod's CPU budget, and the deployment is Recreate, so
	// waiting for it at boot would be minutes of downtime on every deploy.
	// Inlining is a legitimate fallback, not a degraded one — the corpus is
	// small enough that it costs tokens, not answers — and it is also where
	// the service stays if the embedder never becomes reachable.
	grounding := chat.NewGrounding(docs.SystemPrompt(), nil)
	if cfg.RAGEnabled && !docs.Empty() {
		go buildRetrieval(ctx, cfg, docs, grounding, logger)
	}

	deps := chat.Deps{
		Store:       st,
		Client:      client,
		RateLimiter: rateLimiter,
		ModelConfig: modelConfig,
		Budget:      tokens,
		MaxMessages: cfg.MaxMessagesPerConversation,
		Grounding:   grounding,
		// The grounding documents are inlined in the system prompt and identical
		// on every turn, so without this each turn pays full price to reprocess
		// the same tens of thousands of tokens.
		CacheSystemPrompt: cfg.PromptCaching,
		Logger:            logger,
	}
	// The echo client would "title" a conversation with its own canned reply.
	// Leaving the generator unwired falls back to the trimmed first message,
	// which is what the rail should show in a dev run.
	if cfg.ModelClient != "echo" {
		deps.TitleGenerator = chat.NewTitleGenerator(client, rateLimiter, modelConfig)
	}
	session := chat.NewSession(deps)

	// --- auth ----------------------------------------------------------------
	// Dev verifier: the bearer token IS the user id. The seam is what matters —
	// the real verifier drops in here without touching anything downstream.
	logger.Warn("AUTH_MODE=dev — the bearer token is trusted as the user id; never run this outside local development")
	verifier := &auth.DevBearerVerifier{DefaultWorkspaceID: cfg.DefaultWorkspaceID}

	// --- news watcher --------------------------------------------------------
	// A research agent whose tool loop runs on xAI's servers: one request
	// declares the tools, and the searching, reading and iterating happen there.
	// Nothing here orchestrates it, which is why an agent needs no new service.
	//
	// Optional. No key means no watcher, and WatchNews reports Unimplemented —
	// a deployment without an xAI account still boots and still chats.
	chatSvc := service.NewChatService(st, session, logger, cfg.MaxInputChars)
	if cfg.GrokAPIKey == "" {
		logger.Info("news watcher disabled — GROK_API_KEY is unset")
	} else {
		agent := newsagent.New(cfg.GrokAPIKey)
		agent.Model = cfg.NewsModel
		agent.Endpoint = strings.TrimRight(cfg.GrokBaseURL, "/") + "/v1/responses"
		agent.MaxTurns = cfg.NewsMaxTurns
		agent.MaxItems = cfg.NewsMaxItems
		agent.HTTP = &http.Client{Timeout: cfg.NewsTimeout + 30*time.Second}

		// Only the Postgres store persists digests. On the memory store the
		// watcher still runs; it just rescans on every restart, which is
		// acceptable locally and would not be in production.
		var digestStore newswatch.Store
		if ps, ok := st.(*store.PostgresStore); ok {
			digestStore = ps
		}

		watcher := newswatch.New(ctx, newswatch.Options{
			Scanner:  agent,
			Store:    digestStore,
			Interval: cfg.NewsInterval,
			Timeout:  cfg.NewsTimeout,
			Logger:   logger,
		})
		chatSvc = chatSvc.WithNewsWatcher(watcher)
		logger.Info("news watcher enabled",
			"model", agent.Model, "interval", cfg.NewsInterval,
			"max_turns", agent.MaxTurns, "persisted", digestStore != nil)
	}

	// --- video portfolio -----------------------------------------------------
	// Optional. Without a bucket or keys the routes answer 503; boot never
	// depends on the object store.
	videoCatalog, err := video.EmbeddedCatalog()
	if err != nil {
		// Without the catalog, hidden videos would be listed. Serve none instead.
		logger.Error("video catalog unreadable — disabling the portfolio", "error", err)
		cfg.VideoS3Bucket = ""
	}
	videos := video.New(video.Options{
		Endpoint:  cfg.VideoS3Endpoint,
		Region:    cfg.VideoS3Region,
		Bucket:    cfg.VideoS3Bucket,
		Prefix:    cfg.VideoS3Prefix,
		AccessKey: cfg.VideoS3AccessKey,
		SecretKey: cfg.VideoS3SecretKey,
		CacheTTL:  cfg.VideoCacheTTL,
		Catalog:   videoCatalog,
		Logger:    logger,
	})

	// --- vector playground ---------------------------------------------------
	// Optional, like the videos: without VECTORLAB_URL the routes answer 503.
	// The sidecar may still be loading its model when this boots; the proxy
	// reports 503 until it answers, so there is no ordering to enforce.
	vectorLab := vectors.New(vectors.Options{BaseURL: cfg.VectorlabURL, Logger: logger})
	if vectorLab.Enabled() {
		logger.Info("vector playground enabled", "vectorlab", cfg.VectorlabURL)
	}

	// --- http ----------------------------------------------------------------
	mux := http.NewServeMux()
	path, handler := chatv1connect.NewChatServiceHandler(
		chatSvc,
		connect.WithInterceptors(auth.NewInterceptor(verifier)),
	)
	mux.Handle(path, handler)
	videos.Register(mux)
	vectorLab.Register(mux)

	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	srv := &http.Server{
		Addr: cfg.Addr(),
		// h2c so a local gRPC client can reach us over plaintext HTTP/2 while
		// the browser uses HTTP/1.1. In production TLS terminates upstream.
		Handler:           h2c.NewHandler(withCORS(mux, cfg.AllowedOrigins), &http2.Server{}),
		ReadHeaderTimeout: 10 * time.Second,
		// No WriteTimeout: a turn is a long-lived stream and would be cut off.
		IdleTimeout: 120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("listening",
			"version", version, "addr", cfg.Addr(), "rpc_path", path,
			"store", cfg.StoreKind, "model_client", cfg.ModelClient,
			"rate_limit_per_user", cfg.RateLimit, "rate_limit_global", cfg.GlobalRateLimit,
			"max_input_chars", cfg.MaxInputChars,
			"max_messages_per_conversation", cfg.MaxMessagesPerConversation,
			"strong_model", cfg.StrongModel, "effort", cfg.Effort)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		logger.Info("shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
}

// withCORS lets the Next.js dev server (a different origin) call the service
// from the browser. Connect sends its own protocol headers, so the allow-list
// has to name them explicitly; Grpc-Status/Grpc-Message must be exposed or the
// client can't read an error.
func withCORS(next http.Handler, origins []string) http.Handler {
	allowed := make(map[string]struct{}, len(origins))
	for _, o := range origins {
		allowed[o] = struct{}{}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if _, ok := allowed[origin]; ok {
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Set("Vary", "Origin")
			h.Set("Access-Control-Allow-Credentials", "true")
			h.Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
			h.Set("Access-Control-Allow-Headers", strings.Join([]string{
				"Content-Type", "Authorization",
				"Connect-Protocol-Version", "Connect-Timeout-Ms", "Connect-Accept-Encoding", "Connect-Content-Encoding",
				"Grpc-Timeout", "X-Grpc-Web", "X-User-Agent",
				"X-Workspace-Id", "X-Lumi-Surface",
			}, ", "))
			h.Set("Access-Control-Expose-Headers", strings.Join([]string{
				"Grpc-Status", "Grpc-Message", "Grpc-Status-Details-Bin",
				"Connect-Content-Encoding", "Connect-Accept-Encoding",
			}, ", "))
			h.Set("Access-Control-Max-Age", "86400")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// buildRetrieval indexes the documents, then the Go reference material, and
// swaps each into grounding as it becomes searchable. On any failure the
// service keeps what it has, which at worst is the inlined documents.
func buildRetrieval(ctx context.Context, cfg *config.Config, docs *corpus.Corpus, grounding *chat.Grounding, logger *slog.Logger) {
	inner, host, hint := pickEmbedder(cfg)
	// Vectors are cached on disk between runs where the filesystem allows it.
	// The Go documentation is a thousand-odd passages that never change between
	// restarts; without this, every boot re-embeds them for nothing.
	cache := rag.LoadEmbeddingCache(cfg.EmbedCacheDir, inner.Model())
	embedder := &rag.CachedEmbedder{Inner: inner, Cache: cache}
	save := func() {
		if err := cache.Save(); err != nil {
			logger.Warn("embedding cache not saved — next boot will re-embed", "error", err)
		}
	}

	logger.Info("retrieval index building in the background — documents are inlined until it is ready",
		"embedder", cfg.Embedder, "host", host)
	if err := inner.Available(ctx); err != nil {
		logger.Warn("retrieval disabled — the documents stay inlined in the prompt", "error", err, "hint", hint)
		return
	}

	start := time.Now()
	indexCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	index, err := rag.Index(indexCtx, docs, embedder)
	cancel()
	switch {
	case err != nil:
		logger.Warn("indexing failed — the documents stay inlined in the prompt", "error", err)
		return
	case index.Empty():
		logger.Warn("index is empty — the documents stay inlined in the prompt")
		return
	}
	tools := []orchestrator.ToolDef{rag.SearchTool(index)}
	grounding.Set(rag.SystemPrompt(docs, index, ""), tools)
	save()
	logger.Info("retrieval index built", "chunks", index.Len(), "embedder", cfg.Embedder,
		"embed_model", inner.Model(), "host", host, "cached_vectors", cache.Len(), "took", time.Since(start).Round(time.Second).String())

	// External reference material (the Go documentation) gets its own index and
	// its own tool. Keeping it out of the candidate's index is what stops a
	// passage from the spec being cited as the candidate's experience.
	refs, err := reference.Load(cfg.DataDir)
	switch {
	case err != nil:
		logger.Warn("reference documents unreadable — continuing without them", "error", err)
		return
	case refs.Empty():
		logger.Info("no reference documents cached — run `make refs` to enable Go documentation search",
			"dir", reference.Dir(cfg.DataDir))
		return
	}
	start = time.Now()
	refIndex, err := indexReference(ctx, refs, embedder)
	if err != nil {
		logger.Warn("reference indexing failed — continuing without it", "error", err)
		return
	}
	// A fresh slice: the one handed to grounding above is never modified.
	grounding.Set(rag.SystemPrompt(docs, index, reference.PromptSection(refs)),
		[]orchestrator.ToolDef{tools[0], reference.SearchTool(refIndex)})
	save()
	logger.Info("reference index built", "chunks", refIndex.Len(), "documents", reference.Summary(refs),
		"took", time.Since(start).Round(time.Second).String())
}

// availableEmbedder is an embedder that can say, before indexing starts,
// whether it is reachable.
type availableEmbedder interface {
	rag.Embedder
	Available(ctx context.Context) error
}

// pickEmbedder returns the configured embedder, where it lives (for the log),
// and what to do when it is not reachable.
func pickEmbedder(cfg *config.Config) (availableEmbedder, string, string) {
	if cfg.Embedder == "vectorlab" {
		return rag.NewVectorlabEmbedder(cfg.VectorlabURL), cfg.VectorlabURL,
			"set VECTORLAB_URL and start the sidecar (`make vectorlab-up`)"
	}
	e := rag.NewOllamaEmbedder(cfg.OllamaHost, cfg.EmbedModel)
	return e, cfg.OllamaHost, "start `ollama serve` and run `ollama pull " + e.Model() + "`"
}

// indexReference embeds the reference corpus. It gets a longer budget than the
// candidate's documents: the Go specification alone is a few hundred kilobytes,
// so this is hundreds of passages rather than dozens.
func indexReference(ctx context.Context, refs *corpus.Corpus, e rag.Embedder) (*rag.Store, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	return rag.Index(ctx, refs, e)
}
