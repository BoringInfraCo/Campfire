/**
 * Slice 5 (SDLC audit 2026-12-18, §3 candidate 2): property tests for the
 * SES-001 watch derivation and the A3 instruction transition predicate.
 *
 * 2a — `deriveSessionWatchState` is checked against an independent model
 * restated from SES-001 §20.4 ("Watch state mapping", as summarised in the
 * rule comment in src/domain/session-watch.ts:33-39):
 *   - ended: `endedAt` is set, or the latest report is final (exited/failed);
 *   - live: a non-final report whose lease has not expired at server `now`
 *     (expiry exactly at `now` counts as expired);
 *   - disconnected: a non-final report whose lease expired (or is missing /
 *     unreadable), or no report was ever accepted.
 *
 * Contract-vs-code discrepancy found while restating §20.4 (recorded, not
 * silently matched): §20.4's table names only `starting`, `running`, and
 * `stopping` as live-capable, but `idle` is also a non-final runtime state
 * (src/domain/session-runtime.ts, device-observed states) and the code treats
 * a leased `idle` report as live. The model below follows the code's
 * "non-final + unexpired lease" rule — the invariant the implementation
 * actually guarantees — and this note is the finding for the contract text.
 *
 * 2b — `canTransitionInstruction` is checked against a restatement derived
 * from the SES-001 §21.4 lifecycle text (see `contractAllows` below), not by
 * copying the `TRANSITIONS` record in src/domain/session-instruction.ts.
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { deriveSessionWatchState } from "../../src/domain/session-watch.js";
import type { SessionWatchState } from "../../src/domain/session-watch.js";
import {
  INSTRUCTION_STATUSES,
  canTransitionInstruction,
} from "../../src/domain/session-instruction.js";
import type { InstructionStatus } from "../../src/domain/session-instruction.js";
import { SESSION_RUNTIME_STATES } from "../../src/domain/session-runtime.js";
import type { SessionRuntimeState } from "../../src/domain/session-runtime.js";

const NOW = "2026-12-19T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);

// --- 2a: watch derivation ---------------------------------------------------

/** Independent §20.4 model: ended wins, then final reports, then lease freshness at server now. */
function expectedWatchState(input: {
  endedAt?: string;
  report?: { state: SessionRuntimeState; expiresAt?: string };
}): SessionWatchState {
  if (input.endedAt !== undefined) return "ended";
  const report = input.report;
  if (report === undefined) return "disconnected";
  if (report.state === "exited" || report.state === "failed") return "ended";
  if (report.expiresAt === undefined) return "disconnected";
  const expires = Date.parse(report.expiresAt);
  // Expiry at exactly `now` is expired (§20.4 / session-watch.ts comment).
  if (Number.isNaN(expires) || expires <= NOW_MS) return "disconnected";
  return "live";
}

const runtimeStateArb = fc.constantFrom(...SESSION_RUNTIME_STATES);

// Lease offsets: -3600s..+3600s around now, with an exact-at-now boundary case
// forced through a dedicated constant so the boundary is always exercised.
const leaseOffsetArb = fc.oneof(
  fc.constant(0),
  fc.integer({ min: -3600, max: 3600 }),
  fc.constantFrom(-1, 0, 1),
);

const watchInputArb = fc.record({
  ended: fc.boolean(),
  reportAbsent: fc.boolean(),
  state: runtimeStateArb,
  leaseOffsetSeconds: leaseOffsetArb,
  leaseAbsent: fc.boolean(),
  leaseGarbage: fc.boolean(),
});

