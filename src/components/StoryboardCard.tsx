import { useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, Archive, CheckCircle2, Eye, Users } from 'lucide-react';
import { REF2VA_MODEL_SUGGESTIONS, REFERENCE_IMAGE_MODEL_SUGGESTIONS } from '../constants';
import type { ClipRecord, ExportSettings, RunRecord, StoryboardSettings, StyleSettings } from '../types';
import { buildManifestCsv, buildManifestJson, sanitizeFileStem } from '../utils/exporter';
import { STORYBOARD_FILE, buildStoryboard, checkStoryboard, resolveStoryboardSettings } from '../utils/storyboard';
import { auditStoryboard } from '../utils/storyboardAudit';
import { HelpPopover } from './HelpPopover';
import { StoryboardInspector } from './StoryboardInspector';

interface StoryboardCardProps {
  run: RunRecord;
  clips: ClipRecord[];
  exportSettings: ExportSettings;
  styleSettings: StyleSettings;
  onUpdateExportSettings: (next: ExportSettings) => void;
  /** Number of clips with errors, missing prompts or illegal frame counts. */
  clipProblemCount: number;
  isBusy: boolean;
  onJumpToClip: (clipIndex: number) => void;
  onFixBindings: (problems: Map<number, string[]>) => void;
}

const inputClass =
  'w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]';
const labelClass = 'block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5';

function chipClass(selected: boolean): string {
  return `min-h-[36px] rounded-md px-3 py-1 text-xs font-mono-tabular transition-colors whitespace-nowrap shrink-0 ${
    selected
      ? 'bg-[#C5A059]/20 text-[#7A5B1F] dark:text-[#DFC180] border border-[#C5A059]/50'
      : 'bg-[#F3EFE7] dark:bg-[#232028] text-[#57534E] dark:text-[#B8B0A3]'
  }`;
}

