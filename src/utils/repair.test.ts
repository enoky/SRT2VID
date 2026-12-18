import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_BRANDING,
  DEFAULT_CUT_SETTINGS,
  DEFAULT_MODEL_SETTINGS,
  FRAME_GRIDS,
  SAMPLE_SRT_20,
  SYSTEM_IMAGES,
  SYSTEM_LOOK,
  SYSTEM_SCENES,
  SYSTEM_SHOTS,
  forVideoModel,
  shotsSystemPrompt,
} from '../constants';
import { REPAIR_ROUNDS, recheckAllClips, runRepairFlagged, runWritePrompts } from '../services/pipeline';
import type { AskJsonFn, ClipRecord, Treatment } from '../types';
import { buildClipRecordsFromCut, planCut } from './cut';
import { isBetterVersion, isRepairable, promptReadiness, tidyWrittenText } from './repair';
import { parseSrt } from './srt';

const treatment: Treatment = {
  title: 'Test',
  look: { style: 'fixed look', palette: 'x', camera: 'x', light: 'x', texture: 'x' },
  characters: [],
  locations: [{ id: 'L1', name: 'Room', description: 'Room' }],
  scenes: [{ number: 1, first_cue: 5, last_cue: 16, location: 'L1', characters: [], idea: 'Idea' }],
  images: {},
  styleFixed: 'fixed look',
  sound: false,
};

function sampleClips(): ClipRecord[] {
  const parsed = parseSrt(SAMPLE_SRT_20);
  return buildClipRecordsFromCut('run-repair', planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING, [5]));
}

// Clean prompts that differ from clip to clip, so no neighbour rule fires.
const GOOD = [
  'Hands stoke a brick oven with birch logs as pale sparks drift upward through the vaulted stone cellar under steady firelight, and the copper flasks tremble on the dark oak bench while the coals brighten.',
  'Glass vessels shiver on an iron stand as vapour climbs a curved copper neck, warm light from the furnace mouth sliding along the metal while a single droplet gathers and falls into a dark flask below.',
  'Red ore crumbles under a heavy iron pestle in close view, dust lifting in the low light from a side window as the grinding hand turns slowly and a brass weight sways above the bench.',
  'Sleet bounces off dark cobblestones along a river wall in a wide frame, cold blue dusk light from the open sky catching each grain as water runs between the stones toward the parapet.',
  'Molten metal pours from a glowing clay crucible into a carved mould, blue sparks scattering over the soot-dark workbench as the camera pushes in slowly through the heat shimmer above the bench.',
  'A cooling crucible plunges into a wooden bucket of well water and thick white steam billows toward the vaulted ceiling, grey daylight from a high grate turning the cloud pale as it spreads.',
];
const clipNumbers = (user: string) => Array.from(user.matchAll(/^clip (\d+) \|/gm)).map((m) => Number(m[1]));
const rewriteTargets = (user: string) => Array.from((user.split('REWRITE ONLY THESE CLIPS')[1] ?? '').matchAll(/^clip (\d+):/gm)).map((m) => Number(m[1]));

test('The planners and the shot writer name the video model of the run\'s frame grid', () => {
  assert.equal(FRAME_GRIDS.ltx2.promptName, 'LTX 2.5');
  assert.equal(FRAME_GRIDS.minimax_h3.promptName, 'MiniMax H3');
  for (const system of [SYSTEM_LOOK, SYSTEM_IMAGES, SYSTEM_SCENES, SYSTEM_SHOTS]) {
    assert.match(system, /LTX 2\.5/);
    assert.equal(forVideoModel(system, 'ltx2'), system);
    assert.equal(forVideoModel(system), system, 'a run saved before grids existed is an LTX run');
    const h3 = forVideoModel(system, 'minimax_h3');
    assert.doesNotMatch(h3, /LTX/, 'a MiniMax H3 run is never told it writes for LTX');
    assert.match(h3, /MiniMax H3/);
    assert.equal(h3.length - system.length, (system.split('LTX 2.5').length - 1) * ('MiniMax H3'.length - 'LTX 2.5'.length));
  }
  assert.match(shotsSystemPrompt(false, 'minimax_h3'), /^You write prompts for MiniMax H3,/);
  assert.match(shotsSystemPrompt(true, 'minimax_h3'), /FIRST FRAMES/);
  assert.doesNotMatch(shotsSystemPrompt(true, 'minimax_h3'), /LTX/);
  assert.equal(shotsSystemPrompt(false), SYSTEM_SHOTS);
});

test('The shot writer of a MiniMax H3 run is told it writes for MiniMax H3', async () => {
  const systems: string[] = [];
  const askJson: AskJsonFn = async <T,>(sys: string, user: string) => {
    systems.push(sys);
    return { shots: clipNumbers(user).map((n, i) => ({ clip: n, prompt: GOOD[i % GOOD.length] })) } as T;
  };
  await runWritePrompts({
    clips: sampleClips(), treatment, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 }, askJson,
    onSceneComplete: () => {}, onLog: () => {}, frameGrid: 'minimax_h3',
  });
  assert.ok(systems.length > 0);
  for (const sys of systems) assert.doesNotMatch(sys, /LTX/);
});

