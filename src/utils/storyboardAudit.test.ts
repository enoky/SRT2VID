import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EXPORT_SETTINGS, DEFAULT_STORYBOARD_SETTINGS, DEFAULT_STYLE_SETTINGS } from '../constants';
import type { ClipRecord, RunRecord, Treatment } from '../types';
import { buildStoryboard, type StoryboardResult } from './storyboard';
import { auditStoryboard, bindingFixes, frameWaves } from './storyboardAudit';

const CAST = [
  { id: 'C1', name: 'Lena', kind: 'recurring' as const, tag: 'the woman in the trench coat', appearance: 'A tall woman in a belted trench coat.' },
  { id: 'C2', name: 'Otto', kind: 'recurring' as const, tag: 'the old clockmaker in grey overalls', appearance: 'A stooped old man.' },
  { id: 'C3', name: 'Mira', kind: 'recurring' as const, tag: 'the girl with the red umbrella', appearance: 'A small girl.' },
  { id: 'C4', name: 'Bram', kind: 'recurring' as const, tag: 'the baker with flour-dusted sleeves', appearance: 'A broad man.' },
  { id: 'C5', name: 'Ines', kind: 'recurring' as const, tag: 'the violinist in the velvet jacket', appearance: 'A thin woman.' },
];

function treatment(sceneCast: string[] = ['C1']): Treatment {
  return {
    title: 'T',
    look: { style: 'Shadow puppets.', palette: '', camera: '', light: '', texture: '' },
    characters: CAST,
    locations: [{ id: 'L1', name: 'Clock Shop', kind: 'story', description: 'A narrow shop full of clocks.' }],
    scenes: [{ number: 1, first_cue: 1, last_cue: 9, location: 'L1', characters: sceneCast, idea: 'In the shop.' }],
    images: {},
    styleFixed: '',
    sound: false,
  };
}

function clip(index: number, prompt: string, extra: Partial<ClipRecord> = {}): ClipRecord {
  return {
    runId: 'r', index, firstCue: index, lastCue: index, partIndex: 1, partTotal: 1, narration: `Line ${index}.`,
    cueStart: 0, cueEnd: 1, slotStart: 0, slotEnd: 1, cueSeconds: 5, slotSeconds: 5, targetSeconds: 5, frames: 107,
    actualSeconds: 4.46, deltaSeconds: 0, driftAfter: 0, timelineIn: 0, timelineOut: 4.46,
    prompt, source: 'ai', status: 'ready', issues: [], rewritten: false, sceneNumber: 1,
    ...extra,
  } as ClipRecord;
}

function build(t: Treatment, clips: ClipRecord[]): StoryboardResult {
  const run = { id: 'r', name: 'Run', srtFileName: 'run.srt', treatment: t } as unknown as RunRecord;
  const exportSettings = { ...DEFAULT_EXPORT_SETTINGS, storyboard: { ...DEFAULT_STORYBOARD_SETTINGS, firstFrames: false } };
  return buildStoryboard(run, clips, exportSettings, DEFAULT_STYLE_SETTINGS);
}

test('A clip naming its pictured cast by their exact tag passes the binding check', () => {
  const t = treatment();
  const clips = [clip(1, 'The woman in the trench coat winds a brass clock as the camera holds.')];
  const result = build(t, clips);
  assert.deepEqual(result.storyboard.stages.find((s) => s.name === 'video')!.tasks[0].params.image_refs, ['@char_C1', '@loc_L1']);
  assert.deepEqual(auditStoryboard(result, clips, t), []);
});

test('A person named only by name gets a picture that nothing binds, and the fix asks for the exact tag', () => {
  const t = treatment();
  const clips = [clip(1, 'Lena winds a brass clock as the camera holds.')];
  const findings = auditStoryboard(build(t, clips), clips, t);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'unbound-tag');
  assert.match(findings[0].message, /^Lena \(C1\) gets a reference picture, but the shot never uses their exact tag "the woman in the trench coat", so nothing tells the video model which person is <Subject 1>\./);
  assert.match(findings[0].fix!, /exact tag "the woman in the trench coat", word for word/);
});

