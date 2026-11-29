import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import VectorPlaygroundPage, { metadata } from "@/app/vectorplayground/page";
import { AlgorithmExplorer } from "@/components/vectors/algorithm-explorer";
import { SearchResults, VectorPlayground } from "@/components/vectors/vector-playground";
import { CATALOG } from "@/lib/algorithm-catalog";

afterEach(() => {
  vi.unstubAllGlobals();
});

const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("/vectorplayground page", () => {
  it("is titled and names the model", () => {
    expect(metadata.title).toBe("Vector playground");
    const html = renderToStaticMarkup(<VectorPlaygroundPage />);
    expect(html).toMatch(/<h1\b[^>]*>Vector playground<\/h1>/);
    expect(html).toContain("all-MiniLM-L6-v2");
  });

  it("renders the three sections in the loading state without fetching on the server", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const t = text(renderToStaticMarkup(<VectorPlaygroundPage />));
    expect(t).toContain("Turn a sentence into a vector");
    expect(t).toContain("Samples in ChromaDB");
    expect(t).toContain("Search across all samples");
    expect(t).toMatch(/Loading samples/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists samples with a heatmap cell per dimension", () => {
    const vector = Array.from({ length: 384 }, (_, i) => (i % 2 ? 0.05 : -0.05));
    const html = renderToStaticMarkup(
      <VectorPlayground
        initial={{ status: "ready", samples: [{ id: "s000001-abcdef01", text: "Dogs love fetch.", tokens: [], vector }] }}
      />,
    );
    expect(text(html)).toContain("Dogs love fetch.");
    expect(text(html)).toContain("1 stored, in memory");
    expect(html.match(/title="dim \d+:/g)).toHaveLength(384);
  });

  it("shows an error state", () => {
    const html = renderToStaticMarkup(<VectorPlayground initial={{ status: "error", error: "down" }} />);
    expect(html).toMatch(/role="alert"[^>]*>down</);
  });
});

describe("SearchResults", () => {
  it("ranks hits and flags literal matches", () => {
    const html = renderToStaticMarkup(
      <SearchResults
        result={{
          query: "cat",
          tokens: ["[CLS]", "cat", "[SEP]"],
          vector: [1, 0],
          results: [
            { id: "a", text: "The cat sat.", distance: 0.2, similarity: 0.8 },
            { id: "b", text: "A kitten played.", distance: 0.5, similarity: 0.5 },
          ],
          exactIds: ["a"],
        }}
      />,
    );
    const t = text(html);
    expect(t.indexOf("The cat sat.")).toBeLessThan(t.indexOf("A kitten played."));
    expect(t.match(/contains “cat”/g)).toHaveLength(1);
    expect(t).toContain("0.800");
    expect(t).toContain("1 sample contain the exact text");
  });
});

describe("algorithms", () => {
  const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));
  const samples = [
    { id: "a", text: "The cat sat.", vector: unit([1, 0.1, 0]) },
    { id: "b", text: "A kitten played.", vector: unit([0.9, 0.3, 0]) },
    { id: "c", text: "Markets fell.", vector: unit([0, 0, 1]) },
  ];

  it("catalogues every group and links each live entry to a section that exists", () => {
    const html = renderToStaticMarkup(<VectorPlaygroundPage />);
    for (const g of CATALOG) expect(text(html)).toContain(g.goal);
    const explorer = renderToStaticMarkup(<AlgorithmExplorer samples={samples} />);
    for (const a of CATALOG.flatMap((g) => g.algorithms)) {
      if (a.shown.kind === "live") expect(explorer).toContain(`id="vp-${a.shown.section}"`);
      if (a.shown.kind === "diagram") expect(explorer).toContain('id="vp-hnsw"');
    }
  });

  it("draws the map without a query and waits for one elsewhere", () => {
    const html = renderToStaticMarkup(<AlgorithmExplorer samples={samples} />);
    expect(html).toContain('aria-label="PCA map of the samples"');
    expect(html.match(/<circle[^>]*fill="#/g)).toHaveLength(3);
    expect(text(html).match(/Run a query above/g)).toHaveLength(2);
  });

  it("fills every comparison once a query is embedded", () => {
    const html = renderToStaticMarkup(
      <AlgorithmExplorer samples={samples} initialQuery={{ text: "cat", tokens: [], vector: unit([1, 0, 0]) }} />,
    );
    const t = text(html);
    for (const h of ["Dense (MiniLM, cosine)", "TF-IDF", "BM25", "Hybrid (RRF", "MMR", "int8 (scalar)", "binary (1 bit)"]) {
      expect(t).toContain(h);
    }
    expect(t).toContain("appears literally in 1 of 3 samples");
    expect(t).not.toContain("Run a query above");
  });
});
