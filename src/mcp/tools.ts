/**
 * Campfire MCP tools (collapsed tree, audit 2026-12-18 section 2).
 *
 * Every handler is deliberately thin: it maps validated input to an
 * application-service call (or an HTTP /v1/call) and serializes the result.
 * Business logic lives in the service, not here. The actor identity is bound
 * at server construction; no tool accepts an acting actor id.
 *
 * Input schemas are strict flat objects: unknown keys (including secret-like
 * names) fail at the SDK layer before any backend call. Mode tools
 * (`action` field) share one flat schema of optional fields plus per-action
 * validation in the handler that rejects missing required fields and fields
 * belonging to sibling actions before invoking the service.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CampfireError, ValidationError } from "../domain/errors.js";
import { FINDING_EVIDENCE_RELATIONS } from "../domain/types.js";
import { MEMORY_HEALTH_REASONS } from "../domain/memory-health.js";
import { campfireHttpCall, hostedIdentityError, hostedPreflightError } from "../http/client.js";
import { dispatchCampfireMethod } from "../http/dispatch.js";
import { assertLocalWritesAllowed, isPublicationBlockedMethod } from "../publication/state.js";
import { getPlaybook } from "../playbooks/index.js";
import type { ActorContext } from "../service/authorization.js";
import type { CampfireService } from "../service/service.js";
import { reportActivated, reportActive, telemetryInBackground } from "../telemetry/report.js";
import { MCP_TOOLSET_NAMES, type McpToolsetName, type ServerIdentity } from "./context.js";
import { buildSessionInstructions } from "./instructions.js";

export interface CampfireMcpOptions {
  service?: CampfireService;
  remote?: { url: string; token: string };
  identity?: ServerIdentity;
  /** Set when the listener is down. Tools return this error and do not call out. */
  unavailable?: { message: string; details?: Record<string, unknown> };
  /** Register the opt-in read-only get_playbook tool (WOW-001 pilot). Default off. */
  playbookEnabled?: boolean;
  /** Local database selected by this MCP process, used only by the publication write gate. */
  databasePath?: string;
  /** Advertise/register only read tools. Scoping is advertisement only; service authorization still enforces per call. */
  readOnly?: boolean;
  /** Narrow the advertised set to these toolsets ("reads" and/or "writes"). Unknown names throw ValidationError. */
  toolsets?: readonly string[];
}

const ACTOR_TYPES = ["human", "agent"] as const;
const PARTICIPANT_ROLES = ["owner", "member", "agent", "viewer"] as const;
const WORKSPACE_STATUSES = ["active", "completed", "archived"] as const;
const GOAL_STATUSES = ["active", "completed", "abandoned"] as const;
const TASK_STATUSES = ["open", "in_progress", "blocked", "completed"] as const;
const DECISION_STATUSES = ["proposed", "accepted", "superseded"] as const;
const RECORD_KINDS = ["task", "decision", "finding", "artifact", "action_proposal"] as const;
const FINDING_CURRENTNESS = ["current", "superseded", "withdrawn", "all"] as const;
const ARTIFACT_TYPES = [
  "file",
  "pull_request",
  "commit",
  "log",
  "trace",
  "document",
  "deployment",
  "screenshot",
  "report",
  "other",
] as const;

const actorRefSchema = z.strictObject({
  actorId: z.string(),
  actorType: z.enum(ACTOR_TYPES),
});

const findingEvidenceItemSchema = z.strictObject({
  artifactId: z.string(),
  relation: z.enum(FINDING_EVIDENCE_RELATIONS),
  note: z.string().optional(),
});

const actionTargetSchema = z.strictObject({
  repositoryId: z.string(),
  repositoryName: z.string(),
  workflowId: z.string(),
  runId: z.string(),
  commitSha: z.string(),
  expectedAttempt: z.number().int().positive(),
});

const actionProviderRefSchema = z.strictObject({
  repositoryId: z.string(),
  workflowId: z.string(),
  runId: z.string(),
  attempt: z.number().int().positive().optional(),
  conclusion: z.string().optional(),
});

/** Every page limit is bounded to the service's accepted maximum. */
// No .max(100) here: the service owns the typed limit error, and FAC-001 F10
// parity requires that error shape across CLI/MCP/service, not an SDK -32602.
const limitSchema = z.number().int().positive().optional();

/** Confidence is a 0..1 score; every observed caller value lives in that range and the service stores it verbatim. */
// Domain bounds confidence only to finite numbers; do not narrow acceptance here.
const confidenceSchema = z.number().optional();

