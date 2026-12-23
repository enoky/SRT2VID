export type TabId = 'setup' | 'cut' | 'write' | 'clips' | 'export';

export type ThinkingChoice = 'default' | 'low' | 'medium' | 'high';

export type StyleLinePosition = 'start' | 'end';

export type VisualWorldMode =
  | 'mundane-mystical'
  | 'everyday-hermetics'
  | 'modern-everyday'
  | 'timeless-mythic'
  | 'nature-macro';

export type MetaphorBoldness =
  | 'grounded-and-symbolic'
  | 'grounded-surreal'
  | 'strictly-grounded'
  | 'bold-surreal';

export interface CreativeDirectionSettings {
  visualWorld: VisualWorldMode;
  metaphorBoldness: MetaphorBoldness;
  hookBoost: boolean;
  channelBrief: string;
}

export interface MotifUsageStat {
  id: string;
  label: string;
  searchTerm: string;
  count: number;
  threshold: number;
  saturated: boolean;
  clipIndices: number[];
}

export interface SrtCue {
  number: number; // 1..N
  start: number; // seconds
  end: number; // seconds
  text: string;
}

export interface SrtParseResult {
  cues: SrtCue[];
  totalDuration: number;
  repairs: string[];
  encoding: 'utf-8' | 'windows-1252';
}

export type FrameGridId = 'ltx2' | 'minimax_h3';

export interface FrameGridSpec {
  id: FrameGridId;
  label: string;
  /** Legal counts are step * k + offset, from minFrames to maxFrames */
  step: number;
  offset: number;
  minFrames: number;
  maxFrames: number;
  /** WanGP model type suggested when this grid is picked */
  defaultModelType: string;
  modelFamilyPrefix: string;
  /** Video width and height must be multiples of this */
  resolutionStep: number;
  /** The video model's name as the planners and the shot writer are told it ("LTX 2.5", "MiniMax H3"). */
  promptName: string;
}

export interface CutSettings {
  h3Director?: 'narrative' | 'legacy';
  h3Detail?: 'full' | 'compact';
  h3Branding?: boolean;
  frameGrid: FrameGridId;
  mergeMinSeconds: number;
  maxClipSeconds: number;
  absorbPauses: boolean;
  correctDrift: boolean;
  /**
   * Seconds of quiet after the last line that the video runs on for, to match the silence SubGen pads the end
   * of the narration with. Missing on runs saved before it existed, which end on the last line.
   */
  endGapSeconds?: number;
  /**
   * A gap of at least this many seconds between two subtitles marks a new paragraph of the script (a TTS engine's
   * paragraph pause, as in Chatterbox's "Pause Between Paragraphs"). Clips break there when both sides can still be
   * rendered, and scenes start there. 0 turns it off; missing on runs saved before it existed, which ignore pauses.
   */
  paragraphPauseSeconds?: number;
}

export interface BrandPromptItem {
  id: string;
  coversLines: number;
  prompt: string;
}

export interface BrandingSettings {
  enabled: boolean;
  intro: BrandPromptItem[];
  outro: BrandPromptItem[];
}

export interface StyleSettings extends CreativeDirectionSettings {
  presetId: string;
  look: string;
  line: string;
  linePosition: StyleLinePosition;
  sound: boolean;
}

export interface ModelSettings {
  model: string;
  treatmentThinking: ThinkingChoice;
  shotsThinking: ThinkingChoice;
  concurrency: number;
  rpmLimit: number;
  spendingCapUsd: number;
}

export interface ModelPresetInfo {
  id: string;
  tier: 'free' | 'paid';
  tierLabel: string;
  summary: string;
  recommendedConcurrency: number;
  recommendedRpm: number;
  recommendedTreatmentThinking: ThinkingChoice;
  recommendedShotsThinking: ThinkingChoice;
  pricing: {
    inputPerMillion: number;
    outputPerMillion: number;
  };
}

export interface ExportSettings {
  modelType: string;
  resolution: string;
  firstQueueId: number;
  settingsVersion: number;
  lorasText: string;
  /** Settings of the Ref2VA storyboard export. Missing on runs saved before it existed. */
  storyboard?: StoryboardSettings;
}

