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
  LocationView,
  TreatmentCharacter,
  TreatmentLocation,
  TreatmentScene,
} from '../types';
import { assembleFinalPrompt, checkModelGridMismatch, parseLoras, shotPrompt } from './exporter';
import {
  clipBeats,
  clipCast,
  clipSettingFor,
  expandIdsInImage,
  isOpenSetting,
  locationNamedIn,
  locationPhrase,
  type ClipBeat,
} from './treatment';
import { stripBuzzwords } from './checker';
import { getFrameGrid } from './frameGrid';

export const STORYBOARD_FORMAT = 'srt2vid-storyboard';
/**
 * The newest bundle version this app writes. Version 2 lets a task name an earlier task of its own stage (each
 * first frame drawn from the previous one); a bundle without such a placeholder is still written as version 1,
 * so older runners take it.
 */
export const STORYBOARD_VERSION = 2;
export const STORYBOARD_FILE = 'storyboard.json';
/** A clip carries at most this many character references, leaving room for its location. */
export const MAX_CHARACTERS_PER_CLIP = 4;

const SILENT_SOUNDSCAPE = 'Quiet natural ambience of the setting, no speech, no dialogue.';

export interface StoryboardTask {
  /** Unique across the whole storyboard; file-name safe. The runner names the task's result after it. */
  key: string;
  label: string;
  /** Frame and video tasks: the clip's narration, for the runner's captions while the frames are checked. */
  narration?: string;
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
  characterReferences: number;
  locationReferences: number;
  clipsWithReferences: number;
  clipsWithoutReferences: number;
  /** Clips that start on a first frame drawn for them (0 when first frames are off). */
  firstFrames: number;
  /** First frames drawn from the previous frame of their scene as well. */
  continuityFrames: number;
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

export function clipKey(queueId: number): string {
  return `clip${String(queueId).padStart(4, '0')}`;
}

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

const TAG_STOPWORDS = new Set([
  'with', 'and', 'the', 'from', 'into', 'over', 'under', 'wearing', 'wears', 'their', 'her', 'his',
  'who', 'that', 'this', 'years', 'year', 'aged', 'late', 'early', 'tall', 'short', 'small', 'large',
  'long', 'young', 'older', 'old', 'woman', 'man', 'person', 'figure',
]);

function words(text: string): string[] {
  return (text || '').toLowerCase().match(/[a-z0-9]+/g) || [];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsPhrase(haystackLower: string, phrase: string): boolean {
  const p = (phrase || '').trim().toLowerCase();
  if (p.length < 4) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(p)}([^a-z0-9]|$)`).test(haystackLower);
}

/**
 * How many of a tag's distinctive words a prompt holds, out of how many it has: the measure the clip scanner's
 * loose match uses, for the storyboard check to tell a slightly altered tag from a person who is not there.
 */
export function tagWordMatch(prompt: string, tag: string): { matched: number; total: number } {
  const promptWords = new Set(words(prompt));
  const distinctive = Array.from(new Set(words(tag).filter((w) => w.length >= 4 && !TAG_STOPWORDS.has(w))));
  return { matched: distinctive.filter((w) => promptWords.has(w)).length, total: distinctive.length };
}

/** Whether a prompt names a character exactly, by tag, name or id, as the clip scanner counts it. */
export function namesCharacterExactly(prompt: string, character: TreatmentCharacter): boolean {
  const lower = (prompt || '').toLowerCase();
  return (
    containsPhrase(lower, character.tag) ||
    containsPhrase(lower, character.name) ||
    new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(character.id)}([^A-Za-z0-9]|$)`).test(prompt || '')
  );
}

/** Share of the tag's distinctive words found in the prompt. */
function tagOverlap(promptWords: Set<string>, tag: string): number {
  const distinctive = Array.from(new Set(words(tag).filter((w) => w.length >= 4 && !TAG_STOPWORDS.has(w))));
  if (distinctive.length === 0) return 0;
  return distinctive.filter((w) => promptWords.has(w)).length / distinctive.length;
}

/**
 * The characters a clip shows: first those its planned images name, then the scene's cast, then others.
 * Prompts refer to characters by their tag, or by their full appearance on a first close shot, so a
 * character the images name or the scene casts counts on a loose match of the tag; anyone else counts
 * only on their exact tag, name or id.
 */
