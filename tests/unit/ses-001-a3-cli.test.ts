import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../../src/cli/args.js";
import { formatInstructionList, runSessionHostFromParsed } from "../../src/cli/session-host.js";
import { SESSION_HOST_USAGE, formatSessionHostHelp } from "../../src/cli/session-host-catalog.js";
import { ValidationError } from "../../src/domain/errors.js";
import { createFakeCoreClient, createHttpCoreClient, createServiceCoreClient, HTTP_METHODS } from "../../src/session-host/core-client.js";
import type { CoreClient, SessionHostDeps } from "../../src/session-host/types.js";

const HUMAN = "cft_a3cli_human_secret";
const AGENT = "cft_a3cli_agent_secret";
const SECRET = "Quartz-7731 rebase onto main";
const CONTROL = { state: "owner" as const, controller: { id: "hum_1", name: "Ada" }, version: 0 };
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function isolatedEnv(): NodeJS.ProcessEnv {
  const home = mkdtempSync(join(tmpdir(), "a3-cli-"));
  roots.push(home);
  return { HOME: home, CAMPFIRE_SESSION_HOST: "1" };
}

type Call = { op: string; input: any; actor: string };

function core(calls: Call[]): CoreClient {
  const base = createFakeCoreClient();
  return {
    ...base,
    async instructAgentSession(reader, input) {
      calls.push({ op: "instruct", input, actor: reader.actor.actorType });
      return { instruction: { id: "ains_1", seq: 1, status: "accepted", createdAt: "t", expiresAt: "t2", sender: { id: "hum_1", name: "Ada" }, controlVersion: 0 }, replayed: false, control: CONTROL };
    },
    async grantAgentSessionControl(reader, input) {
      calls.push({ op: "grant", input, actor: reader.actor.actorType });
      return { sessionId: input.sessionId, control: { state: "delegated", controller: { id: input.controllerHumanId, name: "Grace" }, version: 1, since: "t" }, changed: true, expiredInstructions: 0 };
    },
    async revokeAgentSessionControl(reader, input) {
      calls.push({ op: "revoke", input, actor: reader.actor.actorType });
      return { sessionId: input.sessionId, control: { ...CONTROL, version: 2 }, changed: true, expiredInstructions: 2 };
    },
    async decideAgentSessionInstruction(reader, input) {
      calls.push({ op: "decide", input, actor: reader.actor.actorType });
      return { instruction: { id: input.instructionId, seq: 1, status: "accepted", sender: { id: "hum_1", name: "Ada" }, controlVersion: 0, createdAt: "t", expiresAt: "t2" }, control: CONTROL };
    },
    async listAgentSessionInstructions(reader, input) {
      calls.push({ op: "instructions", input, actor: reader.actor.actorType });
      return { items: [{ id: "ains_1", seq: 1, status: "accepted", sender: { id: "hum_1", name: "Ada" }, controlVersion: 0, createdAt: "t", expiresAt: "t2", text: "line one\nline two" }], nextAfterSeq: null };
    },
  };
}

const reader = { actor: { actorId: "hum_1", actorType: "human" as const } };
async function run(argv: string[], deps: SessionHostDeps): Promise<string> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((value?: unknown) => { lines.push(String(value)); });
  await runSessionHostFromParsed(parseArgs(argv), deps);
  return lines.join("\n");
}

