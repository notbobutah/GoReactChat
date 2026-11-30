# vectorlab

The backend of `/vectorplayground` and `/attentionplayground`, and the cluster's
embedder for the chat's retrieval index. It turns a
sentence into a vector, keeps the vectors in an in-memory ChromaDB collection,
searches them, and shows the model's attention weights.

- **Model:** `all-MiniLM-L6-v2`, the sentence-transformers model that ChromaDB
  uses by default. It runs locally through ONNX Runtime and has no API key and
  no network calls. The text is split into WordPiece tokens, passed through a
  six-layer transformer, mean-pooled, and scaled to unit length, giving 384
  dimensions.
- **Store:** a `chromadb.EphemeralClient`, which is in-process and in-memory,
  in a collection that uses the cosine space. A restart resets it to the example
  sentences.
- **Search:** results are ranked by cosine similarity. Each result is also
  flagged when the sample contains the exact query text (Chroma's
  `$contains`, which is case-sensitive).
- **Attention:** `attention.py` loads the same `model.onnx` a second time and
  promotes each layer's Softmax output (the real attention weights, 6 layers ×
  12 heads) and each layer's hidden state to graph outputs. Nothing is
  approximated. Running the model twice costs about 170 MB more memory.

It binds `127.0.0.1` and is reached only through the Go server's
`/api/vectors/*` proxy (`server/internal/vectors`), which enforces the input
limits. In the cluster it runs as a sidecar in the `lumi-go-api` pod
(`deploy/api.yaml`).

| Proxy route (`/api/vectors…`) | Sidecar | Does |
|---|---|---|
| `GET /info` | `GET /info` | Model, dimensions, limits, sample count |
| `GET /samples` | `GET /samples` | Every sample with its tokens and vector |
| `POST /samples` `{text}` | `POST /samples` | Embed and store |
| `DELETE /samples/{id}` | `DELETE /samples/{id}` | Remove one sample |
| `POST /embed` `{text}` | `POST /embed` | Embed without storing |
| `POST /search` `{query, k}` | `POST /search` | Top-k by cosine, plus literal matches |
| `POST /reset` | `POST /reset` | Back to the example sentences |
| `POST /attention` `{text}` | `POST /attention` | Every head's weights in thousandths, up to 32 tokens (160 characters) |
| `POST /contextual` `{texts, word}` | `POST /contextual` | One word in 2–4 sentences: cosine between its vectors at each layer |
| — (not proxied) | `POST /embed-batch` `{texts}` | Up to 128 unit vectors in one call; lumid's RAG index (`EMBEDDER=vectorlab`) |

## Local

```bash
make vectorlab-up                       # sidecar on 127.0.0.1:8000
cd server && STORE=memory MODEL_CLIENT=echo RAG=off \
  VECTORLAB_URL=http://127.0.0.1:8000 go run ./cmd/lumid
make dev-web                            # http://localhost:3000/vectorplayground
                                        # and /attentionplayground
make vectorlab-test
```

The first build downloads the model, about 80 MB, into the image.
