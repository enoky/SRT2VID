import { artStyle } from './semantic';
import { bindAssets, compileBase } from './h3';
import { FPS } from '../constants';
import type {
  ClipRecord,
  ExportSettings,
  LoraSpec,
  RunRecord,
  StyleSettings,
} from '../types';
import { formatFlagsSummary } from './checker';
import {
  describeFrameGrid,
  formatTimecode,
  frameGridForModelType,
  getFrameGrid,
  isLegalFrameCount,
} from './frameGrid';
import type { FrameGridId } from '../types';

export function parseLoras(lorasText: string): LoraSpec[] {
  const lines = (lorasText || '').split(/\r?\n/);
  const result: LoraSpec[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split('|').map((p) => p.trim());
    const file = parts[0] || '';
    if (!file) continue;
    const strength = parts[1] || '1';
    const trigger = parts[2] || '';
    result.push({ file, strength, trigger });
  }
  return result;
}

function ensureTrailingPeriod(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (/[.!?]$/.test(trimmed)) return trimmed;
  return `${trimmed}.`;
}

export function assembleFinalPrompt(
  rawPrompt: string,
  style: StyleSettings,
  loras: LoraSpec[]
): string {
  let prompt = (rawPrompt || '').trim();
  if (!prompt) return '';

  // 1. Add style line at start or end if non-blank and not already present
  const styleLine = (style.line || '').trim();
  if (styleLine) {
    const styleLineNorm = styleLine.replace(/\.+$/, '').toLowerCase();
    if (!prompt.toLowerCase().includes(styleLineNorm)) {
      const punctuatedStyle = ensureTrailingPeriod(styleLine);
      if (style.linePosition === 'start') {
        prompt = `${punctuatedStyle} ${prompt}`;
      } else {
        prompt = `${ensureTrailingPeriod(prompt)} ${punctuatedStyle}`;
      }
    }
  }

  // 2. Put LoRA trigger words at the very start, comma-joined + ". ", skipping any already in prompt
  const triggersToAdd: string[] = [];
  const lowerPrompt = prompt.toLowerCase();
  for (const lora of loras) {
    const trigger = lora.trigger.trim();
    if (!trigger) continue;
    if (lowerPrompt.includes(trigger.toLowerCase())) continue;
    if (!triggersToAdd.some((t) => t.toLowerCase() === trigger.toLowerCase())) {
      triggersToAdd.push(trigger);
    }
  }

  if (triggersToAdd.length > 0) {
    prompt = `${triggersToAdd.join(', ')}. ${prompt}`;
  }

  return prompt;
}

export interface ExportValidationIssue {
  clipIndex: number;
  reasons: string[];
}

export function validateForExport(
  clips: ClipRecord[],
  frameGrid?: FrameGridId
): ExportValidationIssue[] {
  const grid = getFrameGrid(frameGrid);
  const problems: ExportValidationIssue[] = [];
  for (const clip of clips) {
    const reasons: string[] = [];
    if (!isLegalFrameCount(clip.frames, grid)) {
      reasons.push(
        `illegal frame count (${clip.frames} frames; ${grid.label} needs ${describeFrameGrid(grid)})`
      );
    }
    if (clip.status === 'failed') {
      reasons.push(`failed (${clip.error || 'generation error'})`);
    }
    if (!clip.prompt || !clip.prompt.trim()) {
      reasons.push('missing prompt');
    }
    const errors = (clip.issues || []).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      reasons.push(
        `${errors.length} error${errors.length === 1 ? '' : 's'}: ${errors.map((e) => e.rule).join(', ')}`
      );
    }
    if (reasons.length > 0) {
      problems.push({ clipIndex: clip.index, reasons });
    }
  }
  return problems;
}

/**
 * Explains why the export model type can't render a run's clips, or returns null when it can. Clips are cut
 * on the run's frame grid when the run starts, so a model from the other family would get illegal lengths.
 */
export function checkModelGridMismatch(modelType: string, frameGrid?: FrameGridId): string | null {
  const runGrid = getFrameGrid(frameGrid);
  const modelGrid = frameGridForModelType(modelType);
  if (!modelGrid || modelGrid.id === runGrid.id) return null;
  return `Model type ${modelType.trim()} is a ${modelGrid.label} model, but this run was cut on the ${runGrid.label} frame grid (${describeFrameGrid(runGrid)}). Pick a ${runGrid.label} model type, or switch the frame grid to ${modelGrid.label} on the Setup tab and start a new run.`;
}

/** A clip's name by its queue id, as `clip0001`: the storyboard's task key and the start of its file's name. */
export function clipKey(queueId: number): string {
  return `clip${String(queueId).padStart(4, '0')}`;
}

/**
 * WanGP's file name for a clip, by its queue id: `clip0001_seed{seed}` comes out as `clip0001_seed123456789.mp4`
 * (WanGP fills in the seed and adds the extension). The names sort in queue order, so a joiner that takes the
 * clips in natural file name order (SubGen) puts them in timeline order, however they were rendered.
 */
