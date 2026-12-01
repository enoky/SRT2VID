import { FPS, FRAME_STEP, MAX_FRAMES, MIN_FRAMES } from '../constants';

export function isLegalFrameCount(frames: number): boolean {
  return (
    Number.isInteger(frames) &&
    frames >= MIN_FRAMES &&
    frames <= MAX_FRAMES &&
    (frames - 1) % FRAME_STEP === 0
  );
}

export function nearestLegalFrames(f: number): number {
  if (!Number.isFinite(f) || f <= MIN_FRAMES) return MIN_FRAMES;
  if (f >= MAX_FRAMES) return MAX_FRAMES;

  const kLow = Math.floor((f - 1) / FRAME_STEP);
  const low = kLow * FRAME_STEP + 1;
  const high = low + FRAME_STEP;

  // On a tie, choose the shorter one
  if (f - low <= high - f) {
    return Math.max(MIN_FRAMES, low);
  }
  return Math.min(MAX_FRAMES, high);
}

export function maxCutFrames(maxSeconds: number): number {
  const safeMax = Number.isFinite(maxSeconds) && maxSeconds > 0 ? maxSeconds : 15;
  return Math.min(nearestLegalFrames(Math.round(safeMax * FPS)), MAX_FRAMES);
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
