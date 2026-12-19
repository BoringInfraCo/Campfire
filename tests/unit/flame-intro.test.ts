/**
 * Human flame intro: state machine, display gates, and a still final frame.
 * Timing is injected so the suite does not wait on the real clock.
 */
import { describe, expect, it, vi } from "vitest";
import {
  DRAW_FRAME_MS,
  FLAME_COLUMNS,
  FLAME_ROWS,
  FlameInterrupted,
  SHIMMER_FRAME_MS,
  SHIMMER_FRAMES,
  advanceFlame,
  decideFlame,
  flameColor,
  flameTheme,
  initialFlameState,
  playFlame,
  renderFlameFrame,
  settledFlameState,
  type FlameStream,
} from "../../src/cli/flame.js";
import { ashGlyph } from "../../src/cli/ceremony/ash.js";
import { sweepEmber } from "../../src/cli/ceremony/ember.js";
import { loadCampfireMark } from "../../src/cli/ceremony/mark.js";
import { wordmark } from "../../src/cli/ui.js";

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { TERM: "xterm-256color", COLORTERM: "truecolor", ...overrides };
}

class MemoryStream implements FlameStream {
  chunks: string[] = [];
  columns = 80;
  rows = 40;
  write(chunk: string): void {
    this.chunks.push(chunk);
  }
  text(): string {
    return this.chunks.join("");
  }
}

function visible(frame: string): string {
  return frame.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\[2K/g, "");
}

describe("flame display gates", () => {
  it("animates only for a human terminal", () => {
    const decision = decideFlame({ tty: true, columns: 80, rows: 40, env: env() });
    expect(decision.presentation).toBe("animate");
    expect(decision.color).toBe("truecolor");
    expect(decision.theme).toBe("dark");
  });

  it("stays off for pipes, CI, dumb terminals, and an explicit opt out", () => {
    expect(decideFlame({ tty: false, columns: 80, rows: 40, env: env() }).presentation).toBe("off");
    expect(decideFlame({ tty: true, columns: 80, rows: 40, env: env({ CI: "true" }) }).presentation).toBe("off");
    expect(decideFlame({ tty: true, columns: 80, rows: 40, env: env({ TERM: "dumb" }) }).presentation).toBe("off");
    expect(decideFlame({ tty: true, columns: 80, rows: 40, env: env({ CAMPFIRE_FLAME: "0" }) }).presentation).toBe("off");
  });

  it("uses a still frame for reduced motion and refuses a terminal that cannot hold the frame", () => {
    expect(
      decideFlame({ tty: true, columns: 80, rows: 40, env: env({ CAMPFIRE_REDUCE_MOTION: "1" }) }).presentation,
    ).toBe("still");
    expect(decideFlame({ tty: true, columns: 80, rows: 40, env: env({ REDUCE_MOTION: "1" }) }).presentation).toBe("still");
    expect(decideFlame({ tty: true, columns: 40, rows: 40, env: env() }).presentation).toBe("off");
    expect(decideFlame({ tty: true, columns: 80, rows: 10, env: env() }).presentation).toBe("off");
  });

  it("reads an explicit theme and COLORFGBG, and falls color back without dropping motion", () => {
    expect(flameTheme(env({ CAMPFIRE_THEME: "light" }))).toBe("light");
    expect(flameTheme(env({ COLORFGBG: "0;15" }))).toBe("light");
    expect(flameTheme(env({ COLORFGBG: "15;0" }))).toBe("dark");
    expect(flameColor(env({ NO_COLOR: "1" }), true)).toBe("none");
    expect(flameColor(env({ FORCE_COLOR: "0" }), true)).toBe("none");
    expect(flameColor(env({ FORCE_COLOR: "1", COLORTERM: "" }), true)).toBe("16");
    expect(flameColor(env({ FORCE_COLOR: "2", COLORTERM: "" }), true)).toBe("256");
    expect(decideFlame({ tty: true, columns: 80, rows: 40, env: env({ NO_COLOR: "1" }) }).presentation).toBe("animate");
  });
});