test('An altered tag outside the scene\'s cast leaves the person without a picture; inside it, the picture goes unbound', () => {
  const prompt = 'A figure in a long trench coat winds a brass clock.';
  // Not in the scene's cast: the scanner needs an exact match, so no picture is given.
  const outside = treatment([]);
  const clipsA = [clip(1, prompt)];
  const a = auditStoryboard(build(outside, clipsA), clipsA, outside);
  assert.deepEqual(a.map((f) => [f.kind, f.characterId]), [['altered-tag', 'C1']]);
  assert.match(a[0].message, /seems to show Lena \(C1\) in other words than their tag/);
  // In the cast: the loose match gives the picture, but the altered words do not bind it.
  const inside = treatment(['C1']);
  const b = auditStoryboard(build(inside, clipsA), clipsA, inside);
  assert.deepEqual(b.map((f) => f.kind), ['unbound-tag']);
  // One shared word is not enough to read as that person.
  const clipsC = [clip(1, 'A coat hangs by the door of the shop.')];
  assert.deepEqual(auditStoryboard(build(outside, clipsC), clipsC, outside), []);
});

test('A fifth named person gets no picture, and is reported', () => {
  const t = treatment(['C1', 'C2', 'C3', 'C4', 'C5']);
  const clips = [clip(1, `${CAST.map((c) => c.tag.replace(/^the /, 'The ')).join(', ')} gather in the shop.`)];
  const findings = auditStoryboard(build(t, clips), clips, t);
  const over = findings.filter((f) => f.kind === 'over-cap');
  assert.deepEqual(over.map((f) => f.characterId), ['C5']);
  assert.match(over[0].message, /carries at most 4 people's pictures/);
  assert.equal(over[0].fix, undefined, 'a rewrite cannot make room');
});

test('Faults in the bundle itself are errors: picture numbers, stray subjects, and tasks that do not exist', () => {
  const t = treatment();
  const clips = [clip(1, 'The woman in the trench coat winds a brass clock.')];
  const result = build(t, clips);
  const task = result.storyboard.stages.find((s) => s.name === 'video')!.tasks[0];
  task.params.prompt = `${String(task.params.prompt)}\n<Picture 5> and <Subject 7> again.`;
  result.storyboard.stages.find((s) => s.name === 'references')!.tasks = result.storyboard.stages
    .find((s) => s.name === 'references')!
    .tasks.filter((x) => x.key !== 'loc_L1');
  const kinds = auditStoryboard(result, clips, t).map((f) => `${f.severity} ${f.kind}`);
  assert.deepEqual(kinds.sort(), ['error missing-task', 'error picture-numbers', 'error subject-numbers']);
});

test('Binding fixes rewrite AI clips only, and frame waves follow each chain of first frames', () => {
  const t = treatment();
  const clips = [clip(1, 'Lena winds a clock.'), clip(2, 'Lena smiles.', { source: 'manual' })];
  const fixes = bindingFixes(auditStoryboard(build(t, clips), clips, t), clips);
  assert.deepEqual([...fixes.keys()], [1]);

  const frames = (key: string, prev?: string) => ({ key, label: key, params: { image_refs: ['@char_C1', ...(prev ? [`@${prev}`] : [])] } });
  const result = {
    storyboard: { stages: [{ name: 'frames', tasks: [frames('frame_clip0001'), frames('frame_clip0002', 'frame_clip0001'), frames('frame_clip0003', 'frame_clip0002'), frames('frame_clip0004')] }] },
  } as unknown as StoryboardResult;
  assert.deepEqual(Object.fromEntries(frameWaves(result)), { frame_clip0001: 1, frame_clip0002: 2, frame_clip0003: 3, frame_clip0004: 1 });
});
