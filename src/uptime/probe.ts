/**
 * External uptime check for the hosted Campfire Worker.
 *
 * Runs as its own Worker so it still runs when the Campfire Worker is down.
 * Probes send no credential: the API probe sends a token that cannot exist and
 * expects the Worker's own 401, which also proves the token lookup reached the
 * database. A check fails on any other status, a network error or a timeout,
 * and only pages when a second attempt shortly after fails too. Titles and
 * bodies are fixed text.
 */
export const PROBE_TIMEOUT_MS = 10_000;
export const RETRY_DELAY_MS = 15_000;
const BASE = "https://boringinfra.company";

export type PageUrgency = "high" | "low";
export type UptimeSend = (payload: Record<string, unknown>) => Promise<void>;

export interface UptimeCheck {
  id: "api" | "assets";
  url: string;
  headers?: Record<string, string>;
  expectStatus: number;
  dedupKey: string;
  title: string;
  body: string;
  urgency: PageUrgency;
}

const API_BODY = "Two checks a few seconds apart failed. Check the Campfire Worker and the D1 database in Cloudflare.";

export const UPTIME_CHECKS: readonly UptimeCheck[] = [
  {
    id: "api",
    url: `${BASE}/campfire/api/whoami`,
    headers: { authorization: "Bearer campfire-uptime-probe-not-a-token" },
    expectStatus: 401,
    dedupKey: "campfire-uptime-api",
    title: "Campfire API is not answering from outside",
    body: API_BODY,
    urgency: "high",
  },
  {
    id: "assets",
    url: `${BASE}/campfire/llms.txt`,
    expectStatus: 200,
    dedupKey: "campfire-uptime-assets",
    title: "Campfire site files are not loading from outside",
    body: "Two checks a few seconds apart failed. The public Campfire files are not loading.",
    urgency: "low",
  },
] as const;

/** The Campfire page is the source of truth for which DMG is published. */
export const DMG_PAGE = `${BASE}/campfire`;
const DMG_HREF = /href="(\/downloads\/CampfireDesktop-[^"]+\.dmg)"/;

export const DMG_INCIDENT = {
  dedupKey: "campfire-uptime-dmg",
  title: "Campfire Mac download is not available",
  body: "The download file failed two checks in a row.",
  urgency: "high" as const,
};

export interface UptimeState {
  open: string[];
}

export async function runCheck(check: UptimeCheck, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(check.url, {
      method: "GET",
      headers: check.headers,
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status === check.expectStatus;
  } catch {
    return false;
  }
}

/** Healthy only when the page links a DMG and that file answers as a download. */
export async function runDmgCheck(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const page = await fetchImpl(DMG_PAGE, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const html = await page.text();
    if (page.status !== 200) return false;
    const path = html.match(DMG_HREF)?.[1];
    if (!path) return false;
    const file = await fetchImpl(`${BASE}${path}`, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await file.body?.cancel();
    const type = (file.headers.get("content-type") ?? "").toLowerCase();
    return file.status === 200 && type.startsWith("application/octet-stream");
  } catch {
    return false;
  }
}

interface Incident {
  dedupKey: string;
  title: string;
  body: string;
  urgency: PageUrgency;
  run: (fetchImpl?: typeof fetch) => Promise<boolean>;
}

function incidents(): Incident[] {
  return [
    ...UPTIME_CHECKS.map((check) => ({
      dedupKey: check.dedupKey,
      title: check.title,
      body: check.body,
      urgency: check.urgency,
      run: (fetchImpl?: typeof fetch) => runCheck(check, fetchImpl ?? fetch),
    })),
    { ...DMG_INCIDENT, run: runDmgCheck },
  ];
}

export interface UptimeDeps {
  fetchImpl?: typeof fetch;
  send: UptimeSend;
  sleep?: (ms: number) => Promise<void>;
}

/** One scheduled run. Returns the incidents that are open afterwards. */
export async function runUptime(previous: UptimeState, deps: UptimeDeps): Promise<UptimeState> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const open = new Set(previous.open);
  const checks = incidents();

  const first = await Promise.all(checks.map((check) => check.run(deps.fetchImpl)));
  let results = first;
  if (first.some((ok) => !ok)) {
    await sleep(RETRY_DELAY_MS);
    results = await Promise.all(
      checks.map(async (check, index) => (first[index] ? true : check.run(deps.fetchImpl))),
    );
  }

  for (const [index, check] of checks.entries()) {
    const healthy = results[index] === true;
    if (!healthy && !open.has(check.dedupKey)) {
      await deps.send({
        title: check.title,
        body: check.body,
        urgency: check.urgency,
        dedupKey: check.dedupKey,
      });
      open.add(check.dedupKey);
    } else if (healthy && open.has(check.dedupKey)) {
      await deps.send({ action: "resolve", dedupKey: check.dedupKey, body: "Recovered." });
      open.delete(check.dedupKey);
    }
  }
  return { open: [...open] };
}
