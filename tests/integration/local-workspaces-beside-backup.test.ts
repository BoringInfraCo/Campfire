/**
 * "New workspace" without --team, including when the profile database is the
 * read-only backup of a published workspace. Every path is a temporary one, and
 * the only listeners are loopback.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { runCliEntry } from "../../src/cli/index.js";
import { visibleTeamId } from "../../src/cli/hosted-workspace.js";
import { startLocalWorkspace } from "../../src/bootstrap/local-workspace.js";
import { localWorkspacesDatabasePath, openOperatorDatabase, workspacePlacement } from "../../src/bootstrap/operator-database.js";
import { persistRemoteProfile } from "../../src/bootstrap/remote-profile.js";
import { loadConfig } from "../../src/config.js";
import { campfireHttpCall } from "../../src/http/client.js";
import { startCampfireHttpServer } from "../../src/http/server.js";
import { resolveOperatorCall } from "../../src/intent/resolve.js";
import { markPublicationCutover } from "../../src/publication/state.js";
import { createRuntime, createRuntimeFromPath } from "../../src/runtime.js";
import { openSnapshotSqliteStore } from "../../src/store/sqlite-store.js";
import { SHR, seedShrLocalWorkspace, writeShrLocalProfile } from "../helpers/shr-001.js";

const roots: string[] = [];
const closers: Array<() => Promise<void> | void> = [];
const originalEnv = { ...process.env };

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o700);
    if (existsSync(join(root, "data"))) chmodSync(join(root, "data"), 0o700);
    rmSync(root, { recursive: true, force: true });
  }
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

function isolate(): { root: string; database: string; side: string; configDir: string } {
  const root = mkdtempSync(join(tmpdir(), "campfire-beside-backup-"));
  roots.push(root);
  const configDir = join(root, "config");
  mkdirSync(join(root, "home"), { recursive: true });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(root, "data"), { recursive: true });
  process.env.HOME = join(root, "home");
  process.env.CAMPFIRE_CONFIG_DIR = configDir;
  process.env.CAMPFIRE_DATA_DIR = join(root, "data");
  process.env.CAMPFIRE_TELEMETRY = "0";
  // Without a profile the CLI would otherwise pick up `$CWD/.campfire/campfire.db`.
  vi.spyOn(process, "cwd").mockReturnValue(root);
  for (const key of ["CAMPFIRE_DB", "CAMPFIRE_URL", "CAMPFIRE_TOKEN", "CAMPFIRE_HARNESS", "CAMPFIRE_ACTOR_ID",
    "CAMPFIRE_ACTOR_TYPE", "CAMPFIRE_SESSION_ID", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]) delete process.env[key];
  const database = join(root, "data", "campfire.db");
  return { root, database, side: localWorkspacesDatabasePath(database), configDir };
}

/** A local profile whose database was published: the state the app was in. */
function published(): ReturnType<typeof isolate> {
  const paths = isolate();
  seedShrLocalWorkspace(paths.database);
  writeShrLocalProfile(process.env, paths.database);
  markPublicationCutover({
    workspaceId: SHR.workspaceId,
    publicationId: "pub_fixture",
    databasePath: paths.database,
    cutOverAt: "2026-10-23T15:00:00.000Z",
  });
  return paths;
}

/** Every file that makes up the backup, byte for byte. */
function backupBytes(database: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(database + suffix)) files[suffix] = readFileSync(database + suffix).toString("base64");
  }
  return files;
}

