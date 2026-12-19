/**
 * The opening ceremony. Draw every row, sweep the flame once, then hold the
 * still frame. Cursor motion stays inside this player. JSON, pipes, CI, dumb
 * terminals, and a terminal too small for the frame keep the plain wordmark.
 *
 * Color falls back in order: truecolor, 256-color, 16-color dimming, then
 * no SGR. Theme comes from CAMPFIRE_THEME or COLORFGBG.
 */
import { wordmark } from "../ui.js";
import { ashGlyph } from "./ash.js";
import { sweepEmber } from "./ember.js";
import { loadCampfireMark, type MarkPixel } from "./mark.js";

const MARK = loadCampfireMark();
const MARK_LEFT = 8;
const MARK_TOP = 1;
const MARK_SCALE_X = 2;

export const FLAME_COLUMNS = 62;
export const FLAME_ROWS = MARK_TOP + MARK.height + 1;
export const DRAW_FRAME_MS = 48;
export const SHIMMER_FRAME_MS = 72;
export const SHIMMER_FRAMES = 18;

const SGR16: Record<string, string> = {
  "#FC6142": "91",
  "#FF9A82": "91",
  "#D9442E": "31",
  "#FFB347": "93",
  "#FFD166": "93",
  "#FDECC4": "97",
  "#83C9DA": "96",
  "#FCE0EF": "95",
  "#F9B2D7": "95",
  "#2A160A": "90",
  "#6B3E1A": "33",
  "#825022": "33",
  "#4A2A12": "90",
  "#1A0C06": "90",
};

const WORD = "campfire";
const TAGLINE = "the shared workspace for people and their agents";
const WORD_ROW = MARK_TOP + MARK.height - 3;
const WORD_COL = MARK_LEFT + MARK.width * MARK_SCALE_X + 2;

export type FlamePresentation = "animate" | "still" | "off";
export type FlameColor = "none" | "16" | "256" | "truecolor";
export type FlameThemeName = "dark" | "light";
export type FlamePhase = "draw" | "shimmer" | "settled";

export interface FlameState {
  phase: FlamePhase;
  /** How many terminal rows have been revealed. Draw paints this solid. */
  revealed: number;
  tick: number;
}

export interface FlameDecision {
  presentation: FlamePresentation;
  theme: FlameThemeName;
  color: FlameColor;
}

export interface FlameStream {
  write(chunk: string): void;
  columns?: number;
  rows?: number;
}

interface FrameOptions {
  theme: FlameThemeName;
  color: FlameColor;
}

interface Cell {
  ch: string;
  hex: string | null;
  key: string | null;
  bold: boolean;
  dim: boolean;
  shimmer: boolean;
}

export class FlameInterrupted extends Error {
  constructor() {
    super("Flame intro interrupted");
    this.name = "FlameInterrupted";
  }
}

export function initialFlameState(): FlameState {
  return { phase: "draw", revealed: 0, tick: 0 };
}

export function settledFlameState(): FlameState {
  return { phase: "settled", revealed: FLAME_ROWS, tick: 0 };
}

/** One step. Drawing finishes, the ember runs once, then the frame stays. */
export function advanceFlame(state: FlameState): FlameState {
  if (state.phase === "settled") return state;
  if (state.phase === "draw") {
    const revealed = state.revealed + 1;
    if (revealed > FLAME_ROWS) return { phase: "shimmer", revealed: FLAME_ROWS, tick: 0 };
    return { phase: "draw", revealed, tick: 0 };
  }
  const tick = state.tick + 1;
  if (tick >= SHIMMER_FRAMES) return settledFlameState();
  return { phase: "shimmer", revealed: FLAME_ROWS, tick };
}

export function flameTheme(env: NodeJS.ProcessEnv): FlameThemeName {
  const explicit = env.CAMPFIRE_THEME?.trim().toLowerCase();
  if (explicit === "light" || explicit === "dark") return explicit;
  const bg = env.COLORFGBG?.split(";").at(-1);
  const value = bg === undefined ? Number.NaN : Number(bg);
  if (Number.isFinite(value)) return value >= 8 ? "light" : "dark";
  return "dark";
}

export function flameColor(env: NodeJS.ProcessEnv, tty: boolean): FlameColor {
  if (!tty || env.TERM === "dumb") return "none";
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none";
  if (env.FORCE_COLOR === "0") return "none";
  if (env.FORCE_COLOR === "1") return "16";
  if (env.FORCE_COLOR === "2") return "256";
  if (env.FORCE_COLOR === "3") return "truecolor";
  const colorterm = env.COLORTERM;
  if (colorterm === "truecolor" || colorterm === "24bit") return "truecolor";
  if ((env.TERM ?? "").includes("256color")) return "256";
  if ((env.TERM ?? "").includes("color")) return "16";
  return "256";
}

function motionAllowed(env: NodeJS.ProcessEnv): boolean {
  if (env.CAMPFIRE_REDUCE_MOTION === "1" || env.REDUCE_MOTION === "1") return false;
  return true;
}

