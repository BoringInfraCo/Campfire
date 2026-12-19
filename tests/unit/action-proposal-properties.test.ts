/**
 * Slice 5 (SDLC audit 2026-12-18, §3 candidate 1): service-level property
 * test for ACT-001 action proposals.
 *
 * Generated operation sequences run against a fresh in-memory sync service
 * per run. The shadow model below is derived ONLY from observed responses
 * (proposal views, receipts, typed errors); it never reads store internals.
 * Invariants asserted on those observations:
 *   - at most one successful reservation per proposal: a second reserve with
 *     a different requestKey is a typed error, and a successful reserve never
 *     returns a second reservationId;
 *   - same-key same-payload reserve replay is idempotent and returns the same
 *     reservation (contract §4: "equal normalized input returns the prior
 *     result"; pinned by act-001-service.test.ts reserve replay test), and
 *     same-key unequal input conflicts;
 *   - rejected / cancelled / expired proposals never reserve;
 *   - a receipt records the requested outcome (and resolves citation) without
 *     rewriting the requested intent fields (digest, target, executor,
 *     reason, task/evidence binding, expiry);
 *   - every observed status change is an edge `assertActionTransition`
 *     permits (the unexported ALLOWED_TRANSITIONS table probed pair-wise);
 *   - one dispatch per provider target key across proposals (Conflict).
 *
 * Expectations that existing act-001 tests pin (InvalidTransition on
 * re-review, reserve/replay/outcome behaviour, reject-after-expiry allowed)
 * are asserted exactly; combinations no existing test pins are asserted only
 * as "success implies the invariants above, failure implies a typed
 * CampfireError", never as a guessed status.
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import type { CampfireService } from "../../src/service/service.js";
import type { ActorContext } from "../../src/service/authorization.js";
import { CampfireError, InvalidTransition } from "../../src/domain/errors.js";
import {
  assertActionTransition,
  outcomeStatus,
} from "../../src/domain/action-proposal.js";
import type {
  ActionProposal,
  ActionReceipt,
  ActionSubmissionOutcome,
} from "../../src/domain/action-proposal.js";
import type { ActorRef } from "../../src/domain/types.js";

const NOW = "2026-10-21T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const EXPIRES_AT = new Date(NOW_MS + 20 * 3_600_000).toISOString();

const OWNER: ActorRef = { actorId: "hum_owner", actorType: "human" };
const MEMBER: ActorRef = { actorId: "hum_member", actorType: "human" };
const EXEC: ActorRef = { actorId: "hum_exec", actorType: "human" };

const ctx = (actor: ActorRef): ActorContext => ({ actor });

interface Fixture {
  service: CampfireService;
  ws: string;
  task: string;
  finding: string;
  setNowMs(v: number): void;
  nowMs(): number;
  close(): void;
}

function arrange(): Fixture {
  const store = openInMemoryStore();
  let nowMs = NOW_MS;
  const clock = () => {
    nowMs += 1000;
    return new Date(nowMs).toISOString();
  };
  const service = createCampfireService({ store, idSource: createCounterIdSource(), clock });
  store.createOrganization({ id: "org_1", name: "o", createdAt: NOW });
  store.createTeam({ id: "team_1", organizationId: "org_1", name: "t", createdAt: NOW });
  for (const [id, name] of [
    ["hum_owner", "Owner"],
    ["hum_member", "Member"],
    ["hum_exec", "Exec"],
  ] as const) {
    store.createHuman({ id, teamId: "team_1", displayName: name, createdAt: NOW });
  }
  const ws = service.createWorkspace(ctx(OWNER), { teamId: "team_1", name: "w" }).id;
  for (const actor of [MEMBER, EXEC]) {
    service.inviteToWorkspace(ctx(OWNER), { workspaceId: ws, actor, role: "member" });
    service.joinWorkspace(ctx(actor), { workspaceId: ws });
  }
  const task = service.createTask(ctx(OWNER), { workspaceId: ws, title: "fix ci" }).id;
  const finding = service.addFinding(ctx(OWNER), { workspaceId: ws, summary: "flaky test observed" }).id;
  return {
    service,
    ws,
    task,
    finding,
    setNowMs: (v) => {
      nowMs = v;
    },
    nowMs: () => nowMs,
    close: () => service.close(),
  };
}

function targetFor(attempt: number) {
  return {
    repositoryId: "123",
    repositoryName: "acme/api",
    workflowId: "456",
    runId: `79${attempt}`,
    commitSha: "a".repeat(40),
    expectedAttempt: attempt,
  };
}
const targetKeyOf = (p: ActionProposal) =>
  [p.target.repositoryId, p.target.workflowId, p.target.runId, p.target.expectedAttempt].join(":");

/** Typed-error assertion: fn must throw a CampfireError, optionally of a named class. */
function expectTypedError(fn: () => unknown, kind?: "InvalidTransition"): CampfireError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CampfireError);
    if (kind === "InvalidTransition") expect(error).toBeInstanceOf(InvalidTransition);
    return error as CampfireError;
  }
  throw new Error("expected a typed CampfireError, but the call succeeded");
}