function ok(result: unknown, structured = false): CallToolResult {
  const text = JSON.stringify(result, null, 2);
  const out: CallToolResult = { content: [{ type: "text", text }] };
  // structuredContent is the parsed text, so the two channels are equal by construction.
  if (structured && typeof result === "object" && result !== null && !Array.isArray(result)) {
    out.structuredContent = JSON.parse(text) as Record<string, unknown>;
  }
  return out;
}

// Annotations on every tool. destructiveHint stays false everywhere on
// purpose: archive/remove/withdraw/retire are recorded append-only
// transitions — history is preserved and nothing is physically deleted —
// so no tool destroys data. Hints grant no authority; authorization is the service's.
const READ_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_TOOL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

/** Reads that also return structuredContent next to the text block (undeclared; no outputSchema is advertised). */
const STRUCTURED_READ_NAMES: ReadonlySet<string> = new Set([
  "get_workspace_context",
  "get_workspace_changes",
  "get_workspace_attention",
  "get_memory_health",
  "get_record",
]);

function fail(code: string, message: string, details?: Record<string, unknown>): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: code, message, details: details ?? null }),
      },
    ],
  };
}

/**
 * Per-action validation for mode tools: reject missing per-action required
 * fields and any field belonging to a sibling action, before the service is
 * invoked. Runs inside the handler funnel, so failures surface as typed
 * ValidationError tool errors and never reach the backend.
 */
function assertActionFields(
  tool: string,
  action: string,
  args: Record<string, unknown>,
  spec: { required: readonly string[]; allowed: readonly string[] },
): void {
  const missing = spec.required.filter((field) => args[field] === undefined);
  if (missing.length > 0) {
    throw new ValidationError(
      `${tool} action=${action} is missing required field(s): ${missing.join(", ")}`,
      { field: missing[0], action, missing },
    );
  }
  const keyed = Object.keys(args).filter((key) => key !== "action" && args[key] !== undefined);
  const notAllowed = keyed.filter((key) => !spec.allowed.includes(key));
  if (notAllowed.length > 0) {
    throw new ValidationError(
      `${tool} action=${action} does not accept field(s) ${notAllowed.join(", ")} (belong to another action or are unknown)`,
      { field: notAllowed[0], action, notAllowed },
    );
  }
}

/**
 * Telemetry boundaries (TEL-001): only a successful workspace bootstrap/join
 * or first authenticated workspace-context operation counts as activation.
 * Labels are internal tool names; `manage_workspace` maps create/join here.
 * Deliberately not per-tool instrumentation — TEL-001 forbids behavioural
 * per-tool events. Fire-and-forget: measurement never delays a result.
 */
const ACTIVATION_METHODS: ReadonlySet<string> = new Set([
  "get_workspace_context",
  "join_workspace",
  "create_workspace",
]);
const ACTIVITY_METHODS: ReadonlySet<string> = new Set(["get_workspace_context"]);

function reportMcpSuccess(method: string): void {
  if (ACTIVATION_METHODS.has(method)) {
    telemetryInBackground(reportActivated("mcp"));
  }
  if (ACTIVITY_METHODS.has(method)) {
    telemetryInBackground(reportActive("mcp"));
  }
}

const READ_TOOL_NAMES = [
  "list_workspaces",
  "whoami",
  "get_workspace_context",
  "get_workspace_changes",
  "recall_workspace",
  "list_records",
  "get_record",
  "get_activity",
  "get_workspace_attention",
  "get_memory_health",
] as const;
const WRITE_TOOL_NAMES = [
  "manage_workspace",
  "register_agent_session",
  "upsert_goal",
  "add_finding",
  "correct_finding",
  "withdraw_finding",
  "manage_finding_evidence",
  "add_decision",
  "accept_decision",
  "retire_decision",
  "manage_decision_basis",
  "upsert_task",
  "add_artifact",
  "record_action",
] as const;

