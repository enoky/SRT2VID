import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BRANDING, DEFAULT_CUT_SETTINGS, DEFAULT_MODEL_SETTINGS, DEFAULT_STYLE_SETTINGS } from '../constants';
import type { AskJsonFn, ClipRecord, RunRecord, TreatmentCheckpoint } from '../types';
import { runWriteTreatment, treatmentFingerprintFor } from '../services/pipeline';
import { SpendingCapError, UserAbortError } from '../services/geminiClient';
import { checkpointStages, describeCheckpoint, newTreatmentCheckpoint, usableCheckpoint } from './treatmentCheckpoint';
import { buildRunBackup, cloneRun, parseRunBackup, prepareImport } from './runBackup';

const CUE_COUNT = 130; // two chunks of 65

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  const cues = Array.from({ length: CUE_COUNT }, (_, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text: `Line ${i + 1} of the essay.` }));
  return {
    id: 'run-cp', name: 'Checkpoints', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
    ...overrides,
  } as unknown as RunRecord;
}

/**
 * A Gemini stand-in that answers every pass, records the labels it was asked, and fails as told: `failOn` names a
 * label and what to throw there.
 */
function makeAsk(tagImages: string, failOn?: { label: string; error: () => Error }) {
  const labels: string[] = [];
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
    labels.push(opts.label);
    if (failOn && opts.label === failOn.label) throw failOn.error();
    if (schema === 'look') {
      return {
        title: 'The Essay',
        look: { style: 'Shadow puppets.' },
        characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the trench coat' }],
        locations: [
          { id: 'L1', name: 'Parked Car Interior', kind: 'story', description: 'Car cabin.' },
          { id: 'L2', name: 'Hall of the Pendulum', kind: 'symbolic', description: 'A great pendulum.' },
        ],
      } as T;
    }
    if (schema === 'images' && opts.label.startsWith('Line images (chunk')) {
      const range = user.match(/THE LINES \((\d+) to (\d+)\)/)!;
      const images = [];
      for (let cue = Number(range[1]); cue <= Number(range[2]); cue++) {
        images.push({ cue, image: `In L1, C1 sits in the car (${tagImages} ${cue}).` });
      }
      return { images } as T;
    }
    if (schema === 'scenes') {
      const range = user.match(/\((\d+) to (\d+)\)/)!;
      return { scenes: [{ first_cue: Number(range[1]), last_cue: Number(range[2]), location: 'L1', characters: ['C1'], idea: 'x' }] } as T;
    }
    return {} as T;
  };
  return { labels, askJson };
}

async function writeUntilFailure(run: RunRecord, failOn: { label: string; error: () => Error }) {
  const saved: TreatmentCheckpoint[] = [];
  const first = makeAsk('first', failOn);
  await assert.rejects(
    runWriteTreatment({
      run, clips: [], askJson: first.askJson, onLog: () => {}, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 },
      onCheckpoint: (cp) => saved.push(cp),
    })
  );
  assert.ok(saved.length > 0, 'progress was saved before the failure');
  return { last: saved[saved.length - 1], firstLabels: first.labels };
}

test('A treatment stopped in its line images resumes at the chunk it stopped on, keeping the finished ones', async () => {
  const run = makeRun();
  const { last } = await writeUntilFailure(run, { label: 'Line images (chunk 2/2)', error: () => new UserAbortError() });
  assert.equal(last.next, 'images');
  assert.equal(last.imageChunksDone, 1);
  assert.equal(last.title, 'The Essay');
  assert.equal(Object.keys(last.images).length, 65);
  assert.equal(describeCheckpoint(last), 'Line images · chunk 2 of 2');
  assert.deepEqual(
    checkpointStages(last).filter((s) => s.state === 'done').map((s) => s.id),
    ['look', 'kinds', 'places', 'layouts']
  );

  const again = makeAsk('second');
  const logs: string[] = [];
  const res = await runWriteTreatment({
    run, clips: [], askJson: again.askJson, onLog: (l, m) => logs.push(`${l}: ${m}`), modelSettings: DEFAULT_MODEL_SETTINGS, checkpoint: last,
  });
  assert.ok(!again.labels.includes('The look'), 'the look is not paid for twice');
  assert.ok(!again.labels.includes('Line images (chunk 1/2)'), 'the finished chunk is not paid for twice');
  assert.ok(again.labels.includes('Line images (chunk 2/2)'));
  assert.ok(logs.includes('info: Resuming the treatment from: Line images · chunk 2 of 2.'), logs.join('\n'));
  assert.equal(res.treatment.title, 'The Essay');
  assert.match(res.treatment.images[10], /first 10/);
  assert.match(res.treatment.images[100], /second 100/);
  assert.equal(res.treatment.scenes[res.treatment.scenes.length - 1].last_cue, CUE_COUNT);
});

