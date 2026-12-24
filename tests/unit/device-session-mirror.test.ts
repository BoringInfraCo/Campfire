import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureHarnessAgents } from "../../src/bootstrap/listen.js";
import { startLocalWorkspace } from "../../src/bootstrap/local-workspace.js";
import { loadCredentials } from "../../src/bootstrap/profile.js";
import { runCliEntry } from "../../src/cli/index.js";
import { SessionNotFound, Unauthorized, ValidationError, WorkspaceNotFound } from "../../src/domain/errors.js";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { deriveSessionRuntimeState, SESSION_LEASE_MS } from "../../src/domain/session-runtime.js";
import type { ActorRef } from "../../src/domain/types.js";
import { CAMPFIRE_HTTP_METHODS, dispatchCampfireMethod } from "../../src/http/dispatch.js";
import { parsePublicationSnapshot } from "../../src/domain/publication.js";
import { markPublicationCutover } from "../../src/publication/state.js";
import { createRuntimeFromPath } from "../../src/runtime.js";
import { readWorkspaceSnapshot } from "../../src/publication/snapshot.js";
import type { ActorContext } from "../../src/service/authorization.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import { projectAgentSessionPage } from "../../src/service/session-list.js";
import type { CampfireService, ObserveDeviceSessionInput } from "../../src/service/service.js";
import { schemaVersion } from "../../src/store/migrations.js";
import { SESSION_RUNTIME_TABLE_SQL } from "../../src/store/session-runtime-schema.js";
import { openInMemoryStore, openSqliteStore } from "../../src/store/sqlite-store.js";
import type { CampfireStore } from "../../src/store/store.js";
import { assertDeviceWriteRequest, startCampfireViewer } from "../../src/viewer/server.js";
import { createD1Store, migrateD1 } from "../../src/worker/d1-store.js";
import { SHR, seedShrLocalWorkspace, writeShrLocalProfile } from "../helpers/shr-001.js";
import { sqliteD1 } from "../helpers/sqlite-d1.js";

const START = "2026-11-29T12:00:00.000Z";
const HUMAN: ActorRef = { actorId: "hum_1", actorType: "human" };
const humanCtx: ActorContext = { actor: HUMAN };

function thrown(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("expected an error");
}

