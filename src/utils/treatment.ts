import {
  COVERAGE,
  DEFAULT_CREATIVE_DIRECTION,
  HOOK_COVERAGE,
  METAPHOR_BOLDNESS_OPTIONS,
  SCENE_OPENERS,
  SHORT,
  VISUAL_WORLD_OPTIONS,
} from '../constants';
import type {
  CharacterPronoun,
  CharacterWorld,
  ClipRecord,
  CreativeDirectionSettings,
  LocationKind,
  LocationView,
  SrtCue,
  StyleSettings,
  Treatment,
  TreatmentCharacter,
  TreatmentLocation,
  TreatmentLook,
  TreatmentScene,
} from '../types';
import { actionBudget, exactCountIn, screenContentIn, targetWords, withoutDoubledWords, withoutScreenContent, type CheckContext } from './checker';
import { charactersInClip } from './clipCharacters';
import { shotPrompt } from './exporter';

export function resolveCreativeDirection(
  source?: Partial<CreativeDirectionSettings> | Partial<StyleSettings> | null
): CreativeDirectionSettings {
  const validWorld = VISUAL_WORLD_OPTIONS.some((o) => o.id === source?.visualWorld)
    ? (source!.visualWorld as CreativeDirectionSettings['visualWorld'])
    : DEFAULT_CREATIVE_DIRECTION.visualWorld;
  const validBoldness = METAPHOR_BOLDNESS_OPTIONS.some((o) => o.id === source?.metaphorBoldness)
    ? (source!.metaphorBoldness as CreativeDirectionSettings['metaphorBoldness'])
    : DEFAULT_CREATIVE_DIRECTION.metaphorBoldness;
  return {
    visualWorld: validWorld,
    metaphorBoldness: validBoldness,
    hookBoost:
      typeof source?.hookBoost === 'boolean'
        ? source.hookBoost
        : DEFAULT_CREATIVE_DIRECTION.hookBoost,
    channelBrief:
      typeof source?.channelBrief === 'string'
        ? source.channelBrief
        : DEFAULT_CREATIVE_DIRECTION.channelBrief,
  };
}

export const getCreativeDirectionFromStyle = resolveCreativeDirection;

export function buildCreativeDirectionBlock(
  direction?: Partial<CreativeDirectionSettings> | null
): string {
  const dir = resolveCreativeDirection(direction);
  const worldOpt =
    VISUAL_WORLD_OPTIONS.find((w) => w.id === dir.visualWorld) ?? VISUAL_WORLD_OPTIONS[0];
  const boldnessOpt =
    METAPHOR_BOLDNESS_OPTIONS.find((m) => m.id === dir.metaphorBoldness) ??
    METAPHOR_BOLDNESS_OPTIONS[0];

  const lines = [
    'CREATIVE DIRECTION',
    `Visual world (${worldOpt.label}): ${worldOpt.guidance}`,
    `Metaphor boldness (${boldnessOpt.label}): ${boldnessOpt.guidance}`,
  ];
  if (dir.hookBoost) {
    lines.push(
      'YouTube opening hook: prioritize high-curiosity, visually arresting imagery, crisp light contrast, and immediate physical motion across the opening 30–45 seconds of story narration.'
    );
  }
  const brief = dir.channelBrief.trim();
  if (brief) {
    lines.push(`Channel brief: ${brief}`);
  }
  return lines.join('\n');
}

export function defensiveJsonParse<T>(rawText: string): T {
  let cleaned = (rawText || '').trim();
  // Strip markdown code fences
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  // Slice from first { to last }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  // Remove trailing commas before } or ]
  cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(cleaned) as T;
}

export function normalizeCharacterKind(kind: string | undefined): 'recurring' | 'example' {
  return (kind || '').trim().toLowerCase().startsWith('ex') ? 'example' : 'recurring';
}

export function parseLineRanges(linesSpec: string | undefined): Array<[number, number]> | null {
  if (!linesSpec || !linesSpec.trim()) return null;
  const parts = linesSpec.split(',');
  const ranges: Array<[number, number]> = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = trimmed.match(/(\d+)\s*[-–—]\s*(\d+)/);
    if (rangeMatch) {
      let a = parseInt(rangeMatch[1], 10);
      let b = parseInt(rangeMatch[2], 10);
      if (a > b) [a, b] = [b, a];
      ranges.push([a, b]);
      continue;
    }
    const singleMatch = trimmed.match(/(\d+)/);
    if (singleMatch) {
      const n = parseInt(singleMatch[1], 10);
      ranges.push([n, n]);
      continue;
    }
    return null;
  }
  return ranges.length > 0 ? ranges : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Marks each character with the first line that says their proper name ("Tat", "Lena", "Hermes
 * Trismegistus"). Only capitalized names count, matched with their capitals: a role label such as
 * "The Student" is not introduced by "the student builds...", so it gets no mark and stays free to appear.
 */
export function withFirstNamedCues(
  characters: TreatmentCharacter[],
  lines: Array<{ number: number; text: string }>
): TreatmentCharacter[] {
  const ordered = [...lines].sort((a, b) => a.number - b.number);
  return characters.map((c) => {
    const name = (c.name || '')
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .trim()
      .replace(/^the\s+/i, '');
    const { firstNamedCue: _old, ...rest } = c;
    if (name.length < 2 || !/^[A-Z]/.test(name)) return rest;
    const pattern = new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`);
    const hit = ordered.find((line) => pattern.test(line.text || ''));
    return hit ? { ...rest, firstNamedCue: hit.number } : rest;
  });
}

/** Whether the narration has introduced this character by the given line. */
export function isIntroducedBy(character: TreatmentCharacter, cue: number): boolean {
  return character.firstNamedCue === undefined || cue >= character.firstNamedCue;
}

export function getAllowedCharacters(
  characters: TreatmentCharacter[],
  firstCue: number,
  lastCue: number
): TreatmentCharacter[] {
  return characters.filter((c) => {
    if (!isIntroducedBy(c, lastCue)) return false;
    if (c.kind !== 'example') return true;
    const ranges = parseLineRanges(c.lines);
    // An example character with unreadable lines is allowed everywhere
    if (!ranges) return true;
    return ranges.some(([a, b]) => a <= lastCue && b >= firstCue);
  });
}

// Poses, actions and held props: what a character does in one shot, not how they look in every shot.
const RE_POSE_WORD =
  /\b(seated|sitting|sits|standing|stands|kneeling|kneels|knelt|crouching|crouched|squatting|lying|reclining|leaning|walking|running|striding|dancing|bowing|bowed|praying|meditating|holding|holds|clutching|clutches|gripping|grips|carrying|carries|raising|reaching|pointing|gesturing|outstretched|clasped|upraised|imploring)\b/gi;

/** The pose and action words in a character tag ("the seated director" -> ["seated"]). */
export function tagPoseWords(tag: string): string[] {
  const found = (tag || '').toLowerCase().match(RE_POSE_WORD) || [];
  return [...new Set(found)];
}

/**
 * One note per character whose tag names a pose or action: a tag is repeated word for word in every
 * prompt, so "the kneeling student" kneels even in the clip where he stands up.
 */
export function poseTagWarnings(characters: TreatmentCharacter[]): string[] {
  return characters.flatMap((c) => {
    const words = tagPoseWords(c.tag);
    return words.length > 0
      ? [
          `${c.id}'s tag "${c.tag}" names a pose or action (${words.join(', ')}). Prompts repeat the tag in every clip, so it fights any other action: describe how they look instead (wardrobe, build, a feature they always have).`,
        ]
      : [];
  });
}

/**
 * Characters who carry too much of the video's metaphor: shown in more than about one image in six, nearly
 * all in symbolic places (a stand-in like the hooded student, not the story's own person). Every metaphor
 * then looks like the last one. Needs location kinds.
 */
export function standInWarnings(treatment: Treatment, maxShare = 1 / 6): string[] {
  const kinds = new Map(treatment.locations.map((l) => [l.id, l.kind]));
  if (![...kinds.values()].some(Boolean)) return [];
  const places = resolveImagePlaces(treatment);
  const cues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((cue) => (treatment.images[cue] || '').trim());
  if (cues.length < 12) return [];
  const warnings: string[] = [];
  for (const c of treatment.characters) {
    const shown = cues.filter((cue) => charactersNamedIn(treatment.images[cue], treatment.characters).includes(c.id));
    const symbolic = shown.filter((cue) => {
      const id = places.get(cue)?.locationId;
      return id !== undefined && isMysticalKind(kinds.get(id));
    });
    if (shown.length > cues.length * maxShare && symbolic.length >= shown.length * 0.75) {
      warnings.push(
        `${c.id} (${c.name}) is in ${shown.length} of ${cues.length} images, ${symbolic.length} of them in symbolic places: one stand-in in that many metaphors makes them look alike. Give some of those lines an object, a place or another figure instead.`
      );
    }
  }
  return warnings;
}

/**
 * Symbolic places that host too many of the images (more than about one in eight): the video keeps going back
 * to the same bridge, and its metaphors start to look alike. Needs location kinds.
 */
export interface CrowdedPlace {
  id: string;
  name: string;
  count: number;
  total: number;
  /** The most images it should host: about one in eight. */
  cap: number;
  /** The cues to plan elsewhere so it keeps only `cap`: lone returns first, then the ends of its runs, latest first. */
  move: number[];
}

/**
 * Symbolic places that host more than about one image in eight: their clips keep returning to one room. For
 * each, the images to move: a lone return to the place goes before an image inside a run there, since a run is
 * a scene staged in it; among equals, the later image goes first.
 */
export function crowdedPlaces(treatment: PlacedImages, maxShare = 1 / 8): CrowdedPlace[] {
  const symbolic = treatment.locations.filter((l) => isMysticalKind(l.kind));
  if (symbolic.length === 0) return [];
  const places = resolveImagePlaces(treatment);
  const cues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((cue) => (treatment.images[cue] || '').trim())
    .sort((a, b) => a - b);
  if (cues.length < 16) return [];
  const cap = Math.floor(cues.length * maxShare);
  const out: CrowdedPlace[] = [];
  for (const l of symbolic) {
    const at = (i: number) => (i >= 0 && i < cues.length ? places.get(cues[i])?.locationId : undefined);
    const own = cues.map((cue, i) => ({ cue, i })).filter(({ cue }) => places.get(cue)?.locationId === l.id);
    if (own.length <= cues.length * maxShare) continue;
    const neighbours = (i: number) => Number(at(i - 1) === l.id) + Number(at(i + 1) === l.id);
    const move = [...own]
      .sort((a, b) => neighbours(a.i) - neighbours(b.i) || b.cue - a.cue)
      .slice(0, own.length - cap)
      .map((o) => o.cue)
      .sort((a, b) => a - b);
    out.push({ id: l.id, name: l.name, count: own.length, total: cues.length, cap, move });
  }
  return out;
}

/** A stretch of lines whose images change place on every line. */
export interface PlaceHop {
  first: number;
  last: number;
  /** The place of each line in the stretch, in order; '' for an image set in no place. */
  places: string[];
}

/**
 * Stretches of at least `minLines` image lines where every line is set somewhere other than the line before: the
 * clips change world every few seconds and read as a slideshow, and a scene cannot hold one place.
 */
export function placeHops(treatment: PlacedImages, minLines = 5): PlaceHop[] {
  const places = resolveImagePlaces(treatment);
  const cues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((cue) => Number.isFinite(cue) && (treatment.images[cue] || '').trim())
    .sort((a, b) => a - b);
  const out: PlaceHop[] = [];
  let run: number[] = [];
  const close = () => {
    if (run.length >= minLines) {
      out.push({ first: run[0], last: run[run.length - 1], places: run.map((cue) => places.get(cue)?.locationId ?? '') });
    }
  };
  for (const cue of cues) {
    const prev = run[run.length - 1];
    const moves = prev !== undefined && cue - prev === 1 && places.get(cue)?.locationId !== places.get(prev)?.locationId;
    if (!moves) {
      close();
      run = [];
    }
    run.push(cue);
  }
  close();
  return out;
}

export function placeHopWarnings(treatment: PlacedImages, minLines = 5): string[] {
  return placeHops(treatment, minLines).map(
    (h) =>
      `Lines ${h.first} to ${h.last} change place on every line (${h.places.map((p) => p || 'no place').join(', ')}): keep two to four lines of one idea in one place.`
  );
}

export interface SceneStepOuts {
  scene: TreatmentScene;
  /** Where the scene is at home: its location, or the place most of its images are set when another hosts more. */
  home: string;
  /** The scene's lines with an image, in order. */
  cues: number[];
  /** Those set in another place than the scene's. */
  stepOuts: number[];
  /** How many step-outs the scene keeps: about one line in four, at least one. */
  cap: number;
  /** The step-outs over the cap to plan again inside the scene's place, middle of the scene first. */
  bringHome: number[];
}

/**
 * Each scene's images set outside its place. A scene keeps about one step-out per four lines; past that its clips
 * hop from place to place (XEh0001: 48 of 114 images away from their scene, the place changing between 47 of 72
 * clips). A step-out to an emblem space (a principle shown outright) or to a story place (the story's own event)
 * is kept; the others over the cap, middle of the scene first, since a step-out at its edge often carries on the
 * neighbouring scene's place.
 */
const PLACE_WORD_STOP = new Set(['with', 'from', 'under', 'over', 'into', 'place', 'room', 'great', 'quiet', 'open', 'stone', 'night', 'light']);

/**
 * Whether a narration line names a place by a word of its name ("stands on the shore" for the Boundless Ocean Shore):
 * the line is about that place, so its image belongs there whatever scene it falls in.
 */
export function lineNamesPlace(line: string | undefined, location: Pick<TreatmentLocation, 'name'> | undefined): boolean {
  if (!line || !location) return false;
  const spoken = line.replace(/["“][^"”]*["”]/g, ' ');
  return location.name
    .split(/[^A-Za-z]+/)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 4 && !PLACE_WORD_STOP.has(w))
    .some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(spoken));
}

export function sceneStepOuts(treatment: PlacedImages, perCues = 4, narration?: Record<number, string>): SceneStepOuts[] {
  const places = resolveImagePlaces(treatment);
  const byId = new Map(treatment.locations.map((l) => [l.id.toUpperCase(), l]));
  const root = (id: string | undefined) => {
    const l = id ? byId.get(id.toUpperCase()) : undefined;
    return (l?.sameAs || l?.id || id || '').toUpperCase();
  };
  return (treatment.scenes || []).map((scene) => {
    const cues = Object.keys(treatment.images || {})
      .map(Number)
      .filter((cue) => cue >= scene.first_cue && cue <= scene.last_cue && (treatment.images[cue] || '').trim())
      .sort((a, b) => a - b);
    // A scene is at home where most of its images are: a scene called the mist plain with three of its four lines at
    // the desk is a desk scene stepping out once to the plain.
    const tally = new Map<string, number>();
    for (const cue of cues) {
      const at = places.get(cue)?.locationId;
      if (at) tally.set(root(at), (tally.get(root(at)) ?? 0) + 1);
    }
    const labelled = root(scene.location);
    const most = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    const home = most && most[1] > (tally.get(labelled) ?? 0) ? most[0] : labelled;
    const stepOuts = cues.filter((cue) => {
      const at = places.get(cue)?.locationId;
      return Boolean(at && home && root(at) !== home);
    });
    const cap = Math.max(1, Math.floor(cues.length / perCues));
    const kept = (cue: number) => {
      const at = byId.get((places.get(cue)?.locationId || '').toUpperCase());
      // A line that names the place it steps out to ("stands on the shore the next") is shown there: brought home,
      // it would show the scene's place while the narration says another (XEh0001: the observatory over "the shore").
      if (lineNamesPlace(narration?.[cue], at) && !lineNamesPlace(narration?.[cue], byId.get(home))) return true;
      return at?.kind === 'emblem' || at?.kind === 'story';
    };
    const over = stepOuts.length - cap;
    const edge = (cue: number) => Math.min(cue - scene.first_cue, scene.last_cue - cue);
    const bringHome =
      over > 0
        ? stepOuts
            .filter((cue) => !kept(cue))
            .sort((a, b) => edge(b) - edge(a) || a - b)
            .slice(0, over)
            .sort((a, b) => a - b)
        : [];
    // A second visit (the desk at sunset) stays itself, though it counts as the place it revisits.
    return { scene, home: home === labelled ? scene.location : byId.get(home)?.id ?? scene.location, cues, stepOuts, cap, bringHome };
  });
}

/** Scenes still leaving their place more than their share, for the log. */
export function stepOutWarnings(treatment: PlacedImages, narration?: Record<number, string>): string[] {
  return sceneStepOuts(treatment, 4, narration)
    .filter((s) => s.stepOuts.length > s.cap)
    .map(
      (s) =>
        `Scene ${s.scene.number} (lines ${s.scene.first_cue}-${s.scene.last_cue}, ${s.home}) sets ${s.stepOuts.length} of its ${s.cues.length} images elsewhere (lines ${s.stepOuts.join(', ')}): its clips hop between places.`
    );
}

/**
 * The fewest symbolic places and emblem spaces a narration of this many lines needs: each hosts at most about one image
 * in eight, so with too few every one fills up, its one landmark returns a dozen times, and the spreading pass can only
 * shuffle single lines between full rooms. About one per twelve lines, at least four and at most sixteen; a narration
 * too short for the share check needs none.
 */
export function minMysticalPlaces(lineCount: number): number {
  if (lineCount < 16) return 0;
  return Math.min(16, Math.max(4, Math.round(lineCount / 12)));
}

/** The symbolic places and emblem spaces among the locations, each counted once (a second visit is the same place). */
export function mysticalPlaceCount(locations: TreatmentLocation[]): number {
  return locations.filter((l) => isMysticalKind(l.kind) && !l.sameAs).length;
}

/**
 * Keeps symbolic places and emblem spaces within their share while a pass writes new images: counts each one's images
 * (as resolveImagePlaces places them), and takes a new image for a line unless it moves the line into a place that
 * already hosts its most (about one in eight). A line that stays where it was is always taken.
 */
