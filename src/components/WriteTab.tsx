import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileText,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Square,
  Trash2,
  MapPin,
  Undo2,
  Wrench,
} from 'lucide-react';
import { clipsInBatch } from '../utils/history';
import type { ClipRecord, FrameGridId, RunRecord } from '../types';
import { getFrameGrid } from '../utils/frameGrid';
import { failedClips, flaggedClips, promptModeMismatches, type PromptMode } from '../utils/repair';
import { placeShareWarnings, poseTagWarnings, serializeTreatment, standInWarnings } from '../utils/treatment';
import { checkpointStages, describeCheckpoint } from '../utils/treatmentCheckpoint';
import { HelpPopover } from './HelpPopover';

interface WriteTabProps {
  run: RunRecord | null;
  clips: ClipRecord[];
  isRunning: boolean;
  runningLabel: string;
  onGoToSetup: () => void;
  /** Writes the treatment, resuming from its saved progress when there is any. */
  onWriteTreatment: () => void;
  /** Discards the saved treatment progress and writes the treatment from the first pass. */
  onStartTreatmentOver: () => void;
  /** The saved treatment progress was planned from another narration, style or cut, so it cannot be resumed. */
  checkpointStale: boolean;
  onWritePrompts: () => void;
  onStop: () => void;
  onResetUnedited: () => void;
  onRecheckAll: () => void;
  onSaveTreatmentText: (text: string) => { ok: boolean; message: string };
  onClearTreatment: () => void;
  /** Gives the story places without one a layout and camera views, keeping the rest of the treatment. */
  onLayOutPlaces: () => void;
  /** The format prompts are written in now (first frames apply on MiniMax H3 runs only). */
  promptMode: PromptMode;
  /** The storyboard's first-frames switch as set, whatever the grid. */
  storyboardFirstFrames: boolean;
  gridId: FrameGridId;
  onSetPromptMode: (patch: Partial<{ firstFrames: boolean; writeForReferences: boolean }>) => void;
  /** Rewrites failed clips, flagged clips, or clips written in another format; never hand-edited or branded ones. */
  onRepair: (kind: 'failed' | 'flagged' | 'convert', options?: { includeWarnings?: boolean }) => void;
  /** Puts back every clip the last batch changed, where nothing changed it since. */
  onUndoBatch: () => void;
}

