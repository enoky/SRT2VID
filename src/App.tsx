import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { DEFAULT_APP_SETTINGS } from './constants';
import type {
  AppSettings,
  ClipRecord,
  ExportSettings,
  LogEntry,
  RunRecord,
  SrtParseResult,
  TabId,
  Treatment,
  TreatmentCheckpoint,
} from './types';
import {
  deleteRun,
  getClips,
  getRun,
  listRuns,
  loadSettings,
  saveClips,
  saveRun,
  saveRunAndClips,
  saveSettings,
} from './services/db';
import { createAskJson, isAbortError, SpendingCapError } from './services/geminiClient';
import {
  maybeRecutForTreatment,
  recheckAllClips,
  runRegenerateSingleClip,
  runRewriteClips,
  runWritePrompts,
  runWriteTreatment,
  treatmentFingerprintFor,
  withPlaceLayouts,
} from './services/pipeline';
import { buildClipRecordsFromCut, planCut, syncBrandingOnExistingClips } from './utils/cut';
import { resolveStoryboardSettings, writesFirstFrames } from './utils/storyboard';
import { getStoryCues, parseTreatmentText, resolveCreativeDirection } from './utils/treatment';
import { describeCheckpoint } from './utils/treatmentCheckpoint';
import { clipsInBatch, newBatchId, recordChanges, restoreVersion, undoBatch } from './utils/history';
import {
  convertProblem,
  failedClips,
  flagProblems,
  isProtectedClip,
  promptModeMismatches,
  regenerateProblems,
  sceneNumberOf,
  type PromptMode,
} from './utils/repair';
import { backupFileName, buildRunBackup, cloneRun, parseRunBackup, prepareImport, type CloneMode } from './utils/runBackup';
import { SetupTab } from './components/SetupTab';
import { CutTab } from './components/CutTab';
import { WriteTab } from './components/WriteTab';
import { ClipsTab } from './components/ClipsTab';
import { ExportTab } from './components/ExportTab';

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'setup', label: 'Setup' },
  { id: 'cut', label: 'Cut' },
  { id: 'write', label: 'Write' },
  { id: 'clips', label: 'Clips' },
  { id: 'export', label: 'Export' },
];

const ACTIVE_RUN_KEY = 'ltx_active_run_id';

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** The treatment the checker reads: the run's own, or the bare style when it has none yet. */
function treatmentForChecks(run: RunRecord): Treatment {
  return (
    run.treatment ?? {
      title: run.name,
      look: { style: run.style.look.trim(), palette: '', camera: '', light: '', texture: '' },
      characters: [],
      locations: [],
      scenes: [],
      images: {},
      styleFixed: run.style.look.trim(),
      sound: run.style.sound,
    }
  );
}

/** The run without a treatment in progress. */
function withoutCheckpoint(run: RunRecord): RunRecord {
  const { treatmentCheckpoint: _dropped, ...rest } = run;
  return rest;
}

