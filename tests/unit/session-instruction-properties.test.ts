/**
 * Slice 5 (SDLC audit 2026-12-18, §3 candidate 2): service-level sequence
 * properties for SES-001 A3 instructions and control hand-off, on the sync
 * SQLite service (the async/D1 twin is covered by ses-001-a3-instructions;
 * scoping the generated sequences to one implementation is deliberate and is
 * reported, not hidden).
 *
 * Generated operation sequences (instruct / grant / revoke-take-back /
 * decide / pull / clock advance) run against a fresh service per run. The
 * shadow state — current controller, control version, per-instruction
 * status/expiry — is derived only from observed responses and typed errors:
 *   - only the current control holder's instructions are accepted; anyone
 *     else gets the typed Conflict `not_controller` naming the controller;
 *   - an instruct carrying a stale expectedControlVersion conflicts with
 *     `control_version_mismatch` and creates NO stored instruction (verified
 *     through the owner instruction list read before/after);
 *   - a successful grant/revoke expires the previous controller's
 *     undelivered instructions, and instructions past their accepted TTL are
 *     never delivered to the owner agent's pull;
 *   - the agent pull returns only instructions the shadow believes are
 *     accepted and unexpired, and acting on a pull marks exactly those
 *     delivered.
 *
 * The 10 s per-sender submit rate limit and the 180 s runtime lease are
 * honoured by the executor (11 s advance + heartbeat before instruct /
 * decide / pull), so refusals observed here are authority/control shapes,
 * not rate-limit artefacts.
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import type { CampfireService } from "../../src/service/service.js";
import type { ActorContext } from "../../src/service/authorization.js";
import { CampfireError } from "../../src/domain/errors.js";
import type { ActorRef } from "../../src/domain/types.js";

const START = "2026-11-17T12:00:00.000Z";
const OWNER: ActorRef = { actorId: "hum_owner", actorType: "human" };
const MEMBER: ActorRef = { actorId: "hum_member", actorType: "human" };
const THIRD: ActorRef = { actorId: "hum_third", actorType: "human" };
const AGENT: ActorRef = { actorId: "agt_owner", actorType: "agent" };
const ctx = (actor: ActorRef, agentSessionId?: string): ActorContext =>
  agentSessionId === undefined ? { actor } : { actor, agentSessionId };

interface Fixture {
  service: CampfireService;
  ws: string;
  sessionId: string;
  advance(ms: number): void;
  now(): string;
  beat(): void;
  close(): void;
}

function arrange(): Fixture {
  const store = openInMemoryStore();
  let nowMs = Date.parse(START);
  const clock = () => new Date(nowMs).toISOString();
  const service = createCampfireService({ store, idSource: createCounterIdSource(), clock });
  store.createOrganization({ id: "org_1", name: "o", createdAt: START });
  store.createTeam({ id: "team_1", organizationId: "org_1", name: "t", createdAt: START });
  for (const [id, name] of [
    ["hum_owner", "Ada"],
    ["hum_member", "Grace"],
    ["hum_third", "Edsger"],
  ] as const) {
    store.createHuman({ id, teamId: "team_1", displayName: name, createdAt: START });
  }
  store.createAgent({ id: AGENT.actorId, teamId: "team_1", humanId: OWNER.actorId, name: "Codex", harness: "codex", createdAt: START });
  const ws = service.createWorkspace(ctx(OWNER), { teamId: "team_1", name: "Billing" }).id;
  for (const [actor, role] of [[MEMBER, "member"], [THIRD, "member"], [AGENT, "agent"]] as const) {
    service.inviteToWorkspace(ctx(OWNER), { workspaceId: ws, actor, role });
    service.joinWorkspace(ctx(actor), { workspaceId: ws });
  }
  const taskId = service.createTask(ctx(OWNER), { workspaceId: ws, title: "Fix the invoice rounding" }).id;
  const sessionId = service.registerAgentSession(ctx(AGENT), { agentId: AGENT.actorId, workspaceId: ws, harness: "codex", taskId }).id;
  service.shareAgentSession(ctx(OWNER), { workspaceId: ws, sessionId });
  let sequence = 0;
  const beat = () => {
    sequence += 1;
    service.reportAgentSessionRuntime(ctx(AGENT, sessionId), { sessionId, state: "running", sequence });
  };
  beat();
  return {
    service,
    ws,
    sessionId,
    advance: (ms) => {
      nowMs += ms;
    },
    now: () => new Date(nowMs).toISOString(),
    beat,
    close: () => service.close(),
  };
}

function expectConflict(fn: () => unknown, reason: string): CampfireError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CampfireError);
    const err = error as CampfireError;
    expect(err.name).toBe("Conflict");
    expect(err.details?.reason).toBe(reason);
    return err;
  }
  throw new Error(`expected Conflict/${reason}, but the call succeeded`);
}

interface ShadowInstruction {
  id: string;
  senderId: string;
  status: "accepted" | "delivered" | "expired";
  expiresAtMs: number;
}

type OpKind = "instruct" | "grant" | "revoke" | "decide" | "pull" | "advancePastTtl" | "watch";
const opArb = fc.record({
  kind: fc.constantFrom("instruct", "grant", "revoke", "decide", "pull", "advancePastTtl", "watch") as fc.Arbitrary<OpKind>,
  senderIdx: fc.integer({ min: 0, max: 2 }),
  staleVersion: fc.boolean(),
  delegateIdx: fc.boolean(),
  decisionAccept: fc.boolean(),
  targetIdx: fc.integer({ min: 0, max: 3 }),
});

const SENDERS: readonly ActorRef[] = [OWNER, MEMBER, THIRD];

describe("SES-001 A3 instruction/control sequence properties", () => {
  it("holds controller authority, stale-version, and expiry invariants over generated sequences", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 4, maxLength: 10 }), async (ops) => {
        const f = arrange();
        try {
          let controllerId = OWNER.actorId;
          let version = 0;
          let requestSeq = 0;
          let lastSeq = 0;
          const instructions = new Map<string, ShadowInstruction>();
          const order: string[] = [];
          const ensureLive = () => {
            f.advance(11_000);
            f.beat();
          };
          const listIds = () =>
            f.service.listAgentSessionInstructions(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId }).items.map((i) => i.id);

          const applyControlChange = (newControllerId: string, changed: boolean) => {
            if (!changed) return;
            for (const record of instructions.values()) {
              if (record.status === "accepted" && record.senderId !== newControllerId) {
                record.status = "expired";
              }
            }
          };

          for (const op of ops) {
            if (op.kind === "advancePastTtl") {
              f.advance(31 * 60_000);
              for (const record of instructions.values()) {
                if (record.status === "accepted" && Date.parse(f.now()) >= record.expiresAtMs) record.status = "expired";
              }
              continue;
            }

            if (op.kind === "grant") {
              const to = op.delegateIdx ? THIRD : MEMBER;
              const res = f.service.grantAgentSessionControl(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId, controllerHumanId: to.actorId });
              applyControlChange(to.actorId, res.changed);
              controllerId = res.control.controller.id;
              version = res.control.version;
              expect(controllerId).toBe(to.actorId);
              continue;
            }

            if (op.kind === "revoke") {
              const res = f.service.revokeAgentSessionControl(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId });
              applyControlChange(OWNER.actorId, res.changed);
              controllerId = res.control.controller.id;
              version = res.control.version;
              expect(controllerId).toBe(OWNER.actorId);
              continue;
            }

            if (op.kind === "watch") {
              const watch = f.service.getAgentSessionWatch(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId });
              expect(watch.control.controller.id).toBe(controllerId);
              expect(watch.control.version).toBe(version);
              for (const item of watch.instructions.items) {
                const shadow = instructions.get(item.id);
                if (shadow !== undefined && shadow.status === "expired") {
                  expect(item.status).toBe("expired");
                }
              }
              continue;
            }

            if (op.kind === "pull") {
              ensureLive();
              const messages = f.service.takeAgentSessionInstructions(ctx(AGENT, f.sessionId), f.ws);
              for (const message of messages) {
                const shadow = instructions.get(message.id);
                expect(shadow, `pulled unknown instruction ${message.id}`).toBeDefined();
                expect(shadow!.status).toBe("accepted");
                expect(Date.parse(f.now())).toBeLessThan(shadow!.expiresAtMs);
                shadow!.status = "delivered";
              }
              continue;
            }

            if (op.kind === "decide") {
              const target = order.length === 0 ? undefined : instructions.get(order[op.targetIdx % order.length]!);
              if (target === undefined || target.status !== "accepted" || Date.parse(f.now()) >= target.expiresAtMs) continue;
              ensureLive();
              if (op.decisionAccept) {
                const res = f.service.decideAgentSessionInstruction(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId, instructionId: target.id, decision: "accept" });
                expect(res.instruction.status).toBe("accepted");
              } else {
                try {
                  f.service.decideAgentSessionInstruction(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId, instructionId: target.id, decision: "decline" });
                  throw new Error("expected decline of an accepted instruction to conflict");
                } catch (error) {
                  expect(error).toBeInstanceOf(CampfireError);
                  expect((error as CampfireError).name).toBe("Conflict");
                }
              }
              continue;
            }

            // instruct
            const sender = SENDERS[op.senderIdx]!;
            ensureLive();
            requestSeq += 1;
            const requestId = `rq-${requestSeq}`;
            const text = `step ${requestSeq}`;
            if (sender.actorId !== controllerId) {
              const before = listIds();
              const err = expectConflict(
                () => f.service.instructAgentSession(ctx(sender), { workspaceId: f.ws, sessionId: f.sessionId, requestId, text }),
                "not_controller",
              );
              expect((err.details?.controller as { id?: string } | undefined)?.id).toBe(controllerId);
              expect(listIds()).toEqual(before);
            } else if (op.staleVersion) {
              const before = listIds();
              const stale = version > 0 ? version - 1 : 99;
              expectConflict(
                () => f.service.instructAgentSession(ctx(sender), { workspaceId: f.ws, sessionId: f.sessionId, requestId, text, expectedControlVersion: stale }),
                "control_version_mismatch",
              );
              // A stale-version instruct creates NO stored instruction.
              expect(listIds()).toEqual(before);
            } else {
              const res = f.service.instructAgentSession(ctx(sender), { workspaceId: f.ws, sessionId: f.sessionId, requestId, text, expectedControlVersion: version });
              expect(res.instruction.status).toBe("accepted");
              expect(res.instruction.controlVersion).toBe(version);
              expect(res.instruction.seq).toBeGreaterThan(lastSeq);
              lastSeq = res.instruction.seq;
              expect(res.control.controller.id).toBe(controllerId);
              instructions.set(res.instruction.id, {
                id: res.instruction.id,
                senderId: sender.actorId,
                status: "accepted",
                expiresAtMs: Date.parse(res.instruction.expiresAt),
              });
              order.push(res.instruction.id);
            }
          }
        } finally {
          f.close();
        }
      }),
      { numRuns: 40, seed: 20261219 },
    );
  });

  it("deterministically covers delegate instruct -> pull -> take-back expiry", () => {
    const f = arrange();
    try {
      f.service.grantAgentSessionControl(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId, controllerHumanId: MEMBER.actorId });
      const sent = f.service.instructAgentSession(ctx(MEMBER), { workspaceId: f.ws, sessionId: f.sessionId, requestId: "det-1", text: "please rebase" });
      expect(sent.instruction.status).toBe("accepted");
      f.advance(11_000);
      f.beat();
      const pulled = f.service.takeAgentSessionInstructions(ctx(AGENT, f.sessionId), f.ws);
      expect(pulled.map((m) => m.id)).toEqual([sent.instruction.id]);
      expect(f.service.takeAgentSessionInstructions(ctx(AGENT, f.sessionId), f.ws)).toEqual([]);

      const second = f.service.instructAgentSession(ctx(MEMBER), { workspaceId: f.ws, sessionId: f.sessionId, requestId: "det-2", text: "undelivered one" });
      const back = f.service.revokeAgentSessionControl(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId });
      expect(back.changed).toBe(true);
      const watch = f.service.getAgentSessionWatch(ctx(OWNER), { workspaceId: f.ws, sessionId: f.sessionId });
      expect(watch.instructions.items.find((i) => i.id === second.instruction.id)?.status).toBe("expired");
      f.advance(11_000);
      f.beat();
      expect(f.service.takeAgentSessionInstructions(ctx(AGENT, f.sessionId), f.ws)).toEqual([]);
    } finally {
      f.close();
    }
  });
});
