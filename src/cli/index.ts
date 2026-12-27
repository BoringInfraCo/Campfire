#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { acceptInvitationLink, assertNoProfileOverrides, declineInvitationLink, invitationStatusAdvice, joinFromInvitation, previewInvitationLink, saveInvitationFile, savedEnrollmentConnection, type JoinOutcome } from "../bootstrap/enrollment-client.js";
import { formatInvitationLink, invitationCapabilityShape } from "../bootstrap/invitation-link.js";
import type { EnrollmentHarness, IssuedEnrollmentInvitation } from "../domain/enrollment.js";
/**
 * Campfire developer CLI.
 *
 * A deliberately small, dependency-free wrapper around the application service
 * and the MCP stdio entrypoint. It exists so the local proof can be driven
 * without a harness (AGENTS.md "Observability").
 */
import { mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrapOrganizationTeam } from "../bootstrap/bootstrap.js";
import {
  defaultClaudeConfigPath,
  defaultHarnessConfigPath,
  assertConnectionCompatible,
  detectInstalledHarnesses,
  detectOpenCodeMajor,
  prepareConnection,
  type SupportedHarness,
} from "../bootstrap/connect.js";
import { beginHuman, connectInstalledHarnesses } from "../bootstrap/listen.js";
import { formatAgentSetupReport, runAgentSetup, type SetupStep } from "../bootstrap/agent-setup.js";
import {
  approvalRequestKey,
  canOfferApprovalCard,
  renderApprovalCard,
  renderApprovalDecision,
  runApprovalCard,
} from "./approval-card.js";
import { readCliTermCaps } from "./term.js";
import { LiveStepTree, renderStepTree, type StepTreeNode } from "./step-tree.js";
import { LiveSpinner } from "./spinner.js";
import { runChoiceCard } from "./choice-card.js";
import { formatWorkspaceWorkHistory } from "./work-history.js";
import { openLocalListener, probeCampfireVersion } from "../bootstrap/listener-attach.js";
import { openLoopbackUrl, shouldOpenBrowser } from "../bootstrap/local-workspace.js";
import {
  formatStatus,
  loadCredentials,
  loadProfile,
  loadAnyProfile,
  resolveProfilePaths,
  pinnedMcpProfileEnvironment,
  listLocalProfiles,
  activateLocalProfile,
  persistHumanProfile,
  persistOnboardProfile,
  readOperatorAgentToken,
  readOperatorHumanToken,
  rememberAgentCredential,
  rememberOwnedLocalAgent,
  rememberProfileAgents,
  saveCredentials,
} from "../bootstrap/profile.js";
import { canonicalEndpoint, loadRemoteProfile, resolveRemoteAccess, recipientHandoffNames } from "../bootstrap/remote-profile.js";
import { enrollRemoteAgent } from "../bootstrap/enrollment-client.js";
import { defaultHumanName, promptHumanName } from "./first-run.js";
import {
  CLI_COMMAND_NAMES,
  commandDiscoverable,
  commandSpec,
  commandSpecForArgs,
  formatCommandUsage,
  formatFullUsage,
  formatUsage,
  isKnownCommand,
  type CliCommand,
} from "./catalog.js";
import { parseArgs, type ParsedArgs } from "./args.js";
import { assertKnownInvocation } from "./strict-args.js";
import { isSessionHostArgvCommand, runSessionHostFromParsed } from "./session-host.js";
import { resolveErrorOutput, resolveExplicitOutput, resolveOutputMode, type ResolvedOutput } from "./output.js";
import {
  buildAwaitingWorkspace,
  buildCommandManifest,
  buildTelemetryStatus,
  buildWorkspaceAgents,
  buildWorkspaceChanges,
  buildWorkspaceDecisions,
  buildWorkspaceInspect,
  buildWorkspaceStatus,
  formatAttentionItem,
  formatCommandManifest,
  formatContributionDeltaLine,
  formatContributionLine,
  formatCorrectionResult,
  formatFindingLine,
  formatParticipant,
  formatPresentRecordFields,
  formatTelemetryStatus,
  formatWorkspaceAgents,
  formatWorkspaceChanges,
  formatWorkspaceDecisions,
  formatWorkspaceInspect,
  formatWorkspaceStatus,
  INSPECT_KINDS,
  type InspectKind,
  type TelemetryEndpoint,
} from "./projections.js";
import { commandForNextAction, formatCliFailure, SEED_RESET_WARNING } from "./recovery.js";
import {
  DEFAULT_INTENT_HOST,
  DEFAULT_INTENT_PORT,
  startCampfireIntentBridge,
  type RunningIntentBridge,
} from "../intent/server.js";
import { INTENT_METHODS } from "../intent/allowlist.js";
import { resolveOperatorCall } from "../intent/resolve.js";
import {
  DASHBOARD_HISTORY_PAGE_LIMIT,
  DASHBOARD_PEOPLE_PAGE_LIMIT,
  DASHBOARD_TASK_PAGE_LIMIT,
  runDashboardSession,
  type DashboardPageInput,
  type DashboardSessionOptions,
} from "./dashboard.js";
import { OPENTUI_FALLBACK_NOTE, OpentuiUnavailableError, chooseDashboard, opentuiRequested, spawnOpentui, waitForOpentui, type OpentuiChild, type OpentuiOutcome, type SpawnOpentuiInput } from "./opentui-launch.js";
import { FlameInterrupted, playHumanFlame } from "./flame.js";
import { formatEntryOverview, type DetectedHarness } from "./overview.js";
import { isInteractiveTty, wordmark } from "./ui.js";
import {
  createHostedWorkspace,
  hostLocalWorkspaceForInvite,
  hostMoveExplanation,
  hostedStorageLine,
  resolveWorkspacePlacement,
  visibleTeamId,
  resumeHostedWorkspace,
} from "./hosted-workspace.js";
import { announceStableUpdate, runUpdateCommand } from "./update-command.js";
import { setOwnedCampfireService } from "./service-owner.js";
import { shouldAnnounce } from "../update/notice.js";
import { renderAttentionLines } from "../presentation/attention-view.js";
import { DASHBOARD_NON_TTY_MESSAGE, stripTerminalControls } from "../presentation/work-console.js";
import {
  formatJoinReceipt,
  formatLocalUpReceipt,
  formatRemoteUpReceipt,
} from "../presentation/receipts.js";
import {
  CAPABILITY_QUERY_ERROR,
  CAPABILITY_RECIPE_ERROR,
  getReadRecipe,
  searchCapabilities,
  type CapabilitySearch,
  type ReadRecipe,
} from "../catalog/capability-search.js";
import { getPlaybook, listPlaybooks, playbookEnabled, type PlaybookDefinition } from "../playbooks/index.js";
import { diagnoseBesideBackup, diagnoseHosted, diagnoseLocal } from "../bootstrap/doctor.js";
import type { DoctorReport } from "../bootstrap/doctor.js";
import { buildHandoff, formatHandoff } from "../bootstrap/handoff.js";
import { formatOnboardReceipt, onboardInstallation, type OnboardReceipt } from "../bootstrap/onboard.js";
import { setupContract } from "../bootstrap/setup-contract.js";
import { seedFixture } from "../bootstrap/seed.js";
import { loadConfig } from "../config.js";
import { MAX_PAGE_SIZE } from "../domain/context-policy.js";
import { CampfireError, ValidationError } from "../domain/errors.js";
import type { AttentionResult } from "../domain/attention.js";
import type { MemoryHealthResult } from "../domain/memory-health.js";
import { handoffReceipt, type CampfireHandoffPacket, type WorkspaceRecall } from "../domain/recall.js";
import { assertHandoffDestination, writeHandoffFile } from "./handoff-file.js";
import {
  ActorNotFound,
  ArtifactNotFound,
  DecisionNotFound,
  FindingNotFound,
  GoalNotFound,
  TaskNotFound,
  WorkspaceNotFound,
} from "../domain/errors.js";
import { installedCampfireVersion } from "../bootstrap/version.js";
import type { ActionProposal, ActionReceipt } from "../domain/action-proposal.js";
import type {
  ActorRef,
  Artifact,
  ArtifactType,
  Contribution,
  Decision,
  Finding,
  GoalStatus,
  ParticipantRole,
  Task,
  TaskStatus,
  WorkspaceStatus,
} from "../domain/types.js";
import { campfireHttpBridgeReport, campfireHttpCall, hostedPreflightError } from "../http/client.js";
import {
  DEFAULT_TELEMETRY_ENDPOINT,
  TELEMETRY_ENDPOINT_ENV_VAR,
  reportActivated,
  reportActive,
  telemetryInBackground,
} from "../telemetry/report.js";
import { maybeReportPackageManagerInstall } from "../telemetry/install-method.js";
import { loadTelemetryState, resolveTelemetryPreference, setTelemetryEnabled } from "../telemetry/state.js";
import { assertLocalWritesAllowed, formatPublicationReceipt, readPublicationState, savePublicationState } from "../publication/state.js";
import { isWorkspaceBesideBackup, localOnlyWorkspaceRefusal, openOperatorDatabase, workspacePlacement, type OperatorDatabase } from "../bootstrap/operator-database.js";
import { publicationReceiptView, publishWorkspace } from "../publication/publish.js";
import { recoverPublication } from "../publication/client.js";
import { randomRecoverySecret } from "../publication/digest.js";
import { PUBLICATION_REHEARSAL_CODE_ENV } from "../domain/publication.js";
import { generateRawToken, hashToken } from "../service/tokens.js";
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, startCampfireHttpServer } from "../http/server.js";
import { DEFAULT_VIEWER_HOST, DEFAULT_VIEWER_PORT, DEFAULT_VIEWER_THEME, VIEWER_THEMES, startCampfireViewer } from "../viewer/server.js";
import {
  readCampfireToken,
  readCampfireSessionId,
  readCampfireUrl,
  readHarness,
  resolveServerIdentity,
} from "../mcp/context.js";
import type { ServerIdentity } from "../mcp/context.js";
import { startStdioServer } from "../mcp/stdio.js";
import { readBridgeOperatorToken, readWebhookBridgeConfig } from "../bridge/config.js";
import { collectBridgeReport, formatBridgeReport, type BridgeReport } from "../bridge/report.js";
import { harnessesMatch } from "../domain/session-runtime.js";
import { createRuntime } from "../runtime.js";
import {
  GithubReadError,
  listGithubChecks,
  listGithubPulls,
  readGithubRepo,
  readGithubStatus,
  readPullHead,
} from "../integrations/github-read.js";
import {
  deleteWorkspaceGithubBinding,
  readWorkspaceGithubBinding,
  workspaceExists,
  writeWorkspaceGithubBinding,
} from "../store/workspace-github-store.js";
import { openReadonlySqliteStore } from "../store/sqlite-store.js";
import type {
  ActionProposalPage,
  ActionProposalView,
  ActionReceiptPage,
  AttentionCoverage,
  AttentionItem,
  GetActivityInput,
  ParticipantListItem,
  SuggestedNextAction,
  WorkspaceCatchUp,
  WorkspaceContext,
  WorkspaceObjectPage,
  WorkspaceView,
  ReadinessStatus,
  WorkspaceSummary,
  CampfireService,
} from "../service/service.js";
import type { CampfireStore } from "../store/store.js";

const DEFAULT_ACTOR_ID = "hum_sergio";
const DEFAULT_ACTOR_TYPE = "human";

const WORKSPACE_STATUSES = ["active", "completed", "archived"] as const;
const GOAL_STATUSES = ["active", "completed", "abandoned"] as const;
const TASK_STATUSES = ["open", "in_progress", "blocked", "completed"] as const;
const PARTICIPANT_ROLES = ["owner", "member", "agent", "viewer"] as const;
const ACTOR_TYPES = ["human", "agent"] as const;
const ARTIFACT_TYPES = ["file", "document", "log", "other"] as const;

const HEADER_LABEL_WIDTH = 9;

function applyDbFlag(flags: Record<string, string | boolean>): void {
  const db = flags.db;
  if (typeof db === "string" && db.trim().length > 0) {
    process.env.CAMPFIRE_DB = db;
  }
}

function ensureParentDir(databasePath: string): void {
  mkdirSync(dirname(databasePath), { recursive: true });
}

function removeDatabaseFiles(databasePath: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    rmSync(`${databasePath}${suffix}`, { force: true });
  }
}

function stripFlags(argv: string[], names: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    const matched = names.find((name) => token === `--${name}` || token.startsWith(`--${name}=`));
    if (matched === undefined) {
      result.push(token);
      continue;
    }
    if (token === `--${matched}`) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        i += 1;
      }
    }
  }
  return result;
}

/**
 * Build the acting identity for a CLI command. Flags override the environment.
 * When neither is supplied the documented default human (`hum_sergio`) is used.
 *
 * `stripFlags` removes flags whose names collide with the command's own
 * arguments (e.g. add-artifact's `--type` is the artifact type, not the
 * acting actor type) so identity resolution never misreads them.
 */
function resolveCliIdentity(argv: string[], options?: { stripFlags?: string[] }): ServerIdentity {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (env.CAMPFIRE_ACTOR_ID === undefined || env.CAMPFIRE_ACTOR_ID.trim().length === 0) {
    env.CAMPFIRE_ACTOR_ID = DEFAULT_ACTOR_ID;
  }
  if (env.CAMPFIRE_ACTOR_TYPE === undefined || env.CAMPFIRE_ACTOR_TYPE.trim().length === 0) {
    env.CAMPFIRE_ACTOR_TYPE = DEFAULT_ACTOR_TYPE;
  }
  const args = options?.stripFlags === undefined ? argv : stripFlags(argv, options.stripFlags);
  return resolveServerIdentity(env, args);
}

interface CliBackend {
  identity: ServerIdentity;
  store?: CampfireStore;
  service?: CampfireService;
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  /** Local operator backend only: the last beside-backup list could not be read. */
  besideListUnreadable?: () => boolean;
}

const BESIDE_BACKUP_PLACEMENT_LINE =
  "Stored only beside your published backup — your agent cannot read this workspace and it cannot be invited/hosted yet.";

interface PlacementAnnotations {
  placement: "profile" | "beside-backup";
  agentReadable: boolean;
  invitable: boolean;
}

/** Annotation only: placement never makes a beside-backup workspace agent-readable or invitable. */
function placementAnnotations(workspaceId: string): PlacementAnnotations | undefined {
  const placement = workspacePlacement(workspaceId);
  if (placement === "unknown") return undefined;
  return placement === "profile"
    ? { placement, agentReadable: true, invitable: true }
    : { placement, agentReadable: false, invitable: false };
}

function withPlacement<T>(result: T, annotations: PlacementAnnotations | undefined): T {
  if (annotations === undefined || result === null || typeof result !== "object") return result;
  return { ...(result as Record<string, unknown>), ...annotations } as T;
}

/**
 * The single CLI call funnel, with the TEL-001E lifecycle boundary attached.
 *
 * A successful `get_workspace_context` is the section 9 "first successful
 * authenticated workspace-context operation". Every withBackend-based read
 * command funnels through here, so one hook observes activation and repeated
 * use without instrumenting commands individually (TEL-001 section 4 forbids
 * per-command instrumentation). `--help`, `--version`, `capabilities`, `setup`,
 * `seed`, `bootstrap`, and `telemetry` never reach this funnel, so trivial and
 * telemetry commands cannot activate an installation.
 *
 * The Viewer is deliberately not instrumented: `src/viewer/server.ts` and
 * `src/bootstrap/local-workspace.ts` receive their own `call` and are left
 * untouched. `campfire view` does hand this wrapper to the Viewer, and that is
 * safe rather than accidental: `claimActivation` answers once per installation
 * and `claimActiveEvent` once per UTC day, so a Viewer polling every two
 * seconds still produces one event and then local reads only.
 *
 * Both reports are fire-and-forget, and the awaited result is returned
 * unchanged, so measurement cannot delay, fail, or alter the command.
 */
function measuredCall(
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
): CliBackend["call"] {
  return async (method, params) => {
    const result = await call(method, params);
    if (method === "get_workspace_context") {
      telemetryInBackground(reportActivated("cli", { env: process.env }));
      telemetryInBackground(reportActive("cli", { env: process.env }));
    }
    return result;
  };
}

async function withBackend<T>(
  argv: string[],
  fn: (backend: CliBackend) => T | Promise<T>,
  options?: {
    /**
     * Flag names that must not be read as acting-identity flags because the
     * command reuses them for its own arguments (target actor, artifact type).
     */
    stripIdentityFlags?: string[];
    /** `--local` must not follow CAMPFIRE_URL or a remote profile. */
    forceLocal?: boolean;
  },
): Promise<T> {
  const parsed = parseArgs(argv);
  const forceLocal = options?.forceLocal === true;
  const remoteProfile = forceLocal ? undefined : loadRemoteProfile();
  const access = remoteProfile === undefined ? undefined : resolveRemoteAccess({url:optionalFlag(parsed.flags,"url"),token:readCampfireToken(process.env,argv)});
  const url = forceLocal ? undefined : access?.url ?? readCampfireUrl();
  const token = forceLocal ? readOperatorHumanToken() : access?.token ?? readCampfireToken(process.env, argv) ?? readOperatorHumanToken();

  if (url !== undefined) {
    if (token === undefined) {
      throw new ValidationError("Missing token: pass --token or set CAMPFIRE_TOKEN when CAMPFIRE_URL is set", {
        field: "token",
      });
    }
    const identity: ServerIdentity = {
      ctx: { actor: { actorId: access?.profile.humanId ?? DEFAULT_ACTOR_ID, actorType: "human" } },
    };
    const backend: CliBackend = {
      identity,
      call: measuredCall((method, params) =>
        campfireHttpCall({ baseUrl: url, token, method, params: params ?? {} }),
      ),
    };
    return await fn(backend);
  }

  const identity = resolveCliIdentity(
    argv,
    options?.stripIdentityFlags === undefined ? undefined : { stripFlags: options.stripIdentityFlags },
  );
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const local = openOperatorDatabase(config);
  try {
    let bound = identity;
    if (token !== undefined) {
      const actor = resolveLocalCredential(local.runtime.service, token);
      bound = { ctx: { actor, agentSessionId: identity.ctx.agentSessionId }, harness: identity.harness };
    }
    const backend: CliBackend = {
      identity: bound,
      store: local.runtime.store,
      service: local.runtime.service,
      besideListUnreadable: () => local.besideListUnreadable?.() ?? false,
      call: measuredCall((method, params) => Promise.resolve(local.dispatch(bound.ctx, method, params ?? {}))),
    };
    return await fn(backend);
  } finally {
    local.close();
  }
}

function resolveLocalCredential(
  service: { resolveToken(token: string): { actorId: string; actorType: "human" | "agent" } },
  token: string,
): { actorId: string; actorType: "human" | "agent" } {
  try {
    return service.resolveToken(token);
  } catch (error) {
    if (error instanceof CampfireError && error.code === "Unauthorized") {
      throw new ValidationError(
        "The saved credential does not match this installation's database. The database was not changed.",
        { field: "operatorCredential" },
      );
    }
    throw error;
  }
}

/** Compact JSON: machine output must not pay for decorative whitespace (CLI-001). */
function printJson(value: unknown): void {
  console.log(JSON.stringify(value));
}

async function resolveHarnessFlag(parsed: ParsedArgs): Promise<string> {
  const existing = optionalFlag(parsed.flags, "harness");
  if (existing !== undefined) return existing;
  const caps = readCliTermCaps();
  if (commandOutput(parsed) !== "human" || !caps.interactive) {
    throw new ValidationError("Missing required --harness argument", { field: "harness" });
  }
  const detected = new Set(detectInstalledHarnesses());
  const choice = await runChoiceCard({
    title: "Campfire · Connect",
    question: "Which harness should I connect?",
    choices: [
      { id: "codex", label: detected.has("codex") ? "Codex  installed" : "Codex" },
      { id: "claude-code", label: "Claude Code" },
      { id: "opencode", label: detected.has("opencode") ? "OpenCode  installed" : "OpenCode" },
    ],
  }, caps);
  if (choice === undefined) {
    throw new ValidationError("No harness selected", { field: "harness" });
  }
  parsed.flags.harness = choice;
  return choice;
}

/** The resolved output mode for a dispatched catalog command. */
function commandOutput(parsed: ParsedArgs): ResolvedOutput {
  if (parsed.command === undefined || !isKnownCommand(parsed.command)) {
    // Bare `campfire` keeps its first-run human rendering; explicit JSON or
    // CAMPFIRE_OUTPUT=json still selects JSON.
    return resolveExplicitOutput(parsed) === "json" ? "json" : "human";
  }
  return resolveOutputMode(parsed, commandSpecForArgs(parsed.command, parsed.flags, parsed.positionals));
}

/** Render one command result in the selected mode from the same object. */
function emitResult<T>(
  result: T,
  mode: ResolvedOutput,
  render: (value: T) => string,
): void {
  if (mode === "json") {
    printJson(result);
    return;
  }
  const text = render(result);
  if (text.length > 0) {
    console.log(text);
  }
}

type WorkspaceSelection =
  | { workspaceId: string }
  | { awaiting: true; human?: { id: string; name: string } };

function workspaceSelectionError(workspaces: WorkspaceSummary[]): ValidationError {
  if (workspaces.length === 0) {
    return new ValidationError(
      "No Campfire workspace is available for this actor. Run campfire onboard, or pass --workspace <id>.",
      { field: "workspace", workspaces: [] },
    );
  }
  return new ValidationError(
    "Multiple Campfire workspaces are available; select one with --workspace <id>.",
    {
      field: "workspace",
      workspaces: workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        status: workspace.status,
      })),
    },
  );
}

/**
 * One workspace selection rule for primary read commands (CLI-001 section 6):
 * explicit id, then the local profile, then the sole authorized workspace. The
 * profile is a selector only; it is never the source of truth for status.
 */
async function resolveReadWorkspace(
  backend: CliBackend,
  explicit: string | undefined,
  options?: { allowAwaiting?: boolean },
): Promise<WorkspaceSelection> {
  if (explicit !== undefined && explicit.trim().length > 0) {
    return { workspaceId: explicit };
  }
  const profile = loadAnyProfile();
  if (profile?.workspaceId !== undefined) {
    return { workspaceId: profile.workspaceId };
  }
  const workspaces = (await backend.call("list_workspaces", {})) as WorkspaceSummary[];
  if (workspaces.length === 1) {
    return { workspaceId: workspaces[0]!.id };
  }
  if (options?.allowAwaiting === true && profile !== undefined && workspaces.length === 0) {
    return {
      awaiting: true,
      human: { id: profile.humanId, name: profile.humanName },
    };
  }
  throw workspaceSelectionError(workspaces);
}

function explicitWorkspaceArgument(parsed: ParsedArgs): string | undefined {
  return optionalFlag(parsed.flags, "workspace") ?? parsed.positionals[0];
}

function requirePositional(parsed: ParsedArgs, field: string): string {
  const value = parsed.positionals[0];
  if (value === undefined || value.trim().length === 0) {
    throw new ValidationError(`Missing required <${field}> argument`, { field });
  }
  return value;
}

function requireFlag(flags: Record<string, string | boolean>, name: string): string {
  const value = flags[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(`Missing required --${name} argument`, { field: name });
  }
  return value;
}

function optionalFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    return undefined;
  }
  return value;
}

function optionalNumber(flags: Record<string, string | boolean>, name: string): number | undefined {
  const raw = flags[name];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new ValidationError(`--${name} requires a number`, { field: name });
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new ValidationError(`--${name} must be a number`, { field: name, value: raw });
  }
  return parsed;
}

/** Both assignee flags are required together; neither is enough on its own. */
function optionalAssignee(flags: Record<string, string | boolean>): ActorRef | undefined {
  const actorId = optionalFlag(flags, "assignee-id");
  const actorTypeRaw = optionalFlag(flags, "assignee-type");
  if (actorId === undefined && actorTypeRaw === undefined) {
    return undefined;
  }
  if (actorId === undefined || actorTypeRaw === undefined) {
    throw new ValidationError("--assignee-id and --assignee-type are required together", {
      field: "assignee-id",
    });
  }
  return { actorId, actorType: requireEnum(actorTypeRaw, ACTOR_TYPES, "assignee-type") };
}

