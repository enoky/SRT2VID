import { planNarrative } from './narrative';
import { checkDirected, writeDirected } from './directedShots';
import { SYSTEM_IMAGES, SYSTEM_LOOK, SYSTEM_MORE_PLACES, SYSTEM_PLACE_KINDS, SYSTEM_PLACE_LAYOUTS, SYSTEM_SCENES, forVideoModel, shotsSystemPrompt } from '../constants';
import type {
  AskJsonFn,
  ClipRecord,
  CutClipPlan,
  CreativeDirectionSettings,
  FrameGridId,
  ModelSettings,
  RunRecord,
  SrtCue,
  Treatment,
  TreatmentCharacter,
  TreatmentLocation,
  TreatmentLook,
  TreatmentScene,
} from '../types';
import {
  analyzeVisualVariety,
  checkSceneClips,
  overlayRunVarietyIssues,
  targetWords,
  withoutDoubledWords,
} from '../utils/checker';
import { withExactTags } from '../utils/clipCharacters';
import { isBetterVersion, isRepairable, tidyWrittenText } from '../utils/repair';
import { buildClipRecordsFromCut, paragraphStarts, planCut } from '../utils/cut';
import {
  buildCastBlock,
  checkContextFor,
  buildCreativeDirectionBlock,
  imagesToRedo,
  crowdedPlaces,
  cleanLocationName,
  withoutPassingStates,
  normalizeCharacterWorld,
  fullPlacesBlock,
  minMysticalPlaces,
  mysticalPlaceCount,
  placeShareGuard,
  resolveImagePlaces,
  symbolicPlaceTally,
  withSameAs,
  buildWhereaboutsBlock,
  buildSceneUserMessage,
  getStoryCues,
  groupClipsByScene,
  normalizeCharacterKind,
  normalizeCharacterPronoun,
  normalizeLocationKind,
  isMysticalKind,
  normalizeViewKey,
  needsLayout,
  normalizeViews,
  fixedThingsOnly,
  clipSettingViews,
  placeBreaks,
  placeShareWarnings,
  placeHopWarnings,
  locationKindNote,
  sceneStepOuts,
  namesAgesOfLife,
  stepOutWarnings,
  sceneCastFromImages,
  poseTagWarnings,
  standInWarnings,
  reconcileSceneCast,
  repeatedImageRuns,
  withNamedMotifLines,
  repairScenes,
  resolveCreativeDirection,
  sceneSettingIds,
  shotsAlreadyShown,
  recentOpenings,
  withFirstNamedCues,
  type PlacedImages,
  type RawSceneInput,
} from '../utils/treatment';
import { isAbortError, SpendingCapError } from './geminiClient';

