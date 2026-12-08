import { useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Search, Wrench } from 'lucide-react';
import type { ClipRecord, Treatment } from '../types';
import { characterKey, locationKey, type StoryboardResult, type StoryboardStage, type StoryboardTask } from '../utils/storyboard';
import { bindingFixes, frameWaves, type BindingFinding } from '../utils/storyboardAudit';

type InspectorTab = StoryboardStage['name'] | 'binding';

const PAGE_SIZE = 20;

const STAGE_LABELS: Record<StoryboardStage['name'], string> = {
  references: 'References',
  views: 'Views',
  frames: 'First frames',
  video: 'Video (Ref2VA)',
};

interface StoryboardInspectorProps {
  result: StoryboardResult;
  clips: ClipRecord[];
  treatment: Treatment;
  findings: BindingFinding[];
  isBusy: boolean;
  onJumpToClip: (clipIndex: number) => void;
  /** Rewrites the clips given, each with the changes listed (their exact tags), never hand-edited ones. */
  onFixBindings: (problems: Map<number, string[]>) => void;
}

/** A prompt with its <Picture N> and <Subject N> placeholders picked out, so the bindings can be read at a glance. */
function PromptText({ text }: { text: string }) {
  const parts = text.split(/(<(?:Picture|Subject) \d+>)/g);
  return (
    <pre className="whitespace-pre-wrap break-words font-mono-tabular text-xs leading-relaxed text-[#3F3A35] dark:text-[#D9D3C7]">
      {parts.map((part, i) =>
        /^<Picture \d+>$/.test(part) ? (
          <span key={i} className="font-semibold text-[#8C6720] dark:text-[#DFC180]">
            {part}
          </span>
        ) : /^<Subject \d+>$/.test(part) ? (
          <span key={i} className="font-semibold text-emerald-700 dark:text-emerald-400">
            {part}
          </span>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </pre>
  );
}

function refsOf(task: StoryboardTask): string[] {
  return Array.isArray(task.params.image_refs) ? (task.params.image_refs as string[]) : [];
}

/**
 * The storyboard bundle as the runner will read it, stage by stage, before it is zipped: every reference sheet,
 * view, first frame and Ref2VA prompt, the pictures each task is drawn from, and the binding check.
 */
export function StoryboardInspector({ result, clips, treatment, findings, isBusy, onJumpToClip, onFixBindings }: StoryboardInspectorProps) {
  const stages = result.storyboard.stages;
  const [tab, setTab] = useState<InspectorTab>(findings.length > 0 ? 'binding' : 'references');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const waves = useMemo(() => frameWaves(result), [result]);
  const clipByKey = useMemo(() => {
    const video = stages.find((s) => s.name === 'video')?.tasks ?? [];
    return new Map(video.map((t, i) => [t.key, clips[i]]));
  }, [stages, clips]);
  const findingsByClip = useMemo(() => {
    const map = new Map<number, BindingFinding[]>();
    for (const f of findings) map.set(f.clipIndex, [...(map.get(f.clipIndex) ?? []), f]);
    return map;
  }, [findings]);
  const fixes = useMemo(() => bindingFixes(findings, clips), [findings, clips]);
  const manualByIndex = useMemo(() => new Set(clips.filter((c) => c.source === 'manual').map((c) => c.index)), [clips]);

  // Characters and places of the treatment that no clip uses: the bundle draws no picture of them.
  const notDrawn = useMemo(() => {
    const keys = new Set((stages.find((s) => s.name === 'references')?.tasks ?? []).map((t) => t.key));
    return {
      characters: treatment.characters.filter((c) => !keys.has(characterKey(c))),
      locations: treatment.locations.filter((l) => !keys.has(locationKey(l))),
    };
  }, [stages, treatment]);

  const tabs: Array<{ id: InspectorTab; label: string; count: number }> = [
    ...stages.map((s) => ({ id: s.name as InspectorTab, label: STAGE_LABELS[s.name], count: s.tasks.length })),
    { id: 'binding', label: 'Binding check', count: findingsByClip.size },
  ];

  const tasks = useMemo(() => {
    if (tab === 'binding') return [];
    const all = stages.find((s) => s.name === tab)?.tasks ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((t) => `${t.label} ${t.key} ${String(t.params.prompt || '')} ${refsOf(t).join(' ')}`.toLowerCase().includes(q));
  }, [stages, tab, query]);
  const flagged = useMemo(() => [...findingsByClip.entries()].sort((a, b) => a[0] - b[0]), [findingsByClip]);

  const listLength = tab === 'binding' ? flagged.length : tasks.length;
  const totalPages = Math.max(1, Math.ceil(listLength / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * PAGE_SIZE;

  const pickTab = (next: InspectorTab) => {
    setTab(next);
    setPage(1);
  };

  return (
    <div className="space-y-3 pt-1">
      <div role="tablist" aria-label="Storyboard stages" className="flex flex-wrap gap-1.5">
        {tabs.map((t) => {
          const selected = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => pickTab(t.id)}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                selected
                  ? 'bg-[#9A742B] text-white dark:bg-[#C5A059] dark:text-[#141216]'
                  : 'bg-[#F3EFE7] text-[#3F3A35] hover:bg-[#E7E1D5] dark:bg-[#232028] dark:text-[#CFC9BC] dark:hover:bg-[#2E2A35]'
              }`}
            >
              {t.id === 'binding' && t.count > 0 && <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{t.label}</span>
              <span className="font-mono-tabular opacity-85">({t.count})</span>
            </button>
          );
        })}
      </div>

      {tab !== 'binding' && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A8A29E]" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            aria-label="Search this stage"
            placeholder="Search keys, labels, prompts or pictures…"
            className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] pl-10 pr-3 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF]"
          />
        </div>
      )}

      {tab === 'references' && (notDrawn.characters.length > 0 || notDrawn.locations.length > 0) && (
        <p className="text-xs text-[#6B655E] dark:text-[#A69F93]">
          Not drawn, as no clip shows them:{' '}
          {[...notDrawn.characters.map((c) => `${c.name} (${c.id})`), ...notDrawn.locations.map((l) => `${l.name} (${l.id})`)].join(' · ')}
        </p>
      )}

      {tab === 'binding' ? (
        flagged.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            Every picture is numbered and defined, and every pictured person is named by their exact tag.
          </p>
        ) : (
          <div className="space-y-3">
            {fixes.size > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onFixBindings(fixes)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-4 py-2 font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
                >
                  <Wrench className="h-4 w-4" aria-hidden="true" />
                  Rewrite {fixes.size} clip{fixes.size === 1 ? '' : 's'} with exact tags
                </button>
                <span className="text-xs text-[#6B655E] dark:text-[#A69F93]">Hand-edited clips are left for you to edit.</span>
              </div>
            )}
            <ul className="divide-y divide-[#EAE5DA] dark:divide-[#26232C] border-y border-[#EAE5DA] dark:border-[#26232C]">
              {flagged.slice(start, start + PAGE_SIZE).map(([clipIndex, list]) => (
                <li key={clipIndex} className="py-2.5 space-y-1.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onJumpToClip(clipIndex)}
                      aria-label={`Open clip ${clipIndex} on the Clips tab`}
                      className="font-semibold font-mono-tabular underline underline-offset-2 text-[#1C1917] dark:text-[#F2EDE4]"
                    >
                      Clip #{clipIndex}
                    </button>
                    {fixes.has(clipIndex) ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onFixBindings(new Map([[clipIndex, fixes.get(clipIndex)!]]))}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D4CEC2] dark:border-[#34303B] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] disabled:opacity-50 px-3 py-1.5 font-medium text-[#3F3A35] dark:text-[#D9D3C7] whitespace-nowrap shrink-0"
                      >
                        Rewrite this clip
                      </button>
                    ) : manualByIndex.has(clipIndex) && list.some((f) => f.fix) ? (
                      <span className="text-xs text-[#6B655E] dark:text-[#A69F93]">Hand-edited: edit it yourself</span>
                    ) : null}
                  </div>
                  {list.map((f, k) => (
                    <p
                      key={k}
                      className={`flex items-start gap-1.5 ${
                        f.severity === 'error' ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {f.severity === 'error' ? (
                        <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{f.message}</span>
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        )
      ) : tasks.length === 0 ? (
        <p className="text-sm text-[#78716C] dark:text-[#A69F93]">No task matches.</p>
      ) : (
        <ul className="divide-y divide-[#EAE5DA] dark:divide-[#26232C] border-y border-[#EAE5DA] dark:border-[#26232C]">
          {tasks.slice(start, start + PAGE_SIZE).map((task) => {
            const refs = refsOf(task);
            const startFrame = typeof task.params.image_start === 'string' ? (task.params.image_start as string) : '';
            const clip = tab === 'video' ? clipByKey.get(task.key) : undefined;
            const clipFindings = clip ? findingsByClip.get(clip.index) ?? [] : [];
            const wave = tab === 'frames' ? waves.get(task.key) : undefined;
            return (
              <li key={task.key} className="py-2.5 space-y-1.5" data-testid={`inspect-${task.key}`}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                  <span className="font-medium text-[#1C1917] dark:text-[#F2EDE4]">{task.label}</span>
                  <span aria-hidden="true" className="text-[#A8A29E]">·</span>
                  <span className="font-mono-tabular text-xs text-[#6B655E] dark:text-[#A69F93]">{task.key}</span>
                  {wave !== undefined && (
                    <>
                      <span aria-hidden="true" className="text-[#A8A29E]">·</span>
                      <span className="font-mono-tabular text-xs text-[#6B655E] dark:text-[#A69F93]">wave {wave}</span>
                    </>
                  )}
                  {clip && (
                    <button
                      type="button"
                      onClick={() => onJumpToClip(clip.index)}
                      className="ml-auto text-xs underline underline-offset-2 text-[#6B655E] dark:text-[#A69F93] hover:text-[#1C1917] dark:hover:text-[#F2EDE4]"
                    >
                      Open clip
                    </button>
                  )}
                </div>
                {(startFrame || refs.length > 0) && (
                  <p className="font-mono-tabular text-xs text-[#57534E] dark:text-[#B8B0A3] break-words">
                    {startFrame && <span>starts on {startFrame}</span>}
                    {startFrame && refs.length > 0 && <span aria-hidden="true"> · </span>}
                    {refs.length > 0 && (
                      <span>
                        pictures:{' '}
                        {refs.map((r, i) => `${i + 1 + (startFrame ? 1 : 0)} ${r}`).join(' · ')}
                      </span>
                    )}
                  </p>
                )}
                {clipFindings.map((f, k) => (
                  <p key={k} className={`flex items-start gap-1.5 text-xs ${f.severity === 'error' ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'}`}>
                    <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                    <span>{f.message}</span>
                  </p>
                ))}
                <details>
                  <summary className="cursor-pointer text-xs font-medium text-[#6B655E] dark:text-[#A69F93] min-h-[32px] inline-flex items-center">
                    Prompt
                  </summary>
                  <div className="mt-1.5 rounded-lg bg-[#FAF8F4] dark:bg-[#121116] p-3">
                    <PromptText text={String(task.params.prompt || '')} />
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs sm:text-sm font-mono-tabular text-[#6B655E] dark:text-[#A69F93]">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage(safePage - 1)}
            aria-label="Previous page of tasks"
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-[#D4CEC2] dark:border-[#34303B] disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <span>
            Page {safePage} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage(safePage + 1)}
            aria-label="Next page of tasks"
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-[#D4CEC2] dark:border-[#34303B] disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
