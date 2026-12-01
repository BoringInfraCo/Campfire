/**
 * CLI surface for the local session host.
 *
 * The agent credential is resolved only while handling `run`. It is passed to
 * Core as an actor token and is never written to the registry, argv, or stdout.
 */
import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { loadAnyProfile, readOperatorHumanToken } from "../bootstrap/profile.js";
import { ValidationError } from "../domain/errors.js";
import { harnessesMatch } from "../domain/session-runtime.js";
import { createRuntimeFromPath } from "../runtime.js";
import { createHttpCoreClient, createServiceCoreClient } from "../session-host/core-client.js";
import { assertSessionHostEnabled } from "../session-host/flag.js";
import { randomBytes } from "node:crypto";
import {
  changeSessionControl,
  decideSessionInstruction,
  instructSession,
  listSessionInstructions,
  listSessions,
  prepareSession,
  setSessionShare,
  reconcileSessions,
  runSession,
  sessionAgentCredential,
  stopSession,
  type ReconcileResult,
} from "../session-host/host.js";
import { listRegistryEntries, readLaunchRecord } from "../session-host/registry.js";
import type {
  AgentSessionControlReceipt,
  AgentSessionControlView,
  AgentSessionInstructReceipt,
  AgentSessionInstructionRecord,
  AgentSessionListPage,
  CoreClient, SessionActorContext, SessionHostDeps, SupportedHarness } from "../session-host/types.js";
import type { ParsedArgs } from "./args.js";
import { formatSessionHostHelp } from "./session-host-catalog.js";

export function isSessionHostArgvCommand(command: string | undefined): command is "session" | "sessions" {
  return command === "session" || command === "sessions";
}

function flagString(parsed: ParsedArgs, name: string): string | undefined {
  const value = parsed.flags[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function requireFlag(parsed: ParsedArgs, name: string): string {
  const value = flagString(parsed, name);
  if (value === undefined) {
    throw new ValidationError(`Missing required --${name}.`, { field: name });
  }
  return value;
}

function outputMode(parsed: ParsedArgs, allowed: readonly ("human" | "json")[]): "human" | "json" {
  const requested = flagString(parsed, "output");
  if (parsed.flags.json === true && requested === "human") {
    throw new ValidationError("Conflicting output modes: --output human with --json", { field: "output" });
  }
  const mode = requested ?? (parsed.flags.json === true ? "json" : process.stdout.isTTY === true ? "human" : "json");
  if (mode !== "human" && mode !== "json" && mode !== "auto") {
    throw new ValidationError(`Invalid --output mode: ${mode}; expected auto|human|json`, { field: "output" });
  }
  const resolved = mode === "auto" ? (process.stdout.isTTY === true ? "human" : "json") : mode;
  if (!allowed.includes(resolved)) {
    throw new ValidationError(`This session command does not support --output ${resolved}.`, { field: "output" });
  }
  return resolved;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value));
}

export function formatSessionList(workspaceId: string, page: AgentSessionListPage): string {
  const lines = [`Sessions in ${workspaceId}`];
  if (page.sessions.length === 0) {
    lines.push("No sessions.");
    return lines.join("\n");
  }
  for (const session of page.sessions) {
    lines.push(
      [
        session.id,
        session.state ?? "unknown",
        session.agentId,
        session.taskId ?? "-",
        session.harness,
        ...(session.shared === true ? ["shared"] : []),
      ].join("  "),
    );
  }
  return lines.join("\n");
}

export function formatSessionShareReceipt(shared: boolean, sessionId: string): string {
  return shared
    ? `Shared ${sessionId}. Teammates in the workspace can now watch its status and recorded work. No terminal text is shared.`
    : `Stopped sharing ${sessionId}. Teammates can no longer watch it.`;
}

const STDIN_MAX_BYTES = 16 * 1024;

