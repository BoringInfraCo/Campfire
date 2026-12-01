/**
 * Projection and settlement planning for SES-001 A3 instructions.
 *
 * Pure: the caller supplies already-authorized facts. The sync SQLite service and
 * the async D1 service both call these functions, so there is one derivation.
 * Instruction text only appears in a result when the viewer may read it and it
 * has not been redacted. Nothing here logs, and no error here carries text.
 */
import { Conflict, RateLimited } from "../domain/errors.js";
import type { SessionWatchState } from "../domain/session-watch.js";
import {
  INSTRUCTION_SEND_INTERVAL_MS,
  deriveInstruction,
  INSTRUCTION_FRAMING,
  isInstructionRedactionDue,
  mayReadInstructionText,
  type AgentSessionInstruction,
  type DerivedInstruction,
  type EffectiveControl,
  type InstructionFacts,
} from "../domain/session-instruction.js";
import { boundWatchText } from "../domain/session-watch.js";
import type {
  AgentSessionControlView,
  AgentSessionInstructionDetail,
  AgentSessionInstructionMessage,
  AgentSessionInstructionSummary,
} from "./service.js";

export type HumanNames = ReadonlyMap<string, string>;

function nameOf(names: HumanNames, id: string): string {
  return names.get(id) ?? id;
}

export function projectControlView(control: EffectiveControl, names: HumanNames): AgentSessionControlView {
  return {
    state: control.state,
    controller: { id: control.controllerId, name: nameOf(names, control.controllerId) },
    version: control.version,
    ...(control.since === undefined ? {} : { since: control.since }),
  };
}

export interface SettlementPlan {
  settles: Array<{ id: string; from: AgentSessionInstruction["status"]; reason: NonNullable<DerivedInstruction["reason"]>; at: string }>;
  redactIds: string[];
}

/** Lazy, bounded writes implied by server time and current control: persisted expiry and redaction. */
export function planInstructionSettlement(rows: readonly AgentSessionInstruction[], facts: InstructionFacts): SettlementPlan {
  const settles: SettlementPlan["settles"] = [];
  const redactIds: string[] = [];
  for (const row of rows) {
    const derived = deriveInstruction(row, facts);
    if (derived.changed && derived.reason !== undefined && derived.finalAt !== undefined) {
      settles.push({ id: row.id, from: row.status, reason: derived.reason, at: derived.finalAt });
    }
    if (row.text !== undefined && isInstructionRedactionDue(derived, facts)) redactIds.push(row.id);
  }
  return { settles, redactIds };
}

export interface InstructionViewFacts extends InstructionFacts {
  ownerId: string;
  /** The reading human; undefined for an agent reader. */
  viewerHumanId?: string;
}

function visibleText(row: AgentSessionInstruction, derived: DerivedInstruction, facts: InstructionViewFacts): string | undefined {
  if (row.text === undefined || isInstructionRedactionDue(derived, facts)) return undefined;
  const allowed = mayReadInstructionText(facts.viewerHumanId, {
    ownerId: facts.ownerId,
    senderId: row.senderId,
    controllerId: facts.control.controllerId,
  });
  return allowed ? row.text : undefined;
}

export function projectInstructionSummary(
  row: AgentSessionInstruction,
  facts: InstructionViewFacts,
  names: HumanNames,
): AgentSessionInstructionSummary {
  const derived = deriveInstruction(row, facts);
  const text = visibleText(row, derived, facts);
  const redacted = row.text === undefined || isInstructionRedactionDue(derived, facts);
  return {
    id: row.id,
    seq: row.seq,
    status: derived.status,
    sender: { id: row.senderId, name: nameOf(names, row.senderId) },
    createdAt: row.createdAt,
    ...(text === undefined ? {} : { text }),
    ...(redacted ? { redacted: true as const } : {}),
  };
}

export function projectInstructionDetail(
  row: AgentSessionInstruction,
  facts: InstructionViewFacts,
  names: HumanNames,
): AgentSessionInstructionDetail {
  const derived = deriveInstruction(row, facts);
  return {
    ...projectInstructionSummary(row, facts, names),
    ...(derived.reason === undefined ? {} : { statusReason: derived.reason }),
    controlVersion: row.controlVersion,
    expiresAt: derived.changed && derived.finalAt !== undefined && derived.finalAt < row.expiresAt ? derived.finalAt : row.expiresAt,
    ...(row.decidedAt === undefined ? {} : { decidedAt: row.decidedAt }),
    ...(row.deliveredAt === undefined ? {} : { deliveredAt: row.deliveredAt }),
  };
}