function downloadText(filename: string, text: string, mimeType: string) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function summarizeClipCounts(clips: ClipRecord[]) {
  const clipCount = clips.length;
  const doneCount = clips.filter(
    (c) => c.prompt.trim().length > 0 && c.status !== 'failed'
  ).length;
  const errorCount = clips.filter(
    (c) => c.status === 'failed' || c.issues.some((i) => i.severity === 'error')
  ).length;
  return { clipCount, doneCount, errorCount };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('setup');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const [activeClips, setActiveClips] = useState<ClipRecord[]>([]);
  const [hydrated, setHydrated] = useState(false);

  const [isRunning, setIsRunning] = useState(false);
  const [runningLabel, setRunningLabel] = useState('');
  const [regeneratingClipIndex, setRegeneratingClipIndex] = useState<number | null>(null);
  /** A clip to scroll to on the Clips tab, as asked from elsewhere (the Export tab's check). */
  const [focusClipIndex, setFocusClipIndex] = useState<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeRunRef = useRef<RunRecord | null>(null);
  const activeClipsRef = useRef<ClipRecord[]>([]);

  activeRunRef.current = activeRun;
  activeClipsRef.current = activeClips;

  // Apply dark / light theme class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', settings.theme === 'dark');
  }, [settings.theme]);

  // Hydrate settings & runs from IndexedDB on startup
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [loadedSettings, loadedRuns] = await Promise.all([loadSettings(), listRuns()]);
        if (cancelled) return;
        setSettings(loadedSettings);
        setRuns(loadedRuns);

        const lastId = sessionStorage.getItem(ACTIVE_RUN_KEY) || loadedRuns[0]?.id || null;
        if (lastId) {
          const found = loadedRuns.find((r) => r.id === lastId) || loadedRuns[0];
          if (found) {
            const loadedClips = await getClips(found.id);
            if (!cancelled) {
              setActiveRun(found);
              setActiveClips(loadedClips);
            }
          }
        }
      } catch (err) {
        console.error('Failed to initialize IndexedDB:', err);
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshRunsList = useCallback(async () => {
    const updated = await listRuns();
    setRuns(updated);
  }, []);

  const persistRunState = useCallback(
    async (nextRun: RunRecord, nextClips?: ClipRecord[]) => {
      const clipsToSave = nextClips ?? activeClipsRef.current;
      const counts = summarizeClipCounts(clipsToSave);
      const stamped: RunRecord = {
        ...nextRun,
        ...counts,
        updatedAt: new Date().toISOString(),
      };
      setActiveRun(stamped);
      activeRunRef.current = stamped;
      if (nextClips) {
        setActiveClips(nextClips);
        activeClipsRef.current = nextClips;
      }
      await saveRunAndClips(stamped, clipsToSave);
      await refreshRunsList();
    },
    [refreshRunsList]
  );

  /**
   * Changes the open run and saves it at once, from the latest copy in the ref. Never save inside a state updater:
   * React runs updaters at its next render, so a save queued there could land after a later one and write back an
   * older run (a finished treatment briefly lost behind a log line).
   */
  const updateActiveRun = useCallback((change: (prev: RunRecord) => RunRecord) => {
    const prev = activeRunRef.current;
    if (!prev) return;
    const next = change(prev);
    activeRunRef.current = next;
    setActiveRun(next);
    void saveRun(next);
  }, []);

  const appendLog = useCallback((level: LogEntry['level'], message: string) => {
    const entry: LogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      time: nowTimeLabel(),
      level,
      message,
    };
    updateActiveRun((prev) => ({
      ...prev,
      logs: [...prev.logs.slice(-300), entry],
      updatedAt: new Date().toISOString(),
    }));
  }, [updateActiveRun]);

  const handleUpdateSettings = useCallback(
    (next: AppSettings) => {
      setSettings(next);
      void saveSettings(next);

      // Sync style/branding/export changes to active run if open
      const curRun = activeRunRef.current;
      if (curRun) {
        const syncedClips = syncBrandingOnExistingClips(
          activeClipsRef.current,
          next.branding,
          curRun.brandingApplied
        );
        const updatedRun: RunRecord = {
          ...curRun,
          style: next.style,
          branding: next.branding,
          exportSettings: next.export,
          updatedAt: new Date().toISOString(),
        };
        void persistRunState(updatedRun, syncedClips);
      }
    },
    [persistRunState]
  );

  const handleToggleTheme = () => {
    handleUpdateSettings({
      ...settings,
      theme: settings.theme === 'dark' ? 'light' : 'dark',
    });
  };

  const handleStartNewRun = async (args: {
    name: string;
    srtFileName: string;
    parsed: SrtParseResult;
  }) => {
    const id = `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const cutPlan = planCut(args.parsed.cues, settings.cut, settings.branding);
    const clips = buildClipRecordsFromCut(id, cutPlan);
    const counts = summarizeClipCounts(clips);
    const now = new Date().toISOString();

    const newRun: RunRecord = {
      id,
      name: args.name,
      srtFileName: args.srtFileName,
      createdAt: now,
      updatedAt: now,
      cues: args.parsed.cues,
      srtRepairs: args.parsed.repairs,
      cutSettings: structuredClone(settings.cut),
      cutSummary: cutPlan.summary,
      brandingApplied: cutPlan.brandingApplied,
      introCueEnd: cutPlan.introCueEnd,
      outroCueStart: cutPlan.outroCueStart,
      style: structuredClone(settings.style),
      branding: structuredClone(settings.branding),
      exportSettings: structuredClone(settings.export),
      treatment: null,
      usage: {
        promptTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        estimatedCostUsd: 0,
        calls: 0,
      },
      logs: [
        {
          id: `init-${Date.now()}`,
          time: nowTimeLabel(),
          level: 'info',
          message: `Created run "${args.name}" (${args.parsed.cues.length} cues → ${clips.length} clips, ${cutPlan.summary.totalSeconds.toFixed(1)} s).`,
        },
      ],
      ...counts,
    };

    sessionStorage.setItem(ACTIVE_RUN_KEY, id);
    await persistRunState(newRun, clips);
    setActiveTab('cut');
  };

  const handleOpenRun = async (runId: string) => {
    const [run, clips] = await Promise.all([getRun(runId), getClips(runId)]);
    if (!run) return;
    sessionStorage.setItem(ACTIVE_RUN_KEY, run.id);
    setActiveRun(run);
    setActiveClips(clips);
    activeRunRef.current = run;
    activeClipsRef.current = clips;
    setActiveTab('cut');
  };

  const handleDeleteRun = async (runId: string) => {
    await deleteRun(runId);
    if (activeRunRef.current?.id === runId) {
      sessionStorage.removeItem(ACTIVE_RUN_KEY);
      setActiveRun(null);
      setActiveClips([]);
      activeRunRef.current = null;
      activeClipsRef.current = [];
    }
    await refreshRunsList();
  };

  const makeAskJson = useCallback(() => {
    return createAskJson({
      model: settings.model.model,
      spendingCapUsd: settings.model.spendingCapUsd,
      rpmLimit: settings.model.rpmLimit,
      getUsage: () =>
        activeRunRef.current?.usage ?? {
          promptTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          estimatedCostUsd: 0,
          calls: 0,
        },
      addUsage: (delta) => {
        updateActiveRun((prev) => ({
          ...prev,
          usage: {
            promptTokens: prev.usage.promptTokens + delta.promptTokens,
            outputTokens: prev.usage.outputTokens + delta.outputTokens,
            thinkingTokens: prev.usage.thinkingTokens + delta.thinkingTokens,
            estimatedCostUsd: prev.usage.estimatedCostUsd + delta.costUsd,
            calls: prev.usage.calls + 1,
          },
        }));
      },
      onLog: appendLog,
    });
  }, [settings.model.model, settings.model.spendingCapUsd, settings.model.rpmLimit, appendLog, updateActiveRun]);

  const handleStop = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      appendLog('warn', 'Stop requested — cancelling pending Gemini calls and keeping finished work.');
    }
  };

  /**
   * Saves a treatment's progress on its run. Normally the open run; if another run was opened meanwhile, the
   * progress is written to the treatment's own run in the database, never to the one now open.
   */
  const saveTreatmentCheckpoint = useCallback((runId: string, checkpoint: TreatmentCheckpoint) => {
    if (activeRunRef.current?.id !== runId) {
      void getRun(runId).then((stored) => {
        if (stored) void saveRun({ ...stored, treatmentCheckpoint: checkpoint });
      });
      return;
    }
    updateActiveRun((prev) => ({ ...prev, treatmentCheckpoint: checkpoint }));
  }, [updateActiveRun]);

  const executeWriteTreatment = async (options: { startOver?: boolean } = {}): Promise<{
    run: RunRecord;
    clips: ClipRecord[];
  } | null> => {
    let curRun = activeRunRef.current;
    const curClips = activeClipsRef.current;
    if (!curRun) return null;
    if (options.startOver && curRun.treatmentCheckpoint) {
      curRun = withoutCheckpoint(curRun);
      await persistRunState(curRun, curClips);
      appendLog('info', 'Discarded the saved treatment progress to start over.');
    }
    const runId = curRun.id;
    const resuming = Boolean(curRun.treatmentCheckpoint);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunningLabel(resuming ? 'Resuming treatment…' : 'Writing treatment…');
    appendLog('info', `${resuming ? 'Resuming' : 'Starting'} treatment with ${settings.model.model}…`);

    try {
      const result = await runWriteTreatment({
        run: curRun,
        clips: curClips,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        onProgress: setRunningLabel,
        signal: controller.signal,
        checkpoint: curRun.treatmentCheckpoint,
        onCheckpoint: (cp) => saveTreatmentCheckpoint(runId, cp),
      });

      const latestRun = activeRunRef.current?.id === runId ? activeRunRef.current : curRun;
      const updatedRun: RunRecord = {
        ...withoutCheckpoint(latestRun),
        treatment: result.treatment,
        cutSummary: result.cutSummary,
      };
      await persistRunState(updatedRun, result.clips);
      appendLog(
        'info',
        `Treatment complete: ${result.treatment.characters.length} characters, ${result.treatment.locations.length} locations, ${result.treatment.scenes.length} scenes.`
      );
      return { run: updatedRun, clips: result.clips };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        appendLog('warn', 'Treatment writing stopped.');
      } else if (err instanceof SpendingCapError) {
        appendLog('warn', err.message);
      } else {
        appendLog(
          'error',
          err instanceof Error ? err.message : 'Treatment writing failed unexpectedly.'
        );
      }
      const saved = activeRunRef.current?.id === runId ? activeRunRef.current.treatmentCheckpoint : undefined;
      if (saved) {
        appendLog('info', `Finished passes are saved. Tap "Resume treatment" to continue from: ${describeCheckpoint(saved)}.`);
      }
      return null;
    } finally {
      abortRef.current = null;
      setIsRunning(false);
      setRunningLabel('');
    }
  };

  /** Puts a finished scene's clips into the open run and saves them at once, so a stop loses no finished scene. */
  const saveFinishedScene = (updatedSceneClips: ClipRecord[]) => {
    const byIdx = new Map(updatedSceneClips.map((c) => [c.index, c]));
    const merged = activeClipsRef.current.map((c) => byIdx.get(c.index) ?? c);
    setActiveClips(merged);
    activeClipsRef.current = merged;
    if (activeRunRef.current) {
      const counts = summarizeClipCounts(merged);
      const nextRun: RunRecord = {
        ...activeRunRef.current,
        ...counts,
        updatedAt: new Date().toISOString(),
      };
      setActiveRun(nextRun);
      activeRunRef.current = nextRun;
      void saveRunAndClips(nextRun, merged);
    }
  };

  /** The format prompts are written in now, from the run's storyboard settings and frame grid. */
  const promptModeFor = (run: RunRecord): PromptMode => ({
    firstFrames: writesFirstFrames(run, settings.export),
    references: resolveStoryboardSettings(run.exportSettings ?? settings.export).writeForReferences,
  });

  /**
   * Rewrites a group of clips (failed, flagged, in another format, or one scene), scene by scene. Hand-edited and
   * branded clips are never touched, and a scene whose call fails keeps its prompts.
   */
  const handleRepair = async (
    kind: 'failed' | 'flagged' | 'convert' | 'scene' | 'binding',
    options: { sceneNumber?: number; includeWarnings?: boolean; problems?: Map<number, string[]> } = {}
  ) => {
    const curRun = activeRunRef.current;
    if (!curRun?.treatment) return;
    const treatment = curRun.treatment;
    const mode = promptModeFor(curRun);
    const failed = new Set(failedClips(activeClipsRef.current).map((c) => c.index));
    const mismatched = new Set(promptModeMismatches(activeClipsRef.current, mode).convertible.map((c) => c.index));
    const what = { failed: 'Retry', flagged: 'Fix', convert: 'Convert', scene: 'Regenerate', binding: 'Bindings' }[kind];
    const reason = ({ failed: 'retry', flagged: 'fix', convert: 'convert', scene: 'scene', binding: 'binding' } as const)[kind];
    const before = activeClipsRef.current;
    const batch = newBatchId();
    const record = (after: ClipRecord[]) => recordChanges(before, after, reason, { batch });
    const problemsFor = (clip: ClipRecord): string[] | null => {
      if (isProtectedClip(clip)) return null;
      switch (kind) {
        case 'failed':
          return failed.has(clip.index) ? ['the last attempt to write it failed: write it now'] : null;
        case 'flagged':
          return clip.status === 'failed' || !clip.prompt.trim() ? null : flagProblems(clip, options.includeWarnings);
        case 'convert':
          return mismatched.has(clip.index) ? [convertProblem(clip, mode), ...(flagProblems(clip) ?? [])] : null;
        case 'scene':
          return sceneNumberOf(clip, treatment) === options.sceneNumber ? regenerateProblems(clip) : null;
        case 'binding':
          return options.problems?.get(clip.index) ?? null;
      }
    };

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    const label = {
      failed: 'Retrying failed clips…',
      flagged: 'Fixing flagged clips…',
      convert: 'Converting clips to the current format…',
      scene: `Regenerating scene ${options.sceneNumber}…`,
      binding: 'Fixing cast bindings…',
    }[kind];
    setRunningLabel(label);
    appendLog('info', label);
    try {
      const result = await runRewriteClips({
        clips: activeClipsRef.current,
        treatment,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        signal: controller.signal,
        appearanceFromReferences: mode.references,
        firstFrames: mode.firstFrames,
        problemsFor,
        what,
        onSceneComplete: (updatedSceneClips, done, total) => {
          setRunningLabel(`${label.replace(/…$/, '')}: ${done} of ${total} scenes`);
          saveFinishedScene(record(updatedSceneClips));
        },
      });
      const recorded = record(result.clips);
      const latest = activeRunRef.current || curRun;
      const batchLabel = kind === 'scene' ? `Regenerate scene ${options.sceneNumber}` : { failed: 'Retry failed', flagged: 'Fix flagged', convert: 'Convert format', binding: 'Fix bindings' }[kind];
      await persistRunState(
        clipsInBatch(recorded, batch).length > 0 ? { ...latest, lastBatch: { id: batch, label: batchLabel, at: new Date().toISOString() } } : latest,
        recorded
      );
      if (result.aborted) appendLog('warn', `${what} stopped. Finished scenes were kept.`);
      else if (result.stoppedByCap) appendLog('warn', `${what} stopped starting new scenes because the spending cap was reached.`);
      else if (result.asked > 0) appendLog('info', `${what} done: ${result.changed} of ${result.asked} clips rewritten.`);
    } catch (err: unknown) {
      if (isAbortError(err)) appendLog('warn', `${what} stopped.`);
      else if (err instanceof SpendingCapError) appendLog('warn', err.message);
      else appendLog('error', err instanceof Error ? err.message : `${what} failed unexpectedly.`);
      // Scenes finished before the failure were saved: they can still be undone together.
      const latest = activeRunRef.current;
      if (latest && clipsInBatch(activeClipsRef.current, batch).length > 0) {
        await persistRunState({ ...latest, lastBatch: { id: batch, label: `${what} (stopped)`, at: new Date().toISOString() } });
      }
    } finally {
      abortRef.current = null;
      setIsRunning(false);
      setRunningLabel('');
    }
  };

  const handleWritePrompts = async () => {
    let curRun = activeRunRef.current;
    let curClips = activeClipsRef.current;
    if (!curRun) return;

    // Write treatment first if there is none
    if (!curRun.treatment) {
      const created = await executeWriteTreatment();
      if (!created) return;
      curRun = created.run;
      curClips = created.clips;
    }

    if (!curRun.treatment) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunningLabel('Writing scene prompts…');
    appendLog('info', `Writing prompts with ${settings.model.model}…`);

    try {
      const result = await runWritePrompts({
        appearanceFromReferences: resolveStoryboardSettings(curRun.exportSettings ?? settings.export).writeForReferences,
        firstFrames: writesFirstFrames(curRun, settings.export),
        clips: curClips,
        treatment: curRun.treatment,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        onSceneComplete: (updatedSceneClips, scenesDone, scenesTotal) => {
          setRunningLabel(`Scenes done: ${scenesDone} of ${scenesTotal}`);
          saveFinishedScene(updatedSceneClips);
        },
        signal: controller.signal,
      });

      const latestRun = activeRunRef.current || curRun;
      await persistRunState(latestRun, result.clips);

      if (result.aborted) {
        appendLog('warn', 'Prompt writing stopped. Finished scenes were kept; tap "Write the prompts" to resume.');
      } else if (result.stoppedByCap) {
        appendLog('warn', 'Stopped starting new scenes because the spending cap was reached.');
      } else {
        appendLog('info', 'Prompt writing run finished.');
      }
    } catch (err: unknown) {
      if (isAbortError(err)) {
        appendLog('warn', 'Prompt writing stopped.');
      } else if (err instanceof SpendingCapError) {
        appendLog('warn', err.message);
      } else {
        appendLog(
          'error',
          err instanceof Error ? err.message : 'Prompt writing failed unexpectedly.'
        );
      }
    } finally {
      abortRef.current = null;
      setIsRunning(false);
      setRunningLabel('');
    }
  };

  const handleResetUnedited = async () => {
    const curRun = activeRunRef.current;
    if (!curRun) return;
    const nextClips = activeClipsRef.current.map((c) => {
      if (c.source === 'brand' || c.source === 'manual') return c;
      return {
        ...c,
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
      };
    });
    const batch = newBatchId();
    const recorded = recordChanges(activeClipsRef.current, nextClips, 'reset', { batch });
    const cleared = clipsInBatch(recorded, batch).length;
    await persistRunState(
      cleared > 0 ? { ...curRun, lastBatch: { id: batch, label: 'Reset unedited', at: new Date().toISOString() } } : curRun,
      recorded
    );
    appendLog('info', `Cleared ${cleared} AI-written prompt${cleared === 1 ? '' : 's'} (kept branded and hand-edited clips). Undo brings them back.`);
  };

  const handleRecheckAll = async () => {
    const curRun = activeRunRef.current;
    if (!curRun) return;
    const checked = recheckAllClips(activeClipsRef.current, curRun.treatment);
    await persistRunState(curRun, checked);
    const errCount = checked.filter((c) => c.issues.some((i) => i.severity === 'error')).length;
    appendLog('info', `Re-checked all ${checked.length} clips (${errCount} with errors).`);
  };

  const handleSaveTreatmentText = (text: string): { ok: boolean; message: string } => {
    const curRun = activeRunRef.current;
    if (!curRun) return { ok: false, message: 'No active run.' };

    const storyCues = getStoryCues(
      curRun.cues,
      curRun.brandingApplied,
      curRun.introCueEnd,
      curRun.outroCueStart
    );
    const firstCue = storyCues[0]?.number ?? 1;
    const lastCue = storyCues[storyCues.length - 1]?.number ?? curRun.cues.length;

    const parsed = parseTreatmentText(
      text,
      firstCue,
      lastCue,
      curRun.style.look.trim(),
      curRun.style.sound
    );

    if (parsed.error || !parsed.treatment) {
      return { ok: false, message: parsed.error || 'Could not parse the treatment text.' };
    }
    for (const note of parsed.notes ?? []) appendLog('info', note);

    const treatmentWithDirection = {
      ...parsed.treatment,
      direction: resolveCreativeDirection(curRun.treatment?.direction ?? curRun.style),
    };

    const recut = maybeRecutForTreatment(
      curRun,
      activeClipsRef.current,
      treatmentWithDirection,
      appendLog
    );

    const updatedRun: RunRecord = {
      ...withoutCheckpoint(curRun),
      treatment: treatmentWithDirection,
      cutSummary: recut.cutSummary,
    };

    void persistRunState(updatedRun, recut.clips);
    return {
      ok: true,
      message: recut.recutHappened
        ? `Treatment saved (${treatmentWithDirection.scenes.length} scenes) and cut updated to match scene starts.`
        : `Treatment saved (${treatmentWithDirection.scenes.length} scenes, ${treatmentWithDirection.characters.length} characters, ${Object.keys(treatmentWithDirection.images).length} line images).`,
    };
  };

  /** Gives the treatment's story places without one a layout and camera views, keeping everything else. */
  const handleLayOutPlaces = async () => {
    const curRun = activeRunRef.current;
    if (!curRun?.treatment) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunningLabel('Laying out the story places…');
    try {
      const storyCues = getStoryCues(curRun.cues, curRun.brandingApplied, curRun.introCueEnd, curRun.outroCueStart);
      const locations = curRun.treatment.locations.map((l) => ({ ...l }));
      await withPlaceLayouts({
        locations,
        characters: curRun.treatment.characters,
        numberedNarration: storyCues.map((c) => `[${c.number}] ${c.text}`).join('\n'),
        askJson: makeAskJson(),
        onLog: appendLog,
        signal: controller.signal,
      });
      const latest = activeRunRef.current || curRun;
      if (latest.treatment) {
        await persistRunState({ ...latest, treatment: { ...latest.treatment, locations } }, activeClipsRef.current);
      }
    } catch (err: unknown) {
      if (isAbortError(err)) appendLog('warn', 'Laying out the story places stopped.');
      else appendLog('error', err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setIsRunning(false);
      setRunningLabel('');
    }
  };

  const handleClearTreatment = () => {
    const curRun = activeRunRef.current;
    if (!curRun) return;
    const updatedRun: RunRecord = { ...withoutCheckpoint(curRun), treatment: null };
    void persistRunState(updatedRun, activeClipsRef.current);
    appendLog('info', curRun.treatmentCheckpoint ? 'Treatment and its saved progress cleared.' : 'Treatment cleared.');
  };

  const handleSaveClipEdit = (clipIndex: number, newPrompt: string, newFrame?: string, newView?: string) => {
    const curRun = activeRunRef.current;
    if (!curRun) return;
    const trimmed = newPrompt.replace(/\s+/g, ' ').trim();

    const before = activeClipsRef.current;
    let nextClips = before.map((c) =>
      c.index === clipIndex
        ? {
            ...c,
            prompt: trimmed,
            ...(newFrame !== undefined ? { framePrompt: newFrame.replace(/\s+/g, ' ').trim() } : {}),
            ...(newView !== undefined ? { view: newView || undefined } : {}),
            source: 'manual' as const,
            status: trimmed ? ('ready' as const) : ('pending' as const),
            error: undefined,
          }
        : c
    );

    // Re-check scene rules and run-wide visual variety immediately
    nextClips = recheckAllClips(recordChanges(before, nextClips, 'edit'), treatmentForChecks(curRun));

    void persistRunState(curRun, nextClips);
  };

  /** Puts an earlier version of a clip back; what it showed becomes a version in its turn. No call is made. */
  const handleRestoreVersion = (clipIndex: number, historyIndex: number) => {
    const curRun = activeRunRef.current;
    if (!curRun) return;
    const restored = activeClipsRef.current.map((c) => (c.index === clipIndex ? restoreVersion(c, historyIndex) : c));
    void persistRunState(curRun, recheckAllClips(restored, treatmentForChecks(curRun)));
    appendLog('info', `Clip ${clipIndex}: restored an earlier version.`);
  };

  /** Undoes the last batch on every clip it changed that nothing has changed since. */
  const handleUndoBatch = () => {
    const curRun = activeRunRef.current;
    const batch = curRun?.lastBatch;
    if (!curRun || !batch) return;
    const { clips, restored } = undoBatch(activeClipsRef.current, batch.id);
    const { lastBatch: _undone, ...rest } = curRun;
    void persistRunState(rest, recheckAllClips(clips, treatmentForChecks(curRun)));
    appendLog('info', `Undid ${batch.label}: ${restored} clip${restored === 1 ? '' : 's'} back as they were.`);
  };

  const handleRegenerateClip = async (clipIndex: number, options: { note?: string; keepFrame?: boolean } = {}) => {
    const curRun = activeRunRef.current;
    if (!curRun || !curRun.treatment) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRegeneratingClipIndex(clipIndex);
    setRunningLabel(`Regenerating clip #${clipIndex}…`);

    try {
      const before = activeClipsRef.current;
      const updatedClips = await runRegenerateSingleClip({
        appearanceFromReferences: resolveStoryboardSettings(curRun.exportSettings ?? settings.export).writeForReferences,
        firstFrames: writesFirstFrames(curRun, settings.export),
        allClips: activeClipsRef.current,
        targetClipIndex: clipIndex,
        treatment: curRun.treatment,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        signal: controller.signal,
        note: options.note,
        keepFrame: options.keepFrame,
      });
      await persistRunState(activeRunRef.current || curRun, recordChanges(before, updatedClips, 'regenerate'));
    } catch (err: unknown) {
      if (!isAbortError(err)) {
        appendLog(
          'error',
          err instanceof Error ? err.message : `Could not regenerate clip #${clipIndex}.`
        );
      }
    } finally {
      abortRef.current = null;
      setIsRunning(false);
      setRegeneratingClipIndex(null);
      setRunningLabel('');
    }
  };

  /** The run and its clips as stored, or as open when it is the open run (the freshest copy). */
  const loadRunAndClips = async (runId: string): Promise<{ run: RunRecord; clips: ClipRecord[] } | null> => {
    if (activeRunRef.current?.id === runId) {
      return { run: activeRunRef.current, clips: activeClipsRef.current };
    }
    const [run, clips] = await Promise.all([getRun(runId), getClips(runId)]);
    return run ? { run, clips } : null;
  };

  const handleBackupRun = async (runId: string) => {
    const loaded = await loadRunAndClips(runId);
    if (!loaded) return;
    const backup = buildRunBackup(loaded.run, loaded.clips);
    downloadText(backupFileName(loaded.run), JSON.stringify(backup, null, 2), 'application/json');
  };

  const handleImportBackup = async (text: string): Promise<{ ok: boolean; message: string }> => {
    const parsed = parseRunBackup(text);
    if (!parsed.ok) return { ok: false, message: parsed.error };
    const existing = new Set((await listRuns()).map((r) => r.id));
    const prepared = prepareImport(parsed.backup, existing);
    const counts = summarizeClipCounts(prepared.clips);
    await saveRunAndClips({ ...prepared.run, ...counts }, prepared.clips);
    await refreshRunsList();
    return {
      ok: true,
      message: `Imported "${prepared.run.name}" (${prepared.clips.length} clips${prepared.run.treatment ? ', with its treatment' : ''})${prepared.renamed ? ': a run with the same id is already here, so it was added as a copy' : ''}.`,
    };
  };

  const handleDuplicateRun = async (runId: string, mode: CloneMode) => {
    const loaded = await loadRunAndClips(runId);
    if (!loaded) return;
    const copy = cloneRun(loaded.run, loaded.clips, mode, { timeLabel: nowTimeLabel() });
    const counts = summarizeClipCounts(copy.clips);
    await saveRunAndClips({ ...copy.run, ...counts }, copy.clips);
    await refreshRunsList();
  };

  const checkpointStale = useMemo(() => {
    if (!activeRun?.treatmentCheckpoint) return false;
    return activeRun.treatmentCheckpoint.fingerprint !== treatmentFingerprintFor(activeRun, activeClips);
    // Only what the fingerprint reads: logs and usage change on every call.
  }, [activeRun?.treatmentCheckpoint, activeRun?.cues, activeRun?.style, activeRun?.cutSettings, activeRun?.branding, activeClips]);

  /** Switches first frames or cast references from the Write tab: the same settings as the Export tab's storyboard. */
  const handleSetPromptMode = (patch: Partial<{ firstFrames: boolean; writeForReferences: boolean }>) => {
    const current = activeRunRef.current?.exportSettings ?? settings.export;
    handleUpdateExportSettings({
      ...current,
      storyboard: { ...resolveStoryboardSettings(current), ...patch },
    });
  };

  const handleJumpToClip = (clipIndex: number) => {
    setFocusClipIndex(clipIndex);
    setActiveTab('clips');
  };

  const handleUpdateExportSettings = (nextExport: ExportSettings) => {
    const nextSettings = { ...settings, export: nextExport };
    setSettings(nextSettings);
    void saveSettings(nextSettings);
    if (activeRunRef.current) {
      const updatedRun: RunRecord = {
        ...activeRunRef.current,
        exportSettings: nextExport,
      };
      setActiveRun(updatedRun);
      activeRunRef.current = updatedRun;
      void saveRun(updatedRun);
      void saveClips(updatedRun.id, activeClipsRef.current);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F4EF] text-[#1C1917] dark:bg-[#111013] dark:text-[#E8E4DC] transition-colors">
      {/* Sticky Top Navigation Bar (3-zone contract) */}
      <header className="sticky top-0 z-40 border-b border-[#DDD7CB] dark:border-[#26232C] bg-[#F6F4EF]/95 dark:bg-[#111013]/95 backdrop-blur-sm">
        <div className="max-w-5xl mx-auto px-3 sm:px-6 flex items-center justify-between gap-3 sm:gap-8 h-14 sm:h-16">
          {/* Zone 1: Single-line Brand wordmark */}
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-[#1C1917] dark:text-[#F2EDE4] whitespace-nowrap shrink-0">
            SRT2VID Prompt Queue
          </h1>

          {/* Zone 2: 5 single-line sticky tabs */}
          <nav
            role="tablist"
            aria-label="Workflow steps"
            className="flex items-center gap-1 sm:gap-2 overflow-x-auto no-scrollbar"
          >
            {TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative inline-flex min-h-[44px] items-center px-2.5 sm:px-3.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C5A059] ${
                    selected
                      ? 'text-[#8C6720] dark:text-[#DFC180]'
                      : 'text-[#6B655E] hover:text-[#1C1917] dark:text-[#A69F93] dark:hover:text-[#F2EDE4]'
                  }`}
                >
                  {tab.label}
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute left-2 right-2 bottom-0 h-0.5 rounded-full bg-[#9A742B] dark:bg-[#C5A059]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single primary utility action (Theme toggle) */}
          <button
            type="button"
            onClick={handleToggleTheme}
            aria-label={settings.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#2E2A36] hover:bg-[#EAE5DA] dark:hover:bg-[#1E1B24] px-2.5 sm:px-3 text-xs font-medium text-[#3F3A35] dark:text-[#D9D3C7] transition-colors whitespace-nowrap shrink-0"
          >
            {settings.theme === 'dark' ? (
              <>
                <Sun className="h-4 w-4 text-[#DFC180]" aria-hidden="true" />
                <span className="hidden sm:inline">Light</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-[#7A5B1F]" aria-hidden="true" />
                <span className="hidden sm:inline">Dark</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Content Column */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 pb-16">
        {!hydrated ? (
          <div className="py-12 text-center text-sm text-[#78716C] dark:text-[#A69F93]">
            Opening local archive…
          </div>
        ) : (
          <>
            {activeTab === 'setup' && (
              <SetupTab
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                runs={runs}
                activeRunId={activeRun?.id ?? null}
                onStartNewRun={handleStartNewRun}
                onOpenRun={handleOpenRun}
                onDeleteRun={handleDeleteRun}
                onBackupRun={(id) => {
                  void handleBackupRun(id);
                }}
                onDuplicateRun={(id, mode) => {
                  void handleDuplicateRun(id, mode);
                }}
                onImportBackup={handleImportBackup}
              />
            )}

            {activeTab === 'cut' && (
              <CutTab
                run={activeRun}
                clips={activeClips}
                onGoToSetup={() => setActiveTab('setup')}
                onGoToWrite={() => setActiveTab('write')}
              />
            )}

            {activeTab === 'write' && (
              <WriteTab
                run={activeRun}
                clips={activeClips}
                isRunning={isRunning}
                runningLabel={runningLabel}
                onGoToSetup={() => setActiveTab('setup')}
                onWriteTreatment={() => {
                  void executeWriteTreatment();
                }}
                onStartTreatmentOver={() => {
                  void executeWriteTreatment({ startOver: true });
                }}
                checkpointStale={checkpointStale}
                onWritePrompts={() => {
                  void handleWritePrompts();
                }}
                onStop={handleStop}
                onResetUnedited={() => {
                  void handleResetUnedited();
                }}
                onRecheckAll={() => {
                  void handleRecheckAll();
                }}
                onSaveTreatmentText={handleSaveTreatmentText}
                onClearTreatment={handleClearTreatment}
                onLayOutPlaces={() => {
                  void handleLayOutPlaces();
                }}
                promptMode={activeRun ? promptModeFor(activeRun) : { firstFrames: false, references: false }}
                storyboardFirstFrames={resolveStoryboardSettings(activeRun?.exportSettings ?? settings.export).firstFrames}
                gridId={activeRun?.cutSettings.frameGrid ?? settings.cut.frameGrid}
                onSetPromptMode={handleSetPromptMode}
                onUndoBatch={handleUndoBatch}
                onRepair={(kind, options) => {
                  void handleRepair(kind, options);
                }}
              />
            )}

            {activeTab === 'clips' && (
              <ClipsTab
                run={activeRun}
                clips={activeClips}
                regeneratingClipIndex={regeneratingClipIndex}
                isBusy={isRunning}
                onGoToSetup={() => setActiveTab('setup')}
                onSaveClipEdit={handleSaveClipEdit}
                onRegenerateClip={(idx, options) => {
                  void handleRegenerateClip(idx, options);
                }}
                onRepair={(kind, options) => {
                  void handleRepair(kind, options);
                }}
                onRestoreVersion={handleRestoreVersion}
                firstFrames={activeRun ? promptModeFor(activeRun).firstFrames : false}
                focusClipIndex={focusClipIndex}
                onFocusHandled={() => setFocusClipIndex(null)}
              />
            )}

            {activeTab === 'export' && (
              <ExportTab
                run={activeRun}
                clips={activeClips}
                exportSettings={activeRun?.exportSettings ?? settings.export}
                styleSettings={activeRun?.style ?? settings.style}
                onUpdateExportSettings={handleUpdateExportSettings}
                onGoToSetup={() => setActiveTab('setup')}
                onJumpToClip={handleJumpToClip}
                isBusy={isRunning}
                onFixBindings={(problems) => {
                  void handleRepair('binding', { problems });
                }}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
