/**
 * Authorization boundary.
 *
 * Authorization happens before retrieval: state must be filtered before it
 * crosses the Campfire boundary (AGENTS.md invariant 4). Sprint 001 uses
 * workspace membership plus simple roles; the interface is intentionally
 * broader than the current policy so the boundary stays real.
 */
import type { ActorRef } from "../domain/types.js";

export type Operation =
  | "workspace:list"
  | "workspace:read"
  | "workspace:write"
  | "workspace:join"
  | "participant:add"
  | "goal:create"
  | "goal:update"
  | "finding:create"
  | "finding:update"
  | "decision:create"
  | "decision:update"
  | "task:create"
  | "task:update"
  | "artifact:attach"
  | "message:create"
  | "activity:read"
  | "session:register"
  | "session:report"
  | "session:end"
  | "session:share"
  | "session:attach"
  | "session:instruct"
  | "session:control"
  | "invite:create"
  | "action:propose"
  | "action:review"
  | "action:reserve"
  | "action:report";

/** The acting participant for a single request. */
export interface ActorContext {
  actor: ActorRef;
  /** Set when the request is executed through a registered agent session. */
  agentSessionId?: string;
}

export interface AuthorizationDecision {
  allow: boolean;
  reason: string;
}

export interface Authorizer {
  /**
   * Throws `Unauthorized` / `ParticipantRequired` when the actor may not
   * perform `operation` in `workspaceId`. Returns normally when allowed.
   */
  assertAllowed(ctx: ActorContext, operation: Operation, workspaceId?: string): void;

  /**
   * Boolean form of `assertAllowed` for projections that must label attention
   * without throwing. Evaluates the same policy and never logs, so a context
   * read does not emit authz noise (Sprint 008).
   */
  canAct(ctx: ActorContext, operation: Operation, workspaceId?: string): boolean;
}
