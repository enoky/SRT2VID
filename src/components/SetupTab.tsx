import { newRunSettings, parseWordTimes } from '../utils/narrativeCut';
import type { WordTime } from '../types';
import { useRef, useState, type ChangeEvent } from 'react';
import {
  CheckCircle2,
  FileUp,
  FolderOpen,
  Play,
  Plus,
  Scissors,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import {
  DEFAULT_CHANNEL_BRIEF,
  FPS,
  FRAME_GRIDS,
  getModelPreset,
  LOW_COST_GEMINI_MODEL,
  METAPHOR_BOLDNESS_OPTIONS,
  MODEL_CATALOG,
  MODEL_OPTIONS,
  SAMPLE_SRT_20,
  STYLE_PRESETS,
  VISUAL_WORLD_OPTIONS,
} from '../constants';
import type {
  AppSettings,
  BrandPromptItem,
  CutPlanResult,
  FrameGridId,
  MetaphorBoldness,
  RunRecord,
  SrtParseResult,
  ThinkingChoice,
  VisualWorldMode,
} from '../types';
import { testModelConnection } from '../services/geminiClient';
import { describeFrameGrid, getFrameGrid } from '../utils/frameGrid';
import { decodeSrtBytes, parseSrt } from '../utils/srt';
import { paragraphStarts, planCut } from '../utils/cut';
import { HelpPopover } from './HelpPopover';
import { ProfilesCard } from './ProfilesCard';

interface SetupTabProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  runs: RunRecord[];
  activeRunId: string | null;
  onStartNewRun: (args: {
    name: string;
    srtFileName: string;
    parsed: SrtParseResult;
    wordTimes?: WordTime[];
  }) => void;
  onOpenRun: (runId: string) => void;
  onDeleteRun: (runId: string) => void;
}

/** Settings moved onto a frame grid, with the WanGP model type following it unless it is from neither family. */
function withFrameGrid(settings: AppSettings, id: FrameGridId): AppSettings {
  const next = getFrameGrid(id);
  const prev = getFrameGrid(settings.cut.frameGrid);
  const modelType = settings.export.modelType.trim();
  const swapModel =
    (!modelType || modelType.startsWith(prev.modelFamilyPrefix)) &&
    !modelType.startsWith(next.modelFamilyPrefix);
  return {
    ...settings,
    cut: { ...settings.cut, frameGrid: next.id },
    export: swapModel ? { ...settings.export, modelType: next.defaultModelType } : settings.export,
  };
}