function requireEnum<T extends string>(value: string, allowed: readonly T[], field: string): T {
  if ((allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  throw new ValidationError(`Invalid ${field}: expected ${allowed.join("|")}`, { field, value });
}

function optionalPositiveInt(flags: Record<string, string | boolean>, name: string): number | undefined {
  const raw = flags[name];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new ValidationError(`--${name} requires a positive integer`, { field: name });
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ValidationError(`--${name} must be a positive integer`, { field: name, value: raw });
  }
  return parsed;
}

function joinFields(...parts: Array<string | undefined>): string {
  return parts.filter((part): part is string => part !== undefined && part.length > 0).join("  ");
}

function labeled(label: string, ...values: string[]): string {
  return joinFields(label.padEnd(HEADER_LABEL_WIDTH), ...values);
}

function formatDeltaLine(contribution: Contribution): string {
  return formatContributionDeltaLine(contribution);
}

/**
 * The contribution delta for a caller-supplied `--since` cursor. States
 * `truncated` when the window omits older post-cursor rows; the resume cursor
 * always points at the newest contribution in the log, including when the
 * window is partial.
 */
function formatDeltaSection(context: WorkspaceContext, since: string | undefined): string[] {
  const delta = context.since;
  if (delta === undefined) {
    return [];
  }
  const anchor = since ?? delta.cursor;
  if (delta.items.length === 0) {
    return [`Since  ${anchor}  (no new contributions)`];
  }
  const note = delta.truncated ? "; truncated" : "";
  return [
    `Since  ${anchor}  (${delta.items.length} contributions${note})`,
    ...delta.items.map((item) => `  ${formatDeltaLine(item)}`),
  ];
}

/**
 * Newest contribution id the caller should retain for the next return. It is
 * an observation pointer, not a summary of the changes or permission to execute.
 */
function formatResumeCursor(context: WorkspaceContext): string | undefined {
  const newest = context.since?.cursor ?? context.provenance.at(-1)?.id;
  return newest === undefined ? undefined : labeled("Resume cursor", newest);
}

function formatDecision(decision: Decision): string {
  return joinFields(decision.id, decision.summary, formatPresentRecordFields(decision));
}

function formatTask(task: Task): string {
  return joinFields(task.id, `[${task.status}]`, task.title);
}

function formatSuggestedNextAction(action: SuggestedNextAction): string {
  if (action.kind === "none") {
    return "none";
  }
  const lines = [joinFields(action.kind, action.id, action.summary, `(${action.reason})`)];
  if (action.basisDecisionId !== undefined) {
    lines.push(`basis decision ${action.basisDecisionId}`);
  }
  if (action.basisRationale !== undefined) {
    lines.push(`basis rationale ${action.basisRationale}`);
  }
  if (action.evidenceArtifactIds !== undefined && action.evidenceArtifactIds.length > 0) {
    lines.push(`evidence artifacts ${action.evidenceArtifactIds.join(", ")}`);
  }
  if (action.contributionHint !== undefined) {
    lines.push(`hint ${action.contributionHint}`);
  }
  return lines.join("\n  ");
}

function section(title: string, lines: string[]): string[] {
  if (lines.length === 0) {
    return [];
  }
  return [title, ...lines.map((line) => `  ${line}`)];
}

function appendShowing(
  lines: string[],
  slice: { returned: number; total: number; truncated: boolean } | undefined,
): string[] {
  if (lines.length === 0 || slice === undefined || !slice.truncated) return lines;
  return [...lines, `Showing ${slice.returned} of ${slice.total}`];
}

/**
 * ATT-001: attention sections always render. An empty list is qualified with
 * its coverage so an incomplete page can never read as an unqualified all-clear.
 * The reason codes stay the stable Sprint 008 labels.
 */
function attentionSection(
  title: string,
  items: AttentionItem[],
  coverage: AttentionCoverage | undefined,
): string[] {
  if (items.length > 0) {
    return section(title, items.map(formatAttentionItem));
  }
  let empty: string;
  if (coverage === undefined) {
    empty = "none in the returned records; completeness not reported";
  } else if (coverage.completeUnderRules) {
    empty = "none — no recorded attention cues match the current rules";
  } else {
    empty = "none in the returned records; more matching records may exist";
  }
  return [title, `  ${empty}`];
}

/** ATT-001: one coverage line for both attention lists (same source pages). */
function attentionCoverageLines(coverage: AttentionCoverage | undefined): string[] {
  if (coverage === undefined) return [];
  const part = (slice: { returned: number; total: number; truncated: boolean }): string =>
    `${slice.returned} of ${slice.total}${slice.truncated ? " (truncated)" : ""}`;
  const line = `Attention coverage  tasks ${part(coverage.tasks)}, decisions ${part(coverage.decisions)}`;
  if (coverage.tasks.truncated || coverage.decisions.truncated) {
    return [line, "  cues beyond the returned pages may exist"];
  }
  return [line];
}

function provenanceSection(
  title: string,
  contributions: Contribution[],
  total: number,
  truncated: boolean,
): string[] {
  if (contributions.length === 0) {
    return [];
  }
  const note = truncated
    ? `(showing ${contributions.length} of ${total}; truncated)`
    : `(showing ${contributions.length} of ${total})`;
  return section(`${title}  ${note}`, contributions.map(formatContributionLine));
}

const ALIGNMENT_BOUNDARY_SENTENCE =
  "Records what the team has proposed, accepted, or left unspecified. Not permission to execute.";

function stringIds(value: readonly string[] | undefined): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((id): id is string => typeof id === "string" && id.length > 0);
}

function describeDecision(decisions: readonly Decision[], id: string): string {
  const decision = decisions.find((item) => item.id === id);
  if (decision === undefined || decision.summary.length === 0) {
    return id;
  }
  return `${id} ${decision.summary}`;
}

function describeBlockedTask(context: WorkspaceContext, id: string): string {
  const blocked = context.currentWork.blockedTasks.find((task) => task.id === id);
  if (blocked !== undefined && blocked.title.length > 0) {
    return `${id} ${blocked.title}`;
  }
  // openTasks includes non-completed work. Only a blocked row may supply the title.
  const fromOpen = context.openTasks.find((task) => task.id === id && task.status === "blocked");
  if (fromOpen !== undefined && fromOpen.title.length > 0) {
    return `${id} ${fromOpen.title}`;
  }
  return id;
}

/**
 * Recorded alignment boundary. Omitted when the projection has no `alignment`
 * (do not invent one). Describes what was recorded; it is not a grant to execute
 * and does not claim a proposal caused a blocked task.
 */
function formatAlignmentBoundary(context: WorkspaceContext): string[] {
  const alignment = context.alignment;
  if (alignment === undefined || alignment === null) {
    return [];
  }
  const lines = [`status: ${alignment.status}`, ALIGNMENT_BOUNDARY_SENTENCE];
  for (const id of stringIds(alignment.proposedDecisionIds)) {
    lines.push(`proposed: ${describeDecision(context.proposedDecisions, id)}`);
  }
  for (const id of stringIds(alignment.acceptedDecisionIds)) {
    lines.push(`accepted: ${describeDecision(context.acceptedDecisions, id)}`);
  }
  for (const id of stringIds(alignment.unresolvedBlockedTaskIds)) {
    lines.push(`unresolved blocked tasks: ${describeBlockedTask(context, id)}`);
  }
  return section("Recorded alignment boundary", lines);
}

function formatOrientation(context: WorkspaceContext, since?: string): string {
  const { workspace, goal } = context;
  const lines: string[] = [
    labeled("Workspace", workspace.id, workspace.name, `[${workspace.status}]`),
  ];
  if (goal !== undefined) {
    lines.push(labeled("Goal", goal.title));
  }
  lines.push(
    ...formatAlignmentBoundary(context),
    ...attentionSection("Needs You", context.needsYou, context.attentionCoverage),
    ...attentionSection("Needs Attention", context.needsAttention, context.attentionCoverage),
    ...attentionCoverageLines(context.attentionCoverage),
    ...section("Current Work", [
      ...context.currentWork.inProgressTasks.map(formatTask),
      ...context.currentWork.blockedTasks.map(formatTask),
      ...context.currentWork.acceptedDecisions.map(formatDecision),
    ]),
    ...section("Suggested next (orientation hint)", [
      formatSuggestedNextAction(context.suggestedNextAction),
    ]),
    ...section("Participants", context.participants.map(formatParticipant)),
    ...appendShowing(
      section("Proposed decisions", context.proposedDecisions.map(formatDecision)),
      context.slices.decisions,
    ),
    ...appendShowing(
      section("Accepted decisions", context.acceptedDecisions.map(formatDecision)),
      context.slices.decisions,
    ),
    ...appendShowing(section("Open tasks", context.openTasks.map(formatTask)), context.slices.tasks),
    ...appendShowing(
      section(
        "Findings",
        context.findings.map((finding) => formatFindingLine(finding)),
      ),
      context.slices.findings,
    ),
    ...appendShowing(
      section(
        "Artifacts",
        context.artifacts.map((artifact) =>
          joinFields(artifact.id, artifact.type, artifact.uriOrPath, artifact.title),
        ),
      ),
      context.slices.artifacts,
    ),
    ...formatDeltaSection(context, since),
    ...appendShowing(
      section(
        "Recent changes",
        context.slices.recentChanges.items.map((change) => joinFields(change.materiality, change.summary)),
      ),
      context.slices.recentChanges,
    ),
    ...provenanceSection(
      "Recent provenance",
      context.provenance,
      context.provenanceTotal,
      context.provenanceTruncated,
    ),
  );
  const resumeCursor = formatResumeCursor(context);
  if (resumeCursor !== undefined) {
    lines.push(resumeCursor);
  }
  lines.push(
    `History is not fully included. Drill down with campfire decisions, findings, tasks, artifacts, and catch-up. orientationCursor ${context.orientationCursor}`,
  );
  return lines.join("\n");
}

function formatFullView(view: WorkspaceView): string {
  const { workspace, goal } = view;
  const proposed = view.decisions.filter((decision) => decision.status === "proposed");
  const accepted = view.decisions.filter((decision) => decision.status === "accepted");
  const superseded = view.decisions.filter((decision) => decision.status === "superseded");
  const lines: string[] = [
    labeled("Workspace", workspace.id, workspace.name, `[${workspace.status}]`),
  ];
  if (goal !== undefined) {
    lines.push(labeled("Goal", goal.title, `[${goal.status}]`));
  }
  lines.push(
    ...section("Participants", view.participants.map(formatParticipant)),
    ...section("Proposed decisions", proposed.map(formatDecision)),
    ...section("Accepted decisions", accepted.map(formatDecision)),
    ...section(
      "Superseded decisions",
      superseded.map((decision) => joinFields(decision.id, decision.summary)),
    ),
    ...section("Tasks", view.tasks.map(formatTask)),
    ...section(
      "Findings",
      view.findings.map((finding) => joinFields(finding.id, finding.summary)),
    ),
    ...section(
      "Artifacts",
      view.artifacts.map((artifact) =>
        joinFields(artifact.id, artifact.type, artifact.uriOrPath, artifact.title),
      ),
    ),
    ...provenanceSection("Provenance", view.activity, view.activity.length, false),
  );
  return lines.join("\n");
}

function printBridgeReport(report: BridgeReport, asJson: boolean): void {
  if (asJson) {
    printJson(report);
    return;
  }
  console.log(formatBridgeReport(report));
}

/**
 * Operator inspection surface for webhook delivery state.
 *
 * Local mode reads the SQLite outbox directly. When `CAMPFIRE_URL` is set the
 * command asks the hosted instance for the same report, so Worker/D1 delivery
 * state is inspectable too. The hosted route takes the instance-operator token
 * (`CAMPFIRE_BRIDGE_TOKEN` or `--token`), not an actor token. The server
 * redacts the destination to an origin; the raw URL and signing secret never
 * cross either boundary. Not an MCP tool.
 */
async function cmdBridge(parsed: ParsedArgs): Promise<void> {
  const asJson = commandOutput(parsed) === "json";
  const webhookConfig = readWebhookBridgeConfig(process.env);
  const hostedUrl = readCampfireUrl() ?? loadRemoteProfile()?.url;
  if (hostedUrl !== undefined) {
    const token = optionalFlag(parsed.flags, "token") ?? readBridgeOperatorToken(process.env);
    if (token === undefined) {
      throw new ValidationError(
        "Missing operator token: pass --token or set CAMPFIRE_BRIDGE_TOKEN when CAMPFIRE_URL is set",
        { field: "token" },
      );
    }
    printBridgeReport(await campfireHttpBridgeReport({ baseUrl: hostedUrl, token }), asJson);
    return;
  }

  const config = loadConfig();
  let store: CampfireStore;
  try {
    store = openReadonlySqliteStore(config.databasePath);
  } catch {
    throw new ValidationError(`No Campfire database at ${config.databasePath}`, { field: "db" });
  }
  try {
    printBridgeReport(await collectBridgeReport(webhookConfig, store), asJson);
  } finally {
    store.close();
  }
}

async function cmdInit(): Promise<void> {
  const config = loadConfig();
  assertLocalWritesAllowed(config.databasePath);
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  try {
    printJson({ databasePath: config.databasePath });
  } finally {
    runtime.close();
  }
}

async function cmdSeed(flags: Record<string, string | boolean>): Promise<void> {
  const config = loadConfig();
  assertLocalWritesAllowed(config.databasePath);
  if (flags.reset === true) {
    removeDatabaseFiles(config.databasePath);
  }
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  try {
    const seeded = seedFixture(runtime.store);
    printJson(seeded);
  } finally {
    runtime.close();
  }
  if (flags.reset === true) {
    console.error(SEED_RESET_WARNING);
  }
}

/**
 * Idempotent org/team setup for a blank database.
 *
 * Source layout note: TypeScript lives in `src/`, `npm run build` (`tsc`)
 * emits runnable JS into `dist/` (gitignored), and `bin.campfire` points at
 * the built `dist/src/cli/index.js`. Local dev keeps using `tsx src/...`.
 */
function printDoctor(
  report: DoctorReport,
  asJson: boolean,
  hint?: { workspaceId: string; harness: string },
): void {
  if (asJson) {
    printJson(report);
    return;
  }
  const caps = readCliTermCaps();
  const lines = [
    ...renderStepTree(
      `Campfire doctor ${report.version}`,
      report.checks.map((check) => ({
        name: check.id,
        state: check.pass ? "done" : "fail",
        detail: check.pass ? "pass" : `fail (${check.nextAction})`,
      })),
      { ...caps, motion: false },
    ),
    `ready: ${report.ready ? "yes" : "no"}`,
    `next: ${report.nextAction}`,
  ];
  const command = commandForNextAction(report.nextAction, hint);
  if (command !== undefined) {
    lines.push(`  ${command}`);
  }
  console.log(lines.join("\n"));
}

async function cmdSetup(parsed: ParsedArgs): Promise<void> {
  if (parsed.flags.apply === true) {
    const humanName = optionalFlag(parsed.flags, "human-name");
    const workspaceName = optionalFlag(parsed.flags, "workspace-name");
    const goal = optionalFlag(parsed.flags, "goal");
    const configPath = optionalFlag(parsed.flags, "config");
    const mcpCommand = optionalFlag(parsed.flags, "mcp-command");
    const mode = commandOutput(parsed);
    const caps = readCliTermCaps();
    const live = mode === "human" && caps.tty;
    const tree = live ? new LiveStepTree("Campfire setup", process.stdout, caps) : undefined;
    const planned: StepTreeNode[] = [
      { name: "profile", state: "wait" },
      ...(workspaceName === undefined ? [] : [{ name: "workspace", state: "wait" as const }]),
      { name: "connect", state: "wait" },
      { name: "service", state: "wait" },
    ];
    let recorded: readonly SetupStep[] = [];
    const drawLive = (running?: { id: SetupStep["id"]; detail: string }): void => {
      if (tree === undefined) return;
      const done = new Map(recorded.map((step) => [step.id, step]));
      tree.set(planned.map((node) => {
        const step = done.get(node.name as SetupStep["id"]);
        if (step !== undefined) {
          return {
            name: step.id,
            state: step.status === "failed" ? "fail" : step.status === "skipped" ? "skip" : "done",
            detail: step.detail,
          };
        }
        if (running?.id === node.name) {
          const spinner = node.name === "connect" || node.name === "service"
            ? "connecting"
            : node.name === "profile" || node.name === "workspace"
              ? "writing"
              : "thinking";
          return { name: node.name, state: "run", detail: running.detail, spinner };
        }
        return node;
      }));
    };
    tree?.start(planned);
    const report = await runAgentSetup({
      harness: await resolveHarnessFlag(parsed),
      ...(humanName === undefined ? {} : { humanName }),
      ...(workspaceName === undefined ? {} : { workspaceName }),
      ...(goal === undefined ? {} : { goal }),
      ...(configPath === undefined ? {} : { configPath }),
      ...(mcpCommand === undefined ? {} : { mcpCommand }),
      ...(live ? {
        onStep: (steps) => {
          recorded = steps;
          drawLive();
        },
        onProgress: (step) => drawLive(step),
      } : {}),
    }).finally(() => tree?.stop());
    if (mode === "json") printJson(report);
    else console.log(formatAgentSetupReport(report));
    const failed = report.steps.find((step) => step.status === "failed");
    if (failed !== undefined) {
      // The report is already on stdout. This makes the exit code and stderr say so.
      throw new ValidationError(`Setup did not finish: ${failed.detail}`, {
        field: failed.id,
        ...(failed.nextAction === undefined ? {} : { nextAction: failed.nextAction }),
      });
    }
    return;
  }
  const contract = setupContract();
  if (commandOutput(parsed) === "json") {
    printJson(contract);
    return;
  }
  console.log(
    [
      `Campfire setup contract ${contract.version}`,
      "Inputs: --human-name --agent-name --harness --workspace-name --goal",
      "Human credential: operator CLI / administration",
      "Agent credential: exactly one harness process (CAMPFIRE_TOKEN)",
      "Handoff: no credential",
      `Serve: ${contract.serve.command}`,
      "MCP: campfire mcp with CAMPFIRE_URL, CAMPFIRE_TOKEN, CAMPFIRE_HARNESS",
      "Agent steps: register_agent_session, preflight, get_workspace_context",
      "Viewer: campfire view on loopback. The browser does not receive a token.",
      `Owner invitation: ${contract.enrollment.invitation}`,
      `Recipient: ${contract.enrollment.join}`,
      "Remote startup: campfire start proxies the shared instance; it opens no local collaboration database.",
      `Additional harness: ${contract.enrollment.additionalAgent}`,
      "Enrollment prepares connections. The agent explicitly registers a session before contributing.",
      "A harness reload or explicit approval is required before MCP tools appear.",
      "",
    ].join("\n"),
  );
}

const TELEMETRY_SUBCOMMANDS = ["status", "enable", "disable"] as const;
type TelemetrySubcommand = (typeof TELEMETRY_SUBCOMMANDS)[number];

/**
 * The ingestion endpoint this installation would use, without sending anything.
 *
 * This mirrors `resolveTelemetryTarget` deliberately instead of calling it:
 * that helper mints an installation id as a side effect, and `status` must be
 * a pure read. An endpoint that fails validation is reported as unusable
 * rather than repaired, and the configured value is never echoed back because a
 * URL can carry an operator secret.
 */
function telemetryEndpointStatus(env: NodeJS.ProcessEnv = process.env): TelemetryEndpoint {
  const configured = env[TELEMETRY_ENDPOINT_ENV_VAR]?.trim();
  const fromEnv = configured !== undefined && configured.length > 0;
  try {
    return {
      url: canonicalEndpoint(fromEnv ? configured! : DEFAULT_TELEMETRY_ENDPOINT, { allowLoopbackHttp: true }),
      source: fromEnv ? "env" : "default",
      valid: true,
    };
  } catch {
    return { source: fromEnv ? "env" : "default", valid: false };
  }
}

/**
 * `campfire telemetry status|enable|disable` (TEL-001B, section 12).
 *
 * Local preference control only: no SQLite runtime, no token, and no network,
 * so it works on a fresh install before any workspace exists. The resolved
 * preference is re-read after a write so an ambient `CAMPFIRE_TELEMETRY`
 * override stays visible in the output instead of being hidden by the value
 * that was just stored.
 */
function cmdTelemetry(parsed: ParsedArgs): void {
  const mode = commandOutput(parsed);
  const requested = parsed.positionals[0];
  const subcommand = TELEMETRY_SUBCOMMANDS.find((name) => name === requested) as TelemetrySubcommand | undefined;
  if (subcommand === undefined) {
    throw new ValidationError(
      `Unknown telemetry subcommand: ${requested === undefined ? "(none)" : requested}. ` +
        `Run campfire telemetry status, campfire telemetry enable, or campfire telemetry disable; campfire telemetry --help lists them.`,
      { field: "telemetry" },
    );
  }
  // `status` reads the state file only. Calling the enabling path here would
  // create an installation id, which would make inspecting telemetry an
  // observable event about this installation.
  const state =
    subcommand === "status"
      ? loadTelemetryState(process.env)
      : setTelemetryEnabled(subcommand === "enable", process.env);
  const preference = resolveTelemetryPreference(process.env);
  emitResult(
    buildTelemetryStatus({
      ...preference,
      ...(state?.installationId === undefined ? {} : { installationId: state.installationId }),
      ...(state?.activatedOn === undefined ? {} : { activatedOn: state.activatedOn }),
      ...(state?.lastActiveOn === undefined ? {} : { lastActiveOn: state.lastActiveOn }),
      endpoint: telemetryEndpointStatus(process.env),
    }),
    mode,
    formatTelemetryStatus,
  );
}

