/**
 * Human TTY question card for an existing Campfire choice.
 *
 * The layout follows the cli-kit question card: a titled box, one question,
 * and a highlighted row. It does not offer Always allow, and it does not
 * prompt a pipe, JSON caller, or agent credential.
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
import {
  FrameWriter,
  bold,
  dim,
  glyph,
  hideCursor,
  readCliTermCaps,
  showCursor,
  type CliTermCaps,
} from "./term.js";

export interface ChoiceOption {
  id: string;
  label: string;
}

export function renderChoiceCard(
  title: string,
  question: string,
  choices: readonly ChoiceOption[],
  selected: number,
  caps: CliTermCaps,
): string[] {
  const width = Math.max(36, Math.min(caps.columns, 72));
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
  const heading = ` ${title} `;
  const lines = [
    `${edge.tl}${edge.h}${heading}${edge.h.repeat(Math.max(0, inner - heading.length - 1))}${edge.tr}`,
    row(question),
    row(""),
  ];
  choices.forEach((choice, index) => {
    const mark = index === selected ? `${glyph("pick", caps)} ` : "  ";
    const label = index === selected ? bold(choice.label, caps) : dim(choice.label, caps);
    lines.push(row(`${mark}${label}`));
  });
  lines.push(row(""));
  lines.push(row(dim("Enter confirms the highlighted row.", caps)));
  lines.push(`${edge.bl}${edge.h.repeat(inner)}${edge.br}`);
  return lines;
}

export async function runChoiceCard(
  input: { title: string; question: string; choices: readonly ChoiceOption[] },
  caps: CliTermCaps = readCliTermCaps(),
): Promise<string | undefined> {
  if (!caps.interactive || input.choices.length === 0) return undefined;
  let selected = 0;
  const writer = new FrameWriter(process.stdout, caps);
  hideCursor(process.stdout, caps);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return await new Promise<string | undefined>((resolve) => {
    let settled = false;
    let pendingEsc = "";
    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      process.stdin.off("data", onData);
      process.stdout.off("resize", onResize);
      process.off("SIGINT", onSigInt);
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      showCursor(process.stdout);
      resolve(value);
    };
    const draw = (): void => {
      writer.write(renderChoiceCard(input.title, input.question, input.choices, selected, caps));
    };
    const onSigInt = (): void => finish(undefined);
    const onData = (chunk: Buffer | string): void => {
      const key = pendingEsc + String(chunk);
      pendingEsc = "";
      if (key === "\u001b") {
        pendingEsc = key;
        setTimeout(() => {
          if (pendingEsc === "\u001b") {
            pendingEsc = "";
            finish(undefined);
          }
        }, 40);
        return;
      }
      if (key === "\u0003") {
        finish(undefined);
        return;
      }
      if (key === "\u001b[A" || key === "k") selected = Math.max(0, selected - 1);
      else if (key === "\u001b[B" || key === "j") selected = Math.min(input.choices.length - 1, selected + 1);
      else if (key === "\r" || key === "\n") {
        finish(input.choices[selected]?.id);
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
}