async function readStdinText(deps: SessionHostDeps): Promise<string> {
  if (deps.readStdin !== undefined) return deps.readStdin();
  if (process.stdin.isTTY === true) {
    throw new ValidationError("--stdin needs piped input.", { field: "stdin" });
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > STDIN_MAX_BYTES) throw new ValidationError("The instruction is too long.", { field: "text" });
    chunks.push(buffer);
  }
  // A trailing newline from `echo` is not part of the instruction.
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

function integerFlag(parsed: ParsedArgs, name: string): number | undefined {
  const raw = flagString(parsed, name);
  if (raw === undefined) return undefined;
  if (!/^\d{1,9}$/.test(raw)) throw new ValidationError(`--${name} must be a non-negative integer.`, { field: name });
  return Number(raw);
}

function controlLine(control: AgentSessionControlView): string {
  return control.state === "delegated"
    ? `Control: ${control.controller.name} (${control.controller.id}), version ${control.version}`
    : `Control: owner (${control.controller.name}), version ${control.version}`;
}

export function formatInstructReceipt(receipt: AgentSessionInstructReceipt): string {
  const { instruction } = receipt;
  return [
    `${receipt.replayed ? "Already sent" : "Sent"} instruction ${instruction.id} (#${instruction.seq}, ${instruction.status}) as ${instruction.sender.name}.`,
    controlLine(receipt.control),
    "The session's agent receives it the next time it reads Campfire. That is not instant, and Campfire does not know whether it will follow it.",
  ].join("\n");
}

export function formatControlReceipt(receipt: AgentSessionControlReceipt): string {
  const head = receipt.changed
    ? `Control of ${receipt.sessionId} changed.`
    : `Control of ${receipt.sessionId} is unchanged.`;
  const tail = receipt.expiredInstructions > 0 ? [`${receipt.expiredInstructions} undelivered instruction(s) expired.`] : [];
  return [head, controlLine(receipt.control), ...tail].join("\n");
}

export function formatInstructionList(sessionId: string, items: readonly AgentSessionInstructionRecord[]): string {
  if (items.length === 0) return `No instructions for ${sessionId}.`;
  const lines = [`Instructions for ${sessionId}`];
  for (const item of items) {
    lines.push(`#${item.seq}  ${item.status}${item.statusReason === undefined ? "" : ` (${item.statusReason})`}  from ${item.sender.name}  ${item.createdAt}  ${item.id}`);
    if (item.text !== undefined) lines.push(...item.text.split("\n").map((line) => `    ${line}`));
    else if (item.redacted === true) lines.push("    (text removed)");
  }
  return lines.join("\n");
}

function resolveCampfireExecutable(explicit: string | undefined): string {
  if (explicit !== undefined) {
    if (!isAbsolute(explicit)) {
      throw new ValidationError("Campfire executable must be absolute.", { field: "executable" });
    }
    return explicit;
  }
  const entry = process.argv[1];
  if (entry === undefined || entry.length === 0) return process.execPath;
  try {
    return realpathSync(entry);
  } catch {
    return isAbsolute(entry) ? entry : process.execPath;
  }
}

interface OpenedCore {
  client: CoreClient;
  agent: SessionActorContext;
  reader: SessionActorContext;
  close(): void;
}

const HOST_CREDENTIAL_ORDER: readonly SupportedHarness[] = ["codex", "opencode", "claude-code"];

/**
 * Reconcile and session list have no --harness flag. A single active launch
 * selects that record's agent. Otherwise the first stored credential wins,
 * with Codex first so an existing Codex profile stays on the v1.29.0 path.
 */
export function profileSelectionForHost(env: NodeJS.ProcessEnv): { harness: SupportedHarness; agentId: string } | undefined {
  try {
    const active = listRegistryEntries(env).records.filter((record) =>
      record.localState === "prepared" || record.localState === "starting" || record.localState === "running" || record.localState === "stopping",
    );
    const harnesses = new Set(active.map((record) => record.harness));
    const only = active[0];
    if (harnesses.size === 1 && only !== undefined) return { harness: only.harness, agentId: only.agentId };
  } catch {
    // An empty registry still uses a stored credential below.
  }
  const profile = loadAnyProfile(env);
  for (const harness of HOST_CREDENTIAL_ORDER) {
    try {
      sessionAgentCredential(env, harness);
    } catch {
      continue;
    }
    const listed = profile?.agents?.find((agent) => harnessesMatch(agent.harness, harness));
    const legacyId = profile?.mode !== "remote" && profile?.agentId !== undefined && profile.harness !== undefined && harnessesMatch(profile.harness, harness)
      ? profile.agentId
      : undefined;
    return { harness, agentId: listed?.id ?? legacyId ?? "agent" };
  }
  return undefined;
}