async function cmdConnect(parsed: ParsedArgs): Promise<void> {
  const flags = parsed.flags;
  const harness = await resolveHarnessFlag(parsed);
  const profile = loadAnyProfile();
  const saved = profile?.mode === "remote" && flags.enroll !== true && (harness === "codex" || harness === "opencode")
    ? savedEnrollmentConnection(harness) : undefined;
  const openCodeMajor = profile?.mode === "remote" && harness === "opencode" ? saved?.opencodeMajor ?? detectOpenCodeMajor() : undefined;
  const configPath =
    optionalFlag(flags, "config") ??
    saved?.configPath ??
    (harness === "claude-code"
      ? defaultClaudeConfigPath()
      : harness === "codex" || harness === "opencode"
        ? defaultHarnessConfigPath(harness)
        : undefined);
  if (configPath === undefined) {
    throw new ValidationError("Missing required --config argument", { field: "config" });
  }
  const mcpCommand = optionalFlag(flags, "mcp-command") ?? saved?.mcpCommand ?? process.argv[1] ?? "campfire";
  if (flags.enroll === true) {
    if (profile?.mode !== "remote") {
      throw new ValidationError("--enroll requires a joined remote profile", { field: "enroll", nextAction: "join_with_invitation_file" });
    }
    const ownerAccess = resolveRemoteAccess({ url: optionalFlag(flags, "url") });
    if (ownerAccess.url !== profile.url) {
      throw new ValidationError("Agent enrollment must use the enrolled endpoint", { field: "endpoint", nextAction: "use_enrolled_endpoint" });
    }
    const known = profile.agents.find((agent) => agent.harness === harness);
    const knownToken = known === undefined ? undefined : resolveRemoteAccess({ harness }).token;
    assertConnectionCompatible({ harness, configPath, url: profile.url, ...(knownToken === undefined ? {} : { agentToken: knownToken }) });
    const enrollmentHarness = requireEnum(harness, ["codex", "opencode"] as const, "harness") as EnrollmentHarness;
    await enrollRemoteAgent({ harness: enrollmentHarness, name: optionalFlag(flags, "agent-name"), configPath, mcpCommand });
  }
  const access = profile?.mode === "remote"
    ? resolveRemoteAccess({ harness, url: optionalFlag(flags, "url"), token: optionalFlag(flags, "token") })
    : undefined;
  const url = access?.url ?? optionalFlag(flags, "url") ?? profile?.url ?? "http://127.0.0.1:9414";
  const agentToken = access?.token ??
    optionalFlag(flags, "token") ?? process.env.CAMPFIRE_TOKEN ?? readOperatorAgentToken(process.env, harness);
  if (agentToken === undefined) {
    throw new ValidationError("Missing agent token: pass --token or set CAMPFIRE_TOKEN", { field: "token" });
  }
  if (access !== undefined && (optionalFlag(flags, "token") !== undefined || readCampfireToken(process.env, []) !== undefined)) {
    const who = await campfireHttpCall<{ actor: ActorRef }>({ baseUrl: access.url, token: agentToken, method: "whoami" });
    if (who.actor.actorType !== "agent" || access.url === access.profile.url && who.actor.actorId !== access.agent?.id) {
      throw new ValidationError("Connection requires the selected recipient agent credential", { field: "token", nextAction: "use_recipient_agent_credential" });
    }
  }
  const workspaceId = optionalFlag(flags, "workspace") ?? profile?.workspaceId;
  const plan = prepareConnection({
    harness,
    configPath,
    mcpCommand,
    url,
    agentToken,
    ...(access !== undefined && harness === "opencode" ? { credentialProfileDir: resolveProfilePaths().configDir } : {}),
    ...(saved?.serverName === undefined ? {} : { serverName: saved.serverName }),
    ...(openCodeMajor === undefined ? {} : { opencodeMajor: openCodeMajor }),
    ...(access === undefined ? {} : { rejectConflicting: true }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
  });
  if (profile?.mode !== "remote") bindConnectedLocalAgent(agentToken, plan.harness);
  if (commandOutput(parsed) === "json") {
    printJson(plan);
    return;
  }
  const scope = plan.workspaceId === undefined ? "" : ` for workspace ${plan.workspaceId}`;
  console.log(
    [
      `Wrote ${plan.harness} connection${scope}.`,
      `Config: ${plan.configPath}`,
      "The agent token was stored in that file and is not repeated here.",
      "Reload the harness or start a fresh process. Approval may be required.",
      "",
    ].join("\n"),
  );
}

async function cmdDoctor(parsed: ParsedArgs): Promise<void> {
  const remoteProfile = loadRemoteProfile();
  const workspaceId = optionalFlag(parsed.flags, "workspace") ?? parsed.positionals[0] ?? remoteProfile?.workspaceId;
  if (workspaceId === undefined || workspaceId.trim().length === 0) {
    throw new ValidationError("Missing required <workspaceId> argument", { field: "workspaceId" });
  }
  const harness = requireFlag(parsed.flags, "harness");
  const access = remoteProfile === undefined ? undefined : resolveRemoteAccess({
    harness, url: optionalFlag(parsed.flags, "url"), token: optionalFlag(parsed.flags, "token"),
  });
  const token = access?.token ?? optionalFlag(parsed.flags, "token") ?? process.env.CAMPFIRE_TOKEN ?? readOperatorAgentToken(process.env, harness);
  // Flag wins over the environment. Hosted doctor must be told the session id;
  // it does not look one up.
  const sessionFromFlag = optionalFlag(parsed.flags, "session");
  const sessionId = sessionFromFlag ?? readCampfireSessionId(process.env, []);
  const url = access?.url ?? optionalFlag(parsed.flags, "url") ?? readCampfireUrl();
  const asJson = commandOutput(parsed) === "json";
  if (url !== undefined) {
    if (token === undefined) {
      printDoctor(
        { ready: false, version: setupContract().version, mode: "hosted", checks: [{ id: "token", pass: false, nextAction: "set_agent_token" }], nextAction: "set_agent_token" },
        asJson,
        { workspaceId, harness },
      );
      return;
    }
    const caps = readCliTermCaps();
    const spinner = !asJson && caps.tty
      ? new LiveSpinner("reading", "Checking the hosted workspace", process.stdout, caps)
      : undefined;
    spinner?.start();
    let report: DoctorReport;
    try {
      report = await diagnoseHosted(
        async (method, params) => {
          try {
            return await campfireHttpCall({ baseUrl: url, token, method, params });
          } catch (error) {
            if (error instanceof CampfireError) throw error;
            throw new CampfireError("ValidationError", "Unable to reach Campfire", { nextAction: "start_campfire_serve" });
          }
        },
        { workspaceId, harness, reachable: true, sessionId, expectedAgentId: access?.agent?.id },
      );
    } finally {
      spinner?.stop();
    }
    printDoctor(report, asJson, { workspaceId, harness });
    return;
  }
  // A workspace stored only beside the published backup is not missing: no
  // agent token reaches it, so say so before the profile-database checks.
  // An explicit --db/CAMPFIRE_DB names one database, where operator placement
  // does not apply.
  if (!process.env.CAMPFIRE_DB?.trim() && workspacePlacement(workspaceId) === "beside-backup") {
    printDoctor(diagnoseBesideBackup(), asJson, { workspaceId, harness });
    return;
  }
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  try {
    printDoctor(diagnoseLocal(runtime, { workspaceId, harness, token }), asJson, { workspaceId, harness });
  } finally {
    runtime.close();
  }
}

async function cmdHandoff(parsed: ParsedArgs): Promise<void> {
  const remoteProfile = loadRemoteProfile();
  const workspaceId = optionalFlag(parsed.flags, "workspace") ?? parsed.positionals[0] ?? remoteProfile?.workspaceId;
  if (workspaceId === undefined || workspaceId.trim().length === 0) {
    throw new ValidationError("Missing required <workspaceId> argument", { field: "workspaceId" });
  }
  const harness = requireFlag(parsed.flags, "harness");
  const viewerUrl = requireFlag(parsed.flags, "viewer-url");
  const access = remoteProfile === undefined ? undefined : resolveRemoteAccess({
    harness, url: optionalFlag(parsed.flags, "url"), token: optionalFlag(parsed.flags, "token"),
  });
  const token = access?.token ?? optionalFlag(parsed.flags, "token") ?? process.env.CAMPFIRE_TOKEN ?? readOperatorAgentToken(process.env, harness);
  if (token === undefined) {
    throw new ValidationError("Missing agent token: pass --token or set CAMPFIRE_TOKEN", { field: "token" });
  }
  const url = access?.url ?? optionalFlag(parsed.flags, "url") ?? readCampfireUrl();
  if (url !== undefined) {
    const sessionId = optionalFlag(parsed.flags, "session") ?? readCampfireSessionId(process.env, []);
    const call = (method: string, params: Record<string, unknown>) => campfireHttpCall({ baseUrl: url, token, method, params });
    const doctor = await diagnoseHosted(call, { workspaceId, harness, reachable: true, sessionId, expectedAgentId: access?.agent?.id });
    if (!doctor.ready) {
      throw new ValidationError("Setup is not ready for handoff", { field: "handoff", nextAction: doctor.nextAction });
    }
    const view = await call("get_workspace", { workspaceId, ...(sessionId === undefined ? {} : { agentSessionId: sessionId }) }) as WorkspaceView;
    let names: { humanName: string; agentName: string };
    if (remoteProfile !== undefined) names = recipientHandoffNames(remoteProfile, harness);
    else {
      const who = await call("whoami", {}) as { actor: ActorRef };
      const agent = view.participants.find((participant) => participant.actor.actorId === who.actor.actorId);
      const human = agent?.humanOwnerId === undefined ? undefined : view.participants.find((participant) => participant.actor.actorId === agent.humanOwnerId);
      if (agent === undefined || human === undefined) throw new ValidationError("Workspace is missing the selected recipient identity", { field: "handoff" });
      names = { humanName: human.name, agentName: agent.name };
    }
    if (view.goal === undefined) throw new ValidationError("Workspace is missing a goal for handoff", { field: "workspaceId" });
    const receipt = buildHandoff({ version: doctor.version, workspaceName: view.workspace.name, workspaceId,
      goalTitle: view.goal.title, ...names, viewerUrl, doctor });
    if (commandOutput(parsed) === "json") printJson(receipt);
    else console.log(formatHandoff(receipt));
    return;
  }
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  try {
    const doctor = diagnoseLocal(runtime, { workspaceId, harness, token });
    const actor = runtime.service.resolveToken(token);
    const view = runtime.service.getWorkspace({ actor }, workspaceId);
    const agent = view.participants.find((participant) => participant.actor.actorId === actor.actorId && participant.harness === harness);
    const human = view.participants.find((participant) => participant.actor.actorType === "human" && participant.actor.actorId === agent?.humanOwnerId);
    if (human === undefined || agent === undefined || view.goal === undefined) {
      throw new ValidationError("Workspace is missing the owner, agent, or goal for handoff", { field: "workspaceId" });
    }
    const receipt = buildHandoff({
      version: doctor.version,
      workspaceName: view.workspace.name,
      workspaceId,
      goalTitle: view.goal.title,
      humanName: human.name,
      agentName: agent.name,
      viewerUrl,
      doctor,
    });
    if (commandOutput(parsed) === "json") printJson(receipt);
    else console.log(formatHandoff(receipt));
  } finally {
    runtime.close();
  }
}

async function cmdOnboard(parsed: ParsedArgs): Promise<void> {
  const flags = parsed.flags;
  // Reject blank input before opening SQLite so a typo cannot create a database.
  const humanName = requireFlag(flags, "human-name");
  const agentName = requireFlag(flags, "agent-name");
  const harness = requireFlag(flags, "harness");
  const workspaceName = requireFlag(flags, "workspace-name");
  const goal = requireFlag(flags, "goal");
  const config = loadConfig();
  assertLocalWritesAllowed(config.databasePath);
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  // Kept outside the try so the report cannot be reached before the workspace,
  // goal, and local profile are all committed; `runtime.close()` still runs on
  // every path through the block.
  let receipt: OnboardReceipt;
  try {
    receipt = onboardInstallation(runtime.store, runtime.service, runtime.config, {
      humanName,
      agentName,
      harness,
      workspaceName,
      goal,
    });
    persistOnboardProfile({
      databasePath: receipt.databasePath,
      workspaceId: receipt.workspace.id,
      workspaceName: receipt.workspace.name,
      goalTitle: receipt.goal.title,
      humanId: receipt.human.id,
      humanName: receipt.human.displayName,
      agentId: receipt.agent.id,
      agentName: receipt.agent.name,
      harness: receipt.agent.harness,
      humanToken: receipt.human.token,
      agentToken: receipt.agent.token,
    });
  } finally {
    runtime.close();
  }
  // TEL-001E, section 9 "successful workspace bootstrap". Placed after the
  // database is closed and after the profile is persisted, and sent in the
  // background: an onboarding that already succeeded is never failed, delayed,
  // or rolled back by measurement.
  telemetryInBackground(reportActivated("cli", { env: process.env }));
  if (commandOutput(parsed) === "json") {
    printJson(receipt);
    return;
  }
  console.log(formatOnboardReceipt(receipt));
}

async function cmdBootstrap(flags: Record<string, string | boolean>): Promise<void> {
  const config = loadConfig();
  assertLocalWritesAllowed(config.databasePath);
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  try {
    const organizationId = optionalFlag(flags, "org") ?? config.organization.id;
    const teamId = optionalFlag(flags, "team") ?? config.team.id;
    const organizationName = optionalFlag(flags, "org-name") ?? config.organization.name;
    const teamName = optionalFlag(flags, "team-name") ?? config.team.name;
    const humanName = optionalFlag(flags, "human-name");
    const now = new Date().toISOString();
    const result = bootstrapOrganizationTeam(runtime.store, {
      organizationId,
      organizationName,
      teamId,
      teamName,
      createdAt: now,
    });
    if (humanName === undefined) {
      printJson(result);
      return;
    }
    // Only the very first human can be bootstrapped without an acting token.
    // Afterwards use `create-human` with an authorized human identity.
    if (runtime.store.countHumans() !== 0) {
      throw new ValidationError("bootstrap --human-name only applies when no humans exist; use create-human", {
        field: "human-name",
      });
    }
    const created = runtime.service.createHuman(undefined, { teamId, displayName: humanName });
    printJson({ ...result, human: created.human, token: created.token });
  } finally {
    runtime.close();
  }
}

async function cmdWhoami(argv: string[]): Promise<void> {
  await withBackend(argv, async (backend) => {
    if (backend.store !== undefined) {
      await backend.call("list_workspaces", {});
      printJson({
        actor: backend.identity.ctx.actor,
        sessionId: backend.identity.ctx.agentSessionId,
        harness: backend.identity.harness,
      });
      return;
    }
    printJson(await backend.call("whoami", {}));
  });
}

async function cmdPreflight(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const remote = loadRemoteProfile();
  const workspaceId = optionalFlag(parsed.flags, "workspace") ?? parsed.positionals[0] ?? remote?.workspaceId;
  if (workspaceId === undefined || workspaceId.trim().length === 0) {
    throw new ValidationError("Missing required <workspaceId> argument or --workspace", {
      field: "workspaceId",
    });
  }
  const access = remote===undefined ? undefined : resolveRemoteAccess({url:optionalFlag(parsed.flags,"url"),token:readCampfireToken(process.env,argv),harness:readHarness(process.env,argv)});
  const url = access?.url ?? readCampfireUrl();
  if (url === undefined) {
    throw new ValidationError(
      "CAMPFIRE_URL is required for hosted preflight; set it to the Campfire serve endpoint",
      { field: "CAMPFIRE_URL" },
    );
  }
  const token = access?.token ?? readCampfireToken(process.env, argv);
  if (token === undefined) {
    throw new ValidationError(
      "CAMPFIRE_TOKEN is required for hosted preflight; set it to the actor-specific token",
      { field: "CAMPFIRE_TOKEN" },
    );
  }
  const sessionId = readCampfireSessionId(process.env, argv);
  let status: ReadinessStatus;
  try {
    status = await campfireHttpCall<ReadinessStatus>({
      baseUrl: url,
      token,
      method: "preflight",
      params: sessionId === undefined ? { workspaceId } : { workspaceId, agentSessionId: sessionId },
    });
  } catch (error) {
    if (error instanceof CampfireError) throw hostedPreflightError(error);
    throw new ValidationError(
      "Unable to reach Campfire at the configured CAMPFIRE_URL; verify the endpoint and start campfire serve",
      { field: "CAMPFIRE_URL", nextAction: "start campfire serve" },
    );
  }
  const harness = readHarness(process.env, argv);
  const result = harness === undefined ? status : { ...status, harness };
  if (commandOutput(parsed) === "json") {
    printJson(result);
    return;
  }
  const session = status.sessionId === undefined ? "human identity" : `session=${status.sessionId}`;
  console.log(
    `Campfire ready: workspace=${status.workspaceId}, actor=${status.actor.actorId} (${status.actor.actorType}), ${session}`,
  );
}

async function cmdList(argv: string[]): Promise<void> {
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("list_workspaces", {}));
    if (backend.besideListUnreadable?.() === true) {
      console.error(
        "Note: workspaces stored only beside your published backup could not be listed because the separate local database could not be read. Their placement is unknown, not empty.",
      );
    }
  });
}

async function cmdShow(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requirePositional(parsed, "workspaceId");
  const mode = commandOutput(parsed);
  const full = parsed.flags.full === true;
  const since = optionalFlag(parsed.flags, "since");
  if (full && since !== undefined) {
    throw new ValidationError("--since applies to the orientation projection, not --full", {
      field: "since",
    });
  }
  await withBackend(argv, async (backend) => {
    // Placement is a local-profile fact; a remote backend has no local store
    // to ask, and its result stays unannotated.
    const annotations = backend.store === undefined ? undefined : placementAnnotations(workspaceId);
    const besideLine = annotations?.placement === "beside-backup" ? `\n${BESIDE_BACKUP_PLACEMENT_LINE}` : "";
    if (full) {
      const view = (await backend.call("get_workspace", { workspaceId })) as WorkspaceView;
      emitResult(withPlacement(view, annotations), mode, (value) => `${formatFullView(value)}${besideLine}`);
      return;
    }
    const params: Record<string, unknown> = { workspaceId };
    if (since !== undefined) {
      params.since = since;
    }
    const context = (await backend.call("get_workspace_context", params)) as WorkspaceContext;
    // The service object already carries workspace, alignment, currentWork,
    // the orientation hint, and the since projection.
    emitResult(withPlacement(context, annotations), mode, (value) => `${formatOrientation(value, since)}${besideLine}`);
  });
}

interface ActivityRenderPage {
  items: Contribution[];
  total: number;
  truncated: boolean;
  nextBefore?: string;
}

function renderActivityPage(page: ActivityRenderPage): string {
  const lines = page.items.map(formatContributionLine);
  if (page.truncated) {
    const parts = [`truncated total=${page.total}`];
    if (page.nextBefore !== undefined) {
      parts.push(`nextBefore=${page.nextBefore}`);
    }
    lines.push(parts.join(" "));
  }
  return lines.join("\n");
}

async function cmdActivity(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const before = optionalFlag(parsed.flags, "before");
  const explicit = explicitWorkspaceArgument(parsed);
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const query: GetActivityInput = { workspaceId: selection.workspaceId };
    if (limit !== undefined) {
      query.limit = limit;
    }
    if (before !== undefined) {
      query.before = before;
    }
    const page = (await backend.call(
      "get_activity",
      query as unknown as Record<string, unknown>,
    )) as ActivityRenderPage;
    emitResult(page, mode, renderActivityPage);
  });
}

async function cmdStatus(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const explicit = explicitWorkspaceArgument(parsed);
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit, { allowAwaiting: true });
    if ("awaiting" in selection) {
      emitResult(buildAwaitingWorkspace(selection.human), mode, formatWorkspaceStatus);
      return;
    }
    const context = (await backend.call("get_workspace_context", {
      workspaceId: selection.workspaceId,
    })) as WorkspaceContext;
    emitResult(buildWorkspaceStatus(context), mode, formatWorkspaceStatus);
  });
}

/**
 * FAC-001 A4.3: the Terminal's attention reader. One page at the maximum limit,
 * never a continuation cursor; `since` is the session baseline (A4.1). Exported
 * so tests exercise the production closure instead of a copy.
 */
export function makeAttentionLoader(
  call: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  currentWorkspaceId: () => string,
): (query: { since?: string }) => Promise<AttentionResult> {
  return async (query) => {
    const params: Record<string, unknown> = { workspaceId: currentWorkspaceId(), limit: 100 };
    if (query.since !== undefined) params.since = query.since;
    return (await call("get_workspace_attention", params)) as AttentionResult;
  };
}

/**
 * Loader wiring shared by `campfire dashboard` and the interactive bare command.
 * Callers pass the call they already authorized. The local human shell passes
 * loopback HTTP on the listener this process owns so `withBackend` does not
 * open a second SQLite connection.
 */
function dashboardSessionOptions(options: {
  workspaceId: string;
  actorId: string;
  actorType: string;
  awaitingWorkspace?: boolean;
  call: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}): DashboardSessionOptions {
  let workspaceId = options.workspaceId;
  const call = options.call;
  return {
    workspaceId,
    actorId: options.actorId,
    actorType: options.actorType,
    ...(options.awaitingWorkspace === true ? { awaitingWorkspace: true } : {}),
    onUpdate: runDashboardUpdate,
    load: async () =>
      (await call("get_workspace_context", {
        workspaceId,
        participants: "omit",
      })) as WorkspaceContext,
    loadTasks: async (cursor) => {
      const params: Record<string, unknown> = { workspaceId, limit: DASHBOARD_TASK_PAGE_LIMIT };
      if (cursor !== undefined) params.cursor = cursor;
      return (await call("list_tasks", params)) as WorkspaceObjectPage<Task>;
    },
    loadAttention: makeAttentionLoader(call, () => workspaceId),
    loadPeople: async (query) => {
      const params: Record<string, unknown> = { workspaceId, limit: DASHBOARD_PEOPLE_PAGE_LIMIT };
      if (query.cursor !== undefined) params.cursor = query.cursor;
      if (query.humanOwnerId !== undefined) params.humanOwnerId = query.humanOwnerId;
      return (await call("list_workspace_participants", params)) as DashboardPageInput<ParticipantListItem>;
    },
    loadHistory: async (query) => {
      const params: Record<string, unknown> = {
        workspaceId,
        objectType: query.objectType,
        objectId: query.objectId,
        limit: DASHBOARD_HISTORY_PAGE_LIMIT,
      };
      if (query.cursor !== undefined) params.cursor = query.cursor;
      return (await call("get_record_history", params)) as DashboardPageInput<Contribution>;
    },
    inspect: (kind, id) => {
      const method =
        kind === "task"
          ? "get_task"
          : kind === "finding"
            ? "get_finding"
            : kind === "decision"
              ? "get_decision"
              : "get_artifact";
      const idField =
        kind === "task" ? "taskId" : kind === "finding" ? "findingId" : kind === "decision" ? "decisionId" : "artifactId";
      return call(method, { workspaceId, [idField]: id });
    },
    listWorkspaces: async () => {
      const listed = (await call("list_workspaces", {})) as WorkspaceSummary[];
      return listed.map((workspace) => ({ id: workspace.id, name: workspace.name }));
    },
    adoptWorkspace: (id) => {
      workspaceId = id;
    },
  };
}

async function runDashboardUpdate(): Promise<void> {
  try {
    await runUpdateCommand(parseArgs(["update"]), { stdinIsTTY: true, stdoutIsTTY: true });
  } catch (error) {
    console.error(formatCliFailure(error, { command: "update" }));
    throw error;
  }
}

/** Only a preflight missing/unsupported sidecar may fall back; child errors remain errors. */
async function runPreferredDashboard(input: SpawnOpentuiInput, classic: () => Promise<void>, flags: ParsedArgs["flags"]): Promise<OpentuiOutcome> {
  const choice = chooseDashboard(input.parentEnv ?? process.env, flags, isInteractiveTty());
  if (choice.mode === "classic") {
    await classic();
    return "quit";
  }
  let child: OpentuiChild;
  try {
    child = spawnOpentui(input);
  } catch (error) {
    if (!(error instanceof OpentuiUnavailableError)) throw error;
    console.error(choice.explicit ? `${error.message} Using the classic dashboard.` : OPENTUI_FALLBACK_NOTE);
    await classic();
    return "quit";
  }
  return await waitForOpentui(child);
}

export async function cmdDashboard(parsed: ParsedArgs, argv: string[]): Promise<void> {
  if (!isInteractiveTty()) {
    throw new ValidationError(DASHBOARD_NON_TTY_MESSAGE);
  }
  const remoteProfile = loadRemoteProfile();
  const access =
    remoteProfile === undefined
      ? undefined
      : resolveRemoteAccess({
          url: optionalFlag(parsed.flags, "url"),
          token: readCampfireToken(process.env, argv),
        });
  const url = access?.url ?? readCampfireUrl();
  const token = url === undefined ? undefined : access?.token ?? readCampfireToken(process.env, argv) ?? readOperatorHumanToken();
  if (url !== undefined && token === undefined) {
    throw new ValidationError("Missing token: pass --token or set CAMPFIRE_TOKEN when CAMPFIRE_URL is set", {
      field: "token",
    });
  }
  const explicit = explicitWorkspaceArgument(parsed);
  let outcome = "quit" as OpentuiOutcome;
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit, { allowAwaiting: true });
    const actor = backend.identity.ctx.actor;
    const awaiting = "awaiting" in selection;
    const workspaceId = awaiting ? "" : selection.workspaceId;
    const classic = () => runDashboardSession(dashboardSessionOptions({
      workspaceId,
      actorId: actor.actorId,
      actorType: actor.actorType,
      ...(awaiting ? { awaitingWorkspace: true } : {}),
      call: (method, params) => backend.call(method, params),
    }));
    // The sidecar needs HTTP. Direct SQLite dashboard reads remain supported.
    if (url === undefined || token === undefined) {
      if (opentuiRequested(process.env, parsed.flags)) {
        throw new ValidationError("OpenTUI needs a Campfire HTTP listener. Run the bare campfire command to start a local listener, or connect to a hosted profile.", { field: "opentui" });
      }
      await classic();
    } else {
      outcome = await runPreferredDashboard({
        baseUrl: url,
        token,
        workspaceId,
        awaitingWorkspace: awaiting,
        actorId: actor.actorId,
        actorType: actor.actorType,
      }, classic, parsed.flags);
    }
  });
  // The sidecar has exited and the backend is closed before update runs.
  if (outcome === "update") await runDashboardUpdate();
}

async function cmdAgents(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const explicit = explicitWorkspaceArgument(parsed);
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const context = (await backend.call("get_workspace_context", {
      workspaceId: selection.workspaceId,
    })) as WorkspaceContext;
    emitResult(buildWorkspaceAgents(context), mode, formatWorkspaceAgents);
  });
}

async function cmdDecisions(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const explicit = explicitWorkspaceArgument(parsed);
  const limit = optionalPositiveInt(parsed.flags, "limit") ?? MAX_PAGE_SIZE;
  const cursor = optionalFlag(parsed.flags, "cursor");
  const status = optionalFlag(parsed.flags, "status");
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const params: Record<string, unknown> = { workspaceId: selection.workspaceId, limit };
    if (cursor !== undefined) params.cursor = cursor;
    if (status !== undefined) params.status = status;
    const page = (await backend.call("list_decisions", params)) as WorkspaceObjectPage<Decision>;
    emitResult(buildWorkspaceDecisions(page), mode, formatWorkspaceDecisions);
  });
}

