"""vectorlab — the embedding and vector-store half of /vectorplayground.

A sentence goes in; a vector comes out. The model is all-MiniLM-L6-v2, the
sentence-transformers model that ChromaDB uses by default: text is split into
WordPiece tokens, run through a six-layer transformer, mean-pooled and scaled to
unit length, giving 384 numbers per sentence. Sentences that mean similar
things land close together, which is what the search shows off.

Storage is a ChromaDB EphemeralClient: an in-process, in-memory store. Nothing
is written to disk, every sample is lost on restart, and that is the intent for
a demo — the page can be reset to the seed sentences at any time.

The service is not exposed on its own. It binds 127.0.0.1 inside the API pod and
the Go server proxies /api/vectors/* to it, so the limits on what a visitor may
send live in one place (server/internal/vectors) and are repeated here only as
a backstop.
"""

from __future__ import annotations

import os
import threading
from contextlib import asynccontextmanager
import uuid
from functools import cached_property
from typing import Any

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

import chromadb
from attention import MAX_CONTEXT_TEXTS, AttentionModel, session_options
from chromadb.utils.embedding_functions.onnx_mini_lm_l6_v2 import ONNXMiniLM_L6_V2
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

MODEL = "all-MiniLM-L6-v2"
COLLECTION = "samples"

# Backstops. The Go proxy enforces the same limits first.
MAX_TEXT_CHARS = int(os.environ.get("VECTORLAB_MAX_TEXT_CHARS", "500"))
MAX_SAMPLES = int(os.environ.get("VECTORLAB_MAX_SAMPLES", "200"))
MAX_RESULTS = 20

SEED = [
    "The cat sat quietly on the warm windowsill.",
    # Two deliberate paraphrases, so the page has something to show. This one
    # is a near-duplicate of the line above (cosine ~0.89)...
    "A cat was sitting quietly on a sunny windowsill.",
    "A kitten chased a ball of yarn across the floor.",
    "Dogs love to play fetch in the park.",
    "The stock market fell sharply after the earnings report.",
    # ...and this one says the same as the line above in different words
    # (~0.70), sharing only "earnings": keyword search barely connects them.
    "Shares dropped steeply following the quarterly earnings.",
    "Investors moved their money into government bonds.",
    "Go is a statically typed language designed at Google.",
    "Python is popular for data science and machine learning.",
    "Heavy rain is expected across the region tomorrow.",
    "The chef seasoned the soup with fresh basil and garlic.",
    "Our team shipped the new release on Friday afternoon.",
]


class TextIn(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)


# Attention is drawn per token, so its sentences are kept short; the Go proxy
# enforces the same limit first.
MAX_ATTENTION_CHARS = 160


class AttentionIn(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_ATTENTION_CHARS)


class ContextIn(BaseModel):
    texts: list[str] = Field(min_length=2, max_length=MAX_CONTEXT_TEXTS)
    word: str = Field(min_length=1, max_length=40)


# The Go server's retrieval index (server/internal/rag) embeds its passages here.
# Not proxied to visitors: only lumid, in the same pod, calls it.
MAX_BATCH = 128
MAX_PASSAGE_CHARS = 8000


class BatchIn(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=MAX_BATCH)


class SearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    k: int = Field(default=5, ge=1, le=MAX_RESULTS)


class Embedder(ONNXMiniLM_L6_V2):
    """Chroma's default embedder, sized for a small pod. Same model, same vectors.

    Two changes. Its thread pool follows the container's CPU limit (see
    attention.cpu_threads). And it pads each batch to its longest text instead
    of always to 256 tokens: pooling is masked, so the vectors are identical,
    but a 15-token sentence no longer pays for 256.
    """

    def _path(self, name: str) -> str:
        return os.path.join(self.DOWNLOAD_PATH, self.EXTRACTED_FOLDER_NAME, name)

    @cached_property
    def tokenizer(self) -> Tokenizer:
        tok = Tokenizer.from_file(self._path("tokenizer.json"))
        tok.enable_truncation(max_length=256)
        tok.enable_padding(pad_id=0, pad_token="[PAD]")
        return tok

    def _forward(self, documents: list[str], batch_size: int = 32) -> np.ndarray:
        # Chroma's own version, but encoding each batch together so it pads to
        # the batch's longest text rather than to a fixed 256.
        out = []
        for i in range(0, len(documents), batch_size):
            enc = self.tokenizer.encode_batch(documents[i : i + batch_size])
            ids = np.array([e.ids for e in enc], dtype=np.int64)
            mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
            hidden = self.model.run(None, {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)})[0]
            m = mask[:, :, None].astype(np.float32)
            pooled = (hidden * m).sum(1) / np.clip(m.sum(1), 1e-9, None)
            out.append(self._normalize(pooled).astype(np.float32))
        return np.concatenate(out)

    @cached_property
    def model(self) -> ort.InferenceSession:
        opts = session_options()
        # The arena keeps the peak of a 32-passage batch (~400MB) for the life
        # of the process; without it the pod returns to its idle footprint.
        opts.enable_cpu_mem_arena = False
        return ort.InferenceSession(self._path("model.onnx"), sess_options=opts, providers=["CPUExecutionProvider"])


