package rag

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestVectorlabEmbedderBatchesAndNormalizes(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/embed-batch" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		calls.Add(1)
		var in struct{ Texts []string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		if len(in.Texts) > vectorlabBatch {
			t.Errorf("batch of %d exceeds %d", len(in.Texts), vectorlabBatch)
		}
		vecs := make([][]float32, len(in.Texts))
		for i, s := range in.Texts {
			vecs[i] = []float32{float32(len(s)), 0, 0} // not unit length
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"model": VectorlabModel, "vectors": vecs})
	}))
	defer srv.Close()

	texts := make([]string, 150)
	for i := range texts {
		texts[i] = strings.Repeat("a", i+1)
	}
	e := NewVectorlabEmbedder(srv.URL + "/")
	got, err := e.Embed(context.Background(), texts)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 150 || calls.Load() != 3 {
		t.Fatalf("got %d vectors in %d calls, want 150 in 3", len(got), calls.Load())
	}
	for _, v := range got {
		if math.Abs(float64(v[0])-1) > 1e-6 {
			t.Fatalf("vector %v is not unit length", v)
		}
	}
}

func TestVectorlabEmbedderRejectsAnotherModel(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"model":"something-else","vectors":[[1]]}`))
	}))
	defer srv.Close()
	if _, err := NewVectorlabEmbedder(srv.URL).Embed(context.Background(), []string{"x"}); err == nil ||
		!strings.Contains(err.Error(), "something-else") {
		t.Fatalf("err = %v, want a model mismatch", err)
	}
}

func TestVectorlabAvailableWaitsForTheSidecar(t *testing.T) {
	var ready atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ready.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer srv.Close()
	time.AfterFunc(1500*time.Millisecond, func() { ready.Store(true) })

	e := NewVectorlabEmbedder(srv.URL)
	e.Wait = 10 * time.Second
	if err := e.Available(context.Background()); err != nil {
		t.Fatalf("Available: %v", err)
	}

	e.Wait = 1500 * time.Millisecond
	e.Base = "http://127.0.0.1:1" // nothing listens
	if err := e.Available(context.Background()); err == nil {
		t.Fatal("Available succeeded against nothing")
	}
	if err := (&VectorlabEmbedder{}).Available(context.Background()); err == nil {
		t.Fatal("Available succeeded with no base URL")
	}
}