export function SetupTab({
  settings,
  onUpdateSettings,
  runs,
  activeRunId,
  onStartNewRun,
  onOpenRun,
  onDeleteRun,
}: SetupTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelCheckAbortRef = useRef<AbortController | null>(null);

  const [modelCheckStatus, setModelCheckStatus] = useState<{
    state: 'idle' | 'checking' | 'ok' | 'error';
    message: string;
    overloaded?: boolean;
  }>({ state: 'idle', message: '' });

  const [wordTimes, setWordTimes] = useState<WordTime[]>();
  const [srtText, setSrtText] = useState('');
  const [srtFileName, setSrtFileName] = useState('');
  const [runName, setRunName] = useState('');
  const [parsedSrt, setParsedSrt] = useState<SrtParseResult | null>(null);
  const [cutPreview, setCutPreview] = useState<CutPlanResult | null>(null);
  const [narrationError, setNarrationError] = useState('');
  const paragraphCount = parsedSrt ? paragraphStarts(parsedSrt.cues, settings.cut.paragraphPauseSeconds).length : 0;

  const cancelPendingModelCheck = () => {
    if (modelCheckAbortRef.current) {
      modelCheckAbortRef.current.abort();
      modelCheckAbortRef.current = null;
    }
    setModelCheckStatus({ state: 'idle', message: '' });
  };

  const applyModelPreset = (modelId: string) => {
    cancelPendingModelCheck();
    const preset = getModelPreset(modelId);
    if (!preset) {
      onUpdateSettings({
        ...settings,
        model: { ...settings.model, model: modelId },
      });
      return;
    }
    onUpdateSettings({
      ...settings,
      model: {
        ...settings.model,
        model: preset.id,
        concurrency: preset.recommendedConcurrency,
        rpmLimit: preset.recommendedRpm,
        treatmentThinking: preset.recommendedTreatmentThinking,
        shotsThinking: preset.recommendedShotsThinking,
      },
    });
  };

  const handleCheckModel = async () => {
    if (modelCheckAbortRef.current) {
      modelCheckAbortRef.current.abort();
    }
    const controller = new AbortController();
    modelCheckAbortRef.current = controller;
    const modelToCheck = settings.model.model.trim();
    setModelCheckStatus({ state: 'checking', message: `Checking ${modelToCheck}…` });
    const result = await testModelConnection(modelToCheck, {
      signal: controller.signal,
      onProgress: (msg) => {
        if (!controller.signal.aborted) {
          setModelCheckStatus({ state: 'checking', message: msg });
        }
      },
    });
    if (modelCheckAbortRef.current === controller) {
      modelCheckAbortRef.current = null;
    }
    if (controller.signal.aborted) return;
    setModelCheckStatus({
      state: result.ok ? 'ok' : 'error',
      message: result.message,
      overloaded: result.overloaded,
    });
  };

  const handlePresetChange = (presetId: string) => {
    const preset = STYLE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const styled: AppSettings = {
      ...settings,
      style: {
        ...settings.style,
        presetId: preset.id,
        look: preset.look,
        line: preset.line,
      },
      ...(preset.lorasText !== undefined && {
        export: { ...settings.export, lorasText: preset.lorasText },
      }),
    };
    // A preset whose LoRA is made for one model also moves the run onto that model's grid
    if (preset.frameGrid && preset.frameGrid !== settings.cut.frameGrid) {
      onUpdateSettings(withFrameGrid(styled, preset.frameGrid));
      setCutPreview(null);
    } else {
      onUpdateSettings(styled);
    }
  };

  const updateBrandList = (
    section: 'intro' | 'outro',
    updater: (items: BrandPromptItem[]) => BrandPromptItem[]
  ) => {
    onUpdateSettings({
      ...settings,
      branding: {
        ...settings.branding,
        [section]: updater(settings.branding[section]),
      },
    });
  };

  const handleSrtFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setNarrationError('');
    try {
      const buffer = await file.arrayBuffer();
      const decoded = decodeSrtBytes(new Uint8Array(buffer));
      const parsed = parseSrt(decoded.text, decoded.encoding, decoded.hadBom);
      setWordTimes(undefined);
      setSrtText(decoded.text);
      setSrtFileName(file.name);
      if (!runName.trim()) {
        setRunName(file.name.replace(/\.srt$/i, ''));
      }
      setParsedSrt(parsed);
      setCutPreview(null);
      if (parsed.cues.length === 0) {
        setNarrationError('No valid SRT timestamps were found in that file.');
      }
    } catch {
      setNarrationError('Could not read that file. Make sure it is a plain .srt subtitle file.');
    }
    e.target.value = '';
  };

  const handleSrtTextChange = (value: string) => {
    setWordTimes(undefined);
    setSrtText(value);
    setNarrationError('');
    if (!value.trim()) {
      setParsedSrt(null);
      setCutPreview(null);
      return;
    }
    const parsed = parseSrt(value, 'utf-8', false);
    setParsedSrt(parsed);
    setCutPreview(null);
  };

  const selected = newRunSettings(settings);
  const narrative = selected.cut.frameGrid === 'minimax_h3' && selected.cut.h3Director === 'narrative';
  const activeGrid = getFrameGrid(settings.cut.frameGrid);

  const handleFrameGridChange = (id: FrameGridId) => {
    onUpdateSettings(withFrameGrid(settings, id));
    setCutPreview(null);
  };

  const handleLoadSample = () => {
    setNarrationError('');
    setWordTimes(undefined);
    setSrtText(SAMPLE_SRT_20);
    setSrtFileName('prague_alchemy_sample.srt');
    setRunName('Prague Alchemy Sample');
    const parsed = parseSrt(SAMPLE_SRT_20, 'utf-8', false);
    setParsedSrt(parsed);
    const preview = planCut(parsed.cues, selected.cut, selected.branding);
    setCutPreview(preview);
  };

  const handlePlanCutPreview = () => {
    const parsed = parsedSrt || (srtText.trim() ? parseSrt(srtText) : null);
    if (!parsed || parsed.cues.length === 0) {
      setNarrationError('Upload an .srt file or paste SRT subtitles first.');
      return;
    }
    setNarrationError('');
    setParsedSrt(parsed);
    const preview = planCut(parsed.cues, selected.cut, selected.branding);
    setCutPreview(preview);
  };

  const handleCreateRun = () => {
    const parsed = parsedSrt || (srtText.trim() ? parseSrt(srtText) : null);
    if (!parsed || parsed.cues.length === 0) {
      setNarrationError('Upload an .srt file or paste SRT subtitles before starting a run.');
      return;
    }
    setNarrationError('');
    const finalFileName = srtFileName.trim() || 'pasted_narration.srt';
    const finalName =
      runName.trim() ||
      finalFileName.replace(/\.srt$/i, '') ||
      `Run ${new Date().toLocaleDateString()}`;
    onStartNewRun({
      name: finalName,
      srtFileName: finalFileName,
      parsed,
      wordTimes: narrative ? wordTimes : undefined,
    });
  };

  return (
    <div className="space-y-6">
      <ProfilesCard settings={settings} onUpdateSettings={onUpdateSettings} />

      {/* 1. Narration & Cut Settings Card (Primary entry workflow) */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Narration & Cut Settings
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Load your voiceover .srt file, tune clip lengths, preview the cut, and start a run.
            </p>
          </div>
          <HelpPopover
            title="Narration & Cut Settings"
            text="Upload or paste an .srt subtitle file. Short cues are merged into steady clips aligned to 24 fps on the selected model's frame grid (LTX 2.x: 8k+1 frames; MiniMax H3: 17k+5 frames) with running drift correction so the video stays locked to your voiceover."
          />
        </div>

        <div className="space-y-5">
          {/* File upload + sample + run name */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="run-name-input"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Run name
              </label>
              <input
                id="run-name-input"
                type="text"
                value={runName}
                onChange={(e) => setRunName(e.target.value)}
                placeholder="e.g. Hermetic Corpus Episode 14"
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]"
              />
            </div>

            <div className="flex flex-col justify-end">
              <div className="flex flex-wrap gap-2.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".srt,text/plain"
                  onChange={handleSrtFileChange}
                  className="hidden"
                  aria-label="Upload SRT file"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#C5A059]/60 bg-[#C5A059]/10 hover:bg-[#C5A059]/20 px-4 py-2 text-sm font-medium text-[#7A5B1F] dark:text-[#DFC180] transition-colors whitespace-nowrap shrink-0"
                >
                  <FileUp className="h-4 w-4" aria-hidden="true" />
                  Choose .srt file
                </button>
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] transition-colors whitespace-nowrap shrink-0"
                >
                  Load 20-cue sample
                </button>
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="srt-paste-area"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Subtitle text (.srt){' '}
              {srtFileName && (
                <span className="font-normal text-[#78716C] dark:text-[#A69F93]">
                  · {srtFileName}
                </span>
              )}
            </label>
            <textarea
              id="srt-paste-area"
              rows={5}
              value={srtText}
              onChange={(e) => handleSrtTextChange(e.target.value)}
              placeholder="Paste .srt subtitles here or choose a file above…"
              className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]"
            />
          </div>

          {parsedSrt && parsedSrt.cues.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#57534E] dark:text-[#B8B0A3]">
              <span className="font-mono-tabular font-medium text-[#1C1917] dark:text-[#F2EDE4]">
                {parsedSrt.cues.length} cues
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {parsedSrt.totalDuration.toFixed(1)} s total duration
              </span>
              <span aria-hidden="true">·</span>
              <span>Encoding: {parsedSrt.encoding}</span>
              {parsedSrt.repairs.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#B45309] dark:text-[#FBBF24]">
                    {parsedSrt.repairs.join(' ')}
                  </span>
                </>
              )}
            </div>
          )}

          {narrationError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{narrationError}</span>
            </div>
          )}

          {/* Cut settings */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#EAE5DA] dark:border-[#26232C]">
            <div className="sm:col-span-2">
              <label
                htmlFor="cut-frame-grid"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Video model frame grid
              </label>
              <select
                id="cut-frame-grid"
                value={activeGrid.id}
                onChange={(e) => handleFrameGridChange(e.target.value as FrameGridId)}
                aria-describedby="cut-frame-grid-hint"
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
              >
                {Object.values(FRAME_GRIDS).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label} ({describeFrameGrid(g)})
                  </option>
                ))}
              </select>
              <p
                id="cut-frame-grid-hint"
                className="text-xs text-[#78716C] dark:text-[#A69F93] mt-1.5"
              >
                Clips are cut to {activeGrid.label}&apos;s legal lengths at 24 fps, so they line up
                end-to-end with the narration. Clips run{' '}
                {(activeGrid.minFrames / FPS).toFixed(2)} s to {(activeGrid.maxFrames / FPS).toFixed(2)} s.
                {settings.cut.mergeMinSeconds < activeGrid.minFrames / FPS &&
                  ` Short lines merge to at least ${(activeGrid.minFrames / FPS).toFixed(2)} s, even if the merge setting is lower.`}
                {settings.cut.maxClipSeconds > activeGrid.maxFrames / FPS &&
                  ` The longest clip is capped at ${(activeGrid.maxFrames / FPS).toFixed(2)} s.`}
              </p>
            </div>

            {activeGrid.id === 'minimax_h3' && (
              <div className="sm:col-span-2 space-y-3 rounded-lg border border-[#C5A059]/40 p-4 text-sm">
                <label className="flex flex-wrap gap-3 items-center font-medium">H3 director
                  <select className="rounded-md border border-stone-500/40 bg-white dark:bg-[#19171D] px-3 py-2"
                    value={selected.cut.h3Director}
                    onChange={e => onUpdateSettings({ ...settings, cut: { ...settings.cut, h3Director: e.target.value === 'legacy' ? 'legacy' : 'narrative' } })}>
                    <option value="narrative">Narrative · script-driven visuals</option>
                    <option value="legacy">Legacy · location-led scenes</option>
                  </select>
                </label>
                {narrative && <>
                  <p>Plan the whole story, refine the cut, then write and review each shot. The initial cut is a preview.</p>
                  <label className="flex flex-wrap gap-3 items-center">Video description
                    <select className="rounded-md border border-stone-500/40 bg-white dark:bg-[#19171D] px-3 py-2"
                      value={selected.cut.h3Detail} onChange={e => onUpdateSettings({ ...settings, cut: { ...settings.cut, h3Detail: e.target.value === 'compact' ? 'compact' : 'full' } })}>
                      <option value="full">Full · 350–500 words</option>
                      <option value="compact">Compact · 100–160 words</option>
                    </select>
                  </label>
                  <label className="block">SubGen .words.json · optional for precise reveals
                    <input type="file" accept=".json" className="block max-w-full mt-2 file:cursor-pointer file:mr-3 file:rounded file:bg-[#C5A059]/20 file:px-3 file:py-2"
                      onChange={async e => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        setWordTimes(undefined);
                        if (!file) return;
                        try {
                          setWordTimes(parseWordTimes(await file.text()));
                          setNarrationError('');
                        } catch { setNarrationError('Could not read aligned words. Using SRT timing.'); }
                      }} />
                  </label>
                  {wordTimes && <p>{wordTimes.length} aligned words loaded. <button type="button" className="underline" onClick={() => setWordTimes(undefined)}>Remove</button></p>}
                </>}
              </div>
            )}

            <div>
              <label
                htmlFor="cut-merge-min"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Merge short lines until at least (seconds)
              </label>
              <input
                id="cut-merge-min"
                type="number"
                min={0}
                max={20}
                step={0.5}
                value={settings.cut.mergeMinSeconds}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    cut: {
                      ...settings.cut,
                      mergeMinSeconds: Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
            </div>

            <div>
              <label
                htmlFor="cut-max-clip"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Longest clip (seconds)
              </label>
              <input
                id="cut-max-clip"
                type="number"
                min={1}
                max={20}
                step={0.5}
                value={settings.cut.maxClipSeconds}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    cut: {
                      ...settings.cut,
                      maxClipSeconds: Math.max(1, Math.min(20, Number(e.target.value) || 15)),
                    },
                  })
                }
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="cut-end-gap"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Quiet after the last line (seconds)
              </label>
              <input
                id="cut-end-gap"
                type="number"
                min={0}
                max={10}
                step={0.5}
                value={settings.cut.endGapSeconds ?? 0}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    cut: {
                      ...settings.cut,
                      endGapSeconds: Math.max(0, Math.min(10, Number(e.target.value) || 0)),
                    },
                  })
                }
                aria-describedby="cut-end-gap-hint"
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
              <p id="cut-end-gap-hint" className="text-xs text-[#78716C] dark:text-[#A69F93] mt-1.5">
                The last clip runs on this long past the last line, so the video ends on a held shot rather
                than on the last word. Match the quiet SubGen leaves after the last word; a little more is fine,
                since SubGen cuts the video at the end of the audio. The first clip always starts at 0:00 and
                covers the quiet before the first line.
              </p>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="cut-paragraph-pause"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Paragraph pause (seconds)
              </label>
              <input
                id="cut-paragraph-pause"
                type="number"
                min={0}
                max={5}
                step={0.1}
                value={settings.cut.paragraphPauseSeconds ?? 0}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    cut: {
                      ...settings.cut,
                      paragraphPauseSeconds: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                    },
                  })
                }
                aria-describedby="cut-paragraph-pause-hint"
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
              <p id="cut-paragraph-pause-hint" className="text-xs text-[#78716C] dark:text-[#A69F93] mt-1.5">
                {narrative ? 'The director prefers cuts at paragraph pauses when the idea also changes.' :
                  'The cut splits at paragraph pauses when both sides can be rendered.'}
                {' '}A 0.9 s paragraph pause in Chatterbox leaves about 0.5 s after SubGen retiming. Set 0 to turn this off.
                {parsedSrt && (settings.cut.paragraphPauseSeconds ?? 0) > 0 && (
                  <>
                    {' '}
                    <span className="font-medium text-[#57534E] dark:text-[#B8B0A3]">
                      {paragraphCount} paragraph {paragraphCount === 1 ? 'break' : 'breaks'} in this file.
                    </span>
                  </>
                )}
              </p>
            </div>

            <label className="flex items-center gap-3 min-h-[44px] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={settings.cut.absorbPauses}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    cut: { ...settings.cut, absorbPauses: e.target.checked },
                  })
                }
                className="h-5 w-5 accent-[#C5A059] rounded"
              />
              <span className="text-sm text-[#292524] dark:text-[#E2DDD4]">
                Absorb pauses into clips
              </span>
            </label>

            <label className="flex items-center gap-3 min-h-[44px] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={settings.cut.correctDrift}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    cut: { ...settings.cut, correctDrift: e.target.checked },
                  })
                }
                className="h-5 w-5 accent-[#C5A059] rounded"
              />
              <span className="text-sm text-[#292524] dark:text-[#E2DDD4]">
                Correct drift
              </span>
            </label>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={handlePlanCutPreview}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#3A3642] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-5 py-2.5 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] transition-colors whitespace-nowrap shrink-0"
            >
              <Scissors className="h-4 w-4" aria-hidden="true" />
              Plan the cut
            </button>

            <button
              type="button"
              onClick={handleCreateRun}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] px-6 py-2.5 text-sm font-semibold text-white dark:text-[#141216] transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              Start a new run
            </button>
          </div>

          {cutPreview && (
            <div className="rounded-lg border border-[#EAE5DA] dark:border-[#2C2834] bg-[#FAF8F4] dark:bg-[#131217] p-4 space-y-2">
              <div className="text-sm font-medium text-[#1C1917] dark:text-[#F2EDE4]">
                Cut preview
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#57534E] dark:text-[#B8B0A3] font-mono-tabular">
                <span>{cutPreview.summary.clipCount} clips</span>
                <span aria-hidden="true">·</span>
                <span>{cutPreview.summary.totalSeconds.toFixed(2)} s planned</span>
                <span aria-hidden="true">·</span>
                <span>{cutPreview.summary.narrationSeconds.toFixed(2)} s narration</span>
                <span aria-hidden="true">·</span>
                <span>
                  final drift {cutPreview.summary.finalDriftSeconds >= 0 ? '+' : ''}
                  {cutPreview.summary.finalDriftSeconds.toFixed(3)} s
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  peak drift {cutPreview.summary.peakDriftSeconds.toFixed(3)} s
                </span>
                {cutPreview.brandingApplied && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>branding active</span>
                  </>
                )}
              </div>
              {cutPreview.summary.warnings.length > 0 && (
                <ul className="list-disc pl-5 text-xs text-[#B45309] dark:text-[#EAB308] space-y-0.5">
                  {cutPreview.summary.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 2. Saved Runs Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Saved Runs
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Stored locally in IndexedDB on this device. Runs survive reloads and closed tabs.
            </p>
          </div>
          <HelpPopover
            title="Saved Runs"
            text="Every run, its treatment, and all clip prompts are saved automatically in your browser's IndexedDB database so long 600+ cue documentaries never lose progress."
          />
        </div>

        {runs.length === 0 ? (
          <p className="text-sm text-[#78716C] dark:text-[#A69F93] py-3">
            No saved runs yet. Load an .srt file above and tap &ldquo;Start a new run&rdquo;.
          </p>
        ) : (
          <div className="divide-y divide-[#EAE5DA] dark:divide-[#26232C]">
            {runs.map((run) => {
              const isCurrent = run.id === activeRunId;
              const dateLabel = new Date(run.updatedAt).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              });
              return (
                <div
                  key={run.id}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-[#1C1917] dark:text-[#F2EDE4] truncate">
                        {run.name}
                      </span>
                      {isCurrent && (
                        <span className="text-xs font-medium text-[#9A742B] dark:text-[#C5A059]">
                          · Open
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[#78716C] dark:text-[#A69F93] mt-0.5 font-mono-tabular">
                      <span>{dateLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{run.clipCount} clips</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {run.doneCount}/{run.clipCount} written
                      </span>
                      {run.errorCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-red-600 dark:text-red-400">
                            {run.errorCount} with errors
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenRun(run.id)}
                      aria-label={`Open run ${run.name}`}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
                    >
                      <FolderOpen className="h-4 w-4" aria-hidden="true" />
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteRun(run.id)}
                      aria-label={`Delete run ${run.name}`}
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-red-500/30 text-red-700 dark:text-red-400 hover:bg-red-500/10 px-3 py-2 text-sm whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Style Settings Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Style
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Choose a visual look for the director and an optional export style sentence.
            </p>
          </div>
          <HelpPopover
            title="Style Settings"
            text="The 'Look' guides the director so scenes fit your medium. The 'Export style line' is appended or prepended to each prompt on export; leave it blank when a LoRA trigger carries the look."
          />
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="style-preset-select"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Visual preset
              </label>
              <select
                id="style-preset-select"
                value={settings.style.presetId}
                onChange={(e) => handlePresetChange(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
              >
                {STYLE_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="style-line-pos"
                className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
              >
                Export style line position
              </label>
              <select
                id="style-line-pos"
                value={settings.style.linePosition}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    style: {
                      ...settings.style,
                      linePosition: e.target.value === 'start' ? 'start' : 'end',
                    },
                  })
                }
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
              >
                <option value="end">At the end of every prompt</option>
                <option value="start">At the start of every prompt</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="style-look-input"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Look (given to the director; leave blank to let the director propose one)
            </label>
            <textarea
              id="style-look-input"
              rows={3}
              value={settings.style.look}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  style: { ...settings.style, look: e.target.value },
                })
              }
              className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
            />
          </div>

          <div>
            <label
              htmlFor="style-line-input"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Export style line (added on export; leave blank when using the anime LoRA)
            </label>
            <textarea
              id="style-line-input"
              rows={2}
              value={settings.style.line}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  style: { ...settings.style, line: e.target.value },
                })
              }
              className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
            />
          </div>

          <label className="flex items-center gap-3 min-h-[44px] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.style.sound}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  style: { ...settings.style, sound: e.target.checked },
                })
              }
              className="h-5 w-5 accent-[#C5A059] rounded"
            />
            <span className="text-sm text-[#292524] dark:text-[#E2DDD4]">
              Include ambient sound sentence in prompts (off by default for muted voiceover edits)
            </span>
          </label>

          {/* Creative Direction subsection */}
          <div className="pt-4 mt-2 border-t border-[#EAE5DA] dark:border-[#26232C] space-y-4">
            <div>
              <h3 className="text-base font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
                Creative direction · {activeGrid.label} B-roll
              </h3>
              <p className="text-xs sm:text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
                Steer the visual world, symbolic boldness, and YouTube opening hooks. The defaults mix grounded daily life with bold symbolic shots from the old books.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="creative-visual-world"
                  className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
                >
                  Visual world
                </label>
                <select
                  id="creative-visual-world"
                  value={settings.style.visualWorld}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      style: {
                        ...settings.style,
                        visualWorld: e.target.value as VisualWorldMode,
                      },
                    })
                  }
                  className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
                >
                  {VISUAL_WORLD_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="creative-metaphor-boldness"
                  className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
                >
                  Metaphor boldness
                </label>
                <select
                  id="creative-metaphor-boldness"
                  value={settings.style.metaphorBoldness}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      style: {
                        ...settings.style,
                        metaphorBoldness: e.target.value as MetaphorBoldness,
                      },
                    })
                  }
                  className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
                >
                  {METAPHOR_BOLDNESS_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex items-center gap-3 min-h-[44px] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={settings.style.hookBoost}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    style: { ...settings.style, hookBoost: e.target.checked },
                  })
                }
                className="h-5 w-5 accent-[#C5A059] rounded"
              />
              <span className="text-sm text-[#292524] dark:text-[#E2DDD4]">
                Opening hook boost (elevate visual intrigue and lighting contrast in the first 30–45 seconds)
              </span>
            </label>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="creative-channel-brief"
                  className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7]"
                >
                  Channel brief &amp; visual notes (optional)
                </label>
                {settings.style.channelBrief.trim() !== DEFAULT_CHANNEL_BRIEF && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        style: { ...settings.style, channelBrief: DEFAULT_CHANNEL_BRIEF },
                      })
                    }
                    className="text-xs font-medium text-[#8C6720] dark:text-[#DFC180] underline underline-offset-2 hover:opacity-80 whitespace-nowrap shrink-0"
                  >
                    Restore the default brief
                  </button>
                )}
              </div>
              <textarea
                id="creative-channel-brief"
                rows={2}
                value={settings.style.channelBrief}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    style: { ...settings.style, channelBrief: e.target.value },
                  })
                }
                placeholder="Describe your channel tone, recurring motifs to favor, or visual world…"
                className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
              />
            </div>
          </div>
        </div>
      </section>

      {/* 4. Intro and Outro (Branding) Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Intro & Outro Branding
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Fixed prompts for opening and closing channel lines, excluded from AI planning and checking.
            </p>
          </div>
          <HelpPopover
            title="Intro & Outro Branding"
            text="When enabled, the first and last N subtitle lines are reserved for your channel's fixed opening and closing clips. If a narration has no more lines than the intro and outro combined, branding is skipped automatically."
          />
        </div>

        <label className="flex items-center gap-3 min-h-[44px] cursor-pointer select-none mb-4">
          <input
            type="checkbox"
            checked={selected.branding.enabled}
            onChange={(e) =>
              onUpdateSettings({
                ...settings,
                ...(activeGrid.id === 'minimax_h3'
                  ? { cut: { ...settings.cut, h3Branding: e.target.checked } }
                  : { branding: { ...settings.branding, enabled: e.target.checked } }),
              })
            }
            className="h-5 w-5 accent-[#C5A059] rounded"
          />
          <span className="text-sm font-medium text-[#1C1917] dark:text-[#F2EDE4]">
            Enable fixed intro and outro clips
          </span>
        </label>

        {selected.branding.enabled && (
          <div className="space-y-6 pt-2 border-t border-[#EAE5DA] dark:border-[#26232C]">
            {(['intro', 'outro'] as const).map((section) => {
              const items = settings.branding[section];
              const label = section === 'intro' ? 'Intro prompts' : 'Outro prompts';
              return (
                <div key={section} className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-base font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
                      {label}
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        updateBrandList(section, (prev) => [
                          ...prev,
                          { id: `${section}-${Date.now()}`, coversLines: 2, prompt: '' },
                        ])
                      }
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-3.5 py-2 text-xs font-medium text-[#1C1917] dark:text-[#EDE8DF] whitespace-nowrap shrink-0"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      Add {section} clip
                    </button>
                  </div>

                  {items.map((item, idx) => (
                    <div
                      key={item.id}
                      className="space-y-2 pb-4 border-b border-[#EFEBE2] dark:border-[#25222B] last:border-b-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="text-sm font-medium text-[#57534E] dark:text-[#B8B0A3]">
                            {section === 'intro' ? `Intro ${idx + 1}` : `Outro ${idx + 1}`}
                          </span>
                          <label className="inline-flex items-center gap-2 text-sm text-[#3F3A35] dark:text-[#D9D3C7]">
                            <span>covers</span>
                            <input
                              type="number"
                              min={1}
                              max={20}
                              value={item.coversLines}
                              aria-label={`${section} ${idx + 1} covers lines`}
                              onChange={(e) => {
                                const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                                updateBrandList(section, (prev) =>
                                  prev.map((p) => (p.id === item.id ? { ...p, coversLines: val } : p))
                                );
                              }}
                              className="w-16 min-h-[40px] rounded-md border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-2.5 py-1 text-sm font-mono-tabular text-center"
                            />
                            <span>lines</span>
                          </label>
                        </div>

                        {items.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              updateBrandList(section, (prev) => prev.filter((p) => p.id !== item.id))
                            }
                            aria-label={`Remove ${section} ${idx + 1}`}
                            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-md text-red-700 dark:text-red-400 hover:bg-red-500/10"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <textarea
                        rows={3}
                        value={item.prompt}
                        aria-label={`${section} ${idx + 1} prompt`}
                        onChange={(e) =>
                          updateBrandList(section, (prev) =>
                            prev.map((p) => (p.id === item.id ? { ...p, prompt: e.target.value } : p))
                          )
                        }
                        placeholder="Leave blank to let AI write this clip instead…"
                        className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
                      />
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 5. Model Settings Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Gemini Model & Guardrails
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Choose an accessible model, calibrated request pacing, thinking effort, and spending cap.
            </p>
          </div>
          <HelpPopover
            title="Gemini Model & Guardrails"
            text="gemini-3.8-flash is the default: half the price of gemini-4-hydrogen through December 31, 2026, then the same. gemini-3.8-flash and gemini-4-hydrogen work on both free and paid keys; gemini-3.5-flash-lite is the cheapest and fastest. gemini-4-neon and gemini-4-carbon require a paid API key. Request pacing spreads concurrent scenes smoothly and pauses all workers together if Gemini returns a rate limit."
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label
              htmlFor="model-name-input"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Gemini model (select a calibrated preset or type any model ID)
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="model-name-input"
                type="text"
                list="gemini-model-suggestions"
                value={settings.model.model}
                onChange={(e) => {
                  cancelPendingModelCheck();
                  onUpdateSettings({
                    ...settings,
                    model: { ...settings.model, model: e.target.value },
                  });
                }}
                className="flex-1 min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
              <datalist id="gemini-model-suggestions">
                {MODEL_OPTIONS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <button
                type="button"
                onClick={handleCheckModel}
                disabled={modelCheckStatus.state === 'checking'}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {modelCheckStatus.state === 'checking' ? 'Checking…' : 'Check the model'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
              {MODEL_CATALOG.map((preset) => {
                const selected = settings.model.model.trim() === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyModelPreset(preset.id)}
                    className={`min-h-[52px] rounded-lg border px-3.5 py-2.5 text-left transition-colors ${
                      selected
                        ? 'border-[#C5A059] bg-[#C5A059]/12 text-[#1C1917] dark:text-[#F2EDE4]'
                        : 'border-[#E2DDD2] dark:border-[#2C2834] bg-[#FAF8F4] dark:bg-[#141318] hover:border-[#C5A059]/50 text-[#3F3A35] dark:text-[#D9D3C7]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-xs font-semibold truncate">
                        {preset.id}
                      </span>
                      <span
                        className={`text-[11px] font-medium shrink-0 ${
                          preset.tier === 'free'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-[#9A742B] dark:text-[#DFC180]'
                        }`}
                      >
                        {preset.tierLabel}
                      </span>
                    </div>
                    <div className="text-xs text-[#6B655E] dark:text-[#A69F93] mt-0.5">
                      {preset.summary} · {preset.recommendedConcurrency} parallel ·{' '}
                      {preset.recommendedRpm} req/min
                    </div>
                  </button>
                );
              })}
            </div>

            {(() => {
              const activePreset = getModelPreset(settings.model.model);
              if (!activePreset) return null;
              const isCalibrated =
                settings.model.concurrency === activePreset.recommendedConcurrency &&
                settings.model.rpmLimit === activePreset.recommendedRpm &&
                settings.model.shotsThinking === activePreset.recommendedShotsThinking;
              return (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B655E] dark:text-[#A69F93]">
                  <span>
                    Calibrated pacing for <span className="font-mono-tabular">{activePreset.id}</span>:{' '}
                    {activePreset.recommendedConcurrency} parallel, {activePreset.recommendedRpm}{' '}
                    req/min, {activePreset.recommendedShotsThinking} shot thinking.
                  </span>
                  {!isCalibrated && (
                    <button
                      type="button"
                      onClick={() => applyModelPreset(activePreset.id)}
                      className="text-xs font-medium text-[#8C6720] dark:text-[#DFC180] underline underline-offset-2 hover:opacity-80"
                    >
                      Restore calibrated pacing
                    </button>
                  )}
                </div>
              );
            })()}

            {modelCheckStatus.state !== 'idle' && (
              <div
                role="status"
                className={`mt-2.5 flex flex-col gap-2 text-sm ${
                  modelCheckStatus.state === 'ok'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : modelCheckStatus.state === 'error'
                      ? 'text-red-700 dark:text-red-400'
                      : 'text-[#78716C] dark:text-[#A69F93]'
                }`}
              >
                <div className="flex items-start gap-2">
                  {modelCheckStatus.state === 'ok' && (
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  {modelCheckStatus.state === 'error' && (
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  <span>{modelCheckStatus.message}</span>
                </div>
                {modelCheckStatus.state === 'error' &&
                  modelCheckStatus.overloaded &&
                  settings.model.model.trim() !== LOW_COST_GEMINI_MODEL && (
                    <div>
                      <button
                        type="button"
                        onClick={() => applyModelPreset(LOW_COST_GEMINI_MODEL)}
                        className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-[#C5A059]/60 bg-[#C5A059]/10 hover:bg-[#C5A059]/20 px-3.5 py-1.5 text-xs font-medium text-[#7A5B1F] dark:text-[#DFC180] transition-colors"
                      >
                        Switch to {LOW_COST_GEMINI_MODEL}
                      </button>
                    </div>
                  )}
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="thinking-treatment"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Thinking level (treatment)
            </label>
            <select
              id="thinking-treatment"
              value={settings.model.treatmentThinking}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  model: {
                    ...settings.model,
                    treatmentThinking: e.target.value as ThinkingChoice,
                  },
                })
              }
              className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
            >
              <option value="low">Low</option>
              <option value="medium">Medium (calibrated default)</option>
              <option value="high">High</option>
              <option value="default">Model default</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="thinking-shots"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Thinking level (shots)
            </label>
            <select
              id="thinking-shots"
              value={settings.model.shotsThinking}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  model: {
                    ...settings.model,
                    shotsThinking: e.target.value as ThinkingChoice,
                  },
                })
              }
              className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
            >
              <option value="low">Low (calibrated default)</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="default">Model default</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="scenes-concurrency"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Scenes written at once
            </label>
            <input
              id="scenes-concurrency"
              type="number"
              min={1}
              max={12}
              value={settings.model.concurrency}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  model: {
                    ...settings.model,
                    concurrency: Math.max(1, Math.min(12, parseInt(e.target.value, 10) || 2)),
                  },
                })
              }
              className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
            />
          </div>

          <div>
            <label
              htmlFor="rpm-limit"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Max requests per minute (0 = no client cap)
            </label>
            <input
              id="rpm-limit"
              type="number"
              min={0}
              max={120}
              step={1}
              value={settings.model.rpmLimit}
              onChange={(e) => {
                const parsed = parseInt(e.target.value, 10);
                onUpdateSettings({
                  ...settings,
                  model: {
                    ...settings.model,
                    rpmLimit: Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(120, parsed)),
                  },
                });
              }}
              className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="spending-cap"
              className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5"
            >
              Stop after about ($ USD)
            </label>
            <input
              id="spending-cap"
              type="number"
              min={0}
              max={100}
              step={0.5}
              value={settings.model.spendingCapUsd}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  model: {
                    ...settings.model,
                    spendingCapUsd: Math.max(0, Number(e.target.value) || 0),
                  },
                })
              }
              className="w-full sm:max-w-xs min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
            />
          </div>
        </div>
      </section>
    </div>
  );
}
