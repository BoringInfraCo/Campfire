import { describe, expect, it } from "vitest";
import { createPagingSender, databaseAnswers, pagingUrl, requestCategory, WorkerPaging } from "../../src/worker/paging.js";

function harness() {
  const sent: Record<string, unknown>[] = [];
  let time = 1_000_000;
  const paging = new WorkerPaging(async (payload) => void sent.push(payload), () => time);
  return { paging, sent, advance: (ms: number) => void (time += ms) };
}

const fail = async (h: ReturnType<typeof harness>, path: string, times: number) => {
  for (let i = 0; i < times; i += 1) await h.paging.observeRequest(path, 500);
};

describe("hosted Worker paging", () => {
  it("is off unless the secret is an https URL", () => {
    expect(pagingUrl(undefined)).toBeUndefined();
    expect(pagingUrl("  ")).toBeUndefined();
    expect(pagingUrl("http://hark.fyi/hook")).toBeUndefined();
    expect(pagingUrl("not a url")).toBeUndefined();
    expect(pagingUrl(" https://hark.fyi/hook/abc ")).toBe("https://hark.fyi/hook/abc");
  });

  it("pages once after five API server errors in a minute, not before", async () => {
    const h = harness();
    await fail(h, "/campfire/v1/call", 4);
    expect(h.sent).toEqual([]);
    await fail(h, "/campfire/v1/call", 3);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ dedupKey: "campfire-api-5xx", urgency: "high" });
  });

  it("does not count slow trickles, client errors or other routes", async () => {
    const h = harness();
    for (let i = 0; i < 10; i += 1) {
      await h.paging.observeRequest("/v1/call", 500);
      h.advance(61_000);
    }
    await fail(h, "/v1/call", 0);
    for (let i = 0; i < 20; i += 1) await h.paging.observeRequest("/v1/call", 404);
    for (let i = 0; i < 20; i += 1) await h.paging.observeRequest("/campfire/other", 500);
    expect(h.sent).toEqual([]);
  });

  it("resolves only after a quiet period of healthy requests", async () => {
    const h = harness();
    await fail(h, "/v1/call", 5);
    h.advance(30_000);
    await h.paging.observeRequest("/v1/call", 200);
    expect(h.sent).toHaveLength(1);
    h.advance(120_000);
    await h.paging.observeRequest("/v1/call", 200);
    expect(h.sent[1]).toMatchObject({ action: "resolve", dedupKey: "campfire-api-5xx" });
    await h.paging.observeRequest("/v1/call", 200);
    expect(h.sent).toHaveLength(2);
  });

  it("treats the installer as a quiet low-urgency page", async () => {
    const h = harness();
    await fail(h, "/campfire/install.sh", 5);
    expect(h.sent[0]).toMatchObject({ dedupKey: "campfire-installer-5xx", urgency: "low" });
  });

  it("pages on a thrown handler error and does not repeat", async () => {
    const h = harness();
    await h.paging.observeCrash();
    await h.paging.observeCrash();
    expect(h.sent).toHaveLength(1);
  });

  it("pages for scheduled failures, resolves on recovery and on the daily run", async () => {
    const h = harness();
    await h.paging.observeSchedule({ database: false, delivery: true }, "*/5 * * * *");
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ dedupKey: "campfire-d1-unreachable", urgency: "high" });
    await h.paging.observeSchedule({ database: false, delivery: true }, "*/5 * * * *");
    expect(h.sent).toHaveLength(1);
    await h.paging.observeSchedule({ database: true, delivery: true }, "*/5 * * * *");
    expect(h.sent[1]).toMatchObject({ action: "resolve", dedupKey: "campfire-d1-unreachable" });
    await h.paging.observeSchedule({ database: true, delivery: true }, "*/5 * * * *");
    expect(h.sent).toHaveLength(2);
    await h.paging.observeSchedule({ database: true, delivery: true }, "0 0 * * *");
    expect(h.sent.map((item) => item.dedupKey).slice(2)).toEqual([
      "campfire-d1-unreachable",
      "campfire-webhook-sweep-failing",
    ]);
  });

  it("sends only fixed text, with no path, id or token", async () => {
    const h = harness();
    await fail(h, "/campfire/v1/call?token=cft_secret&ws=ws_abc", 5);
    const text = JSON.stringify(h.sent);
    expect(text).not.toMatch(/cft_|ws_abc|token|\/v1\/call/);
    for (const item of h.sent) {
      expect(String(item.title).length).toBeLessThanOrEqual(120);
      expect(String(item.body).length).toBeLessThanOrEqual(2_000);
    }
  });

  it("classifies request paths into fixed categories", () => {
    expect(requestCategory("/v1/call")).toBe("api");
    expect(requestCategory("/campfire/api/get_workspace")).toBe("api");
    expect(requestCategory("/campfire/v1.35.0/install.sh")).toBe("installer");
    expect(requestCategory("/campfire/setup.md")).toBeUndefined();
    expect(requestCategory("/v1/telemetry")).toBeUndefined();
  });

  it("never throws when the network fails or hangs", async () => {
    const failing = createPagingSender("https://hark.example/hook", async () => {
      throw new Error("offline");
    });
    await expect(failing({ title: "x" })).resolves.toBeUndefined();
    const seen: { signal?: AbortSignal | null; body?: unknown }[] = [];
    const ok = createPagingSender("https://hark.example/hook", (async (_url: unknown, init: RequestInit) => {
      seen.push({ signal: init.signal, body: init.body });
      return new Response("ok");
    }) as typeof fetch);
    await ok({ title: "x" });
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reports whether the database answers", async () => {
    const good = { prepare: () => ({ first: async () => ({ 1: 1 }) }) };
    const bad = { prepare: () => ({ first: async () => { throw new Error("D1 down"); } }) };
    expect(await databaseAnswers(good)).toBe(true);
    expect(await databaseAnswers(bad)).toBe(false);
  });
});
