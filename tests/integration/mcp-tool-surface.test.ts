/**
 * Dynamic MCP tool-surface coverage (SDLC audit slice 2, characterization).
 *
 * Pulls tools/list from the real server over in-memory transport and calls
 * EVERY advertised tool end-to-end against the seeded fixture, in dependency
 * order. The coverage table below is keyed by tool name: the test fails if an
 * advertised tool has no coverage row, and fails if a row names a tool that
 * is not advertised (advertised => called, called => advertised).
 *
 * Characterization assertions record PRE-REFACTOR values from the
 * 2026-12-18 MCP audit (docs/audit_dec_18_2026.md section 2): they pin what
 * the surface is today, not what it should become. The future tool-collapse
 * refactor slice owns updating the count/frame assertions (target <=25 tools,
 * <=24,576-byte frame) and replacing the unknown-argument stripping
 * characterization with strict-rejection assertions.
 *
 * One arrangement note: action-proposal approval (`review_action`) has no
 * MCP tool (service/HTTP only), so the walk approves directly on the same
 * service instance between propose_action and reserve_action_execution.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { FIXTURE, seedFixture } from "../../src/bootstrap/seed.js";
import { createCounterIdSource } from "../../src/domain/ids.js";
import type { ServerIdentity } from "../../src/mcp/context.js";
import { createCampfireMcpServer } from "../../src/mcp/tools.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import type { CampfireService } from "../../src/service/service.js";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import type { CampfireStore } from "../../src/store/store.js";

const NOW = "2026-01-01T00:00:00.000Z";
const AGENT: ServerIdentity = {
  ctx: { actor: { actorId: FIXTURE.agents.codexSergio, actorType: "agent" } },
  harness: "codex",
};
const HUMAN_ALICE: ServerIdentity = {
  ctx: { actor: { actorId: FIXTURE.humans.alice, actorType: "human" } },
};

/**
 * Coverage table: tool name -> how the walk exercises it successfully.
 * Must stay in lockstep with the advertised default-mode tool list; the
 * equality assertions in this file enforce both directions. `get_playbook`
 * is intentionally absent: it is not advertised unless playbookEnabled is
 * set, and this suite runs the default server (playbook mode is measured by
 * scripts/mcp-surface-audit.mts).
 */
const COVERAGE: Record<string, string> = {
  preflight: "ready after register_agent_session on the seeded billing workspace",
  whoami: "bound agent identity, no arguments",
  list_workspaces: "seeded memberships (plus the bogus-key characterization call)",
  create_workspace: "retryable create with requestId (service mints the id; an explicit workspaceId is a resume id and fails when absent); binds a session for the new workspace",
  update_workspace: "lifecycle flip completed -> active on the fresh workspace",
  get_workspace: "full projection of the seeded billing workspace",
  get_workspace_context: "billing orientation, then the fresh workspace orientation",
  list_workspace_participants: "seeded billing participants",
  get_record_history: "contributions for the created task",
  get_workspace_changes: "after the real orientationCursor from get_workspace_context (both workspaces)",
  recall_workspace: "text search over the seeded billing workspace",
  get_memory_health: "seeded billing workspace (empty is a successful page)",
  get_workspace_attention: "seeded billing workspace (empty is a successful page)",
  list_decisions: "page after add_decision writes",
  list_findings: "page after add_finding writes",
  list_tasks: "page after create_task",
  list_artifacts: "page after add_artifact",
  get_decision: "the accepted decision",
  get_finding: "the corrected finding (successor)",
  get_task: "the created-and-updated task",
  get_artifact: "the created artifact",
  get_activity: "append-only contribution history of the billing workspace",
  join_workspace: "hum_alice joins the fresh workspace via a second client, after invite_workspace",
  invite_workspace: "owner invites hum_alice (member) to the fresh workspace",
  register_agent_session: "binds the acting agent to billing, then to the fresh workspace",
  create_goal: "first goal on the fresh workspace (billing already has one)",
  update_goal: "retitle the fresh goal",
  add_finding: "primary finding citing the artifact, plus a second finding to withdraw",
  correct_finding: "correction successor of the primary finding",
  withdraw_finding: "explicit withdrawal of the second finding",
  cite_finding_evidence: "supports citation kept, after one cite/remove round-trip",
  remove_finding_evidence: "removes the first citation",
  add_decision: "decision to accept, plus a second decision to retire",
  cite_decision_basis: "basis citation kept, after one cite/remove round-trip",
  remove_decision_basis: "removes the first basis citation",
  accept_decision: "explicit acceptance of the first decision",
  retire_decision: "retires the still-proposed second decision",
  create_task: "task later proposed as the action-proposal task",
  update_task: "moves the task to in_progress with a new title",
  add_artifact: "log artifact cited as finding evidence",
  propose_action: "executor is the acting agent itself; approval arranged via service.review_action (no MCP tool exists)",
  reserve_action_execution: "reserves the slot with the approved revision + intentDigest",
  record_action_outcome: "accepted receipt matching the proposal target",
  get_action_proposal: "reads the proposal after reservation and receipt",
  list_action_proposals: "page containing the proposal",
  list_action_receipts: "review/reservation/submission receipts for the proposal",
  discover_capabilities: "catalog search for 'task' (no workspace read)",
  get_read_recipe: "the continue-blocked-work recipe by id",
};

