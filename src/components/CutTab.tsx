import { AlertTriangle, ArrowRight } from 'lucide-react';
import type { ClipRecord, RunRecord } from '../types';
import { formatTimecode, frameGridFormula, getFrameGrid } from '../utils/frameGrid';
import { DriftChart } from './DriftChart';
import { HelpPopover } from './HelpPopover';

interface CutTabProps {
  run: RunRecord | null;
  clips: ClipRecord[];
  onGoToSetup: () => void;
  onGoToWrite: () => void;
}

export function CutTab({ run, clips, onGoToSetup, onGoToWrite }: CutTabProps) {
  if (!run) {
    return (
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-8 text-center space-y-4">
        <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
          No active run yet
        </h2>
        <p className="text-sm text-[#6B655E] dark:text-[#A69F93] max-w-md mx-auto">
          Load a narration .srt file on the Setup tab and tap &ldquo;Start a new run&rdquo; to inspect
          your frame-accurate cut plan and drift curve.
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

  const s = run.cutSummary;
  const grid = getFrameGrid(run.cutSettings?.frameGrid);

  return (
    <div className="space-y-6">
      {/* Summary card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Cut Summary · {run.name}
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              24 fps · {grid.label} {frameGridFormula(grid)} frame grid ({grid.minFrames} to {s.maxFramesAllowed} frames max)
            </p>
          </div>
          <HelpPopover
            title="Cut Summary"
            text="Every clip length is quantized to the legal frame grid of the model picked on the Setup tab (LTX 2.x: 8k+1, 17–481 frames; MiniMax H3: 17k+5, 107–362 frames) at 24 fps. Running drift correction adjusts each clip slightly so your video timeline stays synchronized with the narration."
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-3 border-y border-[#EAE5DA] dark:border-[#26232C]">
          <div>
            <div className="text-xs text-[#78716C] dark:text-[#A69F93]">Clips</div>
            <div className="text-2xl font-semibold font-mono-tabular text-[#1C1917] dark:text-[#F2EDE4] mt-0.5">
              {s.clipCount}
            </div>
            <div className="text-xs font-mono-tabular text-[#78716C] dark:text-[#A69F93]">
              {s.totalFrames} frames
            </div>
          </div>

          <div>
            <div className="text-xs text-[#78716C] dark:text-[#A69F93]">Planned vs narration</div>
            <div className="text-2xl font-semibold font-mono-tabular text-[#1C1917] dark:text-[#F2EDE4] mt-0.5">
              {s.totalSeconds.toFixed(2)}
              <span className="text-base font-normal text-[#78716C] dark:text-[#A69F93] ml-1">s</span>
            </div>
            <div className="text-xs font-mono-tabular text-[#78716C] dark:text-[#A69F93]">
              vs {s.narrationSeconds.toFixed(2)} s
            </div>
          </div>

          <div>
            <div className="text-xs text-[#78716C] dark:text-[#A69F93]">Final drift</div>
            <div className="text-2xl font-semibold font-mono-tabular text-[#1C1917] dark:text-[#F2EDE4] mt-0.5">
              {s.finalDriftSeconds >= 0 ? '+' : ''}
              {s.finalDriftSeconds.toFixed(3)}
              <span className="text-base font-normal text-[#78716C] dark:text-[#A69F93] ml-1">s</span>
            </div>
            <div className="text-xs font-mono-tabular text-[#78716C] dark:text-[#A69F93]">
              {s.finalDriftFrames >= 0 ? '+' : ''}
              {s.finalDriftFrames} frames
            </div>
          </div>

          <div>
            <div className="text-xs text-[#78716C] dark:text-[#A69F93]">Peak drift</div>
            <div className="text-2xl font-semibold font-mono-tabular text-[#1C1917] dark:text-[#F2EDE4] mt-0.5">
              {s.peakDriftSeconds.toFixed(3)}
              <span className="text-base font-normal text-[#78716C] dark:text-[#A69F93] ml-1">s</span>
            </div>
            <div className="text-xs font-mono-tabular text-[#78716C] dark:text-[#A69F93]">
              {formatTimecode(s.totalSeconds)}
            </div>
          </div>
        </div>

        {s.warnings.length > 0 && (
          <div className="mt-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-medium text-[#B45309] dark:text-[#FBBF24]">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Cut notices</span>
            </div>
            <ul className="list-disc pl-6 text-sm text-[#57534E] dark:text-[#C5BEB2] space-y-1">
              {s.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onGoToWrite}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] px-5 py-2 text-sm font-semibold text-white dark:text-[#141216] whitespace-nowrap shrink-0"
          >
            Continue to Write
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* Drift chart card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Drift Across Clips
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Cumulative difference (planned video minus target narration time) after each clip.
            </p>
          </div>
          <HelpPopover
            title="Drift Chart"
            text="Values near 0.00 s mean the picture stays locked to the voiceover. Positive values mean video runs slightly ahead; negative values mean video runs slightly behind."
          />
        </div>
        <DriftChart clips={clips} />
      </section>

      {/* Cut table card (scrolls inside its own box) */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Clip Schedule ({clips.length} clips)
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Scroll inside the table below to inspect every clip&apos;s cues, frame count, and duration.
            </p>
          </div>
          <HelpPopover
            title="Clip Schedule"
            text="Shows each clip in render order alongside the SRT cues it covers, its exact LTX-2 frame count, actual duration in seconds, and merged narration lines."
          />
        </div>

        <div className="max-h-[460px] overflow-auto scroll-box rounded-lg border border-[#EAE5DA] dark:border-[#2A2730]">
          <table className="w-full min-w-[620px] text-left border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-[#F3EFE7] dark:bg-[#221F28] text-xs font-semibold text-[#57534E] dark:text-[#B8B0A3]">
              <tr>
                <th className="py-3 px-3.5 border-b border-[#DDD7CB] dark:border-[#2F2B38]">Clip</th>
                <th className="py-3 px-3.5 border-b border-[#DDD7CB] dark:border-[#2F2B38]">Cues</th>
                <th className="py-3 px-3.5 border-b border-[#DDD7CB] dark:border-[#2F2B38] text-right">
                  Frames
                </th>
                <th className="py-3 px-3.5 border-b border-[#DDD7CB] dark:border-[#2F2B38] text-right">
                  Seconds
                </th>
                <th className="py-3 px-3.5 border-b border-[#DDD7CB] dark:border-[#2F2B38] text-right">
                  Drift
                </th>
                <th className="py-3 px-3.5 border-b border-[#DDD7CB] dark:border-[#2F2B38]">
                  Narration
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEBE2] dark:divide-[#25222B]">
              {clips.map((clip) => (
                <tr
                  key={clip.index}
                  className="hover:bg-[#FAF8F4] dark:hover:bg-[#1F1C25] transition-colors"
                >
                  <td className="py-2.5 px-3.5 align-top font-mono-tabular whitespace-nowrap text-[#1C1917] dark:text-[#F2EDE4]">
                    #{clip.index}
                    {clip.partTotal > 1 && (
                      <span className="text-xs text-[#78716C] dark:text-[#A69F93] ml-1">
                        ({clip.partIndex}/{clip.partTotal})
                      </span>
                    )}
                    {clip.brandSlot && (
                      <span className="ml-1.5 text-xs text-[#9A742B] dark:text-[#C5A059]">
                        {clip.brandSlot.section}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-3.5 align-top font-mono-tabular whitespace-nowrap text-[#57534E] dark:text-[#B8B0A3]">
                    {clip.firstCue === clip.lastCue
                      ? `${clip.firstCue}`
                      : `${clip.firstCue}–${clip.lastCue}`}
                  </td>
                  <td className="py-2.5 px-3.5 align-top font-mono-tabular text-right whitespace-nowrap text-[#1C1917] dark:text-[#EDE8DF]">
                    {clip.frames} frames
                  </td>
                  <td className="py-2.5 px-3.5 align-top font-mono-tabular text-right whitespace-nowrap text-[#1C1917] dark:text-[#EDE8DF]">
                    {clip.actualSeconds.toFixed(2)} s
                  </td>
                  <td className="py-2.5 px-3.5 align-top font-mono-tabular text-right whitespace-nowrap text-[#78716C] dark:text-[#A69F93]">
                    {clip.driftAfter >= 0 ? '+' : ''}
                    {clip.driftAfter.toFixed(2)} s
                  </td>
                  <td className="py-2.5 px-3.5 align-top text-[#3F3A35] dark:text-[#CFC9BC] max-w-[360px]">
                    <span className="line-clamp-2">{clip.narration}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