function frameFits(columns: number | undefined, rows: number | undefined): boolean {
  const wide = columns === undefined || columns === 0 || columns >= FLAME_COLUMNS + 2;
  const tall = rows === undefined || rows === 0 || rows >= FLAME_ROWS + 1;
  return wide && tall;
}

/**
 * Whether this invocation may draw the flame. Display preferences only:
 * a TTY, a human-sized terminal, and not CI or TERM=dumb. Reduced motion
 * still shows the settled frame.
 */
export function decideFlame(input: {
  tty: boolean;
  columns?: number;
  rows?: number;
  env: NodeJS.ProcessEnv;
}): FlameDecision {
  const theme = flameTheme(input.env);
  const color = flameColor(input.env, input.tty);
  const ci = input.env.CI === "1" || input.env.CI === "true";
  const suppressed = input.env.CAMPFIRE_FLAME === "0" || input.env.TERM === "dumb";
  if (!input.tty || ci || suppressed || !frameFits(input.columns, input.rows)) {
    return { presentation: "off", theme, color };
  }
  return {
    presentation: motionAllowed(input.env) ? "animate" : "still",
    theme,
    color,
  };
}

export function renderFlameFrame(state: FlameState, options: FrameOptions): string {
  const cells = compose(state);
  let out = "";
  for (let y = 0; y < FLAME_ROWS; y += 1) {
    out += "\x1b[2K";
    let open = "";
    const row = cells[y]!;
    for (const cell of row) {
      const code = cellSgr(cell, options);
      if (code !== open) {
        out += "\x1b[0m";
        if (code.length > 0) out += code;
        open = code;
      }
      out += glyph(cell, options.color);
    }
    out += "\x1b[0m\n";
  }
  if (options.color === "none") return stripSgr(out);
  return out;
}

export async function playFlame(options: {
  stream: FlameStream;
  env: NodeJS.ProcessEnv;
  presentation: Exclude<FlamePresentation, "off">;
  theme?: FlameThemeName;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  exit?: (code: number) => never;
}): Promise<void> {
  const theme = options.theme ?? flameTheme(options.env);
  const color = flameColor(options.env, true);
  const sleep = options.sleep ?? defaultSleep;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const animate = options.presentation === "animate";
  let hits = 0;
  const onSigint = (): void => {
    hits += 1;
    if (hits > 1) {
      options.stream.write("\x1b[?25h");
      exit(130);
    }
  };
  if (animate) process.on("SIGINT", onSigint);
  try {
    if (animate) options.stream.write("\x1b[?25l");
    let state = animate ? initialFlameState() : settledFlameState();
    let painted = false;
    const paint = (frame: FlameState): void => {
      if (painted) options.stream.write(`\x1b[${FLAME_ROWS}A`);
      options.stream.write(renderFlameFrame(frame, { theme, color }));
      painted = true;
    };
    if (!animate) {
      paint(state);
      return;
    }
    while (true) {
      if (hits > 0 || options.signal?.aborted) throw new FlameInterrupted();
      state = advanceFlame(state);
      paint(state);
      if (state.phase === "settled") break;
      await sleep(state.phase === "draw" ? DRAW_FRAME_MS : SHIMMER_FRAME_MS);
    }
  } finally {
    if (animate) process.off("SIGINT", onSigint);
    if (animate) options.stream.write("\x1b[?25h");
  }
}

