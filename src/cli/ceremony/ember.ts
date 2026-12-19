/**
 * One diagonal pass across flame pixels. Logs are never passed in.
 * The pass darkens a band and lifts the cells just ahead of it, then stops.
 */

function mix(hex: string, toward: string, amount: number): string {
  const channel = (color: string, offset: number) => Number.parseInt(color.slice(offset, offset + 2), 16);
  const blend = (offset: number) => Math.round(channel(hex, offset) + (channel(toward, offset) - channel(hex, offset)) * amount);
  const byte = (value: number) => value.toString(16).padStart(2, "0");
  return `#${byte(blend(1))}${byte(blend(3))}${byte(blend(5))}`;
}

export interface EmberCell {
  hex: string;
  dim: boolean;
}

/** The settled color when the pass does not touch this cell on this tick. */
export function sweepEmber(hex: string, x: number, y: number, tick: number): EmberCell {
  const phase = (x * 0.7 + y + tick * 2.2) % 14;
  if (phase < 2) return { hex: mix(hex, "#FFF1D0", 0.62), dim: false };
  if (phase < 6) return { hex: mix(hex, "#2A0C06", 0.8), dim: true };
  return { hex, dim: false };
}
