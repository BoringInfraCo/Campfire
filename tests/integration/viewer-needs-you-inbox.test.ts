/**
 * Viewer Needs You inbox, presence chip, and session watch.
 * Deterministic vm checks of public/static app.js. Not a human observation.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const APP_JS = readFileSync(new URL("../../src/viewer/static/app.js", import.meta.url), "utf8");
const INDEX_HTML = readFileSync(new URL("../../src/viewer/static/index.html", import.meta.url), "utf8");
const PUBLIC_APP_JS = readFileSync(new URL("../../public/app.js", import.meta.url), "utf8");
const PUBLIC_INDEX_HTML = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");

function loadViewer(
  handler: (body: { method: string; params: Record<string, unknown> }) => Promise<unknown> | unknown,
  hash = "",
) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const elements: Record<string, { textContent: string; innerHTML: string; hidden: boolean; disabled: boolean; value: string }> = {};
  const element = (id: string) => {
    elements[id] ??= {
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      value: "",
      setAttribute() {},
      addEventListener() {},
      focus() {},
      getAttribute: () => null,
    } as { textContent: string; innerHTML: string; hidden: boolean; disabled: boolean; value: string };
    return elements[id];
  };
  const location = { hash };
  const sandbox: Record<string, unknown> = {
    document: {
      documentElement: { dataset: {} as Record<string, string> },
      getElementById: (id: string) => element(id),
      addEventListener() {},
      querySelectorAll: () => [],
      activeElement: null,
    },
    location,
    history: {
      replaceState(_state: unknown, _title: string, url: string) {
        location.hash = url.startsWith("#") ? url : `#${url.replace(/^.*#/, "")}`;
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    fetch: async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { method: string; params: Record<string, unknown> };
      calls.push(body);
      try {
        const result = await handler(body);
        return { json: async () => ({ ok: true, result }) };
      } catch (err) {
        const shaped = err as { error?: unknown; code?: unknown; message?: unknown } | null;
        const code =
          typeof shaped?.error === "string" ? shaped.error : typeof shaped?.code === "string" ? shaped.code : "Unauthorized";
        const message = typeof shaped?.message === "string" ? shaped.message : "request failed";
        return { json: async () => ({ ok: false, error: code, message }) };
      }
    },
    setInterval: () => 1,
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

describe("Viewer Needs You inbox, presence, and session watch", () => {
  it("keeps public and served Viewer scripts identical and updates the rail caveat", () => {
    expect(PUBLIC_APP_JS).toBe(APP_JS);
    expect(PUBLIC_INDEX_HTML).toBe(INDEX_HTML);
    expect(INDEX_HTML).toContain('id="presence-chip"');
    expect(INDEX_HTML).toContain("Presence appears only when a shared session is live.");
    expect(INDEX_HTML).not.toContain("Presence and running sessions are not inferred.");
    expect(INDEX_HTML).toContain('id="section-attention"');
    expect(INDEX_HTML).toContain("window.location.hash");
    expect(APP_JS).toContain("applyHashSection");
    expect(APP_JS).toContain('api("list_needs_you"');
    expect(APP_JS).toContain('api("list_workspace_presence"');
    expect(APP_JS).toContain('api("get_agent_session_watch"');
    expect(APP_JS).not.toMatch(/api\("(share_agent_session|unshare_agent_session|instruct_agent_session|add_message)"/);
  });

  it("opens the Needs You section from #attention and renders inbox rows plus the details pane", async () => {
    const { sandbox, elements } = loadViewer((body) => {
      if (body.method === "list_needs_you") {
        return {
          items: [
            {
              workspaceId: "ws_lab",
              workspaceName: "Lab",
              kind: "task",
              id: "task_blocked",
              summary: "Unblock the collector",
              status: "blocked",
              reason: "assigned_blocked_task",
            },
          ],
          nextCursor: null,
          truncated: false,
          workspacesRead: 2,
        };
      }
      if (body.method === "list_workspace_presence") {
        return { workspaceId: "ws_lab", people: [] };
      }
      return {};
    }, "#attention");
    expect(vm.runInContext("state.section", sandbox)).toBe("attention");
    vm.runInContext(
      `state.workspaceId = "ws_lab";
       state.workspaces = [{ id: "ws_lab", name: "Lab" }];
       state.perspective = "mine";`,
      sandbox,
    );
    await vm.runInContext(`refreshInboxAndPresence("ws_lab")`, sandbox);
    vm.runInContext("render()", sandbox);
    expect(elements["section-heading"]?.textContent).toBe("Needs You");
    expect(elements["needs-you"]?.innerHTML).toContain("Unblock the collector");
    expect(elements["detail-heading"]?.innerHTML).toContain("Unblock the collector");
    expect(elements["detail-heading"]?.innerHTML).toContain("task_blocked");
    expect(elements["source-view"]?.innerHTML).toContain("blocked");
  });

  it("keeps empty inbox copy honest when list_needs_you returns no rows", async () => {
    const { sandbox, elements } = loadViewer((body) => {
      if (body.method === "list_needs_you") {
        return { items: [], nextCursor: null, truncated: false, workspacesRead: 2 };
      }
      if (body.method === "list_workspace_presence") {
        return { workspaceId: "ws_lab", people: [] };
      }
      return {};
    });
    vm.runInContext(
      `state.workspaceId = "ws_lab";
       state.workspaces = [{ id: "ws_lab", name: "Lab" }];
       state.section = "attention";
       state.perspective = "mine";`,
      sandbox,
    );
    await vm.runInContext(`refreshInboxAndPresence("ws_lab")`, sandbox);
    vm.runInContext("render()", sandbox);
    expect(elements["needs-you"]?.innerHTML).toContain("No Needs You items in 2 readable workspaces.");
    expect(elements["needs-you"]?.innerHTML).toContain("An empty inbox is not a claim that all work is done.");
    expect(elements["needs-you"]?.innerHTML).not.toContain("all clear");
    expect(elements["presence-chip"]?.hidden).toBe(true);
  });

  it("renders inbox rows from list_needs_you, including shared sessions and no transcript rows", async () => {
    const { sandbox, elements } = loadViewer((body) => {
      if (body.method === "list_needs_you") {
        return {
          items: [
            {
              workspaceId: "ws_lab",
              workspaceName: "Lab",
              kind: "task",
              id: "task_blocked",
              summary: "Unblock the collector",
              status: "blocked",
              reason: "assigned_blocked_task",
            },
            {
              workspaceId: "ws_lab",
              workspaceName: "Lab",
              kind: "shared_session",
              id: "ses_live",
              sessionId: "ses_live",
              summary: "Watch the shared collector",
              watchState: "live",
            },
            {
              workspaceId: "ws_lab",
              workspaceName: "Lab",
              kind: "transcript",
              id: "tr_secret",
              summary: "do not show this transcript",
            },
          ],
          nextCursor: null,
          truncated: false,
          workspacesRead: 1,
        };
      }
      if (body.method === "list_workspace_presence") {
        return {
          workspaceId: "ws_lab",
          people: [
            { actorId: "hum_ana", name: "Ana", sessionId: "ses_live", watchState: "live" },
            { actorId: "hum_ben", name: "Ben", sessionId: "ses_old", watchState: "disconnected" },
          ],
        };
      }
      return {};
    });
    vm.runInContext(
      `state.workspaceId = "ws_lab";
       state.workspaces = [{ id: "ws_lab", name: "Lab" }];
       state.section = "attention";
       state.perspective = "mine";`,
      sandbox,
    );
    await vm.runInContext(`refreshInboxAndPresence("ws_lab")`, sandbox);
    vm.runInContext("render()", sandbox);
    expect(elements["needs-you"]?.innerHTML).toContain("Unblock the collector");
    expect(elements["needs-you"]?.innerHTML).toContain("Watch the shared collector");
    expect(elements["needs-you"]?.innerHTML).toContain("shared_session");
    expect(elements["needs-you"]?.innerHTML).not.toContain("do not show this transcript");
    expect(elements["needs-you"]?.innerHTML).not.toContain("tr_secret");
    expect(elements["presence-chip"]?.hidden).toBe(false);
    expect(elements["presence-chip"]?.textContent).toContain("Ana");
    expect(elements["presence-chip"]?.textContent).toContain("Shared live");
    expect(elements["presence-chip"]?.textContent).not.toContain("Ben");
    expect(elements["detail-heading"]?.innerHTML).toContain("Unblock the collector");
  });

  it("shows session watch details from Core watchState and never labels disconnected as live", async () => {
    const { sandbox, calls, elements } = loadViewer((body) => {
      if (body.method === "get_agent_session_watch") {
        return {
          serverTime: "2026-12-23T05:00:00.000Z",
          session: {
            id: "ses_watch",
            shared: true,
            human: { id: "hum_ana", name: "Ana" },
            agent: { id: "agt_rex", name: "Rex" },
            task: { id: "task_blocked", title: "Unblock the collector" },
            startedAt: "2026-12-23T04:00:00.000Z",
            watchState: "disconnected",
            runtime: { state: "unknown", expiresAt: "2026-12-23T04:03:00.000Z" },
          },
          activity: {
            items: [{ position: 1, type: "task.update", summary: "Marked blocked", createdAt: "2026-12-23T04:10:00.000Z" }],
            nextCursor: null,
          },
          instructions: { items: [{ id: "ins_1", text: "secret instruction" }], pending: 1 },
        };
      }
      return {};
    });
    vm.runInContext(`state.workspaceId = "ws_lab"; state.section = "attention";`, sandbox);
    await vm.runInContext(`selectRecord("shared_session", "ses_watch", "ws_lab")`, sandbox);
    expect(calls.map((row) => row.method)).toEqual(["get_agent_session_watch"]);
    expect(elements["detail-heading"]?.innerHTML).toContain("disconnected");
    expect(elements["detail-heading"]?.innerHTML).toContain("SHARED SESSION");
    expect(elements["detail-heading"]?.innerHTML).not.toMatch(/\blive\b/);
    expect(elements["source-view"]?.innerHTML).toContain("Ana");
    expect(elements["source-view"]?.innerHTML).toContain("Rex");
    expect(elements["source-view"]?.innerHTML).toContain("Unblock the collector");
    expect(elements["source-view"]?.innerHTML).toContain("Marked blocked");
    expect(elements["source-view"]?.innerHTML).toContain("no composer");
    expect(elements["source-view"]?.innerHTML).not.toContain("secret instruction");
    expect(elements["source-view"]?.innerHTML).not.toContain("<textarea");
    expect(vm.runInContext(`watchStateLabel("live", { expiresAt: "2000-01-01T00:00:00.000Z" })`, sandbox)).toBe("disconnected");
  });

  it("falls back to workspace attention and shared sessions when list_needs_you is absent", async () => {
    const { sandbox, calls, elements } = loadViewer((body) => {
      if (body.method === "list_needs_you" || body.method === "list_workspace_presence") {
        throw { error: "UnsupportedOperation", message: `Unknown method: ${body.method}` };
      }
      if (body.method === "get_workspace_attention") {
        return {
          workspaceId: "ws_lab",
          cues: [
            {
              id: "cue_1",
              audience: "you",
              reason: "assigned_blocked_task",
              subjectType: "task",
              subjectId: "task_blocked",
              summary: "Unblock the collector",
              relatedIds: [],
            },
          ],
          truncated: false,
          coverage: { completeUnderRules: true, perSource: [] },
        };
      }
      if (body.method === "list_agent_sessions") {
        return {
          workspaceId: "ws_lab",
          serverTime: "2026-12-23T05:00:00.000Z",
          sessions: [
            {
              id: "ses_shared",
              shared: true,
              humanId: "hum_ana",
              humanDisplayName: "Ana",
              agentDisplayName: "Rex",
              taskTitle: "Watch the shared collector",
              state: "running",
              expiresAt: "2099-01-01T00:00:00.000Z",
            },
            {
              id: "ses_private",
              shared: false,
              humanId: "hum_ana",
              humanDisplayName: "Ana",
              state: "running",
            },
          ],
          truncated: false,
        };
      }
      if (body.method === "get_agent_session_watch") {
        if (body.params.sessionId === "ses_private") throw new Error("SessionNotFound");
        return {
          session: {
            id: "ses_shared",
            shared: true,
            human: { id: "hum_ana", name: "Ana" },
            agent: { id: "agt_rex", name: "Rex" },
            task: { id: "task_blocked", title: "Watch the shared collector" },
            watchState: "live",
            runtime: { state: "running", expiresAt: "2099-01-01T00:00:00.000Z" },
          },
          activity: { items: [], nextCursor: null },
        };
      }
      return {};
    });
    vm.runInContext(
      `state.workspaceId = "ws_lab";
       state.workspaces = [{ id: "ws_lab", name: "Lab" }];
       state.section = "attention";
       state.perspective = "mine";`,
      sandbox,
    );
    await vm.runInContext(`refreshInboxAndPresence("ws_lab")`, sandbox);
    vm.runInContext("render()", sandbox);
    expect(calls.map((row) => row.method)).toContain("list_needs_you");
    expect(calls.map((row) => row.method)).toContain("get_workspace_attention");
    expect(calls.map((row) => row.method)).toContain("list_agent_sessions");
    expect(calls.map((row) => row.method)).toContain("get_agent_session_watch");
    expect(elements["needs-you"]?.innerHTML).toContain("Unblock the collector");
    expect(elements["needs-you"]?.innerHTML).toContain("Watch the shared collector");
    expect(elements["needs-you"]?.innerHTML).not.toContain("ses_private");
    expect(elements["presence-chip"]?.textContent).toContain("Ana");
    expect(vm.runInContext("state.inboxSource", sandbox)).toBe("fallback");
    expect(vm.runInContext("state.presenceSource", sandbox)).toBe("fallback");
    expect(elements["needs-you"]?.innerHTML).toContain("Inbox assembled from workspace attention and shared sessions.");
  });

  it("does not fall back when list_needs_you fails for a reason other than UnsupportedOperation", async () => {
    const { sandbox, calls, elements } = loadViewer((body) => {
      if (body.method === "list_needs_you" || body.method === "list_workspace_presence") {
        throw { error: "Unauthorized", message: "Viewer is read-only" };
      }
      if (body.method === "get_workspace_attention") {
        return { workspaceId: "ws_lab", cues: [], truncated: false, coverage: { completeUnderRules: true, perSource: [] } };
      }
      return {};
    });
    vm.runInContext(
      `state.workspaceId = "ws_lab";
       state.workspaces = [{ id: "ws_lab", name: "Lab" }];
       state.section = "attention";
       state.perspective = "mine";`,
      sandbox,
    );
    await vm.runInContext(`refreshInboxAndPresence("ws_lab")`, sandbox);
    vm.runInContext("render()", sandbox);
    expect(calls.map((row) => row.method)).not.toContain("get_workspace_attention");
    expect(vm.runInContext("state.inboxFailed", sandbox)).toBe(true);
    expect(vm.runInContext("state.inboxSource", sandbox)).not.toBe("fallback");
    expect(elements["needs-you"]?.innerHTML).not.toContain("Inbox assembled from workspace attention and shared sessions.");
    expect(elements["needs-you"]?.innerHTML).not.toContain("Unblock the collector");
    expect(elements["needs-you"]?.innerHTML).toContain(vm.runInContext("state.inboxFailureText", sandbox) as string);
    expect(vm.runInContext("state.inboxFailureText", sandbox) as string).not.toBe("Needs You inbox read failed.");
  });
});
