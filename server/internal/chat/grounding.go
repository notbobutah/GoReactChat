package chat

import (
	"sync/atomic"

	"github.com/expona-ai/lumi-go/server/internal/orchestrator"
)

// Grounding is the system prompt and capability tools, swappable while the
// service runs.
//
// Building the retrieval index means embedding every passage, which takes
// minutes on a small CPU budget. Boot does not wait for it: the service starts
// with the documents inlined in the prompt and swaps in the retrieval prompt
// and its search tools once the index is ready. A turn reads one consistent
// pair; a swap only affects turns that start after it.
type Grounding struct {
	p atomic.Pointer[groundingState]
}

type groundingState struct {
	system string
	tools  []orchestrator.ToolDef
}

// NewGrounding starts with the given prompt and tools.
func NewGrounding(system string, tools []orchestrator.ToolDef) *Grounding {
	g := &Grounding{}
	g.Set(system, tools)
	return g
}

// Set replaces both. The tools slice must not be modified afterwards.
func (g *Grounding) Set(system string, tools []orchestrator.ToolDef) {
	g.p.Store(&groundingState{system: system, tools: tools})
}

// Get returns the current pair.
func (g *Grounding) Get() (string, []orchestrator.ToolDef) {
	s := g.p.Load()
	return s.system, s.tools
}