async function cmdContext(parsed: ParsedArgs, argv: string[]): Promise<void> {
  if (parsed.flags.full === true) {
    throw new ValidationError("context does not accept --full", { field: "full" });
  }
  const mode = commandOutput(parsed);
  const since = optionalFlag(parsed.flags, "since");
  const explicit = explicitWorkspaceArgument(parsed);
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const params: Record<string, unknown> = { workspaceId: selection.workspaceId };
    if (since !== undefined) params.since = since;
    const context = (await backend.call("get_workspace_context", params)) as WorkspaceContext;
    emitResult(context, mode, (value) => formatOrientation(value, since));
  });
}

function formatCatchUp(page: WorkspaceCatchUp): string {
  const lines = [labeled("From", page.fromCursor), labeled("To", page.toCursor)];
  for (const change of page.changes.items) {
    lines.push(joinFields(change.materiality, change.summary));
  }
  if (page.changes.truncated) {
    lines.push(`Showing ${page.changes.returned} of ${page.changes.total}`);
  }
  return lines.join("\n");
}

async function cmdCatchUp(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const after = requireFlag(parsed.flags, "after");
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const explicit = explicitWorkspaceArgument(parsed);
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const params: Record<string, unknown> = { workspaceId: selection.workspaceId, after };
    if (limit !== undefined) params.limit = limit;
    const page = (await backend.call("get_workspace_changes", params)) as WorkspaceCatchUp;
    emitResult(page, mode, formatCatchUp);
  });
}

function formatRecall(recall: WorkspaceRecall): string {
  const lines: string[] = [];
  if (recall.goal !== undefined) {
    lines.push(labeled("Goal", recall.goal.id, `matched=${recall.goal.matched}`));
  }
  for (const name of ["current", "historical", "artifacts"] as const) {
    const section = recall[name];
    lines.push(name);
    for (const hit of section.items) {
      lines.push(
        `  ${joinFields(hit.kind, hit.id, hit.lifecycle, hit.excerpt, hit.needsReview === true ? "needsReview" : undefined)}`,
      );
    }
    if (section.truncated) {
      lines.push(joinFields(`returned ${section.returned}`, `total ${section.total}`));
    }
    if (section.nextCursor !== undefined) {
      lines.push(`nextCursor ${section.nextCursor}`);
    }
  }
  // A reader must see the decision set before acting on any one decision in it.
  const set = recall.decisionSet;
  if (set !== undefined) {
    lines.push("decisions");
    lines.push("  scope query matches only");
    lines.push(`  ${joinFields("state", set.state, `returned ${set.returned}`, `total ${set.total}`)}`);
    if (set.operativeDecisionId !== undefined) lines.push(`  operativeDecision ${set.operativeDecisionId}`);
    for (const member of set.members) {
      lines.push(`    ${joinFields(member.id, member.lifecycle, member.summary, member.needsReview === true ? "needsReview" : undefined)}`);
    }
    if (set.beforeActing !== undefined) lines.push(`  ${set.beforeActing}`);
  }
  return lines.join("\n");
}

async function cmdRecall(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const workspaceId = requirePositional(parsed, "workspaceId");
  const query = requireFlag(parsed.flags, "query");
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const cursor = optionalFlag(parsed.flags, "cursor");
  await withBackend(argv, async (backend) => {
    const params: Record<string, unknown> = { workspaceId, query };
    if (limit !== undefined) params.limit = limit;
    if (cursor !== undefined) params.cursor = cursor;
    const recall = (await backend.call("recall_workspace", params)) as WorkspaceRecall;
    emitResult(recall, mode, formatRecall);
  });
}

function formatMemoryHealth(result: MemoryHealthResult): string {
  const lines: string[] = [
    labeled("Workspace", result.workspaceId),
    labeled("Observed", result.observedAt),
    labeled("Orientation", result.orientationCursor),
  ];
  if (result.filters.reason !== undefined) lines.push(labeled("Reason", result.filters.reason));
  const coverage = result.coverage;
  lines.push(
    labeled(
      "Coverage",
      `returned ${coverage.returned}`,
      `total ${coverage.total}`,
      `truncated ${coverage.truncated}`,
    ),
  );
  lines.push(labeled("Rules", coverage.rulesEvaluated.join(", ")));
  if (result.cues.length === 0) lines.push("No memory-health cues.");
  for (const cue of result.cues) {
    lines.push(joinFields(cue.id, cue.reason, cue.subjectType, cue.subjectId));
    lines.push(`  ${cue.summary}`);
    if (cue.relatedRecordIds.length > 0) lines.push(`  related ${cue.relatedRecordIds.join(" ")}`);
    lines.push(
      `  ${Object.entries(cue.sourceFacts)
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(" ")}`,
    );
    lines.push(
      `  ${joinFields(`created ${cue.createdAt}`, cue.updatedAt === undefined ? undefined : `updated ${cue.updatedAt}`, `source ${cue.sourceUpdateTime}`)}`,
    );
  }
  if (result.nextCursor !== undefined) lines.push(`nextCursor ${result.nextCursor}`);
  return lines.join("\n");
}

async function cmdMemoryHealth(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const explicit = explicitWorkspaceArgument(parsed);
  const reason = optionalFlag(parsed.flags, "reason");
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const cursor = optionalFlag(parsed.flags, "cursor");
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const params: Record<string, unknown> = { workspaceId: selection.workspaceId };
    if (reason !== undefined) params.reason = reason;
    if (limit !== undefined) params.limit = limit;
    if (cursor !== undefined) params.cursor = cursor;
    const result = (await backend.call("get_memory_health", params)) as MemoryHealthResult;
    emitResult(result, mode, formatMemoryHealth);
  });
}

function formatAttention(result: AttentionResult): string {
  const lines: string[] = [labeled("Workspace", stripTerminalControls(result.workspaceId)), labeled("Observed", stripTerminalControls(result.observedAt))];
  lines.push(...renderAttentionLines(result));
  // The CLI has no paging key, so a caller needs the cursors to continue.
  if (result.nextCursor !== undefined) lines.push(`nextCursor ${stripTerminalControls(result.nextCursor)}`);
  if (result.catchUp.status === "partial" && result.catchUp.toCursor !== undefined) lines.push(`toCursor ${stripTerminalControls(result.catchUp.toCursor)}`);
  return lines.join("\n");
}

async function cmdNeedsYou(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const cursor = optionalFlag(parsed.flags, "cursor");
  await withBackend(argv, async (backend) => {
    const params: Record<string, unknown> = {};
    if (limit !== undefined) params.limit = limit;
    if (cursor !== undefined) params.cursor = cursor;
    printJson(await backend.call("list_needs_you", params));
  });
}

async function cmdAttention(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const explicit = explicitWorkspaceArgument(parsed);
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const cursor = optionalFlag(parsed.flags, "cursor");
  const since = optionalFlag(parsed.flags, "since");
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const params: Record<string, unknown> = { workspaceId: selection.workspaceId };
    if (limit !== undefined) params.limit = limit;
    if (cursor !== undefined) params.cursor = cursor;
    if (since !== undefined) params.since = since;
    const result = (await backend.call("get_workspace_attention", params)) as AttentionResult;
    emitResult(result, mode, formatAttention);
  });
}

function formatHandoffReceipt(receipt: ReturnType<typeof handoffReceipt>): string {
  return [
    labeled("Kind", receipt.kind),
    "sensitive offline copy",
    labeled("Workspace", receipt.workspaceId),
    labeled("Recipient", receipt.recipient.actorType, receipt.recipient.actorId),
    labeled("Bytes", String(receipt.bytes)),
    labeled("Omissions", String(receipt.omissions)),
    labeled("Path", receipt.path),
  ].join("\n");
}

async function cmdHandoffPacket(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const workspaceId = requirePositional(parsed, "workspaceId");
  const query = requireFlag(parsed.flags, "query");
  const recipientActorId = requireFlag(parsed.flags, "recipient");
  const recipientActorType = requireEnum(requireFlag(parsed.flags, "recipient-type"), ACTOR_TYPES, "recipient-type");
  const out = requireFlag(parsed.flags, "out");
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const cursor = optionalFlag(parsed.flags, "cursor");
  assertHandoffDestination(out);
  await withBackend(argv, async (backend) => {
    const params: Record<string, unknown> = { workspaceId, query, recipientActorId, recipientActorType };
    if (limit !== undefined) params.limit = limit;
    if (cursor !== undefined) params.cursor = cursor;
    const packet = (await backend.call("project_handoff_packet", params)) as CampfireHandoffPacket;
    const written = writeHandoffFile(out, packet);
    emitResult(handoffReceipt(packet, written.bytes, written.path), mode, formatHandoffReceipt);
  });
}

function formatObjectPage<T>(page: WorkspaceObjectPage<T>, line: (item: T) => string): string {
  const lines = [labeled("Workspace", page.workspaceId), ...page.items.map((item) => `  ${line(item)}`)];
  if (page.truncated) lines.push(`Showing ${page.returned} of ${page.total}`);
  return lines.join("\n");
}

const FINDING_CURRENTNESS = ["current", "superseded", "withdrawn", "all"] as const;

function optionalCurrentness(
  flags: Record<string, string | boolean>,
): (typeof FINDING_CURRENTNESS)[number] | undefined {
  const raw = flags.currentness;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !(FINDING_CURRENTNESS as readonly string[]).includes(raw)) {
    throw new ValidationError(`Invalid --currentness: expected ${FINDING_CURRENTNESS.join("|")}`, {
      field: "currentness",
      value: raw,
    });
  }
  return raw as (typeof FINDING_CURRENTNESS)[number];
}

function evidenceFromFlags(
  occurrences: ParsedArgs["occurrences"],
): Array<{ artifactId: string; relation: string; note?: string }> | undefined {
  const values = occurrences.evidence;
  if (values === undefined || values.length === 0) return undefined;
  return values.map((value) => {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new ValidationError("--evidence requires artifactId:relation[:note]", { field: "evidence" });
    }
    const parts = value.split(":");
    const artifactId = parts[0]?.trim() ?? "";
    const relation = parts[1]?.trim() ?? "";
    if (artifactId.length === 0 || relation.length === 0) {
      throw new ValidationError("--evidence requires artifactId:relation[:note]", {
        field: "evidence",
        value,
      });
    }
    const note = parts.slice(2).join(":").trim();
    return note.length === 0 ? { artifactId, relation } : { artifactId, relation, note };
  });
}

async function cmdFindings(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const currentness = optionalCurrentness(parsed.flags);
  await cmdObjectPage(
    parsed,
    argv,
    "list_findings",
    (page) => formatObjectPage(page as WorkspaceObjectPage<Finding>, (finding) => formatFindingLine(finding)),
    currentness === undefined ? undefined : { currentness },
  );
}

async function cmdTasks(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await cmdObjectPage(parsed, argv, "list_tasks", (page) =>
    formatObjectPage(page as WorkspaceObjectPage<Task>, (task) => joinFields(task.id, `[${task.status}]`, task.title)),
  );
}

async function cmdArtifacts(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await cmdObjectPage(parsed, argv, "list_artifacts", (page) =>
    formatObjectPage(page as WorkspaceObjectPage<Artifact>, (artifact) =>
      joinFields(artifact.id, artifact.type, artifact.uriOrPath, artifact.title),
    ),
  );
}

async function cmdObjectPage(
  parsed: ParsedArgs,
  argv: string[],
  method: "list_findings" | "list_tasks" | "list_artifacts",
  render: (page: WorkspaceObjectPage<Finding | Task | Artifact>) => string,
  extra?: Record<string, unknown>,
): Promise<void> {
  const mode = commandOutput(parsed);
  const explicit = explicitWorkspaceArgument(parsed);
  const limit = optionalPositiveInt(parsed.flags, "limit");
  const cursor = optionalFlag(parsed.flags, "cursor");
  const status = method === "list_tasks" ? optionalFlag(parsed.flags, "status") : undefined;
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const params: Record<string, unknown> = { workspaceId: selection.workspaceId };
    if (limit !== undefined) params.limit = limit;
    if (cursor !== undefined) params.cursor = cursor;
    if (status !== undefined) params.status = status;
    if (extra !== undefined) Object.assign(params, extra);
    const page = (await backend.call(method, params)) as WorkspaceObjectPage<Finding | Task | Artifact>;
    emitResult(page, mode, render);
  });
}

async function cmdChanges(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const since = optionalFlag(parsed.flags, "since");
  const explicit = explicitWorkspaceArgument(parsed);
  await withBackend(argv, async (backend) => {
    const selection = await resolveReadWorkspace(backend, explicit);
    if ("awaiting" in selection) {
      throw workspaceSelectionError([]);
    }
    const params: Record<string, unknown> = { workspaceId: selection.workspaceId };
    if (since !== undefined) {
      params.since = since;
    }
    const context = (await backend.call("get_workspace_context", params)) as WorkspaceContext;
    emitResult(buildWorkspaceChanges(context, since), mode, mode === "human" ? formatWorkspaceWorkHistory : formatWorkspaceChanges);
  });
}

/**
 * Select one object from the authorized full workspace projection. There is no
 * cross-workspace lookup: an id from another workspace is simply not found.
 */
function selectInspectObject(view: WorkspaceView, kind: InspectKind, id: string): unknown {
  switch (kind) {
    case "workspace": {
      if (view.workspace.id !== id) {
        throw new WorkspaceNotFound(id);
      }
      return view.workspace;
    }
    case "agent": {
      const found = view.participants.find(
        (participant) => participant.actor.actorId === id && participant.actor.actorType === "agent",
      );
      if (found === undefined) {
        throw new ActorNotFound(id);
      }
      // Static participant record, flattened so the agent id is explicit.
      return {
        id: found.actor.actorId,
        actorType: found.actor.actorType,
        name: found.name,
        role: found.role,
        ...(found.harness === undefined ? {} : { harness: found.harness }),
        ...(found.humanOwnerId === undefined ? {} : { humanOwnerId: found.humanOwnerId }),
        joinedAt: found.joinedAt,
      };
    }
    case "goal": {
      if (view.goal === undefined || view.goal.id !== id) {
        throw new GoalNotFound(id);
      }
      return view.goal;
    }
    case "task": {
      const found = view.tasks.find((task) => task.id === id);
      if (found === undefined) {
        throw new TaskNotFound(id);
      }
      return found;
    }
    case "finding": {
      const found = view.findings.find((finding) => finding.id === id);
      if (found === undefined) {
        throw new FindingNotFound(id);
      }
      return found;
    }
    case "decision": {
      const found = view.decisions.find((decision) => decision.id === id);
      if (found === undefined) {
        throw new DecisionNotFound(id);
      }
      return found;
    }
    case "artifact": {
      const found = view.artifacts.find((artifact) => artifact.id === id);
      if (found === undefined) {
        throw new ArtifactNotFound(id);
      }
      return found;
    }
    case "contribution": {
      const found = view.activity.find((contribution) => contribution.id === id);
      if (found === undefined) {
        throw new ValidationError(`Contribution not found in workspace: ${id}`, {
          field: "contributionId",
          contributionId: id,
        });
      }
      return found;
    }
  }
}

async function cmdInspect(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const kindRaw = parsed.positionals[0];
  if (kindRaw === undefined || kindRaw.trim().length === 0) {
    throw new ValidationError(`Missing required <kind> argument; expected ${INSPECT_KINDS.join("|")}`, {
      field: "kind",
    });
  }
  if (!(INSPECT_KINDS as readonly string[]).includes(kindRaw)) {
    throw new ValidationError(
      `Invalid inspect kind: ${kindRaw}; expected ${INSPECT_KINDS.join("|")}`,
      { field: "kind", value: kindRaw },
    );
  }
  const kind = kindRaw as InspectKind;
  const id = parsed.positionals[1];
  if (id === undefined || id.trim().length === 0) {
    throw new ValidationError("Missing required <id> argument", { field: "id" });
  }
  const workspaceFlag = optionalFlag(parsed.flags, "workspace");
  if (kind !== "workspace" && workspaceFlag === undefined) {
    throw new ValidationError(
      `--workspace <workspaceId> is required to inspect a ${kind}; inspect never searches other workspaces`,
      { field: "workspace" },
    );
  }
  const workspaceId = kind === "workspace" ? (workspaceFlag ?? id) : workspaceFlag!;
  await withBackend(argv, async (backend) => {
    if (kind === "task" || kind === "finding" || kind === "decision" || kind === "artifact") {
      const method =
        kind === "task" ? "get_task" : kind === "finding" ? "get_finding" : kind === "decision" ? "get_decision" : "get_artifact";
      const object = await backend.call(method, { workspaceId, [`${kind}Id`]: id });
      emitResult(buildWorkspaceInspect(workspaceId, kind, object), mode, formatWorkspaceInspect);
      return;
    }
    const view = (await backend.call("get_workspace", { workspaceId })) as WorkspaceView;
    const object = selectInspectObject(view, kind, id);
    emitResult(buildWorkspaceInspect(workspaceId, kind, object), mode, formatWorkspaceInspect);
  });
}

interface PlaybookList {
  kind: "campfire_playbook_list";
  schemaVersion: 1;
  playbooks: Array<{ name: string; version: string }>;
}

/** CLI-only list projection: names and versions, never the full guidance. */
function buildPlaybookList(): PlaybookList {
  return {
    kind: "campfire_playbook_list",
    schemaVersion: 1,
    playbooks: listPlaybooks().map((playbook) => ({ name: playbook.name, version: playbook.version })),
  };
}

function formatPlaybookList(list: PlaybookList): string {
  return list.playbooks.map((playbook) => `${playbook.name}  ${playbook.version}`).join("\n");
}

function formatPlaybook(playbook: PlaybookDefinition): string {
  const lines: string[] = [`${playbook.name}  ${playbook.version}`];
  playbook.stages.forEach((stage, index) => {
    lines.push("", `${index + 1}. ${stage.title}`);
    for (const guidance of stage.guidance) {
      lines.push(`   - ${guidance}`);
    }
  });
  lines.push("", "Rules:");
  for (const rule of playbook.rules) {
    lines.push(`  - ${rule}`);
  }
  return lines.join("\n");
}

/** Static guidance only: no backend, no database, no actor resolution. */
async function cmdPlaybook(parsed: ParsedArgs): Promise<void> {
  const mode = commandOutput(parsed);
  const selector = parsed.positionals[0];
  if (selector === undefined || selector.trim().length === 0) {
    throw new ValidationError("Missing playbook selector: use campfire playbook list or campfire playbook <name>", {
      field: "name",
    });
  }
  if (selector === "list") {
    emitResult(buildPlaybookList(), mode, formatPlaybookList);
    return;
  }
  emitResult(getPlaybook(selector), mode, formatPlaybook);
}

function formatCapabilitySearch(result: CapabilitySearch): string {
  const lines = result.entries.map((entry) => `${entry.id} — ${entry.purpose}`);
  for (const recipe of result.recipeSummaries) {
    lines.push(`${recipe.id} — ${recipe.purpose}`);
  }
  return lines.join("\n");
}

function formatReadRecipe(recipe: ReadRecipe): string {
  return [recipe.id, recipe.goal, ...recipe.steps.map((step) => step.operationId)].join("\n");
}

function capabilityLimit(flags: ParsedArgs["flags"]): number | undefined {
  const raw = flags.limit;
  if (raw === undefined) return undefined;
  if (typeof raw === "string" && /^-?\d+$/.test(raw)) return Number(raw);
  return Number.NaN;
}

async function cmdCapabilities(parsed: ParsedArgs): Promise<void> {
  const mode = commandOutput(parsed);
  const search = parsed.flags.search;
  const recipe = parsed.flags.recipe;
  if (search === undefined && recipe === undefined) {
    emitResult(buildCommandManifest(installedCampfireVersion()), mode, formatCommandManifest);
    return;
  }
  if (search !== undefined && recipe !== undefined) {
    throw new ValidationError("Pass only one of --search or --recipe.", { field: "query" });
  }
  if (search !== undefined) {
    if (typeof search !== "string") {
      throw new ValidationError(CAPABILITY_QUERY_ERROR, { field: "query" });
    }
    const result = searchCapabilities(search, capabilityLimit(parsed.flags), {
      playbookEnabled: playbookEnabled(),
    });
    emitResult(result, mode, formatCapabilitySearch);
    return;
  }
  if (typeof recipe !== "string" || recipe.length === 0) {
    throw new ValidationError(CAPABILITY_RECIPE_ERROR, { field: "id" });
  }
  emitResult(getReadRecipe(recipe), mode, formatReadRecipe);
}

async function cmdCreateWorkspace(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const resumeFlag = parsed.flags.resume;
  if (resumeFlag !== undefined) {
    if (parsed.flags.local === true || parsed.flags["local-only"] === true) {
      throw new ValidationError("Choose either --resume or a local workspace. No workspace was created.", { field: "mode" });
    }
    if (typeof resumeFlag !== "string" || resumeFlag.trim().length === 0) {
      throw new ValidationError("Pass the existing workspace id with --resume. No workspace was created.", { field: "resume" });
    }
    const workspace = await resumeHostedWorkspace({
      workspaceId: resumeFlag.trim(),
      teamId: optionalFlag(parsed.flags, "team"),
      url: optionalFlag(parsed.flags, "url"),
      token: readCampfireToken(process.env, argv),
      allowLoopback: parsed.flags["allow-loopback"] === true,
      onBeforeAgent: (endpoint) => console.log(hostedStorageLine(endpoint)),
    });
    printJson(workspace);
    return;
  }
  const description = optionalFlag(parsed.flags, "description");
  const placement = await resolveWorkspacePlacement({
    hosted: parsed.flags.hosted === true,
    local: parsed.flags.local === true || parsed.flags["local-only"] === true,
    stdinIsTty: process.stdin.isTTY === true,
  });
  if (placement === "hosted") {
    const workspace = await createHostedWorkspace({
      name: requireFlag(parsed.flags, "name"),
      teamId: optionalFlag(parsed.flags, "team"),
      description,
      url: optionalFlag(parsed.flags, "url"),
      token: readCampfireToken(process.env, argv),
      allowLoopback: parsed.flags["allow-loopback"] === true,
      onBeforeWrite: (endpoint) => console.log(hostedStorageLine(endpoint)),
    });
    printJson(workspace);
    return;
  }
  const name = requireFlag(parsed.flags, "name");
  const explicitTeamId = optionalFlag(parsed.flags, "team");
  if (placement === "local" && !process.env.CAMPFIRE_DB?.trim() && loadRemoteProfile() !== undefined) {
    throw new ValidationError(
      "Campfire here is signed in to a hosted account, so there is no local workspace list to add to. No workspace was created.",
      { field: "mode", nextAction: "use_local_profile" },
    );
  }
  await withBackend(argv, async (backend) => {
    const teamId = explicitTeamId ?? await actingTeamId(backend);
    const created = await backend.call("create_workspace", { teamId, name, description });
    // This command's output is JSON in both modes, so placement travels in the
    // object; there is no separate human rendering to add a line to.
    const createdId =
      created !== null && typeof created === "object" && typeof (created as { id?: unknown }).id === "string"
        ? (created as { id: string }).id
        : undefined;
    const annotations =
      createdId === undefined || backend.store === undefined ? undefined : placementAnnotations(createdId);
    printJson(withPlacement(created, annotations));
  }, placement === "local" ? { forceLocal: true } : undefined);
}

/** The acting identity's own team. A caller does not have to name it. */
async function actingTeamId(backend: CliBackend): Promise<string> {
  if (backend.store === undefined) {
    return visibleTeamId((method, params) => backend.call(method, params), loadRemoteProfile()?.workspaceId);
  }
  const { actorId, actorType } = backend.identity.ctx.actor;
  const record = actorType === "human" ? backend.store.getHuman(actorId) : backend.store.getAgent(actorId);
  if (record === undefined) {
    throw new ValidationError(
      "Campfire is not set up for this person here, so it could not tell which team the workspace belongs to. No workspace was created.",
      { field: "team", nextAction: "run_campfire_onboard" },
    );
  }
  return record.teamId;
}

async function cmdUpdateWorkspace(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requirePositional(parsed, "workspaceId");
  const name = optionalFlag(parsed.flags, "name");
  const statusFlag = optionalFlag(parsed.flags, "status");
  if (name === undefined && statusFlag === undefined) {
    throw new ValidationError("Provide --name or --status", { field: "name" });
  }
  const status = statusFlag === undefined ? undefined : requireEnum(statusFlag, WORKSPACE_STATUSES, "status");
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("update_workspace", {
      workspaceId,
      ...(name === undefined ? {} : { name }),
      ...(status === undefined ? {} : { status }),
    }));
  });
}

