import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import type { CampfireStore } from "../../src/store/store.js";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import type { CampfireService, WorkspaceMessageView } from "../../src/service/service.js";
import type { ActorContext } from "../../src/service/authorization.js";
import type { ActorRef, MessageReferenceKind, ParticipantRole, WorkspaceParticipant } from "../../src/domain/types.js";
import {
  Conflict,
  CrossWorkspaceReference,
  ParticipantRequired,
  Unauthorized,
  ValidationError,
} from "../../src/domain/errors.js";

const NOW = "2026-01-01T00:00:00.000Z";

const HUMAN1: ActorRef = { actorId: "hum_1", actorType: "human" };
const HUMAN2: ActorRef = { actorId: "hum_2", actorType: "human" };
const HUMAN3: ActorRef = { actorId: "hum_3", actorType: "human" };
const HUMAN4: ActorRef = { actorId: "hum_4", actorType: "human" };
const AGENT1: ActorRef = { actorId: "agt_1", actorType: "agent" };

const ctxHuman1: ActorContext = { actor: HUMAN1 };
const ctxHuman2: ActorContext = { actor: HUMAN2 };
const ctxHuman3: ActorContext = { actor: HUMAN3 };
const ctxHuman4: ActorContext = { actor: HUMAN4 };
const ctxAgent1: ActorContext = { actor: AGENT1 };

function createClock(startMs = Date.parse(NOW)) {
  let current = startMs;
  const values: string[] = [];
  const tick = (): string => {
    current += 1000;
    const iso = new Date(current).toISOString();
    values.push(iso);
    return iso;
  };
  return {
    tick,
    values,
    last: (): string => {
      const last = values[values.length - 1];
      if (last === undefined) {
        throw new Error("clock has not ticked yet");
      }
      return last;
    },
  };
}

let store: CampfireStore;
let service: CampfireService;
let clock: ReturnType<typeof createClock>;

beforeEach(() => {
  store = openInMemoryStore();
  clock = createClock();
  service = createCampfireService({ store, idSource: createCounterIdSource(), clock: clock.tick });

  store.createOrganization({ id: "org_1", name: "Boring Infra Co.", createdAt: NOW });
  store.createTeam({ id: "team_1", organizationId: "org_1", name: "Engineering", createdAt: NOW });
  store.createHuman({ id: "hum_1", teamId: "team_1", displayName: "Ada", createdAt: NOW });
  store.createHuman({ id: "hum_2", teamId: "team_1", displayName: "Grace", createdAt: NOW });
  store.createHuman({ id: "hum_3", teamId: "team_1", displayName: "View", createdAt: NOW });
  store.createHuman({ id: "hum_4", teamId: "team_1", displayName: "Out", createdAt: NOW });
  store.createAgent({
    id: "agt_1",
    teamId: "team_1",
    humanId: "hum_1",
    name: "Codex",
    harness: "codex",
    createdAt: NOW,
  });
});

afterEach(() => {
  service.close();
});

function inviteAndJoin(
  inviter: ActorContext,
  joiner: ActorContext,
  workspaceId: string,
  role: ParticipantRole,
): WorkspaceParticipant {
  service.inviteToWorkspace(inviter, { workspaceId, actor: joiner.actor, role });
  return service.joinWorkspace(joiner, { workspaceId });
}

/** A workspace with Ada (owner), Grace (member), View (viewer), Codex (agent participant). */
function createSharedWorkspace() {
  const workspace = service.createWorkspace(ctxHuman1, { teamId: "team_1", name: "Conversation" });
  inviteAndJoin(ctxHuman1, ctxHuman2, workspace.id, "member");
  inviteAndJoin(ctxHuman1, ctxHuman3, workspace.id, "viewer");
  service.inviteToWorkspace(ctxHuman1, { workspaceId: workspace.id, actor: AGENT1, role: "agent" });
  service.joinWorkspace(ctxAgent1, { workspaceId: workspace.id });
  return workspace;
}