const TARGET = {
  repositoryId: "123",
  repositoryName: "acme/api",
  workflowId: "456",
  runId: "789",
  commitSha: "a".repeat(40),
  expectedAttempt: 1,
};
const PROVIDER_REF = { repositoryId: "123", workflowId: "456", runId: "789", attempt: 1 };

let store: CampfireStore;
let service: CampfireService;
let server: McpServer;
let client: Client;
const frames: unknown[] = [];
const extraServers: McpServer[] = [];
const extraClients: Client[] = [];
const called = new Set<string>();

async function connect(identity: ServerIdentity): Promise<Client> {
  const srv = createCampfireMcpServer({ service, identity });
  const cli = new Client({ name: "mcp-tool-surface", version: "0.0.0" });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([cli.connect(c), srv.connect(s)]);
  extraServers.push(srv);
  extraClients.push(cli);
  return cli;
}

interface ToolOutcome {
  isError: boolean;
  json: any;
}

/** Calls a tool, records coverage, and asserts success. Returns parsed JSON. */
async function callOk(name: string, args: Record<string, unknown> = {}, via: Client = client): Promise<ToolOutcome["json"]> {
  called.add(name);
  const result = (await via.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const text = result.content?.find((part) => part.type === "text" && typeof part.text === "string")?.text;
  const json = text === undefined ? undefined : JSON.parse(text);
  expect(result.isError === true, `${name} should succeed, got: ${text}`).toBe(false);
  return json;
}

function createClock(startMs = Date.parse(NOW)): () => string {
  let current = startMs;
  return (): string => {
    current += 1000;
    return new Date(current).toISOString();
  };
}

beforeEach(async () => {
  store = openInMemoryStore();
  const clock = createClock();
  service = createCampfireService({ store, idSource: createCounterIdSource(), clock });
  seedFixture(store, { clock });
  called.clear();
  frames.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  server = createCampfireMcpServer({ service, identity: AGENT });
  client = new Client({ name: "mcp-tool-surface", version: "0.0.0" });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(c), server.connect(s)]);
  extraServers.push(server);
  extraClients.push(client);
  // Capture raw incoming JSON-RPC messages, as cmp-001-handshake-size.test.ts does.
  const prior = c.onmessage;
  c.onmessage = (m, extra) => {
    frames.push(m);
    prior?.(m, extra);
  };
  frames.length = 0;
});

afterEach(async () => {
  await Promise.all(extraClients.splice(0).map((cli) => cli.close()));
  await Promise.all(extraServers.splice(0).map((srv) => srv.close()));
  service.close();
  vi.restoreAllMocks();
});

