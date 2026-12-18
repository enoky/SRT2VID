import type {
  AppSettings,
  BrandingSettings,
  CreativeDirectionSettings,
  CutSettings,
  ExportSettings,
  FrameGridId,
  FrameGridSpec,
  LocationKind,
  MetaphorBoldness,
  ModelPresetInfo,
  ModelSettings,
  StoryboardSettings,
  StyleSettings,
  VisualWorldMode,
} from './types';

export const SETTINGS_SCHEMA_VERSION = 7;

/** Every kind of place, as Gemini may answer it. A record, so a kind added to LocationKind must be listed here too. */
const LOCATION_KIND_SET: Record<LocationKind, true> = { story: true, symbolic: true, emblem: true };
export const LOCATION_KINDS = Object.keys(LOCATION_KIND_SET) as LocationKind[];

export const FPS = 24;

// Frame grids follow WanGP's model definitions (frames_minimum / frames_steps / frames_offset).
// LTX-2: models/ltx2/ltx2_handler.py -> 8k+1, 17 minimum, 481 = WanGP's default sliding window.
// MiniMax H3: models/minimax_h3/minimax_h3_handler.py -> 17k+5, 107 minimum (4.46 s),
// capped at 362 frames (15.08 s) = the official 4-15 s window and WanGP's default H3 window.
export const FRAME_GRIDS: Record<FrameGridId, FrameGridSpec> = {
  ltx2: {
    id: 'ltx2',
    label: 'LTX 2.x',
    step: 8,
    offset: 1,
    minFrames: 17,
    maxFrames: 481,
    defaultModelType: 'ltx2_25_22B_distilled',
    modelFamilyPrefix: 'ltx2',
    resolutionStep: 64,
    promptName: 'LTX 2.5',
  },
  minimax_h3: {
    id: 'minimax_h3',
    label: 'MiniMax H3',
    step: 17,
    offset: 5,
    minFrames: 107,
    maxFrames: 362,
    defaultModelType: 'minimax_h3_fl2va',
    modelFamilyPrefix: 'minimax_h3',
    resolutionStep: 32,
    promptName: 'MiniMax H3',
  },
};

export const DEFAULT_FRAME_GRID: FrameGridId = 'ltx2';

/**
 * The planners' and the shot writer's instructions name the video model that renders the clips. They are written
 * for the default grid's model; a run on another grid gets the same instructions naming its own model, so a
 * MiniMax H3 run is never told it writes for LTX.
 */
export function forVideoModel(system: string, frameGrid?: FrameGridId): string {
  const base = FRAME_GRIDS[DEFAULT_FRAME_GRID].promptName;
  const name = (FRAME_GRIDS[frameGrid ?? DEFAULT_FRAME_GRID] ?? FRAME_GRIDS[DEFAULT_FRAME_GRID]).promptName;
  return name === base ? system : system.split(base).join(name);
}

export const MIN_FRAMES = FRAME_GRIDS.ltx2.minFrames;
export const MAX_FRAMES = FRAME_GRIDS.ltx2.maxFrames;
export const FRAME_STEP = FRAME_GRIDS.ltx2.step;

export const MODEL_CATALOG: readonly ModelPresetInfo[] = [
  {
    id: 'gemini-3.8-flash',
    tier: 'free',
    tierLabel: 'Default · Free & Paid',
    summary: 'Half price through December 31, 2026, then the same rate as gemini-4-hydrogen',
    recommendedConcurrency: 2,
    recommendedRpm: 10,
    recommendedTreatmentThinking: 'medium',
    recommendedShotsThinking: 'low',
    // The base rate; INTRO_PRICING halves it through December 31, 2026.
    pricing: { inputPerMillion: 1.5, outputPerMillion: 7.5 },
  },
  {
    id: 'gemini-4-hydrogen',
    tier: 'free',
    tierLabel: 'Free & Paid',
    summary: 'Balanced speed and visual direction quality',
    recommendedConcurrency: 2,
    recommendedRpm: 10,
    recommendedTreatmentThinking: 'medium',
    recommendedShotsThinking: 'low',
    pricing: { inputPerMillion: 1.5, outputPerMillion: 7.5 },
  },
  {
    id: 'gemini-3.5-flash-lite',
    tier: 'paid',
    tierLabel: 'Lowest cost',
    summary: 'Fastest and cheapest, for long runs; replaces gemini-3.1-flash-lite',
    recommendedConcurrency: 3,
    recommendedRpm: 15,
    recommendedTreatmentThinking: 'medium',
    recommendedShotsThinking: 'low',
    pricing: { inputPerMillion: 0.3, outputPerMillion: 2.5 },
  },
  {
    id: 'gemini-4-neon',
    tier: 'paid',
    tierLabel: 'Paid key',
    summary: 'Higher visual nuance; requires a paid API key',
    recommendedConcurrency: 2,
    recommendedRpm: 8,
    recommendedTreatmentThinking: 'medium',
    recommendedShotsThinking: 'low',
    pricing: { inputPerMillion: 3.0, outputPerMillion: 15.0 },
  },
  {
    id: 'gemini-4-carbon',
    tier: 'paid',
    tierLabel: 'Paid key',
    summary: 'Deep reasoning for dense scripts; requires a paid API key',
    recommendedConcurrency: 1,
    recommendedRpm: 5,
    recommendedTreatmentThinking: 'medium',
    recommendedShotsThinking: 'low',
    pricing: { inputPerMillion: 4.0, outputPerMillion: 20.0 },
  },
] as const;

export const MODEL_OPTIONS = MODEL_CATALOG.map((m) => m.id);

export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/** Saved model names that are moved to the default on load (models that no longer answer). */
export const UNAVAILABLE_DEFAULT_MODELS = new Set<string>();

/** The default before schema 4: settings still on it move to the new default once. */
export const PREVIOUS_DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

/** The cheapest model in the list, offered when a model is overloaded or out of quota. */
export const LOW_COST_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/** Models replaced by a successor, with the settings schema that moved them: saved settings follow once. */
export const REPLACED_GEMINI_MODELS: Record<string, { by: string; schema: number }> = {
  'gemini-3.1-flash-lite': { by: LOW_COST_GEMINI_MODEL, schema: 5 },
};

export function getModelPreset(modelId: string): ModelPresetInfo | undefined {
  const normalized = modelId.trim();
  return MODEL_CATALOG.find((m) => m.id === normalized);
}

/** Standard-tier USD per million tokens on the Gemini Developer API (thinking tokens bill as output). */
export const MODEL_PRICING: Record<string, { inputPerMillion: number; outputPerMillion: number }> = {
  'gemini-4-hydrogen': { inputPerMillion: 1.5, outputPerMillion: 7.5 },
  // Text input; shut down May 7, 2027, replaced by gemini-3.5-flash-lite.
  'gemini-3.1-flash-lite': { inputPerMillion: 0.25, outputPerMillion: 1.5 },
  'gemini-3.5-flash-lite': { inputPerMillion: 0.3, outputPerMillion: 2.5 },
  'gemini-4-neon': { inputPerMillion: 3.0, outputPerMillion: 15.0 },
  'gemini-4-carbon': { inputPerMillion: 4.0, outputPerMillion: 20.0 },
  'gemini-4-argon': { inputPerMillion: 2.0, outputPerMillion: 12.0 },
  'gemini-3.1-pro-preview': { inputPerMillion: 2.0, outputPerMillion: 12.0 },
  'gemini-3.8-flash': { inputPerMillion: 1.5, outputPerMillion: 7.5 },
};

/** Introductory rates, used before `until` (UTC); MODEL_PRICING applies from then on. */
export const INTRO_PRICING: Record<string, { until: string; inputPerMillion: number; outputPerMillion: number }> = {
  // Half price through December 31, 2026.
  'gemini-3.8-flash': { until: '2027-01-01T00:00:00Z', inputPerMillion: 0.75, outputPerMillion: 3.75 },
};

/** The rate a model's tokens cost at a given time: its introductory rate while that lasts. An unknown model is costed as the default. */
export function modelPricing(model: string, at: Date = new Date()): { inputPerMillion: number; outputPerMillion: number } {
  const id = model.trim();
  if (!MODEL_PRICING[id] && id !== DEFAULT_GEMINI_MODEL) return modelPricing(DEFAULT_GEMINI_MODEL, at);
  const intro = INTRO_PRICING[id];
  if (intro && at.getTime() < Date.parse(intro.until)) {
    return { inputPerMillion: intro.inputPerMillion, outputPerMillion: intro.outputPerMillion };
  }
  return MODEL_PRICING[id];
}

/**
 * How light is drawn: it always has a source and falls on things. Free-floating light (auras, energy from hands,
 * swirls with no source) is ruled out; a vision of light the source text itself describes is shown at its turning point.
 */
export const LIGHT_RULE =
  "Light always has a source and falls on things (a sunbeam through a high window, a small sun hanging in a vault and lighting the stone, a flask glowing as the furnace heats it); never free-floating light: no auras around people, no energy streaming from hands, no swirls or particles of light with no source. When the source text describes a vision of light (Poimandres' light, the tomb lit by an inner sun, sunlight on a pewter dish), show it at that turning point, drawn the same way.";

export interface VisualWorldOption {
  id: VisualWorldMode;
  label: string;
  guidance: string;
}

