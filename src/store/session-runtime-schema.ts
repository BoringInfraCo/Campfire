import type Database from "better-sqlite3";

/**
 * SES-001 session attachment and operational reports.
 *
 * SQLite applies this as schema version 11, guarded so a fresh `schema.sql`
 * that already has the column does not fail the ALTER. D1 migration
 * `migrations/0012_agent_session_runtime.sql` is the same change for a
 * database created from `0001`. Runtime rows are not part of a publication
 * snapshot.
 */

export const SESSION_TASK_COLUMN_SQL =
  "ALTER TABLE agent_sessions ADD COLUMN task_id TEXT";

export const SESSION_RUNTIME_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS agent_session_runtime_reports (
  session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  state TEXT NOT NULL,
  origin TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  reported_at TEXT NOT NULL,
  expires_at TEXT,
  exit_code INTEGER,
  failure_kind TEXT
);
CREATE INDEX IF NOT EXISTS idx_session_runtime_workspace
  ON agent_session_runtime_reports(workspace_id, reported_at);
`.trim();

/** Identical to migrations/0019. The only device mirror column hosted D1 holds. */
export const SESSION_OBSERVED_TITLE_COLUMN_SQL = "ALTER TABLE agent_sessions ADD COLUMN observed_title TEXT";

const OBSERVATION_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["external_key", "ALTER TABLE agent_sessions ADD COLUMN external_key TEXT"],
  ["observed_title", SESSION_OBSERVED_TITLE_COLUMN_SQL],
  ["folder_name", "ALTER TABLE agent_sessions ADD COLUMN folder_name TEXT"],
];

const SESSION_EXTERNAL_KEY_INDEX_SQL =
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_sessions_external_key ON agent_sessions(external_key)";

/**
 * Local counterpart of the device session mirror. Idempotent and unversioned
 * like migrations 0013-0018: the published schema version must not change, so a
 * deployed Worker and an older CLI keep reading this database and its
 * publications. Both changes commit together under one write lock, so a second
 * process opening the same database cannot observe half of them.
 */
export function ensureDeviceSessionMirror(db: Database.Database): void {
  if (!needsDeviceSessionMirror(db)) return;
  db.transaction(() => {
    ensureSessionObservationColumns(db);
    relaxRuntimeReportTaskId(db);
  }).immediate();
}

function needsDeviceSessionMirror(db: Database.Database): boolean {
  const columns = db.prepare("PRAGMA table_info(agent_sessions)").all() as Array<{ name: string }>;
  const index = db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'index' AND name = 'idx_agent_sessions_external_key'")
    .get();
  return (
    OBSERVATION_COLUMNS.some(([name]) => !columns.some((column) => column.name === name)) ||
    index === undefined ||
    runtimeTaskIdIsRequired(db)
  );
}

function runtimeTaskIdIsRequired(db: Database.Database): boolean {
  const columns = db.prepare("PRAGMA table_info(agent_session_runtime_reports)").all() as Array<{
    name: string;
    notnull: number;
  }>;
  return columns.some((column) => column.name === "task_id" && column.notnull !== 0);
}

/** Idempotent columns for a local device mirror. folder_name is a basename only. */
function ensureSessionObservationColumns(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(agent_sessions)").all() as Array<{ name: string }>;
  for (const [name, sql] of OBSERVATION_COLUMNS) {
    if (!columns.some((column) => column.name === name)) {
      db.exec(sql);
    }
  }
  db.exec(SESSION_EXTERNAL_KEY_INDEX_SQL);
}

/**
 * Device reports have no task. SQLite cannot drop NOT NULL in place, so the
 * table is rebuilt once. Existing task ids are copied.
 */
function relaxRuntimeReportTaskId(db: Database.Database): void {
  if (!runtimeTaskIdIsRequired(db)) return;
  db.exec(`
    CREATE TABLE agent_session_runtime_reports_v12 (
      session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id),
      workspace_id TEXT NOT NULL REFERENCES workspaces(id),
      task_id TEXT REFERENCES tasks(id),
      state TEXT NOT NULL,
      origin TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      reported_at TEXT NOT NULL,
      expires_at TEXT,
      exit_code INTEGER,
      failure_kind TEXT
    );
    INSERT INTO agent_session_runtime_reports_v12 (
      session_id, workspace_id, task_id, state, origin, sequence, reported_at, expires_at, exit_code, failure_kind
    )
    SELECT session_id, workspace_id, task_id, state, origin, sequence, reported_at, expires_at, exit_code, failure_kind
    FROM agent_session_runtime_reports;
    DROP TABLE agent_session_runtime_reports;
    ALTER TABLE agent_session_runtime_reports_v12 RENAME TO agent_session_runtime_reports;
    CREATE INDEX IF NOT EXISTS idx_session_runtime_workspace
      ON agent_session_runtime_reports(workspace_id, reported_at);
  `);
}
