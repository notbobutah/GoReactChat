/**
 * The algorithms /vectorplayground illustrates live, run in the browser over
 * the samples it already holds. Each is the textbook form, kept small enough
 * to read; none is tuned for scale.
 */

import { cosine, norm } from "@/lib/vectors";

export type Doc = { id: string; text: string; vector: number[] };
export type Scored = { id: string; score: number };

// --- similarity metrics -------------------------------------------------------

export function dot(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Euclidean distance. */
export function l2(a: number[], b: number[]): number {
  if (a.length !== b.length) return Infinity;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

// --- keyword retrieval (sparse) ---------------------------------------------

// Enough stopwords that "the" does not decide a keyword ranking. Dense models
// need no such list; that difference is part of what the comparison shows.
const STOP = new Set(
  "a an and are as at be by for from has have he her his i in is it its me my of on or our she so that the their them they this to was we were will with you your".split(
    " ",
  ),
);

export function terms(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOP.has(t));
}

function documentFrequencies(docs: string[][]): Map<string, number> {
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  return df;
}

/** TF-IDF vectors (smoothed idf) compared by cosine. */
export function tfidfRank(query: string, docs: Doc[]): Scored[] {
  const toks = docs.map((d) => terms(d.text));
  const df = documentFrequencies(toks);
  const n = docs.length;
  const idf = (t: string) => Math.log((1 + n) / (1 + (df.get(t) ?? 0))) + 1;
  const vec = (ts: string[]) => {
    const tf = new Map<string, number>();
    for (const t of ts) tf.set(t, (tf.get(t) ?? 0) + 1);
    const v = new Map<string, number>();
    for (const [t, c] of tf) v.set(t, c * idf(t));
    return v;
  };
  const sparseCos = (a: Map<string, number>, b: Map<string, number>) => {
    let d = 0;
    for (const [t, x] of a) d += x * (b.get(t) ?? 0);
    const na = Math.sqrt([...a.values()].reduce((s, x) => s + x * x, 0));
    const nb = Math.sqrt([...b.values()].reduce((s, x) => s + x * x, 0));
    return na && nb ? d / (na * nb) : 0;
  };
  const q = vec(terms(query));
  return sortScores(docs.map((d, i) => ({ id: d.id, score: sparseCos(q, vec(toks[i])) })));
}

/** Okapi BM25, k1 = 1.5, b = 0.75. */
export function bm25Rank(query: string, docs: Doc[], k1 = 1.5, b = 0.75): Scored[] {
  const toks = docs.map((d) => terms(d.text));
  const df = documentFrequencies(toks);
  const n = docs.length;
  const avg = toks.reduce((s, t) => s + t.length, 0) / Math.max(1, n);
  const q = [...new Set(terms(query))];
  return sortScores(
    docs.map((d, i) => {
      let s = 0;
      for (const t of q) {
        const f = toks[i].filter((x) => x === t).length;
        if (!f) continue;
        const nt = df.get(t) ?? 0;
        const idf = Math.log(1 + (n - nt + 0.5) / (nt + 0.5));
        s += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * toks[i].length) / (avg || 1)));
      }
      return { id: d.id, score: s };
    }),
  );
}

// --- dense retrieval ------------------------------------------------------------

export function denseRank(q: number[], docs: Doc[]): Scored[] {
  return sortScores(docs.map((d) => ({ id: d.id, score: cosine(q, d.vector) })));
}

/**
 * Reciprocal rank fusion: each list contributes 1 / (k + rank). Only ranks are
 * used, so a cosine and a BM25 score never have to share a scale. Items with a
 * zero score in a list are treated as absent from it.
 */
export function rrf(lists: Scored[][], k = 60): Scored[] {
  const acc = new Map<string, number>();
  for (const list of lists) {
    list
      .filter((s) => s.score > 0)
      .forEach((s, rank) => acc.set(s.id, (acc.get(s.id) ?? 0) + 1 / (k + rank + 1)));
  }
  return sortScores([...acc].map(([id, score]) => ({ id, score })));
}

/**
 * Maximal marginal relevance: pick, one at a time, the sample that is most like
 * the query and least like what has already been picked. lambda = 1 is plain
 * similarity ranking; lower values trade relevance for variety.
 */
export function mmr(q: number[], docs: Doc[], k: number, lambda = 0.5): Scored[] {
  const left = [...docs];
  const picked: Doc[] = [];
  const out: Scored[] = [];
  while (picked.length < k && left.length) {
    let best = 0;
    let bestScore = -Infinity;
    left.forEach((d, i) => {
      const rel = cosine(q, d.vector);
      const red = picked.length ? Math.max(...picked.map((p) => cosine(p.vector, d.vector))) : 0;
      const s = lambda * rel - (1 - lambda) * red;
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    });
    const [d] = left.splice(best, 1);
    picked.push(d);
    out.push({ id: d.id, score: bestScore });
  }
  return out;
}

// --- compression ----------------------------------------------------------------

/** Symmetric int8: one scale per vector, so 1 byte per dimension plus 4. */
export function quantizeInt8(v: number[]): { q: number[]; scale: number } {
  const m = v.reduce((x, y) => Math.max(x, Math.abs(y)), 0) || 1;
  const scale = m / 127;
  return { q: v.map((x) => Math.round(x / scale)), scale };
}

export function dequantizeInt8({ q, scale }: { q: number[]; scale: number }): number[] {
  return q.map((x) => x * scale);
}

