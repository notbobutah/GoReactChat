package rag

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// VectorlabEmbedder embeds through the vectorlab sidecar (all-MiniLM-L6-v2 on
// ONNX Runtime, see vectorlab/). It is what the cluster uses: there is no
// Ollama there, and vectorlab already runs inside the API pod on loopback, so
// the documents still never leave the pod.
//
// MiniLM is smaller than nomic-embed-text (384 dimensions against 768) and reads
// at most 256 tokens of a passage, about 1,000 characters. The ~600-character
// chunks fit inside that. Its vectors are not comparable with Ollama's, and the
// embedding cache keys on Model(), so switching between the two re-embeds
// rather than mixing vector spaces.
type VectorlabEmbedder struct {
	Base string
	HTTP *http.Client
	// How long Available waits for the sidecar. The two containers start
	// together and vectorlab takes a few seconds to load its model, so a single
	// probe at boot would usually find it not ready yet and fall back for the
	// life of the pod.
	Wait time.Duration
}

// VectorlabModel is the model the sidecar serves.
const VectorlabModel = "all-MiniLM-L6-v2"

// vectorlabBatch stays under the sidecar's 128-text limit and keeps each call
// short enough to report progress through the context deadline.
const vectorlabBatch = 64

func NewVectorlabEmbedder(base string) *VectorlabEmbedder {
	return &VectorlabEmbedder{
		Base: strings.TrimRight(base, "/"),
		HTTP: &http.Client{Timeout: 60 * time.Second},
		Wait: 90 * time.Second,
	}
}

func (e *VectorlabEmbedder) Model() string { return VectorlabModel }

type vectorlabBatchResponse struct {
	Model   string      `json:"model"`
	Vectors [][]float32 `json:"vectors"`
	Detail  any         `json:"detail,omitempty"`
}

func (e *VectorlabEmbedder) Embed(ctx context.Context, texts []string) ([][]float32, error) {
	out := make([][]float32, 0, len(texts))
	for start := 0; start < len(texts); start += vectorlabBatch {
		end := min(start+vectorlabBatch, len(texts))
		vecs, err := e.embedBatch(ctx, texts[start:end])
		if err != nil {
			return nil, err
		}
		out = append(out, vecs...)
	}
	return out, nil
}

func (e *VectorlabEmbedder) embedBatch(ctx context.Context, texts []string) ([][]float32, error) {
	body, err := json.Marshal(struct {
		Texts []string `json:"texts"`
	}{texts})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.Base+"/embed-batch", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := e.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("vectorlab embed: %w", err)
	}
	defer resp.Body.Close()

	var out vectorlabBatchResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, fmt.Errorf("vectorlab embed: decode response (status %d): %w", resp.StatusCode, err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("vectorlab embed: %s: %v", resp.Status, out.Detail)
	}
	if out.Model != VectorlabModel {
		// A different model would silently poison the cache keyed on Model().
		return nil, fmt.Errorf("vectorlab embed: sidecar serves %q, expected %q", out.Model, VectorlabModel)
	}
	if len(out.Vectors) != len(texts) {
		return nil, fmt.Errorf("vectorlab embed: got %d vectors for %d inputs", len(out.Vectors), len(texts))
	}
	for i := range out.Vectors {
		normalize(out.Vectors[i])
	}
	return out.Vectors, nil
}

// Available waits up to e.Wait for the sidecar's /health to answer 200.
func (e *VectorlabEmbedder) Available(ctx context.Context) error {
	if e.Base == "" {
		return fmt.Errorf("vectorlab: VECTORLAB_URL is not set")
	}
	ctx, cancel := context.WithTimeout(ctx, e.Wait)
	defer cancel()
	client := &http.Client{Timeout: 3 * time.Second}

	var last error
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, e.Base+"/health", nil)
		if err != nil {
			return err
		}
		resp, err := client.Do(req)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
			err = fmt.Errorf("returned %s", resp.Status)
		}
		last = err
		select {
		case <-ctx.Done():
			return fmt.Errorf("vectorlab not ready at %s after %s: %w", e.Base, e.Wait, last)
		case <-time.After(time.Second):
		}
	}
}
