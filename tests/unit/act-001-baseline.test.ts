/**
 * ACT-001 D1 baseline preservation + D8 fresh-vs-upgraded equivalence.
 *
 * v1.25.0 is the frozen baseline (docs/evidence/act-001/step-0/baseline/* and
 * answer-key.json). ACT-001 adds exactly: 8 service methods, 6 MCP tools, the
 * `actions` CLI family, and POST /v1/integrations/github/:sourceId. The Viewer
 * allowlist (12 reads), outbound event vocabulary (8), and CAP-001 recipes
 * must be unchanged. No product semantics change here.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { CAMPFIRE_HTTP_METHODS } from "../../src/http/dispatch.js";
import {
  MCP_TOOL_NAMES,
  assertCorpusParity,
  getReadRecipe,
} from "../../src/catalog/capability-search.js";
import { CLI_COMMAND_NAMES, commandSpec, discoverableCommandNames } from "../../src/cli/catalog.js";
import { VIEWER_READ_METHODS } from "../../src/viewer/server.js";
import { CAMPFIRE_EVENT_TYPES } from "../../src/domain/events.js";
import { githubIngressPathSourceId } from "../../src/service/github-ingress.js";
import { ValidationError } from "../../src/domain/errors.js";
import { openSqliteStore } from "../../src/store/sqlite-store.js";
import { CURRENT_SCHEMA_VERSION, schemaVersion } from "../../src/store/migrations.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import { ACT001, seedAct001Database } from "../../fixtures/act-001/seed.js";

// Public copies of the frozen Step 0 baseline, kept byte-equal to
// docs/evidence/act-001/step-0/ by act-001-step0-parity.test.ts. The public
// export excludes docs/evidence, so the exported tests read these copies.
const BASELINE = new URL("../../fixtures/act-001/step-0/baseline/", import.meta.url);
const ANSWER_KEY = JSON.parse(
  readFileSync(new URL("../../fixtures/act-001/step-0/answer-key.json", import.meta.url), "utf8"),
) as {
  baseline: {
    package: string;
    cliCommandsOff: number;
    mcpToolsOff: number;
    httpMethods: number;
    viewerReads: number;
    orientationTopKeys: number;
    outboundEvents: number;
  };
  interfaces: { serviceMethods: number; mcpTools: number; cliFamily: string; ingress: string };
  contributionCounts: { ws_act001_lab: number; ws_act001_other: number };
};

function baselineJson<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, BASELINE), "utf8")) as T;
}

function baselineLines(name: string): string[] {
  return readFileSync(new URL(name, BASELINE), "utf8").split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

const EXPECTED_HTTP_ADDITIONS = [
  "propose_action",
  "review_action",
  "cancel_action",
  "reserve_action_execution",
  "record_action_outcome",
  "get_action_proposal",
  "list_action_proposals",
  "list_action_receipts",
] as const;

const SES_HTTP_ADDITIONS = [
  "report_agent_session_runtime",
  "list_agent_sessions",
  "list_enrollment_invitations",
  // SES-001 A2 (Cycle 2): owner-shared session watch.
  "share_agent_session",
  "unshare_agent_session",
  "get_agent_session_watch",
  // SES-001 A3 (Cycle 3): attributed instructions and control hand-off. HTTP only; no MCP tool.
  "instruct_agent_session",
  "decide_agent_session_instruction",
  "grant_agent_session_control",
  "revoke_agent_session_control",
  "list_agent_session_instructions",
] as const;

const MEM_HTTP_ADDITIONS = ["get_memory_health"] as const;
// FAC-001 slice 1 (A2.11): the one additive read method.
const FAC_HTTP_ADDITIONS = ["get_workspace_attention"] as const;
// Workspace conversation (v1.36): bounded messages. HTTP only; no MCP tool.
const CONVERSATION_HTTP_ADDITIONS = ["add_message", "list_messages"] as const;
// Production Needs you inbox and workspace presence. HTTP, CLI, and Viewer only; no MCP tool.
const NEEDS_YOU_HTTP_ADDITIONS = ["list_needs_you", "list_workspace_presence"] as const;

// Post-collapse MCP tree (audit 2026-12-18 section 2, founder decision
// 2026-12-19): the former per-method tools folded into mode tools, so the
// additive baseline arithmetic no longer applies; the tree is pinned whole.
const EXPECTED_MCP_TOOLS = [
  "accept_decision",
  "add_artifact",
  "add_decision",
  "add_finding",
  "correct_finding",
  "get_activity",
  "get_memory_health",
  "get_record",
  "get_workspace_attention",
  "get_workspace_changes",
  "get_workspace_context",
  "list_records",
  "list_workspaces",
  "manage_decision_basis",
  "manage_finding_evidence",
  "manage_workspace",
  "recall_workspace",
  "record_action",
  "register_agent_session",
  "retire_decision",
  "upsert_goal",
  "upsert_task",
  "whoami",
  "withdraw_finding",
] as const;

describe("ACT-001 D1 baseline preservation", () => {
  it("pins v1.25 HTTP methods (47) plus exactly the 8 ACT-001 service methods", () => {
    const frozen = baselineJson<{ count: number; methods: string[] }>("http-methods.json");
    expect(frozen.count).toBe(47);
    expect(frozen.methods).toHaveLength(47);
    expect(ANSWER_KEY.baseline.httpMethods).toBe(47);
    expect(ANSWER_KEY.interfaces.serviceMethods).toBe(8);
    expect(CAMPFIRE_HTTP_METHODS).toHaveLength(
      frozen.count +
        EXPECTED_HTTP_ADDITIONS.length +
        SES_HTTP_ADDITIONS.length +
        MEM_HTTP_ADDITIONS.length +
        FAC_HTTP_ADDITIONS.length +
        CONVERSATION_HTTP_ADDITIONS.length +
        NEEDS_YOU_HTTP_ADDITIONS.length,
    );
    expect(new Set(CAMPFIRE_HTTP_METHODS).size).toBe(CAMPFIRE_HTTP_METHODS.length);
    const added = CAMPFIRE_HTTP_METHODS.filter((method) => !frozen.methods.includes(method));
    expect([...added].sort()).toEqual(
      [
        ...EXPECTED_HTTP_ADDITIONS,
        ...SES_HTTP_ADDITIONS,
        ...MEM_HTTP_ADDITIONS,
        ...FAC_HTTP_ADDITIONS,
        ...CONVERSATION_HTTP_ADDITIONS,
        ...NEEDS_YOU_HTTP_ADDITIONS,
      ].sort(),
    );
  });

  it("pins the collapsed MCP tool tree (24 tools) including the ACT-001 action surface", () => {
    expect(MCP_TOOL_NAMES).toHaveLength(24);
    expect(new Set(MCP_TOOL_NAMES).size).toBe(MCP_TOOL_NAMES.length);
    expect([...MCP_TOOL_NAMES].sort()).toEqual([...EXPECTED_MCP_TOOLS].sort());
    // Human-only review/cancel never become agent MCP tools.
    expect(MCP_TOOL_NAMES).not.toContain("review_action");
    expect(MCP_TOOL_NAMES).not.toContain("cancel_action");
  });

  it("pins v1.25 CLI commands (59) plus the actions and SHR-001 publication families", () => {
    const frozen = baselineLines("cli-command-names-playbook-off.txt");
    expect(frozen).toHaveLength(59);
    expect(ANSWER_KEY.baseline.cliCommandsOff).toBe(59);
    expect(ANSWER_KEY.interfaces.cliFamily).toBe("campfire actions");
    // Playbook is the only gated command; every other name is default-visible.
    // Phase C (desktop continuity sprint) adds `intent` — the bounded desktop
    // write channel — as the one catalog name past the SHR-001 family.
    const retired = ["dashboard"];
    const visible = CLI_COMMAND_NAMES.filter((name) => name !== "playbook");
    expect(visible).toHaveLength(frozen.length + 12 - retired.length);
    const added = visible.filter((name) => !frozen.includes(name));
    expect(added).toEqual([
      "update",
      "memory-health",
      "attention",
      "needs-you",
      "actions",
      "github",
      "publish",
      "publish-status",
      "publish-recover",
      "invitations",
      "profiles",
      "intent",
    ]);
    const visibleNames = new Set<string>(visible);
    expect(frozen.filter((name) => !visibleNames.has(name))).toEqual(retired);
    const spec = commandSpec("actions");
    expect(spec.usage).toBe(
      "campfire actions propose|approve|reject|cancel|reserve|receipt|inspect|list|receipts [--output auto|human|json]",
    );
    expect(spec.variants?.map((variant) => variant.selector).sort()).toEqual(
      ["approve", "cancel", "inspect", "list", "propose", "receipt", "receipts", "reject", "reserve"].sort(),
    );
  });

  it("keeps the v1.25 Viewer reads and adds the SES-001 session list", () => {
    const frozen = baselineJson<{ count: number; methods: string[] }>("viewer-allowlist.json");
    expect(frozen.count).toBe(12);
    expect(ANSWER_KEY.baseline.viewerReads).toBe(12);
    expect([...VIEWER_READ_METHODS].sort()).toEqual(
      [
        ...frozen.methods,
        "list_agent_sessions",
        "get_agent_session_watch",
        "get_workspace_attention",
        "list_needs_you",
        "list_workspace_presence",
        "get_action_proposal",
        // Workspace conversation: the Viewer reads messages; it still refuses every write.
        "list_messages",
      ].sort(),
    );
    for (const method of EXPECTED_HTTP_ADDITIONS) {
      if (method === "get_action_proposal") continue;
      expect(VIEWER_READ_METHODS as readonly string[]).not.toContain(method);
    }
  });

  it("keeps the outbound event vocabulary at exactly the 8 v1.25 events", () => {
    const frozen = baselineJson<{
      outboundEventVocabulary: string[];
      outboundEventCount: number;
      contributionObjectTypes: string[];
    }>("event-vocabulary.json");
    expect(frozen.outboundEventCount).toBe(8);
    expect(ANSWER_KEY.baseline.outboundEvents).toBe(8);
    expect([...CAMPFIRE_EVENT_TYPES].sort()).toEqual([...frozen.outboundEventVocabulary].sort());
    // ACT-001 records Contributions under two explicit new object types and
    // adds no outbound DomainEvent. The baseline file pins the other 10.
    const source = readFileSync(new URL("../../src/domain/types.ts", import.meta.url), "utf8");
    const start = source.indexOf("export type ContributionObjectType =");
    const block = source.slice(start, source.indexOf(";", start));
    const members = [...block.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
    expect(members.filter((member) => member !== "action_proposal" && member !== "action_receipt").sort()).toEqual(
      [...frozen.contributionObjectTypes].sort(),
    );
    expect(members).toContain("action_proposal");
    expect(members).toContain("action_receipt");
    expect(members).toHaveLength(frozen.contributionObjectTypes.length + 2);
  });

  it("leaves the CAP-001 read recipes unchanged and the catalog in parity", () => {
    expect(getReadRecipe("continue-blocked-work").recipeVersion).toBe(1);
    expect(getReadRecipe("review-decision-basis").recipeVersion).toBe(1);
    expect(() => getReadRecipe("retry-verification")).toThrow(ValidationError);
    // Every installed command and tool is either in the search corpus or an
    // explicitly omitted entry; the actions family maps to `campfire actions`.
    // Playbook-gated and default surfaces are checked separately, mirroring
    // the CAP-001 parity test.
    const discoverableOff = discoverableCommandNames({});
    const discoverableOn = discoverableCommandNames({ CAMPFIRE_PLAYBOOK: "1" });
    expect(discoverableOff).not.toContain("playbook");
    expect(discoverableOn).toContain("playbook");
    expect(() =>
      assertCorpusParity({ cliCommands: [...discoverableOff], mcpTools: [...MCP_TOOL_NAMES], playbookEnabled: false }),
    ).not.toThrow();
    expect(() =>
      assertCorpusParity({
        cliCommands: [...discoverableOn],
        mcpTools: [...MCP_TOOL_NAMES, "get_playbook"],
        playbookEnabled: true,
      }),
    ).not.toThrow();
  });

  it("keeps the single operator-bound ingress route and no MCP equivalent", () => {
    expect(ANSWER_KEY.interfaces.ingress).toBe("POST /v1/integrations/github/:sourceId");
    expect(githubIngressPathSourceId("/v1/integrations/github/src_act001_github")).toBe("src_act001_github");
    expect(githubIngressPathSourceId("/v1/integrations/github/")).toBeUndefined();
    expect(githubIngressPathSourceId("/v1/call")).toBeUndefined();
  });

  it("keeps the frozen baseline package and ships the release target", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    // The Step 0 answer key stays pinned to the released v1.25.0 baseline;
    // release preparation moves the package to the separately decided target.
    expect(ANSWER_KEY.baseline.package).toBe("1.25.0");
    expect(pkg.version).toBe("1.38.0");
    const orientation = baselineJson<{ topKeys: string[] }>("orientation-projection.json");
    expect(orientation.topKeys).toHaveLength(26);
    expect(ANSWER_KEY.baseline.orientationTopKeys).toBe(26);
  });

  it("a live orientation projection still has exactly the 26 frozen top-level keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "act001-baseline-orient-"));
    try {
      const seeded = seedAct001Database(join(dir, "campfire.db"));
      const store = openSqliteStore(join(dir, "campfire.db"));
      try {
        const service = createCampfireService({ store, clock: () => "2026-10-21T12:10:00.000Z" });
        try {
          const context = service.getWorkspaceContext(
            { actor: { actorId: ACT001.humans.owner, actorType: "human" } },
            seeded.workspaceId,
          );
          const frozen = baselineJson<{ topKeys: string[] }>("orientation-projection.json");
          expect(Object.keys(context).sort()).toEqual([...frozen.topKeys].sort());
        } finally {
          service.close();
        }
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ACT-001 D8 fresh-vs-upgraded equivalence", () => {
  it("upgrades a v1.25-era database through 0009 to the same answer keys as a fresh database", () => {
    const freshDir = mkdtempSync(join(tmpdir(), "act001-baseline-fresh-"));
    const upgradeDir = mkdtempSync(join(tmpdir(), "act001-baseline-upgrade-"));
    try {
      const fresh = seedAct001Database(join(freshDir, "campfire.db"));

      // Simulate a v1.25-era database: migrate fresh, then remove everything
      // migration 0009 (v10) created and mark the schema back at v9.
      const upgradePath = join(upgradeDir, "campfire.db");
      const initial = openSqliteStore(upgradePath);
      initial.close();
      const legacy = new Database(upgradePath);
      legacy.exec(`
        DROP TABLE IF EXISTS github_ingress_receipts;
        DROP TABLE IF EXISTS github_ingress_deliveries;
        DROP TABLE IF EXISTS github_source_bindings;
        DROP TABLE IF EXISTS action_mutation_receipts;
        DROP TABLE IF EXISTS action_receipts;
        DROP TABLE IF EXISTS action_target_reservations;
        DROP TABLE IF EXISTS action_proposals;
        DELETE FROM schema_migrations WHERE version >= 10;
      `);
      const downgraded = legacy.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
        version: number;
      };
      expect(downgraded.version).toBe(9);
      legacy.close();

      const upgraded = seedAct001Database(upgradePath);

      // The reopen applies 0009 and reaches the current schema version.
      const check = new Database(upgradePath);
      try {
        const version = check.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
          version: number;
        };
        expect(version.version).toBe(schemaVersion(check));
        expect(version.version).toBe(CURRENT_SCHEMA_VERSION);
        const tables = check
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'action%' OR name LIKE 'github_ingress%' OR name LIKE 'github_source%')")
          .all() as Array<{ name: string }>;
        expect(tables.map((row) => row.name).sort()).toEqual(
          [
            "action_mutation_receipts",
            "action_proposals",
            "action_receipts",
            "action_target_reservations",
            "github_ingress_deliveries",
            "github_ingress_receipts",
            "github_source_bindings",
          ].sort(),
        );
      } finally {
        check.close();
      }

      // Same answer keys on both paths: frozen ids, seed clock, and
      // contribution counts. (The Step-0 answer-key file pins 14/1 from
      // before reads recorded contributions; the live seed now records
      // reads too, so the equivalence that matters is fresh == upgraded.)
      const strip = (result: typeof fresh) => ({ ...result, tokens: undefined });
      expect(strip(upgraded)).toEqual(strip(fresh));
      expect(upgraded.workspaceId).toBe(ACT001.workspace);
      expect(upgraded.otherWorkspaceId).toBe(ACT001.otherWorkspace);
      expect(upgraded.taskId).toBe(ACT001.task);
      expect(upgraded.findings).toEqual({ ...ACT001.findings });
      expect(upgraded.contributionCounts.lab).toBeGreaterThan(0);
      expect(upgraded.contributionCounts).toEqual(fresh.contributionCounts);
    } finally {
      rmSync(freshDir, { recursive: true, force: true });
      rmSync(upgradeDir, { recursive: true, force: true });
    }
  });
});
