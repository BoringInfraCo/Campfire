/**
 * One idempotent setup run for a coding agent acting for its owner.
 *
 * Records the human once, connects only the harness that was named, and makes
 * sure the local service is listening. A second run skips what is already done.
 * It never connects a harness that was not named, never publishes or invites,
 * and never returns a credential.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "../config.js";
import { CampfireError, ValidationError } from "../domain/errors.js";
import { harnessesMatch } from "../domain/session-runtime.js";
import { campfireHttpCall } from "../http/client.js";
import { assertLocalWritesAllowed } from "../publication/state.js";
import type { ActorContext } from "../service/authorization.js";
import { DEFAULT_VIEWER_PORT } from "../viewer/server.js";
import { defaultClaudeConfigPath, defaultHarnessConfigPath, prepareConnection } from "./connect.js";
import { beginHuman } from "./listen.js";
import { probeCampfireVersion } from "./listener-attach.js";
import { openOperatorDatabase } from "./operator-database.js";
import {
  loadAnyProfile,
  loadCredentials,
  persistHumanProfile,
  rememberOwnedLocalAgent,
} from "./profile.js";
import { renderStepTree } from "../cli/step-tree.js";
import { readCliTermCaps } from "../cli/term.js";

export const SETUP_HARNESSES = ["codex", "claude-code", "opencode"] as const;
export type SetupHarness = (typeof SETUP_HARNESSES)[number];

const HARNESS_LABEL: Record<SetupHarness, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
};

const SERVICE_WAIT_MS = 15_000;
const SERVICE_POLL_MS = 250;

export interface SetupStep {
  id: "profile" | "workspace" | "connect" | "service";
  status: "done" | "skipped" | "failed";
  detail: string;
  nextAction?: string;
}

export interface AgentSetupReport {
  harness: SetupHarness;
  ready: boolean;
  /**
   * `"configured_no_agent_read"` once the harness is connected (done or
   * already connected): Campfire is configured, but no agent read through it
   * has been observed, so readiness must not claim activation happened.
   */
  activation: "configured_no_agent_read" | "not_configured";
  steps: SetupStep[];
  /** Things only the person can do. Campfire cannot confirm they happened. */
  humanSteps: string[];
  apiUrl: string;
  viewerUrl: string;
  configPath: string;
}

export interface AgentSetupInput {
  harness: string;
  humanName?: string;
  workspaceName?: string;
  goal?: string;
  configPath?: string;
  mcpCommand?: string;
  env?: NodeJS.ProcessEnv;
  probe?: (url: string) => Promise<string | undefined>;
  startService?: () => void;
  /** Resolves false when the listening service does not accept this agent. */
  verify?: (url: string, token: string) => Promise<boolean>;
  serviceWaitMs?: number;
  /** Called after each recorded step so a human receipt can redraw. */
  onStep?: (steps: readonly SetupStep[]) => void;
  /** Called when a step starts, before that step is recorded. */
  onProgress?: (step: { id: SetupStep["id"]; detail: string }) => void;
}

function requireSetupHarness(harness: string): SetupHarness {
  const found = SETUP_HARNESSES.find((name) => name === harness);
  if (found !== undefined) return found;
  throw new ValidationError(
    `Campfire cannot set up ${JSON.stringify(harness)} yet. Use codex, claude-code, or opencode.`,
    { field: "harness", nextAction: "use_supported_harness" },
  );
}

/** Start `campfire start` in its own process so it outlives this command. */
function startDetachedService(env: NodeJS.ProcessEnv): void {
  const entry = process.argv[1];
  if (entry === undefined) return;
  const child = spawn(process.execPath, [...process.execArgv, entry, "start", "--no-connect", "--no-open"], {
    detached: true,
    stdio: "ignore",
    env,
  });
  // A failed start is reported by the health probe, not by an unhandled event.
  child.on("error", () => undefined);
  child.unref();
}

async function acceptsAgent(url: string, token: string): Promise<boolean> {
  try {
    await campfireHttpCall({ baseUrl: url, token, method: "whoami" });
    return true;
  } catch {
    return false;
  }
}

