import type { StyleSettings, TreatmentCheckpoint, TreatmentStageId } from '../types';

/** The treatment's passes in order, with the words the Write tab shows for each. */
export const TREATMENT_STAGES: ReadonlyArray<{ id: TreatmentStageId; label: string }> = [
  { id: 'look', label: 'Look and cast' },
  { id: 'kinds', label: 'Place kinds' },
  { id: 'places', label: 'More symbolic places' },
  { id: 'layouts', label: 'Story place layouts' },
  { id: 'images', label: 'Line images' },
  { id: 'redo', label: 'Image check' },
  { id: 'spread', label: 'Spreading crowded places' },
  { id: 'scenes', label: 'Scenes' },
  { id: 'vary', label: 'Varying repeated images' },
  { id: 'spread-final', label: 'Spreading crowded places again' },
  { id: 'redo-final', label: 'Final image check' },
];

export function stageIndex(stage: TreatmentStageId): number {
  return TREATMENT_STAGES.findIndex((s) => s.id === stage);
}

/** Whether a checkpoint whose next pass is `next` has already finished `stage`. */
export function stageDone(next: TreatmentStageId, stage: TreatmentStageId): boolean {
  return stageIndex(next) > stageIndex(stage);
}

/** FNV-1a, 32 bits, as hex: enough to tell whether a treatment's inputs changed. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * The fingerprint of what a treatment is planned from: the story lines, the style and creative direction, and the
 * lines the cut joins into one clip (the images keep each group in one place). Any change makes a checkpoint stale.
 */
export function treatmentFingerprint(input: {
  storyCues: ReadonlyArray<{ number: number; text: string }>;
  style: StyleSettings;
  clipGroups: ReadonlyArray<readonly [number, number]>;
  chunkMax: number;
}): string {
  const text = JSON.stringify({
    cues: input.storyCues.map((c) => [c.number, c.text]),
    style: input.style,
    groups: input.clipGroups,
    chunkMax: input.chunkMax,
  });
  return `${hashText(text)}-${text.length.toString(36)}`;
}

export function newTreatmentCheckpoint(fingerprint: string, chunkCount: number, title: string): TreatmentCheckpoint {
  return {
    version: 1,
    fingerprint,
    updatedAt: new Date().toISOString(),
    next: 'look',
    title,
    images: {},
    chunkCount,
    imageChunksDone: 0,
    scenesByChunk: Array.from({ length: chunkCount }, () => null),
  };
}

/**
 * The checkpoint to resume from: only one of this version, for these inputs, with its chunks laid out as now.
 * Anything else starts over.
 */
export function usableCheckpoint(
  checkpoint: TreatmentCheckpoint | undefined | null,
  fingerprint: string,
  chunkCount: number
): TreatmentCheckpoint | null {
  if (!checkpoint || checkpoint.version !== 1) return null;
  if (checkpoint.fingerprint !== fingerprint) return null;
  if (checkpoint.chunkCount !== chunkCount || checkpoint.scenesByChunk?.length !== chunkCount) return null;
  if (stageIndex(checkpoint.next) < 0) return null;
  if (stageDone(checkpoint.next, 'look') && (!checkpoint.look || !checkpoint.characters || !checkpoint.locations)) return null;
  if (stageDone(checkpoint.next, 'vary') && !checkpoint.treatment) return null;
  return checkpoint;
}

/** Where a checkpoint stands, in words: "Line images · chunk 4 of 5". */
export function describeCheckpoint(checkpoint: TreatmentCheckpoint): string {
  const stage = TREATMENT_STAGES[stageIndex(checkpoint.next)];
  const label = stage?.label ?? 'the next pass';
  const total = checkpoint.chunkCount;
  if (checkpoint.next === 'images' && total > 1) {
    return `${label} · chunk ${Math.min(total, checkpoint.imageChunksDone + 1)} of ${total}`;
  }
  if (checkpoint.next === 'scenes' && total > 1) {
    const done = checkpoint.scenesByChunk.filter(Boolean).length;
    return `${label} · ${done} of ${total} chunks done`;
  }
  return label;
}

/** Each pass as done, running next, or still to come, for the Write tab's checklist. */
export function checkpointStages(checkpoint: TreatmentCheckpoint): Array<{ id: TreatmentStageId; label: string; state: 'done' | 'next' | 'todo' }> {
  const at = stageIndex(checkpoint.next);
  return TREATMENT_STAGES.map((s, i) => ({ ...s, state: i < at ? 'done' : i === at ? 'next' : 'todo' }));
}
