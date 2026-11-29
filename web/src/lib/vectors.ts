/** Client for /api/vectors/*, the backend of /vectorplayground. */

/** A sentence, the tokens the model saw, and the 384-dimensional vector. */
export type Embedding = {
  text: string;
  tokens: string[];
  vector: number[];
};

/** A stored sample. */
export type Sample = Embedding & { id: string };

export type SearchHit = {
  id: string;
  text: string;
  /** Cosine distance as Chroma reports it: 1 − similarity. */
  distance: number;
  similarity: number;
};

export type SearchResult = {
  query: string;
  tokens: string[];
  vector: number[];
  results: SearchHit[];
  /** Samples that contain the query string literally (case-sensitive). */
  exactIds: string[];
};

/** Every call settles on one of these; none of them throw. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/** Mirrors the Go proxy and vectorlab. */
export const MAX_TEXT_CHARS = 500;
export const MODEL = "all-MiniLM-L6-v2";
export const DIMENSIONS = 384;

// Same-origin by default, for the reasons given in chat-client.ts.
const baseUrl = process.env.NEXT_PUBLIC_LUMI_URL ?? "";

const UNAVAILABLE = "The vector playground is unavailable right now.";

/** One /api/vectors call; exported for the attention client, which shares the sidecar. */
export async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Result<T>> {
  try {
    const res = await fetch(`${baseUrl}/api/vectors${path}`, {
      method,
      signal,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 204) return { ok: true, value: undefined as T };
    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok) {
      const message = typeof json?.error === "string" && json.error && res.status < 500 ? json.error : UNAVAILABLE;
      return { ok: false, error: message };
    }
    if (json === null) return { ok: false, error: UNAVAILABLE };
    return { ok: true, value: json };
  } catch {
    return { ok: false, error: UNAVAILABLE };
  }
}

export async function listSamples(signal?: AbortSignal): Promise<Result<Sample[]>> {
  const r = await call<{ samples?: Sample[] }>("GET", "/samples", undefined, signal);
  if (!r.ok) return r;
  return Array.isArray(r.value.samples) ? { ok: true, value: r.value.samples } : { ok: false, error: UNAVAILABLE };
}

export function embed(text: string): Promise<Result<Embedding>> {
  return call("POST", "/embed", { text });
}

export function addSample(text: string): Promise<Result<Sample>> {
  return call("POST", "/samples", { text });
}

export function deleteSample(id: string): Promise<Result<void>> {
  return call("DELETE", `/samples/${encodeURIComponent(id)}`);
}

export function search(query: string, k: number): Promise<Result<SearchResult>> {
  return call("POST", "/search", { query, k });
}

export async function resetSamples(): Promise<Result<Sample[]>> {
  const r = await call<{ samples?: Sample[] }>("POST", "/reset");
  if (!r.ok) return r;
  return Array.isArray(r.value.samples) ? { ok: true, value: r.value.samples } : { ok: false, error: UNAVAILABLE };
}

/** Euclidean length. The model's vectors are normalized, so this reads ≈ 1. */
export function norm(v: number[]): number {
  return Math.sqrt(v.reduce((s, x) => s + x * x, 0));
}

/** Cosine similarity; 0 when either vector is empty or zero, or lengths differ. */
export function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  const n = norm(a) * norm(b);
  return n === 0 ? 0 : dot / n;
}

/** The largest |component|, for scaling a heatmap. Never 0. */
export function maxAbs(v: number[]): number {
  return v.reduce((m, x) => Math.max(m, Math.abs(x)), 0) || 1;
}

/**
 * A diverging colour for one component: blue for negative, red for positive,
 * transparent at zero. `scale` is the magnitude that maps to full strength.
 */
export function cellColor(x: number, scale: number): string {
  const t = Math.min(1, Math.abs(x) / scale);
  const alpha = Math.round(t * 100) / 100;
  return x < 0 ? `rgba(37, 99, 235, ${alpha})` : `rgba(220, 38, 38, ${alpha})`;
}

/** "[0.0123, -0.0456, …]" — the first `n` components to four places. */
export function formatVector(v: number[], n = v.length): string {
  const shown = v.slice(0, n).map((x) => x.toFixed(4));
  return `[${shown.join(", ")}${n < v.length ? ", …" : ""}]`;
}
