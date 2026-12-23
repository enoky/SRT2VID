import type { AppSettings, ClipRecord, CutSettings, NarrativeDraft, ShotPlan, SrtCue, WordTime } from '../types';
import { DEFAULT_BRANDING, FPS, FRAME_GRIDS } from '../constants';

const pace = {
  hook: [4.5, 7], explanation: [5, 9], history: [5, 8],
  idea: [6, 10], quiet: [7, 12], reveal: [6, 15],
};

type Slot = { cue: SrtCue; slotDuration: number };

/** Minimum-cost partition. Keep the frame quantizer shared with the legacy cutter. */
export function editorialGroups<T extends Slot>(
  slots: T[], draft: NarrativeDraft, paragraphs: Set<number>, min: number, max: number, settings: CutSettings,
): T[][] {
  const beats = new Map(draft.beats.map(b => [b.cue, b]));
  const passages = new Map<number, typeof draft.outline.passages[number]>();
  for (const p of draft.outline.passages) for (let n = p.first; n <= p.last; n++) passages.set(n, p);
  const cost = Array<number>(slots.length + 1).fill(Infinity);
  const next: number[] = [];
  cost[slots.length] = 0;
  for (let i = slots.length - 1; i >= 0; i--) {
    const first = slots[i].cue.number;
    const [low, high] = pace[passages.get(first)?.pace ?? 'explanation'];
    let length = 0, lost = 0, cuts = 0;
    for (let j = i; j < slots.length; j++) {
      const n = slots[j].cue.number;
      const beat = beats.get(n);
      length += slots[j].slotDuration;
      if (beat?.reveal) cuts++;
      if (j > i) {
        if (beat && beat.boundary !== 'continue') cuts++;
        lost += beat?.boundary === 'contrast' ? 45 : beat?.boundary === 'change' ? 16 : 0;
        if (passages.get(n)?.first === n) lost += 12;
        if (paragraphs.has(n)) lost += 4;
      }
      // Infeasible stretches (e.g. a long cue followed by a fragment) may
      // split evenly downstream. Prefer that to stretching a short clip.
      const parts = Math.ceil(length / max) || 1;
      const duration = length / parts;
      // Keep a two-image reveal on its own if rounding it up costs at most one
      // grid step and the next group can pay that time back. Never chain short slots.
      const shortfall = min - duration;
      const isolateReveal = settings.correctDrift && i === j && beat?.reveal &&
        shortfall <= FRAME_GRIDS.minimax_h3.step / FPS &&
        slots.slice(j + 1, next[j + 1]).reduce((sum, slot) => sum + slot.slotDuration, 0) >= min + shortfall;
      const penalty = duration < min && !isolateReveal ? 1000 + (min - duration) * 100 :
        Math.max(0, low - duration, duration - high) ** 2 +
        Math.max(0, Math.min(settings.mergeMinSeconds, high) - duration) * 0.4;
      const score = cost[j + 1] + lost + Math.max(0, cuts - 1) * 180 +
        penalty + parts + (parts > 1 && i !== j ? 80 : 0) +
        (beats.get(first)?.boundary === 'continue' && !paragraphs.has(first) ? 2 : 0);
      if (score < cost[i]) {
        cost[i] = score;
        next[i] = j + 1;
      }
      if (length > max && j > i) break;
    }
  }
  const groups: T[][] = [];
  for (let i = 0; i < slots.length; i = next[i]) groups.push(slots.slice(i, next[i]));
  return groups;
}

export function parseWordTimes(text: string): WordTime[] {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('Expected SubGen word timing rows.');
  let last = -1;
  const valid = rows.filter((row): row is WordTime => {
    if (!Array.isArray(row) || typeof row[0] !== 'string') return false;
    const [, start, end] = row;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start < last || end < start) return false;
    last = start;
    return true;
  });
  if (!valid.length) throw new Error('No aligned words found. Using SRT timing.');
  return valid;
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// Absolute time, shared by the partitioner and the internal-cut fallback.
export function phraseTime(cue: SrtCue, anchor: string, timings: WordTime[] = []): ShotPlan['cut'] {
  const text = words(cue.text), phrase = words(anchor);
  if (!phrase.length) return;
  const positions = text.map((_, i) => i).filter(i => phrase.every((w, k) => text[i + k] === w));
  if (positions.length !== 1 || !positions[0]) return;
  const estimated = cue.start + (cue.end - cue.start) * positions[0] / text.length;
  const local = timings.filter(([, t]) => t != null && t >= cue.start - 0.15 && t < cue.end)
    .flatMap(([word, t]) => words(word).map(w => ({ w, t })));
  const matches = local.filter(({ t }, j) => t != null && Math.abs(t - estimated) < 1.5 &&
    phrase.every((w, k) => local[j + k]?.w === w));
  const time = matches.length === 1 ? matches[0].t : null;
  return { seconds: time ?? estimated, cue: cue.number, phrase: anchor, source: time == null ? 'estimated' : 'word' };
}

export function internalCut(
  clip: ClipRecord, draft: NarrativeDraft, cues: SrtCue[], timings: WordTime[] = [],
): ShotPlan['cut'] {
  if (clip.phrasePart) return;
  const options: NonNullable<ShotPlan['cut']>[] = [];
  for (const beat of draft.beats) {
    if (beat.cue < clip.firstCue || beat.cue > clip.lastCue) continue;
    const cue = cues[beat.cue - 1];
    const reveal = phraseTime(cue, beat.reveal, timings);
    if (reveal) options.push({ ...reveal, seconds: reveal.seconds - clip.timelineIn });
    if (beat.boundary !== 'continue' && beat.cue !== clip.firstCue) {
      options.push({ seconds: cue.start - clip.timelineIn, cue: beat.cue, phrase: cue.text, source: 'cue' });
    }
  }
  // An explicit within-cue reveal takes precedence over an ordinary scene change.
  options.sort((a, b) => Number(a.source === 'cue') - Number(b.source === 'cue'));
  // Protect both halves from near-instant flashes. An internal cut is local to this window.
  return options.map(c => ({ ...c, seconds: Math.round(c.seconds * FPS) / FPS }))
    .find(c => c.seconds >= 1 && c.seconds <= clip.actualSeconds - 1);
}

/** Old runs have no director marker. Resolve defaults only on setup, never on load. */
export function newRunSettings(settings: AppSettings) {
  const { cut, branding } = settings;
  if (cut.frameGrid !== 'minimax_h3') return { cut, branding };
  const enabled = cut.h3Branding ?? (branding.enabled && (
    JSON.stringify(branding.intro) !== JSON.stringify(DEFAULT_BRANDING.intro) ||
    JSON.stringify(branding.outro) !== JSON.stringify(DEFAULT_BRANDING.outro)));
  return {
    cut: { ...cut, h3Director: cut.h3Director ?? 'narrative' as const, h3Detail: cut.h3Detail ?? 'full' as const },
    branding: { ...branding, enabled },
  };
}
