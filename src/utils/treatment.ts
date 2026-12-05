import {
  COVERAGE,
  DEFAULT_CREATIVE_DIRECTION,
  HOOK_COVERAGE,
  METAPHOR_BOLDNESS_OPTIONS,
  SHORT,
  VISUAL_WORLD_OPTIONS,
} from '../constants';
import type {
  ClipRecord,
  CreativeDirectionSettings,
  SrtCue,
  StyleSettings,
  Treatment,
  TreatmentCharacter,
  TreatmentLocation,
  TreatmentLook,
  TreatmentScene,
} from '../types';
import { actionBudget, targetWords } from './checker';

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
      return `${c.id}: ${c.name} (${c.tag})${exampleTag}${namedTag}: ${c.appearance}`;
    }),
  ].join('\n');

  const locLines = [
    'LOCATIONS',
    ...locations.map((l) => `${l.id}: ${l.name}: ${l.description}`),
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
  if (character.id) find(new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(character.id)}(?![A-Za-z0-9])`));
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
    'CHARACTERS  (id | name | role: recurring, or example with its lines | short tag | full appearance)'
  );
  for (const c of treatment.characters) {
    const role = c.kind === 'example' ? `example ${c.lines || ''}`.trim() : 'recurring';
    lines.push(`${c.id} | ${c.name} | ${role} | ${c.tag} | ${c.appearance}`);
  }
  lines.push('');
  lines.push('LOCATIONS  (id | name | description)');
  for (const l of treatment.locations) {
    lines.push(`${l.id} | ${l.name} | ${l.description}`);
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

  type Section = 'none' | 'look' | 'characters' | 'locations' | 'scenes' | 'images';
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
        const rolePart = parts[2];
        const kind = normalizeCharacterKind(rolePart);
        const linesVal =
          kind === 'example'
            ? rolePart.replace(/^ex\w*\s*:?\s*/i, '').trim()
            : undefined;
        const tag = parts[3];
        const appearance = parts.slice(4).join(' | ').trim();
        characters.push({
          id,
          name,
          kind,
          ...(linesVal ? { lines: linesVal } : {}),
          tag,
          appearance,
        });
      }
    } else if (section === 'locations') {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 2) {
        locations.push({
          id: parts[0],
          name: parts[1],
          description: parts.slice(2).join(' | ').trim(),
        });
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
      locations,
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
  if (posInScene === 0) return COVERAGE[0];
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

/** How prompts name a location: "the Quiet Bedroom", never "the The Quiet Bedroom". */
export function locationPhrase(location: TreatmentLocation): string {
  const name = (location.name || '').trim();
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
      // "in its quiet L8" keeps its own determiner; otherwise "the" goes before any adjectives.
      const lead = list.length > 0 && DETERMINER.test(list[0]) ? list.shift()! : 'the';
      return [preposition, lead, ...list, bareName(l)].join(' ');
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

/** One line's planned image inside a clip: where it is set and who it shows. */
export interface ClipBeat {
  cue: number;
  /** The image with IDs expanded into words. */
  text: string;
  /** The image as the treatment wrote it, with its IDs. */
  raw: string;
  /** The location the image names, or the scene's location when it names none. */
  locationId?: string;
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

/** The planned images of a clip's lines, in order, with repeated images given once. */
export function clipBeats(
  clip: Pick<ClipRecord, 'firstCue' | 'lastCue'>,
  treatment: Treatment,
  scene?: TreatmentScene
): ClipBeat[] {
  const canonical = (list: Array<{ id: string }>) => new Map(list.map((x) => [x.id.toUpperCase(), x.id]));
  const locIds = canonical(treatment.locations);
  const beats: ClipBeat[] = [];
  let previous = '';
  for (let cue = clip.firstCue; cue <= clip.lastCue; cue++) {
    const raw = (treatment.images?.[cue] || '').trim();
    if (!raw || raw === previous) continue;
    previous = raw;
    const locations = idsIn(raw, /\bL\d+\b/gi, new Set(locIds.keys())).map((id) => locIds.get(id)!);
    beats.push({
      cue,
      text: expandIdsInImage(raw, treatment.characters, treatment.locations),
      raw,
      locationId: locations[0] ?? scene?.location,
      // Images may name people by ID ("C1 waits") or in words ("Lena waits", "Tat silhouette").
      characterIds: charactersNamedIn(raw, treatment.characters),
    });
  }
  return beats;
}

/**
 * The one place a clip is staged in. A clip is a single take, so when its lines' images are set in
 * different places it takes the place of the first image that shows a person (people are hard to move
 * elsewhere, objects and light are easy), else of its first image, else the scene's location.
 */
export function clipSettingId(beats: ClipBeat[], scene?: TreatmentScene): string | undefined {
  const withPeople = beats.find((b) => b.characterIds.length > 0 && b.locationId);
  return withPeople?.locationId ?? beats.find((b) => b.locationId)?.locationId ?? scene?.location;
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
    const setting = clipSettingId(clipBeats(clip, treatment, scene), scene);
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
    const id = clipSettingId(clipBeats(clip, treatment, scene), scene);
    if (id) ids.add(id);
  }
  return ids;
}

function isDrawnOrAnimeStyle(styleFixed: string): boolean {
  return /\b(anime|cel|hand[- ]drawn|watercolou?r|sumi[- ]e|engraving|shadow[- ]puppet|painted)\b/i.test(
    styleFixed
  );
}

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
  } = params;
  const sections: string[] = [];

  // 1. THE FILM'S LOOK
  sections.push(
    [
      "THE FILM'S LOOK",
      `Style: ${treatment.look.style}`,
      `Palette: ${treatment.look.palette}`,
      `Camera: ${treatment.look.camera}`,
      `Light: ${treatment.look.light}`,
      `Texture: ${treatment.look.texture}`,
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
    return { clip, beats, setting: findLocation(clipSettingId(beats, scene)) };
  });
  const loc = findLocation(scene.location);
  const locationLines = [
    loc ? `LOCATION\n${loc.name}: ${loc.description}` : `LOCATION\n${scene.location}: primary setting for this scene`,
  ];
  const otherSettings = clipPlans
    .map((p) => p.setting)
    .filter((l, i, all): l is TreatmentLocation => Boolean(l) && l !== loc && all.indexOf(l) === i);
  if (otherSettings.length > 0) {
    locationLines.push(
      "OTHER SETTINGS, for the clips whose setting names them",
      ...otherSettings.map((l) => `${l.name}: ${l.description}`)
    );
  }
  sections.push(locationLines.join('\n'));

  // 5 & 6. CHARACTERS and OTHER CHARACTERS
  const allowed = getAllowedCharacters(treatment.characters, scene.first_cue, scene.last_cue);
  const sceneCharIdSet = new Set(scene.characters.map((id) => id.toUpperCase()));
  const sceneChars = allowed.filter((c) => sceneCharIdSet.has(c.id.toUpperCase()));
  const otherChars = allowed.filter((c) => !sceneCharIdSet.has(c.id.toUpperCase()));

  if (sceneChars.length > 0) {
    sections.push(
      [
        'CHARACTERS (name each by their tag, word for word, the first time they appear in a prompt, then by he, she, they or the tag\'s last noun; never write the tag twice in one prompt; full appearance at most once, for their first close shot in this scene)',
        ...sceneChars.map((c) => `${c.name} | tag: ${characterPhrase(c)} | full appearance: ${c.appearance}`),
      ].join('\n')
    );
  }

  if (otherChars.length > 0) {
    sections.push(
      [
        "OTHER CHARACTERS YOU MAY USE, only if a line's image calls for one",
        ...otherChars.map((c) => `${c.name} | tag: ${characterPhrase(c)} | full appearance: ${c.appearance}`),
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

  // 9. Scene context
  // Scene ideas are written with IDs ("C1 paces L1"): the writer gets words.
  const idea = (s: TreatmentScene) => expandIdsInImage(s.idea, treatment.characters, treatment.locations);
  const contextLines: string[] = [];
  if (prevScene) contextLines.push(`Previous scene: ${idea(prevScene)}`);
  contextLines.push(`THIS SCENE: ${idea(scene)}`);
  if (nextScene) contextLines.push(`Next scene: ${idea(nextScene)}`);
  sections.push(contextLines.join('\n'));

  // 10. CLIPS
  const charById = new Map(treatment.characters.map((c) => [c.id, c]));
  const clipLines = ['CLIPS'];
  clipPlans.forEach(({ clip, beats, setting }, pos) => {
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
      const numberedBeats = beats.map((b, i) => `${i + 1}) ${b.text}`).join(' -> ');
      const onePlace = beats.every((b) => !b.locationId || b.locationId === setting?.id);
      showDirective = onePlace
        ? `beats (one continuous take, no cuts): ${numberedBeats}`
        : `beats (one continuous take in its setting, no cuts; a beat planned elsewhere is carried by this setting's own objects, light, or the cast's gesture, never by that other place's landmarks and never by a reflection, mirror, screen or window showing it): ${numberedBeats}`;
    }
    const settingField = setting ? ` | setting: ${setting.name}` : '';
    // Who the planned images show. With images planned and nobody named, nobody is on screen.
    // A character the narration only names later stays off screen until then.
    const castIds = Array.from(new Set(beats.flatMap((b) => b.characterIds)));
    const planned = castIds.map((id) => charById.get(id)).filter((c): c is TreatmentCharacter => Boolean(c));
    const castNames = planned.filter((c) => isIntroducedBy(c, clip.lastCue));
    const notYet = planned.filter((c) => !isIntroducedBy(c, clip.lastCue));
    const leaveOut =
      notYet.length > 0
        ? ` (leave out ${notYet.map(characterPhrase).join('; ')}: the narration has not introduced them yet)`
        : '';
    // When the images name nobody but show "a person" or "a figure", that figure is the scene's cast,
    // not a stranger: a scene built around the commuter shows the commuter.
    const sceneCast = getAllowedCharacters(treatment.characters, clip.firstCue, clip.lastCue).filter(
      (c) => sceneCharIdSet.has(c.id.toUpperCase()) && isIntroducedBy(c, clip.lastCue)
    );
    const unnamedFigure =
      sceneCast.length > 0
        ? `nobody, unless the image shows a person or figure: then that is ${sceneCast.map(characterPhrase).join(' or ')}`
        : 'nobody (no person, only hands or a figure if the image itself names them)';
    const castField =
      castNames.length > 0
        ? ` | cast: ${castNames.map(characterPhrase).join('; ')}${leaveOut}`
        : beats.length > 0
          ? ` | cast: ${unnamedFigure}${leaveOut}`
          : '';
    const actions = actionBudget(clip.actualSeconds);
    const actionsField = ` | actions: at most ${actions}`;

    const hookTag = isHook ? ' | [OPENING HOOK]' : '';
    const partSuffix =
      clip.partTotal > 1 ? ` | (part ${clip.partIndex} of ${clip.partTotal} of these lines)` : '';
    const narrationLabel =
      lineCount > 1
        ? `narration (${lineCount} lines, one evolving take)`
        : 'narration';

    clipLines.push(
      `clip ${clip.index} | ${clip.actualSeconds.toFixed(1)} s | about ${words} words${actionsField}${hookTag}${settingField}${castField} | ${showDirective} | suggested framing: ${suggested}${partSuffix} | ${narrationLabel}: ${clip.narration}`
    );
  });
  sections.push(clipLines.join('\n'));

  // 11. Rewrite section
  if (rewriteProblems && rewriteProblems.size > 0) {
    const rewriteLines = ['REWRITE ONLY THESE CLIPS, fixing the problems listed, and return only them:'];
    for (const [clipIdx, problems] of rewriteProblems.entries()) {
      rewriteLines.push(`clip ${clipIdx}: ${problems.join('; ')}`);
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
