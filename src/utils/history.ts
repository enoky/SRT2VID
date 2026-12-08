import type { ClipChangeReason, ClipRecord, ClipSnapshot } from '../types';

/** Earlier versions kept per clip: enough to step back from a bad rewrite, small enough that every save stays light. */
export const HISTORY_LIMIT = 3;

/** The part of a clip a version holds. */
function content(clip: Pick<ClipRecord, 'prompt' | 'framePrompt' | 'view'>): string {
  return `${clip.prompt.trim()}\n${(clip.framePrompt || '').trim()}\n${clip.view || ''}`;
}

function hasContent(clip: Pick<ClipRecord, 'prompt' | 'framePrompt'>): boolean {
  return clip.prompt.trim().length > 0 || (clip.framePrompt || '').trim().length > 0;
}

export function snapshotOf(clip: ClipRecord, reason: ClipChangeReason, now: Date, batch?: string): ClipSnapshot {
  return {
    savedAt: now.toISOString(),
    reason,
    ...(batch ? { batch } : {}),
    source: clip.source,
    prompt: clip.prompt,
    ...(clip.framePrompt !== undefined ? { framePrompt: clip.framePrompt } : {}),
    ...(clip.view !== undefined ? { view: clip.view } : {}),
    ...(clip.writtenForFirstFrame !== undefined ? { writtenForFirstFrame: clip.writtenForFirstFrame } : {}),
    ...(clip.writtenForReferences !== undefined ? { writtenForReferences: clip.writtenForReferences } : {}),
  };
}

/** The history with a version added, the oldest dropped past the limit. A version equal to the newest is not added twice. */
export function pushSnapshot(history: ClipSnapshot[] | undefined, snapshot: ClipSnapshot): ClipSnapshot[] {
  const list = history ? [...history] : [];
  const last = list[list.length - 1];
  if (last && content(last) === content(snapshot)) {
    list[list.length - 1] = { ...last, savedAt: snapshot.savedAt, reason: snapshot.reason, batch: snapshot.batch };
  } else {
    list.push(snapshot);
  }
  return list.slice(-HISTORY_LIMIT);
}

/**
 * The clips after an operation, each whose prompt, frame or view it replaced carrying the version it had before.
 * A clip that had nothing written gains no version. Comparing against the clips as they were when the operation
 * started gives the same result however often it runs, so finished scenes and the final save agree.
 */
export function recordChanges(
  before: ClipRecord[],
  after: ClipRecord[],
  reason: ClipChangeReason,
  options: { now?: Date; batch?: string } = {}
): ClipRecord[] {
  const now = options.now ?? new Date();
  const byIndex = new Map(before.map((c) => [c.index, c]));
  return after.map((clip) => {
    const old = byIndex.get(clip.index);
    if (!old || !hasContent(old) || content(old) === content(clip)) return clip;
    return { ...clip, history: pushSnapshot(old.history, snapshotOf(old, reason, now, options.batch)) };
  });
}

/**
 * The clip with an earlier version put back. What it showed until now becomes a version in its turn, so a restore
 * can itself be undone. The checker's findings are left to the caller to work out again.
 */
export function restoreVersion(clip: ClipRecord, historyIndex: number, now = new Date()): ClipRecord {
  const history = clip.history ?? [];
  const chosen = history[historyIndex];
  if (!chosen) return clip;
  const rest = history.filter((_, i) => i !== historyIndex);
  const prompt = chosen.prompt;
  return {
    ...clip,
    prompt,
    framePrompt: chosen.framePrompt,
    view: chosen.view,
    writtenForFirstFrame: chosen.writtenForFirstFrame,
    writtenForReferences: chosen.writtenForReferences,
    source: chosen.source === 'brand' ? clip.source : prompt.trim() ? chosen.source : 'pending',
    status: prompt.trim() ? 'ready' : 'pending',
    error: undefined,
    rewritten: false,
    history: hasContent(clip) ? pushSnapshot(rest, snapshotOf(clip, 'restore', now)) : rest,
  };
}

/** Clips whose newest version was replaced by this batch: what undoing the batch puts back. */
export function clipsInBatch(clips: ClipRecord[], batch: string): ClipRecord[] {
  return clips.filter((c) => {
    const last = c.history?.[c.history.length - 1];
    return last?.batch === batch;
  });
}

/** Undoes a batch: each clip it changed, and that nothing changed since, gets its version from before the batch back. */
export function undoBatch(clips: ClipRecord[], batch: string, now = new Date()): { clips: ClipRecord[]; restored: number } {
  let restored = 0;
  const next = clips.map((c) => {
    const history = c.history ?? [];
    if (history[history.length - 1]?.batch !== batch) return c;
    restored++;
    return restoreVersion(c, history.length - 1, now);
  });
  return { clips: next, restored };
}

export function newBatchId(): string {
  return `batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Words for what replaced a version, for the Clips tab. */
export const CHANGE_REASON_LABELS: Record<ClipChangeReason, string> = {
  edit: 'your edit',
  regenerate: 'Regenerate',
  retry: 'Retry failed',
  fix: 'Fix flagged',
  convert: 'Convert format',
  scene: 'Regenerate scene',
  binding: 'Fix bindings',
  reset: 'Reset unedited',
  restore: 'a restore',
};
