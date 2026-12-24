/**
 * Local workspace-to-repo binding. No GitHub credential is stored.
 * Additive and unversioned: the published schema version stays put.
 */
export const WORKSPACE_GITHUB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspace_github_repos (
  workspace_id     TEXT PRIMARY KEY,
  repository_name  TEXT NOT NULL,
  repository_id    TEXT NOT NULL,
  default_branch   TEXT NOT NULL,
  bound_at         TEXT NOT NULL
);
`.trim();
