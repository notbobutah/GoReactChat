"use client";

import { useState } from "react";

import { cellColor, formatVector, maxAbs, norm } from "@/lib/vectors";

/**
 * One vector as a heatmap: each of the 384 components is a cell, red for
 * positive and blue for negative, so two vectors can be compared by eye. The
 * numbers themselves are one click away.
 */
export function VectorView({ vector, compact = false }: { vector: number[]; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const scale = maxAbs(vector);

  return (
    <div className="space-y-2">
      <div
        role="img"
        aria-label={`${vector.length}-dimensional vector heatmap`}
        className={`grid gap-px overflow-hidden rounded border border-black/10 bg-black/5 dark:border-white/10 dark:bg-white/5 ${
          compact ? "grid-cols-[repeat(96,minmax(0,1fr))]" : "grid-cols-[repeat(48,minmax(0,1fr))]"
        }`}
      >
        {vector.map((x, i) => (
          <span
            key={i}
            title={`dim ${i}: ${x.toFixed(5)}`}
            className={compact ? "h-1.5" : "h-3"}
            style={{ backgroundColor: cellColor(x, scale) }}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-black/50 dark:text-white/50">
        <span>{vector.length} dimensions</span>
        <span>‖v‖ = {norm(vector).toFixed(4)}</span>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="underline decoration-black/20 underline-offset-2 hover:text-black dark:decoration-white/25 dark:hover:text-white"
        >
          {open ? "hide numbers" : "show numbers"}
        </button>
      </div>
      {open ? (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-black/5 p-2 font-mono text-[11px] leading-relaxed dark:bg-white/5">
          {formatVector(vector)}
        </pre>
      ) : (
        <p className="truncate font-mono text-[11px] text-black/50 dark:text-white/50">{formatVector(vector, 8)}</p>
      )}
    </div>
  );
}

/** The WordPiece tokens the model actually saw. */
export function Tokens({ tokens }: { tokens: string[] }) {
  return (
    <ul aria-label="tokens" className="flex flex-wrap gap-1">
      {tokens.map((t, i) => (
        <li
          key={i}
          className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${
            t.startsWith("[")
              ? "bg-black/5 text-black/40 dark:bg-white/5 dark:text-white/40"
              : "bg-black/10 text-black/80 dark:bg-white/10 dark:text-white/80"
          }`}
        >
          {t}
        </li>
      ))}
    </ul>
  );
}
