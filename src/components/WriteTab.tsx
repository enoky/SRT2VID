import type { ShotPlan } from '../types';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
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
  Wrench,
} from 'lucide-react';
import type { ClipRecord, RunRecord } from '../types';
import { needsLayout, placeShareWarnings, poseTagWarnings, serializeTreatment, standInWarnings } from '../utils/treatment';
import { needsRepair } from '../services/directedShots';
import { promptReadiness } from '../utils/repair';
import { HelpPopover } from './HelpPopover';

const VisualStoryboard = lazy(() => import('./VisualStoryboard').then(m => ({ default: m.VisualStoryboard })));

interface WriteTabProps {
  run: RunRecord | null;
  clips: ClipRecord[];
  isRunning: boolean;
  runningLabel: string;
  onGoToSetup: () => void;
  onWriteTreatment: () => void;
  onShot: (index: number, update: ShotPlan | string) => void;
  onWritePrompts: () => void;
  onStop: () => void;
  onResetUnedited: () => void;
  onRecheckAll: () => void;
  /** Writes every AI-written clip a rule still blocks again, keeping the better version. */
  onRepairFlagged: () => void;
  onSaveTreatmentText: (text: string) => { ok: boolean; message: string };
  onClearTreatment: () => void;
  /** Gives the story and symbolic places without one a layout (story places camera views too), keeping the rest of the treatment. */
  onLayOutPlaces: () => void;
}