/** Plays the flame when this human terminal can show it. Returns the receipt wordmark. */
export async function playHumanFlame(
  stream: FlameStream & { isTTY?: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const decision = decideFlame({
    tty: stream.isTTY === true,
    columns: stream.columns,
    rows: stream.rows,
    env,
  });
  if (decision.presentation === "off") return wordmark(false);
  await playFlame({
    stream,
    env,
    presentation: decision.presentation,
    theme: decision.theme,
  });
  return "";
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function compose(state: FlameState): Cell[][] {
  const grid: Cell[][] = [];
  for (let y = 0; y < FLAME_ROWS; y += 1) {
    const row: Cell[] = [];
    for (let x = 0; x < FLAME_COLUMNS; x += 1) row.push(empty());
    grid.push(row);
  }
  for (let y = 0; y < FLAME_ROWS; y += 1) {
    if (y >= state.revealed && state.phase === "draw") continue;
    for (let x = 0; x < FLAME_COLUMNS; x += 1) {
      const mark = markCell(x, y);
      if (mark !== undefined) {
        grid[y]![x] = mark;
        continue;
      }
      const speck = ditherCell(x, y);
      if (speck !== undefined) grid[y]![x] = speck;
    }
  }
  paintText(grid, state);
  if (state.phase === "shimmer") applyEmber(grid, state.tick);
  return grid;
}

function empty(): Cell {
  return { ch: " ", hex: null, key: null, bold: false, dim: false, shimmer: false };
}

function markCell(x: number, y: number): Cell | undefined {
  const pixel = pixelAt(x, y);
  if (pixel === undefined) return undefined;
  return {
    ch: "█",
    hex: pixel.hex,
    key: pixel.hex,
    bold: false,
    dim: false,
    shimmer: pixel.role === "flame",
  };
}

function pixelAt(x: number, y: number): MarkPixel | undefined {
  const localY = y - MARK_TOP;
  const localX = x - MARK_LEFT;
  if (localY < 0 || localY >= MARK.height || localX < 0) return undefined;
  const px = Math.floor(localX / MARK_SCALE_X);
  if (px >= MARK.width) return undefined;
  return MARK.pixels.find((pixel) => pixel.x === px && pixel.y === localY);
}

function ditherCell(x: number, y: number): Cell | undefined {
  if (insideMark(x, y)) return undefined;
  if (y === FLAME_ROWS - 1) return undefined;
  if (y === WORD_ROW && x >= WORD_COL - 2 && x < WORD_COL + WORD.length + 2) return undefined;
  const glyph = ashGlyph(x, y, distToMark(x, y));
  if (glyph === undefined) return undefined;
  return { ch: glyph, hex: null, key: null, bold: false, dim: true, shimmer: false };
}

function insideMark(x: number, y: number): boolean {
  return (
    x >= MARK_LEFT &&
    x < MARK_LEFT + MARK.width * MARK_SCALE_X &&
    y >= MARK_TOP &&
    y < MARK_TOP + MARK.height
  );
}

function distToMark(x: number, y: number): number {
  const left = MARK_LEFT;
  const right = MARK_LEFT + MARK.width * MARK_SCALE_X - 1;
  const top = MARK_TOP;
  const bottom = MARK_TOP + MARK.height - 1;
  const dx = x < left ? left - x : x > right ? x - right : 0;
  const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
  return Math.max(dx, dy);
}

function paintText(grid: Cell[][], state: FlameState): void {
  const showWord = state.phase !== "draw" || state.revealed > WORD_ROW;
  const showTag = state.phase !== "draw" || state.revealed > FLAME_ROWS - 1;
  if (showWord) writeText(grid, WORD_COL, WORD_ROW, WORD, true);
  if (showTag) writeText(grid, MARK_LEFT, FLAME_ROWS - 1, TAGLINE, false);
}

function writeText(grid: Cell[][], x: number, y: number, text: string, bold: boolean): void {
  const row = grid[y];
  if (row === undefined) return;
  for (let i = 0; i < text.length; i += 1) {
    const cell = row[x + i];
    if (cell === undefined) return;
    row[x + i] = { ch: text[i]!, hex: null, key: null, bold, dim: !bold, shimmer: false };
  }
}

function applyEmber(grid: Cell[][], tick: number): void {
  for (let y = 0; y < grid.length; y += 1) {
    const row = grid[y]!;
    for (let x = 0; x < row.length; x += 1) {
      const cell = row[x]!;
      if (!cell.shimmer || cell.hex === null) continue;
      const swept = sweepEmber(cell.hex, x, y, tick);
      row[x] = { ...cell, hex: swept.hex, dim: swept.dim };
    }
  }
}

function glyph(cell: Cell, color: FlameColor): string {
  if (color === "none" && cell.dim && cell.key !== null) return "▓";
  return cell.ch;
}

function cellSgr(cell: Cell, options: FrameOptions): string {
  if (options.color === "none" || cell.ch === " ") return "";
  if (cell.hex !== null) {
    const parts: string[] = [];
    if (cell.dim && options.color === "16") parts.push("2");
    if (options.color === "truecolor") parts.push(truecolor(cell.hex));
    else if (options.color === "256") parts.push(`38;5;${ansi256(cell.hex)}`);
    else if (cell.key !== null && SGR16[cell.key] !== undefined) parts.push(SGR16[cell.key]!);
    return parts.length === 0 ? "" : `\x1b[${parts.join(";")}m`;
  }
  if (cell.bold) {
    if (options.color === "16") return options.theme === "light" ? "\x1b[1;30m" : "\x1b[1;97m";
    const hex = options.theme === "light" ? "#1C1917" : "#F6F1E7";
    const color = options.color === "truecolor" ? truecolor(hex) : `38;5;${ansi256(hex)}`;
    return `\x1b[1;${color}m`;
  }
  if (cell.dim) {
    if (options.color === "16") return "\x1b[2m";
    const hex = options.theme === "light" ? "#8A8178" : "#6E675F";
    const color = options.color === "truecolor" ? truecolor(hex) : `38;5;${ansi256(hex)}`;
    return `\x1b[${color}m`;
  }
  return "";
}

function truecolor(hex: string): string {
  const [r, g, b] = rgb(hex);
  return `38;2;${r};${g};${b}`;
}

function ansi256(hex: string): number {
  const [r, g, b] = rgb(hex);
  if (Math.abs(r - g) < 8 && Math.abs(g - b) < 8) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return 232 + Math.round(((r - 8) / 247) * 24);
  }
  const q = (value: number): number => Math.round((value / 255) * 5);
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

function rgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

function stripSgr(frame: string): string {
  return frame.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\[2K/g, "");
}
