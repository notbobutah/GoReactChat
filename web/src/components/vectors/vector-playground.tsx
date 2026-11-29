"use client";

import { useEffect, useState, type FormEvent } from "react";

import { AlgorithmCatalog } from "@/components/vectors/algorithm-catalog";
import { AlgorithmExplorer } from "@/components/vectors/algorithm-explorer";
import { Tokens, VectorView } from "@/components/vectors/vector-view";
import {
  addSample,
  cosine,
  deleteSample,
  embed,
  listSamples,
  MAX_TEXT_CHARS,
  resetSamples,
  search,
  type Embedding,
  type Sample,
  type SearchResult,
} from "@/lib/vectors";

type SamplesState = { status: "loading" } | { status: "ready"; samples: Sample[] } | { status: "error"; error: string };

const panel = "space-y-4 rounded-lg border border-black/10 p-5 dark:border-white/10";
const button =
  "rounded-md border border-black/15 px-3 py-1.5 text-sm hover:bg-black/5 disabled:opacity-40 dark:border-white/20 dark:hover:bg-white/10";
const primary =
  "rounded-md bg-foreground px-3 py-1.5 text-sm text-background hover:opacity-90 disabled:opacity-40";
const input =
  "w-full rounded-md border border-black/15 bg-transparent px-3 py-2 text-sm outline-none focus:border-black/40 dark:border-white/20 dark:focus:border-white/50";