export function clipOutputFilename(queueId: number): string {
  return `${clipKey(queueId)}_seed{seed}`;
}

export interface WanGPQueueEntry {
  id: number;
  params: {
    model_type: string;
    settings_version: number;
    prompt: string;
    video_length: number;
    resolution: string;
    output_filename: string;
    activated_loras?: string[];
    loras_multipliers?: string;
  };
}

function firstQueueId(exportSettings: ExportSettings): number {
  return Number.isFinite(exportSettings.firstQueueId) ? Math.trunc(exportSettings.firstQueueId) : 1;
}

/**
 * The WanGP queue of these clips. Each clip's queue id (and so its file name) is the first queue id plus its place
 * in `clips`, unless `queueIds` gives them: a queue of some of a run's clips keeps their ids in the whole run.
 */
export function buildQueueJson(
  clips: ClipRecord[],
  exportSettings: ExportSettings,
  style: StyleSettings,
  queueIds?: number[]
): WanGPQueueEntry[] {
  const loras = parseLoras(exportSettings.lorasText);
  const startId = firstQueueId(exportSettings);

  return clips.map((clip, i) => {
    const queueId = queueIds?.[i] ?? startId + i;
    const base = exportSettings.modelType.trim().startsWith('minimax_h3_fl2va');
    const raw = shotPrompt(clip);
    const audio = base ? raw.match(/\bAudio:\s*(.*)$/i) : null;
    const whole = assembleFinalPrompt(audio ? raw.slice(0, audio.index) : raw, clip.shot?.semantic ? artStyle(style) : style, loras);
    const finalPrompt = base ? compileBase(clip, whole, style.sound ? clip.ambience ?? audio?.[1] : '') :
      clip.shot ? bindAssets(whole, clip.shot.references) : whole;
    const params: WanGPQueueEntry['params'] = {
      model_type: exportSettings.modelType.trim() || 'ltx2_22B_distilled_1_1',
      settings_version: Number(exportSettings.settingsVersion) || 2.83,
      prompt: finalPrompt,
      video_length: clip.frames,
      resolution: exportSettings.resolution.trim() || '1280x704',
      output_filename: clipOutputFilename(queueId),
    };
    if (loras.length > 0) {
      params.activated_loras = loras.map((l) => l.file);
      params.loras_multipliers = loras.map((l) => l.strength).join(' ');
    }
    return {
      id: queueId,
      params,
    };
  });
}

export function buildBrandingOnlyQueueJson(
  clips: ClipRecord[],
  exportSettings: ExportSettings,
  style: StyleSettings
): WanGPQueueEntry[] {
  // Branded clips keep their queue ids in the whole run, so their files take their places among the others
  const startId = firstQueueId(exportSettings);
  const branded = clips
    .map((clip, i) => ({ clip, queueId: startId + i }))
    .filter(({ clip }) => clip.brandSlot !== undefined || clip.source === 'brand');
  return buildQueueJson(
    branded.map((b) => b.clip),
    exportSettings,
    style,
    branded.map((b) => b.queueId)
  );
}

export interface ManifestClipRow {
  shot_plan?: ClipRecord['shot'];
  states?: ClipRecord['states'];
  review?: ClipRecord['review'];
  concept?: string;
  purpose?: string;
  second_prompt?: string;
  cut_at_seconds?: string;
  review_score?: string;
  references?: string;
  render_order: number;
  queue_id: number;
  cue: number;
  cue_last: number;
  part: string;
  frames: number;
  seconds: number;
  timeline_in: string;
  timeline_out: string;
  timeline_in_s: number;
  timeline_out_s: number;
  narration_in: string;
  narration_out: string;
  cue_seconds: number;
  slot_seconds: number;
  clip_minus_slot: number;
  drift_after: number;
  drift_after_frames: number;
  flags: string;
  prompt: string;
  /** The first frame's still description, when the clip was written as a first frame and a motion from it. */
  frame_prompt: string;
  narration: string;
  /** "yes" when the AI wrote the prompt for reference pictures, "no" when not, "" when not recorded. */
  for_references: string;
}

/**
 * The whole shot as one prompt, for a video model that does not start on a first frame: a clip written as a
 * first frame and a motion from it gets its frame first, so the setting and layout are still described.
 */
export function shotPrompt(clip: Pick<ClipRecord, 'prompt' | 'framePrompt' | 'writtenForFirstFrame'>): string {
  const frame = clip.writtenForFirstFrame ? (clip.framePrompt || '').trim() : '';
  return frame ? `${frame} ${clip.prompt.trim()}` : clip.prompt;
}