interface ShadowProposal {
  id: string;
  status: ActionProposal["status"];
  revision: number;
  intentDigest: string;
  expiresAt: string;
  targetKey: string;
  intent: {
    intentDigest: string;
    target: ActionProposal["target"];
    executor: ActionProposal["executor"];
    reason: string;
    taskId: string;
    findingIds: string[];
    artifactIds: string[];
    expiresAt: string;
  };
  reservationId?: string;
  reserveInput?: { requestKey: string; revision: number; digest: string };
  unknownReceiptId?: string;
  lastOutcome?: { requestKey: string; revision: number; outcome: ActionSubmissionOutcome; receiptId: string; resolvesReceiptId?: string; providerRef: ActionReceipt["providerRef"] };
}

function assertTransitionObserved(before: string, after: string): void {
  if (before === after) return;
  expect(
    () => assertActionTransition(before as ActionProposal["status"], after as ActionProposal["status"]),
    `${before} -> ${after} must be a permitted edge`,
  ).not.toThrow();
}

function assertIntentUnchanged(shadow: ShadowProposal, proposal: ActionProposal): void {
  expect(proposal.intentDigest).toBe(shadow.intent.intentDigest);
  expect(proposal.target).toEqual(shadow.intent.target);
  expect(proposal.executor).toEqual(shadow.intent.executor);
  expect(proposal.reason).toBe(shadow.intent.reason);
  expect(proposal.taskId).toBe(shadow.intent.taskId);
  expect(proposal.findingIds).toEqual(shadow.intent.findingIds);
  expect(proposal.artifactIds).toEqual(shadow.intent.artifactIds);
  expect(proposal.expiresAt).toBe(shadow.intent.expiresAt);
}

type Shadow = ShadowProposal;

type OpKind = "propose" | "approve" | "reject" | "cancel" | "reserve" | "reserveReplay" | "outcome" | "outcomeReplay" | "reconciled" | "expireAll" | "get";
const outcomeArb = fc.constantFrom("accepted", "definite_failure", "unknown") as fc.Arbitrary<ActionSubmissionOutcome>;

const opArb = fc.record({
  kind: fc.constantFrom("propose", "approve", "reject", "cancel", "reserve", "reserveReplay", "outcome", "outcomeReplay", "reconciled", "expireAll", "get") as fc.Arbitrary<OpKind>,
  attempt: fc.integer({ min: 1, max: 3 }),
  keyIdx: fc.integer({ min: 0, max: 3 }),
  reasonIdx: fc.integer({ min: 0, max: 2 }),
  proposalIdx: fc.integer({ min: 0, max: 3 }),
  outcome: outcomeArb,
  reconciledAccepted: fc.boolean(),
});