describe("MCP tool surface (dynamic coverage, characterization)", () => {
  it("advertises exactly the covered set: 48 tools, 51,925-byte frame (audit §2 recorded values)", async () => {
    const list = await client.listTools();
    const advertised = list.tools.map((t) => t.name);
    const covered = Object.keys(COVERAGE);
    const missingCoverage = advertised.filter((name) => !(name in COVERAGE));
    const notAdvertised = covered.filter((name) => !advertised.includes(name));
    expect(missingCoverage, `advertised tools without a coverage row: ${missingCoverage.join(", ")}`).toEqual([]);
    expect(notAdvertised, `coverage rows naming unadvertised tools: ${notAdvertised.join(", ")}`).toEqual([]);
    expect(new Set(advertised).size).toBe(advertised.length);

    // Characterization (pre-refactor, audit §2): pin today's surface. The
    // future collapse slice replaces these with <=25 tools / <=24,576 bytes.
    expect(advertised.length).toBe(48);
    const raw = frames.find(
      (m) => m !== null && typeof m === "object" && "result" in m && Array.isArray((m as { result?: { tools?: unknown } }).result?.tools),
    ) as Record<string, unknown> | undefined;
    expect(raw).toBeDefined();
    const frameBytes = Buffer.byteLength(`${JSON.stringify(raw)}\n`, "utf8");
    expect(frameBytes).toBe(51_925);
    expect(frameBytes).toBeLessThanOrEqual(51_939);
  });

  it("calls every advertised tool end-to-end in dependency order", async () => {
    const WS = FIXTURE.workspaces.billing;

    // Identity and session binding first: agent writes require a session.
    const who = await callOk("whoami");
    expect(who.actor.actorId).toBe(FIXTURE.agents.codexSergio);
    await callOk("list_workspaces");
    const session = await callOk("register_agent_session", {
      agentId: FIXTURE.agents.codexSergio,
      humanId: FIXTURE.humans.sergio,
      workspaceId: WS,
    });
    expect(session.id).toBeTypeOf("string");
    const preflight = await callOk("preflight", { workspaceId: WS });
    expect(preflight.ready).toBe(true);

    // Seeded-workspace reads.
    await callOk("get_workspace", { workspaceId: WS });
    const context = await callOk("get_workspace_context", { workspaceId: WS });
    expect(context.orientationCursor).toBeTypeOf("string");
    await callOk("get_workspace_changes", { workspaceId: WS, after: context.orientationCursor });
    await callOk("list_workspace_participants", { workspaceId: WS });
    await callOk("get_activity", { workspaceId: WS });
    await callOk("get_memory_health", { workspaceId: WS });
    await callOk("get_workspace_attention", { workspaceId: WS });
    await callOk("list_decisions", { workspaceId: WS });
    await callOk("list_findings", { workspaceId: WS });
    await callOk("list_tasks", { workspaceId: WS });
    await callOk("list_artifacts", { workspaceId: WS });
    await callOk("recall_workspace", { workspaceId: WS, query: "billing" });
    await callOk("discover_capabilities", { query: "task" });
    const recipe = await callOk("get_read_recipe", { id: "continue-blocked-work" });
    expect(recipe.id).toBe("continue-blocked-work");

    // Findings cluster: artifact -> finding -> cite/remove -> correct/withdraw.
    const artifact = await callOk("add_artifact", {
      workspaceId: WS,
      type: "log",
      title: "surface audit log",
      uriOrPath: "artifacts/surface-audit.log",
    });
    const finding = await callOk("add_finding", {
      workspaceId: WS,
      summary: "Surface audit: the deploy pipeline never exports the image tag.",
      confidence: 0.9,
      sourceArtifactId: artifact.id,
    });
    const ev1 = await callOk("cite_finding_evidence", {
      findingId: finding.id,
      artifactId: artifact.id,
      relation: "supports",
    });
    await callOk("remove_finding_evidence", { evidenceId: ev1.id });
    await callOk("cite_finding_evidence", {
      findingId: finding.id,
      artifactId: artifact.id,
      relation: "supports",
      note: "kept citation for get_finding",
    });
    const corrected = await callOk("correct_finding", {
      findingId: finding.id,
      summary: "Surface audit correction: the pipeline exports the tag only on release branches.",
      reason: "surface audit correction",
    });
    const throwaway = await callOk("add_finding", { workspaceId: WS, summary: "Surface audit: withdraw me." });
    await callOk("withdraw_finding", { findingId: throwaway.id, reason: "surface audit withdrawal" });
    await callOk("get_finding", { workspaceId: WS, findingId: corrected.id });
    await callOk("get_artifact", { workspaceId: WS, artifactId: artifact.id });

    // Decisions cluster: add -> cite/remove basis -> accept; second -> retire.
    const decision = await callOk("add_decision", {
      workspaceId: WS,
      summary: "Surface audit: pin the image tag in the pipeline.",
      rationale: "Removes the implicit ambient-CI dependency.",
    });
    const cit1 = await callOk("cite_decision_basis", { decisionId: decision.id, findingId: corrected.id });
    await callOk("remove_decision_basis", { citationId: cit1.id });
    await callOk("cite_decision_basis", {
      decisionId: decision.id,
      findingId: corrected.id,
      note: "kept basis for the accepted decision",
    });
    const accepted = await callOk("accept_decision", { decisionId: decision.id, reason: "surface audit acceptance" });
    expect(accepted.status).toBe("accepted");
    await callOk("get_decision", { workspaceId: WS, decisionId: decision.id });
    const retired = await callOk("add_decision", { workspaceId: WS, summary: "Surface audit: retire me." });
    await callOk("retire_decision", { decisionId: retired.id, reason: "surface audit retirement" });

    // Task cluster.
    const task = await callOk("create_task", {
      workspaceId: WS,
      title: "Surface audit task",
      assignee: { actorId: FIXTURE.agents.opencodeAlice, actorType: "agent" },
    });
    const updatedTask = await callOk("update_task", {
      taskId: task.id,
      status: "in_progress",
      title: "Surface audit task (started)",
    });
    expect(updatedTask.status).toBe("in_progress");
    await callOk("get_task", { workspaceId: WS, taskId: task.id });
    await callOk("get_record_history", { workspaceId: WS, objectType: "task", objectId: task.id });

    // Action cluster. Approval has no MCP tool (review_action is
    // service/HTTP only), so approve directly on the same service instance;
    // everything else goes through MCP as the designated executor (self).
    const proposed = await callOk("propose_action", {
      workspaceId: WS,
      target: TARGET,
      executor: { actorId: FIXTURE.agents.codexSergio, actorType: "agent" },
      reason: "Retry the failed verification run (surface audit).",
      taskId: task.id,
      findingIds: [corrected.id],
      artifactIds: [artifact.id],
      requestKey: "surface-audit-propose",
    });
    expect(proposed.proposal.status).toBe("proposed");
    const approvedView = service.review_action(
      { actor: { actorId: FIXTURE.humans.sergio, actorType: "human" } },
      {
        workspaceId: WS,
        proposalId: proposed.proposal.id,
        revision: proposed.proposal.revision,
        intentDigest: proposed.proposal.intentDigest,
        decision: "approve",
        requestKey: "surface-audit-approve",
      },
    );
    expect(approvedView.proposal.status).toBe("approved");
    const reserved = await callOk("reserve_action_execution", {
      workspaceId: WS,
      proposalId: proposed.proposal.id,
      revision: approvedView.proposal.revision,
      intentDigest: proposed.proposal.intentDigest,
      requestKey: "surface-audit-reserve",
    });
    expect(reserved.proposal.status).toBe("dispatch_reserved");
    const receipt = await callOk("record_action_outcome", {
      workspaceId: WS,
      proposalId: proposed.proposal.id,
      revision: reserved.proposal.revision,
      intentDigest: reserved.proposal.intentDigest,
      outcome: "accepted",
      providerRef: PROVIDER_REF,
      requestKey: "surface-audit-outcome",
    });
    expect(receipt.outcome).toBe("accepted");
    await callOk("get_action_proposal", { workspaceId: WS, proposalId: proposed.proposal.id });
    await callOk("list_action_proposals", { workspaceId: WS });
    await callOk("list_action_receipts", { workspaceId: WS, proposalId: proposed.proposal.id });

    // Fresh-workspace lifecycle. The retryable create auto-registers an
    // agent session for the new workspace and the MCP server binds to it,
    // so all billing-workspace calls above must precede this point.
    // NOTE: passing workspaceId here would be a resume of an existing
    // workspace (WorkspaceNotFound when absent), so a fresh create passes
    // only requestId and the service mints the workspace id.
    const created = await callOk("create_workspace", {
      teamId: FIXTURE.teamId,
      name: "surface-audit-ws",
      requestId: "surface-audit-create-1",
    });
    const NEW = created.id as string;
    expect(NEW).toBeTypeOf("string");
    await callOk("register_agent_session", {
      agentId: FIXTURE.agents.codexSergio,
      humanId: FIXTURE.humans.sergio,
      workspaceId: NEW,
    });
    const goal = await callOk("create_goal", { workspaceId: NEW, title: "Surface audit goal" });
    const updatedGoal = await callOk("update_goal", { goalId: goal.id, title: "Surface audit goal (updated)" });
    expect(updatedGoal.title).toBe("Surface audit goal (updated)");
    await callOk("update_workspace", { workspaceId: NEW, status: "completed" });
    await callOk("update_workspace", { workspaceId: NEW, status: "active" });
    await callOk("invite_workspace", {
      workspaceId: NEW,
      actorId: FIXTURE.humans.alice,
      actorType: "human",
      role: "member",
    });
    const alice = await connect(HUMAN_ALICE);
    await callOk("join_workspace", { workspaceId: NEW }, alice);
    const newContext = await callOk("get_workspace_context", { workspaceId: NEW });
    await callOk("get_workspace_changes", { workspaceId: NEW, after: newContext.orientationCursor });

    // advertised <=> called, both directions.
    const advertised = (await client.listTools()).tools.map((t) => t.name);
    const uncalled = advertised.filter((name) => !called.has(name));
    const unadvertised = [...called].filter((name) => !advertised.includes(name));
    expect(uncalled, `advertised tools never called: ${uncalled.join(", ")}`).toEqual([]);
    expect(unadvertised, `called tools that are not advertised: ${unadvertised.join(", ")}`).toEqual([]);
  });

  it("characterization: unknown arguments are currently stripped and the call succeeds", async () => {
    // Pre-refactor current behavior (audit §2): schemas are not closed, so
    // unknown keys — including a token-named key — are silently dropped.
    // The strict-schema slice replaces this with rejection assertions.
    const bogus = await callOk("list_workspaces", { bogusUnknownArg: 1 });
    expect(Array.isArray(bogus)).toBe(true);
    const WS = FIXTURE.workspaces.billing;
    await callOk("get_workspace_context", { workspaceId: WS, bogusUnknownArg: 1, token: "[REDACTED]" });
  });
});