function readIfPresent(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export async function runAgentSetup(input: AgentSetupInput): Promise<AgentSetupReport> {
  const env = input.env ?? process.env;
  const harness = requireSetupHarness(input.harness);
  const label = HARNESS_LABEL[harness];
  if ((input.workspaceName === undefined) !== (input.goal === undefined)) {
    throw new ValidationError("Pass --workspace-name and --goal together, or neither.", { field: "goal" });
  }

  const steps: SetupStep[] = [];
  const record = (step: SetupStep): void => {
    steps.push(step);
    input.onStep?.(steps);
  };
  const progress = (id: SetupStep["id"], detail: string): void => {
    input.onProgress?.({ id, detail });
  };
  const existing = loadAnyProfile(env);
  if (existing?.mode === "remote") {
    throw new ValidationError(
      "This installation is joined to a shared workspace. Run campfire start to prepare its agents.",
      { field: "profile", nextAction: "campfire_up" },
    );
  }

  progress("profile", existing === undefined ? "Recording this person." : "Checking the saved profile.");
  if (existing === undefined) {
    const humanName = input.humanName?.trim();
    if (!humanName) {
      throw new ValidationError("Ask the person for their name and pass it as --human-name.", {
        field: "human-name",
        nextAction: "ask_user_for_name",
      });
    }
    const config = loadConfig(env);
    assertLocalWritesAllowed(config.databasePath, env);
    mkdirSync(dirname(config.databasePath), { recursive: true });
    const database = openOperatorDatabase(config, env);
    try {
      if (database.runtime.store.countHumans() !== 0) {
        throw new ValidationError(
          `${config.databasePath} already holds a person but no profile points to it. Run this from your home directory, or set CAMPFIRE_DB to the database you mean.`,
          { field: "profile", nextAction: "run_from_home_directory" },
        );
      }
      const started = beginHuman(database.runtime.store, database.runtime.service, config, humanName);
      persistHumanProfile(
        {
          databasePath: started.databasePath,
          humanId: started.humanId,
          humanName: started.humanName,
          humanToken: started.token,
        },
        env,
      );
      record({ id: "profile", status: "done", detail: `Recorded ${started.humanName}.` });
    } finally {
      database.close();
    }
  } else {
    record({ id: "profile", status: "skipped", detail: `Already set up for ${existing.humanName}.` });
  }

  const profile = loadAnyProfile(env);
  const credentials = loadCredentials(env);
  if (profile === undefined || profile.mode === "remote" || credentials === undefined) {
    throw new ValidationError("The local Campfire profile has no operator credential.", { field: "credentials" });
  }

  const configPath =
    input.configPath ??
    (harness === "claude-code"
      ? defaultClaudeConfigPath(env)
      : // User-level config only: a token must never land in a project folder.
        defaultHarnessConfigPath(harness, env, process.cwd(), undefined, true));
  const mcpCommand = input.mcpCommand ?? process.argv[1] ?? "campfire";
  let agentToken: string | undefined;

  const database = openOperatorDatabase(loadConfig(env), env);
  try {
    const { store, service } = database.runtime;
    const human = store.getHuman(profile.humanId);
    if (human === undefined) {
      throw new ValidationError("The local profile's person is not in its database.", { field: "profile" });
    }
    const humanContext: ActorContext = { actor: { actorId: human.id, actorType: "human" } };

    const owned = store
      .listAgents(human.teamId)
      .find((agent) => agent.humanId === human.id && harnessesMatch(agent.harness, harness));
    let agentId = owned?.id;
    let token =
      credentials.agents?.[owned?.harness ?? harness] ??
      (profile.harness === harness ? credentials.agentToken : undefined);

    if (owned === undefined) {
      if (database.publishedBackup) {
        throw new ValidationError("This database is a published backup and takes no new agent.", {
          field: "profile",
          nextAction: "campfire_up",
        });
      }
      const created = service.createAgent(humanContext, {
        teamId: human.teamId,
        humanId: human.id,
        name: label,
        harness,
      });
      agentId = created.agent.id;
      token = created.token;
      rememberOwnedLocalAgent({ id: created.agent.id, name: created.agent.name, harness }, created.token, env);
    }

    if (input.workspaceName !== undefined && input.goal !== undefined) {
      progress("workspace", "Checking the named workspace.");
      const named = service.listWorkspaces(humanContext).find((item) => item.name === input.workspaceName);
      if (named !== undefined) {
        record({ id: "workspace", status: "skipped", detail: `Workspace ${named.id} already exists.` });
      } else {
        const workspace = service.createWorkspace(humanContext, { teamId: human.teamId, name: input.workspaceName });
        service.createGoal(humanContext, { workspaceId: workspace.id, title: input.goal });
        const actor = { actorId: agentId!, actorType: "agent" as const };
        service.inviteToWorkspace(humanContext, { workspaceId: workspace.id, actor, role: "agent" });
        service.joinWorkspace({ actor }, { workspaceId: workspace.id });
        record({ id: "workspace", status: "done", detail: `Created workspace ${workspace.id}.` });
      }
    }

    agentToken = token;
    progress("connect", `Connecting ${label}.`);
    if (token === undefined) {
      record({
        id: "connect",
        status: "failed",
        detail: `A ${label} agent exists but its credential is not saved here. Run campfire connect --harness ${harness} --token <agent-token>.`,
        nextAction: "connect_with_token",
      });
    } else {
      const before = readIfPresent(configPath);
      try {
        prepareConnection({
          harness,
          configPath,
          mcpCommand,
          url: profile.url,
          agentToken: token,
          rejectConflicting: true,
          env,
        });
        const unchanged = before !== undefined && readIfPresent(configPath) === before;
        record({
          id: "connect",
          status: unchanged ? "skipped" : "done",
          detail: unchanged ? `${label} is already connected.` : `Added Campfire to ${label}'s MCP settings.`,
        });
      } catch (error) {
        if (!(error instanceof CampfireError)) throw error;
        record({
          id: "connect",
          status: "failed",
          detail: `${label} already has a Campfire entry that does not match, so it was left unchanged. ${error.message}`,
          nextAction: typeof error.details?.nextAction === "string" ? error.details.nextAction : "review_harness_config",
        });
      }
    }
  } finally {
    database.close();
  }

  progress("service", "Checking the local service.");
  const probe = input.probe ?? probeCampfireVersion;
  const viewer = `http://127.0.0.1:${DEFAULT_VIEWER_PORT}`;
  const verify = input.verify ?? acceptsAgent;
  if ((await probe(profile.url)) !== undefined) {
    if (agentToken !== undefined && !(await verify(profile.url, agentToken))) {
      record({
        id: "service",
        status: "failed",
        detail: `Something is listening at ${profile.url} but does not accept this agent. Stop it, then run this again.`,
        nextAction: "stop_other_campfire",
      });
    } else {
      record({ id: "service", status: "skipped", detail: "Campfire is already running." });
    }
  } else {
    (input.startService ?? (() => startDetachedService(env)))();
    const deadline = Date.now() + (input.serviceWaitMs ?? SERVICE_WAIT_MS);
    let running = false;
    while (!running && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, SERVICE_POLL_MS));
      running = (await probe(profile.url)) !== undefined;
    }
    record(
      running
        ? { id: "service", status: "done", detail: "Started Campfire in the background." }
        : {
            id: "service",
            status: "failed",
            detail: `Campfire did not answer at ${profile.url}. Run campfire start --no-connect --no-open and read its error.`,
            nextAction: "run_campfire_up",
          },
    );
  }

  const connect = steps.find((step) => step.id === "connect");
  const humanSteps =
    connect?.status === "failed"
      ? []
      : [
          connect?.status === "done"
            ? `Restart or reload ${label} so it loads Campfire's tools.`
            : `If Campfire's tools are not visible in ${label}, restart it.`,
          "Approve Campfire's tools if asked.",
        ];

  return {
    harness,
    ready: steps.every((step) => step.status !== "failed"),
    activation:
      connect?.status === "done" || connect?.status === "skipped" ? "configured_no_agent_read" : "not_configured",
    steps,
    humanSteps,
    apiUrl: profile.url,
    viewerUrl: viewer,
    configPath,
  };
}

export function formatAgentSetupReport(report: AgentSetupReport): string {
  const caps = readCliTermCaps();
  const nodes = report.steps.map((step) => ({
    name: step.id,
    state: step.status === "failed" ? "fail" as const : step.status === "skipped" ? "skip" as const : "done" as const,
    detail: step.detail,
  }));
  return [
    ...renderStepTree(`Campfire setup for ${HARNESS_LABEL[report.harness]}`, nodes, { ...caps, motion: false }),
    report.activation === "configured_no_agent_read"
      ? `activation: ${report.activation} (configured; no agent read through it observed yet)`
      : `activation: ${report.activation}`,
    ...(report.humanSteps.length > 0 ? ["", "You need to:", ...report.humanSteps.map((step) => `  - ${step}`)] : []),
    "",
  ].join("\n");
}
