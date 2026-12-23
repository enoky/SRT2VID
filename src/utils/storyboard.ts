import { artStyle, carryConflict } from './semantic';
import { assetDescription, assetKey, compileReference, directedVideo, directedFrame, token } from './h3';
import type { VisualAsset } from '../types';
/**
 * Builds the storyboard bundle for a chained WanGP queue runner: a first stage of reference images
 * (one per character seen in more than one clip or marked recurring, and per location), then, in first-frame
 * mode, a still of each clip's opening drawn from those images, then a MiniMax H3 Ref2VA video stage whose
 * clips name those images by placeholder and start on their frame. The format is described in
 * docs/storyboard-format.md.
 */
import {
  DEFAULT_STORYBOARD_SETTINGS,
  H3_IMAGE_MODEL_PATTERN,
  H3_IMAGE_PDMD_4_STEPS,
  NOT_VIDEO_MODEL_PATTERN,
  REF2VA_MAX_IMAGES,
  REF2VA_MODEL_PATTERN,
} from '../constants';
import type {
  ClipRecord,
  ExportSettings,
  LoraSpec,
  RunRecord,
  StoryboardSettings,
  StyleSettings,
  Treatment,
  LocationKind,
  LocationView,
  TreatmentCharacter,
  TreatmentLocation,
  TreatmentScene,
} from '../types';
import { assembleFinalPrompt, checkModelGridMismatch, clipKey, parseLoras, shotPrompt } from './exporter';
import {
  clipBeats,
  clipCast,
  clipSettingFor,
  expandIdsInImage,
  fixedThingsOnly,
  isOpenSetting,
  locationNamedIn,
  locationPhrase,
  type ClipBeat,
} from './treatment';
import { stripBuzzwords, withoutDoubledWords, withoutScreenContent } from './checker';
import { TAG_STOPWORDS, charactersInClip, containsPhrase, escapeRegExp, withExactTags, words } from './clipCharacters';
import { getFrameGrid } from './frameGrid';

export const STORYBOARD_FORMAT = 'srt2vid-storyboard';
/**
 * The newest bundle version this app writes. Version 2 lets a task name an earlier task of its own stage (each
 * first frame drawn from the previous one); a bundle without such a placeholder is still written as version 1,
 * so older runners take it.
 */
export const STORYBOARD_VERSION = 2;
export const STORYBOARD_FILE = 'storyboard.json';
export { MAX_CHARACTERS_PER_CLIP, charactersInClip } from './clipCharacters';


export interface StoryboardTask {
  /** Unique across the whole storyboard; file-name safe. The runner names the task's result after it. */
  key: string;
  label: string;
  /** Frame and video tasks: the clip's narration, for the runner's captions while the frames are checked. */
  narration?: string;
  purpose?: string;
  /** Video tasks only: the queue id the manifest gives this clip. */
  queue_id?: number;
  params: Record<string, unknown>;
}

export interface StoryboardStage {
  name: 'references' | 'views' | 'frames' | 'video';
  tasks: StoryboardTask[];
}

export interface Storyboard {
  format: typeof STORYBOARD_FORMAT;
  version: 1 | typeof STORYBOARD_VERSION;
  generated_by: string;
  title: string;
  srt_file_name: string;
  /** Stage names after which the runner stops until the user resumes. */
  pause_after: string[];
  stages: StoryboardStage[];
}

export interface StoryboardSummary {
  objectReferences?: number;
  characterReferences: number;
  locationReferences: number;
  clipsWithReferences: number;
  clipsWithoutReferences: number;
  /** Clips that start on a first frame drawn for them (0 when first frames are off). */
  firstFrames: number;
  /** First frames drawn from the previous frame of their scene as well. */
  continuityFrames: number;
  /** First frames drawn from the film's first frame in their place as well: a scene returning to a place. */
  placeFrames: number;
  /** What may still make shots disagree with each other, for the user to settle before rendering. */
  consistencyNotes: string[];
  /** Pictures of story places seen from their fixed camera views, drawn from each place's own picture. */
  viewReferences: number;
}

export interface StoryboardResult {
  storyboard: Storyboard;
  summary: StoryboardSummary;
}

export function resolveStoryboardSettings(exportSettings: ExportSettings): StoryboardSettings {
  return { ...DEFAULT_STORYBOARD_SETTINGS, ...(exportSettings.storyboard || {}) };
}

/**
 * Whether prompts for this run are written as a first frame and a motion from it: first frames are on and the
 * run is on MiniMax H3, the only grid the storyboard renders. An LTX run keeps whole-shot prompts.
 */
export function writesFirstFrames(run: Pick<RunRecord, 'exportSettings' | 'cutSettings'>, fallback: ExportSettings): boolean {
  return resolveStoryboardSettings(run.exportSettings ?? fallback).firstFrames && getFrameGrid(run.cutSettings?.frameGrid).id === 'minimax_h3';
}

export function characterKey(character: TreatmentCharacter): string {
  return `char_${safeKeyPart(character.id)}`;
}

export function locationKey(location: TreatmentLocation): string {
  return `loc_${safeKeyPart(location.id)}`;
}

/** A story place seen from one of its fixed views: loc_L1_passenger. */
export function viewKey(location: TreatmentLocation, view: LocationView): string {
  return `${locationKey(location)}_${safeKeyPart(view.key)}`;
}

/**
 * The view a clip's first frame is seen from: the one the writer chose, else the one whose name the frame's words
 * point to alone ("from the passenger seat" for a frame "from the passenger side"), else none.
 */
export function chooseView(views: LocationView[], chosen: string | undefined, frameText: string): LocationView | undefined {
  if (views.length === 0) return undefined;
  const picked = views.find((v) => v.key === chosen);
  if (picked) return picked;
  const lower = (frameText || '').toLowerCase();
  const nameWords = (v: LocationView) => new Set(words(`${v.key} ${v.name}`).filter((w) => w.length >= 4 && !TAG_STOPWORDS.has(w)));
  const scored = views.map((v) => {
    const others = new Set(views.filter((o) => o !== v).flatMap((o) => [...nameWords(o)]));
    return { v, score: [...nameWords(v)].filter((w) => !others.has(w) && containsPhrase(lower, w)).length };
  });
  const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
  return best.score > 0 ? best.v : undefined;
}

export { clipKey };

/** The first frame of a clip: frame_clip0007 for clip0007. */
export function frameKey(queueId: number): string {
  return `frame_${clipKey(queueId)}`;
}

/** The pDMD 4-step settings for an H3-Image task, or none for other image models or when fast images are off. */
export function imageAccelerator(modelType: string, settings: StoryboardSettings): Record<string, unknown> {
  if (!settings.fastImages || !H3_IMAGE_MODEL_PATTERN.test((modelType || '').trim())) return {};
  return { ...H3_IMAGE_PDMD_4_STEPS, activated_loras: [...H3_IMAGE_PDMD_4_STEPS.activated_loras] };
}

function safeKeyPart(id: string): string {
  return (id || '').trim().replace(/[^A-Za-z0-9_-]+/g, '_') || 'x';
}

function isResolutionMultiple(value: string, step: number): boolean {
  const match = /^(\d+)x(\d+)$/.exec((value || '').trim());
  if (!match) return false;
  const w = Number(match[1]);
  const h = Number(match[2]);
  return w > 0 && h > 0 && w % step === 0 && h % step === 0;
}

/** True for a WanGP video preset that reads reference images (H3 Ref2VA, FastH3 Omni, Singularity). */
export function isRef2vaModelType(modelType: string): boolean {
  const type = (modelType || '').trim().toLowerCase();
  return REF2VA_MODEL_PATTERN.test(type) && !NOT_VIDEO_MODEL_PATTERN.test(type);
}

