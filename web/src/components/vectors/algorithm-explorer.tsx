"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import {
  binaryRank,
  bm25Rank,
  BYTES,
  denseRank,
  dot,
  int8Rank,
  kmeans,
  l2,
  mmr,
  nearDuplicates,
  pca2,
  rrf,
  tfidfRank,
  topKOverlap,
  type Doc,
  type Scored,
} from "@/lib/vector-algos";
import { cosine, embed, MAX_TEXT_CHARS, type Embedding } from "@/lib/vectors";

const panel = "space-y-4 rounded-lg border border-black/10 p-5 dark:border-white/10";
const input =
  "rounded-md border border-black/15 bg-transparent px-3 py-2 text-sm outline-none focus:border-black/40 dark:border-white/20 dark:focus:border-white/50";
const primary = "rounded-md bg-foreground px-3 py-1.5 text-sm text-background hover:opacity-90 disabled:opacity-40";
const muted = "text-black/50 dark:text-white/50";

// Distinguishable in light and dark.
const CLUSTER_COLORS = ["#2563eb", "#dc2626", "#16a34a", "#d97706", "#9333ea", "#0891b2"];

/**
 * Sections 5–8: the catalogue's live entries, computed in the browser from the
 * samples the page already holds. Only the query is sent to the server, to be
 * embedded.
 */
