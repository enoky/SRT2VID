import type { ClipRecord, Treatment } from '../types';

/** Hand-edited and branded clips: no bulk action ever rewrites them. */
export function isProtectedClip(clip: Pick<ClipRecord, 'source'>): boolean {
  return clip.source === 'manual' || clip.source === 'brand';
}

/** Clips the last writing attempt failed on. */
export function failedClips(clips: ClipRecord[]): ClipRecord[] {
  return clips.filter((c) => !isProtectedClip(c) && c.status === 'failed');
}

/** Written clips the checker flags: with errors, or with warnings too. */
export function flaggedClips(clips: ClipRecord[], includeWarnings = false): ClipRecord[] {
  return clips.filter(
    (c) =>
      !isProtectedClip(c) &&
      c.status !== 'failed' &&
      c.prompt.trim().length > 0 &&
      c.issues.some((i) => includeWarnings || i.severity === 'error')
  );
}

/** The format prompts are written in now: a first frame and a motion, or one whole shot; cast by tag, or in full. */
export interface PromptMode {
  firstFrames: boolean;
  references: boolean;
}

/**
 * The format a clip was written in. A prompt from before the format was recorded was written as one whole shot
 * with the cast's full appearance, the only format there was.
 */
export function clipPromptMode(clip: Pick<ClipRecord, 'writtenForFirstFrame' | 'writtenForReferences'>): PromptMode {
  return { firstFrames: Boolean(clip.writtenForFirstFrame), references: Boolean(clip.writtenForReferences) };
}

export function describePromptMode(mode: PromptMode): string {
  return `${mode.firstFrames ? 'as a first frame and a motion from it' : 'as one whole shot'}, ${
    mode.references ? 'naming the cast by tag (their look comes from their reference pictures)' : 'with the cast\'s full appearance'
  }`;
}

/**
 * Written clips whose format differs from the one prompts are written in now: AI clips that a batch can rewrite,
 * and hand-edited ones it leaves for the user.
 */
export function promptModeMismatches(clips: ClipRecord[], target: PromptMode): { convertible: ClipRecord[]; manual: ClipRecord[] } {
  const differs = (c: ClipRecord) => {
    const mode = clipPromptMode(c);
    return mode.firstFrames !== target.firstFrames || mode.references !== target.references;
  };
  const written = clips.filter((c) => c.source !== 'brand' && c.prompt.trim().length > 0 && differs(c));
  return {
    convertible: written.filter((c) => c.source !== 'manual'),
    manual: written.filter((c) => c.source === 'manual'),
  };
}

/** What a mismatched clip is asked to change, for the rewrite call. */
export function convertProblem(clip: ClipRecord, target: PromptMode): string {
  return `it was written ${describePromptMode(clipPromptMode(clip))}; write it again ${describePromptMode(target)}, keeping what it shows`;
}

/** The scene a clip belongs to: the one holding its first cue, else the last (as the prompt writer groups them). */
export function sceneNumberOf(clip: Pick<ClipRecord, 'firstCue'>, treatment: Pick<Treatment, 'scenes'>): number | undefined {
  const scenes = treatment.scenes;
  const scene = scenes.find((s) => clip.firstCue >= s.first_cue && clip.firstCue <= s.last_cue) ?? scenes[scenes.length - 1];
  return scene?.number;
}

/** Problems for a clip being written again on request: its own flags, and a fresh take. */
export function regenerateProblems(clip: ClipRecord): string[] {
  return [
    'write a fresh take on this clip, with its own framing, that shows its narration more exactly',
    ...clip.issues.map((i) => `${i.rule}: ${i.message}`),
  ];
}

/** Problems for a flagged clip: what the checker found. */
export function flagProblems(clip: ClipRecord, includeWarnings = false): string[] | null {
  const list = clip.issues.filter((i) => includeWarnings || i.severity === 'error').map((i) => `${i.rule}: ${i.message}`);
  return list.length > 0 ? list : null;
}
