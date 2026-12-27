/**
 * Production CLI presentation for the chosen approval card, setup receipt,
 * and recorded work-history timeline. Fixture rendering only.
 */
import { describe, expect, it, vi } from "vitest";
import {
  APPROVAL_CONSEQUENCE,
  canOfferApprovalCard,
  renderApprovalCard,
  renderApprovalDecision,
} from "../../src/cli/approval-card.js";
import { formatAgentSetupReport } from "../../src/bootstrap/agent-setup.js";
import { formatWorkspaceWorkHistory } from "../../src/cli/work-history.js";
import { LiveStepTree, renderStepTree } from "../../src/cli/step-tree.js";
import { LiveSpinner, spinnerFrame } from "../../src/cli/spinner.js";
import { renderChoiceCard } from "../../src/cli/choice-card.js";
import type { ActionProposalView } from "../../src/service/service.js";
import type { WorkspaceChangesResult } from "../../src/cli/projections.js";
import type { CliTermCaps } from "../../src/cli/term.js";

const caps: CliTermCaps = {
  tty: false,
  stdinTty: false,
  color: false,
  motion: false,
  ascii: false,
  columns: 80,
  interactive: false,
};

const view: ActionProposalView = {
  proposal: {
    id: "ap_test_1",
    workspaceId: "ws_billing",
    kind: "ci.retry_verification",
    intentVersion: 1,
    target: {
      repositoryId: "123",
      repositoryName: "acme/api",
      workflowId: "456",
      runId: "789",
      commitSha: "a".repeat(40),
      expectedAttempt: 1,
    },
    executor: { actorType: "human", actorId: "hum_sergio" },
    intentDigest: "b".repeat(64),
    expiresAt: "2026-12-27T04:00:00Z",
    reason: "retry the failed verification",
    taskId: "tsk_1",
    findingIds: ["fnd_1"],
    artifactIds: [],
    sourceAuthorityRevision: "1",
    proposedBy: { actorType: "agent", actorId: "agt_codex" },
    status: "proposed",
    revision: 3,
    createdAt: "2026-12-26T00:00:00Z",
    updatedAt: "2026-12-26T00:00:00Z",
  },
};

