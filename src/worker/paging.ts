/**
 * On-call paging for the hosted Worker, through a Hark webhook source.
 *
 * Off unless the HARK_PAGING_WEBHOOK_URL secret is set to an https URL. Every
 * send is best effort: a paging failure never changes a response, a scheduled
 * run or the error that caused it. Titles and bodies are fixed text plus
 * counts. They never carry a path, an id, a token, request content or an
 * exception message.
 *
 * Counters live in one Worker isolate, so "N failures in a minute" means N seen
 * by that isolate. The page is deduplicated by key at Hark, and the daily
 * trigger closes anything left open when recovery lands on a different isolate.
 */
import { apiPath } from "./handler.js";

const SEND_TIMEOUT_MS = 5_000;
const FAILURES_TO_PAGE = 5;
const FAILURE_WINDOW_MS = 60_000;
const QUIET_BEFORE_RESOLVE_MS = 120_000;
const DAILY_CRON = "0 0 * * *";

export type PageUrgency = "high" | "low";
export type PagingSend = (payload: Record<string, unknown>) => Promise<void>;

/** The secret must be an https URL; anything else turns paging off. */
export function pagingUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function createPagingSender(url: string, fetchImpl: typeof fetch = fetch): PagingSend {
  return async (payload) => {
    try {
      await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        body: JSON.stringify(payload),
      });
    } catch {
      // Alerting must never crash the caller.
    }
  };
}

interface Incident {
  dedupKey: string;
  title: string;
  body: string;
  urgency: PageUrgency;
}

const INCIDENTS = {
  api: {
    dedupKey: "campfire-api-5xx",
    title: "Campfire API is returning server errors",
    urgency: "high",
  },
  installer: {
    dedupKey: "campfire-installer-5xx",
    title: "Campfire installer downloads are failing",
    urgency: "low",
  },
  database: {
    dedupKey: "campfire-d1-unreachable",
    title: "Campfire database is not answering",
    urgency: "high",
  },
  delivery: {
    dedupKey: "campfire-webhook-sweep-failing",
    title: "Campfire webhook delivery sweep is failing",
    urgency: "low",
  },
} as const;

type IncidentName = keyof typeof INCIDENTS;
type RequestCategory = "api" | "installer";

/** A fixed category for a request path. Anything else is not paged. */
export function requestCategory(pathname: string): RequestCategory | undefined {
  const path = apiPath(pathname);
  if (path === "/v1/call" || path.startsWith("/api/")) return "api";
  if (
    pathname === "/campfire/install.sh" ||
    pathname === "/campfire/install" ||
    path === "/install" ||
    /^\/campfire\/v\d+\.\d+\.\d+\/install\.sh$/.test(pathname)
  ) {
    return "installer";
  }
  return undefined;
}

interface State {
  failures: number[];
  lastFailure: number;
  open: boolean;
}

export class WorkerPaging {
  private readonly state = new Map<IncidentName, State>();

  constructor(
    private readonly send: PagingSend,
    private readonly now: () => number = Date.now,
  ) {}

  private slot(name: IncidentName): State {
    let current = this.state.get(name);
    if (current === undefined) {
      current = { failures: [], lastFailure: 0, open: false };
      this.state.set(name, current);
    }
    return current;
  }

  private page(name: IncidentName, count?: number): Promise<void> {
    const incident: Incident = {
      ...INCIDENTS[name],
      body: count === undefined
        ? "Check the Campfire Worker logs and the D1 database in Cloudflare."
        : `${count} server errors in about a minute. Check the Campfire Worker logs and the D1 database in Cloudflare.`,
    };
    return this.send({ ...incident });
  }

  private resolve(name: IncidentName): Promise<void> {
    return this.send({ action: "resolve", dedupKey: INCIDENTS[name].dedupKey, body: "Recovered." });
  }

  /** Call once per request. Returns work for `ctx.waitUntil`, or undefined. */
  observeRequest(pathname: string, status: number): Promise<void> | undefined {
    const category = requestCategory(pathname);
    if (category === undefined) return undefined;
    const current = this.slot(category);
    const at = this.now();
    if (status >= 500) {
      current.failures = [...current.failures.filter((time) => at - time < FAILURE_WINDOW_MS), at];
      current.lastFailure = at;
      if (!current.open && current.failures.length >= FAILURES_TO_PAGE) {
        current.open = true;
        return this.page(category, current.failures.length);
      }
      return undefined;
    }
    if (current.open && at - current.lastFailure >= QUIET_BEFORE_RESOLVE_MS) {
      current.open = false;
      current.failures = [];
      return this.resolve(category);
    }
    return undefined;
  }

  /** Call when a request handler throws. One thrown error is enough to page the API. */
  observeCrash(): Promise<void> | undefined {
    const current = this.slot("api");
    current.lastFailure = this.now();
    if (current.open) return undefined;
    current.open = true;
    return this.page("api");
  }

  /** Call once per scheduled run with what that run found. */
  observeSchedule(result: { database: boolean; delivery: boolean }, cron: string | undefined): Promise<void> {
    const work: Promise<void>[] = [];
    for (const [name, ok] of [["database", result.database], ["delivery", result.delivery]] as const) {
      const current = this.slot(name);
      if (!ok && !current.open) {
        current.open = true;
        work.push(this.page(name));
      } else if (ok && (current.open || cron === DAILY_CRON)) {
        // The daily run also closes pages a different isolate opened.
        current.open = false;
        work.push(this.resolve(name));
      }
    }
    return Promise.all(work).then(() => undefined);
  }
}

let cached: { url: string; paging: WorkerPaging } | undefined;

/** One monitor per isolate. Undefined when paging is not configured. */
export function pagingFor(secret: string | undefined): WorkerPaging | undefined {
  const url = pagingUrl(secret);
  if (url === undefined) return undefined;
  if (cached?.url !== url) cached = { url, paging: new WorkerPaging(createPagingSender(url)) };
  return cached.paging;
}

export async function databaseAnswers(db: { prepare(sql: string): { first(): Promise<unknown> } }): Promise<boolean> {
  try {
    await db.prepare("SELECT 1").first();
    return true;
  } catch {
    return false;
  }
}