export function placeShareGuard(treatment: PlacedImages, maxShare = 1 / 8) {
  const cues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((cue) => Number.isFinite(cue) && (treatment.images[cue] || '').trim());
  // Like crowdedPlaces, a film of fewer than sixteen images has no share to keep.
  const cap = cues.length < 16 ? Infinity : Math.max(1, Math.floor(cues.length * maxShare));
  const mystical = new Map(
    treatment.locations.filter((l) => isMysticalKind(l.kind)).map((l) => [l.id.toUpperCase(), l])
  );
  const known = new Set(treatment.locations.map((l) => l.id.toUpperCase()));
  const resolved = resolveImagePlaces(treatment);
  const where = new Map<number, string | undefined>();
  const counts = new Map<string, number>();
  for (const cue of cues) {
    const id = resolved.get(cue)?.locationId.toUpperCase();
    where.set(cue, id);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const named = (image: string) => (image.match(/\bL\d+\b/gi) || []).map((id) => id.toUpperCase()).find((id) => known.has(id));
  return {
    cap,
    /** The symbolic places and emblem spaces at their most, with their counts. */
    full(): Array<{ id: string; name: string; count: number }> {
      return [...mystical.values()]
        .filter((l) => (counts.get(l.id.toUpperCase()) ?? 0) >= cap)
        .map((l) => ({ id: l.id, name: l.name, count: counts.get(l.id.toUpperCase()) ?? 0 }));
    },
    /** Whether the new image for this line may replace its old one; when it may, the counts follow it. */
    accept(cue: number, image: string): boolean {
      const was = where.get(cue);
      const now = named(image);
      // An image that names no place may still be set where the story has its people: count it where it was.
      if (!now || now === was) return true;
      if (mystical.has(now) && (counts.get(now) ?? 0) >= cap) return false;
      if (was) counts.set(was, (counts.get(was) ?? 0) - 1);
      counts.set(now, (counts.get(now) ?? 0) + 1);
      where.set(cue, now);
      return true;
    },
  };
}

/** The full symbolic places and emblem spaces, for a pass that writes new images: it must move no line into them. */
export function fullPlacesBlock(full: Array<{ id: string; name: string; count: number }>, cap: number): string {
  if (full.length === 0) return '';
  return `FULL PLACES (each already hosts its most images, ${cap}: never move a line into one; a line already set there may stay):\n${full
    .map((p) => `- ${p.id} (${p.name}): ${p.count}`)
    .join('\n')}`;
}

export function placeShareWarnings(treatment: Treatment, maxShare = 1 / 8): string[] {
  return crowdedPlaces(treatment, maxShare).map(
    (p) => `${p.id} (${p.name}) hosts ${p.count} of ${p.total} images: move some of its metaphor lines to other symbolic places or emblem spaces.`
  );
}

/**
 * How many images each symbolic place has hosted before a line, for the next chunk of images to plan: planned
 * one chunk at a time, each chunk sees only the last few images, so without a tally three rooms take half the film.
 */
export function symbolicPlaceTally(treatment: PlacedImages, beforeCue: number, totalLines: number, maxShare = 1 / 8): string {
  const symbolic = treatment.locations.filter((l) => isMysticalKind(l.kind));
  if (symbolic.length === 0 || totalLines < 16) return '';
  const places = resolveImagePlaces(treatment);
  const counts = new Map(symbolic.map((l) => [l.id, 0]));
  for (const cue of Object.keys(treatment.images || {}).map(Number)) {
    const id = cue < beforeCue ? places.get(cue)?.locationId : undefined;
    if (id && counts.has(id)) counts.set(id, counts.get(id)! + 1);
  }
  const cap = Math.max(1, Math.floor(totalLines * maxShare));
  const rows = symbolic.map((l) => {
    const n = counts.get(l.id)!;
    return `- ${l.id} (${l.name})${l.kind === 'emblem' ? ' [emblem space]' : ''}: ${n}${n >= cap ? ' (full: use another place)' : ''}`;
  });
  return `SYMBOLIC PLACES SO FAR (symbolic places and emblem spaces, with the images each has hosted; at most ${cap} each over the whole film of ${totalLines} lines, so prefer the less used, and stay in one for a passage of two to four lines rather than moving on every line):\n${rows.join('\n')}`;
}

/** A location's name without a kind written in front of it ("Emblem: Nocturnal Waters" -> "Nocturnal Waters"). */
export function cleanLocationName(name: string): string {
  return name.replace(/^\s*(?:emblem|symbolic|story)(?:\s+(?:space|place))?\s*[:\-\u2013\u2014]\s*/i, '').trim() || name.trim();
}

/**
 * A location description without passing states, which every shot of the place would repeat: a charm that "hangs
 * motionless" though the story keeps it swinging hangs, and a bob "swinging from" its rib hangs from it. What a
 * screen shows goes too: "a laptop displaying unread message counts" is a laptop.
 */
export function withoutPassingStates(description: string): string {
  return withoutDoubledWords(withoutScreenContent(description))
    .replace(/\b(?:swinging|swaying|dangling)\s+(from|on|beneath|under|below)\b/gi, 'hanging $1')
    .replace(/,?\s*\b(?:motionless|unmoving)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function normalizeCharacterWorld(world: string | undefined): CharacterWorld | undefined {
  const w = (world || '').trim().toLowerCase();
  if (/^(?:text|from the text|source)/.test(w)) return 'text';
  if (/^present/.test(w)) return 'present';
  return undefined;
}

/** How the treatment and the planners write a character's world: " [from the text]", " [present-day]" or ''. */
export function characterWorldNote(c: TreatmentCharacter): string {
  return c.world === 'text' ? ' [from the text]' : c.world === 'present' ? ' [present-day]' : '';
}

export function normalizeCharacterPronoun(pronoun: string | undefined): CharacterPronoun | undefined {
  const p = (pronoun || '').trim().toLowerCase();
  return p === 'he' || p === 'she' || p === 'they' ? p : undefined;
}

/**
 * Keeps each location's sameAs only when it names another listed location that is itself no second visit
 * (a chain points at its first place); a location named by none keeps no sameAs.
 */
export function withSameAs(locations: TreatmentLocation[]): TreatmentLocation[] {
  const byId = new Map(locations.map((l) => [l.id.toUpperCase(), l]));
  const root = (l: TreatmentLocation, seen = new Set<string>()): TreatmentLocation | undefined => {
    const target = l.sameAs ? byId.get(l.sameAs.trim().toUpperCase()) : undefined;
    if (!target || target === l || seen.has(target.id)) return undefined;
    seen.add(l.id);
    return root(target, seen) ?? target;
  };
  return locations.map((l) => {
    if (!l.sameAs) return l;
    const { sameAs: _drop, ...rest } = l;
    const target = root(l);
    return target && target.id !== l.id ? { ...rest, sameAs: target.id } : rest;
  });
}

export function normalizeLocationKind(kind: string | undefined): LocationKind | undefined {
  const k = (kind || '').trim().toLowerCase();
  if (k.startsWith('story')) return 'story';
  if (k.startsWith('symbol')) return 'symbolic';
  if (k.startsWith('emblem')) return 'emblem';
  return undefined;
}

/**
 * A place outside the story: a symbolic place or an emblem space. A story person shown there is the figure of a
 * metaphor and stays where the story left them; these places share the metaphors and their crowding limit.
 */
export function isMysticalKind(kind: LocationKind | undefined): boolean {
  return kind === 'symbolic' || kind === 'emblem';
}

/** A view key as a short, file-name safe word: "Passenger seat!" becomes "passenger-seat". */
export function normalizeViewKey(raw: unknown): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20)
    .replace(/-+$/g, '');
}

/** Views from a model's answer or a treatment: each with a key unique in its place, a name and a camera. */
export function normalizeViews(raw: unknown): LocationView[] {
  if (!Array.isArray(raw)) return [];
  const views: LocationView[] = [];
  for (const item of raw) {
    const v = (item || {}) as { key?: unknown; name?: unknown; camera?: unknown };
    const name = String(v.name ?? '').trim();
    const camera = String(v.camera ?? '').trim();
    let key = normalizeViewKey(v.key || name);
    if (!key || !camera) continue;
    for (let n = 2; views.some((x) => x.key === key); n++) key = `${normalizeViewKey(v.key || name).slice(0, 17)}-${n}`;
    views.push({ key, name: name || key, camera });
    if (views.length === 3) break;
  }
  return views;
}

/**
 * Whether a place still needs a layout: a story place, for its geography, or a symbolic place, so that its parts
 * that differ stay apart (XEh0001b: a hall whose three archways frame hills, sea and sky showed the sea through every
 * arch once a frame looked out at the sea). An emblem ground has nothing to place.
 */
export function needsLayout(location: TreatmentLocation): boolean {
  return (location.kind === 'story' || location.kind === 'symbolic') && !(location.layout || '').trim();
}

/** " Layout: ..." after a place's description, or '' when it has none. */
export function locationLayoutNote(location: TreatmentLocation): string {
  const layout = (location.layout || '').trim();
  return layout ? ` Layout: ${/[.!?]$/.test(layout) ? layout : `${layout}.`}` : '';
}

/** "[story place]", "[symbolic place]" or "[emblem space]" after a location's name, or '' when the treatment does not say. */
export function locationKindNote(location: TreatmentLocation): string {
  if (location.kind === 'emblem') return ' [emblem space]';
  return location.kind ? ` [${location.kind} place]` : '';
}

export function buildCastBlock(
  look: TreatmentLook,
  characters: TreatmentCharacter[],
  locations: TreatmentLocation[]
): string {
  const lookLines = [
    'LOOK',
    `Style: ${look.style}`,
    `Palette: ${look.palette}`,
    `Camera: ${look.camera}`,
    `Light: ${look.light}`,
    `Texture: ${look.texture}`,
  ].join('\n');

  const charLines = [
    'CHARACTERS',
    ...characters.map((c) => {
      const exampleTag =
        c.kind === 'example' && c.lines ? ` [example: lines ${c.lines} only]` : '';
      const namedTag =
        c.firstNamedCue !== undefined
          ? ` [first named in line ${c.firstNamedCue}: never shown before it]`
          : '';
      const pronoun = c.pronoun ? ` [${c.pronoun}]` : '';
      return `${c.id}: ${c.name} (${c.tag})${pronoun}${characterWorldNote(c)}${exampleTag}${namedTag}: ${c.appearance}`;
    }),
  ].join('\n');

  const kinds = locations.some((l) => l.kind)
    ? ' ([story place]: where the narration\'s own story happens, for its real events and objects only; [symbolic place]: a room or landscape for metaphors and abstract lines; [emblem space]: a plain ground where a principle is shown as one or two solid symbols arranged as on an emblem plate)'
    : '';
  const locLines = [
    `LOCATIONS${kinds}`,
    ...locations.map((l) => `${l.id}: ${l.name}${locationKindNote(l)}: ${withoutScreenContent(l.description)}${locationLayoutNote(l)}`),
  ].join('\n');

  return `${lookLines}\n\n${charLines}\n\n${locLines}`;
}

export interface RawSceneInput {
  first_cue: number | string;
  last_cue: number | string;
  location?: string;
  characters?: string[];
  idea?: string;
}

export function repairScenes(
  rawScenes: RawSceneInput[],
  chunkFirstCue: number,
  chunkLastCue: number,
  fallbackLocation = 'L1'
): TreatmentScene[] {
  if (chunkLastCue < chunkFirstCue) return [];

  // 1. Parse first_cue and last_cue as integers, drop failures, swap reversed, sort by first_cue
  interface ParsedScene {
    first_cue: number;
    last_cue: number;
    location: string;
    characters: string[];
    idea: string;
  }

  const parsed: ParsedScene[] = [];
  for (const s of rawScenes || []) {
    const a = typeof s.first_cue === 'number' ? Math.trunc(s.first_cue) : parseInt(String(s.first_cue), 10);
    const b = typeof s.last_cue === 'number' ? Math.trunc(s.last_cue) : parseInt(String(s.last_cue), 10);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const first = Math.min(a, b);
    const last = Math.max(a, b);
    parsed.push({
      first_cue: first,
      last_cue: last,
      location: (s.location || fallbackLocation).trim() || fallbackLocation,
      characters: Array.isArray(s.characters)
        ? s.characters.map((x) => String(x).trim()).filter(Boolean)
        : [],
      idea: (s.idea || '').trim() || 'Visual sequence following the narration.',
    });
  }

  parsed.sort((x, y) => x.first_cue - y.first_cue);

  // 2. Walk with cursor from chunkFirstCue to chunkLastCue
  const walked: ParsedScene[] = [];
  let cursor = chunkFirstCue;

  for (const scene of parsed) {
    if (cursor > chunkLastCue) break;
    if (scene.last_cue < cursor) continue;
    const first_cue = cursor;
    const last_cue = Math.min(Math.max(scene.last_cue, cursor), chunkLastCue);
    walked.push({
      ...scene,
      first_cue,
      last_cue,
    });
    cursor = last_cue + 1;
  }

  // 3. If nothing valid came back, use one scene covering the whole chunk; otherwise extend last scene
  if (walked.length === 0) {
    walked.push({
      first_cue: chunkFirstCue,
      last_cue: chunkLastCue,
      location: fallbackLocation,
      characters: [],
      idea: 'Visual sequence following this stretch of the narration.',
    });
  } else if (walked[walked.length - 1].last_cue < chunkLastCue) {
    walked[walked.length - 1].last_cue = chunkLastCue;
  }

  // 4. Split any scene over 10 cues into even pieces keeping the same idea
  const finalScenes: TreatmentScene[] = [];
  for (const sc of walked) {
    const len = sc.last_cue - sc.first_cue + 1;
    if (len <= 10) {
      finalScenes.push({
        number: finalScenes.length + 1,
        ...sc,
      });
    } else {
      const pieces = Math.ceil(len / 10);
      const baseSize = Math.floor(len / pieces);
      const remainder = len % pieces;
      let start = sc.first_cue;
      for (let p = 0; p < pieces; p++) {
        const size = baseSize + (p < remainder ? 1 : 0);
        const end = start + size - 1;
        finalScenes.push({
          number: finalScenes.length + 1,
          first_cue: start,
          last_cue: end,
          location: sc.location,
          characters: [...sc.characters],
          idea: sc.idea,
        });
        start = end + 1;
      }
    }
  }

  return finalScenes;
}

// Parts of a person and what they wear: "C1's thumb", "C3's boots", "C1's silhouette" show them.
const RE_BODY_PART =
  /^(?:own|thumbs?|hands?|palms?|fingers?|knuckles?|wrists?|arms?|elbows?|shoulders?|face|eyes?|gaze|brow|forehead|head|hair|jaw|lips?|mouth|neck|chest|breath|back|spine|legs?|knees?|feet|foot|toes?|body|torso|posture|profile|silhouette|figure|shadow|reflection|frame|steps?|stride|ankles?|heels?|calves|hips?|waist|cheeks?|chin|ears?|nose|boots?|shoes?|sandals?|coat|cloak|robes?|sleeves?|hem|sash|tunic|collar|hood|headdress|hat|scarf|gloves?|voice|grip|stance|pose)$/i;

/**
 * Whether the mention ending at end is an owner of a thing ("C1's parked car", "C1's phone"): a possessive
 * whose next few words (up to five) name no part of the person or what they wear.
 */
function isOwnedObject(text: string, end: number): boolean {
  const m = /^(?:'s|\u2019s|s')\s+((?:[A-Za-z-]+\s*){1,5})/.exec(text.slice(end));
  if (!m) return false;
  return !m[1].trim().split(/\s+/).some((w) => RE_BODY_PART.test(w));
}

/**
 * Where a text first mentions a character, or -1: by ID ("C3"), by tag ("the person with a briefcase"),
 * or by name. A name with an article ("The Commuter") counts as "the commuter" in any case, so "an unseen
 * teacher figure" does not summon The Teacher; a proper name ("Tat", "Lena") counts only with its capitals.
 */
function characterMentionIndex(text: string, character: TreatmentCharacter): number {
  const hits: number[] = [];
  const find = (pattern: RegExp) => {
    const m = pattern.exec(text);
    if (m) hits.push(m.index + (m[1]?.length ?? 0));
  };
  if (character.id) {
    // "C1's parked car" shows the car, not C1; "C1's thumb" shows C1.
    const idPattern = new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(character.id)}(?![A-Za-z0-9])`, 'g');
    for (const m of text.matchAll(idPattern)) {
      const at = m.index! + m[1].length;
      if (isOwnedObject(text, at + character.id.length)) continue;
      hits.push(at);
      break;
    }
  }
  const tag = (character.tag || '').trim().replace(/^(?:the|a|an)\s+/i, '');
  if (tag.split(/\s+/).length >= 2) find(new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(tag)}(?![A-Za-z0-9])`, 'i'));
  const name = (character.name || '').replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const article = name.match(/^(?:the|a|an)\s+(.+)$/i);
  if (article && article[1].length >= 3) {
    find(new RegExp(`(^|[^A-Za-z0-9])the\\s+${escapeRegExp(article[1])}(?![A-Za-z0-9])`, 'i'));
  } else if (name.length >= 2 && /^[A-Z]/.test(name)) {
    find(new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`));
  }
  return hits.length > 0 ? Math.min(...hits) : -1;
}

/** The IDs of the characters a text mentions, in the order it first mentions them. */
export function charactersNamedIn(text: string, characters: TreatmentCharacter[]): string[] {
  return characters
    .map((c) => ({ id: c.id, at: characterMentionIndex(text || '', c) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.id);
}

function formatLineRanges(ranges: Array<[number, number]>): string {
  return [...ranges]
    .sort((a, b) => a[0] - b[0])
    .map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`))
    .join(', ');
}

/**
 * Settles who each scene shows. A scene casts the characters its row lists and the ones its idea names
 * ("The commuter stands at a crosswalk"). When a scene casts an example character outside their lines,
 * the treatment's lines were wrong, not the scene: the lines grow to cover that scene, rather than the
 * character silently vanishing from a scene built around them. Each such change comes back as a note.
 */
export function reconcileSceneCast(
  scenes: TreatmentScene[],
  characters: TreatmentCharacter[]
): { scenes: TreatmentScene[]; characters: TreatmentCharacter[]; notes: string[] } {
  const canonical = new Map(characters.map((c) => [c.id.toUpperCase(), c.id]));
  const cast = scenes.map((sc) => {
    const listed = sc.characters.map((id) => canonical.get(id.toUpperCase())).filter((id): id is string => Boolean(id));
    return Array.from(new Set([...listed, ...charactersNamedIn(sc.idea, characters)]));
  });

  const notes: string[] = [];
  const updated = characters.map((c) => {
    if (c.kind !== 'example') return c;
    const ranges = parseLineRanges(c.lines);
    if (!ranges) return c; // unreadable lines already allow every scene
    const added: Array<[number, number]> = [];
    scenes.forEach((sc, i) => {
      if (!cast[i].includes(c.id)) return;
      if (ranges.some(([a, b]) => a <= sc.last_cue && b >= sc.first_cue)) return;
      ranges.push([sc.first_cue, sc.last_cue]);
      added.push([sc.first_cue, sc.last_cue]);
    });
    if (added.length === 0) return c;
    const lines = formatLineRanges(ranges);
    notes.push(
      `${c.name} (${c.id}) is cast in cues ${formatLineRanges(added)}, outside their lines ${c.lines}; their lines are now ${lines}.`
    );
    return { ...c, lines };
  });

  const withCast = scenes.map((sc, i) => ({ ...sc, characters: cast[i] }));
  return { scenes: filterSceneCharactersByAllowed(withCast, updated), characters: updated, notes };
}