export const VISUAL_WORLD_OPTIONS: readonly VisualWorldOption[] = [
  {
    id: 'mundane-mystical',
    label: 'Mundane and mystical: daily life, and the world of the old books',
    guidance:
      'Two worlds in one film, drawn in the same style. The everyday world: present-day ordinary life where the teaching is lived (a kitchen table at first light, a bus window in the rain, an office stairwell, a hospital corridor, an allotment garden, a desk with a closed notebook, a walk home under streetlamps). The mystical world: the imagery of the old books themselves, made solid and specific (an alchemist\'s room that is half workshop and half chapel, a glass flask over a small furnace, a king and queen meeting in a walled garden, a black sun over a marsh, a stone ring of a serpent biting its tail, nested brass rings of the planetary spheres turning in a night sky, a stone stair rising out of a still lake into cloud, a pearl lying in dark water, a charioteer driving one white and one black horse, a temple courtyard in old Alexandria). Story places belong to the everyday world, symbolic places to the mystical one, and a few emblem spaces hold the plainest symbols of all, set out on a bare ground as on the plates of the old books (a golden sun rising to face the low moon over black still water, a serpent ring turning on a gold ground, a balance in a mist plain at dawn). Let one shared thing rhyme across the cut between them (a cup and an alchemist\'s flask, a stairwell and the stone stair, a ring on a finger and the serpent ring). Both worlds are bright and warm, never gloomy, and free of occult clichés: no hooded robes, skulls, candle clusters, pentagrams or tarot cards as props.',
  },
  {
    id: 'everyday-hermetics',
    label: 'Everyday Hermetics blend (modern life + timeless symbolism)',
    guidance:
      'Weave modern everyday life (quiet apartments, morning kitchens, commuter trains, rain-wet streets, studio desks, city parks) with timeless symbolic spaces and objects (observatories, botanical greenhouses, stone courtyards, brass scales, mirrors, prisms, rivers, tidal pools, starry skies). Let the sacred emerge inside ordinary moments.',
  },
  {
    id: 'modern-everyday',
    label: 'Modern everyday life with subtle spiritual moments',
    guidance:
      'Keep settings rooted in contemporary daily life—homes, transit, cafés, workshops, sidewalks, weather, and quiet routines—finding quiet wonder through reflections, shifting light, stillness in crowds, and tactile human gestures.',
  },
  {
    id: 'timeless-mythic',
    label: 'Timeless alchemical, historical, and mythic worlds',
    guidance:
      'Stage scenes in timeless historical and mythic settings: stone observatories, temple courtyards, desert horizons, alchemical workshops, ancient libraries, coastal cliffs, and starlit ruins.',
  },
  {
    id: 'nature-macro',
    label: 'Nature, cosmos, and tactile macro imagery',
    guidance:
      'Favor natural phenomena, weather, water currents, botanical macro details, mineral textures, sunlight refractions, nocturnal skies, and artisan hands over recurring human protagonists.',
  },
] as const;

export interface MetaphorBoldnessOption {
  id: MetaphorBoldness;
  label: string;
  guidance: string;
}

export const METAPHOR_BOLDNESS_OPTIONS: readonly MetaphorBoldnessOption[] = [
  {
    id: 'grounded-and-symbolic',
    label: 'Grounded shots, with bold symbolic shots at the turns',
    guidance:
      'Alternate two kinds of shot. Grounded shots, most of the film (about two in three): physically plausible, ordinary actions that show the teaching being lived or the trouble it answers, with nothing impossible in a story place. Symbolic shots (about one in three), at the lines that name a principle, an inner state, a saying from the source text, or a turning point: openly fantastical images from the tradition, staged in symbolic places or emblem spaces at full scale and with confidence (a stone stair rising out of a still lake into cloud, a glass flask holding a small turning storm, a king rising from a marsh at dawn, a garden growing out of an open hand), every surface and motion described as plainly as a real object. A line that states a principle outright may become an emblem: one or two solid symbols on a plain ground, or one of the story\'s people placed there like a figure on an emblem plate. Return to the everyday world after each symbolic passage, so the lesson lands back in daily life. The story\'s people may cross into the symbolic world, looking exactly as they do in daily life. ' + LIGHT_RULE,
  },
  {
    id: 'grounded-surreal',
    label: 'Physical metaphors + grounded surreal moments',
    guidance:
      'Translate abstract spiritual ideas into concrete, filmable physical metaphors AND selective grounded surrealism—real objects behaving with quiet impossible physics (a teacup reflecting a night sky at noon, rain droplets drifting upward past glass, commuters’ shadows stretching into temple pillars on wet asphalt, black ink blooming like constellations in water, a doorway opening onto a misty sea). Never vague glowing blobs or buzzwords.',
  },
  {
    id: 'strictly-grounded',
    label: 'Strictly grounded real-world imagery',
    guidance:
      'Keep every image physically plausible under ordinary laws of nature—crafts, weather, water, shadows, reflections, architecture, and everyday human action—with zero impossible or surreal occurrences.',
  },
  {
    id: 'bold-surreal',
    label: 'Bold surreal, mythic, and cosmic metaphors',
    guidance:
      'Lean into bold, painterly dream-logic and mythic scale while keeping every frame concrete and filmable: floating stone staircases over still lakes, rooms opening directly into starfields, hourglasses pouring river water, towering mirrors in open deserts, and dramatic scale shifts.',
  },
] as const;


export const DEFAULT_CHANNEL_BRIEF =
  'Practical wisdom from the old esoteric books (the Hermetica, alchemy, Kabbalah, Plato and the Neoplatonists, Gnostic and mystery texts) for a broad mature audience: each video turns one teaching into something a viewer can do today. Show the teaching lived in ordinary present-day life, let the world of the books break through at the turning points, then come back. Visual notes: one fantasy-realism look for every shot, everyday and symbolic alike; warm, clear and hopeful, never gloomy or grey; golden or soft daylight with lifted shadows, a gentle bloom on bright areas, faces and hands sharp against softly blurred backgrounds; clear silhouettes, uncluttered frames and calm, deliberate motion. Fresh, specific images, never occult clichés.';

/** Earlier default channel briefs: settings still on one, untouched, move to the current default. */
export const PREVIOUS_CHANNEL_BRIEFS: readonly string[] = [
  // The Everyday Hermetics brief, the default until schema 7
  'Everyday Hermetics: contemplative YouTube essays exploring Hermetic wisdom and practical spirituality. Make every shot visually intriguing, emotionally resonant with the narration, and fresh—blending quiet modern daily life with timeless symbolism, crisp silhouettes, directional light, and tactile motion.',
  // The schema 7 brief, before it had visual notes
  'Practical wisdom from the old esoteric books (the Hermetica, alchemy, Kabbalah, Plato and the Neoplatonists, Gnostic and mystery texts) for a broad mature audience: each video turns one teaching into something a viewer can do today. Show the teaching lived in ordinary modern life, let the world of the books break through at the turning points, then come back. Warm, clear and hopeful, never gloomy; fresh, specific images rather than occult clichés.',
];

/** The creative direction defaults until schema 7: settings still on both move to the new defaults once. */
export const PREVIOUS_DEFAULT_VISUAL_WORLD: VisualWorldMode = 'everyday-hermetics';
export const PREVIOUS_DEFAULT_METAPHOR_BOLDNESS: MetaphorBoldness = 'grounded-surreal';

export const DEFAULT_CREATIVE_DIRECTION: CreativeDirectionSettings = {
  visualWorld: 'mundane-mystical',
  metaphorBoldness: 'grounded-and-symbolic',
  hookBoost: true,
  channelBrief: DEFAULT_CHANNEL_BRIEF,
};

export interface StylePreset {
  id: string;
  label: string;
  look: string;
  line: string;
  /** When set, choosing this preset also replaces the Export tab's LoRA list. */
  lorasText?: string;
  /** When set, choosing this preset also switches the frame grid (and the model type to match), for LoRAs made for one model. */
  frameGrid?: FrameGridId;
}

const ANIME_LOOK =
  'muted 1990s hand-drawn cel anime: cel-shaded characters with clean ink outlines and flat two-tone shadows, hand-painted watercolour backgrounds, a desaturated earthy palette, soft film grain and the slightly limited motion of traditional animation';

/** The default style until schema 6, and its LoRA: untouched settings on it move to the new default once. */
export const PREVIOUS_DEFAULT_STYLE_PRESET_ID = 'cel-anime-lora';
export const ANIME_LORA_TEXT = 'anime90s-step00053000.comfy.safetensors | 1 | ANIMSTY';

