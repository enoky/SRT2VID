import { SAME_PLACE_LINE, STORYBOARD_FILE, STORYBOARD_FORMAT, type Storyboard, type StoryboardTask } from './storyboard';

/**
 * Checking the pictures before the video stage. The runner pauses after the references and after the frames; each
 * picture takes seconds to draw again where its clip takes minutes, so this is the cheapest place to catch a wrong
 * person, an impossible layout, extra hands or readable text. Gemini looks at each frame beside the pictures it was
 * drawn from, and at each reference picture against its prompt, and the ones it flags become a list of keys for the
 * runner's "Make these again" box. A reference is checked first: every frame of that person or place copies it.
 */

/** A file the user chose: its path inside the chosen folder or zip, and when it was last changed. */
export interface ResultFile<T = unknown> {
  path: string;
  lastModified: number;
  source: T;
}

/** The runner moves set-aside results into this folder of their stage; they are never the current take. */
export const REPLACED_FOLDER = 'replaced';

const RESULT_NAME = /^(.+)_seed\d+\.(png|jpe?g|webp)$/i;

/** The task key a runner result is named after (`frame_clip0004_seed123.png` → `frame_clip0004`), or null. */
export function resultKey(path: string): string | null {
  const parts = path.split(/[\\/]/);
  if (parts.slice(0, -1).some((part) => part === REPLACED_FOLDER)) return null;
  const match = RESULT_NAME.exec(parts[parts.length - 1]);
  return match ? match[1] : null;
}

/** The newest image result of each task key, as the runner picks it. */
export function newestResults<T>(files: ResultFile<T>[]): Map<string, ResultFile<T>> {
  const best = new Map<string, ResultFile<T>>();
  for (const file of files) {
    const key = resultKey(file.path);
    if (!key) continue;
    const current = best.get(key);
    if (!current || file.lastModified > current.lastModified) best.set(key, file);
  }
  return best;
}

/** The file name of a result, the part the runner's set-aside and Drive keep the same for one take. */
export function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1];
}

/** A storyboard read from storyboard.json text, or null when it is not one. */
export function parseStoryboard(text: string): Storyboard | null {
  try {
    const data = JSON.parse(text) as Partial<Storyboard>;
    if (data?.format !== STORYBOARD_FORMAT || !Array.isArray(data.stages)) return null;
    return data as Storyboard;
  } catch {
    return null;
  }
}

/** Whether a path names a storyboard.json. */
export function isStoryboardFile(path: string): boolean {
  return fileName(path).toLowerCase() === STORYBOARD_FILE;
}

/** One picture the frame was drawn from, in its prompt's order. */
export interface FramePicture {
  key: string;
  label: string;
}

export type CheckedStage = 'references' | 'views' | 'frames';

export interface FrameToCheck {
  key: string;
  label: string;
  /** Its stage: a reference picture (a character sheet or a place) or a place's view is checked against its prompt. */
  stage: CheckedStage;
  narration: string;
  purpose?: string;
  prompt: string;
  pictures: FramePicture[];
}

function placeholderKeys(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return items.filter((item): item is string => typeof item === 'string' && item.startsWith('@')).map((item) => item.slice(1));
}

/**
 * The pictures of a storyboard to check, in stage order (references, views, then frames), each with the pictures it
 * was given (labelled from their own tasks).
 */
export function picturesToCheck(storyboard: Storyboard, stages: CheckedStage[] = ['references', 'views', 'frames']): FrameToCheck[] {
  const tasks = new Map<string, StoryboardTask>();
  for (const stage of storyboard.stages) for (const task of stage.tasks) tasks.set(task.key, task);
  return stages.flatMap((name) =>
    (storyboard.stages.find((stage) => stage.name === name)?.tasks ?? []).map((task) => ({
      key: task.key,
      label: task.label,
      stage: name,
      narration: task.narration ?? '',
      ...(task.purpose ? { purpose: task.purpose } : {}),
      prompt: typeof task.params.prompt === 'string' ? task.params.prompt : '',
      pictures: placeholderKeys(task.params.image_refs).map((key) => ({
        key,
        label: key.startsWith('frame_')
          ? `${String(task.params.prompt ?? '').includes(SAME_PLACE_LINE) ? 'an earlier shot in this same place' : 'an earlier shot of this scene with the same people'} (${tasks.get(key)?.label ?? key})`
          : tasks.get(key)?.label ?? key,
      })),
    }))
  );
}