export function buildManifestJson(
  run: RunRecord,
  clips: ClipRecord[],
  exportSettings: ExportSettings,
  style: StyleSettings
) {
  const loras = parseLoras(exportSettings.lorasText);
  const startId = Number.isFinite(exportSettings.firstQueueId)
    ? Math.trunc(exportSettings.firstQueueId)
    : 1;

  const grid = getFrameGrid(run.cutSettings?.frameGrid);
  const totalFrames = clips.reduce((sum, c) => sum + c.frames, 0);
  const totalSeconds = totalFrames / FPS;

  const rows: ManifestClipRow[] = clips.map((clip, i) => ({
    ...(clip.shot ? {
      shot_plan: clip.shot, states: clip.states, review: clip.review,
      concept: clip.shot.concept, purpose: clip.shot.purpose,
      second_prompt: clip.secondPrompt ?? '', cut_at_seconds: String(clip.shot.cut?.seconds ?? ''),
      review_score: String(clip.review?.score ?? ''), references: clip.shot.references.map(a => a.id).join(' '),
    } : {}),
    render_order: clip.index,
    queue_id: startId + i,
    cue: clip.firstCue,
    cue_last: clip.lastCue,
    part: clip.partTotal > 1 ? `${clip.partIndex}/${clip.partTotal}` : '',
    frames: clip.frames,
    seconds: Number(clip.actualSeconds.toFixed(4)),
    timeline_in: formatTimecode(clip.timelineIn),
    timeline_out: formatTimecode(clip.timelineOut),
    timeline_in_s: Number(clip.timelineIn.toFixed(4)),
    timeline_out_s: Number(clip.timelineOut.toFixed(4)),
    narration_in: formatTimecode(clip.cueStart),
    narration_out: formatTimecode(clip.cueEnd),
    cue_seconds: Number(clip.cueSeconds.toFixed(4)),
    slot_seconds: Number(clip.slotSeconds.toFixed(4)),
    clip_minus_slot: Number(clip.deltaSeconds.toFixed(4)),
    drift_after: Number(clip.driftAfter.toFixed(4)),
    drift_after_frames: Math.round(clip.driftAfter * FPS),
    flags: formatFlagsSummary(clip.issues),
    prompt: assembleFinalPrompt(clip.prompt, clip.shot?.semantic ? artStyle(style) : style, loras),
    frame_prompt: clip.framePrompt || '',
    narration: clip.narration,
    for_references: clip.writtenForReferences === undefined ? '' : clip.writtenForReferences ? 'yes' : 'no',
  }));
  const storyRows = clips.filter((c) => c.source !== 'brand' && c.prompt.trim());

  return {
    ...(run.treatment?.narrative ? { narrative: run.treatment.narrative } : {}),
    generated_by: 'SRT2VID',
    srt_file_name: run.srtFileName,
    model_type: exportSettings.modelType,
    resolution: exportSettings.resolution,
    fps: FPS,
    frame_grid: grid.id,
    frame_rule: `${grid.label} ${FPS} fps, ${grid.step}k+${grid.offset} frames, minimum ${grid.minFrames} frames (${(grid.minFrames / FPS).toFixed(3)} s), maximum ${grid.maxFrames} frames (${(grid.maxFrames / FPS).toFixed(2)} s)`,
    clip_count: clips.length,
    total_frames: totalFrames,
    total_seconds: Number(totalSeconds.toFixed(4)),
    total_timecode: formatTimecode(totalSeconds),
    narration_seconds: Number(run.cutSummary.narrationSeconds.toFixed(4)),
    final_drift_seconds: Number(run.cutSummary.finalDriftSeconds.toFixed(4)),
    final_drift_frames: run.cutSummary.finalDriftFrames,
    peak_drift_seconds: Number(run.cutSummary.peakDriftSeconds.toFixed(4)),
    cut_settings: run.cutSettings,
    loras,
    style_line: run.treatment?.narrative?.storyReview ? artStyle(style).line : style.line,
    // Which way the prompts were written: people by tag with their look left to the reference picture, or not.
    prompts_written_for_references: {
      yes: storyRows.filter((c) => c.writtenForReferences === true).length,
      no: storyRows.filter((c) => c.writtenForReferences === false).length,
      not_recorded: storyRows.filter((c) => c.writtenForReferences === undefined).length,
    },
    clips: rows,
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildManifestCsv(rows: ManifestClipRow[]): string {
  const headers: Array<Exclude<keyof ManifestClipRow, 'shot_plan' | 'review' | 'states'>> = [
    'render_order',
    'queue_id',
    'cue',
    'cue_last',
    'part',
    'frames',
    'seconds',
    'timeline_in',
    'timeline_out',
    'timeline_in_s',
    'timeline_out_s',
    'narration_in',
    'narration_out',
    'cue_seconds',
    'slot_seconds',
    'clip_minus_slot',
    'drift_after',
    'drift_after_frames',
    'flags',
    'prompt',
    'frame_prompt',
    'narration',
  ];

  if (rows.some(r => r.concept)) headers.push('concept', 'purpose', 'second_prompt', 'cut_at_seconds', 'review_score', 'references');
  const lines = [
    headers.join(','),
    ...rows.map((row) => headers.map((h) => escapeCsvCell(row[h] ?? '')).join(',')),
  ];

  // UTF-8 BOM for spreadsheet apps
  return '\uFEFF' + lines.join('\r\n');
}

export function sanitizeFileStem(name: string): string {
  const cleaned = (name || 'ltx-run')
    .trim()
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'ltx-run';
}
