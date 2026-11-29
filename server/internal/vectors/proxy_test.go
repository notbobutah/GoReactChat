package vectors

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// fakeLab records what reached the sidecar and answers like vectorlab does.
type fakeLab struct {
	calls []string
	body  string
}

func (f *fakeLab) server(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		f.calls = append(f.calls, r.Method+" "+r.URL.Path)
		f.body = string(b)
		switch r.Method + " " + r.URL.Path {
		case "GET /samples":
			_, _ = w.Write([]byte(`{"samples":[]}`))
		case "POST /samples":
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"s000001-abcdef01"}`))
		case "POST /search":
			_, _ = w.Write([]byte(`{"results":[]}`))
		case "DELETE /samples/s000001-abcdef01":
			w.WriteHeader(http.StatusNoContent)
		case "DELETE /samples/s000002-abcdef01":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"detail":"sample not found"}`))
		case "POST /reset":
			w.WriteHeader(http.StatusInternalServerError)
		case "POST /attention":
			_, _ = w.Write([]byte(`{"tokens":[]}`))
		case "POST /contextual":
			_, _ = w.Write([]byte(`{"stages":[]}`))
		default:
			w.WriteHeader(http.StatusTeapot)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func setup(t *testing.T) (*fakeLab, http.Handler) {
	f := &fakeLab{}
	mux := http.NewServeMux()
	New(Options{BaseURL: f.server(t).URL}).Register(mux)
	return f, mux
}

func do(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	h.ServeHTTP(rec, httptest.NewRequest(method, path, r))
	return rec
}

func errorOf(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var e struct{ Error string }
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("body %q is not a JSON error: %v", rec.Body, err)
	}
	return e.Error
}

func TestForwardsAllowedRoutes(t *testing.T) {
	f, h := setup(t)

	if rec := do(h, "GET", "/api/vectors/samples", ""); rec.Code != 200 || rec.Body.String() != `{"samples":[]}` {
		t.Fatalf("list: %d %s", rec.Code, rec.Body)
	}
	if rec := do(h, "POST", "/api/vectors/samples", `{"text":"  hello \n  world "}`); rec.Code != 201 {
		t.Fatalf("add: %d %s", rec.Code, rec.Body)
	}
	if f.body != `{"text":"hello world"}` {
		t.Errorf("add forwarded %s, want normalized whitespace", f.body)
	}
	if rec := do(h, "POST", "/api/vectors/search", `{"query":"cat"}`); rec.Code != 200 {
		t.Fatalf("search: %d %s", rec.Code, rec.Body)
	}
	if f.body != `{"query":"cat","k":5}` {
		t.Errorf("search forwarded %s, want default k", f.body)
	}
	if rec := do(h, "DELETE", "/api/vectors/samples/s000001-abcdef01", ""); rec.Code != 204 {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
	if rec := do(h, "POST", "/api/vectors/attention", `{"text":" The  cat sat. "}`); rec.Code != 200 {
		t.Fatalf("attention: %d %s", rec.Code, rec.Body)
	}
	if f.body != `{"text":"The cat sat."}` {
		t.Errorf("attention forwarded %s", f.body)
	}
	if rec := do(h, "POST", "/api/vectors/contextual", `{"texts":["A river  bank.","The bank lent."],"word":" bank "}`); rec.Code != 200 {
		t.Fatalf("contextual: %d %s", rec.Code, rec.Body)
	}
	if f.body != `{"texts":["A river bank.","The bank lent."],"word":"bank"}` {
		t.Errorf("contextual forwarded %s", f.body)
	}
	if rec := do(h, "GET", "/api/vectors/samples", ""); rec.Header().Get("Cache-Control") != "no-store" {
		t.Error("responses must not be cached: the store changes under them")
	}
}

func TestRejectsBeforeForwarding(t *testing.T) {
	cases := []struct {
		name, method, path, body string
		status                   int
	}{
		{"empty text", "POST", "/api/vectors/embed", `{"text":"   "}`, 400},
		{"too long", "POST", "/api/vectors/embed", `{"text":"` + strings.Repeat("é", MaxTextChars+1) + `"}`, 400},
		{"not json", "POST", "/api/vectors/samples", `hello`, 400},
		{"unknown field", "POST", "/api/vectors/samples", `{"text":"a","embedding":[1]}`, 400},
		{"huge body", "POST", "/api/vectors/samples", `{"text":"` + strings.Repeat("a", 20000) + `"}`, 413},
		{"bad k", "POST", "/api/vectors/search", `{"query":"a","k":500}`, 400},
		{"bad id", "DELETE", "/api/vectors/samples/..%2Freset", "", 400},
		{"attention too long", "POST", "/api/vectors/attention", `{"text":"` + strings.Repeat("a", MaxAttentionChars+1) + `"}`, 400},
		{"one sentence", "POST", "/api/vectors/contextual", `{"texts":["a bank"],"word":"bank"}`, 400},
		{"five sentences", "POST", "/api/vectors/contextual", `{"texts":["a","b","c","d","e"],"word":"a"}`, 400},
		{"empty sentence", "POST", "/api/vectors/contextual", `{"texts":["a bank"," "],"word":"bank"}`, 400},
		{"two words", "POST", "/api/vectors/contextual", `{"texts":["a b","a b"],"word":"a b"}`, 400},
		{"long word", "POST", "/api/vectors/contextual", `{"texts":["a","b"],"word":"` + strings.Repeat("w", MaxWordChars+1) + `"}`, 400},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f, h := setup(t)
			rec := do(h, c.method, c.path, c.body)
			if rec.Code != c.status {
				t.Fatalf("status %d, want %d (%s)", rec.Code, c.status, rec.Body)
			}
			errorOf(t, rec)
			if len(f.calls) != 0 {
				t.Errorf("forwarded %v; a rejected request must not reach the sidecar", f.calls)
			}
		})
	}
}