export function openProfileCore(
  env: NodeJS.ProcessEnv = process.env,
  selection?: { harness: SupportedHarness; agentId: string },
): OpenedCore {
  const profile = loadAnyProfile(env);
  if (profile === undefined) {
    throw new ValidationError("No Campfire profile yet. Run campfire in a terminal.", { field: "profile" });
  }
  const harness = selection?.harness ?? "codex";
  const agentToken = sessionAgentCredential(env, harness);
  const humanToken = readOperatorHumanToken(env);
  const reader: SessionActorContext = { actor: { actorId: profile.humanId, actorType: "human" } };
  const listed = profile.agents?.find((agent) => harnessesMatch(agent.harness, harness));
  const actorId = selection?.agentId
    ?? listed?.id
    ?? (profile.mode !== "remote" && profile.agentId !== undefined && profile.harness !== undefined && harnessesMatch(profile.harness, harness)
      ? profile.agentId
      : "agent");
  if (profile.mode === "remote" || (env.CAMPFIRE_URL?.trim().length ?? 0) > 0) {
    if (humanToken === undefined) {
      throw new ValidationError("No operator credential is stored for this profile.", { field: "credentials" });
    }
    return {
      client: createHttpCoreClient({
        baseUrl: env.CAMPFIRE_URL?.trim() || profile.url,
        agentToken,
        humanToken,
      }),
      agent: { actor: { actorId, actorType: "agent" } },
      reader,
      close() {},
    };
  }
  const runtime = createRuntimeFromPath(profile.databasePath);
  try {
    const agent = runtime.service.resolveToken(agentToken);
    const readerActor = humanToken === undefined ? reader.actor : runtime.service.resolveToken(humanToken);
    const client = createServiceCoreClient(runtime.service, {
      agent: { actor: agent },
      reader: { actor: readerActor },
      secrets: humanToken === undefined ? [agentToken] : [agentToken, humanToken],
    });
    return {
      client,
      agent: { actor: agent },
      reader: { actor: readerActor },
      close: () => runtime.close(),
    };
  } catch (error) {
    runtime.close();
    throw error;
  }
}

async function withProfileCore<T>(
  env: NodeJS.ProcessEnv,
  deps: SessionHostDeps,
  run: (core: OpenedCore) => Promise<T>,
  selection?: { harness: SupportedHarness; agentId: string },
): Promise<T> {
  if (deps.core !== undefined) {
    return run({
      client: deps.core,
      agent: deps.agentContext ?? { actor: { actorId: selection?.agentId ?? "agent", actorType: "agent" } },
      reader: deps.readerContext ?? { actor: { actorId: "human", actorType: "human" } },
      close() {},
    });
  }
  const opened = openProfileCore(env, selection);
  try {
    return await run(opened);
  } finally {
    opened.close();
  }
}

