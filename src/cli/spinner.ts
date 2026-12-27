/**
 * Named CLI spinners for human TTY waits.
 *
 * Frames are the cli-kit agent spinner frames. Campfire uses only the states
 * that match a real local wait. It does not delegate, spend, sleep, or click.
 *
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
import type { CliTermCaps } from "./term.js";

export type SpinnerName =
  | "thinking"
  | "writing"
  | "connecting"
  | "installing"
  | "reading"
  | "doubleChecking"
  | "waitingForYou"
  | "done";

const SPINNERS: Record<SpinnerName, { interval: number; frames: readonly string[]; ascii: string }> = {
  thinking: { interval: 200, frames: ["◌", "○", "◎", "◉", "◉", "◎", "○", "◌"], ascii: ".." },
  writing: {
    interval: 100,
    frames: ["█   ", "█   ", "▪█  ", "▪█  ", "▪▪█ ", "▪▪█ ", "▪▪▪█", "▪▪▪█", "▪▪▪ ", "▪▪▪ ", "▪▪▪ ", "▪▪▪ ", "▪▪▪█", "▪▪▪█", "▪▪▪█", "▪▪▪█"],
    ascii: "..",
  },
  connecting: { interval: 100, frames: ["●──○", "○•─○", "○─•○", "○──●", "○──●", "○─•○", "○•─○", "●──○"], ascii: ".." },
  installing: {
    interval: 100,
    frames: ["▁▁▁▁", "▔▁▁▁", "▀▁▁▁", "▄▁▁▁", "▄▔▁▁", "▄▀▁▁", "▄▄▁▁", "▄▄▔▁", "▄▄▀▁", "▄▄▄▁", "▄▄▄▔", "▄▄▄▀", "▄▄▄▄", "▄▄▄▄", "▄▄▄▄", "▄▄▄▄"],
    ascii: "..",
  },
  reading: { interval: 200, frames: ["▬╍╍╍", "╍▬╍╍", "╍╍▬╍", "╍╍╍▬", "╍╍╍╍"], ascii: ".." },
  doubleChecking: { interval: 200, frames: ["○", "◔", "◑", "◕", "●", "●", "✔", "✔"], ascii: ".." },
  waitingForYou: { interval: 500, frames: ["◉", "○"], ascii: "?" },
  done: { interval: 1000, frames: ["✔"], ascii: "ok" },
};

export function spinnerFrame(
  name: SpinnerName,
  ms: number,
  caps: Pick<CliTermCaps, "ascii" | "motion">,
): string {
  const spinner = SPINNERS[name];
  if (caps.ascii) return spinner.ascii;
  if (!caps.motion) return spinner.frames[0]!;
  return spinner.frames[Math.floor(ms / spinner.interval) % spinner.frames.length]!;
}

export function spinnerInterval(name: SpinnerName): number {
  return SPINNERS[name].interval;
}

export function watchInterrupt(restore: () => void): () => void {
  const onSignal = (signal: NodeJS.Signals): void => {
    restore();
    process.kill(process.pid, signal);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  return () => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };
}

export class LiveSpinner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private unwatch: (() => void) | undefined;
  private readonly startedAt = Date.now();
  private started = false;
  private stopped = false;

  constructor(
    private readonly name: SpinnerName,
    private readonly label: string,
    private readonly stream: NodeJS.WriteStream,
    private readonly caps: CliTermCaps,
  ) {}

  start(): void {
    if (!this.caps.tty || this.started) return;
    this.started = true;
    this.stream.write("\x1b[?25l");
    this.draw();
    this.unwatch = watchInterrupt(() => this.stop());
    if (this.caps.motion) {
      this.timer = setInterval(() => this.draw(), spinnerInterval(this.name));
    }
  }

  stop(finalLabel?: string): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.unwatch?.();
    this.unwatch = undefined;
    if (!this.caps.tty || !this.started || this.stopped) return;
    this.stopped = true;
    this.stream.write(`\r\x1b[2K${finalLabel ?? ""}${finalLabel === undefined ? "" : "\n"}`);
    this.stream.write("\x1b[?25h");
  }

  private draw(): void {
    const frame = spinnerFrame(this.name, Date.now() - this.startedAt, this.caps);
    this.stream.write(`\r\x1b[2K${frame}  ${this.label}`);
  }
}
