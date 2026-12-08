import { DEFAULT_FRAME_GRID, FPS, FRAME_GRIDS } from '../constants';
import type { FrameGridId, FrameGridSpec } from '../types';

/** Resolves a grid id (possibly missing on older saved runs) to its spec; unknown ids fall back to LTX 2.x. */
export function getFrameGrid(id?: FrameGridId | string | null): FrameGridSpec {
  return (id && FRAME_GRIDS[id as FrameGridId]) || FRAME_GRIDS[DEFAULT_FRAME_GRID];
}

/** The grid a WanGP model type belongs to, by family prefix; undefined for models from neither family. */
export function frameGridForModelType(modelType: string): FrameGridSpec | undefined {
  const type = (modelType || '').trim();
  if (!type) return undefined;
  return Object.values(FRAME_GRIDS).find((g) => type.startsWith(g.modelFamilyPrefix));
}

/** Short rule label, e.g. "8k+1" or "17k+5" */
export function frameGridFormula(grid: FrameGridSpec): string {
  return `${grid.step}k+${grid.offset}`;
}

/** Human-readable rule, e.g. "8k+1, 17 to 481 frames" */
export function describeFrameGrid(grid: FrameGridSpec): string {
  return `${frameGridFormula(grid)}, ${grid.minFrames} to ${grid.maxFrames} frames`;
}

export function isLegalFrameCount(
  frames: number,
  grid: FrameGridSpec = getFrameGrid()
): boolean {
  return (
    Number.isInteger(frames) &&
    frames >= grid.minFrames &&
    frames <= grid.maxFrames &&
    (frames - grid.offset) % grid.step === 0
  );
}

export function nearestLegalFrames(f: number, grid: FrameGridSpec = getFrameGrid()): number {
  const { minFrames, maxFrames, step, offset } = grid;
  if (!Number.isFinite(f) || f <= minFrames) return minFrames;
  if (f >= maxFrames) return maxFrames;

  const kLow = Math.floor((f - offset) / step);
  const low = kLow * step + offset;
  const high = low + step;

  // On a tie, choose the shorter one
  if (f - low <= high - f) {
    return Math.max(minFrames, low);
  }
  return Math.min(maxFrames, high);
}

/** The shortest legal count of at least f frames, or the grid maximum when f is longer than that. */
export function legalFramesAtLeast(f: number, grid: FrameGridSpec = getFrameGrid()): number {
  const { minFrames, maxFrames, step, offset } = grid;
  if (!Number.isFinite(f) || f <= minFrames) return minFrames;
  if (f >= maxFrames) return maxFrames;
  return Math.min(maxFrames, Math.ceil((f - offset) / step) * step + offset);
}

export function maxCutFrames(maxSeconds: number, grid: FrameGridSpec = getFrameGrid()): number {
  const safeMax = Number.isFinite(maxSeconds) && maxSeconds > 0 ? maxSeconds : 15;
  return Math.min(nearestLegalFrames(Math.round(safeMax * FPS), grid), grid.maxFrames);
}

export function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}