func TestExactlyMaxTextCharsIsAllowed(t *testing.T) {
	_, h := setup(t)
	rec := do(h, "POST", "/api/vectors/samples", `{"text":"`+strings.Repeat("é", MaxTextChars)+`"}`)
	if rec.Code != 201 {
		t.Fatalf("status %d (%s)", rec.Code, rec.Body)
	}
}

func TestUnlistedRoutesAreNotForwarded(t *testing.T) {
	f, h := setup(t)
	for _, p := range []string{"/api/vectors/health", "/api/vectors/docs", "/api/vectors/samples/x/y"} {
		if rec := do(h, "GET", p, ""); rec.Code != 404 && rec.Code != 405 {
			t.Errorf("%s: status %d, want 404/405", p, rec.Code)
		}
	}
	if len(f.calls) != 0 {
		t.Errorf("forwarded %v", f.calls)
	}
}

func TestUpstreamErrors(t *testing.T) {
	_, h := setup(t)

	rec := do(h, "DELETE", "/api/vectors/samples/s000002-abcdef01", "")
	if rec.Code != 404 || errorOf(t, rec) != "sample not found" {
		t.Errorf("4xx detail: %d %q", rec.Code, rec.Body)
	}
	rec = do(h, "POST", "/api/vectors/reset", "")
	if rec.Code != 503 {
		t.Errorf("5xx: status %d, want 503", rec.Code)
	}
}

func TestDisabledAndUnreachable(t *testing.T) {
	for name, base := range map[string]string{"disabled": "", "unreachable": "http://127.0.0.1:1"} {
		t.Run(name, func(t *testing.T) {
			mux := http.NewServeMux()
			New(Options{BaseURL: base}).Register(mux)
			rec := do(mux, "GET", "/api/vectors/samples", "")
			if rec.Code != 503 {
				t.Fatalf("status %d, want 503", rec.Code)
			}
			if !strings.Contains(errorOf(t, rec), "temporarily unavailable") {
				t.Errorf("message %q", rec.Body)
			}
		})
	}
}
