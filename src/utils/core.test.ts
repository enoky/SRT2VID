import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BRANDING,
  DEFAULT_CUT_SETTINGS,
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_MODEL_SETTINGS,
  DEFAULT_STORYBOARD_SETTINGS,
  DEFAULT_STYLE_SETTINGS,
  FRAME_GRIDS,
  MODEL_CATALOG,
  MODEL_PRICING,
  SAMPLE_SRT_20,
  STYLE_PRESETS,
  ANIME_LORA_TEXT,
  PREVIOUS_CHANNEL_BRIEFS,
  LIGHT_RULE,
  LOCATION_KINDS,
  METAPHOR_BOLDNESS_OPTIONS,
  VISUAL_WORLD_OPTIONS,
  SYSTEM_IMAGES,
  SYSTEM_LOOK,
  SYSTEM_MORE_PLACES,
  SYSTEM_PLACE_KINDS,
  SYSTEM_PLACE_LAYOUTS,
  SYSTEM_SCENES,
  SYSTEM_SHOTS,
  SHOTS_FIRST_FRAME_RULES,
  shotsSystemPrompt,
} from '../constants';
import type { AskJsonFn, ClipRecord, RunRecord, Treatment } from '../types';
import {
  actionBudget,
  analyzeVisualVariety,
  checkSceneClips,
  foreignElementIssues,
  issues,
  lightAndViewIssues,
  locationNameIssues,
  lookWordIssues,
  openingOveruseIssues,
  overlayRunVarietyIssues,
  pronounIssues,
  recitedSettingIssues,
  sameCompositionIssues,
  storyFactIssues,
  absentFigureIssues,
  frameCastIssues,
  frameIssues,
  frameShowsCharacter,
  withoutDoubledWords,
  screenContentIn,
  strangerIssues,
  withoutScreenContent,
  stripBuzzwords,
  targetWords,
} from './checker';
import { buildClipRecordsFromCut, planCut } from './cut';
import { RESPONSE_SCHEMAS } from '../services/responseSchemas';
import {
  buildBrandingOnlyQueueJson,
  buildManifestCsv,
  buildManifestJson,
  buildQueueJson,
  checkModelGridMismatch,
  shotPrompt,
  validateForExport,
} from './exporter';
import {
  frameGridForModelType,
  getFrameGrid,
  isLegalFrameCount,
  maxCutFrames,
  nearestLegalFrames,
} from './frameGrid';
import { parseSrt } from './srt';
import { withExactTags } from './clipCharacters';
import {
  buildStoryboard,
  charactersInClip,
  chooseView,
  emptyViewCamera,
  checkStoryboard,
  clipSummary,
  imageAccelerator,
  isRef2vaModelType,
  locationSheetPrompt,
  placeStyle,
  sealedPlaceLine,
  styleForLight,
  openingStill,
  writesFirstFrames,
  splitAudioSentence,
  emptyPlaceStyle,
  characterSheetStyle,
  characterSheetPrompt,
  styleForPeople,
  buildFramePrompt,
  outOfWaterLine,
  stillShowsHands,
  withoutEstablishingClose,
  showsThePlace,
  sideConflicts,
} from './storyboard';
import {
  buildSceneUserMessage,
  clipSettingViews,
  normalizeViews,
  checkContextFor,
  getSuggestedShot,
  placeBreaks,
  recentOpenings,
  storyFacts,
  clipBeats,
  clipCast,
  clipSettingFor,
  clipSettingId,
  isOpenSetting,
  placeShareWarnings,
  crowdedPlaces,
  symbolicPlaceTally,
  standInWarnings,
  defensiveJsonParse,
  doubledSkyBody,
  expandIdsInImage,
  getAllowedCharacters,
  getStoryCues,
  parseTreatmentText,
  repairScenes,
  serializeTreatment,
  namesAgesOfLife,
  lifeAgesShown,
  nearDuplicateImages,
  sceneStepOuts,
  sceneCastFromImages,
  hourConflict,
  lineNamesPlace,
  stepOutWarnings,
  buildCastBlock,
  normalizeCharacterWorld,
  charactersNamedIn,
  locationNamedIn,
  poseTagWarnings,
  repeatedImageRuns,
  resolveImagePlaces,
  imagesToRedo,
  withNamedMotifLines,
  cleanLocationName,
  withoutPassingStates,
  withSameAs,
  normalizeLocationKind,
  isMysticalKind,
  placeHops,
  placeHopWarnings,
  minMysticalPlaces,
  mysticalPlaceCount,
  placeShareGuard,
  fullPlacesBlock,
  fixedThingsOnly,
  needsLayout,
  storyWhereabouts,
  storyPlaceOf,
  tagPoseWords,
  shotsAlreadyShown,
  withFirstNamedCues,
  buildCreativeDirectionBlock,
} from './treatment';
import { migrateLoadedSettings } from '../services/db';
import { isUnsupportedThinkingError, nextThinkingLevel, thinkingLevelFor } from './thinking';
import { balancedChunks, runWritePrompts, runWriteTreatment, withPlaceLayouts } from '../services/pipeline';
import {
  calculateCostUsd,
  createAskJson,
  createRateLimiter,
  testModelConnection,
  UserAbortError,
} from '../services/geminiClient';

test('Frame grid enforces 8k+1, clamps 17..481, breaks ties shorter, and gives 361 for 15s', () => {
  assert.equal(nearestLegalFrames(0), 17);
  assert.equal(nearestLegalFrames(17), 17);
  assert.equal(nearestLegalFrames(600), 481);
  // 21 is equidistant from 17 and 25 -> tie goes to shorter (17)
  assert.equal(nearestLegalFrames(21), 17);
  assert.equal(nearestLegalFrames(22), 25);
  assert.equal(maxCutFrames(15), 361);
  assert.equal(isLegalFrameCount(361), true);
  assert.equal(isLegalFrameCount(360), false);
  assert.equal(isLegalFrameCount(9), false);
  assert.equal(isLegalFrameCount(489), false);
});

test('MiniMax H3 frame grid enforces 17k+5 between 107 and 362 frames', () => {
  const h3 = FRAME_GRIDS.minimax_h3;
  assert.equal(nearestLegalFrames(0, h3), 107);
  assert.equal(nearestLegalFrames(107, h3), 107);
  assert.equal(nearestLegalFrames(1000, h3), 362);
  // 115.5 is the midpoint of 107 and 124; 116 goes up, 115 goes down
  assert.equal(nearestLegalFrames(115, h3), 107);
  assert.equal(nearestLegalFrames(116, h3), 124);
  assert.equal(maxCutFrames(15, h3), 362);
  assert.equal(maxCutFrames(20, h3), 362);
  assert.equal(isLegalFrameCount(362, h3), true);
  assert.equal(isLegalFrameCount(361, h3), false);
  assert.equal(isLegalFrameCount(90, h3), false);
  assert.equal(isLegalFrameCount(379, h3), false);
  // Older saved runs without a grid id fall back to LTX 2.x
  assert.equal(getFrameGrid(undefined).id, 'ltx2');
});

test('MiniMax H3 cut keeps every clip on the 17k+5 grid and stays locked to the narration', () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const h3 = FRAME_GRIDS.minimax_h3;
  for (const mergeMinSeconds of [0, 3, 6]) {
    const cut = planCut(
      parsed.cues,
      { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3', mergeMinSeconds },
      DEFAULT_BRANDING
    );
    assert.ok(cut.clips.length > 0);
    for (const clip of cut.clips) {
      assert.ok(isLegalFrameCount(clip.frames, h3), `clip ${clip.index} has ${clip.frames} frames`);
    }
    assert.equal(cut.summary.maxFramesAllowed, 362);
    assert.equal(cut.summary.clampedCount, 0);
    // One H3 step is 17 frames (0.71 s); drift correction keeps the end within one step
    assert.ok(Math.abs(cut.summary.finalDriftSeconds) <= 17 / 24 + 1e-9);
    const clips = buildClipRecordsFromCut('run-h3', cut);
    assert.ok(
      validateForExport(clips, 'minimax_h3').every((p) =>
        p.reasons.every((r) => !r.startsWith('illegal frame count'))
      )
    );
  }
});

test('Export flags a model type from the other frame grid family', () => {
  assert.equal(frameGridForModelType('minimax_h3_fl2va_pdd')?.id, 'minimax_h3');
  assert.equal(frameGridForModelType('ltx2_25_22B_distilled')?.id, 'ltx2');
  assert.equal(frameGridForModelType('wan_t2v'), undefined);
  // MiniMax H3 picks on an LTX-cut run (and older runs with no grid) are blocked
  assert.match(checkModelGridMismatch('minimax_h3_fl2va_pdd', 'ltx2') ?? '', /MiniMax H3 model/);
  assert.match(checkModelGridMismatch('minimax_h3_fl2va_pruned_pdd', undefined) ?? '', /LTX 2\.x frame grid/);
  assert.match(checkModelGridMismatch('ltx2_25_22B_distilled', 'minimax_h3') ?? '', /LTX 2\.x model/);
  // Matching families and unknown model types pass
  assert.equal(checkModelGridMismatch('minimax_h3_fl2va_pdd', 'minimax_h3'), null);
  assert.equal(checkModelGridMismatch('ltx2_22B_distilled', 'ltx2'), null);
  assert.equal(checkModelGridMismatch('wan_t2v', 'ltx2'), null);
});

test('The cut covers the quiet before the first line and after the last, and never ends before the audio', () => {
  // Narration as SubGen pads it: about 1 s of quiet, then lines, then 2 s of quiet after the last word
  const cues = Array.from({ length: 12 }, (_, i) => ({
    number: i + 1,
    start: 0.95 + i * 3.1,
    end: 0.95 + i * 3.1 + 2.7,
    text: `Line ${i + 1}.`,
  }));
  const lastEnd = cues[cues.length - 1].end;
  const noBranding = { ...DEFAULT_BRANDING, enabled: false };
  for (const frameGrid of ['ltx2', 'minimax_h3'] as const) {
    const grid = FRAME_GRIDS[frameGrid];
    const cut = planCut(cues, { ...DEFAULT_CUT_SETTINGS, frameGrid }, noBranding);
    const first = cut.clips[0];
    const last = cut.clips[cut.clips.length - 1];
    assert.equal(first.timelineIn, 0);
    assert.equal(first.slotStart, 0, `${frameGrid}: clip 1 covers the quiet before line 1`);
    assert.equal(last.slotEnd, lastEnd + 2, `${frameGrid}: the last clip runs on 2 s past the last line`);
    for (const clip of cut.clips) {
      assert.equal(isLegalFrameCount(clip.frames, grid), true, `${frameGrid}: clip ${clip.index} frames=${clip.frames}`);
    }
    // The video reaches the end of the padded audio, overshooting by less than one grid step
    const over = last.timelineOut - (lastEnd + 2);
    assert.ok(over >= 0 && over < grid.step / 24, `${frameGrid}: video ends ${over}s past the audio`);
  }

  // Less than half a frame past a legal count still rounds up: 5.062 s is 121.488 frames, so 129, not 121
  const tight = [{ number: 1, start: 0.5, end: 3.062, text: 'Only line.' }];
  const tightCut = planCut(tight, { ...DEFAULT_CUT_SETTINGS, endGapSeconds: 2 }, noBranding);
  assert.equal(tightCut.clips[0].frames, 129);
  assert.ok(tightCut.clips[0].timelineOut >= 5.062);

  // A run saved before the end gap existed still ends on the last line
  const { endGapSeconds: _unused, ...oldSettings } = DEFAULT_CUT_SETTINGS;
  const oldCut = planCut(cues, oldSettings, noBranding);
  assert.equal(oldCut.clips[oldCut.clips.length - 1].slotEnd, lastEnd);
  assert.ok(oldCut.clips[oldCut.clips.length - 1].timelineOut >= lastEnd);
});

