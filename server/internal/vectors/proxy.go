// Package vectors serves /api/vectors/*, the backend of /vectorplayground and
// /attentionplayground.
//
// The embedding model and the vector store live in vectorlab, a Python sidecar
// (all-MiniLM-L6-v2 through ChromaDB's in-memory client) that listens on
// 127.0.0.1 inside this pod. Python because that is where the model and Chroma's
// embedded mode run; a sidecar rather than a service because a visitor must
// never reach it directly.
//
// This package is the gate in front of it. It is an explicit route table, not a
// reverse proxy: only the calls below are forwarded, request bodies are decoded
// and checked here, and the sidecar's errors are rewritten into the same
// {"error": "..."} shape the rest of the API uses. The sidecar repeats the
// length limits as a backstop.
package vectors

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Limits shared with vectorlab/app.py.
const (
	MaxTextChars = 500
	MaxResults   = 20
	// The attention view draws a grid per token, so its sentences are short.
	MaxAttentionChars = 160
	MaxContextTexts   = 4
	MaxWordChars      = 40
	// A JSON body of one 500-character string with room for escaping.
	maxBodyBytes = 8 << 10
)

// Options configures the proxy.
type Options struct {
	// BaseURL is the sidecar, e.g. http://127.0.0.1:8000. Empty disables the
	// playground: every route answers 503 and nothing else changes.
	BaseURL string
	Timeout time.Duration
	Logger  *slog.Logger
	HTTP    *http.Client
}

// Service forwards playground calls to vectorlab.
type Service struct {
	base   string
	http   *http.Client
	logger *slog.Logger
}

func New(o Options) *Service {
	if o.Timeout <= 0 {
		o.Timeout = 15 * time.Second
	}
	if o.HTTP == nil {
		o.HTTP = &http.Client{Timeout: o.Timeout}
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	return &Service{base: strings.TrimRight(o.BaseURL, "/"), http: o.HTTP, logger: o.Logger}
}

// Enabled reports whether a sidecar is configured.
func (s *Service) Enabled() bool { return s.base != "" }

// Register adds the playground routes to mux.
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/vectors/info", s.passthrough(http.MethodGet, "/info"))
	mux.HandleFunc("GET /api/vectors/samples", s.passthrough(http.MethodGet, "/samples"))
	mux.HandleFunc("POST /api/vectors/samples", s.withText("/samples"))
	mux.HandleFunc("DELETE /api/vectors/samples/{id}", s.handleDelete)
	mux.HandleFunc("POST /api/vectors/embed", s.withText("/embed"))
	mux.HandleFunc("POST /api/vectors/search", s.handleSearch)
	mux.HandleFunc("POST /api/vectors/reset", s.passthrough(http.MethodPost, "/reset"))
	mux.HandleFunc("POST /api/vectors/attention", s.handleAttention)
	mux.HandleFunc("POST /api/vectors/contextual", s.handleContextual)
}

type textBody struct {
	Text string `json:"text"`
}

type contextBody struct {
	Texts []string `json:"texts"`
	Word  string   `json:"word"`
}

type searchBody struct {
	Query string `json:"query"`
	K     int    `json:"k,omitempty"`
}

func (s *Service) passthrough(method, path string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s.forward(w, r.Context(), method, path, nil)
	}
}

// withText checks a {"text": ...} body and forwards it. The upstream status
// (201 for a new sample) is passed through.
func (s *Service) withText(path string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var in textBody
		if !decode(w, r, &in) {
			return
		}
		text, msg := checkText(in.Text)
		if msg != "" {
			writeError(w, http.StatusBadRequest, msg)
			return
		}
		s.forward(w, r.Context(), http.MethodPost, path, textBody{Text: text})
	}
}

func (s *Service) handleSearch(w http.ResponseWriter, r *http.Request) {
	var in searchBody
	if !decode(w, r, &in) {
		return
	}
	query, msg := checkText(in.Query)
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	switch {
	case in.K == 0:
		in.K = 5
	case in.K < 1 || in.K > MaxResults:
		writeError(w, http.StatusBadRequest, fmt.Sprintf("k must be between 1 and %d", MaxResults))
		return
	}
	s.forward(w, r.Context(), http.MethodPost, "/search", searchBody{Query: query, K: in.K})
}