def _clean(text: str) -> str:
    text = " ".join(text.split())
    if not text:
        raise HTTPException(status_code=400, detail="text is empty")
    return text


class Lab:
    """The embedder and the collection, behind one lock.

    The lock is coarse on purpose: a demo sees a handful of requests a minute,
    and serializing them keeps the sample cap exact without reasoning about
    Chroma's own concurrency.
    """

    def __init__(self, seed: list[str] | None = None) -> None:
        self.embedder = Embedder()
        # The first call downloads the model if it is not baked in (tests,
        # local runs); the attention view reads the same files.
        self.embedder(["warm"])
        self.attention = AttentionModel(
            os.path.join(self.embedder.DOWNLOAD_PATH, self.embedder.EXTRACTED_FOLDER_NAME)
        )
        self.client = chromadb.EphemeralClient(
            settings=chromadb.Settings(anonymized_telemetry=False, allow_reset=True)
        )
        self.lock = threading.Lock()
        self.seed = SEED if seed is None else seed
        self.reset()

    # --- embedding -----------------------------------------------------------

    def tokens(self, text: str) -> list[str]:
        """The WordPiece tokens the model actually sees, [CLS] and [SEP] included."""
        # The tokenizer is configured to pad to the model's window; the padding
        # is masked out of the pooling, so it is not part of what the text says.
        return [t for t in self.embedder.tokenizer.encode(text).tokens if t != "[PAD]"]

    def embed(self, text: str) -> list[float]:
        return [float(x) for x in self.embedder([text])[0]]

    def embed_many(self, texts: list[str]) -> list[list[float]]:
        # The model reads at most 256 tokens of each text; anything past that
        # is ignored, which is why the caller keeps its passages short.
        return [[float(x) for x in v] for v in self.embedder(texts)]

    def describe(self, text: str) -> dict[str, Any]:
        return {"text": text, "tokens": self.tokens(text), "vector": self.embed(text)}

    # --- store ---------------------------------------------------------------

    def reset(self) -> None:
        with self.lock:
            try:
                self.client.delete_collection(COLLECTION)
            except Exception:  # absent on first boot
                pass
            # Cosine space: distances are 1 - cosine similarity, which is what
            # the page reports. The vectors are unit length, so this is also
            # the ranking an inner product would give.
            self.col = self.client.create_collection(
                COLLECTION,
                embedding_function=self.embedder,
                configuration={"hnsw": {"space": "cosine"}},
            )
            if self.seed:
                self.col.add(ids=[_id() for _ in self.seed], documents=self.seed)

    def list(self) -> list[dict[str, Any]]:
        with self.lock:
            got = self.col.get(include=["documents", "embeddings"])
        out = [
            {
                "id": i,
                "text": d,
                "tokens": self.tokens(d),
                "vector": [float(x) for x in e],
            }
            for i, d, e in zip(got["ids"], got["documents"], got["embeddings"])
        ]
        # Chroma returns insertion order today but does not promise it; the id
        # carries a sortable prefix so the page order is stable regardless.
        out.sort(key=lambda s: s["id"])
        return out

    def add(self, text: str) -> dict[str, Any]:
        with self.lock:
            if self.col.count() >= MAX_SAMPLES:
                raise HTTPException(
                    status_code=409,
                    detail=f"the playground holds at most {MAX_SAMPLES} samples; reset it or delete some",
                )
            sid = _id()
            vector = self.embed(text)
            self.col.add(ids=[sid], documents=[text], embeddings=[vector])
        return {"id": sid, "text": text, "tokens": self.tokens(text), "vector": vector}

    def delete(self, sid: str) -> bool:
        with self.lock:
            if not self.col.get(ids=[sid])["ids"]:
                return False
            self.col.delete(ids=[sid])
            return True

    def search(self, query: str, k: int) -> dict[str, Any]:
        qvec = self.embed(query)
        with self.lock:
            n = self.col.count()
            if n == 0:
                hits: list[dict[str, Any]] = []
            else:
                r = self.col.query(
                    query_embeddings=[qvec],
                    n_results=min(k, n),
                    include=["documents", "distances"],
                )
                hits = [
                    {"id": i, "text": d, "distance": float(dist), "similarity": 1.0 - float(dist)}
                    for i, d, dist in zip(r["ids"][0], r["documents"][0], r["distances"][0])
                ]
            # The literal half of the search: which samples contain the query
            # string itself. Chroma's $contains is case-sensitive, so this is
            # the exact-substring match; the semantic list above is the one
            # that finds "kitten" from "cat".
            exact = self.col.get(where_document={"$contains": query}, include=[])["ids"]
        return {
            "query": query,
            "tokens": self.tokens(query),
            "vector": qvec,
            "results": hits,
            "exactIds": sorted(exact),
        }


