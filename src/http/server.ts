import { normalizeRedeemEnrollmentInput, publicEnrollmentDecline, publicEnrollmentPreview } from "../domain/enrollment.js";
import { INVITATION_LANDING_HTML } from "../bootstrap/invitation-link.js";
/**
 * Campfire HTTP adapter.
 *
 * Thin `node:http` front for CampfireService. One writer process; SQLite stays
 * on local disk. The bearer token is the actor — body actor ids are not used
 * as the acting principal.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pumpWebhookDeliveries, type DeliveryPumpStore } from "../bridge/pump.js";
import {
  bridgeOperatorTokenMatches,
  readBridgeOperatorToken,
  readWebhookBridgeConfig,
} from "../bridge/config.js";
import { collectBridgeReport } from "../bridge/report.js";
import { CampfireError, Unauthorized, type CampfireErrorCode } from "../domain/errors.js";
import { createId, nowIso } from "../domain/ids.js";
import type { ActorContext } from "../service/authorization.js";
import { githubIngressPathSourceId, ingestGithubWorkflowRun } from "../service/github-ingress.js";
import { bridgeFromEnv } from "../service/outbox.js";
import { readGithubSourceConfig } from "../integrations/github-source-config.js";
import {
  GITHUB_INGRESS_BODY_DEADLINE_MS,
  GITHUB_INGRESS_MAX_BODY_BYTES,
  ingressContentTypeAllowed,
  ingressEncodingAllowed,
  ingressTransportAllowed,
} from "../integrations/github-workflow-run.js";
import type { CampfireRuntime } from "../runtime.js";
import type { CampfireStore } from "../store/store.js";
import { dispatchCampfireMethod, isCampfireHttpMethod, isDeliveryEligibleMethod } from "./dispatch.js";
import { installedCampfireVersion } from "../bootstrap/version.js";
import { assertLocalWritesAllowed, isPublicationBlockedMethod } from "../publication/state.js";

export const DEFAULT_HTTP_HOST = "127.0.0.1";
export const DEFAULT_HTTP_PORT = 9414;

const MAX_BODY_BYTES = 1_048_576;

export interface HttpServerOptions {
  runtime: CampfireRuntime;
  host?: string;
  port?: number;
  sourceEnv?: Record<string, string | undefined>;
  clock?: () => string;
  ingressBodyTimeoutMs?: number;
}

export interface RunningHttpServer {
  server: Server;
  host: string;
  port: number;
  url: string;
  close(): Promise<void>;
}

interface CallBody {
  method?: unknown;
  params?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function statusFor(code: CampfireErrorCode, unauthenticated: boolean): number {
  if (unauthenticated) {
    return 401;
  }
  switch (code) {
    case "UnsupportedOperation":
      return 400;
    case "RateLimited":
      return 429;
    case "Unauthorized":
    case "ParticipantRequired":
      return 403;
    case "WorkspaceNotFound":
    case "ActorNotFound":
    case "SessionNotFound":
    case "TeamNotFound":
    case "ArtifactNotFound":
    case "TaskNotFound":
    case "GoalNotFound":
    case "FindingNotFound":
    case "DecisionNotFound":
      return 404;
    case "RecallRestart":
    case "InvitationLimitReached":
    case "InvitationAlreadyIssued":
      return 409;
    default:
      return 400;
  }
}

function logAccess(entry: {
  allow: boolean;
  method?: string;
  actorId?: string;
  actorType?: string;
  error?: string;
  route?: string;
  kind?: "exception" | "non_exception";
}): void {
  // The terminal is the work shell. Request JSON belongs in redirected stderr.
  if (process.stderr.isTTY === true) return;
  console.error(JSON.stringify(entry));
}

/**
 * PSA-001 (S3): an unexpected exception can carry a local file path, a token
 * fragment, or workspace content. Keep the route and failure kind on stderr;
 * arbitrary exception text must not become a credential log.
 */
function logInternalError(route: string, error: unknown): void {
  logAccess({
    allow: false,
    error: "InternalError",
    route,
    kind: error instanceof Error ? "exception" : "non_exception",
  });
}

function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== "string") {
    return undefined;
  }
  const match = /^Bearer\s+(\S+)/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token !== undefined && token.length > 0 ? token : undefined;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      throw new CampfireError("ValidationError", "Request body too large");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

