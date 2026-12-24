/**
 * Sprint 001 authorization policy.
 *
 * Membership is per workspace and per actor identity. Humans and agents are
 * distinct principals: an agent does not inherit its human owner's
 * participation or role (AGENTS.md invariant 2). Authorization is evaluated
 * here, before any state is retrieved across the Campfire boundary
 * (AGENTS.md invariant 4).
 */
import type { Authorizer, Operation, ActorContext } from "./authorization.js";
import type { CampfireStore } from "../store/store.js";
import {
  ActorNotFound,
  ParticipantRequired,
  SessionNotFound,
  Unauthorized,
  WorkspaceNotFound,
} from "../domain/errors.js";

const VIEWER_WRITE_OPERATIONS: ReadonlySet<Operation> = new Set<Operation>([
  "workspace:write",
  "goal:create",
  "goal:update",
  "finding:create",
  "finding:update",
  "decision:create",
  "decision:update",
  "task:create",
  "task:update",
  "artifact:attach",
  "message:create",
  "participant:add",
  "action:propose",
  "action:review",
  "action:reserve",
  "action:report",
  "session:report",
  // A local observed session may be attached to another workspace by its owning human.
  "session:attach",
  // SES-001 A3: a viewer-role human may watch but never instruct or hand off control.
  "session:instruct",
  "session:control",
]);

function logAuthz(entry: {
  allow: boolean;
  actorId: string;
  operation: Operation;
  workspaceId?: string;
  reason?: string;
}): void {
  // The human at a terminal gets the Campfire receipt, not a machine trace.
  // Redirected stderr still records the decision for operators and tests.
  if (process.stderr.isTTY === true) return;
  process.stderr.write(`${JSON.stringify({ event: "authz", ...entry })}\n`);
}

export function createSimpleAuthorizer(store: CampfireStore): Authorizer {
  return {
    assertAllowed(ctx: ActorContext, operation: Operation, workspaceId?: string): void {
      try {
        evaluate(store, ctx, operation, workspaceId);
        logAuthz({ allow: true, actorId: ctx.actor.actorId, operation, workspaceId });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        logAuthz({
          allow: false,
          actorId: ctx.actor.actorId,
          operation,
          workspaceId,
          reason,
        });
        throw error;
      }
    },

    canAct(ctx: ActorContext, operation: Operation, workspaceId?: string): boolean {
      try {
        evaluate(store, ctx, operation, workspaceId);
        return true;
      } catch {
        // Boolean projection helper: no logAuthz entry, no thrown error. A
        // context read must not emit authorization noise (Sprint 008).
        return false;
      }
    },
  };
}

function evaluate(
  store: CampfireStore,
  ctx: ActorContext,
  operation: Operation,
  workspaceId: string | undefined,
): void {
  const { actor } = ctx;

  const identity = actor.actorType === "human" ? store.getHuman(actor.actorId) : store.getAgent(actor.actorId);
  if (identity === undefined) {
    throw new ActorNotFound(actor.actorId);
  }

  if (ctx.agentSessionId !== undefined) {
    const session = store.getAgentSession(ctx.agentSessionId);
    if (session === undefined) {
      throw new SessionNotFound(ctx.agentSessionId);
    }
    if (session.agentId !== actor.actorId) {
      throw new Unauthorized(
        `Agent session ${ctx.agentSessionId} does not belong to actor ${actor.actorId}`,
      );
    }
    // Ended sessions can no longer authorize work. Check before any
    // workspace-scoped decision so a stale session cannot cross the boundary
    // (AGENTS.md invariant 4).
    if (session.endedAt !== undefined) {
      throw new Unauthorized(`Agent session ${ctx.agentSessionId} has ended`);
    }
    if (workspaceId !== undefined && session.workspaceId !== workspaceId) {
      throw new Unauthorized(
        `Agent session ${ctx.agentSessionId} belongs to workspace ${session.workspaceId}, not ${workspaceId}`,
      );
    }
  }

  if (operation === "workspace:list") {
    return;
  }

  const targetWorkspaceId = workspaceId ?? "";

  if (operation === "workspace:join") {
    // Invite consumption is enforced in the service so this policy stays small:
    // actor exists (above) and the workspace exists. Same-team is not enough.
    const workspace = store.getWorkspace(targetWorkspaceId);
    if (workspace === undefined) {
      throw new WorkspaceNotFound(targetWorkspaceId);
    }
    return;
  }

  if ((operation === "session:instruct" || operation === "session:control") && actor.actorType !== "human") {
    // A3 section 21.3: instructions and control hand-off are humans only. An agent never sends or grants them.
    throw new Unauthorized("Only a human may send instructions or change control of an agent session");
  }

  if (operation === "session:share" && actor.actorType !== "human") {
    // A2 section 20.3: sharing is the owning human's decision; an agent cannot make it.
    throw new Unauthorized("Only the owning human may share or unshare an agent session");
  }

  if (operation === "session:attach" && actor.actorType !== "human") {
    throw new Unauthorized("Only the owning human may attach an observed agent session");
  }

  if (operation === "session:register" || operation === "session:report") {
    if (actor.actorType !== "agent") {
      throw new Unauthorized("Only agent identities may register or report an agent session");
    }
    if (store.getWorkspace(targetWorkspaceId) === undefined) {
      throw new WorkspaceNotFound(targetWorkspaceId);
    }
    if (store.getParticipant(targetWorkspaceId, actor) === undefined) {
      throw new ParticipantRequired(
        `Actor ${actor.actorId} is not a participant of workspace ${targetWorkspaceId}`,
      );
    }
    return;
  }

  const participant = store.getParticipant(targetWorkspaceId, actor);
  // Distinguish "workspace does not exist" from "not a participant". Only
  // existence is checked here; no workspace state is returned before the
  // authorization decision (AGENTS.md invariant 4).
  if (participant === undefined && store.getWorkspace(targetWorkspaceId) === undefined) {
    throw new WorkspaceNotFound(targetWorkspaceId);
  }
  if (participant === undefined) {
    throw new ParticipantRequired(
      `Actor ${actor.actorId} is not a participant of workspace ${targetWorkspaceId}`,
    );
  }

  if (operation === "invite:create") {
    if (participant.role !== "owner" && participant.role !== "member") {
      throw new Unauthorized(
        `Role ${participant.role} may not invite to workspace ${targetWorkspaceId}`,
      );
    }
    return;
  }

  if (participant.role === "viewer" && VIEWER_WRITE_OPERATIONS.has(operation)) {
    throw new Unauthorized(
      `Viewer ${actor.actorId} may not perform ${operation} in workspace ${targetWorkspaceId}`,
    );
  }
}