_counter = 0
_counter_lock = threading.Lock()


def _id() -> str:
    """Sortable by creation: a zero-padded sequence, then a random suffix."""
    global _counter
    with _counter_lock:
        _counter += 1
        n = _counter
    return f"s{n:06d}-{uuid.uuid4().hex[:8]}"


def create_app(lab: Lab | None = None) -> FastAPI:
    state: dict[str, Lab] = {}

    def get() -> Lab:
        if "lab" not in state:
            state["lab"] = lab or Lab()
        return state["lab"]

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        # Load the model and seed the store before the first request, so the
        # readiness probe only passes once a visitor would get an answer.
        get()
        yield

    app = FastAPI(title="vectorlab", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "model": MODEL, "dimensions": 384}

    @app.get("/info")
    def info() -> dict[str, Any]:
        return {
            "model": MODEL,
            "dimensions": 384,
            "store": "chromadb EphemeralClient (in memory)",
            "space": "cosine",
            "maxTextChars": MAX_TEXT_CHARS,
            "maxSamples": MAX_SAMPLES,
            "samples": get().col.count(),
        }

    @app.post("/embed")
    def embed(body: TextIn) -> dict[str, Any]:
        """A vector without storing it — the 'what does this look like' button."""
        return get().describe(_clean(body.text))

    @app.post("/embed-batch")
    def embed_batch(body: BatchIn) -> dict[str, Any]:
        """Unit vectors for many passages, in order. For lumid's RAG index."""
        if any(not t.strip() or len(t) > MAX_PASSAGE_CHARS for t in body.texts):
            raise HTTPException(
                status_code=400, detail=f"every text must be non-empty and at most {MAX_PASSAGE_CHARS} characters"
            )
        return {"model": MODEL, "dimensions": 384, "vectors": get().embed_many(body.texts)}

    @app.get("/samples")
    def samples() -> dict[str, Any]:
        return {"samples": get().list()}

    @app.post("/samples", status_code=201)
    def add(body: TextIn) -> dict[str, Any]:
        return get().add(_clean(body.text))

    @app.delete("/samples/{sid}", status_code=204)
    def delete(sid: str) -> None:
        if not get().delete(sid):
            raise HTTPException(status_code=404, detail="sample not found")

    @app.post("/search")
    def search(body: SearchIn) -> dict[str, Any]:
        return get().search(_clean(body.query), body.k)

    @app.post("/attention")
    def attention(body: AttentionIn) -> dict[str, Any]:
        """Every head's attention weights for one sentence."""
        return get().attention.attention(_clean(body.text))

    @app.post("/contextual")
    def contextual(body: ContextIn) -> dict[str, Any]:
        """One word in several sentences: how far apart attention moves it."""
        texts = [_clean(t) for t in body.texts]
        if any(len(t) > MAX_ATTENTION_CHARS for t in texts):
            raise HTTPException(status_code=400, detail=f"each sentence must be at most {MAX_ATTENTION_CHARS} characters")
        word = body.word.strip()
        if not word or len(word.split()) != 1:
            raise HTTPException(status_code=400, detail="word must be a single word")
        try:
            return get().attention.contextual(texts, word)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from None

    @app.post("/reset")
    def reset() -> dict[str, Any]:
        get().reset()
        return {"samples": get().list()}

    return app


app = create_app()