func (s *Service) handleAttention(w http.ResponseWriter, r *http.Request) {
	var in textBody
	if !decode(w, r, &in) {
		return
	}
	text, msg := checkTextMax(in.Text, MaxAttentionChars)
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	s.forward(w, r.Context(), http.MethodPost, "/attention", textBody{Text: text})
}

func (s *Service) handleContextual(w http.ResponseWriter, r *http.Request) {
	var in contextBody
	if !decode(w, r, &in) {
		return
	}
	if len(in.Texts) < 2 || len(in.Texts) > MaxContextTexts {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("give between 2 and %d sentences", MaxContextTexts))
		return
	}
	texts := make([]string, len(in.Texts))
	for i, raw := range in.Texts {
		text, msg := checkTextMax(raw, MaxAttentionChars)
		if msg != "" {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("sentence %d: %s", i+1, msg))
			return
		}
		texts[i] = text
	}
	word := strings.TrimSpace(in.Word)
	switch {
	case word == "" || strings.ContainsFunc(word, unicode.IsSpace):
		writeError(w, http.StatusBadRequest, "word must be a single word")
		return
	case !utf8.ValidString(word) || utf8.RuneCountInString(word) > MaxWordChars:
		writeError(w, http.StatusBadRequest, fmt.Sprintf("word must be at most %d characters", MaxWordChars))
		return
	}
	s.forward(w, r.Context(), http.MethodPost, "/contextual", contextBody{Texts: texts, Word: word})
}

// Sample ids are minted by vectorlab (see _id in app.py). Anything else is
// refused here rather than spliced into the upstream path.
var validID = regexp.MustCompile(`^s[0-9]{6}-[0-9a-f]{8}$`).MatchString

func (s *Service) handleDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validID(id) {
		writeError(w, http.StatusBadRequest, "invalid sample id")
		return
	}
	s.forward(w, r.Context(), http.MethodDelete, "/samples/"+id, nil)
}

// checkText normalizes whitespace and applies the length limit, returning a
// message for the visitor when the text is unusable.
func checkText(raw string) (string, string) { return checkTextMax(raw, MaxTextChars) }

func checkTextMax(raw string, max int) (string, string) {
	text := strings.Join(strings.Fields(raw), " ")
	switch {
	case text == "":
		return "", "text is empty"
	case !utf8.ValidString(text):
		return "", "text is not valid UTF-8"
	case utf8.RuneCountInString(text) > max:
		return "", fmt.Sprintf("text is longer than %d characters", max)
	}
	return text, ""
}

func decode(w http.ResponseWriter, r *http.Request, into any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
		} else {
			writeError(w, http.StatusBadRequest, "request body must be JSON")
		}
		return false
	}
	return true
}

func (s *Service) forward(w http.ResponseWriter, ctx context.Context, method, path string, body any) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.Enabled() {
		writeUnavailable(w)
		return
	}

	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not encode request")
			return
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, s.base+path, reader)
	if err != nil {
		writeUnavailable(w)
		return
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := s.http.Do(req)
	if err != nil {
		s.logger.Error("vectorlab unreachable", "path", path, "error", err)
		writeUnavailable(w)
		return
	}
	defer resp.Body.Close()
	// Responses carry 384-float vectors per sample; 200 samples is ~2MB of JSON.
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		s.logger.Error("vectorlab response unreadable", "path", path, "error", err)
		writeUnavailable(w)
		return
	}

	switch {
	case resp.StatusCode == http.StatusNoContent:
		w.WriteHeader(http.StatusNoContent)
	case resp.StatusCode < 300:
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(payload)
	case resp.StatusCode < 500:
		// FastAPI says {"detail": "..."} for HTTPException and a list of
		// objects for validation errors. Pass the first through as the message;
		// the second only happens if the limits here and there drift apart.
		var e struct {
			Detail any `json:"detail"`
		}
		_ = json.Unmarshal(payload, &e)
		msg, ok := e.Detail.(string)
		if !ok || msg == "" {
			msg = "the playground rejected the request"
		}
		writeError(w, resp.StatusCode, msg)
	default:
		s.logger.Error("vectorlab error", "path", path, "status", resp.StatusCode)
		writeUnavailable(w)
	}
}

func writeUnavailable(w http.ResponseWriter) {
	writeError(w, http.StatusServiceUnavailable, "the vector playground is temporarily unavailable")
}

func writeError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(struct {
		Error string `json:"error"`
	}{message})
}