test('Certain fixes are made without a rewrite call', () => {
  assert.equal(tidyWrittenText('  A brass   key turns in the "old" lock.  '), 'A brass key turns in the old lock.');
  assert.equal(tidyWrittenText('A “quiet” hall, lit from the left.'), 'A quiet hall, lit from the left.');
  assert.equal(tidyWrittenText('A cinematic wide frame of the the harbour at dusk.'), 'A wide frame of the harbour at dusk.');
  // A silent run has no audio sentence; a run with sound keeps it, and a first frame never has one.
  const withAudio = 'Rain runs down the glass. Audio: soft rain on glass, no music, no speech.';
  assert.equal(tidyWrittenText(withAudio), 'Rain runs down the glass.');
  assert.equal(tidyWrittenText(withAudio, { keepAudio: true }), withAudio);
  assert.equal(tidyWrittenText("The driver's hand rests on the wheel."), "The driver's hand rests on the wheel.", 'apostrophes stay');
  assert.equal(tidyWrittenText(undefined), '');
});

test('The writer\'s quotation marks and buzzwords never reach the checker', async () => {
  const labels: string[] = [];
  const askJson: AskJsonFn = async <T,>(_s: string, user: string, _sc: string, opts: { label: string }) => {
    labels.push(opts.label);
    return { shots: clipNumbers(user).map((n, i) => ({ clip: n, prompt: i === 0 ? GOOD[0].replace('brick oven', '"brick" oven').replace('Hands stoke', 'In a stunning close view, hands stoke') : GOOD[i % GOOD.length] })) } as T;
  };
  const res = await runWritePrompts({
    clips: sampleClips(), treatment, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 }, askJson, onSceneComplete: () => {}, onLog: () => {},
  });
  assert.deepEqual(labels, ['Scene 1 shots'], 'nothing left to rewrite');
  const story = res.clips.filter((c) => c.source !== 'brand');
  assert.ok(story.every((c) => !/["“”]|stunning/.test(c.prompt)));
  assert.ok(story.every((c) => c.issues.every((i) => i.severity !== 'error')), JSON.stringify(story.map((c) => c.issues)));
});

test('A rewrite sees what was written, and a version that is no better is not kept', async () => {
  assert.equal(REPAIR_ROUNDS, 2);
  const speaks = 'A monk speaks to the crowd in a stone hall as grey light falls from a high window and the camera pushes in slowly past the pillars.';
  const worse = 'A monk speaks and whispers to the crowd while the camera pans left and tilts up and a caption appears.';
  const users: string[] = [];
  let first = -1;
  const askJson: AskJsonFn = async <T,>(_s: string, user: string, _sc: string, opts: { label: string }) => {
    users.push(user);
    const nums = clipNumbers(user);
    if (!opts.label.includes('rewrite')) {
      first = nums[0];
      return { shots: nums.map((n, i) => ({ clip: n, prompt: i === 0 ? speaks : GOOD[i % GOOD.length] })) } as T;
    }
    // Round 1 answers with something worse; round 2 with a clean prompt.
    return { shots: rewriteTargets(user).map((n) => ({ clip: n, prompt: opts.label.endsWith('rewrite') ? worse : GOOD[0] })) } as T;
  };
  const logs: string[] = [];
  const res = await runWritePrompts({
    clips: sampleClips(), treatment, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 }, askJson,
    onSceneComplete: () => {}, onLog: (_l, m) => logs.push(m),
  });
  assert.equal(users.length, 3);
  assert.deepEqual(rewriteTargets(users[1]), [first], 'only the flagged clip is asked again');
  assert.match(users[1], new RegExp(`clip ${first}: speech: [^\\n]*\\n  its prompt as written: A monk speaks to the crowd`));
  // Round 1's worse version was dropped, so round 2 is shown the first version again, not the worse one.
  assert.match(users[2], /its prompt as written: A monk speaks to the crowd in a stone hall/);
  assert.ok(logs.some((m) => /kept the earlier version of 1 clip whose rewrite was no better/.test(m)));
  const clip = res.clips.find((c) => c.index === first)!;
  assert.equal(clip.prompt, GOOD[0]);
  assert.equal(clip.rewritten, true);
  assert.ok(clip.issues.every((i) => i.severity !== 'error'));
});

test('A rewrite that only gets worse leaves the first version in place', async () => {
  const speaks = 'A monk speaks to the crowd in a stone hall as grey light falls from a high window and the camera pushes in slowly past the pillars.';
  const worse = 'A monk speaks and whispers to the crowd while the camera pans left and tilts up and a caption appears.';
  let first = -1;
  const askJson: AskJsonFn = async <T,>(_s: string, user: string, _sc: string, opts: { label: string }) => {
    const nums = clipNumbers(user);
    if (!opts.label.includes('rewrite')) {
      first = nums[0];
      return { shots: nums.map((n, i) => ({ clip: n, prompt: i === 0 ? speaks : GOOD[i % GOOD.length] })) } as T;
    }
    return { shots: rewriteTargets(user).map((n) => ({ clip: n, prompt: worse })) } as T;
  };
  const res = await runWritePrompts({
    clips: sampleClips(), treatment, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 }, askJson, onSceneComplete: () => {}, onLog: () => {},
  });
  const clip = res.clips.find((c) => c.index === first)!;
  assert.equal(clip.prompt, speaks);
  assert.deepEqual(clip.issues.filter((i) => i.severity === 'error').map((i) => i.rule), ['speech']);
});

