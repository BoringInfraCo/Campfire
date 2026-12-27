/**
 * Production CLI terminal helpers.
 *
 * No extra dependency. Color and motion stay off for pipes, JSON, CI, dumb
 * terminals, and reduced-motion settings. Presentation never changes identity,
 * authorization, or retrieved fields.
 */
import { stripTerminalControls } from "../presentation/work-console.js";

export { stripTerminalControls };

const CONTROL_SAFE = stripTerminalControls;

export interface CliTermCaps {
  tty: boolean;
  stdinTty: boolean;
  color: boolean;
  motion: boolean;
  ascii: boolean;
  columns: number;
  interactive: boolean;
}

export function readCliTermCaps(
  stdout: NodeJS.WriteStream = process.stdout,
  stdin: NodeJS.ReadStream = process.stdin,
  env: NodeJS.ProcessEnv = process.env,
): CliTermCaps {
  const ci = env.CI === "1" || env.CI === "true";
  const dumb = env.TERM === "dumb";
  const noninteractive = env.CAMPFIRE_NONINTERACTIVE === "1";
  const json = env.CAMPFIRE_OUTPUT === "json";
  const tty = stdout.isTTY === true && !ci && !dumb && !noninteractive && !json;
  const noColor = (env.NO_COLOR !== undefined && env.NO_COLOR !== "") || env.FORCE_COLOR === "0";
  const reduce = env.CAMPFIRE_REDUCE_MOTION === "1" || env.REDUCE_MOTION === "1";
  const stdinTty = stdin.isTTY === true;
  return {
    tty,
    stdinTty,
    color: tty && !noColor,
    motion: tty && !reduce,
    ascii: dumb || env.CAMPFIRE_ASCII === "1",
    columns: stdout.columns && stdout.columns > 0 ? stdout.columns : 80,
    interactive: tty && stdinTty,
  };
}

export function clip(value: string, width: number): string {
  const clean = CONTROL_SAFE(value);
  const chars = [...clean];
  if (chars.length <= width) return clean;
  if (width <= 1) return "…".slice(0, Math.max(0, width));
  return `${chars.slice(0, width - 1).join("")}…`;
}

export function wrapText(value: string, width: number): string[] {
  const words = CONTROL_SAFE(value).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current.length === 0 ? word : `${current} ${word}`;
    if ([...next].length > width) {
      if (current.length > 0) lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

export function paint(hex: string, text: string, caps: Pick<CliTermCaps, "color">): string {
  if (!caps.color) return text;
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `\x1b[38;2;${r};${g};${b}m${text}\x1b[0m`;
}

export function dim(text: string, caps: Pick<CliTermCaps, "color">): string {
  return caps.color ? `\x1b[2m${text}\x1b[0m` : text;
}

export function bold(text: string, caps: Pick<CliTermCaps, "color">): string {
  return caps.color ? `\x1b[1m${text}\x1b[0m` : text;
}

export function hideCursor(stream: NodeJS.WriteStream, caps: Pick<CliTermCaps, "tty">): void {
  if (caps.tty) stream.write("\x1b[?25l");
}

export function showCursor(stream: NodeJS.WriteStream): void {
  stream.write("\x1b[?25h");
}

export function glyph(kind: "ok" | "fail" | "run" | "todo" | "pick" | "skip", caps: Pick<CliTermCaps, "ascii">): string {
  if (caps.ascii) {
    if (kind === "ok") return "ok";
    if (kind === "fail") return "!!";
    if (kind === "run") return "..";
    if (kind === "todo") return "  ";
    if (kind === "skip") return "--";
    return ">";
  }
  if (kind === "ok") return "✓";
  if (kind === "fail") return "✖";
  if (kind === "run") return "◐";
  if (kind === "todo") return "○";
  if (kind === "skip") return "–";
  return "❯";
}

export class FrameWriter {
  private drawn = 0;
  constructor(
    private readonly stream: NodeJS.WriteStream,
    private readonly caps: Pick<CliTermCaps, "tty">,
  ) {}

  write(lines: readonly string[]): void {
    if (!this.caps.tty) {
      this.stream.write(`${lines.join("\n")}\n`);
      return;
    }
    if (this.drawn > 0) this.stream.write(`\x1b[${this.drawn}A`);
    for (const line of lines) {
      this.stream.write(`\r\x1b[2K${line}\n`);
    }
    this.drawn = lines.length;
  }
}
