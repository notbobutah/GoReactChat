"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import {
  describeHead,
  fetchAttention,
  fetchContextual,
  headMatrix,
  headStep,
  HEADS,
  isSpecial,
  LAYERS,
  MAX_ATTENTION_CHARS,
  MAX_CONTEXT_TEXTS,
  strongest,
  TOY,
  withoutSpecial,
  type AttentionResult,
  type ContextResult,
  type HeadKind,
  type Matrix,
} from "@/lib/attention";

export type AttentionState =
  | { status: "loading" }
  | { status: "ready"; result: AttentionResult }
  | { status: "error"; error: string };

const panel =
  "space-y-4 rounded-lg border border-black/10 p-5 dark:border-white/10";
const input =
  "w-full rounded-md border border-black/15 bg-transparent px-3 py-2 text-sm outline-none focus:border-black/40 dark:border-white/20 dark:focus:border-white/50";
const primary =
  "rounded-md bg-foreground px-3 py-1.5 text-sm text-background hover:opacity-90 disabled:opacity-40";
const chip =
  "rounded-md border border-black/15 px-2 py-1 text-xs hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10";
const muted = "text-black/50 dark:text-white/50";
const select =
  "rounded-md border border-black/15 bg-transparent px-2 py-1 text-sm dark:border-white/20 [&>option]:text-black";

/** Attention weight → a single-hue fill: transparent at 0, solid blue at 1. */
const weightFill = (w: number) =>
  `rgba(37, 125, 224, ${Math.min(1, Math.max(0, w)).toFixed(3)})`;
const pct = (w: number) => `${Math.round(w * 100)}%`;

export const DEFAULT_SENTENCE =
  "The animal didn't cross the street because it was too tired.";

/** Starting points that show something specific. Layers and heads are 1-based here, as on screen. */
const EXAMPLES: {
  label: string;
  text: string;
  layer: number;
  head: number | null;
  token?: string;
}[] = [
  {
    label: "“it” finds “animal”",
    text: DEFAULT_SENTENCE,
    layer: 4,
    head: 2,
    token: "it",
  },
  {
    label: "…and less so when it’s the street",
    text: "The animal didn't cross the street because it was too wide.",
    layer: 4,
    head: 2,
    token: "it",
  },
  {
    label: "a previous-word head",
    text: "Dogs love to play fetch in the park.",
    layer: 1,
    head: 3,
    token: "fetch",
  },
  {
    label: "a next-word head",
    text: "Dogs love to play fetch in the park.",
    layer: 2,
    head: 9,
    token: "play",
  },
  {
    label: "every head averaged",
    text: "The chef seasoned the soup with fresh basil.",
    layer: 6,
    head: null,
    token: "soup",
  },
];

const DEFAULT_CONTEXT = [
  "We sat on the river bank and watched the water.",
  "I need to go to the bank to deposit a check.",
  "The bank approved our loan application.",
];

/** The first plain-word token matching `word`, else the first word. */
function pickToken(tokens: string[], word?: string): number {
  const exact = word ? tokens.indexOf(word.toLowerCase()) : -1;
  if (exact >= 0) return exact;
  const first = tokens.findIndex((t) => !isSpecial(t));
  return first >= 0 ? first : 0;
}