test('isBetterVersion: text over none, then fewer errors, then fewer warnings', () => {
  const v = (prompt: string, errors: number, warnings: number) => ({
    prompt,
    issues: [
      ...Array.from({ length: errors }, () => ({ rule: 'e', severity: 'error' as const, message: '' })),
      ...Array.from({ length: warnings }, () => ({ rule: 'w', severity: 'warning' as const, message: '' })),
    ],
  });
  assert.equal(isBetterVersion(v('new', 2, 0), v('', 1, 0)), true);
  assert.equal(isBetterVersion(v('', 0, 0), v('old', 3, 0)), false);
  assert.equal(isBetterVersion(v('new', 0, 3), v('old', 1, 0)), true);
  assert.equal(isBetterVersion(v('new', 1, 0), v('old', 1, 1)), true);
  assert.equal(isBetterVersion(v('new', 1, 1), v('old', 1, 1)), false);
  assert.equal(isBetterVersion(v('new', 2, 0), v('old', 1, 5)), false);
});

test('Repair flagged clips: AI clips are written again, hand edits are left alone', async () => {
  const speaks = 'A monk speaks to the crowd in a stone hall as grey light falls from a high window and the camera pushes in slowly past the pillars.';
  const story = sampleClips().filter((c) => c.source !== 'brand');
  const all = sampleClips().map((c) => {
    if (c.source === 'brand') return c;
    const i = story.findIndex((s) => s.index === c.index);
    // The first story clip is the AI's and flagged; the second is a flagged hand edit; the rest are clean.
    const prompt = i < 2 ? speaks.replace('stone hall', i === 0 ? 'stone hall' : 'timber barn') : GOOD[i % GOOD.length];
    return { ...c, prompt, source: i === 1 ? ('manual' as const) : ('ai' as const), status: 'ready' as const };
  });
  const checked = recheckAllClips(all, treatment);
  const [aiClip, manualClip] = story;
  assert.equal(isRepairable(checked.find((c) => c.index === aiClip.index)!), true);
  assert.equal(isRepairable(checked.find((c) => c.index === manualClip.index)!), false, 'a hand edit is never repaired');
  const before = promptReadiness(checked);
  assert.equal(before.withErrors, 2);
  assert.equal(before.repairable, 1);
  assert.deepEqual(before.topErrors[0], { rule: 'speech', count: 2 });

  const users: string[] = [];
  const askJson: AskJsonFn = async <T,>(_s: string, user: string) => {
    users.push(user);
    return { shots: rewriteTargets(user).map((n) => ({ clip: n, prompt: GOOD[0] })) } as T;
  };
  const res = await runRepairFlagged({
    clips: checked, treatment, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 }, askJson, onSceneComplete: () => {}, onLog: () => {},
  });
  assert.equal(users.length, 1);
  assert.deepEqual(rewriteTargets(users[0]), [aiClip.index]);
  assert.deepEqual([res.asked, res.improved, res.left], [1, 1, 0]);
  assert.equal(res.clips.find((c) => c.index === aiClip.index)!.prompt, GOOD[0]);
  const manual = res.clips.find((c) => c.index === manualClip.index)!;
  assert.equal(manual.prompt, speaks.replace('stone hall', 'timber barn'));
  assert.equal(manual.source, 'manual');
  const after = promptReadiness(res.clips);
  assert.equal(after.withErrors, 1);
  assert.equal(after.repairable, 0);

  // Nothing left that repair may touch: no call is made.
  const again = await runRepairFlagged({
    clips: res.clips, treatment, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 },
    askJson: async () => { throw new Error('no call expected'); }, onSceneComplete: () => {}, onLog: () => {},
  });
  assert.equal(again.asked, 0);
});

test('promptReadiness counts what is ready, unwritten, failed and blocked', () => {
  const clips = sampleClips();
  const empty = promptReadiness(clips);
  assert.equal(empty.ready, 0);
  assert.equal(empty.unwritten, empty.total);
  assert.equal(empty.percent, 0);
  assert.ok(empty.total > 0 && empty.total < clips.length, 'branded clips are not counted');

  const story = clips.filter((c) => c.source !== 'brand');
  const written = recheckAllClips(
    clips.map((c) => {
      const i = story.findIndex((s) => s.index === c.index);
      if (i < 0) return c;
      if (i === 0) return { ...c, status: 'failed' as const, error: 'x' };
      return { ...c, prompt: GOOD[i % GOOD.length], source: 'ai' as const, status: 'ready' as const };
    }),
    treatment
  );
  const r = promptReadiness(written);
  assert.equal(r.failed, 1);
  assert.equal(r.ready, r.total - 1);
  assert.equal(r.withErrors, 0);
  assert.ok(r.percent < 100, 'a run with a failed clip is never 100% ready');
});