export function AlgorithmExplorer({
  samples,
  initialQuery = null,
}: {
  samples: Doc[];
  initialQuery?: Embedding | null;
}) {
  const [text, setText] = useState("pet");
  const [q, setQ] = useState<Embedding | null>(initialQuery);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(query: string) {
    setBusy(true);
    setError(null);
    const r = await embed(query);
    setBusy(false);
    if (r.ok) setQ(r.value);
    else setError(r.error);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (text.trim()) await run(text.trim());
  }

  // Run the default query once the samples arrive, so sections 5 and 7 are
  // never empty on first view. Once only: after that the visitor drives.
  const autoRan = useRef(initialQuery !== null);
  useEffect(() => {
    if (autoRan.current || samples.length === 0) return;
    autoRan.current = true;
    void run("pet");
  }, [samples.length]);

  return (
    <div className="space-y-8">
      <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2 rounded-lg bg-black/[0.03] p-4 dark:bg-white/[0.04]">
        <label htmlFor="vp-algo-q" className="text-sm">
          Query for sections 5 and 7
        </label>
        <input
          id="vp-algo-q"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_TEXT_CHARS}
          className={`${input} min-w-48 flex-1`}
        />
        <button type="submit" className={primary} disabled={busy || !text.trim()}>
          {busy ? "Embedding…" : "Run all algorithms"}
        </button>
        {error ? (
          <p role="alert" className="w-full text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        ) : null}
      </form>

      <CompareSection samples={samples} q={q} />
      <MapSection samples={samples} q={q} />
      <QuantizeSection samples={samples} q={q} />
      <HnswDiagram />
    </div>
  );
}

function NeedQuery() {
  return <p className={`text-sm ${muted}`}>Run a query above to fill this in.</p>;
}

function textOf(samples: Doc[]) {
  return new Map(samples.map((s) => [s.id, s.text]));
}

function RankList({ title, note, ranked, texts, k, digits = 3 }: {
  title: string;
  note: string;
  ranked: Scored[];
  texts: Map<string, string>;
  k: number;
  digits?: number;
}) {
  const top = ranked.slice(0, k);
  return (
    <div className="min-w-0 space-y-2">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        <p className={`text-[11px] ${muted}`}>{note}</p>
      </div>
      <ol className="space-y-1">
        {top.map((s, i) => (
          <li key={s.id} className="flex gap-2 text-xs">
            <span className={`w-4 shrink-0 ${muted}`}>{i + 1}.</span>
            <span className={`flex-1 truncate ${s.score > 0 ? "" : muted}`} title={texts.get(s.id)}>
              {texts.get(s.id)}
            </span>
            <span className="shrink-0 font-mono text-[10px]">{s.score.toFixed(digits)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// --- 5 · retrieval compared ---------------------------------------------------

function CompareSection({ samples, q }: { samples: Doc[]; q: Embedding | null }) {
  const [lambda, setLambda] = useState(0.5);
  const k = 5;
  const texts = textOf(samples);
  const r = useMemo(() => {
    if (!q || !samples.length) return null;
    const dense = denseRank(q.vector, samples);
    const bm25 = bm25Rank(q.text, samples);
    return { dense, bm25, tfidf: tfidfRank(q.text, samples), hybrid: rrf([dense, bm25]) };
  }, [q, samples]);
  const diverse = useMemo(() => (q && samples.length ? mmr(q.vector, samples, k, lambda) : []), [q, samples, lambda]);
  const keywordHits = r ? r.bm25.filter((s) => s.score > 0).length : 0;

  return (
    <section id="vp-compare" className={panel} aria-labelledby="vp-compare-h">
      <h2 id="vp-compare-h" className="text-lg font-medium">
        5 · One query, five retrieval algorithms
      </h2>
      {!r || !q ? (
        <NeedQuery />
      ) : (
        <>
          <p className={`text-xs ${muted}`}>
            “{q.text}” appears literally in {keywordHits} of {samples.length} samples, so the keyword methods can only rank
            those; the rest score 0 (greyed). The dense model ranks every sample by meaning.
          </p>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            <RankList title="Dense (MiniLM, cosine)" note="Meaning; what section 3 uses" ranked={r.dense} texts={texts} k={k} />
            <RankList title="TF-IDF" note="Rare shared words, cosine of sparse vectors" ranked={r.tfidf} texts={texts} k={k} />
            <RankList title="BM25" note="Keyword ranking with length normalisation" ranked={r.bm25} texts={texts} k={k} />
            <RankList
              title="Hybrid (RRF of dense + BM25)"
              note="1/(60 + rank) summed across both lists"
              ranked={r.hybrid}
              texts={texts}
              k={k}
              digits={4}
            />
            <div className="space-y-2">
              <RankList
                title={`MMR (λ = ${lambda.toFixed(1)})`}
                note="Relevance minus similarity to what is already picked"
                ranked={diverse}
                texts={texts}
                k={k}
              />
              <input
                type="range"
                min={0}
                max={1}
                step={0.1}
                value={lambda}
                onChange={(e) => setLambda(Number(e.target.value))}
                aria-label="MMR lambda"
                className="w-full"
              />
              <p className={`text-[10px] ${muted}`}>1 = pure relevance · 0 = pure variety</p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <h3 className="mb-2 text-sm font-medium">Same top 5, three metrics</h3>
            <table className="w-full text-xs">
              <thead className={`text-left ${muted}`}>
                <tr>
                  <th className="py-1 font-normal">Sample</th>
                  <th className="py-1 text-right font-normal">cosine ↑</th>
                  <th className="py-1 text-right font-normal">dot ↑</th>
                  <th className="py-1 text-right font-normal">L2 ↓</th>
                </tr>
              </thead>
              <tbody>
                {r.dense.slice(0, k).map((s) => {
                  const v = samples.find((d) => d.id === s.id)!.vector;
                  return (
                    <tr key={s.id} className="border-t border-black/5 dark:border-white/5">
                      <td className="max-w-0 truncate py-1 pr-2">{texts.get(s.id)}</td>
                      <td className="py-1 text-right font-mono">{cosine(q.vector, v).toFixed(4)}</td>
                      <td className="py-1 text-right font-mono">{dot(q.vector, v).toFixed(4)}</td>
                      <td className="py-1 text-right font-mono">{l2(q.vector, v).toFixed(4)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className={`mt-2 text-[11px] ${muted}`}>
              The vectors are unit length, so dot equals cosine and L2 = √(2 − 2·cos): all three give the same order.
              They only disagree on vectors that are not normalised.
            </p>
          </div>
        </>
      )}
    </section>
  );
}

// --- 6 · map, clusters, duplicates --------------------------------------------

function MapSection({ samples, q }: { samples: Doc[]; q: Embedding | null }) {
  const [k, setK] = useState(4);
  const [threshold, setThreshold] = useState(0.8);
  const texts = textOf(samples);
  const map = useMemo(() => (samples.length >= 3 ? pca2(samples.map((s) => s.vector)) : null), [samples]);
  const clusters = useMemo(() => kmeans(samples.map((s) => s.vector), k), [samples, k]);
  const dupes = useMemo(() => nearDuplicates(samples, threshold), [samples, threshold]);

  const W = 560;
  const H = 320;
  const pad = 24;
  const qp = map && q ? map.project(q.vector) : null;
  const all = map ? [...map.points, ...(qp ? [qp] : [])] : [];
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = (x: number) => pad + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * pad);
  const sy = (y: number) => H - pad - ((y - y0) / (y1 - y0 || 1)) * (H - 2 * pad);

  return (
    <section id="vp-map" className={panel} aria-labelledby="vp-map-h">
      <h2 id="vp-map-h" className="text-lg font-medium">
        6 · 384 dimensions on a page: PCA, k-means and duplicates
      </h2>
      {!map ? (
        <p className={`text-sm ${muted}`}>Add at least three samples to draw the map.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-1">
              k-means clusters
              <select
                value={k}
                onChange={(e) => setK(Number(e.target.value))}
                className="rounded border border-black/15 bg-transparent px-1 py-0.5 dark:border-white/20"
              >
                {[2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <span className={muted}>
              The two PCA axes keep {((map.explained[0] + map.explained[1]) * 100).toFixed(0)}% of the variance; the rest
              is flattened away, so nearby dots can still be far apart.
            </span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="PCA map of the samples" className="w-full rounded bg-black/[0.02] dark:bg-white/[0.03]">
            <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} className="stroke-black/10 dark:stroke-white/10" />
            <line x1={pad} y1={pad} x2={pad} y2={H - pad} className="stroke-black/10 dark:stroke-white/10" />
            {map.points.map((p, i) => (
              <g key={samples[i].id}>
                <circle cx={sx(p[0])} cy={sy(p[1])} r={6} fill={CLUSTER_COLORS[clusters[i] % CLUSTER_COLORS.length]} fillOpacity={0.8}>
                  <title>{`${samples[i].text} (cluster ${clusters[i] + 1})`}</title>
                </circle>
                <text
                  x={sx(p[0]) > W * 0.6 ? sx(p[0]) - 9 : sx(p[0]) + 9}
                  y={sy(p[1]) + 3}
                  textAnchor={sx(p[0]) > W * 0.6 ? "end" : "start"}
                  className="fill-black/60 text-[9px] dark:fill-white/60"
                >
                  {samples[i].text.length > 28 ? samples[i].text.slice(0, 27) + "…" : samples[i].text}
                </text>
              </g>
            ))}
            {qp ? (
              <g>
                <path
                  d={`M ${sx(qp[0])} ${sy(qp[1]) - 9} L ${sx(qp[0]) + 3} ${sy(qp[1]) - 3} L ${sx(qp[0]) + 9} ${sy(qp[1]) - 3} L ${sx(qp[0]) + 4} ${sy(qp[1]) + 2} L ${sx(qp[0]) + 6} ${sy(qp[1]) + 8} L ${sx(qp[0])} ${sy(qp[1]) + 4} L ${sx(qp[0]) - 6} ${sy(qp[1]) + 8} L ${sx(qp[0]) - 4} ${sy(qp[1]) + 2} L ${sx(qp[0]) - 9} ${sy(qp[1]) - 3} L ${sx(qp[0]) - 3} ${sy(qp[1]) - 3} Z`}
                  className="fill-foreground"
                />
                <text
                  x={sx(qp[0]) > W * 0.6 ? sx(qp[0]) - 11 : sx(qp[0]) + 11}
                  y={sy(qp[1]) + 4}
                  textAnchor={sx(qp[0]) > W * 0.6 ? "end" : "start"}
                  className="fill-foreground text-[10px] font-medium"
                >
                  “{q!.text}”
                </text>
              </g>
            ) : null}
            <text x={W - pad} y={H - 8} textAnchor="end" className="fill-black/40 text-[9px] dark:fill-white/40">
              PC1 ({(map.explained[0] * 100).toFixed(0)}%)
            </text>
            <text x={8} y={pad - 8} className="fill-black/40 text-[9px] dark:fill-white/40">
              PC2 ({(map.explained[1] * 100).toFixed(0)}%)
            </text>
          </svg>
          <p className={`text-[11px] ${muted}`}>
            Colours are k-means clusters, computed in all 384 dimensions, not on the map. An IVF index works the same way:
            it clusters the vectors, then searches only the clusters nearest the query.
          </p>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <h3 className="text-sm font-medium">Near-duplicates</h3>
              <span className={muted}>Rewordings usually score above 0.8; same-topic sentences around 0.2–0.4.</span>
              <label className="flex items-center gap-2">
                cosine ≥ {threshold.toFixed(2)}
                <input
                  type="range"
                  min={0.3}
                  max={0.95}
                  step={0.05}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  aria-label="Duplicate threshold"
                />
              </label>
            </div>
            {dupes.length === 0 ? (
              <p className={`text-xs ${muted}`}>No pairs at or above this threshold. Lower it to see topic neighbours.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {dupes.slice(0, 8).map((d) => (
                  <li key={d.a + d.b} className="flex gap-2">
                    <span className="shrink-0 font-mono text-[10px]">{d.score.toFixed(3)}</span>
                    <span className="truncate">
                      {texts.get(d.a)} <span className={muted}>↔</span> {texts.get(d.b)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// --- 7 · quantization ----------------------------------------------------------

function QuantizeSection({ samples, q }: { samples: Doc[]; q: Embedding | null }) {
  const k = 5;
  const texts = textOf(samples);
  const d = samples[0]?.vector.length ?? 384;
  const r = useMemo(() => {
    if (!q || !samples.length) return null;
    return { f32: denseRank(q.vector, samples), i8: int8Rank(q.vector, samples), bin: binaryRank(q.vector, samples) };
  }, [q, samples]);
  const kk = Math.min(k, samples.length);

  const rows = r
    ? [
        { name: "float32", bytes: BYTES.float32(d), ranked: r.f32, note: "4 bytes per dimension" },
        { name: "int8 (scalar)", bytes: BYTES.int8(d), ranked: r.i8, note: "1 byte per dimension + a scale" },
        { name: "binary (1 bit)", bytes: BYTES.binary(d), ranked: r.bin, note: "sign only, compared by Hamming" },
      ]
    : [];

  return (
    <section id="vp-quantize" className={panel} aria-labelledby="vp-quantize-h">
      <h2 id="vp-quantize-h" className="text-lg font-medium">
        7 · Smaller vectors: int8 and binary quantization
      </h2>
      {!r ? (
        <NeedQuery />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className={`text-left ${muted}`}>
                <tr>
                  <th className="py-1 font-normal">Precision</th>
                  <th className="py-1 text-right font-normal">bytes / vector</th>
                  <th className="py-1 text-right font-normal">1M vectors</th>
                  <th className="py-1 text-right font-normal">top {kk} kept</th>
                  <th className="py-1 pl-3 font-normal">its #1</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.name} className="border-t border-black/5 dark:border-white/5">
                    <td className="py-1">
                      {row.name}
                      <div className={`text-[10px] ${muted}`}>{row.note}</div>
                    </td>
                    <td className="py-1 text-right font-mono">{row.bytes}</td>
                    <td className="py-1 text-right font-mono">{((row.bytes * 1e6) / 2 ** 20).toFixed(0)} MB</td>
                    <td className="py-1 text-right font-mono">
                      {topKOverlap(r.f32, row.ranked, kk)}/{kk}
                    </td>
                    <td className="max-w-0 truncate py-1 pl-3">{texts.get(row.ranked[0]?.id ?? "")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={`text-[11px] ${muted}`}>
            “Top {kk} kept” is how many of the full-precision top {kk} the compressed vectors still find. Production systems
            often search the binary vectors first, then re-score the shortlist with full vectors.
          </p>
        </>
      )}
    </section>
  );
}

// --- 8 · HNSW ------------------------------------------------------------------

/** A drawing, not a run: the index lives inside Chroma. */
function HnswDiagram() {
  // Fixed node positions per layer; layer 0 has every node.
  const layers = [
    { y: 40, nodes: [2, 9], label: "layer 2: few nodes, long links" },
    { y: 120, nodes: [2, 5, 9, 12], label: "layer 1" },
    { y: 200, nodes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], label: "layer 0: every vector, local links" },
  ];
  const x = (i: number) => 40 + i * 36;
  const path = [
    [0, 2],
    [0, 9],
    [1, 9],
    [1, 12],
    [2, 12],
    [2, 11],
  ];
  return (
    <section id="vp-hnsw" className={panel} aria-labelledby="vp-hnsw-h">
      <h2 id="vp-hnsw-h" className="text-lg font-medium">
        8 · How Chroma finds neighbours: HNSW
      </h2>
      <svg viewBox="0 0 560 240" role="img" aria-label="HNSW layered graph with a greedy search path" className="w-full">
        {layers.map((l, li) => (
          <g key={li}>
            <text x={8} y={l.y - 14} className="fill-black/40 text-[9px] dark:fill-white/40">
              {l.label}
            </text>
            {l.nodes.slice(1).map((n, i) => (
              <line key={n} x1={x(l.nodes[i])} y1={l.y} x2={x(n)} y2={l.y} className="stroke-black/15 dark:stroke-white/15" />
            ))}
            {li < layers.length - 1
              ? l.nodes.map((n) => (
                  <line key={`v${n}`} x1={x(n)} y1={l.y} x2={x(n)} y2={layers[li + 1].y} strokeDasharray="2 3" className="stroke-black/10 dark:stroke-white/10" />
                ))
              : null}
            {l.nodes.map((n) => (
              <circle key={n} cx={x(n)} cy={l.y} r={5} className="fill-black/25 dark:fill-white/30" />
            ))}
          </g>
        ))}
        {path.slice(1).map(([l, n], i) => {
          const [pl, pn] = path[i];
          return (
            <line key={i} x1={x(pn)} y1={layers[pl].y} x2={x(n)} y2={layers[l].y} strokeWidth={2.5} className="stroke-sky-600" markerEnd="url(#vp-arrow)" />
          );
        })}
        <circle cx={x(11)} cy={200} r={8} className="fill-none stroke-emerald-600" strokeWidth={2} />
        <text x={x(11)} y={228} textAnchor="middle" className="fill-emerald-700 text-[9px] dark:fill-emerald-300">
          nearest
        </text>
        <defs>
          <marker id="vp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M0 0 L10 5 L0 10 z" className="fill-sky-600" />
          </marker>
        </defs>
      </svg>
      <p className={`text-xs leading-relaxed ${muted}`}>
        Search enters at the top layer and greedily hops to whichever neighbour is closer to the query, dropping a layer
        when no neighbour improves (blue path). Each layer down has more nodes and shorter links, so the search covers a
        long distance in few steps and then refines locally. It is approximate, and Chroma&apos;s{" "}
        <code className="font-mono">ef_search</code> (100 here) sets how many candidates it keeps per step: higher is
        more accurate and slower. With a dozen samples, every search here is effectively exact.
      </p>
    </section>
  );
}