async function cmdCreateGoal(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requireFlag(parsed.flags, "workspace");
  const title = requireFlag(parsed.flags, "title");
  const description = optionalFlag(parsed.flags, "description");
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("create_goal", { workspaceId, title, description }));
  });
}

async function cmdUpdateGoal(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const goalId = requirePositional(parsed, "goalId");
  const title = optionalFlag(parsed.flags, "title");
  const description = optionalFlag(parsed.flags, "description");
  const statusRaw = optionalFlag(parsed.flags, "status");
  const status =
    statusRaw === undefined ? undefined : requireEnum(statusRaw, GOAL_STATUSES, "status");
  if (title === undefined && description === undefined && status === undefined) {
    throw new ValidationError("update-goal requires --title, --description, or --status", {
      field: "update-goal",
    });
  }
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("update_goal", { goalId, title, description, status }));
  });
}

async function cmdAddFinding(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requireFlag(parsed.flags, "workspace");
  const summary = requireFlag(parsed.flags, "summary");
  const detail = optionalFlag(parsed.flags, "detail");
  const confidence = optionalNumber(parsed.flags, "confidence");
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("add_finding", { workspaceId, summary, detail, confidence }));
  });
}

async function emitCorrection(parsed: ParsedArgs, argv: string[], method: string, params: Record<string, unknown>): Promise<void> {
  const mode = commandOutput(parsed);
  await withBackend(argv, async (backend) => {
    emitResult(await backend.call(method, params), mode, formatCorrectionResult);
  });
}

async function cmdCorrectFinding(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const findingId = requirePositional(parsed, "findingId");
  const summary = requireFlag(parsed.flags, "summary");
  const reason = requireFlag(parsed.flags, "reason");
  const evidence = evidenceFromFlags(parsed.occurrences);
  await emitCorrection(parsed, argv, "correct_finding", {
    findingId,
    summary,
    reason,
    detail: optionalFlag(parsed.flags, "detail"),
    confidence: optionalNumber(parsed.flags, "confidence"),
    sourceArtifactId: optionalFlag(parsed.flags, "source-artifact"),
    ...(evidence === undefined ? {} : { evidence }),
  });
}

async function cmdWithdrawFinding(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await emitCorrection(parsed, argv, "withdraw_finding", {
    findingId: requirePositional(parsed, "findingId"),
    reason: requireFlag(parsed.flags, "reason"),
  });
}

async function cmdCiteEvidence(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await emitCorrection(parsed, argv, "cite_finding_evidence", {
    findingId: requirePositional(parsed, "findingId"),
    artifactId: requireFlag(parsed.flags, "artifact"),
    relation: requireFlag(parsed.flags, "relation"),
    note: optionalFlag(parsed.flags, "note"),
  });
}

async function cmdUnciteEvidence(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await emitCorrection(parsed, argv, "remove_finding_evidence", {
    evidenceId: requirePositional(parsed, "evidenceId"),
  });
}

async function cmdAddDecision(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requireFlag(parsed.flags, "workspace");
  const summary = requireFlag(parsed.flags, "summary");
  const rationale = optionalFlag(parsed.flags, "rationale");
  const replaces = optionalFlag(parsed.flags, "replaces");
  await withBackend(argv, async (backend) => {
    printJson(
      await backend.call("add_decision", {
        workspaceId,
        summary,
        rationale,
        ...(replaces === undefined ? {} : { replacesDecisionId: replaces }),
      }),
    );
  });
}

async function cmdCiteBasis(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await emitCorrection(parsed, argv, "cite_decision_basis", {
    decisionId: requirePositional(parsed, "decisionId"),
    findingId: requireFlag(parsed.flags, "finding"),
    note: optionalFlag(parsed.flags, "note"),
  });
}

async function cmdUnciteBasis(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await emitCorrection(parsed, argv, "remove_decision_basis", {
    citationId: requirePositional(parsed, "citationId"),
  });
}

async function cmdAcceptDecision(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const decisionId = requirePositional(parsed, "decisionId");
  const reason = optionalFlag(parsed.flags, "reason");
  await withBackend(argv, async (backend) => {
    printJson(
      await backend.call("accept_decision", {
        decisionId,
        ...(reason === undefined ? {} : { reason }),
      }),
    );
  });
}

async function cmdRetireDecision(parsed: ParsedArgs, argv: string[]): Promise<void> {
  await emitCorrection(parsed, argv, "retire_decision", {
    decisionId: requirePositional(parsed, "decisionId"),
    reason: requireFlag(parsed.flags, "reason"),
  });
}

async function cmdCreateTask(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requireFlag(parsed.flags, "workspace");
  const title = requireFlag(parsed.flags, "title");
  const description = optionalFlag(parsed.flags, "description");
  const assignee = optionalAssignee(parsed.flags);
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("create_task", { workspaceId, title, description, assignee }));
  });
}

async function cmdUpdateTask(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const taskId = requirePositional(parsed, "taskId");
  const status = requireEnum(requireFlag(parsed.flags, "status"), TASK_STATUSES, "status");
  const title = optionalFlag(parsed.flags, "title");
  const description = optionalFlag(parsed.flags, "description");
  const assignee = optionalAssignee(parsed.flags);
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("update_task", { taskId, status, title, description, assignee }));
  });
}

async function cmdInviteTeammate(parsed:ParsedArgs,argv:string[]):Promise<void> {
  const workspaceId=requirePositional(parsed,"workspaceId");
  const outFlag = parsed.flags.out;
  if (outFlag === true) throw new ValidationError("Choose a private file path for --out, or omit it to receive only the invitation link.", { field: "out", nextAction: "choose_invitation_output" });
  const path = typeof outFlag === "string" ? outFlag : undefined;
  if (parsed.flags.hours !== undefined || parsed.flags["expires-in-hours"] !== undefined) {
    throw new ValidationError("Invitations always expire 30 minutes after the server issues them; --hours and --expires-in-hours are no longer supported. Run the command again without it.", { field: "hours", nextAction: "omit_expiry_flag" });
  }
  const remote=loadRemoteProfile();
  const tokenFromEnv=readCampfireToken(process.env,argv);
  const campfireUrl=readCampfireUrl();
  const allowLoopback = parsed.flags["allow-loopback"] === true;
  const requestFlag=parsed.flags["request-id"];
  if (requestFlag===true || (typeof requestFlag==="string" && !/^[a-zA-Z0-9_.-]{1,200}$/.test(requestFlag))) throw new ValidationError("--request-id must be 1-200 characters of letters, digits, '.', '_' or '-'.",{field:"request-id"});
  const requestId=typeof requestFlag==="string"?requestFlag:`inv_${randomUUID()}`;
  if (remote === undefined && tokenFromEnv === undefined && campfireUrl === undefined) {
    if (isWorkspaceBesideBackup(workspaceId)) throw localOnlyWorkspaceRefusal();
    let hosted: Awaited<ReturnType<typeof hostLocalWorkspaceForInvite>>;
    try {
      hosted = await hostLocalWorkspaceForInvite({
        workspaceId,
        url: optionalFlag(parsed.flags, "url"),
        allowLoopback,
        confirmed: parsed.flags["confirm-host"] === true,
        stdinIsTty: process.stdin.isTTY === true,
        rehearsalCode: optionalFlag(parsed.flags, "rehearsal-code") ?? process.env[PUBLICATION_REHEARSAL_CODE_ENV],
        connect: parsed.flags["no-connect"] !== true,
        requestId,
        outPath: path,
        mcpCommand: process.argv[1] ?? "campfire",
        onBeforeWrite: (endpoint) => {
          console.log(hostedStorageLine(endpoint));
          console.log(hostMoveExplanation(endpoint));
        },
      });
    } catch (error) {
      throw explainInvitationAlreadyIssued(explainInvitationLimit(error, workspaceId), workspaceId);
    }
    const link = formatInvitationLink(hosted.endpoint, hosted.invitation, allowLoopback);
    const receipt = { invitationId: hosted.invitation.invitationId, workspaceId: hosted.invitation.workspace.id, expiresAt: hosted.invitation.expiresAt, link, url: hosted.endpoint, ...(hosted.path === undefined ? {} : { path: hosted.path }) };
    emitInvitationReceipt(parsed, receipt);
    return;
  }
  const access=remote===undefined?undefined:resolveRemoteAccess({url:optionalFlag(parsed.flags,"url"),token:tokenFromEnv});
  const requestedUrl=access?.url ?? optionalFlag(parsed.flags,"url") ?? campfireUrl;
  const token=access?.token ?? tokenFromEnv;
  const endpoint=canonicalEndpoint(requestedUrl ?? "",{allowLoopbackHttp:allowLoopback});
  if(token===undefined) throw new ValidationError("Invitation issuance requires a credential for this shared endpoint; pass --token or CAMPFIRE_TOKEN",{field:"token",nextAction:"publish_workspace"});
  const call=(method:string,params:Record<string,unknown>)=>campfireHttpCall({baseUrl:endpoint,token,method,params});
  // One stable id per invocation. Any internal retry of this call must reuse it, so a lost response
  // can never mint a second invitation. --request-id lets the owner deliberately retry one request.
  let invitation:IssuedEnrollmentInvitation;
  try { invitation=await call("issue_enrollment_invitation",{workspaceId,requestId}) as IssuedEnrollmentInvitation; }
  catch (error) { throw explainInvitationAlreadyIssued(explainInvitationLimit(error,workspaceId),workspaceId); }
  let filePath: string | undefined;
  if (path !== undefined) {
    try { filePath = saveInvitationFile(path, invitation, endpoint, allowLoopback).path; }
    catch (error) { try { await call("revoke_enrollment_invitation", { workspaceId, invitationId: invitation.invitationId }); } catch { /* The caller still reports the file failure. */ } throw error; }
  }
  const link = formatInvitationLink(endpoint, invitation, allowLoopback);
  emitInvitationReceipt(parsed, { invitationId: invitation.invitationId, workspaceId: invitation.workspace.id, expiresAt: invitation.expiresAt, link, url: endpoint, ...(filePath === undefined ? {} : { path: filePath }) });
}

function emitInvitationReceipt(parsed: ParsedArgs, receipt: { invitationId: string; workspaceId: string; expiresAt: string; link: string; url: string; path?: string }): void {
  emitResult(receipt, commandOutput(parsed), (value) => [
    "Private invitation link (a secret; share it only with the person you are inviting):",
    value.link,
    "",
    "Copyable join command for the recipient:",
    `  campfire join --invitation-link '${value.link}'`,
    "",
    `Expires ${value.expiresAt} (in 30 minutes; the server sets the time).`,
    "Campfire does not send this link. Share it yourself.",
    "Joining adds a member, not an owner. Anyone with this link can preview it until it expires, is used, or is revoked.",
    "The recipient previews the workspace and inviter, then accepts or declines; decline creates no membership.",
    `Revoke before use: campfire revoke-invitation ${value.invitationId} --workspace ${value.workspaceId}`,
    ...(value.path === undefined ? [] : ["", `Compatibility file: ${value.path}`]),
  ].join("\n"));
}

/** Turn InvitationAlreadyIssued into a recovery path. The original link cannot be shown again; no link is printed. */
function explainInvitationAlreadyIssued(error:unknown,workspaceId:string):unknown {
  if (!(error instanceof CampfireError) || (error.code as string)!=="InvitationAlreadyIssued") return error;
  const d=error.details ?? {};
  const id=typeof d.invitationId==="string"?d.invitationId:"(unknown)";
  const status=typeof d.status==="string"?d.status:"unknown";
  const expiresAt=typeof d.expiresAt==="string"?d.expiresAt:undefined;
  const lines=["This request already created an invitation, so the response to the earlier attempt may have been lost.",
    "Campfire never stores the link, so it cannot be shown again, and no new invitation was created.",
    `  invitation ${id}  status ${status}${expiresAt===undefined?"":`  expires ${expiresAt}`}`,
    ...(status==="active"?["Revoke it, then issue a new invitation:",`  campfire revoke-invitation ${id} --workspace ${workspaceId}`]
      :status==="consumed"?["It was already accepted, so the person may have joined. Check the workspace members before inviting again.","Issue a new invitation only if you need another person:"]
      :status==="expired"?["It expired unused. Issue a new invitation:"]
      :status==="revoked"?["It was revoked or declined and can no longer be used. Issue a new invitation:"]
      :["It can no longer be used. Issue a new invitation:"]),
    `  campfire invite-teammate ${workspaceId}`];
  return new CampfireError(error.code,lines.join("\n"),{invitationId:id,status,...(expiresAt===undefined?{}:{expiresAt}),...(typeof d.createdAt==="string"?{createdAt:d.createdAt}:{}),nextAction:"revoke_and_reissue_invitation",workspaceId});
}

/** Turn the server's InvitationLimitReached refusal into an actionable error. */
function explainInvitationLimit(error:unknown,workspaceId:string):unknown {
  if (!(error instanceof CampfireError)) return error;
  const active=error.details?.activeInvitations;
  if ((error.code as string)!=="InvitationLimitReached" && !Array.isArray(active)) return error;
  const list=(Array.isArray(active)?active:[]) as Array<{invitationId?:unknown;createdAt?:unknown;expiresAt?:unknown}>;
  const safe=list.filter(item=>typeof item.invitationId==="string").map(item=>({invitationId:String(item.invitationId),createdAt:typeof item.createdAt==="string"?item.createdAt:undefined,expiresAt:typeof item.expiresAt==="string"?item.expiresAt:undefined}));
  const lines=["This workspace already has 5 active unused invitations, the limit. No new invitation or link was issued.",
    "Revoke one to free a slot, or wait for one to expire (they last 30 minutes):",
    ...safe.map(item=>`  ${item.invitationId}${item.expiresAt===undefined?"":`  expires ${item.expiresAt}`}\n    campfire revoke-invitation ${item.invitationId} --workspace ${workspaceId}`)];
  if (safe.length===0) lines.push(`  campfire invitations --workspace ${workspaceId}`);
  return new CampfireError(error.code,lines.join("\n"),{activeInvitations:safe,limit:5,nextAction:"revoke_invitation",workspaceId});
}

async function cmdInvitations(parsed:ParsedArgs,argv:string[]):Promise<void> {
  const workspaceId=requireFlag(parsed.flags,"workspace");
  await withBackend(argv,async backend=>{
    const result=await backend.call("list_enrollment_invitations",{workspaceId}) as {invitations?:Array<{invitationId:string;createdAt?:string;expiresAt?:string;issuedBy?:unknown}>};
    const invitations=(result.invitations??[]).map(item=>({invitationId:item.invitationId,createdAt:item.createdAt,expiresAt:item.expiresAt,...(item.issuedBy===undefined?{}:{issuedBy:item.issuedBy})}));
    emitResult({workspaceId,limit:5,invitations},commandOutput(parsed),value=>value.invitations.length===0
      ? `No active invitations for ${workspaceId}. Create one with: campfire invite-teammate ${workspaceId}`
      : [`Active invitations for ${workspaceId} (${value.invitations.length} of 5):`,
        ...value.invitations.map(item=>`  ${item.invitationId}  expires ${item.expiresAt ?? "unknown"}\n    revoke: campfire revoke-invitation ${item.invitationId} --workspace ${workspaceId}`),
        "","Links are secret and cannot be shown again. Revoke one and issue a new link if it was lost."].join("\n"));
  });
}
async function cmdPublish(parsed: ParsedArgs, argv: string[]): Promise<void> {
  // A publication already cut over would otherwise answer for a different workspace.
  const requestedWorkspaceId = optionalFlag(parsed.flags, "workspace");
  if (requestedWorkspaceId !== undefined && isWorkspaceBesideBackup(requestedWorkspaceId)) throw localOnlyWorkspaceRefusal();
  const profile = loadAnyProfile();
  if (profile === undefined) {
    throw new ValidationError("No Campfire profile yet. Create a local workspace with campfire before publishing.", {
      field: "profile",
      nextAction: "run_campfire_onboard",
    });
  }
  let resumeDatabasePath: string | undefined;
  let resumeWorkspaceId: string | undefined;
  let resumeEndpoint: string | undefined;
  let ownerHumanId = profile.humanId;
  let ownerHumanName = profile.humanName;
  let localUrl = profile.mode !== "remote" ? profile.url : "";
  if (profile.mode === "remote") {
    const state = readPublicationState();
    if (state === undefined || state.receipt.workspaceId !== profile.workspaceId || state.receipt.endpoint !== profile.url) {
      throw new ValidationError("This installation already uses a remote profile without a matching publication receipt.", {
        field: "profile",
        nextAction: "use_remote_profile",
      });
    }
    // A profile write may have succeeded before the receipt advanced. Resume
    // the same publication from the saved local backup path.
    resumeDatabasePath = state.receipt.sourceDatabasePath;
    resumeWorkspaceId = state.receipt.workspaceId;
    resumeEndpoint = state.receipt.endpoint;
    ownerHumanId = state.receipt.owner.humanId;
    ownerHumanName = state.receipt.owner.displayName;
    localUrl = profile.url;
  }
  const url = resumeEndpoint ?? optionalFlag(parsed.flags, "url") ?? readCampfireUrl();
  if (url === undefined) {
    throw new ValidationError("Publishing requires the hosted Campfire API URL", {
      field: "url",
      nextAction: "pass_publish_url",
    });
  }
  if (profile.mode !== "remote") {
    const credentials = loadCredentials();
    if (credentials?.humanToken === undefined) {
      throw new ValidationError("Publishing requires the local human owner credential", {
        field: "credentials",
        nextAction: "run_campfire_onboard",
      });
    }
    const config = loadConfig();
    ensureParentDir(config.databasePath);
    const runtime = createRuntime({ ...config, databasePath: profile.databasePath });
    try {
      const actor = resolveLocalCredential(runtime.service, credentials.humanToken);
      if (actor.actorType !== "human" || actor.actorId !== profile.humanId) {
        throw new ValidationError("Only the current local human owner can publish this workspace", {
          field: "credentials",
          nextAction: "use_local_owner_credential",
        });
      }
    } finally {
      runtime.close();
    }
  }
  const selectedWorkspaceId = resumeWorkspaceId ?? optionalFlag(parsed.flags, "workspace") ?? profile.workspaceId;
  const result = await publishWorkspace({
    endpoint: url,
    databasePath: resumeDatabasePath ?? (profile.mode !== "remote" ? profile.databasePath : ""),
    localUrl,
    ownerHumanId,
    ownerHumanName,
    packageVersion: installedCampfireVersion(),
    ...(selectedWorkspaceId === undefined ? {} : { workspaceId: selectedWorkspaceId }),
    allowLoopbackHttp: parsed.flags["allow-loopback"] === true,
    connect: parsed.flags["no-connect"] !== true,
    dryRun: parsed.flags["dry-run"] === true,
    rehearsalCode: optionalFlag(parsed.flags, "rehearsal-code") ?? process.env[PUBLICATION_REHEARSAL_CODE_ENV],
    mcpCommand: optionalFlag(parsed.flags, "mcp-command") ?? process.argv[1] ?? "campfire",
  });
  const view = publicationReceiptView(result.receipt);
  emitResult({ ...view, warnings: result.warnings, ...(result.alreadyPublished === true ? { alreadyPublished: true } : {}) }, commandOutput(parsed), (value) => {
    const counts = result.receipt.counts as Record<string, number>;
    const countLine = [
      ["goals", counts.goals], ["tasks", counts.tasks], ["findings", counts.findings],
      ["decisions", counts.decisions], ["artifacts", counts.artifacts], ["contributions", counts.contributions],
    ].filter(([, count]) => typeof count === "number")
      .map(([name, count]) => `${count} ${name}`).join(", ");
    return [
      formatPublicationReceipt(result.receipt),
      countLine.length === 0 ? "" : `Objects: ${countLine}.`,
      ...(result.warnings.length === 0 ? [] : ["", ...result.warnings.map((warning) => `Warning: ${warning}`)]),
      "",
    ].filter((line) => line !== "").join("\n");
  });
}

async function cmdPublishStatus(parsed: ParsedArgs): Promise<void> {
  const state = readPublicationState();
  if (state === undefined) {
    emitResult({ state: "not_started", receipt: null }, commandOutput(parsed), () =>
      "No publication has been started for this Campfire profile.");
    return;
  }
  emitResult(publicationReceiptView(state.receipt), commandOutput(parsed), formatPublicationReceipt);
}

async function cmdPublishRecover(parsed: ParsedArgs): Promise<void> {
  const state = readPublicationState();
  if (state === undefined || state.credentials === undefined) {
    throw new ValidationError("No recoverable publication state exists for this Campfire profile.", {
      field: "publication.credentials",
      nextAction: "inspect_publication_state",
    });
  }
  const rehearsalCode = optionalFlag(parsed.flags, "rehearsal-code") ??
    process.env[PUBLICATION_REHEARSAL_CODE_ENV] ?? state.credentials.rehearsalCode;
  // Persist both replacements before contacting the Worker. If its response is
  // lost after commit, a later invocation can verify the pending token and
  // finish without needing the already-rotated old recovery secret.
  const pending = state.pendingRecovery ?? { humanToken: generateRawToken(), recoverySecret: randomRecoverySecret() };
  if (state.pendingRecovery === undefined) savePublicationState({ ...state, pendingRecovery: pending });
  let who: { actor: { actorId: string; actorType: string } } | undefined;
  if (state.pendingRecovery !== undefined) {
    try {
      who = await campfireHttpCall<{ actor: { actorId: string; actorType: string } }>({ baseUrl: state.receipt.endpoint, token: pending.humanToken, method: "whoami" });
    } catch (error) {
      if (!(error instanceof CampfireError && error.code === "Unauthorized")) throw error;
    }
  }
  const receipt = who === undefined ? await recoverPublication({
    endpoint: state.receipt.endpoint,
    body: {
      requestId: state.receipt.publicationId,
      humanId: state.receipt.owner.humanId,
      recoverySecret: state.credentials.recoverySecret,
      humanTokenHash: hashToken(pending.humanToken),
      newRecoveryHash: hashToken(pending.recoverySecret),
    },
    ...(rehearsalCode === undefined ? {} : { rehearsalCode }),
  }) : { version: 1 as const, kind: "workspace_publication_recovery" as const,
    requestId: state.receipt.publicationId, humanId: state.receipt.owner.humanId, recoveredAt: new Date().toISOString() };
  who ??= await campfireHttpCall<{ actor: { actorId: string; actorType: string } }>({
    baseUrl: state.receipt.endpoint,
    token: pending.humanToken,
    method: "whoami",
  });
  if (who.actor.actorType !== "human" || who.actor.actorId !== state.receipt.owner.humanId) {
    throw new ValidationError("Recovered hosted credential did not resolve to the publication owner.", {
      field: "publication.credentials",
      nextAction: "inspect_publication_state",
    });
  }
  const nextState = {
    version: state.version,
    receipt: state.receipt,
    credentials: {
      ...state.credentials,
      humanToken: pending.humanToken,
      recoverySecret: pending.recoverySecret,
      ...(rehearsalCode === undefined ? {} : { rehearsalCode }),
    },
  };
  savePublicationState(nextState);
  const remote = loadRemoteProfile();
  const credentials = loadCredentials();
  if (remote !== undefined && credentials !== undefined &&
      remote.url === state.receipt.endpoint && remote.humanId === state.receipt.owner.humanId &&
      remote.workspaceId === state.receipt.workspaceId) {
    saveCredentials({ ...credentials, humanToken: pending.humanToken });
  }
  emitResult(receipt, commandOutput(parsed), (value) =>
    [
      "Publication owner credential recovered.",
      `  Workspace  ${state.receipt.workspaceName} (${state.receipt.workspaceId})`,
      `  Hosted at  ${state.receipt.endpoint}`,
      `  Owner      ${state.receipt.owner.displayName}`,
      "",
      "No token was printed. Retry campfire publish if the publication is not yet cut over.",
    ].join("\n"));
}