export async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal
): Promise<{ stoppedByCap: boolean; aborted: boolean }> {
  const limit = Math.max(1, Math.min(16, Math.floor(concurrency || 4)));
  let nextIndex = 0;
  let stoppedByCap = false;
  let aborted = false;

  async function runner() {
    while (true) {
      if (signal?.aborted) {
        aborted = true;
        return;
      }
      if (stoppedByCap) return;
      const idx = nextIndex++;
      if (idx >= items.length) return;
      try {
        await worker(items[idx], idx);
      } catch (err: unknown) {
        if (err instanceof SpendingCapError) {
          stoppedByCap = true;
          return;
        }
        if (isAbortError(err) || signal?.aborted) {
          aborted = true;
          return;
        }
        throw err;
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runner());
  await Promise.all(workers);
  return { stoppedByCap, aborted };
}

interface LookResponse {
  title?: string;
  look?: Partial<TreatmentLook>;
  characters?: Array<{
    id?: string;
    name?: string;
    kind?: string;
    lines?: string;
    pronoun?: string;
    world?: string;
    tag?: string;
    appearance?: string;
  }>;
  locations?: Array<{
    id?: string;
    kind?: string;
    name?: string;
    description?: string;
    sameAs?: string;
  }>;
}

interface ImagesResponse {
  images?: Array<{ cue?: number | string; image?: string }>;
}

interface ScenesResponse {
  scenes?: RawSceneInput[];
}

interface ShotsResponse {
  shots?: Array<{ clip?: number | string; prompt?: string; frame?: string; view?: string }>;
}

interface WrittenShot {
  prompt: string;
  /** The first frame's still description; '' when first frames are off or the model left it out. */
  frame: string;
  /** The key of the view the frame is seen from, as the model gave it; '' when none. */
  view: string;
}

/**
 * The shots of a response for the clips asked, by clip number, with the certain fixes made (tidyWrittenText:
 * quotation marks, quality buzzwords, a word written twice, an "Audio:" sentence on a silent run) and each
 * paraphrased tag ("the elder in the dark-blue linen coat") put back word for word.
 */
function readShots(res: ShotsResponse, wanted: (clip: number) => boolean, characters: TreatmentCharacter[] = [], sound = false): Map<number, WrittenShot> {
  const tidy = (text: string | undefined, keepAudio: boolean) => withExactTags(tidyWrittenText(text, { keepAudio }), characters);
  const shots = new Map<number, WrittenShot>();
  for (const item of res.shots || []) {
    const num = typeof item.clip === 'number' ? Math.trunc(item.clip) : parseInt(String(item.clip), 10);
    if (wanted(num)) shots.set(num, { prompt: tidy(item.prompt, sound), frame: tidy(item.frame, false), view: normalizeViewKey(item.view) });
  }
  return shots;
}

/**
 * Marks how a clip was written: for reference pictures, and as a first frame plus a motion from it, seen from
 * one of its setting's views (a key the setting does not have is dropped).
 */
function markWritten(clip: ClipRecord, shot: WrittenShot, treatment: Treatment, appearanceFromReferences?: boolean, firstFrames?: boolean): void {
  clip.writtenForReferences = Boolean(appearanceFromReferences);
  clip.writtenForFirstFrame = Boolean(firstFrames);
  clip.framePrompt = firstFrames ? shot.frame : undefined;
  clip.view = firstFrames && shot.view && clipSettingViews(clip, treatment).some((v) => v.key === shot.view) ? shot.view : undefined;
}

export interface WriteTreatmentResult {
  treatment: Treatment;
  clips: ClipRecord[];
  cutSummary: RunRecord['cutSummary'];
  recutHappened: boolean;
}

/** The most story cues one treatment call plans; a longer narration is split into balanced chunks. */
export const TREATMENT_CHUNK_MAX = 120;
/** Narration lines and images from before a chunk that its images call sees, for context. */
const STORY_CONTEXT_LINES = 30;
const STORY_CONTEXT_IMAGES = 5;

/**
 * Splits items into the fewest chunks of at most max, as even as can be: 110 stays one chunk, 130 is
 * 65 + 65 (never 120 + 10, which would leave a short tail planned with almost no story around it).
 */
export function balancedChunks<T>(items: T[], max: number): T[][] {
  if (items.length === 0) return [];
  const count = Math.ceil(items.length / Math.max(1, max));
  const base = Math.floor(items.length / count);
  const extra = items.length % count;
  const chunks: T[][] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const size = base + (i < extra ? 1 : 0);
    chunks.push(items.slice(at, at + size));
    at += size;
  }
  return chunks;
}

interface PlaceKindsResponse {
  locations?: Array<{ id?: string; kind?: string }>;
}

interface MorePlacesResponse {
  locations?: Array<{ id?: string; name?: string; kind?: string; description?: string }>;
}

interface PlaceLayoutsResponse {
  places?: Array<{ id?: string; layout?: string; views?: unknown }>;
}

/**
 * Gives each story place without one a layout (where its fixed things are) and two or three fixed camera views, and
 * each symbolic place without one a layout alone, in place. One small call; if it fails, the places keep their
 * descriptions alone.
 */
export async function withPlaceLayouts(params: {
  locations: TreatmentLocation[];
  characters: TreatmentCharacter[];
  numberedNarration: string;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { locations, characters, numberedNarration, askJson, onLog, signal } = params;
  const places = locations.filter(needsLayout);
  if (places.length === 0) return;
  const byIdAll = new Map(locations.map((l) => [l.id.toUpperCase(), l]));
  const listOf = (kind: 'story' | 'symbolic') =>
    places
      .filter((l) => l.kind === kind)
      .map((l) => `${l.id}: ${l.name}: ${l.description}${l.sameAs ? ` (the same place as ${l.sameAs}: give it the same layout, which holds no weather or light)` : ''}`)
      .join('\n');
  const story = listOf('story');
  const symbolic = listOf('symbolic');
  const cast = characters.map((c) => `${c.id}: ${c.name} (${c.tag})`).join('\n');
  const user = [
    story ? `STORY PLACES (a layout and views each)\n${story}` : '',
    symbolic ? `SYMBOLIC PLACES (a layout each, no views)\n${symbolic}` : '',
    `CAST\n${cast || 'none'}`,
    `THE NARRATION:\n${numberedNarration}`,
    `Give every ${story && symbolic ? 'place' : story ? 'story place' : 'symbolic place'} its layout${story ? ' (and every story place its views)' : ''} now.`,
  ]
    .filter(Boolean)
    .join('\n\n');
  let res: PlaceLayoutsResponse;
  try {
    res = await askJson<PlaceLayoutsResponse>(SYSTEM_PLACE_LAYOUTS, user, 'layouts', {
      maxOutputTokens: 6000,
      temperature: 0.3,
      thinking: 'minimal',
      label: 'Place layouts',
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof SpendingCapError || isAbortError(err) || signal?.aborted) throw err;
    onLog('warn', `Could not lay out the story places: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const byId = new Map((res.places || []).map((p) => [String(p.id || '').trim().toUpperCase(), p]));
  const done: string[] = [];
  for (const place of places) {
    const answer = byId.get(place.id.toUpperCase());
    const layout = fixedThingsOnly(String(answer?.layout || ''));
    // A symbolic place has no views: its one picture is the only camera the image model keeps.
    const views = place.kind === 'story' ? normalizeViews(answer?.views).map((v) => ({ ...v, camera: fixedThingsOnly(v.camera) })) : [];
    if (layout) place.layout = layout;
    if (views.length > 0) place.views = views;
    if (layout || views.length > 0) done.push(`${place.id} (${views.map((v) => v.key).join(', ') || 'no views'})`);
  }
  // Another visit to a place has that place's fixed things where they are.
  for (const place of places) {
    const original = place.sameAs ? byIdAll.get(place.sameAs.toUpperCase()) : undefined;
    if (original?.layout?.trim()) place.layout = original.layout;
  }
  onLog('info', `place layouts: ${done.join('; ') || 'none given'}`);
}

/**
 * The locations with a kind each, story, symbolic or emblem. When the look gave every location one, they are kept;
 * otherwise one small call sorts the ones without. If that call fails, they stay without a kind.
 */
async function withLocationKinds(params: {
  locations: TreatmentLocation[];
  numberedNarration: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
}): Promise<TreatmentLocation[]> {
  const { locations, numberedNarration, askJson, onLog, signal } = params;
  if (locations.length === 0 || locations.every((l) => l.kind)) return locations;
  const list = locations.map((l) => `${l.id}: ${l.name}: ${l.description}`).join('\n');
  const user = `LOCATIONS\n${list}\n\nTHE NARRATION:\n${numberedNarration}\n\nGive every location its kind now.`;
  let res: PlaceKindsResponse;
  try {
    res = await askJson<PlaceKindsResponse>(SYSTEM_PLACE_KINDS, user, 'places', {
      maxOutputTokens: 4000,
      temperature: 0.2,
      thinking: 'minimal',
      label: 'Story and symbolic places',
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof SpendingCapError || isAbortError(err) || signal?.aborted) throw err;
    onLog('warn', `Could not sort the locations into story and symbolic places: ${err instanceof Error ? err.message : String(err)}`);
    return locations;
  }
  const kinds = new Map(
    (res.locations || []).map((e) => [String(e.id || '').trim().toUpperCase(), normalizeLocationKind(e.kind)])
  );
  const sorted = locations.map((l) => {
    const kind = l.kind ?? kinds.get(l.id.toUpperCase());
    return kind ? { ...l, kind } : l;
  });
  const ids = (kind: string) => sorted.filter((l) => l.kind === kind).map((l) => l.id).join(', ') || 'none';
  const unsorted = sorted.filter((l) => !l.kind).map((l) => l.id);
  onLog(
    'info',
    `places: story ${ids('story')}; symbolic ${ids('symbolic')}; emblem ${ids('emblem')}${unsorted.length > 0 ? `; no kind given for ${unsorted.join(', ')}` : ''}`
  );
  return sorted;
}

/** The lines the cut joins into one clip, as [first, last]: the run's own cut when its prompts are kept, else the cut the run would get. */
function sharedClipGroups(run: RunRecord, clips: ClipRecord[]): Array<[number, number]> {
  const keepsCut = clips.some((c) => c.source !== 'brand' && c.prompt.trim().length > 0);
  const plan: CutClipPlan[] = keepsCut ? clips : planCut(run.cues, run.cutSettings, run.branding).clips;
  return plan.filter((c) => !c.brandSlot && c.lastCue > c.firstCue).map((c) => [c.firstCue, c.lastCue]);
}

/**
 * For a line being planned again: the other lines of its clip and where they are set, since one take shows one place
 * ("shares one clip with line 19 (in L10)"). Empty when the line has a clip of its own.
 */
function clipMateNote(cue: number, groups: Array<[number, number]>, images: Record<number, string>, moving?: Set<number>): string {
  const group = groups.find(([a, b]) => cue >= a && cue <= b);
  if (!group) return '';
  const mates: string[] = [];
  for (let c = group[0]; c <= group[1]; c++) {
    if (c === cue || !images[c]) continue;
    const id = images[c].match(/\bL\d+\b/i)?.[0];
    mates.push(`line ${c}${moving?.has(c) ? ' (also planned again)' : id ? ` (in ${id})` : ' (in no place)'}`);
  }
  return mates.length > 0 ? `shares one clip with ${mates.join(' and ')}: one take shows one place, so set it where they are` : '';
}

/** Whether a creative direction gives the essay's metaphors symbolic places of their own: a strictly grounded one carries them with real places. */
function wantsSymbolicPlaces(direction: CreativeDirectionSettings): boolean {
  return direction.metaphorBoldness !== 'strictly-grounded';
}

/**
 * The locations with symbolic places or emblem spaces added when the look made fewer than the narration needs
 * (minMysticalPlaces): each hosts at most about one image in eight, so with too few every one fills up and its one
 * landmark returns a dozen times. One small call adds the missing ones; if it fails, the locations stay as they are.
 */
async function withEnoughPlaces(params: {
  locations: TreatmentLocation[];
  look: TreatmentLook;
  lineCount: number;
  numberedNarration: string;
  direction: CreativeDirectionSettings;
  directionBlock: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
}): Promise<TreatmentLocation[]> {
  const { locations, look, lineCount, numberedNarration, direction, directionBlock, modelSettings, askJson, onLog, signal } = params;
  const need = wantsSymbolicPlaces(direction) ? minMysticalPlaces(lineCount) : 0;
  const have = mysticalPlaceCount(locations);
  if (have >= need) return locations;
  const missing = need - have;
  const emblemsHave = locations.filter((l) => l.kind === 'emblem' && !l.sameAs).length;
  const emblems = direction.metaphorBoldness === 'grounded-and-symbolic' ? Math.min(missing, Math.max(0, 2 - emblemsHave)) : 0;
  const next = Math.max(0, ...locations.map((l) => Number(l.id.match(/^L(\d+)$/i)?.[1] ?? 0))) + 1;
  const cap = Math.max(1, Math.floor(lineCount / 8));
  const kindNote = (l: TreatmentLocation) => (l.kind === 'story' ? ' [story place]' : l.kind === 'emblem' ? ' [emblem space]' : l.kind === 'symbolic' ? ' [symbolic place]' : '');
  const list = locations.map((l) => `- ${l.id} (${l.name})${kindNote(l)}: ${l.description}`).join('\n');
  const asked =
    emblems > 0
      ? `${emblems} emblem space${emblems === 1 ? '' : 's'}${missing > emblems ? ` and ${missing - emblems} symbolic place${missing - emblems === 1 ? '' : 's'}` : ''}`
      : `all symbolic places`;
  const user = `${directionBlock}\n\nTHE LOOK\nStyle: ${look.style}\nPalette: ${look.palette}\nLight: ${look.light}\n\nTHE LOCATIONS SO FAR (repeat none of them or their landmarks):\n${list}\n\nTHE NARRATION, ${lineCount} lines, numbered:\n${numberedNarration}\n\nEach symbolic place or emblem space hosts at most about ${cap} of the ${lineCount} lines' images, but the list has only ${have}, and the narration needs at least ${need}. Add ${missing} new location${missing === 1 ? '' : 's'}, numbered from L${next}: ${asked}, each carrying metaphors or principles of the narration that the places listed do not.`;
  let res: MorePlacesResponse;
  try {
    res = await askJson<MorePlacesResponse>(SYSTEM_MORE_PLACES, user, 'moreplaces', {
      maxOutputTokens: 8000,
      temperature: 0.7,
      thinking: modelSettings.treatmentThinking,
      label: 'More symbolic places',
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof SpendingCapError || isAbortError(err) || signal?.aborted) throw err;
    onLog('warn', `The look made ${have} symbolic places and emblem spaces of the ${need} the narration needs, and adding more failed, so they will fill up: ${err instanceof Error ? err.message : String(err)}`);
    return locations;
  }
  const added: TreatmentLocation[] = (res.locations || [])
    .map((l) => ({ name: cleanLocationName(l.name || ''), description: withoutPassingStates((l.description || '').trim()), kind: normalizeLocationKind(l.kind) }))
    .filter((l) => l.name && l.description)
    .slice(0, missing)
    .map((l, i) => ({ id: `L${next + i}`, name: l.name, description: l.description, kind: l.kind === 'emblem' ? 'emblem' : 'symbolic' }));
  const short = need - have - added.length;
  onLog(
    short > 0 ? 'warn' : 'info',
    `places: the look made ${have} symbolic places and emblem spaces of the ${need} the narration needs; added ${added.map((l) => `${l.id} (${l.name})`).join(', ') || 'none'}${short > 0 ? `, still ${short} short` : ''}`
  );
  return [...locations, ...added];
}

export async function runWriteTreatment(params: {
  run: RunRecord;
  clips: ClipRecord[];
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  onCheckpoint?: (draft: import('../types').NarrativeDraft) => Promise<void>;
  onProgress?: (detail: string) => void;
  signal?: AbortSignal;
}): Promise<WriteTreatmentResult> {
  const { run, clips, modelSettings, askJson, onLog, onProgress, signal } = params;
  if (run.cutSettings.frameGrid === 'minimax_h3' && run.cutSettings.h3Director === 'narrative') return planNarrative(params);
  const storyCues = getStoryCues(run.cues, run.brandingApplied, run.introCueEnd, run.outroCueStart);
  // The planners are told which video model renders the run's clips.
  const grid = run.cutSettings.frameGrid;
  const systemLook = forVideoModel(SYSTEM_LOOK, grid);
  const systemImages = forVideoModel(SYSTEM_IMAGES, grid);
  const systemScenes = forVideoModel(SYSTEM_SCENES, grid);

  if (storyCues.length === 0) {
    throw new Error('There are no story cues to plan. Check your SRT file or branding line counts.');
  }

  // Stage 6a: The Look
  onProgress?.('Planning the look, cast, and locations…');
  const direction = resolveCreativeDirection(run.style);
  const directionBlock = buildCreativeDirectionBlock(direction);
  const numberedNarration = storyCues.map((c) => `[${c.number}] ${c.text}`).join('\n');
  const placesNeeded = wantsSymbolicPlaces(direction) ? minMysticalPlaces(storyCues.length) : 0;
  const placesBlock =
    placesNeeded > 0
      ? `\n\nTHE PLACES NEEDED: the narration has ${storyCues.length} lines, and each symbolic place or emblem space hosts at most about ${Math.floor(storyCues.length / 8)} of their images (one in eight), so make at least ${placesNeeded} symbolic places and emblem spaces together, each with its own landmark.`
      : '';
  let lookUser = `${directionBlock}\n\nThe narration, ${storyCues.length} cues, numbered:\n\n${numberedNarration}${placesBlock}\n\nWrite the look, characters and locations now.`;
  const fixedLook = run.style.look.trim();
  if (fixedLook) {
    lookUser += `\n\nTHE STYLE IS FIXED: ${fixedLook}. Use it as look.style, choose the palette, camera, light and texture to suit it, and design characters and locations that read clearly in this style.`;
  }

  const lookRaw = await askJson<LookResponse>(systemLook, lookUser, 'look', {
    maxOutputTokens: 24000,
    temperature: 0.7,
    thinking: modelSettings.treatmentThinking,
    label: 'The look',
    signal,
  });

  const look: TreatmentLook = {
    style: fixedLook || lookRaw.look?.style?.trim() || 'Muted atmospheric documentary visual style.',
    palette: lookRaw.look?.palette?.trim() || 'Muted slate, warm ochre, deep indigo, soft window-light gold.',
    camera: lookRaw.look?.camera?.trim() || 'Measured medium and close compositions with deliberate single camera moves.',
    light: lookRaw.look?.light?.trim() || 'One directional source per shot: low sun through a window, or cool moonlight.',
    texture: lookRaw.look?.texture?.trim() || 'Soft grain and hand-finished tonal shading.',
  };

  const draftCharacters: TreatmentCharacter[] = (lookRaw.characters || []).map((c, idx) => {
    const kind = normalizeCharacterKind(c.kind);
    return {
      id: (c.id || `C${idx + 1}`).trim(),
      name: (c.name || `Character ${idx + 1}`).trim(),
      kind,
      ...(kind === 'example' && c.lines ? { lines: String(c.lines).trim() } : {}),
      ...(normalizeCharacterPronoun(c.pronoun) ? { pronoun: normalizeCharacterPronoun(c.pronoun) } : {}),
      ...(normalizeCharacterWorld(c.world) ? { world: normalizeCharacterWorld(c.world) } : {}),
      tag: (c.tag || c.name || `figure ${idx + 1}`).trim(),
      appearance: withoutDoubledWords((c.appearance || '').trim()),
    };
  });
  // Characters the narration introduces by name stay off screen until that line.
  const characters = withFirstNamedCues(
    draftCharacters,
    storyCues.map((c) => ({ number: c.number, text: c.text }))
  );

  const draftLocations: TreatmentLocation[] = withSameAs(
    (lookRaw.locations || []).map((l, idx) => ({
      id: (l.id || `L${idx + 1}`).trim(),
      name: cleanLocationName(l.name || `Location ${idx + 1}`),
      description: withoutPassingStates((l.description || '').trim()),
      ...(normalizeLocationKind(l.kind) ? { kind: normalizeLocationKind(l.kind) } : {}),
      ...(typeof l.sameAs === 'string' && l.sameAs.trim() ? { sameAs: l.sameAs.trim() } : {}),
    }))
  );

  // Story places are kept to the story's own events; the look sometimes leaves the kinds out.
  const sortedLocations = await withLocationKinds({
    locations: draftLocations,
    numberedNarration,
    modelSettings,
    askJson,
    onLog,
    signal,
  });
  // Enough symbolic places and emblem spaces that the metaphors spread without filling every one.
  const locations = await withEnoughPlaces({
    locations: sortedLocations,
    look,
    lineCount: storyCues.length,
    numberedNarration,
    direction,
    directionBlock,
    modelSettings,
    askJson,
    onLog,
    signal,
  });

  // Story places get one fixed geography and two or three camera views, so every shot of them agrees.
  await withPlaceLayouts({ locations, characters, numberedNarration, askJson, onLog, signal });

  const fallbackLocation = locations[0]?.id || 'L1';
  const castBlock = buildCastBlock(look, characters, locations);
  onLog('info', 'look written');
  for (const warning of poseTagWarnings(characters)) onLog('warn', warning);

  // Stage 6b: Chunks of story cues. Images go in order, each chunk told where the last left the story;
  // scenes then run in parallel, since every image is known by then.
  const chunks = balancedChunks(storyCues, TREATMENT_CHUNK_MAX);
  // Cues after a paragraph pause in the narration: the scenes start there.
  const paragraphs = new Set(paragraphStarts(run.cues, run.cutSettings.paragraphPauseSeconds));
  const imagesByCue: Record<number, string> = {};
  const scenesByChunk: TreatmentScene[][] = Array.from({ length: chunks.length }, () => []);
  const placed = (): PlacedImages => ({ images: { ...imagesByCue }, locations, characters, look, scenes: [] });
  const storySoFar = (chunkIdx: number): string => {
    if (chunkIdx === 0) return '';
    const firstNum = chunks[chunkIdx][0].number;
    const before = storyCues.filter((c) => c.number < firstNum);
    const narration = before
      .slice(-STORY_CONTEXT_LINES)
      .map((c) => `[${c.number}] ${c.text}`)
      .join('\n');
    const images = before
      .filter((c) => imagesByCue[c.number])
      .slice(-STORY_CONTEXT_IMAGES)
      .map((c) => `[${c.number}] ${imagesByCue[c.number]}`)
      .join('\n');
    const whereabouts = buildWhereaboutsBlock(placed(), firstNum);
    return [
      `THE STORY SO FAR (the narration just before this stretch, for context only):\n${narration}`,
      images ? `THE LAST IMAGES BEFORE THIS STRETCH:\n${images}` : '',
      whereabouts,
    ]
      .filter(Boolean)
      .join('\n\n') + '\n\n';
  };

  // Short lines the cut joins into one clip: one take shows one place, so the images keep each group in one place.
  const clipGroups = sharedClipGroups(run, clips);
  let completedImages = 0;
  const imagesResult = await runPool(
    chunks,
    1,
    async (chunk, chunkIdx) => {
      const firstNum = chunk[0].number;
      const lastNum = chunk[chunk.length - 1].number;
      // A line naming the ages of a life is marked: they are shown through their things, never by aging someone.
      const linesBlock = chunk.map((c) => `[${c.number}]${namesAgesOfLife(c.text) ? ' [ages of a life]' : ''} ${c.text}`).join('\n');
      const tally = symbolicPlaceTally(placed(), firstNum, storyCues.length);
      const shared = clipGroups.filter(([a, b]) => a >= firstNum && b <= lastNum);
      const sharedBlock =
        shared.length > 0
          ? `LINES THAT SHARE ONE CLIP (the cut joins each group into one take, and one take shows one place: set each group's lines in the same place): ${shared.map(([a, b]) => `${a}-${b}`).join(', ')}\n\n`
          : '';
      const imagesUser = `${directionBlock}\n\n${castBlock}\n\n${storySoFar(chunkIdx)}${tally ? `${tally}\n\n` : ''}${sharedBlock}THE LINES (${firstNum} to ${lastNum}):\n${linesBlock}\n\nGive every line from ${firstNum} to ${lastNum} its image now.`;

      const imgRes = await askJson<ImagesResponse>(systemImages, imagesUser, 'images', {
        maxOutputTokens: 24000,
        temperature: 0.7,
        thinking: modelSettings.treatmentThinking,
        label: `Line images (chunk ${chunkIdx + 1}/${chunks.length})`,
        signal,
      });

      const chunkCueSet = new Set(chunk.map((c) => c.number));
      for (const entry of imgRes.images || []) {
        const cueNum =
          typeof entry.cue === 'number' ? Math.trunc(entry.cue) : parseInt(String(entry.cue), 10);
        const imgText = (entry.image || '').replace(/\s+/g, ' ').trim();
        if (chunkCueSet.has(cueNum) && imgText) imagesByCue[cueNum] = imgText;
      }
      completedImages++;
      onLog('info', `images: chunk ${completedImages} of ${chunks.length}`);
      onProgress?.(`Line images planned: chunk ${completedImages} of ${chunks.length}`);
    },
    signal
  );

  // Strangers with no reference picture, and too many images in no place, are planned again once.
  if (!imagesResult.aborted && !imagesResult.stoppedByCap) {
    await redoImages({ systemImages, imagesByCue, storyCues, locations, characters, direction, directionBlock, castBlock, modelSettings, askJson, onLog, signal, placed: placed(), clipGroups });
    // Then no symbolic place keeps more than about one image in eight.
    await spreadCrowdedPlaces({ systemImages, placed, imagesByCue, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal, clipGroups });
  }

  let completedChunks = 0;
  const poolResult =
    imagesResult.aborted || imagesResult.stoppedByCap
      ? imagesResult
      : await runPool(
          chunks,
          modelSettings.concurrency,
          async (chunk, chunkIdx) => {
            const firstNum = chunk[0].number;
            const lastNum = chunk[chunk.length - 1].number;
            const prevCue = chunkIdx > 0 ? chunks[chunkIdx - 1][chunks[chunkIdx - 1].length - 1] : null;
            const prevLine = prevCue ? `The narration just before this stretch ends: ${prevCue.text}\n\n` : '';
            const whereabouts = chunkIdx > 0 ? buildWhereaboutsBlock(placed(), firstNum) : '';
            const cuesWithImages = chunk
              .map((c) => {
                const img = imagesByCue[c.number];
                const mark = paragraphs.has(c.number) ? '¶ ' : '';
                return img ? `${mark}[${c.number}] ${c.text}\n     image: ${img}` : `${mark}[${c.number}] ${c.text}`;
              })
              .join('\n');

            const scenesUser = `${directionBlock}\n\n${castBlock}\n\n${prevLine}${whereabouts ? `${whereabouts}\n\n` : ''}THE CUES TO DIVIDE (${firstNum} to ${lastNum}):\n${cuesWithImages}\n\nDivide cues ${firstNum} to ${lastNum} into scenes now.`;

            const sceneRes = await askJson<ScenesResponse>(systemScenes, scenesUser, 'scenes', {
              maxOutputTokens: 24000,
              temperature: 0.7,
              thinking: modelSettings.treatmentThinking,
              label: `Scenes (chunk ${chunkIdx + 1}/${chunks.length})`,
              signal,
            });

            scenesByChunk[chunkIdx] = repairScenes(sceneRes.scenes || [], firstNum, lastNum, fallbackLocation);

            completedChunks++;
            onLog('info', `scenes: chunk ${completedChunks} of ${chunks.length}`);
            onProgress?.(`Scenes planned: chunk ${completedChunks} of ${chunks.length}`);
          },
          signal
        );

  if (poolResult.aborted) {
    throw new Error('Treatment writing was stopped before all chunks finished.');
  }
  if (poolResult.stoppedByCap) {
    throw new SpendingCapError(
      'Treatment writing paused because the spending cap was reached.'
    );
  }

  // Scenes keep the people they were built around; an example cast outside its lines gets wider lines.
  const cast = reconcileSceneCast(scenesByChunk.flat(), characters);
  for (const note of cast.notes) onLog('info', note);
  const allScenes = cast.scenes;

  const planned: Treatment = {
    title: (lookRaw.title || run.name || 'Untitled Documentary').trim(),
    look,
    characters: cast.characters,
    locations,
    scenes: allScenes,
    images: imagesByCue,
    styleFixed: fixedLook,
    sound: run.style.sound,
    direction,
  };
  // A scene that keeps leaving its place makes clips that hop from place to place: its extra step-outs come home.
  const homed = await bringStepOutsHome({ systemImages, treatment: planned, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal });
  const varied = await varyRepeatedImages({ systemImages, treatment: homed, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal });
  // The passes after the first check (spreading, varying) write new images: check them all once more.
  const finalImages = { ...varied.images };
  const placedFinal = (): PlacedImages => ({ ...varied, images: { ...finalImages } });
  // With the scenes known, an image of people that names no place is set where its scene is: a place can fill up again.
  await spreadCrowdedPlaces({ systemImages,
    placed: placedFinal, imagesByCue: finalImages, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal, stage: 'final', clipGroups,
  });
  await redoImages({ systemImages,
    imagesByCue: finalImages, storyCues, locations: varied.locations, characters: varied.characters, direction, directionBlock, castBlock,
    modelSettings, askJson, onLog, signal, stage: 'final', placed: placedFinal(), clipGroups,
  });
  const treatment: Treatment = sceneCastFromImages({ ...varied, images: finalImages });
  const narrationByCue = Object.fromEntries(storyCues.map((c) => [c.number, c.text]));
  for (const left of imagesToRedo(finalImages, treatment.locations, treatment.characters, direction.visualWorld, narrationByCue)) {
    if (left.reasons.every((r) => r.includes('no location'))) continue;
    onLog('warn', `Line ${left.cue} still ${left.reasons.join(' and ')}: ${finalImages[left.cue]}`);
  }
  for (const warning of [...standInWarnings(treatment), ...placeShareWarnings(treatment), ...placeHopWarnings(treatment), ...stepOutWarnings(treatment, narrationByCue)]) onLog('warn', warning);

  // Re-cut after treatment ONLY if no story clip has a prompt yet
  const recut = maybeRecutForTreatment(run, clips, treatment, onLog);

  return {
    treatment,
    clips: recut.clips,
    cutSummary: recut.cutSummary,
    recutHappened: recut.recutHappened,
  };
}

/**
 * Plans again, in one call and in place, the images that show a person who is not a character (a figure, a
 * therapist, an unowned hand: each drawn as a different stranger) and, past about one in eight, those set in
 * no place (no reference picture, so they drift from the film's look). If the call fails, the images stay.
 */
async function redoImages(params: {
  imagesByCue: Record<number, string>;
  storyCues: SrtCue[];
  locations: TreatmentLocation[];
  characters: TreatmentCharacter[];
  direction: CreativeDirectionSettings;
  directionBlock: string;
  castBlock: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  /** The image planner's instructions, naming the run's video model. */
  systemImages?: string;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  /** 'final': the check once every pass has written its images, after the scenes. */
  stage?: 'first' | 'final';
  /** The images as placed so far, to name the symbolic places already at their share. */
  placed?: PlacedImages;
  /** The lines the cut joins into one clip. */
  clipGroups?: Array<[number, number]>;
}): Promise<void> {
  const { imagesByCue, storyCues, locations, characters, direction, directionBlock, castBlock, modelSettings, askJson, onLog, signal } = params;
  const final = params.stage === 'final';
  // The final check leaves images in no place alone: the first check placed them, and a cutaway the variety pass
  // wrote with no place (her hands alone) is meant to be one.
  const narrationByCue = Object.fromEntries(storyCues.map((c) => [c.number, c.text]));
  const redo = imagesToRedo(imagesByCue, locations, characters, direction.visualWorld, narrationByCue)
    .map((r) => (final ? { ...r, reasons: r.reasons.filter((x) => !x.includes('no location')) } : r))
    .filter((r) => r.reasons.length > 0);
  if (redo.length === 0) return;
  const cueText = new Map(storyCues.map((c) => [c.number, c.text]));
  const fixable = new Set(redo.map((r) => r.cue));
  const lines = redo.map((r) => {
    const mates = clipMateNote(r.cue, params.clipGroups ?? [], imagesByCue, fixable);
    return `[${r.cue}] ${cueText.get(r.cue) ?? ''}\n     image: ${imagesByCue[r.cue]}\n     problem: it ${r.reasons.join(' and ')}${mates ? `\n     clip: ${mates}` : ''}`;
  });
  const guard = params.placed ? placeShareGuard(params.placed) : undefined;
  const full = guard ? fullPlacesBlock(guard.full(), guard.cap) : '';
  const user = `${directionBlock}\n\n${castBlock}\n\n${full ? `${full}\n\n` : ''}IMAGES TO PLAN AGAIN: each image below has a problem. A person who is not one of the characters has no reference picture, so every shot draws a different stranger: show one of the characters by ID instead (a recurring character may stand in a symbolic location as the figure of a metaphor, looking exactly as in daily life), or an image with no person. An image in no location has no reference picture either: set it in one of the locations by ID (a pure symbol belongs in an emblem space); keep it in none only as a close detail of something that belongs to the film's own places or story. Nobody speaks, whispers, shouts or sings, since the voiceover is the only voice: show what the words do instead (a hand on a shoulder, a listener's face, a smile with the window down). The video model cannot keep an exact count above three: write a row, a ring or a scatter, or show three or fewer. An emblem space keeps its plain ground as described: place one or two solid symbols on it (light or mist alone on the empty ground is no emblem), never a shore, waves, sand, reeds or weather. Readable writing cannot be drawn: show a dial by its pointer, a screen by its glow, never numerals, lettering or an app's interface. An example character appears only within their own lines, and never alone in a place of the story's own people (the protagonist's car, her office lot): outside their lines show a recurring character or no person, and give an example their own place or a symbolic one; an example person from daily life never stands on an emblem space's plain ground. A figure the narration never names who lives only in the metaphors reads as a stranger: when the story has its own person, show that person crossing into the place, looking exactly as in daily life. A line that walks the viewer through the practice is lived in present-day daily life: in an everyday story place, by an example person or the story's person where the story has them (without acting out the story's turning point early), or as a close detail of daily life; never in a symbolic place or an emblem space. Keep each line's meaning and the narration's exact details.\n\n${lines.join('\n\n')}\n\nGive a new image for every line listed, and only for those.`;
  let res: ImagesResponse;
  try {
    res = await askJson<ImagesResponse>(params.systemImages ?? SYSTEM_IMAGES, user, 'images', {
      maxOutputTokens: 12000,
      temperature: 0.6,
      thinking: modelSettings.treatmentThinking,
      label: final ? 'Line images (final check)' : 'Line images (recasting strangers, placing images)',
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof SpendingCapError || isAbortError(err) || signal?.aborted) throw err;
    onLog('warn', `Could not plan the flagged images again, so they stay as planned: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  let changed = 0;
  for (const entry of res.images || []) {
    const cueNum = typeof entry.cue === 'number' ? Math.trunc(entry.cue) : parseInt(String(entry.cue), 10);
    const imgText = (entry.image || '').replace(/\s+/g, ' ').trim();
    if (fixable.has(cueNum) && imgText) {
      imagesByCue[cueNum] = imgText;
      changed++;
    }
  }
  const strangers = redo.filter((r) => r.reasons.some((x) => x.includes('person'))).length;
  const placeless = redo.filter((r) => r.reasons.some((x) => x.includes('no location'))).length;
  const other = redo.length - redo.filter((r) => r.reasons.some((x) => x.includes('person') || x.includes('no location'))).length;
  onLog(
    'info',
    `images: ${final ? 'final check: ' : ''}planned ${changed} of ${redo.length} again (${strangers} with a stranger, ${placeless} in no place${other > 0 ? `, ${other} with another problem` : ''})`
  );
}

/**
 * Moves, in one call and in place, the images past about one in eight of each crowded symbolic place to other
 * places: the less used symbolic places, or where the story has its person. If the call fails, they stay.
 */
async function spreadCrowdedPlaces(params: {
  placed: () => PlacedImages;
  imagesByCue: Record<number, string>;
  storyCues: SrtCue[];
  directionBlock: string;
  castBlock: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  /** The image planner's instructions, naming the run's video model. */
  systemImages?: string;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  /** 'final': once more after the variety pass, with the scenes known. */
  stage?: 'first' | 'final';
  /** The lines the cut joins into one clip. */
  clipGroups?: Array<[number, number]>;
}): Promise<void> {
  const { placed, imagesByCue, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal } = params;
  const snapshot = placed();
  const crowded = crowdedPlaces(snapshot);
  if (crowded.length === 0) return;
  const crowdedIds = new Set(crowded.map((p) => p.id));
  const places = resolveImagePlaces(snapshot);
  const counts = new Map<string, number>();
  for (const place of places.values()) counts.set(place.locationId, (counts.get(place.locationId) ?? 0) + 1);
  const cap = crowded[0].cap;
  const roomy = snapshot.locations
    .filter((l) => isMysticalKind(l.kind) && !crowdedIds.has(l.id) && (counts.get(l.id) ?? 0) < cap)
    .sort((a, b) => (counts.get(a.id) ?? 0) - (counts.get(b.id) ?? 0))
    .map((l) => `- ${l.id} (${l.name})${l.kind === 'emblem' ? ' [emblem space]' : ''}: ${counts.get(l.id) ?? 0} images, room for ${cap - (counts.get(l.id) ?? 0)} more`);
  const cueText = new Map(storyCues.map((c) => [c.number, c.text]));
  const fixable = new Set(crowded.flatMap((p) => p.move));
  // Where the lines around each one are set, so a moved line can join the passage next to it instead of hopping.
  const placeNote = (cue: number) => {
    if (!imagesByCue[cue]) return undefined;
    const id = places.get(cue)?.locationId;
    const where = id ? `in ${id}${crowdedIds.has(id) ? ' (crowded)' : ''}` : 'in no place';
    return `line ${cue} ${fixable.has(cue) ? 'also moving' : where}`;
  };
  const lines = [...fixable]
    .sort((a, b) => a - b)
    .map((cue) => {
      const around = [placeNote(cue - 1), placeNote(cue + 1)].filter(Boolean).join('; ');
      const mates = clipMateNote(cue, params.clipGroups ?? [], imagesByCue, fixable);
      return `[${cue}] ${cueText.get(cue) ?? ''}\n     image: ${imagesByCue[cue]}${around ? `\n     around it: ${around}` : ''}${mates ? `\n     clip: ${mates}` : ''}`;
    });
  const user = `${directionBlock}\n\n${castBlock}\n\nCROWDED PLACES: these symbolic locations or emblem spaces host too many images, so the film keeps returning to the same rooms:\n${crowded
    .map((p) => `- ${p.id} (${p.name}): ${p.count} of ${p.total} images, at most ${p.cap}`)
    .join('\n')}\n\nLESS USED SYMBOLIC LOCATIONS AND EMBLEM SPACES:\n${roomy.join('\n') || '- none'}\n\nGive each line below a new image set in another location: one of the less used symbolic locations or emblem spaces that suits the line (an emblem space for a line that states a principle outright), without going past its room, or the story place where the story has its person at that line. Never use a crowded location. Move passages, not single lines: when the line before or after is set in one of the less used places and the line fits there, use that place, so the film stays in one place for two to four lines; lines listed one after another that carry one idea go to one new place together. Never send each line to a different place. Keep each line's meaning and the narration's exact details, and show people only as characters by ID.\n\n${lines.join('\n\n')}\n\nGive a new image for every line listed, and only for those.`;
  let res: ImagesResponse;
  try {
    res = await askJson<ImagesResponse>(params.systemImages ?? SYSTEM_IMAGES, user, 'images', {
      maxOutputTokens: 12000,
      temperature: 0.6,
      thinking: modelSettings.treatmentThinking,
      label: params.stage === 'final' ? 'Line images (spreading crowded places again)' : 'Line images (spreading crowded places)',
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof SpendingCapError || isAbortError(err) || signal?.aborted) throw err;
    onLog('warn', `Could not move images out of the crowded places, so they stay as planned: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  // A line moved into a place already at its share stays where it was: the move would only crowd another room.
  const guard = placeShareGuard(snapshot);
  let changed = 0;
  let refused = 0;
  for (const entry of res.images || []) {
    const cueNum = typeof entry.cue === 'number' ? Math.trunc(entry.cue) : parseInt(String(entry.cue), 10);
    const imgText = (entry.image || '').replace(/\s+/g, ' ').trim();
    if (!fixable.has(cueNum) || !imgText) continue;
    if (!guard.accept(cueNum, imgText)) {
      refused++;
      continue;
    }
    imagesByCue[cueNum] = imgText;
    changed++;
  }
  onLog(
    'info',
    `images: ${params.stage === 'final' ? 'once more: ' : ''}moved ${changed} of ${fixable.size} out of crowded places (${crowded.map((p) => `${p.id} ${p.count}`).join(', ')}; at most ${cap} each)${refused > 0 ? `; ${refused} kept where they were, as their new place was full` : ''}`
  );
}

/**
 * Gives new images to the lines where the same people, or the same thing, keep appearing in the same place, or the same
 * thing keeps returning across places (repeatedImageRuns),
 * in one call, keeping the first of each stretch (the first two of a thing returning across places). Runs once the scenes exist, so an unnamed figure counts as
 * the scene's cast member it will be drawn as. If the call fails, the images stay as planned.
 */
/**
 * Plans again, in one call, the images of scenes that leave their place more than about one line in four: each
 * extra step-out gets an image of its own line set in the scene's place. A new image is taken only when it is set
 * there and that place has room; otherwise the old one stays.
 */
async function bringStepOutsHome(params: {
  treatment: Treatment;
  storyCues: SrtCue[];
  directionBlock: string;
  castBlock: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  /** The image planner's instructions, naming the run's video model. */
  systemImages?: string;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
}): Promise<Treatment> {
  const { treatment, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal } = params;
  const scenes = sceneStepOuts(treatment, 4, Object.fromEntries(storyCues.map((c) => [c.number, c.text]))).filter((s) => s.bringHome.length > 0);
  if (scenes.length === 0) return treatment;
  const cueText = new Map(storyCues.map((c) => [c.number, c.text]));
  const byId = new Map(treatment.locations.map((l) => [l.id.toUpperCase(), l]));
  const root = (id: string) => {
    const l = byId.get(id.toUpperCase());
    return (l?.sameAs || l?.id || id).toUpperCase();
  };
  const homeOf = new Map<number, string>();
  const groups = scenes.map((s) => {
    const home = byId.get(s.home.toUpperCase());
    for (const cue of s.bringHome) homeOf.set(cue, s.home);
    const lines = s.cues.map((cue) => {
      const mark = s.bringHome.includes(cue) ? 'image (new)' : 'image';
      return `[${cue}] ${cueText.get(cue) ?? ''}\n     ${mark}: ${treatment.images[cue]}`;
    });
    const cast = s.scene.characters.length > 0 ? `, cast ${s.scene.characters.join(', ')}` : '';
    return `Scene ${s.scene.number}, lines ${s.scene.first_cue} to ${s.scene.last_cue}, at home in ${s.home}${home ? ` (${home.name})${locationKindNote(home)}` : ''}${cast}; ${s.stepOuts.length} of its ${s.cues.length} images are set elsewhere:\n${lines.join('\n')}`;
  });
  const guard = placeShareGuard(treatment);
  const full = fullPlacesBlock(guard.full(), guard.cap);
  const user = `${directionBlock}\n\n${castBlock}\n\n${full ? `${full}\n\n` : ''}SCENES THAT KEEP LEAVING THEIR PLACE: each scene below is at home in one place, but too many of its lines are set somewhere else, so its clips hop from place to place. Give every line marked (new) a new image set in its scene's home place, starting "in L<n>," with that place's ID: show that line's own claim there, through the place's landmark, light, weather or things, or through the scene's people in it. Keep the narration's exact details, keep story people where the story has them, and make each new image look clearly different from the scene's other images.\n\n${groups.join('\n\n')}\n\nGive a new image for every line marked (new), and only for those.`;

  let res: ImagesResponse;
  try {
    res = await askJson<ImagesResponse>(params.systemImages ?? SYSTEM_IMAGES, user, 'images', {
      maxOutputTokens: 12000,
      temperature: 0.7,
      thinking: modelSettings.treatmentThinking,
      label: 'Line images (bringing step-outs home)',
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof SpendingCapError) {
      throw new SpendingCapError('Treatment writing paused because the spending cap was reached.');
    }
    if (isAbortError(err) || signal?.aborted) {
      throw new Error('Treatment writing was stopped before all chunks finished.');
    }
    onLog('warn', `Could not bring the scenes' step-outs home, so they stay as planned: ${err instanceof Error ? err.message : String(err)}`);
    return treatment;
  }
  const images = { ...treatment.images };
  let changed = 0;
  let refused = 0;
  for (const entry of res.images || []) {
    const cueNum = typeof entry.cue === 'number' ? Math.trunc(entry.cue) : parseInt(String(entry.cue), 10);
    const imgText = (entry.image || '').replace(/\s+/g, ' ').trim();
    const home = homeOf.get(cueNum);
    if (!home || !imgText) continue;
    // Only an image set in the scene's own place brings the line home, and only while that place has room.
    const at = imgText.match(/\bL\d+\b/i)?.[0];
    if (!at || root(at) !== root(home) || !guard.accept(cueNum, imgText)) {
      refused++;
      continue;
    }
    images[cueNum] = imgText;
    changed++;
  }
  const asked = scenes.reduce((n, s) => n + s.bringHome.length, 0);
  onLog(
    'info',
    `images: brought ${changed} of ${asked} step-out${asked === 1 ? '' : 's'} home in ${scenes.length} scene${scenes.length === 1 ? '' : 's'} (${scenes.map((s) => s.scene.number).join(', ')})${refused > 0 ? `; kept ${refused} whose new image was set elsewhere or in a full place` : ''}`
  );
  return { ...treatment, images };
}

async function varyRepeatedImages(params: {
  treatment: Treatment;
  storyCues: SrtCue[];
  directionBlock: string;
  castBlock: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  /** The image planner's instructions, naming the run's video model. */
  systemImages?: string;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
}): Promise<Treatment> {
  const { treatment, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal } = params;
  const runs = withNamedMotifLines(repeatedImageRuns(treatment), Object.fromEntries(storyCues.map((c) => [c.number, c.text])));
  if (runs.length === 0) return treatment;
  const cueText = new Map(storyCues.map((c) => [c.number, c.text]));
  const fixable = new Set(runs.flatMap((r) => r.vary ?? r.cues.slice(r.keep ?? 1)));
  const groups = runs.map((r) => {
    const lines: string[] = [];
    for (let cue = r.first; cue <= r.last; cue++) {
      const image = treatment.images[cue];
      if (!image) continue;
      const mark = fixable.has(cue) ? 'image (new)' : 'image';
      lines.push(`[${cue}] ${cueText.get(cue) ?? ''}\n     ${mark}: ${image}`);
    }
    const who = r.characterIds.length > 0 ? r.characterIds.join(', ') : `the ${r.subject ?? 'same thing'}, nobody in it`;
    const story = r.story
      ? `, the story's own place: each line is its own story event, so give each line marked (new) a cutaway that still shows that event, or the moment around it: the person's hands, the thing the line names (the phone face down on the seat), or that place's own things, window or weather`
      : r.named
        ? `, coming back from place to place: the ${r.subject} stays only on the lines whose narration names it, so give each line marked (new) that line's own claim without the ${r.subject} or anything that swings, sways or hangs in its place, set in a place that suits the line and has room`
        : '';
    return `Lines ${r.first} to ${r.last} (${who}${r.locationId ? ` in ${r.locationId}` : ''}${story}):\n${lines.join('\n')}`;
  });
  const guard = placeShareGuard(treatment);
  const full = fullPlacesBlock(guard.full(), guard.cap);
  const varyUser = `${directionBlock}\n\n${castBlock}\n\n${full ? `${full}\n\n` : ''}REPEATED IMAGES: in each stretch below, the same people, or the same thing with nobody in it, keep appearing in the same place (or the same thing keeps coming back from place to place), so their clips would look the same. Replace every image marked (new) with one that looks clearly different from the others in its stretch: another scale (the hands alone, the object they hold, the place without them, a wide of the whole room, the thing's shadow or a close detail of it), that line's own claim, or an everyday echo of it. Keep each new image in that line's place and keep the people where the story has them; keep the narration's exact details. An unnamed figure counts as that stretch's person.\n\n${groups.join('\n\n')}\n\nGive a new image for every line marked (new), and only for those.`;

  let res: ImagesResponse;
  try {
    res = await askJson<ImagesResponse>(params.systemImages ?? SYSTEM_IMAGES, varyUser, 'images', {
      maxOutputTokens: 12000,
      temperature: 0.7,
      thinking: modelSettings.treatmentThinking,
      label: 'Line images (varying repeats)',
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof SpendingCapError) {
      throw new SpendingCapError('Treatment writing paused because the spending cap was reached.');
    }
    if (isAbortError(err) || signal?.aborted) {
      throw new Error('Treatment writing was stopped before all chunks finished.');
    }
    onLog('warn', `Could not vary the repeated images, so they stay as planned: ${err instanceof Error ? err.message : String(err)}`);
    return treatment;
  }
  const images = { ...treatment.images };
  let changed = 0;
  let refused = 0;
  for (const entry of res.images || []) {
    const cueNum = typeof entry.cue === 'number' ? Math.trunc(entry.cue) : parseInt(String(entry.cue), 10);
    const imgText = (entry.image || '').replace(/\s+/g, ' ').trim();
    if (!fixable.has(cueNum) || !imgText) continue;
    // A new image that moves its line into a full place would push that place past its share: the old one stays.
    if (!guard.accept(cueNum, imgText)) {
      refused++;
      continue;
    }
    images[cueNum] = imgText;
    changed++;
  }
  onLog(
    'info',
    `images: varied ${changed} repeated image${changed === 1 ? '' : 's'} in ${runs.length} stretch${runs.length === 1 ? '' : 'es'} (lines ${runs.map((r) => `${r.first}-${r.last}`).join(', ')})${refused > 0 ? `; kept ${refused} whose new image moved into a full place` : ''}`
  );
  return { ...treatment, images };
}

export function maybeRecutForTreatment(
  run: RunRecord,
  clips: ClipRecord[],
  treatment: Treatment,
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void
): { clips: ClipRecord[]; cutSummary: RunRecord['cutSummary']; recutHappened: boolean } {
  const anyStoryClipHasPrompt = clips.some(
    (c) => c.source !== 'brand' && c.prompt.trim().length > 0
  );
  if (anyStoryClipHasPrompt) {
    // Attach scene numbers without changing cut boundaries
    const updated = assignSceneNumbers(clips, treatment.scenes);
    return { clips: updated, cutSummary: run.cutSummary, recutHappened: false };
  }

  const oldCount = clips.length;
  const sceneStarts = treatment.scenes.map((s) => s.first_cue);
  const breaks = placeBreaks(treatment);
  const newCut = planCut(run.cues, run.cutSettings, run.branding, sceneStarts, breaks);
  const newClips = assignSceneNumbers(
    buildClipRecordsFromCut(run.id, newCut, clips),
    treatment.scenes
  );
  onLog?.(
    'info',
    `Cut redone so no clip spans two scenes${breaks.length > 0 ? ' or two places' : ''}: ${oldCount} clips became ${newClips.length}`
  );
  return {
    clips: newClips,
    cutSummary: newCut.summary,
    recutHappened: true,
  };
}

export function assignSceneNumbers(
  clips: ClipRecord[],
  scenes: TreatmentScene[]
): ClipRecord[] {
  return clips.map((clip) => {
    if (clip.source === 'brand') {
      return { ...clip, sceneNumber: undefined };
    }
    const scene =
      scenes.find((s) => clip.firstCue >= s.first_cue && clip.firstCue <= s.last_cue) ||
      scenes[scenes.length - 1];
    return { ...clip, sceneNumber: scene?.number };
  });
}

/**
 * The treatment with each character's first-named line worked out from the clips' narration, for
 * treatments saved before that was recorded or edited by hand.
 */
export function withIntroductions(treatment: Treatment, clips: ClipRecord[]): Treatment {
  const lines = clips
    .filter((c) => c.source !== 'brand')
    .map((c) => ({ number: c.firstCue, text: c.narration }));
  return { ...treatment, characters: withFirstNamedCues(treatment.characters, lines) };
}

export function recheckAllClips(clips: ClipRecord[], treatment: Treatment | null): ClipRecord[] {
  if (treatment?.narrative) return clips.map(checkDirected);
  const styleFixed = treatment?.styleFixed ?? '';
  const scenes = treatment?.scenes ?? [];
  const characters = treatment?.characters ?? [];
  const locations = treatment?.locations ?? [];

  if (scenes.length === 0) {
    const map = checkSceneClips(clips, styleFixed, characters, locations, checkContextFor(treatment));
    return overlayRunVarietyIssues(
      clips.map((c) => ({
        ...c,
        issues: c.source === 'brand' ? [] : map.get(c.index) ?? [],
      }))
    );
  }

  const byScene = groupClipsByScene(clips, scenes);
  const context = checkContextFor(treatment);
  const issueMap = new Map<number, ClipRecord['issues']>();
  for (const sceneClips of byScene.values()) {
    const checked = checkSceneClips(sceneClips, styleFixed, characters, locations, context);
    for (const [clipIdx, list] of checked.entries()) {
      issueMap.set(clipIdx, list);
    }
  }

  return overlayRunVarietyIssues(
    clips.map((c) => ({
      ...c,
      issues: c.source === 'brand' ? [] : issueMap.get(c.index) ?? [],
    }))
  );
}

/** How many times a scene's flagged clips are written again before what is left is shown to the user. */
export const REPAIR_ROUNDS = 2;

/** What every shot call of one run shares. */
interface ShotWriting {
  treatment: Treatment;
  systemShots: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  appearanceFromReferences?: boolean;
  firstFrames?: boolean;
  /** Story places have a picture per camera view; otherwise one picture, from their first view. */
  cameraViews?: boolean;
  openingHookClipIndices: Set<number>;
}

/** The clips of the video's first 30 to 45 seconds, which the writer makes especially arresting. */
function openingHookClips(clips: ClipRecord[], treatment: Treatment): Set<number> {
  const hook = new Set<number>();
  if (!resolveCreativeDirection(treatment.direction).hookBoost) return hook;
  let seconds = 0;
  for (const clip of clips) {
    if (clip.source === 'brand') continue;
    if (hook.size >= 4 || seconds >= 45) break;
    hook.add(clip.index);
    seconds += clip.actualSeconds;
  }
  return hook;
}

/** A scene with its neighbours and what the rest of the video has already shown, as its shot calls are told. */
function sceneBrief(writing: ShotWriting, allClips: ClipRecord[], scene: TreatmentScene, sceneClips: ClipRecord[], avoidMotifs: string[]) {
  const { treatment } = writing;
  const at = treatment.scenes.findIndex((s) => s.number === scene.number);
  return {
    appearanceFromReferences: writing.appearanceFromReferences,
    firstFrames: writing.firstFrames,
    cameraViews: writing.cameraViews,
    treatment,
    scene,
    prevScene: at > 0 ? treatment.scenes[at - 1] : undefined,
    nextScene: at >= 0 && at < treatment.scenes.length - 1 ? treatment.scenes[at + 1] : undefined,
    openingHookClipIndices: writing.openingHookClipIndices,
    avoidMotifs,
    // What earlier scenes already showed in the places this scene is staged in.
    alreadyShown: shotsAlreadyShown(treatment, allClips, sceneSettingIds(treatment, scene, sceneClips), new Set(sceneClips.map((c) => c.index))),
    recentOpenings: recentOpenings(allClips, Math.min(...sceneClips.map((c) => c.index))),
  };
}

type SceneBrief = ReturnType<typeof sceneBrief>;

/** Checks a scene's clips against every rule and stores each clip's issues on it. */
function checkScene(sceneClips: ClipRecord[], treatment: Treatment): void {
  const checked = checkSceneClips(sceneClips, treatment.styleFixed, treatment.characters, treatment.locations, checkContextFor(treatment));
  for (const clip of sceneClips) clip.issues = checked.get(clip.index) ?? [];
}

/** A written shot put on its clip. */
function applyShot(clip: ClipRecord, shot: WrittenShot, writing: ShotWriting): void {
  clip.prompt = shot.prompt;
  clip.source = shot.prompt ? 'ai' : 'pending';
  clip.status = shot.prompt ? 'ready' : 'failed';
  clip.error = shot.prompt ? undefined : 'Model omitted this clip from its response.';
  markWritten(clip, shot, writing.treatment, writing.appearanceFromReferences, writing.firstFrames);
}

/**
 * Writes a scene's clips with blocking errors again, in place, for up to `rounds` rounds. Each round shows the
 * writer what it wrote and every problem found, then keeps a clip's new version only when it is better (text
 * where there was none, fewer errors, or as many errors and fewer warnings): a rewrite never makes a clip worse.
 * Stops as soon as no clip it may rewrite has an error. Clips must be checked before the call and are checked
 * when it returns.
 */
async function repairSceneClips(params: {
  writing: ShotWriting;
  brief: SceneBrief;
  sceneClips: ClipRecord[];
  /** The clips this call may rewrite: never a hand-edited one. */
  mayRewrite: (clip: ClipRecord) => boolean;
  rounds?: number;
}): Promise<{ asked: number; improved: number; left: number }> {
  const { writing, brief, sceneClips, mayRewrite } = params;
  const { treatment, askJson, modelSettings, onLog, signal } = writing;
  const scene = brief.scene;
  const flagged = () => sceneClips.filter((c) => mayRewrite(c) && c.issues.some((i) => i.severity === 'error'));
  const asked = new Set<number>();
  const improved = new Set<number>();

  for (let round = 1; round <= (params.rounds ?? REPAIR_ROUNDS); round++) {
    const targets = flagged();
    if (targets.length === 0 || signal?.aborted) break;
    // Errors first, then the warnings: a clip written again anyway should lose those too.
    const problems = new Map<number, string[]>(
      targets.map((c) => [
        c.index,
        [...c.issues.filter((i) => i.severity === 'error'), ...c.issues.filter((i) => i.severity === 'warning')].map((i) => `${i.rule}: ${i.message}`),
      ])
    );
    onLog('info', `Scene ${scene.number}: rewriting ${targets.length} flagged clip${targets.length === 1 ? '' : 's'}${round > 1 ? ` (round ${round})` : ' once'}…`);
    const wordSum = targets.reduce((sum, c) => sum + targetWords(c.actualSeconds), 0);
    let res: ShotsResponse;
    try {
      res = await askJson<ShotsResponse>(writing.systemShots, buildSceneUserMessage({ ...brief, sceneClips, rewriteProblems: problems }), 'shots', {
        maxOutputTokens: 8000 + 4 * wordSum,
        temperature: 0.7,
        thinking: modelSettings.shotsThinking,
        label: `Scene ${scene.number} rewrite${round > 1 ? ` ${round}` : ''}`,
        signal,
      });
    } catch (err: unknown) {
      if (err instanceof SpendingCapError || isAbortError(err)) throw err;
      onLog('warn', `Scene ${scene.number}: rewrite attempt failed (${err instanceof Error ? err.message : String(err)}); keeping the prompts as written.`);
      break;
    }
    const shots = readShots(res, (num) => problems.has(num), treatment.characters, treatment.sound);
    const before = new Map(targets.map((c) => [c.index, { ...c }]));
    for (const clip of targets) {
      asked.add(clip.index);
      const shot = shots.get(clip.index);
      if (shot?.prompt) applyShot(clip, shot, writing);
      clip.rewritten = true;
    }
    checkScene(sceneClips, treatment);
    // A new version that is no better goes back to the one it replaced.
    let restored = 0;
    for (const clip of targets) {
      const old = before.get(clip.index)!;
      if (isBetterVersion(clip, old)) {
        improved.add(clip.index);
      } else if (clip.prompt !== old.prompt || clip.framePrompt !== old.framePrompt) {
        Object.assign(clip, old, { rewritten: true });
        restored++;
      }
    }
    if (restored > 0) {
      checkScene(sceneClips, treatment);
      onLog('info', `Scene ${scene.number}: kept the earlier version of ${restored} clip${restored === 1 ? '' : 's'} whose rewrite was no better.`);
    }
  }
  return { asked: asked.size, improved: improved.size, left: flagged().length };
}

export async function runWritePrompts(params: {
  clips: ClipRecord[];
  treatment: Treatment;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onSceneComplete: (updatedSceneClips: ClipRecord[], scenesDone: number, scenesTotal: number) => void;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  /** Clips are rendered from reference pictures of the cast (the Ref2VA storyboard). */
  appearanceFromReferences?: boolean;
  /** Each clip starts on a first frame: write a still frame and a motion from it. */
  firstFrames?: boolean;
  /** Story places have a picture per camera view; otherwise one picture, from their first view. */
  cameraViews?: boolean;
  /** The run's frame grid: the writer is told which video model renders the clips. */
  frameGrid?: FrameGridId;
}): Promise<{ clips: ClipRecord[]; stoppedByCap: boolean; aborted: boolean }> {
  if (params.treatment.narrative) return writeDirected(params);
  const { modelSettings, askJson, onSceneComplete, onLog, signal, appearanceFromReferences, firstFrames, cameraViews } = params;
  const treatment = withIntroductions(params.treatment, params.clips);
  const workingClips = assignSceneNumbers(
    params.clips.map((c) => ({ ...c })),
    treatment.scenes
  );
  const byScene = groupClipsByScene(workingClips, treatment.scenes);

  // Only scenes that still have at least one non-branded, non-manual clip without a prompt
  const scenesToProcess = treatment.scenes.filter((sc) => {
    const scClips = byScene.get(sc.number) || [];
    return scClips.some(
      (c) => c.source !== 'brand' && c.source !== 'manual' && !c.prompt.trim()
    );
  });

  const totalScenes = treatment.scenes.length;
  let scenesDone = totalScenes - scenesToProcess.length;

  if (scenesToProcess.length === 0) {
    onLog('info', 'All scenes already have prompts. Nothing new to write.');
    return { clips: workingClips, stoppedByCap: false, aborted: false };
  }

  const clipIndexMap = new Map<number, number>();
  workingClips.forEach((c, idx) => clipIndexMap.set(c.index, idx));

  const writing: ShotWriting = {
    treatment,
    systemShots: shotsSystemPrompt(firstFrames, params.frameGrid),
    modelSettings,
    askJson,
    onLog,
    signal,
    appearanceFromReferences,
    firstFrames,
    cameraViews,
    openingHookClipIndices: openingHookClips(workingClips, treatment),
  };

  const poolRes = await runPool(
    scenesToProcess,
    modelSettings.concurrency,
    async (scene) => {
      if (signal?.aborted) return;

      const currentSceneClips = (byScene.get(scene.number) || []).map((c) => ({ ...c }));
      const clipsToAsk = currentSceneClips.filter(
        (c) => c.source !== 'brand' && c.source !== 'manual' && !c.prompt.trim()
      );
      if (clipsToAsk.length === 0) return;

      const askedSet = new Set(clipsToAsk.map((c) => c.index));
      const wordSum = clipsToAsk.reduce((sum, c) => sum + targetWords(c.actualSeconds), 0);
      const maxOutputTokens = 8000 + 4 * wordSum;

      const saturatedSoFar = analyzeVisualVariety(workingClips)
        .filter((m) => m.saturated)
        .map((m) => m.label);
      const brief = sceneBrief(writing, workingClips, scene, currentSceneClips, saturatedSoFar);

      try {
        const shotsRes = await askJson<ShotsResponse>(writing.systemShots, buildSceneUserMessage({ ...brief, sceneClips: clipsToAsk }), 'shots', {
          maxOutputTokens,
          temperature: 0.7,
          thinking: modelSettings.shotsThinking,
          label: `Scene ${scene.number} shots`,
          signal,
        });

        const returnedMap = readShots(shotsRes, (num) => askedSet.has(num), treatment.characters, treatment.sound);

        for (const clip of currentSceneClips) {
          if (!askedSet.has(clip.index)) continue;
          applyShot(clip, returnedMap.get(clip.index) ?? { prompt: '', frame: '', view: '' }, writing);
          clip.rewritten = false;
        }

        checkScene(currentSceneClips, treatment);

        // Clips with blocking errors are written again, each time keeping the better version.
        await repairSceneClips({ writing, brief, sceneClips: currentSceneClips, mayRewrite: (c) => askedSet.has(c.index) });

        // Commit updated scene clips
        for (const updated of currentSceneClips) {
          const pos = clipIndexMap.get(updated.index);
          if (pos !== undefined) {
            workingClips[pos] = updated;
          }
        }

        scenesDone++;
        const remainingErrors = currentSceneClips.filter((c) =>
          c.issues.some((i) => i.severity === 'error')
        ).length;
        onLog(
          'info',
          `Scene ${scene.number} done (${clipsToAsk.length} clips${remainingErrors > 0 ? `, ${remainingErrors} with errors` : ''}).`
        );
        onSceneComplete(currentSceneClips, scenesDone, totalScenes);
      } catch (err: unknown) {
        if (err instanceof SpendingCapError || isAbortError(err)) {
          // What this scene already has written is kept: only the repair was cut short.
          if (currentSceneClips.some((c) => askedSet.has(c.index) && c.prompt.trim())) {
            for (const updated of currentSceneClips) {
              const pos = clipIndexMap.get(updated.index);
              if (pos !== undefined) workingClips[pos] = updated;
            }
            onSceneComplete(currentSceneClips, scenesDone, totalScenes);
          }
          throw err;
        }
        // Never let one failed scene lose the rest of the run
        const friendly = err instanceof Error ? err.message : String(err);
        onLog('error', `Scene ${scene.number} failed: ${friendly}`);
        for (const clip of currentSceneClips) {
          if (!askedSet.has(clip.index)) continue;
          clip.status = 'failed';
          clip.error = friendly;
          const pos = clipIndexMap.get(clip.index);
          if (pos !== undefined) {
            workingClips[pos] = clip;
          }
        }
        onSceneComplete(currentSceneClips, scenesDone, totalScenes);
      }
    },
    signal
  );

  const finalizedClips = overlayRunVarietyIssues(workingClips);

  return {
    clips: finalizedClips,
    stoppedByCap: poolRes.stoppedByCap,
    aborted: poolRes.aborted,
  };
}

/**
 * Repairs every AI-written clip that a rule still blocks, scene by scene: each is written again with its text and
 * its problems shown, and the better version is kept. Hand-edited and branded clips are never touched, and a
 * scene with nothing to repair costs no call.
 */
export async function runRepairFlagged(params: {
  clips: ClipRecord[];
  treatment: Treatment;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onSceneComplete: (updatedSceneClips: ClipRecord[], scenesDone: number, scenesTotal: number) => void;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  appearanceFromReferences?: boolean;
  firstFrames?: boolean;
  cameraViews?: boolean;
  frameGrid?: FrameGridId;
}): Promise<{ clips: ClipRecord[]; asked: number; improved: number; left: number; scenes: number; stoppedByCap: boolean; aborted: boolean }> {
  if (params.treatment.narrative) return writeDirected(params, 'repair');
  const { modelSettings, askJson, onSceneComplete, onLog, signal, appearanceFromReferences, firstFrames, cameraViews } = params;
  const treatment = withIntroductions(params.treatment, params.clips);
  // Start from a fresh check, so the repair answers today's rules and the clips as they are now.
  const workingClips = recheckAllClips(assignSceneNumbers(params.clips.map((c) => ({ ...c })), treatment.scenes), treatment);
  const byScene = groupClipsByScene(workingClips, treatment.scenes);
  const scenes = treatment.scenes.filter((sc) => (byScene.get(sc.number) || []).some(isRepairable));
  const totals = { asked: 0, improved: 0, left: 0 };
  if (scenes.length === 0) {
    return { clips: workingClips, ...totals, scenes: 0, stoppedByCap: false, aborted: false };
  }

  const position = new Map(workingClips.map((c, idx) => [c.index, idx]));
  const writing: ShotWriting = {
    treatment,
    systemShots: shotsSystemPrompt(firstFrames, params.frameGrid),
    modelSettings,
    askJson,
    onLog,
    signal,
    appearanceFromReferences,
    firstFrames,
    cameraViews,
    openingHookClipIndices: openingHookClips(workingClips, treatment),
  };
  let scenesDone = 0;
  const poolRes = await runPool(
    scenes,
    modelSettings.concurrency,
    async (scene) => {
      if (signal?.aborted) return;
      const sceneClips = (byScene.get(scene.number) || []).map((c) => ({ ...c }));
      const saturated = analyzeVisualVariety(workingClips).filter((m) => m.saturated).map((m) => m.label);
      const brief = sceneBrief(writing, workingClips, scene, sceneClips, saturated);
      const commit = () => {
        for (const updated of sceneClips) {
          const pos = position.get(updated.index);
          if (pos !== undefined) workingClips[pos] = updated;
        }
        onSceneComplete(sceneClips, scenesDone, scenes.length);
      };
      try {
        const result = await repairSceneClips({ writing, brief, sceneClips, mayRewrite: (c) => c.source === 'ai' && c.prompt.trim().length > 0 });
        totals.asked += result.asked;
        totals.improved += result.improved;
        totals.left += result.left;
        scenesDone++;
        commit();
      } catch (err: unknown) {
        // A round that finished before the stop keeps its better versions.
        commit();
        throw err;
      }
    },
    signal
  );

  return { clips: overlayRunVarietyIssues(workingClips), ...totals, scenes: scenes.length, stoppedByCap: poolRes.stoppedByCap, aborted: poolRes.aborted };
}

export async function runRegenerateSingleClip(params: {
  allClips: ClipRecord[];
  targetClipIndex: number;
  treatment: Treatment;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  /** Clips are rendered from reference pictures of the cast (the Ref2VA storyboard). */
  appearanceFromReferences?: boolean;
  /** Each clip starts on a first frame: write a still frame and a motion from it. */
  firstFrames?: boolean;
  /** Story places have a picture per camera view; otherwise one picture, from their first view. */
  cameraViews?: boolean;
  /** The run's frame grid: the writer is told which video model renders the clips. */
  frameGrid?: FrameGridId;
}): Promise<ClipRecord[]> {
  if (params.treatment.narrative) {
    return (await writeDirected({ ...params, clips: params.allClips, onSceneComplete: () => {} }, params.targetClipIndex)).clips;
  }
  const { allClips, targetClipIndex, modelSettings, askJson, onLog, signal, appearanceFromReferences, firstFrames, cameraViews } = params;
  const treatment = withIntroductions(params.treatment, allClips);
  const target = allClips.find((c) => c.index === targetClipIndex);
  if (!target) {
    throw new Error(`Clip ${targetClipIndex} not found.`);
  }

  const scene =
    treatment.scenes.find(
      (s) => target.firstCue >= s.first_cue && target.firstCue <= s.last_cue
    ) || treatment.scenes[0];

  if (!scene) {
    throw new Error('Write or save a treatment first so this clip has scene context.');
  }

  const byScene = groupClipsByScene(allClips, treatment.scenes);
  const sceneClips = (byScene.get(scene.number) || [target]).map((c) => ({ ...c }));

  const existingFlags = target.issues.map((i) => `${i.rule}: ${i.message}`);
  const rewriteProblems = new Map<number, string[]>([
    [
      target.index,
      existingFlags.length > 0
        ? existingFlags
        : ['write a visually fresher, more compelling alternative with a distinct framing and light source that shows this narration more exactly'],
    ],
  ]);

  const avoidMotifs = analyzeVisualVariety(allClips, target.index)
    .filter((m) => m.saturated)
    .map((m) => m.label);

  const writing: ShotWriting = {
    treatment,
    systemShots: shotsSystemPrompt(firstFrames, params.frameGrid),
    modelSettings,
    askJson,
    onLog,
    signal,
    appearanceFromReferences,
    firstFrames,
    cameraViews,
    openingHookClipIndices: openingHookClips(allClips, treatment),
  };
  const brief = sceneBrief(writing, allClips, scene, sceneClips, avoidMotifs);
  const userMsg = buildSceneUserMessage({ ...brief, sceneClips, rewriteProblems });

  const maxOutputTokens = 8000 + 4 * targetWords(target.actualSeconds);
  const res = await askJson<ShotsResponse>(writing.systemShots, userMsg, 'shots', {
    maxOutputTokens,
    temperature: 0.75,
    thinking: modelSettings.shotsThinking,
    label: `Regenerate clip ${target.index}`,
    signal,
  });

  const shot = readShots(res, (num) => num === target.index, treatment.characters, treatment.sound).get(target.index) ?? { prompt: '', frame: '', view: '' };
  if (!shot.prompt) {
    throw new Error(`Gemini did not return a prompt for clip ${target.index}.`);
  }

  const regenerated = sceneClips.find((c) => c.index === target.index)!;
  applyShot(regenerated, shot, writing);
  regenerated.rewritten = true;
  checkScene(sceneClips, treatment);
  // A regenerated clip that a rule blocks gets one repair round; the better version stays.
  if (regenerated.issues.some((i) => i.severity === 'error')) {
    await repairSceneClips({ writing, brief, sceneClips, mayRewrite: (c) => c.index === target.index, rounds: 1 });
  }

  const updatedByIdx = new Map(sceneClips.map((c) => [c.index, c]));
  onLog('info', `Regenerated clip ${target.index} in scene ${scene.number}.`);

  return overlayRunVarietyIssues(allClips.map((c) => updatedByIdx.get(c.index) ?? c));
}