describe("deriveSessionWatchState properties (SES-001 §20.4)", () => {
  it("matches the §20.4 model over generated ended/report/lease combinations", async () => {
    await fc.assert(
      fc.asyncProperty(watchInputArb, async (input) => {
        const endedAt = input.ended ? NOW : undefined;
        const report = input.reportAbsent
          ? undefined
          : {
              state: input.state,
              ...(input.leaseAbsent
                ? {}
                : {
                    expiresAt: input.leaseGarbage
                      ? "not-a-timestamp"
                      : new Date(NOW_MS + input.leaseOffsetSeconds * 1000).toISOString(),
                  }),
            };
        const actual = deriveSessionWatchState({ endedAt, report, now: NOW });
        expect(actual).toBe(expectedWatchState({ endedAt, report }));
      }),
      { numRuns: 500, seed: 20261219 },
    );
  });

  it("treats a lease expiring exactly at now as expired, for every non-final state", () => {
    for (const state of SESSION_RUNTIME_STATES) {
      const report = { state, expiresAt: NOW };
      const expected: SessionWatchState =
        state === "exited" || state === "failed" ? "ended" : "disconnected";
      expect(deriveSessionWatchState({ report, now: NOW })).toBe(expected);
      expect(expectedWatchState({ report })).toBe(expected);
    }
  });

  it("treats a lease one millisecond after now as live for every non-final state", () => {
    const justAfter = new Date(NOW_MS + 1).toISOString();
    for (const state of SESSION_RUNTIME_STATES) {
      const report = { state, expiresAt: justAfter };
      const expected: SessionWatchState =
        state === "exited" || state === "failed" ? "ended" : "live";
      expect(deriveSessionWatchState({ report, now: NOW })).toBe(expected);
    }
  });

  it("endedAt dominates every report and lease combination", async () => {
    await fc.assert(
      fc.asyncProperty(runtimeStateArb, leaseOffsetArb, async (state, offset) => {
        const report = { state, expiresAt: new Date(NOW_MS + offset * 1000).toISOString() };
        expect(deriveSessionWatchState({ endedAt: NOW, report, now: NOW })).toBe("ended");
        expect(deriveSessionWatchState({ endedAt: NOW, now: NOW })).toBe("ended");
      }),
      { numRuns: 100, seed: 42 },
    );
  });

  it("a final report is ended regardless of lease freshness", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("exited", "failed") as fc.Arbitrary<SessionRuntimeState>, leaseOffsetArb, async (state, offset) => {
        const report = { state, expiresAt: new Date(NOW_MS + offset * 1000).toISOString() };
        expect(deriveSessionWatchState({ report, now: NOW })).toBe("ended");
      }),
      { numRuns: 100, seed: 7 },
    );
  });
});

// --- 2b: instruction transitions --------------------------------------------

/**
 * Restatement from SES-001 §21.4 text ("Instruction lifecycle"):
 * - Statuses: pending (awaiting the owner), accepted (cleared for the agent),
 *   declined, delivered (the session's agent fetched it), expired.
 * - `pending` expires 10 minutes after creation; `accepted` expires 30
 *   minutes after acceptance if not fetched. So pending and accepted can both
 *   expire, and nothing else expires.
 * - A pending instruction is awaiting an owner accept/decline decision (the
 *   §21.4 suggestion flow: "they are `pending` until the owner accepts or
 *   declines"), so pending -> accepted and pending -> declined.
 * - An accepted instruction is fetched by the agent, so accepted -> delivered.
 * - "Terminal states never move backwards": declined, delivered, and expired
 *   have no outgoing transitions; no status transitions to itself.
 */
function contractAllows(from: InstructionStatus, to: InstructionStatus): boolean {
  switch (from) {
    case "pending":
      return to === "accepted" || to === "declined" || to === "expired";
    case "accepted":
      return to === "delivered" || to === "expired";
    case "declined":
    case "delivered":
    case "expired":
      return false;
  }
}

describe("canTransitionInstruction vs SES-001 §21.4 restatement", () => {
  it("agrees with the contract restatement for every (from, to) pair", () => {
    for (const from of INSTRUCTION_STATUSES) {
      for (const to of INSTRUCTION_STATUSES) {
        expect(canTransitionInstruction(from, to), `${from} -> ${to}`).toBe(contractAllows(from, to));
      }
    }
  });

  it("agrees with the contract restatement over generated pairs", async () => {
    const statusArb = fc.constantFrom(...INSTRUCTION_STATUSES);
    await fc.assert(
      fc.asyncProperty(statusArb, statusArb, async (from, to) => {
        expect(canTransitionInstruction(from, to)).toBe(contractAllows(from, to));
      }),
      { numRuns: 200, seed: 20261219 },
    );
  });

  it("has no self-transitions and no exits from terminal statuses (verified, not assumed)", () => {
    for (const status of INSTRUCTION_STATUSES) {
      expect(canTransitionInstruction(status, status)).toBe(false);
    }
    for (const terminal of ["declined", "delivered", "expired"] as const) {
      for (const to of INSTRUCTION_STATUSES) {
        expect(canTransitionInstruction(terminal, to)).toBe(false);
      }
    }
  });
});
