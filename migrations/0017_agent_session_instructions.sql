-- SES-001 A3 (Cycle 3): attributed instructions and control hand-off. Operational tables only:
-- instruction text never becomes a contribution, domain event, activity line, attention item or
-- publication row. agent_session_control holds one row per session (NULL controller = the owner).
-- text is set to NULL (redacted_at set) 7 days after a final state, 24 hours after the session ends
-- and on unshare; status_reason is a fixed code, never free text. Additive and idempotent.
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
