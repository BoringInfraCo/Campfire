-- Workspace conversation: bounded plain-text messages between the people and
-- agents of one workspace, with at most four closed-kind references to shared
-- records in the same workspace. Conversation is not a work mutation: messages
-- never become contributions, domain events or publication rows, so the
-- activity audit feed stays about durable work state. Append-only in v1; no
-- edit and no delete. Messages live with the workspace (workspace deletion
-- cascades through the workspaces FK). request_id is the send idempotency key,
-- unique per workspace and author, so a replay returns the original message and
-- a changed text conflicts. Additive and idempotent.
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