/** Settings of the storyboard bundle that a chained WanGP queue runner turns into reference images, then Ref2VA clips. */
export interface StoryboardSettings {
  /** WanGP model type of the video stage: a MiniMax H3 Ref2VA preset, FastH3 Omni or a Singularity fine-tune. */
  videoModelType: string;
  /** WanGP model type that draws the character and location reference images. */
  referenceModelType: string;
  /** Size of each character reference image (multiples of 64). */
  characterResolution: string;
  /** Size of each location reference image (multiples of 64). */
  locationResolution: string;
  /** Also give each clip a reference image of its scene's location. */
  includeLocations: boolean;
  /** Ask the runner to stop after the reference images, so they can be checked before the video stage. */
  pauseAfterReferences: boolean;
  /**
   * Draw a first frame for each clip from its reference images, and start the clip on it: the still fixes the
   * layout of the shot (where the steering wheel is) before the video model moves anything.
   */
  firstFrames: boolean;
  /** Ask the runner to stop after the first frames, so they can be checked or remade before the video stage. */
  pauseAfterFrames: boolean;
  /**
   * Give each first frame the previous frame of its scene (same scene, same setting) as one more picture, so
   * clothes, props and their state, and the light carry over from shot to shot. The runner then makes the
   * frames in waves: the first frame of every scene, then the second, and so on.
   */
  continuityFrames: boolean;
  /**
   * Give the first frame a scene draws in a place the first frame the film drew in that place (an earlier scene's),
   * so the place and its things look the same each time the film returns to it. Missing on older settings: on.
   */
  placeContinuity: boolean;
  /**
   * Draw each story place from its fixed camera views (a views stage, edited from the place's picture with the
   * camera moved), and give a frame the view it is seen from. Off: a frame gets the place's own picture and its
   * own words set the camera. Off by default: H3-Image kept the place picture's angle in every view.
   */
  cameraViews: boolean;
  /** Draw H3-Image pictures in 4 steps with its pDMD accelerator LoRA instead of the default 6. */
  fastImages: boolean;
  /** Put the Export tab's LoRAs (and their trigger words) on the video stage too. */
  applyLoras: boolean;
  /**
   * Write prompts for these reference images: each character's look comes from their picture, so prompts
   * name them by tag and leave their appearance out.
   */
  writeForReferences: boolean;
}

export interface AppSettings {
  settingsSchemaVersion?: number;
  theme: 'dark' | 'light';
  model: ModelSettings;
  style: StyleSettings;
  branding: BrandingSettings;
  cut: CutSettings;
  export: ExportSettings;
}

export interface CutClipPlan {
  phrasePart?: 'before' | 'after';
  index: number; // 1-based render order
  firstCue: number;
  lastCue: number;
  partIndex: number; // 1-based if split, else 1
  partTotal: number; // 1 if not split
  narration: string;
  cueStart: number;
  cueEnd: number;
  slotStart: number;
  slotEnd: number;
  cueSeconds: number;
  slotSeconds: number;
  targetSeconds: number;
  frames: number;
  actualSeconds: number;
  deltaSeconds: number;
  driftAfter: number;
  timelineIn: number;
  timelineOut: number;
  brandSlot?: {
    section: 'intro' | 'outro';
    itemIndex: number;
    prompt: string;
  };
}

export interface CutSummary {
  clipCount: number;
  totalFrames: number;
  totalSeconds: number;
  narrationSeconds: number;
  finalDriftSeconds: number;
  finalDriftFrames: number;
  peakDriftSeconds: number;
  maxFramesAllowed: number;
  mergedCount: number;
  splitCount: number;
  clampedCount: number;
  shortCueCount: number;
  warnings: string[];
}

export interface CutPlanResult {
  clips: CutClipPlan[];
  summary: CutSummary;
  brandingApplied: boolean;
  introCueEnd: number; // 0 if no branding
  outroCueStart: number; // Infinity if no branding
}

export type ClipSource = 'pending' | 'brand' | 'ai' | 'manual';
export type ClipStatus = 'pending' | 'ready' | 'failed';