describe("campfire session instruct|grant|revoke|decide|instructions", () => {
  it("lists every command in the catalog and the help states the trust model", () => {
    for (const name of ["instruct <sessionId>", "grant <sessionId>", "revoke <sessionId>", "decide <sessionId>", "instructions <sessionId>"]) {
      expect(SESSION_HOST_USAGE.some((line) => line.startsWith(`campfire session ${name}`)), name).toBe(true);
    }
    expect(formatSessionHostHelp()).toMatch(/not remote control and not instant/);
    expect(formatSessionHostHelp()).toMatch(/untrusted suggestion/);
  });

  it("is off without CAMPFIRE_SESSION_HOST=1", async () => {
    await expect(run(["session", "revoke", "ses_1", "--workspace", "ws_1"], { env: { HOME: isolatedEnv().HOME }, core: core([]), readerContext: reader })).rejects.toThrow();
  });

  it("sends --text as the reader human, echoes the request id and never prints the text", async () => {
    const calls: Call[] = [];
    const out = await run(["session", "instruct", "ses_1", "--workspace", "ws_1", "--text", SECRET, "--request-id", "req-1", "--output", "json"], { env: isolatedEnv(), core: core(calls), readerContext: reader });
    expect(calls).toEqual([{ op: "instruct", input: { workspaceId: "ws_1", sessionId: "ses_1", requestId: "req-1", text: SECRET }, actor: "human" }]);
    expect(JSON.parse(out)).toMatchObject({ instruction: { id: "ains_1", seq: 1 }, replayed: false, requestId: "req-1" });
    expect(out).not.toContain("Quartz");
    const human = await run(["session", "instruct", "ses_1", "--workspace", "ws_1", "--text", SECRET, "--output", "human"], { env: isolatedEnv(), core: core([]), readerContext: reader, newRequestId: () => "gen-1" });
    expect(human).toMatch(/Sent instruction ains_1/);
    expect(human).toMatch(/not instant/);
    expect(human).toMatch(/Request id: gen-1/);
    expect(human).not.toContain("Quartz");
  });

  it("reads --stdin, forwards --expected-control-version, and needs exactly one text source", async () => {
    const calls: Call[] = [];
    const deps: SessionHostDeps = { env: isolatedEnv(), core: core(calls), readerContext: reader, readStdin: async () => SECRET, newRequestId: () => "gen-2" };
    await run(["session", "instruct", "ses_1", "--workspace", "ws_1", "--stdin", "--expected-control-version", "3", "--output", "json"], deps);
    expect(calls[0]!.input).toEqual({ workspaceId: "ws_1", sessionId: "ses_1", requestId: "gen-2", text: SECRET, expectedControlVersion: 3 });
    for (const argv of [
      ["session", "instruct", "ses_1", "--workspace", "ws_1"],
      ["session", "instruct", "ses_1", "--workspace", "ws_1", "--text", "a", "--stdin"],
    ]) {
      const error = await run(argv, deps).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect(String((error as Error).message)).not.toContain("Quartz");
    }
    expect(calls).toHaveLength(1);
  });

  it("validates strictly: session id, workspace, integers, decision and --to", async () => {
    const deps: SessionHostDeps = { env: isolatedEnv(), core: core([]), readerContext: reader };
    await expect(run(["session", "instruct", "--workspace", "ws_1", "--text", "x"], deps)).rejects.toThrow(/sessionId/);
    await expect(run(["session", "instruct", "ses_1", "--text", "x"], deps)).rejects.toThrow(/--workspace/);
    await expect(run(["session", "instruct", "ses_1", "--workspace", "ws_1", "--text", "x", "--expected-control-version", "abc"], deps)).rejects.toThrow(/non-negative integer/);
    await expect(run(["session", "grant", "ses_1", "--workspace", "ws_1"], deps)).rejects.toThrow(/--to/);
    await expect(run(["session", "grant", "ses_1", "--workspace", "ws_1", "--to", "not an id"], deps)).rejects.toThrow(/controllerHumanId is invalid/);
    await expect(run(["session", "decide", "ses_1", "--workspace", "ws_1"], deps)).rejects.toThrow(/instructionId/);
    await expect(run(["session", "decide", "ses_1", "ains_1", "approve", "--workspace", "ws_1"], deps)).rejects.toThrow(/accept or decline/);
    await expect(run(["session", "instructions", "ses_1", "--workspace", "ws_1", "--limit", "-1"], deps)).rejects.toThrow(/non-negative integer/);
    await expect(run(["session", "bogus", "ses_1"], deps)).rejects.toThrow(/instructions/);
  });

  it("grants, revokes, decides and lists as the reader human", async () => {
    const calls: Call[] = [];
    const deps: SessionHostDeps = { env: isolatedEnv(), core: core(calls), readerContext: reader };
    expect(JSON.parse(await run(["session", "grant", "ses_1", "--workspace", "ws_1", "--to", "hum_2", "--expected-version", "0", "--output", "json"], deps)))
      .toMatchObject({ changed: true, control: { state: "delegated", controller: { id: "hum_2" }, version: 1 } });
    expect(await run(["session", "revoke", "ses_1", "--workspace", "ws_1", "--output", "human"], deps)).toMatch(/2 undelivered instruction\(s\) expired/);
    expect(JSON.parse(await run(["session", "decide", "ses_1", "ains_1", "accept", "--workspace", "ws_1", "--output", "json"], deps)).instruction.status).toBe("accepted");
    const listed = await run(["session", "instructions", "ses_1", "--workspace", "ws_1", "--after-seq", "0", "--limit", "5", "--output", "human"], deps);
    expect(listed).toMatch(/#1  accepted  from Ada/);
    expect(listed).toMatch(/ {4}line two/);
    expect(calls.map((c) => c.op)).toEqual(["grant", "revoke", "decide", "instructions"]);
    expect(calls[0]!.input).toEqual({ workspaceId: "ws_1", sessionId: "ses_1", controllerHumanId: "hum_2", expectedVersion: 0 });
    expect(calls[3]!.input).toEqual({ workspaceId: "ws_1", sessionId: "ses_1", afterSeq: 0, limit: 5 });
    expect(calls.every((c) => c.actor === "human")).toBe(true);
  });

  it("refuses an agent reader before calling Core, and a Core without support", async () => {
    const calls: Call[] = [];
    const agent = { actor: { actorId: "agt_1", actorType: "agent" as const } };
    for (const argv of [
      ["session", "instruct", "ses_1", "--workspace", "ws_1", "--text", "x"],
      ["session", "grant", "ses_1", "--workspace", "ws_1", "--to", "hum_2"],
      ["session", "revoke", "ses_1", "--workspace", "ws_1"],
      ["session", "decide", "ses_1", "ains_1", "accept", "--workspace", "ws_1"],
      ["session", "instructions", "ses_1", "--workspace", "ws_1"],
    ]) {
      await expect(run(argv, { env: isolatedEnv(), core: core(calls), readerContext: agent })).rejects.toBeInstanceOf(ValidationError);
      await expect(run(argv, { env: isolatedEnv(), core: createFakeCoreClient(), readerContext: reader })).rejects.toThrow(/does not support session instructions/);
    }
    expect(calls).toEqual([]);
  });

  it("formats redacted history without text", () => {
    const out = formatInstructionList("ses_1", [{ id: "ains_1", seq: 1, status: "delivered", sender: { id: "h", name: "Grace" }, controlVersion: 1, createdAt: "t", expiresAt: "t", redacted: true }]);
    expect(out).toMatch(/\(text removed\)/);
  });

  it("calls the HTTP methods with the human token only", async () => {
    const seen: Array<{ method: string; token: string; params?: Record<string, unknown> }> = [];
    const http = createHttpCoreClient({
      baseUrl: "http://127.0.0.1:9", agentToken: AGENT, humanToken: HUMAN,
      call: async (request) => { seen.push(request); return {}; },
    });
    await http.instructAgentSession?.(reader, { workspaceId: "ws_1", sessionId: "ses_1", requestId: "r", text: "t" });
    await http.decideAgentSessionInstruction?.(reader, { workspaceId: "ws_1", sessionId: "ses_1", instructionId: "ains_1", decision: "accept" });
    await http.grantAgentSessionControl?.(reader, { workspaceId: "ws_1", sessionId: "ses_1", controllerHumanId: "hum_2" });
    await http.revokeAgentSessionControl?.(reader, { workspaceId: "ws_1", sessionId: "ses_1" });
    await http.listAgentSessionInstructions?.(reader, { workspaceId: "ws_1", sessionId: "ses_1" });
    expect(seen.map((call) => call.method)).toEqual([HTTP_METHODS.instruct, HTTP_METHODS.decide, HTTP_METHODS.grant, HTTP_METHODS.revoke, HTTP_METHODS.instructions]);
    expect(seen.every((call) => call.token === HUMAN)).toBe(true);
    expect(JSON.stringify(seen)).not.toContain(AGENT);
  });

  it("binds service methods when they exist and omits them otherwise", () => {
    const base = { reportAgentSessionRuntime() {}, registerAgentSession() {}, endAgentSession() {}, listAgentSessions() {} };
    const bare = createServiceCoreClient(base, { agent: reader, reader });
    expect(bare.instructAgentSession).toBeUndefined();
    const full = createServiceCoreClient({ ...base, instructAgentSession() {}, decideAgentSessionInstruction() {}, grantAgentSessionControl() {}, revokeAgentSessionControl() {}, listAgentSessionInstructions() {} }, { agent: reader, reader });
    for (const name of ["instructAgentSession", "decideAgentSessionInstruction", "grantAgentSessionControl", "revokeAgentSessionControl", "listAgentSessionInstructions"] as const) {
      expect(typeof full[name]).toBe("function");
    }
  });
});
