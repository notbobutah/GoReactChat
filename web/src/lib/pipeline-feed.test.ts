import { describe, expect, it } from "vitest";

import {
  normalizeCard,
  normalizeIndex,
  type CardFile,
  type FeedIndex,
} from "@/lib/pipeline-feed";

describe("feed normalization", () => {
  it("turns the null lists KAN-4 was published with into arrays", () => {
    // The shape `ap feed` wrote for an item cancelled before any plan or agent run.
    const raw = {
      key: "KAN-4",
      card: {
        key: "KAN-4",
        summary: "s",
        sponsor: "rob",
        components: null,
        description: "",
        acceptanceCriteria: null,
      },
      status: "cancelled",
      events: null,
      telemetry: null,
    } as unknown as CardFile;
    const c = normalizeCard(raw);
    expect(c.events).toEqual([]);
    expect(c.telemetry).toEqual([]);
    expect(c.card.components).toEqual([]);
    expect(c.card.acceptanceCriteria).toEqual([]);
    expect(c.card.guidance).toBeUndefined();
    expect(c.status).toBe("cancelled");
  });

  it("leaves well-formed data alone", () => {
    const raw = {
      key: "A-1",
      card: {
        key: "A-1",
        summary: "s",
        sponsor: "rob",
        components: ["web"],
        description: "",
        acceptanceCriteria: ["AC1"],
        guidance: ["g"],
      },
      status: "done",
      events: [{ id: "e1" }],
      telemetry: [],
    } as unknown as CardFile;
    expect(normalizeCard(raw)).toEqual(raw);
  });

  it("defaults the index's lists", () => {
    const raw = {
      version: 1,
      generatedAt: "t",
      pipeline: {
        name: "p",
        repo: "r",
        catalogTypes: 1,
        handlers: null,
        components: null,
      },
      cards: [{ key: "K", components: null }],
    } as unknown as FeedIndex;
    const i = normalizeIndex(raw);
    expect(i.pipeline.handlers).toEqual([]);
    expect(i.pipeline.components).toEqual([]);
    expect(i.cards[0].components).toEqual([]);
    expect(
      normalizeIndex({ ...raw, cards: null } as unknown as FeedIndex).cards,
    ).toEqual([]);
  });
});
