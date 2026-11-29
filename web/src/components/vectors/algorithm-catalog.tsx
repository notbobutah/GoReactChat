import { CATALOG, type Shown } from "@/lib/algorithm-catalog";

const SECTION_LABEL = { compare: "compare", map: "map", quantize: "quantize" } as const;

function Badge({ shown }: { shown: Shown }) {
  const base = "inline-block shrink-0 rounded px-1.5 py-0.5 text-[10px] whitespace-nowrap";
  switch (shown.kind) {
    case "used":
      return (
        <span title={shown.note} className={`${base} bg-emerald-600/15 text-emerald-700 dark:text-emerald-300`}>
          used here
        </span>
      );
    case "live":
      return (
        <a href={`#vp-${shown.section}`} className={`${base} bg-sky-600/15 text-sky-700 hover:underline dark:text-sky-300`}>
          live ↓ {SECTION_LABEL[shown.section]}
        </a>
      );
    case "diagram":
      return (
        <a href="#vp-hnsw" className={`${base} bg-amber-600/15 text-amber-700 hover:underline dark:text-amber-300`}>
          diagram ↓
        </a>
      );
    default:
      return <span className={`${base} bg-black/5 text-black/40 dark:bg-white/5 dark:text-white/40`}>described</span>;
  }
}

/** The catalogue: every algorithm, by the job it does, with how it is shown. */
export function AlgorithmCatalog() {
  return (
    <section className="space-y-5 rounded-lg border border-black/10 p-5 dark:border-white/10" aria-labelledby="vp-catalog">
      <div className="space-y-1">
        <h2 id="vp-catalog" className="text-lg font-medium">
          4 · The algorithms, by goal
        </h2>
        <p className="text-xs text-black/50 dark:text-white/50">
          From text to database record and back. <span className="text-emerald-700 dark:text-emerald-300">used here</span>{" "}
          is what this page runs, <span className="text-sky-700 dark:text-sky-300">live</span> is computed below from your
          samples, and <span className="text-black/60 dark:text-white/60">described</span> is listed for completeness.
        </p>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        {CATALOG.map((g) => (
          <div key={g.id} className="space-y-2">
            <h3 className="text-sm font-medium">{g.goal}</h3>
            <p className="text-[11px] italic text-black/50 dark:text-white/50">{g.question}</p>
            <ul className="space-y-2">
              {g.algorithms.map((a) => (
                <li key={a.name} className="space-y-0.5">
                  <div className="flex items-start gap-2">
                    <span className="flex-1 text-sm">{a.name}</span>
                    <Badge shown={a.shown} />
                  </div>
                  <p className="text-xs leading-relaxed text-black/60 dark:text-white/60">{a.summary}</p>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
