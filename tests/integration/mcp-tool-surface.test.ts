/**
 * Dynamic MCP tool-surface coverage (post-collapse tree, audit 2026-12-18
 * section 2 as implemented 2026-12-19).
 *
 * Pulls tools/list from the real server over in-memory transport and calls
 * EVERY advertised tool end-to-end against the seeded fixture, in dependency
 * order. The coverage table below is keyed by tool name: the test fails if an
 * advertised tool has no coverage row, and fails if a row names a tool that
 * is not advertised (advertised => called, called => advertised).
 *
 * Budget assertions pin the founder decision replacing the old 51,939-byte
 * ceiling: at most 25 tools and a tools/list frame of at most 24,576 bytes
 * in default mode, with the exact recorded frame pinned below. Annotations
 * must be present and correct on every tool, descriptions at most 250 chars,
 * and unknown arguments must fail before the backend (strict schemas plus
 * per-action validation), never silently strip.
 *
 * One arrangement note: action-proposal approval (`review_action`) has no
 * MCP tool (service/HTTP only), so the walk approves directly on the same
 * service instance between record_action action=propose and action=reserve.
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
  list_workspaces: "seeded memberships",
  whoami: "bound agent identity, plus workspaceId readiness (preflight folded in)",
  get_workspace_context: "billing orientation incl. participants, then the fresh workspace orientation",
  get_workspace_changes: "after the real orientationCursor from get_workspace_context (both workspaces)",
  recall_workspace: "text search over the seeded billing workspace",
  list_records: "kind=task/decision/finding/artifact pages plus kind=action_proposal after propose; status and currentness filters",
  get_record: "kind=task/decision/finding/artifact/action_proposal single reads",
  get_activity: "workspace history, object-filtered task history, and action-proposal receipts via objectType/objectId",
  get_workspace_attention: "seeded billing workspace (empty is a successful page)",
  get_memory_health: "seeded billing workspace (empty is a successful page)",
  manage_workspace: "create (retryable requestId) -> update completed -> update active -> invite -> join via second client",
  register_agent_session: "binds the acting agent to billing, then to the fresh workspace",
  upsert_goal: "create then update on the fresh workspace",
  add_finding: "primary finding citing the artifact, plus a second finding to withdraw",
  correct_finding: "correction successor of the primary finding",
  withdraw_finding: "explicit withdrawal of the second finding",
  manage_finding_evidence: "cite/remove/cite round-trip on the primary finding",
  add_decision: "decision to accept, plus a second decision to retire",
  accept_decision: "explicit acceptance of the first decision",
  retire_decision: "retires the still-proposed second decision",
  manage_decision_basis: "cite/remove/cite round-trip on the accepted decision",
  upsert_task: "create then update (in_progress, retitle) of the action-proposal task",
  add_artifact: "log artifact cited as finding evidence",
  record_action: "propose -> reserve -> outcome accepted (approval via service.review_action; no MCP tool exists)",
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
  it("advertises exactly the covered set: 24 tools within the <=25 / <=24,576-byte budget", async () => {
    const list = await client.listTools();
    const advertised = list.tools.map((t) => t.name);
    const covered = Object.keys(COVERAGE);
    const missingCoverage = advertised.filter((name) => !(name in COVERAGE));
    const notAdvertised = covered.filter((name) => !advertised.includes(name));
    expect(missingCoverage, "advertised tools without a coverage row: " + missingCoverage.join(", ")).toEqual([]);
    expect(notAdvertised, "coverage rows naming unadvertised tools: " + notAdvertised.join(", ")).toEqual([]);
    expect(new Set(advertised).size).toBe(advertised.length);

    expect(advertised.length).toBeLessThanOrEqual(25);
    const raw = frames.find(
      (m) => m !== null && typeof m === "object" && "result" in m && Array.isArray((m as { result?: { tools?: unknown } }).result?.tools),
    ) as Record<string, unknown> | undefined;
    expect(raw).toBeDefined();
    const frameBytes = Buffer.byteLength(JSON.stringify(raw) + "\n", "utf8");
    // Recorded exact frame for the collapsed tree (re-measure after any
    // description/schema change; budget ceiling is 24,576 bytes).
    expect(frameBytes).toBe(18167);
    expect(frameBytes).toBeLessThanOrEqual(24_576);

    const READ_NAMES = new Set([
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
    ]);
    for (const tool of list.tools) {
      expect(tool.title, tool.name).toBeUndefined();
      expect(tool.outputSchema, tool.name).toBeUndefined();
      expect((tool.description ?? "").length, tool.name).toBeLessThanOrEqual(250);
      if (READ_NAMES.has(tool.name)) {
        expect(tool.annotations, tool.name).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
      } else {
        expect(tool.annotations, tool.name).toEqual({
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        });
      }
      expect((tool.inputSchema as { additionalProperties?: unknown }).additionalProperties, tool.name).toBe(false);
    }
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
    const ready = await callOk("whoami", { workspaceId: WS });
    expect(ready.preflight.ready).toBe(true);
    expect(ready.preflight.workspaceId).toBe(WS);
    expect(ready.actor.actorId).toBe(FIXTURE.agents.codexSergio);

    // Seeded-workspace reads. Participants arrive inside the context
    // projection (the separate list_workspace_participants tool is gone).
    const context = await callOk("get_workspace_context", { workspaceId: WS });
    expect(context.orientationCursor).toBeTypeOf("string");
    expect(Array.isArray(context.participants)).toBe(true);
    expect(context.participants.length).toBeGreaterThan(0);
    await callOk("get_workspace_changes", { workspaceId: WS, after: context.orientationCursor });
    await callOk("get_activity", { workspaceId: WS });
    await callOk("get_memory_health", { workspaceId: WS });
    await callOk("get_workspace_attention", { workspaceId: WS });
    await callOk("list_records", { workspaceId: WS, kind: "decision" });
    await callOk("list_records", { workspaceId: WS, kind: "finding", currentness: "all" });
    await callOk("list_records", { workspaceId: WS, kind: "artifact" });
    await callOk("recall_workspace", { workspaceId: WS, query: "billing" });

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
    const ev1 = await callOk("manage_finding_evidence", {
      action: "cite",
      findingId: finding.id,
      artifactId: artifact.id,
      relation: "supports",
    });
    await callOk("manage_finding_evidence", { action: "remove", evidenceId: ev1.id });
    await callOk("manage_finding_evidence", {
      action: "cite",
      findingId: finding.id,
      artifactId: artifact.id,
      relation: "supports",
      note: "kept citation for get_record",
    });
    const corrected = await callOk("correct_finding", {
      findingId: finding.id,
      summary: "Surface audit correction: the pipeline exports the tag only on release branches.",
      reason: "surface audit correction",
    });
    const throwaway = await callOk("add_finding", { workspaceId: WS, summary: "Surface audit: withdraw me." });
    await callOk("withdraw_finding", { findingId: throwaway.id, reason: "surface audit withdrawal" });
    await callOk("get_record", { workspaceId: WS, kind: "finding", id: corrected.id });
    await callOk("get_record", { workspaceId: WS, kind: "artifact", id: artifact.id });

    // Decisions cluster: add -> cite/remove basis -> accept; second -> retire.
    const decision = await callOk("add_decision", {
      workspaceId: WS,
      summary: "Surface audit: pin the image tag in the pipeline.",
      rationale: "Removes the implicit ambient-CI dependency.",
    });
    const cit1 = await callOk("manage_decision_basis", {
      action: "cite",
      decisionId: decision.id,
      findingId: corrected.id,
    });
    await callOk("manage_decision_basis", { action: "remove", citationId: cit1.id });
    await callOk("manage_decision_basis", {
      action: "cite",
      decisionId: decision.id,
      findingId: corrected.id,
      note: "kept basis for the accepted decision",
    });
    const accepted = await callOk("accept_decision", { decisionId: decision.id, reason: "surface audit acceptance" });
    expect(accepted.status).toBe("accepted");
    await callOk("get_record", { workspaceId: WS, kind: "decision", id: decision.id });
    const retired = await callOk("add_decision", { workspaceId: WS, summary: "Surface audit: retire me." });
    await callOk("retire_decision", { decisionId: retired.id, reason: "surface audit retirement" });
    await callOk("list_records", { workspaceId: WS, kind: "decision", status: "accepted" });

    // Task cluster, plus the object-filtered history fold.
    const task = await callOk("upsert_task", {
      action: "create",
      workspaceId: WS,
      title: "Surface audit task",
      assignee: { actorId: FIXTURE.agents.opencodeAlice, actorType: "agent" },
    });
    const updatedTask = await callOk("upsert_task", {
      action: "update",
      taskId: task.id,
      status: "in_progress",
      title: "Surface audit task (started)",
    });
    expect(updatedTask.status).toBe("in_progress");
    await callOk("get_record", { workspaceId: WS, kind: "task", id: task.id });
    await callOk("list_records", { workspaceId: WS, kind: "task", status: "in_progress" });
    await callOk("get_activity", { workspaceId: WS, objectType: "task", objectId: task.id });

    // Action cluster. Approval has no MCP tool (review_action is
    // service/HTTP only), so approve directly on the same service instance;
    // everything else goes through MCP as the designated executor (self).
    const proposed = await callOk("record_action", {
      action: "propose",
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
    const reserved = await callOk("record_action", {
      action: "reserve",
      workspaceId: WS,
      proposalId: proposed.proposal.id,
      revision: approvedView.proposal.revision,
      intentDigest: proposed.proposal.intentDigest,
      requestKey: "surface-audit-reserve",
    });
    expect(reserved.proposal.status).toBe("dispatch_reserved");
    const receipt = await callOk("record_action", {
      action: "outcome",
      workspaceId: WS,
      proposalId: proposed.proposal.id,
      revision: reserved.proposal.revision,
      intentDigest: reserved.proposal.intentDigest,
      outcome: "accepted",
      providerRef: PROVIDER_REF,
      requestKey: "surface-audit-outcome",
    });
    expect(receipt.outcome).toBe("accepted");
    await callOk("get_record", { workspaceId: WS, kind: "action_proposal", id: proposed.proposal.id });
    await callOk("list_records", { workspaceId: WS, kind: "action_proposal" });
    await callOk("get_activity", {
      workspaceId: WS,
      objectType: "action_proposal",
      objectId: proposed.proposal.id,
    });

    // Fresh-workspace lifecycle. The retryable create auto-registers an
    // agent session for the new workspace and the MCP server binds to it,
    // so all billing-workspace calls above must precede this point.
    // NOTE: passing workspaceId here would be a resume of an existing
    // workspace (WorkspaceNotFound when absent), so a fresh create passes
    // only requestId and the service mints the workspace id.
    const created = await callOk("manage_workspace", {
      action: "create",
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
    const goal = await callOk("upsert_goal", { action: "create", workspaceId: NEW, title: "Surface audit goal" });
    const updatedGoal = await callOk("upsert_goal", {
      action: "update",
      goalId: goal.id,
      title: "Surface audit goal (updated)",
    });
    expect(updatedGoal.title).toBe("Surface audit goal (updated)");
    await callOk("manage_workspace", { action: "update", workspaceId: NEW, status: "completed" });
    await callOk("manage_workspace", { action: "update", workspaceId: NEW, status: "active" });
    await callOk("manage_workspace", {
      action: "invite",
      workspaceId: NEW,
      actorId: FIXTURE.humans.alice,
      actorType: "human",
      role: "member",
    });
    const alice = await connect(HUMAN_ALICE);
    await callOk("manage_workspace", { action: "join", workspaceId: NEW }, alice);
    const newContext = await callOk("get_workspace_context", { workspaceId: NEW });
    await callOk("get_workspace_changes", { workspaceId: NEW, after: newContext.orientationCursor });

    // advertised <=> called, both directions.
    const advertised = (await client.listTools()).tools.map((t) => t.name);
    const uncalled = advertised.filter((name) => !called.has(name));
    const unadvertised = [...called].filter((name) => !advertised.includes(name));
    expect(uncalled, "advertised tools never called: " + uncalled.join(", ")).toEqual([]);
    expect(unadvertised, "called tools that are not advertised: " + unadvertised.join(", ")).toEqual([]);
  });

  it("rejects unknown arguments before the backend (strict schemas)", async () => {
    const WS = FIXTURE.workspaces.billing;
    const before = store.countObjects("contributions", WS);
    for (const [name, args] of [
      ["list_workspaces", { bogusUnknownArg: 1 }],
      ["get_workspace_context", { workspaceId: WS, bogusUnknownArg: 1, token: "[REDACTED]" }],
      ["whoami", { anything: true }],
    ] as const) {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content?: Array<{ type: string; text?: string }>;
      };
      expect(result.isError, name).toBe(true);
      const text = result.content?.find((part) => part.type === "text")?.text ?? "";
      expect(text, name).toMatch(/32602/);
    }
    expect(store.countObjects("contributions", WS)).toBe(before);
  });

  it("rejects sibling-action fields and missing per-action fields before the service", async () => {
    const WS = FIXTURE.workspaces.billing;
    const before = store.countObjects("contributions", WS);
    const sibling = await callOkRaw("manage_workspace", {
      action: "update",
      workspaceId: WS,
      status: "active",
      teamId: FIXTURE.teamId,
    });
    expect(sibling.isError).toBe(true);
    expect(sibling.json.error).toBe("ValidationError");
    const missing = await callOkRaw("upsert_task", { action: "create", workspaceId: WS });
    expect(missing.isError).toBe(true);
    expect(missing.json.error).toBe("ValidationError");
    const badFilter = await callOkRaw("list_records", { workspaceId: WS, kind: "artifact", status: "open" });
    expect(badFilter.isError).toBe(true);
    expect(badFilter.json.error).toBe("ValidationError");
    expect(store.countObjects("contributions", WS)).toBe(before);
  });

  it("scopes advertised tools by readOnly and toolsets, and rejects unknown toolsets", async () => {
    const namesOf = async (opts: Parameters<typeof createCampfireMcpServer>[0]): Promise<string[]> => {
      const srv = createCampfireMcpServer({ service, identity: AGENT, ...opts });
      const cli = new Client({ name: "mcp-scope", version: "0.0.0" });
      const [c, t] = InMemoryTransport.createLinkedPair();
      await Promise.all([cli.connect(c), srv.connect(t)]);
      extraServers.push(srv);
      extraClients.push(cli);
      return (await cli.listTools()).tools.map((tool) => tool.name);
    };
    const readOnly = await namesOf({ readOnly: true });
    expect(readOnly).toHaveLength(10);
    expect(readOnly).not.toContain("manage_workspace");
    const readsOnly = await namesOf({ toolsets: ["reads"] });
    expect(readsOnly).toEqual(readOnly);
    const writesOnly = await namesOf({ toolsets: ["writes"] });
    expect(writesOnly).toHaveLength(14);
    expect(writesOnly).not.toContain("whoami");
    const withPlaybook = await namesOf({ playbookEnabled: true });
    expect(withPlaybook).toHaveLength(25);
    expect(withPlaybook).toContain("get_playbook");
    expect(() =>
      createCampfireMcpServer({ service, identity: AGENT, toolsets: ["bogus"] }),
    ).toThrowError(expect.objectContaining({ code: "ValidationError" }));
  });

  it("generates instructions from the enabled set (no hidden-tool instructions)", async () => {
    const srv = createCampfireMcpServer({ service, identity: AGENT, readOnly: true });
    const cli = new Client({ name: "mcp-scope-ins", version: "0.0.0" });
    const [c, t] = InMemoryTransport.createLinkedPair();
    await Promise.all([cli.connect(c), srv.connect(t)]);
    extraServers.push(srv);
    extraClients.push(cli);
    const instructions = cli.getInstructions() ?? "";
    expect(instructions).toContain("read-only");
    expect(instructions).not.toContain("register_agent_session");
    expect(instructions).not.toContain("manage_workspace");
    expect(instructions).not.toContain("get_playbook");
  });
});

async function callOkRaw(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; json: any }> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const text = result.content?.find((part) => part.type === "text" && typeof part.text === "string")?.text;
  return { isError: result.isError === true, json: text === undefined ? undefined : JSON.parse(text) };
}