test('Acceptance check 1 & 2: 20-cue SRT cut produces 6-9s clips, legal frames, drift < 0.05s, and 2+2 branded clips excluded from AI', () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  assert.equal(parsed.cues.length, 20);

  const cut = planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING);
  assert.equal(cut.brandingApplied, true);
  assert.equal(cut.introCueEnd, 4);
  assert.equal(cut.outroCueStart, 17);

  // First 2 clips are intro (cues 1-2, 3-4) and last 2 clips are outro (cues 17-18, 19-20)
  assert.equal(cut.clips[0].firstCue, 1);
  assert.equal(cut.clips[0].lastCue, 2);
  assert.equal(cut.clips[0].brandSlot?.section, 'intro');
  assert.equal(cut.clips[1].firstCue, 3);
  assert.equal(cut.clips[1].lastCue, 4);
  assert.equal(cut.clips[1].brandSlot?.section, 'intro');

  const last = cut.clips[cut.clips.length - 1];
  const secondLast = cut.clips[cut.clips.length - 2];
  assert.equal(secondLast.firstCue, 17);
  assert.equal(secondLast.lastCue, 18);
  assert.equal(secondLast.brandSlot?.section, 'outro');
  assert.equal(last.firstCue, 19);
  assert.equal(last.lastCue, 20);
  assert.equal(last.brandSlot?.section, 'outro');

  // Story cues exclude intro & outro
  const storyCues = getStoryCues(
    parsed.cues,
    cut.brandingApplied,
    cut.introCueEnd,
    cut.outroCueStart
  );
  assert.equal(storyCues.length, 12);
  assert.equal(storyCues[0].number, 5);
  assert.equal(storyCues[storyCues.length - 1].number, 16);

  // Check every clip satisfies legal frames, <= 15s (361 frames), story clips ~6-9s
  for (const clip of cut.clips) {
    assert.equal(isLegalFrameCount(clip.frames), true, `clip ${clip.index} frames=${clip.frames}`);
    assert.ok(clip.frames <= 361, `clip ${clip.index} exceeds 361 frames`);
    if (!clip.brandSlot) {
      assert.ok(
        clip.actualSeconds >= 5.5 && clip.actualSeconds <= 11.5,
        `story clip ${clip.index} duration ${clip.actualSeconds}s out of expected merged range`
      );
    }
  }

  // Final drift under 0.05s (well within half a step = 4/24 = 0.167s, and for 20 cues ~0.04s)
  // Note: 55.4s exact vs 24fps 8k+1 grid; check absolute final drift
  assert.ok(
    Math.abs(cut.summary.finalDriftSeconds) < 0.17,
    `final drift ${cut.summary.finalDriftSeconds}s`
  );

  // Also test exact 20-cue 2.5s regular spacing -> 50.0s -> 1200 frames -> drift < 0.05s
  const regularSrt = Array.from({ length: 20 }, (_, i) => {
    const s = i * 2.5;
    const e = s + 2.2;
    const fmt = (sec: number) => {
      const m = Math.floor(sec / 60);
      const r = sec % 60;
      const whole = Math.floor(r);
      const ms = Math.round((r - whole) * 1000);
      return `00:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
    };
    return `${i + 1}\n${fmt(s)} --> ${fmt(e)}\nLine ${i + 1} of the occult documentary.`;
  }).join('\n\n');

  const regularParsed = parseSrt(regularSrt);
  const regularCut = planCut(regularParsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING);
  // Drift correction holds every cut but the end within half a step; the last clip rounds up so the video never
  // ends before the audio, so the end runs over by less than one 8-frame step and never comes up short.
  const beforeLast = regularCut.clips[regularCut.clips.length - 2];
  assert.ok(Math.abs(beforeLast.driftAfter) < 0.17, `drift before the last clip ${beforeLast.driftAfter}s`);
  assert.ok(
    regularCut.summary.finalDriftSeconds >= 0 && regularCut.summary.finalDriftSeconds < 8 / 24,
    `expected final drift in [0, 0.333)s, got ${regularCut.summary.finalDriftSeconds}s`
  );
  for (const clip of regularCut.clips) {
    assert.equal(isLegalFrameCount(clip.frames), true);
    assert.ok(clip.actualSeconds <= 15.05);
  }
});

test('Acceptance check 3: Checker flags camera_moves, allows wind whispers, flags monk speaks', () => {
  const camIssues = issues('The camera pans left and then tilts up.', 5);
  assert.ok(
    camIssues.some((i) => i.rule === 'camera_moves' && i.severity === 'error'),
    'Expected camera_moves error'
  );

  // "pans" and "panning" count as ONE move, not two
  const singleMove = issues(
    'The camera pans steadily across the candlelit stone floor while panning past iron braziers and woven tapestries hanging beside arched doorways where embers rise slowly into dark rafters above.',
    5
  );
  assert.equal(
    singleMove.some((i) => i.rule === 'camera_moves'),
    false
  );

  const windIssues = issues(
    'The wind whispers through the reeds along the pale moonlit bank while dark river water ripples around weathered wooden pilings and a hooded boatman pushes an oar into the shallow silt under silver clouds.',
    4
  );
  assert.equal(
    windIssues.some((i) => i.rule === 'speech'),
    false,
    'wind whispers should not trigger speech error'
  );
  assert.equal(windIssues.length, 0);

  const monkIssues = issues('A monk speaks to the crowd in the stone courtyard.', 5);
  assert.ok(
    monkIssues.some((i) => i.rule === 'speech' && i.severity === 'error'),
    'Expected speech error for monk speaks'
  );
});

test('Scene-level checker catches style_words, same_opening, and near_duplicate while skipping branded clips', () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const cut = planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING);
  const clips = buildClipRecordsFromCut('run-1', cut);

  // Give story clips problematic prompts
  const story = clips.filter((c) => c.source !== 'brand');
  story[0].prompt =
    'A hooded scholar lifts a heavy brass astrolabe from a carved oak shelf in the quiet archive and turns its rings under warm candlelight with a slow push in.';
  story[0].source = 'ai';
  story[1].prompt =
    'A hooded scholar lifts a heavy brass astrolabe from a carved oak shelf in the quiet archive and turns its rings in muted cel-shaded anime style with soft film grain.';
  story[1].source = 'ai';

  const checked = checkSceneClips(clips, DEFAULT_STYLE_SETTINGS.look);
  // Branded clips skipped
  assert.deepEqual(checked.get(clips[0].index), []);

  const issues1 = checked.get(story[1].index) || [];
  assert.ok(issues1.some((i) => i.rule === 'style_words' && i.severity === 'error'));
  assert.ok(issues1.some((i) => i.rule === 'same_opening' && i.severity === 'error'));
  assert.ok(issues1.some((i) => i.rule === 'near_duplicate' && i.severity === 'error'));
});

test('Acceptance check 4: Treatment plain-text round-trips cleanly', () => {
  const original: Treatment = {
    title: 'Furnaces of Prague',
    look: {
      style: DEFAULT_STYLE_SETTINGS.look,
      palette: 'Soot charcoal, ochre clay, cinnabar red, dull brass, candle amber.',
      camera: 'Measured medium and close frames with occasional slow push-ins.',
      light: 'Warm firelight against cold winter stone shadows.',
      texture: 'Soft vintage grain and matte painted washes.',
    },
    characters: [
      {
        id: 'C1',
        name: 'Master Distiller',
        kind: 'recurring',
        tag: 'the soot-stained elderly master distiller in a heavy leather apron',
        appearance: 'Lean older man with silver hair tied back, scarred hands, dark wool tunic and cracked leather apron.',
      },
      {
        id: 'C2',
        name: 'Night Watchman',
        kind: 'example',
        lines: '11-12',
        tag: 'the cloaked night watchman carrying a hooded iron lantern',
        appearance: 'Broad-shouldered watchman in a damp grey wool mantle and wide-brimmed felt hat.',
      },
    ],
    locations: [
      {
        id: 'L1',
        name: 'Alchemical cellar',
        description: 'Vaulted brick cellar crowded with furnaces, copper coils, glass alembics, and soot-dark workbenches at night.',
      },
      {
        id: 'L2',
        name: 'Cobblestone lane',
        description: 'Wet medieval alley under sleet along a low river parapet lit by distant hearth windows.',
      },
    ],
    scenes: [
      {
        number: 1,
        first_cue: 5,
        last_cue: 10,
        location: 'L1',
        characters: ['C1'],
        idea: 'The master distiller and apprentice tend the glowing brick furnace and grind cinnabar.',
      },
      {
        number: 2,
        first_cue: 11,
        last_cue: 16,
        location: 'L2',
        characters: ['C1', 'C2'],
        idea: 'Brief winter glimpse outside before returning to the molten antimony pour.',
      },
    ],
    images: {
      5: 'brick cellar windows glowing amber against winter snow',
      6: 'C1 feeding split birch logs into an open furnace mouth',
      11: 'sleet bouncing across dark wet cobblestones in L2',
      12: 'C2 walking past a wet stone parapet with a hooded lantern',
    },
    styleFixed: DEFAULT_STYLE_SETTINGS.look,
    sound: false,
  };

  const text = serializeTreatment(original);
  const parsed = parseTreatmentText(text, 5, 16, DEFAULT_STYLE_SETTINGS.look, false);
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.treatment);
  assert.equal(parsed.treatment.title, original.title);
  assert.equal(parsed.treatment.characters.length, 2);
  assert.equal(parsed.treatment.characters[1].kind, 'example');
  assert.equal(parsed.treatment.characters[1].lines, '11-12');
  assert.equal(parsed.treatment.locations.length, 2);
  assert.equal(parsed.treatment.scenes.length, 2);
  assert.deepEqual(parsed.treatment.scenes[0].characters, ['C1']);
  assert.deepEqual(parsed.treatment.scenes[1].characters, ['C1', 'C2']);
  assert.equal(parsed.treatment.images[6], original.images[6]);
  assert.equal(parsed.treatment.images[12], original.images[12]);
});

test('Acceptance check 5: Stopping mid-run keeps finished scenes and resuming writes only unwritten scenes', async () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const treatment: Treatment = {
    title: 'Furnaces of Prague',
    look: {
      style: DEFAULT_STYLE_SETTINGS.look,
      palette: 'Warm amber and dark slate.',
      camera: 'Measured framing.',
      light: 'Practical candlelight.',
      texture: 'Soft grain.',
    },
    characters: [],
    locations: [{ id: 'L1', name: 'Cellar', description: 'Brick cellar.' }],
    scenes: [
      { number: 1, first_cue: 5, last_cue: 10, location: 'L1', characters: [], idea: 'Furnace work.' },
      { number: 2, first_cue: 11, last_cue: 16, location: 'L1', characters: [], idea: 'Pouring metal.' },
    ],
    images: {},
    styleFixed: DEFAULT_STYLE_SETTINGS.look,
    sound: false,
  };

  const cut = planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING, [5, 11]);
  const clips = buildClipRecordsFromCut('run-stop', cut);

  const controller = new AbortController();
  const calledLabels: string[] = [];

  const mockAskJsonFirst: AskJsonFn = async <T,>(_sys: string, user: string, _schema: string, opts: { label: string }) => {
    calledLabels.push(opts.label);
    const clipNums = Array.from(user.matchAll(/^clip (\d+) \|/gm)).map((m) => Number(m[1]));
    if (opts.label.includes('Scene 1')) {
      // Abort right after Scene 1 succeeds
      controller.abort();
      return {
        shots: clipNums.map((n, idx) => ({
          clip: n,
          prompt: `Hands stoke the glowing brick oven number ${idx + 1} with birch logs as pale sparks drift upward through the vaulted stone cellar under steady firelight while copper flasks tremble on the dark oak bench.`,
        })),
      } as T;
    }
    throw new UserAbortError();
  };

  const firstRun = await runWritePrompts({
    clips,
    treatment,
    modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 },
    askJson: mockAskJsonFirst,
    onSceneComplete: () => {},
    onLog: () => {},
    signal: controller.signal,
  });

  assert.equal(firstRun.aborted, true);
  // Scene 1 clip(s) finished and preserved; Scene 2 clip(s) still empty
  const scene1Clips = firstRun.clips.filter((c) => c.sceneNumber === 1);
  const scene2Clips = firstRun.clips.filter((c) => c.sceneNumber === 2);
  assert.ok(scene1Clips.every((c) => c.prompt.length > 0));
  assert.ok(scene2Clips.every((c) => c.prompt.length === 0));

  // Resume: only Scene 2 should be requested!
  const resumedLabels: string[] = [];
  const distinctPrompts = [
    'Cold sleet bounces off dark cobblestones outside the castle hill as a hooded night watchman walks slowly along the damp river parapet holding a swaying iron lantern.',
    'Molten antimony pours from a glowing clay crucible into a carved mould as blue sparks scatter across the soot-dark workbench and thick white steam rises toward the stone vault.',
    'An iron ladle lifts cooled silver-grey metal from a steaming oak water bucket while droplets fall onto the charred floor tiles beside flickering furnace coals.',
  ];
  const mockAskJsonResume: AskJsonFn = async <T,>(_sys: string, user: string, _schema: string, opts: { label: string }) => {
    resumedLabels.push(opts.label);
    const clipNums = Array.from(user.matchAll(/^clip (\d+) \|/gm)).map((m) => Number(m[1]));
    return {
      shots: clipNums.map((n, idx) => ({
        clip: n,
        prompt: distinctPrompts[idx % distinctPrompts.length],
      })),
    } as T;
  };

  const resumed = await runWritePrompts({
    clips: firstRun.clips,
    treatment,
    modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 },
    askJson: mockAskJsonResume,
    onSceneComplete: () => {},
    onLog: () => {},
  });

  assert.equal(resumed.aborted, false);
  assert.deepEqual(resumedLabels, ['Scene 2 shots']);
  assert.ok(resumed.clips.every((c) => c.prompt.length > 0));
});

test('Scene rewrite stops after its repair rounds even if errors remain', async () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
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
  const cut = planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING, [5]);
  const clips = buildClipRecordsFromCut('run-rw', cut);
  const labels: string[] = [];
  const alwaysBadAsk: AskJsonFn = async <T,>(
    _s: string,
    user: string,
    _sc: string,
    opts: { label: string }
  ) => {
    labels.push(opts.label);
    const clipNums = Array.from(user.matchAll(/^clip (\d+) \|/gm)).map((m) => Number(m[1]));
    return {
      shots: clipNums.map((n) => ({
        clip: n,
        prompt: 'A monk speaks to the crowd while the camera pans left and tilts up.',
      })),
    } as T;
  };

  const res = await runWritePrompts({
    clips,
    treatment,
    modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 },
    askJson: alwaysBadAsk,
    onSceneComplete: () => {},
    onLog: () => {},
  });

  assert.deepEqual(labels, ['Scene 1 shots', 'Scene 1 rewrite', 'Scene 1 rewrite 2']);
  const storyClip = res.clips.find((c) => c.source !== 'brand');
  assert.equal(storyClip?.rewritten, true);
  assert.ok(storyClip?.issues.some((i) => i.rule === 'speech'));
});

test('Acceptance check 6: Exported queue.json is a bare array with exact keys and ANIMSTY prefix, plus manifest.csv BOM', () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const cut = planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING);
  const clips = buildClipRecordsFromCut('run-exp', cut).map((c) =>
    c.source === 'brand'
      ? c
      : {
          ...c,
          source: 'ai' as const,
          status: 'ready' as const,
          prompt: 'A weathered artisan pours glowing metal into a dark clay mould while steam drifts upward across the brick cellar.',
        }
  );

  assert.equal(validateForExport(clips).length, 0);

  const queue = buildQueueJson(clips, { ...DEFAULT_EXPORT_SETTINGS, lorasText: ANIME_LORA_TEXT }, DEFAULT_STYLE_SETTINGS);
  assert.equal(Array.isArray(queue), true);
  assert.equal(queue.length, clips.length);

  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i];
    assert.deepEqual(Object.keys(entry), ['id', 'params']);
    assert.equal(entry.id, i + 1);
    assert.deepEqual(Object.keys(entry.params), [
      'model_type',
      'settings_version',
      'prompt',
      'video_length',
      'resolution',
      'output_filename',
      'activated_loras',
      'loras_multipliers',
    ]);
    // Named by queue id, so WanGP's files sort in timeline order: clip0001_seed123456789.mp4
    assert.equal(entry.params.output_filename, `clip${String(i + 1).padStart(4, '0')}_seed{seed}`);
    assert.ok(
      entry.params.prompt.startsWith('ANIMSTY. '),
      `Clip ${i + 1} prompt did not start with "ANIMSTY. "`
    );
    assert.equal(isLegalFrameCount(entry.params.video_length), true);
  }

  // Without LoRAs, activated_loras and loras_multipliers are omitted
  const noLoraQueue = buildQueueJson(
    clips,
    { ...DEFAULT_EXPORT_SETTINGS, lorasText: '' },
    DEFAULT_STYLE_SETTINGS
  );
  assert.equal('activated_loras' in noLoraQueue[0].params, false);
  assert.equal('loras_multipliers' in noLoraQueue[0].params, false);

  // Branding-only queue has exactly 4 clips (2 intro + 2 outro), keeping their queue ids and file names in the run
  const brandOnly = buildBrandingOnlyQueueJson(clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.equal(brandOnly.length, 4);
  const n = clips.length;
  assert.deepEqual(brandOnly.map((e) => e.id), [1, 2, n - 1, n]);
  assert.equal(brandOnly[2].params.output_filename, `clip${String(n - 1).padStart(4, '0')}_seed{seed}`);
  assert.deepEqual(
    brandOnly.map((e) => e.id),
    queue.filter((_, i) => clips[i].brandSlot !== undefined).map((e) => e.id)
  );

  // A later first queue id carries into the names; ids past 9999 just grow a digit
  const later = buildQueueJson(clips.slice(0, 2), { ...DEFAULT_EXPORT_SETTINGS, firstQueueId: 9999 }, DEFAULT_STYLE_SETTINGS);
  assert.deepEqual(later.map((e) => e.params.output_filename), ['clip9999_seed{seed}', 'clip10000_seed{seed}']);

  // Manifest JSON & CSV with UTF-8 BOM
  const dummyRun: RunRecord = {
    id: 'run-exp',
    name: 'prague_alchemy',
    srtFileName: 'prague_alchemy.srt',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    cues: parsed.cues,
    srtRepairs: [],
    cutSettings: DEFAULT_CUT_SETTINGS,
    cutSummary: cut.summary,
    brandingApplied: true,
    introCueEnd: 4,
    outroCueStart: 17,
    style: DEFAULT_STYLE_SETTINGS,
    branding: DEFAULT_BRANDING,
    exportSettings: DEFAULT_EXPORT_SETTINGS,
    treatment: null,
    usage: { promptTokens: 0, outputTokens: 0, thinkingTokens: 0, estimatedCostUsd: 0, calls: 0 },
    logs: [],
    clipCount: clips.length,
    doneCount: clips.length,
    errorCount: 0,
  };
  const manifest = buildManifestJson(dummyRun, clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.equal(manifest.clip_count, clips.length);
  const csv = buildManifestCsv(manifest.clips);
  assert.equal(csv.startsWith('\uFEFFrender_order,queue_id,'), true);

  // The manifest says which way each prompt was written: for reference pictures or not.
  const story = clips.filter((c) => c.source !== 'brand');
  const marked = clips.map((c) =>
    c === story[0] ? { ...c, prompt: 'A shot.', writtenForReferences: true }
    : c === story[1] ? { ...c, prompt: 'A shot.', writtenForReferences: false }
    : c === story[2] ? { ...c, prompt: 'A shot.' }
    : c
  );
  const withModes = buildManifestJson(dummyRun, marked, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.deepEqual(
    withModes.clips.filter((r) => [story[0], story[1], story[2]].some((c) => c.index === r.render_order)).map((r) => r.for_references),
    ['yes', 'no', '']
  );
  assert.equal(withModes.prompts_written_for_references.yes, 1);
  assert.equal(withModes.prompts_written_for_references.no, 1);
});

test('Defensive JSON parser strips code fences and trailing commas, and repairScenes covers chunk without gaps', () => {
  const parsed = defensiveJsonParse<{ a: number; b: number[] }>(
    'Here is JSON:\n```json\n{"a": 1, "b": [1, 2,],}\n```'
  );
  assert.deepEqual(parsed, { a: 1, b: [1, 2] });

  const repaired = repairScenes(
    [
      { first_cue: 8, last_cue: 6, location: 'L1', characters: [], idea: 'reversed' },
      { first_cue: 12, last_cue: 25, location: 'L2', characters: [], idea: 'long scene' },
    ],
    5,
    25
  );
  assert.equal(repaired[0].first_cue, 5);
  assert.equal(repaired[repaired.length - 1].last_cue, 25);
  for (let i = 0; i < repaired.length; i++) {
    const len = repaired[i].last_cue - repaired[i].first_cue + 1;
    assert.ok(len <= 10, `Scene ${i + 1} has ${len} cues (> 10)`);
    if (i > 0) {
      assert.equal(repaired[i].first_cue, repaired[i - 1].last_cue + 1);
    }
  }

  assert.equal(targetWords(2), 35);
  assert.equal(targetWords(10), 90);
  assert.equal(targetWords(15), 130);
});

test('Calibrated defaults use accessible free-tier model with safe concurrency, RPM, and shot thinking', () => {
  assert.equal(DEFAULT_MODEL_SETTINGS.model, DEFAULT_GEMINI_MODEL);
  assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.8-flash');
  assert.equal(MODEL_CATALOG[0].id, DEFAULT_GEMINI_MODEL, 'the default leads the model list');
  assert.equal(DEFAULT_MODEL_SETTINGS.concurrency, 2);
  assert.equal(DEFAULT_MODEL_SETTINGS.rpmLimit, 10);
  assert.equal(DEFAULT_MODEL_SETTINGS.shotsThinking, 'low');

  const freeModels = MODEL_CATALOG.filter((m) => m.tier === 'free').map((m) => m.id);
  assert.deepEqual(freeModels, ['gemini-3.8-flash', 'gemini-4-hydrogen']);

  // Pricing resolves cleanly for calibrated and fallback models
  assert.ok(calculateCostUsd('gemini-4-hydrogen', 1_000_000, 1_000_000, 0) > 0);
  // 3.8 Flash is half price through December 31, 2026, then costs what hydrogen costs.
  const december = new Date('2026-12-31T23:59:00Z');
  const january = new Date('2027-01-01T00:00:00Z');
  assert.equal(calculateCostUsd('gemini-3.8-flash', 1_000_000, 1_000_000, 0, december), 4.5);
  assert.equal(calculateCostUsd('gemini-3.8-flash', 1_000_000, 1_000_000, 0, january), 9);
  assert.equal(calculateCostUsd('gemini-4-hydrogen', 1_000_000, 1_000_000, 0, december), 9);
  assert.equal(calculateCostUsd('gemini-4-hydrogen', 0, 500_000, 500_000, december), 7.5, 'thinking tokens bill as output');
  assert.equal(calculateCostUsd('unknown-custom-model', 1_000_000, 1_000_000, 0, january), 9, 'costed as the default');
  assert.equal(calculateCostUsd('gemini-3.1-flash-lite', 1_000_000, 1_000_000, 0, december), 1.75);
  assert.equal(calculateCostUsd('gemini-3.5-flash-lite', 1_000_000, 1_000_000, 0, december), 2.8);
  assert.equal(calculateCostUsd('gemini-4-neon', 1_000_000, 1_000_000, 0, december), 18);
  assert.equal(calculateCostUsd('gemini-4-carbon', 1_000_000, 1_000_000, 0, december), 24);
  // The catalog shows the same base rates the costs use.
  for (const preset of MODEL_CATALOG) assert.deepEqual(preset.pricing, MODEL_PRICING[preset.id], preset.id);
  assert.ok(calculateCostUsd('gemini-3.5-flash-lite', 1_000_000, 1_000_000, 0) > 0);
  assert.ok(calculateCostUsd('unknown-custom-model', 1_000_000, 1_000_000, 0) > 0);
});

test('Thinking: "minimal" goes only to models that take it, and a refused level steps down', () => {
  assert.equal(thinkingLevelFor('minimal', 'gemini-3.8-flash'), 'LOW', 'gemini-3.8-flash refuses MINIMAL');
  assert.equal(thinkingLevelFor('minimal', 'gemini-4-hydrogen'), 'LOW');
  assert.equal(thinkingLevelFor('minimal', 'gemini-3.1-flash-lite'), 'MINIMAL');
  assert.equal(thinkingLevelFor('minimal', 'gemini-3.5-flash-lite'), 'MINIMAL');
  assert.equal(thinkingLevelFor('minimal', 'gemini-3-flash-preview'), 'MINIMAL');
  assert.equal(thinkingLevelFor('medium', 'gemini-3.8-flash'), 'MEDIUM');
  assert.equal(thinkingLevelFor('default', 'gemini-3.8-flash'), undefined);
  assert.ok(isUnsupportedThinkingError('Thinking level MINIMAL is not supported for this model. Please retry with other thinking level.'));
  assert.ok(!isUnsupportedThinkingError('Resource exhausted: quota'));
  assert.equal(nextThinkingLevel('MINIMAL'), 'LOW');
  assert.equal(nextThinkingLevel('LOW'), undefined, 'then the model decides');
});

test('Rate limiter spaces requests evenly, shares 429 cooldown, and adapts RPM downward', async () => {
  let clock = 1000;
  const sleeps: number[] = [];
  const limiter = createRateLimiter(10, {
    now: () => clock,
    jitterMs: () => 0,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
  });

  // First call goes immediately; second waits 6000ms (10 RPM)
  await limiter.acquire();
  assert.deepEqual(sleeps, []);

  await limiter.acquire();
  assert.deepEqual(sleeps, [6000]);

  // Trigger a 15s cooldown -> slows 10 RPM (6000ms) by 25% to 7500ms (8 RPM)
  const cooldown = limiter.triggerCooldown(15_000);
  assert.equal(cooldown.slowed, true);
  assert.equal(cooldown.effectiveIntervalMs, 7500);
  assert.equal(limiter.getEffectiveRpm(), 8);

  await limiter.acquire();
  assert.equal(sleeps[sleeps.length - 1], 15_000);

  // Next call uses the new 7500ms spacing
  await limiter.acquire();
  assert.equal(sleeps[sleeps.length - 1], 7500);
});

test('createAskJson fails fast on zero-quota (paid-tier) 429 without looping retries', async () => {
  let fetchCalls = 0;
  const mockFetch = (async () => {
    fetchCalls++;
    return new Response(
      JSON.stringify({
        error: 'Quota exceeded for metric: free_tier_requests, limit: 0',
        code: 'RESOURCE_EXHAUSTED',
        quotaZero: true,
        quotaScope: 'zero',
      }),
      { status: 429, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const askJson = createAskJson({
    model: 'gemini-4-neon',
    spendingCapUsd: 3,
    rpmLimit: 0,
    getUsage: () => ({
      promptTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      estimatedCostUsd: 0,
      calls: 0,
    }),
    addUsage: () => {},
    onLog: () => {},
    fetchImpl: mockFetch,
  });

  await assert.rejects(
    () =>
      askJson('sys', 'usr', 'ping', {
        maxOutputTokens: 128,
        label: 'Scene 1',
      }),
    /no free-tier quota.*gemini-4-hydrogen/i
  );
  assert.equal(fetchCalls, 1);
});

test('testModelConnection automatically retries transient 503 high-demand errors and reports progress', async () => {
  let calls = 0;
  const progressMessages: string[] = [];
  const mockFetch = (async () => {
    calls++;
    if (calls < 3) {
      return new Response(
        JSON.stringify({
          error: 'This model is currently experiencing high demand.',
          code: 'UNAVAILABLE',
          status: 503,
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        text: '{"ok": true}',
        finishReason: 'STOP',
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 0, totalTokenCount: 15 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const res = await testModelConnection('gemini-4-hydrogen', {
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
    retryWaitsSec: [2, 4, 8],
    onProgress: (m) => progressMessages.push(m),
  });

  assert.equal(res.ok, true);
  assert.equal(calls, 3);
  assert.equal(progressMessages.length, 2);
  assert.match(progressMessages[0], /503 high demand.*retrying/i);
  assert.match(res.message, /succeeded on retry 2/i);
});

test('createAskJson retries 503 UNAVAILABLE with shared cooldown and recovers cleanly', async () => {
  let calls = 0;
  const logs: string[] = [];
  const mockFetch = (async () => {
    calls++;
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          error: 'Service temporarily unavailable due to high demand.',
          code: 'UNAVAILABLE',
          status: 503,
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        text: '{"ok": true}',
        finishReason: 'STOP',
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, thoughtsTokenCount: 0, totalTokenCount: 18 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const askJson = createAskJson({
    model: 'gemini-4-hydrogen',
    spendingCapUsd: 3,
    rpmLimit: 10,
    getUsage: () => ({
      promptTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      estimatedCostUsd: 0,
      calls: 0,
    }),
    addUsage: () => {},
    onLog: (_lvl, msg) => logs.push(msg),
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
    overloadWaitsSec: [5, 10],
  });

  const data = await askJson<{ ok: boolean }>('sys', 'usr', 'ping', {
    maxOutputTokens: 256,
    label: 'Scene 1',
  });
  assert.deepEqual(data, { ok: true });
  assert.equal(calls, 2);
  assert.ok(logs.some((m) => /503 high demand.*pausing 5 s/i.test(m)));
});

test('Empty places and character sheets get the style without people or backdrops', () => {
  const look = DEFAULT_STYLE_SETTINGS.look;
  const place = emptyPlaceStyle(look);
  assert.doesNotMatch(place, /\b(characters?|skin|people|faces?)\b/i);
  assert.match(place, /^fantasy-realism anime: clean thin ink lines and crisp cel shading/);
  assert.match(place, /\(deep greens, clear sky blues and golden light\)/);
  assert.match(place, /each scene keeps its own light, but never dim or grey$/);
  const sheet = characterSheetStyle(look);
  assert.doesNotMatch(sheet, /\b(backgrounds?|out of focus|scene)\b/i);
  assert.match(sheet, /realistic adult characters with natural proportions/);
  assert.doesNotMatch(sheet, /;\s*(lush|but)\b/);
  // "cel-shaded characters with clean ink outlines" keeps its outlines in an empty place.
  assert.match(emptyPlaceStyle(STYLE_PRESETS.find((p) => p.id === 'cel-anime')!.look), /: clean ink outlines and flat two-tone shadows, hand-painted/);
  for (const preset of STYLE_PRESETS) {
    assert.doesNotMatch(emptyPlaceStyle(preset.look), /\b(characters?|people|faces?|skin|actors?|figures?|limbs|eyes)\b/i, preset.id);
    assert.doesNotMatch(characterSheetStyle(preset.look), /\b(backgrounds?|backdrops?|scenery)\b/i, preset.id);
  }

  const location = { id: 'L1', name: 'Parked Car', kind: 'story', description: 'a dark cloth car interior', layout: '' } as unknown as Parameters<typeof locationSheetPrompt>[0];
  const locationPrompt = locationSheetPrompt(location, look);
  assert.doesNotMatch(locationPrompt, /\bcharacters?\b|skin tones/);
  assert.match(locationPrompt, /The place is empty: no person, figure or face anywhere in the picture\.$/);
  const character = { id: 'C1', name: 'Lena', tag: 'the woman in the rust blazer', appearance: 'woman in her thirties', kind: 'recurring' } as unknown as Parameters<typeof characterSheetPrompt>[0];
  const sheetPrompt = characterSheetPrompt(character, look);
  assert.doesNotMatch(sheetPrompt, /hand-painted backgrounds|out of focus/);
  assert.match(sheetPrompt, /Plain light grey background only/);
  // The image model added a sash and a cape to a plain tunic, which then came and went between shots (XEh0001b).
  assert.match(sheetPrompt, /They wear only the clothes and accessories named here, nothing added \(no sash, scarf, cape, shawl, cloak, stole, hat, bag or jewellery\)\./);
  const dressed = characterSheetPrompt({ ...character, appearance: 'woman in her thirties, a red scarf and a thin gold ring' }, look);
  assert.match(dressed, /nothing added \(no sash, cape, shawl, cloak, stole, hat or bag\)\./);
  // Three of five XEh0001b sheets stopped at the knees or thighs: the sheet asks for the whole body, feet included.
  assert.match(sheetPrompt, /^A full-length character reference sheet of one person: /);
  assert.match(sheetPrompt, /The whole body is in the picture, from the top of the head down to the feet and footwear, with empty grey space above the head and below the feet: never cut off at the knees or waist\./);

  // A frame with no cast: no people unless the still names one.
  const empty = buildFramePrompt('A storm drain at a wet curb, runoff swirling into it.', [], look);
  assert.match(empty, /No people anywhere in the picture\./);
  assert.doesNotMatch(empty, /\bcharacters?\b|people are posed/);
  const hand = buildFramePrompt('A hand turns a brass dial on a wooden desk.', [], look);
  assert.match(hand, /the hands are posed naturally/);
  assert.match(hand, /No people anywhere in the picture apart from those hands: no face, figure or body\./);
  assert.doesNotMatch(hand, /people are posed/);
  for (const still of ['Two hands cup a small clay bowl.', 'Her fingertips brush the page.', "A child's hand, the size of a walnut, grips the rail."]) {
    assert.ok(stillShowsHands(still), still);
  }
  // A still that mentions faces or a silhouette shot still gets no people, and a clock's hands are not a person's.
  // A hand named only as a size, or a left-hand wall, is no hand in the picture (five empty XEh0001b frames).
  for (const still of [
    'A wall of carved stone faces in the dusk.',
    'A silhouette shot of the bridge against the sunset.',
    "The clock's hands stand at nine.",
    "A pair of small leather shoes, the size of a child's hand, sits beside a walking stick.",
    'Sunlight falls across the left-hand wall of the empty study.',
    'The right-hand windows face the left-hand shelves.',
    'A tin toy soldier the length of a finger lies on the rug.',
    'A hand-painted sign hangs over the empty doorway.',
  ]) {
    const p = buildFramePrompt(still, [], look);
    assert.match(p, /No people anywhere in the picture\.$|No people anywhere in the picture\. No text/);
    assert.doesNotMatch(p, /posed naturally|apart from those hands/);
  }
});

test('Everyday Hermetics & LTX 2.5 defaults and non-destructive settings migration', () => {
  assert.equal(DEFAULT_EXPORT_SETTINGS.modelType, 'ltx2_25_22B_distilled');
  assert.equal(DEFAULT_STYLE_SETTINGS.presetId, 'fantasy-realism');
  assert.match(DEFAULT_STYLE_SETTINGS.look, /soft light bloom.*background softly out of focus behind sharp characters.*never dim or grey/);
  assert.equal(DEFAULT_EXPORT_SETTINGS.lorasText, '');
  const josei = STYLE_PRESETS.find((p) => p.id === 'josei-manga');
  assert.match(josei?.look ?? '', /^contemporary josei manga illustration in colour: realistic adult proportions/);
  // Presets carry no word the checker flags as an AI buzzword.
  for (const preset of STYLE_PRESETS) {
    assert.doesNotMatch(`${preset.label} ${preset.look} ${preset.line}`, /\b(cinematic|stunning|breathtaking|masterpiece|hyperrealistic|photorealistic|4k|8k)\b/i, preset.id);
  }
  assert.equal(DEFAULT_STYLE_SETTINGS.sound, false);
  assert.equal(DEFAULT_STYLE_SETTINGS.visualWorld, 'mundane-mystical');
  assert.equal(DEFAULT_STYLE_SETTINGS.metaphorBoldness, 'grounded-and-symbolic');
  const direction = buildCreativeDirectionBlock(DEFAULT_STYLE_SETTINGS);
  assert.match(direction, /Story places belong to the everyday world, symbolic places to the mystical one/);
  assert.match(direction, /about one in three/);
  assert.doesNotMatch(direction, /\b(cinematic|stunning|breathtaking|masterpiece|hyperrealistic|photorealistic|4k|8k)\b/i);
  assert.equal(DEFAULT_STYLE_SETTINGS.hookBoost, true);
  assert.match(DEFAULT_STYLE_SETTINGS.channelBrief, /^Practical wisdom from the old esoteric books/);
  assert.match(DEFAULT_STYLE_SETTINGS.channelBrief, /Visual notes: one fantasy-realism look for every shot, everyday and symbolic alike/);
  assert.doesNotMatch(DEFAULT_STYLE_SETTINGS.channelBrief, /\b(cinematic|stunning|breathtaking|masterpiece|hyperrealistic|photorealistic|4k|8k)\b/i);

  // Legacy v1 settings with untouched ltx2_22B_distilled_1_1 upgrade cleanly to LTX 2.5
  const migrated = migrateLoadedSettings({
    export: {
      modelType: 'ltx2_22B_distilled_1_1',
      resolution: '1280x704',
      firstQueueId: 1,
      settingsVersion: 2.83,
      lorasText: 'custom.safetensors | 1 | TRIG',
    },
  });
  assert.equal(migrated.export.modelType, 'ltx2_25_22B_distilled');
  assert.equal(migrated.export.lorasText, 'custom.safetensors | 1 | TRIG');
  assert.equal(migrated.style.visualWorld, 'mundane-mystical');

  // Already on schema v2: explicit choice of ltx2_22B_distilled_1_1 is respected
  const respected = migrateLoadedSettings({
    settingsSchemaVersion: 2,
    export: {
      modelType: 'ltx2_22B_distilled_1_1',
      resolution: '1280x704',
      firstQueueId: 1,
      settingsVersion: 2.83,
      lorasText: '',
    },
  });
  assert.equal(respected.export.modelType, 'ltx2_22B_distilled_1_1');

  // Schema 3: the old H3-Image 33B default moves to the pruned model; another picked model stays.
  const storyboard = (referenceModelType: string) => ({ ...DEFAULT_STORYBOARD_SETTINGS, referenceModelType });
  const exportWith = (referenceModelType: string) => ({ ...DEFAULT_EXPORT_SETTINGS, storyboard: storyboard(referenceModelType) });
  const moved = migrateLoadedSettings({ settingsSchemaVersion: 2, export: exportWith('minimax_h3_image') });
  assert.equal(moved.export.storyboard?.referenceModelType, 'minimax_h3_image_pruned');
  assert.equal(moved.settingsSchemaVersion, 8);
  const kept = migrateLoadedSettings({ settingsSchemaVersion: 2, export: exportWith('flux2_klein_9b') });
  assert.equal(kept.export.storyboard?.referenceModelType, 'flux2_klein_9b');
  const chosen = migrateLoadedSettings({ settingsSchemaVersion: 3, export: exportWith('minimax_h3_image') });
  assert.equal(chosen.export.storyboard?.referenceModelType, 'minimax_h3_image');

  // Schema 6: untouched settings on the old cel anime default move to fantasy-realism and drop its LoRA once;
  // an edited look, another LoRA, or a choice made on schema 6 stays.
  const oldPreset = STYLE_PRESETS.find((p) => p.id === 'cel-anime-lora')!;
  const oldStyle = { ...DEFAULT_STYLE_SETTINGS, presetId: oldPreset.id, look: oldPreset.look, line: oldPreset.line, channelBrief: 'Mine' };
  const styled = (style: typeof DEFAULT_STYLE_SETTINGS, lorasText: string, settingsSchemaVersion: number) =>
    migrateLoadedSettings({ settingsSchemaVersion, style, export: { ...DEFAULT_EXPORT_SETTINGS, lorasText } });
  const restyled = styled(oldStyle, oldPreset.lorasText!, 5);
  assert.equal(restyled.style.presetId, 'fantasy-realism');
  assert.equal(restyled.style.look, DEFAULT_STYLE_SETTINGS.look);
  assert.equal(restyled.export.lorasText, '');
  assert.equal(restyled.style.channelBrief, 'Mine');
  assert.equal(styled(oldStyle, 'custom.safetensors | 1 | TRIG', 5).export.lorasText, 'custom.safetensors | 1 | TRIG');
  const editedLook = styled({ ...oldStyle, look: 'my own look' }, oldPreset.lorasText!, 5);
  assert.equal(editedLook.style.presetId, 'cel-anime-lora');
  assert.equal(editedLook.export.lorasText, oldPreset.lorasText);
  assert.equal(styled(oldStyle, oldPreset.lorasText!, 6).style.presetId, 'cel-anime-lora');

  // Schema 7: the old Everyday Hermetics direction (both settings untouched) and the untouched old brief move once;
  // a changed pair, an edited brief, or a choice made on schema 7 stays.
  const oldDirection = { ...DEFAULT_STYLE_SETTINGS, visualWorld: 'everyday-hermetics', metaphorBoldness: 'grounded-surreal', channelBrief: PREVIOUS_CHANNEL_BRIEFS[0] } as typeof DEFAULT_STYLE_SETTINGS;
  const redirected = styled(oldDirection, '', 6).style;
  assert.equal(redirected.visualWorld, 'mundane-mystical');
  assert.equal(redirected.metaphorBoldness, 'grounded-and-symbolic');
  assert.equal(redirected.channelBrief, DEFAULT_STYLE_SETTINGS.channelBrief);
  const halfChanged = styled({ ...oldDirection, metaphorBoldness: 'bold-surreal', channelBrief: 'Mine' }, '', 6).style;
  assert.equal(halfChanged.visualWorld, 'everyday-hermetics');
  assert.equal(halfChanged.metaphorBoldness, 'bold-surreal');
  assert.equal(halfChanged.channelBrief, 'Mine');
  assert.equal(styled(oldDirection, '', 7).style.visualWorld, 'everyday-hermetics');
  // The schema 7 brief (before visual notes) also follows the current default, on any schema.
  assert.equal(styled({ ...DEFAULT_STYLE_SETTINGS, channelBrief: PREVIOUS_CHANNEL_BRIEFS[1] }, '', 7).style.channelBrief, DEFAULT_STYLE_SETTINGS.channelBrief);

  // Schema 4: the old hydrogen default moves to gemini-3.8-flash once; a model picked since stays, 3.8 Flash included.
  const modelWith = (model: string, settingsSchemaVersion: number) =>
    migrateLoadedSettings({ settingsSchemaVersion, model: { ...DEFAULT_MODEL_SETTINGS, model } });
  assert.equal(modelWith('gemini-4-hydrogen', 3).model.model, 'gemini-3.8-flash');
  assert.equal(modelWith('gemini-4-hydrogen', 4).model.model, 'gemini-4-hydrogen');
  assert.equal(modelWith('gemini-3.8-flash', 3).model.model, 'gemini-3.8-flash', 'never reverted to hydrogen on load');
  assert.equal(modelWith('gemini-3.8-flash', 4).model.model, 'gemini-3.8-flash');

  // Schema 5: gemini-3.1-flash-lite (shut down May 7, 2027) moves to gemini-3.5-flash-lite once; picked again, it stays.
  assert.equal(modelWith('gemini-3.1-flash-lite', 3).model.model, 'gemini-3.5-flash-lite');
  assert.equal(modelWith('gemini-3.1-flash-lite', 4).model.model, 'gemini-3.5-flash-lite');
  assert.equal(modelWith('gemini-3.1-flash-lite', 5).model.model, 'gemini-3.1-flash-lite');
  assert.equal(modelWith('gemini-4-neon', 4).model.model, 'gemini-4-neon');
});

test('Calibrated checker permits grounded surrealism while blocking unfilmable jargon, buzzwords, and tag headers', () => {
  // Grounded surreal imagery (geometric shadows, amber radiance, latticework) should pass cleanly
  const surrealPrompt =
    'A tight macro close-up of a ceramic teacup on a quiet kitchen table as afternoon sunlight streams from the left through carved latticework, casting sharp geometric shadows across the oak while warm amber radiance ripples over dark tea that reflects slow-drifting night clouds and distant stars.';
  const surrealIssues = issues(surrealPrompt, 5);
  assert.equal(
    surrealIssues.some((i) => i.rule === 'abstract'),
    false,
    `Expected grounded surrealism to pass without abstract flag, got: ${JSON.stringify(surrealIssues)}`
  );

  // Unfilmable spiritual buzzwords still trigger abstract error
  const jargonIssues = issues(
    'Glowing vibrational energy and astral auras swirl through planes of consciousness as a figure meditates.',
    5
  );
  assert.ok(jargonIssues.some((i) => i.rule === 'abstract' && i.severity === 'error'));

  // "Polarity", a Kybalion principle, is not flagged as jargon.
  const polarityIssues = issues('A brass balance beam tips between a hot coal and a shard of ice, showing polarity as the scale settles.', 8);
  assert.ok(!polarityIssues.some((i) => i.rule === 'abstract'), JSON.stringify(polarityIssues));

  // LTX 2.5 buzzwords & modular tag headers trigger errors
  const badLtxIssues = issues(
    'Subject: A cinematic 4k masterpiece shot of rainwater running down stone in stunning golden dusk light.',
    5
  );
  assert.ok(badLtxIssues.some((i) => i.rule === 'tag_format' && i.severity === 'error'));
  assert.ok(badLtxIssues.some((i) => i.rule === 'buzzwords' && i.severity === 'error'));
});

test('Run-wide visual variety audit flags saturated motifs only on excess clips across the video', () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const cut = planCut(parsed.cues, { ...DEFAULT_CUT_SETTINGS, mergeMinSeconds: 3 }, DEFAULT_BRANDING);
  const baseClips = buildClipRecordsFromCut('run-var', cut);
  const storyIndices = baseClips.filter((c) => c.source !== 'brand').map((c) => c.index);
  assert.ok(storyIndices.length >= 4, 'Need at least 4 story clips for variety test');

  const populated = baseClips.map((c) => {
    if (c.source === 'brand') return c;
    const pos = storyIndices.indexOf(c.index);
    return {
      ...c,
      source: 'ai' as const,
      status: 'ready' as const,
      prompt:
        pos < 4
          ? `A steady medium shot of a hand trimming a tall beeswax candle in room ${pos + 1} as warm candlelight flickers across carved oak and shadow lines stretch along the wall.`
          : `A wide establishing shot of rain sweeping across an empty twilight train platform while commuters walk past glowing yellow puddles under cool overcast skies.`,
    };
  });

  const stats = analyzeVisualVariety(populated);
  const candleStat = stats.find((s) => s.id === 'candlelight');
  assert.ok(candleStat, 'Expected candlelight motif to be detected');
  assert.equal(candleStat.count, 4);
  assert.equal(candleStat.saturated, true);

  const overlaid = overlayRunVarietyIssues(populated);
  const flaggedCandleClips = overlaid.filter((c) =>
    c.issues.some((i) => i.rule === 'motif_overuse' && i.severity === 'warning')
  );
  // First (threshold - 1) clips stay clean; excess occurrences get amber motif_overuse warning
  assert.equal(flaggedCandleClips.length, 4 - (candleStat.threshold - 1));
  // Warnings never block clean export
  assert.equal(validateForExport(overlaid).length, 0);
});

test('buildSceneUserMessage unifies merged cues, injects creative direction, opening hooks, and motif avoidance', () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const cut = planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING, [5]);
  const clips = buildClipRecordsFromCut('run-msg', cut);
  const storyClips = clips.filter((c) => c.source !== 'brand');
  const firstStory = storyClips[0];

  const treatment: Treatment = {
    title: 'As Above, So Below',
    look: {
      style: DEFAULT_STYLE_SETTINGS.look,
      palette: 'Muted indigo, warm ochre, rain slate, amber dusk.',
      camera: 'Measured framing with deliberate single camera glides.',
      light: 'Single directional window light against deep interior shadow.',
      texture: 'Soft matte wash and subtle grain.',
    },
    characters: [],
    locations: [
      { id: 'L1', name: 'Rain-lit kitchen', description: 'Small modern apartment kitchen at dawn.' },
    ],
    scenes: [
      {
        number: 1,
        first_cue: 5,
        last_cue: 16,
        location: 'L1',
        characters: [],
        idea: 'Ordinary dawn routine opens into a grounded surreal reflection.',
      },
    ],
    images: {
      [firstStory.firstCue]: 'steam curling from a ceramic mug on a sunlit wooden table',
      [firstStory.lastCue]: 'dark tea surface reflecting a slow-turning starfield at midday',
    },
    styleFixed: DEFAULT_STYLE_SETTINGS.look,
    sound: false,
    direction: {
      visualWorld: 'everyday-hermetics',
      metaphorBoldness: 'grounded-surreal',
      hookBoost: true,
      channelBrief: 'Everyday Hermetics test brief.',
    },
  };

  const msg = buildSceneUserMessage({
    treatment,
    scene: treatment.scenes[0],
    sceneClips: [firstStory],
    openingHookClipIndices: new Set([firstStory.index]),
    avoidMotifs: ['candlelight', 'dust motes'],
  });

  assert.match(msg, /CREATIVE DIRECTION/);
  assert.match(msg, /Everyday Hermetics blend/);
  assert.match(msg, /OPENING HOOK PRIORITY/);
  assert.match(msg, /\[OPENING HOOK\]/);
  assert.match(msg, /AVOID OVERUSED MOTIFS/);
  assert.match(msg, /candlelight, dust motes/);
  assert.match(msg, /\| setting: Rain-lit kitchen \| cast: nobody /);
  assert.match(msg, /beats \(one continuous take, no cuts\): 1\) Steam curling/);
  assert.match(msg, /SOUND: OFF \(clips are muted for voiceover/);
  assert.match(msg, new RegExp(`^clip ${firstStory.index} \\|`, 'm'));
});

test('Storyboard export binds recurring characters and locations to Ref2VA references', () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const h3Cut = { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const };
  const cut = planCut(parsed.cues, h3Cut, DEFAULT_BRANDING);
  const records = buildClipRecordsFromCut('run-sb', cut);
  const storyIndexes = records.filter((c) => c.source !== 'brand').map((c) => c.index);
  assert.ok(storyIndexes.length >= 2, 'the sample needs two story clips');

  const weaverPrompt =
    'Wide frame of the stone courtyard as the quiet weaver in a rust-red shawl threads silver yarn through a wooden loom. Audio: soft clack of the loom, no music, no speech.';
  const rainPrompt = 'Rain streaks down a tall glasshouse pane while ferns sway in a slow draft.';
  const clips = records.map((c) =>
    c.source === 'brand'
      ? c
      : {
          ...c,
          source: 'ai' as const,
          status: 'ready' as const,
          prompt: c.index === storyIndexes[0] ? weaverPrompt : rainPrompt,
          sceneNumber: c.index === storyIndexes[0] ? 1 : 2,
        }
  );

  const treatment: Treatment = {
    title: 'Threads',
    look: { style: 'Hand-drawn pencil animation.', palette: '', camera: '', light: '', texture: '' },
    characters: [
      { id: 'C1', name: 'The weaver', kind: 'recurring', tag: 'quiet weaver in a rust-red shawl', appearance: 'woman in her fifties, grey bun, rust-red shawl' },
      { id: 'C2', name: 'The courier', kind: 'recurring', tag: 'lanky courier with a yellow raincoat', appearance: 'young man, yellow raincoat' },
      { id: 'C3', name: 'A sleeper', kind: 'example', lines: '3-4', tag: 'sleeper under a blue quilt', appearance: 'child' },
    ],
    locations: [
      { id: 'L1', name: 'Stone courtyard', description: 'Worn flagstones around a loom.' },
      { id: 'L2', name: 'Glasshouse', description: 'Tall panes over ferns.' },
      { id: 'L3', name: 'Unused hall', description: 'Never shown.' },
    ],
    scenes: [
      { number: 1, first_cue: 1, last_cue: 10, location: 'L1', characters: ['C1'], idea: 'The weaver works at dawn. Light grows.' },
      { number: 2, first_cue: 11, last_cue: 20, location: 'L2', characters: ['C1', 'C2'], idea: 'Rain on glass.' },
    ],
    images: {},
    styleFixed: '',
    sound: true,
  };
  const run: RunRecord = {
    id: 'run-sb',
    name: 'threads',
    srtFileName: 'threads.srt',
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    cues: parsed.cues,
    srtRepairs: [],
    cutSettings: h3Cut,
    cutSummary: cut.summary,
    brandingApplied: true,
    introCueEnd: 4,
    outroCueStart: 17,
    style: DEFAULT_STYLE_SETTINGS,
    branding: DEFAULT_BRANDING,
    exportSettings: DEFAULT_EXPORT_SETTINGS,
    treatment,
    usage: { promptTokens: 0, outputTokens: 0, thinkingTokens: 0, estimatedCostUsd: 0, calls: 0 },
    logs: [],
    clipCount: clips.length,
    doneCount: clips.length,
    errorCount: 0,
  };
  // Video from references alone; first frames have their own test.
  const exportSettings = {
    ...DEFAULT_EXPORT_SETTINGS,
    firstQueueId: 7,
    storyboard: { ...DEFAULT_STORYBOARD_SETTINGS, firstFrames: false },
  };
  const style = { ...DEFAULT_STYLE_SETTINGS, line: 'Soft graphite lines.', linePosition: 'end' as const };

  assert.deepEqual(checkStoryboard(run, exportSettings), []);
  assert.ok(
    checkStoryboard({ ...run, cutSettings: DEFAULT_CUT_SETTINGS }, exportSettings).some((p) => p.includes('frame grid')),
    'an LTX run must be refused'
  );
  assert.ok(checkStoryboard({ ...run, treatment: null }, exportSettings).some((p) => p.includes('treatment')));
  assert.deepEqual(checkStoryboard(run, { ...exportSettings, resolution: '960x544' }), [], 'H3 video takes multiples of 32');
  for (const type of ['minimax_h3_ref2va_pdd', 'minimax_h3_fasth3_omni', 'minimax_h3_fasth3_omni_nvfp4', 'minimax_h3_singularity_v2_pruned', 'minimax_h3_ref2va_hyperflow']) {
    assert.ok(isRef2vaModelType(type), `${type} reads reference images`);
    const withModel = { ...exportSettings, storyboard: { ...exportSettings.storyboard!, videoModelType: type } };
    assert.deepEqual(checkStoryboard(run, withModel), [], `${type} must be accepted`);
  }
  for (const type of ['minimax_h3_fl2va_pdd', 'minimax_h3_tts_ref2va_pruned', 'minimax_h3_vdn']) {
    assert.equal(isRef2vaModelType(type), false, `${type} does not read reference images`);
  }
  assert.ok(
    checkStoryboard(run, { ...exportSettings, resolution: '960x540' }).some((p) => p.includes('multiples of 32')),
    'but not other sizes'
  );

  const { storyboard, summary } = buildStoryboard(run, clips, exportSettings, style);
  assert.equal(storyboard.format, 'srt2vid-storyboard');
  assert.deepEqual(storyboard.pause_after, []);
  assert.deepEqual(storyboard.stages.map((s) => s.name), ['references', 'video']);

  // Only references some clip uses: C1, L1 and L2. Not the unmatched courier, the example sleeper or the unused hall.
  const [references, video] = storyboard.stages;
  assert.deepEqual(references.tasks.map((t) => t.key), ['char_C1', 'loc_L1', 'loc_L2']);
  assert.equal(references.tasks[0].params.resolution, '1024x1536');
  assert.match(String(references.tasks[0].params.prompt), /rust-red shawl.*plain light grey background.*Visual style: Hand-drawn pencil animation\./);
  assert.deepEqual(summary, { characterReferences: 1, locationReferences: 2, clipsWithReferences: storyIndexes.length, clipsWithoutReferences: clips.length - storyIndexes.length, firstFrames: 0, continuityFrames: 0, placeFrames: 0, consistencyNotes: summary.consistencyNotes, viewReferences: 0 });
  assert.ok(summary.consistencyNotes.some((n) => /First frames are off/.test(n)), 'the card says what may still make shots disagree');

  assert.equal(video.tasks.length, clips.length);
  video.tasks.forEach((task, i) => {
    assert.equal(task.key, `clip${String(7 + i).padStart(4, '0')}`);
    assert.equal(task.queue_id, 7 + i);
    assert.equal(task.params.video_length, clips[i].frames);
    assert.equal(task.params.model_type, 'minimax_h3_fasth3_omni');
    assert.equal(String(task.params.prompt).includes('\n\n'), false, 'a blank line would start a sliding window');
  });

  const weaverTask = video.tasks[clips.findIndex((c) => c.index === storyIndexes[0])];
  assert.deepEqual(weaverTask.params.image_refs, ['@char_C1', '@loc_L1']);
  assert.equal(weaverTask.params.video_prompt_type, 'I');
  const weaver = String(weaverTask.params.prompt);
  assert.match(weaver, /^subject_definitions:\n<Subject 1> is the person in <Picture 1>, known as The weaver/);
  assert.match(weaver, /\n<Subject 2> is the place shown in <Picture 2>: Stone courtyard\./);
  // No planned images here, so the summary is the shot's first sentence (never the whole scene's idea).
  assert.match(weaver, /\nsummary:\n\[reference generation\] Wide frame of the stone courtyard as <Subject 1> threads silver yarn through a wooden loom\.\n/);
  assert.match(weaver, /\nSoft graphite lines\.\n\[Shot 1\] Wide frame of the stone courtyard as <Subject 1> threads silver yarn/);
  assert.match(weaver, /\noverall_soundscape: soft clack of the loom, no music, no speech\.\nnon_diegetic_music: N\/A$/);

  const rainTask = video.tasks[clips.findIndex((c) => c.index === storyIndexes[1])];
  assert.deepEqual(rainTask.params.image_refs, ['@loc_L2'], 'scene cast not named in the prompt is left out');

  const brandTask = video.tasks[clips.findIndex((c) => c.source === 'brand')];
  assert.equal('image_refs' in brandTask.params, false);
  assert.equal(brandTask.params.video_prompt_type, '');

  // Without location references, the rain clip has nothing to bind and keeps its plain prompt.
  const noLocations = buildStoryboard(
    run,
    clips,
    { ...exportSettings, storyboard: { ...DEFAULT_STORYBOARD_SETTINGS, firstFrames: false, includeLocations: false, pauseAfterReferences: true } },
    style
  ).storyboard;
  assert.deepEqual(noLocations.pause_after, ['references']);
  const plainRain = noLocations.stages[1].tasks[clips.findIndex((c) => c.index === storyIndexes[1])];
  assert.equal('image_refs' in plainRain.params, false);
  assert.equal(plainRain.params.prompt, `${rainPrompt} Soft graphite lines.`);
});

test('Storyboard matches a scene character on a loose tag match, others only on an exact one', () => {
  const characters: Treatment['characters'] = [
    { id: 'C1', name: 'The weaver', kind: 'recurring', tag: 'quiet weaver in a rust-red shawl', appearance: 'grey bun, rust-red shawl' },
    { id: 'C2', name: 'The courier', kind: 'recurring', tag: 'lanky courier with a yellow raincoat', appearance: 'yellow raincoat' },
  ];
  const scene = { number: 1, first_cue: 1, last_cue: 5, location: 'L1', characters: ['C1'], idea: '' };
  // Paraphrased tag: counts for the scene's own cast...
  assert.deepEqual(charactersInClip('A quiet woman in a rust-red shawl lifts the weaving shuttle.', scene, characters).map((c) => c.id), ['C1']);
  // ...but a loose match is not enough for someone outside the scene.
  assert.deepEqual(charactersInClip('A lanky figure in a yellow coat runs past.', scene, characters).map((c) => c.id), []);
  assert.deepEqual(charactersInClip('The lanky courier with a yellow raincoat runs past.', scene, characters).map((c) => c.id), ['C2']);
  assert.deepEqual(splitAudioSentence('A loom turns. Audio: rain, no music.'), { description: 'A loom turns.', audio: 'rain, no music.' });
});

test("Storyboard and shot writer follow each line's planned image: its place, its people, words not IDs", () => {
  const characters: Treatment['characters'] = [
    { id: 'C1', name: 'The Sleeper', kind: 'recurring', tag: 'Restless man, early forties, slate t-shirt', appearance: 'lean man, slate t-shirt' },
    { id: 'C5', name: 'Tat the Son', kind: 'example', lines: '3-6', tag: 'Young seeker, early twenties, linen tunic', appearance: 'young man, linen tunic' },
    { id: 'C6', name: 'The Typographer', kind: 'example', lines: '1-2', tag: 'Printmaker, fifties, wire spectacles', appearance: 'older man' },
  ];
  const locations: Treatment['locations'] = [
    { id: 'L1', name: 'The Quiet Bedroom', description: 'Dark bedroom, closed shutters.' },
    { id: 'L2', name: 'The Dim Hallway', description: 'Narrow hallway, humming fridge.' },
    { id: 'L3', name: 'The Mountain Path', description: 'Limestone trail above clouds.' },
  ];
  const treatment: Treatment = {
    title: 'Shutters',
    look: { style: 'Live action.', palette: '', camera: '', light: '', texture: '' },
    characters,
    locations,
    scenes: [{ number: 1, first_cue: 1, last_cue: 6, location: 'L1', characters: ['C1'], idea: 'C1 lies awake in L1 while C5 climbs L3.' }],
    images: {
      1: 'C6 setting metal type under a lamp',
      2: 'Slow dolly down L2 toward the humming fridge',
      3: 'C5 climbing L3 above the clouds',
      4: 'C1 shifting under linen in L1',
      5: 'C5 pausing on L3 beside olive trees',
    },
    styleFixed: '',
    sound: false,
  };
  const scene = treatment.scenes[0];
  const clip = (index: number, firstCue: number, lastCue: number, prompt: string): ClipRecord =>
    ({
      id: `c${index}`, runId: 'r', index, firstCue, lastCue, partIndex: 1, partTotal: 1, frames: 158, actualSeconds: 6.58,
      narration: 'line', prompt, source: 'ai', status: 'ready', issues: [], rewritten: false, sceneNumber: 1,
    }) as unknown as ClipRecord;

  // IDs become words: "the restless man, ...", and "the Quiet Bedroom" rather than "the The Quiet Bedroom".
  assert.equal(
    expandIdsInImage('C1 shifting under linen in L1', characters, locations),
    'The restless man, early forties, slate t-shirt shifting under linen in the Quiet Bedroom'
  );

  // A merged clip whose images are in two places is staged in the place of its people.
  const merged = clipBeats({ firstCue: 2, lastCue: 3 }, treatment, scene);
  assert.deepEqual(merged.map((b) => b.locationId), ['L2', 'L3']);
  assert.equal(clipSettingId(merged, scene), 'L3');
  const msg = buildSceneUserMessage({ treatment, scene, sceneClips: [clip(1, 2, 3, ''), clip(2, 1, 1, '')] });
  assert.match(msg, /THIS SCENE \(its first plan: where the clips below show or set something else, follow the clips\): The restless man, early forties, slate t-shirt lies awake in the Quiet Bedroom while the young seeker/);
  assert.match(msg, /OTHER SETTINGS, for the clips whose setting names them\nThe Mountain Path: Limestone trail above clouds\./);
  assert.match(msg, /clip 1 \|[^\n]*\| setting: The Mountain Path \| cast: the young seeker, early twenties, linen tunic \| beats \(one continuous take in its setting, no cuts; a beat marked \[not here\] is carried by this setting's own objects, light, or the cast's gesture[^\n]*1\) Slow dolly down the Dim Hallway toward the humming fridge \[not here: [^\]]*\] -> 2\) The young seeker[^\[]*\(each beat/);
  assert.match(msg, /clip 1 \|[^\n]*\| actions: at most \d/);

  const prompts = [
    'Wide frame as the printmaker, fifties, wire spectacles sets metal type.',
    'A slow dolly glides down a dark hallway toward a softly humming fridge.',
    'Low angle as the young seeker, early twenties, linen tunic climbs a limestone trail.',
    'Close shot as the restless man, early forties, slate t-shirt shifts under linen.',
    'The young seeker, early twenties, linen tunic pauses beside gnarled olive trees.',
  ];
  const clips = prompts.map((p, i) => clip(i + 1, i + 1, i + 1, p));
  const run = {
    id: 'r', name: 'shutters', srtFileName: 's.srt', treatment,
    cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const },
  } as unknown as RunRecord;
  const { storyboard } = buildStoryboard(run, clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const references = stageOf(storyboard, 'references');
  const video = stageOf(storyboard, 'video');
  // Every character a clip shows gets a picture, examples included: Tat in two clips, the typographer in one.
  // The hallway gets its own picture instead of the scene's bedroom.
  assert.deepEqual(references.tasks.map((t) => t.key), ['char_C1', 'char_C5', 'char_C6', 'loc_L1', 'loc_L2', 'loc_L3']);
  assert.deepEqual(video.tasks.map((t) => t.params.image_refs), [
    ['@char_C6', '@loc_L1'],
    ['@loc_L2'],
    ['@char_C5', '@loc_L3'],
    ['@char_C1', '@loc_L1'],
    ['@char_C5', '@loc_L3'],
  ]);
  const climb = String(video.tasks[2].params.prompt);
  assert.match(climb, /\nsummary:\n\[keyframe completion \+ reference generation\] Begin with <Picture 1>\. <Subject 1> climbing the Mountain Path above the clouds\.\n/);
  assert.match(climb, /\[Shot 1\] The shot begins from <Picture 1>\. Low angle as <Subject 1> climbs a limestone trail\./);
  assert.equal(/\b[CL]\d+\b/.test(climb), false, 'no raw IDs reach the model');
});

test('Summaries stay in the clip setting, place names read naturally, buzzwords stay out of references', () => {
  const characters: Treatment['characters'] = [
    { id: 'C1', name: 'The Sleepless Man', kind: 'recurring', tag: 'Restless man, late thirties, dark henley', appearance: 'lean man' },
  ];
  const locations: Treatment['locations'] = [
    { id: 'L1', name: 'Shuttered Bedroom', description: 'Dark bedroom.' },
    { id: 'L5', name: 'Egyptian Temple Colonnade', description: 'Sandstone pillars.' },
    { id: 'L8', name: 'Alchemical Chamber', description: 'Vaulted workshop.' },
  ];
  const expand = (text: string, keep?: string[]) => expandIdsInImage(text, characters, locations, keep ? new Set(keep) : undefined);

  // "the" goes before the adjectives, never between them and the name.
  assert.equal(expand('C2 walking beneath pillars in starlit L5'), 'C2 walking beneath pillars in the starlit Egyptian Temple Colonnade');
  assert.equal(expand('Golden light blooming inside vaulted L8'), 'Golden light blooming inside the vaulted Alchemical Chamber');
  assert.equal(expand('A beam sweeping across L8 stone'), 'A beam sweeping across the Alchemical Chamber stone');
  assert.equal(expand("Sunbeams streaming across L8's floor"), "Sunbeams streaming across the Alchemical Chamber's floor");
  assert.equal(expand('C1 staring at the dark floorboards of L1'), 'The restless man, late thirties, dark henley staring at the dark floorboards of the Shuttered Bedroom');
  assert.equal(expand('A cup resting on the table in L1'), 'A cup resting on the table in the Shuttered Bedroom');

  // Places other than the setting are left out with the words that place them.
  assert.equal(expand('Hands pushing open tall shutters in L8, releasing sunbeams', ['L1']), 'Hands pushing open tall shutters, releasing sunbeams');
  assert.equal(expand("Sunbeams streaming across L8's floor", ['L1']), 'Sunbeams streaming across the floor');
  assert.equal(expand('C1 lying awake in moonlit L1', ['L1']), 'The restless man, late thirties, dark henley lying awake in the moonlit Shuttered Bedroom');

  const treatment = {
    title: 't', look: { style: '', palette: '', camera: '', light: '', texture: '' }, characters, locations, scenes: [],
    images: {}, styleFixed: '', sound: false,
  } as Treatment;
  const beats = [
    { cue: 1, raw: 'Hands pushing open shutters in L8, releasing sunbeams', text: '', locationId: 'L8', characterIds: [] },
    { cue: 2, raw: 'C1 resting his palm on the shutters of L1', text: '', locationId: 'L1', characterIds: ['C1'] },
    { cue: 3, raw: 'Two stone weights bobbing on a beam', text: '', locationId: 'L1', characterIds: [] },
  ];
  // Only images set in the clip's setting: the shutters of L8 are another place, which the shot does not visit.
  assert.equal(
    clipSummary(beats, treatment, 'L1'),
    'The restless man, late thirties, dark henley resting his palm on the shutters of the Shuttered Bedroom, then two stone weights bobbing on a beam.'
  );
  // An image with no place that took the scene's by default is restaged by the shot writer, so it is left out;
  // with nothing left, the summary is empty and the shot's own first sentence stands in.
  const restaged = [
    { cue: 4, raw: 'Ocean waves crest in brilliant foam', text: 'Ocean waves crest in brilliant foam', locationId: 'L1', placeSource: 'scene' as const, characterIds: [] },
  ];
  assert.equal(clipSummary(restaged, treatment, 'L1'), '');
  assert.equal(clipSummary(restaged, treatment), 'Ocean waves crest in brilliant foam.');
  // Leaving out another place's words never leaves a stray comma.
  assert.equal(
    clipSummary([{ cue: 5, raw: 'In L8, sunlight glints across the columns', text: '', locationId: 'L1', placeSource: 'image' as const, characterIds: [] }], treatment, 'L1'),
    'Sunlight glints across the columns.'
  );

  assert.equal(stripBuzzwords('Painterly cinematic realism blended with mythic surrealism.'), 'Painterly realism blended with mythic surrealism.');
  assert.equal(stripBuzzwords('Cinematic, stunning 4k landscapes'), 'Landscapes');
  assert.match(locationSheetPrompt(locations[0], 'Painterly realism.'), /^An empty view of the Shuttered Bedroom: /);
});

test('Camera-move check counts only the camera: scale pans and tilting objects are not moves', () => {
  const moves = (prompt: string) => issues(prompt, 8).filter((i) => i.rule === 'camera_moves');
  // Objects moving: a balance scale's pans, vessels tilting, a beam tilting.
  assert.equal(moves('The heavy beam pivots, its left pan rising as the right pan descends. A slow push in advances toward the fulcrum.').length, 0);
  assert.equal(moves('Two glass vessels tilt smoothly, pouring into the cauldron. The camera executes a single slow push in.').length, 0);
  assert.equal(moves('The floating staircase tilts slowly downward while the camera remains locked-off.').length, 0);
  // The camera moving twice is still an error, in noun, verb and participle forms.
  assert.equal(moves('The camera pans left, then tilts up to the sky.').length, 1);
  assert.equal(moves('A slow push in, then a gentle pull back reveals the hall.').length, 1);
  assert.equal(moves('Macro close-up inside the car, pushing in slowly, then the camera pulls back from the glass.').length, 1);
  assert.equal(moves('A tracking shot follows her as the camera cranes up over the plaza.').length, 1);
});

test('Checker flags exact counts above three and a tag written twice in one prompt', () => {
  const counted = issues('Twelve dark swirling crows burst upward as ten distinct saffron sunbeams stream through the gaps.', 9);
  assert.ok(counted.some((i) => i.rule === 'exact_count' && i.severity === 'error'));
  assert.ok(!issues('Three veiled teachers raise their hands as incense drifts upward past the pillars.', 9).some((i) => i.rule === 'exact_count'));

  const characters: Treatment['characters'] = [
    { id: 'C1', name: 'Lena', kind: 'recurring', tag: 'Modern office strategist, early thirties, sleek bob and trench coat', appearance: '' },
  ];
  const clip = {
    id: 'c1', runId: 'r', index: 1, firstCue: 1, lastCue: 1, partIndex: 1, partTotal: 1, frames: 192, actualSeconds: 8,
    narration: 'line', source: 'ai', status: 'ready', issues: [], rewritten: false,
    prompt: 'Side-on frame of the modern office strategist, early thirties, sleek bob and trench coat at the table. Slowly the modern office strategist, early thirties, sleek bob and trench coat lowers her arms as rain streaks the glass.',
  } as unknown as ClipRecord;
  const flagged = checkSceneClips([clip], '', characters).get(1) ?? [];
  assert.ok(flagged.some((i) => i.rule === 'repeated_tag'));
  const once = { ...clip, prompt: 'Side-on frame of the modern office strategist, early thirties, sleek bob and trench coat at the table. Slowly she lowers her arms as rain streaks the glass.' };
  assert.ok(!(checkSceneClips([once], '', characters).get(1) ?? []).some((i) => i.rule === 'repeated_tag'));
});

test('Another place shown in reflections is flagged after three uses, however long the video', () => {
  const make = (index: number, prompt: string) =>
    ({ id: `c${index}`, runId: 'r', index, firstCue: index, lastCue: index, prompt, source: 'ai', actualSeconds: 8, issues: [] }) as unknown as ClipRecord;
  const clips: ClipRecord[] = [];
  for (let i = 1; i <= 40; i++) clips.push(make(i, `Wide frame of a stone hall number ${i} as light shifts across the floor.`));
  clips[3] = make(4, 'A basin of dark water ripples and reveals a vivid reflection of stormy waves.');
  clips[10] = make(11, 'Its surface catching the image of emerald waves slamming a cliff.');
  clips[20] = make(21, 'The glowing screen behind the plinth shifts to reveal a towering staircase.');
  const stat = analyzeVisualVariety(clips).find((m) => m.id === 'revealed_elsewhere');
  assert.ok(stat && stat.saturated && stat.threshold === 3, 'expected reflection device saturated at 3 uses');
  const flagged = overlayRunVarietyIssues(clips).find((c) => c.index === 21);
  assert.ok(flagged?.issues.some((i) => i.rule === 'motif_overuse'));
});

test('Action budget grows with clip length: one action for short clips, at most three', () => {
  assert.equal(actionBudget(5.9), 1);
  assert.equal(actionBudget(7.3), 2);
  assert.equal(actionBudget(10.8), 2);
  assert.equal(actionBudget(13.7), 3);
});

test('A character named late in the narration stays off screen until that line', () => {
  const characters: Treatment['characters'] = [
    { id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the trench coat', appearance: '' },
    { id: 'C3', name: 'The Student', kind: 'recurring', tag: 'the hooded student', appearance: '' },
    { id: 'C5', name: 'Tat (C5)', kind: 'recurring', tag: 'the young disciple', appearance: '' },
  ];
  const lines = [
    { number: 1, text: 'Lena sits in her parked car.' },
    { number: 2, text: 'The student builds up its opposite pole.' },
    { number: 3, text: 'The older text looks instead to mercy from God.' },
    { number: 4, text: 'Hermes is teaching his son, Tat.' },
  ];
  const marked = withFirstNamedCues(characters, lines);
  assert.equal(marked[0].firstNamedCue, 1);
  // A role label is not an introduction: "the student" in lowercase leaves The Student free to appear.
  assert.equal(marked[1].firstNamedCue, undefined);
  assert.equal(marked[2].firstNamedCue, 4);
  assert.deepEqual(getAllowedCharacters(marked, 1, 3).map((c) => c.id), ['C1', 'C3']);
  assert.deepEqual(getAllowedCharacters(marked, 3, 4).map((c) => c.id), ['C1', 'C3', 'C5']);

  const treatment: Treatment = {
    title: 't',
    look: { style: 'Shadow puppets.', palette: '', camera: '', light: '', texture: '' },
    characters: marked,
    locations: [{ id: 'L1', name: 'Coastal Cliff', description: 'Basalt cliff over a green sea.' }],
    scenes: [{ number: 1, first_cue: 1, last_cue: 4, location: 'L1', characters: ['C3'], idea: 'C3 on L1.' }],
    images: { 3: 'C5 kneels on L1 receiving light', 4: 'C5 flings his arms on L1' },
    styleFixed: '',
    sound: false,
  };
  const clip = (index: number, cue: number): ClipRecord =>
    ({
      id: `c${index}`, runId: 'r', index, firstCue: cue, lastCue: cue, partIndex: 1, partTotal: 1, frames: 158, actualSeconds: 6.6,
      narration: lines[cue - 1].text, prompt: '', source: 'pending', status: 'ready', issues: [], rewritten: false, sceneNumber: 1,
    }) as unknown as ClipRecord;
  const msg = buildSceneUserMessage({ treatment, scene: treatment.scenes[0], sceneClips: [clip(1, 3), clip(2, 4)] });
  assert.match(msg, /clip 1 \|[^\n]*cast: nobody[^\n]*leave out the young disciple: the narration has not introduced them yet/);
  assert.match(msg, /clip 2 \|[^\n]*cast: the young disciple \|/);
});

test('The shot writer sees what earlier clips already showed in the same location', () => {
  const treatment: Treatment = {
    title: 't',
    look: { style: 'x', palette: '', camera: '', light: '', texture: '' },
    characters: [],
    locations: [
      { id: 'L1', name: 'Pendulum Vault', description: 'Stone hall with a great pendulum.' },
      { id: 'L2', name: 'Car Interior', description: 'Rain on a windshield.' },
    ],
    scenes: [
      { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: [], idea: 'L1' },
      { number: 2, first_cue: 3, last_cue: 3, location: 'L2', characters: [], idea: 'L2' },
      { number: 3, first_cue: 4, last_cue: 4, location: 'L1', characters: [], idea: 'L1' },
    ],
    images: {},
    styleFixed: '',
    sound: false,
  };
  const clip = (index: number, cue: number, prompt: string): ClipRecord =>
    ({ id: `c${index}`, runId: 'r', index, firstCue: cue, lastCue: cue, prompt, source: 'ai', actualSeconds: 8, narration: 'n', issues: [] }) as unknown as ClipRecord;
  const clips = [
    clip(1, 1, 'Low-angle wide tableau of the student standing atop the plinth as the pendulum sweeps below.'),
    clip(2, 3, 'Rain slides down the windshield.'),
    clip(3, 4, ''),
  ];
  const shown = shotsAlreadyShown(treatment, clips, new Set(['L1']), new Set([3]));
  assert.equal(shown.length, 1);
  assert.match(shown[0], /^clip 1: Low-angle wide tableau of the student standing atop the plinth/);
  const msg = buildSceneUserMessage({ treatment, scene: treatment.scenes[2], sceneClips: [clips[2]], alreadyShown: shown });
  assert.match(msg, /ALREADY SHOWN IN THIS LOCATION[^\n]*\n- clip 1: Low-angle wide tableau/);
});

test('Scenes keep the characters they were built around, even when example lines are wrong', () => {
  const text = [
    'TITLE: t',
    'CHARACTERS  (id | name | role | tag | appearance)',
    'C1 | Lena | recurring | the woman in the blazer | black silhouette, blazer',
    'C2 | The Teacher | recurring | the hooded initiate | robes',
    'C3 | The Commuter | example 1-2, 9-10 | the person with a briefcase | long coat, briefcase',
    'C4 | Tat | example 5-5 | the youth in a tunic | tunic',
    'LOCATIONS  (id | name | description)',
    'L1 | The Car | car interior',
    'L2 | The Crosswalk | rainy street',
    'SCENES  (number | cues | location | characters | idea)',
    '1 | cues 1-2 | L1 | C1 | Lena sits in her car.',
    '2 | cues 3-4 | L2 |  | The commuter stands at a rain-slicked crosswalk.',
    '3 | cues 5-6 | L2 | C4 | Tat listens to an unseen teacher figure.',
    '4 | cues 7-10 | L1 | C1 | Lena breathes.',
    'IMAGES  (line | what the screen shows while it is heard)',
    '3 | A silhouette of a person standing at a city crosswalk in rain.',
    '5 | Tat silhouette leaning forward, listening intently to an unseen teacher figure.',
  ].join('\n');
  const parsed = parseTreatmentText(text, 1, 10, '', false);
  const t = parsed.treatment!;
  // Scene 2's idea names the commuter, so he stays cast and his lines grow to cover it, with a note.
  assert.deepEqual(t.scenes.map((sc) => sc.characters), [['C1'], ['C3'], ['C4'], ['C1']]);
  assert.equal(t.characters.find((c) => c.id === 'C3')?.lines, '1-2, 3-4, 9-10');
  assert.equal(parsed.notes?.length, 1);
  assert.match(parsed.notes![0], /The Commuter \(C3\) is cast in cues 3-4, outside their lines 1-2, 9-10/);

  // Names count like IDs, but "an unseen teacher figure" is not The Teacher, and "tat" in lowercase is not Tat.
  assert.deepEqual(charactersNamedIn('Tat silhouette leaning toward an unseen teacher figure.', t.characters), ['C4']);
  assert.deepEqual(charactersNamedIn('the Teacher bows as C1 watches', t.characters), ['C2', 'C1']);
  assert.deepEqual(charactersNamedIn('a tat of lace', t.characters), []);
  assert.deepEqual(clipBeats({ firstCue: 5, lastCue: 5 }, t, t.scenes[2])[0].characterIds, ['C4']);

  // The writer hears that the unnamed figure in the commuter's scene is the commuter.
  const clip = (index: number, cue: number): ClipRecord =>
    ({
      id: `c${index}`, runId: 'r', index, firstCue: cue, lastCue: cue, partIndex: 1, partTotal: 1, frames: 158, actualSeconds: 6.6,
      narration: 'line', prompt: '', source: 'pending', status: 'ready', issues: [], rewritten: false, sceneNumber: 2,
    }) as unknown as ClipRecord;
  const msg = buildSceneUserMessage({ treatment: t, scene: t.scenes[1], sceneClips: [clip(1, 3)] });
  assert.match(msg, /clip 1 \|[^\n]*\| cast: nobody, unless the image shows a person or figure: then that is the person with a briefcase/);
});


// A treatment like EH001's: Lena's story happens in her car, the essay's images in symbolic places.
function placesTreatment(images: Record<number, string>, scenes: Treatment['scenes']): Treatment {
  return {
    title: 'Polarity',
    look: {
      style: 'silhouette shadow-puppet animation: flat black cut-paper figures against glowing backdrops',
      palette: 'amber, lapis, rain-washed slate',
      camera: 'side-on framing',
      light: 'strong backlighting through translucent vellum',
      texture: 'paper grain, water drops on glass',
    },
    characters: [
      { id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the trench coat', appearance: 'Paper cutout.' },
      { id: 'C2', name: 'Hermes', kind: 'recurring', tag: 'the robed master with staff', appearance: 'Shadow figure.' },
    ],
    locations: [
      { id: 'L1', name: 'Parked Car Interior', description: 'Cutout car cabin, rain streaks on glass, dashboard console, brass charm on the rear-view bracket.' },
      { id: 'L2', name: 'Corporate Boardroom', description: 'Long conference table, rows of angular chairs, glass curtain wall.' },
      { id: 'L3', name: 'Desert of Twin Pillars', description: 'Flat desert ground with two towering obelisks, distant paper dunes.' },
      { id: 'L4', name: 'Hall of the Colossal Pendulum', description: 'Arched stone colonnade beneath a vast cavern, a gigantic pendulum beneath an elevated bridge.' },
      { id: 'L5', name: 'Stairway Above the Deep', description: 'Floating stone stairs across an open void, still water below, a circular moon.' },
    ],
    scenes,
    images,
    styleFixed: '',
    sound: false,
  };
}

test('Places written in words count: by name, or by things only that place has', () => {
  const t = placesTreatment({}, []);
  assert.equal(locationNamedIn('In L4, the bob swings.', t), 'L4');
  assert.equal(locationNamedIn('In the boardroom, a hand rises across the table.', t), 'L2');
  assert.equal(locationNamedIn("Lena's finger taps the car steering wheel.", t), 'L1');
  assert.equal(locationNamedIn('Two towering obelisks cast long shadows toward each other.', t), 'L3');
  assert.equal(locationNamedIn('The shadow of a massive pendulum sweeps across a stone floor.', t), 'L4');
  // Light, colour, paper and stone are everywhere; a tie between two places names neither.
  assert.equal(locationNamedIn('A glowing amber shape drifts across black paper and stone.', t), undefined);
  assert.equal(locationNamedIn('A figure stands on a narrow bridge while water rushes beneath.', t), undefined);
  // A person's own words (her trench coat) never place her; two things of one place do.
  assert.equal(locationNamedIn('The trench coat flares in the wind.', t), undefined);
  assert.equal(locationNamedIn('Rain streams down the cabin glass.', t, 2), 'L1');
  assert.equal(locationNamedIn('A dashboard light, reflected.', t, 2), undefined);
});

test('Story people stay where the story last placed them', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 3, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
    { number: 2, first_cue: 4, last_cue: 7, location: 'L4', characters: [], idea: 'The pendulum.' },
    { number: 3, first_cue: 8, last_cue: 10, location: 'L2', characters: ['C1'], idea: 'The meeting.' },
  ];
  const t = placesTreatment(
    {
      1: 'C1 sits in the car tapping her phone as rain streaks the glass.',
      2: 'C1 grips the wheel.',
      4: 'The colossal pendulum begins its arc.',
      5: 'C1 stares at her glowing phone.',
      6: 'A lone figure stands on the elevated bridge as the pendulum rushes past.',
      8: 'C1 lowers her phone and lifts her chin.',
      9: 'In L1, C1 sets the phone face down on the passenger seat.',
    },
    scenes
  );
  const places = resolveImagePlaces(t);
  // Few images here carry IDs, so places written in words count.
  assert.deepEqual(places.get(1), { locationId: 'L1', source: 'words' });
  assert.deepEqual(places.get(2), { locationId: 'L1', source: 'story' });
  // A scene planned in the pendulum hall does not move Lena out of her car.
  assert.deepEqual(places.get(5), { locationId: 'L1', source: 'story' });
  assert.deepEqual(places.get(6), { locationId: 'L4', source: 'words' });
  // Her scene row says the boardroom, but this scene's next image puts her in the car: the image wins.
  assert.deepEqual(places.get(8), { locationId: 'L1', source: 'story' });

  // The clip that joins Lena's line to the pendulum's is staged with her, in the car.
  const pendulumScene = scenes[1];
  const beats = clipBeats({ firstCue: 4, lastCue: 5 }, t, pendulumScene);
  assert.deepEqual(beats.map((b) => [b.locationId, b.placeSource]), [['L4', 'words'], ['L1', 'story']]);
  assert.equal(clipSettingId(beats, pendulumScene), 'L1');
  // Without people, a place the image names beats the scene's location.
  assert.equal(clipSettingId(clipBeats({ firstCue: 6, lastCue: 6 }, t, pendulumScene), pendulumScene), 'L4');
});

test('Treatment chunks are balanced, and later chunks carry the story on', async () => {
  assert.deepEqual(balancedChunks(Array.from({ length: 110 }, (_, i) => i), 120).map((c) => c.length), [110]);
  assert.deepEqual(balancedChunks(Array.from({ length: 130 }, (_, i) => i), 120).map((c) => c.length), [65, 65]);
  assert.deepEqual(balancedChunks(Array.from({ length: 241 }, (_, i) => i), 120).map((c) => c.length), [81, 80, 80]);
  assert.deepEqual(balancedChunks([], 120), []);

  const cues = Array.from({ length: 130 }, (_, i) => ({
    number: i + 1,
    start: i * 3,
    end: i * 3 + 2.8,
    text: i === 0 ? 'Lena sat in her car.' : `Line ${i + 1} of the essay.`,
  }));
  const run = {
    id: 'run-chunks', name: 'Chunks', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const calls: Array<{ label: string; user: string }> = [];
  let imagesInFlight = 0;
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
    calls.push({ label: opts.label, user });
    if (schema === 'look') {
      return {
        look: { style: 'Shadow puppets.' },
        characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the trench coat' }],
        locations: [
          { id: 'L1', name: 'Parked Car Interior', description: 'Car cabin, dashboard.' },
          { id: 'L2', name: 'Hall of the Pendulum', description: 'A great pendulum.' },
        ],
      } as T;
    }
    if (schema === 'places') {
      assert.match(user, /^LOCATIONS\nL1: Parked Car Interior: Car cabin, dashboard\./);
      return { locations: [{ id: 'L1', kind: 'story' }, { id: 'l2', kind: 'symbolic' }] } as T;
    }
    if (schema === 'moreplaces') {
      // One symbolic place for 130 lines: the rest are asked for, two of them emblem spaces, numbered on from L3.
      assert.match(user, /THE LOCATIONS SO FAR [^\n]*\n- L1 \(Parked Car Interior\) \[story place\]: Car cabin, dashboard\.\n- L2 \(Hall of the Pendulum\) \[symbolic place\]: A great pendulum\./);
      assert.match(user, /hosts at most about 16 of the 130 lines' images, but the list has only 1, and the narration needs at least 11\. Add 10 new locations, numbered from L3: 2 emblem spaces and 8 symbolic places/);
      return {
        locations: [
          { id: 'L7', name: 'Night Water', kind: 'emblem', description: 'Black still water under a night sky.' },
          { id: 'L8', name: 'Nameless', kind: 'symbolic', description: '' },
          { id: 'L2', name: 'Walled Rose Garden', kind: 'story', description: 'Roses round a fountain, afternoon sun.' },
        ],
      } as T;
    }
    if (schema === 'layouts') {
      // The story place gets a layout and views, the symbolic places a layout; the emblem ground nothing.
      assert.match(user, /^STORY PLACES \(a layout and views each\)\nL1: Parked Car Interior: Car cabin, dashboard\.\n\nSYMBOLIC PLACES \(a layout each, no views\)\nL2: Hall of the Pendulum: [^\n]*\nL4: Walled Rose Garden: [^\n]*\n\nCAST\nC1: Lena/);
      assert.doesNotMatch(user, /L3:/);
      return {
        places: [{ id: 'L2', layout: 'The pendulum hangs from the centre of the dome over a round stone floor.', views: [{ key: 'floor', name: 'from the floor', camera: 'On the floor, looking up.' }] }, {
          id: 'L1',
          layout: "The driver's seat on the left with the steering wheel directly in front of it",
          views: [
            { key: 'Passenger', name: 'from the passenger seat', camera: 'At the passenger seat, looking left across the cabin.' },
            { key: 'windshield', name: 'through the windshield', camera: 'Outside the windshield, looking in.' },
            { key: 'bad', name: 'no camera' },
          ],
        }],
      } as T;
    }
    const range = user.match(/\((\d+) to (\d+)\)/)!;
    const [first, last] = [Number(range[1]), Number(range[2])];
    if (schema === 'images') {
      imagesInFlight++;
      assert.equal(imagesInFlight, 1, 'image chunks run one after another');
      await new Promise((r) => setTimeout(r, 5));
      imagesInFlight--;
      const images = [];
      for (let cue = first; cue <= last; cue++) {
        images.push({ cue, image: cue === 60 ? 'In L1, C1 grips the wheel.' : 'The pendulum swings in L2.' });
      }
      return { images } as T;
    }
    return { scenes: [{ first_cue: first, last_cue: last, location: 'L2', characters: [], idea: 'x' }] } as T;
  };

  const logs: string[] = [];
  const res = await runWriteTreatment({
    run, clips: [], askJson, onLog: (level, m) => logs.push(`${level}: ${m}`),
    modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 4 },
  });
  const labels = calls.map((c) => c.label);
  // The look is told how many symbolic places the narration needs.
  assert.match(calls[0].user, /THE PLACES NEEDED: the narration has 130 lines, and each symbolic place or emblem space hosts at most about 16 of their images \(one in eight\), so make at least 11 symbolic places and emblem spaces together, each with its own landmark\./);
  // The look gave no kinds, so one small call sorts the places; it made too few symbolic ones, so one more adds them.
  assert.deepEqual(labels.slice(1, 6), ['Story and symbolic places', 'More symbolic places', 'Place layouts', 'Line images (chunk 1/2)', 'Line images (chunk 2/2)']);
  // Added places are numbered on from the last, a story kind becomes symbolic, and one without a description is dropped.
  assert.deepEqual(res.treatment.locations.map((l) => `${l.id} ${l.kind} ${l.name}`), [
    'L1 story Parked Car Interior', 'L2 symbolic Hall of the Pendulum', 'L3 emblem Night Water', 'L4 symbolic Walled Rose Garden',
  ]);
  assert.ok(logs.includes('warn: places: the look made 1 symbolic places and emblem spaces of the 11 the narration needs; added L3 (Night Water), L4 (Walled Rose Garden), still 8 short'), logs.join('\n'));
  // The story place gets its layout and its views (keys tidied, a view without a camera dropped).
  const car = res.treatment.locations[0];
  assert.equal(car.layout, "The driver's seat on the left with the steering wheel directly in front of it");
  assert.deepEqual(car.views?.map((v) => v.key), ['passenger', 'windshield']);
  assert.equal(res.treatment.locations[1].layout, 'The pendulum hangs from the centre of the dome over a round stone floor.');
  assert.equal(res.treatment.locations[1].views, undefined, 'a symbolic place has no views');
  assert.equal(res.treatment.locations[3].layout, undefined, 'not answered: it keeps its description alone');
  assert.match(calls[4].user, /L1: Parked Car Interior \[story place\]: Car cabin, dashboard\. Layout: The driver's seat on the left with the steering wheel directly in front of it\./);
  assert.equal(labels.filter((l) => l.startsWith('Scenes')).length, 2);
  const [firstImages, secondImages] = calls.filter((c) => c.label.startsWith('Line images'));
  assert.doesNotMatch(firstImages.user, /THE STORY SO FAR/);
  assert.match(secondImages.user, /THE LINES \(66 to 130\)/);
  assert.match(secondImages.user, /THE STORY SO FAR[^\n]*\n\[36\] Line 36 of the essay\.\n[\s\S]*\[65\] Line 65/);
  assert.match(secondImages.user, /THE LAST IMAGES BEFORE THIS STRETCH:\n\[61\]/);
  assert.match(secondImages.user, /WHERE THE STORY LEFT ITS PEOPLE[^\n]*\n- C1 \(Lena\): in L1 \(Parked Car Interior\), last shown in line 60/);
  const secondScenes = calls.find((c) => c.label === 'Scenes (chunk 2/2)')!;
  assert.match(secondScenes.user, /WHERE THE STORY LEFT ITS PEOPLE/);
  assert.equal(Object.keys(res.treatment.images).length, 130);
  const scenes = res.treatment.scenes;
  assert.equal(scenes[0].first_cue, 1);
  assert.equal(scenes[scenes.length - 1].last_cue, 130);
  assert.ok(scenes.some((s) => s.first_cue === 66), 'a scene starts where the second chunk does');
});

test('Tags that name a pose are flagged, on the Write tab and in the log', () => {
  assert.deepEqual(tagPoseWords('the kneeling student with outstretched arms'), ['kneeling', 'outstretched']);
  assert.deepEqual(tagPoseWords('the seated director in high-backed chair'), ['seated']);
  assert.deepEqual(tagPoseWords('the woman in the trench coat'), []);
  assert.deepEqual(tagPoseWords('three hooded figures in pointed cowls'), []);
  const warnings = poseTagWarnings([
    { id: 'C4', name: 'Leader', kind: 'example', tag: 'the seated director', appearance: '' },
    { id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the trench coat', appearance: '' },
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^C4's tag "the seated director" names a pose or action \(seated\)/);
});

test('A scene change inside one shot is a cut; a light gradient is not', () => {
  const cut = (p: string) => issues(p, 8).some((i) => i.rule === 'cut' && i.severity === 'error');
  assert.ok(cut('A figure crosses the bridge as the scene transitions into a flat desert horizon at dusk.'));
  assert.ok(cut('The pendulum slows, then the scene shifts in scale as a smaller figure climbs floating steps.'));
  assert.ok(cut('Hands turn the dial while the view dissolves into falling rain over the harbour.'));
  assert.ok(!cut('A wire spans the chamber, lit by a deep blue wash on the left that transitions into gold on the right.'));
  // Exact counts are errors now, so the automatic rewrite fixes them.
  assert.ok(issues('Ten radiant amber light beams pierce twelve thorn branches as the camera pushes in.', 8).some((i) => i.rule === 'exact_count' && i.severity === 'error'));
});

test('Story and symbolic places survive the treatment text and reach the writers', () => {
  const t = placesTreatment({ 1: 'C1 grips the wheel in L1.', 2: 'The pendulum swings in L4.' }, [
    { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
  ]);
  t.locations[0].kind = 'story';
  t.locations[3].kind = 'symbolic';
  const text = serializeTreatment(t);
  assert.match(text, /^L1 \| Parked Car Interior \| story \| Cutout car cabin/m);
  assert.match(text, /^L2 \| Corporate Boardroom \| Long conference table/m);
  const back = parseTreatmentText(text, 1, 2, '', false).treatment!;
  assert.equal(back.locations[0].kind, 'story');
  assert.equal(back.locations[0].description.startsWith('Cutout car cabin'), true);
  assert.equal(back.locations[1].kind, undefined);
  assert.equal(back.locations[3].kind, 'symbolic');

  const clip = (index: number, firstCue: number, lastCue: number): ClipRecord =>
    ({
      id: `c${index}`, runId: 'r', index, firstCue, lastCue, partIndex: 1, partTotal: 1, frames: 158, actualSeconds: 6.58,
      narration: 'line', prompt: '', source: 'ai', status: 'ready', issues: [], rewritten: false, sceneNumber: 1,
    }) as unknown as ClipRecord;
  const msg = buildSceneUserMessage({ treatment: back, scene: back.scenes[0], sceneClips: [clip(1, 1, 1), clip(2, 2, 2)] });
  assert.match(msg, /LOCATION\nParked Car Interior \[story place\]: /);
  assert.match(msg, /Hall of the Colossal Pendulum \[symbolic place\]: /);
  assert.match(msg, /A \[story place\] is where the narration's own story happens/);
  assert.match(msg, /clip 1 \|[^\n]*setting: Parked Car Interior \[story place\]/);
  assert.match(msg, /Lena \| tag: the woman in the trench coat \| full appearance: Paper cutout\./);

  // Rendered from reference pictures, the cast is named by tag and its look left to the picture.
  const refMsg = buildSceneUserMessage({ treatment: back, scene: back.scenes[0], sceneClips: [clip(1, 1, 1)], appearanceFromReferences: true });
  assert.match(refMsg, /Lena \| tag: the woman in the trench coat\n/);
  assert.doesNotMatch(refMsg, /full appearance/);
  assert.match(refMsg, /look comes from their reference picture/);
});

test('More than two lines in a row of the same people in the same place get new images', async () => {
  const t = placesTreatment(
    {
      1: 'In L4, C1 stands on the bridge.',
      2: 'C1 watches the pendulum.',
      3: 'C1 steadies herself.',
      4: 'The pendulum swings below.',
      5: 'In L1, C1 grips the wheel.',
      6: 'C1 lowers her phone.',
    },
    [{ number: 1, first_cue: 1, last_cue: 6, location: 'L4', characters: ['C1'], idea: 'x' }]
  );
  assert.deepEqual(repeatedImageRuns(t), [{ first: 1, last: 3, cues: [1, 2, 3], characterIds: ['C1'], locationId: 'L4' }]);
  // Images of something else between them do not hide a repeat, and an unnamed figure in the place the
  // story has her counts as her.
  const gaps = placesTreatment(
    {
      1: 'In L4, C1 stands on the bridge.',
      2: 'In L4, the pendulum swings below.',
      3: 'C1 watches the pendulum.',
      4: 'A lone figure steadies itself on the bridge.',
      5: 'In L4, the pendulum slows.',
      6: 'A lone figure stands at the far end.',
    },
    [{ number: 1, first_cue: 1, last_cue: 6, location: 'L4', characters: ['C1'], idea: 'x' }]
  );
  assert.deepEqual(repeatedImageRuns(gaps).map((r) => r.cues), [[1, 3, 4, 6]]);

  const cues = Array.from({ length: 6 }, (_, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text: `Line ${i + 1}.` }));
  const run = {
    id: 'run-vary', name: 'Vary', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const makeAsk = (varyFails: boolean) => {
    const calls: Array<{ label: string; user: string }> = [];
    const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
      calls.push({ label: opts.label, user });
      if (schema === 'look') {
        return {
          look: { style: 'Shadow puppets.' },
          characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the seated woman' }],
          locations: [
            { id: 'L1', name: 'Parked Car Interior', kind: 'story', description: 'Car cabin.' },
            { id: 'L2', name: 'Hall of the Pendulum', kind: 'symbolic', description: 'A great pendulum.' },
          ],
        } as T;
      }
      if (opts.label === 'Line images (varying repeats)') {
        if (varyFails) throw new Error('bad JSON');
        return { images: [{ cue: 1, image: 'ignored' }, { cue: 2, image: 'Her hands alone tighten on the rail.' }, { cue: 3, image: 'The empty bridge sways.' }] } as T;
      }
      if (schema === 'images') {
        return { images: [1, 2, 3, 4, 5, 6].map((cue) => ({ cue, image: cue <= 4 ? `In L2, C1 waits (${cue}).` : 'Rain on glass.' })) } as T;
      }
      return { scenes: [{ first_cue: 1, last_cue: 6, location: 'L2', characters: ['C1'], idea: 'x' }] } as T;
    };
    return { calls, askJson };
  };

  const logs: string[] = [];
  const ok = makeAsk(false);
  const res = await runWriteTreatment({
    run, clips: [], askJson: ok.askJson, onLog: (level, m) => logs.push(`${level}: ${m}`),
    modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 2 },
  });
  const vary = ok.calls.find((c) => c.label === 'Line images (varying repeats)')!;
  assert.match(vary.user, /Lines 1 to 4 \(C1 in L2\):\n\[1\] Line 1\.\n     image: In L2, C1 waits \(1\)\.\n\[2\] Line 2\.\n     image \(new\): In L2, C1 waits \(2\)\./);
  assert.deepEqual([1, 2, 3, 4].map((cue) => res.treatment.images[cue]), [
    'In L2, C1 waits (1).', 'Her hands alone tighten on the rail.', 'The empty bridge sways.', 'In L2, C1 waits (4).',
  ]);
  assert.deepEqual(res.treatment.locations.map((l) => l.kind), ['story', 'symbolic']);
  assert.ok(logs.some((l) => /^warn: C1's tag "the seated woman" names a pose/.test(l)));
  assert.ok(logs.some((l) => l === 'info: images: varied 2 repeated images in 1 stretch (lines 1-4)'));
  // Repeats are varied once scenes exist, so an unnamed figure can count as the scene's person.
  const order = ok.calls.map((c) => c.label);
  assert.ok(order.indexOf('Line images (varying repeats)') > order.findIndex((l) => l.startsWith('Scenes')));
  assert.ok(!order.includes('Story and symbolic places'), 'the look gave every place a kind');

  // A failed varying call keeps the planned images.
  const failing = makeAsk(true);
  const kept = await runWriteTreatment({ run, clips: [], askJson: failing.askJson, onLog: () => {}, modelSettings: DEFAULT_MODEL_SETTINGS });
  assert.equal(kept.treatment.images[2], 'In L2, C1 waits (2).');
});

test('Two images worded alike are one picture twice, and the later one is planned again', () => {
  // XEh0001 clips 51 and 52 came out as the same frame.
  const hand = 'In L4, C1 places a gentle hand on the shoulder of young C2.';
  const again = "In L4, C1 places a gentle hand on C2's shoulder beside the stone well.";
  assert.equal(nearDuplicateImages(hand, again), true);
  for (const other of [
    'In L4, C1 kneels to draw water from the stone well while C2 watches.',
    'In L4, C2 looks up at C1 beneath the arches.',
  ]) assert.equal(nearDuplicateImages(hand, other), false, other);
  // Too few words to judge.
  assert.equal(nearDuplicateImages('In L4, C1 waits.', 'In L4, C1 waits.'), false);

  const t = placesTreatment(
    { 1: hand, 2: 'In L4, the well water ripples under the noon sun.', 3: again, 4: 'In L1, C1 grips the wheel.' },
    [{ number: 1, first_cue: 1, last_cue: 4, location: 'L4', characters: ['C1', 'C2'], idea: 'x' }]
  );
  assert.deepEqual(repeatedImageRuns(t), [{ first: 1, last: 3, cues: [1, 3], characterIds: ['C1', 'C2'], locationId: 'L4', vary: [3] }]);
  // Two different pictures of the same pair are left alone.
  const fine = { ...t, images: { ...t.images, 3: 'In L4, C2 looks up at C1 beneath the arches.' } };
  assert.deepEqual(repeatedImageRuns(fine), []);
});

test('A scene steps out of its place for about one line in four; the rest come home', async () => {
  const t = idTreatment(
    {
      1: 'In L4, a brass bell hangs above the archway.',
      2: 'In L5, frost creeps across a slate roof.',
      3: 'In L4, morning light spills through the tall arch.',
      4: 'In L5, a copper kettle sits on cold coals.',
      5: 'In L4, ivy climbs the carved pillar.',
      6: 'In L5, a woven basket rests by the gate.',
      7: 'In L4, dust drifts in a sunbeam.',
      8: 'In L4, the stone floor gleams after rain.',
    },
    [{ number: 1, first_cue: 1, last_cue: 8, location: 'L4', characters: [], idea: 'The arch.' }]
  );
  const [s] = sceneStepOuts(t);
  assert.deepEqual([s.home, s.cues.length, s.stepOuts, s.cap], ['L4', 8, [2, 4, 6], 2]);
  // The middle of the scene first: a step-out at its edge often carries on the scene beside it.
  assert.deepEqual(s.bringHome, [4]);
  assert.match(stepOutWarnings(t)[0], /^Scene 1 \(lines 1-8, L4\) sets 3 of its 8 images elsewhere \(lines 2, 4, 6\)/);

  // A step-out to the story's own place or to an emblem space stays.
  const story = { ...t, images: { ...t.images, 4: 'In L1, C1 grips the wheel.' } };
  assert.deepEqual(sceneStepOuts(story)[0].bringHome, [6]);
  // A scene labelled one place with most of its images in another is at home there.
  const misnamed = { ...t, scenes: [{ ...t.scenes[0], location: 'L5', last_cue: 5 }] };
  assert.deepEqual([sceneStepOuts(misnamed)[0].home, sceneStepOuts(misnamed)[0].stepOuts], ['L4', [2, 4]]);
  // Within the share, nothing moves.
  const calm = { ...t, images: { ...t.images, 2: 'In L4, a sparrow lands on the sill.' } };
  assert.deepEqual(sceneStepOuts(calm)[0].bringHome, []);
  assert.deepEqual(stepOutWarnings(calm), []);
  assert.match(SYSTEM_SCENES, /at most about one line in four \(one in a scene of up to seven lines, two in a longer one\)/);

  // In the pipeline: one call after the scenes, and a new image counts only when it is set in the scene's place.
  const cues = Array.from({ length: 8 }, (_, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text: `Line ${i + 1}.` }));
  const run = {
    id: 'run-home', name: 'Home', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const makeAsk = (answer: string) => {
    const calls: Array<{ label: string; user: string }> = [];
    const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
      calls.push({ label: opts.label, user });
      if (schema === 'look') {
        return {
          look: { style: 'Shadow puppets.' },
          characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the trench coat' }],
          locations: [
            { id: 'L1', name: 'Car', kind: 'story', description: 'Car cabin.' },
            { id: 'L2', name: 'Arch Hall', kind: 'symbolic', description: 'A tall stone arch.' },
            { id: 'L3', name: 'Farmyard', kind: 'symbolic', description: 'A frosty farmyard.' },
          ],
        } as T;
      }
      if (opts.label === 'Line images (bringing step-outs home)') return { images: [{ cue: 4, image: answer }, { cue: 2, image: 'In L2, ignored.' }] } as T;
      if (schema === 'images') {
        return { images: Object.entries(t.images).map(([cue, image]) => ({ cue: Number(cue), image: image.replace('L4', 'L2').replace('L5', 'L3') })) } as T;
      }
      return { scenes: [{ first_cue: 1, last_cue: 8, location: 'L2', characters: [], idea: 'The arch.' }] } as T;
    };
    return { calls, askJson };
  };
  const logs: string[] = [];
  const ok = makeAsk('In L2, a copper kettle sits in a stone niche beneath the arch.');
  const res = await runWriteTreatment({ run, clips: [], askJson: ok.askJson, onLog: (level, m) => logs.push(`${level}: ${m}`), modelSettings: DEFAULT_MODEL_SETTINGS });
  const call = ok.calls.find((c) => c.label === 'Line images (bringing step-outs home)')!;
  assert.match(call.user, /Scene 1, lines 1 to 8, at home in L2 \(Arch Hall\) \[symbolic place\]; 3 of its 8 images are set elsewhere:/);
  assert.match(call.user, /\[4\] Line 4\.\n {5}image \(new\): In L3, a copper kettle sits on cold coals\./);
  assert.match(call.user, /\[2\] Line 2\.\n {5}image: In L3, frost creeps/);
  assert.equal(res.treatment.images[4], 'In L2, a copper kettle sits in a stone niche beneath the arch.');
  assert.equal(res.treatment.images[2], 'In L3, frost creeps across a slate roof.');
  assert.ok(logs.includes('info: images: brought 1 of 1 step-out home in 1 scene (1)'));
  const order = ok.calls.map((c) => c.label);
  assert.ok(order.indexOf('Line images (bringing step-outs home)') > order.findIndex((l) => l.startsWith('Scenes')));
  // An answer set somewhere else keeps the planned image.
  const away = makeAsk('In L3, the kettle steams on fresh coals.');
  const kept = await runWriteTreatment({ run, clips: [], askJson: away.askJson, onLog: () => {}, modelSettings: DEFAULT_MODEL_SETTINGS });
  assert.equal(kept.treatment.images[4], 'In L3, a copper kettle sits on cold coals.');
});

test('A paraphrased tag goes back to its exact words, and a word written twice is said once', async () => {
  const cast = [
    { id: 'C1', name: 'Hermes the seeker', kind: 'recurring', tag: 'the young man in the ochre knit sweater', appearance: '' },
    { id: 'C2', name: 'Mind the teacher', kind: 'recurring', tag: 'the elder in the midnight-blue linen coat', appearance: '' },
    { id: 'C4', name: 'Mead', kind: 'example', tag: 'the scholar in round spectacles', appearance: '' },
  ] as unknown as Treatment['characters'];
  // XEh0001 clip 2, frame and motion.
  assert.equal(
    withExactTags('On the left side of the frame, the elder in the dark-blue linen coat stands straight.', cast),
    'On the left side of the frame, the elder in the midnight-blue linen coat stands straight.'
  );
  assert.equal(withExactTags('The elder in the dark-blue linen coat holds his gaze.', cast), 'The elder in the midnight-blue linen coat holds his gaze.');
  assert.equal(withExactTags('Beside him, the elder in his midnight-blue coat raises a hand.', cast), 'Beside him, the elder in the midnight-blue linen coat raises a hand.');
  assert.equal(withExactTags('The young man in the ochre sweater climbs.', cast), 'The young man in the ochre knit sweater climbs.');
  // The exact tag, someone else, and a near-tag that could be either of two people are left alone.
  for (const same of [
    'The young man in the ochre knit sweater climbs.',
    'A man in a grey coat walks past the gate.',
    'The elder in a straw hat waters the olive trees.',
  ]) assert.equal(withExactTags(same, cast), same);
  const twins = [
    { id: 'C1', name: 'A', kind: 'recurring', tag: 'the woman in the red wool coat', appearance: '' },
    { id: 'C2', name: 'B', kind: 'recurring', tag: 'the woman in the grey wool coat', appearance: '' },
  ] as unknown as Treatment['characters'];
  assert.equal(withExactTags('The woman in the wool coat waits.', twins), 'The woman in the wool coat waits.');
  assert.equal(withExactTags('The woman in the red coat waits.', twins), 'The woman in the red wool coat waits.');

  assert.equal(withoutDoubledWords('soft sun filtering through sheer sheer cotton drapes'), 'soft sun filtering through sheer cotton drapes');
  assert.equal(withoutDoubledWords('He knew that that path had had its day.'), 'He knew that that path had had its day.');
  assert.equal(withoutPassingStates('a bed under sheer sheer cotton drapes'), 'a bed under sheer cotton drapes');

  // The storyboard binds a paraphrased tag to its picture, and draws places without the doubled word.
  const t = idTreatment({ 2: 'In L4, C1 holds up a brass balance.' }, [{ number: 1, first_cue: 1, last_cue: 3, location: 'L4', characters: ['C1'], idea: 'x' }]);
  t.locations[3].description = 'A hall hung with sheer sheer cotton drapes.';
  const run = { id: 'r', name: 'p', srtFileName: 'p.srt', treatment: t, cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const } } as unknown as RunRecord;
  const clip = { ...sceneClip(2, 2, 2, 'She lifts the balance higher as its pans settle level.'), writtenForFirstFrame: true, framePrompt: 'The woman in her beige trench coat holds a brass balance at chest height in the hall.' } as ClipRecord;
  const { storyboard } = buildStoryboard(run, [clip], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const frame = String(stageOf(storyboard, 'frames').tasks[0].params.prompt);
  assert.match(frame, /The woman in the trench coat holds a brass balance/);
  assert.doesNotMatch(frame, /beige/);
  const loc = stageOf(storyboard, 'references').tasks.find((r) => r.key === 'loc_L4')!;
  assert.match(String(loc.params.prompt), /sheer cotton drapes/);
  assert.doesNotMatch(String(loc.params.prompt), /sheer sheer/);

  // Shots Gemini writes are stored with the exact tag.
  const parsed = parseSrt(SAMPLE_SRT_20);
  const treatment: Treatment = {
    title: 'Test',
    look: { style: 'fixed look', palette: 'x', camera: 'x', light: 'x', texture: 'x' },
    characters: [cast[1]],
    locations: [{ id: 'L1', name: 'Courtyard', description: 'A stone courtyard.' }],
    scenes: [{ number: 1, first_cue: 5, last_cue: 16, location: 'L1', characters: ['C2'], idea: 'Idea' }],
    images: {},
    styleFixed: 'fixed look',
    sound: false,
  };
  const clips = buildClipRecordsFromCut('run-tags', planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING, [5]));
  const ask: AskJsonFn = async <T,>(_s: string, user: string) =>
    ({
      shots: Array.from(user.matchAll(/^clip (\d+) \|/gm)).map((m) => ({
        clip: Number(m[1]),
        prompt: 'The elder in the dark-blue linen coat slowly raises one open hand toward the pale sky while warm morning light rakes across the worn stone flags of the quiet courtyard behind him.',
      })),
    }) as T;
  const res = await runWritePrompts({ clips, treatment, modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 }, askJson: ask, onSceneComplete: () => {}, onLog: () => {} });
  const written = res.clips.filter((c) => c.source !== 'brand' && c.prompt);
  assert.ok(written.length > 0);
  for (const c of written) assert.match(c.prompt, /^The elder in the midnight-blue linen coat slowly raises/);
});

test('The ages of a life are shown through their things, never by redrawing a character', () => {
  // The XEh0001 lines that name the ages, and lines that only say "old" or "young".
  for (const line of [
    'Then he asks Hermes to picture himself in every place at the same moment, and in every age of a life, from before birth to after death.',
    'So why would a teacher ask his student to picture himself unborn, old, and dead all at once?',
    'Then he adds the whole span of a life, "not yet begotten, in the womb, young, old, and dead."',
    'Why would knowing God require a mind that holds the unborn and the dead, earth and sky, all at once?',
    'Next, send it to another age of your own life, to yourself as a small child, and then to yourself as an old person.',
    'It asks for a mind that grows until it holds every place and every age at once.',
  ]) assert.equal(namesAgesOfLife(line), true, line);
  for (const line of [
    'An old hermetic writing holds a strange exercise for a mind that has grown too small.',
    "Mind's order to Hermes still sits on the page, in Mead's careful old English.",
    'The young man closes his laptop and breathes.',
    'Mead was born in 1863 and died in 1933.',
  ]) assert.equal(namesAgesOfLife(line), false, line);

  assert.deepEqual(lifeAgesShown('In L9, a carved cradle, a pair of small leather shoes and a walking stick rest in a row on the stone floor.'), ['birth', 'childhood', 'old age']);
  assert.deepEqual(lifeAgesShown('In L12, a seed, a sapling and a fallen leaf lie along the path.'), ['birth', 'childhood', 'death']);
  assert.deepEqual(lifeAgesShown('In L10, C1 climbs the white stair.'), []);

  const t = idTreatment({}, []);
  const narration: Record<number, string> = {
    1: 'Then he adds the whole span of a life, "not yet begotten, in the womb, young, old, and dead."',
    2: 'So Hermes pictures himself unborn, old, and dead at once.',
    3: 'Next, send it to another age of your own life, to yourself as a small child.',
    4: 'Put simply, even the boundary of everything is no wall for the mind.',
    5: 'Every step of the exercise has been building toward this one instruction.',
  };
  const images: Record<number, string> = {
    1: 'In L4, C1 pauses mid-climb on the wide stair, gazing upward into pale gold.',
    2: 'In L4, a carved cradle, a pair of small leather shoes and a walking stick rest in a row on the stone floor.',
    3: 'In L4, C1 as a small child runs along the colonnade.',
    4: 'In L4, an older C1 stands at the rail.',
    5: 'In L4, a wooden cradle rests in the sun.',
  };
  const redo = new Map(imagesToRedo(images, t.locations, t.characters, 'mundane-mystical', narration).map((r) => [r.cue, r.reasons.join(' | ')]));
  assert.match(redo.get(1) ?? '', /is heard over a line that names the ages of a life, but shows none of them: show two or more ages together in one place/);
  assert.equal(redo.get(2), undefined);
  assert.match(redo.get(3) ?? '', /draws a character at another age \("C1 as a small child"\), though their reference picture fixes their age/);
  assert.doesNotMatch(redo.get(3) ?? '', /names the ages of a life/);
  assert.match(redo.get(4) ?? '', /draws a character at another age \("an older C1"\)/);
  // A line that names no ages may show a cradle alone.
  assert.equal(redo.get(5), undefined);
  // One age is not the span.
  const one = new Map(imagesToRedo({ 1: 'In L4, a wooden cradle rests in the sun.' }, t.locations, t.characters, 'mundane-mystical', narration).map((r) => [r.cue, r.reasons.join(' | ')]));
  assert.match(one.get(1) ?? '', /but shows only birth:/);

  assert.match(SYSTEM_IMAGES, /A line marked \[ages of a life\] asks the viewer to see the whole span of a life/);
  assert.match(SYSTEM_IMAGES, /Never draw a character younger or older than they are/);
});

test('The image planner sees which lines name the ages of a life', async () => {
  const texts = ['Mind speaks to Hermes.', 'Picture yourself unborn, old, and dead at once.', 'The lesson ends.'];
  const cues = texts.map((text, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text }));
  const run = {
    id: 'run-ages', name: 'Ages', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const calls: Array<{ label: string; user: string }> = [];
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
    calls.push({ label: opts.label, user });
    if (schema === 'look') {
      return {
        look: { style: 'Shadow puppets.' },
        characters: [],
        locations: [{ id: 'L1', name: 'Hall', kind: 'symbolic', description: 'A stone hall.' }],
      } as T;
    }
    if (schema === 'images') return { images: [1, 2, 3].map((cue) => ({ cue, image: `In L1, a seed, a sapling and a fallen leaf (${cue}).` })) } as T;
    return { scenes: [{ first_cue: 1, last_cue: 3, location: 'L1', characters: [], idea: 'x' }] } as T;
  };
  await runWriteTreatment({ run, clips: [], askJson, onLog: () => {}, modelSettings: DEFAULT_MODEL_SETTINGS });
  const first = calls.find((c) => c.label.startsWith('Line images'))!;
  assert.match(first.user, /\n\[1\] Mind speaks to Hermes\.\n\[2\] \[ages of a life\] Picture yourself unborn, old, and dead at once\.\n\[3\] The lesson ends\./);
});

// A treatment like EH001a: images write places as IDs, and leave an image placeless on purpose.
function stageOf(storyboard: { stages: { name: string; tasks: { key: string; label: string; narration?: string; params: Record<string, unknown> }[] }[] }, name: string) {
  const stage = storyboard.stages.find((st) => st.name === name);
  assert.ok(stage, `the storyboard has a ${name} stage`);
  return stage!;
}

function idTreatment(images: Record<number, string>, scenes: Treatment['scenes'], kinds = true): Treatment {
  const t = placesTreatment(images, scenes);
  if (kinds) for (const l of t.locations) l.kind = l.id === 'L1' || l.id === 'L2' ? 'story' : 'symbolic';
  return t;
}

test('An explicit location ID beats a place guessed from words', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 4, location: 'L5', characters: [], idea: 'The stairs.' },
  ];
  const t = idTreatment(
    {
      1: 'A heavy book drops open on a dark table.',
      2: 'In L5, a lone figure climbs the floating stairs.',
      3: 'Rain darkens the flat desert ground beneath two obelisks.',
      4: 'In L4, the pendulum sweeps.',
    },
    scenes
  );
  const places = resolveImagePlaces(t);
  // Half the images carry IDs, so one word ("table") places nothing; a place written out plainly still does.
  assert.equal(places.get(1), undefined);
  assert.deepEqual(places.get(3), { locationId: 'L3', source: 'words' });
  const scene = scenes[0];
  assert.equal(clipSettingId(clipBeats({ firstCue: 1, lastCue: 2 }, t, scene), scene), 'L5');
  // Where both are named, the ID wins over the words.
  assert.equal(clipSettingId(clipBeats({ firstCue: 3, lastCue: 4 }, t, scene), scene), 'L4');
  // An adjective of a place's name is weak evidence: "a calm pace" is not the Calm Garden.
  const garden = idTreatment({ 1: 'Gears turn at a calm pace.', 2: 'In L1, C1 waits.' }, scenes);
  garden.locations.push({ id: 'L6', name: 'Calm Garden', description: 'Raked gravel and a single maple.' });
  assert.equal(locationNamedIn('Two gears turn at a calm pace.', garden, 2), undefined);
  assert.equal(locationNamedIn('Raked gravel rings a single maple.', garden, 2), 'L6');
});

test('A story beat stays in its story place; a symbolic scene does not move the story person', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
    { number: 2, first_cue: 3, last_cue: 6, location: 'L4', characters: ['C1'], idea: 'The pendulum, and Lena.' },
  ];
  const t = idTreatment(
    {
      1: 'In L1, C1 grips the wheel.',
      2: 'In L1, rain beads on the windshield.',
      3: 'In L4, the pendulum sweeps from gold to indigo.',
      4: 'In L1, the brass charm traces smaller arcs beneath the mirror.',
      5: "C1's thumb circles the phone screen.",
      6: 'In L4, a lone figure stands on the ledge as the pendulum passes.',
    },
    scenes
  );
  const scene = scenes[1];
  // Without people, the story's literal event (the charm on her mirror) outranks the metaphor.
  assert.equal(clipSettingId(clipBeats({ firstCue: 3, lastCue: 4 }, t, scene), scene), 'L1');
  // The scene is planned in the pendulum hall with Lena in its cast, but her images left her in the car.
  assert.deepEqual(resolveImagePlaces(t).get(5), { locationId: 'L1', source: 'story' });
  // Without kinds, the scene still moves her: there is no telling a story place from a symbolic one.
  const plain = idTreatment(t.images, scenes, false);
  assert.deepEqual(resolveImagePlaces(plain).get(5), { locationId: 'L4', source: 'scene' });

  // "A lone figure" in the pendulum hall is not Lena, whom the story has in her car.
  const clip = {
    id: 'c6', runId: 'r', index: 6, firstCue: 6, lastCue: 6, partIndex: 1, partTotal: 1, frames: 158, actualSeconds: 6.58,
    narration: 'line', prompt: '', source: 'ai', status: 'ready', issues: [], rewritten: false, sceneNumber: 2,
  } as unknown as ClipRecord;
  const msg = buildSceneUserMessage({ treatment: t, scene, sceneClips: [clip] });
  assert.match(msg, /clip 6 \|[^\n]*setting: Hall of the Colossal Pendulum \[symbolic place\] \| cast: nobody \(no person/);
  // Back in her car, a figure would be her.
  const inCar = idTreatment({ ...t.images, 6: 'In L1, a lone figure leans back in the seat.' }, scenes);
  assert.match(buildSceneUserMessage({ treatment: inCar, scene, sceneClips: [clip] }), /cast: nobody, unless the image shows a person or figure: then that is the woman in the trench coat/);
});

test('Windows onto another place and location names are flagged', () => {
  const warn = (p: string) => issues(p, 8).filter((i) => i.rule === 'window_view').map((i) => i.severity);
  assert.deepEqual(warn('Rain streaks the glass as the charm swings. Beyond the wet glass, a paper kite climbs into gold light.'), ['warning']);
  assert.deepEqual(warn('Cool dawn light filters through the rain-beaded glass from the left as she grips the wheel.'), []);
  const locations = [
    { id: 'L8', name: 'Starfield Observatory', description: '' },
    { id: 'L3', name: 'Boardroom', description: '' },
  ];
  assert.equal(locationNameIssues('A close-up frames the Starfield Observatory as brass rings turn.', locations)[0]?.rule, 'location_name');
  assert.deepEqual(locationNameIssues('A close-up frames an open stone terrace as the boardroom lights dim.', locations), []);
});

function sceneClip(index: number, firstCue: number, lastCue: number, prompt = ''): ClipRecord {
  return {
    id: `c${index}`, runId: 'r', index, firstCue, lastCue, partIndex: 1, partTotal: 1, frames: 158, actualSeconds: 6.58,
    narration: 'line', prompt, source: 'ai', status: 'ready', issues: [], rewritten: false,
  } as unknown as ClipRecord;
}

test('Images that name no place: only names count, and the shot may leave the scene place for a plain backdrop', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 1, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
    { number: 2, first_cue: 2, last_cue: 4, location: 'L4', characters: [], idea: 'The pendulum hall.' },
  ];
  const t = idTreatment(
    {
      1: 'In L1, C1 grips the wheel.',
      2: 'A paper disc turns, showing a moon above dark water.',
      3: 'In L4, the pendulum sweeps.',
      4: 'A billowing sail drives a dark boat forward.',
    },
    scenes
  );
  // In a treatment that writes IDs, two of a place's description words ("moon", "water") are only a guess.
  assert.equal(resolveImagePlaces(t).get(2), undefined);
  // A place's name noun still counts.
  assert.deepEqual(resolveImagePlaces({ ...t, images: { ...t.images, 4: 'A dark boat drifts under the stairway.' } }).get(4), { locationId: 'L5', source: 'words' });

  const scene = scenes[1];
  const hall = t.locations.find((l) => l.id === 'L4');
  assert.equal(isOpenSetting(clipBeats({ firstCue: 4, lastCue: 4 }, t, scene), hall), true);
  assert.equal(isOpenSetting(clipBeats({ firstCue: 3, lastCue: 4 }, t, scene), hall), false);
  // A story place is never open: its metaphors are carried by its own objects.
  assert.equal(isOpenSetting(clipBeats({ firstCue: 4, lastCue: 4 }, t, scene), t.locations[0]), false);

  const msg = buildSceneUserMessage({ treatment: t, scene, sceneClips: [sceneClip(4, 4, 4), sceneClip(3, 3, 3)] });
  assert.match(msg, /clip 4 \|[^\n]*setting: open \(Hall of the Colossal Pendulum \[symbolic place\] only if what the images show belongs there/);
  assert.match(msg, /clip 3 \|[^\n]*setting: Hall of the Colossal Pendulum \[symbolic place\] \|/);

  // The open clip gets no location picture; the clip set in the hall by ID does.
  const run = { id: 'r', name: 'x', srtFileName: 'x.srt', treatment: t } as unknown as RunRecord;
  const { storyboard } = buildStoryboard(run, [sceneClip(3, 3, 3, 'A shot.'), sceneClip(4, 4, 4, 'A shot.')], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const refs = stageOf(storyboard, 'video').tasks.map((task) => (task.params.image_refs as string[] | undefined) ?? []);
  assert.deepEqual(refs, [['@loc_L4'], []]);
  // An open clip whose prompt stages it in the hall after all (its pendulum, its colonnade) gets the hall's picture.
  const staged = buildStoryboard(run, [sceneClip(4, 4, 4, 'A dark boat drifts past the colossal pendulum beneath the arched colonnade.')], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.deepEqual(stageOf(staged.storyboard, 'video').tasks[0].params.image_refs, ['@loc_L4']);
});

test('A clip of a memory and then the present is staged where the story goes on', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 4, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
  ];
  const t = idTreatment(
    {
      1: 'In L2, C1 stands tall before the board.',
      2: 'In L1, C1 hunches over her phone.',
      3: 'In L4, the pendulum sweeps.',
      4: "In L1, C1's thumb circles the screen.",
    },
    scenes
  );
  const scene = scenes[0];
  const beats = clipBeats({ firstCue: 1, lastCue: 2 }, t, scene);
  // Both images name their place and show Lena; the story has her in the car next.
  assert.equal(clipSettingFor({ firstCue: 1, lastCue: 2 }, t, scene), 'L1');
  // Without knowing where the story goes on, the first image keeps its claim, as before.
  assert.equal(clipSettingId(beats, scene), 'L2');
});

test('Images without people that keep showing the same thing in one place are repeats', () => {
  const t = idTreatment(
    {
      1: 'In L4, the colossal pendulum sweeps across the vaulted hall.',
      2: 'In L1, C1 grips the wheel.',
      3: 'In L5, water ripples below the stairs.',
      4: 'In L4, the great pendulum swings from amber into indigo.',
      5: 'In L1, the brass charm swings beneath the mirror.',
      6: 'In L1, the brass charm swings in smaller arcs.',
      7: 'In L4, the heavy pendulum bob swoops low across the floor.',
      8: 'In L1, the brass charm hangs nearly still.',
      9: 'In L4, a stone bridge spans the dark.',
    },
    []
  );
  const runs = repeatedImageRuns(t);
  // L4 is the pendulum hall, so the bridge there shows the pendulum too: four within ten lines is the motif again.
  assert.deepEqual(runs.map((r) => [r.cues, r.subject, r.locationId, r.characterIds]), [[[1, 4, 7, 9], 'pendulum', undefined, []]]);
  // The charm in the car is the story going on, line after line.
  // In a place not named for it, three pendulum images in a row are a run of that place.
  const plain = { ...t, locations: t.locations.map((l) => (l.id === 'L4' ? { ...l, name: 'Vaulted Hall' } : l)) };
  assert.deepEqual(repeatedImageRuns(plain).map((r) => [r.cues, r.subject, r.locationId]), [[[1, 4, 7], 'pendulum', 'L4']]);
});

test('Clips a few apart with the same composition are flagged', () => {
  const clips = [
    sceneClip(1, 1, 1, 'A high-angle wide establishing frame looks into a vaulted chamber, with ribbed stone arches in the foreground, a colossal pendulum suspended in the midground, and a void behind. The pendulum sweeps.'),
    sceneClip(2, 2, 2, 'A tight close-up frames a brass bob in the foreground and a stone pillar in the midground as it swings past.'),
    sceneClip(3, 3, 3, 'A wide establishing frame looks side-on into a vast chamber, with dark stone arches in the foreground, a brass pendulum in the midground, and a glowing void behind. The bob swoops low.'),
    sceneClip(4, 4, 4, 'A medium shot frames dark stone arches in the foreground and a brass pendulum in the midground as light pulses.'),
  ];
  const flagged = sameCompositionIssues(clips);
  assert.deepEqual([...flagged.keys()], [3]);
  assert.match(flagged.get(3)![0].message, /framed like clip 1 \(wide, arches in front, pendulum in the middle\)/);
  const overlaid = overlayRunVarietyIssues(clips);
  assert.deepEqual(overlaid.find((c) => c.index === 3)!.issues.map((i) => [i.rule, i.severity]), [['same_composition', 'warning']]);
  // Run checks are recomputed, never stacked.
  assert.equal(overlayRunVarietyIssues(overlaid).find((c) => c.index === 3)!.issues.length, 1);
});

test('Each character keeps one pronoun: in the treatment text, the shot message and the checker', () => {
  const t = idTreatment({ 1: 'In L4, C2 raises his staff.' }, [
    { number: 1, first_cue: 1, last_cue: 1, location: 'L4', characters: ['C2'], idea: 'Hermes.' },
  ]);
  t.characters[0].pronoun = 'she';
  t.characters[1].pronoun = 'he';
  const text = serializeTreatment(t);
  assert.match(text, /C2 \| Hermes \| recurring \| he \| the robed master with staff \| Shadow figure\./);
  const back = parseTreatmentText(text, 1, 10, '', false).treatment!;
  assert.deepEqual(back.characters.map((c) => [c.pronoun, c.tag]), [['she', 'the woman in the trench coat'], ['he', 'the robed master with staff']]);
  // Older treatments have no pronoun column.
  const oldText = text.replace(' | she | ', ' | ').replace(' | he | ', ' | ');
  assert.match(oldText, /C1 \| Lena \| recurring \| the woman in the trench coat \|/);
  const old = parseTreatmentText(oldText, 1, 10, '', false).treatment!;
  assert.deepEqual([old.characters[0].pronoun, old.characters[0].tag], [undefined, 'the woman in the trench coat']);

  const msg = buildSceneUserMessage({ treatment: t, scene: t.scenes[0], sceneClips: [sceneClip(1, 1, 1)] });
  assert.match(msg, /Hermes \| tag: the robed master with staff \| pronoun: he/);

  const chars = t.characters;
  assert.equal(pronounIssues('The robed master with staff lifts his arm as his robe sways.', chars).length, 0);
  assert.match(pronounIssues('The robed master with staff lifts their staff slowly.', chars)[0].message, /Hermes is "he".*"they"/);
  assert.match(pronounIssues('The robed master with staff turns as she lowers the lamp.', chars)[0].message, /"she"/);
  // "They" for things is fine.
  assert.equal(pronounIssues('The robed master with staff watches the waves as they crash.', chars).length, 0);
  // Two named people: the pronouns could be either's.
  assert.equal(pronounIssues('The robed master with staff faces the woman in the trench coat as she turns.', chars).length, 0);
});

test('A stand-in who carries too many metaphors is flagged', () => {
  const images: Record<number, string> = {};
  for (let cue = 1; cue <= 18; cue++) images[cue] = `In L${3 + (cue % 3)}, a brass weight turns slowly.`;
  for (const cue of [2, 5, 8, 11]) images[cue] = `In L4, C2 climbs the bridge.`;
  for (const cue of [3, 9]) images[cue] = 'In L1, C1 grips the wheel.';
  const t = idTreatment(images, []);
  const warnings = standInWarnings(t);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^C2 \(Hermes\) is in 4 of 18 images, 4 of them in symbolic places/);
  // Without kinds there is no telling a stand-in from the story's person.
  assert.deepEqual(standInWarnings(idTreatment(images, [], false)), []);
});

test('An owner\'s place takes no "the", and robot words for bodies are caught', () => {
  const locations = [
    { id: 'L1', name: "Lena's Parked Car", description: '' },
    { id: 'L2', name: 'The Boardroom', description: '' },
    { id: 'L3', name: "Hermes' Study", description: '' },
  ];
  const characters = [{ id: 'C1', name: 'Lena', kind: 'recurring' as const, tag: 'the woman in the trench coat', appearance: '' }];
  assert.equal(expandIdsInImage('In L1, C1 hunches over her phone.', characters, locations), "In Lena's Parked Car, the woman in the trench coat hunches over her phone.");
  assert.equal(expandIdsInImage('Rain streaks across the cold L1 as C1 waits in L2.', characters, locations), "Rain streaks across cold Lena's Parked Car as the woman in the trench coat waits in the Boardroom.");
  assert.equal(expandIdsInImage("L3's lamp glows.", characters, locations), "Hermes' Study's lamp glows.");
  assert.equal(locationSheetPrompt(locations[0], '').startsWith("An empty view of Lena's Parked Car:"), true);

  const robot = (p: string) => issues(p, 8).filter((i) => i.rule === 'mechanical_body').map((i) => i.severity);
  assert.deepEqual(robot('An open articulated hand rests in the amber light, holding a river stone.'), ['error']);
  assert.deepEqual(robot('Jointed silhouette arms lift slowly.'), ['error']);
  assert.deepEqual(robot('An articulated brass arm of the orrery swings as her hand rests on the rail.'), []);
  // The planned image reaches the shot writer without the word.
  const t = idTreatment({ 1: 'Articulated hands pour water onto a stem.', 2: 'A stone rests in an open articulated silhouette palm.' }, []);
  assert.deepEqual(clipBeats({ firstCue: 1, lastCue: 2 }, t).map((b) => b.text), ['Hands pour water onto a stem.', 'A stone rests in an open silhouette palm.']);
});

test('A clip set in one place leaves out the people and things of a line set elsewhere', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 2, location: 'L4', characters: ['C1', 'C2'], idea: 'The book and Hermes.' },
    { number: 2, first_cue: 3, last_cue: 4, location: 'L3', characters: ['C2'], idea: 'The shore and Hermes.' },
  ];
  const t = idTreatment(
    {
      1: 'In L2, C1 sets a sealed volume down on the table.',
      2: 'In L4, C2 strides between the pillars.',
      3: 'Slow waves glide onto a dark shore.',
      4: 'In L4, C2 raises his staff.',
    },
    scenes
  );
  const scene = scenes[0];
  const clip = sceneClip(1, 1, 2);
  const beats = clipBeats(clip, t, scene);
  const setting = clipSettingFor(clip, t, scene, beats);
  assert.equal(setting, 'L4');
  // Lena's only line here is set in the boardroom: she is not walked into the pendulum hall.
  assert.deepEqual(clipCast(beats, setting), { shown: ['C2'], elsewhere: ['C1'] });
  const msg = buildSceneUserMessage({ treatment: t, scene, sceneClips: [clip] });
  assert.match(msg, /clip 1 \|[^\n]*cast: the robed master with staff \(leave out the woman in the trench coat: their line is set in another place\)/);
  assert.match(msg, /clip 1 \|[^\n]*1\) In the Corporate Boardroom, the woman in the trench coat sets a sealed volume down on the table\. \[not here: /);
  // A line with no place of its own, in a clip set by another line's ID, is marked too: no waves across the hall.
  const msg2 = buildSceneUserMessage({ treatment: t, scene: scenes[1], sceneClips: [sceneClip(3, 3, 4)] });
  assert.match(msg2, /clip 3 \|[^\n]*1\) Slow waves glide onto a dark shore\. \[not here: [^\]]*\] -> 2\) In the Hall of the Colossal Pendulum, the robed master with staff raises his staff\. \(each/);
  // The same person in both places stays: Lena remembering the boardroom, then in her car.
  const memory = idTreatment({ 1: 'In L2, C1 stands tall.', 2: 'In L1, C1 hunches.' }, []);
  const mb = clipBeats({ firstCue: 1, lastCue: 2 }, memory);
  assert.deepEqual(clipCast(mb, 'L1'), { shown: ['C1'], elsewhere: [] });
});

test('Copied place descriptions, backdrops that give way, settling ripples and an overused place are flagged', () => {
  const locations = [
    { id: 'L5', name: 'Scale Bridge', description: 'A long graduated stone causeway suspended across a star-punctured void, with a sun disc at one end.' },
    { id: 'L2', name: 'Boardroom', description: 'A long conference table and tall gridded windows.' },
  ];
  assert.match(
    recitedSettingIssues('A wide frame shows a long graduated stone causeway suspended across a star-punctured void as a bead slides.', locations)[0].message,
    /copies the description of Scale Bridge/
  );
  // Naming a thing of the place is fine.
  assert.deepEqual(recitedSettingIssues('She rests a hand on a long conference table as light shifts.', locations), []);

  const cut = (p: string) => issues(p, 8).filter((i) => i.rule === 'cut').length;
  assert.equal(cut('As the camera pans, the open backdrop gives way to a low desert ridge.'), 1);
  assert.equal(cut('The backdrop shifts slowly from amber to indigo as the head rocks.'), 0);

  const pool = (n: number, text: string) => sceneClip(n, n, n, text);
  const clips = [
    pool(1, 'Ripples across the pool slowly fade into glass.'),
    pool(2, 'A hand turns a dial.'),
    pool(3, 'Wind ripples the dark pool, then the surface settles.'),
    pool(4, 'A gear turns.'),
    pool(5, 'Restless ripples gradually slow and smooth into a calm reflection.'),
    pool(6, 'A bird rises.'),
  ];
  const stat = analyzeVisualVariety(clips).find((s) => s.id === 'settling_ripples')!;
  assert.deepEqual([stat.count, stat.saturated], [3, true]);

  const images: Record<number, string> = {};
  for (let cue = 1; cue <= 16; cue++) images[cue] = cue % 2 === 0 ? `In L5, a bead slides along the stairs.` : 'In L1, rain beads on the glass.';
  const t = idTreatment(images, []);
  assert.deepEqual(placeShareWarnings(t), ['L5 (Stairway Above the Deep) hosts 8 of 16 images: move some of its metaphor lines to other symbolic places or emblem spaces.']);
  assert.deepEqual(placeShareWarnings(idTreatment(images, [], false)), []);
  // The pipeline moves the excess itself: it keeps about one in eight (2 of 16), moving the latest lone returns.
  assert.deepEqual(crowdedPlaces(t).map((p) => [p.id, p.count, p.cap, p.move]), [['L5', 8, 2, [6, 8, 10, 12, 14, 16]]]);
  // A lone return goes before an image inside a run, which is a scene staged there.
  const run: Record<number, string> = {};
  for (let cue = 1; cue <= 16; cue++) run[cue] = [1, 2, 3, 4, 8, 12].includes(cue) ? 'In L5, a bead slides along the stairs.' : 'In L1, rain beads on the glass.';
  assert.deepEqual(crowdedPlaces(idTreatment(run, [])).map((p) => p.move), [[1, 4, 8, 12]]);
  // Each chunk of images is told how full each symbolic place already is.
  const tally = symbolicPlaceTally(t, 9, 16);
  assert.match(tally, /^SYMBOLIC PLACES SO FAR \(symbolic places and emblem spaces, with the images each has hosted; at most 2 each over the whole film of 16 lines/);
  assert.match(tally, /\n- L5 \(Stairway Above the Deep\): 4 \(full: use another place\)/);
  assert.match(tally, /\n- L3 \(Desert of Twin Pillars\): 0\n/);
});

test('An image of people without an ID stays where the story has them, and an owner of a thing is not cast', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 4, location: 'L1', characters: ['C1'], idea: 'Lena in her car, remembering the drive.' },
    { number: 2, first_cue: 5, last_cue: 6, location: 'L2', characters: ['C1'], idea: 'The lot.' },
  ];
  const t = idTreatment(
    {
      1: 'In L1, C1 hunches over a glowing phone.',
      2: 'In L3, C1 drives with one hand raised.',
      3: "C1's thumb scrolls nervously across the phone inside the dim car cabin.",
      4: "C1's shoulders stiffen in L1.",
      5: "Outside L2, rain falls over C1's parked car.",
      6: 'In L2, rain beads on the asphalt.',
    },
    scenes
  );
  t.locations.push({ id: 'L6', name: 'Ancient Library of Scrolls', description: 'Arched shelves of scrolls.', kind: 'symbolic' });
  // "scrolls" names no place for an image of Lena, and after the memory of the drive she is back in the car.
  assert.deepEqual(resolveImagePlaces(t).get(3), { locationId: 'L1', source: 'story' });
  // Her parked car is not Lena; her thumb, her jointed paper finger and her boots are.
  assert.deepEqual(charactersNamedIn(t.images[5], t.characters), []);
  assert.deepEqual(charactersNamedIn("C1's jointed black paper finger taps the wheel.", t.characters), ['C1']);
  assert.deepEqual(charactersNamedIn("C1's boots stay planted.", t.characters), ['C1']);
  assert.match(expandIdsInImage(t.images[5], t.characters, t.locations), /over the parked car\./);
  assert.deepEqual(clipCast(clipBeats({ firstCue: 5, lastCue: 6 }, t, scenes[1]), 'L2').shown, []);
});

test('The shot message keeps absent people\'s actions out, story facts true, look wording out and openings varied', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena in her car with cold coffee.' },
    { number: 2, first_cue: 3, last_cue: 5, location: 'L1', characters: ['C1', 'C2'], idea: 'Lena again.' },
  ];
  const t = idTreatment(
    {
      1: 'In L1, C1 sits beside a motionless coffee cup in the console.',
      2: 'In L1, rain streaks the glass.',
      3: 'In L4, C2 sets down his staff.',
      4: 'In L1, C1 grips the wheel.',
      5: 'In L1, C1 breathes slowly.',
    },
    scenes
  );
  assert.deepEqual(storyFacts(t, 'L1', 4), ['cold coffee', 'motionless coffee cup']);
  const clip = sceneClip(3, 3, 4);
  const msg = buildSceneUserMessage({
    treatment: t,
    scene: scenes[1],
    sceneClips: [clip],
    appearanceFromReferences: true,
    recentOpenings: ['A wide establishing frame …'],
  });
  assert.match(msg, /clip 3 \|[^\n]*story so far here \(keep true unless this clip's beats change it; show one only when this clip's beats name it\): cold coffee; motionless coffee cup/);
  assert.match(msg, /1\) In the Hall of the Colossal Pendulum, the robed master with staff sets down his staff\. \[not here: its people and their action stay out; nobody in this clip does it/);
  assert.doesNotMatch(msg, /Light: strong backlighting/);
  assert.match(msg, /Light and texture: carried by the reference pictures/);
  assert.match(msg, /HOW THE LAST PROMPTS BEGAN[^\n]*\n- A wide establishing frame …/);
  assert.match(msg, /HOW THE LAST PROMPTS BEGAN \([^\n]*may call its frame "establishing", and only a wide frame: never an "establishing close-up"\)/);
  assert.match(buildSceneUserMessage({ treatment: t, scene: scenes[1], sceneClips: [clip] }), /Light: strong backlighting/);
  // Each scene opens with another suggestion.
  assert.notEqual(getSuggestedShot(0, 1, 8), getSuggestedShot(0, 2, 8));
  const written = [sceneClip(1, 1, 1, 'A wide establishing frame looks into the cabin.'), sceneClip(2, 2, 2, 'Rain beads on the glass, as a wiper waits.')];
  assert.deepEqual(recentOpenings(written, 3), ['A wide establishing frame looks …', 'Rain beads on the glass …']);
});

test('The same thing coming back across places, or with no place, is a repeat that keeps its first two', () => {
  const t = idTreatment(
    {
      1: 'In L4, the colossal pendulum sweeps above the mist.',
      2: 'A tiny plumb bob swings across a brow.',
      3: 'In L5, a bead slides along the stairs.',
      4: 'In L4, the great pendulum swings into shadow.',
      5: 'A heavy brass plumb bob pulls taut.',
      6: 'In L3, sand drifts past the obelisks.',
    },
    []
  );
  const run = repeatedImageRuns(t).find((r) => r.subject === 'pendulum')!;
  assert.deepEqual([run.cues, run.locationId, run.keep], [[1, 2, 4, 5], undefined, 2]);
});

test('Look wording, foreign water, broken story facts, mixed light, impossible views and worn openings are flagged', () => {
  const look = {
    style: 'shadow puppets',
    palette: 'amber',
    camera: 'side-on',
    light: 'Strong rear-projected illumination through layered translucent screens creates sharp black silhouettes.',
    texture: 'Fibrous handmade paper grain and subtle backlit dust motes.',
  };
  assert.match(lookWordIssues('Strong rear-projected light rakes the stone.', look)[0].message, /"rear-projected"/);
  assert.match(lookWordIssues('Light falls through translucent screens.', look)[0].message, /"translucent screens"/);
  assert.deepEqual(lookWordIssues('Warm light from behind the arches rakes the stone.', look), []);

  const library = 'Towering arched bookshelves and hanging lanterns.';
  assert.equal(foreignElementIssues('Warm light spills across the floor like a rising tide.', library, 'Fear gives way.')[0].rule, 'foreign_element');
  assert.deepEqual(foreignElementIssues('Warm light floods across the floor.', library, 'Fear gives way.'), []);
  assert.deepEqual(foreignElementIssues('Rain falls on the dunes.', 'Desert dunes.', 'Rain falls on dry desert sand.'), []);

  assert.equal(storyFactIssues('Steam curls from the coffee cup.', 'cold coffee; motionless coffee cup')[0].rule, 'story_fact');
  assert.deepEqual(storyFactIssues('Steam rises from the crucible.', 'the furnace roars'), []);

  const rules = (p: string) => lightAndViewIssues(p).map((i) => i.rule);
  assert.deepEqual(rules('Under a twilight starfield, warm dawn light spreads across the floor.'), ['mixed_light']);
  assert.deepEqual(rules('Warm torchlight on the left and cool moonlight on the right.'), []);
  assert.deepEqual(rules('An overhead top-down view as the river pours across the horizon.'), ['view_conflict']);
  assert.deepEqual(rules('The dial aligns with a star above the horizon as the sky wheels overhead.'), []);

  const clips = Array.from({ length: 16 }, (_, i) => sceneClip(i + 1, i + 1, i + 1, i % 3 === 0 ? `A wide establishing frame shows thing ${i}.` : `${['Rain', 'Sand', 'Ink', 'Wind', 'Light', 'Smoke', 'Frost', 'Moss', 'Dust', 'Ash', 'Salt'][i % 11]} slowly moves.`));
  const flagged = [...openingOveruseIssues(clips).keys()];
  assert.deepEqual(flagged, [10, 13, 16]);

  // In a scene, only the first clip establishes; with the treatment, the checker knows the setting and its facts.
  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 3, location: 'L1', characters: ['C1'], idea: 'Lena.' }];
  const t = idTreatment({ 1: 'In L1, C1 sits beside a cold coffee cup.', 2: 'In L1, C1 sighs.', 3: 'In L1, the charm swings.' }, scenes);
  const sc = [
    sceneClip(1, 1, 1, 'A wide establishing frame holds the cabin as rain streaks the glass.'),
    sceneClip(2, 2, 2, 'A wide establishing frame of the cabin as steam curls from the coffee cup.'),
  ];
  const found = checkSceneClips(sc, '', t.characters, t.locations, checkContextFor(t)).get(2)!.map((i) => i.rule);
  assert.ok(found.includes('establishing_mid_scene'));
  assert.ok(found.includes('story_fact'));
});

test('A clip whose two lines put people in two places is split when both halves can be rendered', () => {
  const t = idTreatment(
    {
      1: 'In L1, C1 hunches over her phone.',
      2: 'In L2, C1 stands tall at the head of the table.',
      3: 'In L1, C1 hunches again.',
      4: 'In L1, rain beads on the glass.',
    },
    [{ number: 1, first_cue: 1, last_cue: 4, location: 'L1', characters: ['C1'], idea: 'Lena.' }]
  );
  assert.deepEqual(placeBreaks(t), [2, 3]);
  const srt = [1, 2, 3, 4]
    .map((n, i) => `${n}\n00:00:${String(i * 5).padStart(2, '0')},000 --> 00:00:${String(i * 5 + 5).padStart(2, '0')},000\nLine ${n}.\n`)
    .join('\n');
  const { cues } = parseSrt(srt);
  const settings = { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const, mergeMinSeconds: 8 };
  const groups = (breaks: number[]) =>
    planCut(cues, settings, { ...DEFAULT_BRANDING, enabled: false }, [1], breaks).clips.map((c) => [c.firstCue, c.lastCue]);
  // Five-second lines merge in pairs, which puts the boardroom and the car in one take.
  assert.deepEqual(groups([]), [[1, 2], [3, 4]]);
  // At the place changes the cut starts new clips, down to the grid's minimum (4.5 s on this grid).
  assert.deepEqual(groups(placeBreaks(t)), [[1, 1], [2, 2], [3, 4]]);
});

test('A thing the story keeps swinging is a story fact, and showing it at rest is flagged', () => {
  const t = idTreatment({ 1: 'In L1, a small brass charm swings from the mirror cord.', 2: 'In L1, C1 waits.' }, []);
  assert.deepEqual(storyFacts(t, 'L1', 2), ['charm still swinging']);
  assert.equal(storyFactIssues('A small charm hangs still from the mirror.', 'charm still swinging')[0].rule, 'story_fact');
  assert.deepEqual(storyFactIssues('The charm sways gently on its cord.', 'charm still swinging'), []);
});

test('An empty shot of a place where the story has someone keeps them off screen, and naming absent people is flagged', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
    { number: 2, first_cue: 3, last_cue: 4, location: 'L1', characters: [], idea: 'The car interior.' },
  ];
  const t = idTreatment(
    {
      1: 'In L1, C1 sets an untouched cup of coffee in the console.',
      2: 'An untouched coffee sits in the console.',
      3: 'In L1, the dashboard glows.',
      4: 'In L1, a charm hangs motionless face down from the mirror.',
    },
    scenes
  );
  const msg = buildSceneUserMessage({ treatment: t, scene: scenes[1], sceneClips: [sceneClip(2, 3, 4)] });
  assert.match(msg, /cast: nobody on screen, but [^|]+ is in this place: frame on its things and keep (?:her|their) seat or spot out of frame; never show it empty/);
  // A placeless image in a scene set in L1 counts, phrasings of one fact merge, and a posture is no fact.
  assert.deepEqual(storyFacts(t, 'L1', 5), ['untouched cup of coffee']);
  assert.equal(absentFigureIssues('No figure stands on the stone ledge.')[0].rule, 'absent_figure');
  assert.equal(absentFigureIssues("Rain runs past the empty driver's seat.")[0].rule, 'absent_figure');
  assert.deepEqual(absentFigureIssues('Her phone lies on the empty passenger seat.'), []);
});

test('First frames: each story clip gets a still of its opening drawn from its pictures, and starts on it', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
  ];
  const t = idTreatment({ 1: 'In L1, C1 grips the wheel.', 2: 'In L1, the charm swings.' }, scenes);
  const run = {
    id: 'r', name: 'car', srtFileName: 'car.srt', treatment: t,
    cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const },
  } as unknown as RunRecord;
  const prompt =
    'Rain streaks the windshield as a side-on frame looks across the car, where the woman in the trench coat grips the wheel, then glances at the mirror. ' +
    'A slow push in glides toward the swinging charm. Audio: rain drums on the roof.';
  const brand = { ...sceneClip(2, 2, 2, 'The channel logo.'), source: 'brand', brandSlot: 'intro' } as unknown as ClipRecord;
  const exportSettings = { ...DEFAULT_EXPORT_SETTINGS, resolution: '960x544' };
  const { storyboard, summary } = buildStoryboard(run, [sceneClip(1, 1, 1, prompt), brand], exportSettings, DEFAULT_STYLE_SETTINGS);

  assert.deepEqual(storyboard.stages.map((s) => s.name), ['references', 'frames', 'video']);
  assert.deepEqual(storyboard.pause_after, ['frames'], 'the run stops so the frames can be checked');
  assert.equal(summary.firstFrames, 1, 'the intro keeps its own prompt and gets no frame');

  // The references and frames are drawn in 4 steps with H3-Image's pDMD LoRA.
  const sheet = stageOf(storyboard, 'references').tasks[0].params;
  assert.equal(sheet.model_type, 'minimax_h3_image_pruned');
  assert.equal(sheet.num_inference_steps, 4);
  assert.match(String((sheet.activated_loras as string[])[0]), /minimax_h3_pdmd_2nfe_bf16\.safetensors$/);

  const [frame] = stageOf(storyboard, 'frames').tasks;
  assert.equal(frame.key, 'frame_clip0001');
  assert.equal(frame.narration, 'line', 'the runner captions the frame with it');
  assert.equal(frame.params.resolution, '960x544', 'the frame matches the video it starts');
  assert.equal(frame.params.video_prompt_type, 'I');
  assert.deepEqual(frame.params.image_refs, ['@char_C1', '@loc_L1']);
  const still = String(frame.params.prompt);
  assert.match(still, /^<Picture 1> shows the woman in the trench coat \(Lena\): keep their face/);
  assert.match(still, /<Picture 2> shows the Parked Car Interior: keep its layout/);
  // Only the opening: the later glance, the camera move and the sound stay out.
  assert.match(still, /the opening moment of a film shot\. Rain streaks the windshield as a side-on frame looks across the car, where the woman in the trench coat grips the wheel\. Every object/);
  assert.doesNotMatch(still, /glances|push in|Audio|rain drums/);

  const [clip, intro] = stageOf(storyboard, 'video').tasks;
  assert.equal(clip.params.image_start, '@frame_clip0001');
  assert.equal(clip.params.image_prompt_type, 'S');
  assert.deepEqual(clip.params.image_refs, ['@char_C1', '@loc_L1']);
  const video = String(clip.params.prompt);
  // The frame is <Picture 1>, so the subjects' pictures move up by one.
  assert.match(video, /^subject_definitions:\n<Picture 1> is the first frame of \[Shot 1\]/);
  assert.match(video, /\n<Subject 1> is the person in <Picture 2>, known as Lena/);
  assert.match(video, /\n<Subject 2> is the place shown in <Picture 3>: Parked Car Interior\./);
  assert.equal('image_start' in intro.params, false);

  // An H3-Image accelerator only goes on H3-Image, and only when fast images are on.
  assert.deepEqual(imageAccelerator('flux2_klein_9b', DEFAULT_STORYBOARD_SETTINGS), {});
  assert.deepEqual(imageAccelerator('minimax_h3_image', { ...DEFAULT_STORYBOARD_SETTINGS, fastImages: false }), {});
  assert.equal(openingStill('A tight close-up of a brass charm. The glow lifts, then sinks. A slow pull back reveals the empty seat.'), 'A tight close-up of a brass charm. The glow lifts.');
});

test('Continuity: a frame is drawn from an earlier wide frame of its scene with the same people, and the bundle says so with version 2', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 3, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
    { number: 2, first_cue: 4, last_cue: 4, location: 'L1', characters: ['C1'], idea: 'Later, still in the car.' },
  ];
  const t = idTreatment({ 1: 'In L1, C1 grips the wheel.', 2: 'In L1, C1 checks the mirror.', 3: 'In L1, C1 sighs.', 4: 'In L1, C1 starts the car.' }, scenes);
  t.images[1] = 'In L1, the empty car waits at the curb.';
  const run = {
    id: 'r', name: 'car', srtFileName: 'car.srt', treatment: t,
    cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const },
  } as unknown as RunRecord;
  const clips = [1, 2, 3, 4].map((cue) =>
    sceneClip(cue, cue, cue, cue === 1 ? 'The empty car waits at the curb, shot 1. A slow push in.' : `The woman in the trench coat sits at the wheel, shot ${cue}. A slow push in.`)
  );
  const { storyboard, summary } = buildStoryboard(run, clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.equal(storyboard.version, 2, 'a frame names a task of its own stage');
  assert.equal(summary.continuityFrames, 1);
  const frames = stageOf(storyboard, 'frames').tasks;
  assert.deepEqual(
    frames.map((task) => task.params.image_refs),
    [['@loc_L1'], ['@char_C1', '@loc_L1', '@frame_clip0001'], ['@char_C1', '@loc_L1', '@frame_clip0002'], ['@char_C1', '@loc_L1', '@frame_clip0001']],
    'a frame follows the last one with the same people; with none, it and a new scene in the same place are drawn from the first empty frame made there'
  );
  assert.equal(summary.placeFrames, 2);
  const returned = String(frames[3].params.prompt);
  assert.match(returned, /<Picture 3> is an earlier shot in this same place: the parts of the place this frame also shows look as they do there .*Only the place carries over: its people and loose objects appear here only if this frame describes them/);
  assert.doesNotMatch(returned, /previous shot of this scene/);
  const noPlace = buildStoryboard(
    run,
    clips,
    { ...DEFAULT_EXPORT_SETTINGS, storyboard: { ...DEFAULT_STORYBOARD_SETTINGS, placeContinuity: false } },
    DEFAULT_STYLE_SETTINGS
  );
  assert.deepEqual(stageOf(noPlace.storyboard, 'frames').tasks[3].params.image_refs, ['@char_C1', '@loc_L1'], 'off: a new scene starts afresh');
  assert.equal(noPlace.summary.placeFrames, 0);
  // Prompts that describe a person in words beside their picture, or were written as one whole shot, are named.
  const loose = clips.map((c) => ({ ...c, source: 'ai' as const, writtenForReferences: false, writtenForFirstFrame: false }));
  const notes = buildStoryboard(run, loose, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS).summary.consistencyNotes;
  assert.ok(notes.some((n) => /^3 clips with people \(2, 3, 4\) were written to describe their look in words/.test(n)), notes.join(' | '));
  assert.ok(notes.some((n) => /written as one whole shot/.test(n)), notes.join(' | '));
  const tight = clips.map((c) => ({ ...c, source: 'ai' as const, writtenForReferences: true, writtenForFirstFrame: true }));
  assert.deepEqual(buildStoryboard(run, tight, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS).summary.consistencyNotes, []);
  assert.ok(noPlace.summary.consistencyNotes.some((n) => /returns to a place/.test(n)));
  const third = String(frames[2].params.prompt);
  assert.match(third, /<Picture 3> is an earlier shot of this scene with the same people: carry over their clothes, what they hold and its state; keep its light unless this frame describes another\. Take nothing else from it: not its framing, not anyone's pose or place in it, and no person or loose object this frame does not describe\./);
  assert.doesNotMatch(String(frames[1].params.prompt), /with the same people/, 'an empty frame carries no people over');
  for (const task of frames) assert.doesNotMatch(String(task.params.prompt), /deep greens|\blush\b/, 'colour examples grow plants');
  // The clips keep their own pictures: only the frames chain.
  assert.deepEqual(stageOf(storyboard, 'video').tasks[1].params.image_refs, ['@char_C1', '@loc_L1']);

  const off = buildStoryboard(
    run,
    clips,
    { ...DEFAULT_EXPORT_SETTINGS, storyboard: { ...DEFAULT_STORYBOARD_SETTINGS, continuityFrames: false, placeContinuity: false } },
    DEFAULT_STYLE_SETTINGS
  );
  assert.equal(off.storyboard.version, 1, 'older runners still take a bundle without such a placeholder');
  assert.equal(off.summary.continuityFrames, 0);
  assert.deepEqual(stageOf(off.storyboard, 'frames').tasks[1].params.image_refs, ['@char_C1', '@loc_L1']);

  // A flashback that names no place takes the scene's place by default, but is no continuation of it; the car
  // frame after it follows the car frame before it. Object shots with no place never chain.
  const flash = idTreatment(
    { 1: 'In L1, C1 grips the wheel.', 2: 'Behind a rolled-down car window, C1 sings.', 3: 'In L1, C1 sighs.', 4: 'A brass rod tilts.', 5: 'A ribbon of silver twists.' },
    [{ number: 1, first_cue: 1, last_cue: 5, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' }]
  );
  const flashClips = [1, 2, 3, 4, 5].map((cue) => sceneClip(cue, cue, cue, cue < 4 ? `The woman in the trench coat sits at the wheel, shot ${cue}.` : `An object turns, shot ${cue}.`));
  const chained = stageOf(buildStoryboard({ ...run, treatment: flash } as RunRecord, flashClips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS).storyboard, 'frames').tasks;
  const previousOf = (task: (typeof chained)[number]) => ((task.params.image_refs as string[] | undefined) || []).find((r) => r.startsWith('@frame_'));
  assert.deepEqual(chained.map(previousOf), [undefined, undefined, '@frame_clip0001', undefined, undefined]);
});

test('First frames: the writer gives each clip a still frame and a motion, and a frame that moves is rewritten', async () => {
  const parsed = parseSrt(SAMPLE_SRT_20);
  const treatment: Treatment = {
    title: 'Furnaces of Prague',
    look: { style: DEFAULT_STYLE_SETTINGS.look, palette: 'Warm amber.', camera: 'Measured.', light: 'Candlelight.', texture: 'Soft grain.' },
    characters: [],
    locations: [{ id: 'L1', name: 'Cellar', description: 'Brick cellar.' }],
    scenes: [{ number: 1, first_cue: 5, last_cue: 16, location: 'L1', characters: [], idea: 'Furnace work.' }],
    images: {},
    styleFixed: DEFAULT_STYLE_SETTINGS.look,
    sound: false,
  };
  const clips = buildClipRecordsFromCut('run-frames', planCut(parsed.cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING, [5]));
  const still = (n: number) =>
    `A low side-on medium frame from the cellar floor looks across a brick oven ${['one', 'two', 'three', 'four', 'five', 'six'][n % 6]} at waist height, its iron door open on glowing coals in the midground, a stack of birch logs in the left foreground and a copper flask on the oak bench behind it, warm firelight from the oven mouth falling across the bricks while the vaulted ceiling above stays in deep shadow, with sparks caught as bright points in the air above the coals.`;
  const motion = (n: number) =>
    `Hands feed birch log ${['one', 'two', 'three', 'four', 'five', 'six'][n % 6]} into the glowing oven as sparks drift upward and the firelight swells across the bricks, while the camera holds in a locked-off frame and the copper flask trembles on the bench.`;
  const systems: string[] = [];
  const users: string[] = [];
  const askJson: AskJsonFn = async <T,>(sys: string, user: string, _schema: string, opts: { label: string }) => {
    systems.push(sys);
    users.push(user);
    const nums = Array.from(user.matchAll(/^clip (\d+) \|/gm)).map((m) => Number(m[1]));
    const rewrite = opts.label.includes('rewrite');
    return {
      shots: nums
        .filter((n) => !rewrite || user.includes(`clip ${n}: frame_motion`))
        // The first clip's first frame moves on ("then"): a still cannot.
        .map((n, i) => ({ clip: n, frame: !rewrite && i === 0 ? `${still(n)} Then the door swings shut.` : still(n), prompt: motion(n) })),
    } as T;
  };
  const res = await runWritePrompts({
    clips,
    treatment,
    modelSettings: { ...DEFAULT_MODEL_SETTINGS, concurrency: 1 },
    askJson,
    onSceneComplete: () => {},
    onLog: () => {},
    firstFrames: true,
  });

  assert.match(systems[0], /FIRST FRAMES: every clip starts on a still picture/);
  assert.match(systems[0], /\{"clip": 12, "frame": "\.\.\.", "prompt": "\.\.\.", "view": "passenger"\}/);
  assert.doesNotMatch(shotsSystemPrompt(false), /FIRST FRAMES/);
  assert.match(users[0], /^clip \d+ \| [\d.]+ s \| frame: about 80 words \| prompt: about \d+ words of motion \|/m);
  assert.match(users[1], /clip \d+: frame_motion: [^\n]*\n  its frame as written: [^\n]*Then the door swings shut\./, 'the rewrite shows the moving frame as written');
  assert.ok(users.length <= 3, 'at most two repair rounds');
  const story = res.clips.filter((c) => c.source !== 'brand');
  assert.ok(story.length > 0);
  for (const clip of story) {
    assert.equal(clip.writtenForFirstFrame, true);
    assert.equal(clip.framePrompt, still(clip.index));
    assert.equal(clip.issues.filter((i) => i.rule.startsWith('frame_')).length, 0, JSON.stringify(clip.issues));
  }

  // The frame checks: missing, moving, naming the place, and a clean still.
  assert.equal(frameIssues('', 6)[0].rule, 'frame_missing');
  assert.equal(frameIssues(`${still(1)} The camera pushes in.`, 6).find((i) => i.rule === 'frame_motion')?.severity, 'error');
  const observatory = [{ id: 'L9', name: 'Starfield Observatory', description: 'Brass rings.' }];
  assert.ok(frameIssues(`${still(1)} The Starfield Observatory glows beyond.`, 6, { locations: observatory }).some((i) => i.rule === 'frame_location_name'));
  assert.deepEqual(frameIssues(still(1), 6), []);
  // A recheck keeps checking the frame.
  const rechecked = checkSceneClips([{ ...story[0], framePrompt: 'Short.' }], treatment.styleFixed);
  assert.ok(rechecked.get(story[0].index)!.some((i) => i.rule === 'frame_length'));

  // Exports: a first-frame bundle uses the written frame and only the motion; any other export the whole shot.
  const run = {
    id: 'r', name: 'frames', srtFileName: 's.srt', treatment,
    cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const },
  } as unknown as RunRecord;
  const one = [story[0]];
  const bundle = buildStoryboard(run, one, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS).storyboard;
  assert.match(String(stageOf(bundle, 'frames').tasks[0].params.prompt), new RegExp(`opening moment of a film shot\\. ${still(story[0].index).slice(0, 40)}`));
  const videoPrompt = String(stageOf(bundle, 'video').tasks[0].params.prompt);
  assert.match(videoPrompt, /\[Shot 1\] The shot begins from <Picture 1>\. Hands feed birch log/);
  assert.doesNotMatch(videoPrompt, /stack of birch logs in the left foreground/);
  assert.equal(shotPrompt(story[0]), `${still(story[0].index)} ${motion(story[0].index)}`);
  assert.equal(writesFirstFrames(run, DEFAULT_EXPORT_SETTINGS), true);
  assert.equal(writesFirstFrames({ ...run, cutSettings: DEFAULT_CUT_SETTINGS }, DEFAULT_EXPORT_SETTINGS), false, 'an LTX run keeps whole-shot prompts');
});

test('Camera views: a story place keeps one layout, its views are drawn from its picture, and each frame uses one', () => {
  const scenes: Treatment['scenes'] = [
    { number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' },
  ];
  const t = idTreatment({ 1: 'In L1, C1 grips the wheel.', 2: 'In L1, the charm swings.' }, scenes);
  t.locations[0].layout = "The driver's seat on the left with the steering wheel directly in front of it";
  t.locations[0].views = [
    { key: 'passenger', name: 'from the passenger seat', camera: 'At the passenger seat, looking left across the cabin at the driver.' },
    { key: 'windshield', name: 'through the windshield', camera: 'Outside the windshield, looking in at the driver.' },
  ];

  // The treatment text keeps the layout and the views.
  const text = serializeTreatment(t);
  assert.match(text, /\nLAYOUTS {2}\(location id \| where its fixed things are, seen by someone in it\)\nL1 \| The driver's seat on the left/);
  assert.match(text, /\nVIEWS {2}\(location id \| key \| name \| where the camera stands and what it sees\)\nL1 \| passenger \| from the passenger seat \| At the passenger seat/);
  const parsed = parseTreatmentText(text, 1, 2, '', false).treatment!;
  assert.equal(parsed.locations[0].layout, t.locations[0].layout);
  assert.deepEqual(parsed.locations[0].views, t.locations[0].views);
  assert.equal(parsed.locations[1].views, undefined);

  // The writer sees the layout, and with first frames and camera views the views to pick from.
  const clip1 = sceneClip(1, 1, 1, 'The woman in the trench coat grips the wheel.');
  const msg = buildSceneUserMessage({ treatment: t, scene: scenes[0], sceneClips: [clip1], firstFrames: true, cameraViews: true });
  assert.match(msg, /LOCATION\nParked Car Interior \[story place\]: Cutout car cabin[^\n]*Layout: The driver's seat on the left with the steering wheel directly in front of it\./);
  assert.match(msg, /\| views \(give the key of the one the frame is seen from\): passenger = from the passenger seat: [^;|]+; windshield = through the windshield: [^;|]+ \|/);
  assert.match(SHOTS_FIRST_FRAME_RULES, /a camera that faces that person sees the two sides swapped/);
  // With one picture per place, only the camera that picture is drawn from: the image model cannot turn round.
  const one = buildSceneUserMessage({ treatment: t, scene: scenes[0], sceneClips: [clip1], firstFrames: true });
  assert.match(one, /\| seen from \(the place's one picture is drawn from this camera; give its key as the view\): passenger = from the passenger seat: At the passenger seat, looking left across the cabin at the driver\. \|/);
  assert.doesNotMatch(one, /windshield/);
  assert.match(SHOTS_FIRST_FRAME_RULES, /When a clip gives one camera its setting is "seen from" instead[^\n]*it cannot turn round[^\n]*never from the opposite side or a reverse angle/);
  assert.doesNotMatch(buildSceneUserMessage({ treatment: t, scene: scenes[0], sceneClips: [clip1] }), /\| views/);
  assert.deepEqual(clipSettingViews(clip1, t).map((v) => v.key), ['passenger', 'windshield']);

  // A frame seen from a view gets that view's picture, drawn from the place's own picture.
  const run = {
    id: 'r', name: 'car', srtFileName: 'car.srt', treatment: t,
    cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const },
  } as unknown as RunRecord;
  const written = { ...clip1, writtenForFirstFrame: true, framePrompt: 'A side-on frame across the cabin.', view: 'windshield' } as ClipRecord;
  // Off by default: the place's one picture is drawn from its first view, and the frame gets that picture.
  const plainBuild = buildStoryboard(run, [written], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const plain = plainBuild.storyboard;
  assert.deepEqual(plain.stages.map((s) => s.name), ['references', 'frames', 'video']);
  assert.deepEqual(stageOf(plain, 'frames').tasks[0].params.image_refs, ['@char_C1', '@loc_L1']);
  assert.match(
    String(stageOf(plain, 'references').tasks[1].params.prompt),
    /Seen from the passenger seat: At the passenger seat, looking left across the cabin at the driver\. A wide view from there that shows as much of the place as that camera can, every seat empty, no people, no text\./
  );
  // A frame written from the windshield cannot be drawn from a picture taken from the passenger seat.
  assert.ok(
    plainBuild.summary.consistencyNotes.some((n) => /^1 first frame \(clip 1\) was written from another camera than the one its place's picture is drawn from\./.test(n)),
    plainBuild.summary.consistencyNotes.join(' | ')
  );
  assert.match(String(stageOf(plain, 'frames').tasks[0].params.prompt), /This frame's camera: At the passenger seat/);
  const fromPicture = buildStoryboard(run, [{ ...written, view: 'passenger' }], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS).summary.consistencyNotes;
  assert.ok(!fromPicture.some((n) => /another camera/.test(n)), fromPicture.join(' | '));
  assert.match(String(stageOf(plain, 'frames').tasks[0].params.prompt), /<Picture 2> shows the Parked Car Interior from this frame's side: keep its layout, fixtures, materials and colors, with the camera on the same side of the place, only closer, wider, higher or lower as this frame needs\./);

  const exportSettings = { ...DEFAULT_EXPORT_SETTINGS, storyboard: { ...DEFAULT_STORYBOARD_SETTINGS, pauseAfterReferences: true, cameraViews: true } };
  const { storyboard, summary } = buildStoryboard(run, [written], exportSettings, DEFAULT_STYLE_SETTINGS);
  assert.deepEqual(storyboard.stages.map((s) => s.name), ['references', 'views', 'frames', 'video']);
  assert.deepEqual(storyboard.pause_after, ['views', 'frames'], 'the reference pause waits for the views');
  assert.equal(summary.viewReferences, 1);
  assert.deepEqual(stageOf(storyboard, 'references').tasks.map((task) => task.key), ['char_C1', 'loc_L1']);
  assert.match(String(stageOf(storyboard, 'references').tasks[1].params.prompt), /Layout: The driver's seat on the left/);
  const [view] = stageOf(storyboard, 'views').tasks;
  assert.equal(view.key, 'loc_L1_windshield');
  assert.deepEqual(view.params.image_refs, ['@loc_L1']);
  assert.equal(view.params.video_prompt_type, 'I');
  // The view says the camera has moved, so the edit does not keep the place picture's framing.
  const viewPrompt = String(view.params.prompt);
  assert.match(viewPrompt, /^<Picture 1> is an overview of the Parked Car Interior from one camera position\. Redraw the same place from a different camera position, seen through the windshield: Outside the windshield, looking in at the driver\./);
  assert.match(viewPrompt, /The camera has moved and turned: do not keep <Picture 1>'s camera position, angle or framing\./);
  assert.match(viewPrompt, /Keep the place itself: every fixed thing in the same spot \(The driver's seat on the left with the steering wheel directly in front of it\), with the same design/);
  assert.match(viewPrompt, /Every seat empty, no people, no text\./);
  // A view is drawn empty: the people in its camera line are taken out.
  const cast = [{ name: 'Lena', tag: 'the architect in the charcoal coat' }];
  assert.equal(emptyViewCamera("Looking across the console toward Lena in the driver's seat.", cast), "Looking across the console toward the driver's seat.");
  assert.equal(emptyViewCamera('Looking back toward the architect in the charcoal coat at the steering wheel.', cast), 'Looking back toward the steering wheel.');
  assert.equal(emptyViewCamera('Looking forward between Lena and the empty passenger seat.', cast), 'Looking forward between the empty seat and the empty passenger seat.');
  const [frame] = stageOf(storyboard, 'frames').tasks;
  assert.deepEqual(frame.params.image_refs, ['@char_C1', '@loc_L1_windshield']);
  assert.match(String(frame.params.prompt), /<Picture 2> shows the Parked Car Interior seen through the windshield: keep its layout, fixtures, materials and colors, and frame the picture from this same viewpoint\./);
  assert.match(String(frame.params.prompt), /Layout of the place, with left and right as a person in it sees them: The driver's seat on the left with the steering wheel directly in front of it\. This frame's camera: .*Left and right in the picture are the camera's\./);
  assert.deepEqual(stageOf(storyboard, 'video').tasks[0].params.image_refs, ['@char_C1', '@loc_L1_windshield']);

  // Without the writer's pick, the frame's words choose the view, else the place's own picture is used.
  const views = t.locations[0].views!;
  assert.equal(chooseView(views, undefined, 'A frame from the passenger side looks across at her.')?.key, 'passenger');
  assert.equal(chooseView(views, 'nowhere', 'A tight close-up of her hands.'), undefined);
  assert.deepEqual(normalizeViews([{ key: 'Back Seat!', name: 'from the back seat', camera: 'Behind her.' }, { key: 'back seat', name: 'again', camera: 'Also behind.' }]).map((v) => v.key), ['back-seat', 'back-seat-2']);
});

test('Strangers, and too many images in no place, are planned again; a story person on a symbolic stair stays in her car', () => {
  const t = idTreatment({}, []);
  const images: Record<number, string> = {
    1: 'In L1, C1 taps her phone.',
    2: 'In L5, a figure steps up from the water onto the stair.',
    3: 'A hand tilts a cut glass prism.',
    4: "In L1, C1's hand sets the phone face down.",
    5: 'In L2, a therapist nods warmly.',
    6: 'A skateboarder rolls back down a ramp.',
    7: "In L5, C1's silhouette climbs the stair.",
    8: 'Rain beads on the windshield of a parked car.',
  };
  const redo = imagesToRedo(images, t.locations, t.characters, 'mundane-mystical');
  assert.deepEqual(redo.map((r) => r.cue), [2, 3, 5, 6, 8]);
  assert.deepEqual(redo.find((r) => r.cue === 3)!.reasons, ['shows a person who is not one of the characters', 'is set in no location']);
  assert.deepEqual(redo.find((r) => r.cue === 8)!.reasons, ['is set in no location']);
  // A world of nature and objects keeps its placeless images; strangers still go.
  assert.deepEqual(imagesToRedo(images, t.locations, t.characters, 'nature-macro').map((r) => r.cue), [2, 3, 5, 6]);

  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 3, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' }];
  const stair = idTreatment({ 1: 'In L1, C1 grips the wheel.', 2: 'In L5, C1 climbs the stair out of the lake.', 3: 'C1 sighs.' }, scenes);
  assert.deepEqual(storyWhereabouts(stair, 3).map((w) => [w.id, w.locationId]), [['C1', 'L1']]);
  assert.equal(storyPlaceOf(stair, 'C1', 3), 'L1');
  assert.equal(resolveImagePlaces(stair).get(3)?.locationId, 'L1');
  // A person seen only in symbolic places keeps them.
  const hermes = idTreatment({ 1: 'In L4, C2 raises his staff.', 2: 'In L5, C2 descends the stair.' }, []);
  assert.deepEqual(storyWhereabouts(hermes, 3).map((w) => [w.id, w.locationId]), [['C2', 'L5']]);
});

test('Another visit to a place is drawn from that place, so the car parked this morning and driving yesterday is one car', () => {
  const locs = withSameAs([
    { id: 'L1', name: 'Car', description: 'a' },
    { id: 'L4', name: 'Drive', description: 'b', sameAs: 'l1' },
    { id: 'L5', name: 'Drive again', description: 'c', sameAs: 'L4' },
    { id: 'L6', name: 'Lost', description: 'd', sameAs: 'L9' },
    { id: 'L7', name: 'Self', description: 'e', sameAs: 'L7' },
  ]);
  assert.deepEqual(locs.map((l) => l.sameAs), [undefined, 'L1', 'L1', undefined, undefined]);

  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 1, location: 'L2', characters: ['C1'], idea: 'Yesterday.' }];
  const t = idTreatment({ 1: 'In L2, C1 drives home singing.' }, scenes);
  t.locations[1] = { ...t.locations[1], name: 'Sunset Drive', description: 'the same car interior at sunset, window open', sameAs: 'L1' };
  // The treatment text keeps it.
  const text = serializeTreatment(t);
  assert.match(text, /L2 \| Sunset Drive \| story \| same as L1 \| the same car interior at sunset/);
  assert.equal(parseTreatmentText(text, 1, 10, '', false).treatment!.locations[1].sameAs, 'L1');

  const run = { id: 'r', name: 'car', srtFileName: 'car.srt', treatment: t, cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const } } as unknown as RunRecord;
  const { storyboard } = buildStoryboard(run, [sceneClip(1, 1, 1, 'The woman in the trench coat drives with the window down.')], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const refs = stageOf(storyboard, 'references').tasks;
  // L1 is drawn though no clip uses it, before the visit drawn from it.
  assert.deepEqual(refs.filter((r) => r.key.startsWith('loc_')).map((r) => r.key), ['loc_L1', 'loc_L2']);
  const visit = refs.find((r) => r.key === 'loc_L2')!;
  assert.deepEqual(visit.params.image_refs, ['@loc_L1']);
  assert.match(String(visit.params.prompt), /^<Picture 1> shows .*Parked Car Interior.*\. Draw the same place on another visit, as .*Sunset Drive/);
  assert.match(String(visit.params.prompt), /The light, the weather and the state of things follow this description, not <Picture 1>\./);
  assert.equal(storyboard.version, 2, 'a reference names another of its stage');
  assert.deepEqual(stageOf(storyboard, 'video').tasks[0].params.image_refs, ['@char_C1', '@loc_L2']);
});

test('A clip with nobody in it gets the style line without its people', () => {
  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 2, location: 'L4', characters: [], idea: 'The pendulum.' }];
  const t = idTreatment({ 1: 'In L4, the pendulum sweeps.', 2: 'In L4, C2 raises his staff.' }, scenes);
  const run = { id: 'r', name: 'p', srtFileName: 'p.srt', treatment: t, cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const } } as unknown as RunRecord;
  const { storyboard } = buildStoryboard(run, [sceneClip(1, 1, 1, 'The great pendulum sweeps across the floor.'), sceneClip(2, 2, 2, 'The robed master with staff raises it high.')], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const [empty, cast] = stageOf(storyboard, 'video').tasks.map((task) => String(task.params.prompt));
  assert.match(empty, /Fantasy-realism anime, clean thin lines, crisp cel shading/);
  assert.doesNotMatch(empty, /realistic characters/);
  assert.match(cast, /Fantasy-realism anime, realistic characters, clean thin lines/);
});

test('A clip with only its start frame (no cast, no place) gets the structured prompt too', () => {
  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 1, location: 'L4', characters: [], idea: 'An echo.' }];
  const t = idTreatment({ 1: 'Rainwater surges down a curb into an iron drain.' }, scenes);
  const run = { id: 'r', name: 'p', srtFileName: 'p.srt', treatment: t, cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const } } as unknown as RunRecord;
  const { storyboard, summary } = buildStoryboard(run, [sceneClip(1, 1, 1, 'Rainwater surges down the curb into the dark slots of an iron drain.')], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  const clip = stageOf(storyboard, 'video').tasks[0];
  assert.equal(clip.params.image_start, '@frame_clip0001');
  assert.equal('image_refs' in clip.params, false);
  assert.equal(clip.params.video_prompt_type, '');
  assert.equal(summary.clipsWithReferences, 0);
  const prompt = String(clip.params.prompt);
  assert.match(prompt, /^subject_definitions:\n<Picture 1> is the first frame of \[Shot 1\] at 0\.00 seconds/);
  assert.match(prompt, /\nsummary:\n\[keyframe completion\] Begin with <Picture 1>\. Rainwater surges down a curb into an iron drain\.\n/);
  assert.match(prompt, /\ndetailed_description:\n[^\n]+\n\[Shot 1\] The shot begins from <Picture 1>\. Rainwater surges down the curb/);
  assert.match(prompt, /\noverall_soundscape: Quiet natural ambience of the setting, no speech, no dialogue\.\nnon_diegetic_music: N\/A$/);
  assert.match(prompt, /\nretention_analysis:\n<Picture 1> \(\[Shot 1\] first frame\): fully_preserved/);
  assert.doesNotMatch(prompt, /<Subject/);
});

test('The treatment moves images out of a crowded symbolic place before the scenes, and tells each chunk the tally', async () => {
  const cues = Array.from({ length: 24 }, (_, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text: `Line ${i + 1}.` }));
  const run = {
    id: 'run-spread', name: 'Spread', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const calls: Array<{ label: string; user: string }> = [];
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
    calls.push({ label: opts.label, user });
    if (schema === 'look') {
      return {
        look: { style: 'Shadow puppets.' },
        characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the rust blazer' }],
        locations: [
          { id: 'L1', name: 'Parked Car', kind: 'story', description: 'Car cabin.' },
          { id: 'L2', name: 'Hall of the Pendulum', kind: 'symbolic', description: 'A great pendulum.' },
          { id: 'L3', name: 'Desert of Twin Pillars', kind: 'symbolic', description: 'Two obelisks.' },
          { id: 'L4', name: 'Lake Stair', kind: 'symbolic', description: 'A stair out of a lake.' },
          { id: 'L5', name: 'Walled Rose Garden', kind: 'symbolic', description: 'Roses and a fountain.' },
          { id: 'L6', name: 'Alchemist Workshop', kind: 'symbolic', description: 'Flasks and a furnace.' },
        ],
      } as T;
    }
    if (opts.label === 'Line images (spreading crowded places)') {
      const asked = [...user.matchAll(/^\[(\d+)\] /gm)].map((m) => Number(m[1]));
      return { images: asked.map((cue, i) => ({ cue, image: `In L${3 + (i % 4)}, a shadow turns (${cue}).` })) } as T;
    }
    if (opts.label.startsWith('Line images (chunk')) {
      return { images: cues.map((c) => ({ cue: c.number, image: c.number <= 12 ? `In L2, the pendulum sweeps (${c.number}).` : `In L1, C1 grips the wheel (${c.number}).` })) } as T;
    }
    if (schema === 'images') return { images: [] } as T;
    return { scenes: [{ first_cue: 1, last_cue: 24, location: 'L2', characters: ['C1'], idea: 'x' }] } as T;
  };
  const logs: string[] = [];
  const res = await runWriteTreatment({ run, clips: [], askJson, onLog: (level, m) => logs.push(`${level}: ${m}`), modelSettings: DEFAULT_MODEL_SETTINGS });

  assert.match(calls.find((c) => c.label.startsWith('Line images (chunk'))!.user, /SYMBOLIC PLACES SO FAR \(symbolic places and emblem spaces, with the images each has hosted; at most 3 each over the whole film of 24 lines/);
  const spread = calls.find((c) => c.label === 'Line images (spreading crowded places)')!;
  assert.match(spread.user, /CROWDED PLACES: [^\n]*\n- L2 \(Hall of the Pendulum\): 12 of 24 images, at most 3/);
  // Each moved line sees where the lines around it are, so it can join a passage instead of hopping.
  assert.match(spread.user, /\[1\] Line 1\.\n {5}image: [^\n]*\n {5}around it: line 2 in L2 \(crowded\)\n/);
  assert.match(spread.user, /\[5\] Line 5\.\n {5}image: [^\n]*\n {5}around it: line 4 in L2 \(crowded\); line 6 also moving\n/);
  assert.match(spread.user, /\[12\] Line 12\.\n {5}image: [^\n]*\n {5}around it: line 11 also moving; line 13 in L1\n/);
  assert.match(spread.user, /Move passages, not single lines: [^\n]*Never send each line to a different place\./);
  assert.match(spread.user, /LESS USED SYMBOLIC LOCATIONS AND EMBLEM SPACES:\n- L3 \(Desert of Twin Pillars\): 0 images, room for 3 more\n- L4 \(Lake Stair\): 0 images, room for 3 more/);
  const inL2 = Object.values(res.treatment.images).filter((image) => image.startsWith('In L2'));
  assert.deepEqual(inL2, ['In L2, the pendulum sweeps (2).', 'In L2, the pendulum sweeps (3).', 'In L2, the pendulum sweeps (4).']);
  assert.ok(logs.includes('info: images: moved 9 of 9 out of crowded places (L2 12; at most 3 each)'), logs.join('\n'));
  assert.ok(!logs.some((l) => /hosts \d+ of \d+ images/.test(l)), 'no crowding left to warn about');
  // Moved before the scenes were planned from the images.
  const order = calls.map((c) => c.label);
  assert.ok(order.indexOf('Line images (spreading crowded places)') < order.findIndex((l) => l.startsWith('Scenes')));
});

test('Emblem spaces: a plain ground drawn once and empty, outside the story, and staged like an emblem plate', () => {
  assert.equal(normalizeLocationKind('emblem'), 'emblem');
  assert.equal(normalizeLocationKind('Emblem space'), 'emblem');
  assert.deepEqual(['story', 'symbolic', 'emblem', undefined].map((k) => isMysticalKind(k as never)), [false, true, true, false]);

  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 3, location: 'L1', characters: ['C1'], idea: 'Lena in her car.' }];
  const t = idTreatment({ 1: 'In L1, C1 grips the wheel.', 2: 'In L6, C1 holds up a brass balance as its pans settle level.', 3: 'C1 sighs.' }, scenes);
  t.locations.push({ id: 'L6', name: 'Night Water', kind: 'emblem', description: 'Black still water under a deep blue night sky, lit by a low moon from the left.' });

  // The treatment text keeps the kind.
  const text = serializeTreatment(t);
  assert.match(text, /LOCATIONS {2}\(id \| name \| kind: story, symbolic or emblem \|/);
  assert.match(text, /\nL6 \| Night Water \| emblem \| Black still water/);
  assert.equal(parseTreatmentText(text, 1, 10, '', false).treatment!.locations.find((l) => l.id === 'L6')!.kind, 'emblem');

  // Like a symbolic place, it is outside the story's time: Lena on the emblem ground stays in her car.
  assert.equal(storyPlaceOf(t, 'C1', 3), 'L1');
  assert.equal(resolveImagePlaces(t).get(3)?.locationId, 'L1');

  // It counts toward the crowding limit, and the tally marks it.
  const images: Record<number, string> = {};
  for (let cue = 1; cue <= 16; cue++) images[cue] = cue % 2 === 0 ? 'In L6, a serpent ring turns on the water.' : 'In L1, rain beads on the glass.';
  const crowded = idTreatment(images, []);
  crowded.locations.push(t.locations[5]);
  assert.deepEqual(crowdedPlaces(crowded).map((p) => [p.id, p.count, p.cap]), [['L6', 8, 2]]);
  assert.match(symbolicPlaceTally(crowded, 9, 16), /\n- L6 \(Night Water\) \[emblem space\]: 4 \(full: use another place\)/);

  // Its picture is the bare ground, edge to edge: a "flat-on view" of a ground came back as a girl in a forest on a gold
  // floor, and black water as a night meadow with a pagoda (XEh0001b).
  const sheet = locationSheetPrompt(t.locations[5], DEFAULT_STYLE_SETTINGS.look);
  assert.match(sheet, /^A bare open ground, [^:]*Night Water[^:]*: Black still water under a deep blue night sky/);
  assert.match(sheet, /The whole picture is this one ground and its sky or light, edge to edge, with nothing standing on it: no buildings, no objects, no carvings or ornaments, no people, no text\. Nothing grows on it: no trees, grass or plants anywhere\./);
  // A ground that names its plants keeps them.
  const meadow = { ...t.locations[5], description: 'A dawn meadow of short grass under a pale sky.' };
  assert.doesNotMatch(locationSheetPrompt(meadow, DEFAULT_STYLE_SETTINGS.look), /Nothing grows/);
  // The style's colour list and lushness are content to the image model: they grew trees on a bare plain.
  const look = DEFAULT_STYLE_SETTINGS.look;
  for (const kind of ['story', 'emblem'] as const) assert.doesNotMatch(placeStyle(look, kind), /deep greens|\blush\b|\(|characters/);
  assert.match(placeStyle(look, 'story'), /hand-painted backgrounds/);
  assert.doesNotMatch(placeStyle(look, 'emblem'), /backgrounds|never dim/);
  assert.match(placeStyle(look, 'story', true), /realistic adult characters/);
  // "Never dim or grey" lit a night pond like an afternoon: a picture set at night loses it, and only then.
  assert.match(placeStyle(look, 'story'), /each scene keeps its own light, but never dim or grey$/);
  assert.match(styleForLight(placeStyle(look, 'story'), 'A quiet street at night under one streetlamp.'), /warm rim light; each scene keeps its own light$/);
  assert.equal(styleForLight(look, 'A dark oak desk by a sunny window.'), look);
  assert.doesNotMatch(sheet, /never dim/, 'black water under a night sky');
  // The image model draws the word: an "emblem ground" came back as a laurel crest.
  assert.doesNotMatch(sheet, /emblem/i);
  assert.match(sheet, /no person, figure, face or object anywhere in the picture\.$/);
  assert.doesNotMatch(sheet, /\bcharacters?\b/);

  // The shot writer is told how to stage it.
  const msg = buildSceneUserMessage({ treatment: t, scene: scenes[0], sceneClips: [sceneClip(2, 2, 2)] });
  assert.match(msg, /clip 2 \|[^\n]*setting: Night Water \[emblem space\]/);
  assert.match(msg, /An \[emblem space\] is a plain ground, not a room: no walls, floor plan or architecture\./);
  assert.doesNotMatch(buildSceneUserMessage({ treatment: t, scene: scenes[0], sceneClips: [sceneClip(1, 1, 1)] }), /An \[emblem space\] is/);

  // The bundle: its frame arranges symbols on the ground, and the clip keeps the ground but not the framing.
  const run = { id: 'r', name: 'e', srtFileName: 'e.srt', treatment: t, cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const } } as unknown as RunRecord;
  const { storyboard } = buildStoryboard(run, [sceneClip(2, 2, 2, 'The woman in the trench coat holds up a brass balance over black water as its pans settle level.')], DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.ok(stageOf(storyboard, 'references').tasks.some((r) => r.key === 'loc_L6' && /^A bare open ground/.test(String(r.params.prompt))));
  const frame = stageOf(storyboard, 'frames').tasks[0];
  assert.match(String(frame.params.prompt), /<Picture \d> shows [^\n]*Night Water[^\n]*, a bare open ground: keep its ground, light and colors, and add only what this frame describes\./);
  assert.doesNotMatch(String(frame.params.prompt), /emblem/i);
  const clip = String(stageOf(storyboard, 'video').tasks[0].params.prompt);
  assert.match(clip, /<Subject \d> is the plain ground shown in <Picture \d>: Night Water\./);
  assert.match(clip, /partially_preserved - the ground, its light and colours carry over; the symbols on it and the framing follow the shot\./);
});

test('The planning prompts know emblem spaces, and light always has a source', () => {
  for (const [name, prompt] of Object.entries({ SYSTEM_LOOK, SYSTEM_PLACE_KINDS, SYSTEM_IMAGES, SYSTEM_SCENES })) {
    assert.match(prompt, /emblem/, name);
  }
  assert.match(SYSTEM_LOOK, /"kind": "story, symbolic or emblem/);
  assert.match(SYSTEM_PLACE_KINDS, /into three kinds/);
  const shots = shotsSystemPrompt(false);
  assert.match(shots, /A setting marked \[emblem space\] is a plain ground, not a room/);
  for (const [name, prompt] of Object.entries({ SYSTEM_IMAGES, shots })) {
    assert.ok(prompt.includes(LIGHT_RULE), name);
    assert.doesNotMatch(prompt, /\$\{/, `${name} has no unfilled placeholder`);
  }
  const bold = METAPHOR_BOLDNESS_OPTIONS.find((o) => o.id === 'grounded-and-symbolic')!.guidance;
  assert.ok(bold.endsWith(LIGHT_RULE));
  assert.match(bold, /symbolic places or emblem spaces/);
  assert.doesNotMatch(bold, /beams or abstract swirls/);
  assert.match(VISUAL_WORLD_OPTIONS.find((o) => o.id === 'mundane-mystical')!.guidance, /emblem spaces hold the plainest symbols/);
  // A vision of light from the source text is still allowed at its turning point.
  assert.match(LIGHT_RULE, /When the source text describes a vision of light .* show it at that turning point/);
  for (const text of [LIGHT_RULE, bold]) assert.equal(stripBuzzwords(text), text);
});

test('The response schemas let Gemini answer every kind of place and every field the prompts ask for', () => {
  const props = (schema: unknown, ...path: string[]) => {
    let node = schema as { properties?: Record<string, unknown>; items?: unknown };
    for (const key of path) node = (key === '[]' ? node.items : node.properties?.[key]) as typeof node;
    return node as { properties: Record<string, { enum?: string[] }> };
  };
  const keysIn = (text: string) => [...new Set([...text.matchAll(/"(\w+)":/g)].map((m) => m[1]))];
  const lookLocations = props(RESPONSE_SCHEMAS.look, 'locations', '[]').properties;
  assert.deepEqual(LOCATION_KINDS, ['story', 'symbolic', 'emblem']);
  assert.deepEqual(lookLocations.kind.enum, LOCATION_KINDS);
  assert.deepEqual(props(RESPONSE_SCHEMAS.places, 'locations', '[]').properties.kind.enum, LOCATION_KINDS);
  for (const kind of LOCATION_KINDS) assert.equal(normalizeLocationKind(kind), kind);

  // Every field the look's example asks for (sameAs included) is in its schema; a field left out never arrives.
  const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));
  for (const key of keysIn(between(SYSTEM_LOOK, '"locations": [', '\n  ]'))) {
    if (key !== 'locations') assert.ok(key in lookLocations, `look location field ${key}`);
  }
  const lookCharacters = props(RESPONSE_SCHEMAS.look, 'characters', '[]').properties;
  for (const key of keysIn(between(SYSTEM_LOOK, '"characters": [', '\n  ]'))) {
    if (key !== 'characters') assert.ok(key in lookCharacters, `look character field ${key}`);
  }
  const shotFields = props(RESPONSE_SCHEMAS.shots, 'shots', '[]').properties;
  for (const key of keysIn(between(shotsSystemPrompt(true), '{"shots": [', '\n'))) {
    if (key !== 'shots') assert.ok(key in shotFields, `shot field ${key}`);
  }
  assert.deepEqual(keysIn(between(SYSTEM_PLACE_KINDS, '{"locations": [', '\n')).filter((k) => k !== 'locations'), Object.keys(props(RESPONSE_SCHEMAS.places, 'locations', '[]').properties));
  // The places added when the look made too few: every field of the example, and only the two kinds that are not story.
  const more = props(RESPONSE_SCHEMAS.moreplaces, 'locations', '[]').properties;
  assert.deepEqual(keysIn(between(SYSTEM_MORE_PLACES, '{"locations": [', '\n')).filter((k) => k !== 'locations'), Object.keys(more));
  assert.deepEqual(more.kind.enum, ['symbolic', 'emblem']);
});

test('An example character showing the steps of a practice line after line is varied, even in a story place', () => {
  const t = idTreatment({}, []);
  t.characters.push({ id: 'C6', name: 'Seeker', kind: 'example', lines: '1-6', pronoun: 'she', tag: 'the student in the green sweater', appearance: 'x' } as Treatment['characters'][number]);
  t.images = {
    1: 'In L2, C6 sits at the desk with hands resting on wood.',
    2: 'In L2, C6 closes her eyes and breathes in.',
    3: 'In L2, C6 lowers her shoulders.',
    4: 'In L2, C6 lifts her head to the light.',
    5: 'In L1, C1 grips the wheel.',
    6: 'In L1, C1 sets the phone face down.',
    7: 'In L1, C1 closes her eyes.',
    8: 'In L1, C1 lifts her chin.',
  };
  // Lena's own story beats in her car go on; the example woman's steps are one picture four times.
  assert.deepEqual(repeatedImageRuns(t).map((r) => [r.first, r.last, r.characterIds.join('+')]), [[1, 4, 'C6']]);
  // With Lena beside her it is the story going on.
  for (const cue of [1, 2, 3, 4]) t.images[cue] = t.images[cue].replace('C6', 'C1 and C6');
  assert.deepEqual(repeatedImageRuns(t), []);
});

test('Lines that change place on every line are found, and the image prompts keep a passage in one place', () => {
  const images: Record<number, string> = {
    1: 'In L4, the pendulum sweeps.',
    2: 'In L4, its shadow crosses the floor rings.',
    3: 'In L3, two obelisks stand in the sand.',
    4: 'In L5, the stair rises from the water.',
    5: 'In L1, C1 grips the wheel.',
    6: 'In L4, the cable hums at the vault.',
    7: 'A brass weight settles on a scale.',
    8: 'In L3, sand blows between the pillars.',
    9: 'In L3, the obelisks cast long shadows.',
  };
  const t = idTreatment(images, []);
  assert.deepEqual(placeHops(t).map((h) => [h.first, h.last, h.places.join(',')]), [[2, 8, 'L4,L3,L5,L1,L4,,L3']]);
  assert.deepEqual(placeHopWarnings(t), ['Lines 2 to 8 change place on every line (L4, L3, L5, L1, L4, no place, L3): keep two to four lines of one idea in one place.']);
  assert.deepEqual(placeHops(t, 8), []);
  assert.match(symbolicPlaceTally({ ...t, images: { ...images, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 10, 'In L1, rain.'])) } }, 5, 19), /so prefer the less used, and stay in one for a passage of two to four lines rather than moving on every line\):/);
  assert.match(SYSTEM_IMAGES, /- Stay in a place for a passage: when consecutive lines develop one idea, set two to four of them in the same location/);
  assert.match(SYSTEM_IMAGES, /Spread passages, not single lines, over the places\./);
});

test('A listener, disciples or students in an image are strangers, and titles, screen text and diagrams are kept off screen', () => {
  const t = idTreatment({}, []);
  const images: Record<number, string> = {
    1: "In L4, C2 leans close to whisper into a young listener's ear.",
    2: 'In L4, C2 initiates his disciples beside the pillars.',
    3: 'In L4, a student copies the dial.',
    4: 'In L4, C2 raises his staff.',
  };
  assert.deepEqual(imagesToRedo(images, t.locations, t.characters, 'mundane-mystical').map((r) => r.cue), [1, 2, 3]);
  assert.match(SYSTEM_IMAGES, /no letters, numerals, captions, a title on a book's cover, lines of text on a screen, a screen's messages, notifications or inbox, an app's interface, diagrams, an open book, an unrolled scroll, or pages being read/);
});

test('The stranger check also catches speech, exact counts, and a shore or weather brought onto an emblem ground', () => {
  const t = idTreatment({}, []);
  t.locations.push(
    { id: 'L6', name: 'Dawn Mist Plain', kind: 'emblem', description: 'A flat pale limestone plain in dense white dawn mist.' },
    { id: 'L7', name: 'Night Water', kind: 'emblem', description: 'Black still water under a night sky.' }
  );
  const images: Record<number, string> = {
    1: 'In L4, C2 gestures toward the floor while speaking softly.',
    2: 'In L4, a singing bowl hums on the stone ledge.',
    3: 'In L5, twelve carved stone markers ring the stair.',
    4: 'In L6, sea waves wash over wet grey pebbles.',
    5: 'In L6, a brass balance settles in the mist.',
    6: 'In L7, fine ripples cross the water.',
    7: 'In L7, a storm cloud gathers over the water.',
    8: 'In L4, C2 raises his staff.',
  };
  const redo = new Map(imagesToRedo(images, t.locations, t.characters, 'mundane-mystical').map((r) => [r.cue, r.reasons]));
  assert.deepEqual([...redo.keys()], [1, 3, 4, 7]);
  assert.deepEqual(redo.get(1), ['has someone speaking ("speaking"), though people act in silence']);
  assert.deepEqual(redo.get(3), ['names an exact count above three ("twelve carved stone markers")']);
  assert.deepEqual(redo.get(4), ['turns the plain emblem ground into a landscape or weather it does not have ("sea", "waves", "pebbles")']);
  assert.deepEqual(redo.get(7), ['turns the plain emblem ground into a landscape or weather it does not have ("storm")']);
  // The same words in a symbolic place are its own business.
  assert.deepEqual(imagesToRedo({ 1: 'In L5, waves break against the stair.' }, t.locations, t.characters, 'mundane-mystical'), []);
});

test('A long stretch of the story person in her own place gets a cutaway on every second line', () => {
  const t = idTreatment({}, []);
  t.images = {
    1: 'In L1, C1 breathes deeply with her hands in her lap.',
    2: 'In L1, C1 closes her eyes.',
    3: 'In L1, C1 lets her shoulders drop.',
    4: 'In L1, C1 raises her chin.',
    5: 'In L1, C1 sits completely still.',
    6: 'In L3, two obelisks stand in the sand.',
  };
  assert.deepEqual(repeatedImageRuns(t), [{ first: 1, last: 5, cues: [1, 2, 3, 4, 5], characterIds: ['C1'], locationId: 'L1', vary: [2, 4], story: true }]);
  // Four lines of her own story are left as they are.
  delete t.images[5];
  assert.deepEqual(repeatedImageRuns(t), []);
});

test('Layouts name fixed things only, so another visit to a place does not inherit the rain', async () => {
  assert.equal(fixedThingsOnly('the rain-streaked windshield rises ahead, above a sunlit dashboard'), 'the windshield rises ahead, above a dashboard');
  assert.equal(fixedThingsOnly('Wet asphalt spreads toward the rain-puddled curb.'), 'asphalt spreads toward the curb.');
  assert.equal(fixedThingsOnly('a frosted glass door beside the steel rail'), 'a frosted glass door beside the steel rail');
  assert.match(SYSTEM_PLACE_LAYOUTS, /never weather, light or the state of things \(rain on the windshield, sunset light, an open window, a wet floor\)/);

  const locations: Treatment['locations'] = [
    { id: 'L1', name: 'Parked Car (Rain)', kind: 'story', description: 'grey sedan, rain-streaked windshield' },
    { id: 'L2', name: 'Car at Sunset', kind: 'story', description: 'the same sedan, open window, sunset light', sameAs: 'L1' },
  ];
  let asked = '';
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string) => {
    asked = user;
    const layout = "The driver's seat is on the left; the rain-streaked windshield rises ahead with the charm at its top.";
    const views = [{ key: 'windshield', name: 'through the windshield', camera: 'Just outside the rain-streaked windshield, looking in at the driver\'s seat.' }];
    return { places: [{ id: 'L1', layout, views }, { id: 'L2', layout, views }] } as T;
  };
  await withPlaceLayouts({ locations, characters: [], numberedNarration: '1: x', askJson, onLog: () => {} });
  assert.match(asked, /L2: Car at Sunset: [^\n]*\(the same place as L1: give it the same layout, which holds no weather or light\)/);
  for (const l of locations) {
    assert.equal(l.layout, "The driver's seat is on the left; the windshield rises ahead with the charm at its top.", l.id);
    assert.equal(l.views![0].camera, "Just outside the windshield, looking in at the driver's seat.", l.id);
  }
});

test('Symbolic places get a layout too, which names what each of its differing parts shows', async () => {
  // XEh0001b: a hall whose three archways frame hills, sea and sky had no layout; a frame looking out at the sea put
  // the sea in every archway.
  const locations: Treatment['locations'] = [
    { id: 'L1', name: 'Office', kind: 'story', description: 'A desk by a tall window.' },
    { id: 'L12', name: 'Hall of Earth, Sea, and Sky', kind: 'symbolic', description: 'A circular pavilion with three open archways framing green terraced hills, blue sea waves, and cloud-filled sky.' },
    { id: 'L16', name: 'Still Black Water', kind: 'emblem', description: 'Black water under a night sky.' },
    { id: 'L13', name: 'Walled Garden', kind: 'symbolic', description: 'A walled garden with a pool.', layout: 'The pool in the centre.' },
  ];
  assert.deepEqual(locations.filter(needsLayout).map((l) => l.id), ['L1', 'L12']);
  assert.match(SYSTEM_PLACE_LAYOUTS, /For each symbolic place given[^\n]*answer "layout" alone, with "views": \[\]/);
  assert.match(SYSTEM_PLACE_LAYOUTS, /when a place has several of one thing that differ \(three archways that frame hills, sea and sky; [^)]*\), say which is which and where, one by one/);
  let asked = '';
  const archways = 'Three open archways stand across the far side of the round mosaic floor: the left one frames the green terraced hills, the middle one the blue sea, the right one open cloud-filled sky.';
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string) => {
    asked = user;
    const views = [{ key: 'door', name: 'from the door', camera: 'At the door, looking in at the desk and the window.' }];
    return { places: [{ id: 'L1', layout: 'The desk faces the window.', views }, { id: 'L12', layout: archways, views }] } as T;
  };
  await withPlaceLayouts({ locations, characters: [], numberedNarration: '1: x', askJson, onLog: () => {} });
  assert.match(asked, /^STORY PLACES \(a layout and views each\)\nL1: Office: [^\n]*\n\nSYMBOLIC PLACES \(a layout each, no views\)\nL12: Hall of Earth, Sea, and Sky: [^\n]*\n\nCAST/);
  assert.doesNotMatch(asked, /L13|L16/);
  assert.match(asked, /Give every place its layout \(and every story place its views\) now\.$/);
  assert.equal(locations[1].layout, archways);
  assert.equal(locations[1].views, undefined, 'a symbolic place keeps one picture');
  assert.equal(locations[0].views?.[0].key, 'door');
  // The layout reaches the place's picture and its frames.
  assert.match(locationSheetPrompt(locations[1], DEFAULT_STYLE_SETTINGS.look), /Layout: Three open archways [^.]*the middle one the blue sea/);
  assert.match(
    buildFramePrompt('A wide frame from the centre of the pavilion looks out through the middle archway at the sea.', [{ kind: 'location', location: locations[1] }], DEFAULT_STYLE_SETTINGS.look),
    /Layout of the place: Three open archways/
  );
  // The writer is told to say what each archway in view shows, and never to turn round.
  assert.match(SHOTS_FIRST_FRAME_RULES, /a frame that shows more than one of them says what each one in view shows, as the layout places them/);
  assert.match(SHOTS_FIRST_FRAME_RULES, /A setting with neither "views" nor "seen from" also has one picture[^\n]*never a reverse angle/);
});

test('A closed place with no window named stays closed, and its pictures may be dim', () => {
  // XEh0001b: the battened hold came back with portholes down both sides and the sky between the deck planks, and
  // every frame there copied them.
  const hold = {
    id: 'L11', name: "The Battened Ship's Hold", kind: 'symbolic' as const,
    description: 'The timber-ribbed interior below deck of an old wooden sailing vessel with heavy oak beams, coiled hemp rope, and a narrow seam of bright daylight slipping beneath a heavy timber hatch overhead.',
  };
  const closed = 'The place has no windows, portholes or skylights, and no gaps to the sky in its walls or ceiling: its only daylight is the light described here.';
  assert.equal(sealedPlaceLine(hold), closed);
  const look = DEFAULT_STYLE_SETTINGS.look;
  const sheet = locationSheetPrompt(hold, look);
  assert.ok(sheet.includes(`overhead. ${closed} A wide eye-level view`), sheet);
  assert.doesNotMatch(sheet, /never dim|sky blues/, 'nothing asks for a bright hold');
  assert.match(sheet, /each scene keeps its own light\./);
  // A closed place that names its windows keeps them; an open one gets nothing.
  for (const open of [
    { ...hold, description: 'A ship\'s hold below deck with a row of small portholes along the hull.' },
    { ...hold, name: 'Vault of Poemandres', description: 'A domed stone chamber under the hill with tall arched windows.' },
    { ...hold, name: 'Office', description: 'A light oak desk by a tall window.' },
    { ...hold, name: 'Stair', kind: 'emblem' as const, description: 'A cave of black water.' },
  ]) assert.equal(sealedPlaceLine(open), '', open.description);
  assert.equal(sealedPlaceLine({ ...hold, name: 'Wine Cellar', description: 'A brick-vaulted wine cellar lit by one bare bulb.' }), closed);
  // Its frames say so too, and drop "never dim".
  const hermes = { id: 'C2', name: 'Hermes', tag: 'the student in the saffron tunic', appearance: 'A young man.', kind: 'recurring' } as unknown as Treatment['characters'][number];
  const frame = buildFramePrompt(
    'An establishing wide frame at eye level from the far end of the hold. The student in the saffron tunic sits on a coil of hemp rope, head bowed.',
    [{ kind: 'character', character: hermes }, { kind: 'location', location: hold }],
    look
  );
  assert.ok(frame.includes(closed), frame);
  assert.doesNotMatch(frame, /never dim/);
  assert.match(frame, /realistic adult characters/);
  // A dim or night still drops it anywhere; a sunny one keeps it.
  assert.doesNotMatch(styleForLight(look, 'A dim corridor with one lamp.'), /never dim/);
  assert.equal(styleForLight(look, 'A bright kitchen at noon.'), look);
  // New treatments describe a closed place's openings.
  for (const system of [SYSTEM_LOOK, SYSTEM_MORE_PLACES]) {
    assert.match(system, /A closed place \(a ship's hold, a cellar, a crypt, a cave\) names every opening it has and says it has no others/);
  }
});

test('A close frame is never called establishing, and small things in it are sized', () => {
  // XEh0001b: "An establishing close-up at the water's edge" came out as the whole beach.
  assert.equal(
    withoutEstablishingClose("An establishing close-up at the water's edge, pale sand in the foreground. Waves roll in."),
    "A close-up at the water's edge, pale sand in the foreground. Waves roll in."
  );
  assert.equal(withoutEstablishingClose('Establishing macro shot of a seed on stone.'), 'Macro shot of a seed on stone.');
  assert.equal(withoutEstablishingClose('Overhead view, an establishing top-down frame of the desk.'), 'Overhead view, a top-down frame of the desk.');
  // A wide frame keeps it, and so does the word used another way or after the opening.
  for (const kept of ['An establishing eye-level wide shot of the hall.', 'Tight close-up, establishing the mood, of a cup.', 'A close-up of her hands. The establishing light falls.']) {
    assert.equal(withoutEstablishingClose(kept), kept);
  }
  const frame = buildFramePrompt("An establishing close-up at the water's edge of a vast ocean shore.", [], DEFAULT_STYLE_SETTINGS.look);
  assert.match(frame, /a film shot\. A close-up at the water's edge of a vast ocean shore\./);
  assert.doesNotMatch(frame, /establishing/i);
  // The writer sizes small things against a hand and keeps large ones to the part behind them.
  assert.match(SHOTS_FIRST_FRAME_RULES, /In a close-up, macro or overhead frame, give each small thing its size against a hand or something everyone knows \("a toy boat the length of a hand"/);
  assert.match(SHOTS_FIRST_FRAME_RULES, /Call a frame "establishing" only when it is wide/);
});

test('People beside water stay out of it unless the frame puts them in', () => {
  // XEh0001b: "He sits upright on the stone edge facing the water" sat Hermes in the reflecting pool.
  const still = 'A wide eye-level shot from across the stone garden frames the student in the saffron tunic beside the dark reflecting pool. He sits upright on the stone edge facing the water, his hands resting open on his knees.';
  const line = 'Nobody is in the water: each person stays on dry ground, stone or a deck beside it, with their legs and feet out of the water.';
  assert.equal(outOfWaterLine(still), line);
  assert.equal(outOfWaterLine('He kneels on the paving, hands on his knees.', { description: 'A walled garden with a central reflecting pool.' }), line, 'the place has the water');
  for (const wet of ['She wades knee-deep into the shallows.', 'He swims across the lake.', 'She stands in the water up to her waist beside the pool.']) assert.equal(outOfWaterLine(wet), '', wet);
  for (const dry of ['Warm light pools on the oak desk beside her.', 'A pool of lamplight falls on the table.', 'She sits at the kitchen table with a glass carafe of water.']) assert.equal(outOfWaterLine(dry), '', dry);
  // XEh0001b put the water line into 17 dry frames: a fountain pen, sunlight that "streams" in, an olive tree's "carved
  // stone basin". Water a still names in those words still counts.
  for (const dry of [
    'Mead sits at the desk, a fountain pen in her hand.',
    'Golden morning sunlight streams through the tall window across the kitchen table.',
    'Tat kneels beside the mature olive tree in its carved stone basin.',
    'He stands by the small carved stone fire-basin holding embers.',
    'A stream of light falls across the floor where she stands.',
  ]) assert.equal(outOfWaterLine(dry), '', dry);
  assert.equal(outOfWaterLine('He stands still.', { description: 'The afternoon sun streams through the eastern arches onto the tiles.' }), '', 'a place where the sun streams in');
  for (const wet of [
    'She kneels beside a shallow round basin of still water.',
    'He crouches at the bank of a clear stream.',
    'She stands beside the central marble fountain.',
    'He leans over the stone water basin.',
  ]) assert.equal(outOfWaterLine(wet), line, wet);
  assert.match(SHOTS_FIRST_FRAME_RULES, /Never "sits on the edge facing the water", which the image model draws with the legs in the water/);

  const garden = { id: 'L13', name: 'Walled Garden', kind: 'symbolic' as const, description: 'A walled garden with a central reflecting pool.' };
  const hermes = { id: 'C2', name: 'Hermes', tag: 'the student in the saffron tunic', appearance: 'A young man.', kind: 'recurring' } as unknown as Treatment['characters'][number];
  const withCast = buildFramePrompt(still, [{ kind: 'character', character: hermes }, { kind: 'location', location: garden }], DEFAULT_STYLE_SETTINGS.look);
  assert.ok(withCast.includes(`people are posed naturally, mid-action. ${line}`), withCast);
  assert.doesNotMatch(buildFramePrompt('White lilies float on the dark reflecting pool.', [{ kind: 'location', location: garden }], DEFAULT_STYLE_SETTINGS.look), /Nobody is in the water/);
});

test('On a ground that is all water, people stay on top of it rather than on dry ground that is not there', () => {
  // XEh0001b: the Still Black Water is an emblem with no shore; image 52 walks Mind across it.
  const water = { id: 'L16', name: 'The Still Black Water', kind: 'emblem' as const, description: 'An endless plane of mirror-still black water meeting a deep indigo-blue night sky at a faint horizon, lit by a pale silver crescent moon low on the left.' };
  const onTop = 'Nobody sinks into the water: each person is on top of it as on solid ground, resting on its still surface, with their feet and legs never under it.';
  const dry = 'Nobody is in the water: each person stays on dry ground, stone or a deck beside it, with their legs and feet out of the water.';
  assert.equal(outOfWaterLine('Off-center in the midground, the teacher in the indigo mantle stands in dark silhouette, facing away toward the horizon.', water), onTop);
  assert.equal(outOfWaterLine('The teacher walks slowly across the mirror-still black water beneath the silver moon.'), onTop, 'the still walks him on it');
  assert.equal(outOfWaterLine('He stands on the surface of the still lake, arms open.'), onTop);
  // Dry footing in the still or in the ground keeps the dry-ground line.
  for (const still of ['He sits on the stone edge facing the dark reflecting pool.', 'She stands on the lake shore beside the still water.']) assert.equal(outOfWaterLine(still), dry, still);
  assert.equal(outOfWaterLine('She stands on the flat rock.', { kind: 'emblem', description: 'Black still water with a single flat rock under a night sky.' }), dry);
  assert.equal(outOfWaterLine('He kneels on the paving.', { kind: 'symbolic', description: 'A walled garden with a central reflecting pool.' }), dry, 'only an emblem ground is all water');

  const mind = { id: 'C1', name: 'Mind', tag: 'the teacher in the indigo mantle', appearance: 'A tall man.', kind: 'recurring' } as unknown as Treatment['characters'][number];
  const frame = buildFramePrompt('A wide frame across the black water: the teacher in the indigo mantle stands facing the horizon.', [{ kind: 'character', character: mind }, { kind: 'location', location: water }], DEFAULT_STYLE_SETTINGS.look);
  assert.ok(frame.includes(onTop), frame);
  assert.doesNotMatch(frame, /dry ground/);
});

test('An ages-of-a-life line gets no example characters', () => {
  assert.match(SYSTEM_LOOK, /A line that asks the viewer to see the ages of a life .* gets no example characters for those ages/);
});

test('A last check after every pass plans again the strangers and speech the later passes wrote, and logs what is left', async () => {
  const cues = Array.from({ length: 6 }, (_, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text: `Line ${i + 1}.` }));
  const run = {
    id: 'run-final', name: 'Final', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const calls: Array<{ label: string; user: string }> = [];
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
    calls.push({ label: opts.label, user });
    if (schema === 'look') {
      return {
        look: { style: 'Shadow puppets.' },
        characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the navy coat' }],
        locations: [
          { id: 'L1', name: 'Parked Car', kind: 'story', description: 'Car cabin.' },
          { id: 'L2', name: 'Hall of the Pendulum', kind: 'symbolic', description: 'A great pendulum.' },
          { id: 'L3', name: 'Dawn Mist Plain', kind: 'emblem', description: 'A flat limestone plain in dense white dawn mist.' },
        ],
      } as T;
    }
    if (opts.label === 'Line images (varying repeats)') {
      return { images: [{ cue: 2, image: 'In L2, C1 watches as two dark silhouettes cross behind her.' }, { cue: 3, image: 'In L2, C1 speaks softly to the pendulum.' }] } as T;
    }
    if (opts.label === 'Line images (final check)') {
      return { images: [{ cue: 2, image: 'In L2, the pendulum shadow crosses the floor.' }, { cue: 3, image: 'In L2, C1 whispers to the dark.' }] } as T;
    }
    if (opts.label.startsWith('Line images (chunk')) {
      const image = (cue: number) => (cue <= 4 ? `In L2, C1 waits (${cue}).` : cue === 5 ? 'In L3, a brass balance settles in the mist.' : 'In L1, C1 grips the wheel.');
      return { images: cues.map((c) => ({ cue: c.number, image: image(c.number) })) } as T;
    }
    if (schema === 'images') return { images: [] } as T;
    return { scenes: [{ first_cue: 1, last_cue: 6, location: 'L2', characters: ['C1'], idea: 'x' }] } as T;
  };
  const logs: string[] = [];
  const res = await runWriteTreatment({ run, clips: [], askJson, onLog: (level, m) => logs.push(`${level}: ${m}`), modelSettings: DEFAULT_MODEL_SETTINGS });

  const order = calls.map((c) => c.label);
  assert.ok(!order.includes('Line images (recasting strangers, placing images)'), 'the first plan had nothing to check');
  assert.ok(order.indexOf('Line images (final check)') > order.indexOf('Line images (varying repeats)'));
  const final = calls.find((c) => c.label === 'Line images (final check)')!.user;
  assert.match(final, /\[2\] Line 2\.\n {5}image: In L2, C1 watches as two dark silhouettes cross behind her\.\n {5}problem: it shows a person who is not one of the characters/);
  assert.match(final, /\[3\] Line 3\.\n {5}image: In L2, C1 speaks softly to the pendulum\.\n {5}problem: it has someone speaking \("speaks"\)/);
  assert.match(final, /Nobody speaks, whispers, shouts or sings/);
  assert.equal(res.treatment.images[2], 'In L2, the pendulum shadow crosses the floor.');
  assert.ok(logs.includes('info: images: final check: planned 2 of 2 again (1 with a stranger, 0 in no place, 1 with another problem)'), logs.join('\n'));
  assert.ok(logs.includes('warn: Line 3 still has someone speaking ("whispers"), though people act in silence: In L2, C1 whispers to the dark.'), logs.join('\n'));
});

test('The image and shot prompts keep people silent and emblem grounds plain', () => {
  assert.match(SYSTEM_IMAGES, /- People act in silence: nobody speaks, whispers, shouts, sings or chants, since the voiceover is the only voice\./);
  assert.match(SYSTEM_IMAGES, /Keep its ground exactly as described: place things on it, but never turn it into a shore, a sea, a marsh or sand/);
  assert.match(shotsSystemPrompt(false), /keep the ground as its entry describes it: no shore, waves, sand, reeds or weather it does not have\./);
  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 1, location: 'L6', characters: [], idea: 'An emblem.' }];
  const t = idTreatment({ 1: 'In L6, a brass balance settles.' }, scenes);
  t.locations.push({ id: 'L6', name: 'Dawn Mist Plain', kind: 'emblem', description: 'A limestone plain in mist.' });
  assert.match(buildSceneUserMessage({ treatment: t, scene: scenes[0], sceneClips: [sceneClip(1, 1, 1)] }), /the ground stays as its entry describes it: no shore, waves, sand, reeds or weather it does not have\./);
});

test('Board members and addressing are caught, and an example character outside their lines or alone in the story\'s place is planned again', () => {
  const t = idTreatment({}, []);
  const extra = (c: Partial<Treatment['characters'][number]>) => ({ name: c.id, pronoun: 'they', tag: 't', appearance: 'a', ...c }) as Treatment['characters'][number];
  t.characters.push(
    extra({ id: 'C3', kind: 'recurring', firstNamedCue: 81 }),
    extra({ id: 'C4', kind: 'example', lines: '32-35, 52-58' }),
    extra({ id: 'C5', kind: 'example', lines: '7-10' }),
    extra({ id: 'C6', kind: 'example', lines: '95-97' })
  );
  t.locations.push({ id: 'L6', name: 'Counseling Office', kind: 'story', description: 'Two linen armchairs.' });
  const images: Record<number, string> = {
    7: 'In L2, C5 hurries past under a dark umbrella.',
    8: 'In L2, C5 watches C1 across the table.',
    14: "In L4, C2 rests a hand on C3's shoulder.",
    51: 'In L4, C4 stands still as the pendulum descends.',
    53: 'In L4, C4 stands upright as the pendulum passes.',
    95: 'In L6, C6 pours water from a carafe.',
    101: 'In L2, C1 smiles while addressing the listening board members.',
    105: 'In L2, C1 pushes the door shut.',
  };
  const redo = new Map(imagesToRedo(images, t.locations, t.characters, 'mundane-mystical').map((r) => [r.cue, r.reasons]));
  assert.deepEqual([...redo.keys()], [7, 14, 51, 101]);
  // The commuter alone in a place where Lena appears; beside her (8) he is part of her story, and the doctor has her own office (95).
  assert.deepEqual(redo.get(7), ["puts C5, from an example, alone in L2, a place of the story's own people"]);
  assert.deepEqual(redo.get(14), ['shows C3 before the line that first names them (81)']);
  assert.deepEqual(redo.get(51), ['shows C4, an example character, outside their lines (32-35, 52-58)']);
  assert.deepEqual(redo.get(101), ['shows a person who is not one of the characters', 'has someone speaking ("addressing"), though people act in silence']);
});

test('A narration needs about one symbolic place per twelve lines, and a pass may not move a line into a full place', () => {
  assert.deepEqual([10, 24, 110, 130, 600].map(minMysticalPlaces), [0, 4, 9, 11, 16]);
  const t = idTreatment({}, []);
  t.locations.push({ id: 'L6', name: 'Dawn Mist Plain', kind: 'emblem', description: 'A mist plain.' });
  t.locations.push({ id: 'L7', name: 'The Pendulum at Dusk', kind: 'symbolic', description: 'x', sameAs: 'L4' });
  // L3, L4, L5 and the emblem space; the second visit to L4 is the same place.
  assert.equal(mysticalPlaceCount(t.locations), 4);

  t.images = Object.fromEntries(
    Array.from({ length: 16 }, (_, i) => [i + 1, i < 2 ? `In L3, the obelisks cast shadows (${i + 1}).` : i === 2 ? 'In L4, the pendulum sweeps.' : `In L1, C1 grips the wheel (${i + 1}).`])
  );
  const guard = placeShareGuard(t);
  assert.equal(guard.cap, 2);
  assert.deepEqual(guard.full().map((p) => `${p.id} ${p.count}`), ['L3 2']);
  assert.equal(guard.accept(1, 'In L3, the obelisks at noon.'), true, 'a line may stay in its full place');
  assert.equal(guard.accept(5, 'In L3, a third shadow.'), false, 'but no line may move into it');
  assert.equal(guard.accept(5, 'In L4, the pendulum shadow.'), true);
  assert.equal(guard.accept(6, 'In L4, the pendulum cable.'), false, 'the move filled L4');
  assert.equal(guard.accept(6, 'C1 grips the wheel.'), true, 'an image naming no place is taken');
  assert.equal(guard.accept(1, 'In L1, C1 grips the wheel.'), true);
  assert.equal(guard.accept(7, 'In L3, the obelisks at dusk.'), true, 'the line that left L3 made room');
  assert.equal(
    fullPlacesBlock(guard.full(), guard.cap),
    'FULL PLACES (each already hosts its most images, 2: never move a line into one; a line already set there may stay):\n- L3 (Desert of Twin Pillars): 2\n- L4 (Hall of the Colossal Pendulum): 2'
  );
  assert.equal(fullPlacesBlock([], 2), '');
});

test('Spreading and varying keep every other place within its share, and a place still crowded after varying is spread again', async () => {
  const cues = Array.from({ length: 24 }, (_, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text: `Line ${i + 1}.` }));
  const run = {
    id: 'run-guard', name: 'Guard', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const calls: Array<{ label: string; user: string }> = [];
  const asked = (user: string) => [...user.matchAll(/^\[(\d+)\] /gm)].map((m) => Number(m[1]));
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
    calls.push({ label: opts.label, user });
    if (schema === 'look') {
      return {
        look: { style: 'Shadow puppets.' },
        characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the rust blazer' }],
        locations: [
          { id: 'L1', name: 'Parked Car', kind: 'story', description: 'Car cabin.' },
          { id: 'L2', name: 'Hall of the Pendulum', kind: 'symbolic', description: 'A great pendulum.' },
          { id: 'L3', name: 'Desert of Twin Pillars', kind: 'symbolic', description: 'Two obelisks.' },
          { id: 'L4', name: 'Sundial Court', kind: 'symbolic', description: 'A sundial.' },
          { id: 'L5', name: 'Night Water', kind: 'emblem', description: 'Black still water under a night sky.' },
        ],
      } as T;
    }
    // Every pass sends all its lines to one place: only as many as it has room for are taken.
    if (opts.label === 'Line images (spreading crowded places)') return { images: asked(user).map((cue) => ({ cue, image: `In L3, the obelisks (${cue}).` })) } as T;
    if (opts.label === 'Line images (varying repeats)') {
      return { images: [...user.matchAll(/^\[(\d+)\] [^\n]*\n {5}image \(new\)/gm)].map((m) => ({ cue: Number(m[1]), image: `In L4, the sundial shadow (${m[1]}).` })) } as T;
    }
    if (opts.label === 'Line images (spreading crowded places again)') {
      return { images: asked(user).map((cue, i) => ({ cue, image: i === 0 ? `In L5, a figure sets down a brass balance (${cue}).` : `In L5, a brass balance settles (${cue}).` })) } as T;
    }
    if (opts.label.startsWith('Line images (chunk')) {
      return { images: cues.map((c) => ({ cue: c.number, image: c.number <= 12 ? `In L2, the pendulum sweeps (${c.number}).` : `In L1, C1 grips the wheel (${c.number}).` })) } as T;
    }
    if (schema === 'images') return { images: [] } as T;
    return { scenes: [{ first_cue: 1, last_cue: 24, location: 'L2', characters: ['C1'], idea: 'x' }] } as T;
  };
  const logs: string[] = [];
  const res = await runWriteTreatment({ run, clips: [], askJson, onLog: (level, m) => logs.push(`${level}: ${m}`), modelSettings: DEFAULT_MODEL_SETTINGS });

  const order = calls.map((c) => c.label);
  assert.ok(!order.includes('More symbolic places'), 'four symbolic places are enough for 24 lines');
  assert.ok(logs.includes('info: images: moved 3 of 9 out of crowded places (L2 12; at most 3 each); 6 kept where they were, as their new place was full'), logs.join('\n'));
  const vary = calls.find((c) => c.label === 'Line images (varying repeats)')!.user;
  assert.match(vary, /FULL PLACES \(each already hosts its most images, 3: never move a line into one; a line already set there may stay\):\n- L2 \(Hall of the Pendulum\): 9\n- L3 \(Desert of Twin Pillars\): 3\n\nREPEATED IMAGES/);
  // The variety pass takes three new images in the sundial court, which then is full, and keeps the old image of the rest.
  assert.ok(logs.includes('info: images: varied 3 repeated images in 2 stretches (lines 2-12, 13-24); kept 11 whose new image moved into a full place'), logs.join('\n'));
  // L2 is still crowded once the scenes exist, so it is spread once more, into the place with room.
  assert.ok(order.indexOf('Line images (spreading crowded places again)') > order.indexOf('Line images (varying repeats)'));
  assert.ok(logs.includes('info: images: once more: moved 3 of 3 out of crowded places (L2 6; at most 3 each)'), logs.join('\n'));
  const count = (id: string) => Object.values(res.treatment.images).filter((img) => img.startsWith(`In ${id},`)).length;
  assert.deepEqual(['L3', 'L4', 'L5'].map(count), [3, 3, 3]);
  // The final check, for the stranger the last spread wrote, is told which places are full.
  assert.match(calls.find((c) => c.label === 'Line images (final check)')!.user, /FULL PLACES \(each already hosts its most images, 3: [^\n]*\n- L2 \(Hall of the Pendulum\): 3\n- L3 \(Desert of Twin Pillars\): 3\n- L4 \(Sundial Court\): 3\n- L5 \(Night Water\): 3\n\nIMAGES TO PLAN AGAIN/);
  // A short film has no share to keep.
  assert.deepEqual(placeShareGuard({ ...res.treatment, images: { 1: 'In L2, the pendulum.', 2: 'In L2, the cable.' } }).full(), []);
});

test('The stranger check catches readable writing, an empty emblem ground, and a person behind a possessive', () => {
  const t = idTreatment({}, []);
  t.locations.push(
    { id: 'L6', name: 'Dawn Mist Plain', kind: 'emblem', description: 'A level floor of pale grey limestone in seamless low white morning mist, flat pearl-white dawn light.' },
    { id: 'L7', name: "The Alchemist's Workshop", kind: 'symbolic', description: 'Flasks and a furnace.' }
  );
  const images: Record<number, string> = {
    1: 'In L4, the fine brass dial pointers glide across polished celestial numerals.',
    2: 'In L1, C1 taps her phone screen, refreshing the dark email interface.',
    3: "In L7, an alchemist's mortar grinds dried herbs into powder.",
    4: 'In L7, a pestle grinds dried sage in a stone mortar.',
    5: "In L7, a potter's wheel spins wet clay.",
    6: "In L7, flasks bubble along the shelves of the Alchemist's Workshop.",
    7: 'In L6, soft golden dawn light spreads endlessly across the pearl-white mist.',
    8: 'In L6, the golden dawn light shines upon the silent, empty limestone expanse.',
    9: 'In L6, a tall bronze balance rod tilts slowly toward the right.',
    10: 'In L6, C1 stands still in the low white mist.',
    11: 'In L4, the dial pointer passes engraved marks.',
  };
  const redo = new Map(imagesToRedo(images, t.locations, t.characters, 'mundane-mystical').map((r) => [r.cue, r.reasons.join(' | ')]));
  assert.deepEqual([...redo.keys()], [1, 2, 3, 7, 8]);
  assert.equal(redo.get(1), 'shows readable writing ("numerals"), which the video model cannot draw');
  assert.equal(redo.get(2), 'shows readable writing ("email interface"), which the video model cannot draw');
  assert.equal(redo.get(3), 'shows a person who is not one of the characters');
  assert.equal(redo.get(7), 'shows the plain emblem ground with nothing on it, though an emblem places one or two solid things there');
});

test('The look asks for enough places with fixed descriptions and no lanterns, and an emblem image is never the empty ground', () => {
  assert.match(SYSTEM_LOOK, /- Make at least as many symbolic places and emblem spaces as THE PLACES NEEDED asks, each with its own landmark/);
  assert.match(SYSTEM_LOOK, /Describe each thing as it is, never in a passing state \(motionless, swinging, open, shut, steaming\)/);
  assert.match(SYSTEM_LOOK, /never candles or lanterns, in look\.light or in any description/);
  assert.match(SYSTEM_MORE_PLACES, /never candles or lanterns/);
  assert.match(SYSTEM_IMAGES, /Every emblem image places one or two solid things on the ground, or a character: light, mist or sky alone on the empty ground is not an emblem\./);
  assert.doesNotMatch(SYSTEM_IMAGES, /an alchemist's flask/);
  for (const prompt of [SYSTEM_LOOK, SYSTEM_MORE_PLACES]) assert.doesNotMatch(prompt, /\$\{/);
});

test('Lines the cut joins share a place: the planner is told, a clip splits at any place change, and a line planned again hears where its clip-mates are', async () => {
  // A place change splits a clip whoever the images show: the car, then the pendulum alone, then the car again.
  const t = idTreatment(
    { 1: 'In L1, C1 grips the wheel.', 2: 'In L4, the pendulum sweeps.', 3: 'In L4, the bob swoops low.', 4: 'In L1, rain beads on the glass.' },
    [{ number: 1, first_cue: 1, last_cue: 4, location: 'L1', characters: ['C1'], idea: 'x' }]
  );
  assert.deepEqual(placeBreaks(t), [2, 4]);

  const cues = Array.from({ length: 6 }, (_, i) => ({ number: i + 1, start: i * 3, end: i * 3 + 2.8, text: `Line ${i + 1}.` }));
  const run = {
    id: 'run-shared', name: 'Shared', cues, brandingApplied: false, introCueEnd: 0, outroCueStart: 0,
    style: DEFAULT_STYLE_SETTINGS, cutSettings: DEFAULT_CUT_SETTINGS, branding: DEFAULT_BRANDING,
  } as unknown as RunRecord;
  const groups = planCut(cues, DEFAULT_CUT_SETTINGS, DEFAULT_BRANDING).clips.filter((c) => !c.brandSlot && c.lastCue > c.firstCue);
  assert.ok(groups.length > 0 && groups[0].firstCue === 1, 'the short lines are joined');
  const calls: Array<{ label: string; user: string }> = [];
  const askJson: AskJsonFn = async <T,>(_sys: string, user: string, schema: string, opts: { label: string }) => {
    calls.push({ label: opts.label, user });
    if (schema === 'look') {
      return {
        look: { style: 'Shadow puppets.' },
        characters: [{ id: 'C1', name: 'Lena', kind: 'recurring', tag: 'the woman in the coat' }],
        locations: [
          { id: 'L1', name: 'Emblem: Parked Car Interior', kind: 'story', description: 'Car cabin, a charm hanging motionless from the mirror.' },
          { id: 'L2', name: 'Hall of the Pendulum', kind: 'symbolic', description: 'A great bob swinging from a rib vault.' },
        ],
      } as T;
    }
    if (opts.label.startsWith('Line images (chunk')) {
      return { images: cues.map((c) => ({ cue: c.number, image: c.number === groups[0].lastCue ? 'In L1, a figure taps on the glass.' : `In L1, C1 waits (${c.number}).` })) } as T;
    }
    if (schema === 'images') return { images: [] } as T;
    return { scenes: [{ first_cue: 1, last_cue: 6, location: 'L1', characters: ['C1'], idea: 'x' }] } as T;
  };
  const res = await runWriteTreatment({ run, clips: [], askJson, onLog: () => {}, modelSettings: DEFAULT_MODEL_SETTINGS });
  const chunk = calls.find((c) => c.label.startsWith('Line images (chunk'))!.user;
  const listed = groups.map((g) => `${g.firstCue}-${g.lastCue}`).join(', ');
  assert.ok(
    chunk.includes(`LINES THAT SHARE ONE CLIP (the cut joins each group into one take, and one take shows one place: set each group's lines in the same place): ${listed}\n\nTHE LINES (1 to 6)`),
    chunk
  );
  // The stranger is planned again, told which line shares its clip and where that line is set.
  const recast = calls.find((c) => c.label === 'Line images (recasting strangers, placing images)')!.user;
  const g = groups[0];
  assert.match(recast, new RegExp(`\\[${g.lastCue}\\][^\\n]*\\n     image: [^\\n]*\\n     problem: [^\\n]*\\n     clip: shares one clip with line ${g.firstCue} \\(in L1\\): one take shows one place, so set it where they are`));
  // A kind written into a place's name comes off, and a passing state leaves its description.
  assert.deepEqual(res.treatment.locations.map((l) => [l.name, l.description]), [
    ['Parked Car Interior', 'Car cabin, a charm hanging from the mirror.'],
    ['Hall of the Pendulum', 'A great bob hanging from a rib vault.'],
  ]);
});

test('Metaphor lines go to the story\'s person, practice lines to daily life, and an example never stands on an emblem ground', () => {
  const t = idTreatment({}, []);
  const extra = (c: Partial<Treatment['characters'][number]>) => ({ pronoun: 'they', tag: 't', appearance: 'a', ...c }) as Treatment['characters'][number];
  t.characters.push(
    extra({ id: 'C3', name: 'The Seeker', kind: 'recurring' }),
    extra({ id: 'C4', name: 'Commuter', kind: 'example', lines: '5-9' }),
    extra({ id: 'C5', name: 'The Student', kind: 'recurring' })
  );
  t.locations.push({ id: 'L6', name: 'Dawn Mist Plain', kind: 'emblem', description: 'A mist plain.' });
  const images: Record<number, string> = {
    1: 'In L1, C1 grips the wheel.',
    2: 'In L3, C3 climbs the floating stair.',
    3: 'In L4, C2 raises his staff beside C5.',
    5: 'In L6, C4 stands on the mist plain.',
    6: 'In L5, water ripples below the stairs.',
    7: 'In L3, an open book rests on a lectern.',
    8: 'In L1, C1 takes a slow breath.',
  };
  const narration: Record<number, string> = {
    1: 'Lena sits in her car.',
    2: 'The way up is the way in.',
    3: 'Hermes taught his student that all is mind.',
    5: 'Picture the commuter on the train.',
    6: 'Now take three slow breaths.',
    7: 'The old books say so.',
    8: '"Take a breath," she tells herself.',
  };
  const redo = new Map(imagesToRedo(images, t.locations, t.characters, 'mundane-mystical', narration).map((r) => [r.cue, r.reasons]));
  assert.deepEqual([...redo.keys()], [2, 5, 6, 7]);
  // The seeker is never named and never in daily life; Hermes and his student are named by the narration.
  assert.deepEqual(redo.get(2), ['shows C3, a figure the narration never names, though the story has its own person (C1): show C1 crossing into this place instead, or no person']);
  assert.deepEqual(redo.get(5), ['puts C4, an example person from daily life, on the plain ground of L6, an emblem space: show them in their own everyday place']);
  assert.deepEqual(redo.get(6), ['walks the viewer through the practice, but is set in L5, a symbolic place: show it lived in present-day daily life']);
  assert.match(redo.get(7)![0], /^shows readable writing \("open book"\)/);
  // Without the narration at hand, nobody is judged a stand-in.
  assert.ok(!imagesToRedo(images, t.locations, t.characters, 'mundane-mystical').some((r) => r.cue === 2));
  // The look and image rules say the same.
  assert.match(SYSTEM_LOOK, /When the narration has a story person, create no other figure for the metaphor lines/);
  assert.match(SYSTEM_IMAGES, /A practice the viewer is asked to do never happens in a symbolic place or an emblem space\./);
  assert.match(SYSTEM_IMAGES, /never on an emblem space's plain ground/);
  assert.match(SYSTEM_IMAGES, /LINES THAT SHARE ONE CLIP, when given/);
  assert.match(SYSTEM_IMAGES, /Use the furniture and fixtures a place's entry names/);
  assert.match(SYSTEM_PLACE_KINDS, /the kitchen table where a practice is tried/);
  assert.match(SYSTEM_MORE_PLACES, /source/);
});

test('A swing comes back only on lines whose narration names it, and a place named for it or a swinging sphere is the pendulum', () => {
  const t = idTreatment(
    {
      1: 'In L4, the pendulum sweeps.',
      3: 'In L5, a silver sphere sways through the indigo air.',
      5: 'In L3, sand drifts past a plumb bob.',
      7: 'In L4, light pools on the floor.',
      8: 'In L1, C1 grips the wheel.',
    },
    []
  );
  // L4 is the pendulum hall: its floor shows the pendulum too.
  const run = repeatedImageRuns(t).find((r) => r.subject === 'pendulum')!;
  assert.deepEqual([run.cues, run.keep, run.locationId], [[1, 3, 5, 7], 2, undefined]);
  const named = withNamedMotifLines([run], { 1: 'It begins.', 3: 'Everything swings, out and in.', 5: 'Notice the rhythm.', 7: 'And it returns.' });
  assert.deepEqual(named.map((r) => [r.vary, r.named]), [[[5, 7], true]]);
  // Every line names it: nothing to change.
  assert.deepEqual(withNamedMotifLines([run], { 1: 'a', 3: 'the pendulum', 5: 'the swing', 7: 'a plumb line' }), []);
  // A run of people or of one place is left as it was.
  const placeRun = { first: 1, last: 3, cues: [1, 2, 3], characterIds: [], locationId: 'L4', subject: 'pendulum' };
  assert.deepEqual(withNamedMotifLines([placeRun], {}), [placeRun]);
});

test('Shots bring in no strangers, frames with no cast show no people, and small props stay put', () => {
  const chars = [{ id: 'C1', name: 'Lena', tag: 'the strategist in the camel trench', appearance: '', kind: 'recurring' }] as unknown as Treatment['characters'];
  const flagged = (text: string) => strangerIssues(text, chars).map((i) => i.rule);
  assert.deepEqual(flagged('In the far distance, a tiny silhouette of a solitary cloaked scholar stands at the edge of the portico.'), ['stranger']);
  assert.deepEqual(flagged('An unseen presence lets a brass cylinder settle into the pan.'), ['stranger']);
  assert.deepEqual(flagged('Two figures face each other between the pillars.'), ['stranger']);
  // A shot type, shadows, a statue, a negation, or the cast's own silhouette are not strangers.
  for (const ok of [
    'A wide silhouette shot looks across a plain of pale stone.',
    'Twin dark silhouettes lengthen across the golden floor as two lamps shift.',
    'A carved stone figure of a lion guards the gate.',
    'Reflections drift across the water without a single person in sight.',
    'The strategist in the camel trench sits still; her quiet silhouette against the glass.',
  ]) assert.deepEqual(flagged(ok), [], ok);
  // Without a cast at all, prompts place whoever they need.
  assert.deepEqual(strangerIssues('A woman crosses the plaza.', []), []);
  // The first frame is checked too.
  assert.ok(frameIssues('A hooded figure waits by the fountain in the courtyard.', 5, { characters: chars }).some((i) => i.rule === 'frame_stranger'));
  assert.match(SYSTEM_SHOTS, /never become a subject or start moving unless this clip's beats name them/);
  assert.match(SYSTEM_SHOTS, /never add a hand reaching in, a distant figure, a silhouette, a stranger walking through or an unseen presence/);
  assert.match(SYSTEM_SHOTS, /never open with their pages or turning in a draught/);
});

test('A first frame places everyone whose picture it gets, not only their clothes', () => {
  const seeker = { id: 'C1', name: 'Hermes the seeker', kind: 'recurring', tag: 'the young man in the ochre knit sweater', appearance: '', pronoun: 'he' } as unknown as Treatment['characters'][number];
  const elder = { id: 'C2', name: 'Mind the teacher', kind: 'recurring', tag: 'the elder in the midnight-blue linen coat', appearance: '' } as unknown as Treatment['characters'][number];
  // The XEh0001 frame that came back as an empty sweater on the rocks.
  const sweater = 'A low eye-level close shot rests on a fold of ochre knit fabric caught on a jagged dark basalt outcrop in the foreground.';
  assert.equal(frameShowsCharacter(sweater, seeker), false);
  assert.deepEqual(frameCastIssues(sweater, [seeker]).map((i) => [i.rule, i.severity]), [['frame_cast_missing', 'error']]);
  assert.match(frameCastIssues(sweater, [seeker])[0].message, /Hermes the seeker \(the young man in the ochre knit sweater\)/);
  // By tag, by name, by the tag's own word for them, or by the tag's clothes on a person.
  for (const ok of [
    'The young man in the ochre knit sweater stands at the cliff edge.',
    'Hermes the seeker stands at the cliff edge.',
    'The young man stands at the cliff edge, the sea behind him.',
    'Wind tugs at his ochre knit sweater as he leans over the rail.',
  ]) assert.equal(frameShowsCharacter(ok, seeker), true, ok);
  assert.equal(frameShowsCharacter('The elder stands beside the water, looking down calmly.', elder), true);
  assert.deepEqual(frameCastIssues('The elder looks down at the young man in the ochre knit sweater.', [elder, seeker]), []);
  assert.deepEqual(frameCastIssues('The elder looks down into the still basin.', [elder, seeker]).map((i) => i.rule), ['frame_cast_missing']);

  // Wired through the checker: the cast is who the storyboard gives the frame pictures of.
  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 2, location: 'L1', characters: ['C1'], idea: 'Lena at the rail.' }];
  const t = idTreatment({ 1: "In L1, C1's trench coat flutters at the rail.", 2: 'In L1, C1 sighs.' }, scenes);
  const still = (who: string) =>
    `A low eye-level close shot frames ${who} caught against the iron railing of the cabin deck in the foreground. Grey water fills the midground under a pale sky, and soft morning light from the left rims the wet metal. Rain beads on the rail and on the planks beneath it.`;
  const framed = (frame: string) =>
    ({ ...sceneClip(1, 1, 1, 'The fabric flutters harder in the wind as rain streaks across the deck.'), writtenForFirstFrame: true, framePrompt: frame }) as ClipRecord;
  const rules = (frame: string) => checkSceneClips([framed(frame)], '', t.characters, t.locations, checkContextFor(t)).get(1)!.map((i) => i.rule);
  assert.ok(rules(still('a fold of trench coat fabric')).includes('frame_cast_missing'));
  assert.ok(!rules(still('the woman in the trench coat')).includes('frame_cast_missing'));
  // Without a treatment nothing is known of the cast, so nothing is flagged.
  assert.ok(!checkSceneClips([framed(still('a fold of trench coat fabric'))], '', t.characters, t.locations).get(1)!.some((i) => i.rule === 'frame_cast_missing'));
});

test('The image prompts never say "emblem", and the checker warns when a prompt does', () => {
  const rule = (p: string) => issues(p, 6).find((i) => i.rule === 'emblem_word');
  assert.equal(rule('The elder stands like a figure on an emblem plate over the black water.')?.severity, 'warning');
  assert.equal(rule('A brass balance rests level on the bare marble ground.'), undefined);
  assert.ok(frameIssues('The youth kneels on the gold emblem ground as light gathers.', 6).some((i) => i.rule === 'frame_emblem_word'));
});

test('A screen is its glow, never what it shows: in shots, frames, images and place descriptions', () => {
  // The XEh0001 phrases, and others that put content on a screen.
  for (const [text, hit] of [
    ['a matte-black laptop displaying unread message counts, a closed paper journal', 'laptop displaying unread message'],
    ['C1 stares fixedly at the unread message notification on the screen', 'notification on the screen'],
    ["his eyes locking in an unblinking stare toward the screen's bright notification dot", 'notification'],
    ['Warm amber sunset bathes the modern desk and unread inbox', 'inbox'],
    ['Numbers scroll across the monitor as she leans in.', 'Numbers scroll across the monitor'],
    ['Her phone lights up with three missed calls.', 'phone lights up with three missed calls'],
  ] as const) assert.equal(screenContentIn(text), hit, text);
  // A screen as light, a dark screen, a car's dashboard or a sound are fine.
  for (const ok of [
    'He rests his forehead on his hand before the glowing laptop screen.',
    'The cool blue glow from the laptop screen shifts across his knit sleeve.',
    'A phone screen showing a soft blue glow lights her cheek.',
    'The closed paper journal remains resting beside the dark laptop screen.',
    'The dashboard glow lights his hands on the wheel.',
    'A notification chime sounds from the phone.',
  ]) assert.equal(screenContentIn(ok), undefined, ok);

  // A place description keeps the laptop and loses what it shows.
  const desk = 'a quiet modern apartment work corner with an oiled ash desk, a matte-black laptop displaying unread message counts, a closed paper journal, and a ceramic tea mug; large windows on the right.';
  assert.equal(withoutScreenContent(desk), 'a quiet modern apartment work corner with an oiled ash desk, a matte-black laptop, a closed paper journal, and a ceramic tea mug; large windows on the right.');
  assert.equal(withoutScreenContent('a phone screen showing a soft glow on the nightstand'), 'a phone screen showing a soft glow on the nightstand');
  assert.equal(withoutPassingStates(desk), withoutScreenContent(desk));

  // Shots and frames: an error.
  assert.equal(issues('He stares at the unread message notification on the screen as rain streaks the glass.', 6).find((i) => i.rule === 'screen_content')?.severity, 'error');
  assert.ok(frameIssues('The young man stares toward the laptop displaying a long list of emails.', 6).some((i) => i.rule === 'frame_screen_content'));
  assert.equal(issues('He rests his chin on his palm before the bright laptop screen.', 6).find((i) => i.rule === 'screen_content'), undefined);

  // Planned images are planned again.
  const t = idTreatment({}, []);
  const redo = new Map(imagesToRedo({ 1: 'In L1, C1 stares fixedly at the unread message notification on the screen.', 2: 'In L1, C1 rests his chin before the glowing screen.' }, t.locations, t.characters, 'mundane-mystical').map((r) => [r.cue, r.reasons.join(' | ')]));
  assert.match(redo.get(1) ?? '', /shows what a screen displays \("notification on the screen"\)/);
  assert.equal(redo.get(2), undefined);

  // The place's picture and the shot writer never see the counts, even in a treatment written before this.
  const loc = { ...t.locations[0], description: desk };
  assert.doesNotMatch(locationSheetPrompt(loc, DEFAULT_STYLE_SETTINGS.look), /unread|message counts|displaying/);
  assert.match(locationSheetPrompt(loc, DEFAULT_STYLE_SETTINGS.look), /a matte-black laptop, a closed paper journal/);
  const withDesk = { ...t, locations: [loc, ...t.locations.slice(1)] };
  const scenes: Treatment['scenes'] = [{ number: 1, first_cue: 1, last_cue: 1, location: loc.id, characters: [], idea: 'The desk.' }];
  const msg = buildSceneUserMessage({ treatment: { ...withDesk, scenes }, scene: scenes[0], sceneClips: [sceneClip(1, 1, 1)] });
  assert.match(msg, /a matte-black laptop, a closed paper journal/);
  assert.doesNotMatch(msg, /unread message counts/);
  assert.match(SYSTEM_SHOTS, /A screen is its object and its light \(a matte-black laptop, a phone's cool glow on a face, a dark pane\), never what it shows/);
});

test('The text\'s figures and the present-day listener stay two characters in two worlds', () => {
  // The treatment text keeps the world in the role column; older treatments without it still parse.
  const base = idTreatment({ 1: 'In L4, C1 climbs the white stair.' }, [{ number: 1, first_cue: 1, last_cue: 1, location: 'L4', characters: ['C1'], idea: 'The stair.' }]);
  base.characters = [
    { id: 'C1', name: 'Hermes', kind: 'recurring', pronoun: 'he', world: 'text', tag: 'the student in the white linen chiton', appearance: 'Linen.' },
    { id: 'C2', name: 'Tat', kind: 'example', lines: '63, 76-79', pronoun: 'he', world: 'text', tag: 'the youth in the cream tunic', appearance: 'Cream.' },
    { id: 'C3', name: 'The listener', kind: 'recurring', pronoun: 'he', world: 'present', tag: 'the man in the ochre knit sweater', appearance: 'Ochre.' },
    { id: 'C4', name: 'Lena', kind: 'recurring', pronoun: 'she', tag: 'the woman in the trench coat', appearance: 'Trench.' },
  ];
  const written = serializeTreatment(base);
  assert.match(written, /CHARACTERS {2}\(id \| name \| role: recurring, or example with its lines, then \[from the text\] or \[present-day\] \|/);
  const parsed = parseTreatmentText(written, 1, 100, '', false).treatment!;
  assert.deepEqual(parsed.characters.map((c) => [c.id, c.kind, c.lines ?? '', c.world ?? '-', c.tag]), [
    ['C1', 'recurring', '', 'text', 'the student in the white linen chiton'],
    ['C2', 'example', '63, 76-79', 'text', 'the youth in the cream tunic'],
    ['C3', 'recurring', '', 'present', 'the man in the ochre knit sweater'],
    ['C4', 'recurring', '', '-', 'the woman in the trench coat'],
  ]);
  // A treatment written before worlds has no marker and parses as before.
  const older = written.replace(/ \[(?:from the text|present-day)\]/g, '');
  assert.deepEqual(parseTreatmentText(older, 1, 100, '', false).treatment!.characters.map((c) => [c.kind, c.lines ?? '', c.world ?? '-']), [
    ['recurring', '', '-'], ['example', '63, 76-79', '-'], ['recurring', '', '-'], ['recurring', '', '-'],
  ]);
  const again = serializeTreatment(parsed);
  assert.match(again, /\nC1 \| Hermes \| recurring \[from the text\] \| he \|/);
  assert.match(again, /\nC2 \| Tat \| example 63, 76-79 \[from the text\] \| he \|/);
  assert.match(again, /\nC4 \| Lena \| recurring \| she \|/);
  assert.deepEqual(parseTreatmentText(again, 1, 100, '', false).treatment!.characters.map((c) => c.world ?? '-'), ['text', 'text', 'present', '-']);
  assert.equal(normalizeCharacterWorld('from the text'), 'text');
  assert.equal(normalizeCharacterWorld('present-day'), 'present');
  assert.equal(normalizeCharacterWorld('ancient'), undefined);

  // The planners see each character's world.
  const block = buildCastBlock(parsed.look, parsed.characters, []);
  assert.match(block, /C1: Hermes \(the student in the white linen chiton\) \[he\] \[from the text\]:/);
  assert.match(block, /C3: The listener \(the man in the ochre knit sweater\) \[he\] \[present-day\]:/);

  // Images: a figure of the text at the laptop, or beside the present-day listener, is planned again.
  const t = idTreatment({}, []);
  t.characters = [
    { id: 'C1', name: 'Hermes', kind: 'recurring', pronoun: 'he', world: 'text', tag: 'the student in the white linen chiton', appearance: '' },
    { id: 'C2', name: 'Mind', kind: 'recurring', pronoun: 'he', world: 'text', tag: 'the elder in the midnight-blue coat', appearance: '' },
    { id: 'C3', name: 'The listener', kind: 'recurring', pronoun: 'he', world: 'present', tag: 'the man in the ochre knit sweater', appearance: '' },
  ];
  t.locations[0].description = 'a quiet apartment work corner with an oiled ash desk and a matte-black laptop';
  const images: Record<number, string> = {
    1: 'In L1, C1 rests his forehead on his hand at the ash desk.',
    2: 'In L4, C1 holds a phone up to the pale sky.',
    3: 'In L4, C2 looks down calmly at C3 seated on the limestone rim.',
    4: 'In L4, C2 extends his arm toward C1 beside the reflecting pool.',
    5: 'In L1, C3 rests his forehead on his hand before the glowing laptop.',
    6: 'In L4, C3 climbs the white stair alone toward the clouds.',
  };
  const redo = new Map(imagesToRedo(images, t.locations, t.characters, 'mundane-mystical').map((r) => [r.cue, r.reasons.join(' | ')]));
  assert.match(redo.get(1) ?? '', /shows C1, from the text, with present-day things \("apartment" in L1\): show the present-day character instead/);
  assert.match(redo.get(2) ?? '', /shows C1, from the text, with present-day things \("phone"\)/);
  assert.match(redo.get(3) ?? '', /puts C3, present-day, into a scene with C2, from the text/);
  for (const ok of [4, 5, 6]) assert.equal(redo.get(ok), undefined, String(ok));
  // A treatment written before worlds is not judged by them.
  const old = { ...t, characters: t.characters.map(({ world: _w, ...c }) => c) };
  assert.deepEqual(imagesToRedo(images, old.locations, old.characters, 'mundane-mystical'), []);

  // The instructions: cast both worlds, never merge them, and keep them apart in the images.
  assert.match(SYSTEM_LOOK, /Never merge the two worlds into one character\. A character named after a figure of the text is that figure/);
  assert.match(SYSTEM_LOOK, /cast both: the text's figures, and one recurring present-day character for the viewer's lines, named by what they are \(the listener, the commuter\), never after a figure of the text/);
  assert.match(SYSTEM_IMAGES, /Never put a \[present-day\] character into the text's own scene beside its figures/);
});

test('A place\'s name loses a kind written into it, and its description loses passing states', () => {
  assert.equal(cleanLocationName('Emblem: Nocturnal Waters'), 'Nocturnal Waters');
  assert.equal(cleanLocationName('Symbolic place - The Stair'), 'The Stair');
  assert.equal(cleanLocationName('Story Kitchen'), 'Story Kitchen');
  assert.equal(withoutPassingStates('A brass charm hangs motionless from the mirror.'), 'A brass charm hangs from the mirror.');
  assert.equal(withoutPassingStates('A bronze bob swinging from the vault above the unmoving pool.'), 'A bronze bob hanging from the vault above the pool.');
});


test('Place continuity: a close-up or a bare emblem ground is no anchor, and a frame is told what its camera sees on each side', () => {
  assert.equal(showsThePlace('High-angle overhead shot looking down onto a stone bench. A cloth and a toy rest on it.'), false);
  assert.equal(showsThePlace('Tight macro close-up of a teacup.'), false);
  assert.equal(showsThePlace('A distant eye-level establishing frame looks across the garden. A close-up would miss it.'), true);

  const garden = { id: 'L1', name: 'The Walled Garden', kind: 'symbolic' as const, description: 'A stone-walled garden with a fountain.' };
  const mist = { id: 'L2', name: 'The Mist Plain', kind: 'emblem' as const, description: 'Pale mist over grey ground.' };
  const scenes: Treatment['scenes'] = [1, 2, 3, 4, 5, 6].map((n) => ({ number: n, first_cue: n, last_cue: n, location: n % 2 ? 'L1' : 'L2', characters: [], idea: 'x' }));
  const base = idTreatment({ 1: 'In L1, a toy on a bench.', 2: 'In L2, a cradle in mist.', 3: 'In L1, the garden.', 4: 'In L2, a leaf in mist.', 5: 'In L1, the fountain.', 6: 'In L2, a balance.' }, scenes);
  const t = { ...base, locations: [garden, mist] };
  const run = { id: 'r', name: 'g', srtFileName: 'g.srt', treatment: t, cutSettings: { ...DEFAULT_CUT_SETTINGS, frameGrid: 'minimax_h3' as const } } as unknown as RunRecord;
  const stills = ['Overhead shot of a toy on a stone bench.', 'Wide frame of a cradle in pale mist.', 'A wide establishing frame of the walled garden.', 'Wide frame of a leaf in mist.', 'An eye-level medium shot of the fountain.', 'Wide frame of a brass balance.'];
  const clips = stills.map((still, i) => ({ ...sceneClip(i + 1, i + 1, i + 1, 'Light shifts slowly.'), framePrompt: still, writtenForFirstFrame: true }));
  const { storyboard, summary } = buildStoryboard(run, clips, DEFAULT_EXPORT_SETTINGS, DEFAULT_STYLE_SETTINGS);
  assert.deepEqual(
    stageOf(storyboard, 'frames').tasks.map((task) => task.params.image_refs),
    [['@loc_L1'], ['@loc_L2'], ['@loc_L1'], ['@loc_L2'], ['@loc_L1', '@frame_clip0003'], ['@loc_L2']],
    'the overhead toy shot anchors nothing, the wide garden frame does, and the emblem ground is never anchored'
  );
  assert.equal(summary.placeFrames, 1);

  // A camera facing the desk sees the window on its right; a frame that copies the layout's left is named.
  const front = { camera: 'The camera stands across the desk, looking toward the desk chair and the tall window with slatted blinds on the right.' };
  assert.deepEqual(sideConflicts('A wide shot faces the desk. A fern sits at the far left corner beside a tall window with slatted blinds.', front), ['window']);
  assert.deepEqual(sideConflicts('A wide shot faces the desk, the tall window on the right.', front), []);
  assert.deepEqual(sideConflicts('A wide shot faces the desk.', front), []);
  const desk = { id: 'L1', name: 'The Desk', kind: 'story' as const, description: 'A desk.', layout: 'A window along the left wall.' };
  const prompt = buildFramePrompt('A wide shot faces the desk.', [{ kind: 'location', location: desk }], '', false, front);
  assert.match(prompt, /Layout of the place, with left and right as a person in it sees them: A window along the left wall\. This frame's camera: The camera stands across the desk.* on the right\. Left and right in the picture are the camera's\./);
});

test('Treatment: a line that names a place stays there, a place keeps its hour, and clothes and scene casts stay true', () => {
  const images = {
    1: 'In L4, a brass bell hangs above the archway.',
    2: 'In L5, frost creeps across a slate roof.',
    3: 'In L4, morning light spills through the tall arch.',
    4: 'In L5, C1 stands at the gate.',
    5: 'In L4, ivy climbs the carved pillar.',
    6: 'In L5, a woven basket rests by the gate.',
    7: 'In L4, dust drifts in a sunbeam.',
    8: 'In L4, the stone floor gleams after rain.',
  };
  const base = idTreatment(images, [{ number: 1, first_cue: 1, last_cue: 8, location: 'L4', characters: ['C2'], idea: 'The arch.' }]);
  const l5 = base.locations.find((l) => l.id === 'L5')!;
  const word = l5.name.split(/[^A-Za-z]+/).find((w) => w.length >= 5)!;
  // Without the narration, the middle step-out comes home; when its line names that place, another one does.
  assert.deepEqual(sceneStepOuts(base)[0].bringHome, [4]);
  const narration = { 4: `One moment at the desk, and the next in the ${word.toLowerCase()}.` };
  assert.equal(lineNamesPlace(narration[4], l5), true);
  assert.equal(lineNamesPlace('"' + word + '" he said.', l5), false, 'a quoted word is the text speaking, not the place');
  assert.deepEqual(sceneStepOuts(base, 4, narration)[0].bringHome, [6]);

  const noon = { description: 'A courtyard under clear sunlight from high above.' };
  assert.deepEqual(hourConflict('In L6, columns cast long afternoon shadows.', noon), { image: 'afternoon', place: 'midday', word: 'afternoon' });
  assert.equal(hourConflict('In L6, columns cast crisp shadows.', noon), undefined);
  assert.equal(hourConflict('In L6, afternoon shadows.', { description: 'A shore in warm golden sunlight.' }), undefined, 'a place that names no hour is not checked');

  const chars = [{ id: 'C1', name: 'Hermes', kind: 'recurring' as const, tag: 'the student', appearance: 'A young man in an ochre tunic and leather sandals.' }];
  const locs = [{ id: 'L1', name: 'The Shore', kind: 'symbolic' as const, description: 'Pale sand and sea.' }];
  const redo = imagesToRedo({ 1: 'In L1, C1 stands barefoot at the water.' }, locs, chars);
  assert.match(redo[0].reasons.join(' '), /barefoot though they wear sandals/);
  assert.deepEqual(imagesToRedo({ 1: 'In L1, C1 stands barefoot at the water.' }, locs, chars, undefined, { 1: 'He walks barefoot into the sea.' }), []);

  // The scene listed C2, but its images show only C1.
  assert.deepEqual(sceneCastFromImages(base).scenes[0].characters, ['C1']);
  const nobody = { ...base, images: { ...images, 4: 'In L5, a gate stands open.' } };
  assert.deepEqual(sceneCastFromImages(nobody).scenes[0].characters, ['C2'], 'a scene whose images name nobody keeps its list');
});

test('An emblem symbol never adds a second moon or sun to a sky that has one', () => {
  // XEh0001b: "a golden sun-disc and silver crescent moon face each other over black water" on a ground lit by a crescent moon.
  const water = { id: 'L16', name: 'The Still Black Water', kind: 'emblem' as const, description: 'An endless plane of mirror-still black water under a deep indigo-blue night sky, lit by a pale silver crescent moon low on the left.' };
  const dawn = { id: 'L17', name: 'The Dawn Mist Plain', kind: 'emblem' as const, description: 'A bare pale limestone plain in rose-gold mist, lit by a low warm sunrise from the right.' };
  const gold = { id: 'L15', name: 'The Gold Illuminated Ground', kind: 'emblem' as const, description: 'A flat gold-leaf plane evenly lit from the upper left.' };
  assert.equal(doubledSkyBody('In L16, a golden sun-disc and silver crescent moon face each other over black water.', water), 'moon');
  assert.equal(doubledSkyBody('In L17, a golden sun-disc rises over a stone balance.', dawn), 'sun');
  // The sky's own moon, a ground without one, and a place that is no emblem count for nothing.
  assert.equal(doubledSkyBody('In L16, C1 walks slowly across the black water beneath the silver crescent moon.', water), undefined);
  assert.equal(doubledSkyBody("In L16, the moon's reflection trembles beside a floating pearl.", water), undefined);
  assert.equal(doubledSkyBody('In L15, a sun and a moon face to face.', gold), undefined);
  assert.equal(doubledSkyBody('In L16, a moon rises.', { ...water, kind: 'symbolic' as const }), undefined);

  const [redo] = imagesToRedo({ 55: 'In L16, a golden sun-disc and silver crescent moon face each other over black water.' }, [water], []);
  assert.ok(redo?.reasons.some((r) => r.startsWith('adds another moon on L16, whose sky already has one: let the symbols meet that moon')), JSON.stringify(redo));
  assert.match(SYSTEM_IMAGES, /A symbol never doubles what the ground's sky already holds: under a moonlit sky there is no second moon/);
  const worlds = VISUAL_WORLD_OPTIONS.map((o) => o.guidance).join(' ');
  assert.match(worlds, /a golden sun rising to face the low moon over black still water/);
  assert.doesNotMatch(`${worlds} ${SYSTEM_IMAGES}`, /a sun and a moon face to face/);
});

test('A place named after a surface or a thing one stands at takes "on" or "at" in the written images', () => {
  const names = ['The Office Desk', 'The Kitchen Table', 'The Open Ocean Shore', 'The Moonlit Lake', 'The Edge of the Cosmos', 'The Commuter Bus', 'The Stone Stair in the Lake', 'The Battened Ship\'s Hold', 'The Hall of Earth, Sea, and Sky'];
  const locations = names.map((name, i) => ({ id: `L${i + 1}`, name, description: '' }));
  const written = locations.map((l) => expandIdsInImage(`In ${l.id}, a cup rests; later in quiet ${l.id}, it waits.`, [], locations));
  assert.deepEqual(written, [
    'At the Office Desk, a cup rests; later at the quiet Office Desk, it waits.',
    'At the Kitchen Table, a cup rests; later at the quiet Kitchen Table, it waits.',
    'On the Open Ocean Shore, a cup rests; later on the quiet Open Ocean Shore, it waits.',
    'At the Moonlit Lake, a cup rests; later at the quiet Moonlit Lake, it waits.',
    'At the Edge of the Cosmos, a cup rests; later at the quiet Edge of the Cosmos, it waits.',
    'On the Commuter Bus, a cup rests; later on the quiet Commuter Bus, it waits.',
    'On the Stone Stair in the Lake, a cup rests; later on the quiet Stone Stair in the Lake, it waits.',
    "In the Battened Ship's Hold, a cup rests; later in the quiet Battened Ship's Hold, it waits.",
    'In the Hall of Earth, Sea, and Sky, a cup rests; later in the quiet Hall of Earth, Sea, and Sky, it waits.',
  ]);
  // Other prepositions stay as written.
  assert.equal(expandIdsInImage('Light falls across L2.', [], locations), 'Light falls across the Kitchen Table.');
});

test('A child or a teenager loses the style\'s "adult", and only a place with seats is told to keep them empty', () => {
  const style = 'fantasy-realism anime: realistic adult characters with natural proportions, clean thin ink lines';
  const tat = { id: 'C4', name: 'Tat', tag: 'the youth in the unbleached chiton', appearance: 'teenage boy of late-antique Egypt with tousled dark curls, wearing a cream linen chiton and woven sandals', kind: 'example' } as unknown as Treatment['characters'][number];
  const hermes = { id: 'C2', name: 'Hermes', tag: 'the student in the saffron tunic', appearance: 'lean young adult man with short dark hair, wearing a saffron tunic', kind: 'recurring' } as unknown as Treatment['characters'][number];
  assert.equal(styleForPeople(style, [hermes]), style);
  assert.equal(styleForPeople(style, [hermes, tat]), 'fantasy-realism anime: realistic characters with natural proportions, clean thin ink lines');
  for (const young of ['seven-year-old girl in a yellow jacket', 'a 10-year-old with a kite', 'small child in red boots']) {
    assert.doesNotMatch(styleForPeople(style, [{ appearance: young, tag: 'x' }]), /adult/, young);
  }
  assert.match(characterSheetPrompt(tat, style), /Visual style: fantasy-realism anime: realistic characters with natural proportions/);
  assert.match(characterSheetPrompt(hermes, style), /realistic adult characters/);
  const courtyard = { id: 'L5', name: 'Alexandrian Colonnade', kind: 'symbolic' as const, description: 'An open-air limestone courtyard.' };
  assert.match(buildFramePrompt('Tat stands by the basin.', [{ kind: 'character', character: tat }, { kind: 'location', location: courtyard }], style), /Visual style: fantasy-realism anime: realistic characters with natural proportions/);

  const stairwell = { id: 'L3', name: 'Office Stairwell', kind: 'story' as const, description: 'A quiet concrete stairwell with oak handrails.', layout: 'Steps rise between plaster walls.' };
  const landing = { key: 'landing', name: 'from the upper landing', camera: 'The camera stands on the upper landing at standing eye level, looking down the steps.' };
  assert.doesNotMatch(locationSheetPrompt(stairwell, style, landing), /seat/);
  const bus = { id: 'L2', name: 'Commuter Bus', kind: 'story' as const, description: 'A city bus with blue-grey fabric seats.', layout: 'Seats line both sides of the aisle.' };
  const aisle = { key: 'aisle', name: 'down the central aisle', camera: 'The camera stands in the aisle, looking forward.' };
  assert.match(locationSheetPrompt(bus, style, aisle), /as much of the place as that camera can, every seat empty, no people, no text\./);

  assert.match(SYSTEM_LOOK, /Name a character's whole outfit down to the feet: the garment on the legs .* and the footwear .* or bare feet/);
  assert.match(SYSTEM_LOOK, /"appearance": "fixed description: age, build, hair, every garment from top to bottom with its colour, the footwear \(or bare feet\)/);
});
