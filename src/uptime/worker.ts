import { runUptime, type UptimeSend, type UptimeState } from "./probe.js";

const SEND_TIMEOUT_MS = 5_000;

/** The secret must be an https URL; anything else turns the check off. */
function hookUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

function sender(url: string): UptimeSend {
  return async (payload) => {
    try {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        body: JSON.stringify(payload),
      });
    } catch {
      // Alerting must never crash the run.
    }
  };
}

interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

interface UptimeEnv {
  /** Sidetone webhook (sidetone.page/hooks/…). Hark URLs still work; the product was renamed. */
  HARK_UPTIME_WEBHOOK_URL?: string;
  UPTIME_STATE: KvLike;
}

const STATE_KEY = "state";

function parseState(raw: string | null): UptimeState {
  try {
    const parsed: unknown = raw === null ? undefined : JSON.parse(raw);
    const open = (parsed as { open?: unknown } | undefined)?.open;
    return { open: Array.isArray(open) ? open.filter((item): item is string => typeof item === "string") : [] };
  } catch {
    return { open: [] };
  }
}

export default {
  async scheduled(_controller: unknown, env: UptimeEnv): Promise<void> {
    const url = hookUrl(env.HARK_UPTIME_WEBHOOK_URL);
    if (url === undefined) return;
    const previous = parseState(await env.UPTIME_STATE.get(STATE_KEY));
    const next = await runUptime(previous, { send: sender(url) });
    await env.UPTIME_STATE.put(STATE_KEY, JSON.stringify(next));
  },
  async fetch(): Promise<Response> {
    return new Response("campfire-uptime", { status: 404 });
  },
};