async function cmdRevokeInvitation(parsed:ParsedArgs,argv:string[]):Promise<void> {
  const invitationId=requirePositional(parsed,"invitationId"); const workspaceId=requireFlag(parsed.flags,"workspace");
  await withBackend(argv,async backend=>emitResult(await backend.call("revoke_enrollment_invitation",{workspaceId,invitationId}),commandOutput(parsed),(value:any)=>value.revokedAuthority==="consumed_receipt_replay"
      ? "Invitation consumed. Receipt replay for the original claimant is now revoked. That human, their agents, credentials, and membership remain enrolled; this is not offboarding."
      : "Invitation revoked before anyone claimed it. No enrollment happened, and existing members are unaffected."));
}

async function cmdProfiles(parsed: ParsedArgs): Promise<void> {
  const action = parsed.positionals[0] ?? "list";
  if (action === "list" && parsed.positionals.length === 1 || action === "list" && parsed.positionals.length === 0) {
    emitResult({ profiles: listLocalProfiles() }, commandOutput(parsed), (value) => value.profiles.map((profile) =>
      `${profile.active ? "*" : " "} ${profile.id}${profile.id === "default" ? "  (original profile)" : ""}${profile.workspaceName ? `  ${profile.workspaceName}` : ""}${profile.workspaceId ? ` (${profile.workspaceId})` : ""}`).join("\n"));
    return;
  }
  if (action !== "use" || parsed.positionals.length !== 2) {
    throw new ValidationError("Use campfire profiles to list profiles, or campfire profiles use <profileId> to switch.", { field: "profile" });
  }
  assertNoProfileOverrides(process.env);
  const id = parsed.positionals[1]!;
  activateLocalProfile(process.env, id);
  emitResult({ activeProfile: id }, commandOutput(parsed), () => `Active Campfire profile: ${id}\nThis changes the CLI profile. Existing agent connections remain separate; select the connection for the workspace in your agent.`);
}

function formatJoinedWorkspace(value: JoinOutcome): string {
  const result = formatJoinReceipt({ workspaceName: value.workspace.name, humanName: value.human.name,
    agents: value.agents.map((agent) => agent.harness),
    prepared: value.stages.includes("connection_prepared") ? value.agents.map((agent) => agent.harness) : [] });
  const extras: string[] = [];
  if (value.profileId) extras.push(`Active Campfire profile: ${value.profileId}. Run campfire profiles to switch profiles.`);
  for (const [harness, server] of Object.entries(value.connectionNames ?? {})) {
    if (server !== "campfire") extras.push(`${harness} connection for this workspace: ${server}. Reload ${harness} and select this connection; existing connections remain available.`);
  }
  return extras.length ? `${result}\n\n${extras.join("\n")}` : result;
}

async function cmdJoin(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const invitationFile = optionalFlag(parsed.flags,"invitation-file");
  const explicitLink = optionalFlag(parsed.flags, "invitation-link");
  const positional = parsed.positionals[0];
  const positionalShape = positional === undefined ? undefined : invitationCapabilityShape(positional);
  if (explicitLink !== undefined && invitationFile !== undefined) {
    throw new ValidationError("Use either the invitation link or the compatibility file, not both.", { field: "invitation-link", nextAction: "paste_invitation_link" });
  }
  if (explicitLink !== undefined || positionalShape !== undefined) {
    if (invitationFile !== undefined || parsed.positionals.length > 1 || (explicitLink !== undefined && parsed.positionals.length > 0) || parsed.flags.workspace !== undefined || parsed.flags.token !== undefined || parsed.flags.url !== undefined) {
      throw new ValidationError("Invitation join uses the link scope; remove workspace, URL, and token overrides.", { field: "invitation-link", nextAction: "paste_invitation_link" });
    }
    if (parsed.flags.accept === true && parsed.flags.decline === true) {
      throw new ValidationError("Accept and decline are separate explicit choices.", { field: "accept", nextAction: "paste_invitation_link" });
    }
    const link = explicitLink ?? positional;
    if (link === undefined || positionalShape === "id" || invitationCapabilityShape(link) !== "link") {
      throw new ValidationError("An invitation id is not enough to find or join a hosted workspace. Paste the full invitation link. Nothing joined locally.", { field: "invitation", nextAction: "paste_invitation_link" });
    }
    const allowLoopback = parsed.flags["allow-loopback"] === true;
    if (parsed.flags.decline === true) {
      if (parsed.flags["human-name"] !== undefined || parsed.occurrences.harness !== undefined) {
        throw new ValidationError("Decline creates no identity. Remove --human-name and --harness.", { field: "decline", nextAction: "paste_invitation_link" });
      }
      const receipt = await declineInvitationLink(link, allowLoopback);
      emitResult(receipt, commandOutput(parsed), (value) => value.outcome === "declined"
        ? "Invitation declined. No membership or credential was created."
        : value.outcome === "already_used"
          ? "This invitation was already accepted. Decline did not remove that membership."
          : value.outcome === "expired"
            ? "This invitation has expired. No membership was created."
            : value.outcome === "already_revoked"
              ? "This invitation is already revoked. No membership was created."
              : "This invitation can no longer be used. No membership was created.");
      return;
    }
    if (parsed.flags.accept !== true) {
      const fullPreview = await previewInvitationLink(link, allowLoopback);
      // A non-pending link reveals nothing about the workspace or inviter.
      const preview = fullPreview.status === "pending" ? fullPreview : { kind: fullPreview.kind, invitationId: fullPreview.invitationId, status: fullPreview.status } as unknown as typeof fullPreview;
      emitResult(preview, commandOutput(parsed), (value) => value.status !== "pending" ? invitationStatusAdvice(value.status) : [
        `Workspace  ${value.workspace.name} (${value.workspace.id})`,
        `Inviter    ${value.inviter.name}`,
        `Expires    ${value.expiresAt}`,
        `Status     ${value.status}`,
        "",
        "Nothing joined. Joining adds you as a member, not an owner. Run the same command with --accept --human-name <name> --harness codex|opencode, or with --decline.",
      ].join("\n"));
      return;
    }
    const selected = parsed.occurrences.harness ?? [];
    if (selected.length === 0 || selected.some((harness) => harness !== "codex" && harness !== "opencode")) throw new ValidationError("Select --harness codex or --harness opencode; both may be selected once", { field: "harness" });
    if (parsed.flags.config !== undefined && selected.length !== 1) throw new ValidationError("--config requires one selected harness; use --codex-config and --opencode-config when selecting both", { field: "config" });
    const configPaths: Partial<Record<EnrollmentHarness, string>> = {};
    for (const harness of selected as EnrollmentHarness[]) {
      const configPath = optionalFlag(parsed.flags, `${harness}-config`) ?? optionalFlag(parsed.flags, "config");
      if (configPath !== undefined) configPaths[harness] = configPath;
    }
    const receipt = await acceptInvitationLink({ link, humanName: requireFlag(parsed.flags, "human-name"), harnesses: selected as EnrollmentHarness[], configPaths, mcpCommand: optionalFlag(parsed.flags, "mcp-command"), allowLoopback });
    telemetryInBackground(reportActivated("cli", { env: process.env }));
    emitResult(receipt, commandOutput(parsed), formatJoinedWorkspace);
    return;
  }
  if (invitationFile !== undefined) {
    if (parsed.positionals.length > 0 || parsed.flags.workspace !== undefined || parsed.flags.token !== undefined || parsed.flags.url !== undefined || parsed.flags.accept === true || parsed.flags.decline === true) throw new ValidationError("Invitation join uses the invitation scope; remove workspace, URL, and token overrides");
    const selected = parsed.occurrences.harness ?? [];
    if (selected.length===0 || selected.some(harness=>harness!=="codex" && harness!=="opencode")) throw new ValidationError("Select --harness codex or --harness opencode; both may be selected once",{field:"harness"});
    if (parsed.flags.config !== undefined && selected.length!==1) throw new ValidationError("--config requires one selected harness; use --codex-config and --opencode-config when selecting both",{field:"config"});
    const configPaths:Partial<Record<EnrollmentHarness,string>> = {};
    for(const harness of selected as EnrollmentHarness[]) {
      const path=optionalFlag(parsed.flags,`${harness}-config`) ?? optionalFlag(parsed.flags,"config");
      if(path!==undefined) configPaths[harness]=path;
    }
    const receipt = await joinFromInvitation({invitationFile,humanName:requireFlag(parsed.flags,"human-name"),harnesses:selected as EnrollmentHarness[],configPaths,mcpCommand:optionalFlag(parsed.flags,"mcp-command"),allowLoopback:parsed.flags["allow-loopback"]===true});
    // TEL-001E, section 9 "successful workspace join": the enrollment is
    // committed and verified, so this installation demonstrably works. Only
    // the invitation variant reaches it; background so a committed join is
    // never failed by measurement.
    telemetryInBackground(reportActivated("cli", { env: process.env }));
    emitResult(receipt,commandOutput(parsed),formatJoinedWorkspace);
    return;
  }
  const workspaceId = requirePositional(parsed, "workspaceId");
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("join_workspace", { workspaceId }));
  });
}

async function cmdAddArtifact(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requireFlag(parsed.flags, "workspace");
  const type = requireEnum(requireFlag(parsed.flags, "type"), ARTIFACT_TYPES, "type") as ArtifactType;
  const title = requireFlag(parsed.flags, "title");
  const uriOrPath = requireFlag(parsed.flags, "uri");
  await withBackend(
    argv,
    async (backend) => {
      printJson(await backend.call("add_artifact", { workspaceId, type, title, uriOrPath }));
    },
    // --type names the artifact here, not the acting identity; the acting
    // actor type comes from CAMPFIRE_ACTOR_TYPE / the default human.
    { stripIdentityFlags: ["type"] },
  );
}

async function cmdServe(parsed: ParsedArgs): Promise<void> {
  const host = optionalFlag(parsed.flags, "host") ?? DEFAULT_HTTP_HOST;
  const portRaw = optionalFlag(parsed.flags, "port");
  const port = portRaw === undefined ? DEFAULT_HTTP_PORT : Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ValidationError("--port must be an integer between 0 and 65535", { field: "port" });
  }
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  const running = await startCampfireHttpServer({ runtime, host, port });
  console.error(`[campfire] HTTP server listening on ${running.url}`);
  let stopped = false;
  const stopOwned = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    setOwnedCampfireService(undefined);
    await running.close();
    runtime.close();
  };
  setOwnedCampfireService({
    profileMode: "local",
    argv: process.argv.slice(2),
    apiUrl: running.url,
    stop: stopOwned,
  });
  await new Promise<void>((resolve) => {
    const shutdown = (signal: NodeJS.Signals): void => {
      console.error(`[campfire] received ${signal}, shutting down`);
      void stopOwned().finally(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function cmdIntent(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const host = optionalFlag(parsed.flags, "host") ?? DEFAULT_INTENT_HOST;
  const portRaw = optionalFlag(parsed.flags, "port");
  const port = portRaw === undefined ? DEFAULT_INTENT_PORT : Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ValidationError("--port must be an integer between 0 and 65535", { field: "port" });
  }
  const output = commandOutput(parsed);
  const operator = await resolveOperatorCall({
    ...(typeof parsed.flags.url === "string" ? { url: parsed.flags.url } : {}),
    ...(typeof parsed.flags.token === "string" ? { token: parsed.flags.token } : {}),
  });
  let bridge: RunningIntentBridge | undefined;
  try {
    bridge = await startCampfireIntentBridge({
      call: operator.call,
      host,
      port,
      actor: operator.actor,
      humanName: operator.humanName,
    });
    const receipt = {
      mode: operator.mode,
      human: operator.actor.actorId,
      endpoint: operator.url,
      intentUrl: bridge.url,
      allowlist: [...INTENT_METHODS],
      serialization: "per-workspace in-process queue; service-level preconditions pending",
    };
    emitResult(receipt, output, (value) => [
      "Intent bridge listening:",
      `  URL        ${value.intentUrl}`,
      `  Bound as   operator human ${value.human} (${value.mode === "remote" ? `hosted ${value.endpoint}` : "local profile"})`,
      `  Allowlist  ${value.allowlist.join(", ")}`,
      "",
      "The desktop app sends typed intents here; it holds no Campfire token.",
      "Stop with Ctrl+C.",
    ].join("\n"));
    console.error(`[campfire] intent bridge ${bridge.url}`);
    let stopped = false;
    const stopOwned = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      const active = bridge;
      bridge = undefined;
      if (active !== undefined) await active.close();
      await operator.close();
    };
    // Deliberately NOT registered with campfire update's service owner:
    // update-command stops owned services and health-checks on
    // apiUrl/viewerUrl, so an owned-but-unprobeable intent bridge would make
    // a confirmed update fail and roll back. The bridge is a manually
    // started process: update reports "restart required" instead.
    await new Promise<void>((resolve) => {
      const shutdown = (signal: NodeJS.Signals): void => {
        console.error(`[campfire] received ${signal}, shutting down`);
        void stopOwned().finally(resolve);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });
  } catch (error) {
    if (bridge !== undefined) await bridge.close();
    await operator.close();
    throw error;
  }
}

async function cmdView(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const host = optionalFlag(parsed.flags, "host") ?? DEFAULT_VIEWER_HOST;
  const allowRemote = parsed.flags["allow-remote"] === true;
  const portRaw = optionalFlag(parsed.flags, "port");
  const port = portRaw === undefined ? DEFAULT_VIEWER_PORT : Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ValidationError("--port must be an integer between 0 and 65535", { field: "port" });
  }
  const theme = requireEnum(optionalFlag(parsed.flags, "theme") ?? DEFAULT_VIEWER_THEME, VIEWER_THEMES, "theme");
  await withBackend(argv, async (backend) => {
    const running = await startCampfireViewer({
      call: backend.call,
      host,
      port,
      allowRemote,
      theme,
      workspaceHint: loadRemoteProfile() === undefined ? "local" : "joined",
      // Only the in-process local backend has a store. An HTTP backend does not.
      deviceProfileMode: backend.store === undefined ? "remote" : "local",
    });
    console.error(`[campfire] viewer listening on ${running.url}`);
    let stopped = false;
    const stopOwned = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      setOwnedCampfireService(undefined);
      await running.close();
    };
    setOwnedCampfireService({
      profileMode: loadRemoteProfile() === undefined ? "local" : "remote",
      argv: process.argv.slice(2),
      viewerUrl: running.url,
      stop: stopOwned,
    });
    await new Promise<void>((resolve) => {
      const shutdown = (signal: NodeJS.Signals): void => {
        console.error(`[campfire] received ${signal}, shutting down`);
        void stopOwned().finally(resolve);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });
  });
}

async function cmdCreateHuman(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const name = requireFlag(parsed.flags, "name");
  const teamId = requireFlag(parsed.flags, "team");
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("create_human", { name, displayName: name, teamId }));
  });
}

async function cmdCreateAgent(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const name = requireFlag(parsed.flags, "name");
  const humanId = requireFlag(parsed.flags, "human");
  const harness = requireFlag(parsed.flags, "harness");
  const teamFlag = optionalFlag(parsed.flags, "team");
  await withBackend(argv, async (backend) => {
    const teamId = teamFlag ?? backend.store?.getHuman(humanId)?.teamId;
    if (teamId === undefined || teamId.length === 0) {
      throw new ValidationError("Missing required --team argument", { field: "team" });
    }
    const created = await backend.call("create_agent", { name, humanId, harness, teamId }) as {
      agent?: { id: string; name: string; harness: string };
      token?: string;
    };
    if (created.agent !== undefined && created.token !== undefined) {
      rememberJoinedLocalAgent(backend, created.agent, created.token);
    }
    printJson(created);
  });
}

/** Keep a local agent on the operator profile and in the current workspace. */
function rememberJoinedLocalAgent(
  backend: CliBackend,
  agent: { id: string; name: string; harness: string },
  token: string,
): void {
  const profile = loadAnyProfile();
  if (profile === undefined || profile.mode === "remote" || backend.store === undefined || backend.service === undefined) return;
  const stored = backend.store.getAgent(agent.id);
  if (stored?.humanId !== profile.humanId) return;
  rememberOwnedLocalAgent({ id: stored.id, name: stored.name, harness: stored.harness }, token);
  const workspaceId = profile.workspaceId;
  if (workspaceId === undefined) return;
  const actor = { actorId: stored.id, actorType: "agent" as const };
  if (backend.store.getParticipant(workspaceId, actor) !== undefined) return;
  if (backend.identity.ctx.actor.actorType !== "human") return;
  backend.service.inviteToWorkspace(backend.identity.ctx, { workspaceId, actor, role: "agent" });
  backend.service.joinWorkspace({ actor }, { workspaceId });
}

/**
 * A local connect already wrote the harness file. When the token belongs to
 * an agent in this installation, record it for session prepare. A token this
 * database does not know stays only in the harness file.
 */
function bindConnectedLocalAgent(token: string, harness: string): void {
  const profile = loadAnyProfile();
  if (profile === undefined || profile.mode === "remote") return;
  const runtime = createRuntime(loadConfig());
  try {
    let actor: { actorId: string; actorType: "human" | "agent" };
    try {
      actor = runtime.service.resolveToken(token);
    } catch {
      return;
    }
    if (actor.actorType !== "agent") return;
    const agent = runtime.store.getAgent(actor.actorId);
    if (agent?.humanId !== profile.humanId || !harnessesMatch(agent.harness, harness)) return;
    rememberJoinedLocalAgent(
      {
        identity: { ctx: { actor: { actorId: profile.humanId, actorType: "human" } } },
        store: runtime.store,
        service: runtime.service,
        call: async () => undefined,
      },
      { id: agent.id, name: agent.name, harness: agent.harness },
      token,
    );
  } finally {
    runtime.close();
  }
}

async function cmdIssueToken(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const actorId = requireFlag(parsed.flags, "actor");
  const actorType = requireEnum(requireFlag(parsed.flags, "type"), ACTOR_TYPES, "type");
  await withBackend(
    argv,
    async (backend) => {
      printJson(await backend.call("issue_token", { actorId, actorType }));
    },
    // --actor/--type name the token target, not the acting identity.
    { stripIdentityFlags: ["actor", "type"] },
  );
}

async function cmdRevokeToken(parsed: ParsedArgs, argv: string[]): Promise<void> {
  // The target token is positional (or --revoke-token) so --token keeps
  // meaning the caller's auth token.
  const positional = parsed.positionals[0];
  const flagged = optionalFlag(parsed.flags, "revoke-token") ?? optionalFlag(parsed.flags, "revokeToken");
  const target = positional ?? flagged;
  if (target === undefined || target.trim().length === 0) {
    throw new ValidationError("revoke-token requires <token> or --revoke-token <token>", {
      field: "token",
    });
  }
  await withBackend(argv, async (backend) => {
    printJson(await backend.call("revoke_token", { token: target }));
  });
}

async function cmdInvite(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const workspaceId = requirePositional(parsed, "workspaceId");
  const actorId = requireFlag(parsed.flags, "actor");
  const actorType = requireEnum(requireFlag(parsed.flags, "type"), ACTOR_TYPES, "type");
  const role = requireEnum(requireFlag(parsed.flags, "role"), PARTICIPANT_ROLES, "role") as ParticipantRole;
  await withBackend(
    argv,
    async (backend) => {
      printJson(await backend.call("invite_workspace", { workspaceId, actorId, actorType, role }));
    },
    // --actor/--type name the invite target, not the acting identity.
    { stripIdentityFlags: ["actor", "type"] },
  );
}

async function cmdMcp(argv: string[]): Promise<void> {
  const profileDir = process.env.CAMPFIRE_MCP_PROFILE_DIR;
  if (profileDir !== undefined) {
    if (!isAbsolute(profileDir) || readHarness(process.env, argv) !== "opencode" || readCampfireUrl() !== undefined || readCampfireToken(process.env, argv) !== undefined ||
        ["CAMPFIRE_ACTOR_ID", "CAMPFIRE_ACTOR_TYPE", "CAMPFIRE_SESSION_ID"].some(key => Boolean(process.env[key]?.trim())) || argv.some(arg => /^--(?:url|token|actor|type|session)(?:=|$)/.test(arg))) {
      throw new ValidationError("Profile-bound MCP requires an absolute profile and no credential or identity overrides", { field: "profile" });
    }
    const profileEnv = pinnedMcpProfileEnvironment(profileDir, process.env);
    const access = resolveRemoteAccess({ harness: "opencode" }, profileEnv);
    await startStdioServer(undefined, { ...profileEnv, CAMPFIRE_URL: access.url, CAMPFIRE_TOKEN: access.token }, argv);
    return;
  }
  const url = readCampfireUrl();
  if (url !== undefined) {
    await startStdioServer(undefined, process.env, argv);
    return;
  }
  await startStdioServer(resolveCliIdentity(argv), process.env, argv);
}

