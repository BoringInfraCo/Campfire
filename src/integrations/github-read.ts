/**
 * Read-only GitHub access through the local `gh` login.
 *
 * Campfire never stores or prints a GitHub token. `gh` owns the credential.
 * Repo names are validated before any process is started, and every call uses
 * argv, never a shell.
 */
import { spawnSync } from "node:child_process";

export const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const GITHUB_PULL_LIMIT = 20;
export const GITHUB_CHECK_LIMIT = 30;

export interface GithubStatus {
  connected: boolean;
  login?: string;
  scopes: string[];
  reason?: string;
}

export interface GithubRepo {
  repository: string;
  repositoryId: string;
  defaultBranch: string;
}

export interface GithubPull {
  number: number;
  title: string;
  author: string;
  url: string;
  headSha: string;
  checkState: string;
}

export interface GithubCheck {
  name: string;
  status: string;
  conclusion: string;
  url: string;
}

export class GithubReadError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function assertGithubRepo(repo: string): string {
  const trimmed = repo.trim();
  if (!GITHUB_REPO_RE.test(trimmed)) {
    throw new GithubReadError("invalid_repo", "Repository must look like owner/name.");
  }
  return trimmed;
}

export function ghBinary(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CAMPFIRE_GH_BIN?.trim();
  return configured && configured.length > 0 ? configured : "gh";
}

function redact(text: string): string {
  return text
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, "[redacted]")
    .replace(/Token:\s+\S+/gi, "Token: [redacted]");
}

export function runGh(args: string[], env: NodeJS.ProcessEnv = process.env): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(ghBinary(env), args, {
    encoding: "utf8",
    timeout: 20_000,
    env,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error && (result.error as NodeJS.ErrnoException).code === "ENOENT") {
    throw new GithubReadError("gh_missing", "GitHub CLI (gh) is not installed on this Mac.");
  }
  if (result.error) {
    throw new GithubReadError("gh_failed", redact(result.error.message));
  }
  return {
    status: result.status ?? 1,
    stdout: redact(result.stdout ?? ""),
    stderr: redact(result.stderr ?? ""),
  };
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new GithubReadError("gh_failed", `GitHub returned unreadable ${label}.`);
  }
}

