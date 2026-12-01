/**
 * Workspace conversation on D1: migrateD1 creates the conversation tables and
 * the async store/service insert, page, replay, and conflict exactly like the
 * SQLite path. Evidence class: D1 emulation, local (better-sqlite3 behind the
 * D1 interface), NOT deployed D1.
 */
import { afterEach, describe, expect, it } from "vitest";
import { sqliteD1 } from "../helpers/sqlite-d1.js";
import { createD1Store, migrateD1, type AsyncCampfireStore } from "../../src/worker/d1-store.js";
import { createAsyncCampfireService, type AsyncCampfireService } from "../../src/worker/async-service.js";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { Conflict, CrossWorkspaceReference } from "../../src/domain/errors.js";
import type { ActorContext } from "../../src/service/authorization.js";
import type { ActorRef } from "../../src/domain/types.js";

const NOW = "2026-01-01T00:00:00.000Z";

const HUMAN1: ActorRef = { actorId: "hum_1", actorType: "human" };
const HUMAN2: ActorRef = { actorId: "hum_2", actorType: "human" };

const ctxHuman1: ActorContext = { actor: HUMAN1 };
const ctxHuman2: ActorContext = { actor: HUMAN2 };

const adapters: Array<ReturnType<typeof sqliteD1>> = [];

afterEach(() => {
  for (const adapter of adapters.splice(0)) adapter.database.close();
});

async function openD1(): Promise<{ store: AsyncCampfireStore; service: AsyncCampfireService }> {
  const adapter = sqliteD1();
  adapters.push(adapter);
  await migrateD1(adapter.binding);
  const store = createD1Store(adapter.binding);
  const service = createAsyncCampfireService({
    store,
    idSource: createCounterIdSource(),
    clock: () => NOW,
  });
  return { store, service };
}

async function seedWorkspaces(service: AsyncCampfireService, store: AsyncCampfireStore): Promise<string> {
  store.createOrganization({ id: "org_1", name: "Boring Infra Co.", createdAt: NOW });
  store.createTeam({ id: "team_1", organizationId: "org_1", name: "Engineering", createdAt: NOW });
  store.createHuman({ id: "hum_1", teamId: "team_1", displayName: "Ada", createdAt: NOW });
  store.createHuman({ id: "hum_2", teamId: "team_1", displayName: "Grace", createdAt: NOW });
  const workspace = await service.createWorkspace(ctxHuman1, { teamId: "team_1", name: "Conversation D1" });
  const invite = await service.inviteToWorkspace(ctxHuman1, {
    workspaceId: workspace.id,
    actor: HUMAN2,
    role: "member",
  });
  expect(invite.role).toBe("member");
  await service.joinWorkspace(ctxHuman2, { workspaceId: workspace.id });
  return workspace.id;
}

describe("workspace conversation on D1", () => {
  it("migrates, inserts, pages, and resolves messages exactly like the SQLite store", async () => {
    const { store, service } = await openD1();
    const workspaceId = await seedWorkspaces(service, store);

    // Store-level insert + read, matching the pinned methods.
    await store.createWorkspaceMessage({
      id: "msg_1",
      workspaceId,
      text: "From the store.",
      requestId: "req-store",
      createdBy: HUMAN1,
      createdAt: NOW,
    });
    await store.insertWorkspaceMessageReference({
      id: "msg_1_ref1",
      messageId: "msg_1",
      kind: "task",
      refId: "task_1",
      title: "Linked work",
      createdAt: NOW,
    });
    expect(await store.getWorkspaceMessage("msg_1")).toMatchObject({ id: "msg_1", workspaceId, text: "From the store." });
    expect(await store.getWorkspaceMessageByRequest(workspaceId, "hum_1", "req-store")).toMatchObject({ id: "msg_1" });
    expect(await store.getWorkspaceMessageByRequest(workspaceId, "hum_2", "req-store")).toBeUndefined();
    expect(await store.countWorkspaceMessages(workspaceId)).toBe(1);
    expect(await store.listWorkspaceMessageReferences("msg_1")).toMatchObject([
      { kind: "task", refId: "task_1", title: "Linked work" },
    ]);

    // Newest-page keyset with the one-extra-row olderExist flag.
    for (let index = 1; index <= 3; index += 1) {
      await store.createWorkspaceMessage({
        id: `msg_${index + 1}`,
        workspaceId,
        text: `Store message ${index}`,
        requestId: `req-store-${index}`,
        createdBy: HUMAN2,
        createdAt: NOW,
      });
    }
    const page = await store.pageWorkspaceMessages(workspaceId, { limit: 2 });
    expect(page.items.map((message) => message.id)).toEqual(["msg_3", "msg_4"]);
    expect(page.olderExist).toBe(true);
    const older = await store.pageWorkspaceMessages(workspaceId, {
      limit: 5,
      before: { createdAt: NOW, id: "msg_3" },
    });
    expect(older.items.map((message) => message.id)).toEqual(["msg_1", "msg_2"]);
    expect(older.olderExist).toBe(false);

    // Async service round trip: send, decorated read, replay, conflict, isolation.
    const sent = await service.sendMessage(ctxHuman1, {
      workspaceId,
      requestId: "req-d1",
      text: "Service message.",
      references: [],
    });
    expect(sent.author).toEqual({ actorId: "hum_1", actorType: "human", name: "Ada" });
    const pageAfter = await service.listMessagesPage(ctxHuman2, { workspaceId, limit: 3 });
    expect(pageAfter.items.map((message) => message.text)).toEqual(["Store message 2", "Store message 3", "Service message."]);
    const replayed = await service.sendMessage(ctxHuman1, {
      workspaceId,
      requestId: "req-d1",
      text: "Service message.",
    });
    expect(replayed).toEqual(sent);
    await expect(
      service.sendMessage(ctxHuman1, { workspaceId, requestId: "req-d1", text: "Different." }),
    ).rejects.toThrow(Conflict);
  });

  it("keeps the same reference existence rules on the async path", async () => {
    const { store, service } = await openD1();
    const workspaceId = await seedWorkspaces(service, store);
    const other = await service.createWorkspace(ctxHuman2, { teamId: "team_1", name: "Other" });
    const otherTask = await service.createTask(ctxHuman2, { workspaceId: other.id, title: "Not here" });
    await expect(
      service.sendMessage(ctxHuman1, {
        workspaceId,
        requestId: "req-cross-d1",
        text: "Cross.",
        references: [{ kind: "task", id: otherTask.id }],
      }),
    ).rejects.toThrow(CrossWorkspaceReference);
  });
});