async function cmdUp(parsed: ParsedArgs): Promise<void> {
  const profile = loadAnyProfile();
  if (profile === undefined) {
    throw new ValidationError("No Campfire profile yet. Run campfire in a terminal, or pass --human-name.", {
      field: "up",
    });
  }
  if (profile.mode === "remote") {
    const access = resolveRemoteAccess({ url: optionalFlag(parsed.flags, "url"), token: optionalFlag(parsed.flags, "token") });
    const connect = parsed.flags["no-connect"] !== true;
    if (connect && access.url !== profile.url) {
      throw new ValidationError("An endpoint override can run a Viewer with --no-connect; enrolled agent credentials remain bound to their original endpoint", {
        field: "endpoint", nextAction: "use_no_connect_for_override",
      });
    }
    const viewerPortRaw = optionalFlag(parsed.flags, "viewer-port");
    const viewerPort = viewerPortRaw === undefined ? DEFAULT_VIEWER_PORT : Number(viewerPortRaw);
    if (!Number.isInteger(viewerPort) || viewerPort < 0 || viewerPort > 65535) {
      throw new ValidationError("--viewer-port must be an integer between 0 and 65535", { field: "viewer-port" });
    }
    const call = (method: string, params: Record<string, unknown> = {}) => campfireHttpCall({ baseUrl: access.url, token: access.token, method, params });
    const startCaps = readCliTermCaps();
    const startSpinner = commandOutput(parsed) === "human" && startCaps.tty
      ? new LiveSpinner("connecting", "Starting Campfire", process.stdout, startCaps)
      : undefined;
    startSpinner?.start();
    let who: { actor: ActorRef };
    let workspaces: WorkspaceSummary[];
    const prepared: SupportedHarness[] = [];
    let viewer: Awaited<ReturnType<typeof startCampfireViewer>>;
    try {
      const whoResult = await call("whoami") as { actor: ActorRef };
      who = whoResult;
      if (who.actor?.actorType !== "human" || access.url === profile.url && who.actor.actorId !== profile.humanId) {
        throw new ValidationError("Remote Viewer requires the recipient's human credential", { field: "credentials", nextAction: "use_recipient_human_credential" });
      }
      workspaces = await call("list_workspaces") as WorkspaceSummary[];
      if (connect) {
        const selected = optionalFlag(parsed.flags, "harness");
        const installed = detectInstalledHarnesses();
        const harnesses = profile.agents.map((agent) => agent.harness).filter((harness): harness is "codex" | "opencode" => {
          if (harness !== "codex" && harness !== "opencode") return false;
          return selected === undefined ? installed.includes(harness) : harness === selected;
        });
        if (selected !== undefined && harnesses.length === 0) {
          throw new ValidationError("Selected harness has no enrolled recipient agent", { field: "harness", nextAction: "enroll_selected_harness" });
        }
        const override = optionalFlag(parsed.flags, "config");
        if (override !== undefined && harnesses.length !== 1) {
          throw new ValidationError("Select one enrolled --harness when using --config", { field: "config" });
        }
        const plans = harnesses.map((harness) => {
          const agentAccess = resolveRemoteAccess({ harness }, { ...process.env, CAMPFIRE_TOKEN: undefined });
          const saved = savedEnrollmentConnection(harness);
          const openCodeMajor = harness === "opencode" ? saved?.opencodeMajor ?? detectOpenCodeMajor() : undefined;
          const configPath = override ?? saved?.configPath ?? defaultHarnessConfigPath(harness);
          const input = { harness, configPath, url: agentAccess.url, agentToken: agentAccess.token,
            ...(harness === "opencode" ? { credentialProfileDir: resolveProfilePaths().configDir } : {}),
            workspaceId: profile.workspaceId, mcpCommand: optionalFlag(parsed.flags, "mcp-command") ?? saved?.mcpCommand ?? process.argv[1] ?? "campfire", rejectConflicting: true,
            ...(saved?.serverName === undefined ? {} : { serverName: saved.serverName }),
            ...(openCodeMajor === undefined ? {} : { opencodeMajor: openCodeMajor }) };
          try {
            assertConnectionCompatible(input);
          } catch (error) {
            if (error instanceof CampfireError && error.details?.nextAction === "use_isolated_harness_config") {
              throw new ValidationError(
                `${harness} already has a Campfire connection for another profile. Run campfire start --no-connect to open the read-only Viewer without changing it; use an isolated harness config to connect this profile.`,
                { field: "config", nextAction: "up_without_harness_connection" },
              );
            }
            throw error;
          }
          return input;
        });
        for (const input of plans) {
          const written = prepareConnection(input).harness;
          if (written !== "codex" && written !== "opencode") {
            throw new ValidationError("Remote Viewer connect prepares Codex or OpenCode only.", { field: "harness" });
          }
          prepared.push(written);
        }
      }
      viewer = await startCampfireViewer({ call, host: DEFAULT_VIEWER_HOST, port: viewerPort,
        theme: optionalFlag(parsed.flags, "theme") ?? DEFAULT_VIEWER_THEME, workspaceHint: "joined" });
    } finally {
      startSpinner?.stop();
    }
    try {
      const openBrowser = parsed.flags["no-open"] !== true && shouldOpenBrowser();
      if (openBrowser) {
        try { openLoopbackUrl(viewer.url); } catch { /* Browser launch is optional. */ }
      }
      if (commandOutput(parsed) === "json") {
        printJson({ mode: "remote", human: profile.humanName, workspaceId: profile.workspaceId,
          workspaces: workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, goal: workspace.goalTitle })),
          agents: prepared, connectionPrepared: prepared.length > 0, reloadRequired: prepared.length > 0,
          sessionRegistered: false, apiUrl: access.url, viewerUrl: viewer.url, openedBrowser: openBrowser, pastSessionsImported: false });
      } else {
        console.log(formatRemoteUpReceipt({
          wordmark: await playHumanFlame(process.stdout),
          humanName: profile.humanName,
          workspaces: workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name })),
          joinedWorkspaceId: profile.workspaceId,
          ...(profile.workspaceName === undefined ? {} : { joinedWorkspaceName: profile.workspaceName }),
          viewerUrl: viewer.url,
          connect,
          prepared,
        }));
      }
      console.error(`[campfire] remote workspace  viewer ${viewer.url}`);
      let stopped = false;
      const stopOwned = async (): Promise<void> => {
        if (stopped) return;
        stopped = true;
        setOwnedCampfireService(undefined);
        await viewer.close();
      };
      setOwnedCampfireService({
        profileMode: "remote",
        argv: process.argv.slice(2),
        viewerUrl: viewer.url,
        stop: stopOwned,
      });
      await new Promise<void>((resolve) => {
        const shutdown = (): void => {
          void stopOwned().finally(resolve);
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
      });
    } catch (error) {
      await viewer.close();
      throw error;
    }
    return;
  }
  const humanToken = readOperatorHumanToken();
  if (humanToken === undefined) {
    throw new ValidationError("Missing operator credential. Re-run campfire onboard.", { field: "credentials" });
  }
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const local = openOperatorDatabase(config);
  const runtime = local.runtime;
  let running: Awaited<ReturnType<typeof openLocalListener>> | undefined;
  try {
    const actor = resolveLocalCredential(runtime.service, humanToken);
    const human = runtime.store.getHuman(actor.actorId);
    if (human === undefined) {
      throw new ValidationError("The stored operator credential is not a human.", { field: "credentials" });
    }
    const connect = parsed.flags["no-connect"] !== true;
    let connected: string[] = [];
    // Detection and preparation results, so the receipt can name prepared
    // configs separately from detected-but-unprepared harnesses.
    let detected: SupportedHarness[] = [];
    let prepared: SupportedHarness[] = [];
    if (connect) {
      const harnesses = detectInstalledHarnesses();
      detected = harnesses;
      const known: Record<string, string | undefined> = {};
      const stored = loadCredentials();
      for (const harness of harnesses) {
        known[harness] = stored?.agents?.[harness] ?? (profile.harness === harness ? stored?.agentToken : undefined);
      }
      const mcpCommand = optionalFlag(parsed.flags, "mcp-command") ?? process.argv[1] ?? "campfire";
      const url = optionalFlag(parsed.flags, "url") ?? profile.url;
      const configOverride =
        harnesses.length === 1 ? optionalFlag(parsed.flags, "config") : undefined;
      const result = connectInstalledHarnesses({
        store: runtime.store,
        service: runtime.service,
        human: { id: human.id, teamId: human.teamId },
        harnesses: connectableHarnesses(local, human, harnesses),
        knownTokens: known,
        url,
        mcpCommand,
        ...(profile.workspaceId === undefined ? {} : { workspaceId: profile.workspaceId }),
        configPathFor: (harness) => configOverride ?? defaultHarnessConfigPath(harness),
        onMintedToken: (harness, token) => rememberAgentCredential(harness, token),
      });
      connected = result.connected;
      prepared = result.prepared;
      if (result.agents.length > 0) {
        rememberProfileAgents(
          result.agents.map((agent) => ({ id: agent.agentId, name: agent.name, harness: agent.harness })),
        );
      }
    }
    const workspaces = local.dispatch({ actor }, "list_workspaces") as WorkspaceSummary[];
    const httpHost = optionalFlag(parsed.flags, "host") ?? DEFAULT_HTTP_HOST;
    const httpPortRaw = optionalFlag(parsed.flags, "port");
    const portPinned = httpPortRaw !== undefined;
    const httpPort = httpPortRaw === undefined ? DEFAULT_HTTP_PORT : Number(httpPortRaw);
    const viewerPortRaw = optionalFlag(parsed.flags, "viewer-port");
    const viewerPortPinned = viewerPortRaw !== undefined;
    const viewerPort = viewerPortRaw === undefined ? DEFAULT_VIEWER_PORT : Number(viewerPortRaw);
    if (!Number.isInteger(httpPort) || httpPort < 0 || httpPort > 65535) {
      throw new ValidationError("--port must be an integer between 0 and 65535", { field: "port" });
    }
    if (!Number.isInteger(viewerPort) || viewerPort < 0 || viewerPort > 65535) {
      throw new ValidationError("--viewer-port must be an integer between 0 and 65535", { field: "viewer-port" });
    }
    const startCaps = readCliTermCaps();
    const startSpinner = commandOutput(parsed) === "human" && startCaps.tty
      ? new LiveSpinner("connecting", "Starting Campfire", process.stdout, startCaps)
      : undefined;
    startSpinner?.start();
    try {
      running = await openLocalListener({
        runtime,
        human: { actor },
        httpHost,
        httpPort,
        viewerPort,
        portPinned,
        viewerPortPinned,
        operator: local,
      });
    } finally {
      startSpinner?.stop();
    }
    if (!running.owned) {
      const attached = running;
      running = undefined;
      local.close();
      if (commandOutput(parsed) === "json") {
        printJson({
          alreadyListening: true,
          apiUrl: attached.apiUrl,
          ...(attached.viewerUrl.length > 0 ? { viewerUrl: attached.viewerUrl } : {}),
        });
      } else {
        console.log(`Campfire is already listening at ${attached.apiUrl}`);
      }
      return;
    }
    const openBrowser = parsed.flags["no-open"] !== true && shouldOpenBrowser();
    if (openBrowser) {
      try {
        openLoopbackUrl(running.viewerUrl);
      } catch {
        // Opening a browser is convenience, not correctness.
      }
    }
    if (commandOutput(parsed) === "json") {
      printJson({
        human: profile.humanName,
        workspaces: workspaces.map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          goal: workspace.goalTitle,
        })),
        agents: connected,
        apiUrl: running.apiUrl,
        viewerUrl: running.viewerUrl,
        openedBrowser: openBrowser,
        pastSessionsImported: false,
      });
    } else {
      console.log(formatLocalUpReceipt({
        wordmark: await playHumanFlame(process.stdout),
        humanName: profile.humanName,
        workspaces: workspaces.map((workspace) => ({
          name: workspace.name,
          ...(workspace.goalTitle === undefined ? {} : { goalTitle: workspace.goalTitle }),
        })),
        viewerUrl: running.viewerUrl,
        connect,
        detected,
        prepared,
      }));
    }
    console.error(`[campfire] HTTP ${running.apiUrl}  viewer ${running.viewerUrl}`);
    const session = running;
    let stopped = false;
    const stopOwned = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      setOwnedCampfireService(undefined);
      await session.close();
      local.close();
    };
    setOwnedCampfireService({
      profileMode: "local",
      argv: process.argv.slice(2),
      apiUrl: session.apiUrl,
      viewerUrl: session.viewerUrl,
      stop: stopOwned,
    });
    await new Promise<void>((resolve) => {
      const shutdown = (signal: NodeJS.Signals): void => {
        console.error(`[campfire] received ${signal}, shutting down`);
        void stopOwned().finally(resolve);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });
  } catch (error) {
    await running?.close();
    local.close();
    throw error;
  }
}

/**
 * Connecting a harness with no agent yet enrolls one. A published backup takes no
 * new agent, so only harnesses that already have one are connected.
 */
function connectableHarnesses(
  local: OperatorDatabase,
  human: { id: string; teamId: string },
  harnesses: SupportedHarness[],
): SupportedHarness[] {
  if (!local.publishedBackup) return harnesses;
  const owned = local.runtime.store.listAgents(human.teamId).filter((agent) => agent.humanId === human.id);
  return harnesses.filter((harness) => owned.some((agent) => agent.harness === harness));
}

function printStatus(asJson: boolean): void {
  const profile = loadProfile();
  if (profile === undefined) {
    throw new ValidationError("No Campfire profile yet. Run campfire in a terminal, or pass --human-name.", {
      field: "status",
    });
  }
  if (asJson) {
    printJson({
      workspace: profile.workspaceName,
      workspaceId: profile.workspaceId,
      goal: profile.goalTitle,
      human: profile.humanName,
      agent: profile.agentName,
      harness: profile.harness,
      databasePath: profile.databasePath,
    });
    return;
  }
  process.stdout.write(wordmark());
  console.log(formatStatus(profile));
}

function startHuman(humanName: string): void {
  const config = loadConfig();
  assertLocalWritesAllowed(config.databasePath);
  ensureParentDir(config.databasePath);
  const runtime = createRuntime(config);
  try {
    const started = beginHuman(runtime.store, runtime.service, runtime.config, humanName);
    persistHumanProfile({
      databasePath: started.databasePath,
      humanId: started.humanId,
      humanName: started.humanName,
      humanToken: started.token,
    });
  } finally {
    runtime.close();
  }
}

/** Interactive human rendering: TTY, not JSON, and not an explicit machine path. */
function humanShellRequested(parsed: ParsedArgs): boolean {
  return (
    isInteractiveTty() &&
    commandOutput(parsed) !== "json" &&
    process.env.CAMPFIRE_NONINTERACTIVE !== "1"
  );
}

/** The terminal console opens only when this invocation asks for it. */
function consoleRequested(parsed: ParsedArgs): boolean {
  return humanShellRequested(parsed) && (parsed.flags.classic === true || parsed.flags.opentui === true);
}

function recordedAgentsLabel(profile: {
  agents?: readonly { name: string; harness: string }[];
  agentName?: string;
  harness?: string;
}): string | undefined {
  if (profile.agents !== undefined && profile.agents.length > 0) {
    return profile.agents.map((agent) => `${agent.name} (${agent.harness})`).join(", ");
  }
  if (profile.agentName !== undefined && profile.harness !== undefined) {
    return `${profile.agentName} (${profile.harness})`;
  }
  return undefined;
}

/** Write MCP blocks for harnesses already installed. Tokens stay in the credential file. */
function prepareDetectedHarnesses(parsed: ParsedArgs): DetectedHarness[] {
  const profile = loadAnyProfile();
  const detected = detectInstalledHarnesses();
  if (profile === undefined || profile.mode === "remote" || parsed.flags["no-connect"] === true) {
    return detected.map((harness) => ({ harness, prepared: false }));
  }
  const humanToken = readOperatorHumanToken();
  if (humanToken === undefined) return detected.map((harness) => ({ harness, prepared: false }));
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const local = openOperatorDatabase(config);
  try {
    const runtime = local.runtime;
    const actor = resolveLocalCredential(runtime.service, humanToken);
    const human = runtime.store.getHuman(actor.actorId);
    if (human === undefined) return detected.map((harness) => ({ harness, prepared: false }));
    const known: Record<string, string | undefined> = {};
    const stored = loadCredentials();
    for (const harness of detected) {
      known[harness] = stored?.agents?.[harness] ?? (profile.harness === harness ? stored?.agentToken : undefined);
    }
    const mcpCommand = optionalFlag(parsed.flags, "mcp-command") ?? process.argv[1] ?? "campfire";
    const url = optionalFlag(parsed.flags, "url") ?? profile.url;
    const configOverride = detected.length === 1 ? optionalFlag(parsed.flags, "config") : undefined;
    const result = connectInstalledHarnesses({
      store: runtime.store,
      service: runtime.service,
      human: { id: human.id, teamId: human.teamId },
      harnesses: connectableHarnesses(local, human, detected),
      knownTokens: known,
      url,
      mcpCommand,
      ...(profile.workspaceId === undefined ? {} : { workspaceId: profile.workspaceId }),
      configPathFor: (harness) => configOverride ?? defaultHarnessConfigPath(harness),
      onMintedToken: (harness, token) => rememberAgentCredential(harness, token),
    });
    if (result.agents.length > 0) {
      rememberProfileAgents(
        result.agents.map((agent) => ({ id: agent.agentId, name: agent.name, harness: agent.harness })),
      );
    }
    const prepared = new Set(result.prepared);
    return detected.map((harness) => ({ harness, prepared: prepared.has(harness) }));
  } finally {
    local.close();
  }
}

async function printLocalOverview(parsed: ParsedArgs, welcome: boolean): Promise<void> {
  const profile = loadProfile();
  if (profile === undefined) {
    throw new ValidationError("No Campfire profile yet. Run campfire in a terminal, or pass --human-name.", {
      field: "profile",
    });
  }
  const humanToken = readOperatorHumanToken();
  if (humanToken === undefined) {
    throw new ValidationError("Missing operator credential. Re-run campfire onboard.", { field: "credentials" });
  }
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const local = openOperatorDatabase(config);
  try {
    resolveLocalCredential(local.runtime.service, humanToken);
  } finally {
    local.close();
  }
  const detected = welcome ? prepareDetectedHarnesses(parsed) : [];
  const current = loadProfile() ?? profile;
  const running = await probeCampfireVersion(current.url);
  const agents = recordedAgentsLabel(current);
  console.log(wordmark(false));
  console.log(formatEntryOverview({
    welcome,
    ...(current.workspaceName === undefined ? {} : { workspaceName: current.workspaceName }),
    service: running === undefined ? "stopped" : "running",
    ...(agents === undefined ? {} : { agentsLabel: agents }),
    detected,
  }));
}

async function printRemoteOverview(profile: {
  url: string;
  workspaceName?: string;
  agents?: readonly { name: string; harness: string }[];
  agentName?: string;
  harness?: string;
}): Promise<void> {
  const running = await probeCampfireVersion(profile.url);
  const agents = recordedAgentsLabel(profile);
  console.log(wordmark(false));
  console.log(formatEntryOverview({
    welcome: false,
    ...(profile.workspaceName === undefined ? {} : { workspaceName: profile.workspaceName }),
    service: running === undefined ? "stopped" : "running",
    ...(agents === undefined ? {} : { agentsLabel: agents }),
    detected: [],
  }));
}

/**
 * Local read-only console.
 *
 * Reads go through loopback HTTP. When Campfire is already listening, this
 * command attaches and quitting does not stop that listener. Otherwise this
 * process starts the listener and stops it on quit. The browser stays closed.
 * An empty workspace still opens the console.
 */
async function runLocalHumanShell(parsed: ParsedArgs): Promise<void> {
  const profile = loadAnyProfile();
  if (profile === undefined || profile.mode === "remote") {
    throw new ValidationError("No local Campfire profile yet. Run campfire in a terminal, or pass --human-name.", {
      field: "profile",
    });
  }
  const humanToken = readOperatorHumanToken();
  if (humanToken === undefined) {
    throw new ValidationError("Missing operator credential. Re-run campfire onboard.", { field: "credentials" });
  }
  const config = loadConfig();
  ensureParentDir(config.databasePath);
  const local = openOperatorDatabase(config);
  const runtime = local.runtime;
  let running: Awaited<ReturnType<typeof openLocalListener>> | undefined;
  let stopping: Promise<void> | undefined;
  let outcome = "quit" as OpentuiOutcome;
  const stopOwned = (): Promise<void> => {
    if (stopping !== undefined) return stopping;
    stopping = (async () => {
      setOwnedCampfireService(undefined);
      await running?.close();
      local.close();
    })();
    return stopping;
  };
  try {
    const actor = resolveLocalCredential(runtime.service, humanToken);
    const human = runtime.store.getHuman(actor.actorId);
    if (human === undefined) {
      throw new ValidationError("The stored operator credential is not a human.", { field: "credentials" });
    }
    const connect = parsed.flags["no-connect"] !== true;
    if (connect) {
      const harnesses = detectInstalledHarnesses();
      const known: Record<string, string | undefined> = {};
      const stored = loadCredentials();
      for (const harness of harnesses) {
        known[harness] = stored?.agents?.[harness] ?? (profile.harness === harness ? stored?.agentToken : undefined);
      }
      const mcpCommand = optionalFlag(parsed.flags, "mcp-command") ?? process.argv[1] ?? "campfire";
      const url = optionalFlag(parsed.flags, "url") ?? profile.url;
      const configOverride = harnesses.length === 1 ? optionalFlag(parsed.flags, "config") : undefined;
      const result = connectInstalledHarnesses({
        store: runtime.store,
        service: runtime.service,
        human: { id: human.id, teamId: human.teamId },
        harnesses: connectableHarnesses(local, human, harnesses),
        knownTokens: known,
        url,
        mcpCommand,
        ...(profile.workspaceId === undefined ? {} : { workspaceId: profile.workspaceId }),
        configPathFor: (harness) => configOverride ?? defaultHarnessConfigPath(harness),
        onMintedToken: (harness, token) => rememberAgentCredential(harness, token),
      });
      if (result.agents.length > 0) {
        rememberProfileAgents(
          result.agents.map((agent) => ({ id: agent.agentId, name: agent.name, harness: agent.harness })),
        );
      }
    }
    const httpHost = optionalFlag(parsed.flags, "host") ?? DEFAULT_HTTP_HOST;
    const httpPortRaw = optionalFlag(parsed.flags, "port");
    const portPinned = httpPortRaw !== undefined;
    const httpPort = httpPortRaw === undefined ? DEFAULT_HTTP_PORT : Number(httpPortRaw);
    const viewerPortRaw = optionalFlag(parsed.flags, "viewer-port");
    const viewerPortPinned = viewerPortRaw !== undefined;
    const viewerPort = viewerPortRaw === undefined ? DEFAULT_VIEWER_PORT : Number(viewerPortRaw);
    if (!Number.isInteger(httpPort) || httpPort < 0 || httpPort > 65535) {
      throw new ValidationError("--port must be an integer between 0 and 65535", { field: "port" });
    }
    if (!Number.isInteger(viewerPort) || viewerPort < 0 || viewerPort > 65535) {
      throw new ValidationError("--viewer-port must be an integer between 0 and 65535", { field: "viewer-port" });
    }
    running = await openLocalListener({
      runtime,
      human: { actor },
      httpHost,
      httpPort,
      viewerPort,
      portPinned,
      viewerPortPinned,
      operator: local,
    });
    const session = running;
    const explicit = explicitWorkspaceArgument(parsed);
    let workspaceId =
      explicit !== undefined && explicit.trim().length > 0 ? explicit : profile.workspaceId;
    let awaitingWorkspace = false;
    if (workspaceId === undefined) {
      const listed = runtime.service.listWorkspaces({ actor });
      if (listed.length === 1) workspaceId = listed[0]!.id;
      else if (listed.length === 0) {
        awaitingWorkspace = true;
        workspaceId = "";
      } else {
        throw workspaceSelectionError(listed);
      }
    }
    setOwnedCampfireService({
      profileMode: "local",
      argv: process.argv.slice(2),
      apiUrl: session.apiUrl,
      viewerUrl: session.viewerUrl,
      stop: stopOwned,
    });
    const onSignal = (signal: NodeJS.Signals): void => {
      console.error(`[campfire] received ${signal}, shutting down`);
      // The dashboard turns SIGINT into quit. SIGTERM has no dashboard handler.
      if (signal === "SIGTERM") process.stdin.emit("data", "q");
      void stopOwned();
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      outcome = await runPreferredDashboard(
        {
          baseUrl: session.apiUrl,
          token: humanToken,
          workspaceId,
          awaitingWorkspace,
          actorId: actor.actorId,
          actorType: actor.actorType,
        },
        () => runDashboardSession(dashboardSessionOptions({
          workspaceId,
          actorId: actor.actorId,
          actorType: actor.actorType,
          ...(awaitingWorkspace ? { awaitingWorkspace: true } : {}),
          call: (method, params) => campfireHttpCall({ baseUrl: session.apiUrl, token: humanToken, method, params }),
        })),
        parsed.flags,
      );
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  } catch (error) {
    await stopOwned();
    throw error;
  } finally {
    await stopOwned();
  }
  // The sidecar has exited and the owned listener and runtime are closed.
  if (outcome === "update") await runDashboardUpdate();
}

async function cmdDefault(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const existing = loadAnyProfile();
  if (existing?.mode === "remote") {
    if (consoleRequested(parsed)) {
      await cmdDashboard(parsed, argv);
      return;
    }
    if (humanShellRequested(parsed)) {
      await printRemoteOverview(existing);
      return;
    }
    const result = { mode: "remote", human: existing.humanName, humanId: existing.humanId,
      workspaceId: existing.workspaceId, workspace: existing.workspaceName, agents: existing.agents,
      nextAction: "campfire start", pastSessionsImported: false };
    if (commandOutput(parsed) === "json") printJson(result);
    else console.log([wordmark(false), `  You        ${existing.humanName}`,
      `  Workspace  ${existing.workspaceName ?? existing.workspaceId}`,
      `  Agents     ${existing.agents.map((agent) => `${agent.name} (${agent.harness})`).join(", ")}`,
      "", "  campfire start  open the shared workspace journal and prepare your agents", "  campfire status read current authorized work", ""].join("\n"));
    return;
  }
  if (existing !== undefined) {
    if (consoleRequested(parsed)) {
      await runLocalHumanShell(parsed);
      return;
    }
    if (humanShellRequested(parsed)) {
      await printLocalOverview(parsed, false);
      return;
    }
    printStatus(commandOutput(parsed) === "json");
    return;
  }
  const named = optionalFlag(parsed.flags, "human-name");
  const noninteractive =
    commandOutput(parsed) === "json" || process.env.CAMPFIRE_NONINTERACTIVE === "1" || !isInteractiveTty();
  if (noninteractive && named === undefined) {
    throw new ValidationError(
      "Run campfire in a terminal to confirm your name, or pass --human-name. Agents and workspaces appear when a harness connects.",
      { field: "human-name" },
    );
  }
  if (!noninteractive) {
    const mark = await playHumanFlame(process.stdout);
    if (mark === "") process.stdout.write("\n");
  }
  const humanName = named ?? (await promptHumanName(defaultHumanName()));
  startHuman(humanName);
  if (commandOutput(parsed) === "json") {
    const profile = loadProfile();
    printJson({
      human: profile?.humanName,
      humanId: profile?.humanId,
      databasePath: profile?.databasePath,
      waiting: "agent",
      pastSessionsImported: false,
    });
    return;
  }
  if (noninteractive) {
    process.stdout.write(wordmark());
    console.log(formatStatus(loadProfile()!));
    return;
  }
  if (consoleRequested(parsed)) {
    await runLocalHumanShell(parsed);
    return;
  }
  await printLocalOverview(parsed, true);
}

function printHelp(command?: string, all = false): void {
  if (command === undefined || command === "help") {
    console.log(all ? formatFullUsage() : formatUsage());
    return;
  }
  if (!isKnownCommand(command)) {
    throw new ValidationError(`Unknown command: ${command}`, { command, usage: true });
  }
  if (!commandDiscoverable(command)) {
    throw new ValidationError(`Unknown command: ${command}`, { command, usage: true });
  }
  console.log(formatCommandUsage(command));
}

const ACTION_SUBCOMMANDS = [
  "propose",
  "approve",
  "reject",
  "cancel",
  "reserve",
  "receipt",
  "inspect",
  "list",
  "receipts",
] as const;
type ActionSubcommand = (typeof ACTION_SUBCOMMANDS)[number];
const ACTION_INPUT_MAX_BYTES = 64 * 1024;

function requireIntFlag(flags: Record<string, string | boolean>, name: string): number {
  const raw = requireFlag(flags, name);
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new ValidationError(`--${name} must be an integer`, { field: name, value: raw });
  }
  return parsed;
}