/** The frames of a storyboard, each with the pictures it was given (labelled from their own tasks), in order. */
export function framesToCheck(storyboard: Storyboard): FrameToCheck[] {
  return picturesToCheck(storyboard, ['frames']);
}

/** The frames drawn from each picture, so a reference made again after the frames can name the frames to redo. */
export function framesDrawnFrom(storyboard: Storyboard): Map<string, string[]> {
  const using = new Map<string, string[]>();
  for (const frame of framesToCheck(storyboard)) {
    for (const picture of frame.pictures) using.set(picture.key, [...(using.get(picture.key) || []), frame.key]);
  }
  return using;
}

export type FrameProblemKind = 'identity' | 'layout' | 'anatomy' | 'text' | 'prompt' | 'style';

export interface FrameProblem {
  kind: FrameProblemKind;
  severity: 'remake' | 'minor';
  detail: string;
}

export interface FrameVerdict {
  verdict: 'ok' | 'minor' | 'remake';
  problems: FrameProblem[];
}

export const PROBLEM_LABELS: Record<FrameProblemKind, string> = {
  identity: 'Wrong person',
  layout: 'Layout',
  anatomy: 'Hands or body',
  text: 'Readable text',
  prompt: 'Not what was asked',
  style: 'Different look',
};

const KINDS = new Set<string>(Object.keys(PROBLEM_LABELS));

/** Gemini's answer made safe: unknown kinds dropped, and the verdict at least as bad as its worst problem. */
export function normalizeVerdict(raw: unknown): FrameVerdict {
  const data = (raw ?? {}) as { verdict?: unknown; problems?: unknown };
  const problems: FrameProblem[] = (Array.isArray(data.problems) ? data.problems : [])
    .filter(
      (p): p is FrameProblem =>
        !!p && typeof p === 'object' && KINDS.has((p as FrameProblem).kind) && typeof (p as FrameProblem).detail === 'string'
    )
    .map((p) => ({ kind: p.kind, severity: p.severity === 'remake' ? 'remake' : 'minor', detail: p.detail.trim() }));
  let verdict: FrameVerdict['verdict'] =
    data.verdict === 'remake' || data.verdict === 'minor' ? data.verdict : 'ok';
  if (problems.some((p) => p.severity === 'remake')) verdict = 'remake';
  else if (verdict === 'ok' && problems.length > 0) verdict = 'minor';
  return { verdict, problems };
}