/** Problems that stop the storyboard from being written. An empty list means it can be built. */
export function checkStoryboard(
  run: RunRecord,
  exportSettings: ExportSettings
): string[] {
  const settings = resolveStoryboardSettings(exportSettings);
  const problems: string[] = [];
  if (!run.treatment) {
    problems.push('This run has no treatment yet: write it on the Write tab first, so the storyboard knows the characters and locations.');
  }
  if (!settings.videoModelType.trim()) {
    problems.push('Choose a video model type.');
  } else {
    const mismatch = checkModelGridMismatch(settings.videoModelType, run.cutSettings?.frameGrid);
    if (mismatch) problems.push(mismatch);
    if (!isRef2vaModelType(settings.videoModelType)) {
      problems.push(`The video model type ${settings.videoModelType.trim()} is not a Ref2VA video model: only those read reference images.`);
    }
  }
  if (!settings.referenceModelType.trim()) {
    problems.push('Choose a model type for the reference images.');
  }
  // The video follows its frame grid's rule (32 for MiniMax H3); the reference images stay on 64.
  const videoStep = getFrameGrid(run.cutSettings?.frameGrid).resolutionStep;
  for (const [label, value, step] of [
    ['Video resolution', exportSettings.resolution, videoStep],
    ['Character reference size', settings.characterResolution, 64],
    ['Location reference size', settings.locationResolution, 64],
  ] as const) {
    if (!isResolutionMultiple(value, step)) problems.push(`${label} ${value || '(empty)'} must be WIDTHxHEIGHT in multiples of ${step}.`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------- who is in a clip

export function sceneOfClip(clip: ClipRecord, treatment: Treatment): TreatmentScene | undefined {
  if (clip.sceneNumber !== undefined) {
    const byNumber = treatment.scenes.find((s) => s.number === clip.sceneNumber);
    if (byNumber) return byNumber;
  }
  return treatment.scenes.find((s) => s.first_cue <= clip.firstCue && clip.firstCue <= s.last_cue);
}

// ------------------------------------------------------------------------------------- prompts

interface Subject {
  kind: 'character' | 'location';
  character?: TreatmentCharacter;
  location?: TreatmentLocation;
  /** The fixed view of the location its picture shows, when the clip's frame is seen from one. */
  view?: LocationView;
}

function firstSentence(text: string, maxChars = 240): string {
  const trimmed = (text || '').trim().replace(/\s+/g, ' ');
  const match = /^(.+?[.!?])(\s|$)/.exec(trimmed);
  const sentence = match ? match[1] : trimmed;
  return sentence.length > maxChars ? `${sentence.slice(0, maxChars).replace(/\s+\S*$/, '')}...` : sentence;
}

/** Splits a trailing "Audio: ..." sentence (written when sound is on) from the shot description. */
export function splitAudioSentence(prompt: string): { description: string; audio: string } {
  const match = /\s*\bAudio:\s*([\s\S]*)$/i.exec(prompt || '');
  if (!match || match.index === undefined) return { description: (prompt || '').trim(), audio: '' };
  return { description: prompt.slice(0, match.index).trim(), audio: match[1].trim() };
}

/** Replaces a character's exact tag (with any leading article) by its subject label. */
function bindTags(description: string, subjects: Subject[]): string {
  let text = description;
  subjects.forEach((subject, i) => {
    const tag = subject.character?.tag.trim();
    if (!tag || tag.length < 4) return;
    const pattern = new RegExp(`\\b(?:(?:the|a|an)\\s+)?${escapeRegExp(tag)}\\b`, 'gi');
    text = text.replace(pattern, `<Subject ${i + 1}>`);
  });
  return text;
}

/**
 * The six-section prompt MiniMax H3 Ref2VA expects, with <Subject N> bound to <Picture N> in the order of
 * image_refs. Sections are separated by single line breaks: a blank line would start a new sliding window.
 */
export function buildRef2vaPrompt(
  description: string,
  subjects: Subject[],
  clipIdea: string,
  audio: string,
  startFrame = false,
  style = ''
): string {
  const definitions: string[] = [];
  const retention: string[] = [];
  // A start image comes before the references: it is <Picture 1> and the subjects' pictures follow it.
  const offset = startFrame ? 1 : 0;
  subjects.forEach((subject, i) => {
    const label = `<Subject ${i + 1}>`;
    const picture = `<Picture ${i + 1 + offset}>`;
    if (subject.character) {
      const c = subject.character;
      definitions.push(
        `${label} is the person in ${picture}, known as ${c.name.trim()} (${c.tag.trim()}), preserving their exact identity, facial features, hairstyle, body proportions, clothing and distinctive accessories.`
      );
      retention.push(
        `${label} (appears in [Shot 1]): fully_preserved - identity, face, hair, proportions and clothing stay recognizable and unchanged; only pose, action, framing and light are new.`
      );
    } else if (subject.location?.kind === 'emblem') {
      definitions.push(`${label} is the plain ground shown in ${picture}: ${subject.location.name.trim()}.`);
      retention.push(
        `${label} (appears in [Shot 1]): partially_preserved - the ground, its light and colours carry over; the symbols on it and the framing follow the shot.`
      );
    } else if (subject.location) {
      definitions.push(`${label} is the place shown in ${picture}: ${subject.location.name.trim()}.`);
      retention.push(
        `${label} (appears in [Shot 1]): partially_preserved - the architecture, materials and mood of the place carry over; camera angle, framing and light follow the shot.`
      );
    }
  });
  const bound = bindTags(description, subjects).replace(/\s*\n+\s*/g, ' ').trim();
  // What this clip shows (its planned images), never the whole scene's idea: the model reads it as this shot.
  const summary = firstSentence(bindTags(clipIdea, subjects), 400) || firstSentence(bound);
  return compileReference({ definitions, retention, summary, style, first: bound, start: startFrame, audio });
}

function treatmentStyle(treatment: Treatment, style: StyleSettings): string {
  // The reference sheets carry the look's style line, so quality buzzwords ("cinematic") are taken out.
  return stripBuzzwords(treatment.styleFixed || treatment.look?.style || style.look || '');
}

/**
 * What a clip shows, for the summary: its planned images joined with "then". The clip is staged in one
 * setting, so only the images set there count: an image of another place, or one with no place that took the
 * scene's by default, is carried or restaged by the shot writer (the waves become the charm swinging in the
 * car), and listing it would tell the video model something the shot does not show. With none left, the
 * summary is '' and the shot's own first sentence stands in.
 */
export function clipSummary(beats: ClipBeat[], treatment: Treatment, settingId?: string): string {
  const keep = settingId ? new Set([settingId]) : undefined;
  if (settingId) {
    beats = beats.filter((b) => b.locationId?.toUpperCase() === settingId.toUpperCase() && b.placeSource !== 'scene');
  }
  const names = new Set(
    [...treatment.characters.map((c) => c.name), ...treatment.locations.map((l) => l.name)]
      .flatMap((name) => (name || '').split(/\s+/))
      .filter((word) => /^[A-Z]/.test(word) && !/^(The|A|An)$/.test(word))
  );
  const idea = beats
    .map((b, n) => {
      // "In L11, sunlight glints" with L11 left out must not leave ", sunlight glints".
      const text = (keep ? expandIdsInImage(b.raw, treatment.characters, treatment.locations, keep) : b.text)
        .replace(/[.!?\s]+$/, '')
        .replace(/^[\s,;:]+/, '');
      if (n === 0) return text.charAt(0).toUpperCase() + text.slice(1);
      // "then Two stone weights" reads "then two stone weights"; a name ("Hermes") keeps its capital.
      const first = text.split(/\s/)[0];
      return /^[A-Z][a-z-]*$/.test(first) && !names.has(first) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
    })
    .filter(Boolean)
    .join(', then ');
  return idea ? `${idea}.` : '';
}

/** The soundscape of a clip whose prompt has no "Audio:" sentence: the quiet sound of its own setting. */
function ambienceOf(location?: TreatmentLocation): string {
  return location ? `Quiet natural ambience of ${locationPhrase(location)}, no speech, no dialogue.` : '';
}

function endWithPeriod(text: string): string {
  const t = (text || '').trim();
  return !t || /[.!?]$/.test(t) ? t : `${t}.`;
}

const RE_PEOPLE_WORDS =
  /\b(characters?|people|persons?|figures?|faces?|skin(?: tones?)?|proportions|anatomy|limbs|eyes|expressions|fashion|clothing|clothes|\w*wear|coats?|jackets?|dress(?:es)?|actors?|portraits?|bodies|body|costumes?|men|women|man|woman|adults?|children)\b/i;
const RE_BACKDROP_WORDS =
  /\b(backgrounds?|backdrops?|scenery|landscapes?|scenes?|settings?|environments?|out of focus|atmospheric depth|depth of field)\b/i;

/**
 * A style line with the clauses that match `drop` taken out, so a picture that should hold no people (an empty
 * place) or no backdrop (a character sheet) is not handed them by its style. The style's name before a colon
 * stays; "X characters with clean ink outlines" keeps "clean ink outlines"; a list in brackets loses only its
 * matching items; "..., but never dim" stays with its clause.
 */
export function styleWithout(style: string, drop: RegExp): string {
  let text = (style || '').trim();
  if (!text) return '';
  // Bracketed lists: keep the items that do not match.
  text = text.replace(/\(([^()]*)\)/g, (_m, inner: string) => {
    const items = inner.split(/,\s*|\s+and\s+/).map((i) => i.trim()).filter((i) => i && !drop.test(i));
    if (items.length === 0) return '';
    const listed = items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0];
    return `(${listed})`;
  });
  // The style's name ("Fantasy-realism anime:") is kept apart from its first clause.
  const named = text.match(/^([^:;,]{1,100}:)\s*(.*)$/s);
  const name = named ? named[1] : '';
  const body = named ? named[2] : text;
  const parts: string[] = [];
  for (const clause of body.split(/\s*;\s*/)) {
    // A lone adjective ("lush, detailed backgrounds", "and subtle, thoughtful faces") stays with the words after it.
    const raw = clause.split(/,(?!\s*but\b)\s*/);
    const merged: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (/^(?:(?:and|or)\s+)?\S+$/.test(raw[i].trim()) && i + 1 < raw.length) raw[i + 1] = `${raw[i].trim()}, ${raw[i + 1]}`;
      else merged.push(raw[i]);
    }
    const pieces = merged
      .map((piece) => {
        const p = piece.trim();
        if (!drop.test(p)) return p;
        // "cel-shaded characters with clean ink outlines" -> "clean ink outlines"
        const withPart = p.match(/\b(?:characters?|figures?|people|persons?)\s+with\s+(.+)$/);
        return withPart && !drop.test(withPart[1]) ? withPart[1] : '';
      })
      .filter(Boolean);
    if (pieces.length > 0) parts.push(pieces.join(', '));
  }
  const kept = parts.join('; ').replace(/\s+\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim();
  return [name, kept].filter(Boolean).join(' ');
}

/** The style for a picture with no people in it: its clauses about characters, faces and skin left out. */
export function emptyPlaceStyle(style: string): string {
  return styleWithout(style, RE_PEOPLE_WORDS);
}

/**
 * The style for a picture of a place with nobody in it. Besides the people, it loses the colour examples in brackets
 * and "lush": an image model draws "(deep greens, clear sky blues)" as trees and sky, which put a meadow round black
 * water at night, a forest on a gold ground and ivy in an office stairwell (XEh0001b). The place's own description
 * gives its colours. A bare emblem ground also loses the clauses about backgrounds and scenes ("never dim"), so a
 * night sky stays night.
 */
export function placeStyle(style: string, kind?: LocationKind, withPeople = false): string {
  let text = withPeople ? (style || '').trim() : emptyPlaceStyle(style);
  text = text.replace(/\s*\([^()]*\)/g, '').replace(/\blush,?\s+/gi, '');
  if (kind === 'emblem') text = styleWithout(text, RE_BACKDROP_WORDS);
  return text.replace(/\s{2,}/g, ' ').replace(/\s+([,;.])/g, '$1').trim();
}

// A picture set at night, in the dark or in a dim, closed space.
const RE_LOW_LIGHT =
  /\b(?:night(?:time|fall)?|midnight|moonlit|moonlight|starlit|starry|dusk|twilight|darkness|after dark|in the dark|dim(?:ly)?|dim-lit|shadowy|windowless|unlit|below ?decks?|belowdecks|battened)\b/i;

/**
 * The style for a picture whose own words set it at night or in a dim, closed space: a style's "but never dim or
 * grey" lit black water under a night sky like an afternoon, and gave a battened ship's hold rows of portholes and
 * a ceiling open to the sky, to light it (XEh0001b). The text is the frame's still, or a place's name and description.
 */
export function styleForLight(style: string, text: string): string {
  if (!RE_LOW_LIGHT.test(text || '')) return style;
  return style
    .replace(/,?\s*(?:but\s+)?never\s+[^;,.]*?\b(?:dim|dark|grey|gray|gloomy|murky)\b[^;,.]*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,;.])/g, '$1')
    .trim();
}