describe("ACT-001 action proposal properties", () => {
  it("holds the reservation/intent/transition invariants over generated sequences", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 4, maxLength: 12 }), async (ops) => {
        const f = arrange();
        try {
          const shadows = new Map<string, Shadow>();
          const order: string[] = [];
          const proposeKeys = new Map<string, { fingerprint: string; proposalId: string }>();
          const reservedTargets = new Set<string>();
          let seq = 0;
          let expiredAll = false;
          const freshKey = () => `k-${++seq}`;
          const isExpired = (s: ShadowProposal) => expiredAll || f.nowMs() > Date.parse(s.expiresAt);

          const recordSuccess = (before: ShadowProposal | undefined, proposal: ActionProposal) => {
            if (before !== undefined) assertTransitionObserved(before.status, proposal.status);
            const existing = shadows.get(proposal.id);
            const shadow: Shadow = existing ?? {
              id: proposal.id,
              status: proposal.status,
              revision: proposal.revision,
              intentDigest: proposal.intentDigest,
              expiresAt: proposal.expiresAt,
              targetKey: targetKeyOf(proposal),
              intent: {
                intentDigest: proposal.intentDigest,
                target: proposal.target,
                executor: proposal.executor,
                reason: proposal.reason,
                taskId: proposal.taskId,
                findingIds: [...proposal.findingIds],
                artifactIds: [...proposal.artifactIds],
                expiresAt: proposal.expiresAt,
              },
            };
            if (existing !== undefined) {
              assertIntentUnchanged(shadow, proposal);
              expect(proposal.intentDigest).toBe(existing.intentDigest);
              expect(proposal.revision).toBeGreaterThanOrEqual(existing.revision);
            }
            shadow.status = proposal.status;
            shadow.revision = proposal.revision;
            shadow.intentDigest = proposal.intentDigest;
            if (proposal.reservation !== undefined) {
              if (shadow.reservationId !== undefined) {
                expect(proposal.reservation.reservationId).toBe(shadow.reservationId);
              }
              shadow.reservationId = proposal.reservation.reservationId;
            }
            shadows.set(proposal.id, shadow);
            if (!order.includes(proposal.id)) order.push(proposal.id);
            return shadow;
          };

          const pick = (idx: number): Shadow | undefined => {
            if (order.length === 0) return undefined;
            return shadows.get(order[idx % order.length]!);
          };

          for (const op of ops) {
            if (op.kind === "expireAll") {
              f.setNowMs(NOW_MS + 48 * 3_600_000);
              expiredAll = true;
              continue;
            }
            if (op.kind === "propose") {
              // After the generated clock jump a fresh propose would carry a
              // past deadline whose validation no existing test pins; skip it
              // rather than guess (documented scoping, not a silent pass).
              if (expiredAll) continue;
              const reason = ["retry the failed verification", "retry again soon", "confirm the flaky run"][op.reasonIdx]!;
              const target = targetFor(op.attempt);
              const requestKey = `pk-${op.keyIdx}`;
              const fingerprint = JSON.stringify({ target, executor: EXEC, reason, taskId: f.task, findingIds: [f.finding], expiresAt: EXPIRES_AT });
              const seen = proposeKeys.get(requestKey);
              if (seen !== undefined && seen.fingerprint !== fingerprint) {
                const err = expectTypedError(() =>
                  f.service.propose_action(ctx(MEMBER), { workspaceId: f.ws, target, executor: EXEC, reason, taskId: f.task, findingIds: [f.finding], expiresAt: EXPIRES_AT, requestKey }),
                );
                expect(err.name).toBe("Conflict");
                continue;
              }
              const res = f.service.propose_action(ctx(MEMBER), { workspaceId: f.ws, target, executor: EXEC, reason, taskId: f.task, findingIds: [f.finding], expiresAt: EXPIRES_AT, requestKey });
              if (seen !== undefined) {
                expect(res.proposal.id).toBe(seen.proposalId);
                recordSuccess(shadows.get(seen.proposalId), res.proposal);
              } else {
                proposeKeys.set(requestKey, { fingerprint, proposalId: res.proposal.id });
                expect(res.proposal.status).toBe("proposed");
                recordSuccess(undefined, res.proposal);
              }
              continue;
            }

            const shadow = pick(op.proposalIdx);
            if (shadow === undefined) continue;

            if (op.kind === "get") {
              const view = f.service.get_action_proposal(ctx(OWNER), { workspaceId: f.ws, proposalId: shadow.id });
              expect(view.proposal.status).toBe(shadow.status);
              expect(view.proposal.revision).toBe(shadow.revision);
              expect(view.proposal.intentDigest).toBe(shadow.intentDigest);
              assertIntentUnchanged(shadow, view.proposal);
              continue;
            }

            if (op.kind === "approve" || op.kind === "reject") {
              const decision = op.kind === "approve" ? "approve" : "reject";
              const input = {
                workspaceId: f.ws,
                proposalId: shadow.id,
                revision: shadow.revision,
                intentDigest: shadow.intentDigest,
                decision,
                ...(decision === "reject" ? { reason: "not now" } : {}),
                requestKey: freshKey(),
              } as const;
              if (shadow.status === "proposed" && (decision === "reject" || !isExpired(shadow))) {
                const res = f.service.review_action(ctx(OWNER), input);
                recordSuccess(shadow, res.proposal);
              } else if (decision === "approve" && shadow.status === "proposed" && isExpired(shadow)) {
                expectTypedError(() => f.service.review_action(ctx(OWNER), input), "InvalidTransition");
              } else {
                expectTypedError(() => f.service.review_action(ctx(OWNER), input), "InvalidTransition");
              }
              continue;
            }

            if (op.kind === "cancel") {
              const input = { workspaceId: f.ws, proposalId: shadow.id, revision: shadow.revision, intentDigest: shadow.intentDigest, reason: "stop", requestKey: freshKey() };
              if ((shadow.status === "proposed" || shadow.status === "approved") && !isExpired(shadow)) {
                const res = f.service.cancel_action(ctx(OWNER), input);
                recordSuccess(shadow, res.proposal);
              } else if (shadow.status === "proposed" || shadow.status === "approved") {
                // Expired cancel: no existing test pins it; success must still be a legal edge.
                try {
                  const res = f.service.cancel_action(ctx(OWNER), input);
                  recordSuccess(shadow, res.proposal);
                } catch (error) {
                  expect(error).toBeInstanceOf(CampfireError);
                }
              } else if (shadow.status === "dispatch_reserved" || shadow.status === "rejected" || shadow.status === "cancelled") {
                expectTypedError(() => f.service.cancel_action(ctx(OWNER), input), "InvalidTransition");
              } else {
                try {
                  const res = f.service.cancel_action(ctx(OWNER), input);
                  recordSuccess(shadow, res.proposal);
                } catch (error) {
                  expect(error).toBeInstanceOf(CampfireError);
                }
              }
              continue;
            }

            if (op.kind === "reserve" || op.kind === "reserveReplay") {
              const replay = op.kind === "reserveReplay" ? shadow.reserveInput : undefined;
              if (op.kind === "reserveReplay" && replay !== undefined) {
                const res = f.service.reserve_action_execution(ctx(EXEC), { workspaceId: f.ws, proposalId: shadow.id, revision: replay.revision, intentDigest: replay.digest, requestKey: replay.requestKey });
                expect(res.proposal.reservation?.reservationId).toBe(shadow.reservationId);
                recordSuccess(shadow, res.proposal);
                continue;
              }
              const requestKey = freshKey();
              const input = { workspaceId: f.ws, proposalId: shadow.id, revision: shadow.revision, intentDigest: shadow.intentDigest, requestKey };
              if (shadow.reservationId !== undefined) {
                expectTypedError(() => f.service.reserve_action_execution(ctx(EXEC), input));
              } else if (shadow.status !== "approved") {
                expectTypedError(() => f.service.reserve_action_execution(ctx(EXEC), input));
              } else if (isExpired(shadow)) {
                expectTypedError(() => f.service.reserve_action_execution(ctx(EXEC), input), "InvalidTransition");
              } else if (reservedTargets.has(shadow.targetKey)) {
                const err = expectTypedError(() => f.service.reserve_action_execution(ctx(EXEC), input));
                expect(err.name).toBe("Conflict");
              } else {
                const res = f.service.reserve_action_execution(ctx(EXEC), input);
                const updated = recordSuccess(shadow, res.proposal);
                expect(res.proposal.status).toBe("dispatch_reserved");
                expect(res.proposal.reservation?.reservationId).toBeDefined();
                updated.reserveInput = { requestKey, revision: shadow.revision, digest: shadow.intentDigest };
                reservedTargets.add(shadow.targetKey);
              }
              continue;
            }

            if (op.kind === "outcome" || op.kind === "outcomeReplay") {
              if (op.kind === "outcomeReplay") {
                const last = shadow.lastOutcome;
                if (last === undefined) continue;
                const res = f.service.record_action_outcome(ctx(EXEC), {
                  workspaceId: f.ws, proposalId: shadow.id, revision: last.revision, intentDigest: shadow.intentDigest,
                  outcome: last.outcome, providerRef: last.providerRef,
                  ...(last.resolvesReceiptId !== undefined ? { resolvesReceiptId: last.resolvesReceiptId } : {}),
                  requestKey: last.requestKey,
                });
                expect(res.id).toBe(last.receiptId);
                continue;
              }
              const requestKey = freshKey();
              const input = { workspaceId: f.ws, proposalId: shadow.id, revision: shadow.revision, intentDigest: shadow.intentDigest, outcome: op.outcome, providerRef: { repositoryId: "123", workflowId: "456", runId: shadow.intent.target.runId }, requestKey };
              if (shadow.status === "dispatch_reserved") {
                const receipt: ActionReceipt = f.service.record_action_outcome(ctx(EXEC), input);
                expect(receipt.outcome).toBe(op.outcome);
                expect(receipt.reservationId).toBe(shadow.reservationId);
                expect(receipt.intentDigest).toBe(shadow.intentDigest);
                const view = f.service.get_action_proposal(ctx(OWNER), { workspaceId: f.ws, proposalId: shadow.id });
                expect(view.proposal.status).toBe(outcomeStatus(op.outcome));
                assertTransitionObserved("dispatch_reserved", view.proposal.status);
                assertIntentUnchanged(shadow, view.proposal);
                shadow.lastOutcome = { requestKey, revision: shadow.revision, outcome: op.outcome, receiptId: receipt.id, providerRef: input.providerRef };
                if (op.outcome === "unknown") shadow.unknownReceiptId = receipt.id;
                recordSuccess(shadow, view.proposal);
              } else {
                expectTypedError(() => f.service.record_action_outcome(ctx(EXEC), input));
              }
              continue;
            }

            if (op.kind === "reconciled") {
              const outcome: ActionSubmissionOutcome = op.reconciledAccepted ? "reconciled_accepted" : "reconciled_failure";
              const resolvesReceiptId = shadow.unknownReceiptId;
              const requestKey = freshKey();
              if (shadow.status === "submission_unknown" && resolvesReceiptId !== undefined) {
                const receipt = f.service.record_action_outcome(ctx(EXEC), { workspaceId: f.ws, proposalId: shadow.id, revision: shadow.revision, intentDigest: shadow.intentDigest, outcome, providerRef: { repositoryId: "123", workflowId: "456", runId: shadow.intent.target.runId }, resolvesReceiptId, requestKey });
                expect(receipt.outcome).toBe(outcome);
                expect(receipt.resolvesReceiptId).toBe(resolvesReceiptId);
                expect(receipt.intentDigest).toBe(shadow.intentDigest);
                const view = f.service.get_action_proposal(ctx(OWNER), { workspaceId: f.ws, proposalId: shadow.id });
                expect(view.proposal.status).toBe(outcomeStatus(outcome));
                assertTransitionObserved("submission_unknown", view.proposal.status);
                assertIntentUnchanged(shadow, view.proposal);
                // Original uncertainty is preserved alongside reconciliation.
                const receipts = f.service.list_action_receipts(ctx(OWNER), { workspaceId: f.ws, proposalId: shadow.id });
                expect(receipts.items.map((r) => r.id)).toContain(resolvesReceiptId);
                shadow.lastOutcome = { requestKey, revision: shadow.revision, outcome, receiptId: receipt.id, resolvesReceiptId, providerRef: { repositoryId: "123", workflowId: "456", runId: shadow.intent.target.runId } };
                recordSuccess(shadow, view.proposal);
              } else if (resolvesReceiptId !== undefined) {
                expectTypedError(() =>
                  f.service.record_action_outcome(ctx(EXEC), { workspaceId: f.ws, proposalId: shadow.id, revision: shadow.revision, intentDigest: shadow.intentDigest, outcome, providerRef: { repositoryId: "123", workflowId: "456", runId: shadow.intent.target.runId }, resolvesReceiptId, requestKey }),
                );
              } else {
                expectTypedError(() =>
                  f.service.record_action_outcome(ctx(EXEC), { workspaceId: f.ws, proposalId: shadow.id, revision: shadow.revision, intentDigest: shadow.intentDigest, outcome, providerRef: { repositoryId: "123", workflowId: "456", runId: shadow.intent.target.runId }, resolvesReceiptId: "arcp_missing", requestKey }),
                );
              }
              continue;
            }
          }
        } finally {
          f.close();
        }
      }),
      { numRuns: 60, seed: 20261219 },
    );
  });

  it("deterministically covers propose -> approve -> reserve -> replay -> unknown -> reconciled", () => {
    const f = arrange();
    try {
      const proposed = f.service.propose_action(ctx(MEMBER), { workspaceId: f.ws, target: targetFor(1), executor: EXEC, reason: "retry", taskId: f.task, findingIds: [f.finding], expiresAt: EXPIRES_AT, requestKey: "det-1" });
      const approved = f.service.review_action(ctx(OWNER), { workspaceId: f.ws, proposalId: proposed.proposal.id, revision: 1, intentDigest: proposed.proposal.intentDigest, decision: "approve", requestKey: "det-2" });
      const reserved = f.service.reserve_action_execution(ctx(EXEC), { workspaceId: f.ws, proposalId: approved.proposal.id, revision: 2, intentDigest: approved.proposal.intentDigest, requestKey: "det-3" });
      const replayed = f.service.reserve_action_execution(ctx(EXEC), { workspaceId: f.ws, proposalId: approved.proposal.id, revision: 2, intentDigest: approved.proposal.intentDigest, requestKey: "det-3" });
      expect(replayed.proposal.reservation?.reservationId).toBe(reserved.proposal.reservation?.reservationId);
      const unknown = f.service.record_action_outcome(ctx(EXEC), { workspaceId: f.ws, proposalId: reserved.proposal.id, revision: 3, intentDigest: reserved.proposal.intentDigest, outcome: "unknown", providerRef: { repositoryId: "123", workflowId: "456", runId: "791" }, requestKey: "det-4" });
      const reconciled = f.service.record_action_outcome(ctx(EXEC), { workspaceId: f.ws, proposalId: reserved.proposal.id, revision: 4, intentDigest: reserved.proposal.intentDigest, outcome: "reconciled_accepted", providerRef: { repositoryId: "123", workflowId: "456", runId: "791" }, resolvesReceiptId: unknown.id, requestKey: "det-5" });
      expect(reconciled.resolvesReceiptId).toBe(unknown.id);
      const view = f.service.get_action_proposal(ctx(OWNER), { workspaceId: f.ws, proposalId: reserved.proposal.id });
      expect(view.proposal.status).toBe("submission_accepted");
      expect(view.proposal.intentDigest).toBe(proposed.proposal.intentDigest);
      expect(view.proposal.target).toEqual(proposed.proposal.target);
      expect(view.proposal.reason).toBe(proposed.proposal.reason);
    } finally {
      f.close();
    }
  });
});
