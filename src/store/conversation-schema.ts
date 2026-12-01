/**
 * Workspace conversation tables, shared verbatim by local migrations and the
 * Worker bundle (pattern: correction-schema.ts / record-history-schema.ts).
 *
 * Conversation is not a work mutation: a message never becomes a contribution,
 * domain event or publication row, so the activity audit feed stays about
 * durable work state. Messages are append-only and live with the workspace
 * (workspace deletion cascades through the workspaces FK). A message carries at
 * most four references; the closed reference kinds are also a CHECK here.
 * `request_id` is the send idempotency key, unique per workspace and author, so
 * a replay returns the original message and a changed text conflicts. The index
 * is partial because a NULL request_id row is not an idempotent send.
 */
export const CONVERSATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspace_messages (
  id                    TEXT PRIMARY KEY,
  workspace_id          TEXT NOT NULL REFERENCES workspaces(id),
  text                  TEXT NOT NULL,
  request_id            TEXT,
  created_by_actor_id   TEXT NOT NULL,
  created_by_actor_type TEXT NOT NULL,
  agent_session_id      TEXT REFERENCES agent_sessions(id),
  created_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_messages_workspace
  ON workspace_messages(workspace_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_messages_request
  ON workspace_messages(workspace_id, created_by_actor_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS workspace_message_references (
  id         TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES workspace_messages(id),
  kind       TEXT NOT NULL CHECK (kind IN ('task', 'decision', 'finding', 'artifact', 'agent_session')),
  ref_id     TEXT NOT NULL,
  title      TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_message_references_message
  ON workspace_message_references(message_id);
`.trim();