export interface ClipIssue {
  rule: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface ClipRecord extends CutClipPlan {
  states?: { opening: string; ending: string; unchanged: boolean };
  shot?: ShotPlan;
  secondPrompt?: string;
  ambience?: string;
  review?: SemanticReview;
  repairAttempts?: number;
  runId: string;
  prompt: string;
  source: ClipSource;
  status: ClipStatus;
  error?: string;
  issues: ClipIssue[];
  rewritten: boolean;
  sceneNumber?: number;
  /**
   * Whether the AI wrote this prompt for reference pictures (people named by tag, their look left to the
   * picture) or with their full appearance. Missing on prompts written before this was recorded.
   */
  writtenForReferences?: boolean;
  /**
   * The clip's first frame as a still picture, for the image model that draws it: who and what is where, the
   * camera angle and light, no motion. Written with the prompt when first frames are on; the prompt then says
   * only what happens from that frame.
   */
  framePrompt?: string;
  /** Whether the AI wrote this clip as a first frame and a motion from it. Missing on older prompts. */
  writtenForFirstFrame?: boolean;
  /** The key of the camera view of its story place the first frame is seen from, when that place has views. */
  view?: string;
}

export interface TreatmentLook {
  style: string;
  palette: string;
  camera: string;
  light: string;
  texture: string;
}

export type CharacterPronoun = 'he' | 'she' | 'they';

/**
 * Which world a character belongs to. "text": a figure the source text or its history names (its teacher and
 * student, its author or translator), dressed for their own time. "present": a present-day person (the story's own
 * people, a stand-in for the viewer, an everyday example). Kept apart so the old teacher's student is never also
 * the viewer at a laptop.
 */
export type CharacterWorld = 'text' | 'present';

export interface TreatmentCharacter {
  id: string;
  name: string;
  kind: 'recurring' | 'example';
  lines?: string;
  tag: string;
  appearance: string;
  /** The pronoun every prompt uses for them, so parallel scenes never disagree. Missing on older treatments. */
  pronoun?: CharacterPronoun;
  /** Which world they belong to. Missing on older treatments, which are then not checked for it. */
  world?: CharacterWorld;
  /**
   * The first story line that says this character's proper name ("Tat", "Lena"), when it does. They are
   * never shown before it: a person the narration has not introduced yet would confuse the viewer.
   */
  firstNamedCue?: number;
}

export interface TreatmentLocation {
  id: string;
  name: string;
  description: string;
  /**
   * "story": where the narration's own story happens (the protagonist's car, office), kept to the story's
   * real events and objects. "symbolic": built for the essay's metaphors. "emblem": a plain ground for a principle
   * shown as a symbol. Missing on older treatments.
   */
  kind?: LocationKind;
  /**
   * Where a story place's fixed things are, seen by someone in it ("the driver's seat on the left with the
   * steering wheel directly in front of it"), so every shot of it keeps one geography. Story places only.
   */
  layout?: string;
  /** Fixed camera positions of a story place, each drawn once as a reference picture of the same layout. */
  views?: LocationView[];
  /**
   * The id of the location this one is another visit to: the same physical place at another time or in another
   * state (the car parked this morning, the car driving home yesterday). Its reference picture is redrawn from
   * that location's, so both show one place; its own description sets the light and state.
   */
  sameAs?: string;
}

/** One fixed camera position in a story place: its reference picture is the same layout seen from there. */
export interface LocationView {
  /** Short, file-name safe ("passenger"), unique within its location. */
  key: string;
  /** What the shot writer picks it by: "from the passenger seat". */
  name: string;
  /** Where the camera stands and what it sees, for its reference picture. */
  camera: string;
}

/**
 * "story": where the narration's own story happens. "symbolic": a room or landscape built for the essay's
 * metaphors. "emblem": a plain ground (night sky over still water, a gold ground) where a principle is shown as a
 * symbol arranged as on an emblem plate.
 */
export type LocationKind = 'story' | 'symbolic' | 'emblem';

export interface TreatmentScene {
  number: number;
  first_cue: number;
  last_cue: number;
  location: string;
  characters: string[];
  idea: string;
}

export interface Treatment {
  narrative?: NarrativePlan;
  title: string;
  look: TreatmentLook;
  characters: TreatmentCharacter[];
  locations: TreatmentLocation[];
  scenes: TreatmentScene[];
  images: Record<number, string>;
  styleFixed: string;
  sound: boolean;
  direction?: CreativeDirectionSettings;
}

export interface UsageStats {
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  estimatedCostUsd: number;
  calls: number;
}

export interface LogEntry {
  id: string;
  time: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface RunRecord {
  wordTimes?: WordTime[];
  planning?: NarrativeDraft;
  id: string;
  name: string;
  srtFileName: string;
  createdAt: string;
  updatedAt: string;
  cues: SrtCue[];
  srtRepairs: string[];
  cutSettings: CutSettings;
  cutSummary: CutSummary;
  brandingApplied: boolean;
  introCueEnd: number;
  outroCueStart: number;
  style: StyleSettings;
  branding: BrandingSettings;
  exportSettings: ExportSettings;
  treatment: Treatment | null;
  usage: UsageStats;
  logs: LogEntry[];
  clipCount: number;
  doneCount: number;
  errorCount: number;
}

export interface LoraSpec {
  file: string;
  strength: string;
  trigger: string;
}

export type SchemaId =
  | 'narrative' | 'storyReview' | 'beats' | 'library' | 'directedShots' | 'directedShotsFull' | 'critique' | 'alternative'
  | 'ping'
  | 'look'
  | 'places'
  | 'moreplaces'
  | 'layouts'
  | 'images'
  | 'scenes'
  | 'shots'
  | 'framecheck';

/** A picture sent with a Gemini call, before its text: base64 bytes and their type. */
export interface AskImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

export interface AskJsonOptions {
  maxOutputTokens: number;
  temperature?: number;
  thinking?: ThinkingChoice | 'minimal';
  label: string;
  signal?: AbortSignal;
  /** Pictures sent ahead of the text, in order. */
  images?: AskImage[];
}

export type AskJsonFn = <T>(
  system: string,
  user: string,
  schemaId: SchemaId,
  options: AskJsonOptions
) => Promise<T>;

export type WordTime = [word: string, start: number | null, end: number | null];
export interface StoryFinding {
  cue: number;
  category: 'meaning' | 'timing' | 'identity' | 'location' | 'continuity' | 'variety' | 'lighting';
  severity: 'blocking' | 'major' | 'advisory';
  reason: string;
  correction: string;
  preserve: string;
}
export interface Passage {
  treatment?: string;
  first: number;
  last: number;
  purpose: string;
  essential: string;
  pace: 'hook' | 'explanation' | 'history' | 'idea' | 'quiet' | 'reveal';
}

export interface Outline {
  title: string;
  argument: string;
  arc: string;
  motifs: string[];
  passages: Passage[];
}

export interface VisualBeat {
  visualClaim?: string;
  visualEvidence?: string;
  requiredElements?: string[];
  temporalMode?: 'moment' | 'sequence' | 'simultaneous' | 'comparison' | 'transformation';
  depictionMode?: 'literal' | 'historical' | 'metaphor' | 'symbolic' | 'demonstration' | 'reaction';
  emotionalIntent?: string;
  signature?: { subject: string; environment: string; action: string; framing: string; viewpoint: string; lighting: string; palette: string };
  essentialRefs?: string[];
  // Shot-specific imagery and references on either side of reveal.
  before?: string;
  after?: string;
  beforeRefs?: string[];
  afterRefs?: string[];
  cue: number;
  meaning: string;
  image: string;
  approach: string;
  mustShow: string;
  avoid: string;
  connection: string;
  motif: string;
  boundary: 'continue' | 'change' | 'contrast';
  /** Exact words introducing an indispensable change of shot inside this cue. */
  reveal: string;
  references: string[];
  continuity: 'independent' | 'identity' | 'place' | 'continue';
}

export interface VisualAsset {
  identity?: string;
  ageStage?: string;
  wardrobe?: string;
  environment?: string;
  period?: string;
  constraints?: string;
  id: string;
  kind: 'character' | 'location' | 'object';
  name: string;
  description: string;
}

export interface NarrativeDraft {
  stagingReviewed?: boolean;
  storyReview?: { findings: StoryFinding[]; processed: number[]; repaired: number[] };
  version: 1;
  outline: Outline;
  beats: VisualBeat[];
}

export interface NarrativePlan extends NarrativeDraft {
  assets: VisualAsset[];
  detail: 'full' | 'compact';
}

export interface ShotPlan {
  semantic?: boolean;
  edited?: boolean;
  lighting?: string;
  findings?: StoryFinding[];
  evidence?: string[];
  secondOnly?: string[];
  splitRole?: 'before' | 'after';
  version: 1;
  concept: string;
  purpose: string;
  references: VisualAsset[];
  continuity: VisualBeat['continuity'];
  locked: boolean;
  callback: boolean;
  cut?: { seconds: number; cue: number; phrase: string; source: 'word' | 'cue' | 'estimated' };
}

export interface SemanticReview {
  coverage?: number;
  temporalAccuracy?: number;
  referenceFit?: number;
  plausibility?: number;
  passageProgression?: number;
  version: 1;
  relevance: number;
  clarity: number;
  interest: number;
  education: number;
  progression: number;
  continuity: number;
  score: number;
  problem: string;
  blocker: string;
}