export function createCampfireMcpServer(options: CampfireMcpOptions): McpServer {
  const { identity, remote, unavailable } = options;
  const service = options.service;
  if (unavailable === undefined && remote === undefined && service === undefined) {
    throw new ValidationError("Campfire MCP server requires a service or remote HTTP target");
  }
  if (unavailable === undefined && identity === undefined) {
    throw new ValidationError("Campfire MCP server requires an identity");
  }

  const toolsetInput = options.toolsets ?? [...MCP_TOOLSET_NAMES];
  const invalidToolsets = toolsetInput.filter(
    (name) => !(MCP_TOOLSET_NAMES as readonly string[]).includes(name),
  );
  if (invalidToolsets.length > 0) {
    throw new ValidationError(
      `Invalid MCP toolset(s) "${invalidToolsets.join(",")}": expected a subset of ${MCP_TOOLSET_NAMES.join(",")}`,
      { field: "toolsets", value: invalidToolsets.join(",") },
    );
  }
  const categories = new Set<McpToolsetName>(toolsetInput as McpToolsetName[]);
  const readsOn = categories.has("reads");
  const writesOn = categories.has("writes") && options.readOnly !== true;
  const playbookOn = options.playbookEnabled === true && readsOn;

  const enabledToolNames: string[] = [
    ...(readsOn ? [...READ_TOOL_NAMES] : []),
    ...(writesOn ? [...WRITE_TOOL_NAMES] : []),
    ...(playbookOn ? ["get_playbook"] : []),
  ];

  const server = new McpServer(
    { name: "campfire", version: "1.0.0" },
    {
      instructions: buildSessionInstructions({
        enabledTools: enabledToolNames,
        playbookEnabled: options.playbookEnabled === true,
        readOnly: options.readOnly === true || !writesOn,
      }),
    },
  );
  const ctx: ActorContext | undefined =
    identity === undefined
      ? undefined
      : {
          actor: { ...identity.ctx.actor },
          agentSessionId: identity.ctx.agentSessionId,
        };

  function requireCtx(): ActorContext {
    if (ctx === undefined) {
      throw new ValidationError("Campfire MCP server is missing an identity");
    }
    return ctx;
  }

  async function invoke(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const actorCtx = requireCtx();
    if (remote !== undefined) {
      const merged = { ...params };
      if (actorCtx.agentSessionId !== undefined) {
        merged.agentSessionId = actorCtx.agentSessionId;
      }
      try {
        return await campfireHttpCall({
          baseUrl: remote.url,
          token: remote.token,
          method,
          params: merged,
        });
      } catch (error) {
        if (error instanceof CampfireError && method === "preflight") {
          throw hostedPreflightError(error);
        }
        if (error instanceof CampfireError && method === "whoami") {
          throw hostedIdentityError(error);
        }
        throw error;
      }
    }
    if (service === undefined) {
      throw new ValidationError("Campfire MCP server is missing a service");
    }
    if (options.databasePath !== undefined && isPublicationBlockedMethod(method)) {
      assertLocalWritesAllowed(options.databasePath);
    }
    return dispatchCampfireMethod(service, actorCtx, method, params);
  }

  async function run(method: string, fn: () => unknown | Promise<unknown>): Promise<CallToolResult> {
    if (unavailable !== undefined) {
      return fail("ValidationError", unavailable.message, unavailable.details);
    }
    try {
      const result = await fn();
      reportMcpSuccess(method);
      return ok(result, STRUCTURED_READ_NAMES.has(method));
    } catch (error) {
      if (error instanceof CampfireError) {
        return fail(error.code, error.message, error.details);
      }
      console.error("[campfire-mcp] unexpected tool error:", error);
      return fail("InternalError", error instanceof Error ? error.message : String(error));
    }
  }

  if (readsOn) {
    server.registerTool(
      "list_workspaces",
      {
        description:
          "List workspaces the bound actor participates in. Start here to find a workspaceId; use get_workspace_context next for content.",
        annotations: READ_TOOL_ANNOTATIONS,
        inputSchema: z.strictObject({}),
      },
      () => run("list_workspaces", () => invoke("list_workspaces", {})),
    );

    server.registerTool(
      "whoami",
      {
        description:
          "Report the bound actor identity; with workspaceId, also return preflight readiness for that workspace. Grants nothing.",
        annotations: READ_TOOL_ANNOTATIONS,
        inputSchema: z.strictObject({ workspaceId: z.string().min(1).optional() }),
      },
      (args) =>
        run("whoami", async () => {
          // Readiness runs first so its hosted error remapping is preserved verbatim.
          const readiness =
            args.workspaceId === undefined ? undefined : await invoke("preflight", { workspaceId: args.workspaceId });
          const base =
            remote !== undefined
              ? ((await invoke("whoami", {})) as Record<string, unknown>)
              : {
                  actor: requireCtx().actor,
                  sessionId: requireCtx().agentSessionId,
                  harness: identity?.harness,
                };
          if (readiness === undefined) return base;
          const harness = identity?.harness ?? (typeof base.harness === "string" ? base.harness : undefined);
          return { ...base, preflight: readiness, ...(harness === undefined ? {} : { harness }) };
        }),
    );

    server.registerTool(
      "get_workspace_context",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "Bounded orientation for continuing work: goal, decisions, tasks, findings, artifacts, participants, needsYou/needsAttention, cursors. Catch up via get_workspace_changes.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          since: z.string().optional(),
          participants: z.literal("omit").optional(),
        }),
      },
      (args) => run("get_workspace_context", () => invoke("get_workspace_context", args)),
    );

    server.registerTool(
      "get_workspace_changes",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "Bounded catch-up after an orientationCursor or prior catch-up cursor; pass the returned cursor to continue.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          after: z.string(),
          limit: limitSchema,
        }),
      },
      (args) => run("get_workspace_changes", () => invoke("get_workspace_changes", args)),
    );

    server.registerTool(
      "recall_workspace",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "Text-search one workspace returning current, historical, and artifact sections plus decisionSet. Use list_records for structured pages. Does not write a handoff file.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          query: z.string(),
          limit: limitSchema,
          cursor: z.string().optional(),
        }),
      },
      (args) => run("recall_workspace", () => invoke("recall_workspace", args)),
    );

    server.registerTool(
      "list_records",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "List a bounded page of records by kind (task, decision, finding, artifact, action_proposal) with the kind's filters. Use recall_workspace for text search.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          kind: z.enum(RECORD_KINDS),
          limit: limitSchema,
          cursor: z.string().optional(),
          status: z.enum([...TASK_STATUSES, ...DECISION_STATUSES]).optional(),
          currentness: z.enum(FINDING_CURRENTNESS).optional(),
        }),
      },
      (args) =>
        run("list_records", async () => {
          if (args.currentness !== undefined && args.kind !== "finding") {
            throw new ValidationError("list_records currentness is only valid for kind=finding", {
              field: "currentness",
              kind: args.kind,
            });
          }
          if (args.status !== undefined && args.kind !== "task" && args.kind !== "decision") {
            throw new ValidationError("list_records status is only valid for kind=task or kind=decision", {
              field: "status",
              kind: args.kind,
            });
          }
          if ((args.kind === "task" && args.status !== undefined && !(TASK_STATUSES as readonly string[]).includes(args.status)) ||
              (args.kind === "decision" && args.status !== undefined && !(DECISION_STATUSES as readonly string[]).includes(args.status))) {
            throw new ValidationError(`list_records status "${args.status}" is not valid for kind=${args.kind}`, {
              field: "status",
              kind: args.kind,
              value: args.status,
            });
          }
          switch (args.kind) {
            case "task":
              return invoke("list_tasks", {
                workspaceId: args.workspaceId,
                ...(args.limit === undefined ? {} : { limit: args.limit }),
                ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
                ...(args.status === undefined ? {} : { status: args.status }),
              });
            case "decision":
              return invoke("list_decisions", {
                workspaceId: args.workspaceId,
                ...(args.limit === undefined ? {} : { limit: args.limit }),
                ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
                ...(args.status === undefined ? {} : { status: args.status }),
              });
            case "finding":
              return invoke("list_findings", {
                workspaceId: args.workspaceId,
                ...(args.limit === undefined ? {} : { limit: args.limit }),
                ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
                ...(args.currentness === undefined ? {} : { currentness: args.currentness }),
              });
            case "artifact":
              return invoke("list_artifacts", {
                workspaceId: args.workspaceId,
                ...(args.limit === undefined ? {} : { limit: args.limit }),
                ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
              });
            case "action_proposal":
              return invoke("list_action_proposals", {
                workspaceId: args.workspaceId,
                ...(args.limit === undefined ? {} : { limit: args.limit }),
                ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
              });
          }
        }),
    );

    server.registerTool(
      "get_record",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "Read one record by kind and id, including provenance. For action_proposal, requested vs observed receipt fields stay unflattened.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          kind: z.enum(RECORD_KINDS),
          id: z.string(),
        }),
      },
      (args) =>
        run("get_record", () => {
          switch (args.kind) {
            case "task":
              return invoke("get_task", { workspaceId: args.workspaceId, taskId: args.id });
            case "decision":
              return invoke("get_decision", { workspaceId: args.workspaceId, decisionId: args.id });
            case "finding":
              return invoke("get_finding", { workspaceId: args.workspaceId, findingId: args.id });
            case "artifact":
              return invoke("get_artifact", { workspaceId: args.workspaceId, artifactId: args.id });
            case "action_proposal":
              return invoke("get_action_proposal", { workspaceId: args.workspaceId, proposalId: args.id });
          }
        }),
    );

    server.registerTool(
      "get_activity",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "List append-only workspace contributions; filter objectType/objectId for one record's history or an action proposal's receipts. Page with cursor/before.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          limit: limitSchema,
          before: z.string().optional(),
          cursor: z.string().optional(),
          objectType: z.enum(["task", "decision", "finding", "artifact", "action_proposal"]).optional(),
          objectId: z.string().optional(),
        }),
      },
      (args) =>
        run("get_activity", async () => {
          if ((args.objectType === undefined) !== (args.objectId === undefined)) {
            throw new ValidationError("get_activity objectType and objectId must be passed together", {
              field: args.objectType === undefined ? "objectType" : "objectId",
            });
          }
          if (args.objectType !== undefined && args.objectId !== undefined) {
            if (args.before !== undefined) {
              throw new ValidationError("get_activity before is not valid with an object filter; use cursor", {
                field: "before",
              });
            }
            if (args.objectType === "action_proposal") {
              return invoke("list_action_receipts", {
                workspaceId: args.workspaceId,
                proposalId: args.objectId,
                ...(args.limit === undefined ? {} : { limit: args.limit }),
                ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
              });
            }
            return invoke("get_record_history", {
              workspaceId: args.workspaceId,
              objectType: args.objectType,
              objectId: args.objectId,
              ...(args.limit === undefined ? {} : { limit: args.limit }),
              ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
            });
          }
          if (args.cursor !== undefined) {
            throw new ValidationError("get_activity cursor requires an objectType/objectId filter; unfiltered paging uses before", {
              field: "cursor",
            });
          }
          return invoke("get_activity", {
            workspaceId: args.workspaceId,
            ...(args.limit === undefined ? {} : { limit: args.limit }),
            ...(args.before === undefined ? {} : { before: args.before }),
          });
        }),
    );

    server.registerTool(
      "get_workspace_attention",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "Read-only authorized attention cues for one workspace with coverage; folds memory-health cues. Use get_memory_health for per-cue source facts.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          limit: limitSchema,
          cursor: z.string().optional(),
          since: z.string().optional(),
        }),
      },
      (args) => run("get_workspace_attention", () => invoke("get_workspace_attention", args)),
    );

    server.registerTool(
      "get_memory_health",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "Bounded deterministic memory-health cues (stale or unresolved memory) with source facts and coverage. Use get_workspace_attention for the folded list.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          reason: z.enum(MEMORY_HEALTH_REASONS).optional(),
          limit: limitSchema,
          cursor: z.string().optional(),
        }),
      },
      (args) => run("get_memory_health", () => invoke("get_memory_health", args)),
    );
  }

  if (writesOn) {
    server.registerTool(
      "manage_workspace",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Create, update, join, or invite (action field). Create is retryable only with a stable requestId; workspaceId alone resumes, never creates. Update: completed preserves history (use active to reopen); archived is terminal.",
        inputSchema: z.strictObject({
          action: z.enum(["create", "update", "join", "invite"]),
          teamId: z.string().optional(),
          name: z.string().optional(),
          description: z.string().optional(),
          requestId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/).optional(),
          workspaceId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/).optional(),
          status: z.enum(WORKSPACE_STATUSES).optional(),
          role: z.enum(PARTICIPANT_ROLES).optional(),
          actorId: z.string().optional(),
          actorType: z.enum(ACTOR_TYPES).optional(),
        }),
      },
      (args) => {
        const telemetryMethod =
          args.action === "create" ? "create_workspace" : args.action === "join" ? "join_workspace" : "manage_workspace";
        return run(telemetryMethod, async () => {
          const rec = args as Record<string, unknown>;
          switch (args.action) {
            case "create": {
              assertActionFields("manage_workspace", "create", rec, {
                required: ["teamId", "name"],
                allowed: ["teamId", "name", "description", "requestId", "workspaceId"],
              });
              const result = (await invoke("create_workspace", {
                teamId: args.teamId,
                name: args.name,
                ...(args.description === undefined ? {} : { description: args.description }),
                ...(args.requestId === undefined ? {} : { requestId: args.requestId }),
                ...(args.workspaceId === undefined ? {} : { workspaceId: args.workspaceId }),
              })) as { sessionId?: string };
              if (typeof result.sessionId === "string" && result.sessionId.length > 0) {
                requireCtx().agentSessionId = result.sessionId;
              }
              return result;
            }
            case "update":
              assertActionFields("manage_workspace", "update", rec, {
                required: ["workspaceId", "status"],
                allowed: ["workspaceId", "status"],
              });
              return invoke("update_workspace", { workspaceId: args.workspaceId, status: args.status });
            case "join":
              // role is accepted and ignored, exactly as the former join_workspace tool: the invite supplies the role.
              assertActionFields("manage_workspace", "join", rec, {
                required: ["workspaceId"],
                allowed: ["workspaceId", "role"],
              });
              return invoke("join_workspace", { workspaceId: args.workspaceId });
            case "invite":
              assertActionFields("manage_workspace", "invite", rec, {
                required: ["workspaceId", "actorId", "actorType", "role"],
                allowed: ["workspaceId", "actorId", "actorType", "role"],
              });
              return invoke("invite_workspace", {
                workspaceId: args.workspaceId,
                actorId: args.actorId,
                actorType: args.actorType,
                role: args.role,
              });
          }
        });
      },
    );

    server.registerTool(
      "register_agent_session",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Register an agent session in a workspace for a human principal; binds this connection. A retryable create returns a sessionId instead — reuse it.",
        inputSchema: z.strictObject({
          agentId: z.string(),
          humanId: z.string().optional(),
          workspaceId: z.string(),
          harness: z.string().optional(),
          taskId: z.string().optional(),
        }),
      },
      (args) =>
        run("register_agent_session", async () => {
          const harness = args.harness ?? identity?.harness;
          if (harness === undefined || harness.trim().length === 0) {
            throw new ValidationError(
              "harness is required: pass harness or set --harness / CAMPFIRE_HARNESS",
              { field: "harness" },
            );
          }
          const session = (await invoke("register_agent_session", {
            agentId: args.agentId,
            humanId: args.humanId,
            workspaceId: args.workspaceId,
            harness,
            ...(args.taskId === undefined ? {} : { taskId: args.taskId }),
          })) as { id: string };
          requireCtx().agentSessionId = session.id;
          return session;
        }),
    );

    server.registerTool(
      "upsert_goal",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Create (fails if an active goal exists) or update a workspace goal by action. Update only when shared intent changed, not to narrate progress.",
        inputSchema: z.strictObject({
          action: z.enum(["create", "update"]),
          workspaceId: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          goalId: z.string().optional(),
          status: z.enum(GOAL_STATUSES).optional(),
        }),
      },
      (args) =>
        run("upsert_goal", async () => {
          const rec = args as Record<string, unknown>;
          if (args.action === "create") {
            assertActionFields("upsert_goal", "create", rec, {
              required: ["workspaceId", "title"],
              allowed: ["workspaceId", "title", "description"],
            });
            return invoke("create_goal", {
              workspaceId: args.workspaceId,
              title: args.title,
              ...(args.description === undefined ? {} : { description: args.description }),
            });
          }
          assertActionFields("upsert_goal", "update", rec, {
            required: ["goalId"],
            allowed: ["goalId", "title", "description", "status"],
          });
          return invoke("update_goal", {
            goalId: args.goalId,
            ...(args.title === undefined ? {} : { title: args.title }),
            ...(args.description === undefined ? {} : { description: args.description }),
            ...(args.status === undefined ? {} : { status: args.status }),
          });
        }),
    );

    server.registerTool(
      "add_finding",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Record a durable fact or conclusion with optional confidence/evidence. Do not paste private transcripts or scratch reasoning.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          summary: z.string(),
          detail: z.string().optional(),
          confidence: confidenceSchema,
          sourceArtifactId: z.string().optional(),
        }),
      },
      (args) => run("add_finding", () => invoke("add_finding", args)),
    );

    server.registerTool(
      "correct_finding",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Record a correction successor for a finding; never edits the old assertion. Use withdraw_finding to withdraw instead.",
        inputSchema: z.strictObject({
          findingId: z.string(),
          summary: z.string(),
          reason: z.string(),
          detail: z.string().optional(),
          confidence: confidenceSchema,
          sourceArtifactId: z.string().optional(),
          evidence: z.array(findingEvidenceItemSchema).optional(),
        }),
      },
      (args) => run("correct_finding", () => invoke("correct_finding", args)),
    );

    server.registerTool(
      "withdraw_finding",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Withdraw a finding by explicit transition; the old assertion stays in history. Use correct_finding to supersede it instead.",
        inputSchema: z.strictObject({ findingId: z.string(), reason: z.string() }),
      },
      (args) => run("withdraw_finding", () => invoke("withdraw_finding", args)),
    );

    server.registerTool(
      "manage_finding_evidence",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Cite (supports/contradicts) or remove artifact evidence on a finding by action. Records a transition; never edits the old assertion.",
        inputSchema: z.strictObject({
          action: z.enum(["cite", "remove"]),
          findingId: z.string().optional(),
          artifactId: z.string().optional(),
          relation: z.enum(FINDING_EVIDENCE_RELATIONS).optional(),
          note: z.string().optional(),
          evidenceId: z.string().optional(),
        }),
      },
      (args) =>
        run("manage_finding_evidence", async () => {
          const rec = args as Record<string, unknown>;
          if (args.action === "cite") {
            assertActionFields("manage_finding_evidence", "cite", rec, {
              required: ["findingId", "artifactId", "relation"],
              allowed: ["findingId", "artifactId", "relation", "note"],
            });
            return invoke("cite_finding_evidence", {
              findingId: args.findingId,
              artifactId: args.artifactId,
              relation: args.relation,
              ...(args.note === undefined ? {} : { note: args.note }),
            });
          }
          assertActionFields("manage_finding_evidence", "remove", rec, {
            required: ["evidenceId"],
            allowed: ["evidenceId"],
          });
          return invoke("remove_finding_evidence", { evidenceId: args.evidenceId });
        }),
    );

    server.registerTool(
      "add_decision",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Propose a decision; creating only proposes and does not approve it. Explicit acceptance uses accept_decision, never an automatic follow-up.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          summary: z.string(),
          rationale: z.string().optional(),
          status: z.enum(DECISION_STATUSES).optional(),
          replacesDecisionId: z.string().optional(),
        }),
      },
      (args) => run("add_decision", () => invoke("add_decision", args)),
    );

    server.registerTool(
      "accept_decision",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Accept a proposed decision only as explicit approval (optional reason). Never call automatically after add_decision; approval must be deliberate.",
        inputSchema: z.strictObject({ decisionId: z.string(), reason: z.string().optional() }),
      },
      (args) => run("accept_decision", () => invoke("accept_decision", args)),
    );

    server.registerTool(
      "retire_decision",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Retire a decision by explicit transition with a reason; history is preserved and the old assertion is not edited.",
        inputSchema: z.strictObject({ decisionId: z.string(), reason: z.string() }),
      },
      (args) => run("retire_decision", () => invoke("retire_decision", args)),
    );

    server.registerTool(
      "manage_decision_basis",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Cite a finding as decision basis or remove one citation by action. Records a transition; never edits the old assertion.",
        inputSchema: z.strictObject({
          action: z.enum(["cite", "remove"]),
          decisionId: z.string().optional(),
          findingId: z.string().optional(),
          note: z.string().optional(),
          citationId: z.string().optional(),
        }),
      },
      (args) =>
        run("manage_decision_basis", async () => {
          const rec = args as Record<string, unknown>;
          if (args.action === "cite") {
            assertActionFields("manage_decision_basis", "cite", rec, {
              required: ["decisionId", "findingId"],
              allowed: ["decisionId", "findingId", "note"],
            });
            return invoke("cite_decision_basis", {
              decisionId: args.decisionId,
              findingId: args.findingId,
              ...(args.note === undefined ? {} : { note: args.note }),
            });
          }
          assertActionFields("manage_decision_basis", "remove", rec, {
            required: ["citationId"],
            allowed: ["citationId"],
          });
          return invoke("remove_decision_basis", { citationId: args.citationId });
        }),
    );

    server.registerTool(
      "upsert_task",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Create or update shared work by action; update to its truthful current status only: in_progress when started, blocked when waiting, completed only when met. Assignee null clears.",
        inputSchema: z.strictObject({
          action: z.enum(["create", "update"]),
          workspaceId: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          assignee: actorRefSchema.nullable().optional(),
          taskId: z.string().optional(),
          status: z.enum(TASK_STATUSES).optional(),
        }),
      },
      (args) =>
        run("upsert_task", async () => {
          const rec = args as Record<string, unknown>;
          if (args.action === "create") {
            assertActionFields("upsert_task", "create", rec, {
              required: ["workspaceId", "title"],
              allowed: ["workspaceId", "title", "description", "assignee"],
            });
            if (args.assignee === null) {
              throw new ValidationError("upsert_task action=create assignee must be an actor ref or omitted, not null", {
                field: "assignee",
                action: "create",
              });
            }
            return invoke("create_task", {
              workspaceId: args.workspaceId,
              title: args.title,
              ...(args.description === undefined ? {} : { description: args.description }),
              ...(args.assignee === undefined ? {} : { assignee: args.assignee }),
            });
          }
          assertActionFields("upsert_task", "update", rec, {
            required: ["taskId"],
            allowed: ["taskId", "status", "title", "description", "assignee"],
          });
          return invoke("update_task", {
            taskId: args.taskId,
            ...(args.status === undefined ? {} : { status: args.status }),
            ...(args.title === undefined ? {} : { title: args.title }),
            ...(args.description === undefined ? {} : { description: args.description }),
            ...(args.assignee === undefined ? {} : { assignee: args.assignee }),
          });
        }),
    );

    server.registerTool(
      "add_artifact",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Attach a stable reference (type, title, uriOrPath) to a useful output or source. Store the reference, never copied secrets or session content.",
        inputSchema: z.strictObject({
          workspaceId: z.string(),
          type: z.enum(ARTIFACT_TYPES),
          title: z.string(),
          uriOrPath: z.string(),
          metadata: z.record(z.string(), z.unknown()).optional(),
        }),
      },
      (args) => run("add_artifact", () => invoke("add_artifact", args)),
    );

    server.registerTool(
      "record_action",
      {
        annotations: WRITE_TOOL_ANNOTATIONS,
        description:
          "Propose, reserve, or record the outcome of one verification retry by action. Proposing records intent only; it cites evidence and a designated executor.",
        inputSchema: z.strictObject({
          action: z.enum(["propose", "reserve", "outcome"]),
          workspaceId: z.string().optional(),
          target: actionTargetSchema.optional(),
          executor: actorRefSchema.optional(),
          reason: z.string().optional(),
          taskId: z.string().optional(),
          requestKey: z.string().min(1).optional(),
          findingIds: z.array(z.string()).optional(),
          artifactIds: z.array(z.string()).optional(),
          expiresAt: z.string().optional(),
          sourceAuthorityRevision: z.string().optional(),
          proposalId: z.string().optional(),
          revision: z.number().int().optional(),
          intentDigest: z.string().optional(),
          outcome: z
            .enum(["accepted", "definite_failure", "unknown", "reconciled_accepted", "reconciled_failure"])
            .optional(),
          providerRef: actionProviderRefSchema.optional(),
          resolvesReceiptId: z.string().optional(),
        }),
      },
      (args) =>
        run("record_action", async () => {
          const rec = args as Record<string, unknown>;
          switch (args.action) {
            case "propose": {
              assertActionFields("record_action", "propose", rec, {
                required: ["workspaceId", "target", "executor", "reason", "taskId", "requestKey"],
                allowed: [
                  "workspaceId",
                  "target",
                  "executor",
                  "reason",
                  "taskId",
                  "requestKey",
                  "findingIds",
                  "artifactIds",
                  "expiresAt",
                  "sourceAuthorityRevision",
                ],
              });
              return invoke("propose_action", {
                workspaceId: args.workspaceId,
                target: args.target,
                executor: args.executor,
                reason: args.reason,
                taskId: args.taskId,
                requestKey: args.requestKey,
                ...(args.findingIds === undefined ? {} : { findingIds: args.findingIds }),
                ...(args.artifactIds === undefined ? {} : { artifactIds: args.artifactIds }),
                ...(args.expiresAt === undefined ? {} : { expiresAt: args.expiresAt }),
                ...(args.sourceAuthorityRevision === undefined
                  ? {}
                  : { sourceAuthorityRevision: args.sourceAuthorityRevision }),
              });
            }
            case "reserve":
              assertActionFields("record_action", "reserve", rec, {
                required: ["workspaceId", "proposalId", "revision", "intentDigest", "requestKey"],
                allowed: ["workspaceId", "proposalId", "revision", "intentDigest", "requestKey"],
              });
              return invoke("reserve_action_execution", {
                workspaceId: args.workspaceId,
                proposalId: args.proposalId,
                revision: args.revision,
                intentDigest: args.intentDigest,
                requestKey: args.requestKey,
              });
            case "outcome":
              assertActionFields("record_action", "outcome", rec, {
                required: ["workspaceId", "proposalId", "revision", "intentDigest", "outcome", "providerRef", "requestKey"],
                allowed: [
                  "workspaceId",
                  "proposalId",
                  "revision",
                  "intentDigest",
                  "outcome",
                  "providerRef",
                  "requestKey",
                  "resolvesReceiptId",
                ],
              });
              return invoke("record_action_outcome", {
                workspaceId: args.workspaceId,
                proposalId: args.proposalId,
                revision: args.revision,
                intentDigest: args.intentDigest,
                outcome: args.outcome,
                providerRef: args.providerRef,
                requestKey: args.requestKey,
                ...(args.resolvesReceiptId === undefined ? {} : { resolvesReceiptId: args.resolvesReceiptId }),
              });
          }
        }),
    );
  }

  if (playbookOn) {
    server.registerTool(
      "get_playbook",
      {
        annotations: READ_TOOL_ANNOTATIONS,
        description:
          "Return one static playbook definition by name: read-only guidance, no workspace data or authorization.",
        inputSchema: z.strictObject({ name: z.string() }),
      },
      (args) => run("get_playbook", () => getPlaybook(args.name)),
    );
  }

  return server;
}