function readStructuredJsonFile(path: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new ValidationError("Cannot read --input file", { field: "input", path });
  }
  if (Buffer.byteLength(text, "utf8") > ACTION_INPUT_MAX_BYTES) {
    throw new ValidationError("--input file exceeds 64 KiB", { field: "input" });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ValidationError("--input must be bounded structured JSON and is never executed", { field: "input" });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError("--input must be a JSON object", { field: "input" });
  }
  const record = { ...(parsed as Record<string, unknown>) };
  delete record.proposedBy;
  delete record.recordedBy;
  delete record.actor;
  delete record.actorId;
  delete record.actorType;
  return record;
}

function formatActionProposal(proposal: ActionProposal): string {
  return [
    labeled("Proposal", proposal.id),
    labeled("Status", proposal.status),
    labeled("Workspace", proposal.workspaceId),
    labeled("Repo", proposal.target.repositoryName, proposal.target.repositoryId),
    labeled("Workflow", proposal.target.workflowId),
    labeled("Run", proposal.target.runId, `attempt ${String(proposal.target.expectedAttempt)}`),
    labeled("Commit", proposal.target.commitSha),
    labeled("Executor", `${proposal.executor.actorType}:${proposal.executor.actorId}`),
    labeled("Expires", proposal.expiresAt),
    labeled("Digest", proposal.intentDigest),
    labeled("Revision", String(proposal.revision)),
    labeled("Task", proposal.taskId),
    labeled("Findings", proposal.findingIds.join(", ") || "(none)"),
    labeled("Artifacts", proposal.artifactIds.join(", ") || "(none)"),
    labeled("Reason", proposal.reason),
    ...(proposal.review === undefined
      ? []
      : [
          labeled(
            "Review",
            proposal.review.decision,
            `${proposal.review.actor.actorType}:${proposal.review.actor.actorId}`,
          ),
        ]),
    ...(proposal.reservation === undefined
      ? []
      : [labeled("Reserved", proposal.reservation.reservationId, `${proposal.reservation.actor.actorType}:${proposal.reservation.actor.actorId}`)]),
  ].join("\n");
}

function formatActionProposalView(view: ActionProposalView): string {
  const lines = [formatActionProposal(view.proposal)];
  if (view.latestReceipt !== undefined) {
    lines.push(
      labeled(
        "Receipt",
        view.latestReceipt.id,
        view.latestReceipt.outcome,
        view.latestReceipt.providerRef.runId,
      ),
    );
  }
  return lines.join("\n");
}

function formatActionProposalPage(page: ActionProposalPage): string {
  return formatObjectPage(page, (proposal) =>
    joinFields(proposal.id, `[${proposal.status}]`, proposal.target.repositoryName, proposal.target.runId, proposal.intentDigest),
  );
}

function formatActionReceiptPage(page: ActionReceiptPage): string {
  const header = [
    labeled("Workspace", page.workspaceId),
    labeled("Proposal", page.proposalId),
    ...page.items.map(
      (receipt: ActionReceipt) =>
        `  ${joinFields(receipt.id, receipt.outcome, receipt.recordedAt, receipt.providerRef.runId)}`,
    ),
  ];
  if (page.truncated) header.push(`Showing ${page.returned} of ${page.total}`);
  return header.join("\n");
}

function formatActionReceipt(receipt: ActionReceipt): string {
  return [
    labeled("Receipt", receipt.id),
    labeled("Proposal", receipt.proposalId),
    labeled("Outcome", receipt.outcome),
    labeled("Run", receipt.providerRef.runId),
    labeled("Recorded", receipt.recordedAt, `${receipt.recordedBy.actorType}:${receipt.recordedBy.actorId}`),
  ].join("\n");
}

const GITHUB_SUBCOMMANDS = ["status", "repo", "connect-repo", "disconnect-repo", "pulls", "checks"] as const;
type GithubSubcommand = (typeof GITHUB_SUBCOMMANDS)[number];

function githubDatabasePath(): string {
  return loadConfig().databasePath;
}

function requireGithubWorkspace(parsed: ParsedArgs): string {
  const workspaceId = requireFlag(parsed.flags, "workspace");
  if (!workspaceExists(githubDatabasePath(), workspaceId)) {
    throw new ValidationError(`Workspace ${workspaceId} was not found.`, { field: "workspace" });
  }
  return workspaceId;
}

function requireBoundRepo(workspaceId: string) {
  const binding = readWorkspaceGithubBinding(githubDatabasePath(), workspaceId);
  if (binding === undefined) {
    throw new ValidationError("This workspace has no GitHub repository bound.", { field: "workspace" });
  }
  return binding;
}

function rethrowGithub(error: unknown): never {
  if (error instanceof GithubReadError) {
    throw new ValidationError(error.message, { field: "github", code: error.code });
  }
  throw error;
}

async function cmdGithub(parsed: ParsedArgs): Promise<void> {
  const mode = commandOutput(parsed);
  const requested = parsed.positionals[0];
  const subcommand = GITHUB_SUBCOMMANDS.find((name) => name === requested) as GithubSubcommand | undefined;
  if (subcommand === undefined) {
    throw new ValidationError(
      `Unknown github subcommand: ${requested === undefined ? "(none)" : requested}. Run campfire github --help.`,
      { field: "github" },
    );
  }
  try {
    if (subcommand === "status") {
      const status = readGithubStatus();
      emitResult(status, mode, (value) =>
        value.connected
          ? `GitHub is connected as ${value.login}.`
          : (value.reason ?? "GitHub is not connected."),
      );
      return;
    }
    const workspaceId = requireGithubWorkspace(parsed);
    if (subcommand === "repo") {
      const binding = readWorkspaceGithubBinding(githubDatabasePath(), workspaceId);
      const result = binding === undefined
        ? { workspaceId, bound: false }
        : { workspaceId, bound: true, repository: binding.repository, repositoryId: binding.repositoryId, defaultBranch: binding.defaultBranch };
      emitResult(result, mode, (value) =>
        value.bound ? `${value.repository} is bound to this workspace.` : "No GitHub repository is bound.",
      );
      return;
    }
    if (subcommand === "connect-repo") {
      assertLocalWritesAllowed(githubDatabasePath());
      const repo = requireFlag(parsed.flags, "repo");
      const verified = readGithubRepo(repo);
      const binding = writeWorkspaceGithubBinding(githubDatabasePath(), workspaceId, verified);
      emitResult(
        { workspaceId, bound: true, repository: binding.repository, repositoryId: binding.repositoryId, defaultBranch: binding.defaultBranch },
        mode,
        (value) => `Bound ${value.repository} to this workspace.`,
      );
      return;
    }
    if (subcommand === "disconnect-repo") {
      assertLocalWritesAllowed(githubDatabasePath());
      deleteWorkspaceGithubBinding(githubDatabasePath(), workspaceId);
      emitResult({ workspaceId, bound: false }, mode, () => "Removed the GitHub repository binding.");
      return;
    }
    const binding = requireBoundRepo(workspaceId);
    if (subcommand === "pulls") {
      const pulls = listGithubPulls(binding.repository);
      emitResult(
        { workspaceId, repository: binding.repository, pulls },
        mode,
        (value) => value.pulls.length === 0
          ? `No open pull requests on ${value.repository}.`
          : value.pulls.map((pull) => `#${pull.number} ${pull.title} · ${pull.checkState}`).join("\n"),
      );
      return;
    }
    const prRaw = optionalFlag(parsed.flags, "pr");
    const ref = prRaw === undefined ? binding.defaultBranch : readPullHead(binding.repository, Number(prRaw));
    if (prRaw !== undefined && (!Number.isInteger(Number(prRaw)) || Number(prRaw) < 1)) {
      throw new ValidationError("--pr must be a positive integer", { field: "pr" });
    }
    const checks = listGithubChecks(binding.repository, ref);
    emitResult(
      { workspaceId, repository: binding.repository, ref, checks },
      mode,
      (value) => value.checks.length === 0
        ? `No checks on ${value.repository} ${value.ref}.`
        : value.checks.map((check) => `${check.name} · ${check.conclusion || check.status}`).join("\n"),
    );
  } catch (error) {
    rethrowGithub(error);
  }
}

async function cmdActions(parsed: ParsedArgs, argv: string[]): Promise<void> {
  const mode = commandOutput(parsed);
  const requested = parsed.positionals[0];
  const subcommand = ACTION_SUBCOMMANDS.find((name) => name === requested);
  if (subcommand === undefined) {
    throw new ValidationError(
      `Unknown actions subcommand: ${requested === undefined ? "(none)" : requested}. Run campfire actions --help.`,
      { field: "actions" },
    );
  }
  const workspaceId = requireFlag(parsed.flags, "workspace");
  await withBackend(argv, async (backend) => {
    switch (subcommand) {
      case "propose": {
        const input = readStructuredJsonFile(requireFlag(parsed.flags, "input"));
        const result = (await backend.call("propose_action", { ...input, workspaceId })) as ActionProposalView;
        emitResult(result, mode, formatActionProposalView);
        return;
      }
      case "approve":
      case "reject":
      case "cancel": {
        const proposalId = parsed.positionals[1];
        if (proposalId === undefined || proposalId.trim().length === 0) {
          throw new ValidationError(`Missing required <id> argument`, { field: "id" });
        }
        const revision = requireIntFlag(parsed.flags, "revision");
        const intentDigest = requireFlag(parsed.flags, "digest");
        const requestKey = requireFlag(parsed.flags, "request-key");
        const reason = optionalFlag(parsed.flags, "reason");
        if ((subcommand === "reject" || subcommand === "cancel") && reason === undefined) {
          throw new ValidationError(`--reason is required for ${subcommand}`, { field: "reason" });
        }
        const method = subcommand === "cancel" ? "cancel_action" : "review_action";
        const params: Record<string, unknown> = {
          workspaceId,
          proposalId,
          revision,
          intentDigest,
          requestKey,
        };
        if (subcommand === "cancel") {
          params.reason = reason;
        } else {
          params.decision = subcommand === "approve" ? "approve" : "reject";
          if (reason !== undefined) params.reason = reason;
        }
        const result = (await backend.call(method, params)) as ActionProposalView;
        emitResult(result, mode, formatActionProposalView);
        return;
      }
      case "reserve": {
        const proposalId = parsed.positionals[1];
        if (proposalId === undefined || proposalId.trim().length === 0) {
          throw new ValidationError(`Missing required <id> argument`, { field: "id" });
        }
        const result = (await backend.call("reserve_action_execution", {
          workspaceId,
          proposalId,
          revision: requireIntFlag(parsed.flags, "revision"),
          intentDigest: requireFlag(parsed.flags, "digest"),
          requestKey: requireFlag(parsed.flags, "request-key"),
        })) as ActionProposalView;
        emitResult(result, mode, formatActionProposalView);
        return;
      }
      case "receipt": {
        const proposalId = parsed.positionals[1];
        if (proposalId === undefined || proposalId.trim().length === 0) {
          throw new ValidationError(`Missing required <id> argument`, { field: "id" });
        }
        const input = readStructuredJsonFile(requireFlag(parsed.flags, "input"));
        const result = (await backend.call("record_action_outcome", {
          ...input,
          workspaceId,
          proposalId,
        })) as ActionReceipt;
        emitResult(result, mode, formatActionReceipt);
        return;
      }
      case "inspect": {
        const proposalId = parsed.positionals[1];
        if (proposalId === undefined || proposalId.trim().length === 0) {
          throw new ValidationError(`Missing required <id> argument`, { field: "id" });
        }
        const result = (await backend.call("get_action_proposal", { workspaceId, proposalId })) as ActionProposalView;
        if (mode === "json") {
          printJson(result);
          return;
        }
        const caps = readCliTermCaps();
        const actor = backend.identity.ctx.actor;
        const actorType = actor.actorType;
        const workspace = (await backend.call("get_workspace_context", { workspaceId })) as WorkspaceContext;
        const owner =
          actorType === "human" &&
          workspace.participants.some(
            (participant) =>
              participant.actor.actorType === "human" &&
              participant.actor.actorId === actor.actorId &&
              participant.role === "owner",
          );
        if (
          canOfferApprovalCard({
            mode,
            actorType,
            owner,
            status: result.proposal.status,
            caps,
          })
        ) {
          const decision = await runApprovalCard(result, caps);
          if (decision.choice === "unchanged") {
            console.log(renderApprovalDecision(decision, result.proposal, caps).join("\n"));
            return;
          }
          const reviewed = (await backend.call("review_action", {
            workspaceId,
            proposalId,
            revision: result.proposal.revision,
            intentDigest: result.proposal.intentDigest,
            requestKey: approvalRequestKey(result.proposal.id, result.proposal.revision),
            decision: decision.choice === "approve_once" ? "approve" : "reject",
            ...(decision.choice === "reject" ? { reason: decision.reason } : {}),
          })) as ActionProposalView;
          console.log(renderApprovalDecision(decision, reviewed.proposal, caps).join("\n"));
          console.log(renderApprovalCard(reviewed, caps, 0, { choices: false }).join("\n"));
          return;
        }
        const note =
          actorType === "agent" && result.proposal.status === "proposed"
            ? "Agents cannot approve. A human owner reviews this proposal."
            : actorType === "human" && !owner && result.proposal.status === "proposed"
              ? "Only a human workspace owner may review this proposal."
              : undefined;
        console.log(renderApprovalCard(result, caps, 0, { choices: false, ...(note === undefined ? {} : { note }) }).join("\n"));
        return;
      }
      case "list": {
        const params: Record<string, unknown> = { workspaceId };
        const limit = optionalPositiveInt(parsed.flags, "limit");
        const cursor = optionalFlag(parsed.flags, "cursor");
        if (limit !== undefined) params.limit = limit;
        if (cursor !== undefined) params.cursor = cursor;
        const page = (await backend.call("list_action_proposals", params)) as ActionProposalPage;
        emitResult(page, mode, formatActionProposalPage);
        return;
      }
      case "receipts": {
        const proposalId = parsed.positionals[1];
        if (proposalId === undefined || proposalId.trim().length === 0) {
          throw new ValidationError(`Missing required <id> argument`, { field: "id" });
        }
        const params: Record<string, unknown> = { workspaceId, proposalId };
        const limit = optionalPositiveInt(parsed.flags, "limit");
        const cursor = optionalFlag(parsed.flags, "cursor");
        if (limit !== undefined) params.limit = limit;
        if (cursor !== undefined) params.cursor = cursor;
        const page = (await backend.call("list_action_receipts", params)) as ActionReceiptPage;
        emitResult(page, mode, formatActionReceiptPage);
        return;
      }
      default: {
        const exhaustive: never = subcommand;
        throw new ValidationError(`Unknown actions subcommand: ${exhaustive}`, { field: "actions" });
      }
    }
  });
}

type CliHandler = (parsed: ParsedArgs, argv: string[]) => Promise<void> | void;

/**
 * Dispatch map keyed by catalog command. Tests assert its keys match the
 * catalog exactly, so a dispatched command cannot silently lose its help or
 * capabilities entry, and a catalogued command cannot lose its handler.
 */
export const CLI_COMMAND_HANDLERS: Record<CliCommand, CliHandler> = {
  setup: (parsed) => cmdSetup(parsed),
  onboard: (parsed) => cmdOnboard(parsed),
  connect: (parsed) => cmdConnect(parsed),
  doctor: (parsed) => cmdDoctor(parsed),
  handoff: (parsed) => cmdHandoff(parsed),
  start: (parsed) => cmdUp(parsed),
  intent: (parsed, argv) => cmdIntent(parsed, argv),
  update: (parsed) => runUpdateCommand(parsed),
  status: (parsed, argv) => cmdStatus(parsed, argv),
  agents: (parsed, argv) => cmdAgents(parsed, argv),
  decisions: (parsed, argv) => cmdDecisions(parsed, argv),
  context: (parsed, argv) => cmdContext(parsed, argv),
  "catch-up": (parsed, argv) => cmdCatchUp(parsed, argv),
  recall: (parsed, argv) => cmdRecall(parsed, argv),
  "memory-health": (parsed, argv) => cmdMemoryHealth(parsed, argv),
  attention: (parsed, argv) => cmdAttention(parsed, argv),
  "needs-you": (parsed, argv) => cmdNeedsYou(parsed, argv),
  "handoff-packet": (parsed, argv) => cmdHandoffPacket(parsed, argv),
  findings: (parsed, argv) => cmdFindings(parsed, argv),
  tasks: (parsed, argv) => cmdTasks(parsed, argv),
  artifacts: (parsed, argv) => cmdArtifacts(parsed, argv),
  actions: (parsed, argv) => cmdActions(parsed, argv),
  github: (parsed) => cmdGithub(parsed),
  changes: (parsed, argv) => cmdChanges(parsed, argv),
  inspect: (parsed, argv) => cmdInspect(parsed, argv),
  capabilities: (parsed) => cmdCapabilities(parsed),
  playbook: (parsed) => cmdPlaybook(parsed),
  bridge: (parsed) => cmdBridge(parsed),
  whoami: (_parsed, argv) => cmdWhoami(argv),
  list: (_parsed, argv) => cmdList(argv),
  show: (parsed, argv) => cmdShow(parsed, argv),
  activity: (parsed, argv) => cmdActivity(parsed, argv),
  preflight: (parsed, argv) => cmdPreflight(parsed, argv),
  "create-workspace": (parsed, argv) => cmdCreateWorkspace(parsed, argv),
  "update-workspace": (parsed, argv) => cmdUpdateWorkspace(parsed, argv),
  "create-goal": (parsed, argv) => cmdCreateGoal(parsed, argv),
  "update-goal": (parsed, argv) => cmdUpdateGoal(parsed, argv),
  "add-finding": (parsed, argv) => cmdAddFinding(parsed, argv),
  "correct-finding": (parsed, argv) => cmdCorrectFinding(parsed, argv),
  "withdraw-finding": (parsed, argv) => cmdWithdrawFinding(parsed, argv),
  "cite-evidence": (parsed, argv) => cmdCiteEvidence(parsed, argv),
  "uncite-evidence": (parsed, argv) => cmdUnciteEvidence(parsed, argv),
  "add-decision": (parsed, argv) => cmdAddDecision(parsed, argv),
  "cite-basis": (parsed, argv) => cmdCiteBasis(parsed, argv),
  "uncite-basis": (parsed, argv) => cmdUnciteBasis(parsed, argv),
  "accept-decision": (parsed, argv) => cmdAcceptDecision(parsed, argv),
  "retire-decision": (parsed, argv) => cmdRetireDecision(parsed, argv),
  "create-task": (parsed, argv) => cmdCreateTask(parsed, argv),
  "update-task": (parsed, argv) => cmdUpdateTask(parsed, argv),
  "add-artifact": (parsed, argv) => cmdAddArtifact(parsed, argv),
  "create-human": (parsed, argv) => cmdCreateHuman(parsed, argv),
  "create-agent": (parsed, argv) => cmdCreateAgent(parsed, argv),
  "issue-token": (parsed, argv) => cmdIssueToken(parsed, argv),
  "revoke-token": (parsed, argv) => cmdRevokeToken(parsed, argv),
  invite: (parsed, argv) => cmdInvite(parsed, argv),
  join: (parsed, argv) => cmdJoin(parsed, argv),
  "invite-teammate": (parsed, argv) => cmdInviteTeammate(parsed, argv),
  publish: (parsed, argv) => cmdPublish(parsed, argv),
  "publish-status": (parsed) => cmdPublishStatus(parsed),
  "publish-recover": (parsed) => cmdPublishRecover(parsed),
  invitations: (parsed, argv) => cmdInvitations(parsed, argv),
  "revoke-invitation": (parsed, argv) => cmdRevokeInvitation(parsed, argv),
  profiles: (parsed) => cmdProfiles(parsed),
  serve: (parsed) => cmdServe(parsed),
  view: (parsed, argv) => cmdView(parsed, argv),
  mcp: (_parsed, argv) => cmdMcp(argv),
  init: () => cmdInit(),
  bootstrap: (parsed) => cmdBootstrap(parsed.flags),
  seed: (parsed) => cmdSeed(parsed.flags),
  telemetry: (parsed) => cmdTelemetry(parsed),
  help: (parsed) => printHelp(parsed.positionals[0], parsed.flags.all === true),
};

export async function runCli(argv: string[]): Promise<void> {
  const parsed = parseArgs(argv);
  applyDbFlag(parsed.flags);

  // SES-001 stays outside CLI_COMMAND_NAMES; that list length is pinned by older sprints.
  if (isSessionHostArgvCommand(parsed.command)) {
    await runSessionHostFromParsed(parsed);
    return;
  }

  if (parsed.flags.help === true) {
    if (parsed.command !== undefined && isKnownCommand(parsed.command)) {
      assertKnownInvocation(commandSpec(parsed.command), parsed);
    } else if (parsed.command === undefined) {
      assertKnownInvocation(undefined, parsed);
    }
    printHelp(parsed.command, parsed.flags.all === true);
    return;
  }

  if (parsed.command === undefined && parsed.flags.version === true) {
    assertKnownInvocation(undefined, parsed);
    console.log(installedCampfireVersion());
    return;
  }

  if (parsed.command !== "update") {
    const jsonOutput = parsed.flags.json === true || parsed.flags.output === "json" || process.env.CAMPFIRE_OUTPUT === "json";
    if (shouldAnnounce({
      stdoutIsTTY: process.stdout.isTTY === true,
      command: parsed.command,
      outputMode: jsonOutput ? "json" : "human",
      noninteractive: process.env.CAMPFIRE_NONINTERACTIVE === "1",
      ci: process.env.CI === "1" || process.env.CI === "true",
    })) {
      await announceStableUpdate({ command: parsed.command });
    }
  }

  // Package-manager installs (brew/nix) never fetch install.sh, so the shell
  // installer never reports for them. Claim install_completed here on the
  // first CLI run instead. Curl installs report from install.sh, and
  // detectInstallMethod returns undefined for them, so this stays silent for
  // that channel and cannot double-report it. `telemetry` is excluded because
  // `status` must stay a pure read that mints no installation id; `help` and
  // unknown commands report nothing because no install ran.
  if (
    parsed.command === undefined ||
    (isKnownCommand(parsed.command) &&
      parsed.command !== "telemetry" &&
      parsed.command !== "help")
  ) {
    maybeReportPackageManagerInstall({ env: process.env });
  }

  if (parsed.command === undefined) {
    assertKnownInvocation(undefined, parsed);
    return cmdDefault(parsed, argv);
  }

  if (!isKnownCommand(parsed.command)) {
    throw new ValidationError(`Unknown command: ${parsed.command}`, { command: parsed.command, usage: true });
  }

  if (!commandDiscoverable(parsed.command)) {
    throw new ValidationError(`Unknown command: ${parsed.command}`, { command: parsed.command, usage: true });
  }

  assertKnownInvocation(commandSpec(parsed.command), parsed);

  // Validate the output request once for every catalogued command, including
  // JSON-only commands whose handlers never consult the mode.
  resolveOutputMode(parsed, commandSpecForArgs(parsed.command, parsed.flags, parsed.positionals));

  return CLI_COMMAND_HANDLERS[parsed.command](parsed, argv);
}

async function run(): Promise<void> {
  process.exitCode = await runCliEntry(process.argv.slice(2));
}

export { formatCliFailure };

/**
 * Run the CLI against an explicit argv and return the process exit code.
 * Exported so tests cover the exact stdout/stderr contract of the binary.
 */
export async function runCliEntry(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  try {
    await runCli(argv);
    return 0;
  } catch (error) {
    if (error instanceof FlameInterrupted) return 130;
    console.error(
      formatCliFailure(error, {
        json: resolveErrorOutput(parsed) === "json",
        command: parsed.command,
      }),
    );
    return error instanceof CampfireError && error.details?.usage === true ? 2 : 1;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    // Compare real paths: the installed entrypoint may be reached through a
    // symlink or a path containing ".." (argv[1] is verbatim), while
    // import.meta.url is normalized. String comparison alone silently no-ops.
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void run();
}