export function WriteTab({
  run,
  clips,
  isRunning,
  runningLabel,
  onGoToSetup,
  onWriteTreatment,
  onStartTreatmentOver,
  checkpointStale,
  onWritePrompts,
  onStop,
  onResetUnedited,
  onRecheckAll,
  onSaveTreatmentText,
  onClearTreatment,
  onLayOutPlaces,
  promptMode,
  storyboardFirstFrames,
  gridId,
  onSetPromptMode,
  onRepair,
  onUndoBatch,
}: WriteTabProps) {
  const [fixWarningsToo, setFixWarningsToo] = useState(false);
  const grid = getFrameGrid(gridId);
  const firstFramesAvailable = grid.id === 'minimax_h3';
  const failedCount = useMemo(() => failedClips(clips).length, [clips]);
  const flaggedCount = useMemo(() => flaggedClips(clips, fixWarningsToo).length, [clips, fixWarningsToo]);
  const mismatches = useMemo(() => promptModeMismatches(clips, promptMode), [clips, promptMode]);
  const lastBatch = run?.lastBatch;
  const undoable = useMemo(() => (lastBatch ? clipsInBatch(clips, lastBatch.id).length : 0), [clips, lastBatch]);
  const placesToLayOut = (run?.treatment?.locations || []).filter((l) => l.kind === 'story' && !(l.layout || '').trim()).length;
  const [treatmentDraft, setTreatmentDraft] = useState('');
  const [treatmentFeedback, setTreatmentFeedback] = useState<{
    kind: 'ok' | 'error' | 'idle';
    message: string;
  }>({ kind: 'idle', message: '' });

  useEffect(() => {
    if (run?.treatment) {
      setTreatmentDraft(serializeTreatment(run.treatment));
    } else {
      setTreatmentDraft('');
    }
  }, [run?.id, run?.treatment]);

  const treatmentWarnings = useMemo(
    () => (run?.treatment ? [...poseTagWarnings(run.treatment.characters), ...standInWarnings(run.treatment), ...placeShareWarnings(run.treatment)] : []),
    [run?.treatment]
  );

  useEffect(() => {
    setTreatmentFeedback({ kind: 'idle', message: '' });
  }, [run?.id]);

  if (!run) {
    return (
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-8 text-center space-y-4">
        <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
          No active run yet
        </h2>
        <p className="text-sm text-[#6B655E] dark:text-[#A69F93] max-w-md mx-auto">
          Start or open a run on the Setup tab before writing a film treatment and clip prompts.
        </p>
        <button
          type="button"
          onClick={onGoToSetup}
          className="inline-flex min-h-[48px] items-center justify-center rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] px-6 py-2.5 text-sm font-semibold text-white dark:text-[#141216]"
        >
          Go to Setup
        </button>
      </section>
    );
  }

  const totalClips = clips.length;
  const doneClips = clips.filter((c) => c.prompt.trim().length > 0 && c.status !== 'failed').length;
  const errorClips = clips.filter(
    (c) => c.status === 'failed' || c.issues.some((i) => i.severity === 'error')
  ).length;

  const totalScenes = run.treatment?.scenes.length ?? 0;
  const scenesDone =
    run.treatment?.scenes.filter((sc) => {
      const scClips = clips.filter(
        (c) => c.source !== 'brand' && c.firstCue >= sc.first_cue && c.firstCue <= sc.last_cue
      );
      return scClips.length > 0 && scClips.every((c) => c.prompt.trim().length > 0);
    }).length ?? 0;

  const pct = totalClips > 0 ? Math.round((doneClips / totalClips) * 100) : 0;
  const checkpoint = run.treatmentCheckpoint;
  const canResume = Boolean(checkpoint) && !checkpointStale;
  const savedAt = checkpoint
    ? new Date(checkpoint.updatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : '';

  const handleSaveClick = () => {
    const res = onSaveTreatmentText(treatmentDraft);
    setTreatmentFeedback({
      kind: res.ok ? 'ok' : 'error',
      message: res.message,
    });
  };

  const handleClearClick = () => {
    onClearTreatment();
    setTreatmentDraft('');
    setTreatmentFeedback({
      kind: 'ok',
      message: 'Treatment cleared. Tap "Write the treatment" to generate a fresh one.',
    });
  };

  return (
    <div className="space-y-6">
      {/* Director Pipeline Controls & Progress Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Director Pipeline · {run.name}
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Plan the look, line images, and scenes, then write and check all clip prompts in parallel.
            </p>
          </div>
          <HelpPopover
            title="Director Pipeline"
            text="The treatment is saved after every pass and every chunk of line images or scenes, so a stop, a spending cap or an API error loses none of the finished passes: Resume treatment picks up where it stopped. Write the prompts creates (or resumes) the treatment first if none exists, then writes only scenes that still have empty clips."
          />
        </div>

        {/* The format prompts are written in: the storyboard's switches, here before any prompt is written */}
        <div className="mb-4 pb-4 border-b border-[#EAE5DA] dark:border-[#26232C] space-y-2 text-sm">
          <p className="text-[#1C1917] dark:text-[#F2EDE4]">
            <span className="font-medium">Prompt format</span>
            <span aria-hidden="true" className="text-[#A8A29E]"> · </span>
            <span>{grid.label}</span>
            <span aria-hidden="true" className="text-[#A8A29E]"> · </span>
            <span>{promptMode.firstFrames ? 'first frame + motion' : 'whole shot'}</span>
            <span aria-hidden="true" className="text-[#A8A29E]"> · </span>
            <span>{promptMode.references ? 'cast named by tag (from reference pictures)' : 'cast described in full'}</span>
          </p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <label className={`inline-flex min-h-[40px] items-center gap-2 ${firstFramesAvailable ? 'cursor-pointer' : 'opacity-60'}`}>
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#9A742B]"
                checked={firstFramesAvailable && storyboardFirstFrames}
                disabled={isRunning || !firstFramesAvailable}
                onChange={(e) => onSetPromptMode({ firstFrames: e.target.checked })}
              />
              <span>
                First frames
                {!firstFramesAvailable && <span className="text-[#78716C] dark:text-[#A69F93]"> (MiniMax H3 runs only)</span>}
              </span>
            </label>
            <label className="inline-flex min-h-[40px] items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#9A742B]"
                checked={promptMode.references}
                disabled={isRunning}
                onChange={(e) => onSetPromptMode({ writeForReferences: e.target.checked })}
              />
              <span>Cast from reference pictures</span>
            </label>
          </div>
          {mismatches.convertible.length + mismatches.manual.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-amber-800 dark:text-amber-300">
              <span className="inline-flex items-start gap-1.5">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                <span>
                  {mismatches.convertible.length > 0 &&
                    `${mismatches.convertible.length} clip${mismatches.convertible.length === 1 ? ' was' : 's were'} written in another format.`}
                  {mismatches.manual.length > 0 &&
                    ` ${mismatches.manual.length} hand-edited clip${mismatches.manual.length === 1 ? '' : 's'} also differ${mismatches.manual.length === 1 ? 's' : ''}: edit ${mismatches.manual.length === 1 ? 'it' : 'them'} yourself on the Clips tab.`}
                </span>
              </span>
              {mismatches.convertible.length > 0 && (
                <button
                  type="button"
                  disabled={isRunning || !run?.treatment}
                  onClick={() => onRepair('convert')}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 px-3.5 py-1.5 text-sm font-medium whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  Convert {mismatches.convertible.length} clip{mismatches.convertible.length === 1 ? '' : 's'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Action buttons */}
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={isRunning}
            onClick={onWriteTreatment}
            title={canResume && checkpoint ? `Continue from: ${describeCheckpoint(checkpoint)}` : undefined}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#C5A059]/60 bg-[#C5A059]/10 hover:bg-[#C5A059]/20 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#7A5B1F] dark:text-[#DFC180] transition-colors whitespace-nowrap shrink-0"
          >
            <FileText className="h-4 w-4" aria-hidden="true" />
            {canResume ? 'Resume treatment' : 'Write the treatment'}
          </button>

          {canResume && (
            <button
              type="button"
              disabled={isRunning}
              onClick={onStartTreatmentOver}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Start treatment over
            </button>
          )}

          <button
            type="button"
            disabled={isRunning}
            onClick={onWritePrompts}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white dark:text-[#141216] transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            Write the prompts
          </button>

          <button
            type="button"
            disabled={!isRunning}
            onClick={onStop}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 disabled:opacity-40 px-4 py-2.5 text-sm font-semibold text-red-700 dark:text-red-300 transition-colors whitespace-nowrap shrink-0"
          >
            <Square className="h-4 w-4" aria-hidden="true" />
            Stop
          </button>

          <button
            type="button"
            disabled={isRunning}
            onClick={onResetUnedited}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Reset unedited clips
          </button>

          <button
            type="button"
            disabled={isRunning}
            onClick={onRecheckAll}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Re-check every prompt
          </button>

          {placesToLayOut > 0 && (
            <button
              type="button"
              disabled={isRunning}
              onClick={onLayOutPlaces}
              title="Fixes where each story place's things are (the steering wheel in front of the driver) and gives it two or three camera views for the first frames. Prompts written afterwards use them."
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] transition-colors whitespace-nowrap shrink-0"
            >
              <MapPin className="h-4 w-4" aria-hidden="true" />
              Lay out {placesToLayOut} story place{placesToLayOut === 1 ? '' : 's'}
            </button>
          )}
        </div>

        {/* Targeted repairs: only the clips that need it, never hand-edited or branded ones */}
        {run.treatment && (failedCount > 0 || flaggedCount > 0 || fixWarningsToo) && (
          <div className="mt-3 flex flex-wrap items-center gap-2.5 text-sm">
            {failedCount > 0 && (
              <button
                type="button"
                disabled={isRunning}
                onClick={() => onRepair('failed')}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-red-500/40 hover:bg-red-500/10 disabled:opacity-50 px-4 py-2 font-medium text-red-700 dark:text-red-300 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Retry failed ({failedCount})
              </button>
            )}
            <button
              type="button"
              disabled={isRunning || flaggedCount === 0}
              onClick={() => onRepair('flagged', { includeWarnings: fixWarningsToo })}
              title="Rewrites each flagged clip with the checker's findings, scene by scene, then checks it again"
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2 font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
            >
              <Wrench className="h-4 w-4" aria-hidden="true" />
              Fix flagged clips ({flaggedCount})
            </button>
            <label className="inline-flex min-h-[40px] items-center gap-2 cursor-pointer text-[#57534E] dark:text-[#B8B0A3]">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#9A742B]"
                checked={fixWarningsToo}
                onChange={(e) => setFixWarningsToo(e.target.checked)}
              />
              <span>warnings too</span>
            </label>
          </div>
        )}

        {/* The last batch can be taken back in one go, clip versions being kept */}
        {lastBatch && undoable > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#57534E] dark:text-[#B8B0A3]">
            <button
              type="button"
              disabled={isRunning}
              onClick={onUndoBatch}
              title="Puts back the version each clip had before; clips changed since are left as they are"
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2 font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
            >
              <Undo2 className="h-4 w-4" aria-hidden="true" />
              Undo {lastBatch.label} ({undoable} clip{undoable === 1 ? '' : 's'})
            </button>
            <span className="font-mono-tabular text-xs">
              {new Date(lastBatch.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
        )}

        {/* Treatment passes: saved after each one, so a stopped treatment resumes */}
        {checkpoint && (
          <div className="mt-4 space-y-1.5 text-sm">
            <p className="text-[#1C1917] dark:text-[#F2EDE4]">
              {checkpointStale ? (
                <span className="inline-flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    Saved treatment progress no longer matches this run (its narration, style or cut changed since), so
                    writing the treatment starts over.
                  </span>
                </span>
              ) : (
                <>
                  <span className="font-medium">{isRunning ? 'Treatment in progress' : 'Treatment stopped part way'}</span>
                  <span aria-hidden="true" className="text-[#A8A29E]"> · </span>
                  <span>next: {describeCheckpoint(checkpoint)}</span>
                  <span aria-hidden="true" className="text-[#A8A29E]"> · </span>
                  <span className="font-mono-tabular text-[#6B655E] dark:text-[#A69F93]">saved {savedAt}</span>
                </>
              )}
            </p>
            {!checkpointStale && (
              <ol aria-label="Treatment passes" className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {checkpointStages(checkpoint).map((stage) => (
                  <li
                    key={stage.id}
                    className={`inline-flex items-center gap-1 whitespace-nowrap ${
                      stage.state === 'done'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : stage.state === 'next'
                          ? 'font-semibold text-[#8C6720] dark:text-[#DFC180]'
                          : 'text-[#A8A29E] dark:text-[#6B655E]'
                    }`}
                  >
                    {stage.state === 'done' && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>
                      {stage.label}
                      <span className="sr-only"> ({stage.state === 'done' ? 'done' : stage.state === 'next' ? 'next' : 'to do'})</span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {/* Progress bar */}
        <div className="mt-5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-tabular text-[#1C1917] dark:text-[#F2EDE4]">
              <span>
                {doneClips} / {totalClips} clips done ({pct}%)
              </span>
              <span aria-hidden="true" className="text-[#A8A29E]">
                ·
              </span>
              <span>
                {scenesDone} / {totalScenes} scenes done
              </span>
              <span aria-hidden="true" className="text-[#A8A29E]">
                ·
              </span>
              <span className={errorClips > 0 ? 'text-red-600 dark:text-red-400' : ''}>
                {errorClips} with errors
              </span>
            </div>
            {isRunning && (
              <span className="text-xs font-medium text-[#9A742B] dark:text-[#C5A059]">
                {runningLabel || 'Working…'}
              </span>
            )}
          </div>

          <div
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Prompt writing progress"
            className="h-2.5 w-full rounded-full bg-[#EAE5DA] dark:bg-[#26232C] overflow-hidden"
          >
            <div
              className="h-full bg-[#9A742B] dark:bg-[#C5A059] transition-all duration-200"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {/* Usage line */}
        <div className="mt-4 pt-3.5 border-t border-[#EAE5DA] dark:border-[#26232C] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm font-mono-tabular text-[#57534E] dark:text-[#B8B0A3]">
          <span>Usage:</span>
          <span>{run.usage.promptTokens.toLocaleString()} tokens in</span>
          <span aria-hidden="true">·</span>
          <span>{run.usage.outputTokens.toLocaleString()} tokens out</span>
          <span aria-hidden="true">·</span>
          <span>{run.usage.thinkingTokens.toLocaleString()} thinking tokens</span>
          <span aria-hidden="true">·</span>
          <span className="font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
            ≈ ${run.usage.estimatedCostUsd.toFixed(4)}
          </span>
        </div>
      </section>

      {/* Editable Treatment Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Editable Treatment
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Review or edit the film&apos;s look, cast, locations, scenes, and line images as plain text.
            </p>
          </div>
          <HelpPopover
            title="Editable Treatment"
            text="Edit characters, locations, scene boundaries, or individual line images directly in this box, then tap Save the treatment. If no story clip has a prompt yet, saving automatically re-cuts clips along your scene boundaries."
          />
        </div>

        <label htmlFor="treatment-editor" className="sr-only">
          Editable treatment plain text
        </label>
        <textarea
          id="treatment-editor"
          rows={16}
          value={treatmentDraft}
          onChange={(e) => setTreatmentDraft(e.target.value)}
          placeholder={`TITLE: Your Film Title\n\nLOOK\nStyle: ...\nPalette: ...\nCamera: ...\nLight: ...\nTexture: ...\n\nCHARACTERS  (id | name | role: recurring, or example with its lines | pronoun | short tag | full appearance)\nC1 | The Seeker | recurring | she | the seeker in the hooded cloak | ...\n\nLOCATIONS  (id | name | kind: story, symbolic or emblem | description)\nL1 | Candlelit archive | symbolic | ...\n\nSCENES  (number | cues | location | characters | idea)\n1 | cues 5-12 | L1 | C1 | ...\n\nIMAGES  (line | what the screen shows while it is heard)\n5 | hands lift a tarnished brass astrolabe from a shelf`}
          className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-3 text-sm font-mono-tabular leading-relaxed text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]"
        />

        {treatmentWarnings.length > 0 && (
          <div
            role="status"
            className="mt-3 space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-800 dark:text-amber-300"
          >
            {treatmentWarnings.map((warning) => (
              <div key={warning} className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{warning}</span>
              </div>
            ))}
          </div>
        )}

        {treatmentFeedback.kind !== 'idle' && (
          <div
            role={treatmentFeedback.kind === 'error' ? 'alert' : 'status'}
            className={`mt-3 flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-sm ${
              treatmentFeedback.kind === 'error'
                ? 'border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                : 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            {treatmentFeedback.kind === 'error' ? (
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{treatmentFeedback.message}</span>
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={isRunning}
            onClick={handleSaveClick}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] disabled:opacity-50 px-5 py-2 text-sm font-semibold text-white dark:text-[#141216] whitespace-nowrap shrink-0"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            Save the treatment
          </button>

          <button
            type="button"
            disabled={isRunning}
            onClick={onWriteTreatment}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
          >
            <FileText className="h-4 w-4" aria-hidden="true" />
            {canResume ? 'Resume treatment' : 'Write the treatment'}
          </button>

          <button
            type="button"
            disabled={isRunning || (!run.treatment && !treatmentDraft.trim())}
            onClick={handleClearClick}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-red-500/30 text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-40 px-4 py-2 text-sm font-medium whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Clear it, to write a new one
          </button>
        </div>
      </section>

      {/* Live Log Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Activity Log
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Timestamped progress, retries, re-cuts, and plain-language error notes.
            </p>
          </div>
          <HelpPopover
            title="Activity Log"
            text="Shows each stage as it finishes, any Gemini rate-limit wait times, scene rewrites, and re-cut updates."
          />
        </div>

        <div className="max-h-64 overflow-y-auto scroll-box rounded-lg border border-[#EAE5DA] dark:border-[#26232C] bg-[#FAF8F4] dark:bg-[#121116] p-3.5 space-y-1.5 font-mono-tabular text-xs">
          {run.logs.length === 0 ? (
            <div className="text-[#78716C] dark:text-[#A69F93]">
              No activity logged yet. Tap &ldquo;Write the treatment&rdquo; or &ldquo;Write the
              prompts&rdquo; to begin.
            </div>
          ) : (
            run.logs.map((entry) => (
              <div
                key={entry.id}
                className={`flex items-start gap-2.5 leading-relaxed ${
                  entry.level === 'error'
                    ? 'text-red-700 dark:text-red-400'
                    : entry.level === 'warn'
                      ? 'text-[#B45309] dark:text-[#FBBF24]'
                      : 'text-[#3F3A35] dark:text-[#D9D3C7]'
                }`}
              >
                <span className="shrink-0 text-[#78716C] dark:text-[#8E877D]">{entry.time}</span>
                <span className="break-words">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