class GithubIngressReadError extends Error {
  constructor(readonly kind: "too_large" | "timeout") {
    super(kind);
    this.name = "GithubIngressReadError";
  }
}

async function readGithubIngressBody(
  req: IncomingMessage,
  maxBytes: number,
  timeoutMs: number,
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    req.destroy(new GithubIngressReadError("timeout"));
  }, timeoutMs);
  try {
    for await (const chunk of req) {
      if (timedOut) throw new GithubIngressReadError("timeout");
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        req.destroy();
        throw new GithubIngressReadError("too_large");
      }
      chunks.push(buf);
    }
  } catch (error) {
    if (error instanceof GithubIngressReadError) throw error;
    if (timedOut) throw new GithubIngressReadError("timeout");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (timedOut) throw new GithubIngressReadError("timeout");
  return Buffer.concat(chunks);
}

function fail(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  access: { method?: string; actorId?: string; actorType?: string },
  details?: Record<string, unknown>,
): void {
  logAccess({ allow: false, error: code, ...access });
  writeJson(
    res,
    status,
    details === undefined ? { ok: false, error: code, message } : { ok: false, error: code, message, details },
  );
}

function asPumpStore(store: CampfireStore): DeliveryPumpStore {
  return {
    listDueWebhookDeliveries: (input) => Promise.resolve(store.listDueWebhookDeliveries(input)),
    getDomainEvent: (id) => Promise.resolve(store.getDomainEvent(id)),
    claimWebhookDelivery: (id, input) => Promise.resolve(store.claimWebhookDelivery(id, input)),
    markWebhookDeliveryDelivered: (id, claimToken, deliveredAt) =>
      Promise.resolve(store.markWebhookDeliveryDelivered(id, claimToken, deliveredAt)),
    markWebhookDeliveryRetry: (id, claimToken, input) =>
      Promise.resolve(store.markWebhookDeliveryRetry(id, claimToken, input)),
  };
}

/**
 * Operator-only inspection of delivery state for a hosted listener. The
 * credential is the instance bridge operator token, not an actor token:
 * bridge configuration and delivery metadata are instance-level operator
 * state, so no actor — human or agent — may read it through workspace
 * authorization. The shared report builder redacts the webhook URL to an
 * origin and never includes the signing secret.
 */
async function handleBridgeReport(
  req: IncomingMessage,
  res: ServerResponse,
  store: CampfireStore,
): Promise<void> {
  if (req.method !== "GET") {
    fail(res, 405, "ValidationError", `Method not allowed: ${req.method ?? "unknown"}`, {});
    return;
  }
  const expected = readBridgeOperatorToken(process.env);
  if (expected === undefined) {
    fail(res, 503, "Unauthorized", "Bridge inspection is not configured", {});
    return;
  }
  if (!bridgeOperatorTokenMatches(bearerToken(req), expected)) {
    fail(res, 401, "Unauthorized", "Bridge inspection requires the operator token", {});
    return;
  }
  const report = await collectBridgeReport(readWebhookBridgeConfig(process.env), store);
  writeJson(res, 200, { ok: true, result: report });
}

