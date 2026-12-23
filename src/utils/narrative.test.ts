import { calendarMarks, motionRisks, reconcileSheets, sequenceRisks, wrongCoast } from './staging';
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
import { artStyle, carryConflict, chooseAssets, conceptChecks, referenceProblems, repetition, storyDigest } from './semantic';
import { auditClips, compiledProblems } from './storyAudit';
import type { StoryFinding, VisualAsset } from '../types';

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
    if (schema === 'storyReview') return { findings: [] } as T;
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
    askJson: async (...args) => { assert.ok(['beats', 'storyReview'].includes(args[2])); return p.askJson(...args); } });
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
  assert.match(build().summary.consistencyNotes.join(' '), /Clip 2 starts fresh.*preceding/);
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


const character = (id: string, ageStage: string): VisualAsset => ({
  id, ageStage, kind: 'character', name: 'Traveler', identity: 'traveler', description: ageStage + ' in simple brown leather sandals.',
});

test('Cue 102 divides sequential age variants at the aligned phrase and samples both parts', async () => {
  const p = prepare([cue(1, 0, 11, 'First as a child and then as an elder.')]);
  p.run.wordTimes = [['and', 5.25, 5.5], ['then', 5.5, 6]];
  const b: VisualBeat = { ...beat(p.run.cues[0]), temporalMode: 'sequence', reveal: 'and then',
    image: 'First a child, then an elder.', before: 'A child kneels.', after: 'An elder sits.',
    beforeRefs: ['C1'], afterRefs: ['C2'], references: ['C1','C2'] };
  const assets = [character('C1','child'), character('C2','elder')];
  const result = await runWriteTreatment({ ...p, askJson: async <T>(...args: Parameters<AskJsonFn>) => {
    if (args[2] === 'beats') return { beats: [b] } as T;
    if (args[2] === 'library') return { assets } as T;
    return p.askJson<T>(...args);
  } });
  const { clips, treatment } = result;
  assert.deepEqual(clips.map(c => c.shot?.concept), [b.before, b.after]);
  assert.equal(clips[0].cueEnd, 5.25);
  assert.ok(clips.every(c => !c.shot?.cut && isLegalFrameCount(c.frames, FRAME_GRIDS.minimax_h3)));
  assert.equal(clips[0].timelineOut, clips[1].timelineIn);
  assert.deepEqual(clips.map(c => c.shot!.references.map(a => a.id)), [['C1'],['C2']]);
  for (const c of clips) c.prompt = c.framePrompt = '{C' + c.index + '} pauses.';
  const { storyboard } = buildStoryboard({ ...p.run, treatment }, clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const { selectSample } = await import('../../scripts/render-sample.mjs');
  const sample = selectSample(storyboard, { clips: clips.map(c => ({ cue: 1, cue_last: 1, queue_id: c.index })) }, [1]);
  assert.equal(sample.matches.length, 2);
  assert.equal(sample.storyboard.stages.at(-1)!.tasks.length, 2);
  assert.deepEqual(compiledProblems(storyboard, clips), []);
});

test('Cues 8, 44, 45, 58 and 103 require compatible ages. Cues 73 and 86 distinguish geography and comparison.', async () => {
  const { clips } = await runWriteTreatment(prepare());
  const c = clips[1];
  c.shot!.references = [character('C1','young adult')];
  for (const prompt of ['A small child version of {C1}.', 'The elderly {C1} sits.', '{C1} is flanked by his child self and elderly self.']) {
    assert.ok(referenceProblems({ ...c, prompt }).length);
  }
  c.shot!.references.push(character('C2','child'), character('C3','elder'));
  assert.deepEqual(referenceProblems({ ...c, prompt: 'Adult {C1}, child {C2} and elderly {C3}.' }), []);
  c.shot!.references = [{ id: 'L1', kind: 'location', name: 'Beach', description: 'Golden dunes and shoreline.' }];
  assert.ok(referenceProblems({ ...c, prompt: 'Open sea {L1} outside the wooden hull.' }).length);
  assert.deepEqual(referenceProblems({ ...c, prompt: 'Water washes up on {L1}.' }), []);
  const comparison = { ...beat(sample[0]), temporalMode: 'comparison' as const, image: 'Two eras side by side in a diptych.' };
  assert.deepEqual(conceptChecks(comparison), []);
  assert.ok(conceptChecks({ ...comparison, temporalMode: 'sequence' }).length);
  assert.ok(conceptChecks({ ...comparison, temporalMode: 'simultaneous', reveal: 'then' }).length);
});

test('Clips 42 and 48 never inherit a seated pose or a group in place of one standing person', async () => {
  const { clips: [a,b] } = await runWriteTreatment(prepare());
  a.shot!.cut = undefined;
  b.shot!.continuity = 'continue';
  b.framePrompt = 'Hermes stands alone.';
  a.framePrompt = 'Hermes sits beside the teacher.';
  assert.match(carryConflict(a,b), /poses/);
  a.framePrompt = 'Three figures stand together.';
  assert.match(carryConflict(a,b), /cast/);
  a.framePrompt = b.framePrompt;
  a.states = { opening: 'standing', ending: 'seated', unchanged: false };
  b.states = { opening: 'seated', ending: 'seated', unchanged: true };
  assert.ok(carryConflict(a,b));
  a.states = b.states = { opening: 'standing', ending: 'standing', unchanged: true };
  assert.equal(carryConflict(a,b), '');
});

test('One review targets weak demonstrations, keeps good motifs, resumes after a cap and rejects bad repairs', async () => {
  const examples = [
    ['Picture every age at once.', 'Three ages beneath the same tree.'],
    ['Grow beyond time.', 'Seasons change around a fixed silhouette.'],
    ['Hold the cosmos as a thought.', 'A star field rests in a translucent silhouette.'],
    ['Collect fire, water, dry and moist.', 'Flame, droplets, dry leaves and water.'],
    ['Hold earth, sea and sky at once.', 'A vertical composition spans seabed, hillside and sky.'],
    ['Keep the marked week in view.', 'One red circle on the same calendar.'],
    ['The sky is mirrored in the basin.', 'A reflection in the basin.'],
    ['The feet remain on earth.', 'Feet stay planted.'],
  ];
  const p = prepare(examples.map(([text], i) => cue(i+1,i*7,i*7+6,text)));
  let checkpoint: NarrativeDraft | undefined, reviews = 0, attempts = 0;
  const askJson: AskJsonFn = async <T>(...args: Parameters<AskJsonFn>) => {
    const json = JSON.parse(args[1]);
    if (args[2] === 'storyReview') {
      reviews++;
      assert.equal(json.rows.length, examples.length);
      return { findings: examples.slice(0,6).map(([,correction], i): StoryFinding => ({
        cue: i+1, category: 'meaning', severity: 'blocking', reason: 'The image misses the relationship.',
        correction, preserve: 'The teaching.',
      })) } as T;
    }
    if (args[2] === 'beats' && json.requested[0].risks) {
      if (++attempts === 1) throw new SpendingCapError('stop');
      assert.deepEqual(json.requested.map((r: SrtCue) => r.number), [1,2,3,4,5,6]);
      return { beats: json.requested.map((r: SrtCue & { beat: VisualBeat; risks: string[] }) => {
        assert.ok(r.risks.some(v => v.includes(examples[r.number-1][1])));
        return { ...r.beat, image: examples[r.number-1][1], references: r.number === 6 ? ['BAD'] : [] };
      }) } as T;
    }
    return p.askJson<T>(...args);
  };
  await assert.rejects(runWriteTreatment({ ...p, askJson, onCheckpoint: async d => { checkpoint = d; } }), SpendingCapError);
  const result = await runWriteTreatment({ ...p, run: { ...p.run, planning: checkpoint }, askJson });
  assert.equal(reviews, 1);
  assert.equal(result.clips[1].shot!.concept, examples[1][1]);
  assert.equal(result.clips[6].shot!.concept, examples[6][0]);
  assert.deepEqual(result.treatment.narrative!.storyReview?.repaired, [1,2,3,4,5]);
  assert.ok(checkDirected({ ...result.clips[5], prompt: 'A traveler.', framePrompt: 'A traveler.', review: rate(high) }).issues.some(i => i.severity === 'error'));
});

test('Critical semantic omissions override numerical praise, length alone does not', async () => {
  const { clips } = await runWriteTreatment(prepare());
  const c = { ...clips[1], prompt: 'A person thinks.', framePrompt: 'A quiet face.', review: rate({ ...high, coverage: 1 }) };
  assert.ok(c.review.score < 100);
  assert.ok(checkDirected(c).issues.some(i => i.severity === 'error'));
  assert.throws(() => rate({ ...high, temporalAccuracy: 6 }));
  assert.deepEqual(checkDirected({ ...c, review: rate(high) }).issues, []);
});

test('Motivated repetition is advisory. Long scripts retain passage context and risky cues.', async () => {
  const { treatment, clips } = await runWriteTreatment(prepare());
  const plan = treatment.narrative!;
  plan.beats = Array.from({length: 100}, (_, i) => ({ ...beat(sample[0]), cue: i+1, image: 'An extended pause. '.repeat(40),
    signature: { subject: 'person', action: 'rest', environment: 'room', framing: 'close', viewpoint: 'level', lighting: 'soft', palette: 'cool' } }));
  const flags = repetition(plan.beats);
  assert.ok(flags.some(f => f.category === 'lighting'));
  assert.ok(flags.every(f => f.severity === 'advisory'));
  const digest = JSON.parse(storyDigest(plan, new Map(), [], [97], 16000));
  assert.ok(digest.passages.length && digest.risks[0][0] === 97);
  const before = structuredClone(clips);
  auditClips(clips,plan);
  assert.deepEqual(clips,before);
});

test('Final H3 output removes compulsory lighting and shoe conflicts, checks dependencies and protects custom art', async () => {
  const p = prepare();
  const { treatment, clips } = await runWriteTreatment(p);
  const c = clips[1];
  c.shot!.references = [character('C1','adult')];
  c.framePrompt = c.prompt = '{C1} stands barefoot in the surf.';
  const { storyboard } = buildStoryboard({ ...p.run,treatment }, [c], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const tasks = storyboard.stages.flatMap(g => g.tasks);
  for (const t of tasks) assert.doesNotMatch(String(t.params.prompt), /warm rim light|gentle glow/i);
  for (const t of tasks.slice(1)) assert.doesNotMatch(String(t.params.prompt), /sandals/);
  assert.equal(artStyle({ ...DEFAULT_STYLE_SETTINGS, line: 'Cold blue.' }).line, 'Cold blue.');
  assert.deepEqual(compiledProblems(storyboard,[c]), []);
  tasks.at(-1)!.params.image_start = '@missing';
  tasks.at(-1)!.params.prompt += ' <Subject 99>';
  assert.equal(compiledProblems(storyboard,[c]).length, 2);
});

test('Essential references precede decorative assets and overflow remains explicit', () => {
  const refs = Array.from({length:10}, (_, i) => character('C'+(i+1),'adult'));
  const b = { ...beat(sample[0]), references: refs.map(a => a.id), essentialRefs: ['C10'] };
  const picked = chooseAssets([b],refs);
  assert.equal(picked.references[0].id,'C10');
  assert.equal(picked.references.length,8);
  assert.equal(picked.overflow,false);
  assert.equal(chooseAssets([{ ...b, essentialRefs:b.references }],refs).overflow,true);
});

test('A malformed review cannot replace the checkpoint or target nonexistent cues', async () => {
  const p = prepare();
  let saved: NarrativeDraft | undefined;
  await assert.rejects(runWriteTreatment({ ...p, onCheckpoint: async d => { saved = d; },
    askJson: async <T>(...args: Parameters<AskJsonFn>) => args[2] === 'storyReview' ?
      { findings: [{ cue: 404, category: 'meaning', severity: 'blocking', reason: 'Wrong cue.', correction: 'Change it.' }] } as T :
      p.askJson<T>(...args) }), /Invalid whole-story review/);
  assert.equal(saved?.beats.length, 3);
  assert.equal(saved?.storyReview, undefined);
});

test('Short ordered instructions retain one timed cut and keep destination assets out of the opening', async () => {
  const p = prepare([cue(1, 0, 5, 'Place the seed then water the tray.')]);
  const sequence = { ...beat(p.run.cues[0]), temporalMode: 'sequence', reveal: 'then water',
    before: 'A seed.', after: 'A watering can.', references: ['O1'], beforeRefs: [], afterRefs: ['O1'] };
  const result = await runWriteTreatment({ ...p, askJson: async <T>(...args: Parameters<AskJsonFn>) => {
    if (args[2] === 'beats') return { beats: [sequence] } as T;
    if (args[2] === 'library') return { assets: [{ id: 'O1', kind: 'object', name: 'Can', description: 'Tin watering can.' }] } as T;
    return p.askJson<T>(...args);
  } });
  assert.equal(result.clips.length, 1);
  const c = result.clips[0];
  assert.equal(c.shot!.cut?.source, 'estimated');
  assert.deepEqual(c.shot!.secondOnly, ['O1']);
  c.prompt = 'A seed drops.';
  c.framePrompt = 'The seed beside {O1}.';
  c.secondPrompt = 'Water flows from {O1}.';
  assert.ok(bindingErrors(c).some(e => e.includes('Premature')));
  c.framePrompt = 'A seed.';
  assert.deepEqual(bindingErrors(c), []);
});

test('Historical, scientific, conditional and meditative scripts keep their claims and advisory holds without repairs', async () => {
  const lines = ['In 1843 she publishes the notes.', 'The moon blocks sunlight, casting a shadow.',
    'If the shadow passed here, the sky might darken.', 'Do not move your hands.', 'Wait for one breath.'];
  const p = prepare(lines.map((line,i) => cue(i+1,i*7,i*7+6,line)));
  let batches = 0;
  const result = await runWriteTreatment({ ...p, askJson: async <T>(...args: Parameters<AskJsonFn>) => {
    if (args[2] === 'beats') batches++;
    if (args[2] === 'storyReview') {
      assert.deepEqual(JSON.parse(args[1]).rows.map((row: string[]) => row[1]), lines);
      return { findings: [{ cue: 5, category: 'variety', severity: 'advisory', reason: 'Deliberate hold.',
        correction: 'Keep stillness.', preserve: 'Rest.' }] } as T;
    }
    return p.askJson<T>(...args);
  } });
  assert.equal(batches,1);
  assert.equal(result.clips.at(-1)?.shot?.findings?.[0].severity, 'advisory');
  assert.deepEqual(result.treatment.narrative!.beats.map(b => b.image), lines);
});

test('H3 waterline cutaway excludes beach sheets even under coastal light, but permits a grounded ship', async () => {
  const shore: VisualAsset = { id: 'L3', kind: 'location', name: 'Ocean shore', description: 'Coastal beach with wet sand.' };
  const hold: VisualAsset = { id: 'L4', kind: 'location', name: 'Hold', description: 'A sealed timber hold.' };
  const image = 'The open ocean shore just outside the hull in coastal daylight.';
  const b = { ...beat(sample[0]), image, mustShow: image, references: ['L4','L3'], essentialRefs: ['L4','L3'] };
  const [fixed] = reconcileSheets([b], [shore, hold]);
  assert.deepEqual(fixed.references, ['L4']);
  assert.deepEqual(fixed.essentialRefs, ['L4']);
  assert.doesNotMatch(fixed.image, /shore/);
  assert.deepEqual(b.references, ['L4','L3']);
  assert.equal(wrongCoast(shore, 'The beached wooden hull rests on sand.'), false);
  assert.equal(wrongCoast(shore, 'The open ocean from the shore.'), false);
  assert.equal(wrongCoast(shore, 'The open ocean rolls outside the hull in coastal daylight.'), true);
  const { clips } = await runWriteTreatment(prepare());
  const bad = checkDirected({ ...clips[1], shot: { ...clips[1].shot!, references: [hold, shore] },
    prompt: '{L4} and {L3}. ' + image, framePrompt: '{L4} under the hatch.', review: rate(high) });
  assert.ok(bad.issues.some(i => i.rule === 'reference' && i.severity === 'error'));
  assert.ok(bad.review!.score < 75);
});

test('Age tableaux reuse visible variants of one identity, never an unrelated cast member', async () => {
  const assets = ['adult','unborn','elder','departed','elder'].map((ageStage,i): VisualAsset => ({
    kind: 'character', name: 'Actor', description: ageStage, ageStage, id: 'C' + (i+1), identity: i === 4 ? 'Teacher' : 'Student',
  }));
  const prev = { ...beat(sample[0]), references: assets.map(a => a.id) };
  const next = { ...beat(sample[1]), boundary: 'continue' as const, image: 'All life-stage silhouettes remain.', references: ['C1'] };
  assert.deepEqual(reconcileSheets([prev,next], assets)[1].references, ['C1','C2','C3','C4']);
  const narration = 'See yourself unborn, old, and dead all at once.';
  assert.ok(sequenceRisks({ ...next, image: 'A child and elder.' }, narration).length);
  const { clips } = await runWriteTreatment(prepare());
  const c = { ...clips[1], narration, shot: { ...clips[1].shot!, references: assets },
    prompt: '{C1} stands alongside {C2}, {C3} and {C4}.' };
  assert.deepEqual(motionRisks(c), []);
  assert.ok(motionRisks({ ...c, prompt: 'A child beside an elder.' }).length);
  assert.ok(referenceProblems({ ...c, prompt: '{C1} amid silhouettes from unborn to departed.' }).length);
});

test('A returning object stays in an unchanged setup through an insert, never across a change', () => {
  const book: VisualAsset = { id: 'O1', kind: 'object', name: 'Open notebook', description: 'Clothbound' };
  const row = (image: string, ...references: string[]) => ({ ...beat(sample[0]), boundary: 'continue' as const, image, references });
  const beats = [row('Open notebook','L1','O1'),row('Calendar','L1'),row('Same desk','L1'),row('Reader','L1','O1')];
  const result = reconcileSheets(beats, [book]);
  assert.deepEqual(result[2].references,['L1','O1']);
  assert.match(result[2].image, /Open notebook/);
  beats[2].references = ['L2'];
  assert.deepEqual(reconcileSheets(beats, [book])[2].references,['L2']);
});

test('Opening reveal and duplicated person enter targeted repair even with perfect model ratings', async () => {
  const p = prepare([cue(1, 0, 6, 'A vast library surrounds her.')]);
  const { clips, treatment } = await runWriteTreatment(p);
  const c = { ...clips[0], framePrompt: 'A wide view of the bookshelf.', prompt: 'The camera pulls back revealing the bookshelf.',
    review: rate(high), source: 'ai' as const };
  const flagged = checkDirected(c);
  assert.ok(flagged.review!.score < 100);
  assert.ok(flagged.issues.some(i => i.rule === 'visual_risk'));
  const result = await writeDirected({ ...p, clips: [flagged], treatment });
  assert.equal(result.improved, 1);
  assert.equal(result.clips[0].review?.score, 100);
  const double = checkDirected({ ...c, shot: { ...c.shot!, references: [character('C1','adult')] },
    framePrompt: '{C1} sits at a desk.', prompt: '{C1} sits inside while a double-exposure silhouette of {C1} stands on a shore.' });
  assert.ok(double.issues.some(i => i.rule === 'visual_risk'));
  assert.ok(double.review!.score < 100);
});

test('Calendar prose preserves the mark without weekday lettering and scores account for all axes', () => {
  assert.equal(calendarMarks('A red-circled Friday calendar.'), 'A blank calendar grid with one square circled in red.');
  assert.doesNotMatch(cleanDirection('A paper calendar with a red circle around Monday.'), /Monday/);
  assert.equal(cleanDirection('They arrived last Sunday.'), 'They arrived last Sunday.');
  for (const key of ['coverage','temporalAccuracy','referenceFit','plausibility','passageProgression']) {
    assert.ok(rate({ ...high, [key]: 2 }).score < 100);
  }
  assert.ok(rate({ ...high, blocker: 'Wrong subject.' }).score < 75);
});

test('The writer receives reconciled geography even if the reviewer and staging repair both miss it', async () => {
  const p = prepare([cue(1,0,6,'The ocean moves beyond the hull.')]);
  const b = { ...beat(p.run.cues[0]), image: 'The open ocean shore just outside the hull in coastal daylight.',
    references: ['L1','L2'], essentialRefs: ['L1','L2'] };
  const askJson: AskJsonFn = async <T>(...args: Parameters<AskJsonFn>) => {
    if (args[2] === 'beats') return { beats: [b] } as T;
    if (args[2] === 'library') return { assets: [
      { id: 'L1', kind: 'location', name: 'Timber hold', description: 'Oak hull.' },
      { id: 'L2', kind: 'location', name: 'Beach', description: 'Shoreline.' },
    ] } as T;
    return p.askJson<T>(...args);
  };
  const { treatment, clips } = await runWriteTreatment({ ...p, askJson });
  assert.deepEqual(treatment.narrative!.beats[0].references,['L1']);
  assert.deepEqual(clips[0].shot!.references.map(a => a.id),['L1']);
  assert.doesNotMatch(clips[0].shot!.concept, /shore/);
});

test('Special character sheets keep their described form in the compiled storyboard', async () => {
  const p = prepare([cue(1, 0, 6, 'A fleeting silhouette.')]);
  const { treatment, clips } = await runWriteTreatment(p);
  clips[0].shot!.references = [character('C1','elderly departed')];
  clips[0].framePrompt = clips[0].prompt = '{C1} fades in soft light.';
  const { storyboard } = buildStoryboard({ ...p.run, treatment }, clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const prompt = String(storyboard.stages[0].tasks[0].params.prompt);
  assert.match(prompt, /described form/);
  assert.doesNotMatch(prompt, /neutral posture/);
});