/** The receipt of a submit: no text, so a sender never gets their own text echoed back. */
export function projectInstructionReceipt(row: AgentSessionInstruction, facts: InstructionFacts, names: HumanNames) {
  const derived = deriveInstruction(row, facts);
  return {
    id: row.id,
    seq: row.seq,
    status: derived.status,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    sender: { id: row.senderId, name: nameOf(names, row.senderId) },
    controlVersion: row.controlVersion,
  };
}

export function countPending(rows: readonly AgentSessionInstruction[], facts: InstructionFacts): number {
  let count = 0;
  for (const row of rows) if (deriveInstruction(row, facts).status === "pending") count += 1;
  return count;
}

/** Accepted, still live and still holding text: what the targeted agent may fetch. */
export function deliverableInstructions(rows: readonly AgentSessionInstruction[], facts: InstructionFacts): AgentSessionInstruction[] {
  return rows.filter((row) => {
    if (row.text === undefined) return false;
    const derived = deriveInstruction(row, facts);
    return derived.status === "accepted" && !isInstructionRedactionDue(derived, facts);
  });
}

export function projectInstructionMessage(row: AgentSessionInstruction, names: HumanNames): AgentSessionInstructionMessage {
  const from = boundWatchText(nameOf(names, row.senderId)) || row.senderId;
  return {
    id: row.id,
    seq: row.seq,
    from: { id: row.senderId, name: from },
    text: row.text ?? "",
    framing: INSTRUCTION_FRAMING(from),
    ...(row.decidedAt === undefined ? {} : { acceptedAt: row.decidedAt }),
  };
}

export interface SessionAccess {
  session: import("../domain/types.js").AgentSession;
  share: import("../domain/session-watch.js").AgentSessionShare | undefined;
  shareActive: boolean;
  isOwner: boolean;
}

export interface InstructionContext {
  control: import("../domain/session-instruction.js").AgentSessionControl | undefined;
  effective: EffectiveControl;
  facts: InstructionFacts;
}

export interface SettledInstructions {
  context: InstructionContext;
  /** Rows still open after lazy settlement (not final, or still holding text). */
  open: AgentSessionInstruction[];
}

export const INSTRUCTION_WRITE_ATTEMPTS = 3;

export function countLive(rows: readonly AgentSessionInstruction[], facts: InstructionFacts): number {
  let count = 0;
  for (const row of rows) {
    const status = deriveInstruction(row, facts).status;
    if (status === "pending" || status === "accepted") count += 1;
  }
  return count;
}

/** A guard lost in the same statement (hand-off, unshare, cap, interval) or a concurrent duplicate. */
export function isLostInstructionRace(error: unknown): boolean {
  if (!(error instanceof Conflict)) return false;
  const code = error.details?.recoveryCode;
  return code === "revision_mismatch" || code === "instruction_request_exists";
}

// Every error below names a reason code and, at most, the controller. None carries instruction text.
export function instructionRequestConflict(): Conflict {
  return new Conflict("This requestId was already used with a different instruction", {
    field: "requestId",
    reason: "request_id_reused",
    recovery: "Retry the same text with this requestId, or use a new requestId.",
  });
}

export function controlVersionMismatch(currentVersion: number): Conflict {
  return new Conflict("Control changed since the version you read", {
    reason: "control_version_mismatch",
    controlVersion: currentVersion,
  });
}

export function notController(control: EffectiveControl, names: HumanNames): Conflict {
  return new Conflict("Only the session's current controller may send instructions", {
    reason: "not_controller",
    controller: { id: control.controllerId, name: names.get(control.controllerId) ?? control.controllerId },
    controlVersion: control.version,
  });
}

export function sessionNotLive(watchState: SessionWatchState, shared: boolean): Conflict {
  return new Conflict("The session is not live and shared", { reason: "session_not_live", watchState, shared });
}

export function sendTooSoon(): RateLimited {
  return new RateLimited("Instructions may be sent once every 10 seconds per session", {
    reason: "send_interval",
    retryAfterMs: INSTRUCTION_SEND_INTERVAL_MS,
  });
}

export function instructionLimit(reason: "stored_limit" | "pending_limit"): Conflict {
  return new Conflict(
    reason === "stored_limit" ? "This session has reached its instruction limit" : "Too many instructions are waiting",
    { reason },
  );
}

export function sessionBusy(): Conflict {
  return new Conflict("The session changed while this was being written; read the watch and retry", {
    reason: "session_busy",
  });
}

/** The one text-free provenance record for a control change (section 21.3). */
export function controlContribution(target: string | undefined, version: number): Record<string, unknown> {
  return target === undefined
    ? { control: "revoked", version }
    : { control: "granted", controllerHumanId: target, version };
}