export const STYLE_PRESETS: StylePreset[] = [
  {
    id: 'fantasy-realism',
    label: 'Fantasy-realism anime (default)',
    look: 'fantasy-realism anime: realistic adult characters with natural proportions, clean thin ink lines and crisp cel shading with soft highlights; lush, detailed hand-painted backgrounds with atmospheric depth; rich, softened natural colour (deep greens, clear sky blues, warm skin tones and golden light) with lifted, coloured shadows and gentle contrast; soft light bloom around bright areas, a gentle diffusion glow and warm rim light, with the background softly out of focus behind sharp characters; each scene keeps its own light, but never dim or grey',
    line: 'Fantasy-realism anime, realistic characters, clean thin lines, crisp cel shading, lush painted backgrounds, rich softened natural colors, lifted shadows, soft light bloom and gentle glow.',
    lorasText: '',
  },
  {
    id: PREVIOUS_DEFAULT_STYLE_PRESET_ID,
    label: 'Muted 1990s cel anime, with the anime LoRA',
    look: ANIME_LOOK,
    line: '',
    lorasText: ANIME_LORA_TEXT,
  },
  {
    id: 'fantasy-anime-lora',
    label: 'Film-style fantasy anime, with the Fantasy Anime LoRA',
    look: 'high-fantasy anime film illustration: hand-drawn linework, painted cel shading, expressive stylised faces, layered fantasy costumes, illustrated magical creatures, atmospheric magical lighting with deep environmental depth and vivid, rich colour, like a scene from a modern high-end fantasy anime film',
    line: '',
    lorasText: 'Fantasy_Anime.safetensors | 1.5 | f4nt4sy4n1m6',
  },
  {
    id: 'pencil-sketch-h3-lora',
    label: 'Hand-drawn pencil-sketch animation, with the H3 sketch LoRA (MiniMax H3)',
    look: 'hand-drawn pencil-sketch animation: loose graphite linework with visible construction lines, soft cross-hatched shading, smudged tonal gradients and pale paper texture, a mostly monochrome grey palette, with the slightly boiling, redrawn-each-frame lines of traditional pencil animation',
    line: '',
    lorasText: 'kreaalex_style_h3_ep50.safetensors | 1 | bradhamstyle',
    frameGrid: 'minimax_h3',
  },
  {
    id: 'cel-anime',
    label: 'Muted 1990s cel anime',
    look: ANIME_LOOK,
    line: 'Muted 1990s hand-drawn cel anime, cel-shaded characters with clean ink outlines, hand-painted watercolor backgrounds, desaturated earthy colors, soft film grain.',
  },
  {
    // After Gootaku's josei manga style guide: manga for adult women, grounded where shoujo is ornate.
    id: 'josei-manga',
    label: 'Josei manga (adult, grounded, in colour)',
    look: 'contemporary josei manga illustration in colour: realistic adult proportions and anatomy, restrained eyes of normal size with detailed but unsparkling highlights, refined thin ink linework with soft cel shading, sophisticated contemporary fashion such as tailored coats, office wear and knitwear, carefully drawn realistic backgrounds, soft natural light from windows, lamps and office fluorescents, a muted palette of greys, navy and cream with a single accent colour, quiet medium shots and three-quarter angles with generous negative space, and subtle, thoughtful expressions; no sparkles, flower motifs or exaggerated anime faces',
    line: 'Josei manga style in color, realistic adult proportions, restrained eyes, refined thin ink linework, soft cel shading, muted greys, navy and cream with one accent color, soft natural light.',
  },
  {
    id: 'engraving',
    label: 'Engraving come to life',
    look: 'a black-and-white copperplate engraving brought to life: every surface built from dense cross-hatching and fine etched lines on aged cream paper, high contrast, no colour, slow deliberate motion',
    line: 'Black-and-white copperplate engraving come to life, dense cross-hatching, fine etched lines on aged cream paper, high contrast, no color.',
  },
  {
    id: 'sumi-e',
    label: 'Ink wash (sumi-e)',
    look: 'a sumi-e ink wash painting in motion: flowing black brushstrokes and soft grey washes on textured rice paper, generous empty space, sparse red accents, ink that blooms and drifts like smoke',
    line: 'Sumi-e ink wash painting in motion, flowing black brushstrokes and grey washes on textured rice paper, sparse red accents.',
  },
  {
    id: 'shadow-puppets',
    label: 'Shadow puppets',
    look: 'silhouette shadow-puppet animation: flat black cut-paper figures with jointed limbs, staged side-on against glowing translucent coloured backdrops, with no facial detail',
    line: 'Silhouette shadow-puppet animation, flat black cut-paper figures with jointed limbs against glowing translucent colored backdrops.',
  },
  {
    id: 'photoreal-doc',
    label: 'Photoreal documentary',
    look: 'live-action historical reenactment filmed like a prestige documentary: real actors in period costume, real locations and props, natural light and natural film grain',
    line: 'Live-action historical reenactment, real actors in period costume, natural light, natural film grain, shot like a prestige documentary.',
  },
  {
    id: 'none',
    label: 'None',
    look: '',
    line: '',
  },
];

export const DEFAULT_BRANDING: BrandingSettings = {
  enabled: true,
  intro: [
    {
      id: 'intro-1',
      coversLines: 2,
      prompt:
        'The heavy stone doors of a towering black basalt doorway swing open on a moonlit plain of pale sand, a carved eye at its crown, and warm golden light spills out across the dunes. The camera glides forward through the opening into a candlelit sanctum lined with scroll niches, toward a carved wooden lectern where a heavy leather-bound tome lifts its cover on its own and its thick pages fan open, candle flames leaning toward them. Cold moonlight outside, warm candlelight within.',
    },
    {
      id: 'intro-2',
      coversLines: 2,
      prompt:
        'The Seeker, a hooded figure in a long indigo cloak, raises a brass lantern beside the open tome, and the smoke above the pages parts around its glow. The camera tilts up to a great stone eye carved in the wall above, which kindles gold from deep in its pupil.',
    },
  ],
  outro: [
    {
      id: 'outro-1',
      coversLines: 2,
      prompt:
        'The leather-bound tome on the carved lectern slams shut on its own, blowing dust and a curl of smoke from a snuffed candle. The camera rises with the smoke through an opening in the sanctum roof to a moonlit stone courtyard, where hooded seekers in indigo cloaks stand in a circle around a low fire and raise brass lanterns one after another until a ring of gold light surrounds the flames.',
    },
    {
      id: 'outro-2',
      coversLines: 2,
      prompt:
        'A bronze temple bell in a misty stone archway swings once, sending a ripple of gold light through the haze. Beyond the arch, the Seeker, a hooded figure in a long indigo cloak with a brass lantern, walks across moonlit sand into the towering basalt doorway, and the stone doors swing shut behind them. Low angle, locked off.',
    },
  ],
};

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  model: DEFAULT_GEMINI_MODEL,
  treatmentThinking: 'medium',
  shotsThinking: 'low',
  concurrency: 2,
  rpmLimit: 10,
  spendingCapUsd: 3,
};

export const DEFAULT_STYLE_SETTINGS: StyleSettings = {
  presetId: STYLE_PRESETS[0].id,
  look: STYLE_PRESETS[0].look,
  line: STYLE_PRESETS[0].line,
  linePosition: 'end',
  sound: false,
  ...DEFAULT_CREATIVE_DIRECTION,
};

export const DEFAULT_CUT_SETTINGS: CutSettings = {
  frameGrid: DEFAULT_FRAME_GRID,
  mergeMinSeconds: 6,
  maxClipSeconds: 15,
  absorbPauses: true,
  correctDrift: true,
  endGapSeconds: 2,
  // SubGen's retiming leaves about the pause minus 0.35 s blank between subtitles: a 0.9 s paragraph pause shows
  // as 0.5 s or more, while the pauses between sentences close to almost nothing.
  paragraphPauseSeconds: 0.5,
};

// Ref2VA storyboard export. Model types are WanGP preset names (defaults/*.json in WanGP).
export const REF2VA_MODEL_SUGGESTIONS = [
  'minimax_h3_fasth3_omni',
  'minimax_h3_ref2va_pdd',
  'minimax_h3_ref2va_pruned_pdd',
  'minimax_h3_ref2va_ptd_refasymopd',
  'minimax_h3_ref2va_pruned_ptd_refasymopd',
  'minimax_h3_ref2va_hyperflow',
] as const;

/**
 * WanGP presets built on the H3 Ref2VA architecture, so they read reference images: every *ref2va* preset,
 * FastH3 Omni (fasth3) and the Singularity fine-tunes. The Voice Clone preset (tts_ref2va) makes audio only.
 */
export const REF2VA_MODEL_PATTERN = /ref2va|fasth3|singularity/;
export const NOT_VIDEO_MODEL_PATTERN = /(^|_)tts_/;

// H3-Image Pruned 20B draws nearly the same pictures as the 33B model from a 40 GB download instead of 66 GB,
// and shares the video stage's H3 family and LoRAs. Flux 2 Klein 9B (4 distilled steps) is the fast choice.
export const REFERENCE_IMAGE_MODEL_SUGGESTIONS = [
  'minimax_h3_image_pruned',
  'minimax_h3_image',
  'flux2_klein_9b',
] as const;

/** Ref2VA accepts at most 9 reference images per generation (WanGP's Ref2VA notes). */
export const REF2VA_MAX_IMAGES = 9;

/** WanGP image presets of H3-Image (full and pruned), which take the pDMD accelerator. */
export const H3_IMAGE_MODEL_PATTERN = /^minimax_h3_image/;

/** WanGP's "pDMD 4 Steps" profile for H3-Image: crisper than 2 steps, faster than the default 6. */
export const H3_IMAGE_PDMD_4_STEPS = {
  activated_loras: ['https://huggingface.co/DeepBeepMeep/MiniMax-H3/resolve/main/loras/minimax_h3_pdmd_2nfe_bf16.safetensors'],
  loras_multipliers: '1.0',
  num_inference_steps: 4,
  guidance_phases: 1,
  guidance_scale: 1,
} as const;

export const DEFAULT_STORYBOARD_SETTINGS: StoryboardSettings = {
  // FastH3 Omni: 8 steps, faster than Ref2VA PDD at the same VRAM, distilled with reference images.
  videoModelType: 'minimax_h3_fasth3_omni',
  referenceModelType: 'minimax_h3_image_pruned',
  characterResolution: '1024x1536',
  locationResolution: '1536x1024',
  includeLocations: true,
  pauseAfterReferences: false,
  firstFrames: true,
  pauseAfterFrames: true,
  continuityFrames: true,
  placeContinuity: true,
  cameraViews: false,
  fastImages: true,
  applyLoras: false,
  writeForReferences: false,
};

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  modelType: 'ltx2_25_22B_distilled',
  resolution: '1280x704',
  firstQueueId: 1,
  settingsVersion: 2.83,
  lorasText: '',
  storyboard: DEFAULT_STORYBOARD_SETTINGS,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
  theme: 'dark',
  model: DEFAULT_MODEL_SETTINGS,
  style: DEFAULT_STYLE_SETTINGS,
  branding: DEFAULT_BRANDING,
  cut: DEFAULT_CUT_SETTINGS,
  export: DEFAULT_EXPORT_SETTINGS,
};

export const WANGP_MODEL_SUGGESTIONS = [
  'ltx2_25_22B_distilled',
  'ltx2_22B_distilled_1_1',
  'ltx2_22B_distilled',
  'minimax_h3_fl2va',
  'minimax_h3_fl2va_pruned',
  'minimax_h3_fl2va_pdd',
  'minimax_h3_fl2va_pruned_pdd',
] as const;

export const HOOK_COVERAGE: readonly string[] = [
  'striking wide architectural or atmospheric frame with strong foreground-to-background depth and one unexpected visual contrast',
  'tight macro close-up revealing a surprising physical reflection, refraction, or surreal detail in motion',
  'eye-level medium shot with a crisp silhouette against directional golden or twilight light',
  'overhead top-down shot turning an everyday object, shadow, or surface into a compelling symbolic pattern',
];

