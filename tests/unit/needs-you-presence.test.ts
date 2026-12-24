/**
 * Production Needs you inbox and workspace presence.
 * Same scenarios on the sync SQLite service and the async D1 service.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { CampfireError } from "../../src/domain/errors.js";
import type { ActorRef } from "../../src/domain/types.js";
import { dispatchCampfireMethod } from "../../src/http/dispatch.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import type { ActorContext } from "../../src/service/authorization.js";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import { createAsyncCampfireService, type AsyncCampfireService } from "../../src/worker/async-service.js";
import { dispatchCampfireMethodAsync } from "../../src/worker/async-dispatch.js";
import { createD1Store, migrateD1 } from "../../src/worker/d1-store.js";
import { sqliteD1 } from "../helpers/sqlite-d1.js";
import { isViewerReadMethod, startCampfireViewer, VIEWER_READ_METHODS } from "../../src/viewer/server.js";
import { isViewerReadMethod as isWorkerViewerRead } from "../../src/worker/handler.js";

const START = "2026-12-23T12:00:00.000Z";
const OWNER: ActorRef = { actorId: "hum_owner", actorType: "human" };
const MEMBER: ActorRef = { actorId: "hum_member", actorType: "human" };
const STRANGER: ActorRef = { actorId: "hum_stranger", actorType: "human" };
const AGENT: ActorRef = { actorId: "agt_owner", actorType: "agent" };
const ctx = (actor: ActorRef, agentSessionId?: string): ActorContext =>
  agentSessionId === undefined ? { actor } : { actor, agentSessionId };

interface Env {
  service: AsyncCampfireService;
  call(c: ActorContext, method: string, params?: Record<string, unknown>): Promise<any>;
  advance(ms: number): void;
  workspaceId: string;
  otherWorkspaceId: string;
  taskId: string;
  sessionId: string;
  close(): void;
}

type Kind = "sync" | "d1";

function promisify<T extends object>(target: T): AsyncCampfireService {
  return new Proxy(target, {
    get(t, property, receiver) {
      const value = Reflect.get(t, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(t, args);
    },
  }) as unknown as AsyncCampfireService;
}

async function build(kind: Kind): Promise<Env> {
  let now = START;
  const clock = () => now;
  const ids = createCounterIdSource();
  let service: AsyncCampfireService;
  let seed: any;
  let call: Env["call"];
  let close = () => {};
  if (kind === "sync") {
    const store = openInMemoryStore();
    const sync = createCampfireService({ store, idSource: ids, clock });
    service = promisify(sync);
    seed = store;
    call = async (c, method, params = {}) => dispatchCampfireMethod(sync, c, method, params);
    close = () => sync.close();
  } else {
    const adapter = sqliteD1();
    await migrateD1(adapter.binding);
    const store = createD1Store(adapter.binding);
    service = createAsyncCampfireService({ store, idSource: ids, clock });
    seed = store;
    call = (c, method, params = {}) => dispatchCampfireMethodAsync(service, c, method, params);
    close = () => adapter.database.close();
  }
  await seed.createOrganization({ id: "org_1", name: "Boring Infra Co.", createdAt: START });
  await seed.createTeam({ id: "team_1", organizationId: "org_1", name: "Engineering", createdAt: START });
  for (const [actor, name] of [
    [OWNER, "Ada"],
    [MEMBER, "Grace"],
    [STRANGER, "Eve"],
  ] as const) {
    await seed.createHuman({ id: actor.actorId, teamId: "team_1", displayName: name, createdAt: START });
  }
  await seed.createAgent({
    id: AGENT.actorId,
    teamId: "team_1",
    humanId: OWNER.actorId,
    name: "Codex",
    harness: "codex",
    createdAt: START,
  });
  const workspaceId = (await service.createWorkspace(ctx(OWNER), { teamId: "team_1", name: "Billing" })).id;
  const otherWorkspaceId = (await service.createWorkspace(ctx(OWNER), { teamId: "team_1", name: "Elsewhere" })).id;
  await service.inviteToWorkspace(ctx(OWNER), { workspaceId, actor: MEMBER, role: "member" });
  await service.joinWorkspace(ctx(MEMBER), { workspaceId });
  await service.inviteToWorkspace(ctx(OWNER), { workspaceId, actor: AGENT, role: "agent" });
  await service.joinWorkspace(ctx(AGENT), { workspaceId });
  const taskId = (await service.createTask(ctx(OWNER), { workspaceId, title: "Fix the invoice rounding" })).id;
  await service.updateTask(ctx(OWNER), { taskId, assignee: OWNER });
  const session = await service.registerAgentSession(ctx(AGENT), {
    agentId: AGENT.actorId,
    workspaceId,
    harness: "codex",
    taskId,
  });
  return {
    service,
    call,
    advance(ms) {
      now = new Date(Date.parse(now) + ms).toISOString();
    },
    workspaceId,
    otherWorkspaceId,
    taskId,
    sessionId: session.id,
    close,
  };
}

async function failure(promise: Promise<unknown>): Promise<CampfireError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CampfireError) return error;
    throw error;
  }
  throw new Error("expected a Campfire error");
}

describe.each<Kind>(["sync", "d1"])("Needs you inbox and workspace presence (%s)", (kind) => {
  const open: Env[] = [];
  afterEach(() => {
    for (const env of open.splice(0)) env.close();
  });
  async function arrange(): Promise<Env> {
    const env = await build(kind);
    open.push(env);
    return env;
  }
  const share = (env: Env) =>
    env.call(ctx(OWNER), "share_agent_session", { workspaceId: env.workspaceId, sessionId: env.sessionId });
  const report = (env: Env, state: string, sequence: number) =>
    env.service.reportAgentSessionRuntime(ctx(AGENT, env.sessionId), { sessionId: env.sessionId, state, sequence });

  it("returns orientation needsYou items for readable workspaces and hides them from a stranger", async () => {
    const env = await arrange();
    const ownerInbox = await env.call(ctx(OWNER), "list_needs_you", {});
    expect(ownerInbox.workspacesRead).toBe(2);
    expect(ownerInbox.nextCursor).toBeNull();
    expect(ownerInbox.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workspaceId: env.workspaceId,
          workspaceName: "Billing",
          kind: "task",
          id: env.taskId,
          summary: "Fix the invoice rounding",
          status: "open",
          reason: "assigned_open_task",
        }),
      ]),
    );
    const context = await env.service.getWorkspaceContext(ctx(OWNER), env.workspaceId, { participants: "omit" });
    expect(ownerInbox.items.filter((item: { workspaceId: string; kind: string }) => item.workspaceId === env.workspaceId && item.kind !== "shared_session")).toEqual(
      context.needsYou.map((item) =>
        expect.objectContaining({
          workspaceId: env.workspaceId,
          kind: item.kind,
          id: item.id,
          summary: item.summary,
          status: item.status,
          reason: item.reason,
        }),
      ),
    );

    const stranger = await env.call(ctx(STRANGER), "list_needs_you", {});
    expect(stranger).toEqual({ items: [], nextCursor: null, truncated: false, workspacesRead: 0 });
    expect((await failure(env.call(ctx(STRANGER), "list_workspace_presence", { workspaceId: env.workspaceId }))).name).toBe(
      "ParticipantRequired",
    );
  });

  it("omits unshared sessions from the inbox and presence, including for the owner", async () => {
    const env = await arrange();
    await report(env, "running", 1);
    const ownerInbox = await env.call(ctx(OWNER), "list_needs_you", {});
    expect(ownerInbox.items.some((item: { sessionId?: string }) => item.sessionId === env.sessionId)).toBe(false);
    const memberInbox = await env.call(ctx(MEMBER), "list_needs_you", {});
    expect(memberInbox.items.some((item: { sessionId?: string }) => item.sessionId === env.sessionId)).toBe(false);
    expect(await env.call(ctx(OWNER), "list_workspace_presence", { workspaceId: env.workspaceId })).toEqual({
      workspaceId: env.workspaceId,
      people: [],
    });
    expect(await env.call(ctx(MEMBER), "list_workspace_presence", { workspaceId: env.workspaceId })).toEqual({
      workspaceId: env.workspaceId,
      people: [],
    });
    const real = await failure(
      env.call(ctx(MEMBER), "get_agent_session_watch", { workspaceId: env.workspaceId, sessionId: env.sessionId }),
    );
    const ghost = await failure(
      env.call(ctx(MEMBER), "get_agent_session_watch", { workspaceId: env.workspaceId, sessionId: "ses_ghost" }),
    );
    expect(real.name).toBe("SessionNotFound");
    expect(ghost.name).toBe("SessionNotFound");
  });

  it("lists a shared live session and drops presence when the lease expires", async () => {
    const env = await arrange();
    await share(env);
    await report(env, "running", 1);

    const liveInbox = await env.call(ctx(MEMBER), "list_needs_you", {});
    expect(liveInbox.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workspaceId: env.workspaceId,
          workspaceName: "Billing",
          kind: "shared_session",
          id: env.sessionId,
          sessionId: env.sessionId,
          watchState: "live",
          status: "live",
          reason: "shared_session",
        }),
      ]),
    );
    expect(await env.call(ctx(MEMBER), "list_workspace_presence", { workspaceId: env.workspaceId })).toEqual({
      workspaceId: env.workspaceId,
      people: [{ actorId: OWNER.actorId, name: "Ada", sessionId: env.sessionId, watchState: "live" }],
    });

    env.advance(180_000);
    const expiredInbox = await env.call(ctx(MEMBER), "list_needs_you", {});
    const expired = expiredInbox.items.find((item: { sessionId?: string }) => item.sessionId === env.sessionId);
    expect(expired).toMatchObject({ watchState: "disconnected", status: "disconnected" });
    expect(expired.watchState).not.toBe("live");
    expect(await env.call(ctx(MEMBER), "list_workspace_presence", { workspaceId: env.workspaceId })).toEqual({
      workspaceId: env.workspaceId,
      people: [],
    });
  });
});

describe("Viewer allowlist for Needs you and presence", () => {
  it("accepts the new reads and still rejects writes", async () => {
    expect(VIEWER_READ_METHODS).toContain("list_needs_you");
    expect(VIEWER_READ_METHODS).toContain("list_workspace_presence");
    expect(isViewerReadMethod("list_needs_you")).toBe(true);
    expect(isViewerReadMethod("list_workspace_presence")).toBe(true);
    expect(isWorkerViewerRead("list_needs_you")).toBe(true);
    expect(isWorkerViewerRead("list_workspace_presence")).toBe(true);
    expect(isViewerReadMethod("share_agent_session")).toBe(false);
    expect(isWorkerViewerRead("add_finding")).toBe(false);

    const calls: string[] = [];
    const viewer = await startCampfireViewer({
      port: 0,
      host: "127.0.0.1",
      call: (method) => {
        calls.push(method);
        return Promise.resolve({ ok: true, method });
      },
    });
    try {
      for (const method of ["list_needs_you", "list_workspace_presence"]) {
        const response = await fetch(`${viewer.url}/api/call`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method, params: method === "list_workspace_presence" ? { workspaceId: "ws_x" } : {} }),
        });
        expect(response.status).toBe(200);
      }
      const write = await fetch(`${viewer.url}/api/call`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "add_finding", params: { workspaceId: "ws_x", summary: "nope" } }),
      });
      expect(write.status).toBe(403);
      expect(await write.json()).toEqual({ ok: false, error: "Unauthorized", message: "Viewer is read-only" });
      expect(calls).toEqual(["list_needs_you", "list_workspace_presence"]);
    } finally {
      await viewer.close();
    }
  });
});
