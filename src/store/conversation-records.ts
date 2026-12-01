/**
 * Workspace conversation row mapping and statements shared by SQLite and D1
 * (pattern: correction-records.ts).
 *
 * Conversation is not a work mutation: these tables never feed contributions,
 * domain events or publication rows. Messages are append-only; the request
 * unique index is the idempotency lock, and the service maps a lost insert to a
 * replay or a typed conflict, so the store raises the raw constraint error.
 */
import type { ActorType, MessageReference, MessageReferenceKind, WorkspaceMessage } from "../domain/types.js";

export interface WorkspaceMessageRow {
  id: string;
  workspace_id: string;
  text: string;
  request_id: string | null;
  created_by_actor_id: string;
  created_by_actor_type: string;
  agent_session_id: string | null;
  created_at: string;
}

export interface MessageReferenceRow {
  id: string;
  message_id: string;
  kind: string;
  ref_id: string;
  title: string | null;
  created_at: string;
}

export function mapWorkspaceMessage(row: WorkspaceMessageRow): WorkspaceMessage {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    text: row.text,
    ...(row.request_id ? { requestId: row.request_id } : {}),
    createdBy: { actorId: row.created_by_actor_id, actorType: row.created_by_actor_type as ActorType },
    ...(row.agent_session_id ? { agentSessionId: row.agent_session_id } : {}),
    createdAt: row.created_at,
  };
}

export function mapMessageReference(row: MessageReferenceRow): MessageReference {
  return {
    id: row.id,
    messageId: row.message_id,
    kind: row.kind as MessageReferenceKind,
    refId: row.ref_id,
    ...(row.title ? { title: row.title } : {}),
    createdAt: row.created_at,
  };
}

export const INSERT_WORKSPACE_MESSAGE_SQL = `INSERT INTO workspace_messages (
  id, workspace_id, text, request_id, created_by_actor_id, created_by_actor_type, agent_session_id, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

export function workspaceMessageInsertParams(message: WorkspaceMessage): unknown[] {
  return [
    message.id,
    message.workspaceId,
    message.text,
    message.requestId ?? null,
    message.createdBy.actorId,
    message.createdBy.actorType,
    message.agentSessionId ?? null,
    message.createdAt,
  ];
}

export const INSERT_MESSAGE_REFERENCE_SQL = `INSERT INTO workspace_message_references (
  id, message_id, kind, ref_id, title, created_at
) VALUES (?, ?, ?, ?, ?, ?)`;

export function messageReferenceInsertParams(reference: MessageReference): unknown[] {
  return [
    reference.id,
    reference.messageId,
    reference.kind,
    reference.refId,
    reference.title ?? null,
    reference.createdAt,
  ];
}

/**
 * True only for a lost idempotent-send race on the request index. A message id
 * collision is a different failure and propagates untouched.
 */
export function isMessageRequestConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  const constraint = code.startsWith("SQLITE_CONSTRAINT") || /unique constraint failed/i.test(message);
  if (!constraint) return false;
  return /workspace_messages/i.test(message) && /request_id|idx_workspace_messages_request/i.test(message);
}
