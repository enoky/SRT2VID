import { useMemo, useState } from 'react';
import type { ClipRecord, RunRecord, ShotPlan, VisualAsset } from '../types';
import { REF2VA_MAX_IMAGES } from '../constants';
import { formatTimecode } from '../utils/frameGrid';
import { auditClips, compiledProblems } from '../utils/storyAudit';
import { buildStoryboard } from '../utils/storyboard';
import { detailRange, lowScore, motionWords } from '../services/directedShots';

type Edit = (index: number, update: ShotPlan | string) => void;
const button = 'rounded-lg border border-stone-400/40 px-3 py-2 text-xs font-medium hover:bg-[#C5A059]/15 disabled:opacity-40';
const field = 'rounded-lg border border-stone-400/40 bg-white dark:bg-[#19171D] p-2 text-sm';

function Shot({ clip, assets, video, onShot, busy }: {
  clip: ClipRecord; assets: VisualAsset[]; video?: string; onShot: Edit; busy: boolean;
}) {
  const shot = clip.shot!;
  const [draft, setDraft] = useState(shot);
  const [approach, setApproach] = useState('fresh');
  const manual = clip.source === 'manual';
  const dirty = JSON.stringify(draft) !== JSON.stringify(shot);
  const change = (patch: Partial<ShotPlan>) => setDraft({ ...draft, ...patch });
  const score = clip.review;
  return <article className="border-t border-stone-400/25 py-4 space-y-3">
    <header className="flex flex-wrap items-center gap-2 text-xs">
      <strong className="text-[#896422] dark:text-[#DFC180]">#{clip.index} · {formatTimecode(clip.timelineIn).slice(0, 8)}</strong>
      <span>Cues {clip.firstCue}–{clip.lastCue}</span>
      {clip.prompt && <span>{motionWords(clip)} motion words</span>}
      {shot.cut && <span>Second shot at +{shot.cut.seconds.toFixed(2)}s · {shot.cut.source}</span>}
      <span className="ml-auto">{manual ? 'Edited by hand' : score ? `${score.score}/100 · relevance ${score.relevance}/5` : clip.prompt ? 'Awaiting review' : 'Planned'}</span>
    </header>
    <p className="text-sm italic opacity-80">{clip.narration}</p>
    <p className="font-medium">{shot.concept}</p>
    <p className="text-sm opacity-80">{shot.purpose}</p>
    <div className="flex flex-wrap gap-2 text-xs">
      <span className="rounded bg-stone-500/10 px-2 py-1">{shot.continuity}</span>
      {shot.references.map(a => <span key={a.id} title={a.description} className="rounded bg-[#C5A059]/15 px-2 py-1">{a.id} · {a.name}</span>)}
      {shot.callback && <span className="rounded bg-[#C5A059]/15 px-2 py-1">Intentional motif</span>}
      {shot.locked && <span className="py-1">Idea locked</span>}
    </div>
    {!!shot.evidence?.length && <p className="text-xs opacity-80">Visible evidence · {shot.evidence.join(' ')}</p>}
    {clip.issues.length > 0 && <ul className="space-y-1 text-sm">
      {clip.issues.map((issue, i) => <li key={i} className={issue.severity === 'error' ? 'text-red-600 dark:text-red-300' : 'text-amber-800 dark:text-amber-300'}>
        {issue.message}
      </li>)}
    </ul>}
    {score && !clip.issues.length && (score.problem || score.blocker || lowScore(score)) &&
      <p className="text-sm text-amber-800 dark:text-amber-300">{score.blocker || score.problem || 'Check the connection to the spoken line.'}</p>}
    {!manual && <details>
      <summary className="cursor-pointer text-sm font-medium">Direct this shot</summary>
      <fieldset disabled={busy} className="mt-3 space-y-3">
        <div className="flex flex-wrap gap-4 text-sm">
          <label><input type="checkbox" checked={shot.locked} disabled={dirty}
            onChange={() => onShot(clip.index, { ...shot, locked: !shot.locked })} /> Lock idea</label>
          <label><input type="checkbox" checked={shot.callback} disabled={dirty}
            onChange={() => onShot(clip.index, { ...shot, callback: !shot.callback })} /> Intentional repetition</label>
        </div>
        <fieldset disabled={shot.locked} className="space-y-3 disabled:opacity-50">
          <label className="block text-sm">Visual idea
            <textarea className={field + ' block w-full mt-1'} rows={3} value={draft.concept} onChange={e => change({ concept: e.target.value })} />
          </label>
          <label className="block text-sm">Purpose
            <input className={field + ' block w-full mt-1'} value={draft.purpose} onChange={e => change({ purpose: e.target.value })} />
          </label>
          <label className="block text-sm">Continuity
            <select className={field + ' ml-2 max-w-full'} value={draft.continuity}
              onChange={e => change({ continuity: e.target.value as ShotPlan['continuity'] })}>
              <option value="independent">Fresh composition</option><option value="identity">Preserve identity</option>
              <option value="place">Preserve place</option><option value="continue">Use previous frame</option>
            </select>
          </label>
          {assets.length > 0 && <details>
            <summary className="cursor-pointer text-sm">Choose references ({draft.references.length})</summary>
            <div className="grid sm:grid-cols-2 gap-2 mt-2 text-sm">
              {assets.map(a => {
                const active = draft.references.some(r => r.id === a.id);
                return <label key={a.id} title={a.description}>
                  <input type="checkbox" checked={active} disabled={!active && draft.references.length >= REF2VA_MAX_IMAGES - 1}
                    onChange={() => change({ references: active ? draft.references.filter(r => r.id !== a.id) : [...draft.references, a] })} /> {a.id} · {a.name}
                </label>;
              })}
            </div>
          </details>}
          {shot.cut && <label className="block text-sm"><input type="checkbox" checked={!!draft.cut}
            onChange={e => change({ cut: e.target.checked ? shot.cut : undefined })} /> Cut on “{shot.cut.phrase}”</label>}
          <p className="text-xs opacity-75">Changing the concept or references clears this clip’s generated text. Write the prompts again to fill it in.</p>
          <div className="flex flex-wrap gap-2">
            <button className={button} disabled={!dirty || !draft.concept.trim() || !draft.purpose.trim()} onClick={() => onShot(clip.index, draft)}>Save changes</button>
            <button className={button} disabled={!dirty} onClick={() => setDraft(shot)}>Discard</button>
            <select aria-label="Alternative direction" value={approach} onChange={e => setApproach(e.target.value)} className={field}>
              {['fresh', 'literal', 'symbolic', 'dramatic'].map(a => <option key={a}>{a}</option>)}
            </select>
            <button className={button} disabled={dirty} onClick={() => onShot(clip.index, approach)}>Generate alternative</button>
          </div>
        </fieldset>
      </fieldset>
    </details>}
    {video && clip.prompt && <details>
      <summary className="cursor-pointer text-sm">Compiled H3 video prompt</summary>
      <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-stone-500/10 p-3 text-xs leading-5">{video}</pre>
    </details>}
  </article>;
}

