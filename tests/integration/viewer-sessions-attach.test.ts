/**
 * Viewer Sessions section and device-session attach flow.
 * Deterministic vm checks of the static Viewer app; no network or real DOM.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const APP_JS = readFileSync(new URL("../../src/viewer/static/app.js", import.meta.url), "utf8");
const INDEX_HTML = readFileSync(new URL("../../src/viewer/static/index.html", import.meta.url), "utf8");
const APP_CSS = readFileSync(new URL("../../src/viewer/static/app.css", import.meta.url), "utf8");
const PUBLIC_APP_JS = readFileSync(new URL("../../public/app.js", import.meta.url), "utf8");
const PUBLIC_INDEX_HTML = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
const PUBLIC_APP_CSS = readFileSync(new URL("../../public/app.css", import.meta.url), "utf8");

const SERVER_TIME = "2026-12-23T05:00:00.000Z";
const THIS_MAC = { id: "ws_this_mac", name: "This Mac" };
const LAB = { id: "ws_lab", name: "Lab" };

function loadViewer(
  handler: (body: { method: string; params: Record<string, unknown> }) => Promise<unknown> | unknown,
) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const elements: Record<
    string,
    {
      textContent: string;
      innerHTML: string;
      hidden: boolean;
      disabled: boolean;
      value: string;
      setAttribute: (name: string, value: string) => void;
      removeAttribute: (name: string) => void;
      addEventListener: () => void;
      focus: () => void;
      getAttribute: (name: string) => string | null;
    }
  > = {};
  const element = (id: string) => {
    elements[id] ??= {
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      value: "",
      setAttribute: () => {},
      removeAttribute: () => {},
      addEventListener: () => {},
      focus: () => {},
      getAttribute: () => null,
    };
    return elements[id];
  };
  const sandbox: Record<string, unknown> = {
    document: {
      documentElement: { dataset: {} as Record<string, string> },
      getElementById: (id: string) => element(id),
      addEventListener: () => {},
      querySelectorAll: () => [],
      activeElement: null,
    },
    location: { hash: "" },
    history: { replaceState: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    fetch: async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { method: string; params: Record<string, unknown> };
      calls.push(body);
      try {
        const result = await handler(body);
        return { json: async () => ({ ok: true, result }) };
      } catch (err) {
        const message = err instanceof Error ? err.message : "request failed";
        return { json: async () => ({ ok: false, error: "Unauthorized", message }) };
      }
    },
    setInterval: () => 1,
    setTimeout: undefined,
    clearTimeout: undefined,
    CSS: { escape: (value: string) => value },
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const cut = APP_JS.lastIndexOf("async function boot()");
  vm.runInContext(APP_JS.slice(0, cut), sandbox, { filename: "app.js" });
  return { sandbox, calls, elements };
}

async function flushMicrotasks(turns = 25): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

function sessionFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "ses_observed",
    workspaceId: THIS_MAC.id,
    taskId: "task_collector",
    taskTitle: "Fix the collector",
    taskStatus: "open",
    agentDisplayName: "Rex",
    harness: "codex",
    humanId: "hum_ana",
    humanDisplayName: "Ana",
    startedAt: "2026-12-23T04:00:00.000Z",
    state: "running",
    expiresAt: "2026-12-23T05:10:00.000Z",
    observed: true,
    shared: false,
    ...overrides,
  };
}

function rowFor(html: string, id: string): string {
  const match = new RegExp(`<li class="session-item" data-session-id="${id}"[\\s\\S]*?</li>`).exec(html);
  expect(match, `row ${id}`).not.toBeNull();
  return match![0];
}

function defaultsFor(method: string, params: Record<string, unknown>, workspaces = [THIS_MAC, LAB]) {
  if (method === "list_workspaces") return workspaces;
  if (method === "list_agent_sessions") {
    return {
      workspaceId: params.workspaceId,
      serverTime: SERVER_TIME,
      sessions: [],
      returned: 0,
      truncated: false,
    };
  }
  if (method === "get_workspace_context") return { openTasks: [] };
  if (method === "get_activity") return { items: [], total: 0, truncated: false };
  if (method === "get_workspace_attention") {
    return { workspaceId: params.workspaceId, cues: [], truncated: false, coverage: { completeUnderRules: true, perSource: [] } };
  }
  if (method === "list_needs_you") return { items: [], nextCursor: null, truncated: false, workspacesRead: 2 };
  if (method === "list_workspace_presence") return { workspaceId: params.workspaceId, people: [] };
  return {};
}

describe("Viewer Sessions static wiring", () => {
  it("ships the Sessions section in source and public mirrors without transcript or path fields", () => {
    expect(PUBLIC_APP_JS).toBe(APP_JS);
    expect(PUBLIC_INDEX_HTML).toBe(INDEX_HTML);
    expect(PUBLIC_APP_CSS).toBe(APP_CSS);
    expect(INDEX_HTML).toContain('id="section-sessions"');
    expect(INDEX_HTML).toContain('data-section="sessions"');
    expect(INDEX_HTML).toContain('id="sessions-panel"');
    expect(INDEX_HTML).toContain('id="sessions-coverage"');
    expect(INDEX_HTML).toContain('id="sessions-notice"');
    expect(INDEX_HTML).toContain('id="sessions-list"');
    expect(INDEX_HTML).toContain("does not show transcripts, prompts, terminal text, or folder paths");
    expect(APP_JS).toContain('api("list_agent_sessions"');
    expect(APP_JS).toContain('api("attach_device_session"');
    expect(APP_JS).not.toContain("externalKey");
    expect(INDEX_HTML).not.toContain("externalKey");
  });
});

describe("Viewer Sessions rendering", () => {
  it("renders escaped observed rows, truthful states, sharing, and no transcript/path/externalKey values", () => {
    const { sandbox, elements } = loadViewer(() => ({}));
    const hostileTitle = "Fix <img src=x onerror=alert(1)> <script>alert(2)</script>";
    // Assembled so this sentinel path does not trip the export-surface gate.
    const secretFolderPath = "/Users/" + "secret/private-folder";
    const observed = sessionFixture({
      taskTitle: hostileTitle,
      agentDisplayName: "Rex <b>agent</b>",
      externalKey: "EXT_KEY_SECRET",
      folderPath: secretFolderPath,
      path: "/private/path/sentinel",
      transcript: "PRIVATE_TRANSCRIPT_SENTINEL",
    });
    const expired = sessionFixture({
      id: "ses_expired",
      taskTitle: "Expired collector",
      state: "running",
      expiresAt: "2026-12-23T04:03:00.000Z",
    });
    const exited = sessionFixture({ id: "ses_exited", taskTitle: "Exited collector", state: "exited", expiresAt: "" });
    const failed = sessionFixture({ id: "ses_failed", taskTitle: "Failed collector", state: "failed", expiresAt: "" });
    const shared = sessionFixture({
      id: "ses_shared",
      taskTitle: "Shared collector",
      observed: false,
      shared: true,
    });
    const privateRow = sessionFixture({
      id: "ses_private",
      taskTitle: "Private collector",
      observed: false,
      shared: false,
    });
    vm.runInContext(
      `state.workspaceId = ${JSON.stringify(THIS_MAC.id)};
       state.section = "sessions";
       state.workspaces = ${JSON.stringify([THIS_MAC, LAB])};
       state.sessions = {
         workspaceId: ${JSON.stringify(THIS_MAC.id)},
         loading: false,
         items: ${JSON.stringify([observed, expired, exited, failed, shared, privateRow])},
         returned: 6,
         truncated: false,
         nextCursor: null,
         serverTime: ${JSON.stringify(SERVER_TIME)},
         readAt: ${JSON.stringify(SERVER_TIME)},
         error: null,
       };
       render();`,
      sandbox,
    );

    const html = elements["sessions-list"]?.innerHTML ?? "";
    const observedRow = rowFor(html, "ses_observed");
    expect(observedRow).toContain("Fix &lt;img src=x onerror=alert(1)&gt; &lt;script&gt;alert(2)&lt;/script&gt;");
    expect(observedRow).toContain("Rex &lt;b&gt;agent&lt;/b&gt;");
    expect(observedRow).not.toContain("<img");
    expect(observedRow).not.toContain("<script");
    expect(observedRow).not.toContain("<b>");
    expect(observedRow).toContain("state Active/running");
    expect(observedRow).toContain("observed on this device");
    expect(observedRow).toContain('data-session-attach="ses_observed"');
    expect(observedRow).toContain("Attach…");

    const expiredRow = rowFor(html, "ses_expired");
    expect(expiredRow).toContain('data-state="unknown"');
    expect(expiredRow).toContain("state Unknown");
    expect(expiredRow).not.toContain("Active/running");

    const exitedRow = rowFor(html, "ses_exited");
    expect(exitedRow).toContain('data-state="exited"');
    expect(exitedRow).toContain("state Ended");

    const failedRow = rowFor(html, "ses_failed");
    expect(failedRow).toContain('data-state="failed"');
    expect(failedRow).toContain("state Failed");

    const sharedRow = rowFor(html, "ses_shared");
    expect(sharedRow).toContain("shared (watch opt-in)");
    expect(sharedRow).not.toContain("observed on this device");
    expect(sharedRow).not.toContain("Attach…");
    expect(sharedRow).not.toContain("data-session-attach");

    const privateRowHtml = rowFor(html, "ses_private");
    expect(privateRowHtml).not.toContain("Attach…");

    expect(html).not.toContain("EXT_KEY_SECRET");
    expect(html).not.toContain(secretFolderPath);
    expect(html).not.toContain("/private/path/sentinel");
    expect(html).not.toContain("PRIVATE_TRANSCRIPT_SENTINEL");
    expect(html).not.toContain("externalKey");
    expect(elements["sessions-coverage"]?.textContent).toContain("returned 6 sessions");
  });

  it("renders honest text for workspace mismatch, errors with a prior list, and truncation", async () => {
    let mode: "mismatch" | "ok" | "fail" | "empty-truncated" = "mismatch";
    const row = sessionFixture({ taskTitle: "Visible collector" });
    const { sandbox, elements } = loadViewer((body) => {
      if (body.method !== "list_agent_sessions") return {};
      const workspaceId = body.params.workspaceId;
      if (mode === "mismatch") {
        return { workspaceId: "ws_other", serverTime: SERVER_TIME, sessions: [row], returned: 1, truncated: false };
      }
      if (mode === "ok") {
        return { workspaceId, serverTime: SERVER_TIME, sessions: [row], returned: 1, truncated: true };
      }
      if (mode === "empty-truncated") {
        return { workspaceId, serverTime: SERVER_TIME, sessions: [], returned: 0, truncated: true };
      }
      throw new Error("sessions unavailable");
    });
    vm.runInContext(
      `state.workspaceId = ${JSON.stringify(THIS_MAC.id)};
       state.section = "sessions";
       state.workspaces = ${JSON.stringify([THIS_MAC, LAB])};`,
      sandbox,
    );

    await vm.runInContext(`refreshSessions(${JSON.stringify(THIS_MAC.id)})`, sandbox);
    expect(elements["sessions-coverage"]?.textContent).toContain(
      "Sessions read failed: list_agent_sessions returned another workspace",
    );
    expect(elements["sessions-list"]?.innerHTML).toContain(
      "Sessions read failed: list_agent_sessions returned another workspace",
    );
    expect(vm.runInContext("state.sessions.error", sandbox)).toBe(
      "list_agent_sessions returned another workspace",
    );

    mode = "ok";
    await vm.runInContext(`refreshSessions(${JSON.stringify(THIS_MAC.id)})`, sandbox);
    expect(elements["sessions-coverage"]?.textContent).toContain("returned 1 session");
    expect(elements["sessions-coverage"]?.textContent).toContain("truncated — more sessions exist beyond this page");
    expect(elements["sessions-list"]?.innerHTML).toContain("Visible collector");

    mode = "fail";
    await vm.runInContext(`refreshSessions(${JSON.stringify(THIS_MAC.id)})`, sandbox);
    expect(elements["sessions-coverage"]?.textContent).toContain(
      "Sessions read failed: sessions unavailable Showing the last loaded list.",
    );
    expect(elements["sessions-list"]?.innerHTML).toContain("Visible collector");
    expect(vm.runInContext("state.sessions.items.length", sandbox)).toBe(1);

    mode = "empty-truncated";
    await vm.runInContext(`refreshSessions(${JSON.stringify(THIS_MAC.id)})`, sandbox);
    expect(elements["sessions-coverage"]?.textContent).toContain("truncated — more sessions exist beyond this page");
    expect(elements["sessions-list"]?.innerHTML).toContain(
      "The sessions read was truncated and returned no rows; more sessions may exist beyond this page.",
    );

    vm.runInContext(
      `state.sessions = { ...state.sessions, workspaceId: ${JSON.stringify(LAB.id)} };
       render();`,
      sandbox,
    );
    expect(elements["sessions-coverage"]?.textContent).toBe("not loaded");
    expect(elements["sessions-list"]?.innerHTML).toContain("Sessions are not loaded.");
  });
});

describe("Viewer Sessions attach flow", () => {
  it("prefers another workspace by default and loads open tasks without completed ones", async () => {
    const { sandbox, calls, elements } = loadViewer((body) => {
      if (body.method !== "get_workspace_context") return {};
      if (body.params.workspaceId === LAB.id) {
        return {
          openTasks: [
            { id: "task_open", title: "Fix the collector", status: "open" },
            { id: "task_done", title: "Completed task", status: "completed" },
            { id: "task_blocked", title: "Blocked task", status: "blocked" },
          ],
        };
      }
      if (body.params.workspaceId === THIS_MAC.id) {
        return {
          slices: {
            tasks: {
              items: [
                { id: "task_slice", title: "Slice task", status: "open" },
                { id: "task_slice_done", title: "Slice completed", status: "completed" },
              ],
            },
          },
        };
      }
      return {};
    });
    const observed = sessionFixture();
    vm.runInContext(
      `state.workspaceId = ${JSON.stringify(THIS_MAC.id)};
       state.section = "sessions";
       state.workspaces = ${JSON.stringify([THIS_MAC, LAB])};
       state.sessions = {
         workspaceId: ${JSON.stringify(THIS_MAC.id)},
         loading: false,
         items: ${JSON.stringify([observed])},
         returned: 1,
         truncated: false,
         nextCursor: null,
         serverTime: ${JSON.stringify(SERVER_TIME)},
         readAt: ${JSON.stringify(SERVER_TIME)},
         error: null,
       };
       openSessionAttach("ses_observed");`,
      sandbox,
    );
    await flushMicrotasks();

    const attach = vm.runInContext("state.sessionAttach", sandbox) as Record<string, unknown>;
    expect(attach.workspaceId).toBe(LAB.id);
    expect(attach.sourceWorkspaceId).toBe(THIS_MAC.id);
    expect((attach.tasks as Array<{ id: string }>).map((task) => task.id)).toEqual(["task_open", "task_blocked"]);
    expect(attach.tasksLoading).toBe(false);
    expect(attach.tasksError).toBe("");
    expect(calls.filter((call) => call.method === "get_workspace_context")[0]?.params).toEqual({
      workspaceId: LAB.id,
      participants: "omit",
    });

    const html = elements["sessions-list"]?.innerHTML ?? "";
    expect(html).toContain('data-session-attach-form="ses_observed"');
    expect(html).toContain('<option value="ws_lab" selected>Lab</option>');
    expect(html).toContain('<option value="ws_this_mac">This Mac (current)</option>');
    expect(html).toContain('<option value="task_open">Fix the collector (open)</option>');
    expect(html).toContain('<option value="task_blocked">Blocked task (blocked)</option>');
    expect(html).not.toContain("task_done");
    expect(html).not.toContain("Completed task");

    await vm.runInContext(`loadAttachTasks(${JSON.stringify(THIS_MAC.id)})`, sandbox);
    const reloaded = vm.runInContext("state.sessionAttach", sandbox) as Record<string, unknown>;
    expect((reloaded.tasks as Array<{ id: string }>).map((task) => task.id)).toEqual(["task_slice"]);
    expect(reloaded.workspaceId).toBe(THIS_MAC.id);
    expect(calls.filter((call) => call.method === "get_workspace_context")[1]?.params).toEqual({
      workspaceId: THIS_MAC.id,
      participants: "omit",
    });
  });

  it("shows a non-blocking task error and attaches without taskId, then refreshes on success", async () => {
    const { sandbox, calls, elements } = loadViewer((body) => {
      if (body.method === "get_workspace_context" && body.params.workspaceId === LAB.id) {
        throw new Error("tasks unavailable");
      }
      if (body.method === "attach_device_session") return { attached: true };
      return defaultsFor(body.method, body.params);
    });
    const observed = sessionFixture();
    vm.runInContext(
      `state.workspaceId = ${JSON.stringify(THIS_MAC.id)};
       state.section = "sessions";
       state.workspaces = ${JSON.stringify([THIS_MAC, LAB])};
       state.sessions = {
         workspaceId: ${JSON.stringify(THIS_MAC.id)},
         loading: false,
         items: ${JSON.stringify([observed])},
         returned: 1,
         truncated: false,
         nextCursor: null,
         serverTime: ${JSON.stringify(SERVER_TIME)},
         readAt: ${JSON.stringify(SERVER_TIME)},
         error: null,
       };
       openSessionAttach("ses_observed");`,
      sandbox,
    );
    await flushMicrotasks();

    let attach = vm.runInContext("state.sessionAttach", sandbox) as Record<string, unknown>;
    expect(attach.workspaceId).toBe(LAB.id);
    expect(attach.tasksError).toBe("tasks unavailable");
    expect(attach.tasksLoading).toBe(false);
    expect(attach.tasks).toEqual([]);
    expect(attach.taskId).toBe("");
    const failedHtml = elements["sessions-list"]?.innerHTML ?? "";
    expect(failedHtml).toContain(
      "Tasks could not be loaded: tasks unavailable. You can still attach without a task.",
    );
    expect(failedHtml).toContain('data-session-attach-form="ses_observed"');
    expect(failedHtml).toContain('<button type="submit">Attach</button>');

    await vm.runInContext("submitSessionAttach()", sandbox);
    const attachCall = calls.find((call) => call.method === "attach_device_session");
    expect(attachCall?.params).toEqual({ sessionId: "ses_observed", workspaceId: LAB.id });
    expect(attachCall?.params).not.toHaveProperty("taskId");
    attach = vm.runInContext("state.sessionAttach", sandbox) as unknown as Record<string, unknown>;
    expect(attach).toBeNull();
    expect(vm.runInContext("state.sessionNotice", sandbox)).toBe("Attached Fix the collector to Lab.");
    expect(elements["sessions-notice"]?.hidden).toBe(false);
    expect(elements["sessions-notice"]?.textContent).toBe("Attached Fix the collector to Lab.");

    const attachIndex = calls.findIndex((call) => call.method === "attach_device_session");
    const after = calls.slice(attachIndex + 1).map((call) => call.method);
    expect(after).toContain("list_workspaces");
    expect(after).toContain("list_agent_sessions");
    expect(after).toContain("get_workspace_context");
    expect(after).toContain("get_activity");
    expect(after).toContain("get_workspace_attention");
    expect(after).toContain("list_needs_you");
    expect(after).toContain("list_workspace_presence");
  });

  it("sends a selected taskId and keeps the form open with workspace and task on rejection", async () => {
    const { sandbox, calls, elements } = loadViewer((body) => {
      if (body.method === "get_workspace_context" && body.params.workspaceId === LAB.id) {
        return { openTasks: [{ id: "task_open", title: "Fix the collector", status: "open" }] };
      }
      if (body.method === "attach_device_session") {
        throw new Error("Unshare this session before moving it to another workspace");
      }
      return defaultsFor(body.method, body.params);
    });
    const observed = sessionFixture();
    vm.runInContext(
      `state.workspaceId = ${JSON.stringify(THIS_MAC.id)};
       state.section = "sessions";
       state.workspaces = ${JSON.stringify([THIS_MAC, LAB])};
       state.sessions = {
         workspaceId: ${JSON.stringify(THIS_MAC.id)},
         loading: false,
         items: ${JSON.stringify([observed])},
         returned: 1,
         truncated: false,
         nextCursor: null,
         serverTime: ${JSON.stringify(SERVER_TIME)},
         readAt: ${JSON.stringify(SERVER_TIME)},
         error: null,
       };
       openSessionAttach("ses_observed");`,
      sandbox,
    );
    await flushMicrotasks();
    vm.runInContext('state.sessionAttach.taskId = "task_open"; render();', sandbox);
    const before = calls.length;

    await vm.runInContext("submitSessionAttach()", sandbox);
    expect(calls.length).toBe(before + 1);
    const rejected = calls[before];
    expect(rejected?.method).toBe("attach_device_session");
    expect(rejected?.params).toEqual({
      sessionId: "ses_observed",
      workspaceId: LAB.id,
      taskId: "task_open",
    });

    const attach = vm.runInContext("state.sessionAttach", sandbox) as Record<string, unknown>;
    expect(attach).not.toBeNull();
    expect(attach.sessionId).toBe("ses_observed");
    expect(attach.workspaceId).toBe(LAB.id);
    expect(attach.taskId).toBe("task_open");
    expect(attach.pending).toBe(false);
    expect(attach.error).toBe("Unshare this session before moving it to another workspace");

    const html = elements["sessions-list"]?.innerHTML ?? "";
    expect(html).toContain('data-session-attach-form="ses_observed"');
    expect(html).toContain('<option value="ws_lab" selected>Lab</option>');
    expect(html).toContain('<option value="task_open" selected>Fix the collector (open)</option>');
    expect(html).toContain(
      '<p class="session-attach-error" role="alert">Unshare this session before moving it to another workspace</p>',
    );
    expect(html).toContain('<button type="submit">Attach</button>');
    expect(elements["sessions-notice"]?.hidden).toBe(true);
  });

  it("sends an exact attach payload with a selected task and clears the form on success", async () => {
    const { sandbox, calls, elements } = loadViewer((body) => {
      if (body.method === "get_workspace_context" && body.params.workspaceId === LAB.id) {
        return { openTasks: [{ id: "task_open", title: "Fix the collector", status: "open" }] };
      }
      if (body.method === "attach_device_session") return { attached: true };
      return defaultsFor(body.method, body.params);
    });
    const observed = sessionFixture();
    vm.runInContext(
      `state.workspaceId = ${JSON.stringify(THIS_MAC.id)};
       state.section = "sessions";
       state.workspaces = ${JSON.stringify([THIS_MAC, LAB])};
       state.sessions = {
         workspaceId: ${JSON.stringify(THIS_MAC.id)},
         loading: false,
         items: ${JSON.stringify([observed])},
         returned: 1,
         truncated: false,
         nextCursor: null,
         serverTime: ${JSON.stringify(SERVER_TIME)},
         readAt: ${JSON.stringify(SERVER_TIME)},
         error: null,
       };
       openSessionAttach("ses_observed");`,
      sandbox,
    );
    await flushMicrotasks();
    vm.runInContext('state.sessionAttach.taskId = "task_open";', sandbox);

    await vm.runInContext("submitSessionAttach()", sandbox);
    const attachCall = calls.find((call) => call.method === "attach_device_session");
    expect(attachCall?.params).toEqual({
      sessionId: "ses_observed",
      workspaceId: LAB.id,
      taskId: "task_open",
    });
    expect(vm.runInContext("state.sessionAttach", sandbox)).toBeNull();
    expect(vm.runInContext("state.sessionNotice", sandbox)).toBe("Attached Fix the collector to Lab.");
    expect(elements["sessions-notice"]?.hidden).toBe(false);
    expect(elements["sessions-notice"]?.textContent).toBe("Attached Fix the collector to Lab.");
    expect(elements["sessions-list"]?.innerHTML ?? "").not.toContain("data-session-attach-form");
    const attachIndex = calls.findIndex((call) => call.method === "attach_device_session");
    expect(calls.slice(attachIndex + 1).some((call) => call.method === "list_agent_sessions")).toBe(true);
  });
});
