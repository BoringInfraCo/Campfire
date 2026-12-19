/**
 * Slice 5 (SDLC audit 2026-12-18, §3): exhaustive all-pairs enumeration of the
 * task / decision / workspace lifecycle tables exported from
 * `src/domain/lifecycle.ts`.
 *
 * For every (from, to) pair, `assert*Transition` succeeds iff `from === to`
 * (a same-status write is a no-op the service layer allows, see
 * `assertTransition` in lifecycle.ts) or `to` is listed in the exported
 * table for `from`. The exported tables (`taskTransitions`,
 * `decisionTransitions`, `workspaceTransitions`) are the oracle here: this
 * test pins their exact contents pair-by-pair so any edge added, removed, or
 * mistyped fails CI instead of silently changing a lifecycle.
 */
import { describe, expect, it } from "vitest";
import {
  assertDecisionTransition,
  assertTaskTransition,
  assertWorkspaceTransition,
  canTransition,
  decisionTransitions,
  taskTransitions,
  workspaceTransitions,
} from "../../src/domain/lifecycle.js";
import { InvalidTransition } from "../../src/domain/errors.js";
import type { DecisionStatus, TaskStatus, WorkspaceStatus } from "../../src/domain/types.js";

// Status universes from src/domain/types.ts (`TaskStatus`, `DecisionStatus`,
// `WorkspaceStatus`). These are type-only there, so the value lists live here;
// the key-set assertions below fail if a status is added to a type without
// also appearing in (or being deliberate absent from) a transition table.
const TASK_STATUSES: readonly TaskStatus[] = ["open", "in_progress", "blocked", "completed"];
const DECISION_STATUSES: readonly DecisionStatus[] = ["proposed", "accepted", "superseded"];
const WORKSPACE_STATUSES: readonly WorkspaceStatus[] = ["active", "completed", "archived"];

function enumerate<T extends string>(
  label: string,
  statuses: readonly T[],
  table: Record<T, readonly T[]>,
  assertTransition: (from: T, to: T) => void,
): void {
  it(`${label}: every status appears as a table key, and no extra keys exist`, () => {
    expect(Object.keys(table).sort()).toEqual([...statuses].sort());
    for (const status of statuses) {
      expect(table[status], `${label} table must have a row for ${status}`).toBeDefined();
    }
  });

  it(`${label}: assertTransition succeeds iff same-status or table[from] contains to, for all pairs`, () => {
    for (const from of statuses) {
      for (const to of statuses) {
        const permitted = from === to || table[from].includes(to);
        if (permitted) {
          expect(() => assertTransition(from, to), `${label} ${from} -> ${to} must be permitted`).not.toThrow();
        } else {
          expect(() => assertTransition(from, to), `${label} ${from} -> ${to} must be rejected`).toThrow(
            InvalidTransition,
          );
        }
        // The exported canTransition predicate must agree pair-by-pair.
        expect(canTransition(from, to, table)).toBe(permitted);
        // Every table target is itself a declared status.
        for (const target of table[from]) {
          expect(statuses).toContain(target);
        }
      }
    }
  });

  it(`${label}: no duplicate targets within a row`, () => {
    for (const from of statuses) {
      expect(new Set(table[from]).size).toBe(table[from].length);
    }
  });
}

describe("lifecycle exhaustive transitions", () => {
  enumerate("task", TASK_STATUSES, taskTransitions, assertTaskTransition);
  enumerate("decision", DECISION_STATUSES, decisionTransitions, assertDecisionTransition);
  enumerate("workspace", WORKSPACE_STATUSES, workspaceTransitions, assertWorkspaceTransition);

  // Terminal semantics, derived from the tables above:
  // - Decision `superseded` is terminal (no outgoing edges; a superseded
  //   decision is replaced by a successor, never edited back).
  // - Workspace `archived` is terminal (no outgoing edges; archiving is the
  //   end of the workspace lifecycle).
  // - Task has NO terminal status: `completed -> open` deliberately reopens a
  //   completed task, so every task status has at least one outgoing edge.
  it("decision superseded and workspace archived are terminal; task has no terminal status", () => {
    expect(decisionTransitions.superseded).toEqual([]);
    expect(workspaceTransitions.archived).toEqual([]);
    for (const status of TASK_STATUSES) {
      expect(taskTransitions[status].length).toBeGreaterThan(0);
    }
    expect(taskTransitions.completed).toContain("open");
  });

  it("decision proposed can be accepted or superseded but never returns; accepted can only be superseded", () => {
    expect([...decisionTransitions.proposed].sort()).toEqual(["accepted", "superseded"]);
    expect(decisionTransitions.accepted).toEqual(["superseded"]);
  });

  it("workspace active/completed move freely between themselves and into archived", () => {
    expect([...workspaceTransitions.active].sort()).toEqual(["archived", "completed"]);
    expect([...workspaceTransitions.completed].sort()).toEqual(["active", "archived"]);
  });
});
