/**
 * Human step tree for existing Campfire commands.
 *
 * The layout follows the cli-kit subagent tree: a titled root, nested rows,
 * a state mark, a detail column, and elapsed time. Running rows use a named
 * cli-kit spinner. Campfire does not start or schedule agents here.
 *
 * Spinner frames and the tree layout are adapted from cli-kit.
 * Copyright (c) 2026 Ben Gordon
 * https://github.com/benjilx/cli-kit
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { spinnerFrame, watchInterrupt, type SpinnerName } from "./spinner.js";
import { clip, dim, paint, type CliTermCaps } from "./term.js";

export type StepTreeState = "run" | "done" | "fail" | "wait" | "skip";

export interface StepTreeNode {
  name: string;
  state: StepTreeState;
  detail?: string;
  seconds?: number;
  spinner?: SpinnerName;
  children?: StepTreeNode[];
}

const SPIN_MS = 100;
const GREEN = "#3DDC84";
const RED = "#FC6142";

function mark(state: StepTreeState, caps: CliTermCaps, ms: number, spinner: SpinnerName = "thinking"): string {
  if (state === "done" || state === "skip") return paint(GREEN, caps.ascii ? "ok" : "✔", caps);
  if (state === "fail") return paint(RED, caps.ascii ? "!!" : "✖", caps);
  if (state === "wait") return dim(caps.ascii ? "." : "·", caps);
  return spinnerFrame(spinner, ms, caps);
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
  const lines = [`${mark(rootState, caps, ms)} ${clip(title, width - 4)}`];
  rows.forEach((row) => {
    const state = row.node.state;
    const name = clip(row.node.name, 18);
    const detail = row.node.detail === undefined || row.node.detail === ""
      ? state === "wait" ? "waiting" : ""
      : row.node.detail;
    const time = row.node.seconds === undefined || state === "wait" ? "" : took(row.node.seconds);
    const left = `${dim(row.prefix, caps)}${mark(state, caps, ms, row.node.spinner)} ${state === "wait" ? dim(name, caps) : name}`;
    const room = Math.max(8, width - 28 - time.length);
    lines.push(`${left}  ${dim(clip(detail, room), caps)}${time === "" ? "" : `  ${dim(time, caps)}`}`);
  });
  return lines;
}

export class LiveStepTree {
  private drawn = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private unwatch: (() => void) | undefined;
  private stopped = false;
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
    if (this.caps.tty) this.unwatch = watchInterrupt(() => this.stop());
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
    this.unwatch?.();
    this.unwatch = undefined;
    if (this.stopped) return;
    this.stopped = true;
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
