/**
 * Client and maths for /attentionplayground.
 *
 * The weights come from the same all-MiniLM-L6-v2 that /vectorplayground uses
 * (vectorlab/attention.py reads them out of the model's own Softmax nodes).
 * The worked example in section 3 is computed here, in the browser, from small
 * hand-picked vectors, so every step can be shown.
 */

import { call, type Result } from "@/lib/vectors";

/** weights[layer][head][i][j]: how much token i draws from token j, in thousandths. */
export type AttentionResult = {
  text: string;
  tokens: string[];
  layers: number;
  heads: number;
  truncated: boolean;
  weights: number[][][][];
};

export type ContextStage = { label: string; similarity: number[][] };

export type ContextResult = {
  word: string;
  sentences: { text: string; tokens: string[]; index: number }[];
  stages: ContextStage[];
};

/** Mirrors the Go proxy and vectorlab. */
export const MAX_ATTENTION_CHARS = 160;
export const MAX_CONTEXT_TEXTS = 4;
export const LAYERS = 6;
export const HEADS = 12;

export function fetchAttention(
  text: string,
  signal?: AbortSignal,
): Promise<Result<AttentionResult>> {
  return call("POST", "/attention", { text }, signal);
}

export function fetchContextual(
  texts: string[],
  word: string,
): Promise<Result<ContextResult>> {
  return call("POST", "/contextual", { texts, word });
}

// --- reading real weights ------------------------------------------------------

/** A token × token matrix of fractions (rows sum to ~1). */
export type Matrix = number[][];

export const isSpecial = (token: string) =>
  token === "[CLS]" || token === "[SEP]";

/** One head as fractions, or every head of a layer averaged when head is null. */
export function headMatrix(
  r: AttentionResult,
  layer: number,
  head: number | null,
): Matrix {
  const heads = r.weights[layer];
  if (head !== null) return heads[head].map((row) => row.map((w) => w / 1000));
  const n = r.tokens.length;
  return Array.from({ length: n }, (_, i) =>
    Array.from(
      { length: n },
      (_, j) => heads.reduce((s, h) => s + h[i][j], 0) / heads.length / 1000,
    ),
  );
}

/**
 * The matrix with [CLS] and [SEP] removed and each row rescaled to sum to 1.
 *
 * Many heads park most of their weight on those two tokens when they have
 * nothing to do (an "attention sink"); taking them out shows how the rest is
 * shared among the words. It is a view, not what the model computed.
 */
export function withoutSpecial(
  tokens: string[],
  m: Matrix,
): { tokens: string[]; matrix: Matrix; index: number[] } {
  const index = tokens
    .map((t, i) => (isSpecial(t) ? -1 : i))
    .filter((i) => i >= 0);
  const matrix = index.map((i) => {
    const row = index.map((j) => m[i][j]);
    const sum = row.reduce((s, w) => s + w, 0);
    return sum > 0 ? row.map((w) => w / sum) : row;
  });
  return { tokens: index.map((i) => tokens[i]), matrix, index };
}

export type HeadKind =
  "previous word" | "next word" | "itself" | "[CLS]/[SEP]" | "spread out";

/**
 * A one-phrase description of what a head mostly does, from where its weight
 * lands on average. Real heads mix behaviours; this names the dominant one.
 */
export function describeHead(
  tokens: string[],
  m: Matrix,
): { kind: HeadKind; share: number } {
  const n = tokens.length;
  const words = tokens.map((_, i) => i).filter((i) => !isSpecial(tokens[i]));
  if (words.length === 0) return { kind: "spread out", share: 0 };
  const mean = (f: (i: number) => number) =>
    words.reduce((s, i) => s + f(i), 0) / words.length;
  const scores: [HeadKind, number][] = [
    ["previous word", mean((i) => (i > 0 ? m[i][i - 1] : 0))],
    ["next word", mean((i) => (i < n - 1 ? m[i][i + 1] : 0))],
    ["itself", mean((i) => m[i][i])],
    [
      "[CLS]/[SEP]",
      mean((i) =>
        tokens.reduce((s, t, j) => s + (isSpecial(t) ? m[i][j] : 0), 0),
      ),
    ],
  ];
  const [kind, share] = scores.reduce((a, b) => (b[1] > a[1] ? b : a));
  return share >= 0.4 ? { kind, share } : { kind: "spread out", share };
}

/** The k tokens a row draws from most, largest first. */
export function strongest(
  row: number[],
  tokens: string[],
  k = 3,
): { token: string; index: number; weight: number }[] {
  return row
    .map((weight, index) => ({ token: tokens[index], index, weight }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, k);
}

// --- the worked example ----------------------------------------------------------

/** Softmax that treats -Infinity as "masked out" (weight 0). */
export function softmax(xs: number[]): number[] {
  const max = Math.max(...xs.filter((x) => x !== -Infinity));
  if (!Number.isFinite(max)) return xs.map(() => 0);
  const e = xs.map((x) => (x === -Infinity ? 0 : Math.exp(x - max)));
  const sum = e.reduce((s, x) => s + x, 0);
  return e.map((x) => x / sum);
}

const dot = (a: number[], b: number[]) =>
  a.reduce((s, x, i) => s + x * b[i], 0);

export type Toy = {
  tokens: string[];
  q: number[][];
  k: number[][];
  v: number[][];
};

/**
 * Four tokens with four-dimensional queries, keys and values, picked by hand so
 * the arithmetic is readable. The values are one-hot, so a token's output is
 * literally the share it took from each word.
 *
 * "sat" asks for its subject: its query lines up with the key of "cat".
 */
export const TOY: Toy = {
  tokens: ["the", "cat", "sat", "down"],
  q: [
    [0, 0, 1, 0],
    [0, 1, 0, 0],
    [2, 0, 0, 1],
    [0, 2, 0, 0],
  ],
  k: [
    [0, 0, 1, 0],
    [1, 0, 0, 1],
    [0, 1, 0, 1],
    [0, 1, 1, 0],
  ],
  v: [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ],
};

export type HeadStep = {
  /** q · k for every key. */
  scores: number[];
  /** scores / √d, or -Infinity where the causal mask hides a later token. */
  scaled: number[];
  /** softmax of the scaled scores: the attention weights. */
  weights: number[];
  /** Σ weight × value: the token's new vector. */
  output: number[];
};

/**
 * One query through one head. With `causal`, a token may only look at itself
 * and the tokens before it, as in GPT-style models that write left to right;
 * MiniLM is an encoder and looks both ways.
 */
export function headStep(toy: Toy, query: number, causal = false): HeadStep {
  const d = toy.q[query].length;
  const scores = toy.k.map((key) => dot(toy.q[query], key));
  const scaled = scores.map((s, j) =>
    causal && j > query ? -Infinity : s / Math.sqrt(d),
  );
  const weights = softmax(scaled);
  const output = toy.v[0].map((_, c) =>
    toy.v.reduce((s, v, j) => s + weights[j] * v[c], 0),
  );
  return { scores, scaled, weights, output };
}
