import type {
  AgentSessionControl,
  AgentSessionInstruction,
  InstructionReason,
  InstructionStatus,
} from "../domain/session-instruction.js";
import type { NewAgentSessionInstruction } from "./store.js";

/**
 * Bundled counterpart of migrations/0017_agent_session_instructions.sql.
 * SQLite gets it from ensureAgentSessionInstructions, D1 from migrateD1. Operational
 * tables only: instruction text never reaches a contribution, event, log or snapshot.
 */
export const V17_SQL = `
CREATE TABLE IF NOT EXISTS agent_session_control (
  session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  controller_human_id TEXT REFERENCES humans(id),
  version INTEGER NOT NULL CHECK (version >= 0),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_session_instructions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  sender_id TEXT NOT NULL REFERENCES humans(id),
  control_version INTEGER NOT NULL CHECK (control_version >= 0),
  request_id TEXT NOT NULL,
  body_digest TEXT NOT NULL,
  text TEXT,
  text_bytes INTEGER NOT NULL CHECK (text_bytes >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'delivered', 'expired')),
  status_reason TEXT CHECK (status_reason IS NULL OR status_reason IN (
    'owner_instruction', 'auto_accepted', 'accepted_by_owner', 'declined_by_owner', 'expired_pending',
    'expired_accepted', 'control_changed', 'delegate_gone', 'session_ended', 'unshared'
  )),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  delivered_at TEXT,
  redacted_at TEXT,
  UNIQUE (session_id, seq),
  UNIQUE (session_id, sender_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_session_instructions_status
  ON agent_session_instructions(workspace_id, session_id, status, seq);
`.trim();

export interface AgentSessionControlRow {
  session_id: string;
  workspace_id: string;
  controller_human_id: string | null;
  version: number | bigint;
  updated_by: string;
  updated_at: string;
}

export interface AgentSessionInstructionRow {
  id: string;
  session_id: string;
  workspace_id: string;
  seq: number | bigint;
  sender_id: string;
  control_version: number | bigint;
  request_id: string;
  body_digest: string;
  text: string | null;
  text_bytes: number | bigint;
  status: string;
  status_reason: string | null;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
  decided_by: string | null;
  delivered_at: string | null;
  redacted_at: string | null;
}

