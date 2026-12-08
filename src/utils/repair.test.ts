import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL_SETTINGS } from '../constants';
import type { AskJsonFn, ClipRecord, Treatment } from '../types';
import { runRegenerateSingleClip, runRewriteClips } from '../services/pipeline';
import {
  convertProblem,
  failedClips,
  flaggedClips,
  flagProblems,
  promptModeMismatches,
  sceneNumberOf,
} from './repair';

function treatment(): Treatment {
  return {
    title: 'T',
    look: { style: 'Shadow puppets.', palette: 'Ochre.', camera: 'Still.', light: 'Candle.', texture: 'Paper.' },
    characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the trench coat', appearance: 'A paper cutout woman.' }],
    locations: [
      { id: 'L1', name: 'Parked Car Interior', kind: 'story', description: 'Car cabin, dashboard.' },
      { id: 'L2', name: 'Hall of the Pendulum', kind: 'symbolic', description: 'A great pendulum.' },
    ],
    scenes: [
      { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
      { number: 2, first_cue: 3, last_cue: 5, location: 'L2', characters: [], idea: 'The pendulum.' },
    ],
    images: {},
    styleFixed: '',
    sound: false,
  };
}

function clip(index: number, extra: Partial<ClipRecord> = {}): ClipRecord {
  return {
    runId: 'r', index, firstCue: index, lastCue: index, partIndex: 1, partTotal: 1, narration: `Line ${index} of the essay.`,
    cueStart: 0, cueEnd: 1, slotStart: 0, slotEnd: 1, cueSeconds: 5, slotSeconds: 5, targetSeconds: 5, frames: 121,
    actualSeconds: 5.04, deltaSeconds: 0, driftAfter: 0, timelineIn: 0, timelineOut: 5.04,
    prompt: `The camera holds on scene ${index}.`, source: 'ai', status: 'ready', issues: [], rewritten: false,
    ...extra,
  } as ClipRecord;
}

const ERROR = { rule: 'cut', severity: 'error' as const, message: 'a scene change inside one shot' };
const WARNING = { rule: 'length', severity: 'warning' as const, message: 'a little long' };

test('Batch repairs pick only the clips they mean, never hand-edited or branded ones', () => {
  const clips = [
    clip(1, { status: 'failed', prompt: '' }),
    clip(2, { issues: [ERROR] }),
    clip(3, { issues: [WARNING] }),
    clip(4, { source: 'manual', issues: [ERROR] }),
    clip(5, { source: 'brand', status: 'failed' }),
  ];
  assert.deepEqual(failedClips(clips).map((c) => c.index), [1]);
  assert.deepEqual(flaggedClips(clips).map((c) => c.index), [2]);
  assert.deepEqual(flaggedClips(clips, true).map((c) => c.index), [2, 3]);
  assert.equal(flagProblems(clips[2]), null);
  assert.deepEqual(flagProblems(clips[2], true), ['length: a little long']);
  assert.equal(sceneNumberOf(clips[3], treatment()), 2);
  assert.equal(sceneNumberOf(clip(99), treatment()), 2, 'past the last scene is the last scene');
});

test('Clips written in another format are found, older prompts counting as whole shots with the full cast', () => {
  const clips = [
    clip(1, { writtenForFirstFrame: true, writtenForReferences: true }),
    clip(2),
    clip(3, { writtenForFirstFrame: true, writtenForReferences: false }),
    clip(4, { source: 'manual' }),
    clip(5, { prompt: '' }),
    clip(6, { source: 'brand' }),
  ];
  const target = { firstFrames: true, references: true };
  const found = promptModeMismatches(clips, target);
  assert.deepEqual(found.convertible.map((c) => c.index), [2, 3]);
  assert.deepEqual(found.manual.map((c) => c.index), [4]);
  assert.match(convertProblem(clips[1], target), /^it was written as one whole shot, with the cast's full appearance; write it again as a first frame and a motion from it, naming the cast by tag/);
  assert.deepEqual(promptModeMismatches(clips, { firstFrames: false, references: false }).convertible.map((c) => c.index), [1, 3]);
});

test('A batch rewrite sends each scene its own problems, keeps protected clips, and keeps prompts when a scene fails', async () => {
  const clips = [clip(1, { issues: [ERROR] }), clip(2, { source: 'manual' }), clip(3, { issues: [ERROR] }), clip(4), clip(5, { source: 'brand' })];
  const calls: Array<{ label: string; user: string }> = [];
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, _schema: string, opts: { label: string }) => {
    calls.push({ label: opts.label, user });
    if (opts.label.startsWith('Scene 2')) throw new Error('HTTP 500');
    // The model also answers for the hand-edited clip: that answer is ignored.
    return { shots: [{ clip: 1, prompt: 'The camera pushes in on the dashboard as rain streaks the glass.' }, { clip: 2, prompt: 'Overwritten?' }] } as T;
  };
  const logs: string[] = [];
  const res = await runRewriteClips({
    clips, treatment: treatment(), modelSettings: DEFAULT_MODEL_SETTINGS, askJson, onLog: (l, m) => logs.push(`${l}: ${m}`),
    // Asks for every clip, protected ones too: the batch must still leave those alone.
    problemsFor: (c) => (c.issues.length > 0 || c.source !== 'ai' ? ['fix it'] : null),
    what: 'Fix',
  });
  assert.deepEqual(calls.map((c) => c.label).sort(), ['Scene 1 fix', 'Scene 2 fix']);
  assert.match(calls.find((c) => c.label === 'Scene 1 fix')!.user, /REWRITE ONLY THESE CLIPS[^\n]*\nclip 1: fix it$/);
  const byIdx = new Map(res.clips.map((c) => [c.index, c]));
  assert.equal(byIdx.get(1)!.prompt, 'The camera pushes in on the dashboard as rain streaks the glass.');
  assert.equal(byIdx.get(2)!.prompt, 'The camera holds on scene 2.', 'the hand-edited clip is untouched');
  assert.equal(byIdx.get(3)!.prompt, 'The camera holds on scene 3.', 'the failed scene keeps its prompt');
  assert.equal(res.asked, 2);
  assert.equal(res.changed, 1);
  assert.ok(logs.some((l) => /^warn: Scene 2: rewrite attempt failed \(HTTP 500\); keeping its prompts\./.test(l)), logs.join('\n'));
});

test('A clip regenerated with a note and motion only keeps its first frame and its view', async () => {
  const t = treatment();
  t.locations[0].views = [{ key: 'passenger', name: 'from the passenger seat', camera: 'At the passenger seat.' }];
  const clips = [
    clip(1, { writtenForFirstFrame: true, framePrompt: 'Lena sits at the wheel, seen from the passenger seat.', view: 'passenger' }),
    clip(2, { writtenForFirstFrame: true, framePrompt: 'The dashboard glows.' }),
  ];
  let sent = '';
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string) => {
    sent = user;
    return { shots: [{ clip: 1, prompt: 'Lena lowers her phone and looks out at the rain.', frame: 'A different frame entirely.', view: 'windshield' }] } as T;
  };
  const out = await runRegenerateSingleClip({
    allClips: clips, targetClipIndex: 1, treatment: t, modelSettings: DEFAULT_MODEL_SETTINGS, askJson, onLog: () => {},
    firstFrames: true, note: '  slower,   and no phone glow ', keepFrame: true,
  });
  assert.match(sent, /clip 1: THE DIRECTOR'S NOTE, to follow before anything else: slower, and no phone glow; its first frame is fixed and stays exactly as it is: "Lena sits at the wheel, seen from the passenger seat\."/);
  const regenerated = out.find((c) => c.index === 1)!;
  assert.equal(regenerated.prompt, 'Lena lowers her phone and looks out at the rain.');
  assert.equal(regenerated.framePrompt, 'Lena sits at the wheel, seen from the passenger seat.');
  assert.equal(regenerated.view, 'passenger');

  // Without motion only, the new frame is taken.
  const fresh = await runRegenerateSingleClip({ allClips: clips, targetClipIndex: 1, treatment: t, modelSettings: DEFAULT_MODEL_SETTINGS, askJson, onLog: () => {}, firstFrames: true });
  assert.equal(fresh.find((c) => c.index === 1)!.framePrompt, 'A different frame entirely.');
  assert.doesNotMatch(sent, /DIRECTOR'S NOTE/);
});