export function charactersInClip(
  prompt: string,
  scene: TreatmentScene | undefined,
  characters: TreatmentCharacter[],
  namedIds: string[] = []
): TreatmentCharacter[] {
  const lower = (prompt || '').toLowerCase();
  const promptWords = new Set(words(prompt));
  const sceneIds = new Set(scene?.characters || []);
  const exact = (c: TreatmentCharacter) =>
    containsPhrase(lower, c.tag) ||
    containsPhrase(lower, c.name) ||
    new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(c.id)}([^A-Za-z0-9]|$)`).test(prompt || '');
  const loose = (c: TreatmentCharacter) =>
    tagOverlap(promptWords, c.tag) >= 0.6 || tagOverlap(promptWords, c.appearance) >= 0.6;

  const expected = (c: TreatmentCharacter) => namedIds.includes(c.id) || sceneIds.has(c.id);
  const rank = (c: TreatmentCharacter) => {
    const named = namedIds.indexOf(c.id);
    if (named >= 0) return named;
    const cast = (scene?.characters || []).indexOf(c.id);
    return cast >= 0 ? namedIds.length + cast : Number.MAX_SAFE_INTEGER;
  };
  const found = characters.filter((c) => (expected(c) ? exact(c) || loose(c) : exact(c)));
  // Images first, then the cast as the director listed it, then anyone else in treatment order.
  return found
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c)
    .slice(0, MAX_CHARACTERS_PER_CLIP);
}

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
  startFrame = false
): string {
  const definitions: string[] = [];
  const retention: string[] = [];
  // A start image comes before the references: it is <Picture 1> and the subjects' pictures follow it.
  const offset = startFrame ? 1 : 0;
  if (startFrame) {
    definitions.push(
      '<Picture 1> is the first frame of [Shot 1]: the video opens exactly on it, keeping its layout, camera angle, people, objects and light, and moves on from there.'
    );
  }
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
  return [
    'subject_definitions:',
    ...definitions,
    'summary:',
    `[reference generation] ${summary}`,
    // With no reference pictures (only a start frame) there is nothing to retain.
    ...(retention.length > 0 ? ['retention_analysis:', ...retention] : []),
    'detailed_description:',
    `[Shot 1] ${bound}`,
    `overall_soundscape: ${audio.trim() || SILENT_SOUNDSCAPE}`,
    'non_diegetic_music: N/A',
  ].join('\n');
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

/** The style for a character sheet on a plain background: its clauses about backgrounds and scenes left out. */
export function characterSheetStyle(style: string): string {
  return styleWithout(style, RE_BACKDROP_WORDS);
}

/** Hands a still with no cast may show ("a hand turns the dial"), not a clock's. */
const RE_STILL_HANDS = /(?<!\b(?:clock'?s?|watch'?s?|hour|minute|second)\s)\b(?:hands?|fingers?|fingertips?|palms?)\b/i;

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

export function characterSheetPrompt(character: TreatmentCharacter, visualStyle: string): string {
  return [
    `A character reference sheet of one person: ${endWithPeriod(character.appearance)}`,
    endWithPeriod(character.tag.charAt(0).toUpperCase() + character.tag.slice(1)),
    'Full figure from head to toe, standing in a relaxed neutral pose and facing the camera, centered on a plain light grey background, even soft front light, no other people, no props, no text.',
    characterSheetStyle(visualStyle) ? `Visual style: ${endWithPeriod(characterSheetStyle(visualStyle))}` : '',
    'Plain light grey background only: no scenery, sky, trees or room behind the figure.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function locationSheetPrompt(location: TreatmentLocation, visualStyle: string): string {
  if (location.kind === 'emblem') {
    // A plain ground, drawn bare: the symbols arrive with each shot.
    const style = emptyPlaceStyle(visualStyle);
    return [
      `An empty emblem ground, ${locationPhrase(location)}: ${endWithPeriod(location.description)}`,
      'A flat-on view of the whole ground with nothing placed on it: no buildings, no objects, no people, no text.',
      style ? `Visual style: ${endWithPeriod(style)}` : '',
      'The ground is empty: no person, figure, face or object anywhere in the picture.',
    ]
      .filter(Boolean)
      .join(' ');
  }
  return [
    `An empty view of ${locationPhrase(location)}: ${endWithPeriod(location.description)}`,
    location.layout?.trim() ? `Layout: ${endWithPeriod(location.layout)}` : '',
    'A wide eye-level view that shows the whole space, no people, no text.',
    emptyPlaceStyle(visualStyle) ? `Visual style: ${endWithPeriod(emptyPlaceStyle(visualStyle))}` : '',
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
  const style = emptyPlaceStyle(visualStyle);
  return [
    `<Picture 1> shows ${locationPhrase(original)}. Draw the same place on another visit, as ${locationPhrase(location)}: ${endWithPeriod(location.description)}`,
    `Keep the place itself: its design, every fixed thing in the same spot${location.layout?.trim() ? ` (${location.layout.trim().replace(/[.\s]+$/, '')})` : ''}, with the same materials and colors as in <Picture 1>. The light, the weather and the state of things follow this description, not <Picture 1>.`,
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
  return [
    `<Picture 1> is an overview of ${locationPhrase(location)} from one camera position.`,
    `Redraw the same place from a different camera position, seen ${view.name}: ${endWithPeriod(emptyViewCamera(view.camera, characters))}`,
    "The camera has moved and turned: do not keep <Picture 1>'s camera position, angle or framing. Things that were ahead of the old camera may now be beside or behind the new one, some of the place is out of view, and the things near the new camera are large in the frame.",
    `Keep the place itself: every fixed thing in the same spot${location.layout?.trim() ? ` (${location.layout.trim().replace(/[.\s]+$/, '')})` : ''}, with the same design, materials and colors as in <Picture 1>.`,
    'Every seat empty, no people, no text.',
    emptyPlaceStyle(visualStyle) ? `Visual style: ${endWithPeriod(emptyPlaceStyle(visualStyle))}` : '',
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
export function buildFramePrompt(still: string, subjects: Subject[], visualStyle: string, previousFrame = false): string {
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
      return `${picture} shows ${locationPhrase(subject.location)}, a plain emblem ground: keep its ground, light and colors, and arrange this frame's symbols against it.`;
    }
    return `${picture} shows ${locationPhrase(subject.location!)}: keep its layout, fixtures, materials and colors, seen from the angle this frame needs.`;
  });
  if (previousFrame) {
    // Last, so the numbers of the other pictures stay as the video prompt has them.
    pictures.push(
      `<Picture ${subjects.length + 1}> is the previous shot of this scene: carry over clothes, props and their state; keep its light unless this frame describes another; not its framing.`
    );
  }
  const place = subjects.find((s) => s.location)?.location;
  // A frame with no cast gets the style without its people, and no people at all, only the hands the still itself
  // names: a style about characters, or a still that mentions faces or a figure, otherwise fills it with strangers.
  const hasCast = subjects.some((s) => s.character);
  const hands = !hasCast && RE_STILL_HANDS.test(still);
  const style = hasCast ? visualStyle : emptyPlaceStyle(visualStyle);
  return [
    ...pictures,
    `${pictures.length > 0 ? 'A new picture made from these' : 'A picture'}: a single still frame, the opening moment of a film shot. ${endWithPeriod(still)}`,
    place?.layout?.trim() ? `Layout of the place: ${endWithPeriod(place.layout)}` : '',
    hasCast
      ? 'Every object sits where it belongs in the space and the camera angle is physically possible; people are posed naturally, mid-action.'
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
  const visualStyle = treatmentStyle(treatment, style);
  const locationsById = new Map(treatment.locations.map((l) => [l.id, l]));

  const usedCharacters = new Map<string, TreatmentCharacter>();
  const usedLocations = new Map<string, TreatmentLocation>();
  const usedViews = new Map<string, { location: TreatmentLocation; view: LocationView }>();
  let withRefs = 0;
  let continuityFrames = 0;

  // First pass: who and where each clip shows.
  const plans = clips.map((clip) => {
    const isBrand = clip.brandSlot !== undefined || clip.source === 'brand';
    const scene = isBrand ? undefined : sceneOfClip(clip, treatment);
    const beats: ClipBeat[] = isBrand ? [] : clipBeats(clip, treatment, scene);
    const setting = isBrand ? undefined : locationsById.get(clipSettingFor(clip, treatment, scene, beats) || '');
    // People whose lines are set in another place are not expected in this clip.
    const named = clipCast(beats, setting?.id).shown;
    // A clip written as a first frame names its cast and place in the frame as much as in the motion.
    const whole = shotPrompt(clip);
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
  // The latest frame of each scene in each place, for the next frame there: a car frame after a flashback or a
  // cutaway to the boardroom still follows the car frame before it.
  const lastFrameIn = new Map<string, string>();

  const videoTasks: StoryboardTask[] = clips.map((clip, i) => {
    const queueId = startId + i;
    const { scene, beats, characters, location, placeNamed } = plans[i];
    const isBrand = clip.brandSlot !== undefined || clip.source === 'brand';
    // An intro or outro clip keeps its own plain prompt; every story clip opens on a frame drawn for it.
    const startFrame = settings.firstFrames && !isBrand && Boolean(clip.prompt.trim());
    // Starting on its frame, a clip written as frame + motion needs only the motion; otherwise the whole shot.
    const videoText = startFrame ? clip.prompt : shotPrompt(clip);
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
      const shot = assembleFinalPrompt(description, clipStyle, loras);
      const clipIdea = clipSummary(beats, treatment, location?.id);
      params.prompt = buildRef2vaPrompt(shot, subjects, clipIdea, audio || ambienceOf(location), startFrame);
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
      const after = settings.continuityFrames && placeKey ? lastFrameIn.get(placeKey) : undefined;
      const refs = [...subjects.map(refOf), ...(after ? [`@${after}`] : [])];
      const frameParams: Record<string, unknown> = {
        ...imageParams(buildFramePrompt(frameStill(clip), subjects, visualStyle, Boolean(after)), exportSettings.resolution),
        // Edit on the exact output size: the frame must match the video it starts.
        video_prompt_type: refs.length > 0 ? 'I' : '',
      };
      if (refs.length > 0) frameParams.image_refs = refs;
      if (after) continuityFrames += 1;
      if (placeKey) lastFrameIn.set(placeKey, key);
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
  const referenceTasks: StoryboardTask[] = [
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
          : imageParams(locationSheetPrompt(l, visualStyle), settings.locationResolution),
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
      version: continuityFrames > 0 || samePlaceReferences > 0 ? STORYBOARD_VERSION : 1,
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
      characterReferences: usedCharacters.size,
      locationReferences: usedLocations.size,
      clipsWithReferences: withRefs,
      clipsWithoutReferences: clips.length - withRefs,
      firstFrames: frameTasks.length,
      continuityFrames,
      viewReferences: viewTasks.length,
    },
  };
}
