/**
 * The campfire mark. The pixel grid is read from campfire-mark.svg, the
 * small-size drawing of the site logomark (marshmallows, flame, logs).
 * Flame pixels may be swept. Log pixels stay put.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WOOD = new Set(["#2A160A", "#6B3E1A", "#825022", "#4A2A12", "#1A0C06"]);

export type MarkRole = "flame" | "wood";

export interface MarkPixel {
  x: number;
  y: number;
  hex: string;
  role: MarkRole;
}

export interface CampfireMark {
  width: number;
  height: number;
  pixels: readonly MarkPixel[];
}

function attr(source: string, name: string): string | undefined {
  return source.match(new RegExp(`\\b${name}="([^"]+)"`))?.[1];
}

/** Expand the pixel rects. The cream tile behind them is not part of the mark. */
export function parseCampfireMark(svg: string): CampfireMark {
  const pixels: MarkPixel[] = [];
  for (const match of svg.matchAll(/<rect\b([^>]*?)\/?>/g)) {
    const attrs = match[1] ?? "";
    const fill = attr(attrs, "fill")?.toUpperCase();
    const x = Number(attr(attrs, "x"));
    const y = Number(attr(attrs, "y"));
    const width = Number(attr(attrs, "width"));
    const height = Number(attr(attrs, "height"));
    if (fill === undefined || !/^#[0-9A-F]{6}$/.test(fill)) continue;
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(width) || !Number.isInteger(height)) continue;
    if (width > 8 || height > 8 || width < 1 || height < 1) continue;
    const role: MarkRole = WOOD.has(fill) ? "wood" : "flame";
    for (let dy = 0; dy < height; dy += 1) {
      for (let dx = 0; dx < width; dx += 1) {
        pixels.push({ x: x + dx, y: y + dy, hex: fill, role });
      }
    }
  }
  const width = pixels.reduce((max, pixel) => Math.max(max, pixel.x + 1), 0);
  const height = pixels.reduce((max, pixel) => Math.max(max, pixel.y + 1), 0);
  if (width === 0 || height === 0) {
    throw new Error("campfire-mark.svg has no pixel rects");
  }
  return { width, height, pixels };
}

export function loadCampfireMark(): CampfireMark {
  const file = join(dirname(fileURLToPath(import.meta.url)), "campfire-mark.svg");
  return parseCampfireMark(readFileSync(file, "utf8"));
}
