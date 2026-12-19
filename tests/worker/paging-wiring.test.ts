import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/worker/index.js";

const SECRET = "https://hark.example/hook/secret-source";

afterEach(() => vi.restoreAllMocks());

function env(extra: Record<string, unknown> = {}, dbFails = true) {
  return {
    DB: {
      prepare: () => ({
        first: async () => { if (dbFails) throw new Error("D1 down"); return {}; },
        bind() { return this; },
        all: async () => { throw new Error("D1 down"); },
        run: async () => { throw new Error("D1 down"); },
      }),
      batch: async () => { throw new Error("D1 down"); },
    },
    ...extra,
  } as never;
}

describe("worker paging wiring", () => {
  it("does nothing, and sends nothing, without the secret", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const waits: Promise<unknown>[] = [];
    await worker.scheduled({ cron: "*/5 * * * *" }, env(), { waitUntil: (p) => void waits.push(p) });
    await Promise.all(waits);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("pages once when the database stops answering on a scheduled run", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response("ok");
    }) as typeof fetch);
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
    await worker.scheduled({ cron: "*/5 * * * *" }, env({ HARK_PAGING_WEBHOOK_URL: SECRET }), ctx);
    await Promise.all(waits);
    expect(sent.map((item) => item.dedupKey)).toContain("campfire-d1-unreachable");
    expect(JSON.stringify(sent)).not.toContain("secret-source");
  });
});
