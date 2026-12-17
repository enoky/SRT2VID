import type {
  ClipIssue,
  ClipRecord,
  MotifUsageStat,
  TreatmentCharacter,
  TreatmentLocation,
  TreatmentLook,
} from '../types';

export function targetWords(seconds: number): number {
  const raw = Math.round(10 + 8 * seconds);
  return Math.max(35, Math.min(130, raw));
}

/**
 * How many distinct physical actions a clip can show clearly: about one every four to five seconds.
 * A short clip is one action; crowding more in makes the video model rush or drop some.
 */
export function actionBudget(seconds: number): number {
  if (seconds < 7) return 1;
  if (seconds < 11) return 2;
  return 3;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

const RE_QUOTES = /["“”]/;

const RE_CUT =
  /\b(cut to|cuts to|cutting to|montage|transitions? to|dissolves? (?:to|into)|fades? (?:to|into|out)|the (?:scene|view|setting) (?:then )?(?:changes|shifts|transitions|transforms|dissolves|morphs|gives way)|the (?:open |plain )?(?:backdrop|background) (?:then )?(?:gives way|turns into|opens onto|transforms into|dissolves into|morphs into)|shifts? in scale|smash cut|jump cut)\b/i;

const RE_ON_SCREEN_TEXT =
  /\b(captions?|subtitles?|title card|title page|on-screen text|text reads|which reads|that reads|the words|legible|lettering|printed (?:text|words|title|details|page|letters?)|lines? of (?:text|writing|script)|(?:the|its) text\b|writing notes|writes? (?:a|the|notes)|publication page|book title|signs? reading|letters?|typeset\w*|type case|movable type|lead type|inscri\w+|diagrams?|glyphs?|hieroglyph\w*|calligraph\w*|handwrit\w*|reads? the|reading the|columns? of print)\b/i;

// What a screen shows: messages, notifications, an inbox, numbers or an app. The video model draws it as garbled
// text and icons, so a screen is only its glow or a dark pane.
const SCREEN_DEVICE = String.raw`(?:laptops?|computers?|monitors?|screens?|displays?|phones?|smartphones?|tablets?|televisions?|tvs?)(?:'s)?(?:\s+screens?)?`;
const SCREEN_VERB = String.raw`(?:displaying|displays|showing|shows|that shows|which shows|lit (?:up )?with|lights up with|filled with|full of|crowded with|flashing|flashes|blinking with|scrolling (?:with|through))`;
const SCREEN_CONTENT = String.raw`(?:messages?|e-?mails?|mail|notifications?|alerts?|calls|counts?|numbers?|figures|inbox(?:es)?|texts?|chats?|news|headlines?|feeds?|posts?|icons?|apps?|tabs?|windows?|charts?|graphs?|data|code|spreadsheets?|documents?|words|text|lists?|calendars?|reminders?|deadlines?|photos?|pictures?|videos?|maps?|badges?|banners?|pop-?ups?|cursors?|search(?:es)?|results|timelines?|schedules?|emojis?|likes|comments|web ?pages?|websites?|browsers?|wallpapers?)`;
const RE_SCREEN_SHOWS = new RegExp(String.raw`\b${SCREEN_DEVICE}\s+${SCREEN_VERB}\s+(?:[\w'-]+\s+){0,5}?${SCREEN_CONTENT}\b`, 'i');
const RE_SCREEN_ONLY_CONTENT =
  /\b(?:(?:unread|new|incoming|missed)\s+(?:messages?|e-?mails?|mail|notifications?|texts?|calls?|alerts?)|notifications?(?!\s+(?:chimes?|sounds?|tones?|buzz\w*|pings?|vibrations?))|inbox(?:es)?|(?:message|e-?mail|unread|badge|notification) counts?|(?:app|desktop) icons?|(?:chat|message|text) bubbles?|(?:news|social(?: media)?) feeds?|browser tabs?|(?:home|lock) ?screens?|e-?mails?)\b/i;
const RE_CONTENT_ON_SCREEN = new RegExp(
  String.raw`\b${SCREEN_CONTENT}\s+(?:(?:scroll|scrolls|scrolling|flash|flashes|flashing|blink|blinks|blinking|pile up|piling up|stack up|light up|pop up|pops up)\s+)?(?:on|across|filling|crowding|over|up)\s+(?:the|his|her|their|a|an|its)\s+(?:[\w'-]+\s+){0,2}?(?:screens?|displays?|monitors?|phones?|laptops?|tablets?)\b`,
  'i'
);

/** The words that put content on a screen ("laptop displaying unread message counts", "the notification dot"). */
export function screenContentIn(text: string): string | undefined {
  const m = (text || '').match(RE_SCREEN_SHOWS) || (text || '').match(RE_CONTENT_ON_SCREEN) || (text || '').match(RE_SCREEN_ONLY_CONTENT);
  return m ? m[0] : undefined;
}

// A word written twice in a row ("sheer sheer cotton drapes"), except the pairs English allows.
const RE_DOUBLED_WORD = /\b([A-Za-z]+)(\s+)\1\b/gi;
const DOUBLED_ALLOWED = new Set(['that', 'had']);

/** A text with a word written twice in a row said once: "sheer sheer cotton drapes" -> "sheer cotton drapes". */
export function withoutDoubledWords(text: string): string {
  return (text || '').replace(RE_DOUBLED_WORD, (pair: string, word: string) => (DOUBLED_ALLOWED.has(word.toLowerCase()) ? pair : word));
}

/**
 * A description with what its screens show taken out: "a matte-black laptop displaying unread message counts, a
 * closed journal" keeps "a matte-black laptop, a closed journal". The place's picture is drawn from it, and every
 * shot there would copy the counts.
 */
export function withoutScreenContent(description: string): string {
  const clause = new RegExp(String.raw`(\b${SCREEN_DEVICE})\s+${SCREEN_VERB}\s+[^,;.]*`, 'gi');
  return (description || '')
    .replace(clause, (whole, device: string) => (screenContentIn(whole) ? device : whole))
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const RE_SPEECH =
  /\b(says|said|speaks|speaking|whispers|whispering|shouts|chants|chanting|sings|singing|narrates|mouths|recites|reciting|murmurs|murmuring|lips (?:move|moving|part)|mouth (?:moves|moving|opens))\b/gi;

const SOUND_LIKE_VERBS = new Set([
  'whispers',
  'whispering',
  'murmurs',
  'murmuring',
  'sings',
  'singing',
]);

const RE_NON_HUMAN_SUBJECT =
  /\b(wind|winds|breeze|air|draft|draught|gust|water|stream|river|current|rain|sea|surf|waves?|leaves|reeds|grass|trees?|pines|flame|flames|fire|embers|sand|dust|smoke|steam|silk|cloth|linen|curtains?|pages?|paper|kettle|engine|machine|bells?|chimes?|strings|wires?|glass|surface|ocean|tide|storm|it)\b/i;

const RE_META =
  /\b((?:one|two|three|four|several|a few|few|quiet|slow|\d+)(?: \w+)? beats\b|beats? of (?:continuous )?(?:motion|action)|(?:one|a single) continuous (?:shot|take)|in continuous motion|from (?:a|another) new angle|another angle|the shot (?:then )?(?:shifts|changes|cuts|moves) to|then the shot|the view (?:then )?shifts|the same (?:\w+ )?(?:room|chamber|sea|hall|scene|shot|place|courtyard|archive|angle|crypt|shop|study|street|river|desert|temple|frame|speck|figure|man|woman)|as before|from the previous|than before)\b/i;

// Calibrated for Everyday Hermetics: blocks unfilmable spiritual buzzwords while allowing
// physically grounded surreal imagery (e.g. geometric shadows, prismatic light, lattice patterns).
// "Polarity" is not flagged: it is one of the Kybalion's seven principles, which a prompt may name.
const RE_ABSTRACT =
  /\b(frequenc\w+|astral|auras?|ethereal|energ(?:y|ies)|transcend\w*|vibrational|chakras?|planes? of (?:light|existence|being|mind|matter|reality|consciousness)|pure light|infinite light|metaphysical|cosmic (?:energy|energies|vibration\w*|aura|consciousness|void)|mystical (?:energy|glow|light)|spiritual (?:energy|glow|aura))\b/gi;

const BUZZWORDS = String.raw`\b(cinematic|stunning|breathtaking|masterpiece|hyperrealistic|photorealistic|ultra[- ]detailed|award[- ]winning|4k|8k)\b`;
const RE_BUZZWORDS = new RegExp(BUZZWORDS, 'i');

/** Takes the AI quality buzzwords the checker flags out of a text: "Painterly cinematic realism" -> "Painterly realism". */
export function stripBuzzwords(text: string): string {
  return (text || '')
    .replace(new RegExp(String.raw`${BUZZWORDS},?\s*`, 'gi'), '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*(?=[,.;:!?]|$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/^[a-z]/, (c) => c.toUpperCase());
}

const RE_TAG_FORMAT =
  /(?:^|[.\n]\s*)(subject|camera|lighting|setting|scene|action|style|mood)\s*:/i;

const RE_STATIC =
  /\b(remains? (?:utterly |perfectly |completely |entirely )?(?:still|motionless|frozen)|motionless|stillness|unmoving|frozen in place|holds? (?:perfectly |utterly )?still|stands? (?:perfectly |utterly )?still|sits? (?:perfectly |utterly )?still|pauses?|stationary|without moving)\b/gi;

const RE_CAMERA_MOVES =
  /\b(push(?:es|ing)? (?:in|forward|closer)|pull(?:s|ing)? (?:back|away|out)|pans?|panning|tilts?|tilting|tracks? (?:forward|backward|back|alongside|left|right|with|along)|tracking|dolly|dollies|cranes? (?:up|down)|orbits?|arcs? around|zooms?|zooming|glides? (?:forward|back|along|across|toward|towards)|drifts? (?:forward|back|left|right|sideways|laterally|closer|toward|towards))\b/gi;

const RE_STYLE_WORDS =
  /\b(anime|cel[- ]shaded|cell[- ]shaded|cel|cells?(?= highlights| shading)|watercolou?r|ink outlines?|hand[- ]drawn|hand[- ]painted|two[- ]tone|flat shadows?|line[- ]art|painterly|desaturated|film grain|engraving|cross[- ]hatch(?:ed|ing)?|sumi[- ]e|ink wash|cut[- ]paper|live[- ]action)\b/i;

interface MotifRule {
  id: string;
  label: string;
  searchTerm: string;
  pattern: RegExp;
  /** A device that wears thin fast: flag it from this many uses, however long the video. */
  maxUses?: number;
}

const RUN_MOTIF_RULES: readonly MotifRule[] = [
  {
    id: 'candlelight',
    label: 'candlelight',
    searchTerm: 'candle',
    pattern: /\b(candles?|candlelight|candlelit|taper flames?|melting wax)\b/i,
  },
  {
    id: 'lanterns',
    label: 'lanterns',
    searchTerm: 'lantern',
    pattern: /\b(lanterns?|brass lamp|oil lamp)\b/i,
  },
  {
    id: 'dust_motes',
    label: 'dust motes',
    searchTerm: 'dust',
    pattern: /\b(dust motes?|floating dust|motes? of dust|specks? of dust)\b/i,
  },
  {
    id: 'window_gazing',
    label: 'window light / glass',
    searchTerm: 'window',
    pattern: /\b(rain[- ]streaked window|staring out (?:a|the) window|gazing out (?:a|the) window|windowpane|windowsill|window sill)\b/i,
  },
  {
    id: 'pendulums_clocks',
    label: 'hourglasses / pendulums',
    searchTerm: 'pendulum',
    pattern: /\b(hourglasses?|sandglasses?|pendulums?|pocket watch)\b/i,
  },
  {
    id: 'hooded_figures',
    label: 'hooded / cloaked figures',
    searchTerm: 'hooded',
    pattern: /\b(hooded figures?|cloaked figures?|robed figures?|in a (?:dark |long |indigo )?cloak)\b/i,
  },
  {
    id: 'tomes_scrolls',
    label: 'tomes / scrolls',
    searchTerm: 'tome',
    pattern: /\b(leather[- ]bound (?:book|tome)|ancient scroll|open tome|turning pages?)\b/i,
  },
  {
    id: 'incense_smoke',
    label: 'incense / smoke curls',
    searchTerm: 'smoke',
    pattern: /\b(incense|curls? of smoke|wisps? of smoke|smoke rises?)\b/i,
  },
  {
    id: 'settling_ripples',
    label: 'ripples settling on still water',
    searchTerm: 'ripple',
    pattern: /\bripples?\b[^.]{0,80}?\b(?:slow|fade|settle|smooth|calm|still|flatten|stop)\w*|\b(?:water|pool|surface)\b[^.]{0,60}?\b(?:smooths?|settles?|stills?|calms?|flattens?)\b/i,
    maxUses: 3,
  },
  {
    // A pool, mirror or screen that shows a different place: a crutch for carrying a beat from elsewhere.
    id: 'revealed_elsewhere',
    label: 'another place shown in a reflection, mirror or screen',
    searchTerm: 'reveal',
    pattern:
      /\b(?:surface|reflections?|reflecting pool|mirror|screen|backdrop|basin|puddle)\b[^.]{0,40}?\b(?:reveal(?:s|ing)?|shifts? to reveal|catch(?:es|ing)? the image of)\b|\breveal(?:s|ing)?\s+(?:a|an)\s+[^.]{0,40}?\breflection\b|\bcatch(?:es|ing)? the image of\b/i,
    maxUses: 3,
  },
];

function stemCameraVerb(matchText: string): string {
  const firstWord = matchText.toLowerCase().trim().split(/\s+/)[0] || '';
  if (firstWord === 'panning') return 'pan';
  if (firstWord === 'pulling') return 'pull';
  if (firstWord === 'dollies') return 'dolly';
  if (firstWord.endsWith('ing')) {
    const stripped = firstWord.slice(0, -3);
    if (stripped.length >= 2 && stripped[stripped.length - 1] === stripped[stripped.length - 2]) {
      return stripped.slice(0, -1);
    }
    return stripped;
  }
  if (firstWord.endsWith('es')) {
    const base = firstWord.slice(0, -2);
    if (base === 'cr' || base === 'glid' || base === 'cran') return firstWord.slice(0, -1);
    if (firstWord === 'pushes') return 'push';
    return firstWord.slice(0, -1);
  }
  if (firstWord.endsWith('s')) return firstWord.slice(0, -1);
  return firstWord;
}

// Words that put a move in the camera's hands when they come right before it: "a slow push in",
// "a subtle tilt upward". An object's motion has a noun there instead: "the vessels tilt", "the left pan".
const CAMERA_MOVE_LEAD_WORDS = new Set([
  'a', 'an', 'slow', 'slowly', 'gentle', 'gently', 'steady', 'steadily', 'subtle', 'subtly', 'smooth',
  'smoothly', 'lateral', 'single', 'quick', 'brief', 'deliberate', 'gradual', 'gradually', 'soft', 'softly',
  'sweeping', 'long', 'final', 'careful', 'measured', 'continuous', 'then', 'and', 'handheld', 'graceful',
  'unhurried', 'leisurely', 'languid', 'tracking', 'upward', 'downward',
]);

/** Whether a camera-move phrase the regex found is the camera moving, not an object ("vessels tilt", "the left pan"). */
function isCameraMove(text: string, matchIndex: number, matchText: string): boolean {
  const after = text.slice(matchIndex + matchText.length, matchIndex + matchText.length + 8).toLowerCase();
  if (/^\s+shot\b/.test(after)) return true; // "a tracking shot"
  const clause = text.slice(0, matchIndex).split(/[.;:!?]/).pop() ?? '';
  if (!clause.trim()) return true; // opens its sentence: "Tilting upward, ..."
  if (/,\s*$/.test(clause) && /ing\b/i.test(matchText.split(/\s+/)[0])) return true; // "..., pushing in slowly"
  const prevWords = clause.toLowerCase().match(/[a-z'-]+/g) ?? [];
  if (prevWords.slice(-4).includes('camera')) return true; // "the camera slowly tilts"
  const prev = prevWords[prevWords.length - 1] ?? '';
  return CAMERA_MOVE_LEAD_WORDS.has(prev);
}

// Something seen beyond or through a window or glass: a second place inside a one-place clip.
const RE_WINDOW_VIEW =
  /\b(?:beyond|outside) the (?:[\w-]+ ){0,2}(?:glass|windows?|windshield|windscreen|windowpanes?|panes?)\b|\bthrough the (?:[\w-]+ ){0,2}(?:glass|windows?|windshield|windscreen|windowpanes?),? (?:a|an|distant|far)\b/i;

// Numbers above three ("twelve crows", "ten sunbeams"): video models don't keep exact counts.
// "articulated hands", "a jointed arm": the video model draws a robot.
const RE_MECHANICAL_BODY =
  /\b(?:articulated|jointed|hinged)\s+(?:silhouette\s+|paper\s+|cut-paper\s+)?(?:hands?|palms?|fingers?|arms?|limbs?|wrists?|elbows?|legs?|body|bodies)\b/i;

const RE_EXACT_COUNT =
  /\b(four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|[4-9]|[1-9]\d)\s+(?:[a-z-]+\s+){0,3}?[a-z]+s\b/i;

/** Phrases that just count a duration or an age, not things on screen: "four seconds", "five years old". */
const RE_COUNT_NOT_OBJECTS = /\b(?:seconds|minutes|hours|days|weeks|months|years|decades|centuries|times|steps? apart)\b/i;

/** The first exact count above three of things on screen ("twelve carved stone markers"), if any. */
export function exactCountIn(text: string): string | undefined {
  const match = text.match(RE_EXACT_COUNT);
  return match && !RE_COUNT_NOT_OBJECTS.test(match[0]) ? match[0] : undefined;
}

export function issues(prompt: string, seconds: number): ClipIssue[] {
  const result: ClipIssue[] = [];
  const trimmed = (prompt || '').trim();

  if (!trimmed) {
    return [{ rule: 'missing', severity: 'error', message: 'Prompt is empty.' }];
  }

  if (RE_QUOTES.test(trimmed)) {
    result.push({
      rule: 'quotation_marks',
      severity: 'error',
      message: 'Remove quotation marks from the prompt.',
    });
  }

  const cutMatch = trimmed.match(RE_CUT);
  if (cutMatch) {
    result.push({
      rule: 'cut',
      severity: 'error',
      message: `Avoid cuts or transitions ("${cutMatch[0]}"); describe one continuous shot.`,
    });
  }

  const textMatch = trimmed.match(RE_ON_SCREEN_TEXT);
  if (textMatch) {
    result.push({
      rule: 'on_screen_text',
      severity: 'error',
      message: `Avoid readable text or inscriptions ("${textMatch[0]}").`,
    });
  }

  const tagMatch = trimmed.match(RE_TAG_FORMAT);
  if (tagMatch) {
    result.push({
      rule: 'tag_format',
      severity: 'error',
      message: `Write LTX 2.5 prompts as flowing prose without label headers ("${tagMatch[1]}:").`,
    });
  }

  const buzzMatch = trimmed.match(RE_BUZZWORDS);
  if (buzzMatch) {
    result.push({
      rule: 'buzzwords',
      severity: 'error',
      message: `Remove AI quality buzzword ("${buzzMatch[0]}"); describe concrete light and motion instead.`,
    });
  }

  const screen = screenContentIn(trimmed);
  if (screen) {
    result.push({
      rule: 'screen_content',
      severity: 'error',
      message: `puts content on a screen ("${screen}"), which the video model draws as garbled text and icons; show the screen only as light (a cool glow, a dark pane) and let the person's face and hands carry the feeling.`,
    });
  }

  // The models draw the word: an "emblem ground" or "a figure on an emblem plate" comes back as a crest.
  const emblem = trimmed.match(/\bemblem(?:s|atic)?\b/i);
  if (emblem) {
    result.push({
      rule: 'emblem_word',
      severity: 'warning',
      message: `says "${emblem[0]}", which the image and video models draw as a crest or laurel wreath; describe the symbols themselves on the bare ground.`,
    });
  }

  // Speech check with 5-word non-human subject lookback for sound-like verbs
  const speechHits: string[] = [];
  RE_SPEECH.lastIndex = 0;
  let sm: RegExpExecArray | null;
  while ((sm = RE_SPEECH.exec(trimmed)) !== null) {
    const matchedWord = sm[0].toLowerCase();
    if (SOUND_LIKE_VERBS.has(matchedWord)) {
      const before = trimmed.slice(0, sm.index).trim();
      const prevWords = before.split(/\s+/).filter(Boolean).slice(-5).join(' ');
      if (RE_NON_HUMAN_SUBJECT.test(prevWords)) {
        continue;
      }
    }
    speechHits.push(sm[0]);
  }
  if (speechHits.length > 0) {
    result.push({
      rule: 'speech',
      severity: 'error',
      message: `People act in silence; remove speech wording ("${speechHits[0]}").`,
    });
  }

  const metaMatch = trimmed.match(RE_META);
  if (metaMatch) {
    result.push({
      rule: 'meta',
      severity: 'error',
      message: `Describe only what is in this shot; remove film/structure wording ("${metaMatch[0]}").`,
    });
  }

  // Abstract check: 2+ distinct => error, 1 => warning
  const abstractSet = new Set<string>();
  RE_ABSTRACT.lastIndex = 0;
  let am: RegExpExecArray | null;
  while ((am = RE_ABSTRACT.exec(trimmed)) !== null) {
    abstractSet.add(am[0].toLowerCase());
  }
  if (abstractSet.size >= 2) {
    result.push({
      rule: 'abstract',
      severity: 'error',
      message: `Too many unfilmable abstract terms (${Array.from(abstractSet).join(', ')}); use physical metaphors or concrete surreal details.`,
    });
  } else if (abstractSet.size === 1) {
    result.push({
      rule: 'abstract',
      severity: 'warning',
      message: `Abstract term ("${Array.from(abstractSet)[0]}"); prefer a concrete physical metaphor.`,
    });
  }

  // Static check: 2+ matches => error, 1 => warning
  const staticMatches: string[] = [];
  RE_STATIC.lastIndex = 0;
  let stm: RegExpExecArray | null;
  while ((stm = RE_STATIC.exec(trimmed)) !== null) {
    staticMatches.push(stm[0].toLowerCase());
  }
  if (staticMatches.length >= 2) {
    result.push({
      rule: 'static',
      severity: 'error',
      message: `Multiple static descriptions (${staticMatches.slice(0, 3).join(', ')}); add visible movement.`,
    });
  } else if (staticMatches.length === 1) {
    result.push({
      rule: 'static',
      severity: 'warning',
      message: `Static wording ("${staticMatches[0]}"); make sure clear motion is present.`,
    });
  }

  // Camera moves check: 2+ distinct stemmed moves => error
  const moveStems = new Set<string>();
  const moveLabels: string[] = [];
  RE_CAMERA_MOVES.lastIndex = 0;
  let cm: RegExpExecArray | null;
  while ((cm = RE_CAMERA_MOVES.exec(trimmed)) !== null) {
    if (!isCameraMove(trimmed, cm.index, cm[0])) continue;
    const stem = stemCameraVerb(cm[0]);
    if (!moveStems.has(stem)) {
      moveStems.add(stem);
      moveLabels.push(cm[0]);
    }
  }
  if (moveStems.size >= 2) {
    result.push({
      rule: 'camera_moves',
      severity: 'error',
      message: `Use at most one camera move per clip (found ${moveLabels.join(' and ')}).`,
    });
  }

  const windowMatch = trimmed.match(RE_WINDOW_VIEW);
  if (windowMatch) {
    result.push({
      rule: 'window_view',
      severity: 'warning',
      message: `Shows something through a window or glass ("${windowMatch[0]}"); keep the clip in its one setting.`,
    });
  }

  const bodyMatch = trimmed.match(RE_MECHANICAL_BODY);
  if (bodyMatch) {
    result.push({
      rule: 'mechanical_body',
      severity: 'error',
      message: `"${bodyMatch[0]}" reads as a robot; write a hand, a silhouette hand, her fingers.`,
    });
  }

  const countMatch = exactCountIn(trimmed);
  if (countMatch) {
    result.push({
      rule: 'exact_count',
      severity: 'error',
      message: `Video models don't keep exact counts ("${countMatch}"); write "a flock", "a row", "a scatter", or show three or fewer.`,
    });
  }

  // Length check
  const words = countWords(trimmed);
  const target = targetWords(seconds);
  if (words > 1.6 * target) {
    result.push({
      rule: 'too_long',
      severity: 'error',
      message: `Too long (${words} words vs ~${target} target); trim to fit ${seconds.toFixed(1)} s.`,
    });
  } else if (words > 1.25 * target) {
    result.push({
      rule: 'long',
      severity: 'warning',
      message: `Slightly long (${words} words vs ~${target} target).`,
    });
  } else if (words < 0.5 * target) {
    result.push({
      rule: 'too_thin',
      severity: 'warning',
      message: `Very brief (${words} words vs ~${target} target).`,
    });
  }

  return result;
}

function extractWords(text: string): string[] {
  return text.toLowerCase().match(/[a-z']+/g) ?? [];
}

function buildShingles(text: string): Set<string> {
  const words = extractWords(text);
  const shingles = new Set<string>();
  for (let i = 0; i <= words.length - 3; i++) {
    shingles.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  }
  return shingles;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A character's tag written out more than once in one prompt ("the strategist, early thirties, sleek bob...
 * ... the strategist, early thirties, sleek bob..."): after the first mention, a pronoun reads better and
 * leaves the words for motion.
 */
export function repeatedTagIssues(prompt: string, characters: TreatmentCharacter[]): ClipIssue[] {
  const result: ClipIssue[] = [];
  for (const c of characters) {
    const tag = (c.tag || '').trim().replace(/^(?:the|a|an)\s+/i, '');
    if (countWords(tag) < 3) continue;
    const hits = prompt.match(new RegExp(`\\b${escapeRegExp(tag)}\\b`, 'gi'))?.length ?? 0;
    if (hits > 1) {
      result.push({
        rule: 'repeated_tag',
        severity: 'warning',
        message: `${c.name}'s full tag appears ${hits} times; name them once, then use he, she, they or a short form.`,
      });
    }
  }
  return result;
}

const PRONOUN_FORMS: Record<'he' | 'she' | 'they', RegExp> = {
  he: /\b(?:he|him|his|himself)\b/i,
  she: /\b(?:she|her|hers|herself)\b/i,
  they: /\b(?:they|them|their|theirs|themselves|themself)\b/i,
};

/**
 * A character called by another pronoun than the treatment gives them ("the student... his cloak" in one clip,
 * "their cloak" in the next). Checked only where the prompt names one character by tag, so the pronouns are
 * theirs; "they" is caught only as "their" before a word of the tag (their cloak), since it often means things.
 */
export function pronounIssues(prompt: string, characters: TreatmentCharacter[]): ClipIssue[] {
  const lower = prompt.toLowerCase();
  const named = characters.filter((c) => {
    const tag = (c.tag || '').trim().replace(/^(?:the|a|an)\s+/i, '').toLowerCase();
    return tag.length > 0 && lower.includes(tag);
  });
  if (named.length !== 1 || !named[0].pronoun) return [];
  const c = named[0];
  const own = c.pronoun!;
  const tagWords = (c.tag.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length >= 4 && w !== 'with');
  const wrong = (['he', 'she', 'they'] as const).find((p) => {
    if (p === own) return false;
    if (p !== 'they') return PRONOUN_FORMS[p].test(prompt);
    return tagWords.some((w) => new RegExp(`\\btheir\\s+(?:[a-z-]+\\s+)?${w}\\b`, 'i').test(prompt));
  });
  if (!wrong) return [];
  return [
    {
      rule: 'pronoun',
      severity: 'warning',
      message: `${c.name} is "${own}" in this treatment, but the prompt says "${wrong}"; keep one pronoun across clips.`,
    },
  ];
}

/**
 * A prompt that copies a location's description ("a long graduated stone causeway suspended across a
 * star-punctured void") instead of naming the place in a few words: the same words in every clip there make
 * the clips read alike, and with a reference picture they say nothing the picture does not. Six words in a
 * row from the description, three of them long words other than colours, count.
 */
const COLOUR_WORDS = new Set(
  'amber saffron indigo teal slate gold golden cream parchment burnt muted glowing warm cool cold deep black white crimson ember blue grey gray silver brass'.split(' ')
);

export function recitedSettingIssues(prompt: string, locations: TreatmentLocation[], runLength = 6): ClipIssue[] {
  const text = ` ${extractWords(prompt).join(' ')} `;
  for (const l of locations) {
    const words = extractWords(l.description || '');
    for (let i = 0; i + runLength <= words.length; i++) {
      const run = words.slice(i, i + runLength);
      // Naming a thing ("a long conference table") or a colour pair is fine; a clause of the description is not.
      if (run.filter((w) => w.length >= 5 && !COLOUR_WORDS.has(w)).length < 3) continue;
      const phrase = run.join(' ');
      if (text.includes(` ${phrase} `)) {
        return [
          {
            rule: 'recited_setting',
            severity: 'warning',
            message: `copies the description of ${l.name} ("${phrase}"); name the place in a few words of your own.`,
          },
        ];
      }
    }
  }
  return [];
}

/**
 * A location's name written into a prompt ("the Starfield Observatory"): the video model has never heard of
 * it, so those words draw nothing. Names of two words or more, with their capitals.
 */
export function locationNameIssues(prompt: string, locations: TreatmentLocation[]): ClipIssue[] {
  for (const l of locations) {
    const name = (l.name || '').trim().replace(/^the\s+/i, '');
    if (name.split(/\s+/).length < 2 || !/[A-Z]/.test(name)) continue;
    const pattern = new RegExp(`(^|[^A-Za-z])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`);
    if (pattern.test(prompt)) {
      return [
        {
          rule: 'location_name',
          severity: 'warning',
          message: `Describe the place instead of naming it ("${name}"): the video model does not know the treatment's names.`,
        },
      ];
    }
  }
  return [];
}

/**
 * The look's own wording for its light and texture ("rear-projected", "translucent screens", "paper grain") in a
 * prompt written for reference pictures: the pictures carry the medium, and the same clause in every prompt
 * makes the clips read alike. Hyphenated words of those lines, and pairs of their long words, count.
 */
const LOOK_COMMON = new Set(
  'black white colour color colours colors through creates create sharp strong soft light lights shadow shadows silhouette silhouettes subtle crisp gentle bright'.split(' ')
);

export function lookPhrases(look: TreatmentLook | undefined): string[] {
  if (!look) return [];
  const phrases = new Set<string>();
  for (const line of [look.light, look.texture]) {
    const words = (line || '').toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (w.includes('-') && w.length >= 8) phrases.add(w);
      const next = words[i + 1];
      if (!next) continue;
      if (w.length >= 5 && next.length >= 5 && !LOOK_COMMON.has(w) && !LOOK_COMMON.has(next) && !COLOUR_WORDS.has(w) && !COLOUR_WORDS.has(next)) {
        phrases.add(`${w} ${next}`);
      }
    }
  }
  return [...phrases];
}

export function lookWordIssues(prompt: string, look: TreatmentLook | undefined): ClipIssue[] {
  const lower = ` ${prompt.toLowerCase().replace(/[^a-z-]+/g, ' ')} `;
  const hit = lookPhrases(look).find((p) => lower.includes(` ${p} `));
  if (!hit) return [];
  return [
    {
      rule: 'look_words',
      severity: 'error',
      message: `repeats the look's own wording ("${hit}"); the reference pictures carry the light and texture, so say where the light comes from in plain words of your own.`,
    },
  ];
}

const RE_FOREIGN_WATER =
  /\b(tides?|tidal|surf|floodwaters?|flood of water|rain|raining|rainfall|raindrops?|downpour|drizzle|snow|snowfall|snowflakes?|sleet|puddles?|waves?(?! (?:of|her|his|their|a|one) )(?!\s+(?:hand|goodbye)))\b(?!-)/i;
const RE_WATER_HERE =
  /\b(sea|seas|ocean|tide|tides|wave|waves|surf|shore|coast|coastal|beach|river|lake|pond|pool|water|waters|rain|rainy|storm|stormy|flood|snow|snowy|stream|harbou?r|reef|swell|swells|lagoon|waterfall|fountain|wet|drizzle|sleet|weather|puddles?|cliffs?|boat|ship)\b/i;

/**
 * Water or weather brought into a symbolic setting that has none, in its description or in what the clip's own
 * beats and narration show (an amber tide across the library floor, light surging "like rising tides"): the
 * writer acting out a figure of speech. Light that floods a room is fine; a story place has its own weather.
 */
export function foreignElementIssues(prompt: string, settingDescription: string, story: string): ClipIssue[] {
  if (!settingDescription.trim() || RE_WATER_HERE.test(settingDescription) || RE_WATER_HERE.test(story)) return [];
  // Heat shimmering "in waves" is not water.
  const m = prompt.replace(/\b(?:shimmering|heat|rippling|measured|gentle|soft)\s+waves\b/gi, ' ').match(RE_FOREIGN_WATER);
  if (!m) return [];
  return [
    {
      rule: 'foreign_element',
      severity: 'warning',
      message: `brings "${m[0]}" into a setting whose description and beats have no water or weather; carry the idea with what is there, and never act out a figure of speech.`,
    },
  ];
}

// A story's fact and what contradicts it on screen.
const STORY_FACT_CONFLICTS: Array<{ fact: RegExp; shown: RegExp; label: string }> = [
  {
    fact: /\b(?:cold|cooled|lukewarm|gone cold)\b[^.;]{0,20}\b(?:coffee|tea|cup|mug|drink)\b|\b(?:coffee|tea|cup|mug|drink)\b[^.;]{0,20}\b(?:cold|gone cold|cooled)\b/i,
    shown: /\b(?:steam|steaming|steams|steamy|piping hot|hot (?:coffee|tea|drink))\b/i,
    label: 'the drink is cold, so it does not steam',
  },
  {
    fact: /\b(?:unlit|extinguished|snuffed|blown out)\b[^.;]{0,20}\b(?:candles?|lamps?|lanterns?)\b/i,
    shown: /\b(?:flickers?|flickering|flames?|candlelight)\b/i,
    label: 'the light is out, so no flame flickers',
  },
];

/** A thing the story keeps swinging ("charm still swinging") shown at rest. */
function stoppedThing(prompt: string, story: string): string | undefined {
  for (const m of story.matchAll(/\b([a-z-]+) still swinging\b/gi)) {
    const noun = escapeRegExp(m[1]);
    const still = new RegExp(
      `\\b${noun}s?\\b[^.]{0,40}?\\b(?:hangs? (?:still|motionless|limp)|motionless|unmoving|at rest|has stopped|stops? (?:swinging|moving))\\b|\\b(?:motionless|unmoving)\\s+(?:[a-z-]+\\s+){0,2}${noun}\\b`,
      'i'
    );
    if (still.test(prompt)) return m[1];
  }
  return undefined;
}

/** A prompt that contradicts a fact the story has set (steam from coffee the narration calls cold). */
export function storyFactIssues(prompt: string, story: string): ClipIssue[] {
  if (!story.trim()) return [];
  const stopped = stoppedThing(prompt, story);
  if (stopped) {
    return [
      {
        rule: 'story_fact',
        severity: 'warning',
        message: `contradicts the story (the ${stopped} is still swinging, so it does not hang still); keep the story's details as the narration and images give them.`,
      },
    ];
  }
  const hit = STORY_FACT_CONFLICTS.find((c) => c.fact.test(story) && c.shown.test(prompt));
  if (!hit) return [];
  return [
    {
      rule: 'story_fact',
      severity: 'warning',
      message: `contradicts the story (${hit.label}); keep the story's details as the narration and images give them.`,
    },
  ];
}

const RE_DAY_LIGHT =
  /\b(?:(?:dawn|sunrise|morning|afternoon|midday|noon)\s+(?:[a-z-]+\s+)?(?:light|glow|sun|sunlight|sky|rays)|daylight|sunlight|sunshine)\b/i;
const RE_NIGHT_LIGHT = /\b(?:starfield|starlit|starry|moonlight|moonlit|night sky|midnight|twilight)\b/i;
const RE_OVERHEAD =
  /\b(?:overhead (?:view|shot|angle|frame|perspective)|top-down|top down|bird's-eye|birds-eye|looking (?:straight |directly )?down from (?:directly )?above)\b/i;
const RE_HORIZON = /\b(?:horizon|skyline)\b/i;

/**
 * One light per shot (dawn light spreading under a twilight starfield), and a view that can see what it
 * describes (a top-down shot shows no horizon).
 */
export function lightAndViewIssues(prompt: string): ClipIssue[] {
  const result: ClipIssue[] = [];
  const day = prompt.match(RE_DAY_LIGHT);
  const night = prompt.match(RE_NIGHT_LIGHT);
  if (day && night) {
    result.push({
      rule: 'mixed_light',
      severity: 'warning',
      message: `mixes "${day[0]}" with "${night[0]}" in one shot; keep one time of day and its light.`,
    });
  }
  const overhead = prompt.match(RE_OVERHEAD);
  const horizon = prompt.match(RE_HORIZON);
  if (overhead && horizon) {
    result.push({
      rule: 'view_conflict',
      severity: 'warning',
      message: `a "${overhead[0]}" view cannot show the ${horizon[0]}; change the angle or leave the ${horizon[0]} out.`,
    });
  }
  return result;
}

// Someone absent, named anyway ("no figure stands on the ledge", "the empty driver's seat").
const RE_ABSENT_FIGURE =
  /\b(?:no (?:figure|one|person|people|body|silhouette)s?\b(?! of)|nobody|no-one|without (?:a|any) (?:figure|person)|empty (?:[a-z'-]+ )?(?:driver's seat|seat|ledge|chair|chairs|stool|bench|balcony|walkway|stairs?|steps|throne|desk))\b/i;

/**
 * A prompt that names who is not in the shot ("No figure stands on the stone ledge", "the empty driver's
 * seat"): the video model reads the figure or the seat, and the negation is easily lost. The passenger seat
 * Lena sets her phone on is empty in the story, so it does not count.
 */
export function absentFigureIssues(prompt: string): ClipIssue[] {
  const m = prompt.replace(/\bempty passenger seat\b/gi, 'passenger seat').match(RE_ABSENT_FIGURE);
  if (!m) return [];
  return [
    {
      rule: 'absent_figure',
      severity: 'warning',
      message: `names someone who is not there ("${m[0]}"); leave them out without mentioning them and describe only what is in the shot.`,
    },
  ];
}

// Someone a shot brings in on its own: a lone figure, a scholar at the far edge, an unseen presence moving things.
const RE_STRANGER = new RegExp(
  [
    "\\b(?:a|an|the|one|two|three|several|some|another)\\s+(?:[a-z'-]+\\s+){0,3}?(?:figures?|person|man|woman|men|women|strangers?|scholars?|monks?|pilgrims?|travell?ers?|wanderers?|onlookers?|passers?-?by|passer-?by|silhouette of (?:a|an|the) (?:[a-z'-]+\\s+){0,3}?(?:figure|person|man|woman|scholar|monk))\\b",
    '\\b(?:someone|somebody)\\b',
    '\\b(?:unseen|invisible|ghostly) (?:presence|hands?|figures?)\\b',
  ].join('|'),
  'gi'
);
// Words before a match that make it no person: a statue's figure, a figure of eight, a negation.
const RE_NOT_A_PERSON_BEFORE = /\b(?:no|not|without|never|nor)\s+(?:a\s+|any\s+|a\s+single\s+|one\s+)?$|\b(?:carved|stone|bronze|marble|wooden|clay|painted|sculpted|statue|geometric|golden|gilded|porcelain|chess|cardboard)\s+(?:[a-z'-]+\s+){0,1}$/i;

/** Whether a prompt names one of the cast: by tag, by name, or by ID. */
function namesCharacter(text: string, characters: TreatmentCharacter[]): boolean {
  const lower = text.toLowerCase();
  return characters.some((c) => {
    const tag = (c.tag || '').trim().toLowerCase();
    if (tag && lower.includes(tag)) return true;
    if (c.id && new RegExp(`\\b${escapeRegExp(c.id)}\\b`).test(text)) return true;
    const name = (c.name || '').trim();
    return Boolean(name) && new RegExp(`\\b${escapeRegExp(name)}\\b`, 'i').test(text);
  });
}

/**
 * A shot with none of the cast that brings someone in anyway ("a tiny silhouette of a solitary cloaked scholar",
 * "an unseen presence lets the cylinder settle"): the video model draws a stranger the story never has. A shot of the
 * cast may call them a figure or a silhouette, so only a shot naming none of them counts.
 */
export function strangerIssues(prompt: string, characters: TreatmentCharacter[]): ClipIssue[] {
  // Without a cast (no treatment) the prompts place whoever they need.
  if (characters.length === 0 || namesCharacter(prompt, characters)) return [];
  for (const m of prompt.matchAll(RE_STRANGER)) {
    const before = prompt.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
    if (RE_NOT_A_PERSON_BEFORE.test(before)) continue;
    // "a carved stone figure" is a statue.
    if (/figures?$/i.test(m[0]) && /\b(?:carved|stone|bronze|marble|statue|geometric|wooden|clay)\b/i.test(m[0])) continue;
    return [
      {
        rule: 'stranger',
        severity: 'error',
        message: `brings in someone the story does not have ("${m[0].trim()}"); this shot has none of the cast, so show no person at all (only hands, where the image names them).`,
      },
    ];
  }
  return [];
}

// Words that make a frame show a person rather than only their things: a person noun, or a pronoun.
const RE_PERSON_WORD =
  /\b(?:man|men|woman|women|boy|girl|child|kid|teen(?:ager)?|youth|guy|lady|gentleman|elder|person|figure|student|scholar|monk|priest|sage|teacher|worker|mother|father|grand(?:mother|father)|daughter|son)\b/i;
const TAG_FILLER = new Set(['with', 'from', 'into', 'over', 'under', 'wearing', 'wears', 'their', 'that', 'this', 'young', 'older']);
// Words before the person in a tag ("the young man in..."), skipped to find what the tag calls them.
const TAG_LEAD = new Set(['the', 'a', 'an', 'young', 'old', 'older', 'elderly', 'tall', 'short', 'small', 'little', 'lanky', 'quiet', 'bearded']);

/** What a tag calls its person ("the young man in the ochre knit sweater" -> "man", "the elder in..." -> "elder"). */
function tagHead(tag: string): string | undefined {
  return (tag.toLowerCase().match(/[a-z-]+/g) ?? []).find((w) => !TAG_LEAD.has(w));
}

/**
 * Whether a first frame shows a character in person: by tag, name or ID, by the tag's own word for them ("the
 * elder"), or by most of the tag's words together with a word for a person ("the young man's ochre sweater", "his shoulders"). The tag's clothes alone are not
 * them: "a fold of ochre knit fabric caught on the rocks" draws the sweater lying there with nobody in it.
 */
export function frameShowsCharacter(frame: string, character: TreatmentCharacter): boolean {
  if (namesCharacter(frame, [character])) return true;
  // The tag cut short to its person: "the elder stands beside the water".
  const head = tagHead(character.tag || '');
  if (head && head.length >= 3 && new RegExp(`\\bthe (?:[a-z-]+ )?${escapeRegExp(head)}\\b`, 'i').test(frame)) return true;
  const frameWords = new Set(frame.toLowerCase().match(/[a-z]+/g) ?? []);
  const tagWords = Array.from(new Set((character.tag || '').toLowerCase().match(/[a-z]+/g) ?? [])).filter(
    (w) => w.length >= 4 && !TAG_FILLER.has(w)
  );
  const share = tagWords.length > 0 ? tagWords.filter((w) => frameWords.has(w)).length / tagWords.length : 0;
  if (share < 0.5) return false;
  const pronoun = character.pronoun ? PRONOUN_FORMS[character.pronoun] : undefined;
  return RE_PERSON_WORD.test(frame) || Boolean(pronoun?.test(frame));
}

/**
 * A first frame that gets a character's reference picture but never places them in its still. The image model
 * then draws them somewhere the still never put them, or draws only their clothes: a sweater lying empty on the
 * rocks, and the clip starts on it.
 */
export function frameCastIssues(frame: string, cast: TreatmentCharacter[]): ClipIssue[] {
  const text = (frame || '').trim();
  if (!text) return [];
  const missing = cast.filter((c) => !frameShowsCharacter(text, c));
  if (missing.length === 0) return [];
  const one = missing.length === 1;
  const who = missing.map((c) => `${c.name} (${c.tag.trim()})`).join(' and ');
  return [
    {
      rule: 'frame_cast_missing',
      severity: 'error',
      message: `first frame: the shot includes ${who}, but the still never places ${one ? 'them' : 'any of them'}; name ${one ? 'them' : 'each'} by tag where they stand in the frame, or leave ${one ? 'them' : 'them all'} out of the whole shot.`,
    },
  ];
}

// A first frame is one instant: a camera move, a "then" or a sound belongs to the motion prompt.
const RE_FRAME_MOTION =
  /\b(?:push(?:es|ing)? in|pull(?:s|ing)? back|zoom(?:s|ing)?|dolly|dollies|cranes? up|camera (?:moves|glides|drifts|pushes|pulls|pans|tilts|tracks|holds|follows|rises|sweeps)|(?:slowly|gradually) (?:pans|tilts|tracks)|then|begins? to|starts? to|gradually|audio:)/i;
const FRAME_SKIP = new Set(['missing', 'static', 'too_thin', 'too_long', 'long', 'camera_moves']);

/**
 * Problems of a clip's first frame, a still picture: the prompt's rules that suit a still (no location names,
 * counts, quality words or absent people), plus no motion and a length that places everyone.
 */
export function frameIssues(
  frame: string,
  seconds: number,
  opts: { fixedStyle?: boolean; locations?: TreatmentLocation[]; look?: TreatmentLook; forReferences?: boolean; facts?: string; characters?: TreatmentCharacter[] } = {}
): ClipIssue[] {
  const text = (frame || '').trim();
  if (!text) {
    return [{ rule: 'frame_missing', severity: 'error', message: 'first frame: missing; write the still picture the clip opens on.' }];
  }
  const found: ClipIssue[] = [
    ...issues(text, seconds).filter((i) => !FRAME_SKIP.has(i.rule)),
    ...locationNameIssues(text, opts.locations || []),
    ...absentFigureIssues(text),
    ...(opts.characters ? strangerIssues(text, opts.characters) : []),
    ...lightAndViewIssues(text),
    ...(opts.forReferences ? lookWordIssues(text, opts.look) : []),
    ...(opts.facts ? storyFactIssues(text, opts.facts) : []),
  ];
  if (opts.fixedStyle) {
    const styleMatch = text.match(RE_STYLE_WORDS);
    if (styleMatch) found.push({ rule: 'style_words', severity: 'error', message: `Style is fixed; do not name style words ("${styleMatch[0]}").` });
  }
  const motion = text.match(RE_FRAME_MOTION);
  if (motion) {
    found.push({ rule: 'motion', severity: 'error', message: `is one still instant, but says "${motion[0]}"; move that to the motion prompt.` });
  }
  const words = extractWords(text).length;
  if (words < 40 || words > 140) {
    found.push({ rule: 'length', severity: 'warning', message: `${words} words; about 80 places every person and fixed thing.` });
  }
  return found.map((i) =>
    i.rule.startsWith('frame_') ? i : { ...i, rule: `frame_${i.rule}`, message: `first frame: ${i.message}` }
  );
}

/** What the checker knows of a clip beyond its prompt: its setting and what its own lines say. */
export interface ClipCheckContext {
  /** The clip's setting, or undefined for an open backdrop or no treatment. */
  setting?: TreatmentLocation;
  /** The clip's narration and the images of its lines set in its setting. */
  story: string;
  /** The facts the story has set in this setting so far ("cold coffee"). */
  facts: string[];
  /** The characters the storyboard gives this clip a reference picture of, when a treatment says who is who. */
  cast?: TreatmentCharacter[];
}

export interface CheckContext {
  look?: TreatmentLook;
  clipContext?: (clip: ClipRecord) => ClipCheckContext | undefined;
}

export function checkSceneClips(
  sceneClips: ClipRecord[],
  styleFixed: string,
  characters: TreatmentCharacter[] = [],
  locations: TreatmentLocation[] = [],
  context: CheckContext = {}
): Map<number, ClipIssue[]> {
  const result = new Map<number, ClipIssue[]>();
  const hasFixedStyle = Boolean(styleFixed && styleFixed.trim().length > 0);
  const storyClips = sceneClips.filter((c) => c.source !== 'brand');

  const shinglesByClip = new Map<number, Set<string>>();
  const openingByClip = new Map<number, string>();

  for (const clip of sceneClips) {
    if (clip.source === 'brand') {
      result.set(clip.index, []);
    }
  }

  for (let i = 0; i < storyClips.length; i++) {
    const clip = storyClips[i];
    const clipIssues = issues(clip.prompt, clip.actualSeconds);
    const trimmed = clip.prompt.trim();

    if (trimmed) {
      clipIssues.push(...repeatedTagIssues(trimmed, characters));
      clipIssues.push(...locationNameIssues(trimmed, locations));
      clipIssues.push(...pronounIssues(trimmed, characters));
      clipIssues.push(...recitedSettingIssues(trimmed, locations));
      clipIssues.push(...lightAndViewIssues(trimmed));
      clipIssues.push(...absentFigureIssues(trimmed));
      clipIssues.push(...strangerIssues(trimmed, characters));
      if (clip.writtenForReferences) clipIssues.push(...lookWordIssues(trimmed, context.look));
      const ctx = context.clipContext?.(clip);
      if (clip.writtenForFirstFrame) {
        clipIssues.push(
          ...frameIssues(clip.framePrompt || '', clip.actualSeconds, {
            fixedStyle: hasFixedStyle,
            locations,
            look: context.look,
            forReferences: clip.writtenForReferences,
            facts: ctx ? [ctx.story, ...ctx.facts].join('. ') : undefined,
            characters,
          }),
          ...(ctx?.cast ? frameCastIssues(clip.framePrompt || '', ctx.cast) : [])
        );
      }
      if (ctx) {
        if (ctx.setting?.kind === 'symbolic' || ctx.setting?.kind === 'emblem') {
          clipIssues.push(...foreignElementIssues(trimmed, ctx.setting?.description ?? '', ctx.story));
        }
        clipIssues.push(...storyFactIssues(trimmed, [ctx.story, ...ctx.facts].join('. ')));
      }
      // Only a scene's first shot establishes its place; later ones are inside it.
      if (i > 0 && /\bestablishing\b/i.test(trimmed)) {
        clipIssues.push({
          rule: 'establishing_mid_scene',
          severity: 'warning',
          message: 'calls a later shot of the scene "establishing"; only the scene\'s first clip establishes it, so frame this one on its subject.',
        });
      }

      // Fixed style words check
      if (hasFixedStyle) {
        const styleMatch = trimmed.match(RE_STYLE_WORDS);
        if (styleMatch) {
          clipIssues.push({
            rule: 'style_words',
            severity: 'error',
            message: `Style is fixed; do not name style words ("${styleMatch[0]}") inside the prompt.`,
          });
        }
      }

      const words = extractWords(trimmed);
      const opening = words.slice(0, 3).join(' ');
      openingByClip.set(clip.index, opening);

      // Same opening as previous consecutive clip in the scene
      if (i > 0 && words.length >= 3) {
        const prevClip = storyClips[i - 1];
        const prevOpening = openingByClip.get(prevClip.index);
        if (prevOpening && prevOpening === opening) {
          clipIssues.push({
            rule: 'same_opening',
            severity: 'error',
            message: `opens the same way as clip ${prevClip.index}; begin with something else`,
          });
        }
      }

      // Near duplicates (Jaccard >= 0.35 on 3-word shingles against any earlier clip in the scene)
      const shingles = buildShingles(trimmed);
      shinglesByClip.set(clip.index, shingles);
      if (shingles.size > 0) {
        for (let j = 0; j < i; j++) {
          const earlier = storyClips[j];
          const earlierShingles = shinglesByClip.get(earlier.index);
          if (earlierShingles && jaccard(shingles, earlierShingles) >= 0.35) {
            clipIssues.push({
              rule: 'near_duplicate',
              severity: 'error',
              message: `too similar to clip ${earlier.index}; change the shot size, angle and subject`,
            });
            break;
          }
        }
      }
    }

    result.set(clip.index, clipIssues);
  }

  return result;
}

export function analyzeVisualVariety(
  clips: ClipRecord[],
  excludeClipIndex?: number
): MotifUsageStat[] {
  const storyClips = clips.filter(
    (c) =>
      c.source !== 'brand' &&
      c.prompt.trim().length > 0 &&
      (excludeClipIndex === undefined || c.index !== excludeClipIndex)
  );
  const totalWritten = storyClips.length;
  if (totalWritten < 4) return [];

  // Allow 2 occurrences in small runs and up to 6 in very long videos before warning on excess
  const threshold = Math.min(7, Math.max(3, Math.ceil(totalWritten * 0.25)));

  const stats: MotifUsageStat[] = [];
  for (const rule of RUN_MOTIF_RULES) {
    const ruleThreshold = rule.maxUses ? Math.min(threshold, rule.maxUses) : threshold;
    const matchedIndices: number[] = [];
    for (const clip of storyClips) {
      if (rule.pattern.test(clip.prompt)) {
        matchedIndices.push(clip.index);
      }
    }
    if (matchedIndices.length >= 2) {
      stats.push({
        id: rule.id,
        label: rule.label,
        searchTerm: rule.searchTerm,
        count: matchedIndices.length,
        threshold: ruleThreshold,
        saturated: matchedIndices.length >= ruleThreshold,
        clipIndices: matchedIndices,
      });
    }
  }

  return stats.sort((a, b) => b.count - a.count);
}

const COMPOSITION_SKIP = new Set(
  'suspended standing seated hanging framing sitting rising looming towering glowing resting the a an and'.split(' ')
);
const SHOT_SIZES: Array<[RegExp, string]> = [
  [/\b(?:close|macro|tight)\b/, 'close'],
  [/\bmedium\b/, 'medium'],
  [/\b(?:wide|establishing|distant)\b/, 'wide'],
];

function subjectIn(prompt: string, plane: 'foreground' | 'midground'): string | undefined {
  const m = prompt.toLowerCase().match(new RegExp(`([a-z' -]{0,60}?)\\s+(?:in|framing|filling|dominating)\\s+the\\s+${plane}`));
  if (!m) return undefined;
  const words = (m[1].match(/[a-z]+/g) ?? []).filter((w) => !COMPOSITION_SKIP.has(w) && !w.endsWith('ly'));
  return words[words.length - 1];
}

/**
 * A prompt's composition: its shot size and what fills its foreground and midground ("wide", "arches",
 * "pendulum"), or undefined when it does not lay out both planes.
 */
export function compositionOf(prompt: string): { size?: string; front: string; middle: string } | undefined {
  const front = subjectIn(prompt, 'foreground');
  const middle = subjectIn(prompt, 'midground');
  if (!front || !middle) return undefined;
  const head = prompt.toLowerCase().slice(0, 80);
  const size = SHOT_SIZES.find(([re]) => re.test(head))?.[1];
  return { size, front, middle };
}

/**
 * Clips a few apart with the same composition: the same shot size and the same things in front and in the
 * middle (two wide shots of the stone arches before the pendulum). However differently the rest is worded,
 * they read as one shot played twice.
 */
export function sameCompositionIssues(clips: ClipRecord[], window = 4): Map<number, ClipIssue[]> {
  const story = clips.filter((c) => c.source !== 'brand' && c.prompt.trim());
  const comps = story.map((c) => compositionOf(c.prompt));
  const result = new Map<number, ClipIssue[]>();
  for (let i = 0; i < story.length; i++) {
    const a = comps[i];
    if (!a) continue;
    for (let j = Math.max(0, i - window); j < i; j++) {
      const b = comps[j];
      if (!b || a.size !== b.size || a.front !== b.front || a.middle !== b.middle) continue;
      result.set(story[i].index, [
        {
          rule: 'same_composition',
          severity: 'warning',
          message: `framed like clip ${story[j].index} (${a.size ? `${a.size}, ` : ''}${a.front} in front, ${a.middle} in the middle); change the shot size, angle or what fills the frame`,
        },
      ]);
      break;
    }
  }
  return result;
}

/**
 * Three-word openings used in more than about one clip in eight across the video ("A wide establishing ...",
 * eighteen times in 72): spread out, they pass the neighbour check but make the prompts read alike. The uses
 * past that share are flagged.
 */
export function openingOveruseIssues(clips: ClipRecord[]): Map<number, ClipIssue[]> {
  const story = clips.filter((c) => c.source !== 'brand' && c.prompt.trim());
  const allowed = Math.max(3, Math.floor(story.length / 8));
  const byOpening = new Map<string, ClipRecord[]>();
  for (const c of story) {
    const words = extractWords(c.prompt);
    if (words.length < 3) continue;
    const opening = words.slice(0, 3).join(' ');
    byOpening.set(opening, [...(byOpening.get(opening) ?? []), c]);
  }
  const result = new Map<number, ClipIssue[]>();
  for (const [opening, list] of byOpening) {
    if (list.length <= allowed) continue;
    for (const c of list.slice(allowed)) {
      result.set(c.index, [
        {
          rule: 'opening_overuse',
          severity: 'warning',
          message: `"${opening} …" opens ${list.length} prompts in this video; begin with the subject or the action instead.`,
        },
      ]);
    }
  }
  return result;
}

const RUN_RULES = new Set(['motif_overuse', 'same_composition', 'opening_overuse']);

export function overlayRunVarietyIssues(clips: ClipRecord[]): ClipRecord[] {
  const stats = analyzeVisualVariety(clips);
  const warningsByClip = new Map<number, ClipIssue[]>();
  for (const [clipIdx, list] of sameCompositionIssues(clips)) warningsByClip.set(clipIdx, [...list]);
  for (const [clipIdx, list] of openingOveruseIssues(clips)) {
    warningsByClip.set(clipIdx, [...(warningsByClip.get(clipIdx) ?? []), ...list]);
  }

  for (const stat of stats) {
    if (!stat.saturated) continue;
    // Keep the first (threshold - 1) uses clean; flag excess repetitions across the video
    const excessClipIndices = stat.clipIndices.slice(stat.threshold - 1);
    for (const clipIdx of excessClipIndices) {
      const list = warningsByClip.get(clipIdx) ?? [];
      list.push({
        rule: 'motif_overuse',
        severity: 'warning',
        message: `"${stat.label}" appears in ${stat.count} clips across this video; regenerate for fresher visual variety.`,
      });
      warningsByClip.set(clipIdx, list);
    }
  }

  return clips.map((clip) => {
    if (clip.source === 'brand') return clip;
    const baseIssues = clip.issues.filter((i) => !RUN_RULES.has(i.rule));
    const extra = warningsByClip.get(clip.index);
    if (!extra || extra.length === 0) {
      return baseIssues.length === clip.issues.length ? clip : { ...clip, issues: baseIssues };
    }
    return {
      ...clip,
      issues: [...baseIssues, ...extra],
    };
  });
}

export function formatFlagsSummary(clipIssues: ClipIssue[]): string {
  if (!clipIssues || clipIssues.length === 0) return '';
  const errors = clipIssues.filter((i) => i.severity === 'error').map((i) => i.rule);
  const warnings = clipIssues.filter((i) => i.severity === 'warning').map((i) => i.rule);
  const parts: string[] = [];
  if (errors.length > 0) {
    parts.push(`${errors.length} error: ${errors.join(',')}`);
  }
  if (warnings.length > 0) {
    parts.push(`${warnings.length} warning: ${warnings.join(',')}`);
  }
  return parts.join('; ');
}