export function readGithubStatus(env: NodeJS.ProcessEnv = process.env): GithubStatus {
  let auth;
  try {
    auth = runGh(["auth", "status", "--hostname", "github.com"], env);
  } catch (error) {
    if (error instanceof GithubReadError && error.code === "gh_missing") {
      return { connected: false, scopes: [], reason: error.message };
    }
    throw error;
  }
  if (auth.status !== 0) {
    return { connected: false, scopes: [], reason: "GitHub CLI is not logged in." };
  }
  const user = runGh(["api", "user"], env);
  if (user.status !== 0) {
    return { connected: false, scopes: [], reason: "GitHub CLI is not logged in." };
  }
  const body = parseJson(user.stdout, "user");
  const login = typeof body === "object" && body !== null && "login" in body && typeof body.login === "string"
    ? body.login
    : undefined;
  if (login === undefined || login.length === 0) {
    return { connected: false, scopes: [], reason: "GitHub did not return a login." };
  }
  const scopes = [...auth.stderr.matchAll(/'([^']+)'/g)].map((match) => match[1]!);
  const scopeLine = /Token scopes:\s*(.+)/i.exec(auth.stderr + "\n" + auth.stdout);
  const parsedScopes = scopeLine
    ? scopeLine[1]!.split(",").map((item) => item.replace(/['\s]/g, "")).filter(Boolean)
    : scopes;
  return { connected: true, login, scopes: parsedScopes };
}

export function requireGithubConnected(env: NodeJS.ProcessEnv = process.env): GithubStatus {
  const status = readGithubStatus(env);
  if (!status.connected) {
    throw new GithubReadError("gh_logged_out", status.reason ?? "GitHub CLI is not logged in.");
  }
  return status;
}

export function readGithubRepo(repo: string, env: NodeJS.ProcessEnv = process.env): GithubRepo {
  const repository = assertGithubRepo(repo);
  requireGithubConnected(env);
  const result = runGh(["api", `repos/${repository}`], env);
  if (result.status !== 0) {
    throw new GithubReadError("repo_unreadable", `GitHub could not read ${repository}.`);
  }
  const body = parseJson(result.stdout, "repository");
  if (typeof body !== "object" || body === null) {
    throw new GithubReadError("repo_unreadable", `GitHub could not read ${repository}.`);
  }
  const record = body as Record<string, unknown>;
  const id = record.id;
  const defaultBranch = record.default_branch;
  if ((typeof id !== "number" && typeof id !== "string") || typeof defaultBranch !== "string" || defaultBranch.length === 0) {
    throw new GithubReadError("repo_unreadable", `GitHub could not read ${repository}.`);
  }
  return { repository, repositoryId: String(id), defaultBranch };
}

function checkStateFromRollup(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return "unknown";
  const conclusions = value.map((item) => {
    if (typeof item !== "object" || item === null) return "";
    const record = item as Record<string, unknown>;
    return String(record.conclusion ?? record.state ?? record.status ?? "").toLowerCase();
  });
  if (conclusions.some((item) => item === "failure" || item === "timed_out" || item === "cancelled" || item === "error")) {
    return "failure";
  }
  if (conclusions.some((item) => item === "pending" || item === "queued" || item === "in_progress" || item === "")) {
    return "pending";
  }
  if (conclusions.every((item) => item === "success" || item === "neutral" || item === "skipped")) {
    return "success";
  }
  return "unknown";
}

export function listGithubPulls(repo: string, env: NodeJS.ProcessEnv = process.env): GithubPull[] {
  const repository = assertGithubRepo(repo);
  requireGithubConnected(env);
  const result = runGh(["api", `repos/${repository}/pulls?state=open&per_page=${GITHUB_PULL_LIMIT}`], env);
  if (result.status !== 0) {
    throw new GithubReadError("repo_unreadable", `GitHub could not list pull requests for ${repository}.`);
  }
  const body = parseJson(result.stdout, "pull requests");
  if (!Array.isArray(body)) {
    throw new GithubReadError("repo_unreadable", `GitHub could not list pull requests for ${repository}.`);
  }
  return body.slice(0, GITHUB_PULL_LIMIT).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const number = record.number;
    const title = record.title;
    const url = record.html_url;
    const head = record.head;
    const user = record.user;
    if (typeof number !== "number" || typeof title !== "string" || typeof url !== "string") return [];
    const headSha = typeof head === "object" && head !== null && typeof (head as Record<string, unknown>).sha === "string"
      ? String((head as Record<string, unknown>).sha)
      : "";
    const author = typeof user === "object" && user !== null && typeof (user as Record<string, unknown>).login === "string"
      ? String((user as Record<string, unknown>).login)
      : "";
    let checkState = "unknown";
    if (headSha.length > 0) {
      const checks = listGithubChecks(repository, headSha, env);
      checkState = checkStateFromRollup(checks.map((check) => ({ conclusion: check.conclusion, status: check.status })));
    }
    return [{ number, title, author, url, headSha, checkState }];
  });
}

export function listGithubChecks(repo: string, ref: string, env: NodeJS.ProcessEnv = process.env): GithubCheck[] {
  const repository = assertGithubRepo(repo);
  if (!/^[A-Za-z0-9._\/-]+$/.test(ref) || ref.length === 0 || ref.length > 200) {
    throw new GithubReadError("invalid_ref", "Check ref is not a branch or commit.");
  }
  requireGithubConnected(env);
  const result = runGh(["api", `repos/${repository}/commits/${encodeURIComponent(ref)}/check-runs?per_page=${GITHUB_CHECK_LIMIT}`], env);
  if (result.status !== 0) {
    throw new GithubReadError("repo_unreadable", `GitHub could not list checks for ${repository}.`);
  }
  const body = parseJson(result.stdout, "checks");
  const runs = typeof body === "object" && body !== null && Array.isArray((body as Record<string, unknown>).check_runs)
    ? ((body as Record<string, unknown>).check_runs as unknown[])
    : [];
  return runs.slice(0, GITHUB_CHECK_LIMIT).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : "";
    const status = typeof record.status === "string" ? record.status : "";
    const conclusion = typeof record.conclusion === "string" ? record.conclusion : "";
    const url = typeof record.html_url === "string" ? record.html_url : "";
    if (name.length === 0) return [];
    return [{ name, status, conclusion, url }];
  });
}

export function readPullHead(repo: string, number: number, env: NodeJS.ProcessEnv = process.env): string {
  const repository = assertGithubRepo(repo);
  if (!Number.isInteger(number) || number < 1) {
    throw new GithubReadError("invalid_pr", "Pull request number must be a positive integer.");
  }
  requireGithubConnected(env);
  const result = runGh(["api", `repos/${repository}/pulls/${number}`], env);
  if (result.status !== 0) {
    throw new GithubReadError("repo_unreadable", `GitHub could not read pull request ${number}.`);
  }
  const body = parseJson(result.stdout, "pull request");
  const head = typeof body === "object" && body !== null ? (body as Record<string, unknown>).head : undefined;
  const sha = typeof head === "object" && head !== null ? (head as Record<string, unknown>).sha : undefined;
  if (typeof sha !== "string" || sha.length === 0) {
    throw new GithubReadError("repo_unreadable", `GitHub could not read pull request ${number}.`);
  }
  return sha;
}