export function VisualStoryboard({ run, clips, onShot, busy }: {
  run: RunRecord; clips: ClipRecord[]; onShot: Edit; busy: boolean;
}) {
  const [filter, setFilter] = useState('all');
  const plan = run.treatment!.narrative!;
  const board = useMemo(() => run.exportSettings && buildStoryboard(run, clips, run.exportSettings, run.style).storyboard, [run, clips]);
  const tasks = board?.stages.find(s => s.name === 'video')?.tasks;
  const audit = useMemo(() => auditClips(clips, plan).filter(c => c.shot), [clips, plan]);
  const compiled = useMemo(() => board && audit.every(c => c.prompt) ? compiledProblems(board, clips) : [], [board, audit, clips]);
  const lights = new Map<string, number>();
  for (const c of audit) {
    const light = c.shot?.lighting?.trim().toLowerCase();
    if (light) lights.set(light, (lights.get(light) ?? 0) + 1);
  }
  const filters: Record<string, (c: ClipRecord) => boolean> = {
    conflicts: c => c.issues.some(i => i.severity === 'error' || /timing|staging|continuity|visual_risk/.test(i.rule)),
    weak: c => !!c.review && (c.review.relevance < 4 || (c.review.coverage ?? 5) < 3) || c.issues.some(i => /meaning/.test(i.rule)),
    references: c => c.issues.some(i => /identity|location|binding|reference/.test(i.rule)),
    continuity: c => c.issues.some(i => i.rule.includes('continuity')),
    variety: c => c.issues.some(i => /variety|lighting/.test(i.rule)),
    review: c => !!c.issues.length,
  };
  const [minWords, maxWords] = detailRange[plan.detail];
  const outsideTarget = (c: ClipRecord) => c.prompt && (motionWords(c) < minWords || motionWords(c) > maxWords);
  const visible = audit.filter(c => filter === 'all' || (filter === 'length' ? outsideTarget(c) : filters[filter](c)));
  return <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
    <h2 className="text-xl font-semibold">Visual storyboard</h2>
    <div className="my-3 rounded-lg bg-stone-500/5 p-3 text-sm space-y-2">
      <h3 className="font-semibold">Narrative quality</h3>
      <p>{audit.filter(c => (c.review?.coverage ?? 0) >= 3).length} of {audit.filter(c => c.review?.coverage != null).length} assessed shots cover their evidence · {audit.filter(c => c.shot?.callback).length} callbacks · {audit.filter(c => c.shot?.cut).length} timed cuts</p>
      <div className="flex flex-wrap gap-2">
        {Object.entries(filters).map(([key, matches]) => <button key={key} className={button} onClick={() => setFilter(key)}>
          {key === 'weak' ? 'Weak interpretation' : key === 'review' ? 'All flags' : key[0].toUpperCase() + key.slice(1)} · {audit.filter(matches).length}
        </button>)}
      </div>
      {!!lights.size && <details><summary>Planned lighting</summary>
        <p>{[...lights].sort((a,b) => b[1]-a[1]).map(([name,count]) => name + ' ×' + count).join(' · ')}</p></details>}
      {plan.storyReview && <details><summary>Whole-story review · {plan.storyReview.repaired.length} cues revised</summary>
        {plan.storyReview.findings.map((f,i) => <p key={i}>Cue {f.cue} · {f.severity} · {f.reason} {f.correction}</p>)}</details>}
      {!!compiled.length && <details open><summary>Export checks · {compiled.length}</summary>
        {compiled.map(msg => <p key={msg}>{msg}</p>)}</details>}
      <p className="text-xs opacity-75">Use Direct this shot for the concept, continuity or references. Repair flagged clips retries AI wording. Hand edits stay protected.</p>
    </div>
    <h3 className="mt-3 font-medium">{plan.outline.title}</h3>
    <p className="mt-1 text-sm">{plan.outline.argument}</p>
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer">Story arc and recurring images</summary>
      <p className="mt-2">{plan.outline.arc}</p>
      <ul className="list-disc pl-5 mt-2">{plan.outline.motifs.map((m, i) => <li key={i}>{m}</li>)}</ul>
      {plan.outline.passages.map(p => <p key={p.first} className="mt-2"><b>{p.first}–{p.last}</b> · {p.purpose} {p.essential}</p>)}
    </details>
    <div className="my-4 flex items-center gap-3 text-sm">
      <select className={field} aria-label="Filter visual storyboard" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">All shots</option><option value="review">Review flags</option><option value="weak">Weak interpretation</option>
        <option value="conflicts">Logical conflicts</option><option value="references">Reference problems</option>
        <option value="continuity">Continuity</option><option value="variety">Repetition and lighting</option>
        <option value="length">Outside {minWords}–{maxWords} words</option>
      </select>
      <span>{visible.length} shots</span>
    </div>
    {visible.map(c => <Shot key={JSON.stringify([run.id, c.index, c.shot])} clip={c} assets={plan.assets}
      video={tasks?.[c.index - 1]?.params.prompt as string} onShot={onShot} busy={busy} />)}
  </section>;
}
