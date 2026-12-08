import type { ClipRecord, RunRecord } from '../types';

/** Marks a file as a run backup of this app, so any other JSON is refused rather than half-imported. */
export const RUN_BACKUP_FORMAT = 'srt2vid-run-backup';
export const RUN_BACKUP_VERSION = 1;

/** One run, its clips and any treatment in progress, in one portable file. */
export interface RunBackup {
  format: typeof RUN_BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  run: RunRecord;
  clips: ClipRecord[];
}

export function newRunId(): string {
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function buildRunBackup(run: RunRecord, clips: ClipRecord[], now = new Date()): RunBackup {
  return {
    format: RUN_BACKUP_FORMAT,
    version: RUN_BACKUP_VERSION,
    exportedAt: now.toISOString(),
    run: structuredClone(run),
    clips: structuredClone(clips),
  };
}

export function backupFileName(run: Pick<RunRecord, 'name'>, now = new Date()): string {
  const stem = (run.name || 'run').trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'run';
  return `${stem}_backup_${now.toISOString().slice(0, 10)}.json`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const EMPTY_USAGE = { promptTokens: 0, outputTokens: 0, thinkingTokens: 0, estimatedCostUsd: 0, calls: 0 };

/**
 * Reads a run backup file. Checks its shape closely enough that a wrong or damaged file is refused with a reason
 * instead of opening a run that breaks the tabs, and fills in fields older runs may lack.
 */
export function parseRunBackup(text: string): { ok: true; backup: RunBackup } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' };
  }
  if (!isObject(data) || data.format !== RUN_BACKUP_FORMAT) {
    return { ok: false, error: 'This is not a run backup from this app.' };
  }
  if (typeof data.version !== 'number' || data.version > RUN_BACKUP_VERSION) {
    return { ok: false, error: `This backup is version ${String(data.version)}, newer than this app reads (${RUN_BACKUP_VERSION}).` };
  }
  const run = data.run;
  if (!isObject(run)) return { ok: false, error: 'The backup has no run.' };
  if (typeof run.id !== 'string' || !run.id) return { ok: false, error: 'The run has no id.' };
  if (typeof run.name !== 'string') return { ok: false, error: 'The run has no name.' };
  if (!Array.isArray(run.cues) || run.cues.length === 0) return { ok: false, error: 'The run has no subtitle cues.' };
  if (!run.cues.every((c) => isObject(c) && typeof c.number === 'number' && typeof c.text === 'string')) {
    return { ok: false, error: 'Some of the run\'s cues are damaged.' };
  }
  if (!isObject(run.cutSettings) || !isObject(run.cutSummary)) return { ok: false, error: 'The run has no cut settings.' };
  if (!isObject(run.style) || !isObject(run.branding) || !isObject(run.exportSettings)) {
    return { ok: false, error: 'The run has no style, branding or export settings.' };
  }
  if (run.treatment !== null && run.treatment !== undefined) {
    const t = run.treatment;
    if (!isObject(t) || !Array.isArray(t.characters) || !Array.isArray(t.locations) || !Array.isArray(t.scenes) || !isObject(t.images)) {
      return { ok: false, error: 'The run\'s treatment is damaged.' };
    }
  }
  const clips = data.clips;
  if (!Array.isArray(clips)) return { ok: false, error: 'The backup has no clips.' };
  for (const [i, c] of clips.entries()) {
    if (
      !isObject(c) ||
      typeof c.index !== 'number' ||
      typeof c.firstCue !== 'number' ||
      typeof c.lastCue !== 'number' ||
      typeof c.frames !== 'number' ||
      typeof c.prompt !== 'string' ||
      !Array.isArray(c.issues)
    ) {
      return { ok: false, error: `Clip ${i + 1} of the backup is damaged.` };
    }
  }
  const fullRun = {
    ...run,
    treatment: run.treatment ?? null,
    srtRepairs: Array.isArray(run.srtRepairs) ? run.srtRepairs : [],
    usage: isObject(run.usage) ? { ...EMPTY_USAGE, ...run.usage } : { ...EMPTY_USAGE },
    logs: Array.isArray(run.logs) ? run.logs : [],
  } as unknown as RunRecord;
  return {
    ok: true,
    backup: {
      format: RUN_BACKUP_FORMAT,
      version: data.version,
      exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
      run: fullRun,
      clips: clips as unknown as ClipRecord[],
    },
  };
}

/** The run and its clips under a new id: every clip points at it. */
export function rehomeRun(run: RunRecord, clips: ClipRecord[], id: string): { run: RunRecord; clips: ClipRecord[] } {
  return {
    run: { ...run, id },
    clips: clips.map((c) => ({ ...c, runId: id })),
  };
}

/**
 * A backup ready to store: under its own id when that is free, else under a new id and a name marked as imported,
 * so it never overwrites a run already on this device.
 */
export function prepareImport(
  backup: RunBackup,
  existingIds: ReadonlySet<string>,
  makeId: () => string = newRunId
): { run: RunRecord; clips: ClipRecord[]; renamed: boolean } {
  const collides = existingIds.has(backup.run.id);
  const id = collides ? makeId() : backup.run.id;
  const homed = rehomeRun(backup.run, backup.clips, id);
  return {
    run: collides ? { ...homed.run, name: `${backup.run.name} (imported)` } : homed.run,
    clips: homed.clips,
    renamed: collides,
  };
}

export type CloneMode = 'full' | 'treatment';

/**
 * A copy of a run to experiment on. "full" keeps the treatment and every prompt; "treatment" keeps the treatment
 * and clears every clip's prompt but the branded ones, to write again in another style. Either way the copy starts
 * with no spend of its own, so its spending cap counts from zero.
 */
export function cloneRun(
  run: RunRecord,
  clips: ClipRecord[],
  mode: CloneMode,
  opts: { id?: string; now?: Date; timeLabel?: string } = {}
): { run: RunRecord; clips: ClipRecord[] } {
  const id = opts.id ?? newRunId();
  const now = (opts.now ?? new Date()).toISOString();
  const copiedClips: ClipRecord[] =
    mode === 'full'
      ? structuredClone(clips)
      : clips.map((c) =>
          c.source === 'brand'
            ? structuredClone(c)
            : {
                ...structuredClone(c),
                prompt: '',
                source: 'pending' as const,
                status: 'pending' as const,
                error: undefined,
                issues: [],
                rewritten: false,
                writtenForReferences: undefined,
                framePrompt: undefined,
                writtenForFirstFrame: undefined,
                view: undefined,
                history: undefined,
              }
        );
  const copy: RunRecord = {
    ...structuredClone(run),
    name: `${run.name} (${mode === 'full' ? 'copy' : 'treatment copy'})`,
    createdAt: now,
    updatedAt: now,
    usage: { ...EMPTY_USAGE },
    logs: [
      {
        id: `init-${Date.now()}`,
        time: opts.timeLabel ?? '',
        level: 'info',
        message:
          mode === 'full'
            ? `Duplicated from "${run.name}" with its treatment and all prompts.`
            : `Duplicated from "${run.name}" with its treatment; prompts cleared to write again.`,
      },
    ],
  };
  if (mode === 'treatment') {
    delete copy.treatmentCheckpoint;
    delete copy.lastBatch;
  }
  return rehomeRun(copy, copiedClips, id);
}
