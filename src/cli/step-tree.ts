/**
 * Human step tree for existing Campfire commands.
 *
 * The layout follows the cli-kit subagent tree: a titled root, nested rows,
 * a state mark, a detail column, and elapsed time. Spinner frames are the
 * cli-kit thinking frames. Campfire does not start or schedule agents here.
 *
 * Spinner frames and the tree layout are adapted from cli-kit.
 * Copyright (c) 2026 Ben Gordon. MIT license.
 * https://github.com/benjilx/cli-kit
 */
import { clip, dim, paint, type CliTermCaps } from "./term.js";

export type StepTreeState = "run" | "done" | "fail" | "wait" | "skip";

export interface StepTreeNode {
  name: string;
  state: StepTreeState;
  detail?: string;
  seconds?: number;
  children?: StepTreeNode[];
}

const SPIN = ["◌", "○", "◎", "◉", "●", "◉", "◎", "○"] as const;
const SPIN_MS = 120;
const GREEN = "#3DDC84";
const RED = "#FC6142";

function mark(state: StepTreeState, caps: CliTermCaps, ms: number, index: number): string {
  if (state === "done" || state === "skip") return paint(GREEN, caps.ascii ? "ok" : "✔", caps);
  if (state === "fail") return paint(RED, caps.ascii ? "!!" : "✖", caps);
  if (state === "wait") return dim(caps.ascii ? "." : "·", caps);
  if (!caps.motion || caps.ascii) return caps.ascii ? ".." : "◉";
  return SPIN[(Math.floor(ms / SPIN_MS) + index * 3) % SPIN.length]!;
}

function took(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < 60) return `${whole}s`;
  return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
}

interface FlatRow {
  node: StepTreeNode;
  prefix: string;
}

function flatten(nodes: readonly StepTreeNode[], bars: boolean[] = [], out: FlatRow[] = []): FlatRow[] {
  nodes.forEach((node, index) => {
    const last = index === nodes.length - 1;
    const prefix = `${bars.map((bar) => (bar ? "│ " : "  ")).join("")}${last ? "└─ " : "├─ "}`;
    out.push({ node, prefix: bars.length === 0 && nodes.length === 1 && node.children === undefined ? "" : prefix });
    if (node.children !== undefined && node.children.length > 0) flatten(node.children, [...bars, !last], out);
  });
  return out;
}

export function renderStepTree(
  title: string,
  nodes: readonly StepTreeNode[],
  caps: CliTermCaps,
  options: { ms?: number; seconds?: number } = {},
): string[] {
  const rows = flatten(nodes);
  const rootState: StepTreeState = rows.some((row) => row.node.state === "fail")
    ? "fail"
    : rows.length > 0 && rows.every((row) => row.node.state === "done" || row.node.state === "skip")
      ? "done"
      : "run";
  const ms = options.ms ?? 0;
  const width = Math.max(24, caps.columns);
  const lines = [`${mark(rootState, caps, ms, 0)} ${clip(title, width - 4)}`];
  rows.forEach((row, index) => {
    const state = row.node.state;
    const name = clip(row.node.name, 18);
    const detail = row.node.detail === undefined || row.node.detail === ""
      ? state === "wait" ? "waiting" : ""
      : row.node.detail;
    const time = row.node.seconds === undefined || state === "wait" ? "" : took(row.node.seconds);
    const left = `${dim(row.prefix, caps)}${mark(state, caps, ms, index + 1)} ${state === "wait" ? dim(name, caps) : name}`;
    const room = Math.max(8, width - 28 - time.length);
    lines.push(`${left}  ${dim(clip(detail, room), caps)}${time === "" ? "" : `  ${dim(time, caps)}`}`);
  });
  return lines;
}

export class LiveStepTree {
  private drawn = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private nodes: StepTreeNode[] = [];
  private readonly started = Date.now();

  constructor(
    private readonly title: string,
    private readonly stream: NodeJS.WriteStream,
    private readonly caps: CliTermCaps,
  ) {}

  start(nodes: readonly StepTreeNode[]): void {
    this.nodes = [...nodes];
    if (this.caps.tty) this.stream.write("\x1b[?25l");
    this.draw();
    if (this.caps.tty && this.caps.motion) {
      this.timer = setInterval(() => this.draw(), SPIN_MS);
    }
  }

  set(nodes: readonly StepTreeNode[]): void {
    this.nodes = [...nodes];
    this.draw();
  }

  stop(nodes?: readonly StepTreeNode[]): void {
    if (nodes !== undefined) this.nodes = [...nodes];
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.draw();
    if (this.caps.tty) this.stream.write("\x1b[?25h");
  }

  private draw(): void {
    const lines = renderStepTree(this.title, this.nodes, this.caps, {
      ms: Date.now() - this.started,
      seconds: (Date.now() - this.started) / 1000,
    });
    if (!this.caps.tty) {
      this.stream.write(`${lines.join("\n")}\n`);
      return;
    }
    if (this.drawn > 0) this.stream.write(`\x1b[${this.drawn}A`);
    for (const line of lines) this.stream.write(`\r\x1b[2K${line}\n`);
    this.drawn = lines.length;
  }
}
