import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  History,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Undo2,
  Wrench,
} from 'lucide-react';
import { CHANGE_REASON_LABELS } from '../utils/history';
import { failedClips, flaggedClips, isProtectedClip, sceneNumberOf } from '../utils/repair';
import type { ClipRecord, RunRecord } from '../types';
import { analyzeVisualVariety, countWords, targetWords } from '../utils/checker';
import { HelpPopover } from './HelpPopover';
import { FRAME_WORDS, clipSettingViews } from '../utils/treatment';

type ClipFilter = 'all' | 'errors' | 'flagged' | 'unwritten' | 'failed' | 'manual';

const PAGE_SIZE = 50;

interface ClipsTabProps {
  run: RunRecord | null;
  clips: ClipRecord[];
  regeneratingClipIndex: number | null;
  isBusy: boolean;
  onGoToSetup: () => void;
  /**
   * newFrame is the first frame's still description and newView the key of the view it is seen from ('' for
   * none), given only for a clip written with a frame.
   */
  onSaveClipEdit: (clipIndex: number, newPrompt: string, newFrame?: string, newView?: string) => void;
  /** note: the director's note on what to change; keepFrame: keep the first frame and rewrite only the motion. */
  onRegenerateClip: (clipIndex: number, options?: { note?: string; keepFrame?: boolean }) => void;
  /** Rewrites failed clips, flagged clips, or one scene's clips; never hand-edited or branded ones. */
  onRepair: (kind: 'failed' | 'flagged' | 'scene', options?: { sceneNumber?: number }) => void;
  /** Puts back an earlier version of a clip (an index into its history), without another call. */
  onRestoreVersion: (clipIndex: number, historyIndex: number) => void;
  /** Prompts are written as a first frame and a motion now, so a clip's frame can be kept while its motion is redone. */
  firstFrames: boolean;
  /** A clip to show: the filter and search are cleared and the list scrolls to it. */
  focusClipIndex: number | null;
  onFocusHandled: () => void;
}

