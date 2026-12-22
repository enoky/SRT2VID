import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_APP_SETTINGS, DEFAULT_EXPORT_SETTINGS, DEFAULT_MODEL_SETTINGS, DEFAULT_STYLE_SETTINGS, FRAME_GRIDS } from '../constants';
import { RESPONSE_SCHEMAS } from '../services/responseSchemas';
import { SpendingCapError } from '../services/geminiClient';
import { stagingRisks } from '../services/narrative';
import { betterShot, checkDirected, cleanDirection, rate, writeDirected } from '../services/directedShots';
import { runWriteTreatment, runWritePrompts } from '../services/pipeline';
import type { AskJsonFn, ClipRecord, NarrativeDraft, RunRecord, SrtCue, VisualBeat } from '../types';
import { buildClipRecordsFromCut, planCut } from './cut';
import { buildQueueJson, validateForExport } from './exporter';
import { frameCheckPrompt, framesToCheck } from './frameCheck';
import { isLegalFrameCount } from './frameGrid';
import { bindingErrors } from './h3';
import { internalCut, newRunSettings, parseWordTimes } from './narrativeCut';
import { parseSrt } from './srt';
import { buildStoryboard } from './storyboard';

const settings = structuredClone(DEFAULT_APP_SETTINGS);
settings.cut.frameGrid = 'minimax_h3';
const { cut, branding } = newRunSettings(settings);
const options = { modelSettings: DEFAULT_MODEL_SETTINGS, onLog() {}, onSceneComplete() {} };
const cue = (number: number, start: number, end: number, text: string): SrtCue => ({ number, start, end, text });
const sample = [cue(1, 0, 2.9, 'At a desk.'), cue(2, 3, 6, 'Now the ocean.'), cue(3, 6.2, 11, 'The ocean stretches before you.')];
function beat(c: SrtCue): VisualBeat {
  return { cue: c.number, image: c.text, meaning: 'Immediate presence.', approach: 'demonstrate',
    connection: '', avoid: 'Travel', mustShow: c.text, motif: 'ocean', references: [],
    boundary: c.number === 2 ? 'contrast' : 'change', reveal: '', continuity: 'independent' };
}
const high = { relevance: 5, clarity: 5, interest: 5, education: 5, progression: 5, continuity: 5, problem: '', blocker: '' };
function prepare(cues: SrtCue[] = sample) {
  const initial = planCut(cues, cut, branding);
  const clips = buildClipRecordsFromCut('director', initial);
  const run = { id: 'director', cues, style: DEFAULT_STYLE_SETTINGS, cutSettings: cut, branding,
    exportSettings: DEFAULT_EXPORT_SETTINGS, cutSummary: initial.summary, brandingApplied: false } as RunRecord;
  const askJson: AskJsonFn = async <T>(system: string, user: string, schema: string) => {
    assert.ok(RESPONSE_SCHEMAS[schema]);
    const { requested } = JSON.parse(user);
    if (schema === 'narrative') return { title: 'Scope', argument: 'Reach', arc: 'Expansion', motifs: ['ocean'],
      passages: [{ first: 1, last: cues.length, pace: 'idea', purpose: 'Contrast', essential: 'reach' }] } as T;
    if (schema === 'beats') return { beats: requested.map(beat) } as T;
    if (schema === 'directedShotsFull') {
      assert.match(system, /350–500/);
      return { shots: requested.map(({ clip, shot }: ClipRecord & { clip: number }) => ({
        clip, frame: 'A hand rests on oak.', prompt: 'The fingers relax against the oak.',
        second: shot?.cut ? 'A swell breaks on pale sand.' : '',
      })) } as T;
    }
    if (schema === 'critique') return { reviews: requested.map(({ clip }: { clip: number }) => ({ clip, ...high })) } as T;
    throw new Error(schema);
  };
  return { ...options, run, clips, askJson };
}

test('New H3 runs opt out of stock branding, preserving custom branding and LTX', () => {
  assert.equal(cut.h3Director, 'narrative');
  assert.equal(branding.enabled, false);
  assert.equal(newRunSettings(DEFAULT_APP_SETTINGS).branding.enabled, true);
  const custom = structuredClone(settings);
  custom.branding.intro[0].prompt = 'Custom';
  assert.equal(newRunSettings(custom).branding.enabled, true);
  custom.cut.h3Branding = false;
  assert.equal(newRunSettings(custom).branding.enabled, false);
});