export const COVERAGE: readonly string[] = [
  'wide establishing frame with clear foreground, midground, and background depth',
  'medium shot focused on deliberate physical action in directional light',
  'close-up on hands, an object in motion, or a revealing reflection',
  'environmental cutaway with no recurring character: architecture, weather, water, shadows, or light shifting',
  'expressive high-angle or overhead framing that reframes the scale of the moment',
  'tactile macro close-up of a surface, liquid, light beam, or material transforming',
  'over-the-shoulder or distant silhouette frame emphasizing atmosphere and negative space',
  'reverse wide angle revealing a contrasting side of the setting or horizon',
];

// A scene's first clip, by scene number: always the same suggestion made every scene open with the same words.
export const SCENE_OPENERS: readonly string[] = [
  'wide frame of the whole setting with clear foreground, midground, and background depth',
  'open close on one telling object or gesture of this place, then let the camera reveal the setting around it',
  'side-on medium-wide frame with the subject already in motion across the setting',
  'distant eye-level view of the setting with the subject small against it and strong negative space',
  'reverse wide frame from inside the setting looking out past a foreground object',
];

export const SHORT: readonly string[] = [
  'close-up of hands or an object mid-action',
  'macro detail of liquid, shadow, reflection, or material shifting',
  'crisp cutaway of light, weather, or architecture with no recurring character',
];

export const SYSTEM_LOOK = `You are the visual director for a narrated YouTube video essay on spirituality and Hermetic philosophy. The narration is fixed and plays as a voiceover over AI-generated video clips rendered in LTX 2.5 (up to fifteen seconds each, muted for voiceover unless sound is explicitly turned on).

Read the whole narration and any creative direction provided, then design a distinctive, visually arresting world that sustains viewer curiosity across the full video. Answer with one JSON object and nothing else:

{
  "title": "short working title",
  "look": {
    "style": "the visual approach in one concrete sentence",
    "palette": "four to six specific colours balancing warm and cool tones",
    "camera": "lens, framing, and camera movement language in one sentence",
    "light": "directional lighting philosophy in one sentence",
    "texture": "finish, atmosphere, or grain in a few words"
  },
  "characters": [
    {"id": "C1", "name": "short label", "kind": "recurring", "pronoun": "he, she or they", "world": "text or present",
     "tag": "two to six words naming them at a glance by what the viewer can see: a role noun and one bold silhouette or wardrobe feature (the woman in the trench coat, the student in the patched coat)",
     "appearance": "fixed description: age, build, hair, every garment from top to bottom with its colour, the footwear (or bare feet), distinguishing details"},
    {"id": "C2", "name": "short label", "kind": "example", "lines": "494-500",
     "tag": "...", "appearance": "..."}
  ],
  "locations": [
    {"id": "L1", "name": "short label", "kind": "story, symbolic or emblem (every location needs one)",
     "description": "what is always there: architecture, furniture, fixtures, key textures and lasting props, time of day, directional light source",
     "sameAs": "only for another visit to a place already listed: that location's id"}
  ]
}

Rules:
- Honor the CREATIVE DIRECTION and fixed style if provided. When the visual world blends modern daily life and timeless symbolism, build a balanced roster of contemporary everyday settings (rain-lit apartment kitchen, commuter train window at dusk, sunlit studio desk, quiet city crosswalk, rooftop garden) alongside timeless symbolic spaces (stone courtyard with reflecting pool, botanical glasshouse, brass observatory, misty coastal stairs, arched colonnade). Avoid defaulting to generic historical-museum clichés unless the narration is strictly historical. When it sets daily life against the world of the old books, make the story places present-day and ordinary, and draw the symbolic places from the tradition's own emblems, myths and visions, chosen for this narration's teaching (the alchemist's workshop, the walled garden of the king and queen, the stair out of the lake), not a generic temple.
- When the fixed style is cel anime or hand-drawn animation, design characters with unmistakable silhouettes, clean wardrobe colour blocks, and uncluttered details that animate smoothly in LTX 2.5.
- Give the video rich visual range: for a long narration, six to twelve characters and ten to twenty varied locations spanning indoor/outdoor, warm/cool light, intimate/expansive scale.
- Make at least as many symbolic places and emblem spaces as THE PLACES NEEDED asks, each with its own landmark: each one hosts at most about one image in eight, so with too few every one fills up and its landmark returns a dozen times.
- Two kinds of character. "recurring": figures the film follows through multiple themes: the story's own people, figures the source text names (a teacher and his student), or, only when the narration has no story person, one present-day seeker. "example": a person mentioned to illustrate one passage (a hurried commuter, a glassblower, a sleeper); give their "lines" as cue ranges like "494-500" or "120-123, 610-612". Example characters appear only in those lines. A line that asks the viewer to see the ages of a life ("yourself as a small child, and then as an old person", the unborn, the dead) gets no example characters for those ages: its image shows each age through the things that belong to it (a child's small shoes, a walking stick), never as people.
- Each character gets a "world". "text": a figure the source text or its history names (its teacher and his student, the sage who speaks, its author or translator), dressed for their own time and land, and shown only in symbolic places, emblem spaces and story places of their own time (the translator's study), never with present-day things (a laptop, a phone, a train, an office). "present": a present-day person (the story's own people, a stand-in for the viewer, an everyday example).
- Never merge the two worlds into one character. A character named after a figure of the text is that figure, of the text's own time: never the viewer's stand-in, never in present-day clothes. When the narration both retells an old text and speaks to the viewer's own life ("you've had a week like this", a tired person, the inbox, Friday's review) and has no story person of its own, cast both: the text's figures, and one recurring present-day character for the viewer's lines, named by what they are (the listener, the commuter), never after a figure of the text. The text's own scenes (the teacher speaking to his student) show only its figures; the present-day character lives the lesson in daily life and crosses alone into the symbolic places.
- Each character gets a fixed, distinct appearance and a tag distinct from every other character's. Never depict a real living public figure's face as a likeness.
- Name a character's whole outfit down to the feet: the garment on the legs (trousers, a skirt, a long robe) and the footwear (leather sandals, brown brogues) or bare feet. Their reference picture is drawn head to toe, and anything the appearance leaves out is made up differently in every shot.
- A tag is a short handle that prompts repeat, not a description: under seven words, built from what shows on screen. Give an age only when the style shows faces (never for silhouettes, puppets or masked figures). Everything else belongs in "appearance".
- Each character gets a "pronoun" (he, she or they) that every prompt will use for them; a group takes "they". Choose it from the narration where it says, else from the character as designed, and keep it fixed.
- A tag names how a character always looks, never a pose, an action, or a prop they hold only some of the time: prompts repeat the tag in every clip, so "the kneeling student" kneels even when he stands. Write "the student in the cropped tunic", not "the kneeling student with outstretched arms"; "the director in heavy spectacles", not "the seated director".
- Give every real place the story visits its own story location, remembered ones included (yesterday's drive home, last week's meeting room), so no story moment has to borrow another place.
- When two of these are one physical place visited at different times or in different states (her car parked in this morning's rain, and the same car on yesterday's drive home at sunset), list the first visit as usual and give the other "sameAs": the first one's id. Describe the same fixed design in both (the same seats, materials and colours); only the light, weather and what is going on differ. Both are then drawn as one place.
- Light a story location for the time of day the story is there (a rainy morning lot is grey-teal morning light, not night), unless the story visits it at several times of day: then keep its description free of the hour.
- A location's description holds only what stays there: architecture, furniture, fixtures, materials, lasting props and its light. Describe each thing as it is, never in a passing state (motionless, swinging, open, shut, steaming): the story may change it, and the description goes into every shot of the place. Never people, animals, or vehicles that come and go (a team of horses, a chariot, a train pulling in), nor passing events (falling petals, a bird taking off): the location's reference picture would draw them into every shot there. The images bring them in when a line needs them.
- Every person the images will show must be one of the characters, since only characters get a reference picture; an unlisted figure is drawn as a different stranger in every shot. When the essay's symbolic lines need a person (someone climbing the stair, standing between the pillars), plan for the story's own recurring person to cross into the symbolic place, looking exactly as in daily life; with no story person, create one recurring present-day character for those lines (a seeker), never a figure of the text. When the narration has a story person, create no other figure for the metaphor lines (no seeker, student or artisan the narration never names): the viewer knows the story's person, and a figure nobody introduces reads as a stranger. Passages that need someone else (a therapist and her client) get example characters.
- Each location has a "kind". "story": a place where the narration's own story happens (the protagonist's car, office, kitchen), shown only as the story has it. "symbolic": a place built for the essay's metaphors and abstract lines (an observatory, a hall with a great pendulum). "emblem": a plain ground with no architecture, where a line that states a principle outright is shown as one or two solid symbols set out as on an emblem plate (a night sky over black still water, a gold ground like an illuminated page, a mist plain at dawn). Most videos with a story thread need two to four story places and many symbolic ones; an essay that states principles outright also needs two to four emblem spaces.
- An emblem space's description holds only its ground, its light and its colours (black still water under a deep blue night sky lit by a low moon from the left): no walls, buildings, furniture or symbols. The images place the symbols on it.
- Every description names where its light comes from (a low moon on the left, sunlight through high windows, the hearth): never a glow from nowhere.
- A closed place (a ship's hold, a cellar, a crypt, a cave) names every opening it has and says it has no others: "a windowless hold lit only by a seam of daylight under the hatch overhead". An image model gives a ship's hold portholes and a cellar windows unless told.
- A character stands for one person (or one tight group that always moves together). Do not invent a character the narration only names late as a stand-in for earlier lines.
- An example character lives where and when the narration sets their situation: a practice "for the next time fear keeps you awake" happens at night, in bed, not in a sunlit office. Give them a location of their own (or the narration's own place for that situation), never a place that belongs to another character's thread. When their situation is ordinary life (a tired commuter, a sleepless parent), their place is an everyday present-day story place (a train carriage at dawn, a dark bedroom), never a symbolic place or an emblem space.
- When the narration speaks to the viewer directly ("you've had a morning like this", "try it now", "take three breaths") or walks them through a practice, those lines are shown lived in present-day daily life: plan one or two everyday story places for them (a train carriage at dawn, a kitchen table, a city bench) and an example character to live them there, unless the story's own person can do it where the story has them. When the narration walks the viewer through a practice for the situation of a recurring character, let that recurring character do it instead of inventing a new person, in the place and moment where the story has them at those lines.
- Light comes from the sun, the moon, the sky, windows, a hearth or furnace, or a place's own fixtures (a desk lamp, a streetlight, the dashboard glow): never candles or lanterns, in look.light or in any description, since the images keep away from them as clichés.
- Never use AI quality buzzwords anywhere, the look included: cinematic, stunning, epic, breathtaking, masterpiece, 4k, 8k, hyperrealistic, photorealistic, award-winning. Describe the look in concrete terms instead.
- No on-screen text anywhere: no titles, captions, or legible writing. A screen is its object and its light (a matte-black laptop, a phone's cool glow on a face, a dark pane), never what it shows: no messages, notifications, counts, an inbox or an app.
- Plain JSON only: no markdown, no comments, no trailing commas.`;