export function VectorPlayground({ initial = { status: "loading" } }: { initial?: SamplesState }) {
  const [samples, setSamples] = useState<SamplesState>(initial);
  const [text, setText] = useState("");
  const [current, setCurrent] = useState<Embedding | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [k, setK] = useState(5);
  const [found, setFound] = useState<SearchResult | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const r = await listSamples(controller.signal);
      if (controller.signal.aborted) return;
      setSamples(r.ok ? { status: "ready", samples: r.value } : { status: "error", error: r.error });
    })();
    return () => controller.abort();
  }, []);

  const list = samples.status === "ready" ? samples.samples : [];
  const trimmed = text.trim();

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  }

  const onVectorize = () =>
    run("vectorize", async () => {
      const r = await embed(trimmed);
      if (r.ok) setCurrent(r.value);
      else setError(r.error);
    });

  const onAdd = (e?: FormEvent) => {
    e?.preventDefault();
    if (!trimmed) return;
    return run("add", async () => {
      const r = await addSample(trimmed);
      if (!r.ok) return setError(r.error);
      setCurrent(r.value);
      setText("");
      setSamples({ status: "ready", samples: [...list, r.value] });
    });
  };

  const onDelete = (id: string) =>
    run(`delete:${id}`, async () => {
      const r = await deleteSample(id);
      if (!r.ok) return setError(r.error);
      setSamples({ status: "ready", samples: list.filter((s) => s.id !== id) });
      setFound(null);
    });

  const onReset = () =>
    run("reset", async () => {
      const r = await resetSamples();
      if (!r.ok) return setError(r.error);
      setSamples({ status: "ready", samples: r.value });
      setFound(null);
    });

  const onSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy("search");
    setSearchError(null);
    const r = await search(query.trim(), k);
    setBusy(null);
    if (r.ok) setFound(r.value);
    else setSearchError(r.error);
  };

  return (
    <div className="space-y-8">
      {/* --- 1. sentence → vector ------------------------------------------ */}
      <section className={panel} aria-labelledby="vp-embed">
        <h2 id="vp-embed" className="text-lg font-medium">
          1 · Turn a sentence into a vector
        </h2>
        <form onSubmit={onAdd} className="space-y-3">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={MAX_TEXT_CHARS}
            rows={2}
            placeholder="Type a sentence, e.g. “My kitten naps in the sun.”"
            aria-label="Sentence to vectorize"
            className={input}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={button} disabled={!trimmed || busy !== null} onClick={onVectorize}>
              {busy === "vectorize" ? "Vectorizing…" : "Vectorize"}
            </button>
            <button type="submit" className={primary} disabled={!trimmed || busy !== null}>
              {busy === "add" ? "Adding…" : "Add to samples"}
            </button>
            <span className="ml-auto text-[11px] text-black/40 dark:text-white/40">
              {text.length}/{MAX_TEXT_CHARS}
            </span>
          </div>
        </form>
        {error ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        ) : null}
        {current ? (
          <div className="space-y-3 border-t border-black/10 pt-4 dark:border-white/10">
            <p className="text-sm">
              <span className="text-black/50 dark:text-white/50">Vector for </span>“{current.text}”
            </p>
            <Tokens tokens={current.tokens} />
            <VectorView vector={current.vector} />
          </div>
        ) : null}
      </section>

      {/* --- 2. the store -------------------------------------------------- */}
      <section className={panel} aria-labelledby="vp-samples">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 id="vp-samples" className="text-lg font-medium">
            2 · Samples in ChromaDB
          </h2>
          <span className="text-xs text-black/50 dark:text-white/50">
            {samples.status === "ready" ? `${list.length} stored, in memory` : null}
          </span>
          <button type="button" className={`${button} ml-auto`} disabled={busy !== null} onClick={onReset}>
            {busy === "reset" ? "Resetting…" : "Reset to examples"}
          </button>
        </div>
        {samples.status === "loading" ? (
          <p className="text-sm text-black/50 dark:text-white/50">Loading samples…</p>
        ) : samples.status === "error" ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {samples.error}
          </p>
        ) : list.length === 0 ? (
          <p className="text-sm text-black/50 dark:text-white/50">No samples yet. Add a sentence above.</p>
        ) : (
          <ul className="divide-y divide-black/10 dark:divide-white/10">
            {list.map((s) => (
              <li key={s.id} className="space-y-2 py-3">
                <div className="flex items-start gap-3">
                  <p className="flex-1 text-sm">{s.text}</p>
                  {current ? (
                    <span
                      title="Cosine similarity to the vector in section 1"
                      className="shrink-0 font-mono text-[11px] text-black/50 dark:text-white/50"
                    >
                      cos {cosine(current.vector, s.vector).toFixed(3)}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Delete “${s.text}”`}
                    disabled={busy !== null}
                    onClick={() => onDelete(s.id)}
                    className="shrink-0 text-xs text-black/40 hover:text-red-600 disabled:opacity-40 dark:text-white/40"
                  >
                    delete
                  </button>
                </div>
                <VectorView vector={s.vector} compact />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* --- 3. search ----------------------------------------------------- */}
      <section className={panel} aria-labelledby="vp-search">
        <h2 id="vp-search" className="text-lg font-medium">
          3 · Search across all samples
        </h2>
        <form onSubmit={onSearch} className="flex flex-wrap gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={MAX_TEXT_CHARS}
            placeholder="A word or phrase, e.g. “pet” or “finance”"
            aria-label="Search query"
            className={`${input} min-w-48 flex-1`}
          />
          <label className="flex items-center gap-1 text-xs text-black/60 dark:text-white/60">
            top
            <select
              value={k}
              onChange={(e) => setK(Number(e.target.value))}
              className="rounded-md border border-black/15 bg-transparent px-1 py-1.5 dark:border-white/20"
            >
              {[3, 5, 10, 20].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className={primary} disabled={!query.trim() || busy !== null}>
            {busy === "search" ? "Searching…" : "Search"}
          </button>
        </form>
        {searchError ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {searchError}
          </p>
        ) : null}
        {found ? <SearchResults result={found} /> : null}
      </section>

      <AlgorithmCatalog />
      <AlgorithmExplorer samples={list} />
    </div>
  );
}

export function SearchResults({ result }: { result: SearchResult }) {
  const exact = new Set(result.exactIds);
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-xs text-black/50 dark:text-white/50">Query vector for “{result.query}”</p>
        <Tokens tokens={result.tokens} />
        <VectorView vector={result.vector} compact />
      </div>
      {result.results.length === 0 ? (
        <p className="text-sm text-black/50 dark:text-white/50">No samples to search.</p>
      ) : (
        <ol className="space-y-2">
          {result.results.map((h, i) => (
            <li key={h.id} className="space-y-1">
              <div className="flex items-baseline gap-2 text-sm">
                <span className="w-5 shrink-0 text-black/40 dark:text-white/40">{i + 1}.</span>
                <span className="flex-1">{h.text}</span>
                {exact.has(h.id) ? (
                  <span className="shrink-0 rounded bg-emerald-600/15 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                    contains “{result.query}”
                  </span>
                ) : null}
                <span className="w-16 shrink-0 text-right font-mono text-[11px]">{h.similarity.toFixed(3)}</span>
              </div>
              <div className="ml-7 h-1.5 rounded bg-black/5 dark:bg-white/5">
                <div
                  className="h-1.5 rounded bg-foreground/60"
                  style={{ width: `${Math.max(0, Math.min(1, h.similarity)) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
      <p className="text-[11px] text-black/40 dark:text-white/40">
        Ranked by cosine similarity (1 = same direction). {result.exactIds.length} sample
        {result.exactIds.length === 1 ? "" : "s"} contain the exact text; the rest matched on meaning.
      </p>
    </div>
  );
}