/** 1 bit per dimension: the sign. 384 dims become 48 bytes. */
export function binarize(v: number[]): boolean[] {
  return v.map((x) => x > 0);
}

/** Share of bits that agree, 0..1 — the binary stand-in for similarity. */
export function hammingSimilarity(a: boolean[], b: boolean[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let same = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same++;
  return same / a.length;
}

export function int8Rank(q: number[], docs: Doc[]): Scored[] {
  const qq = dequantizeInt8(quantizeInt8(q));
  return sortScores(docs.map((d) => ({ id: d.id, score: cosine(qq, dequantizeInt8(quantizeInt8(d.vector))) })));
}

export function binaryRank(q: number[], docs: Doc[]): Scored[] {
  const qb = binarize(q);
  return sortScores(docs.map((d) => ({ id: d.id, score: hammingSimilarity(qb, binarize(d.vector)) })));
}

/** How many of the reference top-k the other ranking also has in its top-k. */
export function topKOverlap(reference: Scored[], other: Scored[], k: number): number {
  const ref = new Set(reference.slice(0, k).map((s) => s.id));
  return other.slice(0, k).filter((s) => ref.has(s.id)).length;
}

export const BYTES = { float32: (d: number) => d * 4, int8: (d: number) => d + 4, binary: (d: number) => Math.ceil(d / 8) };

// --- maps and groups --------------------------------------------------------------

/**
 * PCA to two dimensions by power iteration on the centred data. Returns the
 * projected points and the mean and axes, so a query can be placed on the same
 * map. Deterministic: the start vector is fixed, so the map does not jump
 * between renders.
 */
export function pca2(vectors: number[][]): {
  points: [number, number][];
  project: (v: number[]) => [number, number];
  explained: [number, number];
} {
  const n = vectors.length;
  const d = vectors[0]?.length ?? 0;
  const mean = new Array(d).fill(0);
  for (const v of vectors) for (let i = 0; i < d; i++) mean[i] += v[i] / n;
  const X = vectors.map((v) => v.map((x, i) => x - mean[i]));
  const total = X.reduce((s, r) => s + r.reduce((t, x) => t + x * x, 0), 0) || 1;

  const axes: number[][] = [];
  const variances: number[] = [];
  for (let c = 0; c < 2; c++) {
    let w = Array.from({ length: d }, (_, i) => Math.sin(i + 1 + c));
    for (let it = 0; it < 100; it++) {
      // w ← Xᵀ X w, with earlier axes projected out.
      const xw = X.map((r) => dot(r, w));
      let next = new Array(d).fill(0);
      X.forEach((r, j) => r.forEach((x, i) => (next[i] += x * xw[j])));
      for (const a of axes) {
        const p = dot(next, a);
        next = next.map((x, i) => x - p * a[i]);
      }
      const nn = norm(next);
      if (nn === 0) break;
      w = next.map((x) => x / nn);
    }
    axes.push(w);
    variances.push(X.reduce((s, r) => s + dot(r, w) ** 2, 0));
  }
  const project = (v: number[]): [number, number] => {
    const c = v.map((x, i) => x - mean[i]);
    return [dot(c, axes[0] ?? []), dot(c, axes[1] ?? [])];
  };
  return {
    points: vectors.map(project),
    project,
    explained: [variances[0] / total, variances[1] / total],
  };
}

/**
 * k-means with farthest-point initialisation (deterministic, unlike k-means++),
 * on unit vectors, so Euclidean and cosine agree on who is nearest.
 */
export function kmeans(vectors: number[][], k: number, iterations = 25): number[] {
  const n = vectors.length;
  if (n === 0) return [];
  k = Math.max(1, Math.min(k, n));
  const centres = [vectors[0]];
  while (centres.length < k) {
    let far = 0;
    let farD = -1;
    vectors.forEach((v, i) => {
      const dmin = Math.min(...centres.map((c) => l2(v, c)));
      if (dmin > farD) {
        farD = dmin;
        far = i;
      }
    });
    centres.push(vectors[far]);
  }
  let assign = new Array(n).fill(0);
  for (let it = 0; it < iterations; it++) {
    const next = vectors.map((v) => {
      let best = 0;
      centres.forEach((c, j) => {
        if (l2(v, c) < l2(v, centres[best])) best = j;
      });
      return best;
    });
    const same = next.every((a, i) => a === assign[i]);
    assign = next;
    for (let j = 0; j < k; j++) {
      const members = vectors.filter((_, i) => assign[i] === j);
      if (!members.length) continue;
      centres[j] = members[0].map((_, dIdx) => members.reduce((s, m) => s + m[dIdx], 0) / members.length);
    }
    if (same && it > 0) break;
  }
  return assign;
}

/** Pairs whose cosine similarity is at least `threshold`, most similar first. */
export function nearDuplicates(docs: Doc[], threshold: number): { a: string; b: string; score: number }[] {
  const out: { a: string; b: string; score: number }[] = [];
  for (let i = 0; i < docs.length; i++)
    for (let j = i + 1; j < docs.length; j++) {
      const s = cosine(docs[i].vector, docs[j].vector);
      if (s >= threshold) out.push({ a: docs[i].id, b: docs[j].id, score: s });
    }
  return out.sort((x, y) => y.score - x.score);
}

function sortScores(s: Scored[]): Scored[] {
  return s.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