export function filterSceneCharactersByAllowed(
  scenes: TreatmentScene[],
  characters: TreatmentCharacter[]
): TreatmentScene[] {
  return scenes.map((sc, idx) => {
    const allowedIds = new Set(
      getAllowedCharacters(characters, sc.first_cue, sc.last_cue).map((c) => c.id)
    );
    return {
      ...sc,
      number: idx + 1,
      characters: sc.characters.filter((id) => allowedIds.has(id)),
    };
  });
}

export function serializeTreatment(treatment: Treatment): string {
  const lines: string[] = [];
  lines.push(`TITLE: ${treatment.title}`);
  lines.push('');
  lines.push('LOOK');
  lines.push(`Style: ${treatment.look.style}`);
  lines.push(`Palette: ${treatment.look.palette}`);
  lines.push(`Camera: ${treatment.look.camera}`);
  lines.push(`Light: ${treatment.look.light}`);
  lines.push(`Texture: ${treatment.look.texture}`);
  lines.push('');
  lines.push(
    'CHARACTERS  (id | name | role: recurring, or example with its lines, then [from the text] or [present-day] | pronoun | short tag | full appearance)'
  );
  for (const c of treatment.characters) {
    const role = `${c.kind === 'example' ? `example ${c.lines || ''}`.trim() : 'recurring'}${characterWorldNote(c)}`;
    const pronoun = c.pronoun ? ` | ${c.pronoun}` : '';
    lines.push(`${c.id} | ${c.name} | ${role}${pronoun} | ${c.tag} | ${c.appearance}`);
  }
  lines.push('');
  lines.push('LOCATIONS  (id | name | kind: story, symbolic or emblem | "same as L1" for another visit to a place, if any | description)');
  for (const l of treatment.locations) {
    const same = l.sameAs ? ` | same as ${l.sameAs}` : '';
    lines.push(l.kind ? `${l.id} | ${l.name} | ${l.kind}${same} | ${l.description}` : `${l.id} | ${l.name}${same} | ${l.description}`);
  }
  const laidOut = treatment.locations.filter((l) => (l.layout || '').trim());
  if (laidOut.length > 0) {
    lines.push('');
    lines.push('LAYOUTS  (location id | where its fixed things are, seen by someone in it)');
    for (const l of laidOut) lines.push(`${l.id} | ${l.layout!.trim()}`);
  }
  const viewed = treatment.locations.filter((l) => (l.views || []).length > 0);
  if (viewed.length > 0) {
    lines.push('');
    lines.push('VIEWS  (location id | key | name | where the camera stands and what it sees)');
    for (const l of viewed) for (const v of l.views!) lines.push(`${l.id} | ${v.key} | ${v.name} | ${v.camera}`);
  }
  lines.push('');
  lines.push('SCENES  (number | cues | location | characters | idea)');
  for (const s of treatment.scenes) {
    const chars = s.characters.join(', ');
    lines.push(`${s.number} | cues ${s.first_cue}-${s.last_cue} | ${s.location} | ${chars} | ${s.idea}`);
  }
  lines.push('');
  lines.push('IMAGES  (line | what the screen shows while it is heard)');
  const imageCues = Object.keys(treatment.images)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  for (const cueNum of imageCues) {
    lines.push(`${cueNum} | ${treatment.images[cueNum]}`);
  }
  return lines.join('\n');
}

export function parseTreatmentText(
  text: string,
  storyFirstCue: number,
  storyLastCue: number,
  styleFixed: string,
  sound: boolean
): { treatment?: Treatment; error?: string; notes?: string[] } {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let title = 'Untitled Documentary';
  const look: TreatmentLook = {
    style: '',
    palette: '',
    camera: '',
    light: '',
    texture: '',
  };
  const characters: TreatmentCharacter[] = [];
  const locations: TreatmentLocation[] = [];
  const rawScenes: RawSceneInput[] = [];
  const images: Record<number, string> = {};

  const layouts = new Map<string, string>();
  const rawViews = new Map<string, Array<{ key: string; name: string; camera: string }>>();

  type Section = 'none' | 'look' | 'characters' | 'locations' | 'layouts' | 'views' | 'scenes' | 'images';
  let section: Section = 'none';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^TITLE\s*:/i.test(line)) {
      title = line.replace(/^TITLE\s*:/i, '').trim() || title;
      section = 'none';
      continue;
    }
    if (/^LOOK\b/i.test(line) && !line.includes(':')) {
      section = 'look';
      continue;
    }
    if (/^CHARACTERS\b/i.test(line)) {
      section = 'characters';
      continue;
    }
    if (/^LOCATIONS\b/i.test(line)) {
      section = 'locations';
      continue;
    }
    if (/^LAYOUTS\b/i.test(line)) {
      section = 'layouts';
      continue;
    }
    if (/^VIEWS\b/i.test(line)) {
      section = 'views';
      continue;
    }
    if (/^SCENES\b/i.test(line)) {
      section = 'scenes';
      continue;
    }
    if (/^IMAGES\b/i.test(line)) {
      section = 'images';
      continue;
    }

    if (section === 'look') {
      const m = line.match(/^(Style|Palette|Camera|Light|Texture)\s*:\s*(.*)$/i);
      if (m) {
        const key = m[1].toLowerCase() as keyof TreatmentLook;
        look[key] = m[2].trim();
      }
    } else if (section === 'characters') {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 4) {
        const id = parts[0];
        const name = parts[1];
        // "recurring [from the text]", "example 63, 76-79 [present-day]"; older treatments have no world.
        const worldMark = /\[\s*(from the text|present-day|text|present)\s*\]/i.exec(parts[2]);
        const world = worldMark ? normalizeCharacterWorld(worldMark[1]) : undefined;
        const rolePart = parts[2].replace(/\s*\[[^\]]*\]\s*/g, ' ').trim();
        const kind = normalizeCharacterKind(rolePart);
        const linesVal =
          kind === 'example'
            ? rolePart.replace(/^ex\w*\s*:?\s*/i, '').trim()
            : undefined;
        // "C1 | Lena | recurring | she | tag | appearance"; older treatments have no pronoun column.
        const pronoun = parts.length >= 5 ? normalizeCharacterPronoun(parts[3]) : undefined;
        const tag = parts[pronoun ? 4 : 3];
        const appearance = parts.slice(pronoun ? 5 : 4).join(' | ').trim();
        characters.push({
          id,
          name,
          kind,
          ...(linesVal ? { lines: linesVal } : {}),
          ...(pronoun ? { pronoun } : {}),
          ...(world ? { world } : {}),
          tag,
          appearance,
        });
      }
    } else if (section === 'locations') {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 2) {
        // "L1 | Car | story | description", "L4 | Drive | story | same as L1 | description"; older treatments
        // have no kind column.
        const kind = parts.length >= 4 && /^(story|symbolic|emblem)$/i.test(parts[2]) ? normalizeLocationKind(parts[2]) : undefined;
        let next = kind ? 3 : 2;
        const same = parts.length > next + 1 ? parts[next].match(/^same as\s+(\S+)$/i) : null;
        if (same) next += 1;
        locations.push({
          id: parts[0],
          name: parts[1],
          ...(kind ? { kind } : {}),
          ...(same ? { sameAs: same[1] } : {}),
          description: parts.slice(next).join(' | ').trim(),
        });
      }
    } else if (section === 'layouts') {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 2 && parts[1]) layouts.set(parts[0].toUpperCase(), parts.slice(1).join(' | ').trim());
    } else if (section === 'views') {
      // "L1 | passenger | from the passenger seat | camera at the passenger seat looking left..."
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 4) {
        const id = parts[0].toUpperCase();
        rawViews.set(id, [...(rawViews.get(id) || []), { key: parts[1], name: parts[2], camera: parts.slice(3).join(' | ').trim() }]);
      }
    } else if (section === 'scenes') {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 5) {
        const cueRangeMatch = parts[1].match(/(\d+)\s*[-–—]\s*(\d+)/);
        const singleCueMatch = parts[1].match(/(\d+)/);
        let first_cue: number | undefined;
        let last_cue: number | undefined;
        if (cueRangeMatch) {
          first_cue = parseInt(cueRangeMatch[1], 10);
          last_cue = parseInt(cueRangeMatch[2], 10);
        } else if (singleCueMatch) {
          first_cue = parseInt(singleCueMatch[1], 10);
          last_cue = first_cue;
        }
        if (first_cue !== undefined && last_cue !== undefined) {
          const location = parts[2];
          const chars = parts[3]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const idea = parts.slice(4).join(' | ').trim();
          rawScenes.push({
            first_cue,
            last_cue,
            location,
            characters: chars,
            idea,
          });
        }
      }
    } else if (section === 'images') {
      const pipeIdx = line.indexOf('|');
      if (pipeIdx !== -1) {
        const cueNum = parseInt(line.slice(0, pipeIdx).trim(), 10);
        const imgText = line.slice(pipeIdx + 1).trim();
        if (Number.isFinite(cueNum) && imgText) {
          images[cueNum] = imgText;
        }
      }
    }
  }

  if (rawScenes.length === 0) {
    return {
      error:
        'SCENES is empty. Include at least one scene row in the format "1 | cues 5-12 | L1 | C1 | idea".',
    };
  }

  for (const l of locations) {
    const layout = layouts.get(l.id.toUpperCase());
    const views = normalizeViews(rawViews.get(l.id.toUpperCase()));
    if (layout) l.layout = layout;
    if (views.length > 0) l.views = views;
  }

  const fallbackLoc = locations[0]?.id || 'L1';
  const repaired = repairScenes(rawScenes, storyFirstCue, storyLastCue, fallbackLoc);
  const cast = reconcileSceneCast(repaired, characters);

  return {
    ...(cast.notes.length > 0 ? { notes: cast.notes } : {}),
    treatment: {
      title,
      look: {
        ...look,
        style: styleFixed ? styleFixed : look.style,
      },
      characters: cast.characters,
      locations: withSameAs(locations),
      scenes: cast.scenes,
      images,
      styleFixed,
      sound,
    },
  };
}

export function getSuggestedShot(
  posInScene: number,
  sceneNumber: number,
  seconds: number,
  options?: { isOpeningHook?: boolean }
): string {
  if (options?.isOpeningHook) {
    return HOOK_COVERAGE[(posInScene + sceneNumber - 1) % HOOK_COVERAGE.length];
  }
  if (posInScene === 0) return SCENE_OPENERS[(Math.max(1, sceneNumber) - 1) % SCENE_OPENERS.length];
  if (seconds < 2) {
    return SHORT[(posInScene + sceneNumber) % 3];
  }
  return COVERAGE[1 + ((posInScene - 1 + sceneNumber) % 7)];
}

function lowerFirst(text: string): string {
  const t = (text || '').trim();
  // Acronyms ("NASA") keep their capitals.
  return /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t;
}

/** How prompts name a character: "the" and its tag, word for word ("the young seeker, early twenties, ..."). */
export function characterPhrase(character: TreatmentCharacter): string {
  const tag = lowerFirst(character.tag);
  return /^(the|a|an)\s/i.test(tag) ? tag : `the ${tag}`;
}

// A name that starts with an owner ("Lena's Parked Car", "Hermes' Study") takes no "the".
const POSSESSIVE_NAME = /^[A-Z][\w-]*(?:'s|s')\s/;

/** How prompts name a location: "the Quiet Bedroom", never "the The Quiet Bedroom"; "Lena's Car", never "the Lena's Car". */
export function locationPhrase(location: TreatmentLocation): string {
  const name = (location.name || '').trim();
  if (POSSESSIVE_NAME.test(name)) return name;
  return /^the\s/i.test(name) ? `the ${name.slice(4).trim()}` : `the ${name}`;
}

// Words that place something in a location: "in L5", "inside vaulted L8", "across starlit L9".
const PLACE_PREPOSITIONS =
  'in|inside|within|on|at|across|of|from|into|through|throughout|beneath|below|above|along|toward|towards|to|near|around|over|under|past|outside|by|beside|behind|beyond';
// The preposition, up to three adjectives (never another preposition), and the location ID.
const PLACE_BEFORE_ID = new RegExp(
  String.raw`\b(${PLACE_PREPOSITIONS})\s+((?:(?!(?:${PLACE_PREPOSITIONS})\s)[A-Za-z][\w-]*\s+){0,3}?)(L\d+)\b(?!'s)`,
  'gi'
);
const DETERMINER = /^(?:the|a|an|this|that|its|his|her|their|our|my|your)$/i;
// A place named after a surface or a thing one stands at takes "on" or "at", not "in": "in the Kitchen Table" reads
// as inside it, and "in the Moonlit Lake" puts the person in the water.
const AT_PLACE = /^(?:desk|table|counter|bench|edge|window|door|doorway|gate|threshold|altar|plinth|hearth|forge|furnace|loom|well|fountain|basin|pool|pond|lake|river|stream|sea|ocean|water|waters|waterfall|spring|shoreline)$/i;
const ON_PLACE = /^(?:shore|beach|sands?|plain|plains|ground|terrace|stairs?|staircase|steps|stairway|bridge|deck|roof|rooftop|bus|train|tram|ferry|boat|ship|platform|path|road|street|field|meadow|hill|hillside|cliff|ridge|summit|island|balcony|ledge|pier|dock|jetty|causeway)$/i;

/** "in" before a place becomes "on" or "at" when the place's name is a surface or a thing one stands at. */
function placePreposition(preposition: string, location: TreatmentLocation): string {
  if (preposition.toLowerCase() !== 'in') return preposition;
  // The head of "The Edge of the Cosmos" is "Edge", of "The Stone Stair in the Lake" "Stair".
  const head = (location.name || '').replace(/^the\s+/i, '').split(/\s+(?:of|in|on|at|by|beyond|under|above)\s+|,/i)[0].trim().split(/\s+/).pop() || '';
  const word = AT_PLACE.test(head) ? 'at' : ON_PLACE.test(head) ? 'on' : '';
  if (!word) return preposition;
  return preposition[0] === 'I' ? word[0].toUpperCase() + word.slice(1) : word;
}

/**
 * Writes a planned image in words: C1 becomes "the restless seeker, ...", L5 "the Egyptian Temple Colonnade".
 * An adjective before a place moves after "the": "in starlit L5" reads "in the starlit Egyptian Temple Colonnade".
 * With keepLocationIds, every other place is left out together with the words that place it ("in starlit L5"),
 * and "L8's floor" becomes "the floor": for text that has to stay in one setting.
 */
