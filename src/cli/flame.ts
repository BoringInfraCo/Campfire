/**
 * Opening ceremony for a human `campfire start`. The pieces live next to
 * this file: the mark, the ash field, the ember, and the ceremony that
 * plays them. This module is the import the CLI and the tests already use.
 */
export {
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
  playHumanFlame,
  renderFlameFrame,
  settledFlameState,
} from "./ceremony/ceremony.js";
export type {
  FlameColor,
  FlameDecision,
  FlamePhase,
  FlamePresentation,
  FlameState,
  FlameStream,
  FlameThemeName,
} from "./ceremony/ceremony.js";
