/**
 * The local databases the owning human works in.
 *
 * Publishing leaves the profile database as a read-only backup. A local-only
 * workspace created after that goes into a second database beside it. The
 * profile is not rewritten, so MCP, `campfire serve` and the HTTP API keep the
 * database they had. Only the owning human's CLI commands, Viewer and intent
 * bridge, on a database selected by the profile, see both.
 *
 * The backup itself is only read here: it is loaded as a snapshot, so opening it
 * cannot migrate, checkpoint or otherwise rewrite it.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { CampfireConfig } from "../config.js";
import { CampfireError, ValidationError } from "../domain/errors.js";
import { dispatchCampfireMethod } from "../http/dispatch.js";
import { assertLocalWritesAllowed, isPublicationBlockedMethod, readPublicationCutover } from "../publication/state.js";
import { createRuntime, createSnapshotRuntime, type CampfireRuntime } from "../runtime.js";
import type { ActorContext } from "../service/authorization.js";
import { openSqliteStore } from "../store/sqlite-store.js";
import type { CampfireStore } from "../store/store.js";
import { loadAnyProfile } from "./profile.js";

export interface OperatorDatabase {
  /** The configured database. A published backup is a snapshot that refuses writes. */
  runtime: CampfireRuntime;
  /** True when the configured database was already a published backup at open. */
  publishedBackup: boolean;
  /** Run one method against the database that holds its records. Write gates apply. */
  dispatch(ctx: ActorContext, method: string, params?: Record<string, unknown>): unknown;
  close(): void;
}

/** The writable database that sits beside a published backup. */
export function localWorkspacesDatabasePath(databasePath: string): string {
  const extension = extname(databasePath);
  return join(dirname(databasePath), `${basename(databasePath, extension)}-local-workspaces${extension || ".db"}`);
}

function isPublishedBackup(databasePath: string, env: NodeJS.ProcessEnv): boolean {
  return readPublicationCutover(env)?.databasePath === databasePath;
}

/**
 * The profile's human, only when the profile selected this database. `--db` and
 * CAMPFIRE_DB name exactly one database, and a remote profile has none.
 */
function profileOwner(databasePath: string, env: NodeJS.ProcessEnv): string | undefined {
  if (env.CAMPFIRE_DB?.trim()) return undefined;
  const profile = loadAnyProfile(env);
  if (profile === undefined || profile.mode === "remote" || profile.databasePath !== databasePath) return undefined;
  return profile.humanId;
}

const RECORD_LOOKUPS: ReadonlyArray<readonly [string, (store: CampfireStore, id: string) => unknown]> = [
  ["goalId", (store, id) => store.getGoal(id)],
  ["taskId", (store, id) => store.getTask(id)],
  ["findingId", (store, id) => store.getFinding(id)],
  ["evidenceId", (store, id) => store.getFindingEvidence(id)],
  ["decisionId", (store, id) => store.getDecision(id)],
  ["citationId", (store, id) => store.getDecisionCitation(id)],
  ["sessionId", (store, id) => store.getAgentSession(id)],
];

function namesRecords(params: Record<string, unknown>): boolean {
  return typeof params.workspaceId === "string" || RECORD_LOOKUPS.some(([key]) => typeof params[key] === "string");
}

/** A named workspace decides. Methods without one are located by their record id. */
function holdsRecords(store: CampfireStore, params: Record<string, unknown>): boolean {
  if (typeof params.workspaceId === "string") return store.getWorkspace(params.workspaceId) !== undefined;
  return RECORD_LOOKUPS.some(([key, find]) => {
    const id = params[key];
    return typeof id === "string" && find(store, id) !== undefined;
  });
}

/** Device sessions enroll agents, so they stay with the configured database. */
const PRIMARY_ONLY_METHODS: ReadonlySet<string> = new Set(["ensure_device_workspace", "observe_device_session"]);

/** Invitations are redeemed through the HTTP API, which does not serve the second database. */
const UNSUPPORTED_BESIDE_BACKUP: ReadonlySet<string> = new Set(["issue_enrollment_invitation", "enroll_owned_agent"]);

export function localOnlyWorkspaceRefusal(): ValidationError {
  return new ValidationError(
    "This workspace is stored only here, in the separate local database beside your published backup. It cannot be hosted or shared yet. Nothing was uploaded.",
    { field: "workspaceId", nextAction: "keep_local_workspace" },
  );
}

