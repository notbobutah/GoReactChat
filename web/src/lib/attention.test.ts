import { describe, expect, it } from "vitest";

import {
  describeHead,
  headMatrix,
  headStep,
  softmax,
  strongest,
  TOY,
  withoutSpecial,
  type AttentionResult,
} from "@/lib/attention";

const tokens = ["[CLS]", "dogs", "love", "fetch", "[SEP]"];

/** A result whose one layer has a previous-word head and a [CLS] head. */
function result(): AttentionResult {
  const n = tokens.length;
  const prev = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (j === Math.max(0, i - 1) ? 1000 : 0)),
  );
  const cls = Array.from({ length: n }, () =>
    Array.from({ length: n }, (_, j) => (j === 0 ? 800 : 50)),
  );
  return {
    text: "dogs love fetch",
    tokens,
    layers: 1,
    heads: 2,
    truncated: false,
    weights: [[prev, cls]],
  };
}

describe("softmax", () => {
  it("sums to one and keeps order", () => {
    const w = softmax([1, 2, 3]);
    expect(w.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 10);
    expect(w[2]).toBeGreaterThan(w[1]);
  });
  it("gives masked entries zero and survives large inputs", () => {
    expect(softmax([1000, -Infinity, 1000])).toEqual([0.5, 0, 0.5]);
    expect(softmax([-Infinity, -Infinity])).toEqual([0, 0]);
  });
});

describe("the worked example", () => {
  it("sends most of “sat” to its subject", () => {
    const s = headStep(TOY, 2);
    expect(s.scores).toEqual([0, 3, 1, 0]);
    expect(s.scaled).toEqual([0, 1.5, 0.5, 0]);
    expect(strongest(s.weights, TOY.tokens, 1)[0].token).toBe("cat");
    // One-hot values: the output is the weights.
    s.output.forEach((x, i) => expect(x).toBeCloseTo(s.weights[i], 12));
  });
  it("hides later words under the causal mask", () => {
    const s = headStep(TOY, 1, true);
    expect(s.weights.slice(2)).toEqual([0, 0]);
    expect(s.weights[0] + s.weights[1]).toBeCloseTo(1, 12);
    expect(headStep(TOY, 0, true).weights).toEqual([1, 0, 0, 0]);
  });
});

describe("real weights", () => {
  it("converts thousandths and averages heads", () => {
    const r = result();
    expect(headMatrix(r, 0, 0)[2][1]).toBe(1);
    expect(headMatrix(r, 0, null)[2][1]).toBeCloseTo(
      (1000 + 50) / 2 / 1000,
      12,
    );
  });

  it("names a previous-word head and a sink head", () => {
    const r = result();
    expect(describeHead(tokens, headMatrix(r, 0, 0)).kind).toBe(
      "previous word",
    );
    expect(describeHead(tokens, headMatrix(r, 0, 1)).kind).toBe("[CLS]/[SEP]");
  });

  it("drops [CLS] and [SEP] and rescales each row to one", () => {
    const v = withoutSpecial(tokens, headMatrix(result(), 0, 1));
    expect(v.tokens).toEqual(["dogs", "love", "fetch"]);
    expect(v.index).toEqual([1, 2, 3]);
    for (const row of v.matrix) {
      expect(row.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
      row.forEach((x) => expect(x).toBeCloseTo(1 / 3, 12));
    }
  });
});
