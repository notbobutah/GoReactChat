package chat

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/expona-ai/lumi-go/server/internal/orchestrator"
	"github.com/expona-ai/lumi-go/server/internal/store"
)

// recordingClient captures each request and fails it, which ends the turn.
type recordingClient struct {
	mu   sync.Mutex
	reqs []orchestrator.StreamRequest
}

func (c *recordingClient) Stream(_ context.Context, req orchestrator.StreamRequest) (orchestrator.Stream, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.reqs = append(c.reqs, req)
	return nil, errors.New("recorded")
}

func (c *recordingClient) last(t *testing.T) orchestrator.StreamRequest {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.reqs) == 0 {
		t.Fatal("no request reached the model")
	}
	return c.reqs[len(c.reqs)-1]
}

func TestTurnsReadTheCurrentGrounding(t *testing.T) {
	client := &recordingClient{}
	grounding := NewGrounding("documents inlined", nil)
	session := NewSession(Deps{
		Store:       store.NewMemoryStore(),
		Client:      client,
		RateLimiter: orchestrator.NewWindowRateLimiter(100, time.Minute),
		Grounding:   grounding,
		Logger:      slog.New(slog.DiscardHandler),
	})
	scope := store.Scope{UserID: "u", WorkspaceID: "w"}
	send := func(conv string) {
		_ = session.Send(context.Background(), scope, SendInput{ConversationID: conv, Text: "hi"},
			func(Event) error { return nil })
	}

	send("c1")
	if r := client.last(t); r.System != "documents inlined" || len(r.Tools) != 0 {
		t.Fatalf("before the swap: system %q, %d tools", r.System, len(r.Tools))
	}

	grounding.Set("retrieval prompt", []orchestrator.ToolDef{{Name: "search_documents"}})
	send("c2")
	r := client.last(t)
	if r.System != "retrieval prompt" {
		t.Errorf("after the swap: system %q", r.System)
	}
	found := false
	for _, tool := range r.Tools {
		found = found || tool.Name == "search_documents"
	}
	if !found {
		t.Errorf("after the swap: tools %v lack search_documents", r.Tools)
	}
}