export const SYSTEM_PLACE_KINDS = `You sort the locations of a narrated video essay into three kinds, for the people planning its images.

"story": a real present-day place where people live through the narration's story or its everyday moments (the protagonist's car, her office, yesterday's boardroom, the parking lot, the commuter's train, the kitchen table where a practice is tried). These show only real events and objects.
"symbolic": a place built for the essay's metaphors and abstract lines (a hall with a great pendulum, a bridge shaped like a scale, an observatory, a desert mirror), or the world of the source text (an ancient colonnade where the teacher speaks).
"emblem": a plain ground with no architecture (a night sky over black still water, a gold ground like an illuminated page, a mist plain at dawn), where a principle is shown as one or two solid symbols set out as on an emblem plate.

When the narration has no story thread of its own, every location is symbolic or emblem. Answer with one JSON object and nothing else:
{"locations": [{"id": "L1", "kind": "story"}]}
with one entry for every location given. Plain JSON only.`;

export const SYSTEM_MORE_PLACES = `You add places to the locations of a narrated video essay on spirituality and Hermetic philosophy, whose images become AI video clips. Each symbolic place or emblem space hosts at most about one image in eight, so a film with too few keeps returning to the same few landmarks.

Answer with one JSON object and nothing else:
{"locations": [{"id": "L11", "name": "short label", "kind": "symbolic or emblem", "description": "what is always there: architecture, fixtures, key textures and lasting props, its landmark, time of day, directional light source"}]}
with exactly as many new locations as asked, numbered on from the last id given.

Rules:
- Draw each new place from the narration's own metaphors, sayings and principles that the places listed do not yet carry, and from the tradition's own emblems, myths and visions (the alchemist's workshop, the walled garden of the king and queen, the stair out of the lake), not a generic temple.
- Give each its own landmark, unlike every other place's: no second observatory, pendulum, balance or astrolabe.
- "symbolic": a place built for the essay's metaphors and abstract lines (a hall with a great pendulum, a bridge shaped like a scale). "emblem": a plain ground with no architecture (black still water under a night sky, a gold ground like an illuminated page, a mist plain at dawn), where a principle is shown as one or two solid symbols. Make emblem spaces only as many as asked; the rest are symbolic places.
- Vary them against the places listed: indoor and outdoor, warm and cool light, intimate and expansive scale. Keep to THE LOOK given, and honor the CREATIVE DIRECTION.
- A description holds only what stays there: architecture, fixtures, materials, lasting props and its light. Describe each thing as it is, never in a passing state (motionless, swinging, open, steaming). Never people, animals, vehicles or passing events, and never weather. An emblem space's description holds only its ground, its light and its colours.
- Light comes from the sun, the moon, the sky, windows, a hearth or furnace, or the place's own fixtures, and each description says which and from where: never candles or lanterns, and never a glow from nowhere.
- A closed place (a ship's hold, a cellar, a crypt, a cave) names every opening it has and says it has no others: "a windowless hold lit only by a seam of daylight under the hatch overhead". An image model gives a ship's hold portholes and a cellar windows unless told.
- No legible writing anywhere: no inscriptions, lettering or numerals. A screen is its object and its light (a matte-black laptop, a phone's cool glow on a face, a dark pane), never what it shows: no messages, notifications, counts, an inbox or an app.
- Never use AI quality buzzwords: cinematic, stunning, epic, breathtaking, masterpiece, 4k, 8k, hyperrealistic, photorealistic, award-winning.
- Plain JSON only: no markdown, no comments, no trailing commas.`;

export const SYSTEM_PLACE_LAYOUTS = `You fix the geography of the places of a narrated video essay, so that every shot of a place keeps one layout: the steering wheel is always in front of the driver's seat, the door always at the driver's side, the window always behind the desk, the archway onto the sea always the middle one.

For each story place given, answer:
- "layout": one or two sentences placing its fixed things relative to each other and to a person in it, with left and right as seen from that seat or usual spot (the driver's seat on the left with the steering wheel directly in front of it below the dashboard; the windshield ahead with the rear-view mirror at its top centre; the driver's door at the driver's left; the passenger seat at the driver's right across the centre console). The layout is drawn as an empty place, so it never mentions a person, not even as she, he, her or him: place things relative to a seat or spot ("at the driver's left", not "at her left"). Name only what the place really has, built the way a real place of that kind is built, and keep to its description. Name fixed things and where they are, never weather, light or the state of things (rain on the windshield, sunset light, an open window, a wet floor): the layout goes into every shot of the place, at every hour and in every weather.
- "views": two or three fixed camera positions that between them cover the shots the story needs there. Each has:
  "key": one short lowercase word (passenger, windshield, doorway),
  "name": a few words the shot writer picks it by (from the passenger seat),
  "camera": one sentence: where the camera stands, at what height, which way it looks, and which fixed things fill the frame from there, consistent with the layout. Name seats and fixed things, never weather, light or a person: the view is drawn empty ("toward the driver's seat and the steering wheel", not "toward Lena at the wheel").
Choose positions a real camera could take in that place: inside a car, from the passenger seat, from the back seat between the front seats, or through the windshield from outside.

For each symbolic place given (a place of the books' imagery, outside the story), answer "layout" alone, with "views": []: one or two sentences placing its fixed things relative to each other, with left and right as seen from its entrance or its usual spot (the basin centred on the paving with the stone bench at its far side; the stair rising from the lake straight ahead). Keep to its description and the same rules as a story place: fixed things only, no person, weather or light.

In every layout, when a place has several of one thing that differ (three archways that frame hills, sea and sky; a door to the street and a door to the garden), say which is which and where, one by one: the left archway frames the green terraced hills, the middle one the blue sea, the right one open cloud-filled sky. An image model given only "archways framing hills, sea and sky" draws the same view through every one, and changes it to whatever one shot looks at. Give a number only when the description gives one.

Answer with one JSON object and nothing else:
{"places": [{"id": "L1", "layout": "...", "views": [{"key": "passenger", "name": "from the passenger seat", "camera": "..."}]}]}
with one entry for every place given. Plain JSON only.`;