export async function runSessionHostFromParsed(parsed: ParsedArgs, deps: SessionHostDeps = {}): Promise<void> {
  const env = deps.env ?? process.env;
  assertSessionHostEnabled(env);
  if (parsed.flags.help === true) {
    console.log(formatSessionHostHelp());
    return;
  }
  const shared: SessionHostDeps = {
    ...deps,
    env,
    campfireExecutable: resolveCampfireExecutable(deps.campfireExecutable),
  };
  if (parsed.command === "sessions") {
    const workspaceId = parsed.positionals[0];
    if (workspaceId === undefined || workspaceId.trim().length === 0) {
      throw new ValidationError("Missing required <workspace> argument.", { field: "workspaceId" });
    }
    const mode = outputMode(parsed, ["human", "json"]);
    const page = await withProfileCore(
      env,
      shared,
      (core) => listSessions(workspaceId, { ...shared, core: core.client, readerContext: core.reader }, flagString(parsed, "cursor")),
      profileSelectionForHost(env),
    );
    if (mode === "json") printJson(page);
    else console.log(formatSessionList(workspaceId, page));
    return;
  }
  const subcommand = parsed.positionals[0];
  if (subcommand === "prepare") {
    const launch = requireFlag(parsed, "launch");
    if (launch !== "copy-launch-command") outputMode(parsed, ["json"]);
    const result = prepareSession(
      {
        workspaceId: requireFlag(parsed, "workspace"),
        taskId: requireFlag(parsed, "task"),
        agentId: requireFlag(parsed, "agent"),
        harness: requireFlag(parsed, "harness"),
        repository: requireFlag(parsed, "repository"),
        ...(flagString(parsed, "worktree") === undefined ? {} : { worktree: flagString(parsed, "worktree") }),
        launch,
      },
      shared,
    );
    if (result.copyCommand !== undefined) {
      console.log(result.copyCommand);
      return;
    }
    printJson(result.receipt);
    return;
  }
  if (subcommand === "share" || subcommand === "unshare") {
    const sessionId = parsed.positionals[1];
    if (sessionId === undefined || sessionId.trim().length === 0) {
      throw new ValidationError("Missing required <sessionId> argument.", { field: "sessionId" });
    }
    const mode = outputMode(parsed, ["human", "json"]);
    const workspaceId = flagString(parsed, "workspace") ?? loadAnyProfile(env)?.workspaceId;
    if (workspaceId === undefined) {
      throw new ValidationError("Missing required --workspace <id>.", { field: "workspace" });
    }
    const enabled = subcommand === "share";
    const receipt = await withProfileCore(
      env,
      shared,
      (core) => setSessionShare(enabled, workspaceId, sessionId, { ...shared, core: core.client, readerContext: core.reader }),
      profileSelectionForHost(env),
    );
    if (mode === "json") printJson(receipt);
    else console.log(formatSessionShareReceipt(enabled, receipt.sessionId));
    return;
  }
  if (subcommand === "instruct" || subcommand === "grant" || subcommand === "revoke" || subcommand === "decide" || subcommand === "instructions") {
    const sessionId = parsed.positionals[1];
    if (sessionId === undefined || sessionId.trim().length === 0) {
      throw new ValidationError("Missing required <sessionId> argument.", { field: "sessionId" });
    }
    const mode = outputMode(parsed, ["human", "json"]);
    const workspaceId = flagString(parsed, "workspace") ?? loadAnyProfile(env)?.workspaceId;
    if (workspaceId === undefined) {
      throw new ValidationError("Missing required --workspace <id>.", { field: "workspace" });
    }
    const run = <T>(fn: (deps: SessionHostDeps & { core: CoreClient; readerContext?: SessionActorContext }) => Promise<T>) =>
      withProfileCore(env, shared, (core) => fn({ ...shared, core: core.client, readerContext: core.reader }), profileSelectionForHost(env));
    if (subcommand === "instruct") {
      const hasText = typeof parsed.flags.text === "string";
      const useStdin = parsed.flags.stdin === true;
      if (hasText === useStdin) {
        throw new ValidationError("Provide the instruction with exactly one of --text or --stdin.", { field: "text" });
      }
      const text = useStdin ? await readStdinText(shared) : (parsed.flags.text as string);
      const requestId = flagString(parsed, "request-id") ?? (shared.newRequestId?.() ?? `cli-${randomBytes(8).toString("hex")}`);
      const expectedControlVersion = integerFlag(parsed, "expected-control-version");
      const receipt = await run((deps) =>
        instructSession({ workspaceId, sessionId, requestId, text, ...(expectedControlVersion === undefined ? {} : { expectedControlVersion }) }, deps),
      );
      // The request id is echoed so an unconfirmed send can be retried with the same id.
      if (mode === "json") printJson({ ...receipt, requestId });
      else console.log(`${formatInstructReceipt(receipt)}\nRequest id: ${requestId}`);
      return;
    }
    if (subcommand === "grant") {
      const to = requireFlag(parsed, "to");
      const expectedVersion = integerFlag(parsed, "expected-version");
      const receipt = await run((deps) =>
        changeSessionControl({ workspaceId, sessionId, controllerHumanId: to, ...(expectedVersion === undefined ? {} : { expectedVersion }) }, deps),
      );
      if (mode === "json") printJson(receipt);
      else console.log(formatControlReceipt(receipt));
      return;
    }
    if (subcommand === "revoke") {
      const receipt = await run((deps) => changeSessionControl({ workspaceId, sessionId }, deps));
      if (mode === "json") printJson(receipt);
      else console.log(formatControlReceipt(receipt));
      return;
    }
    if (subcommand === "decide") {
      const instructionId = parsed.positionals[2];
      const decision = parsed.positionals[3];
      if (instructionId === undefined || instructionId.trim().length === 0) {
        throw new ValidationError("Missing required <instructionId> argument.", { field: "instructionId" });
      }
      if (decision !== "accept" && decision !== "decline") {
        throw new ValidationError("Decide with accept or decline.", { field: "decision" });
      }
      const result = await run((deps) => decideSessionInstruction({ workspaceId, sessionId, instructionId, decision }, deps));
      if (mode === "json") printJson(result);
      else console.log(`Instruction ${result.instruction.id} is ${result.instruction.status}.\n${controlLine(result.control)}`);
      return;
    }
    const afterSeq = integerFlag(parsed, "after-seq");
    const limit = integerFlag(parsed, "limit");
    const page = await run((deps) =>
      listSessionInstructions({ workspaceId, sessionId, ...(afterSeq === undefined ? {} : { afterSeq }), ...(limit === undefined ? {} : { limit }) }, deps),
    );
    if (mode === "json") printJson(page);
    else console.log(formatInstructionList(sessionId, page.items));
    return;
  }
  if (subcommand === "run") {
    const launchId = parsed.positionals[1];
    if (launchId === undefined || launchId.trim().length === 0) {
      throw new ValidationError("Missing required <launch-id> argument.", { field: "launchId" });
    }
    const record = readLaunchRecord(env, launchId);
    const result = await withProfileCore(
      env,
      shared,
      (core) => runSession(launchId, { ...shared, core: core.client, agentContext: core.agent }),
      { harness: record.harness, agentId: record.agentId },
    );
    if (result.localState === "failed") {
      throw new ValidationError(`The session failed (${result.failureKind ?? "failed"}).`, {
        field: "launchId",
        launchId: result.launchId,
        ...(result.failureKind === undefined ? {} : { failureKind: result.failureKind }),
      });
    }
    return;
  }
  if (subcommand === "stop") {
    outputMode(parsed, ["json"]);
    const launchId = parsed.positionals[1];
    if (launchId === undefined || launchId.trim().length === 0) {
      throw new ValidationError("Missing required <launch-id> argument.", { field: "launchId" });
    }
    const result = await stopSession(launchId, shared);
    if (!result.stopped) {
      throw new ValidationError(
        `Local session control was lost for ${result.launchId}. Run campfire session reconcile --output json. No process was killed.`,
        { field: "launchId", launchId: result.launchId, nextAction: "session_reconcile", control: "lost" },
      );
    }
    printJson(result);
    return;
  }
  if (subcommand === "reconcile") {
    outputMode(parsed, ["json"]);
    const result: ReconcileResult = await withProfileCore(
      env,
      shared,
      (core) => reconcileSessions({ ...shared, core: core.client, agentContext: core.agent }),
      profileSelectionForHost(env),
    );
    printJson(result);
    return;
  }
  throw new ValidationError("Unknown session command. Use prepare, run, stop, reconcile, share, unshare, instruct, grant, revoke, decide, or instructions.", { field: "session" });
}