test('A failed scenes chunk keeps the other chunk\'s scenes, and the resume plans only the missing one', async () => {
  const run = makeRun();
  const { last } = await writeUntilFailure(run, { label: 'Scenes (chunk 2/2)', error: () => new Error('HTTP 500') });
  assert.equal(last.next, 'scenes');
  assert.ok(last.scenesByChunk[0], 'the first chunk\'s scenes were saved');
  assert.equal(last.scenesByChunk[1], null);
  assert.equal(describeCheckpoint(last), 'Scenes · 1 of 2 chunks done');

  const again = makeAsk('second');
  const res = await runWriteTreatment({ run, clips: [], askJson: again.askJson, onLog: () => {}, modelSettings: DEFAULT_MODEL_SETTINGS, checkpoint: last });
  assert.deepEqual(again.labels.filter((l) => l.startsWith('Scenes') || l.startsWith('Line images (chunk')), ['Scenes (chunk 2/2)']);
  assert.match(res.treatment.images[1], /first 1\)/, 'the images come from the first run');
  const firstChunk = last.scenesByChunk[0]!.map((s) => [s.first_cue, s.last_cue]);
  assert.deepEqual(res.treatment.scenes.slice(0, firstChunk.length).map((s) => [s.first_cue, s.last_cue]), firstChunk);
  assert.ok(res.treatment.scenes.some((s) => s.first_cue === 66));
  assert.equal(res.treatment.scenes[res.treatment.scenes.length - 1].last_cue, CUE_COUNT);
});

test('A treatment paused by the spending cap after its scenes resumes at varying the repeats', async () => {
  const run = makeRun();
  const { last } = await writeUntilFailure(run, {
    label: 'Line images (varying repeats)',
    error: () => new SpendingCapError('cap'),
  });
  assert.equal(last.next, 'vary');
  assert.ok(last.scenesByChunk.every(Boolean));

  const again = makeAsk('second');
  await runWriteTreatment({ run, clips: [], askJson: again.askJson, onLog: () => {}, modelSettings: DEFAULT_MODEL_SETTINGS, checkpoint: last });
  assert.equal(again.labels[0], 'Line images (varying repeats)', 'it picks up exactly where it paused');
  assert.ok(!again.labels.some((l) => l.startsWith('Scenes')));
});

test('Progress saved for another narration or style is not resumed: the treatment starts over', async () => {
  const run = makeRun();
  const { last } = await writeUntilFailure(run, { label: 'Line images (chunk 2/2)', error: () => new UserAbortError() });
  assert.equal(last.fingerprint, treatmentFingerprintFor(run, []));

  const restyled = makeRun({ style: { ...DEFAULT_STYLE_SETTINGS, look: 'Charcoal drawing.' } });
  assert.notEqual(treatmentFingerprintFor(restyled, []), last.fingerprint);
  const again = makeAsk('second');
  const logs: string[] = [];
  await runWriteTreatment({
    run: restyled, clips: [], askJson: again.askJson, onLog: (l, m) => logs.push(`${l}: ${m}`), modelSettings: DEFAULT_MODEL_SETTINGS, checkpoint: last,
  });
  assert.equal(again.labels[0], 'The look');
  assert.ok(logs.some((l) => l.startsWith('warn: The saved treatment progress no longer matches this run')));

  // A checkpoint whose look is missing, or of another chunk layout, is refused as well.
  assert.equal(usableCheckpoint({ ...last, look: undefined }, last.fingerprint, 2), null);
  assert.equal(usableCheckpoint(last, last.fingerprint, 3), null);
  assert.ok(usableCheckpoint(last, last.fingerprint, 2));
  assert.equal(usableCheckpoint(newTreatmentCheckpoint('x', 2, 't'), 'x', 2)?.next, 'look');
});

// ------------------------------------------------------------------ backups

function clip(index: number, source: ClipRecord['source'], prompt: string): ClipRecord {
  return {
    runId: 'run-cp', index, firstCue: index, lastCue: index, partIndex: 1, partTotal: 1, narration: `Line ${index}`,
    cueStart: 0, cueEnd: 1, slotStart: 0, slotEnd: 1, cueSeconds: 1, slotSeconds: 1, targetSeconds: 1, frames: 121,
    actualSeconds: 5.04, deltaSeconds: 0, driftAfter: 0, timelineIn: 0, timelineOut: 5.04,
    prompt, source, status: prompt ? 'ready' : 'pending', issues: [], rewritten: false,
    ...(source === 'ai' ? { framePrompt: 'A still.', writtenForFirstFrame: true } : {}),
  } as ClipRecord;
}