async function handleGithubIngress(
  req: IncomingMessage,
  res: ServerResponse,
  sourceId: string,
  options: HttpServerOptions,
): Promise<void> {
  if (req.method !== "POST") {
    fail(res, 405, "ValidationError", `Method not allowed: ${req.method ?? "unknown"}`, {});
    return;
  }
  const config = readGithubSourceConfig(options.sourceEnv ?? process.env);
  if (!config.configured || config.source.sourceId !== sourceId) {
    fail(res, 404, "ValidationError", "Unknown source", {});
    return;
  }
  const hostHeader = typeof req.headers.host === "string" ? req.headers.host : "127.0.0.1";
  const requestUrl = new URL(`http://${hostHeader}${req.url ?? "/"}`);
  if (!ingressTransportAllowed(requestUrl)) {
    fail(res, 400, "ValidationError", "HTTPS required", {});
    return;
  }
  const contentType = typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : undefined;
  if (!ingressContentTypeAllowed(contentType)) {
    fail(res, 415, "ValidationError", "Unsupported media type", {});
    return;
  }
  const contentEncoding = typeof req.headers["content-encoding"] === "string" ? req.headers["content-encoding"] : undefined;
  const transferEncoding = typeof req.headers["transfer-encoding"] === "string" ? req.headers["transfer-encoding"] : undefined;
  if (!ingressEncodingAllowed(contentEncoding, transferEncoding)) {
    fail(res, 415, "ValidationError", "Unsupported encoding", {});
    return;
  }
  let raw: Uint8Array;
  try {
    raw = await readGithubIngressBody(
      req,
      GITHUB_INGRESS_MAX_BODY_BYTES,
      options.ingressBodyTimeoutMs ?? GITHUB_INGRESS_BODY_DEADLINE_MS,
    );
  } catch (error) {
    if (error instanceof GithubIngressReadError && error.kind === "too_large") {
      fail(res, 413, "ValidationError", "Payload too large", {});
      return;
    }
    if (error instanceof GithubIngressReadError && error.kind === "timeout") {
      fail(res, 408, "ValidationError", "Request timeout", {});
      return;
    }
    throw error;
  }
  const signature = req.headers["x-hub-signature-256"];
  const eventName = req.headers["x-github-event"];
  const delivery = req.headers["x-github-delivery"];
  const result = await ingestGithubWorkflowRun(
    options.runtime.store,
    config.source,
    {
      sourceId,
      eventName: typeof eventName === "string" ? eventName : undefined,
      deliveryId: typeof delivery === "string" ? delivery : undefined,
      signatureHeader: typeof signature === "string" ? signature : undefined,
      rawBody: raw,
    },
    {
      clock: options.clock ?? nowIso,
      idSource: createId,
      webhookEnv: options.sourceEnv ?? process.env,
    },
  );
  logAccess({
    allow: result.status < 400,
    route: "/v1/integrations/github",
    error: result.body.ok ? undefined : result.body.error,
  });
  writeJson(res, result.status, result.body);
}

