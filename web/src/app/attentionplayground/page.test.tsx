import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import AttentionPlaygroundPage, {
  metadata,
} from "@/app/attentionplayground/page";
import {
  AttentionPlayground,
  ContextChart,
  WorkedExample,
} from "@/components/attention/attention-playground";
import type { AttentionResult, ContextResult } from "@/lib/attention";

afterEach(() => {
  vi.unstubAllGlobals();
});

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** Uniform weights over `tokens` for 6 layers × 12 heads, with one sharp head. */
function attention(tokens: string[]): AttentionResult {
  const n = tokens.length;
  const flat = () =>
    Array.from({ length: n }, () =>
      Array.from({ length: n }, () => Math.round(1000 / n)),
    );
  const weights = Array.from({ length: 6 }, () =>
    Array.from({ length: 12 }, flat),
  );
  // Layer 4 head 2 (the page's default): "it" looks at "animal".
  weights[3][1] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) =>
      tokens[i] === "it"
        ? tokens[j] === "animal"
          ? 700
          : Math.round(300 / (n - 1))
        : Math.round(1000 / n),
    ),
  );
  return {
    text: tokens.join(" "),
    tokens,
    layers: 6,
    heads: 12,
    truncated: false,
    weights,
  };
}

describe("/attentionplayground page", () => {
  it("is titled, names the model, and fetches nothing on the server", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(metadata.title).toBe("Attention playground");
    const html = renderToStaticMarkup(<AttentionPlaygroundPage />);
    expect(html).toMatch(/<h1\b[^>]*>Attention playground<\/h1>/);
    expect(html).toContain("all-MiniLM-L6-v2");
    const t = text(html);
    for (const h of [
      "What each word looks at",
      "All 72 heads at once",
      "How one head works out its weights",
      "same word different vectors",
    ]) {
      expect(t).toContain(h);
    }
    expect(t).toContain("Loading attention weights");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the chosen word's strongest targets and all 72 heads", () => {
    const tokens = [
      "[CLS]",
      "the",
      "animal",
      "was",
      "tired",
      "because",
      "it",
      "[SEP]",
    ];
    const html = renderToStaticMarkup(
      <AttentionPlayground
        initial={{ status: "ready", result: attention(tokens) }}
        initialContext={null}
      />,
    );
    const t = text(html);
    expect(t).toContain("Layer 4, head 2");
    expect(t).toMatch(/it draws 70% from animal/);
    expect(html.match(/aria-label="Layer \d head \d+: mostly/g)).toHaveLength(
      72,
    );
  });

  it("shows an error", () => {
    const html = renderToStaticMarkup(
      <AttentionPlayground
        initial={{ status: "error", error: "down" }}
        initialContext={null}
      />,
    );
    expect(html).toMatch(/role="alert"[^>]*>down</);
  });
});

describe("WorkedExample", () => {
  it("walks “sat” through q·k, scaling and softmax", () => {
    const t = text(renderToStaticMarkup(<WorkedExample />));
    expect(t).toContain("q( sat ) = [2, 0, 0, 1]");
    expect(t).toContain("1.50");
    expect(t).toMatch(
      /New vector for sat = Σ weight × v = \[0\.\d\d, 0\.\d\d, 0\.\d\d, 0\.\d\d\]/,
    );
  });
});

describe("ContextChart", () => {
  it("draws a line per pair, a legend, and the numbers", () => {
    const sim = (v: number) => [
      [1, v, v],
      [v, 1, v],
      [v, v, 1],
    ];
    const r: ContextResult = {
      word: "bank",
      sentences: [
        { text: "river bank", tokens: [], index: 1 },
        { text: "bank deposit", tokens: [], index: 0 },
        { text: "bank loan", tokens: [], index: 0 },
      ],
      stages: [
        "word embedding",
        "layer 1",
        "layer 2",
        "layer 3",
        "layer 4",
        "layer 5",
        "layer 6",
      ].map((label, i) => ({
        label,
        similarity: sim(1 - i * 0.04),
      })),
    };
    const html = renderToStaticMarkup(<ContextChart result={r} />);
    expect(html.match(/<polyline/g)).toHaveLength(3);
    const t = text(html);
    expect(t).toContain("sentences 1 & 2");
    expect(t).toContain("sentences 2 & 3");
    expect(t).toContain("0.760");
  });
});
