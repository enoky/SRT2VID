import { newRunSettings } from './utils/narrativeCut';
import { alternateConcept } from './services/narrative';
import type { ShotPlan, WordTime } from './types';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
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
  runRepairFlagged,
  runWritePrompts,
  runWriteTreatment,
  withPlaceLayouts,
} from './services/pipeline';
import { buildClipRecordsFromCut, planCut, syncBrandingOnExistingClips } from './utils/cut';
import { resolveStoryboardSettings, writesFirstFrames } from './utils/storyboard';
import { getStoryCues, parseTreatmentText, resolveCreativeDirection } from './utils/treatment';
import { SetupTab } from './components/SetupTab';
import { CutTab } from './components/CutTab';
import { WriteTab } from './components/WriteTab';
import { ClipsTab } from './components/ClipsTab';
const ExportTab = lazy(() => import('./components/ExportTab').then(m => ({ default: m.ExportTab })));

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

  const appendLog = useCallback((level: LogEntry['level'], message: string) => {
    const entry: LogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      time: nowTimeLabel(),
      level,
      message,
    };
    const prev = activeRunRef.current;
    if (!prev) return;
    const next: RunRecord = {
      ...prev,
      logs: [...prev.logs.slice(-300), entry],
      updatedAt: new Date().toISOString(),
    };
    activeRunRef.current = next;
    void saveRun(next);
    setActiveRun(next);
  }, []);

  const handleUpdateSettings = useCallback(
    (next: AppSettings) => {
      setSettings(next);
      void saveSettings(next);

      // Sync style/branding/export changes to active run if open
      const curRun = activeRunRef.current;
      if (curRun) {
        const appliedBranding = { ...next.branding, enabled: curRun.branding.enabled };
        const syncedClips = syncBrandingOnExistingClips(
          activeClipsRef.current,
          appliedBranding,
          curRun.brandingApplied
        );
        const updatedRun: RunRecord = {
          ...curRun,
          style: next.style,
          branding: appliedBranding,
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
    wordTimes?: WordTime[];
  }) => {
    const id = `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const { cut, branding } = newRunSettings(settings);
    const cutPlan = planCut(args.parsed.cues, cut, branding);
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
      cutSettings: structuredClone(cut),
      wordTimes: args.wordTimes,
      cutSummary: cutPlan.summary,
      brandingApplied: cutPlan.brandingApplied,
      introCueEnd: cutPlan.introCueEnd,
      outroCueStart: cutPlan.outroCueStart,
      style: structuredClone(settings.style),
      branding: structuredClone(branding),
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
        const prev = activeRunRef.current;
        if (!prev) return;
        const next: RunRecord = {
          ...prev,
          usage: {
            promptTokens: prev.usage.promptTokens + delta.promptTokens,
            outputTokens: prev.usage.outputTokens + delta.outputTokens,
            thinkingTokens: prev.usage.thinkingTokens + delta.thinkingTokens,
            estimatedCostUsd: prev.usage.estimatedCostUsd + delta.costUsd,
            calls: prev.usage.calls + 1,
          },
        };
        activeRunRef.current = next;
        void saveRun(next);
        setActiveRun(next);
      },
      onLog: appendLog,
    });
  }, [settings.model.model, settings.model.spendingCapUsd, settings.model.rpmLimit, appendLog]);

  const handleStop = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      appendLog('warn', 'Stop requested — cancelling pending Gemini calls and keeping finished work.');
    }
  };

  const executeWriteTreatment = async (): Promise<{
    run: RunRecord;
    clips: ClipRecord[];
  } | null> => {
    const curRun = activeRunRef.current;
    const curClips = activeClipsRef.current;
    if (!curRun) return null;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunningLabel('Writing treatment…');
    appendLog('info', `Starting treatment with ${settings.model.model}…`);

    try {
      const result = await runWriteTreatment({
        run: curRun,
        clips: curClips,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        onProgress: setRunningLabel,
        onCheckpoint: async planning => {
          await persistRunState({ ...(activeRunRef.current || curRun), planning });
        },
        signal: controller.signal,
      });

      const latestRun = activeRunRef.current || curRun;
      const updatedRun: RunRecord = {
        ...latestRun,
        treatment: result.treatment,
        planning: undefined,
        cutSummary: result.cutSummary,
      };
      await persistRunState(updatedRun, result.clips);
      appendLog(
        'info',
        result.treatment.narrative
            ? `Planned ${result.treatment.narrative.beats.length} cues in ${result.clips.length} clips with ${result.treatment.narrative.assets.length} reusable references.`
            : `Treatment complete: ${result.treatment.characters.length} characters, ${result.treatment.locations.length} locations, ${result.treatment.scenes.length} scenes.`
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
      return null;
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
        cameraViews: resolveStoryboardSettings(curRun.exportSettings ?? settings.export).cameraViews,
        frameGrid: curRun.cutSettings.frameGrid,
        clips: curClips,
        treatment: curRun.treatment,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        onSceneComplete: (updatedSceneClips, scenesDone, scenesTotal) => {
          setRunningLabel(`Scenes done: ${scenesDone} of ${scenesTotal}`);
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

  /** Writes every AI-written clip a rule still blocks again, keeping the better version; hand edits are untouched. */
  const handleRepairFlagged = async () => {
    const curRun = activeRunRef.current;
    if (!curRun?.treatment) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunningLabel('Repairing flagged clips…');
    appendLog('info', `Repairing flagged clips with ${settings.model.model}…`);

    try {
      const result = await runRepairFlagged({
        appearanceFromReferences: resolveStoryboardSettings(curRun.exportSettings ?? settings.export).writeForReferences,
        firstFrames: writesFirstFrames(curRun, settings.export),
        cameraViews: resolveStoryboardSettings(curRun.exportSettings ?? settings.export).cameraViews,
        frameGrid: curRun.cutSettings.frameGrid,
        clips: activeClipsRef.current,
        treatment: curRun.treatment,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        onSceneComplete: (updatedSceneClips, scenesDone, scenesTotal) => {
          setRunningLabel(`Scenes repaired: ${scenesDone} of ${scenesTotal}`);
          const byIdx = new Map(updatedSceneClips.map((c) => [c.index, c]));
          const merged = activeClipsRef.current.map((c) => byIdx.get(c.index) ?? c);
          setActiveClips(merged);
          activeClipsRef.current = merged;
          if (activeRunRef.current) void saveRunAndClips(activeRunRef.current, merged);
        },
        signal: controller.signal,
      });
      await persistRunState(activeRunRef.current || curRun, result.clips);
      // Logged after the save, which would otherwise write the run back without it.
      const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
      appendLog(
        'info',
        result.asked === 0 && !result.aborted && !result.stoppedByCap
          ? 'No AI-written clip needs repair.'
          : `Repair: wrote ${plural(result.asked, 'flagged clip')} again in ${plural(result.scenes, 'scene')}; ${result.improved} improved${
              result.left > 0 ? `, ${result.left} still blocked (edit on the Clips tab)` : ', none left blocked'
            }.`
      );
      if (result.aborted) appendLog('warn', 'Repair stopped. Finished scenes were kept.');
      else if (result.stoppedByCap) appendLog('warn', 'Repair stopped because the spending cap was reached.');
    } catch (err: unknown) {
      if (isAbortError(err)) appendLog('warn', 'Repair stopped.');
      else if (err instanceof SpendingCapError) appendLog('warn', err.message);
      else appendLog('error', err instanceof Error ? err.message : 'Repair failed unexpectedly.');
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
        secondPrompt: undefined, ambience: undefined, review: undefined, repairAttempts: undefined,
        writtenForFirstFrame: undefined,
        view: undefined,
      };
    });
    await persistRunState(curRun, nextClips);
    appendLog('info', 'Cleared AI-written prompts (kept branded and hand-edited clips).');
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
      ...curRun,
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

  /** Gives the treatment's story and symbolic places without one a layout (story places camera views too), keeping everything else. */
  const handleLayOutPlaces = async () => {
    const curRun = activeRunRef.current;
    if (!curRun?.treatment) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunningLabel('Laying out the places…');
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
      if (isAbortError(err)) appendLog('warn', 'Laying out the places stopped.');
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
    const updatedRun: RunRecord = { ...curRun, treatment: null, planning: undefined };
    void persistRunState(updatedRun, activeClipsRef.current);
    appendLog('info', 'Treatment cleared.');
  };

  const handleShot = async (index: number, update: ShotPlan | string) => {
    const run = activeRunRef.current;
    const clip = activeClipsRef.current[index - 1];
    if (!run?.treatment?.narrative || !clip?.shot || clip.source === 'manual' || isRunning) return;
    const controller = new AbortController();
    try {
      if (typeof update === 'string') {
        abortRef.current = controller;
        setRunningLabel(`Rethinking clip ${index}…`);
        setIsRunning(true);
      }
      const shot = typeof update === 'string'
        ? await alternateConcept(clip, run.treatment, update, makeAskJson(), controller.signal) : update;
      const old = clip.shot;
      const changed = old.concept !== shot.concept || old.purpose !== shot.purpose ||
        JSON.stringify(old.references) !== JSON.stringify(shot.references) ||
        old.continuity !== shot.continuity || old.cut?.seconds !== shot.cut?.seconds;
      if (changed && old.locked) return;
      const conceptChanged = old.concept !== shot.concept || old.purpose !== shot.purpose;
      const editedShot = {
        ...shot, edited: true,
        findings: conceptChanged ? [] : shot.findings?.filter(f => {
          if (f.category === 'timing') return old.cut?.seconds === shot.cut?.seconds;
          if (f.category === 'continuity') return old.continuity === shot.continuity;
          if (f.category === 'identity' || f.category === 'location') return JSON.stringify(old.references) === JSON.stringify(shot.references);
          return true;
        }),
        evidence: conceptChanged ? [] : shot.evidence,
        secondOnly: conceptChanged || !shot.cut ? [] : shot.secondOnly?.filter(id => shot.references.some(a => a.id === id)),
      };
      const next = activeClipsRef.current.map(c => c.index !== index ? c : changed ? {
        ...c, shot: editedShot, states: undefined, prompt: '', framePrompt: undefined, secondPrompt: undefined, ambience: undefined,
        status: 'pending' as const, source: 'pending' as const, issues: [], review: undefined,
        repairAttempts: undefined, rewritten: false, error: undefined,
      } : { ...c, shot });
      await persistRunState(activeRunRef.current ?? run, next);
    } catch (err) {
      if (!isAbortError(err)) appendLog('error', err instanceof Error ? err.message : 'Could not change shot.');
    } finally {
      if (typeof update === 'string') {
        abortRef.current = null;
        setRunningLabel('');
        setIsRunning(false);
      }
    }
  };

  const handleSaveClipEdit = (clipIndex: number, newPrompt: string, newFrame?: string, newView?: string, second?: string) => {
    const curRun = activeRunRef.current;
    if (!curRun) return;
    const trimmed = newPrompt.replace(/\s+/g, ' ').trim();

    let nextClips = activeClipsRef.current.map((c) =>
      c.index === clipIndex
        ? {
            ...c,
            prompt: trimmed, states: undefined,
            review: undefined,
            ...(second !== undefined ? { secondPrompt: second.trim() || undefined } : {}),
            ...(newFrame !== undefined ? { framePrompt: newFrame.replace(/\s+/g, ' ').trim() } : {}),
            ...(newView !== undefined ? { view: newView || undefined } : {}),
            source: 'manual' as const,
            status: trimmed ? ('ready' as const) : ('pending' as const),
            error: undefined,
          }
        : c
    );

    // Re-check scene rules and run-wide visual variety immediately
    const treatmentForCheck = curRun.treatment ?? {
      title: curRun.name,
      look: { style: curRun.style.look.trim(), palette: '', camera: '', light: '', texture: '' },
      characters: [],
      locations: [],
      scenes: [],
      images: {},
      styleFixed: curRun.style.look.trim(),
      sound: curRun.style.sound,
    };
    nextClips = recheckAllClips(nextClips, treatmentForCheck);

    void persistRunState(curRun, nextClips);
  };

  const handleRegenerateClip = async (clipIndex: number) => {
    const curRun = activeRunRef.current;
    if (!curRun || !curRun.treatment) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRegeneratingClipIndex(clipIndex);
    setRunningLabel(`Regenerating clip #${clipIndex}…`);

    try {
      const updatedClips = await runRegenerateSingleClip({
        appearanceFromReferences: resolveStoryboardSettings(curRun.exportSettings ?? settings.export).writeForReferences,
        firstFrames: writesFirstFrames(curRun, settings.export),
        cameraViews: resolveStoryboardSettings(curRun.exportSettings ?? settings.export).cameraViews,
        frameGrid: curRun.cutSettings.frameGrid,
        allClips: activeClipsRef.current,
        targetClipIndex: clipIndex,
        treatment: curRun.treatment,
        modelSettings: settings.model,
        askJson: makeAskJson(),
        onLog: appendLog,
        signal: controller.signal,
      });
      await persistRunState(activeRunRef.current || curRun, updatedClips);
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
            SRT2VID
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
                  disabled={isRunning && tab.id === 'setup'}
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
                onShot={handleShot}
                onWriteTreatment={() => {
                  void executeWriteTreatment();
                }}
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
                onRepairFlagged={() => {
                  void handleRepairFlagged();
                }}
                onSaveTreatmentText={handleSaveTreatmentText}
                onClearTreatment={handleClearTreatment}
                onLayOutPlaces={() => {
                  void handleLayOutPlaces();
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
                onRegenerateClip={(idx) => {
                  void handleRegenerateClip(idx);
                }}
              />
            )}

            {activeTab === 'export' && (
              <Suspense fallback={<p>Loading export tools…</p>}>
                <ExportTab
                  run={activeRun}
                  clips={activeClips}
                  exportSettings={activeRun?.exportSettings ?? settings.export}
                  styleSettings={activeRun?.style ?? settings.style}
                  onUpdateExportSettings={handleUpdateExportSettings}
                  onGoToSetup={() => setActiveTab('setup')}
                  makeAskJson={makeAskJson}
                  onLog={appendLog}
                />
              </Suspense>
            )}
          </>
        )}
      </main>
    </div>
  );
}
