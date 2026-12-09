import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BRANDING, DEFAULT_CUT_SETTINGS } from '../constants';
import type { CutSettings, SrtCue } from '../types';
import { paragraphStarts, planCut } from './cut';

/** Cues of 2 s with 0.05 s between them, and a longer pause before each cue number in `pausesBefore`. */
function cues(count: number, pausesBefore: Record<number, number>): SrtCue[] {
  const out: SrtCue[] = [];
  let t = 0.5;
  for (let n = 1; n <= count; n++) {
    t += n === 1 ? 0 : pausesBefore[n] ?? 0.05;
    out.push({ number: n, start: t, end: t + 2, text: `Line ${n}.` });
    t += 2;
  }
  return out;
}

const NO_BRANDING = { ...DEFAULT_BRANDING, enabled: false };
const cut = (patch: Partial<CutSettings> = {}): CutSettings => ({ ...DEFAULT_CUT_SETTINGS, ...patch });
const firstCues = (list: SrtCue[], settings: CutSettings) =>
  planCut(list, settings, NO_BRANDING).clips.map((c) => c.firstCue);

test('paragraph starts follow gaps of at least the pause', () => {
  const list = cues(10, { 4: 0.6, 8: 0.5, 9: 0.45 });
  assert.deepEqual(paragraphStarts(list, 0.5), [4, 8]);
  assert.deepEqual(paragraphStarts(list, 0.4), [4, 8, 9]);
  assert.deepEqual(paragraphStarts(list, 0), []);
  assert.deepEqual(paragraphStarts(list, undefined), []);
  assert.deepEqual(paragraphStarts([], 0.5), []);
});

test('the default turns paragraph breaks on for new settings', () => {
  assert.equal(DEFAULT_CUT_SETTINGS.paragraphPauseSeconds, 0.5);
});

test('no clip runs across a paragraph pause when both sides can be rendered', () => {
  for (const frameGrid of ['ltx2', 'minimax_h3'] as const) {
    const list = cues(12, { 6: 0.7 });
    const withBreaks = firstCues(list, cut({ frameGrid }));
    assert.ok(withBreaks.includes(6), `${frameGrid}: a clip starts at cue 6 (${withBreaks})`);
    const off = firstCues(list, cut({ frameGrid, paragraphPauseSeconds: 0 }));
    assert.ok(!off.includes(6), `${frameGrid}: without paragraph breaks cue 6 is merged (${off})`);
  }
});

test('a paragraph break is skipped when one side would be too short for the grid', () => {
  // Cue 1 alone (its slot reaches back to 0:00) is under H3's 4.46 s minimum, so it is not cut off.
  const list = cues(8, { 2: 0.7 });
  const clips = planCut(list, cut({ frameGrid: 'minimax_h3' }), NO_BRANDING).clips;
  assert.ok(!clips.map((c) => c.firstCue).includes(2));
  assert.ok(clips.every((c) => c.frames >= 107));
});

test('runs saved before the setting existed ignore pauses', () => {
  const list = cues(12, { 6: 0.7 });
  const { paragraphPauseSeconds: _omit, ...legacy } = DEFAULT_CUT_SETTINGS;
  assert.deepEqual(firstCues(list, legacy as CutSettings), firstCues(list, cut({ paragraphPauseSeconds: 0 })));
});

test('the scene planner is told to start scenes at marked paragraphs', async () => {
  const { SYSTEM_SCENES } = await import('../constants');
  assert.match(SYSTEM_SCENES, /A cue marked ¶ begins a new paragraph/);
});