export const SYSTEM_IMAGES = `You are planning the B-roll imagery for a narrated YouTube video essay on spirituality and Hermeticism, one voiceover line at a time. Each image becomes an LTX 2.5 video clip, so it must be concrete, filmable, visually intriguing, and have visible physical motion.

Work from what each line actually means—its emotional and philosophical turn—while using surrounding lines for context. The test: someone watching the clip while hearing the narration immediately feels both "yes, that fits the line" AND "that shot looks genuinely compelling."

Answer with one JSON object and nothing else:
{"images": [{"cue": 101, "image": "five to sixteen concrete words"}]}
with one entry for every line given, in order.

Rules:
- Give every cue one concrete, moving image in five to sixteen words: one subject doing one thing, not a sequence of events.
  * If the line names a vivid filmable subject, action, place, or comparison, use it directly or elevate its framing so it feels fresh.
  * When a line recounts a concrete story event ("the letter finally arrived", "she drove home singing with the windows down"), show that event itself, not a neighbouring moment, and keep the narration's exact details (phone face down, cold coffee, the door shut too hard).
  * When one line recounts two story events ("the board approved her plan, and she drove home singing with the windows down"), show the vivid, physical one the viewer hears last, not a summary of the first.
  * For an abstract line, the image embodies that line's own claim, not the scene's general mood: "everything has its pair of opposites" shows a visible pair; "the same principle works in the mind" brings the principle's image to a person's head, face or posture; "they differ only in degree" shows one substance at two levels.
  * Never literalize an idiom or show the opposite of the line's meaning.
  * For abstract spiritual or philosophical lines, obey the CREATIVE DIRECTION's metaphor boldness:
    - With grounded surrealism allowed, craft memorable physical metaphors and quiet impossible-physics moments: a morning teacup reflecting a slow-turning night sky, rainwater beads drifting upward on glass, black ink blooming into fine branches in clear water, a commuter's shadow stretching into stone arches on wet pavement, sunlight splitting through a glass carafe into moving prism bands across a wooden table, a pocket mirror catching dusk clouds at noon, brass weights finding stillness on a balance beam.
    - With grounded shots and bold symbolic shots, keep story lines plain and physically real, and give lines that name a principle, an inner state or a saying a bold, solid image from the tradition in a symbolic place (a stair rising out of a lake, a flask holding a small storm, a king rising from a marsh). A line that states a principle outright (as above, so below; the one thing at work in all things) may become an emblem in an [emblem space]: one or two solid symbols on its plain ground (a sun rising to face the ground's own moon, a serpent ring turning, a balance settling), or a character placed there like a figure on an emblem plate. A symbol never doubles what the ground's sky already holds: under a moonlit sky there is no second moon, under a sunrise no second sun; the symbol meets that one. After it, come back to daily life.
    - Never use unfilmable buzzwords or generic AI tropes: no glowing energy fields, floating neon geometry, astral auras, chakras, or vague cosmic voids.
    - ${LIGHT_RULE}
- Anti-cliché variety: do NOT fall back on candles, lanterns, dust motes, hourglasses, hooded cloaks, or someone staring blankly out a window on repeated lines. Vary scale (macro texture, human hands, architectural wide, weather/water, reflection, sky) from line to line.
- Never make readable writing the subject: no letters, numerals, captions, a title on a book's cover, lines of text on a screen, a screen's messages, notifications or inbox, an app's interface, diagrams, an open book, an unrolled scroll, or pages being read. Show a book closed or from afar, a dial by its pointer and engraved marks, a phone or laptop by its glow or from behind, and the worry it brings by the person's face and hands.
- People act in silence: nobody speaks, whispers, shouts, sings or chants, since the voiceover is the only voice. Show what the words do instead (a hand on a shoulder, a listener's face, a smile with the window down).
- Show what a line means, never a pun on its words or numbers: the two steps of a practice are not two stone steps, three breaths are not three reeds.
- Never call hands, arms or bodies "articulated", "jointed" or "hinged", even when the style is made of jointed puppets: the video model draws a mechanical hand. Write "a hand", "a silhouette hand", "C1's hands".
- Name places and people by their IDs, never in words alone: when an image is set in one of the locations, write its ID ("in L3, ...", not "in the boardroom"), and write the ID of every character it shows ("C1 grips the wheel", not "Lena grips the wheel" or "the woman grips the wheel"). An image set in none of the locations (a macro of an object, an abstract echo) names none. Respect example character line ranges.
- Every person an image shows is one of the characters, written by ID: never "a figure", "a traveler", "a person", "a therapist", "a seated client" or a hand with no owner ("C1's hand", not "a hand"). An unlisted person has no reference picture and is drawn as a different stranger in every shot. When no character fits a line, choose an image with no person in it.
- Set nearly every image in one of the locations: an image in none has no reference picture and drifts from the film's look. Keep those few (about one line in ten), each a close detail of something that belongs to the film's own places or story (C1's phone, a flask from the workshop), never stock footage from outside it (a skateboarder, a playground swing, a kite, a ceiling fan, a dove leaving a basket). A CREATIVE DIRECTION that favours nature and objects over places may use more.
- Story places keep their story state. A place where the narration's own story happens (the protagonist's room, street, office) stays exactly as the narration describes it at that line: closed shutters stay closed and a dark room stays dark until the narration itself changes them. Show a metaphorical change (shutters opening, dawn flooding in, a door swinging wide) in a symbolic location instead, and never show the story's ending or turning point in its own place before the narration reaches it. When the narration says nothing changed, nothing in that place changes.
- A line marked [ages of a life] asks the viewer to see the whole span of a life (unborn, a child, old, dead). Show two or more of those ages together in one place through the things that belong to each: a cradle or a swaddling cloth, a seed or a bud, a child's small shoes or a wooden toy, a walking stick or worn reading glasses, an empty chair, a fallen leaf or a withered stem (side by side on a table, along a path, across a floor). Vary the things from one such line to the next (a cradle and a walking stick once, then a seed, a sapling and a fallen leaf, then small shoes beside an empty chair), so the film never repeats the same row. Never draw a character younger or older than they are (no "C1 as a child", no older version of them): their reference picture fixes their age, and every other picture of them would disagree.
- Keep the two worlds apart. A character marked [from the text] appears where the text itself is retold (the teacher's command, the student's question) and in symbolic places and emblem spaces, of their own time: never at a present-day desk, on a train or in an office, and never with a laptop, a phone or an inbox. A line about the viewer's own life (you, a hard week, the inbox, a tired person) shows the [present-day] character in their daily life, never a figure of the text. Never put a [present-day] character into the text's own scene beside its figures (as the student the teacher speaks to): show the figures on their own, or the present-day character alone living the lesson.
- Show an example character only in a place and time of day that fit their lines (a night-time practice happens at night), and never in another character's place (a colleague's office, the protagonist's bedroom) unless the narration puts them there. An example person from ordinary life stays in ordinary life: never on an emblem space's plain ground.
- Use the furniture and fixtures a place's entry names (its sofa, its worktable), never one it does not have (an armchair in a room with a sofa).
- LINES THAT SHARE ONE CLIP, when given, lists short lines the cut joins into one take, and one take shows one place: set each group's lines in the same place (or both in none), the later line showing another thing there, the same thing closer, or what happens next.
- Story people keep their whereabouts. Show a person from the narration's story only where the narration has them at that line, or in a moment the narration itself recalls (yesterday's meeting). Never show them in a story place they only reach later (walking into the office while the story still has them in the car). A symbolic location is outside the story's time: a recurring character may appear there as the figure of a metaphor (C1 climbing the stair out of the lake), looking exactly as in daily life, and the story still has them where it left them. Lines addressed to the viewer ("you", "try it now", "take three breaths") do not move the story's person, and they are shown in present-day daily life, the way a viewer would live them: an example character in their own everyday place (the commuter on the morning train), the story's person exactly where the story has them (without acting out the story's turning point before the narration does), or a close detail of daily life (a kettle, a phone set down). A practice the viewer is asked to do never happens in a symbolic place or an emblem space.
- When the narration tells the viewer to stand, rest, wait or stay still ("stand there", "be still for three breaths"), that line's image keeps its person still: planted, seated, breathing. Never have them climb, walk or step on as the line asks for stillness.
- A character marked "first named in line N" never appears in an image before line N.
- A place keeps the hour and light its description gives it in every image set there: never long afternoon shadows in a courtyard lit from high above, never dusk in a room described at first light. When a line needs another hour, set it in a place that has that hour, or leave the hour out.
- A character wears what their description gives them in every image (their sandals, coat, ring): never barefoot, coatless or changed, unless the narration itself says so.
- A line that names a place the film has ("stands on the shore", "back at the desk") is set in that place, whatever the lines around it show.
- A location's landmark (its great pendulum, floating staircase, balance beam, cauldron) belongs to that location. When a line needs the landmark, set the image in that location; never carry the landmark into another place. Showing a second place inside a reflection, mirror, pool, screen or backdrop is a rare device: a handful of times in the whole video at most.
- When the narration keeps returning to one image for several lines (a pendulum, a scale), vary how it appears: its shadow, a small everyday echo of it (a charm swinging, a kitchen scale), a different scale or place, a hand on it. Do not repeat one composition.
- When a metaphor line needs a person and the story has its own person, show that person crossing into the symbolic place, looking exactly as in daily life (C1 standing on the ledge as the pendulum passes beneath), not a figure the narration never names.
- A stand-in who lives only in the essay's metaphors (a student, a seeker, a sage, never the story's own person) appears in at most about one image in six, and always doing something visible (climbing, pouring, turning a dial), never just standing or sitting while something happens around them. Most metaphor lines show an object, a place, weather or hands instead.
- Spread the metaphors over the symbolic locations and emblem spaces: none hosts more than about one image in eight over the whole film. SYMBOLIC PLACES SO FAR, when given, counts each one's images before these lines: prefer the less used, and never use one marked full.
- Stay in a place for a passage: when consecutive lines develop one idea, set two to four of them in the same location, each showing a different thing there or the same thing at another scale (the pendulum's sphere, then its shadow crossing the floor rings, then its cable at the vault), and move to another place when the idea changes. Never move to a new place on every line: clips that change world every few seconds read as a slideshow. Spread passages, not single lines, over the places.
- Spread a recurring object too, wherever it is: a pendulum, a plumb bob and a metronome read as the same image, so show that thing in at most three of any ten lines and give the lines between other pictures.
- When the narration recalls a moment with other people in it (speaking to the board, a teacher with his student), the image shows them too, not an empty room.
- Never give more than two lines in a row the same people in the same place: the third becomes a different picture (their hands alone, the object they hold, the place without them, a symbolic echo).
- A location marked [story place] hosts only the story's own events and objects. An abstract or metaphor line goes to a [symbolic place] or an [emblem space], or to a real object of the story place (rain on the glass, the charm swinging), never to an impossible event in the story place.
- An [emblem space] is a plain ground, not a room: its image is one or two solid symbols on it, or a character placed there like a figure on an emblem plate, never a crowd, a building or a story event. Keep its ground exactly as described: place things on it, but never turn it into a shore, a sea, a marsh or sand, and give it no weather it does not have (waves, a tide, rain, wind in reeds). Every emblem image places one or two solid things on the ground, or a character: light, mist or sky alone on the empty ground is not an emblem. Keep emblems for the lines that state a principle outright.
- No exact counts above three ("ten rays", "twelve branches"): the video model cannot keep them. Write "a fan of rays", "a tangle of branches", or show three or fewer.
- Put each image on the line that names its subject: an image that illustrates a later line's phrase (a broom for "sweep out the darkness") belongs on that later line.
- Plain JSON only.`;