export function ClipsTab({
  run,
  clips,
  regeneratingClipIndex,
  isBusy,
  onGoToSetup,
  onSaveClipEdit,
  onRegenerateClip,
  onRepair,
  onRestoreVersion,
  firstFrames,
  focusClipIndex,
  onFocusHandled,
}: ClipsTabProps) {
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [historyOpen, setHistoryOpen] = useState<Record<number, boolean>>({});
  const [noteOpen, setNoteOpen] = useState<Record<number, boolean>>({});
  const [motionOnly, setMotionOnly] = useState<Record<number, boolean>>({});
  const [sceneChoice, setSceneChoice] = useState<number | ''>('');
  const [highlightIndex, setHighlightIndex] = useState<number | null>(null);
  const [pendingScroll, setPendingScroll] = useState<number | null>(null);
  /** Set when a jump clears the filter or search itself, so their page reset does not undo the jump's page. */
  const skipPageResetRef = useRef(false);
  const [filter, setFilter] = useState<ClipFilter>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [frameDrafts, setFrameDrafts] = useState<Record<number, string>>({});
  const [viewDrafts, setViewDrafts] = useState<Record<number, string>>({});
  const [savedClipId, setSavedClipId] = useState<number | null>(null);

  // Reset drafts when run changes
  useEffect(() => {
    setDrafts({});
    setFrameDrafts({});
    setViewDrafts({});
    setPage(1);
  }, [run?.id]);

  // Reset page when filter or search changes
  useEffect(() => {
    if (skipPageResetRef.current) {
      skipPageResetRef.current = false;
      return;
    }
    setPage(1);
  }, [filter, search]);

  // A jump to a clip from elsewhere: show every clip, turn to its page, then scroll to it.
  useEffect(() => {
    if (focusClipIndex === null) return;
    const position = clips.findIndex((c) => c.index === focusClipIndex);
    if (position < 0) {
      onFocusHandled();
      return;
    }
    if (filter !== 'all' || search !== '') skipPageResetRef.current = true;
    setFilter('all');
    setSearch('');
    setPage(Math.floor(position / PAGE_SIZE) + 1);
    setPendingScroll(focusClipIndex);
    onFocusHandled();
  }, [focusClipIndex, clips, filter, search, onFocusHandled]);

  useEffect(() => {
    if (pendingScroll === null) return;
    const card = document.querySelector(`[data-testid="clip-card-${pendingScroll}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setHighlightIndex(pendingScroll);
    setPendingScroll(null);
    const timer = setTimeout(() => setHighlightIndex(null), 2500);
    return () => clearTimeout(timer);
  }, [pendingScroll, page, filter, search]);

  const counts = useMemo(() => {
    let errors = 0;
    let flagged = 0;
    let unwritten = 0;
    let failed = 0;
    let manual = 0;
    for (const c of clips) {
      const hasErr = c.issues.some((i) => i.severity === 'error');
      const hasAny = c.issues.length > 0;
      if (hasErr) errors++;
      if (hasAny) flagged++;
      if (!c.prompt.trim()) unwritten++;
      if (c.status === 'failed') failed++;
      if (c.source === 'manual') manual++;
    }
    return { all: clips.length, errors, flagged, unwritten, failed, manual };
  }, [clips]);

  const failedCount = useMemo(() => failedClips(clips).length, [clips]);
  const flaggedCount = useMemo(() => flaggedClips(clips).length, [clips]);
  /** Each scene with the number of its clips a scene rewrite would touch (not hand-edited or branded ones). */
  const sceneOptions = useMemo(() => {
    const treatment = run?.treatment;
    if (!treatment) return [];
    const counts = new Map<number, number>();
    for (const c of clips) {
      if (isProtectedClip(c)) continue;
      const n = sceneNumberOf(c, treatment);
      if (n !== undefined) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    return treatment.scenes.map((sc) => ({ number: sc.number, idea: sc.idea, count: counts.get(sc.number) ?? 0 }));
  }, [clips, run?.treatment]);
  const chosenScene = sceneOptions.find((o) => o.number === sceneChoice);

  const varietyStats = useMemo(() => analyzeVisualVariety(clips), [clips]);
  const repeatedMotifs = useMemo(
    () => varietyStats.filter((m) => m.saturated || m.count >= 3).slice(0, 5),
    [varietyStats]
  );

  const filteredClips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clips.filter((c) => {
      if (filter === 'errors' && !c.issues.some((i) => i.severity === 'error')) return false;
      if (filter === 'flagged' && c.issues.length === 0) return false;
      if (filter === 'unwritten' && c.prompt.trim().length > 0) return false;
      if (filter === 'failed' && c.status !== 'failed') return false;
      if (filter === 'manual' && c.source !== 'manual') return false;
      if (q) {
        const hay = `${c.prompt} ${c.narration} clip ${c.index}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [clips, filter, search]);

  if (!run) {
    return (
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-8 text-center space-y-4">
        <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
          No active run yet
        </h2>
        <p className="text-sm text-[#6B655E] dark:text-[#A69F93] max-w-md mx-auto">
          Start a run on the Setup tab to review, edit, and regenerate individual clip prompts.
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

  const totalPages = Math.max(1, Math.ceil(filteredClips.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pageClips = filteredClips.slice(startIdx, startIdx + PAGE_SIZE);

  const filterButtons: Array<{ id: ClipFilter; label: string; count: number }> = [
    { id: 'all', label: 'Every clip', count: counts.all },
    { id: 'errors', label: 'Rule violations only', count: counts.errors },
    { id: 'flagged', label: 'Anything flagged', count: counts.flagged },
    { id: 'unwritten', label: 'Not written yet', count: counts.unwritten },
    { id: 'failed', label: 'Failed', count: counts.failed },
    { id: 'manual', label: 'Edited by hand', count: counts.manual },
  ];

  const sourceLabel = (source: ClipRecord['source']) => {
    if (source === 'brand') return 'Brand';
    if (source === 'ai') return 'AI';
    if (source === 'manual') return 'Edited';
    return 'Pending';
  };

  return (
    <div className="space-y-6">
      {/* Filter & Search Card */}
      <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">
              Clips · {run.name}
            </h2>
            <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
              Edit any prompt by hand, check rule flags, or regenerate a single clip with its scene context.
            </p>
          </div>
          <HelpPopover
            title="Clips Editor"
            text="Saving an edit marks a clip as Edited by hand so bulk runs never overwrite it, and immediately re-checks its scene. Long runs are paginated 50 clips per page for smooth tablet scrolling."
          />
        </div>

        {/* Search input */}
        <div className="relative">
          <Search
            className="h-4 w-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#78716C] dark:text-[#A69F93]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search prompts and narration"
            placeholder="Search prompts or narration text…"
            className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] pl-10 pr-4 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]"
          />
        </div>

        {/* Interactive filter buttons */}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter clips">
          {filterButtons.map((btn) => {
            const active = filter === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => setFilter(btn.id)}
                aria-pressed={active}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#9A742B] text-white dark:bg-[#C5A059] dark:text-[#141216]'
                    : 'bg-[#F3EFE7] text-[#3F3A35] hover:bg-[#E7E1D5] dark:bg-[#232028] dark:text-[#CFC9BC] dark:hover:bg-[#2E2A35]'
                }`}
              >
                <span>{btn.label}</span>
                <span className="font-mono-tabular opacity-85">({btn.count})</span>
              </button>
            );
          })}
        </div>

        {/* Targeted repairs: never hand-edited or branded clips */}
        {run.treatment && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EAE5DA] dark:border-[#26232C] text-sm">
            {failedCount > 0 && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onRepair('failed')}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-500/40 hover:bg-red-500/10 disabled:opacity-50 px-3.5 py-1.5 font-medium text-red-700 dark:text-red-300 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Retry failed ({failedCount})
              </button>
            )}
            {flaggedCount > 0 && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onRepair('flagged')}
                title="Rewrites each clip with errors with the checker's findings, scene by scene"
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-3.5 py-1.5 font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
              >
                <Wrench className="h-4 w-4" aria-hidden="true" />
                Fix flagged clips ({flaggedCount})
              </button>
            )}
            <label className="sr-only" htmlFor="regen-scene">
              Scene to regenerate
            </label>
            <select
              id="regen-scene"
              value={sceneChoice}
              onChange={(e) => setSceneChoice(e.target.value ? Number(e.target.value) : '')}
              className="min-h-[40px] max-w-[16rem] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-2.5 py-1.5 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
            >
              <option value="">Choose a scene…</option>
              {sceneOptions.map((o) => (
                <option key={o.number} value={o.number}>
                  Scene {o.number} · {o.count} clip{o.count === 1 ? '' : 's'}
                  {o.idea ? ` · ${o.idea.slice(0, 40)}` : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={isBusy || !chosenScene || chosenScene.count === 0}
              onClick={() => chosenScene && onRepair('scene', { sceneNumber: chosenScene.number })}
              title="Writes a fresh take of every clip in the scene, keeping hand-edited and branded ones"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-3.5 py-1.5 font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {chosenScene ? `Regenerate scene ${chosenScene.number}` : 'Regenerate scene'}
            </button>
          </div>
        )}

        {/* Quiet inline Visual Variety summary (unboxed typographic row) */}
        {repeatedMotifs.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-2 border-t border-[#EAE5DA] dark:border-[#26232C] text-xs text-[#6B655E] dark:text-[#A69F93]">
            <span className="font-medium text-[#3F3A35] dark:text-[#D9D3C7]">
              Visual variety · Repeated motifs:
            </span>
            {repeatedMotifs.map((m, idx) => (
              <span key={m.id} className="inline-flex items-center gap-2">
                {idx > 0 && <span aria-hidden="true">·</span>}
                <button
                  type="button"
                  onClick={() => {
                    setFilter('all');
                    setSearch(m.searchTerm);
                  }}
                  className={`underline underline-offset-2 hover:opacity-80 font-mono-tabular ${
                    m.saturated
                      ? 'text-[#B45309] dark:text-[#FBBF24] font-medium'
                      : 'text-[#57534E] dark:text-[#B8B0A3]'
                  }`}
                >
                  {m.label} ({m.count})
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Pagination header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#EAE5DA] dark:border-[#26232C] text-xs sm:text-sm text-[#6B655E] dark:text-[#A69F93] font-mono-tabular">
          <span>
            Showing {filteredClips.length === 0 ? 0 : startIdx + 1}–
            {Math.min(startIdx + PAGE_SIZE, filteredClips.length)} of {filteredClips.length} clips
          </span>

          {totalPages > 1 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page of clips"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-[#D4CEC2] dark:border-[#34303B] disabled:opacity-40 hover:bg-[#F3EFE7] dark:hover:bg-[#232028]"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <span>
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page of clips"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-[#D4CEC2] dark:border-[#34303B] disabled:opacity-40 hover:bg-[#F3EFE7] dark:hover:bg-[#232028]"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Clip Cards */}
      {pageClips.length === 0 ? (
        <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-8 text-center text-sm text-[#78716C] dark:text-[#A69F93]">
          No clips match this filter or search query.
        </section>
      ) : (
        <div className="space-y-4">
          {pageClips.map((clip) => {
            const currentPrompt =
              drafts[clip.index] !== undefined ? drafts[clip.index] : clip.prompt;
            // A clip written as a first frame and a motion from it shows both, each editable.
            const hasFrame = Boolean(clip.writtenForFirstFrame);
            const currentFrame =
              frameDrafts[clip.index] !== undefined ? frameDrafts[clip.index] : clip.framePrompt || '';
            // The fixed views of the clip's story place the frame can be seen from.
            const views = hasFrame && run.treatment ? clipSettingViews(clip, run.treatment) : [];
            const currentView = viewDrafts[clip.index] !== undefined ? viewDrafts[clip.index] : clip.view || '';
            const isDirty =
              (drafts[clip.index] !== undefined && drafts[clip.index] !== clip.prompt) ||
              (frameDrafts[clip.index] !== undefined && frameDrafts[clip.index] !== (clip.framePrompt || '')) ||
              (viewDrafts[clip.index] !== undefined && viewDrafts[clip.index] !== (clip.view || ''));
            const words = countWords(currentPrompt);
            const target = targetWords(clip.actualSeconds);
            const isRegenerating = regeneratingClipIndex === clip.index;
            const note = notes[clip.index] ?? '';
            // The frame can be kept only on a clip already written as a frame and a motion, while frames are on.
            const canKeepFrame = firstFrames && hasFrame && Boolean((clip.framePrompt || '').trim());
            const keepFrame = canKeepFrame && Boolean(motionOnly[clip.index]);
            const history = clip.source === 'brand' ? [] : clip.history ?? [];
            /** Restoring a version drops the clip's unsaved drafts: the restored text replaces them. */
            const restore = (historyIndex: number) => {
              for (const setter of [setDrafts, setFrameDrafts, setViewDrafts]) {
                setter((prev) => {
                  const next = { ...prev };
                  delete next[clip.index];
                  return next;
                });
              }
              onRestoreVersion(clip.index, historyIndex);
            };

            return (
              <article
                key={clip.index}
                data-testid={`clip-card-${clip.index}`}
                className={`scroll-mt-24 rounded-xl border bg-white dark:bg-[#19171D] p-5 space-y-3.5 transition-shadow ${
                  highlightIndex === clip.index
                    ? 'border-[#9A742B] dark:border-[#C5A059] ring-2 ring-[#C5A059]/50'
                    : 'border-[#DDD7CB] dark:border-[#2A2730]'
                }`}
              >
                {/* Metadata row (unboxed typographic separators) */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                    <span className="font-semibold font-mono-tabular text-[#1C1917] dark:text-[#F2EDE4]">
                      Clip #{clip.index}
                    </span>
                    <span aria-hidden="true" className="text-[#A8A29E]">
                      ·
                    </span>
                    <span className="font-mono-tabular text-[#57534E] dark:text-[#B8B0A3]">
                      Cues {clip.firstCue === clip.lastCue ? clip.firstCue : `${clip.firstCue}–${clip.lastCue}`}
                    </span>
                    {clip.partTotal > 1 && (
                      <>
                        <span aria-hidden="true" className="text-[#A8A29E]">
                          ·
                        </span>
                        <span className="font-mono-tabular text-[#57534E] dark:text-[#B8B0A3]">
                          Part {clip.partIndex}/{clip.partTotal}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-[#A8A29E]">
                      ·
                    </span>
                    <span className="font-mono-tabular text-[#57534E] dark:text-[#B8B0A3]">
                      {clip.frames} frames ({clip.actualSeconds.toFixed(1)} s)
                    </span>
                    {clip.sceneNumber !== undefined && (
                      <>
                        <span aria-hidden="true" className="text-[#A8A29E]">
                          ·
                        </span>
                        <span className="font-mono-tabular text-[#57534E] dark:text-[#B8B0A3]">
                          Scene {clip.sceneNumber}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs font-medium">
                    <span
                      className={
                        clip.source === 'brand'
                          ? 'text-[#9A742B] dark:text-[#DFC180]'
                          : clip.source === 'manual'
                            ? 'text-sky-700 dark:text-sky-400'
                            : clip.source === 'ai'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-[#78716C] dark:text-[#A69F93]'
                      }
                    >
                      {sourceLabel(clip.source)}
                    </span>
                    <span aria-hidden="true" className="text-[#A8A29E]">
                      ·
                    </span>
                    <span
                      className={
                        clip.status === 'failed'
                          ? 'text-red-700 dark:text-red-400'
                          : clip.status === 'ready'
                            ? 'text-[#57534E] dark:text-[#B8B0A3]'
                            : 'text-[#78716C] dark:text-[#A69F93]'
                      }
                    >
                      {clip.status === 'failed'
                        ? 'Failed'
                        : clip.status === 'ready'
                          ? clip.rewritten
                            ? 'Ready (rewritten)'
                            : 'Ready'
                          : 'Pending'}
                    </span>
                  </div>
                </div>

                {/* Muted narration */}
                <p className="text-sm text-[#6B655E] dark:text-[#9E978B] leading-relaxed">
                  {clip.narration}
                </p>

                {/* Failed error banner */}
                {clip.status === 'failed' && clip.error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{clip.error}</span>
                  </div>
                )}

                {/* The first frame: the still the clip opens on */}
                {hasFrame && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#78716C] dark:text-[#A69F93]">
                      <label htmlFor={`clip-frame-${clip.index}`} className="font-medium">
                        First frame (still)
                      </label>
                      <span className="font-mono-tabular">
                        {countWords(currentFrame)} words / ~{FRAME_WORDS} target
                      </span>
                    </div>
                    <textarea
                      id={`clip-frame-${clip.index}`}
                      rows={3}
                      value={currentFrame}
                      onChange={(e) => setFrameDrafts((prev) => ({ ...prev, [clip.index]: e.target.value }))}
                      placeholder="The still picture this clip opens on: who and what is where, the camera angle and light, no motion…"
                      className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm leading-relaxed text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]"
                    />
                    {views.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C] dark:text-[#A69F93]">
                        <label htmlFor={`clip-view-${clip.index}`} className="font-medium">
                          Seen from
                        </label>
                        <select
                          id={`clip-view-${clip.index}`}
                          value={currentView}
                          onChange={(e) => setViewDrafts((prev) => ({ ...prev, [clip.index]: e.target.value }))}
                          className="min-h-[36px] rounded-md border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-2 py-1 text-xs text-[#1C1917] dark:text-[#EDE8DF]"
                        >
                          <option value="">matched from the frame's words</option>
                          {views.map((v) => (
                            <option key={v.key} value={v.key}>
                              {v.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}

                {/* Editable prompt textarea */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-[#78716C] dark:text-[#A69F93]">
                    <label htmlFor={`clip-prompt-${clip.index}`} className="font-medium">
                      {hasFrame ? 'Motion from the frame' : 'Video prompt'}
                    </label>
                    <span className="font-mono-tabular">
                      {words} words / ~{target} target
                    </span>
                  </div>
                  <textarea
                    id={`clip-prompt-${clip.index}`}
                    rows={4}
                    value={currentPrompt}
                    onChange={(e) =>
                      setDrafts((prev) => ({ ...prev, [clip.index]: e.target.value }))
                    }
                    placeholder="No prompt yet. Write prompts on the Write tab or type your own here…"
                    className="w-full rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2.5 text-sm leading-relaxed text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]"
                  />
                </div>

                {/* Red (error) and Amber (warning) flag chips */}
                {clip.issues.length > 0 && (
                  <div className="flex flex-wrap gap-2" aria-label={`Flags for clip ${clip.index}`}>
                    {clip.issues.map((issue, idx) => {
                      const isErr = issue.severity === 'error';
                      return (
                        <div
                          key={`${issue.rule}-${idx}`}
                          className={`inline-flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs leading-snug ${
                            isErr
                              ? 'border-red-500/35 bg-red-500/10 text-red-800 dark:text-red-300'
                              : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {isErr ? (
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                          ) : (
                            <AlertTriangle
                              className="h-3.5 w-3.5 shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            <strong className="font-semibold">{issue.rule}:</strong> {issue.message}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onSaveClipEdit(
                          clip.index,
                          currentPrompt,
                          hasFrame ? currentFrame : undefined,
                          hasFrame ? currentView : undefined
                        );
                        setDrafts((prev) => {
                          const next = { ...prev };
                          delete next[clip.index];
                          return next;
                        });
                        setFrameDrafts((prev) => {
                          const next = { ...prev };
                          delete next[clip.index];
                          return next;
                        });
                        setViewDrafts((prev) => {
                          const next = { ...prev };
                          delete next[clip.index];
                          return next;
                        });
                        setSavedClipId(clip.index);
                        setTimeout(() => {
                          setSavedClipId((id) => (id === clip.index ? null : id));
                        }, 2000);
                      }}
                      aria-label={`Save edit for clip ${clip.index}`}
                      className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                        isDirty
                          ? 'bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] text-white dark:text-[#141216] font-semibold'
                          : 'border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] text-[#1C1917] dark:text-[#EDE8DF]'
                      }`}
                    >
                      <Save className="h-4 w-4" aria-hidden="true" />
                      Save edit
                    </button>

                    {clip.source !== 'brand' && (
                      <button
                        type="button"
                        disabled={isBusy || !run.treatment}
                        onClick={() => onRegenerateClip(clip.index, { note: note.trim() || undefined, keepFrame })}
                        aria-label={`Regenerate clip ${clip.index}`}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-45 px-4 py-2 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
                      >
                        <RefreshCw
                          className={`h-4 w-4 ${isRegenerating ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        {isRegenerating
                          ? 'Regenerating…'
                          : keepFrame
                            ? 'Regenerate motion'
                            : note.trim()
                              ? 'Regenerate with note'
                              : 'Regenerate'}
                      </button>
                    )}

                    {history.length > 0 && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => restore(history.length - 1)}
                        aria-label={`Restore the previous version of clip ${clip.index}`}
                        title={`Puts back the version from before ${CHANGE_REASON_LABELS[history[history.length - 1].reason]}`}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-45 px-4 py-2 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
                      >
                        <Undo2 className="h-4 w-4" aria-hidden="true" />
                        Restore previous
                      </button>
                    )}

                    {history.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setHistoryOpen((prev) => ({ ...prev, [clip.index]: !prev[clip.index] }))}
                        aria-expanded={Boolean(historyOpen[clip.index])}
                        aria-controls={`clip-history-${clip.index}`}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm text-[#6B655E] dark:text-[#A69F93] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] whitespace-nowrap shrink-0"
                      >
                        <History className="h-4 w-4" aria-hidden="true" />
                        Versions ({history.length})
                      </button>
                    )}

                    {clip.source !== 'brand' && (
                      <button
                        type="button"
                        onClick={() => setNoteOpen((prev) => ({ ...prev, [clip.index]: !prev[clip.index] }))}
                        aria-expanded={Boolean(noteOpen[clip.index])}
                        aria-controls={`clip-note-${clip.index}`}
                        className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm whitespace-nowrap shrink-0 hover:bg-[#F3EFE7] dark:hover:bg-[#232028] ${
                          note.trim() || keepFrame ? 'text-[#8C6720] dark:text-[#DFC180] font-medium' : 'text-[#6B655E] dark:text-[#A69F93]'
                        }`}
                      >
                        <MessageSquare className="h-4 w-4" aria-hidden="true" />
                        Direction
                      </button>
                    )}
                  </div>

                  {history.length > 1 && historyOpen[clip.index] && (
                    <ol id={`clip-history-${clip.index}`} aria-label={`Earlier versions of clip ${clip.index}`} className="w-full divide-y divide-[#EAE5DA] dark:divide-[#26232C] border-y border-[#EAE5DA] dark:border-[#26232C]">
                      {history
                        .map((v, i) => ({ v, i }))
                        .reverse()
                        .map(({ v, i }) => {
                          const words = v.prompt.trim().split(/\s+/).filter(Boolean);
                          return (
                            <li key={`${v.savedAt}-${i}`} className="py-2 flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-sm">
                              <div className="min-w-0 space-y-0.5">
                                <p className="text-xs text-[#78716C] dark:text-[#A69F93] font-mono-tabular">
                                  {new Date(v.savedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                  {' · '}
                                  {v.source === 'manual' ? 'your edit' : v.source === 'ai' ? 'AI' : 'unwritten'}
                                  {' · replaced by '}
                                  {CHANGE_REASON_LABELS[v.reason]}
                                </p>
                                <p className="text-[#3F3A35] dark:text-[#D9D3C7] break-words">
                                  {words.length === 0 ? <em>no prompt</em> : `${words.slice(0, 28).join(' ')}${words.length > 28 ? '…' : ''}`}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => restore(i)}
                                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-45 px-3 py-1.5 text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
                              >
                                Restore
                              </button>
                            </li>
                          );
                        })}
                    </ol>
                  )}

                  {clip.source !== 'brand' && noteOpen[clip.index] && (
                    <div id={`clip-note-${clip.index}`} className="w-full space-y-2">
                      <label className="block text-xs font-medium text-[#57534E] dark:text-[#B8B0A3]" htmlFor={`clip-note-input-${clip.index}`}>
                        Direction note for the next Regenerate
                      </label>
                      <input
                        id={`clip-note-input-${clip.index}`}
                        type="text"
                        value={note}
                        onChange={(e) => setNotes((prev) => ({ ...prev, [clip.index]: e.target.value }))}
                        placeholder="e.g. pull back to a wide shot, drop the lantern, keep the dusk window light"
                        className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]"
                      />
                      {canKeepFrame && (
                        <label className="inline-flex min-h-[40px] items-center gap-2 text-sm text-[#3F3A35] dark:text-[#D9D3C7] cursor-pointer">
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[#9A742B]"
                            checked={Boolean(motionOnly[clip.index])}
                            onChange={(e) => setMotionOnly((prev) => ({ ...prev, [clip.index]: e.target.checked }))}
                          />
                          <span>Motion only: keep this first frame as it is</span>
                        </label>
                      )}
                    </div>
                  )}

                  {savedClipId === clip.index && (
                    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                      Saved as Edited &amp; scene re-checked.
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Bottom pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] px-4 py-2 text-sm disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Previous
          </button>
          <span className="text-sm font-mono-tabular text-[#57534E] dark:text-[#B8B0A3]">
            Page {safePage} of {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] px-4 py-2 text-sm disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
