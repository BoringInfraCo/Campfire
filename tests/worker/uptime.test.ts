import { describe, expect, it } from "vitest";
import { DMG_INCIDENT, DMG_PAGE, runUptime, UPTIME_CHECKS } from "../../src/uptime/probe.js";

const DMG_URL = "https://boringinfra.company/downloads/CampfireDesktop-0.1.0-3.dmg";
const PAGE_HTML = '<a href="/downloads/CampfireDesktop-0.1.0-3.dmg">Download</a>';

function fakeFetch(
  statuses: Record<string, number | "throw">,
  options: { dmgType?: string; pageHtml?: string } = {},
) {
  const dmgType = options.dmgType ?? "application/octet-stream";
  const pageHtml = options.pageHtml ?? PAGE_HTML;
  return (async (input: string | URL) => {
    const url = String(input);
    const status = statuses[url];
    if (status === "throw" || status === undefined) throw new Error("network");
    const headers = url.endsWith(".dmg") ? { "content-type": dmgType } : undefined;
    const body = url === DMG_PAGE ? pageHtml : "x";
    return new Response(body, { status, headers });
  }) as typeof fetch;
}

const healthy = {
  ...Object.fromEntries(UPTIME_CHECKS.map((check) => [check.url, check.expectStatus])),
  [DMG_PAGE]: 200,
  [DMG_URL]: 200,
};
const noSleep = async () => undefined;

function harness(statuses: Record<string, number | "throw">) {
  const sent: Record<string, unknown>[] = [];
  return {
    sent,
    deps: { fetchImpl: fakeFetch(statuses), send: async (p: Record<string, unknown>) => void sent.push(p), sleep: noSleep },
  };
}

describe("uptime check", () => {
  it("sends nothing while healthy", async () => {
    const { sent, deps } = harness(healthy);
    expect(await runUptime({ open: [] }, deps)).toEqual({ open: [] });
    expect(sent).toEqual([]);
  });

  it("pages high for the API only after a failed retry", async () => {
    const api = UPTIME_CHECKS[0]!;
    const { sent, deps } = harness({ ...healthy, [api.url]: 503 });
    const state = await runUptime({ open: [] }, deps);
    expect(state.open).toEqual([api.dedupKey]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ urgency: "high", dedupKey: api.dedupKey });
    expect(JSON.stringify(sent)).not.toContain("http");
  });

  it("does not page again while the incident stays open", async () => {
    const api = UPTIME_CHECKS[0]!;
    const { sent, deps } = harness({ ...healthy, [api.url]: "throw" });
    const state = await runUptime({ open: [api.dedupKey] }, deps);
    expect(state.open).toEqual([api.dedupKey]);
    expect(sent).toEqual([]);
  });

  it("resolves once on recovery", async () => {
    const api = UPTIME_CHECKS[0]!;
    const { sent, deps } = harness(healthy);
    const state = await runUptime({ open: [api.dedupKey] }, deps);
    expect(state.open).toEqual([]);
    expect(sent).toEqual([{ action: "resolve", dedupKey: api.dedupKey, body: "Recovered." }]);
  });

  it("a blip that recovers on the retry sends nothing", async () => {
    let calls = 0;
    const api = UPTIME_CHECKS[0]!;
    const sent: Record<string, unknown>[] = [];
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url === api.url && calls++ === 0) return new Response("x", { status: 502 });
      if (url === DMG_PAGE) return new Response(PAGE_HTML, { status: 200 });
      if (url === DMG_URL) {
        return new Response(null, { status: 200, headers: { "content-type": "application/octet-stream" } });
      }
      return new Response("x", { status: UPTIME_CHECKS.find((check) => check.url === url)!.expectStatus });
    }) as typeof fetch;
    const state = await runUptime({ open: [] }, { fetchImpl, send: async (p) => void sent.push(p), sleep: noSleep });
    expect(state.open).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("pages high when the published DMG is not a download", async () => {
    const sent: Record<string, unknown>[] = [];
    const deps = {
      fetchImpl: fakeFetch(healthy, { dmgType: "text/html" }),
      send: async (p: Record<string, unknown>) => void sent.push(p),
      sleep: noSleep,
    };
    const state = await runUptime({ open: [] }, deps);
    expect(state.open).toEqual([DMG_INCIDENT.dedupKey]);
    expect(sent).toEqual([
      {
        title: DMG_INCIDENT.title,
        body: DMG_INCIDENT.body,
        urgency: "high",
        dedupKey: DMG_INCIDENT.dedupKey,
      },
    ]);
    expect(JSON.stringify(sent)).not.toContain("http");
  });

  it("pages when the Campfire page has no DMG link", async () => {
    const sent: Record<string, unknown>[] = [];
    const deps = {
      fetchImpl: fakeFetch(healthy, { pageHtml: "<html>no download</html>" }),
      send: async (p: Record<string, unknown>) => void sent.push(p),
      sleep: noSleep,
    };
    const state = await runUptime({ open: [] }, deps);
    expect(state.open).toEqual([DMG_INCIDENT.dedupKey]);
    expect(sent).toHaveLength(1);
  });

  it("resolves the DMG incident when the file answers again", async () => {
    const { sent, deps } = harness(healthy);
    const state = await runUptime({ open: [DMG_INCIDENT.dedupKey] }, deps);
    expect(state.open).toEqual([]);
    expect(sent).toEqual([{ action: "resolve", dedupKey: DMG_INCIDENT.dedupKey, body: "Recovered." }]);
  });
});
