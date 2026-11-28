import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function load(baseUrl?: string) {
  vi.stubEnv("NEXT_PUBLIC_LUMI_URL", baseUrl);
  vi.resetModules();
  return import("@/lib/vectors");
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const sample = { id: "s000001-abcdef01", text: "The cat sat.", tokens: ["[CLS]", "the", "[SEP]"], vector: [0.6, 0.8] };

describe("api calls", () => {
  it("lists samples same-origin by default", async () => {
    fetchMock.mockResolvedValue(json({ samples: [sample] }));
    const { listSamples } = await load();
    expect(await listSamples()).toEqual({ ok: true, value: [sample] });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/vectors/samples");
  });

  it("uses the configured base and sends JSON bodies", async () => {
    fetchMock.mockResolvedValue(json(sample, 201));
    const { addSample } = await load("http://localhost:8080");
    await addSample("The cat sat.");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8080/api/vectors/samples");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ text: "The cat sat." }));
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
  });

  it("sends search k and deletes by encoded id", async () => {
    fetchMock.mockResolvedValueOnce(json({ results: [] })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { search, deleteSample } = await load();
    await search("pet", 3);
    expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify({ query: "pet", k: 3 }));
    expect(await deleteSample("a/b")).toEqual({ ok: true, value: undefined });
    expect(fetchMock.mock.calls[1][0]).toBe("/api/vectors/samples/a%2Fb");
    expect(fetchMock.mock.calls[1][1]?.method).toBe("DELETE");
  });

  it("shows 4xx messages from the API and hides 5xx and network detail", async () => {
    const { addSample } = await load();
    fetchMock.mockResolvedValueOnce(json({ error: "text is empty" }, 400));
    expect(await addSample(" ")).toEqual({ ok: false, error: "text is empty" });

    fetchMock.mockResolvedValueOnce(json({ error: "internal detail" }, 503));
    expect(await addSample("x")).toEqual({ ok: false, error: "The vector playground is unavailable right now." });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await addSample("x")).toEqual({ ok: false, error: "The vector playground is unavailable right now." });
  });

  it("treats a malformed listing as an error", async () => {
    fetchMock.mockResolvedValue(json({ nope: true }));
    const { listSamples } = await load();
    expect((await listSamples()).ok).toBe(false);
  });
});

describe("vector maths", () => {
  it("computes norm and cosine", async () => {
    const { norm, cosine } = await load();
    expect(norm([3, 4])).toBe(5);
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosine([1, 0], [-1, 0])).toBeCloseTo(-1);
    expect(cosine([1, 0], [1, 0, 0])).toBe(0);
    expect(cosine([0, 0], [1, 0])).toBe(0);
  });

  it("colours negatives blue, positives red, scaled to the max", async () => {
    const { cellColor, maxAbs } = await load();
    expect(maxAbs([0.1, -0.5, 0.2])).toBe(0.5);
    expect(maxAbs([])).toBe(1);
    expect(cellColor(0.5, 0.5)).toBe("rgba(220, 38, 38, 1)");
    expect(cellColor(-0.25, 0.5)).toBe("rgba(37, 99, 235, 0.5)");
  });

  it("formats a truncated vector", async () => {
    const { formatVector } = await load();
    expect(formatVector([0.1, -0.2, 0.3], 2)).toBe("[0.1000, -0.2000, …]");
    expect(formatVector([0.1])).toBe("[0.1000]");
  });
});
