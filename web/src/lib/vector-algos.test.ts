import { describe, expect, it } from "vitest";

import {
  binarize,
  bm25Rank,
  BYTES,
  dequantizeInt8,
  denseRank,
  hammingSimilarity,
  kmeans,
  l2,
  mmr,
  nearDuplicates,
  pca2,
  quantizeInt8,
  rrf,
  terms,
  tfidfRank,
  topKOverlap,
  type Doc,
} from "@/lib/vector-algos";

const unit = (v: number[]) => {
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};

const docs: Doc[] = [
  { id: "a", text: "The cat sat on the mat.", vector: unit([1, 0.1, 0]) },
  { id: "b", text: "A kitten played with yarn.", vector: unit([0.9, 0.2, 0]) },
  { id: "c", text: "Stocks fell; the market fell again.", vector: unit([0, 0, 1]) },
  { id: "d", text: "Dogs play fetch in the park with the cat.", vector: unit([0.6, 0.8, 0]) },
];

describe("keyword retrieval", () => {
  it("tokenizes and drops stopwords", () => {
    expect(terms("The Cat, the MAT!")).toEqual(["cat", "mat"]);
  });

  it("BM25 scores only documents sharing a term, rarer terms higher", () => {
    const r = bm25Rank("cat market", docs);
    const by = Object.fromEntries(r.map((s) => [s.id, s.score]));
    expect(by.b).toBe(0);
    expect(by.a).toBeGreaterThan(0);
    expect(by.c).toBeGreaterThan(0);
    // "cat" appears in two documents, "market" in one: the rare term weighs more.
    expect(by.c).toBeGreaterThan(by.d);
  });

  it("BM25 saturates repeated terms", () => {
    const one = bm25Rank("fell", [{ id: "x", text: "fell", vector: [] }, { id: "y", text: "other", vector: [] }])[0].score;
    const many = bm25Rank("fell", [{ id: "x", text: "fell fell fell fell", vector: [] }, { id: "y", text: "other", vector: [] }])[0].score;
    expect(many).toBeGreaterThan(one);
    expect(many).toBeLessThan(one * 4);
  });

  it("TF-IDF gives 1 for an identical text and 0 for no overlap", () => {
    const r = tfidfRank("Stocks fell; the market fell again.", docs);
    expect(r[0]).toEqual({ id: "c", score: expect.closeTo(1, 6) });
    expect(r.find((s) => s.id === "b")!.score).toBe(0);
  });
});

describe("dense retrieval and fusion", () => {
  it("ranks by cosine", () => {
    expect(denseRank(unit([1, 0, 0]), docs).map((s) => s.id)).toEqual(["a", "b", "d", "c"]);
  });

  it("RRF rewards agreement and ignores zero scores", () => {
    const fused = rrf([
      [
        { id: "a", score: 0.9 },
        { id: "b", score: 0.8 },
      ],
      [
        { id: "b", score: 3 },
        { id: "c", score: 0 },
      ],
    ]);
    expect(fused[0].id).toBe("b");
    expect(fused.map((s) => s.id)).not.toContain("c");
    expect(fused[0].score).toBeCloseTo(1 / 62 + 1 / 61);
  });

  it("MMR with lambda 1 is the cosine order; lower lambda adds variety", () => {
    const q = unit([1, 0.1, 0.05]);
    expect(mmr(q, docs, 3, 1).map((s) => s.id)).toEqual(denseRank(q, docs).slice(0, 3).map((s) => s.id));
    // a and b are near-duplicates; at lambda 0.3 the second pick skips b.
    expect(mmr(q, docs, 2, 0.3).map((s) => s.id)).not.toContain("b");
  });
});

describe("compression", () => {
  it("int8 round-trips within half a step", () => {
    const v = [0.5, -0.25, 0.125, -0.5];
    const q = quantizeInt8(v);
    expect(Math.max(...q.q.map(Math.abs))).toBe(127);
    dequantizeInt8(q).forEach((x, i) => expect(Math.abs(x - v[i])).toBeLessThanOrEqual(q.scale / 2 + 1e-12));
  });

  it("binary keeps signs, compared by Hamming", () => {
    expect(binarize([0.2, -0.1, 0])).toEqual([true, false, false]);
    expect(hammingSimilarity([true, false], [true, true])).toBe(0.5);
    expect(hammingSimilarity([], [])).toBe(0);
  });

  it("sizes", () => {
    expect(BYTES.float32(384)).toBe(1536);
    expect(BYTES.int8(384)).toBe(388);
    expect(BYTES.binary(384)).toBe(48);
  });

  it("counts top-k overlap", () => {
    const a = [{ id: "a", score: 1 }, { id: "b", score: 0.5 }, { id: "c", score: 0.1 }];
    const b = [{ id: "b", score: 1 }, { id: "c", score: 0.5 }, { id: "a", score: 0.1 }];
    expect(topKOverlap(a, b, 2)).toBe(1);
  });
});

describe("maps and groups", () => {
  it("PCA finds the axis of greatest spread first", () => {
    const pts = [
      [-2, 0.1, 0],
      [-1, -0.1, 0],
      [1, 0.1, 0],
      [2, -0.1, 0],
    ];
    const { points, explained, project } = pca2(pts);
    expect(explained[0]).toBeGreaterThan(0.95);
    expect(Math.abs(points[3][0] - points[0][0])).toBeCloseTo(4, 1);
    expect(project([0, 0, 0])[0]).toBeCloseTo(0, 6);
  });

  it("k-means separates obvious groups, deterministically", () => {
    const v = docs.map((d) => d.vector);
    const a = kmeans(v, 2);
    expect(a[0]).toBe(a[1]);
    expect(a[2]).not.toBe(a[0]);
    expect(kmeans(v, 2)).toEqual(a);
    expect(kmeans(v, 10)).toHaveLength(4);
    expect(kmeans([], 3)).toEqual([]);
  });

  it("lists near-duplicates above the threshold, closest first", () => {
    const d = nearDuplicates(docs, 0.9);
    expect(d[0]).toMatchObject({ a: "a", b: "b" });
    expect(d.every((p) => p.score >= 0.9)).toBe(true);
  });

  it("L2 of unit vectors matches sqrt(2 - 2cos)", () => {
    const [x, y] = [docs[0].vector, docs[3].vector];
    const cos = x.reduce((s, v, i) => s + v * y[i], 0);
    expect(l2(x, y)).toBeCloseTo(Math.sqrt(2 - 2 * cos));
  });
});