export function AttentionPlayground({
  initial = { status: "loading" },
  initialContext = null,
}: {
  initial?: AttentionState;
  initialContext?: ContextResult | null;
}) {
  const [text, setText] = useState(
    initial.status === "ready" ? initial.result.text : DEFAULT_SENTENCE,
  );
  const [state, setState] = useState<AttentionState>(initial);
  const [layer, setLayer] = useState(3); // 0-based; layer 4 head 2 is the "it" head
  const [head, setHead] = useState<number | null>(1);
  const [query, setQuery] = useState(() =>
    initial.status === "ready" ? pickToken(initial.result.tokens, "it") : 0,
  );
  const [hideSpecial, setHideSpecial] = useState(false);
  const pending = useRef<AbortController | null>(null);

  // Settles one load; `load` aborts any earlier one first.
  async function fetchInto(
    sentence: string,
    focus: string | undefined,
    controller: AbortController,
  ) {
    const r = await fetchAttention(sentence, controller.signal);
    if (controller.signal.aborted) return;
    if (r.ok) {
      setState({ status: "ready", result: r.value });
      setQuery(pickToken(r.value.tokens, focus));
    } else setState({ status: "error", error: r.error });
  }

  function load(sentence: string, focus?: string) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setState({ status: "loading" });
    void fetchInto(sentence, focus, controller);
  }

  useEffect(() => {
    if (initial.status !== "loading") return;
    const controller = new AbortController();
    pending.current = controller;
    void (async () => {
      const r = await fetchAttention(DEFAULT_SENTENCE, controller.signal);
      if (controller.signal.aborted) return;
      if (r.ok) {
        setState({ status: "ready", result: r.value });
        setQuery(pickToken(r.value.tokens, "it"));
      } else setState({ status: "error", error: r.error });
    })();
    return () => controller.abort();
    // Once, on mount; later loads come from the form and the examples.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (text.trim()) load(text.trim());
  }

  function onExample(ex: (typeof EXAMPLES)[number]) {
    setText(ex.text);
    setLayer(ex.layer - 1);
    setHead(ex.head === null ? null : ex.head - 1);
    load(ex.text, ex.token);
  }

  const result = state.status === "ready" ? state.result : null;

  return (
    <div className="space-y-8">
      {/* --- 1. one head, one word ----------------------------------------- */}
      <section className={panel} aria-labelledby="ap-look">
        <h2 id="ap-look" className="text-lg font-medium">
          1 · What each word looks at
        </h2>
        <p className="text-sm leading-relaxed text-black/70 dark:text-white/70">
          Pick a word on the left. The lines show how it splits its attention
          across the sentence, and the thicker the line, the more of that word
          it mixes into its own vector. Each word&rsquo;s weights add up to
          100%.
        </p>
        <form onSubmit={onSubmit} className="space-y-3">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={MAX_ATTENTION_CHARS}
            rows={2}
            aria-label="Sentence to inspect"
            className={input}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              className={primary}
              disabled={!text.trim() || state.status === "loading"}
            >
              {state.status === "loading"
                ? "Running the model…"
                : "Show attention"}
            </button>
            <span className={`ml-auto text-[11px] ${muted}`}>
              {text.length}/{MAX_ATTENTION_CHARS}
            </span>
          </div>
        </form>
        <div className="flex flex-wrap gap-1.5" aria-label="Examples">
          {EXAMPLES.map((ex) => (
            <button
              key={ex.label}
              type="button"
              className={chip}
              onClick={() => onExample(ex)}
            >
              {ex.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-1.5">
            Layer
            <select
              className={select}
              value={layer}
              onChange={(e) => setLayer(Number(e.target.value))}
            >
              {Array.from({ length: LAYERS }, (_, i) => (
                <option key={i} value={i}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            Head
            <select
              className={select}
              value={head === null ? "avg" : head}
              onChange={(e) =>
                setHead(
                  e.target.value === "avg" ? null : Number(e.target.value),
                )
              }
            >
              <option value="avg">all 12, averaged</option>
              {Array.from({ length: HEADS }, (_, i) => (
                <option key={i} value={i}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={hideSpecial}
              onChange={(e) => setHideSpecial(e.target.checked)}
            />
            hide [CLS] and [SEP]
          </label>
        </div>

        {state.status === "loading" ? (
          <p className={`text-sm ${muted}`}>Loading attention weights…</p>
        ) : state.status === "error" ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {state.error}
          </p>
        ) : (
          <HeadView
            result={state.result}
            layer={layer}
            head={head}
            query={query}
            onQuery={setQuery}
            hideSpecial={hideSpecial}
          />
        )}
        <p className={`text-xs leading-relaxed ${muted}`}>
          [CLS] and [SEP] are markers the tokenizer adds at the start and end.
          Heads that have nothing useful to do often put most of their weight
          there, a pattern known as an <em>attention sink</em>. Hiding them
          rescales the remaining weights to 100% so you can see how the words
          share what&rsquo;s left. That view is for reading; the model itself
          never removes them.
        </p>
      </section>

      {/* --- 2. all heads ---------------------------------------------------- */}
      <section className={panel} aria-labelledby="ap-heads">
        <h2 id="ap-heads" className="text-lg font-medium">
          2 · All 72 heads at once
        </h2>
        <p className="text-sm leading-relaxed text-black/70 dark:text-white/70">
          The model has 6 layers with 12 heads each, and every head computes its
          own weights in parallel. Each square is one head&rsquo;s full grid:
          rows are the word doing the looking, columns are the word being looked
          at. Nobody assigns the heads jobs. They pick them up in training, and
          a few patterns stand out: a bright line just below the diagonal means
          &ldquo;look at the previous word&rdquo;, and a bright first or last
          column means a head parked on [CLS] or [SEP]. Click a square to open
          it in section 1.
        </p>
        {result ? (
          <HeadGrid
            result={result}
            selected={{ layer, head }}
            onSelect={(l, h) => {
              setLayer(l);
              setHead(h);
              document
                .getElementById("ap-look")
                ?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          />
        ) : (
          <p className={`text-sm ${muted}`}>Waiting for a sentence…</p>
        )}
      </section>

      {/* --- 3. the arithmetic ---------------------------------------------- */}
      <WorkedExample />

      {/* --- 4. context ------------------------------------------------------ */}
      <ContextSection initial={initialContext} />
    </div>
  );
}

// --- section 1 ---------------------------------------------------------------------

export function HeadView({
  result,
  layer,
  head,
  query,
  onQuery,
  hideSpecial,
}: {
  result: AttentionResult;
  layer: number;
  head: number | null;
  query: number;
  onQuery: (i: number) => void;
  hideSpecial: boolean;
}) {
  const full = useMemo(
    () => headMatrix(result, layer, head),
    [result, layer, head],
  );
  const view = useMemo(
    () =>
      hideSpecial
        ? withoutSpecial(result.tokens, full)
        : {
            tokens: result.tokens,
            matrix: full,
            index: result.tokens.map((_, i) => i),
          },
    [hideSpecial, result.tokens, full],
  );
  // `query` indexes the full token list; find it in the view.
  const q = Math.max(0, view.index.indexOf(query));
  const row = view.matrix[q] ?? [];
  const top = strongest(row, view.tokens, 3);
  const kind = describeHead(result.tokens, full);
  const name =
    head === null
      ? `Layer ${layer + 1}, all heads averaged`
      : `Layer ${layer + 1}, head ${head + 1}`;

  return (
    <div className="space-y-4">
      {result.truncated ? (
        <p className={`text-xs ${muted}`}>
          Only the first 31 tokens and [SEP] are shown. The weights were
          computed on the whole sentence.
        </p>
      ) : null}
      <p className="text-sm">
        <span className="font-medium">{name}</span>
        <span className={muted}> · mostly looks at: {kind.kind}</span>
      </p>
      <p className="text-sm" aria-live="polite">
        <span className="font-mono">{view.tokens[q]}</span> draws{" "}
        {top.map((t, i) => (
          <span key={t.index}>
            {i > 0 ? (i === top.length - 1 ? " and " : ", ") : ""}
            <strong>{pct(t.weight)}</strong> from{" "}
            <span className="font-mono">{t.token}</span>
          </span>
        ))}
        .
      </p>
      <Lines
        tokens={view.tokens}
        matrix={view.matrix}
        query={q}
        onQuery={(i) => onQuery(view.index[i])}
      />
      <details>
        <summary className={`cursor-pointer text-xs ${muted}`}>
          Show the full grid for this head
        </summary>
        <div className="mt-3">
          <Grid tokens={view.tokens} matrix={view.matrix} highlight={q} />
        </div>
      </details>
    </div>
  );
}

/** Two columns of tokens with a line from the chosen word to every word, weighted. */
function Lines({
  tokens,
  matrix,
  query,
  onQuery,
}: {
  tokens: string[];
  matrix: Matrix;
  query: number;
  onQuery: (i: number) => void;
}) {
  const rowH = 22;
  const h = tokens.length * rowH + 8;
  const leftX = 140;
  const rightX = 300;
  const y = (i: number) => 4 + i * rowH + rowH / 2;
  const row = matrix[query] ?? [];

  return (
    <svg
      viewBox={`0 0 440 ${h}`}
      className="w-full max-w-md text-black dark:text-white"
      role="img"
      aria-label={`Attention from “${tokens[query]}” to every token`}
    >
      {row.map((w, j) =>
        w < 0.01 ? null : (
          <line
            key={j}
            x1={leftX + 6}
            y1={y(query)}
            x2={rightX - 6}
            y2={y(j)}
            stroke="rgb(37, 125, 224)"
            strokeOpacity={Math.min(1, 0.15 + w)}
            strokeWidth={1 + w * 8}
            strokeLinecap="round"
          />
        ),
      )}
      {tokens.map((t, i) => (
        <g key={`l${i}`} onClick={() => onQuery(i)} className="cursor-pointer">
          <title>{`Look from “${t}”`}</title>
          <rect
            x={0}
            y={4 + i * rowH}
            width={leftX + 4}
            height={rowH}
            fill="transparent"
          />
          {i === query ? (
            <rect
              x={leftX - 96}
              y={6 + i * rowH}
              width={100}
              height={rowH - 4}
              rx={4}
              fill="rgba(37,125,224,0.18)"
            />
          ) : null}
          <text
            x={leftX}
            y={y(i)}
            textAnchor="end"
            dominantBaseline="central"
            fontSize={12}
            className="font-mono"
            fill="currentColor"
            fillOpacity={isSpecial(t) ? 0.45 : i === query ? 1 : 0.75}
            fontWeight={i === query ? 600 : 400}
          >
            {t}
          </text>
        </g>
      ))}
      {tokens.map((t, j) => (
        <g key={`r${j}`}>
          <title>{`${t}: ${pct(row[j] ?? 0)}`}</title>
          <rect
            x={rightX - 2}
            y={6 + j * rowH}
            width={100}
            height={rowH - 4}
            rx={4}
            fill={weightFill(row[j] ?? 0)}
          />
          <text
            x={rightX + 4}
            y={y(j)}
            dominantBaseline="central"
            fontSize={12}
            className="font-mono"
            fill="currentColor"
            fillOpacity={isSpecial(t) ? 0.55 : 0.9}
          >
            {t}
          </text>
          <text
            x={rightX + 136}
            y={y(j)}
            textAnchor="end"
            dominantBaseline="central"
            fontSize={11}
            fill="currentColor"
            fillOpacity={0.55}
          >
            {pct(row[j] ?? 0)}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** Every row of one head as a heatmap: row i is where token i looks. */
function Grid({
  tokens,
  matrix,
  highlight,
}: {
  tokens: string[];
  matrix: Matrix;
  highlight: number;
}) {
  return (
    <div className="overflow-x-auto">
      <table
        className="border-separate border-spacing-px font-mono text-[10px]"
        aria-label="Attention grid"
      >
        <thead>
          <tr>
            <th />
            {tokens.map((t, j) => (
              <th
                key={j}
                scope="col"
                className="h-16 w-4 align-bottom font-normal"
              >
                <span className="inline-block origin-bottom-left translate-x-2 -rotate-60 whitespace-nowrap">
                  {t}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.map((row, i) => (
            <tr key={i}>
              <th
                scope="row"
                className={`pr-1 text-right font-normal ${i === highlight ? "font-semibold" : "text-black/60 dark:text-white/60"}`}
              >
                {tokens[i]}
              </th>
              {row.map((w, j) => (
                <td
                  key={j}
                  title={`${tokens[i]} → ${tokens[j]}: ${pct(w)}`}
                  className={`h-4 w-4 rounded-[2px] ${i === highlight ? "outline outline-1 outline-black/30 dark:outline-white/40" : ""}`}
                  style={{ backgroundColor: weightFill(w) }}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// --- section 2 ---------------------------------------------------------------------

export function HeadGrid({
  result,
  selected,
  onSelect,
}: {
  result: AttentionResult;
  selected: { layer: number; head: number | null };
  onSelect: (layer: number, head: number) => void;
}) {
  const heads = useMemo(
    () =>
      Array.from({ length: result.layers }, (_, l) =>
        Array.from({ length: result.heads }, (_, h) => {
          const m = headMatrix(result, l, h);
          return { m, kind: describeHead(result.tokens, m) };
        }),
      ),
    [result],
  );
  const counts = new Map<HeadKind, number>();
  for (const row of heads)
    for (const { kind } of row)
      counts.set(kind.kind, (counts.get(kind.kind) ?? 0) + 1);
  const order: HeadKind[] = [
    "[CLS]/[SEP]",
    "previous word",
    "next word",
    "itself",
    "spread out",
  ];

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <div className="grid min-w-[640px] grid-cols-[auto_repeat(12,minmax(0,1fr))] gap-1">
          <span />
          {Array.from({ length: result.heads }, (_, h) => (
            <span key={h} className={`text-center text-[10px] ${muted}`}>
              {h + 1}
            </span>
          ))}
          {heads.map((row, l) => (
            <HeadRow
              key={l}
              layer={l}
              row={row}
              selected={selected}
              onSelect={onSelect}
            />
          ))}
        </div>
      </div>
      <p className={`text-xs ${muted}`}>
        For this sentence:{" "}
        {order
          .filter((k) => counts.get(k))
          .map(
            (k) =>
              `${counts.get(k)} mostly ${k === "spread out" ? "spread out" : `on ${k}`}`,
          )
          .join(" · ")}
        . A head is labelled when at least 40% of its weight, on average, goes
        to that place.
      </p>
    </div>
  );
}

function HeadRow({
  layer,
  row,
  selected,
  onSelect,
}: {
  layer: number;
  row: { m: Matrix; kind: { kind: HeadKind; share: number } }[];
  selected: { layer: number; head: number | null };
  onSelect: (layer: number, head: number) => void;
}) {
  return (
    <>
      <span className={`self-center pr-1 text-right text-[10px] ${muted}`}>
        layer {layer + 1}
      </span>
      {row.map(({ m, kind }, h) => {
        const on = selected.layer === layer && selected.head === h;
        return (
          <button
            key={h}
            type="button"
            onClick={() => onSelect(layer, h)}
            aria-label={`Layer ${layer + 1} head ${h + 1}: mostly ${kind.kind}`}
            aria-pressed={on}
            title={`Layer ${layer + 1} · head ${h + 1} — mostly ${kind.kind} (${pct(kind.share)})`}
            className={`aspect-square overflow-hidden rounded-sm border ${
              on
                ? "border-black dark:border-white"
                : "border-black/10 dark:border-white/10"
            }`}
          >
            <Thumb m={m} />
          </button>
        );
      })}
    </>
  );
}

/** One head's grid on a canvas: 72 of these as SVG would be ~70k elements. */
function Thumb({ m }: { m: Matrix }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const n = m.length;
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, n, n);
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        // Square-root scale: most weights are small, and the pattern is in them.
        ctx.fillStyle = weightFill(Math.sqrt(m[i][j]));
        ctx.fillRect(j, i, 1, 1);
      }
  }, [m, n]);
  return (
    <canvas
      ref={ref}
      width={n}
      height={n}
      className="h-full w-full [image-rendering:pixelated]"
    />
  );
}

// --- section 3 ---------------------------------------------------------------------

export function WorkedExample() {
  const [query, setQuery] = useState(2); // "sat"
  const [causal, setCausal] = useState(false);
  const step = headStep(TOY, query, causal);
  const vec = (v: number[]) =>
    `[${v.map((x) => (Number.isInteger(x) ? x : x.toFixed(2))).join(", ")}]`;

  return (
    <section className={panel} aria-labelledby="ap-math">
      <h2 id="ap-math" className="text-lg font-medium">
        3 · How one head works out its weights
      </h2>
      <div className="space-y-2 text-sm leading-relaxed text-black/70 dark:text-white/70">
        <p>
          A head gives every token three vectors, each made by multiplying the
          token&rsquo;s vector by a weight matrix learned in training:
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            a <strong>query</strong> (q): what this word is looking for
          </li>
          <li>
            a <strong>key</strong> (k): what this word offers to others
          </li>
          <li>
            a <strong>value</strong> (v): what it passes on when chosen
          </li>
        </ul>
        <p>
          The score between two words is q · k. Scores are divided by √d (d is
          the vector length) to keep them in a sensible range, then{" "}
          <em>softmax</em> turns them into weights that are positive and add up
          to 1. The word&rsquo;s new vector is the weighted sum of
          everyone&rsquo;s values.
        </p>
        <p>
          The vectors below are four numbers long and picked by hand so the
          arithmetic stays readable. MiniLM does exactly this with 32-number
          vectors in each of its 72 heads.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Query word:</span>
        {TOY.tokens.map((t, i) => (
          <button
            key={t}
            type="button"
            aria-pressed={i === query}
            onClick={() => setQuery(i)}
            className={`${chip} font-mono ${i === query ? "bg-black/10 dark:bg-white/15" : ""}`}
          >
            {t}
          </button>
        ))}
        <label className="ml-2 flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={causal}
            onChange={(e) => setCausal(e.target.checked)}
          />
          causal mask (GPT-style)
        </label>
      </div>
      <p className="text-sm">
        q(<span className="font-mono">{TOY.tokens[query]}</span>) ={" "}
        <span className="font-mono">{vec(TOY.q[query])}</span>
      </p>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead className={`text-xs ${muted}`}>
            <tr>
              <th className="py-1 pr-3 font-normal">word</th>
              <th className="py-1 pr-3 font-normal">key k</th>
              <th className="py-1 pr-3 font-normal">q · k</th>
              <th className="py-1 pr-3 font-normal">÷ √4</th>
              <th className="py-1 pr-3 font-normal">softmax → weight</th>
              <th className="py-1 font-normal">value v</th>
            </tr>
          </thead>
          <tbody className="font-mono text-xs">
            {TOY.tokens.map((t, j) => {
              const masked = step.scaled[j] === -Infinity;
              return (
                <tr
                  key={t}
                  className={`border-t border-black/5 dark:border-white/10 ${masked ? "opacity-40" : ""}`}
                >
                  <td className="py-1.5 pr-3">{t}</td>
                  <td className="py-1.5 pr-3">{vec(TOY.k[j])}</td>
                  <td className="py-1.5 pr-3">{step.scores[j]}</td>
                  <td className="py-1.5 pr-3">
                    {masked ? "masked" : step.scaled[j].toFixed(2)}
                  </td>
                  <td className="py-1.5 pr-3">
                    <span className="flex items-center gap-2">
                      <span className="inline-block h-2 w-20 overflow-hidden rounded-full bg-black/5 dark:bg-white/10">
                        <span
                          className="block h-full rounded-full"
                          style={{
                            width: pct(step.weights[j]),
                            backgroundColor: weightFill(1),
                          }}
                        />
                      </span>
                      {step.weights[j].toFixed(2)}
                    </span>
                  </td>
                  <td className="py-1.5">{vec(TOY.v[j])}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-sm">
        New vector for <span className="font-mono">{TOY.tokens[query]}</span> =
        Σ weight × v = <span className="font-mono">{vec(step.output)}</span>
      </p>
      <p className={`text-xs leading-relaxed ${muted}`}>
        The values here are one-hot, so the new vector reads off directly as the
        share taken from each word. In &ldquo;sat&rdquo;, the query lines up
        with the key of &ldquo;cat&rdquo;, so most of its new vector comes from
        its subject. The causal mask is how GPT-style models that write left to
        right do it: a word can&rsquo;t see the words after it, so those scores
        are set to −∞ before the softmax. MiniLM is an encoder, so every word
        sees the whole sentence.
      </p>
    </section>
  );
}

// --- section 4 ---------------------------------------------------------------------

// Reference categorical order (validated for CVD separation in light and dark).
const SERIES = [
  {
    light: "#257de0",
    dark: "#338ced",
    cls: "stroke-[#257de0] dark:stroke-[#338ced]",
    dot: "fill-[#257de0] dark:fill-[#338ced]",
  },
  {
    light: "#f47230",
    dark: "#e76624",
    cls: "stroke-[#f47230] dark:stroke-[#e76624]",
    dot: "fill-[#f47230] dark:fill-[#e76624]",
  },
  {
    light: "#00b894",
    dark: "#00a888",
    cls: "stroke-[#00b894] dark:stroke-[#00a888]",
    dot: "fill-[#00b894] dark:fill-[#00a888]",
  },
  {
    light: "#f2a600",
    dark: "#d28e05",
    cls: "stroke-[#f2a600] dark:stroke-[#d28e05]",
    dot: "fill-[#f2a600] dark:fill-[#d28e05]",
  },
  {
    light: "#ee7fac",
    dark: "#e24d8b",
    cls: "stroke-[#ee7fac] dark:stroke-[#e24d8b]",
    dot: "fill-[#ee7fac] dark:fill-[#e24d8b]",
  },
  {
    light: "#008a17",
    dark: "#0aac23",
    cls: "stroke-[#008a17] dark:stroke-[#0aac23]",
    dot: "fill-[#008a17] dark:fill-[#0aac23]",
  },
];

export function ContextSection({
  initial = null,
}: {
  initial?: ContextResult | null;
}) {
  const [texts, setTexts] = useState<string[]>([...DEFAULT_CONTEXT, ""]);
  const [word, setWord] = useState("bank");
  const [result, setResult] = useState<ContextResult | null>(initial);
  const [busy, setBusy] = useState(initial === null);
  const [error, setError] = useState<string | null>(null);

  async function settle(sentences: string[], w: string) {
    const r = await fetchContextual(sentences, w);
    setBusy(false);
    if (r.ok) setResult(r.value);
    else setError(r.error);
  }

  function run(sentences: string[], w: string) {
    setBusy(true);
    setError(null);
    void settle(sentences, w);
  }

  useEffect(() => {
    if (initial !== null) return;
    let live = true;
    void (async () => {
      const r = await fetchContextual(DEFAULT_CONTEXT, "bank");
      if (!live) return;
      setBusy(false);
      if (r.ok) setResult(r.value);
      else setError(r.error);
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filled = texts.map((t) => t.trim()).filter(Boolean);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (filled.length >= 2 && word.trim()) run(filled, word.trim());
  }

  return (
    <section className={panel} aria-labelledby="ap-context">
      <h2 id="ap-context" className="text-lg font-medium">
        4 · Attention gives the same word different vectors
      </h2>
      <p className="text-sm leading-relaxed text-black/70 dark:text-white/70">
        Before the first layer, a word is just its row in the model&rsquo;s
        vocabulary table, so &ldquo;bank&rdquo; has the same vector in every
        sentence. Every layer mixes in some of the surrounding words, and by the
        last layer each &ldquo;bank&rdquo; has moved toward its own meaning. The
        chart shows the cosine similarity between the word&rsquo;s vectors in
        each pair of sentences, layer by layer.
      </p>
      <form onSubmit={onSubmit} className="space-y-2">
        {texts.map((t, i) => (
          <input
            key={i}
            value={t}
            onChange={(e) =>
              setTexts(texts.map((x, j) => (j === i ? e.target.value : x)))
            }
            maxLength={MAX_ATTENTION_CHARS}
            placeholder={
              i < 2 ? `Sentence ${i + 1}` : `Sentence ${i + 1} (optional)`
            }
            aria-label={`Sentence ${i + 1}`}
            className={input}
          />
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm">
            Word
            <input
              value={word}
              onChange={(e) => setWord(e.target.value)}
              maxLength={40}
              aria-label="Word to compare"
              className={`${input} w-32`}
            />
          </label>
          <button
            type="submit"
            className={primary}
            disabled={busy || filled.length < 2 || !word.trim()}
          >
            {busy ? "Comparing…" : "Compare"}
          </button>
          <span className={`text-[11px] ${muted}`}>
            2–{MAX_CONTEXT_TEXTS} sentences that all contain the word
          </span>
        </div>
      </form>
      {error ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
      {result ? (
        <ContextChart result={result} />
      ) : busy ? (
        <p className={`text-sm ${muted}`}>Running the model…</p>
      ) : null}
    </section>
  );
}

export function ContextChart({ result }: { result: ContextResult }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = result.sentences.length;
  const pairs: [number, number][] = [];
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++) pairs.push([a, b]);
  const stages = result.stages;
  const values = pairs.flatMap(([a, b]) =>
    stages.map((s) => s.similarity[a][b]),
  );
  const lo = Math.max(-1, Math.floor(Math.min(...values, 0.9) * 10) / 10);

  const W = 560;
  const H = 240;
  const pad = { l: 40, r: 56, t: 12, b: 34 };
  const x = (i: number) =>
    pad.l + (i * (W - pad.l - pad.r)) / (stages.length - 1);
  const y = (v: number) => pad.t + ((1 - v) * (H - pad.t - pad.b)) / (1 - lo);
  const ticks = Array.from(
    { length: Math.round((1 - lo) / 0.1) + 1 },
    (_, i) => 1 - i * 0.1,
  ).filter((_, i, all) => all.length <= 6 || i % 2 === 0);
  const short = (i: number) => {
    const s = result.sentences[i];
    return `${i + 1}`.concat(
      ": ",
      s.text.length > 72 ? `${s.text.slice(0, 70)}…` : s.text,
    );
  };

  return (
    <div className="space-y-3">
      <ul className="flex flex-col gap-1 text-xs" aria-label="Sentences">
        {result.sentences.map((s, i) => (
          <li key={i} className="text-black/70 dark:text-white/70">
            {short(i)}
          </li>
        ))}
      </ul>
      <ul
        className="flex flex-wrap gap-x-4 gap-y-1 text-xs"
        aria-label="Legend"
      >
        {pairs.map(([a, b], p) => (
          <li key={p} className="flex items-center gap-1.5">
            <svg width="16" height="8" aria-hidden="true">
              <line
                x1="1"
                y1="4"
                x2="15"
                y2="4"
                strokeWidth="2"
                strokeLinecap="round"
                className={SERIES[p].cls}
              />
            </svg>
            sentences {a + 1} &amp; {b + 1}
          </li>
        ))}
      </ul>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full text-black dark:text-white"
          role="img"
          aria-label={`Similarity of “${result.word}” across sentences, from the word embedding to layer 6`}
          onMouseLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={pad.l}
                x2={W - pad.r}
                y1={y(t)}
                y2={y(t)}
                stroke="currentColor"
                strokeOpacity={0.08}
              />
              <text
                x={pad.l - 6}
                y={y(t)}
                textAnchor="end"
                dominantBaseline="central"
                fontSize={10}
                fill="currentColor"
                fillOpacity={0.5}
              >
                {t.toFixed(1)}
              </text>
            </g>
          ))}
          {stages.map((s, i) => (
            <text
              key={s.label}
              x={x(i)}
              y={H - pad.b + 16}
              textAnchor="middle"
              fontSize={10}
              fill="currentColor"
              fillOpacity={0.55}
            >
              {i === 0 ? "vocab" : `L${i}`}
            </text>
          ))}
          {hover !== null ? (
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="currentColor"
              strokeOpacity={0.25}
            />
          ) : null}
          {pairs.map(([a, b], p) => {
            const pts = stages
              .map((s, i) => `${x(i)},${y(s.similarity[a][b])}`)
              .join(" ");
            const last = stages[stages.length - 1].similarity[a][b];
            return (
              <g key={p}>
                <polyline
                  points={pts}
                  fill="none"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  className={SERIES[p].cls}
                />
                {hover !== null ? (
                  <circle
                    cx={x(hover)}
                    cy={y(stages[hover].similarity[a][b])}
                    r={4}
                    className={`${SERIES[p].dot} stroke-background`}
                    strokeWidth={2}
                  />
                ) : null}
                {pairs.length <= 4 ? (
                  <text
                    x={W - pad.r + 6}
                    y={y(last)}
                    dominantBaseline="central"
                    fontSize={10}
                    fill="currentColor"
                    fillOpacity={0.7}
                  >
                    {a + 1}&amp;{b + 1}
                  </text>
                ) : null}
              </g>
            );
          })}
          {stages.map((_, i) => (
            <rect
              key={i}
              x={x(i) - (W - pad.l - pad.r) / (stages.length - 1) / 2}
              y={pad.t}
              width={(W - pad.l - pad.r) / (stages.length - 1)}
              height={H - pad.t - pad.b}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
            />
          ))}
        </svg>
        {hover !== null ? (
          <div
            className="pointer-events-none absolute top-2 rounded-md border border-black/10 bg-background px-2 py-1.5 text-[11px] shadow-sm dark:border-white/15"
            style={{
              left: `${(x(hover) / W) * 100}%`,
              transform:
                hover > stages.length / 2
                  ? "translateX(-105%)"
                  : "translateX(8px)",
            }}
          >
            <p className="font-medium">{stages[hover].label}</p>
            {pairs.map(([a, b], p) => (
              <p key={p} className="flex items-center gap-1.5">
                <svg width="8" height="8" aria-hidden="true">
                  <circle cx="4" cy="4" r="3.5" className={SERIES[p].dot} />
                </svg>
                {a + 1} &amp; {b + 1}:{" "}
                {stages[hover].similarity[a][b].toFixed(3)}
              </p>
            ))}
          </div>
        ) : null}
      </div>
      <details>
        <summary className={`cursor-pointer text-xs ${muted}`}>
          Show the numbers
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="text-xs">
            <thead className={muted}>
              <tr>
                <th className="pr-4 text-left font-normal">stage</th>
                {pairs.map(([a, b], p) => (
                  <th key={p} className="pr-4 text-right font-normal">
                    {a + 1} &amp; {b + 1}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="font-mono">
              {stages.map((s) => (
                <tr key={s.label}>
                  <td className="pr-4">{s.label}</td>
                  {pairs.map(([a, b], p) => (
                    <td key={p} className="pr-4 text-right">
                      {s.similarity[a][b].toFixed(3)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className={`text-xs leading-relaxed ${muted}`}>
        “vocab” is the word&rsquo;s row in the vocabulary table, before any
        attention, so every pair starts at exactly 1.0. L1 to L6 are the outputs
        of the six layers. A pair whose meanings differ, like a river bank and a
        money bank, should drift further apart than two money banks. These are
        vectors for a single token, before the sentence is averaged into the one
        vector that /vectorplayground stores.
      </p>
    </div>
  );
}