describe("approval card", () => {
  it("shows the ACT-001 review fields and never offers Always allow", () => {
    const text = renderApprovalCard(view, caps, 0, { choices: true }).join("\n");
    expect(text).toContain("ap_test_1");
    expect(text).toContain("acme/api");
    expect(text).toContain("456");
    expect(text).toContain("789");
    expect(text).toContain("a".repeat(40));
    expect(text).toContain("hum_sergio");
    expect(text).toContain("b".repeat(64));
    expect(text).toContain("Leave unchanged");
    expect(text).toContain("Approve once");
    expect(text).toContain("Reject");
    expect(text.replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ")).toContain(APPROVAL_CONSEQUENCE);
    expect(text).not.toMatch(/always allow/i);
    expect(text).toContain("❯ Leave unchanged");
  });

  it("strips terminal controls from proposal text", () => {
    const hostile: ActionProposalView = {
      proposal: {
        ...view.proposal,
        reason: "retry\u001b[31m now",
        target: { ...view.proposal.target, repositoryName: "acme/\u001b[2Japi" },
      },
    };
    const text = renderApprovalCard(hostile, caps, 0, { choices: false }).join("\n");
    expect(text).not.toContain("\u001b[31m");
    expect(text).not.toContain("\u001b[2J");
    expect(text).toContain("retry now");
  });

  it("offers the interactive card only to a human TTY inspect of a proposed action", () => {
    expect(
      canOfferApprovalCard({
        mode: "human",
        actorType: "human",
        owner: true,
        status: "proposed",
        caps: { ...caps, tty: true, stdinTty: true, interactive: true },
      }),
    ).toBe(true);
    expect(
      canOfferApprovalCard({
        mode: "json",
        actorType: "human",
        owner: true,
        status: "proposed",
        caps: { ...caps, tty: true, stdinTty: true, interactive: true },
      }),
    ).toBe(false);
    expect(
      canOfferApprovalCard({
        mode: "human",
        actorType: "agent",
        owner: false,
        status: "proposed",
        caps: { ...caps, tty: true, stdinTty: true, interactive: true },
      }),
    ).toBe(false);
    expect(
      canOfferApprovalCard({
        mode: "human",
        actorType: "human",
        owner: false,
        status: "proposed",
        caps: { ...caps, tty: true, stdinTty: true, interactive: true },
      }),
    ).toBe(false);
  });

  it("keeps review provenance on a decided proposal and drops the approval title", () => {
    const decided: ActionProposalView = {
      proposal: {
        ...view.proposal,
        status: "approved",
        review: {
          actor: { actorType: "human", actorId: "hum_sergio" },
          decision: "approved",
          at: "2026-12-26T00:02:00Z",
          revision: 4,
          intentDigest: view.proposal.intentDigest,
        },
      },
    };
    const text = renderApprovalCard(decided, caps, 0, { choices: false }).join("\n");
    expect(text).toContain("Campfire · Action proposal");
    expect(text).not.toContain("Approval required");
    expect(text).toContain("approved");
    expect(text).toContain("hum_sergio");
    expect(text).toContain("Review");
  });

  it("keeps a leave-unchanged result explicit", () => {
    const text = renderApprovalDecision(
      { choice: "unchanged", reason: "Enter on Leave unchanged" },
      view.proposal,
      caps,
    ).join("\n");
    expect(text).toContain("Proposal unchanged");
  });
});

describe("step tree", () => {
  it("renders nested waiting and finished rows without starting agents", () => {
    const text = renderStepTree("Campfire setup", [
      { name: "profile", state: "done", detail: "Recorded Ada." },
      {
        name: "service",
        state: "run",
        detail: "Checking the local service.",
        children: [{ name: "health", state: "wait" }],
      },
    ], caps).join("\n");
    expect(text).toContain("Campfire setup");
    expect(text).toContain("✔ profile");
    expect(text).toContain("service");
    expect(text).toContain("waiting");
    expect(text).not.toMatch(/subagent|delegate/i);
  });

  it("uses a named spinner only while a step is running", () => {
    const running = renderStepTree("Campfire setup", [
      { name: "service", state: "run", detail: "Checking the local service.", spinner: "connecting" },
    ], { ...caps, motion: true, ascii: false }, { ms: 0 }).join("\n");
    expect(running).toContain(spinnerFrame("connecting", 0, { ascii: false, motion: true }));
    expect(spinnerFrame("connecting", 0, { ascii: false, motion: true })).toBe("●──○");
    expect(spinnerFrame("writing", 0, { ascii: false, motion: true })).toBe("█   ");
    expect(spinnerFrame("installing", 100, { ascii: false, motion: true })).toBe("▔▁▁▁");
    expect(spinnerFrame("reading", 0, { ascii: false, motion: true })).toBe("▬╍╍╍");
    const still = spinnerFrame("connecting", 400, { ascii: false, motion: false });
    expect(still).toBe(spinnerFrame("connecting", 0, { ascii: false, motion: false }));
    expect(spinnerFrame("connecting", 0, { ascii: true, motion: true })).toBe("..");
  });

  it("restores the cursor if a live wait is interrupted", () => {
    const writes: string[] = [];
    const stream = {
      write(chunk: string) {
        writes.push(String(chunk));
        return true;
      },
    } as NodeJS.WriteStream;
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    const spinner = new LiveSpinner("connecting", "Starting Campfire", stream, { ...caps, tty: true, motion: false });
    spinner.start();
    const interrupt = process.listeners("SIGINT").at(-1);
    interrupt?.("SIGINT");
    expect(writes.join("")).toContain("\x1b[?25h");
    expect(kill).toHaveBeenCalledWith(process.pid, "SIGINT");
    spinner.stop();
    kill.mockRestore();
  });
});

describe("connect choice card", () => {
  it("asks which harness to connect without offering Always allow", () => {
    const text = renderChoiceCard(
      "Campfire · Connect",
      "Which harness should I connect?",
      [
        { id: "codex", label: "Codex  installed" },
        { id: "opencode", label: "OpenCode" },
      ],
      0,
      caps,
    ).join("\n");
    expect(text).toContain("Which harness should I connect?");
    expect(text).toContain("Codex  installed");
    expect(text).toContain("OpenCode");
    expect(text).not.toMatch(/always allow/i);
  });
});

describe("setup step receipt", () => {
  it("renders compact setup steps without claiming a live session", () => {
    const text = formatAgentSetupReport({
      harness: "codex",
      ready: true,
      activation: "configured_no_agent_read",
      steps: [
        { id: "profile", status: "done", detail: "Recorded Ada." },
        { id: "connect", status: "skipped", detail: "Codex is already connected." },
        { id: "service", status: "done", detail: "Started Campfire in the background." },
      ],
      humanSteps: ["Restart or reload Codex so it loads Campfire's tools."],
      apiUrl: "http://127.0.0.1:9414",
      viewerUrl: "http://127.0.0.1:9415",
      configPath: "/tmp/config.toml",
    });
    expect(text).toContain("Campfire setup for Codex");
    expect(text).toMatch(/profile/);
    expect(text).toMatch(/connect/);
    expect(text).toContain("Recorded Ada.");
    expect(text).toContain("configured_no_agent_read");
    expect(text).not.toMatch(/ready to work|session registered/i);
  });
});

describe("work history", () => {
  it("overlays only recorded object ids and refuses Git-log language", () => {
    const result: WorkspaceChangesResult = {
      version: 1,
      kind: "workspace_changes",
      workspaceId: "ws_billing",
      toCursor: "ctr_2",
      truncated: false,
      items: [
        {
          id: "ctr_1",
          workspaceId: "ws_billing",
          actor: { actorType: "agent", actorId: "agt_codex" },
          action: "create",
          objectType: "finding",
          objectId: "fnd_1",
          payload: { summary: "Network step failed" },
          appendPosition: 1,
          createdAt: "2026-12-26T00:00:00Z",
        },
        {
          id: "ctr_2",
          workspaceId: "ws_billing",
          actor: { actorType: "human", actorId: "hum_sergio" },
          action: "create",
          objectType: "action_proposal",
          objectId: "ap_1",
          payload: { status: "proposed", revision: 1 },
          appendPosition: 2,
          createdAt: "2026-12-26T00:01:00Z",
        },
      ],
    };
    const text = formatWorkspaceWorkHistory(result, caps);
    expect(text).toContain("Campfire work history");
    expect(text).toContain("Not a Git log");
    expect(text).toContain("recorded  finding  fnd_1");
    expect(text).toContain("recorded  action_proposal  ap_1");
    expect(text).toContain("ctr_1");
    expect(text).toContain("ctr_2");
    expect(text).toContain("No relationship was inferred from commit-message similarity.");
    expect(text).not.toContain("git log");
  });
});