function separateDatabaseFailure(reason: string): ValidationError {
  return new ValidationError(
    `Campfire could not use the separate local database for new workspaces: ${reason}. Your published backup was not changed.`,
    { field: "databasePath", nextAction: "check_local_workspace_database" },
  );
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unknown error";
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function removeWithJournals(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${path}${suffix}`, { force: true });
}

/** Drop files left by a creation whose process has ended. They were never in use. */
function removeAbandonedStaging(path: string): void {
  const prefix = `${basename(path)}.partial-`;
  for (const name of readdirSync(dirname(path))) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (Number.isInteger(pid) && pid > 0 && !processAlive(pid)) rmSync(join(dirname(path), name), { force: true });
  }
}

/**
 * Build the database under a private temporary name and link it into place only
 * when complete. An interrupted run leaves nothing at the final path, and two
 * concurrent runs agree on whichever linked first.
 *
 * Only the owner's organization, team and identity are copied. No token, agent,
 * workspace or record leaves the backup.
 */
function createLocalWorkspacesDatabase(path: string, source: CampfireStore, humanId: string): void {
  const human = source.getHuman(humanId);
  const team = human === undefined ? undefined : source.getTeam(human.teamId);
  const organization = team === undefined ? undefined : source.getOrganization(team.organizationId);
  if (human === undefined || team === undefined || organization === undefined) {
    throw separateDatabaseFailure("your identity and team could not be read from the published backup");
  }
  // A journal without its database belongs to something else. SQLite would replay it.
  // A concurrent creation may have just linked the database and opened it.
  if (["-wal", "-journal"].some((suffix) => existsSync(`${path}${suffix}`))) {
    if (existsSync(path)) return;
    throw separateDatabaseFailure(`a leftover journal file is next to ${path}`);
  }
  const staging = `${path}.partial-${process.pid}-${randomUUID()}`;
  try {
    removeAbandonedStaging(path);
    closeSync(openSync(staging, "wx", 0o600));
    const store = openSqliteStore(staging);
    try {
      store.transaction(() => {
        store.createOrganization(organization);
        store.createTeam(team);
        store.createHuman(human);
      });
    } finally {
      store.close();
    }
    try {
      linkSync(staging, path);
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    const directory = openSync(dirname(path), "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } catch (error) {
    if (error instanceof CampfireError) throw error;
    throw separateDatabaseFailure(`it could not be created (${errorCode(error)})`);
  } finally {
    removeWithJournals(staging);
  }
}

/** The file must be this user's own regular file, readable by nobody else. */
function assertPrivateDatabaseFile(path: string): void {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || (process.getuid !== undefined && stat.uid !== process.getuid())) {
      throw separateDatabaseFailure(`${path} is not a regular file you own`);
    }
    if ((stat.mode & 0o077) !== 0) chmodSync(path, 0o600);
  } catch (error) {
    if (error instanceof CampfireError) throw error;
    throw separateDatabaseFailure(`${path} could not be checked (${errorCode(error)})`);
  }
}

export function openOperatorDatabase(config: CampfireConfig, env: NodeJS.ProcessEnv = process.env): OperatorDatabase {
  const primaryPath = config.databasePath;
  const publishedBackup = isPublishedBackup(primaryPath, env) && existsSync(primaryPath);
  const runtime = publishedBackup ? createSnapshotRuntime(config) : createRuntime(config);
  const sidePath = localWorkspacesDatabasePath(primaryPath);
  const ownerId = profileOwner(primaryPath, env);
  let side: CampfireRuntime | undefined;

  /** Opened on demand, so a running Viewer picks up a database another process created. */
  function openSide(humanId: string, create: boolean): CampfireRuntime | undefined {
    if (side !== undefined) return side;
    if (!existsSync(sidePath)) {
      if (!create) return undefined;
      createLocalWorkspacesDatabase(sidePath, runtime.store, humanId);
    }
    assertPrivateDatabaseFile(sidePath);
    let opened: CampfireRuntime | undefined;
    try {
      opened = createRuntime({ ...config, databasePath: sidePath });
      const found = opened.store.getHuman(humanId);
      const expected = runtime.store.getHuman(humanId);
      if (found === undefined || (expected !== undefined && found.teamId !== expected.teamId)) {
        throw separateDatabaseFailure(`${sidePath} belongs to a different person or team`);
      }
    } catch (error) {
      opened?.close();
      if (error instanceof CampfireError) throw error;
      throw separateDatabaseFailure(`${sidePath} could not be opened (${errorCode(error)})`);
    }
    side = opened;
    return side;
  }

  function targetFor(ownerId: string, method: string, params: Record<string, unknown>): CampfireRuntime {
    if (PRIMARY_ONLY_METHODS.has(method)) return runtime;
    if (method === "create_workspace") {
      // A named workspace that the backup holds keeps its refusal.
      const named = typeof params.workspaceId === "string" && runtime.store.getWorkspace(params.workspaceId) !== undefined;
      return !named && isPublishedBackup(primaryPath, env) ? openSide(ownerId, true)! : runtime;
    }
    // The configured database answers for its own records even if the second one cannot be opened.
    if (!namesRecords(params) || holdsRecords(runtime.store, params)) return runtime;
    const other = openSide(ownerId, false);
    return other !== undefined && holdsRecords(other.store, params) ? other : runtime;
  }

  /** A second database that cannot be read must not hide the workspaces in the first. */
  function besideList(ownerId: string, ctx: ActorContext): unknown[] {
    try {
      const other = openSide(ownerId, false);
      return other === undefined ? [] : dispatchCampfireMethod(other.service, ctx, "list_workspaces", {}) as unknown[];
    } catch (error) {
      console.error(`[campfire] ${error instanceof Error ? error.message : "The separate local database could not be read."}`);
      return [];
    }
  }

  return {
    runtime,
    publishedBackup,
    dispatch(ctx, method, params = {}) {
      const owner = ownerId !== undefined && ctx.actor.actorType === "human" && ctx.actor.actorId === ownerId ? ownerId : undefined;
      const target = owner === undefined ? runtime : targetFor(owner, method, params);
      if (target !== runtime && UNSUPPORTED_BESIDE_BACKUP.has(method)) throw localOnlyWorkspaceRefusal();
      if (isPublicationBlockedMethod(method)) assertLocalWritesAllowed(target.config.databasePath, env);
      const result = dispatchCampfireMethod(target.service, ctx, method, params);
      if (method !== "list_workspaces" || owner === undefined) return result;
      return [...(result as unknown[]), ...besideList(owner, ctx)];
    },
    close() {
      side?.close();
      runtime.close();
    },
  };
}

/** True when the workspace exists only in the database beside the published backup. */
export function isWorkspaceBesideBackup(workspaceId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const profile = loadAnyProfile(env);
  if (profile === undefined || profile.mode === "remote") return false;
  const path = localWorkspacesDatabasePath(profile.databasePath);
  if (!existsSync(path)) return false;
  const store = openSqliteStore(path);
  try {
    return store.getWorkspace(workspaceId) !== undefined;
  } finally {
    store.close();
  }
}
