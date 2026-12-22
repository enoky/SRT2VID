import { bindingErrors } from '../utils/h3';
import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Download,
  FileJson,
  FileSpreadsheet,
  Sparkles,
} from 'lucide-react';
import { WANGP_MODEL_SUGGESTIONS } from '../constants';
import type { AskJsonFn, ClipRecord, ExportSettings, RunRecord, StyleSettings } from '../types';
import {
  buildBrandingOnlyQueueJson,
  buildManifestCsv,
  buildManifestJson,
  buildQueueJson,
  sanitizeFileStem,
  checkModelGridMismatch,
  validateForExport,
  type WanGPQueueEntry,
} from '../utils/exporter';
import { frameGridFormula, getFrameGrid } from '../utils/frameGrid';
import { HelpPopover } from './HelpPopover';
import { StoryboardCard } from './StoryboardCard';
import { FrameCheckCard } from './FrameCheckCard';
import { resolveStoryboardSettings } from '../utils/storyboard';

interface ExportTabProps {
  run: RunRecord | null;
  clips: ClipRecord[];
  exportSettings: ExportSettings;
  styleSettings: StyleSettings;
  onUpdateExportSettings: (next: ExportSettings) => void;
  onGoToSetup: () => void;
  /** Gemini calls for the first-frame check, counted in the run's usage. */
  makeAskJson: () => AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
}

interface GeneratedBundle {
  stem: string;
  queueJsonStr: string;
  manifestJsonStr: string;
  manifestCsvStr: string;
  queueEntries: WanGPQueueEntry[];
  generatedAt: string;
  forced: boolean;
}

