/**
 * ACT-001 human approval card.
 *
 * Presentation over the existing ActionProposal review contract. The card
 * submits the displayed revision and digest through review_action. It never
 * offers Always allow, never invents a second approval object, and never
 * prompts a pipe, JSON caller, or agent credential.
 */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import type { ActionProposal } from "../domain/action-proposal.js";
import type { ActionProposalView } from "../service/service.js";
import {
  FrameWriter,
  bold,
  dim,
  glyph,
  hideCursor,
  paint,
  readCliTermCaps,
  showCursor,
  stripTerminalControls,
  wrapText,
  type CliTermCaps,
} from "./term.js";

export const APPROVAL_CONSEQUENCE =
  "Authorizes one retry of the failed jobs for this run and attempt. It is not merge, release, deploy, or proof the tests passed.";

export type ApprovalChoice = "unchanged" | "approve_once" | "reject";

export interface ApprovalCardDecision {
  choice: ApprovalChoice;
  reason: string;
}

const CHOICES: Array<{ id: ApprovalChoice; label: string }> = [
  { id: "unchanged", label: "Leave unchanged" },
  { id: "approve_once", label: "Approve once" },
  { id: "reject", label: "Reject" },
];

function clean(value: string): string {
  return stripTerminalControls(value);
}

function actorLabel(actor: { actorType: string; actorId: string }): string {
  return `${clean(actor.actorType)}:${clean(actor.actorId)}`;
}

export function canOfferApprovalCard(input: {
  mode: "human" | "json";
  actorType: "human" | "agent";
  owner: boolean;
  status: string;
  caps?: CliTermCaps;
}): boolean {
  const caps = input.caps ?? readCliTermCaps();
  return (
    input.mode === "human" &&
    input.actorType === "human" &&
    input.owner &&
    input.status === "proposed" &&
    caps.interactive
  );
}

export function renderApprovalCard(
  view: ActionProposalView,
  caps: CliTermCaps,
  selected: number,
  options: { choices: boolean; note?: string } = { choices: false },
): string[] {
  const proposal = view.proposal;
  const width = Math.max(40, Math.min(caps.columns, 88));
  const inner = width - 2;
  const edge = caps.ascii
    ? { tl: "+", tr: "+", bl: "+", br: "+", v: "|", h: "-" }
    : { tl: "╭", tr: "╮", bl: "╰", br: "╯", v: "│", h: "─" };
  const row = (text: string): string => {
    const body = ` ${text}`;
    const chars = [...body];
    const clipped = chars.length > inner ? `${chars.slice(0, inner - 1).join("")}…` : body;
    return `${edge.v}${clipped}${" ".repeat(Math.max(0, inner - [...clipped].length))}${edge.v}`;
  };
  const wrapRows = (text: string, indent = " "): string[] =>
    wrapText(text, inner - 2 - indent.length).map((line) => row(`${indent}${line}`));
  const fieldRows = (label: string, value: string): string[] => {
    const prefix = `${label.padEnd(11)}`;
    const room = Math.max(8, inner - 3 - prefix.length);
    const wrapped: string[] = [];
    for (const piece of wrapText(value, room)) {
      const chars = [...piece];
      if (chars.length <= room) {
        wrapped.push(piece);
        continue;
      }
      for (let i = 0; i < chars.length; i += room) wrapped.push(chars.slice(i, i + room).join(""));
    }
    return wrapped.map((line, index) => row(`${index === 0 ? prefix : " ".repeat(prefix.length)}${line}`));
  };
  const title = proposal.status === "proposed" ? " Campfire · Approval required " : " Campfire · Action proposal ";
  const top = `${edge.tl}${edge.h}${title}${edge.h.repeat(Math.max(0, inner - title.length - 1))}${edge.tr}`;
  const bottom = `${edge.bl}${edge.h.repeat(inner)}${edge.br}`;
  const lines = [
    top,
    row(`${actorLabel(proposal.proposedBy)} asks to retry one verification run`),
    row(""),
    ...fieldRows("Proposal", clean(proposal.id)),
    ...fieldRows("Workspace", clean(proposal.workspaceId)),
    ...fieldRows("Action", clean(proposal.kind)),
    ...fieldRows("Repo", clean(proposal.target.repositoryName)),
    ...fieldRows("Workflow", clean(proposal.target.workflowId)),
    ...fieldRows("Run", `${clean(proposal.target.runId)}  attempt ${String(proposal.target.expectedAttempt)}`),
    ...fieldRows("Commit", clean(proposal.target.commitSha)),
    ...fieldRows("Executor", actorLabel(proposal.executor)),
    ...fieldRows("Expires", clean(proposal.expiresAt)),
    ...fieldRows("Revision", String(proposal.revision)),
    ...fieldRows("Digest", clean(proposal.intentDigest)),
    ...fieldRows("Task", clean(proposal.taskId)),
    ...fieldRows("Findings", proposal.findingIds.map(clean).join(", ") || "(none)"),
    ...fieldRows("Artifacts", proposal.artifactIds.map(clean).join(", ") || "(none)"),
    ...fieldRows("Reason", clean(proposal.reason)),
    ...fieldRows("Status", clean(proposal.status)),
    ...(proposal.review === undefined
      ? []
      : fieldRows("Review", `${clean(proposal.review.decision)}  ${actorLabel(proposal.review.actor)}`)),
    ...(proposal.reservation === undefined
      ? []
      : fieldRows("Reserved", `${clean(proposal.reservation.reservationId)}  ${actorLabel(proposal.reservation.actor)}`)),
    row(""),
    ...wrapRows(APPROVAL_CONSEQUENCE),
    row(""),
  ];
  if (view.latestReceipt !== undefined) {
    lines.push(...fieldRows("Receipt", `${clean(view.latestReceipt.id)}  ${clean(view.latestReceipt.outcome)}`));
    lines.push(row(""));
  }
  if (options.choices) {
    CHOICES.forEach((choice, index) => {
      const mark = index === selected ? `${glyph("pick", caps)} ` : "  ";
      const label = index === selected ? bold(choice.label, caps) : dim(choice.label, caps);
      lines.push(row(`${mark}${label}`));
    });
    lines.push(row(""));
    lines.push(row(dim("Enter confirms the highlighted row. Default is Leave unchanged.", caps)));
  } else if (proposal.status === "proposed") {
    lines.push(...wrapRows("Review with campfire actions approve or reject, using this revision and digest."));
  }
  if (options.note !== undefined) {
    lines.push(row(""));
    lines.push(row(options.note));
  }
  lines.push(bottom);
  return lines;
}