function fullRun(): { run: RunRecord; clips: ClipRecord[] } {
  const run = {
    ...makeRun(),
    srtFileName: 'essay.srt', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', srtRepairs: [],
    cutSummary: { clipCount: 3 }, exportSettings: { modelType: 'ltx2' },
    treatment: { title: 'T', look: {}, characters: [], locations: [], scenes: [], images: { 1: 'x' }, styleFixed: '', sound: false },
    treatmentCheckpoint: newTreatmentCheckpoint('abc', 2, 'T'),
    usage: { promptTokens: 10, outputTokens: 5, thinkingTokens: 0, estimatedCostUsd: 0.5, calls: 3 },
    logs: [{ id: '1', time: '', level: 'info', message: 'hi' }], clipCount: 3, doneCount: 2, errorCount: 0,
  } as unknown as RunRecord;
  return { run, clips: [clip(1, 'brand', 'Logo sting.'), clip(2, 'ai', 'A car at night.'), clip(3, 'manual', 'My own shot.')] };
}

test('A run backup round-trips whole, treatment progress included', () => {
  const { run, clips } = fullRun();
  const parsed = parseRunBackup(JSON.stringify(buildRunBackup(run, clips)));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.backup.run, run);
  assert.deepEqual(parsed.backup.clips, clips);
});

test('A damaged or foreign file is refused with a reason', () => {
  const { run, clips } = fullRun();
  const backup = buildRunBackup(run, clips);
  const refuse = (value: unknown, pattern: RegExp) => {
    const res = parseRunBackup(typeof value === 'string' ? value : JSON.stringify(value));
    assert.ok(!res.ok);
    assert.match(res.error, pattern);
  };
  refuse('{not json', /not valid JSON/);
  refuse({ queue: [] }, /not a run backup/);
  refuse({ ...backup, version: 99 }, /newer than this app reads/);
  refuse({ ...backup, run: { ...run, cues: [] } }, /no subtitle cues/);
  refuse({ ...backup, run: { ...run, treatment: { title: 'x' } } }, /treatment is damaged/);
  refuse({ ...backup, clips: [clips[0], { index: 2 }] }, /Clip 2 of the backup is damaged/);
  // Older runs without usage or logs are filled in.
  const { usage: _u, logs: _l, ...bare } = run;
  const old = parseRunBackup(JSON.stringify({ ...backup, run: bare }));
  assert.ok(old.ok);
  assert.equal(old.backup.run.usage.calls, 0);
  assert.deepEqual(old.backup.run.logs, []);
});

test('An imported run never overwrites one already here', () => {
  const { run, clips } = fullRun();
  const backup = buildRunBackup(run, clips);
  const fresh = prepareImport(backup, new Set(['other']));
  assert.equal(fresh.run.id, 'run-cp');
  assert.equal(fresh.renamed, false);

  const clash = prepareImport(backup, new Set(['run-cp']), () => 'run-new');
  assert.equal(clash.run.id, 'run-new');
  assert.equal(clash.run.name, 'Checkpoints (imported)');
  assert.ok(clash.clips.every((c) => c.runId === 'run-new'));
  assert.equal(backup.run.id, 'run-cp', 'the backup itself is left as it was');
});

test('Duplicating a run copies it whole, or keeps the treatment and clears every prompt but the branded ones', () => {
  const { run, clips } = fullRun();
  const full = cloneRun(run, clips, 'full', { id: 'run-copy' });
  assert.equal(full.run.id, 'run-copy');
  assert.equal(full.run.name, 'Checkpoints (copy)');
  assert.deepEqual(full.clips.map((c) => c.prompt), ['Logo sting.', 'A car at night.', 'My own shot.']);
  assert.ok(full.clips.every((c) => c.runId === 'run-copy'));
  assert.equal(full.run.usage.estimatedCostUsd, 0, 'the copy\'s spending cap counts from zero');
  assert.ok(full.run.treatmentCheckpoint);
  full.clips[1].prompt = 'changed';
  assert.equal(clips[1].prompt, 'A car at night.', 'the copy shares nothing with the original');

  const fresh = cloneRun(run, clips, 'treatment', { id: 'run-t' });
  assert.equal(fresh.run.name, 'Checkpoints (treatment copy)');
  assert.deepEqual(fresh.run.treatment, run.treatment);
  assert.equal(fresh.run.treatmentCheckpoint, undefined);
  assert.deepEqual(fresh.clips.map((c) => [c.source, c.prompt]), [['brand', 'Logo sting.'], ['pending', ''], ['pending', '']]);
  assert.equal(fresh.clips[1].framePrompt, undefined);
  assert.equal(fresh.clips[1].writtenForFirstFrame, undefined);
});