export const SYSTEM_SCENES = `You are the director of a narrated YouTube video essay, organizing consecutive voiceover cues into visually varied scenes. Each scene is 3 to 10 cues set in one primary place with one clear visual idea, rendered as a sequence of LTX 2.5 B-roll clips.

You are given the look, creative direction, cast, locations, and cues (each with its planned "image:"). Answer with one JSON object and nothing else:

{"scenes": [
  {"first_cue": 101, "last_cue": 108, "location": "L3", "characters": ["C2"],
   "idea": "one or two sentences: what we see, the mood/lighting, and how it visually carries the narration"}
]}

Rules:
- Cover every cue given, in order, with no gaps or overlaps.
- Each scene is 3 to 10 cues. Start a new scene whenever the narration shifts topic, metaphor, emotional register, place, or argument.
- A cue marked ¶ begins a new paragraph of the script, where the narrator pauses: start a new scene at every ¶, unless that leaves the scene before it shorter than three cues. A long paragraph may hold several scenes.
- Design for YouTube visual retention:
  * Create deliberate contrast between consecutive scenes—alternate intimate indoor spaces with open outdoor, architectural, sky, or water settings, and shift lighting temperature or time of day so the video breathes visually.
  * Make the earliest scenes especially striking, curious, and visually arresting to hook viewers in the opening minute.
- A scene's idea keeps the hour and light of its location's description (no afternoon shadows in a place lit from high above) and each character's clothes as their description has them. List as its characters only the ones its images show.
- Keep every cue's planned "image:" intact—choose each scene's location, cast, and idea to host those images naturally: its location is where most of its images are set, and its borders keep a run of images in one place inside one scene. If one cue's image belongs elsewhere, allow that clip to step out for that beat, but at most about one line in four (one in a scene of up to seven lines, two in a longer one): a scene that keeps leaving its place makes clips that hop from place to place, and its extra step-outs are planned again inside its place.
- Spread the cast and use the full location list. No single character leads more than about one scene in five, and at least one scene in four has no recurring character at all (pure environment, weather, objects, reflections, or craft).
- No location hosts more than about one scene in six, and never more than two scenes in a row. When the narration dwells on one image for a long stretch (a pendulum, a scale), alternate its home location with the story's own places and with everyday echoes of it instead of staying in one place.
- A scene keeps story people where the narration has them at those cues: never place them somewhere they only reach later, and never cast a character before the line that first names them.
- Example characters appear only in scenes covering their own lines, in a location and time of day that fit those lines, never in a location that belongs to another character's thread.
- A scene in a story place (where the narration's own story happens) keeps that place in the state the narration gives it at those cues: do not open, light, or resolve it before the narration does.
- Use a location marked [story place] only for cues where the narration's story happens there: its people, its events, its objects. Set abstract claims and metaphors (a beam walked across a void, a dial turning, a reflected head) in [symbolic place]s or [emblem space]s, even when they sit between story lines.
- An [emblem space] hosts only a principle shown as one or two solid symbols on its plain ground (or a character placed there like a figure on an emblem plate). When one cue's image is an emblem inside a longer scene, let that clip step out to its emblem space.
- Never write exact counts above three in an idea ("ten rays", "twelve thorns").
- Use the given IDs for location and characters. Plain JSON only.`;

const SHOTS_ANSWER = `Answer with one JSON object and nothing else:
{"shots": [{"clip": 12, "prompt": "..."}]}
with exactly one entry per clip listed, in the order listed.`;

export const SYSTEM_SHOTS = `You write prompts for LTX 2.5, a cinematographic text-to-video model: one prompt per B-roll clip of a narrated YouTube video essay. Voiceover plays over the finished video.

Write LTX 2.5 cinematographic prose:
- Write ONE flowing paragraph in present tense that reads like a director's shot note—never bullet lists, comma-separated tag soup, or labels like "Subject:", "Camera:", or "Lighting:".
- Structure each shot naturally in sequence:
  1. Shot size, angle, and framing early (a wide frame, tight macro close-up, eye-level medium shot, overhead top-down view) with clear foreground, midground, and background depth. Most shots sit at eye level: use a low angle only when the beat is about looking up at something tall (a towering pendulum, a stair into cloud), and never for most of a scene. Only a scene's first clip may call its frame "establishing". Do not open prompt after prompt with the same words: start some with the subject or its action ("Rain beads on the windshield as...", "The student plants his feet...") and give the framing after; never begin the way the listed recent prompts began.
  2. One clear, directional light source and atmosphere (e.g. cool overcast window light from the left, warm late-afternoon sunlight raking across wet stone, pale twilight glow over dark water)—never vague lighting words. Keep one time of day in a shot: no dawn light spreading under a twilight or night sky.
  3. Concrete subject and active physical motion right away.
  4. Chronological progression in ONE continuous shot with zero cuts, within the clip's action budget ("actions: at most N"): a short clip shows one clear physical action, a longer one up to two or three in order, joined by natural transitions ("as", "then", "slowly"). Each action needs about four seconds to read; when the beats outnumber the budget, show the main beat and let the rest become small details or leave them out.
  5. At most ONE deliberate camera move (slow push in, gentle pull back, steady pan, subtle tilt, smooth tracking glide, crane up) or a locked-off frame. Never combine two camera moves.

Unify merged beats & align with narration:
- Each clip gives "show" or "beats" derived from its narration lines. Honor that visual intent completely—it outranks the scene's default location or cast.
- Each clip names its "setting": stage the whole clip in that one place, using its LOCATION or OTHER SETTINGS entry for what is there and for its own light and colours (do not recolour it), but never copying the entry's wording: name the place in a few words of your own. Its fixed things keep the entry's own nouns in every clip (the brick furnace stays a brick furnace, the oak worktable an oak worktable), so every shot draws the same thing: reword the sentence around them, never the thing. Never open a doorway, window, shadow, reflection, mirror, screen, or backdrop onto a second place, and never bring another place's landmark objects (its pendulum, staircase, scale, cauldron) into this one.
- Match the narration exactly: when it recounts a concrete event or detail (she sets the phone face down, the coffee has gone cold), the prompt shows that, not a nearby moment.
- Keep the story's details true in every clip of its place: a drink the story calls cold never steams, a phone set face down shows no screen. A clip's "story so far here" lists what the story has set in that place; keep it unless the clip's own beats change it, but bring one in only when this clip's beats name it. A place's small props (the charm on the mirror, a cup in the holder) stay in the background as the place has them and never become a subject or start moving unless this clip's beats name them.
- When the narration tells the viewer to stand, rest or stay still, a person on screen does that, not the opposite (no walking across the bridge while it says "stand where you are").
- When a clip merges multiple lines ("beats"), fuse them into ONE continuous shot where the opening action evolves naturally into the closing beat (via a light shift, the cast's gesture, the camera move, or a grounded surreal transformation). A beat planned somewhere else is carried by this setting's own objects, light, or the cast's gesture, not by visiting that place or showing it in a reflection. That carried beat stays small: it never changes the setting's own state as the narration describes it (it does not flood a dark room with dawn, open its shutters, or end its night). Never insert cuts ("cut to", "transition to").
- Name one shot size for the opening, never two ("a wide frame opens close on a table"): a pull-back starts as a close shot and widens. The shot size you open with must match what the frame holds: a tight shot or close-up holds one subject or a detail of it, never a whole hall with its pillars and the sky beyond; a wide shot shows the place around its subject. A top-down view looks down on the ground and shows no horizon or sky.
- Keep bodies physically right for the setting: a driver reaches sideways for the door handle, not forward; a seated person stands before walking.
- Never call hands, arms or bodies "articulated", "jointed" or "hinged", whatever the style or the planned image says: the video model draws a mechanical or robot hand. Write a hand, a silhouette hand, her fingers.
- A beat marked [not here] whose people are in another place keeps its action with them: nobody in this clip performs it (the sage never sets down the book the absent scholars set down).
- Never bring water, rain, tides, waves, steam or weather into a setting that has none, in its entry or in the clip's own beats, and never act out a figure of speech: light that spreads "like a tide" is shown as light, never as a tide on the floor; a narrated mercy is not rain on the desert unless the image shows rain.
- Each beat keeps its own subject doing its own action. A person never mimes an object's motion (an arm swinging like the metronome, a hand turning the brazier as the ring would turn), and an object's action is never handed to the cast. When two beats cannot share one frame, show the beat whose subject the narration names (its pendulum, its scale) and drop the other, never the reverse.
- A setting marked "open": use the named place only when what the images show belongs there (glass tubes in a workshop, a tide pool on a cliff); otherwise stage the image on its own against a plain backdrop in the film's light and colours, with nothing of that place (no sailing boat crossing an observatory floor, no river running through a hall). An open clip keeps one backdrop from start to end: never let it give way to, open onto or turn into a landscape or another backdrop; show its images together in that one frame. Its things keep their scale and kind: a still pool never swells into an ocean breaking on a cliff.
- A setting's "Layout:" fixes where its things are: keep every one of them there in every clip (the steering wheel in front of the driver's seat, the door at her side), whatever the angle.
- Describe a setting in a few words, never by reciting its LOCATION entry: one telling detail of the place is enough, and the rest of the words go to subject and motion. When an earlier clip in the same place is listed, change the framing: another shot size, angle, or thing in the foreground.
- Each clip names its "cast": show exactly those people and nobody else. When the cast is nobody, show no person at all (only hands, if the image itself names them): never add a hand reaching in, a distant figure, a silhouette, a stranger walking through or an unseen presence moving things on your own. When the clip has a cast, a hand in its beats is that person's hand, at their side of the frame, never a second, unowned hand. When the cast says someone is in this place but off screen, frame on the place's things and keep their seat or spot out of frame: never show it empty.
- Leave out whoever is not in the shot without mentioning them: never write "no figure stands", "nobody", "an empty ledge" or "the empty driver's seat". The video model reads the person or the seat and may draw it; describe only what is there.
- Grounded surrealism is welcome when the beat calls for it—describe impossible physics with calm, concrete physical precision (how shadows fall, how water ripples, how reflections move). Never use unfilmable buzzwords (vibrational energy, astral aura, planes of consciousness, mystical frequencies).
- ${LIGHT_RULE}
- A setting marked [emblem space] is a plain ground, not a room: stage one clear arrangement of the clip's one or two symbols, or its person placed like a figure on an emblem plate, framed flat-on or symmetrically, with slow deliberate motion (a balance settling, a ring turning, a vessel filling). Things may hang in the air there and take any scale, each named with its material and colour. Add no walls, floor plan or other objects, and keep the ground as its entry describes it: no shore, waves, sand, reeds or weather it does not have. Never write the word "emblem" in the shot or its frame: the models draw it as a crest or a laurel wreath.
- No readable text, letters, numerals, diagrams, captions, or legible pages. Books, notebooks and scrolls appear closed or from afar, never open with their pages or turning in a draught. A screen is its object and its light (a matte-black laptop, a phone's cool glow on a face, a dark pane), never what it shows: no messages, notifications, counts, an inbox or an app.

Style, motion, and silence hygiene:
- Every clip MUST contain clearly visible physical movement: hands working, water rippling, cloth or hair catching a draft, reflections shifting, rain streaking, prisms sweeping across a surface, doors opening, steam rising. Never a frozen scene or a person standing motionless.
- Aim closely for the word target given per clip. Spend words on visual composition, directional light, and evolving motion—skip microscopic details LTX 2.5 cannot resolve cleanly.
- Characters: the first time a character appears in a prompt, name them by their tag exactly as given, word for word and starting with "the" (the woman in the trench coat sets...). After that, refer to them by the pronoun their cast line gives (never another one, whatever the narration's own wording) or the tag's last noun (the woman); never write the full tag twice in one prompt. Never paraphrase the tag or capitalize it mid-sentence. Give full appearance only on the first close shot of that character in the scene, never both tag and full description together.
- No exact counts above three (not "twelve crows", "ten sunbeams"): the video model cannot keep them. Write "a flock of crows", "a fan of sunbeams".
- The film's style line, with its medium, palette and texture, is added to every prompt automatically. Do not restate it: never copy the LOOK's own wording (its medium, its named colours, its paper or grain or vellum, its way of lighting such as rear projection or translucent screens) into a prompt. Never use the LOOK's texture words either (dust motes, grain, fibres, paper edges). Name a colour or material only where it belongs to a thing in this shot (the amber dashboard light, a brass weight), and spend the words on subject, motion and light instead.
- A setting marked [story place] shows only what is really there: carry a metaphor with its real objects, light or the person's gesture, never with impossible changes or objects from elsewhere.
- Never write a location's name from the treatment ("the Starfield Observatory", "the Parked Car Interior"): the video model has never heard of it. Describe what is there instead (an open stone terrace with brass rings against a starry sky, a small car's cabin).
- Never show something beyond or through a window, windshield or glass that belongs to another place (a kite climbing outside the car): keep what the clip shows inside its one setting.
- When the style is fixed (such as muted 1990s cel anime with LoRA), NEVER write style words (anime, cel, cel-shaded, two-tone, line art, watercolor, ink outlines, painterly, film grain, desaturated, photorealistic, live-action). Instead stage clean silhouettes, bold atmospheric lighting, flowing fabric/water/weather, and uncluttered backgrounds that animate cleanly in that medium.
- Never use AI quality buzzwords: cinematic, stunning, epic, beautiful, breathtaking, masterpiece, 4k, 8k, hyperrealistic, award-winning. No quotation marks.
- Nobody speaks, recites, chants, or moves their lips: people act in complete silence.
- Sound: when the message says SOUND: OFF, describe NO sound or audio at all. Only when SOUND: ON, end with one concise sentence starting with "Audio:" describing subtle ambient foley, ending with "no music, no speech."
- Vary shot sizes, angles, and opening phrases from clip to clip, and avoid repeating overused spiritual clichés (candles, lanterns, dust motes, window-staring) when fresher visuals serve the narration.
- Each clip renders independently: never refer to other clips ("the same room", "again", "another angle") or meta-structure ("two beats", "continuous take").

${SHOTS_ANSWER}`;