function triggerDownload(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function StoryboardCard({
  run,
  clips,
  exportSettings,
  styleSettings,
  onUpdateExportSettings,
  clipProblemCount,
  isBusy,
  onJumpToClip,
  onFixBindings,
}: StoryboardCardProps) {
  const [zipping, setZipping] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const settings = resolveStoryboardSettings(exportSettings);

  const update = (patch: Partial<StoryboardSettings>) =>
    onUpdateExportSettings({ ...exportSettings, storyboard: { ...settings, ...patch } });

  const problems = useMemo(() => checkStoryboard(run, exportSettings), [run, exportSettings]);
  const preview = useMemo(
    () => (run.treatment && clips.length > 0 ? buildStoryboard(run, clips, exportSettings, styleSettings) : null),
    [run, clips, exportSettings, styleSettings]
  );

  const findings = useMemo(
    () => (preview && run.treatment ? auditStoryboard(preview, clips, run.treatment) : []),
    [preview, clips, run.treatment]
  );
  const flaggedClipCount = useMemo(() => new Set(findings.map((f) => f.clipIndex)).size, [findings]);

  const download = async (force: boolean) => {
    setMessage(null);
    if (problems.length > 0 || !preview) {
      setMessage({ kind: 'error', text: problems[0] || 'There are no clips in this run to export.' });
      return;
    }
    if (!force && clipProblemCount > 0) {
      setMessage({
        kind: 'error',
        text: `${clipProblemCount} clip${clipProblemCount === 1 ? ' has' : 's have'} errors, missing prompts, or illegal frame counts. Fix them on the Clips tab, or tap "Download anyway".`,
      });
      return;
    }
    setZipping(true);
    try {
      const stem = sanitizeFileStem(run.name);
      const manifest = buildManifestJson(run, clips, exportSettings, styleSettings);
      // Loaded on first download: it is only needed here, so it stays out of the start-up bundle.
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      zip.file(STORYBOARD_FILE, JSON.stringify(preview.storyboard, null, 2));
      zip.file('manifest.json', JSON.stringify(manifest, null, 2));
      zip.file('manifest.csv', buildManifestCsv(manifest.clips));
      const blob = await zip.generateAsync({ type: 'blob' });
      triggerDownload(`${stem}_storyboard.zip`, blob);
      setMessage({ kind: 'ok', text: `Downloaded ${stem}_storyboard.zip.` });
    } catch (err) {
      setMessage({ kind: 'error', text: `The storyboard could not be built: ${(err as Error).message}` });
    } finally {
      setZipping(false);
    }
  };

  const summary = preview?.summary;

  return (
    <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
            Storyboard with consistent characters (Ref2VA)
          </h2>
          <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
            One bundle for a chained queue runner: it draws a reference image of each character the clips show
            and each location{settings.firstFrames ? ', then the first frame of every clip from those images' : ''}, then
            makes every clip with MiniMax H3 Ref2VA, given the images of who and where is in it
            {settings.firstFrames ? ' and starting on its frame' : ''}.
          </p>
        </div>
        <HelpPopover
          title="Storyboard export"
          text="The storyboard uses the resolution and first queue id above, and the run's frame grid, which must be MiniMax H3. A character counts as being in a clip when the clip's prompt names them by tag. A first frame is drawn at the video resolution from the opening of the clip's prompt, before its first camera move, with the same pictures the clip gets; the clip then starts on it, so the still fixes where everything is. The runner pauses after the frames by default so you can set aside or replace bad ones in its gallery. The bundle format is described in docs/storyboard-format.md."
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label htmlFor="storyboard-video-model" className={labelClass}>
            Video model type
          </label>
          <input
            id="storyboard-video-model"
            type="text"
            value={settings.videoModelType}
            onChange={(e) => update({ videoModelType: e.target.value })}
            className={inputClass}
          />
          <div className="flex flex-wrap gap-2 mt-2">
            {REF2VA_MODEL_SUGGESTIONS.map((m) => (
              <button key={m} type="button" onClick={() => update({ videoModelType: m })} className={chipClass(settings.videoModelType === m)}>
                {m}
              </button>
            ))}
          </div>
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="storyboard-reference-model" className={labelClass}>
            Image model type (reference images{settings.firstFrames ? ' and first frames' : ''})
          </label>
          <input
            id="storyboard-reference-model"
            type="text"
            value={settings.referenceModelType}
            onChange={(e) => update({ referenceModelType: e.target.value })}
            className={inputClass}
          />
          <div className="flex flex-wrap gap-2 mt-2">
            {REFERENCE_IMAGE_MODEL_SUGGESTIONS.map((m) => (
              <button key={m} type="button" onClick={() => update({ referenceModelType: m })} className={chipClass(settings.referenceModelType === m)}>
                {m}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="storyboard-character-res" className={labelClass}>
            Character reference size
          </label>
          <input
            id="storyboard-character-res"
            type="text"
            value={settings.characterResolution}
            onChange={(e) => update({ characterResolution: e.target.value })}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="storyboard-location-res" className={labelClass}>
            Location reference size
          </label>
          <input
            id="storyboard-location-res"
            type="text"
            value={settings.locationResolution}
            onChange={(e) => update({ locationResolution: e.target.value })}
            className={inputClass}
          />
        </div>

        <div className="sm:col-span-2 space-y-2.5">
          {(
            [
              ['firstFrames', 'Draw a first frame for each clip from its reference images, and start the clip on it (prompts written from now on get a still frame and a motion from it)'],
              ...(settings.firstFrames
                ? ([
                    ['continuityFrames', 'Draw each first frame from the previous frame of its scene too, so clothes, props and light carry over (the runner makes the frames in waves)'],
                    ['cameraViews', "Draw each story place from its fixed camera views and start frames from them (experimental: check the views stage, the image model may keep the place picture's angle)"],
                    ['pauseAfterFrames', 'Pause after the first frames, so I can check, remake or replace them before the video'],
                  ] as const)
                : []),
              ['fastImages', 'Draw H3-Image pictures in 4 steps (pDMD accelerator) instead of 6'],
              ['includeLocations', 'Also give each clip an image of its location'],
              ['pauseAfterReferences', 'Pause after the reference images, so I can check or replace them first'],
              ['applyLoras', "Use the LoRAs above on the clips too (they were trained for other models, so test first)"],
              [
                'writeForReferences',
                "Write prompts for these reference images: characters are named by their tag and their look is left to their picture (applies to prompts written from now on)",
              ],
            ] as const
          ).map(([key, text]) => (
            <label key={key} className="flex items-start gap-3 text-sm text-[#3F3A35] dark:text-[#D9D3C7] min-h-[32px]">
              <input
                type="checkbox"
                checked={settings[key]}
                onChange={(e) => update({ [key]: e.target.checked } as Partial<StoryboardSettings>)}
                className="mt-0.5 h-5 w-5 shrink-0 accent-[#9A742B] dark:accent-[#C5A059]"
              />
              <span>{text}</span>
            </label>
          ))}
        </div>
      </div>

      {problems.length > 0 ? (
        <div role="alert" className="space-y-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300">
          {problems.map((p) => (
            <div key={p} className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{p}</span>
            </div>
          ))}
        </div>
      ) : (
        summary && (
          <div className="flex items-start gap-2.5 rounded-lg border border-[#C5A059]/40 bg-[#C5A059]/10 px-4 py-3 text-sm text-[#5C4518] dark:text-[#DFC180]">
            <Users className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {summary.characterReferences} character and {summary.locationReferences} location reference
              image{summary.characterReferences + summary.locationReferences === 1 ? '' : 's'},{' '}
              {summary.firstFrames > 0
                ? `${summary.firstFrames} first frame${summary.firstFrames === 1 ? '' : 's'}${
                    summary.continuityFrames > 0 ? ` (${summary.continuityFrames} drawn from the previous frame of their scene)` : ''
                  }, `
                : ''}
              then {clips.length} clip
              {clips.length === 1 ? '' : 's'}: {summary.clipsWithReferences} with references,{' '}
              {summary.clipsWithoutReferences} from the prompt alone.
            </span>
          </div>
        )
      )}

      {preview && run.treatment && (
        <div className="space-y-2 border-t border-[#EAE5DA] dark:border-[#26232C] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            {flaggedClipCount > 0 ? (
              <span className="inline-flex items-start gap-1.5 text-amber-800 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                Binding check: {flaggedClipCount} clip{flaggedClipCount === 1 ? '' : 's'} would leave a reference picture
                unbound, unused or missing.
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                Binding check: every reference picture is bound in every clip.
              </span>
            )}
            <button
              type="button"
              onClick={() => setInspecting((v) => !v)}
              aria-expanded={inspecting}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
            >
              <Eye className="h-4 w-4" aria-hidden="true" />
              {inspecting ? 'Hide storyboard' : 'Inspect storyboard'}
            </button>
          </div>
          {inspecting && (
            <StoryboardInspector
              result={preview}
              clips={clips}
              treatment={run.treatment}
              findings={findings}
              isBusy={isBusy}
              onJumpToClip={onJumpToClip}
              onFixBindings={onFixBindings}
            />
          )}
        </div>
      )}

      {message && (
        <div
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-sm ${
            message.kind === 'error'
              ? 'border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
              : 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {message.kind === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span>{message.text}</span>
        </div>
      )}

      <div className="flex flex-wrap gap-2.5 pt-1">
        <button
          type="button"
          disabled={zipping || problems.length > 0}
          onClick={() => download(false)}
          className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] disabled:opacity-50 disabled:cursor-not-allowed px-5 py-2.5 text-sm font-semibold text-white dark:text-[#141216] whitespace-nowrap shrink-0"
        >
          <Archive className="h-4 w-4" aria-hidden="true" />
          {zipping ? 'Building .zip…' : 'Download storyboard (.zip)'}
        </button>
        {clipProblemCount > 0 && (
          <button
            type="button"
            disabled={zipping || problems.length > 0}
            onClick={() => download(true)}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
          >
            Download anyway, flags and all
          </button>
        )}
      </div>
    </section>
  );
}
