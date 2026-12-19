/**
 * The sparse field around the mark. It is drawn with the rows and then stays.
 */

function hash(x: number, y: number): number {
  let value = (x * 374761393 + y * 668265263) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return (value ^ (value >>> 16)) >>> 0;
}

/** One speck, or nothing. `dist` is the distance to the nearest mark cell. */
export function ashGlyph(x: number, y: number, dist: number): string | undefined {
  if (dist === 0) return undefined;
  const roll = hash(x, y) % 1000;
  const chance = dist <= 2 ? 500 : dist <= 6 ? 200 : 90;
  if (roll >= chance) return undefined;
  return hash(x, y + 3) % 5 === 0 ? "·" : ".";
}