export function expandIdsInImage(
  imageText: string,
  characters: TreatmentCharacter[],
  locations: TreatmentLocation[],
  keepLocationIds?: ReadonlySet<string>
): string {
  const charById = new Map(characters.map((c) => [c.id.toUpperCase(), c]));
  const locById = new Map(locations.map((l) => [l.id.toUpperCase(), l]));
  const kept = keepLocationIds ? new Set([...keepLocationIds].map((id) => id.toUpperCase())) : undefined;
  const isDropped = (id: string) => kept !== undefined && !kept.has(id.toUpperCase());
  const bareName = (l: TreatmentLocation) => locationPhrase(l).replace(/^the\s+/, '');

  const expanded = (imageText || '')
    .replace(PLACE_BEFORE_ID, (match, preposition: string, words: string, id: string) => {
      const l = locById.get(id.toUpperCase());
      if (!l) return match;
      if (isDropped(id)) return '';
      const list = words.trim().split(/\s+/).filter(Boolean);
      // An owner's place ("in L1" -> "in Lena's Parked Car") takes no determiner of its own.
      if (POSSESSIVE_NAME.test((l.name || '').trim())) {
        if (list.length > 0 && DETERMINER.test(list[0])) list.shift();
        return [placePreposition(preposition, l), ...list, bareName(l)].join(' ');
      }
      // "in its quiet L8" keeps its own determiner; otherwise "the" goes before any adjectives.
      const lead = list.length > 0 && DETERMINER.test(list[0]) ? list.shift()! : 'the';
      return [placePreposition(preposition, l), lead, ...list, bareName(l)].join(' ');
    })
    .replace(/\bL\d+'s\b/gi, (match) => {
      const l = locById.get(match.slice(0, -2).toUpperCase());
      if (!l) return match;
      return isDropped(l.id) ? 'the' : `${locationPhrase(l)}'s`;
    })
    .replace(/\bL\d+\b/gi, (match) => {
      const l = locById.get(match.toUpperCase());
      if (!l) return match;
      return isDropped(l.id) ? '' : locationPhrase(l);
    })
    // "C1's parked car" with C1 not shown: "the parked car", so the shot writer does not bring them in.
    .replace(/\bC\d+(?='s\b|\u2019s\b)/gi, (match, offset: number, whole: string) => {
      const c = charById.get(match.toUpperCase());
      return c && isOwnedObject(whole, offset + match.length) ? '\u0000' : match;
    })
    .replace(/\u0000(?:'s|\u2019s)/g, 'the')
    .replace(/\bC\d+\b/gi, (match) => {
      const c = charById.get(match.toUpperCase());
      return c ? characterPhrase(c) : match;
    })
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // An ID that opened the line ("C4 walks...") now reads "the ...": capitalize the sentence start again.
  return expanded.charAt(0).toUpperCase() + expanded.slice(1);
}

// "Articulated hands pour water": the shot writer copies the word and the video model draws a robot hand.
const ROBOT_BODY_WORD =
  /\b(?:articulated|jointed|hinged)\s+(?=(?:silhouette\s+|paper\s+|cut-paper\s+)?(?:hands?|palms?|fingers?|arms?|limbs?|wrists?|elbows?|legs?|body|bodies)\b)/gi;

function withoutRobotWords(text: string): string {
  const t = text.replace(ROBOT_BODY_WORD, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Where a beat's place came from: the image's location ID, a place the image names in words, where the story
 * last placed its people, or the scene.
 */
export type PlaceSource = 'image' | 'words' | 'story' | 'scene';

/** One line's planned image inside a clip: where it is set and who it shows. */
export interface ClipBeat {
  cue: number;
  /** The image with IDs expanded into words. */
  text: string;
  /** The image as the treatment wrote it, with its IDs. */
  raw: string;
  /**
   * The place the image names (by ID or in words); else, for an image of people, where the story last
   * placed them; else the scene's location.
   */
  locationId?: string;
  placeSource?: PlaceSource;
  /** The beat's place is a story place: where the narration's own story happens. */
  inStoryPlace?: boolean;
  characterIds: string[];
}

function idsIn(text: string, pattern: RegExp, known: Set<string>): string[] {
  const found: string[] = [];
  for (const match of (text || '').match(pattern) || []) {
    const id = match.toUpperCase();
    if (known.has(id) && !found.includes(id)) found.push(id);
  }
  return found;
}

// Words that never tell one place from another: grammar, size, colour, light, and the materials of any style.
const PLACE_STOPWORDS = new Set(
  (
    'the a an and or but of with without from by in on at to into onto across beneath under over above below ' +
    'between through toward towards its it their his her each one two three four both all some any no not ' +
    'down up out off behind beyond around along near inside outside opening open exactly center centre middle ' +
    'right left lower upper top bottom frame foreground background edge side distant far vast massive gigantic ' +
    'colossal huge large big small tiny tall towering long short wide narrow flat deep shallow still sharp low ' +
    'high elevated lone single rows row tiered ancient old new empty full dim bright dark light lit backlit ' +
    'backlight backlighting backdrop backplane glow glowing glows radiant translucent emitting flickering ' +
    'illuminated wash gradient shadow shadows silhouette silhouetted silhouettes cutout cutouts cut paper card ' +
    'vellum figure figures invisible line ground dust mote motes haze mist fog smoke spark sparks sky star ' +
    'stars warm cold cool red blue gold golden amber saffron indigo vermilion slate grey gray black white ' +
    'yellow green purple violet orange pink brown silver brass copper bronze lapis lazuli midnight dawn dusk ' +
    'night day morning evening stormy damp wet dry soft hard heavy thin thick moving swinging running ' +
    'suspended floating hanging dangling standing seated kneeling hand hands face head eye eyes back front ' +
    'circular round square rectangular geometric angular curved symmetrical minimalist jointed sloped notched ' +
    'etched stone glass wood wooden metal iron wall walls floor ceiling room palm palms finger fingers arm ' +
    'arms shoulder shoulders chest body five six seven eight nine ten eleven twelve dozen hundred thousand ' +
    'first second third'
  ).split(' ')
);

function placeWordStem(word: string): string {
  const w = word.toLowerCase().replace(/'s$/, '');
  if (w.length > 4 && /(?:ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function placeWords(text: string): string[] {
  return (text || '')
    .split(/[^A-Za-z']+/)
    .map(placeWordStem)
    .filter((w) => w.length >= 3 && !PLACE_STOPWORDS.has(w));
}

// Words in a place's name that describe it rather than say what it is ("Quiet Rooftop Terrace", "Great
// Pendulum Hall"): as common in any image as in the name, so they count as weakly as a description word.
const NAME_ADJECTIVES = new Set(
  (
    'quiet calm silent still great grand ancient old new sacred secret hidden inner outer twin lone lonely ' +
    'coastal cosmic rainy misty starry sunlit moonlit starlit corporate egyptian alchemical colossal holy ' +
    'royal private public modern little upper lower main central eternal infinite endless'
  ).split(' ')
);
const NOUNS_IN_ING = new Set(
  'building landing clearing ceiling railing dwelling crossing painting opening clothing housing'.split(' ')
);

function isDescriptiveNameWord(word: string): boolean {
  if (NAME_ADJECTIVES.has(word)) return true;
  if (word.endsWith('ed')) return true;
  return word.endsWith('ing') && !NOUNS_IN_ING.has(word);
}

interface PlaceIndex {
  /** Each location's name without "the", lower case, for a whole-name match. */
  names: Array<{ id: string; name: string }>;
  /** Words that belong to exactly one location, with their weight: 2 from its name, 1 from its description. */
  words: Map<string, { id: string; weight: number }>;
}

function buildPlaceIndex(treatment: Pick<Treatment, 'locations' | 'characters' | 'look'>): PlaceIndex {
  // Words of the cast describe people, who travel; the look's style and light describe the medium, everywhere.
  const shared = new Set<string>();
  for (const c of treatment.characters || []) for (const w of placeWords(`${c.name} ${c.tag}`)) shared.add(w);
  const look = treatment.look;
  if (look) for (const w of placeWords(`${look.style} ${look.light}`)) shared.add(w);

  const owners = new Map<string, Map<string, number>>();
  for (const l of treatment.locations || []) {
    const add = (text: string, weight: number) => {
      for (const w of placeWords(text)) {
        if (shared.has(w)) continue;
        const byId = owners.get(w) ?? new Map<string, number>();
        const own = weight === 2 && isDescriptiveNameWord(w) ? 1 : weight;
        byId.set(l.id, Math.max(byId.get(l.id) ?? 0, own));
        owners.set(w, byId);
      }
    };
    add(l.name, 2);
    add(l.description, 1);
  }
  const words = new Map<string, { id: string; weight: number }>();
  for (const [w, byId] of owners) {
    if (byId.size === 1) {
      const [[id, weight]] = [...byId];
      words.set(w, { id, weight });
    }
  }
  const names = (treatment.locations || [])
    .map((l) => ({ id: l.id, name: (l.name || '').trim().replace(/^the\s+/i, '').toLowerCase() }))
    .filter((x) => x.name.split(/\s+/).length >= 2);
  return { names, words };
}

/**
 * namesOnly counts only the words of a place's name (its whole name, or the nouns that say what it is:
 * "staircase", "observatory"), never its description: an image that leaves the ID out on purpose may still
 * share a detail with some place ("a cut-paper disc with a crescent moon") without being set there.
 */
function placeInWords(text: string, index: PlaceIndex, minScore = 1, namesOnly = false): string | undefined {
  const lower = ` ${(text || '').toLowerCase().replace(/[^a-z0-9']+/g, ' ')} `;
  const whole = index.names.filter((n) => lower.includes(` ${n.name.replace(/[^a-z0-9']+/g, ' ')} `));
  if (whole.length === 1) return whole[0].id;

  const scores = new Map<string, number>();
  for (const w of new Set(placeWords(text))) {
    const hit = index.words.get(w);
    if (hit && namesOnly && hit.weight < 2) continue;
    if (hit) scores.set(hit.id, (scores.get(hit.id) ?? 0) + hit.weight);
  }
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return undefined;
  // A tie names no place: better the story's place than a guess.
  if (ranked.length > 1 && ranked[1][1] === ranked[0][1]) return undefined;
  return ranked[0][1] >= minScore ? ranked[0][0] : undefined;
}

/**
 * The location an image names: its first location ID ("in L5"), else a place written in words, by the
 * location's name ("in the boardroom") or by things only that location has ("the car steering wheel",
 * "beside the obelisk"). Words every place or person could have (light, colour, stone, paper) never count.
 * minScore 2 asks for the place's name or two of its things, not one.
 */
export function locationNamedIn(
  text: string,
  treatment: Pick<Treatment, 'locations' | 'characters' | 'look'>,
  minScore = 1
): string | undefined {
  const known = new Map((treatment.locations || []).map((l) => [l.id.toUpperCase(), l.id]));
  const ids = idsIn(text, /\bL\d+\b/gi, new Set(known.keys()));
  if (ids.length > 0) return known.get(ids[0]);
  return placeInWords(text, buildPlaceIndex(treatment), minScore);
}

export interface ImagePlace {
  locationId: string;
  source: PlaceSource;
}

/** What resolveImagePlaces reads: enough of a treatment to work on one still being written. */
export type PlacedImages = Pick<Treatment, 'images' | 'locations' | 'characters' | 'look' | 'scenes'>;

const imagePlacesCache = new WeakMap<PlacedImages, { key: unknown[]; places: Map<number, ImagePlace> }>();

/**
 * The place of every planned image that has one, in cue order. An image that names its place keeps it, and
 * the people it shows are there from then on. An image of people that names no place is set where the story
 * places them: an earlier image of this scene that named their place, else a later one of this scene, else
 * wherever they were last put, by an image or by the start of a scene whose cast lists them (the scene's
 * location). So Lena, last seen in the car, stays in the car through an image that says only "Lena grips
 * the wheel", whatever location the scene around it is planned in.
 */
export function resolveImagePlaces(treatment: PlacedImages): Map<number, ImagePlace> {
  const key = [treatment.images, treatment.locations, treatment.characters, treatment.look, treatment.scenes];
  const cached = imagePlacesCache.get(treatment);
  if (cached && cached.key.every((part, i) => part === key[i])) return cached.places;

  const index = buildPlaceIndex(treatment);
  const known = new Map((treatment.locations || []).map((l) => [l.id.toUpperCase(), l.id]));
  const kindOf = new Map((treatment.locations || []).map((l) => [l.id, l.kind]));
  const knownIds = new Set(known.keys());
  const scenes = [...(treatment.scenes || [])].sort((a, b) => a.first_cue - b.first_cue);
  const sceneOf = (cue: number) => scenes.find((s) => cue >= s.first_cue && cue <= s.last_cue);

  // What each image says by itself: who it shows and the place it names.
  const imageCues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((cue) => Number.isFinite(cue) && (treatment.images[cue] || '').trim())
    .sort((a, b) => a - b);
  const withIds = imageCues.filter((cue) => idsIn(treatment.images[cue], /\bL\d+\b/gi, knownIds).length > 0);
  // A treatment that writes its places as IDs leaves an image without one placeless on purpose, so a place's
  // words ("a dark table" -> the boardroom, "a crescent moon" -> the floating stairs) are only a guess; only a
  // place's name, or a noun of it, still counts ("rain on parched desert sand" -> the Desert Mirror Horizon).
  const writesIds = withIds.length >= imageCues.length / 3;
  const people = new Map<number, string[]>();
  const named = new Map<number, ImagePlace>();
  for (const cue of imageCues) {
    const raw = treatment.images[cue].trim();
    const shown = charactersNamedIn(raw, treatment.characters);
    people.set(cue, shown);
    const ids = idsIn(raw, /\bL\d+\b/gi, knownIds);
    if (ids.length > 0) {
      named.set(cue, { locationId: known.get(ids[0])!, source: 'image' });
    } else {
      // A place in words moves the people shown there, so for them it takes the place's name or two of its things.
      // Where places are written as IDs, an image of people without one is set where the story has them: only
      // a place's whole name moves them ("C1's thumb scrolls" is not in the Library of Scrolls).
      const place = writesIds
        ? placeInWords(raw, index, shown.length > 0 ? Infinity : 2, true)
        : placeInWords(raw, index, shown.length > 0 ? 2 : 1);
      if (place) named.set(cue, { locationId: place, source: 'words' });
    }
  }
  const laterInScene = (id: string, cue: number, scene?: TreatmentScene) => {
    if (!scene) return undefined;
    const next = imageCues.find(
      (c) => c > cue && c <= scene.last_cue && named.has(c) && people.get(c)!.includes(id)
    );
    return next === undefined ? undefined : named.get(next)!.locationId;
  };
  const fromImages = (source: PlaceSource) => source === 'image' || source === 'words';

  const whereabouts = new Map<string, ImagePlace & { since: number }>();
  // The places images named for each person, in order: to tell a cutaway (a memory) from a move.
  const trail = new Map<string, Array<{ cue: number; locationId: string }>>();
  const places = new Map<number, ImagePlace>();
  const sceneStarts = new Map(scenes.map((s) => [s.first_cue, s]));
  const cues = [...new Set([...imageCues, ...sceneStarts.keys()])].sort((a, b) => a - b);
  for (const cue of cues) {
    const start = sceneStarts.get(cue);
    if (start?.location) {
      const locationId = known.get(start.location.toUpperCase()) ?? start.location;
      for (const id of start.characters || []) {
        // A scene in a symbolic place does not pull a person out of the story place the images left them in:
        // the metaphor goes on around them, Lena stays in her car.
        const now = whereabouts.get(id);
        const heldByStory =
          isMysticalKind(kindOf.get(locationId)) && now && fromImages(now.source) && kindOf.get(now.locationId) === 'story';
        if (!heldByStory) whereabouts.set(id, { locationId, source: 'scene', since: cue });
      }
    }
    if (!people.has(cue)) continue;
    const shown = people.get(cue)!;
    const place = named.get(cue);
    if (place) {
      places.set(cue, place);
      for (const id of shown) {
        // A story person drawn into a symbolic place is the figure of a metaphor, outside the story's time:
        // Lena on the lake stair is still in her car as far as the story goes.
        const now = whereabouts.get(id);
        if (isMysticalKind(kindOf.get(place.locationId)) && now && kindOf.get(now.locationId) === 'story') continue;
        whereabouts.set(id, { ...place, since: cue });
        trail.set(id, [...(trail.get(id) ?? []), { cue, locationId: place.locationId }]);
      }
      continue;
    }
    if (shown.length === 0) continue;
    const scene = sceneOf(cue);
    const sceneStart = scene?.first_cue ?? cue;
    const inScene = shown
      .map((id) => whereabouts.get(id))
      .find((w) => w && fromImages(w.source) && w.since >= sceneStart);
    const ahead = shown.map((id) => laterInScene(id, cue, scene)).find(Boolean);
    const last = shown.map((id) => whereabouts.get(id)).find(Boolean);
    // In the car, a memory of the drive, then the car again: an image between the memory and the car is back
    // in the car, not still on the road.
    const cutaway =
      inScene &&
      ahead &&
      ahead !== inScene.locationId &&
      shown.some((id) => {
        const named = (trail.get(id) ?? []).filter((t) => t.cue >= sceneStart);
        const latest = named[named.length - 1];
        const before = [...named].reverse().find((t) => t.locationId !== latest?.locationId);
        return before?.locationId === ahead;
      });
    if (cutaway) places.set(cue, { locationId: ahead!, source: 'story' });
    else if (inScene) places.set(cue, { locationId: inScene.locationId, source: 'story' });
    else if (ahead) places.set(cue, { locationId: ahead, source: 'story' });
    else if (last) places.set(cue, { locationId: last.locationId, source: last.source === 'scene' ? 'scene' : 'story' });
  }

  imagePlacesCache.set(treatment, { key, places });
  return places;
}

/**
 * Lines whose image is set in another place than the line before it (C1 standing tall in the boardroom, then C1
 * hunched in her car; the torches on the mist plain, then the sage in the colonnade): the cut starts a new clip there
 * when it can, since one take can stage only one of the two and the other image would never reach the screen.
 */
export function placeBreaks(treatment: PlacedImages): number[] {
  const places = resolveImagePlaces(treatment);
  const cues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((cue) => Number.isFinite(cue))
    .sort((a, b) => a - b);
  const breaks: number[] = [];
  for (const cue of cues) {
    const before = places.get(cue - 1);
    const here = places.get(cue);
    if (!before || !here || before.locationId === here.locationId) continue;
    breaks.push(cue);
  }
  return breaks;
}

/**
 * Where the images so far last showed each character before a line: the place and the line. For a later
 * stretch of images, so it carries the story's people on from where the earlier stretch left them.
 */
/**
 * The cues whose images place a person for the story, in order: every image that shows them in a named place,
 * except one in a symbolic place once the story has had them in a story place (Lena on the lake stair is a
 * metaphor; the story still has her in her car).
 */
function storyCuesOf(treatment: PlacedImages, places: Map<number, ImagePlace>, characterId: string): number[] {
  const kindOf = new Map((treatment.locations || []).map((l) => [l.id, l.kind]));
  const cues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((c) => places.has(c) && charactersNamedIn(treatment.images[c], treatment.characters).includes(characterId))
    .sort((a, b) => a - b);
  const kept: number[] = [];
  for (const cue of cues) {
    const prev = kept.length > 0 ? places.get(kept[kept.length - 1])!.locationId : undefined;
    if (prev && isMysticalKind(kindOf.get(places.get(cue)!.locationId)) && kindOf.get(prev) === 'story') continue;
    kept.push(cue);
  }
  return kept;
}

export function storyWhereabouts(
  treatment: PlacedImages,
  beforeCue: number
): Array<{ id: string; locationId: string; cue: number }> {
  const places = resolveImagePlaces(treatment);
  const last = new Map<string, { locationId: string; cue: number }>();
  for (const c of treatment.characters) {
    const cues = storyCuesOf(treatment, places, c.id).filter((cue) => cue < beforeCue);
    if (cues.length > 0) {
      const cue = cues[cues.length - 1];
      last.set(c.id, { locationId: places.get(cue)!.locationId, cue });
    }
  }
  return treatment.characters.filter((c) => last.has(c.id)).map((c) => ({ id: c.id, ...last.get(c.id)! }));
}

/**
 * Where the story has a person at a line: the place of the last image that showed them, unless that image was
 * a cutaway between two stretches in one place (in the car, a memory of the boardroom, in the car again): then
 * the place they return to.
 */
export function storyPlaceOf(treatment: PlacedImages, characterId: string, cue: number): string | undefined {
  const places = resolveImagePlaces(treatment);
  const seen = storyCuesOf(treatment, places, characterId);
  const at = (c: number) => places.get(c)!.locationId;
  const before = seen.filter((c) => c < cue);
  const after = seen.find((c) => c >= cue);
  if (before.length === 0) return undefined;
  const last = at(before[before.length - 1]);
  if (after !== undefined && at(after) !== last) {
    const earlier = [...before].reverse().find((c) => at(c) !== last);
    if (earlier !== undefined && at(earlier) === at(after)) return at(after);
  }
  return last;
}

/** storyWhereabouts as a block for a prompt, or '' when the images so far placed nobody. */
export function buildWhereaboutsBlock(treatment: PlacedImages, beforeCue: number): string {
  const rows = storyWhereabouts(treatment, beforeCue);
  if (rows.length === 0) return '';
  const locById = new Map(treatment.locations.map((l) => [l.id, l]));
  const charById = new Map(treatment.characters.map((c) => [c.id, c]));
  const lines = rows.map(({ id, locationId, cue }) => {
    const l = locById.get(locationId);
    return `- ${id} (${charById.get(id)?.name ?? id}): in ${locationId}${l ? ` (${l.name})` : ''}, last shown in line ${cue}`;
  });
  return `WHERE THE STORY LEFT ITS PEOPLE (keep each one there until the narration moves them):\n${lines.join('\n')}`;
}

// A person an image shows without a character ID: a stranger with no reference picture, drawn differently each time.
const RE_UNCAST_PERSON =
  /\b(?:figures?|persons?|people|man|men|woman|women|someone|somebody|strangers?|travell?ers?|wanderers?|pilgrims?|seekers?|observers?|onlookers?|passers?-?by|crowds?|clients?|patients?|therapists?|colleagues?|gardeners?|workers?|skateboarders?|anatomists?|monks?|priests?|scholars?|students?|disciples?|apprentices?|acolytes?|novices?|teachers?|listeners?|audiences?|youths?|members?|executives?|directors?|investors?|officials?|guests?|visitors?|spectators?|attendees?|bystanders?|employees?|child|children|boy|girl|silhouettes?|alchemists?|magus|magi|philosophers?|astronomers?|astrologers?|physicians?|healers?|merchants?|scribes?|artisans?|craftsm[ae]n|craftswom[ae]n|blacksmiths?|weavers?|mentors?|adepts?|sorcerers?|wizards?|hermits?(?! crabs?)|potters?(?!'s wheels?)|(?<!(?:dried|fresh|burning|of) )sages?(?! (?:leaf|leaves|bundles?|smoke|sprigs?|green|brush)))\b/i;
const RE_LONE_HAND = /\b(?:a|an|one|two|someone's|their)\s+(?:\w+\s+)?hands?\b|^hands?\b/i;
// People talking: the voiceover is the only voice, and the video model draws moving lips. A singing bowl is a bowl.
const RE_SPEECH =
  /\b(?:speak(?:s|ing)?|whisper(?:s|ing|ed)?|shout(?:s|ing|ed)?|yell(?:s|ing|ed)?|sing(?:s|ing)?(?! bowls?\b)|sang|chant(?:s|ing|ed)?|recit(?:e|es|ing|ed)|talk(?:s|ing|ed)?|address(?:es|ing|ed)?|lectur(?:e|es|ing|ed)|preach\w*|explain(?:s|ing|ed)?|lips? (?:move|moving|form\w*))\b/i;
// A shore, a marsh or weather brought onto an emblem's plain ground, which its reference picture does not have.
const RE_LANDSCAPE =
  /\b(?:seas?|ocean|shore\w*|beach\w*|waves?|tides?|surf|marsh\w*|swamp\w*|reeds?|sand|dunes?|pebbles?|rain\w*|storm\w*|winds?|windy|gusts?|lightning|snow\w*)\b/gi;

// Readable writing the video model cannot draw: numerals, lettering, a screen's text or an app's interface.
const RE_WRITING =
  /\b(?:numerals?|digits|lettering|inscriptions?|inscribed (?:words|letters|text)|captions?|headlines?|subtitles?|spreadsheets?|(?:\w+ )?interfaces?|(?:on-?screen|screen|typed) (?:text|words)|text (?:on|across) (?:the |a )?(?:screen|page|display)|lines of text|open (?:book|volume|tome|manuscript|ledger|journal|notebook|codex|pages)|(?:book|volume|tome|manuscript|ledger|journal|notebook|codex)s? (?:(?:lies|rests|sits|lays|stands|falls|lying|resting|sitting|laid|standing) )?(?:wide )?open|pages? (?:flutter|turn|riffle|flip)\w*|(?:unrolls?|unfurls?|unrolling|unfurling) (?:a|an|the|his|her|their) (?:\w+ )?scroll)\b/i;
// The ages of a life a line names: before birth, childhood, old age, death.
const LIFE_AGE_WORDS: Array<[string, RegExp]> = [
  ['birth', /\b(?:unborn|before birth|(?:not yet )?begotten|in the womb|newborn)\b/i],
  ['childhood', /\b(?:as an? (?:small |little |young )?child|childhood|infancy|young(?:,|\s+and|\s+or)\s+(?:and\s+)?old)\b/i],
  ['old age', /\b(?:old age|an? old (?:person|man|woman)|grow(?:s|ing)? old|old,?\s+and\s+dead|elderly|young(?:,|\s+and|\s+or)\s+(?:and\s+)?old)\b/i],
  ['death', /\b(?:dead|death|dying)\b/i],
];
const RE_EVERY_AGE = /\b(?:every age|all (?:the )?ages|(?:whole|full) span of (?:a|his|her|your|their|one's) life|another age of (?:a|his|her|your|their|one's) (?:own )?life)\b/i;

/**
 * Whether a line asks the viewer to see the ages of a life: two or more of before birth, childhood, old age and
 * death ("unborn, old, and dead"), or every age at once ("every age of a life"). A character's reference picture
 * fixes their age, so such a line is shown through the things of each age.
 */
export function namesAgesOfLife(text: string): boolean {
  const plain = text || '';
  if (RE_EVERY_AGE.test(plain)) return true;
  return LIFE_AGE_WORDS.filter(([, re]) => re.test(plain)).length >= 2;
}

// Things that belong to one age of a life, to show it without drawing anyone younger or older.
const LIFE_AGE_THINGS: Array<[string, RegExp]> = [
  ['birth', /\b(?:cradles?|cribs?|bassinets?|swaddl\w*|newborn|infant'?s?|bab(?:y|y's|ies)|wombs?|seeds?|seedlings?|eggs?|buds?|rattles?)\b/i],
  ['childhood', /\b(?:child's|children's|toddler's|(?:small|tiny|little|first) (?:leather )?shoes|toys?|wooden horse|spinning top|kites?|school satchel|saplings?|marbles)\b/i],
  ['old age', /\b(?:walking sticks?|canes?|reading glasses|rocking chairs?|wrinkled|gnarled hands?)\b/i],
  ['death', /\b(?:graves?|gravestones?|headstones?|tombs?|urns?|empty chairs?|fallen lea(?:f|ves)|withered|dry leaves|dried flowers|shrouds?|wilted)\b/i],
];

/** The ages of a life an image shows through their things: a cradle is birth, a walking stick old age. */
export function lifeAgesShown(image: string): string[] {
  return LIFE_AGE_THINGS.filter(([, re]) => re.test(image || '')).map(([age]) => age);
}

// A character drawn at another age than their reference picture: "C1 as a small child", "an older C1".
const RE_AGED_CHARACTER =
  /\bC\d+ as an? (?:small |little |young )?(?:child|boy|girl|baby|infant|toddler|teenager|old (?:man|woman|person)|elderly (?:man|woman|person))\b|\b(?:younger|older|child|childhood|infant|baby|elderly|aged|future|past) (?:version|self|form) of C\d+\b|\bC\d+'s (?:younger|older|child|childhood|infant|baby|elderly|aged|future|past) (?:self|version|form)\b|\b(?:a|an|the) (?:younger|older|aged|elderly|infant|child) C\d+\b|\bC\d+ (?:grown|aged|turned) (?:old|grey|gray)\b/i;

// Present-day things a figure from an old text never has: devices, offices, trains, inboxes.
const RE_PRESENT_DAY =
  /\b(?:laptops?|computers?|keyboards?|monitors?|(?:smart|cell|mobile )?phones?|screens?|e-?mails?|inbox(?:es)?|notifications?|trains?|subway|metro|commuter|buses|cars?|office|cubicle|elevators?|stairwell|apartment|headphones|earbuds|calendars?|deadlines?|spreadsheets?|sweaters?|hoodies?|jeans|sneakers|t-shirts?)\b/i;
// A line that walks the viewer through the practice: an instruction at the start of a sentence or clause.
const RE_PRACTICE_LINE =
  /(?:^|[.!?;:]\s+|,\s+)(?:now\s+|then\s+|and\s+)?(?:take|name|give|rest|try|breathe|stand|notice|close|turn)\s/i;

// What an emblem's empty ground is made of: light, air and sky, and the words that move or colour them. An emblem image
// of only these and the ground's own words places nothing on the ground.
const EMPTY_GROUND_WORDS = new Set(
  (
    'a an the of and in on at to its it is are with from into onto over under through upon before across along around ' +
    'beneath above below behind toward towards against between far near up down out away where while as ' +
    'light lights ray rays beam beams band bands glow glows glowing shine shines shining gleam gleams glimmer glimmers ' +
    'shimmer shimmers sheen haze mist mists misty fog cloud clouds sky skies horizon expanse distance air dawn dusk ' +
    'sunrise sunset sun sunlight sunbeam sunbeams moon moonlight starlight star stars shadow shadows reflection ' +
    'reflections ripple ripples surface ground floor plain water morning evening night twilight daylight ' +
    'bright golden gold soft pale white silver silent empty bare vast wide endless quiet still calm warm cool faint ' +
    'deep thin thick dense low high long widening smooth flat level open whole entire pure clear dark first last new ' +
    'cuts cut parts part shines spreads spread spills falls fall sweeps sweep glides glide drifts drift rises rise ' +
    'settles settle washes wash fills fill breaks break pours pour flickers fades fade brightens dims grows grow widens ' +
    'opens open moves move crosses cross curls curl swirls swirl thins thin lifts lift clears clear stretches stretch ' +
    'reaches reach touches touch bathes bathe catches catch lies lie rolls roll gathers gather passes pass turns turn ' +
    'slowly smoothly endlessly gently softly quietly steadily silently'
  ).split(' ')
);

/**
 * Whether an emblem image shows the plain ground with nothing on it (dawn light spreading over the empty mist plain):
 * no character, and no word but light, air and the ground's own. An emblem places one or two solid things there.
 */
function emptyEmblemGround(image: string, location: TreatmentLocation | undefined, hasCast: boolean): boolean {
  if (location?.kind !== 'emblem' || hasCast) return false;
  const ground = new Set(`${location.name} ${location.description}`.toLowerCase().match(/[a-z]+/g) || []);
  const words = image
    .toLowerCase()
    .replace(/\bl\d+\b/g, ' ')
    .match(/[a-z]+/g) || [];
  return words.length > 0 && words.every((w) => ground.has(w) || EMPTY_GROUND_WORDS.has(w) || (w.length > 4 && w.endsWith('ly')));
}

// The sun or moon an emblem's ground may already hold in its sky, and how an image names one.
const SKY_BODIES: Array<[string, RegExp, RegExp]> = [
  ['moon', /\bmoon\b/i, /\bmoons?\b/gi],
  ['sun', /\b(?:sun|sunrise|sunset)\b/i, /\bsuns?\b/gi],
];
const NEW_THING = /^(?:a|an|another|second|two|both)$/i;
const KNOWN_THING = /^(?:the|its|this|that|their|his|her)$/i;

/**
 * The sun or moon an emblem image adds as a symbol though its ground already has one in the sky: "a golden sun-disc
 * and silver crescent moon face each other over black water", on a ground lit by a crescent moon, drew two moons
 * (XEh0001b). "Beneath the silver crescent moon" is the ground's own, and counts for nothing.
 */
export function doubledSkyBody(image: string, location: TreatmentLocation | undefined): string | undefined {
  if (location?.kind !== 'emblem') return undefined;
  for (const [body, inGround, inImage] of SKY_BODIES) {
    if (!inGround.test(location.description || '')) continue;
    for (const m of (image || '').matchAll(inImage)) {
      // The nearest determiner within a few words before it says whether it is a new one or the sky's own.
      const before = image.slice(0, m.index).match(/[A-Za-z][\w-]*/g) || [];
      for (const word of before.slice(-6).reverse()) {
        if (NEW_THING.test(word)) return body;
        if (KNOWN_THING.test(word)) break;
      }
    }
  }
  return undefined;
}

/** The words of an image that turn an emblem space's plain ground into a landscape or weather it does not have. */
function emblemLandscapeIn(image: string, location: TreatmentLocation | undefined): string[] {
  if (location?.kind !== 'emblem') return [];
  const ground = `${location.name} ${location.description}`.toLowerCase();
  const stem = (word: string) => word.toLowerCase().replace(/(?:es|s)$/, '');
  return [...new Set((image.match(RE_LANDSCAPE) || []).filter((w) => !ground.includes(stem(w))).map((w) => w.toLowerCase()))];
}

export interface ImageToRedo {
  cue: number;
  reasons: string[];
}

/**
 * The planned images to plan again: those showing a person who is not one of the characters (a figure, a
 * therapist, a hand with no owner), and, past about one in eight, those set in no place, which get no reference
 * picture and drift from the film's look. Visual worlds made of objects and nature keep their placeless images.
 */
export function imagesToRedo(
  images: Record<number, string>,
  locations: TreatmentLocation[],
  characters: TreatmentCharacter[],
  visualWorld?: string,
  /** Each line's narration, when known: a line that walks the viewer through the practice is shown in daily life. */
  narration?: Record<number, string>
): ImageToRedo[] {
  const locIds = new Set(locations.map((l) => l.id.toUpperCase()));
  const locationById = new Map(locations.map((l) => [l.id.toUpperCase(), l]));
  const charIds = new Set(characters.map((c) => c.id.toUpperCase()));
  const cues = Object.keys(images)
    .map(Number)
    .filter((cue) => Number.isFinite(cue) && (images[cue] || '').trim())
    .sort((a, b) => a - b);
  const idsIn = (text: string, re: RegExp, known: Set<string>) => (text.match(re) || []).filter((id) => known.has(id.toUpperCase()));
  const placeless = cues.filter((cue) => idsIn(images[cue], /\bL\d+\b/gi, locIds).length === 0);
  const characterById = new Map(characters.map((c) => [c.id.toUpperCase(), c]));
  const placeOf = (cue: number) => locationById.get((images[cue].match(/\bL\d+\b/i)?.[0] || '').toUpperCase());
  const castOf = (cue: number) =>
    [...new Set(idsIn(images[cue], /\bC\d+\b/gi, charIds).map((id) => id.toUpperCase()))].map((id) => characterById.get(id)!);
  // The story places where the story's own (recurring) people appear in some image.
  const storyPeoplesPlaces = new Set(
    cues
      .filter((cue) => placeOf(cue)?.kind === 'story' && castOf(cue).some((c) => c.kind !== 'example'))
      .map((cue) => placeOf(cue)!.id.toUpperCase())
  );
  // The story's own people: recurring characters the images show in a story place. A recurring figure the narration
  // never names and the images never bring into a story place is a stand-in nobody introduces (the seeker in the moss
  // knit); with a story person to cross into the metaphors instead, the stand-in's images are planned again.
  const inStoryPlace = (c: TreatmentCharacter) =>
    cues.some((cue) => placeOf(cue)?.kind === 'story' && castOf(cue).includes(c));
  const storyPeople = characters.filter((c) => c.kind !== 'example' && inStoryPlace(c));
  // Named: by their full name (firstNamedCue), or by a word of it anywhere in the narration ("Hermes" for Hermes
  // Trismegistus, "his student" for the Student). Judged only with the narration at hand.
  const allSaid = narration ? Object.values(narration).join(' ') : '';
  const namedInNarration = (c: TreatmentCharacter) =>
    c.firstNamedCue !== undefined ||
    (c.name || '')
      .split(/[^A-Za-z'-]+/)
      .filter((w) => w.length >= 4 && !/^(?:the|young|elder|older|great)$/i.test(w))
      .some((w) => new RegExp(`(?<![\\w-])${escapeRegExp(w)}s?(?![\\w-])`, 'i').test(allSaid));
  const standIns = new Set(
    narration && storyPeople.length > 0
      ? characters.filter((c) => c.kind !== 'example' && !namedInNarration(c) && !inStoryPlace(c)).map((c) => c.id)
      : []
  );
  const tooManyPlaceless = visualWorld !== 'nature-macro' && placeless.length > Math.ceil(cues.length / 8);
  const locationNames = locations.map((l) => l.name.trim()).filter((name) => name.length > 3);
  const reLocationName =
    locationNames.length > 0
      ? new RegExp(locationNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')
      : undefined;
  const out: ImageToRedo[] = [];
  for (const cue of cues) {
    // A character's own silhouette or hand ("C1's silhouette") is that character, not a stranger, and a place's own
    // name ("the Alchemist's Workshop") is a place.
    const own = images[cue].replace(/\bC\d+(?:'s)?\s+(?:\w+\s+)?(?:silhouettes?|figures?|hands?)\b/gi, 'C');
    const text = reLocationName ? own.replace(reLocationName, 'L') : own;
    const reasons: string[] = [];
    const hasCast = idsIn(text, /\bC\d+\b/gi, charIds).length > 0;
    if (RE_UNCAST_PERSON.test(text) || (!hasCast && RE_LONE_HAND.test(text))) {
      reasons.push('shows a person who is not one of the characters');
    }
    const speech = text.match(RE_SPEECH);
    if (speech) reasons.push(`has someone speaking ("${speech[0]}"), though people act in silence`);
    const count = exactCountIn(text);
    if (count) reasons.push(`names an exact count above three ("${count}")`);
    const writing = text.match(RE_WRITING);
    if (writing) reasons.push(`shows readable writing ("${writing[0]}"), which the video model cannot draw`);
    const screen = writing ? undefined : screenContentIn(text);
    if (screen) reasons.push(`shows what a screen displays ("${screen}"), which the video model draws as garbled text: show the screen only as light, and the feeling in the person`);
    const place = placeOf(cue);
    const cast = castOf(cue);
    for (const c of cast) {
      const ranges = c.kind === 'example' ? parseLineRanges(c.lines) : null;
      if (ranges && !ranges.some(([a, b]) => cue >= a && cue <= b)) {
        reasons.push(`shows ${c.id}, an example character, outside their lines (${c.lines})`);
      } else if (!isIntroducedBy(c, cue)) {
        reasons.push(`shows ${c.id} before the line that first names them (${c.firstNamedCue})`);
      }
    }
    for (const c of cast.filter((x) => standIns.has(x.id))) {
      reasons.push(
        `shows ${c.id}, a figure the narration never names, though the story has its own person (${storyPeople.map((p) => p.id).join(', ')}): show ${storyPeople[0].id} crossing into this place instead, or no person`
      );
    }
    // The two worlds stay apart: the text's figures never handle present-day things or sit in a present-day place,
    // and a present-day person never steps into the text's own scenes beside its figures.
    const textFigures = cast.filter((c) => c.world === 'text');
    const presentPeople = cast.filter((c) => c.world === 'present');
    if (textFigures.length > 0) {
      const modern = images[cue].match(RE_PRESENT_DAY) ?? (place?.kind === 'story' ? place.description.match(RE_PRESENT_DAY) : null);
      if (modern) {
        reasons.push(
          `shows ${textFigures.map((c) => c.id).join(' and ')}, from the text, with present-day things ("${modern[0]}"${place?.kind === 'story' && !images[cue].match(RE_PRESENT_DAY) ? ` in ${place.id}` : ''}): show ${presentPeople.length > 0 || characters.some((c) => c.world === 'present') ? 'the present-day character' : 'the figure in their own world'} instead`
        );
      }
      if (presentPeople.length > 0) {
        reasons.push(
          `puts ${presentPeople.map((c) => c.id).join(' and ')}, present-day, into a scene with ${textFigures.map((c) => c.id).join(' and ')}, from the text: show the text's figures on their own, or the present-day person living the lesson in their own life`
        );
      }
    }
    if (place?.kind === 'emblem') {
      for (const c of cast.filter((x) => x.kind === 'example')) {
        reasons.push(`puts ${c.id}, an example person from daily life, on the plain ground of ${place.id}, an emblem space: show them in their own everyday place`);
      }
    }
    const said = narration?.[cue];
    // A character's picture fixes their age: the ages of a life are shown through their things, never by redrawing them.
    const aged = images[cue].match(RE_AGED_CHARACTER);
    if (aged) {
      reasons.push(`draws a character at another age ("${aged[0]}"), though their reference picture fixes their age: show that age through its things (a cradle, a child's small shoes, a walking stick, an empty chair)`);
    }
    if (said && namesAgesOfLife(said) && !aged) {
      const shown = lifeAgesShown(images[cue]);
      if (shown.length < 2) {
        reasons.push(
          `is heard over a line that names the ages of a life, but shows ${shown.length === 0 ? 'none of them' : `only ${shown[0]}`}: show two or more ages together in one place through the things that belong to each (a cradle or swaddling cloth, a child's small shoes or a wooden toy, a walking stick or worn reading glasses, an empty chair or a fallen leaf), never a character made younger or older`
        );
      }
    }
    if (said && RE_PRACTICE_LINE.test(said.replace(/["“][^"”]*["”]/g, '')) && isMysticalKind(place?.kind)) {
      reasons.push(`walks the viewer through the practice, but is set in ${place!.id}, ${place!.kind === 'emblem' ? 'an emblem space' : 'a symbolic place'}: show it lived in present-day daily life`);
    }
    if (place && cast.length > 0 && cast.every((c) => c.kind === 'example') && storyPeoplesPlaces.has(place.id.toUpperCase())) {
      reasons.push(`puts ${cast.map((c) => c.id).join(' and ')}, from an example, alone in ${place.id}, a place of the story's own people`);
    }
    const barefoot = images[cue].match(/\bbare(?:foot(?:ed)?|\s+feet)\b/i);
    if (barefoot && !/\bbare(?:foot|\s+feet)\b/i.test(said || '')) {
      const worn = images[cue].match(RE_FOOTWEAR) ?? cast.map((c) => c.appearance.match(RE_FOOTWEAR)).find(Boolean);
      if (worn) {
        reasons.push(`has someone ${barefoot[0].toLowerCase()} though they wear ${worn[0].toLowerCase()} in their reference picture and in every other shot: keep their clothes as their description has them`);
      }
    }
    const hour = hourConflict(images[cue], place);
    if (hour) {
      reasons.push(`gives ${place!.id} ${hour.image} light ("${hour.word}"), though its description lights it at ${hour.place}: a place keeps its own hour in every image, so drop the hour or set the line in a place that has it`);
    }
    const landscape = emblemLandscapeIn(images[cue], place);
    if (landscape.length > 0) {
      reasons.push(`turns the plain emblem ground into a landscape or weather it does not have (${landscape.map((w) => `"${w}"`).join(', ')})`);
    }
    const doubled = doubledSkyBody(images[cue], place);
    if (doubled) {
      reasons.push(`adds another ${doubled} on ${place!.id}, whose sky already has one: let the symbols meet that ${doubled} (a ${doubled === 'moon' ? 'golden sun rising to face the low moon' : 'silver moon rising to face the low sun'}), never a second one`);
    }
    if (emptyEmblemGround(images[cue], place, cast.length > 0)) {
      reasons.push('shows the plain emblem ground with nothing on it, though an emblem places one or two solid things there');
    }
    if (tooManyPlaceless && placeless.includes(cue)) reasons.push('is set in no location');
    if (reasons.length > 0) out.push({ cue, reasons });
  }
  return out;
}

const RE_FOOTWEAR = /\b(?:sandals?|shoes?|boots?|slippers?|sneakers?|loafers?)\b/i;

// The hours a description or an image can name. Checked only where a place's description names exactly one.
const HOURS: Array<[string, RegExp]> = [
  ['morning', /\b(?:dawn|sunrise|first[- ]light|daybreak|(?:early[- ])?morning)\b/i],
  ['midday', /\b(?:noon|midday|(?:sun(?:light)?|light) (?:from )?(?:high above|(?:directly )?overhead)|from high above)\b/i],
  ['afternoon', /\b(?:(?:late[- ])?afternoon)\b/i],
  ['dusk', /\b(?:dusk|twilight|sunset|evening)\b/i],
  ['night', /\b(?:night|midnight|moonlight|moonlit|starlight|starlit)\b/i],
];

/**
 * The hour an image gives a place that its description lights at another hour (long afternoon shadows in a courtyard
 * lit from high above): the place's reference picture has one light, and frames told another fight it shot by shot.
 */
export function hourConflict(
  image: string,
  place: Pick<TreatmentLocation, 'description'> | undefined
): { image: string; place: string; word: string } | undefined {
  if (!place) return undefined;
  const own = HOURS.filter(([, re]) => re.test(place.description));
  if (own.length !== 1) return undefined;
  const named = HOURS.filter(([, re]) => re.test(image));
  if (named.length === 0 || named.some(([name]) => name === own[0][0])) return undefined;
  return { image: named[0][0], place: own[0][0], word: image.match(named[0][1])![0] };
}

/**
 * Each scene's cast as its images show it: a character the scene lists but none of its images shows is dropped,
 * and one its images show is listed. A scene whose images name nobody keeps its list (its unnamed figure is its cast).
 */
export function sceneCastFromImages<T extends PlacedImages>(treatment: T): T {
  const known = new Set(treatment.characters.map((c) => c.id.toUpperCase()));
  const scenes = (treatment.scenes || []).map((scene) => {
    const shown: string[] = [];
    for (let cue = scene.first_cue; cue <= scene.last_cue; cue++) {
      for (const id of (treatment.images[cue] || '').match(/\bC\d+\b/gi) || []) {
        const up = id.toUpperCase();
        if (known.has(up) && !shown.includes(up)) shown.push(up);
      }
    }
    if (shown.length === 0) return scene;
    const listed = scene.characters.filter((id) => shown.includes(id.toUpperCase()));
    const characters = [...listed, ...shown.filter((id) => !listed.some((l) => l.toUpperCase() === id))];
    return characters.join() === scene.characters.join() ? scene : { ...scene, characters };
  });
  return { ...treatment, scenes };
}

// An image's unnamed person: "a figure", "a lone silhouette", "a traveler".
const RE_UNNAMED_FIGURE =
  /\b(?:figures?|person|man|woman|someone|traveler|wanderer)\b|\b(?:lone|human|solitary|calm|single|standing|seated)\s+silhouettes?\b/i;

export function showsUnnamedFigure(imageText: string): boolean {
  return RE_UNNAMED_FIGURE.test(imageText || '');
}

/**
 * The people of a scene's cast an unnamed figure in its images may stand for: introduced by these lines,
 * allowed in them, and placed by the story in this setting (or nowhere yet). Lena, whom the images left in
 * her car, is not "a lone figure" walking the scale bridge.
 */
export function figureCast(
  treatment: Treatment,
  scene: TreatmentScene,
  firstCue: number,
  lastCue: number,
  settingId: string | undefined
): TreatmentCharacter[] {
  const castIds = new Set((scene.characters || []).map((id) => id.toUpperCase()));
  const where = new Map(storyWhereabouts(treatment, firstCue).map((w) => [w.id, w.locationId]));
  return getAllowedCharacters(treatment.characters, firstCue, lastCue).filter(
    (c) =>
      castIds.has(c.id.toUpperCase()) &&
      isIntroducedBy(c, lastCue) &&
      (!settingId || !where.has(c.id) || where.get(c.id)!.toUpperCase() === settingId.toUpperCase())
  );
}

export interface RepeatedImageRun {
  first: number;
  last: number;
  /** The lines that show these people in this place; the rest of first..last show something else. */
  cues: number[];
  characterIds: string[];
  locationId?: string;
  /** For a stretch of images without people: the thing they all show ("pendulum"). */
  subject?: string;
  /** How many of the stretch's first images stay as planned; the rest get new ones. 1 when missing. */
  keep?: number;
  /** The lines that get new images, when not simply those after `keep`: every second line of a story run. */
  vary?: number[];
  /** The story's own people in its own place, each line its own event: the new images are cutaways that keep it. */
  story?: boolean;
  /** A thing that keeps coming back from place to place: it stays only on the lines whose narration names it. */
  named?: boolean;
}

// Things that read as one motif on screen, whatever the image calls them: a plumb bob is the pendulum again.
const OBJECT_FAMILIES: Record<string, string> = {
  pendulum: 'pendulum',
  plumb: 'pendulum',
  metronome: 'pendulum',
  bob: 'pendulum',
};
// A weight swinging by itself: "a silver sphere sways through the indigo air" is the pendulum by another name.
const RE_SWINGING_WEIGHT = /\b(?:spheres?|orbs?|weights?|balls?)\b[^.]{0,40}\b(?:swings?|swinging|sways?|swaying)\b|\b(?:swinging|swaying) (?:\w+ )?(?:spheres?|orbs?|weights?|balls?)\b/i;

/**
 * Stretches of images without people that keep showing the same thing in the same place ("the pendulum sweeps"
 * at 42, 45 and 48): count or more images in that place sharing a word for the thing, each within gap lines of
 * the last. Words of the look (its colours, light, medium) and adverbs don't count; story places are left alone.
 * Also the same thing in any place or none, motifCount or more times within motifSpan lines (pendulum, plumb
 * bob and metronome count as one thing): those stretches keep their first two images.
 */
function repeatedObjectRuns(
  treatment: Treatment,
  places: Map<number, ImagePlace>,
  imageCues: number[],
  storyPlaces: Set<string>,
  count: number,
  gap: number,
  motifCount = 4,
  motifSpan = 10
): RepeatedImageRun[] {
  const look = treatment.look;
  const lookWords = new Set(
    look ? placeWords(`${look.style} ${look.palette} ${look.light} ${look.texture} ${look.camera}`) : []
  );
  // place -> word -> cues; and word (or its family) -> cues in any place, or none
  const byPlace = new Map<string, Map<string, number[]>>();
  const anywhere = new Map<string, number[]>();
  for (const cue of imageCues) {
    const raw = treatment.images[cue];
    if (charactersNamedIn(raw, treatment.characters).length > 0 || showsUnnamedFigure(raw)) continue;
    const scene = (treatment.scenes || []).find((s) => cue >= s.first_cue && cue <= s.last_cue);
    const own = places.get(cue);
    const locationId = own?.locationId ?? scene?.location;
    if (own && storyPlaces.has(own.locationId)) continue;
    const words = new Set(
      placeWords(raw).filter((w) => (w.length >= 4 || OBJECT_FAMILIES[w]) && !w.endsWith('ly') && !lookWords.has(w) && !/^l\d+$/.test(w))
    );
    const motifs = new Set([...words].map((w) => OBJECT_FAMILIES[w] ?? w));
    // A place built around the thing (the Hall of the Pendulum) shows it in every image there, whatever the image
    // calls it (the bob, the cable's shadow), and a sphere swinging on its own is the pendulum again.
    const home = locationId ? treatment.locations.find((l) => l.id === locationId) : undefined;
    for (const w of placeWords(`${home?.name ?? ''}`)) if (OBJECT_FAMILIES[w]) motifs.add(OBJECT_FAMILIES[w]);
    if (RE_SWINGING_WEIGHT.test(raw)) motifs.add('pendulum');
    for (const w of motifs) anywhere.set(w, [...(anywhere.get(w) ?? []), cue]);
    if (!locationId || storyPlaces.has(locationId)) continue;
    const byWord = byPlace.get(locationId) ?? new Map<string, number[]>();
    for (const w of words) byWord.set(w, [...(byWord.get(w) ?? []), cue]);
    byPlace.set(locationId, byWord);
  }
  const candidates: RepeatedImageRun[] = [];
  for (const [locationId, byWord] of byPlace) {
    for (const [word, cues] of byWord) {
      let cluster: number[] = [];
      const close = () => {
        if (cluster.length >= count) {
          candidates.push({ first: cluster[0], last: cluster[cluster.length - 1], cues: cluster, characterIds: [], locationId, subject: word });
        }
      };
      for (const cue of cues) {
        if (cluster.length > 0 && cue - cluster[cluster.length - 1] > gap) {
          close();
          cluster = [];
        }
        cluster.push(cue);
      }
      close();
    }
  }
  // The same thing in whatever place, or none (the pendulum in its hall, a plumb bob, the pendulum again):
  // spread motifCount or more times over any motifSpan lines, it is one image the viewer keeps seeing. Its first
  // two stay; the topic may need it, just not every few seconds.
  for (const [word, cues] of anywhere) {
    if (cues.length < motifCount) continue;
    let cluster: number[] = [];
    const close = () => {
      const dense = cluster.some((c, i) => i + motifCount - 1 < cluster.length && cluster[i + motifCount - 1] - c < motifSpan);
      if (dense) {
        candidates.push({ first: cluster[0], last: cluster[cluster.length - 1], cues: cluster, characterIds: [], subject: word, keep: 2 });
      }
    };
    for (const cue of cues) {
      if (cluster.length > 0 && cue - cluster[cluster.length - 1] > motifSpan / 2) {
        close();
        cluster = [];
      }
      cluster.push(cue);
    }
    close();
  }
  // The longest stretches first; a line belongs to one stretch only.
  candidates.sort((a, b) => b.cues.length - a.cues.length || a.first - b.first);
  const taken = new Set<number>();
  return candidates.filter((r) => {
    if (r.cues.some((c) => taken.has(c))) return false;
    r.cues.forEach((c) => taken.add(c));
    return true;
  });
}

/**
 * Stretches where the same people keep appearing in the same place: count or more images of them, each
 * within gap lines of the last ("C5 on the plinth" at 53, 55 and 56, with the pendulum alone between). Their
 * clips come out near-identical however the images are worded. Once scenes exist, an unnamed figure counts
 * as the scene's cast member the story has in that place, as the shot writer will show it. Story places
 * are left alone: there each line is the story's next event. Images without people count too, when they keep
 * showing the same thing in the same place (repeatedObjectRuns, within objectGap lines).
 */
export function repeatedImageRuns(treatment: Treatment, count = 3, gap = 2, objectGap = 3, storyCount = 5): RepeatedImageRun[] {
  const places = resolveImagePlaces(treatment);
  const storyPlaces = new Set(treatment.locations.filter((l) => l.kind === 'story').map((l) => l.id));
  const recurring = new Set(treatment.characters.filter((c) => c.kind !== 'example').map((c) => c.id));
  const imageCues = Object.keys(treatment.images || {})
    .map(Number)
    .filter((cue) => Number.isFinite(cue) && (treatment.images[cue] || '').trim())
    .sort((a, b) => a - b);
  const byKey = new Map<string, { cues: number[]; characterIds: string[]; locationId?: string; story: boolean }>();
  for (const cue of imageCues) {
    const raw = treatment.images[cue];
    const scene = (treatment.scenes || []).find((s) => cue >= s.first_cue && cue <= s.last_cue);
    const locationId = places.get(cue)?.locationId ?? scene?.location;
    let people = charactersNamedIn(raw, treatment.characters);
    if (people.length === 0 && scene && showsUnnamedFigure(raw)) {
      people = figureCast(treatment, scene, cue, cue, locationId).map((c) => c.id);
    }
    if (people.length === 0) continue;
    // In a story place the same people line after line is the story going on, each line its own event: only a long
    // stretch of it counts, and it gets cutaways rather than new pictures. An example character alone there is only
    // showing a passage (the steps of a practice), so their run counts like any other.
    const story = Boolean(locationId && storyPlaces.has(locationId) && people.some((id) => recurring.has(id)));
    const key = `${[...people].sort().join('+')}@${locationId ?? '?'}`;
    const entry = byKey.get(key) ?? { cues: [], characterIds: people, locationId, story };
    entry.cues.push(cue);
    byKey.set(key, entry);
  }
  const runs: RepeatedImageRun[] = [];
  for (const { cues, characterIds, locationId, story } of byKey.values()) {
    let cluster: number[] = [];
    const close = () => {
      if (story && cluster.length >= storyCount) {
        const vary = cluster.filter((_, i) => i % 2 === 1);
        runs.push({ first: cluster[0], last: cluster[cluster.length - 1], cues: cluster, characterIds, locationId, vary, story });
      } else if (!story && cluster.length >= count) {
        runs.push({ first: cluster[0], last: cluster[cluster.length - 1], cues: cluster, characterIds, locationId });
      } else {
        // Too short a stretch to count, but two of its images may be one picture worded twice ("C1 places a gentle hand
        // on the shoulder of young C3", then "on C3's shoulder beside the stone well"): the later one gets a new image.
        const vary = cluster.filter((cue, i) => cluster.slice(0, i).some((earlier) => nearDuplicateImages(treatment.images[earlier], treatment.images[cue])));
        if (vary.length > 0) {
          const pair = cluster.filter((cue) => cue <= vary[vary.length - 1]);
          runs.push({ first: pair[0], last: pair[pair.length - 1], cues: pair, characterIds, locationId, vary, ...(story ? { story } : {}) });
        }
      }
    };
    for (const cue of cues) {
      if (cluster.length > 0 && cue - cluster[cluster.length - 1] > gap) {
        close();
        cluster = [];
      }
      cluster.push(cue);
    }
    close();
  }
  runs.push(...repeatedObjectRuns(treatment, places, imageCues, storyPlaces, count, objectGap));
  return runs.sort((a, b) => a.first - b.first);
}

// Words that say nothing of what an image shows: articles, prepositions, pronouns.
const IMAGE_FILLER = new Set(
  'the a an of on in at to and his her their its with from into over under beside before behind across through as while one him he she they them by for up down out'.split(' ')
);

/** The words an image shows, without its IDs and filler: "C1 places a gentle hand on C3's shoulder" -> places, gentle, hand, shoulder. */
function imageWords(image: string): Set<string> {
  const plain = (image || '').toLowerCase().replace(/\b[cl]\d+(?:'s)?\b/g, ' ');
  return new Set(
    (plain.match(/[a-z]+/g) ?? [])
      .filter((w) => w.length >= 3 && !IMAGE_FILLER.has(w))
      .map((w) => (w.length > 4 ? w.replace(/s$/, '') : w))
  );
}

/**
 * Whether two images of the same people in the same place are one picture worded twice: most of the shorter one's
 * words are in the other. In the XEh0001 film the gentle hand on Tat's shoulder scored 0.8; every other pair of one
 * person's images in one place, 0.14 at most.
 */
export function nearDuplicateImages(a: string, b: string, threshold = 0.6): boolean {
  const wa = imageWords(a);
  const wb = imageWords(b);
  const smaller = Math.min(wa.size, wb.size);
  if (smaller < 3) return false;
  return [...wa].filter((w) => wb.has(w)).length / smaller >= threshold;
}

/** Whether a line's narration names a run's thing, or another word for it ("the pendulum-swing", "a plumb line"). */
function narrationNamesSubject(subject: string, text: string): boolean {
  const words = new Set([subject, ...Object.entries(OBJECT_FAMILIES).filter(([, f]) => f === subject).map(([w]) => w)]);
  if (subject === 'pendulum') ['swing', 'swinging', 'swung'].forEach((w) => words.add(w));
  const stems = new Set(placeWords(text));
  return [...words].some((w) => stems.has(placeWordStem(w)));
}

/**
 * A thing that keeps coming back from place to place (the pendulum at 42, 45, 48 and 52) belongs on the lines whose
 * narration names it: those keep it, with the stretch's first image, and only the others get new images. Without
 * the narration, a motif stretch keeps its first two images. A stretch with nothing left to change is dropped.
 */
export function withNamedMotifLines(runs: RepeatedImageRun[], narration: Record<number, string>): RepeatedImageRun[] {
  return runs.flatMap((r) => {
    if (r.locationId || r.keep !== 2 || !r.subject) return [r];
    const subject = r.subject;
    const vary = r.cues.filter((c, i) => i > 0 && !narrationNamesSubject(subject, narration[c] ?? ''));
    return vary.length > 0 ? [{ ...r, vary, named: true }] : [];
  });
}

/** The planned images of a clip's lines, in order, with repeated images given once. */
export function clipBeats(
  clip: Pick<ClipRecord, 'firstCue' | 'lastCue'>,
  treatment: Treatment,
  scene?: TreatmentScene
): ClipBeat[] {
  const places = resolveImagePlaces(treatment);
  const storyPlaces = new Set(treatment.locations.filter((l) => l.kind === 'story').map((l) => l.id));
  const beats: ClipBeat[] = [];
  let previous = '';
  for (let cue = clip.firstCue; cue <= clip.lastCue; cue++) {
    const raw = (treatment.images?.[cue] || '').trim();
    if (!raw || raw === previous) continue;
    previous = raw;
    const place = places.get(cue);
    const locationId = place?.locationId ?? scene?.location;
    beats.push({
      cue,
      text: withoutRobotWords(expandIdsInImage(raw, treatment.characters, treatment.locations)),
      raw,
      locationId,
      ...(locationId ? { placeSource: place?.source ?? 'scene' } : {}),
      ...(locationId && storyPlaces.has(locationId) ? { inStoryPlace: true } : {}),
      // Images may name people by ID ("C1 waits") or in words ("Lena waits", "Tat silhouette").
      characterIds: charactersNamedIn(raw, treatment.characters),
    });
  }
  return beats;
}

// For an image of people a place in words already takes strong evidence, so it ranks with an ID.
const PLACE_RANK: Record<PlaceSource, number> = { image: 0, words: 0, story: 1, scene: 2 };

/**
 * The one place a clip is staged in. A clip is a single take, so when its lines' images are set in
 * different places it takes the place of an image that shows a person (people are hard to move elsewhere,
 * objects and light are easy): first one whose image names the place (by ID or in words), then one the
 * story placed them in, then one the scene placed them in; between equals, the one where the story goes on
 * after the clip in that place (continuesIn), else the first. Without people, an image set by ID in a story
 * place comes first (the story's events are literal and happen only there, while a metaphor can be carried
 * by that place's own objects), then any image's ID, then a place named in words, else the first image's
 * place, else the scene's location.
 */
export function clipSettingId(
  beats: ClipBeat[],
  scene?: TreatmentScene,
  continuesIn?: (beat: ClipBeat) => string | undefined
): string | undefined {
  const rank = (b: ClipBeat) => PLACE_RANK[b.placeSource ?? 'image'];
  const peopleBeats = beats.filter((b) => b.characterIds.length > 0 && b.locationId);
  const best = Math.min(...peopleBeats.map(rank));
  const tied = peopleBeats.filter((b) => rank(b) === best);
  // Two images of people with equal claim (a memory of the boardroom, then Lena hunched in her car): the clip
  // is staged in the image whose people the story goes on showing in that place, else in the first.
  const goesOn = tied.filter((b) => continuesIn && continuesIn(b) === b.locationId);
  const withPeople = goesOn[goesOn.length - 1] ?? tied[0];
  const byId = (b: ClipBeat) => Boolean(b.locationId) && (b.placeSource ?? 'image') === 'image';
  return (
    withPeople?.locationId ??
    beats.find((b) => byId(b) && b.inStoryPlace)?.locationId ??
    beats.find(byId)?.locationId ??
    beats.find((b) => b.locationId && b.placeSource === 'words')?.locationId ??
    beats.find((b) => b.locationId)?.locationId ??
    scene?.location
  );
}

/**
 * Where the story places some people next, after a line: the place of the first later image that shows one
 * of them and has a place of its own or from the story (not just its scene's). Breaks a tie between two images of people in a clip.
 */
export function storyContinuesIn(
  treatment: Treatment,
  afterCue: number,
  characterIds: string[]
): string | undefined {
  const people = new Set(characterIds);
  if (people.size === 0) return undefined;
  const places = resolveImagePlaces(treatment);
  const later = Object.keys(treatment.images || {})
    .map(Number)
    // A scene's default place is not the story placing anyone.
    .filter((cue) => cue > afterCue && places.has(cue) && places.get(cue)!.source !== 'scene')
    .sort((a, b) => a - b);
  for (const cue of later) {
    if (charactersNamedIn(treatment.images[cue], treatment.characters).some((id) => people.has(id))) {
      return places.get(cue)!.locationId;
    }
  }
  return undefined;
}

/** clipSettingId for a clip, with the place its story goes on in to break a tie between its people. */
export function clipSettingFor(
  clip: Pick<ClipRecord, 'firstCue' | 'lastCue'>,
  treatment: Treatment,
  scene?: TreatmentScene,
  beats: ClipBeat[] = clipBeats(clip, treatment, scene)
): string | undefined {
  return clipSettingId(beats, scene, (beat) => storyContinuesIn(treatment, clip.lastCue, beat.characterIds));
}

/**
 * Who a clip shows: the people of its images, except those whose every image is set in another place than the
 * clip's setting (the 1908 authors setting down their book do not walk into Hermes' colonnade). Those are
 * listed apart: their image is carried by an object, or left out.
 */
export function clipCast(beats: ClipBeat[], settingId: string | undefined): { shown: string[]; elsewhere: string[] } {
  const all = Array.from(new Set(beats.flatMap((b) => b.characterIds)));
  if (!settingId) return { shown: all, elsewhere: [] };
  const here = (b: ClipBeat) => !b.locationId || b.locationId.toUpperCase() === settingId.toUpperCase();
  const shown = all.filter((id) => beats.some((b) => b.characterIds.includes(id) && here(b)));
  return { shown, elsewhere: all.filter((id) => !shown.includes(id)) };
}

/**
 * A clip whose images name no place and show nobody, in a scene set in a symbolic place: the scene's place is
 * only a default there (a sailing boat is not in the observatory, a river does not run through the pendulum
 * hall). The shot uses that place only when what the images show belongs in it, else a plain backdrop, and
 * the clip gets no location picture.
 */
/**
 * The fixed views a clip's first frame can be seen from: its setting's, when that is a place with views and the
 * clip is staged in it (not an open backdrop). Empty otherwise.
 */
export function clipSettingViews(clip: Pick<ClipRecord, 'firstCue' | 'lastCue' | 'sceneNumber'>, treatment: Treatment): LocationView[] {
  const scene =
    treatment.scenes.find((s) => s.number === clip.sceneNumber) ??
    treatment.scenes.find((s) => s.first_cue <= clip.firstCue && clip.firstCue <= s.last_cue);
  const beats = clipBeats(clip, treatment, scene);
  const id = clipSettingFor(clip, treatment, scene, beats);
  const setting = treatment.locations.find((l) => l.id === id);
  if (!setting || isOpenSetting(beats, setting)) return [];
  return setting.views || [];
}

// Weather, light and wet on a fixed thing ("the rain-streaked windshield"): a state that changes from shot to shot.
const RE_STATE_WORDS =
  /\b(?:(?:rain|sun|mist|fog|frost|snow|dew|condensation|steam|moon|lamp|fire|candle)-(?:streaked|washed|beaded|soaked|lit|drenched|fogged|spattered|slicked|kissed|dappled|flooded|splashed|misted|puddled|glazed)|sunlit|moonlit|lamplit|candlelit|firelit|rain-?wet|wet|foggy|fogged|misted|steamed-up|sun-?bleached)\s+(?=[a-z])/gi;

/**
 * A layout or view camera line with its weather and light words taken off its fixed things ("the rain-streaked
 * windshield" becomes "the windshield"): the layout goes into every frame of the place, at every hour and in every
 * weather, and another visit to the place takes the same layout.
 */
export function fixedThingsOnly(text: string): string {
  return text.replace(RE_STATE_WORDS, '').replace(/\s{2,}/g, ' ').trim();
}

export function isOpenSetting(beats: ClipBeat[], setting?: TreatmentLocation): boolean {
  return (
    setting?.kind === 'symbolic' &&
    beats.length > 0 &&
    beats.every((b) => b.characterIds.length === 0 && (!b.locationId || b.placeSource === 'scene'))
  );
}

/**
 * Openings of prompts already written for clips staged in any of the given settings: what the
 * video has already shown there, so a new scene in the same place picks a different composition.
 */
export function shotsAlreadyShown(
  treatment: Treatment,
  clips: ClipRecord[],
  settingIds: ReadonlySet<string>,
  excludeClipIndices: ReadonlySet<number>,
  limit = 6
): string[] {
  if (settingIds.size === 0) return [];
  const wanted = new Set([...settingIds].map((id) => id.toUpperCase()));
  const lines: string[] = [];
  for (const clip of clips) {
    if (clip.source === 'brand' || excludeClipIndices.has(clip.index) || !clip.prompt.trim()) continue;
    const scene = treatment.scenes.find((s) => clip.firstCue >= s.first_cue && clip.firstCue <= s.last_cue);
    const setting = clipSettingFor(clip, treatment, scene);
    if (!setting || !wanted.has(setting.toUpperCase())) continue;
    const words = clip.prompt.trim().split(/\s+/);
    lines.push(`clip ${clip.index}: ${words.slice(0, 40).join(' ')}${words.length > 40 ? '…' : ''}`);
  }
  return lines.slice(-limit);
}

/** The settings a scene's clips are staged in. */
export function sceneSettingIds(treatment: Treatment, scene: TreatmentScene, sceneClips: ClipRecord[]): Set<string> {
  const ids = new Set<string>();
  if (scene.location) ids.add(scene.location);
  for (const clip of sceneClips) {
    const id = clipSettingFor(clip, treatment, scene);
    if (id) ids.add(id);
  }
  return ids;
}

// The state of a thing in a story place ("cold coffee", "a motionless coffee cup", "her phone face down").
const RE_STATE_BEFORE =
  /\b(cold|cooled|lukewarm|motionless|untouched|unopened|unlit|extinguished|empty|half-empty|spilled|shattered|cracked|broken|wilted|stopped|dead)\s+((?:[a-z-]+\s+){0,2}[a-z-]+)(?=[\s,.;:]|$)/gi;
const RE_STATE_AFTER = /\b([a-z-]+)\s+(face[- ]down|face[- ]up|switched off|gone cold|left untouched)\b/gi;
// A thing the story keeps moving ("a small brass charm swings", "the charm on the mirror cord traces arcs").
const RE_KEEPS_MOVING =
  /\b([a-z-]+)(?:\s+(?:on|from|in)\s+(?:[\w'\u2019-]+\s+){0,4}?[a-z-]+)?\s+(?:swings|sways|is still swinging|keeps swinging|still swaying|traces)\b/gi;
const WEATHER_WORDS = new Set('rain rainy wind breeze air drizzle snow sleet weather overcast teal'.split(' '));
const FACT_STOP = new Set(
  ('and or while as with in on at of the a an to from beside under above over into onto through its her his their glass ' +
    'sits rests waits stands lies remains stays hangs glows gleams').split(' ')
);

/**
 * What the story has said about the things of a story place up to a line: "cold coffee", "motionless coffee
 * cup", "phone face down". The shot writer keeps them true; a cold cup does not steam.
 */
export function storyFacts(treatment: Treatment, locationId: string, uptoCue: number, limit = 6): string[] {
  const places = resolveImagePlaces(treatment);
  const id = locationId.toUpperCase();
  const texts: Array<{ cue: number; text: string }> = [];
  for (const s of treatment.scenes || []) {
    // A scene's idea tells all it will show, so only scenes already over count; images count line by line.
    if (s.last_cue < uptoCue && (s.location || '').toUpperCase() === id) texts.push({ cue: s.first_cue, text: s.idea || '' });
  }
  // Images set there, and images with no place of their own in a scene set there (the charm swinging under the
  // mirror, in the car's own scene).
  const sceneAt = (cue: number) => (treatment.scenes || []).find((s) => cue >= s.first_cue && cue <= s.last_cue);
  for (const [key, raw] of Object.entries(treatment.images || {})) {
    const cue = Number(key);
    if (cue > uptoCue) continue;
    const own = places.get(cue);
    const here = own ? own.locationId.toUpperCase() === id : (sceneAt(cue)?.location || '').toUpperCase() === id;
    if (here) texts.push({ cue, text: raw || '' });
  }
  texts.sort((a, b) => a.cue - b.cue);
  const found: string[] = [];
  const add = (phrase: string) => {
    const p = phrase.toLowerCase().trim();
    if (p.split(/\s+/).length < 2) return;
    // "cold coffee" and "cold coffee cup", "untouched coffee" and "untouched cup of coffee": one fact, the fuller kept.
    const same = (a: string, b: string) => {
      const [wa, wb] = [a.split(' '), b.split(' ')];
      if (wa[0] !== wb[0]) return false;
      const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
      return short.slice(1).every((w) => long.includes(w));
    };
    const longer = found.filter((f) => same(f, p)).reduce((best, f) => (f.length > best.length ? f : best), p);
    for (let i = found.length - 1; i >= 0; i--) if (same(found[i], p)) found.splice(i, 1);
    found.push(longer);
  };
  for (const { text } of texts) {
    const plain = expandIdsInImage(text, treatment.characters, treatment.locations);
    for (const m of plain.matchAll(RE_STATE_BEFORE)) {
      const rest = m[2].split(/\s+/);
      // "cold glow", "cold slate-teal light", "cold rain": the light and weather, not a thing's state.
      const first = rest[0].toLowerCase();
      if (first.split('-').some((w) => PLACE_STOPWORDS.has(placeWordStem(w)) || WEATHER_WORDS.has(w))) continue;
      // "motionless face down" is a manner, not a thing; the thing comes before it.
      if (/^(?:face|down|up|beside|nearby)$/.test(first) || first.endsWith('ing')) continue;
      // "untouched cup of coffee" keeps its "of": the cup is the coffee's.
      const cut = rest.findIndex((w, i) => FACT_STOP.has(w.toLowerCase()) && !(w.toLowerCase() === 'of' && i > 0 && i < rest.length - 1));
      add([m[1], ...(cut >= 0 ? rest.slice(0, cut) : rest)].join(' '));
    }
    for (const m of plain.matchAll(RE_STATE_AFTER)) {
      // "phone face down", not "rests motionless face down".
      const owner = m[1].toLowerCase();
      if (!FACT_STOP.has(owner) && !/(?:less|ly|ed|s)$/.test(owner) && !/^(?:still|lying|sitting|resting)$/.test(owner)) {
        add(`${m[1]} ${m[2]}`);
      }
    }
    for (const m of plain.matchAll(RE_KEEPS_MOVING)) {
      const noun = m[1].toLowerCase();
      if (!FACT_STOP.has(noun) && !/^(?:she|he|they|it|who|which|that)$/.test(noun)) add(`${noun} still swinging`);
    }
  }
  return found.slice(-limit);
}

/**
 * What the checker needs to know about each clip beyond its prompt: its setting (none for an open backdrop),
 * its narration with the images of its lines set there, and the facts the story has set in that place.
 */
export function checkContextFor(treatment: Treatment | null | undefined): CheckContext {
  if (!treatment) return {};
  return {
    look: treatment.look,
    clipContext: (clip) => {
      if (clip.source === 'brand') return undefined;
      const scene = treatment.scenes.find((s) => clip.firstCue >= s.first_cue && clip.firstCue <= s.last_cue);
      const beats = clipBeats(clip, treatment, scene);
      const id = clipSettingFor(clip, treatment, scene, beats);
      const found = id ? treatment.locations.find((l) => l.id.toUpperCase() === id.toUpperCase()) : undefined;
      const setting = found && !isOpenSetting(beats, found) ? found : undefined;
      // Only images the treatment set in this place speak for it; a placeless image's tide is a figure of speech.
      const here = beats.filter(
        (b) => setting && b.locationId?.toUpperCase() === setting.id.toUpperCase() && b.placeSource !== 'scene'
      );
      return {
        setting,
        story: [clip.narration, ...here.map((b) => b.text)].join(' '),
        facts: setting?.kind === 'story' ? storyFacts(treatment, setting.id, clip.lastCue) : [],
        // The same people the storyboard gives this clip pictures of: those its prompt names, loosely when its
        // images or scene expect them.
        cast: charactersInClip(shotPrompt(clip), scene, treatment.characters, clipCast(beats, found?.id).shown),
      };
    },
  };
}

/** How the last few prompts before a clip begin: their first five words. */
export function recentOpenings(clips: ClipRecord[], beforeIndex: number, limit = 6): string[] {
  return clips
    .filter((c) => c.source !== 'brand' && c.index < beforeIndex && c.prompt.trim())
    .sort((a, b) => a.index - b.index)
    .slice(-limit)
    .map((c) => c.prompt.trim().split(/\s+/).slice(0, 5).join(' ').replace(/[,.;:]$/, '') + ' …');
}

function isDrawnOrAnimeStyle(styleFixed: string): boolean {
  return /\b(anime|cel|hand[- ]drawn|watercolou?r|sumi[- ]e|engraving|shadow[- ]puppet|painted)\b/i.test(
    styleFixed
  );
}

/** About how long a first frame's still description runs: enough to place every person and fixed thing. */
export const FRAME_WORDS = 80;

export function buildSceneUserMessage(params: {
  treatment: Treatment;
  scene: TreatmentScene;
  prevScene?: TreatmentScene;
  nextScene?: TreatmentScene;
  sceneClips: ClipRecord[];
  rewriteProblems?: Map<number, string[]>;
  direction?: CreativeDirectionSettings;
  openingHookClipIndices?: Set<number>;
  avoidMotifs?: string[];
  /** Openings of prompts already written for earlier clips in this location, so new shots compose differently. */
  alreadyShown?: string[];
  /** Clips are rendered from reference pictures of the cast: their look comes from the picture, not the prompt. */
  appearanceFromReferences?: boolean;
  /** How the last prompts written before this scene begin, so these begin differently. */
  recentOpenings?: string[];
  /** Each clip starts on a first frame: the writer gives a still frame and a motion from it. */
  firstFrames?: boolean;
  /**
   * Each story place has a picture per camera view. Without them (the default), a place has one picture, drawn from
   * its first view, and every frame there is drawn from that picture: the writer is given that camera alone.
   */
  cameraViews?: boolean;
}): string {
  const {
    treatment,
    scene,
    prevScene,
    nextScene,
    sceneClips,
    rewriteProblems,
    direction,
    openingHookClipIndices,
    avoidMotifs,
    alreadyShown,
    appearanceFromReferences,
    recentOpenings,
    firstFrames,
    cameraViews,
  } = params;
  const sections: string[] = [];

  // 1. THE FILM'S LOOK
  sections.push(
    [
      "THE FILM'S LOOK",
      `Style: ${treatment.look.style}`,
      `Palette: ${treatment.look.palette}`,
      `Camera: ${treatment.look.camera}`,
      // With reference pictures the picture carries the medium's light and texture; written into every prompt
      // they come out as the same clause in clip after clip ("strong rear-projected illumination").
      ...(appearanceFromReferences
        ? [
            "Light and texture: carried by the reference pictures. Say only where each shot's light comes from and its colour, in plain words of your own; never the look's own wording for its light or texture.",
          ]
        : [`Light: ${treatment.look.light}`, `Texture: ${treatment.look.texture}`]),
    ].join('\n')
  );

  // 2. CREATIVE DIRECTION
  const activeDirection = resolveCreativeDirection(direction ?? treatment.direction);
  sections.push(buildCreativeDirectionBlock(activeDirection));

  // 3. Fixed style block (with cel-anime LTX 2.5 staging cues when applicable)
  if (treatment.styleFixed && treatment.styleFixed.trim()) {
    const fixed = treatment.styleFixed.trim();
    const drawnGuidance = isDrawnOrAnimeStyle(fixed)
      ? ' Favor bold silhouettes, directional light shafts, flowing cloth/hair/water/rain, reflections, and clean foreground-midground-background depth rather than fine photoreal skin pores.'
      : '';
    sections.push(
      `STYLE, FIXED FOR EVERY CLIP: ${fixed}.\nChoose staging, motion, and detail this medium renders cleanly, and never contradict it (no photorealistic, live-action, or realistic-skin wording when drawn or painted).${drawnGuidance} Do not name style words inside the prompts: the style and LoRA are applied automatically.`
    );
  }

  // 4. LOCATION, and the other places this scene's clips are set in
  const findLocation = (id: string | undefined) =>
    id ? treatment.locations.find((l) => l.id.toUpperCase() === id.toUpperCase()) : undefined;
  const clipPlans = sceneClips.map((clip) => {
    const beats = clipBeats(clip, treatment, scene);
    const setting = findLocation(clipSettingFor(clip, treatment, scene, beats));
    return { clip, beats, setting, open: isOpenSetting(beats, setting) };
  });
  const loc = findLocation(scene.location);
  const locationLines = [
    loc
      ? `LOCATION\n${loc.name}${locationKindNote(loc)}: ${withoutScreenContent(loc.description)}${locationLayoutNote(loc)}`
      : `LOCATION\n${scene.location}: primary setting for this scene`,
  ];
  const otherSettings = clipPlans
    .map((p) => p.setting)
    .filter((l, i, all): l is TreatmentLocation => Boolean(l) && l !== loc && all.indexOf(l) === i);
  if (otherSettings.length > 0) {
    locationLines.push(
      "OTHER SETTINGS, for the clips whose setting names them",
      ...otherSettings.map((l) => `${l.name}${locationKindNote(l)}: ${withoutScreenContent(l.description)}${locationLayoutNote(l)}`)
    );
  }
  if (appearanceFromReferences) {
    locationLines.push(
      "Each setting's look comes from its reference picture: name it in a few words (a small car's cabin, a vaulted hall) and never recite its description."
    );
  }
  if ([loc, ...otherSettings].some((l) => l?.kind === 'story')) {
    locationLines.push(
      "A [story place] is where the narration's own story happens: show only what is really there, as the story has it at that line. A metaphor or abstract line staged there is carried by the place's own real objects, light, weather or the person's gesture (a charm swinging, rain on the glass, a hand going still), never by impossible changes or objects from elsewhere (no staircase rising from the dashboard, no tide in the room)."
    );
  }
  if ([loc, ...otherSettings].some((l) => l?.kind === 'emblem')) {
    locationLines.push(
      "An [emblem space] is a plain ground, not a room: no walls, floor plan or architecture. Stage its clip as one clear arrangement of one or two solid symbols (a sun and a moon face to face, a serpent ring, a balance, a vessel), or a character placed like a figure on an emblem plate, against that ground, framed flat-on or symmetrically, with slow deliberate motion (the balance settling, the ring turning, the vessel filling). Things may hang in the air there and take any scale, each named with its material and colour. Nothing else wanders into frame, and the ground stays as its entry describes it: no shore, waves, sand, reeds or weather it does not have. Never write the word \"emblem\" in the shot or its frame: the models draw it as a crest or a laurel wreath."
    );
  }
  sections.push(locationLines.join('\n'));

  // 5 & 6. CHARACTERS and OTHER CHARACTERS
  const allowed = getAllowedCharacters(treatment.characters, scene.first_cue, scene.last_cue);
  const sceneCharIdSet = new Set(scene.characters.map((id) => id.toUpperCase()));
  const sceneChars = allowed.filter((c) => sceneCharIdSet.has(c.id.toUpperCase()));
  const otherChars = allowed.filter((c) => !sceneCharIdSet.has(c.id.toUpperCase()));

  // With reference pictures, the picture carries the look: prompts name people and say what they do.
  const castLine = (c: TreatmentCharacter) => {
    const pronoun = c.pronoun ? ` | pronoun: ${c.pronoun}` : '';
    const world = c.world === 'text' ? ' | from the text: of its own time, never with present-day things' : '';
    return appearanceFromReferences
      ? `${c.name} | tag: ${characterPhrase(c)}${pronoun}${world}`
      : `${c.name} | tag: ${characterPhrase(c)}${pronoun}${world} | full appearance: ${c.appearance}`;
  };
  const appearanceRule = appearanceFromReferences
    ? 'each person\'s look comes from their reference picture, so never describe their face, hair, build or clothes: say only what they do'
    : 'full appearance at most once, for their first close shot in this scene';
  if (sceneChars.length > 0) {
    sections.push(
      [
        `CHARACTERS (name each by their tag, word for word, the first time they appear in a prompt, then by their pronoun or the tag's last noun; never write the tag twice in one prompt; ${appearanceRule})`,
        ...sceneChars.map(castLine),
      ].join('\n')
    );
  }

  if (otherChars.length > 0) {
    sections.push(
      [
        "OTHER CHARACTERS YOU MAY USE, only if a line's image calls for one",
        ...otherChars.map(castLine),
      ].join('\n')
    );
  }

  // 7. SOUND
  sections.push(
    treatment.sound
      ? 'SOUND: ON (end each prompt with one short sentence beginning with "Audio:" describing ambient foley, ending with "no music, no speech.")'
      : 'SOUND: OFF (clips are muted for voiceover — describe zero dialogue, zero lip movement, and no sound or audio sentences)'
  );

  // 8. Opening hook / visual variety notes
  const hasHookClips =
    openingHookClipIndices &&
    sceneClips.some((c) => openingHookClipIndices.has(c.index));
  if (hasHookClips) {
    sections.push(
      'OPENING HOOK PRIORITY\nClips marked [OPENING HOOK] play in the first 30–45 seconds of the video. Make their framing, directional light, depth, and opening physical motion immediately arresting and curious so viewers stay glued to the screen.'
    );
  }

  if (avoidMotifs && avoidMotifs.length > 0) {
    sections.push(
      `AVOID OVERUSED MOTIFS\nThese visual motifs already appear heavily elsewhere in this video—do NOT rely on them here: ${avoidMotifs.join(', ')}. Choose fresher imagery, lighting, and physical motion.`
    );
  }

  if (alreadyShown && alreadyShown.length > 0) {
    sections.push(
      [
        'ALREADY SHOWN IN THIS LOCATION (earlier clips of the video; give these clips a different subject, framing and action, not a rewording of these)',
        ...alreadyShown.map((line) => `- ${line}`),
      ].join('\n')
    );
  }

  if (recentOpenings && recentOpenings.length > 0) {
    sections.push(
      [
        'HOW THE LAST PROMPTS BEGAN (begin each prompt here differently from these and from each other; only a scene\'s first clip may call its frame "establishing", and only a wide frame: never an "establishing close-up")',
        ...recentOpenings.map((line) => `- ${line}`),
      ].join('\n')
    );
  }

  // 9. Scene context
  // Scene ideas are written with IDs ("C1 paces L1"): the writer gets words.
  const idea = (s: TreatmentScene) => expandIdsInImage(s.idea, treatment.characters, treatment.locations);
  const contextLines: string[] = [];
  if (prevScene) contextLines.push(`Previous scene: ${idea(prevScene)}`);
  // The idea is written before the last image passes, which may move a line to another place: the clips win.
  contextLines.push(`THIS SCENE (its first plan: where the clips below show or set something else, follow the clips): ${idea(scene)}`);
  if (nextScene) contextLines.push(`Next scene: ${idea(nextScene)}`);
  sections.push(contextLines.join('\n'));

  // 10. CLIPS
  const charById = new Map(treatment.characters.map((c) => [c.id, c]));
  const clipLines = ['CLIPS'];
  clipPlans.forEach(({ clip, beats, setting, open }, pos) => {
    const words = targetWords(clip.actualSeconds);
    const isHook = Boolean(openingHookClipIndices?.has(clip.index));
    const suggested = getSuggestedShot(pos, scene.number, clip.actualSeconds, {
      isOpeningHook: isHook,
    });

    const lineCount = clip.lastCue - clip.firstCue + 1;
    let showDirective: string;
    if (beats.length === 0) {
      showDirective = 'show: concrete moving visual matching the narration';
    } else if (beats.length === 1) {
      showDirective = `show: ${beats[0].text}`;
    } else {
      const elsewhere = (b: ClipBeat) => Boolean(b.locationId) && b.locationId !== setting?.id;
      // Say which beat is foreign: unmarked, the writer carries its waves or ink into this place as they are.
      // A beat whose people are elsewhere keeps its action with them: Hermes does not set down the Initiates' book.
      const notHere = (b: ClipBeat) =>
        b.characterIds.length > 0
          ? ' [not here: its people and their action stay out; nobody in this clip does it; show it only through this place\'s own things, or leave it out]'
          : ' [not here: show it only through this place\'s own things, or leave it out]';
      const numberedBeats = `${beats
        .map((b, i) => `${i + 1}) ${b.text}${elsewhere(b) ? notHere(b) : ''}`)
        .join(' -> ')} (each beat keeps its own subject and action)`;
      const onePlace = !beats.some(elsewhere);
      showDirective = onePlace
        ? `beats (one continuous take, no cuts): ${numberedBeats}`
        : `beats (one continuous take in its setting, no cuts; a beat marked [not here] is carried by this setting's own objects, light, or the cast's gesture, never by bringing in that beat's own water, steam, smoke, fire, weather, creatures or landmarks, never by the cast doing that beat's action, and never by a reflection, mirror, screen or window showing it): ${numberedBeats}`;
    }
    const settingField = !setting
      ? ''
      : open
        ? ` | setting: open (${setting.name}${locationKindNote(setting)} only if what the images show belongs there; otherwise a plain backdrop in the film's light and colours, holding only what the images show)`
        : ` | setting: ${setting.name}${locationKindNote(setting)}`;
    // A first frame is seen from one of its story place's fixed views, so it matches that view's picture.
    const views = firstFrames && setting && !open ? setting.views || [] : [];
    const viewsField =
      views.length === 0
        ? ''
        : cameraViews
          ? ` | views (give the key of the one the frame is seen from): ${views.map((v) => `${v.key} = ${v.name}: ${fixedThingsOnly(v.camera)}`).join('; ')}`
          : ` | seen from (the place's one picture is drawn from this camera; give its key as the view): ${views[0].key} = ${views[0].name}: ${fixedThingsOnly(views[0].camera)}`;
    // Who the planned images show. With images planned and nobody named, nobody is on screen.
    // A character the narration only names later stays off screen until then.
    const { shown: castIds, elsewhere: awayIds } = clipCast(beats, setting?.id);
    const toChars = (ids: string[]) => ids.map((id) => charById.get(id)).filter((c): c is TreatmentCharacter => Boolean(c));
    const planned = toChars(castIds);
    const away = toChars(awayIds);
    const castNames = planned.filter((c) => isIntroducedBy(c, clip.lastCue));
    const notYet = planned.filter((c) => !isIntroducedBy(c, clip.lastCue));
    const leaveOut =
      (notYet.length > 0
        ? ` (leave out ${notYet.map(characterPhrase).join('; ')}: the narration has not introduced them yet)`
        : '') +
      (away.length > 0 ? ` (leave out ${away.map(characterPhrase).join('; ')}: their line is set in another place)` : '');
    // When the images name nobody but show "a person" or "a figure", that figure is the scene's cast,
    // not a stranger: a scene built around the commuter shows the commuter.
    // Only someone the story has in this setting, never a story person whose images left them elsewhere.
    const sceneCast = figureCast(treatment, scene, clip.firstCue, clip.lastCue, setting?.id);
    const unnamedFigure =
      sceneCast.length > 0
        ? `nobody, unless the image shows a person or figure: then that is ${sceneCast.map(characterPhrase).join(' or ')}`
        : 'nobody (no person; only hands, if the image itself names them)';
    // In a story place, nobody on screen is not nobody there: Lena is still in her car while a line about a lantern
    // plays on its charm, so the shot frames the car's things, never her empty seat.
    // An image that already shows an unnamed figure ("a lone figure leans back") is that person, not an empty shot.
    const showsFigure = beats.some((b) => showsUnnamedFigure(b.text));
    const offScreen =
      setting?.kind === 'story' && castNames.length === 0 && !(showsFigure && sceneCast.length > 0)
        ? treatment.characters.filter(
            (c) =>
              !castIds.includes(c.id) &&
              isIntroducedBy(c, clip.lastCue) &&
              storyPlaceOf(treatment, c.id, clip.firstCue)?.toUpperCase() === setting.id.toUpperCase()
          )
        : [];
    const presentField =
      offScreen.length > 0
        ? `nobody on screen, but ${offScreen.map(characterPhrase).join('; ')} ${offScreen.length > 1 ? 'are' : 'is'} in this place: frame on its things and keep ${offScreen.length > 1 ? 'their' : offScreen[0].pronoun === 'he' ? 'his' : offScreen[0].pronoun === 'she' ? 'her' : 'their'} seat or spot out of frame; never show it empty`
        : '';
    const castField =
      castNames.length > 0
        ? ` | cast: ${castNames.map(characterPhrase).join('; ')}${leaveOut}`
        : presentField
          ? ` | cast: ${presentField}${leaveOut}`
          : beats.length > 0
            ? ` | cast: ${unnamedFigure}${leaveOut}`
            : '';
    const actions = actionBudget(clip.actualSeconds);
    const actionsField = ` | actions: at most ${actions}`;
    const facts = setting?.kind === 'story' && !open ? storyFacts(treatment, setting.id, clip.lastCue) : [];
    const factsField =
      facts.length > 0
        ? ` | story so far here (keep true unless this clip's beats change it; show one only when this clip's beats name it): ${facts.join('; ')}`
        : '';

    const hookTag = isHook ? ' | [OPENING HOOK]' : '';
    const partSuffix =
      clip.partTotal > 1 ? ` | (part ${clip.partIndex} of ${clip.partTotal} of these lines)` : '';
    const narrationLabel =
      lineCount > 1
        ? `narration (${lineCount} lines, one evolving take)`
        : 'narration';

    clipLines.push(
      `clip ${clip.index} | ${clip.actualSeconds.toFixed(1)} s | ${firstFrames ? `frame: about ${FRAME_WORDS} words | prompt: about ${words} words of motion` : `about ${words} words`}${actionsField}${hookTag}${settingField}${viewsField}${factsField}${castField} | ${showDirective} | suggested framing: ${suggested}${partSuffix} | ${narrationLabel}: ${clip.narration}`
    );
  });
  sections.push(clipLines.join('\n'));

  // 11. Rewrite section: each clip's problems with the text that has them, since the writer keeps no memory of it.
  if (rewriteProblems && rewriteProblems.size > 0) {
    const rewriteLines = [
      'REWRITE ONLY THESE CLIPS, fixing the problems listed, and return only them. Each is shown as it was written: keep what works in it, change what the problems name, and introduce no new problem.',
    ];
    const written = new Map(sceneClips.map((c) => [c.index, c]));
    for (const [clipIdx, problems] of rewriteProblems.entries()) {
      rewriteLines.push(`clip ${clipIdx}: ${problems.join('; ')}`);
      const was = written.get(clipIdx);
      if (was?.writtenForFirstFrame && was.framePrompt?.trim()) rewriteLines.push(`  its frame as written: ${was.framePrompt.trim()}`);
      if (was?.prompt.trim()) rewriteLines.push(`  its prompt as written: ${was.prompt.trim()}`);
    }
    sections.push(rewriteLines.join('\n'));
  }

  return sections.join('\n\n');
}

export function groupClipsByScene(
  clips: ClipRecord[],
  scenes: TreatmentScene[]
): Map<number, ClipRecord[]> {
  const map = new Map<number, ClipRecord[]>();
  for (const s of scenes) {
    map.set(s.number, []);
  }
  for (const clip of clips) {
    if (clip.source === 'brand') continue;
    const scene =
      scenes.find((s) => clip.firstCue >= s.first_cue && clip.firstCue <= s.last_cue) ||
      scenes[scenes.length - 1];
    if (scene) {
      map.get(scene.number)?.push(clip);
    }
  }
  return map;
}

export function getStoryCues(
  cues: SrtCue[],
  brandingApplied: boolean,
  introCueEnd: number,
  outroCueStart: number
): SrtCue[] {
  if (!brandingApplied) return cues;
  return cues.filter((c) => c.number > introCueEnd && c.number < outroCueStart);
}