describe("local device session mirror", () => {
  const roots: string[] = [];
  let now = START;
  let store: CampfireStore;
  let service: CampfireService;

  afterEach(() => {
    service?.close();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function advance(ms: number): void {
    now = new Date(Date.parse(now) + ms).toISOString();
  }

  function arrange(
    mode: "local" | "remote" = "local",
    existing?: CampfireStore,
    rememberDeviceAgent?: (agent: { harness: string }, token: string) => void,
    identities = true,
    deviceProfile?: () => { mode?: string },
  ): void {
    now = START;
    store = existing ?? openInMemoryStore();
    service = createCampfireService({
      store,
      idSource: createCounterIdSource(),
      clock: () => now,
      deviceProfile: deviceProfile ?? (() => ({ mode })),
      ...(rememberDeviceAgent === undefined ? {} : { rememberDeviceAgent }),
    });
    if (!identities) return;
    store.createOrganization({ id: "org_1", name: "Boring Infra Co.", createdAt: START });
    store.createTeam({ id: "team_1", organizationId: "org_1", name: "Engineering", createdAt: START });
    store.createHuman({ id: HUMAN.actorId, teamId: "team_1", displayName: "Ada", createdAt: START });
  }

  function observe(workspaceId: string, patch: Partial<ObserveDeviceSessionInput> = {}) {
    return service.observeDeviceSession(humanCtx, {
      workspaceId,
      harness: patch.harness ?? "opencode",
      externalKey: patch.externalKey ?? "opencode:ses_1",
      title: patch.title ?? "Parser notes",
      state: patch.state ?? "running",
      ...(patch.folderName === undefined ? {} : { folderName: patch.folderName }),
    });
  }

  it("creates This Mac once for the owning human", () => {
    arrange();
    const first = service.ensureDeviceWorkspace(humanCtx, {});
    const second = service.ensureDeviceWorkspace(humanCtx, {});
    expect(first).toEqual({ workspaceId: first.workspaceId, name: "This Mac" });
    expect(second).toEqual(first);
    const named = store.listWorkspaces().filter((workspace) => workspace.name === "This Mac");
    expect(named).toHaveLength(1);
    const view = service.getWorkspace(humanCtx, first.workspaceId);
    expect(view.goal).toBeUndefined();
    expect(view.tasks).toEqual([]);
    expect(view.findings).toEqual([]);
    expect(JSON.stringify(first)).not.toMatch(/token|cft_|cfe_/);
  });

  it("rejects an agent and a remote profile before any device write", () => {
    arrange();
    const agent: ActorRef = { actorId: "agt_x", actorType: "agent" };
    store.createAgent({
      id: agent.actorId,
      teamId: "team_1",
      humanId: HUMAN.actorId,
      name: "Codex",
      harness: "codex",
      createdAt: START,
    });
    const denied = thrown(() => service.ensureDeviceWorkspace({ actor: agent }, {}));
    expect(denied).toBeInstanceOf(Unauthorized);
    expect(store.listWorkspaces()).toHaveLength(0);

    arrange("remote");
    const remote = thrown(() => service.ensureDeviceWorkspace(humanCtx, {}));
    expect(remote).toBeInstanceOf(ValidationError);
    expect(remote.message).toMatch(/remote/);
    expect(store.listWorkspaces()).toHaveLength(0);
    const observed = thrown(() => observe("ws_missing"));
    expect(observed.message).toMatch(/remote/);
    expect(store.listWorkspaces()).toHaveLength(0);
  });

  it("mirrors one taskless session and keeps the same id for the same external key", () => {
    arrange();
    const workspace = service.ensureDeviceWorkspace(humanCtx, {});
    const first = observe(workspace.workspaceId, { folderName: "OnlyBasename", state: "running" });
    expect(first).toMatchObject({
      sessionId: first.sessionId,
      workspaceId: workspace.workspaceId,
      harness: "opencode",
      externalKey: "opencode:ses_1",
      title: "Parser notes",
      state: "running",
      folderName: "OnlyBasename",
    });
    expect(first).not.toHaveProperty("token");
    expect(store.listAgentSessions(workspace.workspaceId)).toHaveLength(1);
    expect(store.getAgentSession(first.sessionId)?.taskId).toBeUndefined();
    expect(store.getAgentSession(first.sessionId)?.observedTitle).toBe("Parser notes");

    advance(1_000);
    const repeat = observe(workspace.workspaceId, { title: "Parser notes again", state: "running" });
    expect(repeat.sessionId).toBe(first.sessionId);
    expect(repeat.state).toBe("running");
    expect(repeat.title).toBe("Parser notes again");
    expect(store.listAgentSessions(workspace.workspaceId)).toHaveLength(1);
    expect(store.getAgentSessionRuntime(first.sessionId)?.sequence).toBe(1);

    advance(30_000);
    const refreshed = observe(workspace.workspaceId, { title: "Parser notes again", state: "running" });
    expect(refreshed.sessionId).toBe(first.sessionId);
    expect(refreshed.state).toBe("running");
    const report = store.getAgentSessionRuntime(first.sessionId);
    expect(report?.sequence).toBe(2);
    expect(report?.expiresAt).toBe(new Date(Date.parse(now) + SESSION_LEASE_MS).toISOString());
    expect(store.listAgentSessions(workspace.workspaceId)).toHaveLength(1);

    const page = service.listAgentSessions(humanCtx, { workspaceId: workspace.workspaceId });
    expect(page.sessions[0]?.taskTitle).toBe("Parser notes again");
    expect(page.sessions[0]?.taskId).toBeUndefined();
    expect(page.sessions[0]?.taskStatus).toBeUndefined();

    const slash = thrown(() => observe(workspace.workspaceId, { externalKey: "opencode:slash", folderName: "a/b" }));
    expect(slash).toBeInstanceOf(ValidationError);
    expect(slash.message).toMatch(/folderName/);
    const backslash = thrown(() => observe(workspace.workspaceId, { externalKey: "opencode:slash2", folderName: "a\\b" }));
    expect(backslash).toBeInstanceOf(ValidationError);
    expect(store.listAgentSessions(workspace.workspaceId)).toHaveLength(1);

    const agent = store.listAgents("team_1").find((candidate) => candidate.harness === "opencode");
    expect(agent).toBeDefined();
    const agentCtx: ActorContext = { actor: { actorId: agent!.id, actorType: "agent" } };
    const blocked = thrown(() => service.observeDeviceSession(agentCtx, {
      workspaceId: workspace.workspaceId,
      harness: "opencode",
      externalKey: "opencode:agent",
      title: "Nope",
      state: "running",
    }));
    expect(blocked).toBeInstanceOf(Unauthorized);
    expect(store.listAgentSessions(workspace.workspaceId)).toHaveLength(1);

    const humanRegister = thrown(() => service.registerAgentSession(humanCtx, {
      agentId: agent!.id,
      workspaceId: workspace.workspaceId,
      harness: "opencode",
    }));
    expect(humanRegister).toBeInstanceOf(Unauthorized);
    const registeredA = service.registerAgentSession(agentCtx, {
      agentId: agent!.id,
      workspaceId: workspace.workspaceId,
      harness: "opencode",
    });
    const registeredB = service.registerAgentSession(agentCtx, {
      agentId: agent!.id,
      workspaceId: workspace.workspaceId,
      harness: "opencode",
    });
    expect(registeredA.id).not.toBe(registeredB.id);
    expect(registeredA.id).not.toBe(first.sessionId);
    expect(store.listAgentSessions(workspace.workspaceId)).toHaveLength(3);
  });

  it("attaches an observed session to another workspace and task on the same row", () => {
    arrange();
    const macId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const observed = observe(macId, { folderName: "OnlyBasename", state: "running" });
    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    const task = service.createTask(humanCtx, { workspaceId: target.id, title: "Attach task" });
    const secondTask = service.createTask(humanCtx, { workspaceId: target.id, title: "Second task" });
    const before = store.getAgentSession(observed.sessionId)!;
    const reportBefore = store.getAgentSessionRuntime(observed.sessionId)!;
    const attach = (taskId?: string) =>
      service.attachDeviceSession(humanCtx, {
        sessionId: observed.sessionId,
        workspaceId: target.id,
        ...(taskId === undefined ? {} : { taskId }),
      });
    const targetContributions = () =>
      store.listContributions(target.id).filter(
        (contribution) => contribution.objectType === "agent_session" && contribution.objectId === observed.sessionId,
      );

    expect(attach(task.id)).toEqual({ sessionId: observed.sessionId, workspaceId: target.id, taskId: task.id });
    expect(store.getAgentSession(observed.sessionId)).toEqual({ ...before, workspaceId: target.id, taskId: task.id });
    expect(store.listAgentSessions(macId)).toEqual([]);
    expect(store.listAgentSessions(target.id).map((row) => row.id)).toEqual([observed.sessionId]);
    expect(store.getAgentSessionRuntime(observed.sessionId)).toEqual({
      ...reportBefore,
      workspaceId: target.id,
      taskId: task.id,
    });
    expect(targetContributions()).toHaveLength(1);
    expect(targetContributions()[0]).toMatchObject({
      action: "update",
      payload: { workspaceId: target.id, taskId: task.id, previousWorkspaceId: macId },
    });

    // An unchanged repeat succeeds without a second contribution.
    expect(attach(task.id)).toEqual({ sessionId: observed.sessionId, workspaceId: target.id, taskId: task.id });
    expect(targetContributions()).toHaveLength(1);

    const taskChanged = attach(secondTask.id);
    expect(taskChanged).toEqual({ sessionId: observed.sessionId, workspaceId: target.id, taskId: secondTask.id });
    expect(store.getAgentSession(observed.sessionId)?.taskId).toBe(secondTask.id);
    expect(store.getAgentSessionRuntime(observed.sessionId)?.taskId).toBe(secondTask.id);
    expect(targetContributions()).toHaveLength(2);
    expect(targetContributions()[1]?.payload).toMatchObject({ taskId: secondTask.id, previousTaskId: task.id });

    // Omitting taskId clears the previous task.
    expect(attach()).toEqual({ sessionId: observed.sessionId, workspaceId: target.id });
    expect(store.getAgentSession(observed.sessionId)?.taskId).toBeUndefined();
    expect(store.getAgentSessionRuntime(observed.sessionId)?.taskId).toBeUndefined();
    expect(store.getAgentSessionRuntime(observed.sessionId)?.workspaceId).toBe(target.id);
    expect(targetContributions()).toHaveLength(3);
  });

  it("keeps an attached session observed in its target workspace and task", () => {
    arrange();
    const macId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const first = observe(macId, { state: "running", title: "Before" });
    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    const task = service.createTask(humanCtx, { workspaceId: target.id, title: "Attach task" });
    service.attachDeviceSession(humanCtx, {
      sessionId: first.sessionId,
      workspaceId: target.id,
      taskId: task.id,
    });

    advance(60_000);
    const updated = observe(macId, { state: "running", title: "After", folderName: "RenamedBasename" });
    expect(updated).toMatchObject({
      sessionId: first.sessionId,
      workspaceId: target.id,
      title: "After",
      state: "running",
      folderName: "RenamedBasename",
    });
    expect(store.listAgentSessions(macId)).toEqual([]);
    expect(store.listAgentSessions(target.id)).toHaveLength(1);
    expect(store.getAgentSessionRuntime(first.sessionId)).toMatchObject({
      workspaceId: target.id,
      taskId: task.id,
      state: "running",
      sequence: 2,
    });

    advance(1_000);
    const idle = observe(macId, { state: "idle", title: "After" });
    expect(idle).toMatchObject({ sessionId: first.sessionId, workspaceId: target.id, state: "idle" });
    expect(store.getAgentSessionRuntime(first.sessionId)).toMatchObject({
      workspaceId: target.id,
      taskId: task.id,
      state: "idle",
      sequence: 3,
    });
    expect(store.getAgentSession(first.sessionId)).toMatchObject({
      workspaceId: target.id,
      taskId: task.id,
      observedTitle: "After",
      folderName: "RenamedBasename",
    });
  });

  it("rejects attach for agents, non-observed sessions and non-owners", () => {
    arrange();
    const macId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const observed = observe(macId);
    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    const agent = store.listAgents("team_1").find((candidate) => candidate.harness === "opencode")!;
    const agentCtx: ActorContext = { actor: { actorId: agent.id, actorType: "agent" } };
    expect(
      thrown(() => service.attachDeviceSession(agentCtx, { sessionId: observed.sessionId, workspaceId: target.id })),
    ).toBeInstanceOf(Unauthorized);
    expect(store.getAgentSession(observed.sessionId)?.workspaceId).toBe(macId);

    const regular = service.registerAgentSession(agentCtx, {
      agentId: agent.id,
      workspaceId: macId,
      harness: "opencode",
    });
    const notObserved = thrown(() =>
      service.attachDeviceSession(humanCtx, { sessionId: regular.id, workspaceId: target.id }),
    );
    expect(notObserved).toBeInstanceOf(ValidationError);
    expect((notObserved as ValidationError).details?.field).toBe("sessionId");

    expect(
      thrown(() => service.attachDeviceSession(humanCtx, { sessionId: "ses_missing", workspaceId: target.id })),
    ).toBeInstanceOf(SessionNotFound);

    store.createHuman({ id: "hum_2", teamId: "team_1", displayName: "Grace", createdAt: START });
    store.addParticipant({
      workspaceId: target.id,
      actor: { actorId: "hum_2", actorType: "human" },
      role: "member",
      joinedAt: START,
    });
    expect(
      thrown(() =>
        service.attachDeviceSession(
          { actor: { actorId: "hum_2", actorType: "human" } },
          { sessionId: observed.sessionId, workspaceId: target.id },
        ),
      ),
    ).toBeInstanceOf(Unauthorized);
    expect(store.getAgentSession(observed.sessionId)?.workspaceId).toBe(macId);
  });

  it("validates the attach target workspace, task and viewer role", () => {
    arrange();
    const macId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const observed = observe(macId);
    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    expect(
      thrown(() =>
        service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: "ws_missing" }),
      ),
    ).toBeInstanceOf(WorkspaceNotFound);

    const other = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Other" });
    const otherTask = service.createTask(humanCtx, { workspaceId: other.id, title: "Elsewhere" });
    for (const taskId of [otherTask.id, "task_missing"]) {
      const wrong = thrown(() =>
        service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: target.id, taskId }),
      );
      expect(wrong).toBeInstanceOf(ValidationError);
      expect((wrong as ValidationError).details?.field).toBe("taskId");
    }

    service.updateWorkspace(humanCtx, { workspaceId: target.id, status: "completed" });
    const inactive = thrown(() =>
      service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: target.id }),
    );
    expect(inactive).toBeInstanceOf(ValidationError);
    expect((inactive as ValidationError).details?.field).toBe("workspaceId");

    const viewing = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Viewing" });
    store.updateParticipantRole(viewing.id, HUMAN, "viewer");
    expect(
      thrown(() =>
        service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: viewing.id }),
      ),
    ).toBeInstanceOf(Unauthorized);
    expect(store.getAgentSession(observed.sessionId)?.workspaceId).toBe(macId);
  });

  it("rejects an attach on a remote profile before any write", () => {
    let mode = "local";
    arrange("local", undefined, undefined, true, () => ({ mode }));
    const macId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const observed = observe(macId);
    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    mode = "remote";
    const remote = thrown(() =>
      service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: target.id }),
    );
    expect(remote).toBeInstanceOf(ValidationError);
    expect(remote.message).toMatch(/remote/);
    expect(store.getAgentSession(observed.sessionId)?.workspaceId).toBe(macId);
  });

  it("refuses moving an actively shared session and re-shares it in the new workspace", () => {
    arrange();
    const macId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const observed = observe(macId, { state: "running" });
    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    const macTask = service.createTask(humanCtx, { workspaceId: macId, title: "Local task" });
    service.shareAgentSession(humanCtx, { workspaceId: macId, sessionId: observed.sessionId });

    // A task change in the same workspace is allowed while shared.
    expect(
      service.attachDeviceSession(humanCtx, {
        sessionId: observed.sessionId,
        workspaceId: macId,
        taskId: macTask.id,
      }),
    ).toEqual({ sessionId: observed.sessionId, workspaceId: macId, taskId: macTask.id });

    const refused = thrown(() =>
      service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: target.id }),
    );
    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused.message).toMatch(/Unshare/);
    expect(store.getAgentSession(observed.sessionId)?.workspaceId).toBe(macId);

    service.unshareAgentSession(humanCtx, { workspaceId: macId, sessionId: observed.sessionId });
    expect(
      service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: target.id }),
    ).toEqual({ sessionId: observed.sessionId, workspaceId: target.id });
    service.shareAgentSession(humanCtx, { workspaceId: target.id, sessionId: observed.sessionId });
    expect(store.getAgentSessionShare(observed.sessionId)).toMatchObject({
      sessionId: observed.sessionId,
      workspaceId: target.id,
    });
    expect(store.getAgentSessionShare(observed.sessionId)?.revokedAt).toBeUndefined();
    expect(store.listActiveAgentSessionShareIds(target.id)).toEqual([observed.sessionId]);
    expect(store.listActiveAgentSessionShareIds(macId)).toEqual([]);
  });

  it("lists observed sessions with observed true and hides keys and folder names", () => {
    arrange();
    const macId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const observed = observe(macId, { folderName: "HiddenFolder" });
    const agent = store.listAgents("team_1").find((candidate) => candidate.harness === "opencode")!;
    const agentCtx: ActorContext = { actor: { actorId: agent.id, actorType: "agent" } };
    const regular = service.registerAgentSession(agentCtx, {
      agentId: agent.id,
      workspaceId: macId,
      harness: "opencode",
    });
    const page = service.listAgentSessions(humanCtx, { workspaceId: macId });
    expect(page.sessions.find((session) => session.id === observed.sessionId)?.observed).toBe(true);
    expect(page.sessions.find((session) => session.id === regular.id)?.observed).toBe(false);
    expect(JSON.stringify(page)).not.toMatch(/HiddenFolder|opencode:ses_1|externalKey|folderName/);

    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    service.attachDeviceSession(humanCtx, { sessionId: observed.sessionId, workspaceId: target.id });
    const moved = service.listAgentSessions(humanCtx, { workspaceId: target.id });
    expect(moved.sessions.find((session) => session.id === observed.sessionId)?.observed).toBe(true);
    expect(JSON.stringify(moved)).not.toMatch(/HiddenFolder|opencode:ses_1|externalKey|folderName/);
  });

  it("stores idle until the lease expires and then derives unknown", () => {
    arrange();
    const workspace = service.ensureDeviceWorkspace(humanCtx, {});
    const observed = observe(workspace.workspaceId, { state: "idle", externalKey: "opencode:idle" });
    const report = store.getAgentSessionRuntime(observed.sessionId);
    expect(report?.state).toBe("idle");
    expect(report?.taskId).toBeUndefined();
    expect(deriveSessionRuntimeState({ report, now })).toBe("idle");
    expect(service.listAgentSessions(humanCtx, { workspaceId: workspace.workspaceId }).sessions[0]?.state).toBe("idle");
    advance(SESSION_LEASE_MS);
    expect(deriveSessionRuntimeState({ report, now })).toBe("unknown");
    expect(service.listAgentSessions(humanCtx, { workspaceId: workspace.workspaceId }).sessions[0]?.state).toBe("unknown");
    const again = observe(workspace.workspaceId, { state: "idle", externalKey: "opencode:idle" });
    expect(again.sessionId).toBe(observed.sessionId);
    expect(again.state).toBe("idle");
    expect(deriveSessionRuntimeState({ report: store.getAgentSessionRuntime(again.sessionId), now })).toBe("idle");
    expect(store.listAgentSessions(workspace.workspaceId)).toHaveLength(1);
  });

  it("lets a real task title win over the observed title", () => {
    const page = projectAgentSessionPage({
      workspaceId: "ws_1",
      now: START,
      sessions: [
        {
          id: "ses_1",
          agentId: "agt_1",
          humanId: "hum_1",
          workspaceId: "ws_1",
          taskId: "task_1",
          harness: "opencode",
          startedAt: START,
          observedTitle: "Observed title",
        },
      ],
      tasks: new Map([["task_1", { title: "Real task", status: "open" }]]),
      agents: new Map([["agt_1", { name: "OpenCode" }]]),
      humans: new Map([["hum_1", { displayName: "Ada" }]]),
      reports: new Map(),
      contributions: new Map(),
    });
    expect(page.sessions[0]?.taskTitle).toBe("Real task");
    expect(page.sessions[0]?.taskStatus).toBe("open");
  });

  it("accepts grok and the claude alias without a second agent", () => {
    arrange();
    const workspace = service.ensureDeviceWorkspace(humanCtx, {});
    const grok = observe(workspace.workspaceId, { harness: "grok", externalKey: "grok:ses_1", title: "Grok notes" });
    expect(grok.harness).toBe("grok");
    expect(store.listAgents("team_1").filter((agent) => agent.harness === "grok")).toHaveLength(1);

    const aliased = observe(workspace.workspaceId, { harness: "claude", externalKey: "claude:ses_1", title: "Claude notes" });
    expect(aliased.harness).toBe("claude-code");
    const again = observe(workspace.workspaceId, { harness: "claude-code", externalKey: "claude:ses_1", title: "Claude notes" });
    expect(again.sessionId).toBe(aliased.sessionId);
    expect(store.listAgents("team_1").filter((agent) => agent.humanId === HUMAN.actorId && (agent.harness === "claude" || agent.harness === "claude-code"))).toHaveLength(1);
    expect(store.getAgent(store.listAgents("team_1").find((agent) => agent.harness === "claude-code")!.id)?.harness).toBe("claude-code");
  });

  it("publishes the observed title and leaves the basename and external key behind", () => {
    const root = mkdtempSync(join(tmpdir(), "device-mirror-"));
    roots.push(root);
    const databasePath = join(root, "campfire.db");
    arrange("local", openSqliteStore(databasePath));
    const workspace = service.ensureDeviceWorkspace(humanCtx, {});
    observe(workspace.workspaceId, {
      harness: "opencode",
      externalKey: "opencode:ses_device_marker",
      title: "Parser notes",
      folderName: "OnlyBasename",
      state: "idle",
    });
    const snapshot = readWorkspaceSnapshot({
      databasePath,
      workspaceId: workspace.workspaceId,
      ownerHumanId: HUMAN.actorId,
      packageVersion: "1.35.0",
      exportedAt: now,
    });
    const raw = JSON.stringify(snapshot);
    expect(snapshot.source.schemaVersion).toBe(11);
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.sessions[0]?.observedTitle).toBe("Parser notes");
    expect(snapshot.tasks).toEqual([]);
    expect(snapshot.goals).toEqual([]);
    expect(snapshot.findings).toEqual([]);
    expect(raw).toContain("Parser notes");
    expect(raw).not.toContain("OnlyBasename");
    expect(raw).not.toContain("opencode:ses_device_marker");
    expect(raw).not.toContain("externalKey");
    expect(raw).not.toContain("external_key");
    expect(raw).not.toContain("folderName");
    expect(raw).not.toContain("folder_name");
    expect(raw).not.toContain(databasePath);
    expect(raw).not.toMatch(/\/Users|\/tmp|\\\\/);
    expect(parsePublicationSnapshot(snapshot).sessions[0]?.observedTitle).toBe("Parser notes");
  });

  it("dispatches string params locally and keeps the methods off the hosted catalogs", () => {
    arrange();
    const ensured = dispatchCampfireMethod(service, humanCtx, "ensure_device_workspace", {});
    expect(ensured).toMatchObject({ name: "This Mac" });
    const workspaceId = (ensured as { workspaceId: string }).workspaceId;
    const observed = dispatchCampfireMethod(service, humanCtx, "observe_device_session", {
      workspaceId,
      harness: "codex",
      externalKey: "codex:ses_1",
      title: "Dispatch notes",
      state: "exited",
      folderName: "Notes",
    });
    expect(observed).toMatchObject({
      workspaceId,
      harness: "codex",
      externalKey: "codex:ses_1",
      title: "Dispatch notes",
      state: "exited",
      folderName: "Notes",
    });
    const report = store.getAgentSessionRuntime((observed as { sessionId: string }).sessionId);
    expect(report?.expiresAt).toBeUndefined();
    expect(deriveSessionRuntimeState({ report, now: new Date(Date.parse(now) + SESSION_LEASE_MS).toISOString() })).toBe("exited");
    const target = service.createWorkspace(humanCtx, { teamId: "team_1", name: "Target" });
    const task = service.createTask(humanCtx, { workspaceId: target.id, title: "Dispatch task" });
    const sessionId = (observed as { sessionId: string }).sessionId;
    const attached = dispatchCampfireMethod(service, humanCtx, "attach_device_session", {
      sessionId,
      workspaceId: target.id,
      taskId: task.id,
    });
    expect(attached).toEqual({ sessionId, workspaceId: target.id, taskId: task.id });
    expect(store.getAgentSession(sessionId)).toMatchObject({ workspaceId: target.id, taskId: task.id });
    expect(thrown(() => dispatchCampfireMethod(service, humanCtx, "register_agent_session", {
      agentId: store.listAgents("team_1")[0]!.id,
      workspaceId,
      harness: "codex",
    }))).toBeInstanceOf(Unauthorized);

    expect(CAMPFIRE_HTTP_METHODS).not.toContain("ensure_device_workspace");
    expect(CAMPFIRE_HTTP_METHODS).not.toContain("observe_device_session");
    expect(CAMPFIRE_HTTP_METHODS).not.toContain("attach_device_session");
    for (const relative of ["src/worker/alpha-usage.ts", "src/worker/async-dispatch.ts", "src/worker/async-service.ts"]) {
      const source = readFileSync(new URL(`../../${relative}`, import.meta.url), "utf8");
      expect(source).not.toContain("ensure_device_workspace");
      expect(source).not.toContain("observe_device_session");
      expect(source).not.toContain("attach_device_session");
    }
  });

  it("rejects a remote viewer profile before options.call", async () => {
    let called = false;
    const remote = await startCampfireViewer({
      port: 0,
      deviceProfileMode: "remote",
      call: () => {
        called = true;
        return Promise.reject(new Error("proxied"));
      },
    });
    try {
      for (const method of ["ensure_device_workspace", "observe_device_session", "attach_device_session"]) {
        const response = await fetch(`${remote.url}/api/call`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method, params: {} }),
        });
        const body = await response.json() as { ok: boolean; message?: string };
        expect(response.status).toBe(400);
        expect(body.ok).toBe(false);
        expect(body.message).toMatch(/remote/);
        expect(called).toBe(false);
      }
    } finally {
      await remote.close();
    }

    const localMethods: string[] = [];
    const local = await startCampfireViewer({
      port: 0,
      deviceProfileMode: "local",
      call: (method) => {
        localMethods.push(method);
        return Promise.resolve({ method, workspaceId: "ws_local", name: "This Mac" });
      },
    });
    try {
      for (const method of ["ensure_device_workspace", "observe_device_session", "attach_device_session"]) {
        const response = await fetch(`${local.url}/api/call`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method, params: { workspaceId: "ws_local" } }),
        });
        const body = await response.json() as { ok: boolean; result?: { name?: string } };
        expect(response.status).toBe(200);
        expect(body.ok).toBe(true);
        expect(body.result?.name).toBe("This Mac");
      }
      expect(localMethods).toEqual(["ensure_device_workspace", "observe_device_session", "attach_device_session"]);
    } finally {
      await local.close();
    }
  });

  it("writes a state change at once, skips only same-state repeats, and reopens a resumed session", () => {
    arrange();
    const workspace = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const first = observe(workspace, { state: "running" });
    const sequence = () => store.getAgentSessionRuntime(first.sessionId)?.sequence;

    advance(1_000);
    expect(observe(workspace, { state: "idle" }).state).toBe("idle");
    expect(sequence()).toBe(2);
    advance(1_000);
    expect(observe(workspace, { state: "exited" }).state).toBe("exited");
    expect(sequence()).toBe(3);
    expect(store.getAgentSessionRuntime(first.sessionId)?.expiresAt).toBeUndefined();

    advance(SESSION_LEASE_MS);
    expect(observe(workspace, { state: "exited" }).state).toBe("exited");
    expect(sequence()).toBe(3);

    advance(1_000);
    expect(observe(workspace, { state: "running" }).state).toBe("running");
    expect(sequence()).toBe(4);
    expect(store.listAgentSessions(workspace)).toHaveLength(1);
  });

  it("does not revive a session a participant ended", () => {
    arrange();
    const workspace = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const first = observe(workspace, { state: "running" });
    service.endAgentSession(humanCtx, first.sessionId);
    advance(30_000);
    const again = observe(workspace, { state: "running", title: "Later title" });
    expect(again).toMatchObject({ sessionId: first.sessionId, state: "exited", title: "Parser notes" });
    expect(store.getAgentSessionRuntime(first.sessionId)?.sequence).toBe(1);
  });

  it("opens only an owned This Mac and replaces it only after it is archived", () => {
    arrange();
    store.createHuman({ id: "hum_2", teamId: "team_1", displayName: "Grace", createdAt: START });
    const other: ActorContext = { actor: { actorId: "hum_2", actorType: "human" } };
    const theirs = service.ensureDeviceWorkspace(other, {});
    const mine = service.ensureDeviceWorkspace(humanCtx, {});
    expect(mine.workspaceId).not.toBe(theirs.workspaceId);
    expect(thrown(() => observe(theirs.workspaceId))).toBeInstanceOf(Unauthorized);

    advance(1_000);
    service.updateWorkspace(humanCtx, { workspaceId: mine.workspaceId, status: "completed" });
    expect(thrown(() => service.ensureDeviceWorkspace(humanCtx, {})).message).toMatch(/completed/);
    service.updateWorkspace(humanCtx, { workspaceId: mine.workspaceId, status: "archived" });
    const replacement = service.ensureDeviceWorkspace(humanCtx, {});
    expect(replacement.workspaceId).not.toBe(mine.workspaceId);
    expect(service.ensureDeviceWorkspace(humanCtx, {})).toEqual(replacement);
  });

  it("leaves no agent, invite, session or credential behind when a write fails", () => {
    const remembered: string[] = [];
    const failing = openInMemoryStore();
    arrange("local", failing, (agent) => remembered.push(agent.harness));
    const workspace = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    observe(workspace);
    expect(remembered).toEqual(["opencode"]);

    const counts = () => ({
      agents: store.listAgents("team_1").length,
      sessions: store.listAgentSessions(workspace).length,
      participants: store.listParticipants(workspace).length,
      activity: service.getActivity(humanCtx, { workspaceId: workspace }).total,
    });
    const before = counts();

    expect(thrown(() => observe(workspace, { harness: "grok" })).message).toMatch(/harness/);
    expect(counts()).toEqual(before);

    failing.upsertAgentSessionRuntime = () => {
      throw new Error("disk full");
    };
    expect(thrown(() => observe(workspace, { harness: "grok", externalKey: "grok:ses_1" })).message).toBe("disk full");
    expect(counts()).toEqual(before);
    expect(remembered).toEqual(["opencode"]);

    for (const patch of [{ title: " " }, { state: "failed" }, { harness: "pi" }, { harness: "constructor" }]) {
      expect(thrown(() => observe(workspace, { externalKey: "claude:ses_9", ...patch }))).toBeInstanceOf(ValidationError);
    }
    expect(counts()).toEqual(before);
  });

  it("saves the enrolled credential so a later connect reuses the same agent", async () => {
    const root = mkdtempSync(join(tmpdir(), "device-connect-"));
    roots.push(root);
    const databasePath = join(root, "campfire.db");
    seedShrLocalWorkspace(databasePath);
    writeShrLocalProfile(process.env, databasePath);
    const previousDatabase = process.env.CAMPFIRE_DB;
    process.env.CAMPFIRE_DB = databasePath;
    try {
      store = openSqliteStore(databasePath);
      service = createCampfireService({ store });
      const owner: ActorContext = { actor: { actorId: SHR.humanId, actorType: "human" } };
      const workspaceId = service.ensureDeviceWorkspace(owner, {}).workspaceId;
      const results = ["claude-code", "grok", "opencode", "codex"].map((harness) =>
        service.observeDeviceSession(owner, {
          workspaceId, harness, externalKey: `${harness}:ses_1`, title: "Notes", state: "running",
        }));
      expect(JSON.stringify(results)).not.toMatch(/cft_/);

      const agents = store.listAgents(SHR.teamId);
      expect(agents.map((agent) => agent.harness).sort()).toEqual(["claude-code", "codex", "grok", "opencode"]);
      for (const harness of ["claude-code", "grok", "opencode"]) {
        const saved = loadCredentials()?.agents?.[harness];
        expect(saved).toBeDefined();
        expect(service.resolveToken(saved!).actorId).toBe(agents.find((agent) => agent.harness === harness)?.id);
      }
      // The agent that already existed keeps the credential it had.
      expect(loadCredentials()?.agents?.codex).toBeUndefined();
      expect(loadCredentials()?.agentToken).toBe(SHR.agentToken);

      const ensured = ensureHarnessAgents(store, service, { id: SHR.humanId, teamId: SHR.teamId }, ["opencode"], {
        opencode: loadCredentials()?.agents?.opencode,
      });
      expect(ensured[0]).toMatchObject({ created: false });
      expect(ensured[0]?.token).toBeDefined();

      const configPath = join(root, "claude.json");
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        expect(await runCliEntry(["connect", "--harness", "claude-code", "--config", configPath, "--mcp-command", "/usr/local/bin/campfire"])).toBe(0);
      } finally {
        log.mockRestore();
      }
      expect(readFileSync(configPath, "utf8")).toContain(loadCredentials()!.agents!["claude-code"]!);
      expect(store.listAgents(SHR.teamId)).toHaveLength(4);
    } finally {
      if (previousDatabase === undefined) delete process.env.CAMPFIRE_DB;
      else process.env.CAMPFIRE_DB = previousDatabase;
    }
  });

  it("writes no credential into a profile that belongs to another human", () => {
    const root = mkdtempSync(join(tmpdir(), "device-other-"));
    roots.push(root);
    writeShrLocalProfile(process.env, join(root, "campfire.db"));
    const credentials = join(process.env.CAMPFIRE_CONFIG_DIR!, "credentials.json");
    const before = readFileSync(credentials, "utf8");
    arrange();
    observe(service.ensureDeviceWorkspace(humanCtx, {}).workspaceId, { harness: "grok", externalKey: "grok:ses_1" });
    expect(readFileSync(credentials, "utf8")).toBe(before);
  });

  it("keeps paths out of the snapshot and keys out of workspace reads", () => {
    const root = mkdtempSync(join(tmpdir(), "device-paths-"));
    roots.push(root);
    const databasePath = join(root, "campfire.db");
    arrange("local", openSqliteStore(databasePath));
    const workspaceId = service.ensureDeviceWorkspace(humanCtx, {}).workspaceId;
    const unsafe = [
      "Fix /Users/" + "ada/secret-project/app",
      "cwd=/opt/secret-project",
      "~/secret-project notes",
      "C:\\secret-project\\app",
      "see file:///Users/" + "ada/secret-project",
      "Deploy with " + "ghp_" + "abcdefghijklmnopqrstuvwxyz012345",
    ];
    unsafe.forEach((title, index) => observe(workspaceId, {
      harness: "codex", externalKey: `codex:/Users/${"ada"}/secret-project/${index}.jsonl`, title, folderName: "OnlyBasename",
    }));
    observe(workspaceId, { harness: "codex", externalKey: "codex:safe", title: "Safe title" });

    const snapshot = readWorkspaceSnapshot({
      databasePath, workspaceId, ownerHumanId: HUMAN.actorId, packageVersion: "1.35.0", exportedAt: now,
    });
    expect(snapshot.sessions).toHaveLength(unsafe.length + 1);
    expect(snapshot.sessions.flatMap((session) => session.observedTitle ?? [])).toEqual(["Safe title"]);
    expect(JSON.stringify(snapshot)).not.toMatch(/secret-project|ghp_|OnlyBasename/);

    const reads = JSON.stringify([
      service.listAgentSessions(humanCtx, { workspaceId }),
      service.getWorkspace(humanCtx, workspaceId),
      service.getWorkspaceContext(humanCtx, workspaceId),
      service.getActivity(humanCtx, { workspaceId }),
    ]);
    expect(reads).not.toMatch(/OnlyBasename|externalKey|folderName|\.jsonl/);
  });

  it("upgrades an existing database in place without moving the published schema version", () => {
    const root = mkdtempSync(join(tmpdir(), "device-upgrade-"));
    roots.push(root);
    const databasePath = join(root, "campfire.db");
    seedShrLocalWorkspace(databasePath);
    const old = new Database(databasePath);
    old.exec(`
      DROP INDEX idx_agent_sessions_external_key;
      ALTER TABLE agent_sessions DROP COLUMN external_key;
      ALTER TABLE agent_sessions DROP COLUMN observed_title;
      ALTER TABLE agent_sessions DROP COLUMN folder_name;
      DROP TABLE agent_session_runtime_reports;
      ${SESSION_RUNTIME_TABLE_SQL};
      INSERT INTO tasks (id, workspace_id, title, status, created_by_actor_id, created_by_actor_type, created_at, updated_at)
        VALUES ('task_old', '${SHR.workspaceId}', 'Old task', 'open', '${SHR.humanId}', 'human', '${START}', '${START}');
      INSERT INTO agent_session_runtime_reports
        VALUES ('${SHR.sessionId}', '${SHR.workspaceId}', 'task_old', 'failed', 'local_supervisor', 7, '${START}', NULL, 2, 'exited_nonzero');
    `);
    const rows = old.prepare("SELECT * FROM agent_session_runtime_reports").all();
    const versions = old.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
    old.close();

    for (let open = 0; open < 2; open += 1) openSqliteStore(databasePath).close();

    const upgraded = new Database(databasePath);
    try {
      expect(upgraded.prepare("SELECT * FROM agent_session_runtime_reports").all()).toEqual(rows);
      expect(upgraded.prepare("SELECT version FROM schema_migrations ORDER BY version").all()).toEqual(versions);
      expect(schemaVersion(upgraded)).toBe(11);
      expect(upgraded.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      const columns = upgraded.prepare("PRAGMA table_info(agent_session_runtime_reports)").all() as Array<{ name: string; notnull: number }>;
      expect(columns.find((column) => column.name === "task_id")?.notnull).toBe(0);
      const indexes = upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>;
      expect(indexes.map((index) => index.name)).toEqual(
        expect.arrayContaining(["idx_agent_sessions_external_key", "idx_session_runtime_workspace"]),
      );
    } finally {
      upgraded.close();
    }

    arrange("local", openSqliteStore(databasePath), undefined, false);
    const owner: ActorContext = { actor: { actorId: SHR.humanId, actorType: "human" } };
    const workspaceId = service.ensureDeviceWorkspace(owner, {}).workspaceId;
    const observed = service.observeDeviceSession(owner, {
      workspaceId, harness: "codex", externalKey: "codex:ses_new", title: "After upgrade", state: "idle",
    });
    expect(store.getAgentSessionRuntime(observed.sessionId)?.state).toBe("idle");
    expect(store.getAgentSession(SHR.sessionId)?.observedTitle).toBeUndefined();
  });

  it("adds only the title column to D1, on a fresh or an existing database", async () => {
    const adapter = sqliteD1();
    try {
      await migrateD1(adapter.binding);
      const columns = () => (adapter.database.prepare("PRAGMA table_info(agent_sessions)").all() as Array<{ name: string }>).map((column) => column.name);
      expect(columns()).toContain("observed_title");
      expect(columns()).not.toContain("external_key");
      expect(columns()).not.toContain("folder_name");
      const fresh = columns();
      adapter.database.exec("ALTER TABLE agent_sessions DROP COLUMN observed_title");
      await adapter.binding.exec(readFileSync(new URL("../../migrations/0019_agent_session_observed_title.sql", import.meta.url), "utf8"));
      expect(columns()).toEqual(fresh);
      const remote = createD1Store(adapter.binding);
      await expect(remote.findAgentSessionByExternalKey("codex:ses_1")).rejects.toThrow(/local only/);
      await expect(remote.updateAgentSessionObservation("ses_1", { observedTitle: "x" })).rejects.toThrow(/local only/);
    } finally {
      adapter.database.close();
    }
  });

  it("refuses browser, non-loopback and non-JSON device posts", async () => {
    const methods: string[] = [];
    const viewer = await startCampfireViewer({
      port: 0,
      deviceProfileMode: "local",
      call: (method) => {
        methods.push(method);
        return Promise.resolve({});
      },
    });
    const post = (headers: Record<string, string>, method = "ensure_device_workspace") =>
      new Promise<number>((resolve, reject) => {
        const body = JSON.stringify({ method, params: {} });
        const req = request(
          {
            host: "127.0.0.1", port: viewer.port, path: "/api/call", method: "POST",
            headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          },
        );
        req.on("error", reject);
        req.end(body);
      });
    const json = { "content-type": "application/json" };
    try {
      for (const method of ["ensure_device_workspace", "observe_device_session", "attach_device_session"]) {
        expect(await post({ ...json, origin: "https://evil.example" }, method)).toBe(403);
        expect(await post({ ...json, origin: "null" }, method)).toBe(403);
        expect(await post({ ...json, origin: viewer.url }, method)).toBe(403);
        expect(await post({ ...json, "sec-fetch-site": "cross-site" }, method)).toBe(403);
        expect(await post({ "content-type": "text/plain" }, method)).toBe(403);
        expect(await post({ "content-type": "application/x-www-form-urlencoded" }, method)).toBe(403);
        expect(await post({}, method)).toBe(403);
        expect(await post({ ...json, host: `evil.example:${viewer.port}` }, method)).toBe(403);
      }
      expect(await post(json, "create_workspace")).toBe(403);
      expect(methods).toEqual([]);
      expect(await post({ "content-type": "application/json; charset=utf-8" })).toBe(200);
      expect(methods).toEqual(["ensure_device_workspace"]);
    } finally {
      await viewer.close();
    }

    expect(() => assertDeviceWriteRequest({ headers: json }, "0.0.0.0")).toThrow(/loopback/);
    expect(() => assertDeviceWriteRequest({ headers: json }, "192.168.1.10")).toThrow(/loopback/);
    expect(() => assertDeviceWriteRequest({ headers: json }, "::1")).not.toThrow();
  });

  it("refuses the mirror unless the Viewer is told its backend is local", async () => {
    let called = false;
    const viewer = await startCampfireViewer({
      port: 0,
      call: () => {
        called = true;
        return Promise.resolve({});
      },
    });
    try {
      for (const method of ["ensure_device_workspace", "observe_device_session", "attach_device_session"]) {
        const response = await fetch(`${viewer.url}/api/call`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method, params: {} }),
        });
        expect(response.status).toBe(400);
        expect((await response.json() as { message: string }).message).toMatch(/remote profile/);
        expect(called).toBe(false);
      }
    } finally {
      await viewer.close();
    }
  });

  it("serves the mirror from the local workspace and stops when the database is frozen", async () => {
    const root = mkdtempSync(join(tmpdir(), "device-up-"));
    roots.push(root);
    const databasePath = join(root, "campfire.db");
    seedShrLocalWorkspace(databasePath);
    const runtime = createRuntimeFromPath(databasePath);
    const up = await startLocalWorkspace({
      runtime,
      human: { actor: { actorId: SHR.humanId, actorType: "human" } },
      httpPort: 0,
      viewerPort: 0,
    });
    const call = async (method: string, params: Record<string, unknown> = {}) => {
      const response = await fetch(`${up.viewerUrl}/api/call`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, params }),
      });
      return { status: response.status, body: await response.json() as any };
    };
    try {
      const ensured = await call("ensure_device_workspace");
      expect(ensured.body).toMatchObject({ ok: true, result: { name: "This Mac" } });
      const params = {
        workspaceId: ensured.body.result.workspaceId as string,
        harness: "codex", externalKey: "codex:up", title: "Up notes", state: "idle",
      };
      expect((await call("observe_device_session", params)).body).toMatchObject({ ok: true, result: { state: "idle" } });
      const listed = await call("list_agent_sessions", { workspaceId: params.workspaceId });
      expect(listed.body.result.sessions[0]).toMatchObject({ state: "idle", taskTitle: "Up notes" });
      // The HTTP API does not carry the mirror.
      const api = await fetch(`${up.apiUrl}/v1/call`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${SHR.humanToken}` },
        body: JSON.stringify({ method: "ensure_device_workspace", params: {} }),
      });
      expect(api.status).toBe(400);

      markPublicationCutover({
        workspaceId: SHR.workspaceId, publicationId: "pub_device", databasePath: runtime.config.databasePath, cutOverAt: START,
      });
      const frozen = await call("observe_device_session", params);
      expect(frozen.body.ok).toBe(false);
      expect(frozen.body.message).toMatch(/read-only backup/);
      expect((await call("list_messages", { workspaceId: params.workspaceId })).status).toBe(200);
    } finally {
      await up.close();
      runtime.close();
    }
  });
});
