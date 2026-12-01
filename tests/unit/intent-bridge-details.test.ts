/**
 * The intent bridge's error envelope carries domain details.
 *
 * Recorded contract (HANDOFF): the desktop speaks one error contract for the
 * Viewer, /v1/call, and the intent bridge, so a reused add_message requestId
 * must read as `details.field === "requestId"` through the bridge envelope
 * too, and an InvitationAlreadyIssued answer must carry `invitationId` (the
 * id the desktop's revoke-and-reissue recovery needs) — both previously
 * dropped by the bridge's fail(). An error without details must omit the
 * field entirely, never emit `details: null` or `details: {}`.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { CampfireError } from "../../src/domain/errors.js";
import type { ActorContext } from "../../src/service/authorization.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import { dispatchCampfireMethod } from "../../src/http/dispatch.js";
import { startCampfireIntentBridge, type RunningIntentBridge } from "../../src/intent/server.js";

const NOW = "2026-11-17T12:00:00.000Z";

async function postJson(url: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function bootService(): { service: ReturnType<typeof createCampfireService>; ctx: ActorContext; workspaceId: string } {
  const store = openInMemoryStore();
  const service = createCampfireService({ store, idSource: createCounterIdSource(), clock: () => NOW });
  store.createOrganization({ id: "org_1", name: "Org", createdAt: NOW });
  store.createTeam({ id: "team_1", organizationId: "org_1", name: "Eng", createdAt: NOW });
  store.createHuman({ id: "hum_o", teamId: "team_1", displayName: "Sergio", createdAt: NOW });
  const ctx: ActorContext = { actor: { actorId: "hum_o", actorType: "human" } };
  const workspaceId = service.createWorkspace(ctx, { teamId: "team_1", name: "Billing" }).id;
  return { service, ctx, workspaceId };
}

describe("intent bridge error details", () => {
  const running: RunningIntentBridge[] = [];

  afterEach(async () => {
    while (running.length > 0) {
      const bridge = running.pop();
      if (bridge !== undefined) await bridge.close();
    }
  });

  async function start(call: (method: string, params: Record<string, unknown>) => Promise<unknown>): Promise<RunningIntentBridge> {
    const bridge = await startCampfireIntentBridge({
      call,
      host: "127.0.0.1",
      port: 0,
      actor: { actorId: "hum_o", actorType: "human" },
    });
    running.push(bridge);
    return bridge;
  }

  it("carries details.field === requestId for a reused add_message requestId", async () => {
    const { service, ctx, workspaceId } = bootService();
    const bridge = await start(async (method, params) => dispatchCampfireMethod(service, ctx, method, params));

    const first = await postJson(`${bridge.url}/api/call`, {
      method: "add_message",
      params: { workspaceId, requestId: "msg-req-1", text: "hello" },
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ ok: true });

    const conflict = await postJson(`${bridge.url}/api/call`, {
      method: "add_message",
      params: { workspaceId, requestId: "msg-req-1", text: "different text" },
    });
    expect(conflict.status).toBe(400); // Conflict maps like the HTTP server's statusFor (default 400)
    expect(conflict.body).toMatchObject({
      ok: false,
      error: "Conflict",
      details: { field: "requestId", requestId: "msg-req-1" },
    });
  });

  it("carries details.invitationId for a reused issue_enrollment_invitation requestId", async () => {
    const { service, ctx, workspaceId } = bootService();
    const bridge = await start(async (method, params) => dispatchCampfireMethod(service, ctx, method, params));

    const first = await postJson(`${bridge.url}/api/call`, {
      method: "issue_enrollment_invitation",
      params: { workspaceId, requestId: "invite-req-1" },
    });
    expect(first.status).toBe(200);
    const issued = first.body as { ok: true; result: { invitationId: string } };
    expect(issued.ok).toBe(true);

    const repeat = await postJson(`${bridge.url}/api/call`, {
      method: "issue_enrollment_invitation",
      params: { workspaceId, requestId: "invite-req-1" },
    });
    expect(repeat.status).toBe(409);
    expect(repeat.body).toMatchObject({
      ok: false,
      error: "InvitationAlreadyIssued",
      details: {
        invitationId: issued.result.invitationId,
        status: "active",
      },
    });
  });

  it("omits the details field entirely when the error has none", async () => {
    // Direct fail() sites (allowlist denial) have no details…
    const { service, ctx } = bootService();
    const bridge = await start(async (method, params) => dispatchCampfireMethod(service, ctx, method, params));

    const denied = await postJson(`${bridge.url}/api/call`, { method: "not_allowlisted", params: {} });
    expect(denied.status).toBe(403);
    expect("details" in denied.body).toBe(false);

    // …and neither does a CampfireError without details through the catch
    // site. Real service errors all carry details today (ids, reason codes,
    // controller identity); this pins the omission contract for the ones
    // that do not, so the bridge can never emit `details: null`.
    const empty = await start(async () => {
      throw new CampfireError("ValidationError", "no details here");
    });
    const response = await postJson(`${empty.url}/api/call`, { method: "add_message", params: {} });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ ok: false, error: "ValidationError", message: "no details here" });
    expect("details" in response.body).toBe(false);
  });
});