export function mapControl(row: AgentSessionControlRow): AgentSessionControl {
  return {
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    ...(row.controller_human_id === null ? {} : { controllerHumanId: row.controller_human_id }),
    version: Number(row.version),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export function mapInstruction(row: AgentSessionInstructionRow): AgentSessionInstruction {
  return {
    id: row.id,
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    seq: Number(row.seq),
    senderId: row.sender_id,
    controlVersion: Number(row.control_version),
    requestId: row.request_id,
    bodyDigest: row.body_digest,
    ...(row.text === null ? {} : { text: row.text }),
    textBytes: Number(row.text_bytes),
    status: row.status as InstructionStatus,
    ...(row.status_reason === null ? {} : { statusReason: row.status_reason as InstructionReason }),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ...(row.decided_at === null ? {} : { decidedAt: row.decided_at }),
    ...(row.decided_by === null ? {} : { decidedBy: row.decided_by }),
    ...(row.delivered_at === null ? {} : { deliveredAt: row.delivered_at }),
    ...(row.redacted_at === null ? {} : { redactedAt: row.redacted_at }),
  };
}

/** Guarded INSERT: seq is assigned in SQL; every precondition is part of the WHERE so a lost race inserts nothing. */
export const INSERT_INSTRUCTION_SQL = `
INSERT INTO agent_session_instructions (
  id, session_id, workspace_id, seq, sender_id, control_version, request_id, body_digest, text, text_bytes,
  status, status_reason, created_at, expires_at, decided_at, decided_by
)
SELECT ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM agent_session_instructions WHERE session_id = ?),
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
WHERE EXISTS (SELECT 1 FROM agent_session_shares WHERE session_id = ? AND revoked_at IS NULL)
  AND (SELECT ended_at FROM agent_sessions WHERE id = ?) IS NULL
  AND COALESCE((SELECT version FROM agent_session_control WHERE session_id = ?), 0) = ?
  AND (SELECT COUNT(*) FROM agent_session_instructions WHERE session_id = ?) < ?
  AND (SELECT COUNT(*) FROM agent_session_instructions WHERE session_id = ? AND status = 'pending' AND expires_at > ?) < ?
  AND NOT EXISTS (SELECT 1 FROM agent_session_instructions WHERE session_id = ? AND sender_id = ? AND created_at > ?)`.trim();

export function isInstructionRequestConflict(error: unknown): boolean {
  return uniqueFailure(error, /agent_session_instructions\.request_id/);
}

export function isInstructionSeqConflict(error: unknown): boolean {
  return uniqueFailure(error, /agent_session_instructions\.seq\b/);
}

function uniqueFailure(error: unknown, columns: RegExp): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  const constraint = code.startsWith("SQLITE_CONSTRAINT") || /unique constraint failed/i.test(message);
  return constraint && columns.test(message);
}

export function insertInstructionParams(input: NewAgentSessionInstruction): unknown[] {
  return [
    input.id, input.sessionId, input.workspaceId, input.sessionId,
    input.senderId, input.controlVersion, input.requestId, input.bodyDigest, input.text, input.textBytes,
    input.status, input.statusReason ?? null, input.createdAt, input.expiresAt, input.decidedAt ?? null, input.decidedBy ?? null,
    input.sessionId, input.sessionId, input.sessionId, input.controlVersion,
    input.sessionId, input.guards.maxStored,
    input.sessionId, input.guards.now, input.guards.maxPending,
    input.sessionId, input.senderId, input.guards.sendWindowStart,
  ];
}

export const SET_CONTROL_SQL = `
INSERT INTO agent_session_control (session_id, workspace_id, controller_human_id, version, updated_by, updated_at)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(session_id) DO UPDATE SET
  controller_human_id = excluded.controller_human_id, version = excluded.version,
  updated_by = excluded.updated_by, updated_at = excluded.updated_at
WHERE agent_session_control.version = ?`.trim();

export function setControlParams(control: {
  sessionId: string;
  workspaceId: string;
  controllerHumanId: string | null;
  expectedVersion: number;
  version: number;
  updatedBy: string;
  updatedAt: string;
}): unknown[] {
  return [
    control.sessionId, control.workspaceId, control.controllerHumanId, control.version, control.updatedBy, control.updatedAt,
    control.expectedVersion,
  ];
}

/** Final-state time for a lazily persisted expiry is the earlier of the stored expiry and `at`. */
export const SETTLE_INSTRUCTION_SQL =
  "UPDATE agent_session_instructions SET status = 'expired', status_reason = ?, expires_at = MIN(expires_at, ?) WHERE id = ? AND status = ?";

export const REDACT_INSTRUCTION_SQL =
  "UPDATE agent_session_instructions SET text = NULL, redacted_at = ? WHERE id = ? AND text IS NOT NULL";

export const DECIDE_ACCEPT_SQL =
  "UPDATE agent_session_instructions SET status = 'accepted', status_reason = 'accepted_by_owner', decided_at = ?, decided_by = ?, expires_at = ? WHERE id = ? AND status = 'pending' AND expires_at > ?";

export const DECIDE_DECLINE_SQL =
  "UPDATE agent_session_instructions SET status = 'declined', status_reason = 'declined_by_owner', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending' AND expires_at > ?";

export const EXPIRE_OPEN_INSTRUCTIONS_SQL =
  "UPDATE agent_session_instructions SET status = 'expired', status_reason = ?, expires_at = MIN(expires_at, ?) WHERE session_id = ? AND status IN ('pending', 'accepted')";

export const REDACT_ALL_INSTRUCTIONS_SQL =
  "UPDATE agent_session_instructions SET text = NULL, redacted_at = ? WHERE session_id = ? AND text IS NOT NULL";

export function deliverInstructionsSql(count: number): string {
  return `UPDATE agent_session_instructions SET status = 'delivered', delivered_at = ?
WHERE id IN (${Array.from({ length: count }, () => "?").join(", ")}) AND status = 'accepted' AND expires_at > ?
RETURNING *`;
}

export const SELECT_OPEN_INSTRUCTIONS_SQL =
  "SELECT * FROM agent_session_instructions WHERE session_id = ? AND (status IN ('pending', 'accepted') OR text IS NOT NULL) ORDER BY seq LIMIT ?";
