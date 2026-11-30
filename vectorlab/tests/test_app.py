"""Runs the real model and a real in-memory Chroma — no mocks. The first run
downloads all-MiniLM-L6-v2 (~80MB) into ~/.cache/chroma."""

import math

import pytest
from fastapi.testclient import TestClient

from app import Lab, create_app

SEED = [
    "The cat sat quietly on the warm windowsill.",
    "Dogs love to play fetch in the park.",
    "The stock market fell sharply after the earnings report.",
]


@pytest.fixture(scope="module")
def client():
    with TestClient(create_app(Lab(seed=SEED))) as c:
        yield c


@pytest.fixture(autouse=True)
def fresh(client):
    client.post("/reset")


def test_embed_returns_a_unit_384_vector_and_tokens(client):
    r = client.post("/embed", json={"text": "Hello vectors"})
    assert r.status_code == 200
    body = r.json()
    assert len(body["vector"]) == 384
    assert math.isclose(math.sqrt(sum(x * x for x in body["vector"])), 1.0, rel_tol=1e-3)
    assert body["tokens"][0] == "[CLS]" and body["tokens"][-1] == "[SEP]"


def test_embed_does_not_store(client):
    client.post("/embed", json={"text": "not kept"})
    texts = [s["text"] for s in client.get("/samples").json()["samples"]]
    assert "not kept" not in texts


def test_seed_samples_are_listed_in_order_with_vectors(client):
    samples = client.get("/samples").json()["samples"]
    assert [s["text"] for s in samples] == SEED
    assert all(len(s["vector"]) == 384 for s in samples)


def test_add_then_delete(client):
    r = client.post("/samples", json={"text": "  A brand   new sentence. "})
    assert r.status_code == 201
    added = r.json()
    assert added["text"] == "A brand new sentence."
    assert client.get("/samples").json()["samples"][-1]["id"] == added["id"]

    assert client.delete(f"/samples/{added['id']}").status_code == 204
    assert client.delete(f"/samples/{added['id']}").status_code == 404


def test_semantic_search_ranks_by_meaning(client):
    r = client.post("/search", json={"query": "kitten", "k": 3})
    body = r.json()
    assert body["results"][0]["text"].startswith("The cat")
    sims = [h["similarity"] for h in body["results"]]
    assert sims == sorted(sims, reverse=True)
    # "kitten" appears nowhere literally.
    assert body["exactIds"] == []


def test_exact_matches_are_reported(client):
    body = client.post("/search", json={"query": "park"}).json()
    texts = {s["id"]: s["text"] for s in client.get("/samples").json()["samples"]}
    assert [texts[i] for i in body["exactIds"]] == ["Dogs love to play fetch in the park."]


def test_limits(client):
    assert client.post("/embed", json={"text": ""}).status_code == 422
    assert client.post("/embed", json={"text": "   "}).status_code == 400
    assert client.post("/embed", json={"text": "x" * 501}).status_code == 422
    assert client.post("/search", json={"query": "a", "k": 99}).status_code == 422


# --- attention -----------------------------------------------------------------


def test_attention_returns_every_head_with_rows_that_sum_to_one(client):
    r = client.post("/attention", json={"text": "The animal was too tired."})
    assert r.status_code == 200
    body = r.json()
    n = len(body["tokens"])
    assert body["tokens"][0] == "[CLS]" and body["tokens"][-1] == "[SEP]"
    assert (body["layers"], body["heads"], body["truncated"]) == (6, 12, False)
    w = body["weights"]
    assert len(w) == 6 and all(len(layer) == 12 for layer in w)
    for layer in w:
        for head in layer:
            assert len(head) == n and all(len(row) == n for row in head)
            assert all(abs(sum(row) - 1000) <= n for row in head)  # thousandths, rounded per cell


def test_a_previous_token_head_exists(client):
    # Layer 1 head 3 of MiniLM attends almost entirely to the token before.
    # If this fails, the page's "try this head" hints are stale too.
    body = client.post("/attention", json={"text": "Dogs love to play fetch in the park."}).json()
    head = body["weights"][0][2]
    n = len(body["tokens"])
    assert sum(head[i][i - 1] for i in range(2, n - 1)) / (n - 3) > 900


def test_long_attention_input_is_cropped_to_32_tokens(client):
    body = client.post("/attention", json={"text": " ".join(["a"] * 50)}).json()
    assert body["truncated"] is True
    assert len(body["tokens"]) == 32 and body["tokens"][-1] == "[SEP]"
    assert len(body["weights"][0][0]) == 32


def test_attention_text_limit(client):
    assert client.post("/attention", json={"text": "x" * 161}).status_code == 422


def test_contextual_same_word_starts_identical_then_diverges(client):
    r = client.post(
        "/contextual",
        json={
            "texts": [
                "We sat on the river bank and watched the water.",
                "I need to go to the bank to deposit a check.",
            ],
            "word": "Bank",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["word"] == "bank"
    assert [s["tokens"][s["index"]] for s in body["sentences"]] == ["bank", "bank"]
    stages = body["stages"]
    assert [s["label"] for s in stages] == ["word embedding"] + [f"layer {i}" for i in range(1, 7)]
    assert math.isclose(stages[0]["similarity"][0][1], 1.0, abs_tol=1e-3)
    assert stages[-1]["similarity"][0][1] < 0.9


def test_contextual_rejects_missing_and_multi_piece_words(client):
    missing = client.post("/contextual", json={"texts": ["A cat.", "A dog."], "word": "cat"})
    assert missing.status_code == 400 and "does not contain" in missing.json()["detail"]
    split = client.post("/contextual", json={"texts": ["Tokenization rocks.", "Tokenization."], "word": "tokenization"})
    assert split.status_code == 400 and "pieces" in split.json()["detail"]
    one = client.post("/contextual", json={"texts": ["A cat."], "word": "cat"})
    assert one.status_code == 422


# --- batch embedding for lumid's RAG index -------------------------------------


def test_embed_batch_matches_single_embeddings(client):
    texts = ["Dogs love to play fetch.", "Goroutines are cheap.", "x" * 3000]
    r = client.post("/embed-batch", json={"texts": texts})
    assert r.status_code == 200
    body = r.json()
    assert body["model"] == "all-MiniLM-L6-v2" and body["dimensions"] == 384
    assert len(body["vectors"]) == 3
    single = client.post("/embed", json={"text": texts[0]}).json()["vector"]
    assert all(math.isclose(a, b, abs_tol=1e-5) for a, b in zip(body["vectors"][0], single))


def test_embed_batch_limits(client):
    assert client.post("/embed-batch", json={"texts": []}).status_code == 422
    assert client.post("/embed-batch", json={"texts": ["a"] * 129}).status_code == 422
    assert client.post("/embed-batch", json={"texts": ["ok", "  "]}).status_code == 400
    assert client.post("/embed-batch", json={"texts": ["y" * 8001]}).status_code == 400


def test_threads_follow_the_override(monkeypatch):
    import attention

    monkeypatch.setenv("VECTORLAB_THREADS", "3")
    assert attention.cpu_threads() == 3
    monkeypatch.delenv("VECTORLAB_THREADS")
    assert attention.cpu_threads() >= 1
