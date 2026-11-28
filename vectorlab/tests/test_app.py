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