function agentSessionContext(workspaceId: string): ActorContext {
  const session = service.registerAgentSession(ctxAgent1, { agentId: "agt_1", workspaceId, harness: "codex" });
  return { actor: AGENT1, agentSessionId: session.id };
}

describe("workspace conversation", () => {
  it("lets two members send and both read the messages in stable ascending order", () => {
    const workspace = createSharedWorkspace();
    const first = service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "req-1",
      text: "Morning — picking up the A3 hand-off.",
    });
    const second = service.sendMessage(ctxHuman2, {
      workspaceId: workspace.id,
      requestId: "req-2",
      text: "Acknowledged. I will take the control pane.",
    });

    const page = service.listMessagesPage(ctxHuman1, { workspaceId: workspace.id });
    expect(page.schemaVersion).toBe(1);
    expect(page.workspaceId).toBe(workspace.id);
    expect(page.items.map((message) => message.id)).toEqual([first.id, second.id]);
    expect(page.total).toBe(2);
    expect(page.returned).toBe(2);
    expect(page.olderExist).toBe(false);
    expect(page.truncated).toBe(false);
    expect(page.nextBefore).toBeUndefined();
    expect(page.items[0]).toMatchObject({
      id: first.id,
      text: "Morning — picking up the A3 hand-off.",
      author: { actorId: "hum_1", actorType: "human", name: "Ada" },
      createdAt: first.createdAt,
    });
    expect(page.items[1]).toMatchObject({
      author: { actorId: "hum_2", actorType: "human", name: "Grace" },
    });

    // Every member reads the same decorated page; the author view carries the
    // stored display name and the provenance is preserved.
    const pageAsGrace = service.listMessagesPage(ctxHuman2, { workspaceId: workspace.id });
    expect(pageAsGrace.items).toEqual(page.items);
    expect(page.items[0]?.createdBy).toEqual(HUMAN1);
  });

  it("keeps messages inside their workspace", () => {
    const shared = createSharedWorkspace();
    const other = service.createWorkspace(ctxHuman2, { teamId: "team_1", name: "Other" });
    const message = service.sendMessage(ctxHuman1, {
      workspaceId: shared.id,
      requestId: "req-iso",
      text: "For the shared workspace only.",
    });

    const otherPage = service.listMessagesPage(ctxHuman2, { workspaceId: other.id });
    expect(otherPage.items).toEqual([]);
    expect(otherPage.total).toBe(0);
    expect(otherPage.olderExist).toBe(false);
    expect(service.listMessagesPage(ctxHuman1, { workspaceId: shared.id }).items.map((m) => m.id)).toEqual([
      message.id,
    ]);
  });

  it("replays the same requestId with the same text unchanged", () => {
    const workspace = createSharedWorkspace();
    const first = service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "idem-1",
      text: "Same text.",
    });
    const replayed = service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "idem-1",
      text: "Same text.",
    });

    expect(replayed).toEqual(first);
    expect(store.countWorkspaceMessages(workspace.id)).toBe(1);
    // Replays return the stored message untouched, including its original stamp.
    expect(replayed.createdAt).toBe(first.createdAt);
    expect(store.listWorkspaceMessageReferences(first.id)).toEqual([]);
  });

  it("conflicts when the same requestId carries different text", () => {
    const workspace = createSharedWorkspace();
    service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "idem-2",
      text: "Original text.",
    });
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "idem-2",
        text: "Different text.",
      }),
    ).toThrow(Conflict);
    expect(store.countWorkspaceMessages(workspace.id)).toBe(1);
  });

  it("denies sends and reads to non-members and unknown workspaces", () => {
    const workspace = createSharedWorkspace();

    expect(() =>
      service.sendMessage(ctxHuman4, { workspaceId: workspace.id, requestId: "r", text: "hi" }),
    ).toThrow(ParticipantRequired);
    expect(() => service.listMessagesPage(ctxHuman4, { workspaceId: workspace.id })).toThrow(
      ParticipantRequired,
    );
    expect(() =>
      service.sendMessage(ctxHuman1, { workspaceId: "ws_missing", requestId: "r", text: "hi" }),
    ).toThrow();
    expect(() => service.listMessagesPage(ctxHuman1, { workspaceId: "ws_missing" })).toThrow();
    expect(store.countWorkspaceMessages(workspace.id)).toBe(0);
  });

  it("denies viewer-role sends but allows viewer reads", () => {
    const workspace = createSharedWorkspace();
    service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "req-view",
      text: "Readable by viewers.",
    });

    expect(() =>
      service.sendMessage(ctxHuman3, { workspaceId: workspace.id, requestId: "r", text: "hi" }),
    ).toThrow(Unauthorized);
    const page = service.listMessagesPage(ctxHuman3, { workspaceId: workspace.id });
    expect(page.items.map((message) => message.text)).toEqual(["Readable by viewers."]);
  });

  it("pages the newest messages ascending and continues with strictly older rows", () => {
    const workspace = createSharedWorkspace();
    const ids: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const view = service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: `req-p${index}`,
        text: `Message ${index}`,
      });
      ids.push(view.id);
    }

    const firstPage = service.listMessagesPage(ctxHuman1, { workspaceId: workspace.id, limit: 3 });
    expect(firstPage.items.map((message) => message.id)).toEqual(ids.slice(4));
    expect(firstPage.total).toBe(7);
    expect(firstPage.returned).toBe(3);
    expect(firstPage.olderExist).toBe(true);
    expect(firstPage.truncated).toBe(true);
    expect(firstPage.nextBefore).toBe(ids[4]);

    const secondPage = service.listMessagesPage(ctxHuman1, {
      workspaceId: workspace.id,
      limit: 3,
      before: firstPage.nextBefore,
    });
    expect(secondPage.items.map((message) => message.id)).toEqual(ids.slice(1, 4));
    expect(secondPage.olderExist).toBe(true);
    expect(secondPage.nextBefore).toBe(ids[1]);

    const lastPage = service.listMessagesPage(ctxHuman1, {
      workspaceId: workspace.id,
      limit: 3,
      before: secondPage.nextBefore,
    });
    expect(lastPage.items.map((message) => message.id)).toEqual(ids.slice(0, 1));
    expect(lastPage.olderExist).toBe(false);
    expect(lastPage.nextBefore).toBeUndefined();

    // An anchor outside this workspace is a validation error, not a leak.
    const other = service.createWorkspace(ctxHuman2, { teamId: "team_1", name: "Other" });
    const otherMessage = service.sendMessage(ctxHuman2, {
      workspaceId: other.id,
      requestId: "req-other",
      text: "Other workspace.",
    });
    expect(() =>
      service.listMessagesPage(ctxHuman1, { workspaceId: workspace.id, before: otherMessage.id }),
    ).toThrow(ValidationError);
  });

  it("records references only for closed kinds that exist in the same workspace", () => {
    const workspace = createSharedWorkspace();
    const task = service.createTask(ctxHuman1, { workspaceId: workspace.id, title: "Control pane" });
    const finding = service.addFinding(ctxHuman1, { workspaceId: workspace.id, summary: "Lease reuse" });
    const artifact = service.addArtifact(ctxHuman1, {
      workspaceId: workspace.id,
      type: "log",
      title: "Session log",
      uriOrPath: "logs/session.log",
    });

    const message = service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "req-refs",
      text: "See the linked work.",
      references: [
        { kind: "task", id: task.id },
        { kind: "finding", id: finding.id },
        { kind: "artifact", id: artifact.id, title: "The log" },
      ],
    });
    expect(message.references).toEqual([
      { kind: "task", id: task.id, title: "Control pane" },
      { kind: "finding", id: finding.id, title: "Lease reuse" },
      { kind: "artifact", id: artifact.id, title: "The log" },
    ]);
    const page = service.listMessagesPage(ctxHuman2, { workspaceId: workspace.id });
    expect(page.items[0]?.references).toEqual(message.references);

    // A reference to another workspace's record is rejected.
    const other = service.createWorkspace(ctxHuman2, { teamId: "team_1", name: "Other" });
    const otherTask = service.createTask(ctxHuman2, { workspaceId: other.id, title: "Not here" });
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "req-cross",
        text: "Cross.",
        references: [{ kind: "task", id: otherTask.id }],
      }),
    ).toThrow(CrossWorkspaceReference);

    // Unknown records are rejected per kind.
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "req-missing",
        text: "Missing.",
        references: [{ kind: "task", id: "task_missing" }],
      }),
    ).toThrow();
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "req-missing-session",
        text: "Missing session.",
        references: [{ kind: "agent_session", id: "ses_missing" }],
      }),
    ).toThrow();

    // Kinds outside the closed vocabulary, oversized lists, and duplicates are rejected.
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "req-kind",
        text: "Bad kind.",
        references: [{ kind: "workspace" as MessageReferenceKind, id: workspace.id }],
      }),
    ).toThrow(ValidationError);
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "req-many",
        text: "Too many.",
        references: [
          { kind: "task", id: task.id },
          { kind: "finding", id: finding.id },
          { kind: "artifact", id: artifact.id },
          { kind: "task", id: task.id, title: "again" },
          { kind: "finding", id: finding.id, title: "again" },
        ],
      }),
    ).toThrow(ValidationError);
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "req-dup",
        text: "Duplicate.",
        references: [
          { kind: "task", id: task.id },
          { kind: "task", id: task.id },
        ],
      }),
    ).toThrow(ValidationError);
    expect(store.countWorkspaceMessages(workspace.id)).toBe(1);
  });

  it("records provenance: author, agent session, and creation time", () => {
    const workspace = createSharedWorkspace();
    const sessionCtx = agentSessionContext(workspace.id);
    const message = service.sendMessage(sessionCtx, {
      workspaceId: workspace.id,
      requestId: "req-agent",
      text: "The agent's status note.",
    });

    expect(message.author).toEqual({ actorId: "agt_1", actorType: "agent", name: "Codex" });
    expect(message.createdBy).toEqual(AGENT1);
    expect(message.agentSessionId).toBe(sessionCtx.agentSessionId);
    expect(message.createdAt).toBe(clock.last());

    const stored = store.getWorkspaceMessage(message.id);
    expect(stored).toMatchObject({
      id: message.id,
      workspaceId: workspace.id,
      text: "The agent's status note.",
      requestId: "req-agent",
      createdBy: AGENT1,
      agentSessionId: sessionCtx.agentSessionId,
      createdAt: message.createdAt,
    });
  });

  it("bounds and cleans message text", () => {
    const workspace = createSharedWorkspace();

    expect(() =>
      service.sendMessage(ctxHuman1, { workspaceId: workspace.id, requestId: "r1", text: "   " }),
    ).toThrow(ValidationError);
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "r2",
        text: "x".repeat(4_001),
      }),
    ).toThrow(ValidationError);
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "r3",
        text: "bell \u0007 in the middle",
      }),
    ).toThrow(ValidationError);
    expect(() =>
      service.sendMessage(ctxHuman1, {
        workspaceId: workspace.id,
        requestId: "r4",
        text: "",
      }),
    ).toThrow(ValidationError);

    const ok = service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "r5",
      text: "line one\nline two\ttabbed",
    });
    expect(ok.text).toBe("line one\nline two\ttabbed");
    expect(store.countWorkspaceMessages(workspace.id)).toBe(1);
  });

  it("does not write contributions, domain events, or webhook deliveries for messages", () => {
    const workspace = createSharedWorkspace();
    const contributionsBefore = store.listContributions(workspace.id).length;
    service.sendMessage(ctxHuman1, {
      workspaceId: workspace.id,
      requestId: "req-quiet",
      text: "Conversation is not a work mutation.",
    });
    service.listMessagesPage(ctxHuman2, { workspaceId: workspace.id });

    expect(store.listContributions(workspace.id)).toHaveLength(contributionsBefore);
    expect(store.listDomainEventsForWorkspace(workspace.id)).toEqual([]);
    expect(store.countWebhookDeliveries()).toEqual({ pending: 0, delivering: 0, delivered: 0, exhausted: 0 });
  });
});