describe("flame frames", () => {
  it("draws every row before the shimmer, then rests on one identical frame", () => {
    let state = initialFlameState();
    const seen: number[] = [];
    while (state.phase !== "shimmer") {
      state = advanceFlame(state);
      if (state.phase === "draw") seen.push(state.revealed);
    }
    expect(seen).toEqual(Array.from({ length: FLAME_ROWS }, (_, index) => index + 1));
    expect(state.tick).toBe(0);

    let ticks = 0;
    while (state.phase !== "settled") {
      state = advanceFlame(state);
      if (state.phase === "shimmer") ticks += 1;
    }
    expect(ticks).toBe(SHIMMER_FRAMES - 1);
    expect(advanceFlame(state)).toEqual(state);

    const settled = renderFlameFrame(settledFlameState(), { theme: "dark", color: "truecolor" });
    const fullDraw = renderFlameFrame(
      { phase: "draw", revealed: FLAME_ROWS, tick: 0 },
      { theme: "dark", color: "truecolor" },
    );
    expect(settled).toBe(fullDraw);
    expect(renderFlameFrame(settledFlameState(), { theme: "dark", color: "truecolor" })).toBe(settled);
    const shimmer = renderFlameFrame(
      { phase: "shimmer", revealed: FLAME_ROWS, tick: 4 },
      { theme: "dark", color: "truecolor" },
    );
    expect(shimmer).not.toBe(settled);
  });

  it("names campfire in the resting picture and keeps color out of NO_COLOR frames", () => {
    const settled = renderFlameFrame(settledFlameState(), { theme: "dark", color: "truecolor" });
    const plain = visible(settled);
    expect(plain).toContain("campfire");
    expect(plain).toContain("the shared workspace for people and their agents");
    expect(plain).toContain("█");
    expect(settled).toContain("\x1b[38;2;");
    const lines = plain.endsWith("\n") ? plain.slice(0, -1).split("\n") : plain.split("\n");
    expect(lines).toHaveLength(FLAME_ROWS);
    for (const line of lines) expect([...line].length).toBe(FLAME_COLUMNS);

    const mono = renderFlameFrame(settledFlameState(), { theme: "dark", color: "none" });
    expect(mono).not.toContain("\x1b");
    expect(visible(mono)).toContain("campfire");
    const band = renderFlameFrame(
      { phase: "shimmer", revealed: FLAME_ROWS, tick: 2 },
      { theme: "dark", color: "none" },
    );
    expect(band).toContain("▓");
    expect(band).not.toContain("\x1b");
  });

  it("uses 16-color dimming and 256-color ink instead of truecolor", () => {
    const sixteen = renderFlameFrame(settledFlameState(), { theme: "dark", color: "16" });
    expect(sixteen).toContain("\x1b[");
    expect(sixteen).not.toContain("38;2;");
    const indexed = renderFlameFrame(settledFlameState(), { theme: "light", color: "256" });
    expect(indexed).toContain("38;5;");
    expect(indexed).not.toContain("38;2;");
    expect(visible(indexed)).toContain("campfire");
  });
});

describe("flame player", () => {
  it("finishes on the still frame and restores the cursor", async () => {
    const stream = new MemoryStream();
    const delays: number[] = [];
    await playFlame({
      stream,
      env: env(),
      presentation: "animate",
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    const text = stream.text();
    expect(text.startsWith("\x1b[?25l")).toBe(true);
    expect(text.endsWith("\x1b[?25h")).toBe(true);
    expect(delays.filter((ms) => ms === DRAW_FRAME_MS).length).toBe(FLAME_ROWS);
    expect(delays.filter((ms) => ms === SHIMMER_FRAME_MS).length).toBe(SHIMMER_FRAMES);
    const settled = renderFlameFrame(settledFlameState(), { theme: "dark", color: "truecolor" });
    expect(text).toContain(settled);
    expect(visible(text)).toContain("campfire");
    expect(visible(wordmark(false))).toContain("campfire");
  });

  it("paints the resting frame once when motion is reduced", async () => {
    const stream = new MemoryStream();
    const sleep = vi.fn(async () => undefined);
    await playFlame({
      stream,
      env: env({ CAMPFIRE_REDUCE_MOTION: "1" }),
      presentation: "still",
      sleep,
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(stream.text()).not.toContain("\x1b[?25");
    expect(stream.text()).toContain("campfire");
  });

  it("stops on abort, shows the cursor, and does not settle", async () => {
    const stream = new MemoryStream();
    const controller = new AbortController();
    let frames = 0;
    await expect(
      playFlame({
        stream,
        env: env(),
        presentation: "animate",
        signal: controller.signal,
        sleep: async () => {
          frames += 1;
          if (frames === 2) controller.abort();
        },
      }),
    ).rejects.toBeInstanceOf(FlameInterrupted);
    expect(stream.text().endsWith("\x1b[?25h")).toBe(true);
    expect(visible(stream.text())).not.toContain("the shared workspace");
  });
});

describe("ceremony pieces", () => {
  it("reads the site mark from the pixel svg, including marshmallows and logs", () => {
    const mark = loadCampfireMark();
    expect(mark.width).toBe(15);
    expect(mark.height).toBe(14);
    expect(mark.pixels.some((pixel) => pixel.x === 0 && pixel.y === 5 && pixel.hex === "#F9B2D7" && pixel.role === "flame")).toBe(true);
    expect(mark.pixels.some((pixel) => pixel.hex === "#2A160A" && pixel.role === "wood")).toBe(true);
    expect(mark.pixels.some((pixel) => pixel.hex === "#F7F3EA")).toBe(false);
    const settled = visible(renderFlameFrame(settledFlameState(), { theme: "dark", color: "truecolor" }));
    expect(settled).toContain("█");
  });

  it("keeps ash off the mark and in place", () => {
    expect(ashGlyph(3, 4, 0)).toBeUndefined();
    const speck = ashGlyph(1, 0, 8);
    expect(speck === undefined || speck === "." || speck === "·").toBe(true);
    expect(ashGlyph(1, 0, 8)).toBe(speck);
  });

  it("sweeps flame pixels once and leaves logs alone", () => {
    const swept = sweepEmber("#FC6142", 4, 2, 3);
    const again = sweepEmber("#FC6142", 4, 2, 3);
    expect(again).toEqual(swept);
    const settled = renderFlameFrame(settledFlameState(), { theme: "dark", color: "truecolor" });
    const moving = renderFlameFrame(
      { phase: "shimmer", revealed: FLAME_ROWS, tick: 3 },
      { theme: "dark", color: "truecolor" },
    );
    expect(moving).not.toBe(settled);
    const wood = "38;2;42;22;10";
    const count = (frame: string) => frame.split(wood).length;
    expect(count(moving)).toBe(count(settled));
  });
});