export const FRAME_CHECK_SYSTEM = [
  'You check still frames drawn by an image model before a video model animates them. Each frame is the opening of',
  'one shot in a narrated video. You see the reference pictures the frame was drawn from, then the frame, then the',
  'prompt it was drawn from. A frame that is wrong now costs minutes of video to redo later, so look closely; but a',
  'frame that is fine must pass, because every remake costs time too.',
  'Some of what you check are the reference pictures themselves, drawn before any frame: a character sheet (one',
  'person, head to toe, on a plain background) or a place picture (an empty place, or a bare open ground). Every frame',
  'of that person or place copies it, whatever the frame prompt says, so judge it against its own prompt strictly.',
  '',
  'Report each problem you can see, with one of these kinds:',
  '- identity: a person does not match their reference picture (face, age, hair, build, clothes), a person is',
  '  missing or doubled, or someone who is not asked for appears as a main figure.',
  '  Respect intentional age variants, changed footwear and wardrobe specified by the shot. A sheet supplies likeness.',
  '  Check only the opening instant. A subject reserved for a later reveal must be absent.',
  '- layout: something is physically impossible or misplaced: a steering wheel on the passenger side or on a door,',
  '  a person sitting in mid-air or merged into furniture, a person standing, sitting or kneeling in water the',
  '  prompt does not put them in (on top of it as on a floor is right when the prompt says so), objects floating,',
  '  broken perspective, things that the prompt places in a certain',
  '  spot somewhere else, or one opening (an archway, a window) showing what the layout gives another (the sea',
  '  through every archway when only the middle one looks out on it), or a thing drawn at the wrong size for what',
  '  it is (a toy boat as big as a chair).',
  '- anatomy: extra or missing fingers, hands, arms or legs, twisted joints, a distorted face.',
  '- text: readable letters, words, numbers, signs, captions, logos or watermarks anywhere in the frame.',
  '- prompt: the main subject, action or place the prompt asks for is missing, or the framing is clearly not',
  '  the one asked for (a close-up asked, a wide shot drawn).',
  '- style: the frame has a clearly different look from the reference pictures (a photograph where they are',
  '  painted, or the reverse).',
  '',
  'Severity: remake when a viewer would notice it while the shot plays, or the video would carry it on (a wrong',
  'face, an impossible layout, extra hands in view, readable text, a missing main subject). minor for small things',
  'a viewer would not notice in motion. Ignore what a shot description cannot settle, such as an exact shade.',
  'A picture named as an earlier shot of this scene with the same people is there to carry over their clothes, what',
  'they hold and the light: a change in those is a problem (identity for clothes, prompt for props). Its framing and',
  "its people's poses are not to be copied: a frame that repeats them where its prompt asks for another framing,",
  'pose, direction or action is a prompt problem (a close-up asked, its wide view drawn again; walking up asked,',
  'walking down drawn as in the earlier shot).',
  'A picture named as an earlier shot in this same place is there to keep the place looking the same: a fixture,',
  'piece of furniture, material or colour of the place that differs from it is a layout problem; different people,',
  'poses or framing are not.',
  'For a reference picture: a place picture with any person or figure in it, or with things its prompt does not',
  'describe (trees, grass or a building on a bare ground, a meadow round water, plants or ivy in a room that has',
  'none, portholes, windows or gaps to the sky in a closed hold or cellar), is a remake prompt problem; a character sheet in clothes, accessories or props its prompt does not name',
  '(a sash, a cape, a hat, a bag), or with a second figure, is a remake identity problem; a sheet on a background',
  'that is not plain is a prompt problem.',
  'Describe each problem in one short sentence that says where in the frame it is.',
  'Verdict: remake if any problem is remake, minor if there are only minor problems, ok if there are none.',
].join('\n');

/**
 * The text sent after the images: which prompt picture each image is, then the prompt and the narration. The prompt
 * calls its pictures <Picture N> in image_refs order; an image whose file was not found is skipped, so the images are
 * numbered separately and mapped here.
 */
export function frameCheckPrompt(frame: FrameToCheck, sentKeys: Set<string>): string {
  const lines: string[] = [];
  const reference = frame.stage !== 'frames';
  const what = reference ? (frame.key.startsWith('char_') ? 'character sheet' : frame.key.startsWith('obj_') ? 'object study' : 'place picture') : 'frame';
  if (reference) {
    lines.push(
      `This is a reference picture, not a frame: a ${what} (${frame.label}). Every frame of this ${frame.key.startsWith('char_') ? 'person' : frame.key.startsWith('obj_') ? 'object' : 'place'} copies it, so check it against its prompt alone.`
    );
  }
  let image = 0;
  if (frame.pictures.length) {
    lines.push(`The prompt below names the pictures the ${what} was drawn from as <Picture 1>, <Picture 2> and so on:`);
    frame.pictures.forEach((picture, i) => {
      const shown = sentKeys.has(picture.key) ? `image ${++image} above` : 'not shown here, so do not judge against it';
      lines.push(`- <Picture ${i + 1}>: ${picture.label} (${shown})`);
    });
  } else {
    lines.push(`The ${what} was drawn from text alone.`);
  }
  lines.push(`The ${what} to check is image ${image + 1}, the last image above.`);
  lines.push('', `The ${what}'s prompt:\n${frame.prompt}`);
  if (frame.purpose) lines.push(`Narrative purpose: ${frame.purpose}. Check whether the still sets up this idea. Flag an unrelated or contradictory image as a prompt problem. Allow symbolic representation, intentional stillness and reveals that only happen later.`);
  if (frame.narration) lines.push('', `The narration over this shot (for context only): ${frame.narration}`);
  return lines.join('\n');
}

/** The keys to paste into the runner's "Make these again" box, in timeline order. */
export function remakeKeys(verdicts: Map<string, FrameVerdict>, includeMinor = false): string {
  return [...verdicts.entries()]
    .filter(([, v]) => v.verdict === 'remake' || (includeMinor && v.verdict === 'minor'))
    .map(([key]) => key)
    .sort()
    .join(' ');
}