export async function startCampfireHttpServer(options: HttpServerOptions): Promise<RunningHttpServer> {
  const host = options.host ?? DEFAULT_HTTP_HOST;
  const requestedPort = options.port ?? DEFAULT_HTTP_PORT;
  const { service } = options.runtime;
  const pumpStore = asPumpStore(options.runtime.store);
  let pumping = false;

  async function deliverPending(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      await pumpWebhookDeliveries({
        store: pumpStore,
        bridge: bridgeFromEnv(process.env),
        now: () => new Date().toISOString(),
      });
    } catch {
      // Delivery failure must not change the Campfire response. The row stays pending.
      logAccess({ allow: false, error: "webhook_delivery_failed" });
    } finally {
      pumping = false;
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      if (res.writableEnded) return;
      const route = (req.url ?? "/").split("?")[0] ?? "/";
      logInternalError(route, error);
      fail(res, 500, "InternalError", "The request could not be completed", {});
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? "/";
    const path = url.split("?")[0] ?? "/";
    if (path === "/health") {
      if (req.method !== "GET") {
        fail(res, 405, "ValidationError", "GET required", {});
        return;
      }
      writeJson(res, 200, { version: installedCampfireVersion() });
      return;
    }
    if (path === "/campfire/join" || path === "/join") {
      if (req.method !== "GET" && req.method !== "HEAD") { fail(res, 405, "ValidationError", "GET required", {}); return; }
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      });
      res.end(req.method === "HEAD" ? undefined : INVITATION_LANDING_HTML);
      return;
    }
    if (path === "/v1/bridge") {
      await handleBridgeReport(req, res, options.runtime.store);
      return;
    }
    const githubSourceId = githubIngressPathSourceId(path);
    if (githubSourceId !== undefined) {
      await handleGithubIngress(req, res, githubSourceId, options);
      return;
    }
    if (path === "/v1/enrollment/redeem" || path === "/v1/enrollment/preview" || path === "/v1/enrollment/decline") {
      if (req.method !== "POST") { fail(res, 405, "ValidationError", "POST required", {}); return; }
      const secret = bearerToken(req);
      if (secret === undefined) { fail(res, 401, "Unauthorized", "Missing invitation capability", {}); return; }
      try {
        const raw = await readBody(req);
        let input: unknown;
        try { input = JSON.parse(raw); } catch { throw new CampfireError("ValidationError", "Request body must be JSON"); }
        const result = path === "/v1/enrollment/preview"
          ? service.previewEnrollment(secret, input)
          : path === "/v1/enrollment/decline"
            ? service.declineEnrollment(secret, input)
            : service.redeemEnrollment(secret, normalizeRedeemEnrollmentInput(input));
        const recipientResult = result.kind === "enrollment_invitation_preview" ? publicEnrollmentPreview(result)
          : result.kind === "enrollment_invitation_decline" ? publicEnrollmentDecline(result) : result;
        writeJson(res, 200, { ok: true, result: recipientResult });
      } catch (error) {
        if (error instanceof CampfireError) fail(res, statusFor(error.code, false), error.code, error.message, {}, error.details);
        else {
          logInternalError(path, error);
          fail(res, 500, "InternalError", path === "/v1/enrollment/redeem" ? "Enrollment could not be completed; retry the saved request" : "Invitation could not be read", {});
        }
      }
      return;
    }
    if (path !== "/v1/call") {
      fail(res, 404, "ValidationError", `Not found: ${path}`, {});
      return;
    }
    if (req.method !== "POST") {
      fail(res, 405, "ValidationError", `Method not allowed: ${req.method ?? "unknown"}`, {});
      return;
    }

    const token = bearerToken(req);
    if (token === undefined) {
      fail(res, 401, "Unauthorized", "Missing bearer token", {});
      return;
    }

    let raw: string;
    try {
      raw = await readBody(req);
    } catch (error) {
      if (error instanceof CampfireError) {
        fail(res, 400, error.code, error.message, {});
        return;
      }
      throw error;
    }

    let parsed: CallBody;
    try {
      parsed = raw.length === 0 ? {} : (JSON.parse(raw) as CallBody);
    } catch {
      fail(res, 400, "ValidationError", "Request body must be JSON", {});
      return;
    }

    if (typeof parsed.method !== "string" || parsed.method.trim().length === 0) {
      fail(res, 400, "ValidationError", "method is required", {});
      return;
    }
    const method = parsed.method.trim();
    if (!isCampfireHttpMethod(method)) {
      fail(res, 400, "UnsupportedOperation", `Unknown method: ${method}`, { method }, { method });
      return;
    }
    if (parsed.params !== undefined && !isRecord(parsed.params)) {
      fail(res, 400, "ValidationError", "params must be an object", { method });
      return;
    }
    const params: Record<string, unknown> = parsed.params ?? {};

    let actor;
    try {
      actor = service.resolveToken(token);
    } catch (error) {
      if (error instanceof Unauthorized) {
        fail(res, 401, error.code, error.message, { method });
        return;
      }
      if (error instanceof CampfireError) {
        fail(res, statusFor(error.code, true), error.code, error.message, { method });
        return;
      }
      throw error;
    }

    // Token is the actor. Body actorId/actorType never become ctx.actor
    // (invite/issue_token still use those fields as the *subject*).
    const ctx: ActorContext = { actor };
    const sessionId = params.agentSessionId;
    if (typeof sessionId === "string" && sessionId.trim().length > 0) {
      ctx.agentSessionId = sessionId;
    }

    try {
      if (isPublicationBlockedMethod(method)) {
        assertLocalWritesAllowed(options.runtime.config.databasePath);
      }
      const result = dispatchCampfireMethod(service, ctx, method, params);
      logAccess({
        allow: true,
        method,
        actorId: actor.actorId,
        actorType: actor.actorType,
      });
      writeJson(res, 200, { ok: true, result });
      // The mutation transaction has already committed. Delivery is outside it.
      if (isDeliveryEligibleMethod(method)) void deliverPending();
    } catch (error) {
      if (error instanceof CampfireError) {
        fail(
          res,
          statusFor(error.code, false),
          error.code,
          error.message,
          { method, actorId: actor.actorId, actorType: actor.actorType },
          method === "preflight" || error.code === "InvitationLimitReached" || error.code === "InvitationAlreadyIssued" ? error.details : undefined,
        );
        return;
      }
      throw error;
    }
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("error", onError);
      reject(error);
    };
    server.once("error", onError);
    server.listen(requestedPort, host, () => {
      server.off("error", onError);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : requestedPort;
  let closed = false;
  const retryTimer = setInterval(() => {
    void deliverPending();
  }, 1000);
  retryTimer.unref();

  return {
    server,
    host,
    port,
    url: `http://${host}:${port}`,
    close(): Promise<void> {
      if (closed) return Promise.resolve();
      closed = true;
      clearInterval(retryTimer);
      return new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}
