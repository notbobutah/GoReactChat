import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import VectorPlaygroundPage, { metadata } from "@/app/vectorplayground/page";
import { SearchResults, VectorPlayground } from "@/components/vectors/vector-playground";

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
