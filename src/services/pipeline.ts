import { SYSTEM_IMAGES, SYSTEM_LOOK, SYSTEM_MORE_PLACES, SYSTEM_PLACE_KINDS, SYSTEM_PLACE_LAYOUTS, SYSTEM_SCENES, shotsSystemPrompt } from '../constants';
import type {
  AskJsonFn,
  ClipRecord,
  CutClipPlan,
  CreativeDirectionSettings,
  ModelSettings,
  RunRecord,
  SrtCue,
  Treatment,
  TreatmentCharacter,
  TreatmentCheckpoint,
  TreatmentLocation,
  TreatmentLook,
  TreatmentScene,
  TreatmentStageId,
} from '../types';
import {
  analyzeVisualVariety,
  checkSceneClips,
  overlayRunVarietyIssues,
  targetWords,
} from '../utils/checker';
import { buildClipRecordsFromCut, planCut } from '../utils/cut';
import {
  buildCastBlock,
  checkContextFor,
  buildCreativeDirectionBlock,
  imagesToRedo,
  crowdedPlaces,
  cleanLocationName,
  withoutPassingStates,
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
  normalizeViews,
  fixedThingsOnly,
  clipSettingViews,
  placeBreaks,
  placeShareWarnings,
  placeHopWarnings,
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
import {
  describeCheckpoint,
  newTreatmentCheckpoint,
  stageDone,
  treatmentFingerprint,
  usableCheckpoint,
} from '../utils/treatmentCheckpoint';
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

/** The shots of a response for the clips asked, by clip number, with whitespace tidied. */
function readShots(res: ShotsResponse, wanted: (clip: number) => boolean): Map<number, WrittenShot> {
  const tidy = (text?: string) => (text || '').replace(/\s+/g, ' ').trim();
  const shots = new Map<number, WrittenShot>();
  for (const item of res.shots || []) {
    const num = typeof item.clip === 'number' ? Math.trunc(item.clip) : parseInt(String(item.clip), 10);
    if (wanted(num)) shots.set(num, { prompt: tidy(item.prompt), frame: tidy(item.frame), view: normalizeViewKey(item.view) });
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
 * Gives each story place without one a layout (where its fixed things are) and two or three fixed camera views,
 * in place. One small call; if it fails, the places keep their descriptions alone.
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
  const places = locations.filter((l) => l.kind === 'story' && !(l.layout || '').trim());
  if (places.length === 0) return;
  const byIdAll = new Map(locations.map((l) => [l.id.toUpperCase(), l]));
  const list = places
    .map((l) => `${l.id}: ${l.name}: ${l.description}${l.sameAs ? ` (the same place as ${l.sameAs}: give it the same layout, which holds no weather or light)` : ''}`)
    .join('\n');
  const cast = characters.map((c) => `${c.id}: ${c.name} (${c.tag})`).join('\n');
  const user = `STORY PLACES\n${list}\n\nCAST\n${cast || 'none'}\n\nTHE NARRATION:\n${numberedNarration}\n\nGive every story place its layout and views now.`;
  let res: PlaceLayoutsResponse;
  try {
    res = await askJson<PlaceLayoutsResponse>(SYSTEM_PLACE_LAYOUTS, user, 'layouts', {
      maxOutputTokens: 6000,
      temperature: 0.3,
      thinking: 'minimal',
      label: 'Story place layouts',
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
    const views = normalizeViews(answer?.views).map((v) => ({ ...v, camera: fixedThingsOnly(v.camera) }));
    if (layout) place.layout = layout;
    if (views.length > 0) place.views = views;
    if (layout || views.length > 0) done.push(`${place.id} (${views.map((v) => v.key).join(', ') || 'no views'})`);
  }
  // Another visit to a place has that place's fixed things where they are.
  for (const place of places) {
    const original = place.sameAs ? byIdAll.get(place.sameAs.toUpperCase()) : undefined;
    if (original?.layout?.trim()) place.layout = original.layout;
  }
  onLog('info', `story place layouts: ${done.join('; ') || 'none given'}`);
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

/** The fingerprint a treatment checkpoint of this run must carry to be resumed. */
export function treatmentFingerprintFor(run: RunRecord, clips: ClipRecord[]): string {
  return treatmentFingerprint({
    storyCues: getStoryCues(run.cues, run.brandingApplied, run.introCueEnd, run.outroCueStart),
    style: run.style,
    clipGroups: sharedClipGroups(run, clips),
    chunkMax: TREATMENT_CHUNK_MAX,
  });
}

export async function runWriteTreatment(params: {
  run: RunRecord;
  clips: ClipRecord[];
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  onProgress?: (detail: string) => void;
  signal?: AbortSignal;
  /** A checkpoint to resume from; ignored when it is stale (another style, narration or cut). */
  checkpoint?: TreatmentCheckpoint | null;
  /** Called with a fresh copy of the checkpoint after every pass and chunk, to be saved. */
  onCheckpoint?: (checkpoint: TreatmentCheckpoint) => void;
}): Promise<WriteTreatmentResult> {
  const { run, clips, modelSettings, askJson, onLog, onProgress, signal, onCheckpoint } = params;
  const storyCues = getStoryCues(run.cues, run.brandingApplied, run.introCueEnd, run.outroCueStart);

  if (storyCues.length === 0) {
    throw new Error('There are no story cues to plan. Check your SRT file or branding line counts.');
  }

  const direction = resolveCreativeDirection(run.style);
  const directionBlock = buildCreativeDirectionBlock(direction);
  const numberedNarration = storyCues.map((c) => `[${c.number}] ${c.text}`).join('\n');
  const fixedLook = run.style.look.trim();
  const chunks = balancedChunks(storyCues, TREATMENT_CHUNK_MAX);
  // Short lines the cut joins into one clip: one take shows one place, so the images keep each group in one place.
  const clipGroups = sharedClipGroups(run, clips);
  const fingerprint = treatmentFingerprint({ storyCues, style: run.style, clipGroups, chunkMax: TREATMENT_CHUNK_MAX });

  const resumed = usableCheckpoint(params.checkpoint, fingerprint, chunks.length);
  if (params.checkpoint && !resumed) {
    onLog('warn', 'The saved treatment progress no longer matches this run (its narration, style or cut changed), so the treatment starts over.');
  }
  const cp: TreatmentCheckpoint = resumed
    ? structuredClone(resumed)
    : newTreatmentCheckpoint(fingerprint, chunks.length, (run.name || 'Untitled Documentary').trim());
  if (resumed) onLog('info', `Resuming the treatment from: ${describeCheckpoint(cp)}.`);
  const save = (patch: Partial<TreatmentCheckpoint>) => {
    Object.assign(cp, patch, { updatedAt: new Date().toISOString() });
    onCheckpoint?.(structuredClone(cp));
  };
  const done = (stage: TreatmentStageId) => stageDone(cp.next, stage);
  const throwIfStopped = (res: { aborted: boolean; stoppedByCap: boolean }) => {
    if (res.aborted) throw new Error('Treatment writing was stopped before all chunks finished.');
    if (res.stoppedByCap) throw new SpendingCapError('Treatment writing paused because the spending cap was reached.');
  };

  // Stage 6a: The Look
  if (!done('look')) {
    onProgress?.('Planning the look, cast, and locations…');
    const placesNeeded = wantsSymbolicPlaces(direction) ? minMysticalPlaces(storyCues.length) : 0;
    const placesBlock =
      placesNeeded > 0
        ? `\n\nTHE PLACES NEEDED: the narration has ${storyCues.length} lines, and each symbolic place or emblem space hosts at most about ${Math.floor(storyCues.length / 8)} of their images (one in eight), so make at least ${placesNeeded} symbolic places and emblem spaces together, each with its own landmark.`
        : '';
    let lookUser = `${directionBlock}\n\nThe narration, ${storyCues.length} cues, numbered:\n\n${numberedNarration}${placesBlock}\n\nWrite the look, characters and locations now.`;
    if (fixedLook) {
      lookUser += `\n\nTHE STYLE IS FIXED: ${fixedLook}. Use it as look.style, choose the palette, camera, light and texture to suit it, and design characters and locations that read clearly in this style.`;
    }

    const lookRaw = await askJson<LookResponse>(SYSTEM_LOOK, lookUser, 'look', {
      maxOutputTokens: 24000,
      temperature: 0.7,
      thinking: modelSettings.treatmentThinking,
      label: 'The look',
      signal,
    });

    const look: TreatmentLook = {
      style: fixedLook || lookRaw.look?.style?.trim() || 'Muted atmospheric documentary visual style.',
      palette: lookRaw.look?.palette?.trim() || 'Muted slate, ochre, deep indigo, warm candlelight gold.',
      camera: lookRaw.look?.camera?.trim() || 'Measured medium and close compositions with deliberate single camera moves.',
      light: lookRaw.look?.light?.trim() || 'Chiaroscuro practical candlelight and cool moonlight.',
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
        tag: (c.tag || c.name || `figure ${idx + 1}`).trim(),
        appearance: (c.appearance || '').trim(),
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
    save({ title: (lookRaw.title || run.name || 'Untitled Documentary').trim(), look, characters, locations: draftLocations, next: 'kinds' });
  }

  // Story places are kept to the story's own events; the look sometimes leaves the kinds out.
  if (!done('kinds')) {
    const sorted = await withLocationKinds({
      locations: cp.locations!,
      numberedNarration,
      modelSettings,
      askJson,
      onLog,
      signal,
    });
    save({ locations: sorted, next: 'places' });
  }

  // Enough symbolic places and emblem spaces that the metaphors spread without filling every one.
  if (!done('places')) {
    const enough = await withEnoughPlaces({
      locations: cp.locations!,
      look: cp.look!,
      lineCount: storyCues.length,
      numberedNarration,
      direction,
      directionBlock,
      modelSettings,
      askJson,
      onLog,
      signal,
    });
    save({ locations: enough, next: 'layouts' });
  }

  // Story places get one fixed geography and two or three camera views, so every shot of them agrees.
  if (!done('layouts')) {
    const laidOut = cp.locations!.map((l) => ({ ...l }));
    await withPlaceLayouts({ locations: laidOut, characters: cp.characters!, numberedNarration, askJson, onLog, signal });
    save({ locations: laidOut, next: 'images' });
    onLog('info', 'look written');
    for (const warning of poseTagWarnings(cp.characters!)) onLog('warn', warning);
  }

  const look = cp.look!;
  const characters = cp.characters!;
  const locations = cp.locations!;
  const fallbackLocation = locations[0]?.id || 'L1';
  const castBlock = buildCastBlock(look, characters, locations);

  // Stage 6b: Chunks of story cues. Images go in order, each chunk told where the last left the story;
  // scenes then run in parallel, since every image is known by then.
  const imagesByCue: Record<number, string> = { ...cp.images };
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

  if (!done('images')) {
    const startAt = Math.min(cp.imageChunksDone, chunks.length);
    const imagesResult = await runPool(
      chunks.slice(startAt),
      1,
      async (chunk, offset) => {
        const chunkIdx = startAt + offset;
        const firstNum = chunk[0].number;
        const lastNum = chunk[chunk.length - 1].number;
        const linesBlock = chunk.map((c) => `[${c.number}] ${c.text}`).join('\n');
        const tally = symbolicPlaceTally(placed(), firstNum, storyCues.length);
        const shared = clipGroups.filter(([a, b]) => a >= firstNum && b <= lastNum);
        const sharedBlock =
          shared.length > 0
            ? `LINES THAT SHARE ONE CLIP (the cut joins each group into one take, and one take shows one place: set each group's lines in the same place): ${shared.map(([a, b]) => `${a}-${b}`).join(', ')}\n\n`
            : '';
        const imagesUser = `${directionBlock}\n\n${castBlock}\n\n${storySoFar(chunkIdx)}${tally ? `${tally}\n\n` : ''}${sharedBlock}THE LINES (${firstNum} to ${lastNum}):\n${linesBlock}\n\nGive every line from ${firstNum} to ${lastNum} its image now.`;

        const imgRes = await askJson<ImagesResponse>(SYSTEM_IMAGES, imagesUser, 'images', {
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
        const finished = chunkIdx + 1;
        save({ images: { ...imagesByCue }, imageChunksDone: finished, ...(finished >= chunks.length ? { next: 'redo' as const } : {}) });
        onLog('info', `images: chunk ${finished} of ${chunks.length}`);
        onProgress?.(`Line images planned: chunk ${finished} of ${chunks.length}`);
      },
      signal
    );
    throwIfStopped(imagesResult);
    if (cp.next === 'images') save({ next: 'redo' });
  }

  // Strangers with no reference picture, and too many images in no place, are planned again once.
  if (!done('redo')) {
    onProgress?.('Checking the line images…');
    await redoImages({ imagesByCue, storyCues, locations, characters, direction, directionBlock, castBlock, modelSettings, askJson, onLog, signal, placed: placed(), clipGroups });
    save({ images: { ...imagesByCue }, next: 'spread' });
  }
  // Then no symbolic place keeps more than about one image in eight.
  if (!done('spread')) {
    await spreadCrowdedPlaces({ placed, imagesByCue, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal, clipGroups });
    save({ images: { ...imagesByCue }, next: 'scenes' });
  }

  if (!done('scenes')) {
    const scenesByChunk: Array<TreatmentScene[] | null> = [...cp.scenesByChunk];
    const todo = chunks.map((_, i) => i).filter((i) => !scenesByChunk[i]);
    const poolResult = await runPool(
      todo,
      modelSettings.concurrency,
      async (chunkIdx) => {
        const chunk = chunks[chunkIdx];
        const firstNum = chunk[0].number;
        const lastNum = chunk[chunk.length - 1].number;
        const prevCue = chunkIdx > 0 ? chunks[chunkIdx - 1][chunks[chunkIdx - 1].length - 1] : null;
        const prevLine = prevCue ? `The narration just before this stretch ends: ${prevCue.text}\n\n` : '';
        const whereabouts = chunkIdx > 0 ? buildWhereaboutsBlock(placed(), firstNum) : '';
        const cuesWithImages = chunk
          .map((c) => {
            const img = imagesByCue[c.number];
            return img ? `[${c.number}] ${c.text}\n     image: ${img}` : `[${c.number}] ${c.text}`;
          })
          .join('\n');

        const scenesUser = `${directionBlock}\n\n${castBlock}\n\n${prevLine}${whereabouts ? `${whereabouts}\n\n` : ''}THE CUES TO DIVIDE (${firstNum} to ${lastNum}):\n${cuesWithImages}\n\nDivide cues ${firstNum} to ${lastNum} into scenes now.`;

        const sceneRes = await askJson<ScenesResponse>(SYSTEM_SCENES, scenesUser, 'scenes', {
          maxOutputTokens: 24000,
          temperature: 0.7,
          thinking: modelSettings.treatmentThinking,
          label: `Scenes (chunk ${chunkIdx + 1}/${chunks.length})`,
          signal,
        });

        scenesByChunk[chunkIdx] = repairScenes(sceneRes.scenes || [], firstNum, lastNum, fallbackLocation);
        const finished = scenesByChunk.filter(Boolean).length;
        save({ scenesByChunk: [...scenesByChunk] });
        onLog('info', `scenes: chunk ${finished} of ${chunks.length}`);
        onProgress?.(`Scenes planned: chunk ${finished} of ${chunks.length}`);
      },
      signal
    );
    throwIfStopped(poolResult);
    save({ next: 'vary' });
  }

  if (!done('vary')) {
    // Scenes keep the people they were built around; an example cast outside its lines gets wider lines.
    const cast = reconcileSceneCast(cp.scenesByChunk.flatMap((s) => s ?? []), characters);
    for (const note of cast.notes) onLog('info', note);

    const planned: Treatment = {
      title: cp.title,
      look,
      characters: cast.characters,
      locations,
      scenes: cast.scenes,
      images: { ...imagesByCue },
      styleFixed: fixedLook,
      sound: run.style.sound,
      direction,
    };
    const varied = await varyRepeatedImages({ treatment: planned, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal });
    save({ treatment: varied, next: 'spread-final' });
  }

  // The passes after the first check (spreading, varying) write new images: check them all once more.
  const varied = cp.treatment!;
  const finalImages = { ...varied.images };
  const placedFinal = (): PlacedImages => ({ ...varied, images: { ...finalImages } });
  // With the scenes known, an image of people that names no place is set where its scene is: a place can fill up again.
  if (!done('spread-final')) {
    await spreadCrowdedPlaces({
      placed: placedFinal, imagesByCue: finalImages, storyCues, directionBlock, castBlock, modelSettings, askJson, onLog, signal, stage: 'final', clipGroups,
    });
    save({ treatment: { ...varied, images: { ...finalImages } }, next: 'redo-final' });
  }
  await redoImages({
    imagesByCue: finalImages, storyCues, locations: varied.locations, characters: varied.characters, direction, directionBlock, castBlock,
    modelSettings, askJson, onLog, signal, stage: 'final', placed: placedFinal(), clipGroups,
  });
  const treatment: Treatment = { ...varied, images: finalImages };
  const narrationByCue = Object.fromEntries(storyCues.map((c) => [c.number, c.text]));
  for (const left of imagesToRedo(finalImages, treatment.locations, treatment.characters, direction.visualWorld, narrationByCue)) {
    if (left.reasons.every((r) => r.includes('no location'))) continue;
    onLog('warn', `Line ${left.cue} still ${left.reasons.join(' and ')}: ${finalImages[left.cue]}`);
  }
  for (const warning of [...standInWarnings(treatment), ...placeShareWarnings(treatment), ...placeHopWarnings(treatment)]) onLog('warn', warning);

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
    res = await askJson<ImagesResponse>(SYSTEM_IMAGES, user, 'images', {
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
    res = await askJson<ImagesResponse>(SYSTEM_IMAGES, user, 'images', {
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
async function varyRepeatedImages(params: {
  treatment: Treatment;
  storyCues: SrtCue[];
  directionBlock: string;
  castBlock: string;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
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
    res = await askJson<ImagesResponse>(SYSTEM_IMAGES, varyUser, 'images', {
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

/** The first story clips, up to four and 45 s, that get the opening hook when the direction asks for one. */
function openingHookClips(clips: ClipRecord[], treatment: Treatment): Set<number> {
  const hooks = new Set<number>();
  if (!resolveCreativeDirection(treatment.direction).hookBoost) return hooks;
  let hookSeconds = 0;
  for (const clip of clips) {
    if (clip.source === 'brand') continue;
    if (hooks.size >= 4 || hookSeconds >= 45) break;
    hooks.add(clip.index);
    hookSeconds += clip.actualSeconds;
  }
  return hooks;
}

/**
 * Rewrites, in one call, the clips of a scene named in rewriteProblems, then checks the scene again. The clips are
 * changed in place. If the call fails, the clips keep their prompts (a stop or the spending cap is passed on).
 */
async function rewriteSceneClips(p: {
  sceneClips: ClipRecord[];
  rewriteProblems: Map<number, string[]>;
  treatment: Treatment;
  scene: TreatmentScene;
  prevScene?: TreatmentScene;
  nextScene?: TreatmentScene;
  openingHookClipIndices: Set<number>;
  avoidMotifs: string[];
  alreadyShown: ReturnType<typeof shotsAlreadyShown>;
  recentOpenings: string[];
  appearanceFromReferences?: boolean;
  firstFrames?: boolean;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  label: string;
}): Promise<void> {
  const { sceneClips, rewriteProblems, treatment, scene, appearanceFromReferences, firstFrames, signal } = p;
  const rewriteWordSum = sceneClips
    .filter((c) => rewriteProblems.has(c.index))
    .reduce((sum, c) => sum + targetWords(c.actualSeconds), 0);
  const rewriteMsg = buildSceneUserMessage({
    appearanceFromReferences,
    firstFrames,
    treatment,
    scene,
    prevScene: p.prevScene,
    nextScene: p.nextScene,
    sceneClips,
    rewriteProblems,
    openingHookClipIndices: p.openingHookClipIndices,
    avoidMotifs: p.avoidMotifs,
    alreadyShown: p.alreadyShown,
    recentOpenings: p.recentOpenings,
  });

  try {
    const rewriteRes = await p.askJson<ShotsResponse>(shotsSystemPrompt(firstFrames), rewriteMsg, 'shots', {
      maxOutputTokens: 8000 + 4 * rewriteWordSum,
      temperature: 0.7,
      thinking: p.modelSettings.shotsThinking,
      label: p.label,
      signal,
    });

    const rewriteMap = readShots(rewriteRes, (num) => rewriteProblems.has(num));
    for (const clip of sceneClips) {
      if (!rewriteProblems.has(clip.index)) continue;
      const shot = rewriteMap.get(clip.index);
      if (shot?.prompt) {
        clip.prompt = shot.prompt;
        clip.source = 'ai';
        clip.status = 'ready';
        clip.error = undefined;
        markWritten(clip, shot, treatment, appearanceFromReferences, firstFrames);
      }
      clip.rewritten = true;
    }

    // Re-check once after rewrite
    const checked = checkSceneClips(sceneClips, treatment.styleFixed, treatment.characters, treatment.locations, checkContextFor(treatment));
    for (const clip of sceneClips) {
      clip.issues = checked.get(clip.index) ?? [];
    }
  } catch (rewriteErr: unknown) {
    if (rewriteErr instanceof SpendingCapError || isAbortError(rewriteErr)) {
      throw rewriteErr;
    }
    p.onLog(
      'warn',
      `Scene ${scene.number}: rewrite attempt failed (${rewriteErr instanceof Error ? rewriteErr.message : String(rewriteErr)}); keeping its prompts.`
    );
  }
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
}): Promise<{ clips: ClipRecord[]; stoppedByCap: boolean; aborted: boolean }> {
  const { modelSettings, askJson, onSceneComplete, onLog, signal, appearanceFromReferences, firstFrames } = params;
  const systemShots = shotsSystemPrompt(firstFrames);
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

  const openingHookClipIndices = openingHookClips(workingClips, treatment);

  const poolRes = await runPool(
    scenesToProcess,
    modelSettings.concurrency,
    async (scene) => {
      if (signal?.aborted) return;

      const scIndex = treatment.scenes.findIndex((s) => s.number === scene.number);
      const prevScene = scIndex > 0 ? treatment.scenes[scIndex - 1] : undefined;
      const nextScene =
        scIndex >= 0 && scIndex < treatment.scenes.length - 1
          ? treatment.scenes[scIndex + 1]
          : undefined;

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

      // What earlier scenes already showed in the places this scene is staged in.
      const alreadyShown = shotsAlreadyShown(
        treatment,
        workingClips,
        sceneSettingIds(treatment, scene, currentSceneClips),
        new Set(currentSceneClips.map((c) => c.index))
      );

      const openingsBefore = recentOpenings(workingClips, Math.min(...currentSceneClips.map((c) => c.index)));

      const userMessage = buildSceneUserMessage({
        appearanceFromReferences,
        firstFrames,
        treatment,
        scene,
        prevScene,
        nextScene,
        sceneClips: clipsToAsk,
        openingHookClipIndices,
        avoidMotifs: saturatedSoFar,
        alreadyShown,
        recentOpenings: openingsBefore,
      });

      try {
        const shotsRes = await askJson<ShotsResponse>(systemShots, userMessage, 'shots', {
          maxOutputTokens,
          temperature: 0.7,
          thinking: modelSettings.shotsThinking,
          label: `Scene ${scene.number} shots`,
          signal,
        });

        const returnedMap = readShots(shotsRes, (num) => askedSet.has(num));

        for (const clip of currentSceneClips) {
          if (!askedSet.has(clip.index)) continue;
          const shot = returnedMap.get(clip.index) ?? { prompt: '', frame: '', view: '' };
          const text = shot.prompt;
          clip.prompt = text;
          clip.source = text ? 'ai' : 'pending';
          clip.status = text ? 'ready' : 'failed';
          clip.error = text ? undefined : 'Model omitted this clip from its response.';
          clip.rewritten = false;
          markWritten(clip, shot, treatment, appearanceFromReferences, firstFrames);
        }

        // First check
        let checked = checkSceneClips(currentSceneClips, treatment.styleFixed, treatment.characters, treatment.locations, checkContextFor(treatment));
        for (const clip of currentSceneClips) {
          clip.issues = checked.get(clip.index) ?? [];
        }

        // Rewrite ONCE if any asked clip has errors
        const rewriteProblems = new Map<number, string[]>();
        for (const clip of currentSceneClips) {
          if (!askedSet.has(clip.index)) continue;
          const errs = clip.issues.filter((i) => i.severity === 'error');
          if (errs.length > 0) {
            rewriteProblems.set(
              clip.index,
              errs.map((e) => `${e.rule}: ${e.message}`)
            );
          }
        }

        if (rewriteProblems.size > 0 && !signal?.aborted) {
          onLog(
            'info',
            `Scene ${scene.number}: rewriting ${rewriteProblems.size} flagged clip${rewriteProblems.size === 1 ? '' : 's'} once…`
          );
          await rewriteSceneClips({
            sceneClips: currentSceneClips,
            rewriteProblems,
            treatment,
            scene,
            prevScene,
            nextScene,
            openingHookClipIndices,
            avoidMotifs: saturatedSoFar,
            alreadyShown,
            recentOpenings: openingsBefore,
            appearanceFromReferences,
            firstFrames,
            modelSettings,
            askJson,
            onLog,
            signal,
            label: `Scene ${scene.number} rewrite`,
          });
        }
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
 * Rewrites the clips problemsFor names, scene by scene and in parallel, each scene in one call with its own problems
 * (failed, flagged by the checker, in another format, or asked for again). Hand-edited and branded clips are never
 * touched. A scene whose call fails keeps its prompts, so nothing is lost; each scene is reported as it finishes.
 */
export async function runRewriteClips(params: {
  clips: ClipRecord[];
  treatment: Treatment;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  appearanceFromReferences?: boolean;
  firstFrames?: boolean;
  /** The problems to fix in a clip, or null to leave it as it is. */
  problemsFor: (clip: ClipRecord) => string[] | null;
  /** What the calls are, for the log and the usage list: "Scene 4 fix". */
  what: string;
  onSceneComplete?: (updatedSceneClips: ClipRecord[], scenesDone: number, scenesTotal: number) => void;
}): Promise<{ clips: ClipRecord[]; stoppedByCap: boolean; aborted: boolean; asked: number; changed: number }> {
  const { modelSettings, askJson, onLog, signal, appearanceFromReferences, firstFrames, problemsFor, what, onSceneComplete } = params;
  const treatment = withIntroductions(params.treatment, params.clips);
  const workingClips = assignSceneNumbers(params.clips.map((c) => ({ ...c })), treatment.scenes);
  const byScene = groupClipsByScene(workingClips, treatment.scenes);
  const clipIndexMap = new Map<number, number>();
  workingClips.forEach((c, idx) => clipIndexMap.set(c.index, idx));

  const problemsByScene = new Map<number, Map<number, string[]>>();
  for (const scene of treatment.scenes) {
    const problems = new Map<number, string[]>();
    for (const clip of byScene.get(scene.number) || []) {
      if (clip.source === 'brand' || clip.source === 'manual') continue;
      const list = problemsFor(clip);
      if (list && list.length > 0) problems.set(clip.index, list);
    }
    if (problems.size > 0) problemsByScene.set(scene.number, problems);
  }
  const scenes = treatment.scenes.filter((s) => problemsByScene.has(s.number));
  const asked = [...problemsByScene.values()].reduce((n, m) => n + m.size, 0);
  if (scenes.length === 0) {
    onLog('info', `${what}: no clips to rewrite.`);
    return { clips: workingClips, stoppedByCap: false, aborted: false, asked: 0, changed: 0 };
  }

  const openingHookClipIndices = openingHookClips(workingClips, treatment);
  let scenesDone = 0;
  let changed = 0;
  const poolRes = await runPool(
    scenes,
    modelSettings.concurrency,
    async (scene) => {
      if (signal?.aborted) return;
      const scIndex = treatment.scenes.findIndex((s) => s.number === scene.number);
      const sceneClips = (byScene.get(scene.number) || []).map((c) => ({ ...c }));
      const rewriteProblems = problemsByScene.get(scene.number)!;
      const before = new Map(sceneClips.map((c) => [c.index, `${c.prompt}\n${c.framePrompt ?? ''}`]));
      await rewriteSceneClips({
        sceneClips,
        rewriteProblems,
        treatment,
        scene,
        prevScene: scIndex > 0 ? treatment.scenes[scIndex - 1] : undefined,
        nextScene: scIndex >= 0 && scIndex < treatment.scenes.length - 1 ? treatment.scenes[scIndex + 1] : undefined,
        openingHookClipIndices,
        avoidMotifs: analyzeVisualVariety(workingClips).filter((m) => m.saturated).map((m) => m.label),
        alreadyShown: shotsAlreadyShown(
          treatment,
          workingClips,
          sceneSettingIds(treatment, scene, sceneClips),
          new Set(sceneClips.map((c) => c.index))
        ),
        recentOpenings: recentOpenings(workingClips, Math.min(...sceneClips.map((c) => c.index))),
        appearanceFromReferences,
        firstFrames,
        modelSettings,
        askJson,
        onLog,
        signal,
        label: `Scene ${scene.number} ${what.toLowerCase()}`,
      });
      let sceneChanged = 0;
      for (const clip of sceneClips) {
        if (rewriteProblems.has(clip.index) && before.get(clip.index) !== `${clip.prompt}\n${clip.framePrompt ?? ''}`) sceneChanged++;
        const pos = clipIndexMap.get(clip.index);
        if (pos !== undefined) workingClips[pos] = clip;
      }
      changed += sceneChanged;
      scenesDone++;
      const left = sceneClips.filter((c) => rewriteProblems.has(c.index) && c.issues.some((i) => i.severity === 'error')).length;
      onLog(
        'info',
        `${what}: scene ${scene.number} rewrote ${sceneChanged} of ${rewriteProblems.size} clip${rewriteProblems.size === 1 ? '' : 's'}${left > 0 ? `, ${left} still with errors` : ''}.`
      );
      onSceneComplete?.(sceneClips, scenesDone, scenes.length);
    },
    signal
  );

  return { clips: overlayRunVarietyIssues(workingClips), stoppedByCap: poolRes.stoppedByCap, aborted: poolRes.aborted, asked, changed };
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
  /** The director's note on what to change, followed before anything else. */
  note?: string;
  /** Keep the clip's first frame as it is and write only the motion from it (first-frame clips only). */
  keepFrame?: boolean;
}): Promise<ClipRecord[]> {
  const { allClips, targetClipIndex, modelSettings, askJson, onLog, signal, appearanceFromReferences, firstFrames } = params;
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

  const scIdx = treatment.scenes.findIndex((s) => s.number === scene.number);
  const prevScene = scIdx > 0 ? treatment.scenes[scIdx - 1] : undefined;
  const nextScene =
    scIdx >= 0 && scIdx < treatment.scenes.length - 1
      ? treatment.scenes[scIdx + 1]
      : undefined;

  const byScene = groupClipsByScene(allClips, treatment.scenes);
  const sceneClips = (byScene.get(scene.number) || [target]).map((c) => ({ ...c }));

  const existingFlags = target.issues.map((i) => `${i.rule}: ${i.message}`);
  const note = (params.note || '').replace(/\s+/g, ' ').trim();
  const keptFrame = params.keepFrame && firstFrames && target.writtenForFirstFrame && (target.framePrompt || '').trim()
    ? target.framePrompt!.trim()
    : '';
  const problems = [
    ...(note ? [`THE DIRECTOR'S NOTE, to follow before anything else: ${note}`] : []),
    ...(keptFrame
      ? [`its first frame is fixed and stays exactly as it is: "${keptFrame}". Return that frame word for word and write only the motion from it`]
      : []),
    ...existingFlags,
  ];
  const rewriteProblems = new Map<number, string[]>([
    [
      target.index,
      problems.length > 0
        ? problems
        : ['write a visually fresher, more compelling alternative with a distinct framing and light source that shows this narration more exactly'],
    ],
  ]);

  const avoidMotifs = analyzeVisualVariety(allClips, target.index)
    .filter((m) => m.saturated)
    .map((m) => m.label);

  const openingHookClipIndices = openingHookClips(allClips, treatment);

  const alreadyShown = shotsAlreadyShown(
    treatment,
    allClips,
    sceneSettingIds(treatment, scene, sceneClips),
    new Set(sceneClips.map((c) => c.index))
  );

  const userMsg = buildSceneUserMessage({
    appearanceFromReferences,
    firstFrames,
    treatment,
    scene,
    prevScene,
    nextScene,
    sceneClips,
    rewriteProblems,
    openingHookClipIndices,
    avoidMotifs,
    alreadyShown,
    recentOpenings: recentOpenings(allClips, Math.min(...sceneClips.map((c) => c.index))),
  });

  const maxOutputTokens = 8000 + 4 * targetWords(target.actualSeconds);
  const res = await askJson<ShotsResponse>(shotsSystemPrompt(firstFrames), userMsg, 'shots', {
    maxOutputTokens,
    temperature: 0.75,
    thinking: modelSettings.shotsThinking,
    label: `Regenerate clip ${target.index}`,
    signal,
  });

  const shot = readShots(res, (num) => num === target.index).get(target.index) ?? { prompt: '', frame: '', view: '' };
  const newPrompt = shot.prompt;
  if (!newPrompt) {
    throw new Error(`Gemini did not return a prompt for clip ${target.index}.`);
  }

  const updatedSceneClips = sceneClips.map((c) =>
    c.index === target.index
      ? {
          ...c,
          prompt: newPrompt,
          source: 'ai' as const,
          status: 'ready' as const,
          error: undefined,
          rewritten: true,
          writtenForReferences: Boolean(appearanceFromReferences),
          writtenForFirstFrame: Boolean(firstFrames),
          // A kept frame stays as it was, whatever the model returned, and keeps its view.
          framePrompt: keptFrame ? target.framePrompt : firstFrames ? shot.frame : undefined,
          view: keptFrame
            ? target.view
            : firstFrames && shot.view && clipSettingViews(c, treatment).some((v) => v.key === shot.view) ? shot.view : undefined,
        }
      : c
  );

  const checked = checkSceneClips(updatedSceneClips, treatment.styleFixed, treatment.characters, treatment.locations, checkContextFor(treatment));
  const updatedByIdx = new Map<number, ClipRecord>();
  for (const c of updatedSceneClips) {
    updatedByIdx.set(c.index, {
      ...c,
      issues: checked.get(c.index) ?? [],
    });
  }

  onLog('info', `Regenerated clip ${target.index} in scene ${scene.number}${keptFrame ? ' (motion only, first frame kept)' : ''}${note ? ` with the note: ${note}` : ''}.`);

  return overlayRunVarietyIssues(allClips.map((c) => updatedByIdx.get(c.index) ?? c));
}