export function renderApprovalDecision(decision: ApprovalCardDecision, proposal: ActionProposal, caps: CliTermCaps): string[] {
  if (decision.choice === "approve_once") {
    return [
      `${paint("#FC6142", glyph("ok", caps), caps)}  Approved once`,
      dim(`  ${clean(proposal.id)}  revision ${String(proposal.revision)}`, caps),
      dim("  A submission receipt is not proof the verification passed.", caps),
    ];
  }
  if (decision.choice === "reject") {
    return [
      `${glyph("fail", caps)}  Rejected`,
      dim(`  ${clean(proposal.id)}  ${clean(decision.reason)}`, caps),
    ];
  }
  return [
    dim("  Proposal unchanged", caps),
    dim(`  ${clean(decision.reason)}`, caps),
  ];
}

export function approvalRequestKey(proposalId: string, revision: number): string {
  return `cli-inspect-${clean(proposalId)}-${String(revision)}-${randomUUID()}`;
}

async function promptRejectReason(): Promise<string | undefined> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const raw = (await rl.question("Reject reason: ")).trim();
    return raw.length > 0 ? raw : undefined;
  } finally {
    rl.close();
  }
}

export async function runApprovalCard(
  view: ActionProposalView,
  caps: CliTermCaps = readCliTermCaps(),
): Promise<ApprovalCardDecision> {
  if (!caps.interactive) {
    process.stdout.write(`${renderApprovalCard(view, caps, 0, { choices: false }).join("\n")}\n`);
    return { choice: "unchanged", reason: "missing TTY" };
  }

  let selected = 0;
  const writer = new FrameWriter(process.stdout, caps);
  hideCursor(process.stdout, caps);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  const decision = await new Promise<ApprovalCardDecision>((resolve) => {
    let settled = false;
    let pendingEsc = "";
    const finish = (result: ApprovalCardDecision): void => {
      if (settled) return;
      settled = true;
      process.stdin.off("data", onData);
      process.stdout.off("resize", onResize);
      process.off("SIGINT", onSigInt);
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      showCursor(process.stdout);
      resolve(result);
    };
    const draw = (): void => {
      writer.write(renderApprovalCard(view, caps, selected, { choices: true }));
    };
    const onSigInt = (): void => {
      finish({ choice: "unchanged", reason: "Ctrl-C" });
    };
    const onData = (chunk: Buffer | string): void => {
      const key = pendingEsc + String(chunk);
      pendingEsc = "";
      if (key === "\u001b") {
        pendingEsc = key;
        setTimeout(() => {
          if (pendingEsc === "\u001b") {
            pendingEsc = "";
            finish({ choice: "unchanged", reason: "Escape" });
          }
        }, 40);
        return;
      }
      if (key === "\u0003") {
        finish({ choice: "unchanged", reason: "Ctrl-C" });
        return;
      }
      if (key === "\u001b[A" || key === "k") selected = Math.max(0, selected - 1);
      else if (key === "\u001b[B" || key === "j") selected = Math.min(CHOICES.length - 1, selected + 1);
      else if (key === "\r" || key === "\n") {
        const choice = CHOICES[selected]!;
        finish({
          choice: choice.id,
          reason: choice.id === "unchanged" ? "Enter on Leave unchanged" : choice.label,
        });
        return;
      }
      draw();
    };
    const onResize = (): void => draw();
    process.stdout.on("resize", onResize);
    process.stdin.on("data", onData);
    process.on("SIGINT", onSigInt);
    draw();
  });

  if (decision.choice !== "reject") return decision;
  const reason = await promptRejectReason();
  if (reason === undefined) {
    return { choice: "unchanged", reason: "Reject needs a reason" };
  }
  return { choice: "reject", reason };
}