test('When a contrast must merge it gets one timed cut. Break apart longer passages.', async () => {
  const p = prepare();
  const { treatment, clips } = await runWriteTreatment(p);
  assert.deepEqual(clips.map(c => [c.firstCue, c.lastCue]), [[1, 2], [3, 3]]);
  assert.equal(clips[0].shot?.cut?.seconds, 3);
  const output = await runWritePrompts({ ...p, clips, treatment });
  const { storyboard } = buildStoryboard({ ...p.run, treatment }, output.clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const video = String(storyboard.stages.at(-1)!.tasks[0].params.prompt);
  assert.match(video, /\[keyframe completion\]/);
  assert.match(video, /\[Shot 2\] At 00:03\.000, A swell/);
  assert.doesNotMatch(video, /\n\n|Immediate presence|<Subject/);
  assert.match(frameCheckPrompt(framesToCheck(storyboard)[0], new Set()), /Immediate presence/);
  const base = buildQueueJson(output.clips, { ...DEFAULT_EXPORT_SETTINGS, modelType: 'minimax_h3_fl2va' }, DEFAULT_STYLE_SETTINGS);
  assert.match(base[0].params.prompt, /^integrated_multimodal_description: \[Shot 1\]/);
  assert.match(base[0].params.prompt, /\[Shot 2\] At 00:03.000/);
  assert.equal(base[0].params.prompt.split('\n').length, 3);
  assert.deepEqual(validateForExport(output.clips, 'minimax_h3'), []);
});

test('SubGen timing accepts valid aligned words and falls back on SRT for unmatched timing', async () => {
  const cues = [cue(1, 0, 8, 'At a desk then on shore')];
  const { treatment, clips } = await runWriteTreatment(prepare(cues));
  const plan = treatment.narrative!;
  plan.beats[0].reveal = 'then on shore';
  const words = parseWordTimes('[["At",null,null],["then",4.5,4.8],["on",4.9,5],["shore",5.1,5.5]]');
  assert.equal(internalCut(clips[0], plan, cues, words)?.seconds, 4.5);
  assert.equal(internalCut(clips[0], plan, cues, [['wrong', 2, 3]])?.source, 'estimated');
  assert.throws(() => parseWordTimes('[["bad",null,1]]'));
});

test('References bind by ID, a reveal stays out of the opening, independent callbacks stay fresh', async () => {
  const p = prepare();
  const { treatment, clips } = await runWriteTreatment(p);
  const sheet = { id: 'O1', name: 'Vessel', kind: 'object' as const, description: 'Blue ceramic pot.' };
  const person = { id: 'C1', name: 'Reader', kind: 'character' as const, description: 'Green coat.' };
  const place = { id: 'L1', name: 'Shore', kind: 'location' as const, description: 'Pale sand.' };
  const first = clips[0];
  first.shot!.references = [person, sheet, place];
  first.prompt = '{C1} releases {O1}.';
  first.framePrompt = '{C1} holds {O1}.';
  first.secondPrompt = 'A wave breaks on {L1}.';
  const second = clips[1];
  second.prompt = 'A wave rises.';
  second.framePrompt = 'A low swell.';
  const run = { ...p.run, treatment };
  const { storyboard, summary } = buildStoryboard(run, clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const [refs, frames, video] = storyboard.stages;
  assert.equal(summary.objectReferences, 1);
  assert.deepEqual(refs.tasks.map(t => t.key), ['char_C1', 'obj_O1', 'loc_L1']);
  assert.deepEqual(frames.tasks[0].params.image_refs, ['@char_C1', '@obj_O1']);
  assert.equal(frames.tasks[1].params.image_refs, undefined);
  const prompt = String(video.tasks[0].params.prompt);
  assert.match(prompt, /<Subject 3> is the location from <Picture 4>/);
  assert.match(prompt, /<Subject 3> \(appears in \[Shot 2\]\)/);
  assert.doesNotMatch(prompt, /\{[COL]\d+\}/);
  assert.equal(bindingErrors(first).length, 0);
  assert.ok(bindingErrors({ ...first, prompt: '{C7}' }).length);
  const noStart = { ...DEFAULT_EXPORT_SETTINGS, storyboard: { ...DEFAULT_EXPORT_SETTINGS.storyboard!, firstFrames: false } };
  const referencesOnly = buildStoryboard(run, clips, noStart, DEFAULT_STYLE_SETTINGS).storyboard.stages.at(-1)!.tasks;
  assert.match(String(referencesOnly[0].params.prompt), /\[reference generation\]/);
  assert.match(String(referencesOnly[0].params.prompt), /<Subject 1> is the character from <Picture 1>/);
  assert.doesNotMatch(String(referencesOnly[1].params.prompt), /\[\]/);
});

test('Review checkpoint survives a spending stop and repairs only weak AI shots twice at most', async () => {
  const p = prepare();
  const { treatment, clips } = await runWriteTreatment(p);
  let saved: ClipRecord[] = [];
  clips[1].source = 'manual';
  clips[1].prompt = 'Protected.';
  const stopped = await writeDirected({ ...p, treatment, clips, onSceneComplete(batch) { saved = batch; },
    askJson: async (...args) => {
      if (args[2] === 'critique') throw new SpendingCapError('Budget');
      return p.askJson(...args);
    } });
  assert.ok(stopped.stoppedByCap);
  assert.equal(saved[0].issues[0].rule, 'pending_review');
  let writes = 0;
  const result = await writeDirected({ ...p, treatment, clips: stopped.clips,
    askJson: async <T>(...args: Parameters<AskJsonFn>) => {
      if (args[2] === 'critique') return { reviews: [{ ...high, clip: 1, relevance: [2, 1, 5][writes] }] } as T;
      writes++;
      return p.askJson<T>(...args);
    } });
  assert.equal(writes, 2);
  assert.equal(result.clips[1].prompt, 'Protected.');
  assert.equal(result.clips[0].review?.score, 100);
  assert.equal(rate({ ...high, relevance: 0 }).score, 65);
  assert.equal(checkDirected({ ...result.clips[0], prompt: 'She is motionless and perfectly still.' }).issues.some(i => i.rule === 'static'), false);
});

test('A saved outline resumes without replanning, missing cue responses fail closed', async () => {
  const p = prepare();
  let draft: NarrativeDraft | undefined;
  await assert.rejects(runWriteTreatment({ ...p, onCheckpoint: async d => { draft = d; },
    askJson: async <T>(...args: Parameters<AskJsonFn>) => args[2] === 'beats' ? { beats: [] } as T : p.askJson<T>(...args) }), /Incomplete/);
  assert.ok(draft);
  const result = await runWriteTreatment({ ...p, run: { ...p.run, planning: draft },
    askJson: async (...args) => { assert.equal(args[2], 'beats'); return p.askJson(...args); } });
  assert.equal(result.treatment.narrative?.beats.length, 3);
});

test('Long essay covers every cue on the H3 grid, including both ends and final padding', async () => {
  const cues = process.env.NARRATION_SRT ? parseSrt(readFileSync(process.env.NARRATION_SRT, 'utf8')).cues :
    Array.from({ length: 114 }, (_, i) => cue(i + 1, i * 5.8, (i + 1) * 5.8 - 0.3, 'A sample line.'));
  const p = prepare(cues);
  const { treatment, clips, cutSummary } = await runWriteTreatment(p);
  assert.deepEqual(treatment.narrative!.beats.map(b => b.cue), cues.map(c => c.number));
  assert.ok(clips.every(c => c.shot && isLegalFrameCount(c.frames, FRAME_GRIDS.minimax_h3)));
  assert.equal(clips[0].firstCue, 1);
  assert.equal(clips.at(-1)!.lastCue, cues.length);
  assert.ok(cutSummary.totalSeconds >= cues.at(-1)!.end + 2);
  const result = await runWritePrompts({ ...p, clips, treatment });
  assert.deepEqual(validateForExport(result.clips, 'minimax_h3'), []);
  if (process.env.NARRATION_SRT) console.log({ cues: cues.length, clips: clips.length, seconds: cutSummary.totalSeconds, drift: cutSummary.peakDriftSeconds });
});

test('A final clip at the grid ceiling borrows one step from available earlier headroom', () => {
  const cues = [cue(1, 0, 6.94, 'On land.'), cue(2, 6.94, 21.82, 'At sea.')];
  const draft: NarrativeDraft = { version: 1, outline: { title: '', argument: '', arc: '', motifs: [], passages: [] }, beats: cues.map(beat) };
  const p = planCut(cues, { ...cut, endGapSeconds: 0 }, branding, [], [], draft);
  assert.ok(p.summary.finalDriftSeconds >= 0);
  assert.equal(p.clips[1].timelineIn, p.clips[0].timelineOut);
  assert.ok(p.clips.every(c => isLegalFrameCount(c.frames, FRAME_GRIDS.minimax_h3)));
});

test('First frames use only explicit continuation, and never continue from a split shot', async () => {
  const p = prepare([cue(1, 0, 6, 'He dips the pen.'), cue(2, 6, 12, 'Ink falls.')]);
  const { treatment, clips } = await runWriteTreatment(p);
  const { clips: frames } = await runWritePrompts({ ...p, treatment, clips });
  frames[1].shot!.continuity = 'continue';
  const build = () => buildStoryboard({ ...p.run, treatment }, frames, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.equal(build().storyboard.version, 2);
  assert.deepEqual(build().storyboard.stages[1].tasks[1].params.image_refs, ['@frame_clip0001']);
  frames[0].shot!.cut = { cue: 1, seconds: 3, phrase: 'pen', source: 'word' };
  assert.equal(build().summary.continuityFrames, 0);
});

test('Unrelated scripts keep their own subject and a one-cue passage can stand alone', async () => {
  for (const text of [
    'In 1843 Lovelace describes a mechanical calculation.',
    'Can a part reveal the structure of a whole?',
    'Keep both feet planted and relax the hands.',
    'I watched my father repair the gate.',
    'A solar eclipse occurs when the Moon obscures the Sun.',
  ]) {
    const result = await runWriteTreatment(prepare([cue(1, 0, 6, text)]));
    assert.equal(result.clips[0].shot?.concept, text);
    assert.deepEqual(result.clips[0].shot?.references, []);
    assert.equal(result.treatment.scenes.length, 1);
  }
});

test('A cue-based comparison includes transitive inputs and keeps the original bundle untouched', async () => {
  const { selectSample } = await import('../../scripts/render-sample.mjs');
  const p = prepare([cue(1, 0, 6, 'The traveler sits.'), cue(2, 6, 12, 'The traveler waits.'), cue(3, 12, 19, 'The shore.')]);
  const { treatment, clips } = await runWriteTreatment(p);
  const { clips: written } = await runWritePrompts({ ...p, clips, treatment });
  written[1].shot!.continuity = 'continue';
  const { storyboard } = buildStoryboard({ ...p.run, treatment }, written, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const manifest = { clips: written.map(c => ({ cue: c.firstCue, cue_last: c.lastCue, queue_id: c.index })) };
  const sample = selectSample(storyboard, manifest, [2]);
  assert.equal(sample.storyboard.stages[1].tasks.length, 2);
  assert.equal(sample.storyboard.stages.at(-1).tasks.length, 1);
  assert.equal(sample.matches[0].seed, 100002);
  assert.equal(storyboard.stages.at(-1)!.tasks[1].params.seed, undefined);
  assert.throws(() => selectSample(storyboard, manifest, [8]));
});

test('Renderable changes below the legacy merge threshold get separate clips', () => {
  const cues = [cue(1, 0, 5, 'Inside.'), cue(2, 5, 10, 'Outside.')];
  const draft: NarrativeDraft = { version: 1, outline: { title: '', argument: '', arc: '', motifs: [], passages: [] },
    beats: cues.map(c => ({ ...beat(c), boundary: 'change' })) };
  assert.equal(planCut(cues, cut, branding).clips.length, 1);
  assert.equal(planCut(cues, cut, branding, [], [], draft).clips.length, 2);
  cues[1].start = cues[0].end = 3;
  const merged = buildClipRecordsFromCut('change', planCut(cues, cut, branding, [], [], draft));
  assert.equal(merged.length, 1);
  assert.equal(internalCut(merged[0], draft, cues)?.seconds, 3);
  draft.beats[1].boundary = 'continue';
  assert.equal(internalCut(merged[0], draft, cues), undefined);
});

test('A short phrase reveal with recovery room does not absorb a third setting', () => {
  const cues = [cue(1, 0, 4, 'At desk then ashore'), cue(2, 4, 7.6, 'A teacher.'), cue(3, 7.6, 14, 'The sky.')];
  const draft: NarrativeDraft = { version: 1, outline: { title: '', argument: '', arc: '', motifs: [], passages: [] },
    beats: cues.map(beat) };
  draft.beats[0].reveal = 'then ashore';
  const clips = buildClipRecordsFromCut('reveal', planCut(cues, cut, branding, [], [], draft));
  assert.deepEqual(clips.map(c => [c.firstCue, c.lastCue]), [[1, 1], [2, 3]]);
  assert.equal(internalCut(clips[0], draft, cues)?.seconds, 2);
  assert.equal(clips[0].frames, 107);
  assert.ok(Math.abs(clips[1].driftAfter) < 17 / 24);
});

test('High-scoring criticisms trigger targeted repair and use the previous ending across cuts', async () => {
  const p = prepare();
  const { treatment, clips } = await runWriteTreatment(p);
  const written = await writeDirected({ ...p, treatment, clips });
  const target = written.clips[1];
  target.review = rate({ ...high, problem: 'The room morphs into the sea.' });
  const result = await writeDirected({ ...p, treatment, clips: written.clips,
    askJson: async <T>(...args: Parameters<AskJsonFn>) => {
      const { requested } = JSON.parse(args[1]);
      assert.deepEqual(requested.map((r: {clip: number}) => r.clip), [2]);
      assert.equal(requested[0].previousAction, 'A swell breaks on pale sand.');
      if (args[2] === 'directedShotsFull') {
        assert.match(requested[0].problems[0].message, /morphs/);
        return { shots: [{ clip: 2, frame: 'A rocky coast.', prompt: 'Foam settles on the sand.', second: '' }] } as T;
      }
      return p.askJson<T>(...args);
    } });
  assert.equal(result.asked, 1);
  assert.equal(result.improved, 1);
  assert.equal(result.clips[1].prompt, 'Foam settles on the sand.');
  assert.equal(result.clips[1].repairAttempts, 1);
});

test('Planning notes stay out of the H3 summary and second-only assets stay out of stills', async () => {
  const p = prepare();
  const { treatment, clips } = await runWriteTreatment(p);
  const written = await writeDirected({ ...p, treatment, clips });
  const c = written.clips[0];
  c.shot!.concept = 'Leave room for subtitles, as before.';
  c.shot!.references = [{ id: 'L1', kind: 'location', name: 'Beach', description: 'Warm sand.' }];
  c.secondPrompt = 'Foam rolls across {L1}.';
  const board = buildStoryboard({ ...p.run, treatment }, written.clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const prompt = String(board.storyboard.stages.at(-1)!.tasks[0].params.prompt);
  assert.doesNotMatch(prompt, /subtitles|as before/);
  assert.match(prompt, /Foam rolls across <Subject 1>/);
  assert.deepEqual(bindingErrors(c), []);
  assert.match(bindingErrors({ ...c, framePrompt: 'A view of {L1}.' }).join(' '), /Second-shot/);
});

test('A flagged staging pass runs before asset design and checkpoints the corrected plan', async () => {
  const p = prepare([cue(1, 0, 6, 'At home.'), cue(2, 6, 14, 'At home then on shore.')]);
  const [home, away] = p.run.cues.map(beat);
  home.references = ['C1', 'L1'];
  away.references = ['C1', 'L1', 'L2'];
  away.image = 'A seated traveler also stands on shore.';
  assert.equal(stagingRisks(home).length, 0);
  assert.equal(stagingRisks(away).length, 1);
  assert.equal(stagingRisks({ ...away, reveal: 'then on shore' }).length, 0);
  assert.ok(stagingRisks({ ...home, image: 'An older, steady Hermes waits.' }).length);
  assert.ok(stagingRisks({ ...home, image: 'A laptop shows the inbox.' }).length);
  let checks = 0;
  let checkpoint: NarrativeDraft | undefined;
  const askJson: AskJsonFn = async <T>(...args: Parameters<AskJsonFn>) => {
    const { requested, ids } = JSON.parse(args[1]);
    if (args[2] === 'beats') {
      if (!requested[0].risks) return { beats: [home, away] } as T;
      checks++;
      assert.deepEqual(requested.map((b: SrtCue) => b.number), [2]);
      return { beats: [{ ...away, image: 'The traveler stands on the shore.', references: ['C1', 'L2'] }] } as T;
    }
    if (args[2] === 'library') {
      assert.ok(checkpoint?.stagingReviewed);
      return { assets: ids.map((id: string) => ({ id, kind: id.startsWith('C') ? 'character' : 'location',
        name: 'Example', description: 'Clear detail.' })) } as T;
    }
    return p.askJson<T>(...args);
  };
  const result = await runWriteTreatment({ ...p, askJson, onCheckpoint: async d => { checkpoint = d; } });
  assert.deepEqual(result.clips[1].shot!.references.map(a => a.id), ['C1', 'L2']);
  await runWriteTreatment({ ...p, askJson, run: { ...p.run, planning: checkpoint } });
  assert.equal(checks, 1);
});

test('A duplicated character in a blended room and shore is caught even at 100/100', async () => {
  const { clips } = await runWriteTreatment(prepare());
  const c = clips[0];
  c.shot!.references = [
    { id: 'C1', kind: 'character', name: 'Traveler', description: 'A young scholar.' },
    { id: 'L1', kind: 'location', name: 'Room', description: 'Oak desk.' },
    { id: 'L2', kind: 'location', name: 'Beach', description: 'Wet sand.' },
  ];
  c.review = rate(high);
  c.framePrompt = 'An older, steady {C1} sits in {L1}.';
  c.prompt = '{C1} sits in {L1}. The walls give way to {L2}. {C1} also stands on sand.';
  c.shot!.cut = undefined;
  const flags = checkDirected(c).issues.map(i => i.rule);
  assert.ok(flags.includes('staging'));
  assert.ok(flags.includes('age_reference'));
  c.framePrompt = c.prompt = '{C1} sits in {L1}.';
  c.shot!.cut = { seconds: 3, cue: 2, source: 'cue', phrase: 'Now the ocean.' };
  c.secondPrompt = '{C1} stands on {L2}.';
  assert.deepEqual(checkDirected(c).issues, []);
});

test('AI screen cleanup leaves manual prose alone and a safe repair can drop one relevance point', async () => {
  const { clips } = await runWriteTreatment(prepare());
  const prompt = 'A silver laptop displaying a neat, unreadable inbox layout of horizontal rows.';
  const blocked = checkDirected({ ...clips[1], framePrompt: 'An open laptop.', prompt, review: rate(high) });
  assert.equal(blocked.prompt, prompt);
  assert.ok(blocked.issues.some(i => i.rule === 'screen_content'));
  assert.equal(cleanDirection('Rows of messages on paper.'), 'Rows of messages on paper.');
  const safe = checkDirected({ ...blocked, prompt: cleanDirection(prompt), review: rate({ ...high, relevance: 4 }) });
  assert.equal(safe.prompt, 'A silver laptop casting a soft diffuse glow.');
  assert.ok(betterShot(safe, blocked));
  assert.ok(!betterShot({ ...safe, review: rate({ ...high, relevance: 3 }) }, blocked));
  assert.ok(!betterShot(safe, { ...blocked, issues: [] }));
});

test('Full prose joins each shot independently, compact mode keeps the original schema', async () => {
  const p = prepare();
  const { treatment, clips } = await runWriteTreatment(p);
  for (const detail of ['full', 'compact'] as const) {
    treatment.narrative!.detail = detail;
    const result = await writeDirected({ ...p, clips: [clips[0]], treatment,
      askJson: async <T>(...args: Parameters<AskJsonFn>) => {
        if (args[2] === 'critique') return p.askJson<T>(...args);
        assert.equal(args[2], detail === 'full' ? 'directedShotsFull' : 'directedShots');
        assert.ok(RESPONSE_SCHEMAS[args[2]]);
        return { shots: [{ clip: 1, frame: 'A hand.', prompt: 'Fingers curl.', second: 'A wave rises.',
          ...(detail === 'full' ? { action: 'The hand opens.', ending: 'It rests.', secondAction: 'It breaks.', secondEnding: 'Foam settles.' } : {}) }] } as T;
      } });
    assert.equal(result.clips[0].prompt, detail === 'full' ? 'Fingers curl. The hand opens. It rests.' : 'Fingers curl.');
    assert.equal(result.clips[0].secondPrompt, detail === 'full' ? 'A wave rises. It breaks. Foam settles.' : 'A wave rises.');
  }
});
