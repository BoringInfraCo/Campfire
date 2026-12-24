import Database from "better-sqlite3";
import { applyMigrations } from "./migrations.js";
import type { GithubRepo } from "../integrations/github-read.js";

export interface WorkspaceGithubBinding extends GithubRepo {
  workspaceId: string;
  boundAt: string;
}

function open(databasePath: string): Database.Database {
  const db = new Database(databasePath);
  applyMigrations(db);
  return db;
}

export function workspaceExists(databasePath: string, workspaceId: string): boolean {
  const db = open(databasePath);
  try {
    const row = db.prepare("SELECT id FROM workspaces WHERE id = ?").get(workspaceId) as { id: string } | undefined;
    return row !== undefined;
  } finally {
    db.close();
  }
}

export function readWorkspaceGithubBinding(databasePath: string, workspaceId: string): WorkspaceGithubBinding | undefined {
  const db = open(databasePath);
  try {
    const row = db.prepare(
      "SELECT workspace_id, repository_name, repository_id, default_branch, bound_at FROM workspace_github_repos WHERE workspace_id = ?",
    ).get(workspaceId) as
      | { workspace_id: string; repository_name: string; repository_id: string; default_branch: string; bound_at: string }
      | undefined;
    if (row === undefined) return undefined;
    return {
      workspaceId: row.workspace_id,
      repository: row.repository_name,
      repositoryId: row.repository_id,
      defaultBranch: row.default_branch,
      boundAt: row.bound_at,
    };
  } finally {
    db.close();
  }
}

export function writeWorkspaceGithubBinding(
  databasePath: string,
  workspaceId: string,
  repo: GithubRepo,
  boundAt: string = new Date().toISOString(),
): WorkspaceGithubBinding {
  const db = open(databasePath);
  try {
    db.prepare(
      `INSERT INTO workspace_github_repos (workspace_id, repository_name, repository_id, default_branch, bound_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         repository_name = excluded.repository_name,
         repository_id = excluded.repository_id,
         default_branch = excluded.default_branch,
         bound_at = excluded.bound_at`,
    ).run(workspaceId, repo.repository, repo.repositoryId, repo.defaultBranch, boundAt);
    return { workspaceId, ...repo, boundAt };
  } finally {
    db.close();
  }
}

export function deleteWorkspaceGithubBinding(databasePath: string, workspaceId: string): boolean {
  const db = open(databasePath);
  try {
    const result = db.prepare("DELETE FROM workspace_github_repos WHERE workspace_id = ?").run(workspaceId);
    return result.changes > 0;
  } finally {
    db.close();
  }
}