function triggerDownload(filename: string, content: BlobPart, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportTab({
  run,
  clips,
  exportSettings,
  styleSettings,
  onUpdateExportSettings,
  onGoToSetup,
  makeAskJson,
  onLog,
}: ExportTabProps) {
  const [bundle, setBundle] = useState<GeneratedBundle | null>(null);
  const [brandingQueueStr, setBrandingQueueStr] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<{
    kind: 'idle' | 'error' | 'ok';
    text: string;
  }>({ kind: 'idle', text: '' });
  const [zipping, setZipping] = useState(false);

  const grid = getFrameGrid(run?.cutSettings?.frameGrid);
  const problems = useMemo(() => validateForExport(clips, grid.id), [clips, grid.id]);
  const gridMismatch = checkModelGridMismatch(exportSettings.modelType, grid.id);
  const blocked = problems.length > 0 || gridMismatch !== null;
  const brandedCount = useMemo(
    () => clips.filter((c) => c.brandSlot !== undefined || c.source === 'brand').length,
    [clips]
  );

  if (!run) {
    return (
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-8 text-center space-y-4">
        <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
          No active run yet
        </h2>
        <p className="text-sm text-[#6B655E] dark:text-[#A69F93] max-w-md mx-auto">
          Start or open a run on the Setup tab to export WanGP queue.json, manifest.json, and manifest.csv.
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

  const stem = sanitizeFileStem(run.name);

  const generateFiles = (force: boolean) => {
    if (clips.length === 0) {
      setExportMessage({ kind: 'error', text: 'There are no clips in this run to export.' });
      return;
    }
    const invalid = clips.find(c => c.shot && bindingErrors(c).length);
    if (invalid) {
      setExportMessage({ kind: 'error', text: `Clip ${invalid.index} · ${bindingErrors(invalid)[0]}` });
      return;
    }
    if (!force && gridMismatch) {
      setExportMessage({
        kind: 'error',
        text: `Cannot write a clean export: ${gridMismatch}`,
      });
      return;
    }
    if (!force && problems.length > 0) {
      setExportMessage({
        kind: 'error',
        text: `Cannot write a clean export while ${problems.length} clip${problems.length === 1 ? ' has' : 's have'} errors, missing prompts, or illegal frame counts. Fix them on the Clips tab or tap "Export anyway, flags and all".`,
      });
      return;
    }

    const queueEntries = buildQueueJson(clips, exportSettings, styleSettings);
    const manifestObj = buildManifestJson(run, clips, exportSettings, styleSettings);
    const manifestCsvStr = buildManifestCsv(manifestObj.clips);

    setBundle({
      stem,
      queueEntries,
      queueJsonStr: JSON.stringify(queueEntries, null, 2),
      manifestJsonStr: JSON.stringify(manifestObj, null, 2),
      manifestCsvStr,
      generatedAt: new Date().toLocaleTimeString(),
      forced: force,
    });
    setExportMessage({
      kind: 'ok',
      text: force
        ? `Exported ${queueEntries.length} clips (including flagged/incomplete items). Download individual files or the .zip below.`
        : `Ready to download: ${queueEntries.length} verified clips in queue.json, manifest.json, and manifest.csv.`,
    });
  };

  const handleExportBrandingOnly = () => {
    const entries = buildBrandingOnlyQueueJson(clips, exportSettings, styleSettings);
    if (entries.length === 0) {
      setExportMessage({
        kind: 'error',
        text: 'This run has no branded intro or outro clips to export.',
      });
      return;
    }
    const jsonStr = JSON.stringify(entries, null, 2);
    setBrandingQueueStr(jsonStr);
    setExportMessage({
      kind: 'ok',
      text: `Prepared branding-only queue with ${entries.length} intro/outro clips.`,
    });
  };

  const handleDownloadZip = async () => {
    if (!bundle) return;
    setZipping(true);
    try {
      // Loaded on first download: it is only needed here, so it stays out of the start-up bundle.
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      zip.file(`${bundle.stem}_queue.json`, bundle.queueJsonStr);
      zip.file(`${bundle.stem}_manifest.json`, bundle.manifestJsonStr);
      zip.file(`${bundle.stem}_manifest.csv`, bundle.manifestCsvStr);
      const blob = await zip.generateAsync({ type: 'blob' });
      triggerDownload(`${bundle.stem}_wangp_export.zip`, blob, 'application/zip');
    } finally {
      setZipping(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* WanGP Settings Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              WanGP Export Settings
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Configure LTX 2.5 model type, resolution, queue ID numbering, and LoRAs.
            </p>
          </div>
          <HelpPopover
            title="WanGP Export Settings"
            text="Defaults to LTX 2.5 (ltx2_25_22B_distilled). Resolutions must be multiples of 64 (e.g. 1280x704 landscape or 704x1280 portrait), or of 32 on the MiniMax H3 grid (e.g. 960x544). LoRA trigger words are automatically placed at the very start of every exported prompt."
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label
              htmlFor="wangp-model-type"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Model type
            </label>
            <input
              id="wangp-model-type"
              type="text"
              value={exportSettings.modelType}
              onChange={(e) =>
                onUpdateExportSettings({ ...exportSettings, modelType: e.target.value })
              }
              className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
            />
            <div className="flex flex-wrap gap-2 mt-2">
              {WANGP_MODEL_SUGGESTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onUpdateExportSettings({ ...exportSettings, modelType: m })}
                  className={`min-h-[36px] rounded-md px-3 py-1 text-xs font-mono-tabular transition-colors whitespace-nowrap shrink-0 ${
                    exportSettings.modelType === m
                      ? 'bg-[#C5A059]/20 text-[#7A5B1F] dark:text-[#DFC180] border border-[#C5A059]/50'
                      : 'bg-[#F3EFE7] dark:bg-[#232028] text-[#57534E] dark:text-[#B8B0A3]'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="wangp-resolution"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Resolution (multiples of {grid.resolutionStep})
            </label>
            <input
              id="wangp-resolution"
              type="text"
              value={exportSettings.resolution}
              onChange={(e) =>
                onUpdateExportSettings({ ...exportSettings, resolution: e.target.value })
              }
              className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
            />
            <div className="flex flex-wrap gap-2 mt-2">
              {(['1280x704', '704x1280'] as const).map((res) => (
                <button
                  key={res}
                  type="button"
                  onClick={() => onUpdateExportSettings({ ...exportSettings, resolution: res })}
                  className={`min-h-[36px] rounded-md px-3 py-1 text-xs font-mono-tabular whitespace-nowrap shrink-0 ${
                    exportSettings.resolution === res
                      ? 'bg-[#C5A059]/20 text-[#7A5B1F] dark:text-[#DFC180] border border-[#C5A059]/50'
                      : 'bg-[#F3EFE7] dark:bg-[#232028] text-[#57534E] dark:text-[#B8B0A3]'
                  }`}
                >
                  {res} {res === '1280x704' ? '(Landscape)' : '(Portrait)'}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="wangp-first-id"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                First queue id
              </label>
              <input
                id="wangp-first-id"
                type="number"
                min={1}
                value={exportSettings.firstQueueId}
                onChange={(e) =>
                  onUpdateExportSettings({
                    ...exportSettings,
                    firstQueueId: Math.max(1, parseInt(e.target.value, 10) || 1),
                  })
                }
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
            </div>

            <div>
              <label
                htmlFor="wangp-settings-ver"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                settings_version
              </label>
              <input
                id="wangp-settings-ver"
                type="number"
                step={0.01}
                value={exportSettings.settingsVersion}
                onChange={(e) =>
                  onUpdateExportSettings({
                    ...exportSettings,
                    settingsVersion: Number(e.target.value) || 2.83,
                  })
                }
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
            </div>
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="wangp-loras"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              LoRAs on every clip (one per line: file | strength | trigger)
            </label>
            <textarea
              id="wangp-loras"
              rows={3}
              value={exportSettings.lorasText}
              onChange={(e) =>
                onUpdateExportSettings({ ...exportSettings, lorasText: e.target.value })
              }
              placeholder="anime90s-step00053000.comfy.safetensors | 1 | ANIMSTY"
              className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
            />
          </div>
        </div>
      </section>

      {/* Pre-Export Check & Export Actions Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Pre-Export Check & Build
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Verifies every clip&apos;s {grid.label} frame grid rule ({frameGridFormula(grid)}, {grid.minFrames}–{grid.maxFrames}), prompt presence, and error flags.
            </p>
          </div>
          <HelpPopover
            title="Pre-Export Check"
            text="A clean export requires every clip to have a prompt, zero error flags, a legal frame count for the run's frame grid (LTX 2.x or MiniMax H3, picked on the Setup tab), and a model type from the same family as that grid. You can still export with flags using the override button."
          />
        </div>

        {gridMismatch && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{gridMismatch}</span>
          </div>
        )}

        {problems.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>
              All {clips.length} clips pass frame-grid validation and have zero blocking errors.
            </span>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-medium text-red-700 dark:text-red-400">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {problems.length} clip{problems.length === 1 ? '' : 's'} need attention before a
                clean export:
              </span>
            </div>
            <div className="max-h-48 overflow-y-auto scroll-box rounded-lg border border-red-500/25 bg-red-500/5 p-3 space-y-1.5 text-xs font-mono-tabular text-red-800 dark:text-red-300">
              {problems.map((p) => (
                <div key={p.clipIndex}>
                  <strong>Clip #{p.clipIndex}:</strong> {p.reasons.join(' · ')}
                </div>
              ))}
            </div>
          </div>
        )}

        {exportMessage.kind !== 'idle' && (
          <div
            role={exportMessage.kind === 'error' ? 'alert' : 'status'}
            className={`flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-sm ${
              exportMessage.kind === 'error'
                ? 'border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                : 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            {exportMessage.kind === 'error' ? (
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{exportMessage.text}</span>
          </div>
        )}

        <div className="flex flex-wrap gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => generateFiles(false)}
            className={`inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
              blocked
                ? 'bg-[#9A742B]/50 dark:bg-[#C5A059]/40 text-white/90 dark:text-[#141216]/80 cursor-not-allowed'
                : 'bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] text-white dark:text-[#141216]'
            }`}
          >
            <FileJson className="h-4 w-4" aria-hidden="true" />
            Write queue.json and the manifest
          </button>

          <button
            type="button"
            onClick={() => generateFiles(true)}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2.5 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
          >
            Export anyway, flags and all
          </button>

          <button
            type="button"
            disabled={brandedCount === 0}
            onClick={handleExportBrandingOnly}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#C5A059]/50 bg-[#C5A059]/10 hover:bg-[#C5A059]/20 disabled:opacity-45 px-4 py-2.5 text-sm font-medium text-[#7A5B1F] dark:text-[#DFC180] whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            Export only the intro and outro clips ({brandedCount})
          </button>
        </div>
      </section>

      <StoryboardCard
        run={run}
        clips={clips}
        exportSettings={exportSettings}
        styleSettings={styleSettings}
        onUpdateExportSettings={onUpdateExportSettings}
        clipProblemCount={problems.length}
      />

      {resolveStoryboardSettings(exportSettings).firstFrames && (
        <FrameCheckCard
          run={run}
          clips={clips}
          exportSettings={exportSettings}
          styleSettings={styleSettings}
          makeAskJson={makeAskJson}
          onLog={onLog}
        />
      )}

      {/* Downloads & Preview Card */}
      {(bundle || brandingQueueStr) && (
        <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
                Downloads
              </h2>
              <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
                All files are prefixed with <span className="font-mono-tabular">{stem}_</span> and
                download directly to your tablet.
              </p>
            </div>
            <HelpPopover
              title="Downloads"
              text="Load queue.json directly into WanGP. Each clip is saved as clip0001_seed….mp4 by its queue id, so the files sort in timeline order for joining (SubGen takes them in name order). manifest.csv includes a UTF-8 BOM so spreadsheet apps open special characters cleanly."
            />
          </div>

          {bundle && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      `${bundle.stem}_queue.json`,
                      bundle.queueJsonStr,
                      'application/json'
                    )
                  }
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] px-4 py-2.5 text-sm font-semibold text-white dark:text-[#141216] whitespace-nowrap shrink-0"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  {bundle.stem}_queue.json
                </button>

                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      `${bundle.stem}_manifest.json`,
                      bundle.manifestJsonStr,
                      'application/json'
                    )
                  }
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2.5 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
                >
                  <FileJson className="h-4 w-4" aria-hidden="true" />
                  {bundle.stem}_manifest.json
                </button>

                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      `${bundle.stem}_manifest.csv`,
                      bundle.manifestCsvStr,
                      'text/csv;charset=utf-8'
                    )
                  }
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2.5 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
                >
                  <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
                  {bundle.stem}_manifest.csv
                </button>

                <button
                  type="button"
                  disabled={zipping}
                  onClick={handleDownloadZip}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#C5A059]/60 bg-[#C5A059]/10 hover:bg-[#C5A059]/20 px-4 py-2.5 text-sm font-medium text-[#7A5B1F] dark:text-[#DFC180] whitespace-nowrap shrink-0"
                >
                  <Archive className="h-4 w-4" aria-hidden="true" />
                  {zipping ? 'Building .zip…' : 'Download all (.zip)'}
                </button>
              </div>

              <div>
                <div className="text-xs font-medium text-[#78716C] dark:text-[#A69F93] mb-1.5">
                  queue.json preview (generated {bundle.generatedAt})
                </div>
                <pre
                  data-testid="queue-json-preview"
                  className="max-h-72 overflow-auto scroll-box rounded-lg border border-[#EAE5DA] dark:border-[#26232C] bg-[#FAF8F4] dark:bg-[#121116] p-3.5 text-xs font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF] whitespace-pre-wrap break-words"
                >
                  {bundle.queueJsonStr}
                </pre>
              </div>
            </div>
          )}

          {brandingQueueStr && (
            <div className="pt-4 border-t border-[#EAE5DA] dark:border-[#26232C] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-[#1C1917] dark:text-[#F2EDE4]">
                  Intro &amp; outro branding queue
                </span>
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      `${stem}_branding_queue.json`,
                      brandingQueueStr,
                      'application/json'
                    )
                  }
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  Download {stem}_branding_queue.json
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
