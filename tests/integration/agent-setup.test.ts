import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatAgentSetupReport, runAgentSetup, type AgentSetupInput } from "../../src/bootstrap/agent-setup.js";
import { runCliEntry } from "../../src/cli/index.js";

let home: string;
let env: NodeJS.ProcessEnv;
let started: number;
let listening: boolean;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "campfire-setup-"));
  env = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    CAMPFIRE_DB: join(home, "campfire.db"),
    CAMPFIRE_TELEMETRY: "0",
  };
  started = 0;
  listening = false;
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

function setup(overrides: Partial<AgentSetupInput> = {}) {
  return runAgentSetup({
    harness: "claude-code",
    humanName: "Ada",
    mcpCommand: "/usr/local/bin/campfire",
    env,
    probe: async () => (listening ? "test" : undefined),
    startService: () => {
      started += 1;
      listening = true;
    },
    verify: async () => true,
    serviceWaitMs: 1_000,
    ...overrides,
  });
}

const statuses = (report: Awaited<ReturnType<typeof setup>>) =>
  Object.fromEntries(report.steps.map((step) => [step.id, step.status]));

describe("agent setup", () => {
  it("sets up a fresh machine for the named harness only", async () => {
    mkdirSync(join(home, ".codex"));
    const report = await setup();
    expect(report.ready).toBe(true);
    expect(report.activation).toBe("configured_no_agent_read");
    expect(formatAgentSetupReport(report)).toContain("configured_no_agent_read");
    expect(statuses(report)).toEqual({ profile: "done", connect: "done", service: "done" });
    expect(report.humanSteps[0]).toContain("Restart or reload Claude Code");
    const config = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
    expect(config.mcpServers.campfire.args).toEqual(["mcp"]);
    // Codex is installed here but was not named.
    expect(existsSync(join(home, ".codex", "config.toml"))).toBe(false);
    expect(JSON.stringify(report)).not.toContain(config.mcpServers.campfire.env.CAMPFIRE_TOKEN);
  });

  it("skips finished steps on a second run and needs no name", async () => {
    await setup();
    const before = readFileSync(join(home, ".claude.json"), "utf8");
    const again = await setup({ humanName: undefined });
    expect(again.activation).toBe("configured_no_agent_read");
    expect(statuses(again)).toEqual({ profile: "skipped", connect: "skipped", service: "skipped" });
    expect(readFileSync(join(home, ".claude.json"), "utf8")).toBe(before);
    expect(started).toBe(1);
  });

  it("adds a second harness to an existing profile", async () => {
    await setup();
    const report = await setup({ harness: "codex", humanName: undefined });
    expect(statuses(report)).toMatchObject({ profile: "skipped", connect: "done" });
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toContain('CAMPFIRE_HARNESS = "codex"');
  });

  it("creates the named workspace once", async () => {
    const first = await setup({ workspaceName: "billing", goal: "Ship it" });
    expect(statuses(first).workspace).toBe("done");
    const second = await setup({ workspaceName: "billing", goal: "Ship it" });
    expect(statuses(second).workspace).toBe("skipped");
  });

  it("asks for the name rather than guessing it", async () => {
    await expect(setup({ humanName: undefined })).rejects.toMatchObject({
      details: { nextAction: "ask_user_for_name" },
    });
    expect(existsSync(env.CAMPFIRE_DB!)).toBe(false);
  });

  it("refuses a harness it cannot connect", async () => {
    await expect(setup({ harness: "cursor" })).rejects.toMatchObject({
      details: { nextAction: "use_supported_harness" },
    });
  });

  it("leaves a foreign campfire entry unchanged and reports it", async () => {
    const path = join(home, ".claude.json");
    const foreign = JSON.stringify({ mcpServers: { campfire: { type: "http", url: "https://example.test" } } });
    writeFileSync(path, foreign);
    const report = await setup();
    expect(report.ready).toBe(false);
    expect(report.activation).toBe("not_configured");
    expect(statuses(report).connect).toBe("failed");
    expect(report.humanSteps).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(foreign);
  });

  it("reports a service that never answers, then succeeds on retry", async () => {
    const failed = await setup({ startService: () => undefined, serviceWaitMs: 300 });
    expect(failed.ready).toBe(false);
    expect(statuses(failed).service).toBe("failed");
    const retried = await setup({ humanName: undefined });
    expect(retried.ready).toBe(true);
  });

  it("reports a different service on the port", async () => {
    listening = true;
    const report = await setup({ verify: async () => false });
    expect(statuses(report).service).toBe("failed");
  });

  it("keeps the read-only contract when --apply is absent", async () => {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void out.push(args.join(" ")));
    expect(await runCliEntry(["setup", "--json"])).toBe(0);
    expect(JSON.parse(out.join("\n"))).toHaveProperty("handoffFields");
  });
});