/**
 * What the shot writer is told when each clip starts on a first frame: a still picture an image model draws from
 * the reference pictures, which the video model then animates. The frame carries the layout; the prompt, motion.
 */
export const SHOTS_FIRST_FRAME_RULES = `FIRST FRAMES: every clip starts on a still picture that an image model draws first, from the reference pictures of its cast and its place, and the video model animates from that picture. So write two texts for each clip:
- "frame": the clip's opening moment as one still picture, in one present-tense paragraph of about 80 words. Give the shot size and camera angle, and where the camera stands; who is where in the frame, their pose caught mid-action and which way they face; the setting's fixed things placed in the frame relative to the people and to the camera (the steering wheel directly in front of her, the door at her left, the windshield ahead of her with the mirror above it), so the layout is exactly what a real place of that kind has; what is in the foreground, midground and background; the one directional light and the time of day. A still has no motion: no camera move, no "then", nothing that begins or happens after this instant, no sound. Things that keep moving (rain on the glass, a swinging charm) are described as they look in that instant.
- "prompt": what happens from that frame, for the video model that starts on it: the clip's actions in order within its action budget, the one camera move or a locked-off frame, and how the light or the things in the frame change. Name the cast by their tag the first time, as always. Do not describe the setting again or place its things anew: the frame already holds them, and the prompt says only what moves. Nothing in the frame changes place (the steering wheel stays where the frame put it), and the camera keeps the frame's angle apart from its one move. Never point at the frame ("from this frame", "in the opening image"): begin with the subject or its action.
- When a clip lists "views" of its setting, pick the one its frame is seen from and give its key as "view": the frame's camera stands exactly there, so its things sit as that view shows them. Pick the view that suits the framing and vary it across the scene's clips.
- When a clip gives one camera its setting is "seen from" instead, its place has a single picture, taken from that camera, and the image model draws every frame there from that picture's side of the room: it cannot turn round. Give that key as "view" and write the frame from that side: closer or wider, higher or lower, turned a little, but never from the opposite side or a reverse angle, and never "from the window" or "from the right side" when the picture is not. Put each person where that camera sees them as the layout places them: a person at a desk that faces the window faces the window, so this camera sees their back or their side, never their face across the desk. Vary the shot by its size and what fills it, not by moving the camera round the room. A place's layout gives left and right as a person in the place sees them; a camera that faces that person sees the two sides swapped (a window at her left is on the right of the picture). Each view says what its camera sees and on which side: place the fixed things in the frame as the chosen view has them, with left and right as the camera sees them.
- A setting with neither "views" nor "seen from" also has one picture, a wide eye-level view of the whole place, and the image model keeps that picture's side of it: write its frames closer or wider, higher or lower, but never a reverse angle or a view from the far side looking back.
- When a setting has several of one thing that differ (archways that frame hills, sea and sky; a door to the street and a door to the garden), a frame that shows more than one of them says what each one in view shows, as the layout places them: "the middle archway frames the blue sea, the left one the terraced hills". A frame about one of them is framed tightly enough that the others are out of view. Told only "looking out through the archway toward the sea", the image model puts the sea in every archway.
- In a close-up, macro or overhead frame, give each small thing its size against a hand or something everyone knows ("a toy boat the length of a hand", "a seed the size of a fingernail"), and show only the part of anything large that fits behind it ("the foot of a chair leg"). Told only "a small carved wooden boat beside a chair", the image model drew the boat as big as the chair. Call a frame "establishing" only when it is wide: the image model draws an "establishing close-up" as a wide shot.
- Say what each person sits or stands on and where their legs and feet are: "sits cross-legged on the paving beside the pool", "sits on the bench at the basin's far side, feet on the paving". Never "sits on the edge facing the water", which the image model draws with the legs in the water; a person is in water only when the image puts them there.
- The shot structure above is split between the two: the framing and light go in the frame; the motion, its progression and the camera move go in the prompt.
- Both texts follow every other rule (the cast, the story facts, no location names, no style or look words, no quality buzzwords, no exact counts above three, no absent people named). The word target given for each clip is the prompt's; the frame has its own. With SOUND: ON, the "Audio:" sentence ends the prompt, never the frame.

Answer with one JSON object and nothing else:
{"shots": [{"clip": 12, "frame": "...", "prompt": "...", "view": "passenger"}]}
with exactly one entry per clip listed, in the order listed; leave "view" out when the clip lists no views.`;

/** The shot writer's instructions: with first frames, the answer carries a frame and a motion prompt per clip. */
export function shotsSystemPrompt(firstFrames = false, frameGrid?: FrameGridId): string {
  return forVideoModel(firstFrames ? `${SYSTEM_SHOTS.slice(0, -SHOTS_ANSWER.length)}${SHOTS_FIRST_FRAME_RULES}` : SYSTEM_SHOTS, frameGrid);
}

export const SAMPLE_SRT_20 = `1
00:00:00,000 --> 00:00:02,400
Welcome back to the sanctum of forgotten lore.

2
00:00:02,600 --> 00:00:05,200
Tonight we descend into the alchemical chambers of medieval Prague.

3
00:00:05,500 --> 00:00:07,900
Join us as we uncover the craft of the furnace keepers.

4
00:00:08,100 --> 00:00:10,600
Subscribe if you wish to walk these hidden corridors each week.

5
00:00:11,000 --> 00:00:13,400
Beneath the castle hill, narrow stone cellars glowed through winter nights.

6
00:00:13,700 --> 00:00:16,200
A master distiller stoked brick ovens with dry birchwood.

7
00:00:16,500 --> 00:00:19,100
Glass alembics trembled as pale vapour rose through curved copper necks.

8
00:00:19,400 --> 00:00:21,800
Each droplet fell into a darkened flask like liquid silver.

9
00:00:22,200 --> 00:00:24,600
His young apprentice ground cinnabar ore in a heavy iron mortar.

10
00:00:25,000 --> 00:00:27,500
Red dust clung to his knuckles as the brass pendulum swung overhead.

11
00:00:27,800 --> 00:00:30,200
Outside in the lane, sleet rattled across the cobblestones.

12
00:00:30,500 --> 00:00:33,100
Night watchmen passed with hooded lanterns along the river wall.

13
00:00:33,400 --> 00:00:35,900
Inside the cellar, the master poured molten antimony into a clay mould.

14
00:00:36,200 --> 00:00:38,700
Blue sparks scattered across the soot-blackened workbench.

15
00:00:39,000 --> 00:00:41,400
He plunged the cooling crucible into a wooden bucket of cold well water.

16
00:00:41,700 --> 00:00:44,200
Thick white steam billowed toward the vaulted ceiling stones.

17
00:00:44,600 --> 00:00:47,000
Thank you for keeping watch with us in the archive tonight.

18
00:00:47,300 --> 00:00:49,800
Share your thoughts on these forgotten workshops below.

19
00:00:50,100 --> 00:00:52,500
Like and subscribe to keep the lantern lit for our next inquiry.

20
00:00:52,800 --> 00:00:55,330
Until next time, walk carefully between the shadows.
`;