export function WriteTab({
  run,
  clips,
  isRunning,
  runningLabel,
  onGoToSetup,
  onWriteTreatment,
  onShot,
  onWritePrompts,
  onStop,
  onResetUnedited,
  onRecheckAll,
  onRepairFlagged,
  onSaveTreatmentText,
  onClearTreatment,
  onLayOutPlaces,
}: WriteTabProps) {
  const placesToLayOut = (run?.treatment?.locations || []).filter(needsLayout).length;
  const [treatmentDraft, setTreatmentDraft] = useState('');
  const [treatmentFeedback, setTreatmentFeedback] = useState<{
    kind: 'ok' | 'error' | 'idle';
    message: string;
  }>({ kind: 'idle', message: '' });

  useEffect(() => {
    if (run?.treatment && !run.treatment.narrative) {
      setTreatmentDraft(serializeTreatment(run.treatment));
    } else {
      setTreatmentDraft('');
    }
  }, [run?.id, run?.treatment]);

  const treatmentWarnings = useMemo(
    () => (run?.treatment && !run.treatment.narrative ? [...poseTagWarnings(run.treatment.characters), ...standInWarnings(run.treatment), ...placeShareWarnings(run.treatment)] : []),
    [run?.treatment]
  );

  useEffect(() => {
    setTreatmentFeedback({ kind: 'idle', message: '' });
  }, [run?.id]);

  const readiness = useMemo(() => promptReadiness(clips), [clips]);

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

  const narrative = run.cutSettings.frameGrid === 'minimax_h3' && run.cutSettings.h3Director === 'narrative';
  const repairCount = narrative
    ? clips.filter(c => c.shot && c.source === 'ai' && c.prompt.trim() && needsRepair(c)).length
    : readiness.repairable;
  const remaining = clips.filter(c => !c.brandSlot && c.source !== 'manual' && !c.prompt).length;
  const reviewOnly = clips.filter(c => c.shot && c.source === 'ai' && !c.review).length;
  const planningCalls = run.treatment ? 0 : Number(!run.planning) + Number(!run.planning?.storyReview && !run.planning?.stagingReviewed) +
    Math.ceil((run.cues.length - (run.planning?.beats.length ?? 0)) / 32) + 1;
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
              {narrative ? 'Plan the story, review visual ideas and write MiniMax H3 prompts. Each batch is checked against the narration.' : 'Plan the look, line images, and scenes, then write and check all clip prompts in parallel.'}
            </p>
          </div>
          <HelpPopover
            title="Director Pipeline"
            text="Write the prompts will create a treatment first if none exists, then write only scenes that still have empty clips—so stopping mid-run and resuming never wastes work."
          />
        </div>

        {/* Action buttons */}
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={isRunning || Boolean(narrative && run.treatment)}
            onClick={onWriteTreatment}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#C5A059]/60 bg-[#C5A059]/10 hover:bg-[#C5A059]/20 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#7A5B1F] dark:text-[#DFC180] transition-colors whitespace-nowrap shrink-0"
          >
            <FileText className="h-4 w-4" aria-hidden="true" />
            {narrative ? (run.planning ? 'Resume storyboard' : 'Plan storyboard') : 'Write the treatment'}
          </button>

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

          {repairCount > 0 && (
            <button
              type="button"
              disabled={isRunning || !run.treatment}
              onClick={onRepairFlagged}
              title="Retries blocked AI clips and narrative review findings. Keeps improvements only. Hand-edited clips are never touched."
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#C5A059]/60 bg-[#C5A059]/10 hover:bg-[#C5A059]/20 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#7A5B1F] dark:text-[#DFC180] transition-colors whitespace-nowrap shrink-0"
            >
              <Wrench className="h-4 w-4" aria-hidden="true" />
              Repair {repairCount} flagged clip{repairCount === 1 ? '' : 's'}
            </button>
          )}

          {placesToLayOut > 0 && (
            <button
              type="button"
              disabled={isRunning}
              onClick={onLayOutPlaces}
              title="Fixes where each story place's things are (the steering wheel in front of the driver) and gives it two or three camera views for the first frames. Prompts written afterwards use them."
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] transition-colors whitespace-nowrap shrink-0"
            >
              <MapPin className="h-4 w-4" aria-hidden="true" />
              Lay out {placesToLayOut} place{placesToLayOut === 1 ? '' : 's'}
            </button>
          )}
        </div>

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

        {/* Readiness: how close the prompts are to a clean export, and what stands in the way */}
        {readiness.total > 0 && readiness.unwritten < readiness.total && (
          <div
            role="status"
            className={`mt-4 flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-sm ${
              readiness.ready === readiness.total
                ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                : 'border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
            }`}
          >
            {readiness.ready === readiness.total ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>
              {readiness.ready === readiness.total
                ? `Every story clip is ready to render (${readiness.clean} of ${readiness.total} without a warning).`
                : `${readiness.ready} of ${readiness.total} story clips are ready to render (${readiness.percent}%). ${[
                    readiness.unwritten > 0 ? `${readiness.unwritten} not written yet` : '',
                    readiness.failed > 0 ? `${readiness.failed} failed (Write the prompts tries them again)` : '',
                    readiness.withErrors > 0
                      ? `${readiness.withErrors} blocked by a rule (${readiness.topErrors
                          .slice(0, 3)
                          .map((e) => `${e.rule} ×${e.count}`)
                          .join(', ')})${
                          readiness.withErrors > readiness.repairable
                            ? `, ${readiness.withErrors - readiness.repairable} of them hand-edited, to fix on the Clips tab`
                            : ''
                        }`
                      : '',
                  ]
                    .filter(Boolean)
                    .join('; ')}.`}
            </span>
          </div>
        )}

        {narrative && <p className="mt-3 text-xs opacity-80">
          {run.usage.calls} Gemini calls so far. About {planningCalls + Math.ceil(remaining / 5) + Math.ceil((remaining + reviewOnly) / 5)} more
          {' '}before staging checks and repairs. Each batch of up to 32 staging conflicts adds one planning call. Each repair round adds a write and review call per flagged batch.
        </p>}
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

      {narrative ? run.treatment?.narrative ? (
        <Suspense fallback={<p>Loading storyboard…</p>}>
          <VisualStoryboard run={run} clips={clips} busy={isRunning} onShot={onShot} />
        </Suspense>
      ) : run.planning ? (
        <p className="text-sm">Outline and {run.planning.beats.length} visual ideas saved. <button disabled={isRunning} className="underline" onClick={onClearTreatment}>Restart planning</button></p>
      ) : null : (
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
          placeholder={`TITLE: Your Film Title\n\nLOOK\nStyle: ...\nPalette: ...\nCamera: ...\nLight: ...\nTexture: ...\n\nCHARACTERS  (id | name | role: recurring, or example with its lines, then [from the text] or [present-day] | pronoun | short tag | full appearance)\nC1 | The Seeker | recurring [present-day] | she | the seeker in the hooded cloak | ...\n\nLOCATIONS  (id | name | kind: story, symbolic or emblem | description)\nL1 | Candlelit archive | symbolic | ...\n\nSCENES  (number | cues | location | characters | idea)\n1 | cues 5-12 | L1 | C1 | ...\n\nIMAGES  (line | what the screen shows while it is heard)\n5 | hands lift a tarnished brass astrolabe from a shelf`}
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
            Write the treatment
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

      )}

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