// A closed space an image model opens to the sky unless told (a ship's hold gets portholes, a cellar windows), and
// the words that say a place does have windows, which then stay.
const RE_ENCLOSED =
  /\b(?:below ?decks?|belowdecks|(?:ship'?s|cargo) hold|battened|windowless|sealed (?:room|chamber|hold|vault|cellar|cabin)|cellars?|crypts?|caves?|caverns?|tunnels?|bunkers?|dungeons?|catacombs?|underground)\b/i;
const RE_WINDOWS =
  /\b(?:windows?|windowpanes?|portholes?|skylights?|oculus|oculi|clerestor(?:y|ies)|glass (?:roof|ceiling|walls?|panels?)|panes?|shutters?|lattices?|grilles?)\b/i;

/**
 * For a closed space whose description names no window: the line that keeps it closed. The battened ship's hold,
 * lit only by "a narrow seam of bright daylight slipping beneath a heavy timber hatch", was drawn with portholes down
 * both sides and gaps to the sky between the deck planks, and every frame there copied them (XEh0001b).
 */
export function sealedPlaceLine(location?: Pick<TreatmentLocation, 'name' | 'description' | 'layout' | 'kind'>): string {
  if (!location || location.kind === 'emblem') return '';
  const text = `${location.name} ${location.description} ${location.layout || ''}`;
  if (!RE_ENCLOSED.test(text) || RE_WINDOWS.test(text)) return '';
  return 'The place has no windows, portholes or skylights, and no gaps to the sky in its walls or ceiling: its only daylight is the light described here.';
}

// Things that grow: kept off a bare emblem ground unless its description has them.
const RE_GREENERY = /\b(?:trees?|grass(?:es)?|plants?|foliage|leaves|leaf|forests?|woods?|gardens?|flowers?|reeds?|meadows?|lil(?:y|ies)|herbs?|ferns?|vines?|ivy|moss|shrubs?|bushes|hedges?)\b/i;

/** The style for a character sheet on a plain background: its clauses about backgrounds and scenes left out. */
export function characterSheetStyle(style: string): string {
  return styleWithout(style, RE_BACKDROP_WORDS);
}

// A child or a teenager: "a teenage boy", "the girl in the yellow jacket", "a ten-year-old".
const RE_YOUNG_PERSON =
  /\b(?:child|children|kid|toddler|infant|baby|boy|girl|teen(?:age|aged|ager)?|adolescent|schoolchild|schoolboy|schoolgirl|youth|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|[1-9]|1[0-7])-year-old)\b/i;

/**
 * The style for a picture of these people. A style for "realistic adult characters" drew Tat, "a teenage boy", as a
 * grown man (XEh0001b): with a child or a teenager among them, the style's "adult" goes.
 */
export function styleForPeople(style: string, people: Pick<TreatmentCharacter, 'appearance' | 'tag'>[]): string {
  if (!people.some((c) => RE_YOUNG_PERSON.test(`${c.appearance} ${c.tag}`))) return style;
  return style.replace(/\badult\s+(?=(?:characters|people|figures|faces|proportions)\b)/gi, '').replace(/\s+adults?\b(?=[,;.])/gi, '');
}

// A body of water in a frame, and a frame that puts a person in it. "Pool" of light is no pool, a fountain pen no
// fountain, sunlight that "streams" in no stream, and an olive tree's "carved stone basin" holds no water (XEh0001b:
// those put the water line into the study, the kitchen and every courtyard frame). A reflection in the water puts nobody
// there; a word that might mean a person in the water counts, so the guard is never added to a shot of a swimmer.
const RE_BODY_OF_WATER =
  /(?<!\b(?:light|shadow|sunlight|lamplight|moonlight)\s)\bpool\b(?!\s+of\b)|\b(?:ponds?|lakes?|rivers?|sea|ocean|surf|shallows|canals?|marsh(?:es)?|lagoons?|(?:still|black|dark|open|calm|deep|clear|mirror-still) water)\b|\bfountains?\b(?!\s+(?:pens?|of)\b)|(?<=\b(?:a|the|shallow|clear|narrow|small|little|mountain|rushing|babbling|cold|quiet)\s)streams?\b(?!\s+of\b)|\b(?:water|fountain|reflecting|plunge|bathing|wash(?:ing)?)\s+basins?\b|\bbasins?\s+of\s+(?:[\w-]+\s+){0,3}?water\b/i;
const RE_IN_WATER =
  /\b(?:wad(?:e|es|ing)|swim(?:s|ming)?|bath(?:e|es|ing)|div(?:e|es|ing)|dives?|(?:knee|waist|chest|ankle|shoulder|thigh)-deep|immersed|submerged|soak(?:s|ing)?|dangl(?:e|es|ing))\b|\b(?:in|into|through) the (?:water|shallows|pool|pond|lake|river|stream|sea|surf|waves|fountain|basin)\b/i;

// A person the still puts on top of the water ("walks slowly across the mirror-still black water").
const RE_ON_WATER =
  /\b(?:walk(?:s|ing)?|stand(?:s|ing)?|kneel(?:s|ing)?|sit(?:s|ting)?|step(?:s|ping)?|strid(?:e|es|ing)|tread(?:s|ing)?|pac(?:e|es|ing)|wander(?:s|ing)?)\s+(?:[a-z]+ly\s+)?(?:on|upon|across|over)\s+(?:the\s+)?(?:(?:surface|top)\s+of\s+the\s+)?(?:(?!(?:edge|rim|brink|bank|shore|side|stones?|paving|deck|bench|ledge|bridge|pier|dock|platform|steps?|beside|facing|by|near|at|of|and|with)\b)[\w-]+\s+){0,3}?(?:water|pool|pond|lake|sea)\b(?!['’]s|\s+(?:edge|side|bank|shore|front|line|rim|garden|terrace|path|walk|wall|steps?)\b)/i;
// Dry footing an emblem's description may name beside its water.
const RE_DRY_FOOTING = /\b(?:shores?|banks?|beach(?:es)?|sand|stones?|rocks?|islands?|islets?|docks?|piers?|jett(?:y|ies)|platforms?|decks?|paving|earth|grass|causeways?|steps?|stairs?|bridges?)\b/i;

/**
 * The line that keeps people out of the water beside them: told a person "sits on the stone edge facing the water",
 * the image model sat him in the reflecting pool (XEh0001b). On an emblem ground that is all water, and for a still
 * that walks a person across the water, there is no dry ground beside it: the person stays on top of the water.
 */
export function outOfWaterLine(still: string, place?: { description?: string; kind?: TreatmentLocation['kind'] }): string {
  const ground = place?.description || '';
  const text = `${still} ${ground}`;
  if (!RE_BODY_OF_WATER.test(text) || RE_IN_WATER.test(still)) return '';
  const waterGround = place?.kind === 'emblem' && RE_BODY_OF_WATER.test(ground) && !RE_DRY_FOOTING.test(ground);
  if (waterGround || RE_ON_WATER.test(still)) {
    return 'Nobody sinks into the water: each person is on top of it as on solid ground, resting on its still surface, with their feet and legs never under it.';
  }
  return 'Nobody is in the water: each person stays on dry ground, stone or a deck beside it, with their legs and feet out of the water.';
}

/** Hands a still with no cast may show ("a hand turns the dial"), not a clock's or a left-hand wall. */
const RE_STILL_HANDS = /(?<!\b(?:clock'?s?|watch'?s?|hour|minute|second)\s)(?<!-)\b(?:hands?|fingers?|fingertips?|palms?)\b(?!-)/i;
// A hand named only as a size ("shoes the size of a child's hand", "a toy the length of a finger", "hand-sized"): no hand
// in the picture. With "left-hand wall" and "right-hand windows", these told empty frames to show "those hands" (XEh0001b).
const RE_HAND_AS_SIZE =
  /\b(?:the\s+)?(?:size|length|width|span|height|breadth)\s+of\s+(?:an?\s+|one\s+|two\s+)?(?:[\w'’-]+\s+){0,2}?(?:hands?|fingers?|fingertips?|palms?)\b/gi;

/** Whether a still with no cast shows hands: never a hand named only as a size, or a left-hand wall. */
export function stillShowsHands(still: string): boolean {
  return RE_STILL_HANDS.test((still || '').replace(RE_HAND_AS_SIZE, ' '));
}

/**
 * The locations the references stage draws, in treatment order but with every first visit before the later
 * visits redrawn from it; a first visit no clip uses is drawn too when a later one is.
 */
export function placesToDraw(locations: TreatmentLocation[], used: Map<string, TreatmentLocation>): TreatmentLocation[] {
  const byId = new Map(locations.map((l) => [l.id, l]));
  const wanted = new Set<string>();
  for (const l of locations) {
    if (!used.has(l.id)) continue;
    wanted.add(l.id);
    if (l.sameAs && byId.has(l.sameAs)) wanted.add(l.sameAs);
  }
  const chosen = locations.filter((l) => wanted.has(l.id));
  const isLater = (l: TreatmentLocation) => Boolean(l.sameAs && wanted.has(l.sameAs));
  return [...chosen.filter((l) => !isLater(l)), ...chosen.filter(isLater)];
}

// Garments an image model adds to a figure on its own (XEh0001b: a blue sash and a teal cape on a plain tunic), which
// then come and go between shots, since the prompts name only what the description has.
const ADDED_GARMENTS = ['sash', 'scarf', 'cape', 'shawl', 'cloak', 'stole', 'hat', 'bag', 'jewellery'];

export function characterSheetPrompt(character: TreatmentCharacter, visualStyle: string): string {
  const described = `${character.appearance} ${character.tag}`.toLowerCase();
  const extras = ADDED_GARMENTS.filter((g) => !new RegExp(`\\b${g}s?\\b`).test(described) && !(g === 'jewellery' && /\b(?:ring|necklace|bracelet|earrings?|jewel)/.test(described)));
  const style = styleForPeople(characterSheetStyle(visualStyle), [character]);
  return [
    `A full-length character reference sheet of one person: ${endWithPeriod(character.appearance)}`,
    endWithPeriod(character.tag.charAt(0).toUpperCase() + character.tag.slice(1)),
    `They wear only the clothes and accessories named here, nothing added${extras.length ? ` (no ${extras.slice(0, -1).join(', ')} or ${extras[extras.length - 1]})` : ''}.`,
    // Told only "full figure from head to toe", three of five sheets stopped at the knees or thighs (XEh0001b), and
    // every frame then made up the person's legs and shoes anew.
    'The whole body is in the picture, from the top of the head down to the feet and footwear, with empty grey space above the head and below the feet: never cut off at the knees or waist.',
    'Standing in a relaxed neutral pose and facing the camera, centered on a plain light grey background, even soft front light, no other people, no props, no text.',
    style ? `Visual style: ${endWithPeriod(style)}` : '',
    'Plain light grey background only: no scenery, sky, trees or room behind the figure.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The picture of a place, drawn empty. With one picture per place (camera views off), a story place with views is
 * drawn from its first view: the image model keeps a place picture's side of the room in every frame, and the writer
 * is told that camera, so the frames and the picture agree on what is on the left and what faces the camera.
 */
// A place with seats, whose picture from a seat is told to keep every seat empty: a stairwell is told nothing of seats.
const RE_SEATS = /\b(?:seats?|seated|chairs?|armchairs?|benches|bench|pews?|stools?|sofas?|couch(?:es)?|cars?|bus(?:es)?|trains?|trams?|cabins?|carriages?|cockpits?|booths?)\b/i;

export function locationSheetPrompt(location: TreatmentLocation, visualStyle: string, from?: LocationView): string {
  if (location.kind === 'emblem') {
    // A plain ground, drawn bare: the symbols arrive with each shot. Never "emblem" here: an image model reads the
    // word and paints a crest or a laurel wreath onto the ground.
    const style = styleForLight(placeStyle(visualStyle, 'emblem'), location.description);
    const bare = RE_GREENERY.test(location.description) ? '' : ' Nothing grows on it: no trees, grass or plants anywhere.';
    return [
      `A bare open ground, ${locationPhrase(location)}: ${endWithPeriod(withoutDoubledWords(withoutScreenContent(location.description)))}`,
      `The whole picture is this one ground and its sky or light, edge to edge, with nothing standing on it: no buildings, no objects, no carvings or ornaments, no people, no text.${bare}`,
      style ? `Visual style: ${endWithPeriod(style)}` : '',
      'The ground is empty: no person, figure, face or object anywhere in the picture.',
    ]
      .filter(Boolean)
      .join(' ');
  }
  const style = styleForLight(placeStyle(visualStyle, location.kind), `${location.name} ${location.description}`);
  return [
    `An empty view of ${locationPhrase(location)}: ${endWithPeriod(withoutDoubledWords(withoutScreenContent(location.description)))}`,
    location.layout?.trim() ? `Layout: ${endWithPeriod(location.layout)}` : '',
    sealedPlaceLine(location),
    from
      ? `Seen ${from.name}: ${endWithPeriod(fixedThingsOnly(from.camera))} A wide view from there that shows as much of the place as that camera can,${RE_SEATS.test(`${location.name} ${location.description} ${location.layout || ''} ${from.camera}`) ? ' every seat empty,' : ''} no people, no text.`
      : 'A wide eye-level view that shows the whole space, no people, no text.',
    style ? `Visual style: ${endWithPeriod(style)}` : '',
    'The place is empty: no person, figure or face anywhere in the picture.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Another visit to a place drawn from that place's own picture (<Picture 1>), so the car parked this morning and
 * the car driving home yesterday are one car: the design stays, the light and state follow this description.
 */
export function samePlaceSheetPrompt(location: TreatmentLocation, original: TreatmentLocation, visualStyle: string): string {
  const style = styleForLight(placeStyle(visualStyle, location.kind), `${location.name} ${location.description}`);
  return [
    `<Picture 1> shows ${locationPhrase(original)}. Draw the same place on another visit, as ${locationPhrase(location)}: ${endWithPeriod(withoutDoubledWords(withoutScreenContent(location.description)))}`,
    `Keep the place itself: its design, every fixed thing in the same spot${location.layout?.trim() ? ` (${location.layout.trim().replace(/[.\s]+$/, '')})` : ''}, with the same materials and colors as in <Picture 1>. The light, the weather and the state of things follow this description, not <Picture 1>.`,
    sealedPlaceLine(location),
    'A wide eye-level view that shows the whole space, no people, no text.',
    style ? `Visual style: ${endWithPeriod(style)}` : '',
    'The place is empty: no person, figure or face anywhere in the picture.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * A view's camera line with the people taken out, since the view is drawn empty: "toward Lena in the driver's
 * seat" becomes "toward the driver's seat"; a person named any other way becomes an empty seat.
 */
export function emptyViewCamera(camera: string, characters: Pick<TreatmentCharacter, 'name' | 'tag'>[]): string {
  let text = camera;
  const names = characters
    .flatMap((c) => [c.tag, c.name])
    .map((n) => (n || '').trim())
    .filter((n) => n.length > 1)
    .sort((a, b) => b.length - a.length);
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text
      .replace(new RegExp(`\\b${escaped}(?:'s)?\\s+(?:in|on|at|behind|by)\\s+`, 'gi'), '')
      .replace(new RegExp(`\\b${escaped}\\b`, 'gi'), 'the empty seat');
  }
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * A story place seen from one of its fixed views, redrawn from the place's own picture (<Picture 1>) with the
 * camera moved: an edit model keeps a picture's framing unless told plainly that the camera has moved, so the
 * prompt says where the camera was, where it goes, and that what was ahead may now be at the side.
 */
export function viewSheetPrompt(
  location: TreatmentLocation,
  view: LocationView,
  visualStyle: string,
  characters: Pick<TreatmentCharacter, 'name' | 'tag'>[] = []
): string {
  const style = styleForLight(placeStyle(visualStyle, location.kind), `${location.name} ${location.description}`);
  return [
    `<Picture 1> is an overview of ${locationPhrase(location)} from one camera position.`,
    `Redraw the same place from a different camera position, seen ${view.name}: ${endWithPeriod(emptyViewCamera(view.camera, characters))}`,
    "The camera has moved and turned: do not keep <Picture 1>'s camera position, angle or framing. Things that were ahead of the old camera may now be beside or behind the new one, some of the place is out of view, and the things near the new camera are large in the frame.",
    `Keep the place itself: every fixed thing in the same spot${location.layout?.trim() ? ` (${location.layout.trim().replace(/[.\s]+$/, '')})` : ''}, with the same design, materials and colors as in <Picture 1>.`,
    sealedPlaceLine(location),
    'Every seat empty, no people, no text.',
    style ? `Visual style: ${endWithPeriod(style)}` : '',
    'The place is empty: no person, figure or face anywhere in the picture.',
  ]
    .filter(Boolean)
    .join(' ');
}

// ------------------------------------------------------------------------------------ first frames

// A sentence that moves the camera ends the opening: what it reveals is not in the first frame.
const RE_CAMERA_MOVE =
  /\b(?:camera|push(?:es)? in|pull(?:s)? back|pull back|pans?|tilts?|tracks?|tracking|dolly|dollies|glides?|drifts? (?:in|closer|toward)|widens?|zooms?|cranes?|orbits?|reveals?|revealing)\b/i;

/**
 * The opening moment of a shot description, for its first frame: the sentences before the first camera move,
 * each cut before a later change (", then ..."). "A tight close-up of a brass charm. The glow lifts, then
 * sinks. A slow pull back reveals the empty seat." keeps "A tight close-up of a brass charm. The glow lifts."
 */
export function openingStill(description: string): string {
  const sentences = (description || '').replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || [];
  const kept: string[] = [];
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (kept.length > 0 && RE_CAMERA_MOVE.test(sentence)) break;
    const cut = sentence.replace(/,?\s+(?:and\s+)?then\b[^.!?]*/i, '');
    kept.push(/[.!?]$/.test(cut) ? cut : `${cut}.`);
  }
  return kept.join(' ');
}

/** The still a clip's first frame shows: the frame the writer wrote, else the opening of the shot prompt. */
export function frameStill(clip: Pick<ClipRecord, 'prompt' | 'framePrompt' | 'writtenForFirstFrame'>): string {
  const written = clip.writtenForFirstFrame ? (clip.framePrompt || '').trim() : '';
  return written || openingStill(splitAudioSentence(clip.prompt).description);
}

/**
 * The prompt of a clip's first frame for an image model that edits with references (H3-Image): which picture
 * is who and where, what stays of each, then the whole still described as it should look.
 */
/** The line of a frame's earlier-frame picture: the previous shot of its scene, or an earlier scene's shot in its place. */
export const PREVIOUS_SHOT_LINE =
  "is an earlier shot of this scene with the same people: carry over their clothes, what they hold and its state; keep its light unless this frame describes another. Take nothing else from it: not its framing, not anyone's pose or place in it, and no person or loose object this frame does not describe.";
export const SAME_PLACE_LINE =
  'is an earlier shot in this same place: the parts of the place this frame also shows look as they do there (the same walls, fixtures, furniture, materials and colors, each where it is); keep its light unless this frame describes another. Only the place carries over: its people and loose objects appear here only if this frame describes them, and the poses and framing follow this frame.';

// A frame that shows a detail, not the place: no anchor for how the place looks on a later visit.
const RE_CLOSE_FRAME = /\b(?:close-?up|close shot|macro|insert|detail shot|overhead|top-down|bird's-eye)\b/i;

/** Whether a still shows enough of its place to stand for it later: its opening names no close or overhead framing. */
export function showsThePlace(still: string): boolean {
  const opening = still.split(/(?<=[.!?])\s+/)[0] || '';
  return !RE_CLOSE_FRAME.test(opening);
}

/**
 * A close or overhead still without "establishing", which the image model reads as a wide shot: "An establishing
 * close-up at the water's edge" came out as the whole beach (XEh0001b). A wide still keeps the word.
 */
export function withoutEstablishingClose(still: string): string {
  if (showsThePlace(still)) return still;
  const [opening, ...rest] = still.split(/(?<=[.!?])\s+/);
  if (!/\bestablishing\b/i.test(opening)) return still;
  const fixed = opening
    .replace(/\b(an?)\s+establishing\s+(\S)/i, (_m, article: string, next: string) => {
      const a = /^[aeiou]/i.test(next) ? 'an' : 'a';
      return `${article[0] === 'A' ? a.charAt(0).toUpperCase() + a.slice(1) : a} ${next}`;
    })
    .replace(/^establishing\s+(\S)/i, (_m, next: string) => next.toUpperCase())
    .replace(/\bestablishing\s+(?=(?:[\w'-]+\s+){0,3}?(?:close-?up|close shot|macro|insert|detail|overhead|top-down|bird's-eye|shot|frame|view)\b)/gi, '')
    .replace(/\s{2,}/g, ' ');
  return [fixed, ...rest].join(' ');
}

const SIDE_STOP = new Set(['looking', 'toward', 'towards', 'straight', 'stands', 'camera', 'height', 'across', 'along', 'beside', 'behind', 'under', 'above', 'below', 'right', 'there', 'their', 'where', 'which']);

/**
 * The fixed things a frame puts on the other side than its camera view does ("the window on the left" in a frame seen
 * from a view that has the window on its right): the writer took the side from the layout, which is told as a
 * person in the place sees it, though the camera faces that person. Empty when the frame agrees or names no side.
 */
export function sideConflicts(still: string, view: Pick<LocationView, 'camera'>): string[] {
  const found: string[] = [];
  const clauses = still.toLowerCase().split(/[.;,]|\bwhile\b|\bwith\b(?! slatted)/);
  for (const m of view.camera.toLowerCase().matchAll(/((?:[a-z'-]+ ){1,6})(?:on|at|to|along) the (left|right)\b/g)) {
    const side = m[2];
    const other = side === 'left' ? 'right' : 'left';
    const words = m[1].split(/\s+/).filter((w) => w.length >= 5 && !SIDE_STOP.has(w));
    const thing = words.find((w) => clauses.some((c) => new RegExp(`\\b${w}\\b`).test(c) && new RegExp(`\\b${other}\\b`).test(c) && !new RegExp(`\\b${side}\\b`).test(c)));
    if (thing && !found.includes(thing)) found.push(thing);
  }
  return found;
}

export function buildFramePrompt(
  rawStill: string,
  subjects: Subject[],
  visualStyle: string,
  previousFrame: boolean | 'place' = false,
  camera?: Pick<LocationView, 'camera'>
): string {
  const still = withoutEstablishingClose(rawStill);
  const pictures = subjects.map((subject, i) => {
    const picture = `<Picture ${i + 1}>`;
    if (subject.character) {
      const c = subject.character;
      return `${picture} shows ${c.tag.trim()} (${c.name.trim()}): keep their face, hair, build, clothing and accessories exactly.`;
    }
    if (subject.view) {
      return `${picture} shows ${locationPhrase(subject.location!)} seen ${subject.view.name}: keep its layout, fixtures, materials and colors, and frame the picture from this same viewpoint.`;
    }
    if (subject.location?.kind === 'emblem') {
      // Only what the still describes: told to arrange symbols, a frame with none in its still invents a crest.
      return `${picture} shows ${locationPhrase(subject.location)}, a bare open ground: keep its ground, light and colors, and add only what this frame describes.`;
    }
    // With one picture per place drawn from the place's first view, the frame is written from that side too: the
    // image model keeps a place picture's side of the room, so it is told to, and moves only closer or wider.
    return camera?.camera.trim()
      ? `${picture} shows ${locationPhrase(subject.location!)} from this frame's side: keep its layout, fixtures, materials and colors, with the camera on the same side of the place, only closer, wider, higher or lower as this frame needs.`
      : `${picture} shows ${locationPhrase(subject.location!)}: keep its layout, fixtures, materials and colors, seen from the angle this frame needs.`;
  });
  if (previousFrame) {
    // Last, so the numbers of the other pictures stay as the video prompt has them.
    pictures.push(`<Picture ${subjects.length + 1}> ${previousFrame === 'place' ? SAME_PLACE_LINE : PREVIOUS_SHOT_LINE}`);
  }
  const place = subjects.find((s) => s.location)?.location;
  // A frame with no cast gets the style without its people, and no people at all, only the hands the still itself
  // names: a style about characters, or a still that mentions faces or a figure, otherwise fills it with strangers.
  const hasCast = subjects.some((s) => s.character);
  const hands = !hasCast && stillShowsHands(still);
  // A place with nobody in it gets the place's style; people keep theirs, without the colour examples and "lush" that
  // would grow plants round them, and on a bare emblem ground without the backgrounds too.
  const cast = subjects.flatMap((s) => (s.character ? [s.character] : []));
  const style = styleForLight(styleForPeople(placeStyle(visualStyle, place?.kind, hasCast), cast), `${still} ${sealedPlaceLine(place) ? 'windowless' : ''}`);
  return [
    ...pictures,
    `${pictures.length > 0 ? 'A new picture made from these' : 'A picture'}: a single still frame, the opening moment of a film shot. ${endWithPeriod(still)}`,
    // The layout tells left and right as a person in the place sees them. A camera that faces that person sees the
    // sides swapped, so with a view chosen the frame is also told what this camera sees, which settles the sides.
    place?.layout?.trim()
      ? camera?.camera.trim()
        ? `Layout of the place, with left and right as a person in it sees them: ${endWithPeriod(place.layout)} This frame's camera: ${endWithPeriod(fixedThingsOnly(camera.camera))} Left and right in the picture are the camera's.`
        : `Layout of the place: ${endWithPeriod(place.layout)}`
      : '',
    sealedPlaceLine(place),
    hasCast
      ? [`Every object sits where it belongs in the space and the camera angle is physically possible; people are posed naturally, mid-action.`, outOfWaterLine(still, place)].filter(Boolean).join(' ')
      : hands
        ? 'Every object sits where it belongs in the space and the camera angle is physically possible; the hands are posed naturally, mid-action.'
        : 'Every object sits where it belongs in the space and the camera angle is physically possible.',
    style ? `Visual style: ${endWithPeriod(style)}` : '',
    hasCast ? '' : hands ? 'No people anywhere in the picture apart from those hands: no face, figure or body.' : 'No people anywhere in the picture.',
    'No text, no captions, no borders.',
  ]
    .filter(Boolean)
    .join(' ');
}

// ------------------------------------------------------------------------------------ the bundle

/**
 * What in a bundle may still make shots disagree with each other, so it can be settled before any render time is
 * spent: prompts that describe a person in words beside their picture, shots not written as a frame and a motion,
 * and options that are off.
 */
function offViewNotes(clips: ClipRecord[]): string[] {
  if (clips.length === 0) return [];
  const ids = clips.map((c) => c.index);
  const shown = ids.length > 8 ? `${ids.slice(0, 8).join(', ')} and ${ids.length - 8} more` : ids.join(', ');
  return [
    `${ids.length} first frame${ids.length === 1 ? '' : 's'} (clip${ids.length === 1 ? '' : 's'} ${shown}) ${ids.length === 1 ? 'was' : 'were'} written from another camera than the one ${ids.length === 1 ? 'its' : 'their'} place's picture is drawn from. The image model keeps the picture's side of the room, so people end up behind the desk or the room comes out mirrored. Reset and rewrite ${ids.length === 1 ? 'it' : 'them'} on the Write tab.`,
  ];
}

function swappedSideNotes(swapped: Array<{ clip: ClipRecord; things: string[] }>): string[] {
  if (swapped.length === 0) return [];
  const ids = swapped.map((x) => x.clip.index);
  const shown = ids.length > 8 ? `${ids.slice(0, 8).join(', ')} and ${ids.length - 8} more` : ids.join(', ');
  const things = [...new Set(swapped.flatMap((x) => x.things))].slice(0, 3).join(', ');
  return [
    `${ids.length} first frame${ids.length === 1 ? '' : 's'} (clip${ids.length === 1 ? '' : 's'} ${shown}) put${ids.length === 1 ? 's' : ''} a fixed thing (${things}) on the other side than the camera view chosen for ${ids.length === 1 ? 'it' : 'them'} sees it, so the place can come out mirrored between shots. Regenerate ${ids.length === 1 ? 'that clip' : 'those clips'} on the Write tab.`,
  ];
}

function consistencyNotes(
  clips: ClipRecord[],
  plans: Array<{ characters: TreatmentCharacter[]; location?: TreatmentLocation }>,
  settings: StoryboardSettings
): string[] {
  const notes: string[] = [];
  const story = clips.map((clip, i) => ({ clip, plan: plans[i] })).filter(({ clip }) => clip.source !== 'brand' && !clip.brandSlot && clip.prompt.trim());
  const list = (items: Array<{ clip: ClipRecord }>) => {
    const ids = items.map((x) => x.clip.index);
    return ids.length > 8 ? `${ids.slice(0, 8).join(', ')} and ${ids.length - 8} more` : ids.join(', ');
  };
  const count = (n: number) => `${n} clip${n === 1 ? '' : 's'}`;
  // A prompt written without reference pictures describes faces, hair and clothes in words. The words rarely
  // match the picture exactly, and the video model then has two answers for how the person looks.
  const inWords = story.filter(({ clip, plan }) => plan.characters.length > 0 && clip.source === 'ai' && clip.writtenForReferences === false);
  if (inWords.length > 0) {
    notes.push(
      `${count(inWords.length)} with people (${list(inWords)}) ${inWords.length === 1 ? 'was' : 'were'} written to describe their look in words, which can disagree with their reference picture. Turn on "Write prompts for these reference images" below, then reset and rewrite ${inWords.length === 1 ? 'it' : 'them'} on the Write tab.`
    );
  }
  if (settings.firstFrames) {
    const wholeShots = story.filter(({ clip }) => clip.source === 'ai' && !clip.writtenForFirstFrame);
    if (wholeShots.length > 0) {
      notes.push(
        `${count(wholeShots.length)} (${list(wholeShots)}) ${wholeShots.length === 1 ? 'was' : 'were'} written as one whole shot, so ${wholeShots.length === 1 ? 'its' : 'their'} first frame is cut from the opening of the prompt and places people and things less exactly. Reset and rewrite ${wholeShots.length === 1 ? 'it' : 'them'} on the Write tab for a written frame.`
      );
    }
    if (!settings.continuityFrames) notes.push('Frames are not drawn from the previous frame of their scene, so clothes, props and light can change from shot to shot.');
    if (!settings.placeContinuity) notes.push('A scene that returns to a place draws it afresh, so the place can look different each time the film comes back to it.');
  } else {
    notes.push('First frames are off: each clip sets out its place and people from the reference pictures alone, which is where layouts and props drift most.');
  }
  if (!settings.includeLocations) notes.push('Clips get no picture of their location, so each one draws its place from words alone.');
  return notes;
}

/** A clip's narration on one line, for captions. */
function narrationOf(clip: Pick<ClipRecord, 'narration'>): string {
  return (clip.narration || '').replace(/\s+/g, ' ').trim();
}

export function buildStoryboard(
  run: RunRecord,
  clips: ClipRecord[],
  exportSettings: ExportSettings,
  style: StyleSettings
): StoryboardResult {
  const settings = resolveStoryboardSettings(exportSettings);
  const treatment: Treatment = run.treatment || {
    title: run.name,
    look: { style: '', palette: '', camera: '', light: '', texture: '' },
    characters: [],
    locations: [],
    scenes: [],
    images: {},
    styleFixed: '',
    sound: false,
  };
  const loras: LoraSpec[] = settings.applyLoras ? parseLoras(exportSettings.lorasText) : [];
  const startId = Number.isFinite(exportSettings.firstQueueId) ? Math.trunc(exportSettings.firstQueueId) : 1;
  const settingsVersion = Number(exportSettings.settingsVersion) || 2.83;
  const semantic = !!treatment.narrative?.storyReview;
  const directedStyle = semantic ? artStyle(style) : style;
  const visualStyle = treatmentStyle(treatment, directedStyle);
  const locationsById = new Map(treatment.locations.map((l) => [l.id, l]));
  const exactText = (text: string) => withoutDoubledWords(withExactTags(text, treatment.characters));

  const usedAssets = new Map<string, VisualAsset>();
  const usedCharacters = new Map<string, TreatmentCharacter>();
  const usedLocations = new Map<string, TreatmentLocation>();
  const usedViews = new Map<string, { location: TreatmentLocation; view: LocationView }>();
  let withRefs = 0;
  const continuityNotes: string[] = [];
  let continuityFrames = 0;
  let placeFrames = 0;

  // First pass: who and where each clip shows.
  const plans = clips.map((clip) => {
    const isBrand = clip.brandSlot !== undefined || clip.source === 'brand';
    const scene = isBrand ? undefined : sceneOfClip(clip, treatment);
    if (clip.shot) return { scene, beats: [], characters: [], location: undefined, placeNamed: false };
    const beats: ClipBeat[] = isBrand ? [] : clipBeats(clip, treatment, scene);
    const setting = isBrand ? undefined : locationsById.get(clipSettingFor(clip, treatment, scene, beats) || '');
    // People whose lines are set in another place are not expected in this clip.
    const named = clipCast(beats, setting?.id).shown;
    // A clip written as a first frame names its cast and place in the frame as much as in the motion.
    const whole = exactText(shotPrompt(clip));
    const characters = isBrand ? [] : charactersInClip(whole, scene, treatment.characters, named);
    // A clip whose images belong to no place is drawn on a plain backdrop: no location picture to pull it in.
    // Unless the prompt stages it in that place after all (glass vessels in the alchemy workshop): then the
    // picture keeps the place looking as it does in its other clips.
    const open = setting ? isOpenSetting(beats, setting) : false;
    const location =
      setting && (!open || locationNamedIn(whole, treatment, 2) === setting.id) ? setting : undefined;
    // Whether the clip's own images name its place, rather than taking the scene's place by default: only
    // then is it surely the same moment as a neighbour in that place (a flashback names none).
    const placeNamed = Boolean(
      location &&
        beats.some(
          (b) =>
            b.locationId?.toUpperCase() === location.id.toUpperCase() && (b.placeSource === 'image' || b.placeSource === 'words')
        )
    );
    return { scene, beats, characters, location, placeNamed };
  });

  const referenceModel = settings.referenceModelType.trim();
  const imageParams = (prompt: string, resolution: string) => ({
    model_type: referenceModel,
    settings_version: settingsVersion,
    prompt,
    resolution: resolution.trim(),
    image_mode: 1,
    batch_size: 1,
    ...imageAccelerator(referenceModel, settings),
  });
  const refOf = (s: Subject) => {
    if (s.character) {
      usedCharacters.set(s.character.id, s.character);
      return `@${characterKey(s.character)}`;
    }
    // A view is drawn from its place's own picture, so the place's picture is made too.
    usedLocations.set(s.location!.id, s.location!);
    if (s.view) {
      const key = viewKey(s.location!, s.view);
      usedViews.set(key, { location: s.location!, view: s.view });
      return `@${key}`;
    }
    return `@${locationKey(s.location!)}`;
  };
  const frameTasks: StoryboardTask[] = [];
  // The frames of each scene in each place so far, with who is in them, for the next frame there: a car frame after a
  // flashback or a cutaway to the boardroom still follows the car frame before it.
  // An edit model copies a whole frame it is given (XEh0001b): its framing, and its people where they stood, facing
  // the way they faced. So a frame is given an earlier shot of its scene only for what that shot alone can carry, the
  // clothes and props of people both show, and only when both show the place: a close-up drawn from a wide shot came
  // out wide, with a toy boat the size of a rowboat.
  const framesIn = new Map<string, Array<{ key: string; cast: string[]; wide: boolean }>>();
  // The first frame the film draws in each place with nobody in it and the place in view: a later scene's first frame
  // there is drawn from it too, so the place looks the same on every return. A frame with people would bring them
  // back in the same pose. One step deep, so it adds at most one wave to the frames stage.
  const firstFrameIn = new Map<string, string>();
  // Frames written from a camera that the place's one picture is not drawn from, for the card.
  const offViewFrames: ClipRecord[] = [];
  const swappedSides: Array<{ clip: ClipRecord; things: string[] }> = [];

  const videoTasks: StoryboardTask[] = clips.map((clip, i) => {
    const queueId = startId + i;
    const { scene, beats, characters, location, placeNamed } = plans[i];
    const isBrand = clip.brandSlot !== undefined || clip.source === 'brand';
    // An intro or outro clip keeps its own plain prompt; every story clip opens on a frame drawn for it.
    const startFrame = settings.firstFrames && !isBrand && Boolean(clip.prompt.trim());
    if (clip.shot && !isBrand) {
      const refs = clip.shot.references.filter(a => settings.includeLocations || a.kind !== 'location');
      for (const a of refs) usedAssets.set(a.id, a);
      const refKeys = (items: VisualAsset[]) => items.map(a => '@' + assetKey(a));
      const shotStyle = (line: string, text: string) => styleForLight(placeStyle(line, undefined,
        refs.some(a => a.kind === 'character' && text.includes(token(a)))), text);
      const styleLine = assembleFinalPrompt(shotStyle(directedStyle.line.trim() || visualStyle,
        [clip.framePrompt, clip.prompt, clip.secondPrompt].join(' ')) || 'Clear, deliberate framing.', { ...style, line: '' }, loras);
      const prompt = directedVideo(clip, refs, startFrame, styleLine);
      const params: Record<string, unknown> = {
        model_type: settings.videoModelType.trim(), settings_version: settingsVersion, prompt,
        video_length: clip.frames, resolution: exportSettings.resolution.trim(),
        video_prompt_type: refs.length ? 'I' : '',
      };
      if (loras.length) {
        params.activated_loras = loras.map(l => l.file);
        params.loras_multipliers = loras.map(l => l.strength).join(' ');
      }
      if (refs.length) {
        params.image_refs = refKeys(refs);
        withRefs++;
      }
      const meta = { narration: narrationOf(clip), purpose: clip.shot.purpose };
      if (startFrame) {
        const key = frameKey(queueId);
        // A reveal's subject must never leak into the opening picture.
        const opening = refs.filter(a => clip.framePrompt?.includes(token(a)));
        const images = refKeys(opening);
        const previous = clips[i - 1];
        const carry = Boolean(settings.continuityFrames && clip.shot.continuity === 'continue' &&
          previous?.shot && !carryConflict(previous, clip) && images.length < REF2VA_MAX_IMAGES && frameTasks.at(-1)?.key === frameKey(queueId - 1));
        if (!carry && clip.shot.continuity === 'continue') {
          const why = !settings.continuityFrames ? 'Previous pictures disabled.' :
            carryConflict(previous, clip) || 'No previous frame available within the image limit.';
          continuityNotes.push('Clip ' + clip.index + ' starts fresh. ' + why);
        }
        if (carry) {
          images.push('@' + frameKey(queueId - 1));
          continuityFrames++;
        }
        frameTasks.push({
          key, label: `First frame of clip ${clip.index} (cues ${clip.firstCue}-${clip.lastCue})`, ...meta,
          params: {
            ...imageParams(directedFrame(clip, opening, carry, shotStyle(visualStyle, clip.framePrompt || '')), exportSettings.resolution),
            video_prompt_type: images.length ? 'I' : '',
            ...(images.length ? { image_refs: images } : {}),
          },
        });
        params.image_prompt_type = 'S';
        params.image_start = '@' + key;
      }
      return { key: clipKey(queueId), label: `Clip ${clip.index} (cues ${clip.firstCue}-${clip.lastCue})`,
        ...meta, queue_id: queueId, params };
    }
    // Starting on its frame, a clip written as frame + motion needs only the motion; otherwise the whole shot.
    // A tag Gemini paraphrased goes back to its exact words, so it binds to its picture as <Subject N>.
    const videoText = exactText(startFrame ? clip.prompt : shotPrompt(clip));
    // A clip with nobody in it gets the style line without its people ("realistic characters").
    const clipStyle = characters.length > 0 || isBrand ? style : { ...style, line: emptyPlaceStyle(style.line) };
    const finalPrompt = assembleFinalPrompt(videoText, clipStyle, loras);

    // Every treatment character a clip shows gets a picture, a one-off example included: the picture is
    // what holds them to the look the treatment designed.
    const subjects: Subject[] = characters.map((character) => ({ kind: 'character' as const, character }));
    if (settings.includeLocations && location) {
      // A frame is seen from one of its story place's fixed views; the clip gets that view's picture too.
      const view = startFrame && settings.cameraViews ? chooseView(location.views || [], clip.view, frameStill(clip)) : undefined;
      subjects.push({ kind: 'location', location, ...(view ? { view } : {}) });
    }
    // The start frame takes one of Ref2VA's picture slots.
    subjects.splice(REF2VA_MAX_IMAGES - (startFrame ? 1 : 0));

    const params: Record<string, unknown> = {
      model_type: settings.videoModelType.trim(),
      settings_version: settingsVersion,
      prompt: finalPrompt,
      video_length: clip.frames,
      resolution: exportSettings.resolution.trim(),
      video_prompt_type: '',
    };
    // A clip with reference pictures, or with only its start frame (an object shot with no cast and no place),
    // gets the structured prompt: which picture is what, a summary, the shot, and its soundscape.
    if (subjects.length > 0 || startFrame) {
      // Split the sound sentence off first: a style line added at the end must stay in the description.
      const { description, audio } = splitAudioSentence(videoText);
      const shot = description;
      const treatmentLine = assembleFinalPrompt(clipStyle.line.trim() || visualStyle || 'Clear, deliberate framing.', { ...clipStyle, line: '' }, loras);
      const clipIdea = clipSummary(beats, treatment, location?.id);
      params.prompt = buildRef2vaPrompt(shot, subjects, clipIdea, audio || ambienceOf(location), startFrame, treatmentLine);
    }
    if (subjects.length > 0) {
      withRefs += 1;
      params.video_prompt_type = 'I';
      params.image_refs = subjects.map(refOf);
    }
    if (startFrame) {
      const key = frameKey(queueId);
      // Only between clips whose own images put them in the same place of the same scene: not into a flashback
      // that took the scene's place by default, nor between object shots that have no place at all.
      const placeKey = scene && location && placeNamed ? `${scene.number}|${location.id}` : undefined;
      const still = frameStill(clip);
      const wide = showsThePlace(still);
      const cast = characters.map((c) => c.id);
      const after =
        settings.continuityFrames && placeKey && wide && cast.length > 0
          ? [...(framesIn.get(placeKey) || [])].reverse().find((f) => f.wide && f.cast.some((id) => cast.includes(id)))?.key
          : undefined;
      // With no earlier shot of this scene here, the film's first shot in this place (not another visit to it,
      // which has its own light and state).
      // Not on a bare emblem ground, which has nothing to keep but what each frame puts on it, nor into a close-up.
      const earlier =
        !after && wide && settings.placeContinuity && placeKey && location && location.kind !== 'emblem' ? firstFrameIn.get(location.id) : undefined;
      // The camera the frame is seen from, which says what is on each side. With one picture per place, that is the
      // camera the picture is drawn from, whatever the clip chose; with views on, the view the writer chose.
      const mainView = location && !settings.cameraViews ? (location.views || [])[0] : undefined;
      const chosen = location && clip.view ? (location.views || []).find((v) => v.key === clip.view) : undefined;
      const camera = mainView ?? chosen;
      const offView = Boolean(mainView && chosen && chosen.key !== mainView.key);
      if (offView) offViewFrames.push(clip);
      else if (camera && sideConflicts(still, camera).length > 0) swappedSides.push({ clip, things: sideConflicts(still, camera) });
      const carried = after ?? earlier;
      const refs = [...subjects.map(refOf), ...(carried ? [`@${carried}`] : [])];
      const frameParams: Record<string, unknown> = {
        ...imageParams(buildFramePrompt(exactText(still), subjects, visualStyle, after ? true : earlier ? 'place' : false, camera), exportSettings.resolution),
        // Edit on the exact output size: the frame must match the video it starts.
        video_prompt_type: refs.length > 0 ? 'I' : '',
      };
      if (refs.length > 0) frameParams.image_refs = refs;
      if (after) continuityFrames += 1;
      if (earlier) placeFrames += 1;
      if (placeKey) framesIn.set(placeKey, [...(framesIn.get(placeKey) || []), { key, cast, wide }]);
      // The first frame that shows the place itself and nobody in it: a close-up of a cup on its table says little of
      // the room, and its loose things are not the place's.
      if (placeKey && location && !firstFrameIn.has(location.id) && wide && cast.length === 0) firstFrameIn.set(location.id, key);
      frameTasks.push({
        key,
        label: `First frame of clip ${clip.index} (cues ${clip.firstCue}-${clip.lastCue})`,
        ...(narrationOf(clip) ? { narration: narrationOf(clip) } : {}),
        params: frameParams,
      });
      params.image_prompt_type = 'S';
      params.image_start = `@${key}`;
    }
    if (loras.length > 0) {
      params.activated_loras = loras.map((l) => l.file);
      params.loras_multipliers = loras.map((l) => l.strength).join(' ');
    }
    return {
      key: clipKey(queueId),
      label: `Clip ${clip.index} (cues ${clip.firstCue}-${clip.lastCue})`,
      ...(narrationOf(clip) ? { narration: narrationOf(clip) } : {}),
      queue_id: queueId,
      params,
    };
  });

  // Keep the treatment's order, so C1 comes before C2 whatever clip used it first.
  const assets = [...usedAssets.values()];
  const referenceTasks: StoryboardTask[] = [
    ...assets.map(a => {
      const setup = {
        character: /\b(?:unborn|prenatal|departed|curled|dissolving|fading figure)\b/i.test([a.ageStage, a.description].join(' '))
          ? 'One isolated figure on a plain background. Preserve the described form, silhouette and pose.'
          : 'Single full-length character against a plain background, neutral posture.',
        location: 'Wide establishing view of the empty place, clear spatial layout, no people.',
        object: 'Single isolated object on a neutral background, its form and materials clearly visible.',
      }[a.kind];
      return {
        key: assetKey(a), label: `${a.name} (${a.id})`,
        params: imageParams([setup, endWithPeriod(a.name + '. ' + assetDescription(a)),
          endWithPeriod(a.kind === 'character' ? characterSheetStyle(visualStyle) :
            styleForLight(placeStyle(visualStyle, a.kind === 'object' ? 'emblem' : 'story'), a.description)),
          'No lettering, captions or borders.'].join(' '),
          a.kind === 'character' ? settings.characterResolution : settings.locationResolution),
      };
    }),
    ...treatment.characters
      .filter((c) => usedCharacters.has(c.id))
      .map((c) => ({
        key: characterKey(c),
        label: `${c.name.trim()} (${c.id})`,
        params: imageParams(characterSheetPrompt(c, visualStyle), settings.characterResolution),
      })),
    // A first visit before its later visits, which are redrawn from its picture (and drawn even if no clip uses it).
    ...placesToDraw(treatment.locations, usedLocations).map((l) => {
      const original = l.sameAs ? treatment.locations.find((o) => o.id === l.sameAs) : undefined;
      return {
        key: locationKey(l),
        label: `${l.name.trim()} (${l.id})`,
        params: original
          ? {
              ...imageParams(samePlaceSheetPrompt(l, original, visualStyle), settings.locationResolution),
              video_prompt_type: 'I',
              image_refs: [`@${locationKey(original)}`],
            }
          : imageParams(locationSheetPrompt(l, visualStyle, settings.cameraViews ? undefined : (l.views || [])[0]), settings.locationResolution),
      };
    }),
  ];
  const samePlaceReferences = referenceTasks.filter((t) => Array.isArray(t.params.image_refs)).length;

  // Each view redraws its place's own picture from that camera position, so every view keeps one layout.
  const viewTasks: StoryboardTask[] = [...usedViews.entries()].map(([key, { location, view }]) => ({
    key,
    label: `${location.name.trim()} (${location.id}), ${view.name}`,
    params: {
      ...imageParams(viewSheetPrompt(location, view, visualStyle, treatment.characters), settings.locationResolution),
      video_prompt_type: 'I',
      image_refs: [`@${locationKey(location)}`],
    },
  }));
  // Pausing after the reference images waits for the views too, since the frames are drawn from them.
  const lastReferenceStage = viewTasks.length > 0 ? 'views' : 'references';

  return {
    storyboard: {
      format: STORYBOARD_FORMAT,
      // A task naming another of its own stage (a frame after a frame, a place after its first visit) needs version 2.
      version: continuityFrames > 0 || placeFrames > 0 || samePlaceReferences > 0 ? STORYBOARD_VERSION : 1,
      generated_by: 'SRT2VID',
      title: (treatment.title || run.name).trim(),
      srt_file_name: run.srtFileName,
      pause_after: [
        ...(settings.pauseAfterReferences ? [lastReferenceStage] : []),
        ...(settings.pauseAfterFrames && frameTasks.length > 0 ? ['frames'] : []),
      ],
      stages: [
        { name: 'references', tasks: referenceTasks },
        ...(viewTasks.length > 0 ? [{ name: 'views' as const, tasks: viewTasks }] : []),
        ...(frameTasks.length > 0 ? [{ name: 'frames' as const, tasks: frameTasks }] : []),
        { name: 'video', tasks: videoTasks },
      ],
    },
    summary: {
      characterReferences: usedCharacters.size + assets.filter(a => a.kind === 'character').length,
      ...(treatment.narrative ? { objectReferences: assets.filter(a => a.kind === 'object').length } : {}),
      locationReferences: usedLocations.size + assets.filter(a => a.kind === 'location').length,
      clipsWithReferences: withRefs,
      clipsWithoutReferences: clips.length - withRefs,
      firstFrames: frameTasks.length,
      continuityFrames,
      placeFrames,
      consistencyNotes: treatment.narrative ? continuityNotes : [...consistencyNotes(clips, plans, settings), ...swappedSideNotes(swappedSides), ...offViewNotes(offViewFrames)],
      viewReferences: viewTasks.length,
    },
  };
}