async function cli(...argv: string[]): Promise<{ code: number; out: string; err: string; json: () => any }> {
  const output: string[] = [];
  const errors: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((value) => output.push(String(value)));
  const error = vi.spyOn(console, "error").mockImplementation((value) => errors.push(String(value)));
  try {
    const code = await runCliEntry(argv);
    const out = output.join("\n");
    return { code, out, err: errors.join("\n"), json: () => JSON.parse(out) };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

async function create(name: string, ...flags: string[]): Promise<{ id: string; teamId: string }> {
  const result = await cli("create-workspace", "--local-only", "--name", name, ...flags);
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  return result.json();
}

async function listedIds(...flags: string[]): Promise<string[]> {
  const result = await cli("list", ...flags);
  expect(result.err).toBe("");
  return (result.json() as Array<{ id: string }>).map((entry) => entry.id);
}

function rows(database: string, table: string): number {
  const db = new Database(database, { readonly: true });
  try {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  } finally {
    db.close();
  }
}

it("creates a local-only workspace without --team on a writable database", async () => {
  const { database, side } = isolate();
  seedShrLocalWorkspace(database);
  writeShrLocalProfile(process.env, database);
  const workspace = await create("Defaulted");
  expect(workspace.teamId).toBe(SHR.teamId);
  expect(existsSync(side)).toBe(false);
  expect(await listedIds()).toContain(workspace.id);
});

it("creates without --team and without a placement flag", async () => {
  const { database } = isolate();
  seedShrLocalWorkspace(database);
  writeShrLocalProfile(process.env, database);
  const result = await cli("create-workspace", "--name", "Scripted");
  expect(result.err).toBe("");
  expect(result.json().teamId).toBe(SHR.teamId);
});

it("refuses in plain words when the acting person is unknown", async () => {
  isolate();
  const result = await cli("create-workspace", "--local-only", "--name", "Nobody");
  expect(result.code).toBe(1);
  expect(result.err).toContain("could not tell which team");
  expect(result.err).not.toContain("--team");
});

it("keeps the published backup byte for byte and puts new workspaces beside it", async () => {
  const { database, side, configDir } = published();
  const before = backupBytes(database);
  const profile = readFileSync(join(configDir, "config.json"), "utf8");
  const credentials = readFileSync(join(configDir, "credentials.json"), "utf8");

  const first = await create("Beside one", "--description", "kept here");
  const second = await create("Beside two");

  expect(first.teamId).toBe(SHR.teamId);
  expect(lstatSync(side).mode & 0o777).toBe(0o600);
  expect(rows(side, "workspaces")).toBe(2);
  expect(rows(side, "humans")).toBe(1);
  expect(rows(side, "agents")).toBe(0);
  expect(rows(side, "actor_tokens")).toBe(0);
  expect(readdirSync(join(side, "..")).filter((name) => name.includes(".partial-"))).toEqual([]);

  expect(await listedIds()).toEqual([SHR.workspaceId, first.id, second.id]);
  const shown = await cli("show", second.id, "--full", "--output", "json");
  expect(shown.err).toBe("");
  expect(shown.json().workspace.name).toBe("Beside two");
  const old = await cli("show", SHR.workspaceId, "--full", "--output", "json");
  expect(old.json().workspace.name).toBe(SHR.workspaceName);

  const task = await cli("create-task", "--workspace", first.id, "--title", "Writable");
  expect(task.err).toBe("");
  const updated = await cli("update-task", task.json().id, "--status", "completed");
  expect(updated.err).toBe("");

  const frozen = await cli("create-task", "--workspace", SHR.workspaceId, "--title", "Refused");
  expect(frozen.code).toBe(1);
  expect(frozen.err).toContain("read-only backup");

  expect(backupBytes(database)).toEqual(before);
  expect(readFileSync(join(configDir, "config.json"), "utf8")).toBe(profile);
  expect(readFileSync(join(configDir, "credentials.json"), "utf8")).toBe(credentials);
  expect(existsSync(join(configDir, "active-profile.json"))).toBe(false);
});

it("reads uncheckpointed backup records without touching the database or its journal", () => {
  const { database } = isolate();
  seedShrLocalWorkspace(database);
  const writer = new Database(database);
  closers.push(() => { writer.close(); });
  writer.pragma("wal_autocheckpoint = 0");
  writer.prepare("UPDATE workspaces SET name = ? WHERE id = ?").run("Only in the journal", SHR.workspaceId);
  const main = readFileSync(database);
  const journal = readFileSync(`${database}-wal`);
  expect(journal.length).toBeGreaterThan(0);

  const store = openSnapshotSqliteStore(database);
  try {
    expect(store.getWorkspace(SHR.workspaceId)?.name).toBe("Only in the journal");
    expect(() => store.createTeam({ id: "team_x", organizationId: SHR.organizationId, name: "X", createdAt: "2026-10-23T00:00:00.000Z" }))
      .toThrow(/readonly/);
  } finally {
    store.close();
  }
  expect(readFileSync(database).equals(main)).toBe(true);
  expect(readFileSync(`${database}-wal`).equals(journal)).toBe(true);
});

it("shows both databases to a running Viewer and after a restart, and leaves the HTTP API alone", async () => {
  const { database } = published();
  const before = backupBytes(database);
  const start = async () => {
    const local = openOperatorDatabase(loadConfig());
    const running = await startLocalWorkspace({
      runtime: local.runtime,
      human: { actor: { actorId: SHR.humanId, actorType: "human" } },
      httpPort: 0,
      viewerPort: 0,
      operator: local,
    });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await running.close();
      local.close();
    };
    closers.push(close);
    return { running, close };
  };
  const viewer = async (url: string, method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(`${url}/api/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
    return await response.json() as { ok: boolean; result?: any; message?: string };
  };

  const first = await start();
  expect((await viewer(first.running.viewerUrl, "list_workspaces")).result).toHaveLength(1);
  const workspace = await create("Seen while running");
  const live = await viewer(first.running.viewerUrl, "list_workspaces");
  expect(live.result.map((entry: { id: string }) => entry.id)).toEqual([SHR.workspaceId, workspace.id]);
  const context = await viewer(first.running.viewerUrl, "get_workspace_context", { workspaceId: workspace.id });
  expect(context.result.workspace.name).toBe("Seen while running");

  // Agents authenticate to the HTTP API. Neither they nor anyone else moves there.
  for (const token of [SHR.agentToken, SHR.humanToken]) {
    const listed = await campfireHttpCall<Array<{ id: string }>>({ baseUrl: first.running.apiUrl, token, method: "list_workspaces" });
    expect(listed.map((entry) => entry.id)).toEqual([SHR.workspaceId]);
  }
  await expect(campfireHttpCall({
    baseUrl: first.running.apiUrl, token: SHR.humanToken, method: "create_workspace",
    params: { teamId: SHR.teamId, name: "Over HTTP" },
  })).rejects.toThrow(/read-only backup/);
  await first.close();

  const second = await start();
  expect((await viewer(second.running.viewerUrl, "list_workspaces")).result).toHaveLength(2);
  const device = await viewer(second.running.viewerUrl, "ensure_device_workspace");
  expect(device).toMatchObject({ ok: true, result: { name: "This Mac" } });
  const deviceWorkspaceId = device.result.workspaceId as string;
  const side = localWorkspacesDatabasePath(database);
  expect(existsSync(side)).toBe(true);
  expect(rows(side, "workspaces")).toBe(2);
  expect(rows(side, "agents")).toBe(0);
  expect(rows(side, "actor_tokens")).toBe(0);
  expect((await viewer(second.running.viewerUrl, "list_workspaces")).result.map((entry: { id: string }) => entry.id))
    .toEqual([SHR.workspaceId, workspace.id, deviceWorkspaceId]);
  await second.close();
  expect(backupBytes(database)).toEqual(before);
});

it("observes, attaches and keeps observing device sessions beside the published backup", async () => {
  const { database, side } = published();
  const before = backupBytes(database);
  const local = openOperatorDatabase(loadConfig());
  const running = await startLocalWorkspace({
    runtime: local.runtime,
    human: { actor: { actorId: SHR.humanId, actorType: "human" } },
    httpPort: 0,
    viewerPort: 0,
    operator: local,
  });
  closers.push(async () => {
    await running.close();
    local.close();
  });
  const viewer = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(`${running.viewerUrl}/api/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
    return await response.json() as { ok: boolean; result?: any; message?: string };
  };
  const ensured = await viewer("ensure_device_workspace");
  expect(ensured).toMatchObject({ ok: true, result: { name: "This Mac" } });
  const macId = ensured.result.workspaceId as string;
  expect(existsSync(side)).toBe(true);

  const observed = await viewer("observe_device_session", {
    workspaceId: macId,
    harness: "codex",
    externalKey: "codex:e2e",
    title: "Observed title",
    state: "running",
    folderName: "SecretFolder",
  });
  expect(observed).toMatchObject({
    ok: true,
    result: { workspaceId: macId, harness: "codex", externalKey: "codex:e2e", title: "Observed title", state: "running", folderName: "SecretFolder" },
  });
  const sessionId = observed.result.sessionId as string;

  const target = await create("Attach target");
  const taskResult = await cli("create-task", "--workspace", target.id, "--title", "Target task");
  expect(taskResult.err).toBe("");
  const taskId = taskResult.json().id as string;

  const beforeList = await viewer("list_agent_sessions", { workspaceId: macId });
  expect(beforeList.result.sessions).toHaveLength(1);
  expect(beforeList.result.sessions[0]).toMatchObject({ id: sessionId, workspaceId: macId, observed: true });
  expect(JSON.stringify(beforeList)).not.toMatch(/codex:e2e|SecretFolder|externalKey|folderName/);

  const attached = await viewer("attach_device_session", { sessionId, workspaceId: target.id, taskId });
  expect(attached).toEqual({ ok: true, result: { sessionId, workspaceId: target.id, taskId } });

  const targetList = await viewer("list_agent_sessions", { workspaceId: target.id });
  expect(targetList.result.sessions).toHaveLength(1);
  expect(targetList.result.sessions[0]).toMatchObject({
    id: sessionId, workspaceId: target.id, taskId, taskTitle: "Target task", observed: true,
  });
  expect(JSON.stringify(targetList)).not.toMatch(/codex:e2e|SecretFolder|externalKey|folderName/);
  expect((await viewer("list_agent_sessions", { workspaceId: macId })).result.sessions).toEqual([]);

  const again = await viewer("observe_device_session", {
    workspaceId: macId,
    harness: "codex",
    externalKey: "codex:e2e",
    title: "Updated title",
    state: "idle",
  });
  expect(again).toMatchObject({
    ok: true,
    result: { sessionId, workspaceId: target.id, title: "Updated title", state: "idle" },
  });
  const updatedList = await viewer("list_agent_sessions", { workspaceId: target.id });
  expect(updatedList.result.sessions).toHaveLength(1);
  expect(updatedList.result.sessions[0]).toMatchObject({
    id: sessionId, workspaceId: target.id, taskId, taskTitle: "Target task", state: "idle", observed: true,
  });
  expect(backupBytes(database)).toEqual(before);

  const refused = await viewer("attach_device_session", { sessionId, workspaceId: SHR.workspaceId });
  expect(refused.ok).toBe(false);
  expect(refused.message).toContain("read-only backup");
  expect(backupBytes(database)).toEqual(before);
});

it("lets the intent bridge write to a workspace beside the backup only", async () => {
  published();
  const workspace = await create("Bridge");
  const operator = await resolveOperatorCall();
  closers.push(() => operator.close());
  await expect(operator.call("create_task", { workspaceId: workspace.id, title: "From the app" })).resolves.toMatchObject({ workspaceId: workspace.id });
  expect(() => operator.call("create_task", { workspaceId: SHR.workspaceId, title: "Refused" })).toThrow(/read-only backup/);
  expect(() => operator.call("issue_enrollment_invitation", { workspaceId: workspace.id })).toThrow(/stored only here/);
});

it("does not move an agent, an explicit database, or the MCP runtime to the second database", async () => {
  const { database, side } = published();
  const before = backupBytes(database);

  process.env.CAMPFIRE_TOKEN = SHR.agentToken;
  const asAgent = await cli("create-workspace", "--name", "Agent");
  delete process.env.CAMPFIRE_TOKEN;
  expect(asAgent.code).toBe(1);
  expect(asAgent.err).toContain("read-only backup");
  expect(existsSync(side)).toBe(false);

  const explicit = await cli("create-workspace", "--local-only", "--name", "Explicit", "--db", database);
  expect(explicit.code).toBe(1);
  expect(explicit.err).toContain("read-only backup");
  expect(existsSync(side)).toBe(false);
  delete process.env.CAMPFIRE_DB;
  expect(backupBytes(database)).toEqual(before);

  const workspace = await create("Human only");
  process.env.CAMPFIRE_TOKEN = SHR.agentToken;
  expect(await listedIds()).toEqual([SHR.workspaceId]);
  delete process.env.CAMPFIRE_TOKEN;
  expect(await listedIds("--db", database)).toEqual([SHR.workspaceId]);
  delete process.env.CAMPFIRE_DB;
  expect(backupBytes(database)).toEqual(before);

  // `campfire mcp` composes its runtime this way.
  const mcp = createRuntime();
  try {
    expect(mcp.config.databasePath).toBe(database);
    expect(mcp.store.getWorkspace(workspace.id)).toBeUndefined();
  } finally {
    mcp.close();
  }
});

it("refuses to host or invite a workspace that is only beside the backup", async () => {
  const { database, configDir } = published();
  const workspace = await create("Stays here");
  const before = backupBytes(database);
  for (const argv of [
    ["invite-teammate", workspace.id, "--confirm-host", "--no-connect"],
    ["publish", "--workspace", workspace.id, "--url", "http://127.0.0.1:9", "--allow-loopback"],
  ]) {
    const result = await cli(...argv);
    expect(result.code).toBe(1);
    expect(result.err).toContain("stored only here");
  }
  expect(existsSync(join(configDir, "publication.json"))).toBe(false);
  expect(backupBytes(database)).toEqual(before);
});

it("recovers from an interrupted creation", async () => {
  const { database, side } = published();
  const abandoned = `${side}.partial-999999999-abandoned`;
  writeFileSync(abandoned, "half written", { mode: 0o600 });
  const workspace = await create("After interruption");
  expect(existsSync(abandoned)).toBe(false);
  expect(await listedIds()).toEqual([SHR.workspaceId, workspace.id]);
  expect(existsSync(database)).toBe(true);
});

it("initializes an empty schema-only side database instead of refusing it", async () => {
  const { database, side } = published();
  const before = backupBytes(database);
  createRuntimeFromPath(side).close();
  expect(rows(side, "humans")).toBe(0);
  expect(rows(side, "workspaces")).toBe(0);

  expect(await listedIds()).toEqual([SHR.workspaceId]);
  const workspace = await create("After empty side");
  expect(workspace.teamId).toBe(SHR.teamId);
  expect(rows(side, "humans")).toBe(1);
  expect(rows(side, "teams")).toBe(1);
  expect(rows(side, "organizations")).toBe(1);
  expect(rows(side, "workspaces")).toBe(1);
  expect(await listedIds()).toEqual([SHR.workspaceId, workspace.id]);
  expect(backupBytes(database)).toEqual(before);
});

it("refuses a side database that holds another person's identity", async () => {
  const { database, side } = published();
  const before = backupBytes(database);
  const other = createRuntimeFromPath(side);
  try {
    const createdAt = "2026-10-23T00:00:00.000Z";
    other.store.createOrganization({ id: "org_other", name: "Other", createdAt });
    other.store.createTeam({ id: "team_other", organizationId: "org_other", name: "Other", createdAt });
    other.store.createHuman({ id: "hum_other", teamId: "team_other", displayName: "Other", createdAt });
  } finally {
    other.close();
  }
  const refused = await cli("create-workspace", "--local-only", "--name", "Not mine");
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("belongs to a different person or team");
  expect(rows(side, "humans")).toBe(1);
  expect(rows(side, "workspaces")).toBe(0);
  expect(backupBytes(database)).toEqual(before);
});

it("reports a directory it cannot write and creates the workspace once it can", async () => {
  const { root, database, side } = published();
  const before = backupBytes(database);
  chmodSync(join(root, "data"), 0o500);
  const refused = await cli("create-workspace", "--local-only", "--name", "No room");
  chmodSync(join(root, "data"), 0o700);
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("separate local database");
  expect(refused.err).toContain("EACCES");
  expect(existsSync(side)).toBe(false);
  expect(backupBytes(database)).toEqual(before);
  await create("Room again");
});

it("tightens loose permissions and refuses a path it does not own as a database", async () => {
  const { root, side } = published();
  await create("Private");
  chmodSync(side, 0o644);
  await create("Private again");
  expect(lstatSync(side).mode & 0o777).toBe(0o600);

  rmSync(side);
  writeFileSync(`${side}-wal`, "someone else's journal");
  const orphan = await cli("create-workspace", "--local-only", "--name", "Orphan");
  expect(orphan.err).toContain("leftover journal");
  expect(existsSync(side)).toBe(false);
  rmSync(`${side}-wal`);

  const elsewhere = join(root, "elsewhere.db");
  createRuntimeFromPath(elsewhere).close();
  symlinkSync(elsewhere, side);
  const linked = await cli("create-workspace", "--local-only", "--name", "Linked");
  expect(linked.err).toContain("not a regular file");
});

it("keeps the backup's workspaces visible when the second database cannot be read", async () => {
  const { database, side } = published();
  writeFileSync(side, "not a database ".repeat(64), { mode: 0o600 });
  const before = backupBytes(database);
  const listed = await cli("list");
  expect(listed.code).toBe(0);
  expect((listed.json() as Array<{ id: string }>).map((entry) => entry.id)).toEqual([SHR.workspaceId]);
  expect(listed.err).toContain("separate local database");
  expect((await cli("show", SHR.workspaceId, "--full", "--output", "json")).code).toBe(0);
  const refused = await cli("create-workspace", "--local-only", "--name", "Broken");
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("could not be opened");
  expect(backupBytes(database)).toEqual(before);
});

it("says there is no local list to add to when signed in to a hosted account", async () => {
  isolate();
  persistRemoteProfile({
    url: "https://example.com/campfire",
    humanId: SHR.humanId,
    humanName: SHR.humanName,
    workspaceId: SHR.workspaceId,
    workspaceName: SHR.workspaceName,
    humanToken: SHR.humanToken,
    agents: [{ id: SHR.agentId, name: "Codex", harness: "codex", token: SHR.agentToken }],
  });
  const fetched = vi.spyOn(globalThis, "fetch");
  const result = await cli("create-workspace", "--local-only", "--name", "Nowhere");
  expect(result.code).toBe(1);
  expect(result.err).toContain("no local workspace list");
  expect(fetched).not.toHaveBeenCalled();
});

it("takes the team from the shared endpoint when no flag names it", async () => {
  const { root } = isolate();
  const database = join(root, "data", "served.db");
  seedShrLocalWorkspace(database);
  const runtime = createRuntimeFromPath(database);
  const server = await startCampfireHttpServer({ runtime, port: 0 });
  closers.push(async () => { await server.close(); runtime.close(); });
  process.env.CAMPFIRE_URL = server.url;
  process.env.CAMPFIRE_TOKEN = SHR.humanToken;
  const result = await cli("create-workspace", "--name", "Over the endpoint");
  expect(result.code).toBe(0);
  expect(result.json().teamId).toBe(SHR.teamId);
});

it("refuses to guess between teams, and when it can see none", async () => {
  const call = (teams: Record<string, string>) => async (method: string, params?: Record<string, unknown>) =>
    method === "list_workspaces"
      ? Object.keys(teams).map((id) => ({ id }))
      : { workspace: { teamId: teams[params?.workspaceId as string] } };
  await expect(visibleTeamId(call({ ws_a: "team_a", ws_b: "team_a" }))).resolves.toBe("team_a");
  await expect(visibleTeamId(call({ ws_a: "team_a", ws_b: "team_b" }))).rejects.toThrow(/more than one team/);
  await expect(visibleTeamId(call({}))).rejects.toThrow(/could not tell which team/);
  await expect(visibleTeamId(call({ ws_a: "team_a", ws_b: "team_b" }), "ws_b")).resolves.toBe("team_b");
});

it("marks where each workspace is stored, whether an agent can read it, and that beside-backup workspaces cannot be invited", async () => {
  const { database } = published();
  const before = backupBytes(database);
  const beside = await create("Marked beside");
  expect(beside).toMatchObject({ placement: "beside-backup", agentReadable: false, invitable: false });

  const rows = (await cli("list")).json() as Array<Record<string, unknown>>;
  expect(rows.find((row) => row.id === SHR.workspaceId)).toMatchObject({
    placement: "profile", agentReadable: true, invitable: true,
  });
  expect(rows.find((row) => row.id === beside.id)).toMatchObject({
    placement: "beside-backup", agentReadable: false, invitable: false,
  });

  expect(workspacePlacement(SHR.workspaceId)).toBe("profile");
  expect(workspacePlacement(beside.id)).toBe("beside-backup");
  expect(workspacePlacement("ws_missing")).toBe("unknown");

  const shownBeside = await cli("show", beside.id, "--full", "--output", "json");
  expect(shownBeside.json()).toMatchObject({ placement: "beside-backup", agentReadable: false, invitable: false });
  const shownPrimary = await cli("show", SHR.workspaceId, "--full", "--output", "json");
  expect(shownPrimary.json()).toMatchObject({ placement: "profile", agentReadable: true, invitable: true });

  const human = await cli("show", beside.id, "--full", "--output", "human");
  expect(human.err).toBe("");
  expect(human.out).toContain(
    "Stored only beside your published backup — your agent cannot read this workspace and it cannot be invited/hosted yet.",
  );

  // Annotation only: the MCP runtime and invitations still cannot reach it.
  const mcp = createRuntime();
  try {
    expect(mcp.store.getWorkspace(beside.id)).toBeUndefined();
  } finally {
    mcp.close();
  }
  expect(backupBytes(database)).toEqual(before);
});

it("reports beside-backup placement as unknown, not empty, when the second database cannot be read", async () => {
  const { database, side } = published();
  const beside = await create("About to be hidden");
  const before = backupBytes(database);
  rmSync(side, { force: true });
  writeFileSync(side, "not a database ".repeat(64), { mode: 0o600 });

  expect(workspacePlacement(beside.id)).toBe("unknown");
  expect(workspacePlacement(SHR.workspaceId)).toBe("profile");

  const listed = await cli("list");
  expect(listed.code).toBe(0);
  expect((listed.json() as Array<{ id: string }>).map((entry) => entry.id)).toEqual([SHR.workspaceId]);
  expect(listed.err).toContain("could not be listed");
  expect(listed.err).toContain("unknown");
  expect(backupBytes(database)).toEqual(before);
});

it("doctor names the beside-backup placement instead of reporting the workspace missing", async () => {
  const { database } = published();
  const before = backupBytes(database);
  const beside = await create("Diagnosed beside");
  const result = await cli("doctor", beside.id, "--harness", "codex", "--token", SHR.agentToken, "--output", "json");
  expect(result.code).toBe(0);
  const report = result.json();
  expect(report.ready).toBe(false);
  expect(report.checks).toContainEqual({ id: "placement", pass: false, nextAction: "keep_local_workspace" });
  expect(report.nextAction).toBe("keep_local_workspace");
  expect(JSON.stringify(report.checks)).not.toContain("workspace_not_found");
  expect(backupBytes(database)).toEqual(before);
});
