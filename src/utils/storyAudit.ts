import { motionRisks } from './staging';
import type { ClipIssue, ClipRecord, NarrativePlan } from '../types';
import type { Storyboard } from './storyboard';
import { REF2VA_MAX_IMAGES } from '../constants';
import { assetKey, bindingErrors } from './h3';
import { carryConflict, referenceProblems, repetition } from './semantic';
import { screenContentIn } from './checker';

export function compiledProblems(board: Storyboard, clips: ClipRecord[]) {
  const errors: string[] = [];
  const seen = new Set<string>();
  let video = 0;
  for (const stage of board.stages) for (const task of stage.tasks) {
    const p = task.params;
    const text = String(p.prompt || '');
    const refs = (p.image_refs || []) as string[];
    const images = [p.image_start, ...refs].filter(Boolean);
    const fail = (message: string) => errors.push(task.label + ' · ' + message);
    if (seen.has(task.key)) fail('Duplicate task key.');
    for (const key of images) if (typeof key !== 'string' || !seen.has(key.slice(1)) || !key.startsWith('@')) fail('Missing or forward image dependency.');
    seen.add(task.key);
    if (images.length > REF2VA_MAX_IMAGES) fail('Too many input images.');
    if (/\{[CLO]\d+\}/.test(text)) fail('Unresolved asset token.');
    for (const [,kind,num] of text.matchAll(/<(Subject|Picture) (\d+)>/g)) {
      if (+num < 1 || +num > (kind === 'Picture' ? images.length : refs.length)) fail('Invalid ' + kind + ' number.');
    }
    if (stage.name === 'video') {
      const c = clips[video++];
      if (!c?.shot) continue;
      const bound = c.shot.references.map(a => '@' + assetKey(a)).filter(k => refs.includes(k));
      if (bound.join() !== refs.join()) fail('The video reference order disagrees with subject definitions.');
      if (c.review?.blocker) fail(c.review.blocker);
      if (c.issues.some(i => i.severity === 'error' && i.rule === 'meaning')) fail('Resolve the critical meaning review before export.');
      if (c.frames !== p.video_length) fail('Duration differs from the planned frame count.');
      const times = [...text.matchAll(/\[Shot 2\] At (\d+):(\d+\.\d+),/g)];
      if (times.length !== Number(!!c.shot.cut) || (c.shot.cut && times.length &&
          Math.abs(Number(times[0][1]) * 60 + Number(times[0][2]) - c.shot.cut.seconds) > 0.001)) fail('Compiled cut timing disagrees with the shot plan.');
      for (const error of bindingErrors(c)) fail(error);
      for (const error of referenceProblems(c)) fail(error);
      for (const f of c.shot.findings ?? []) if (f.severity === 'blocking') fail(f.reason + ' ' + f.correction);
    }
    if (screenContentIn(text)) fail('Replace screen interface content with a physical cue.');
    if (/\b(?:legible text|readable lettering|text reads|subtitle reads)\b/i.test(text.replace(/\b(?:no|without) (legible text|readable lettering)/gi, ''))) fail('Remove readable text instructions.');
    const scenes = text.split('detailed_description:').at(-1)!.split(/\[Shot 2\] At /);
    if (scenes.some(scene => /\b(?:lit only by|only illumination is) (?:a )?(?:lantern|candle|moonlight)/i.test(scene) &&
        /\b(?:sunlit|golden daylight|midday sunlight)\b/i.test(scene))) fail('Incompatible light sources in the compiled prompt.');
  }
  if (video !== clips.length) errors.push('Video tasks and clips disagree.');
  return [...new Set(errors)];
}

/** Read-only audit, also usable on pre-semantic runs. */
export function auditClips(clips: ClipRecord[], plan: NarrativePlan) {
  const suggestions = repetition(plan.beats);
  return clips.map((c, i) => {
    if (!c.shot) return c;
    const issues: ClipIssue[] = [...c.issues];
    const add = (rule: string, message: string) => {
      if (!issues.some(v => v.message === message)) issues.push({ rule, severity: 'warning', message });
    };
    const conflict = carryConflict(clips[i - 1], c);
    if (conflict) add('continuity', conflict + ' Previous picture omitted. Use identity or fresh composition.');
    for (const msg of motionRisks(c)) add('visual_risk', msg);
    for (const msg of referenceProblems(c)) add('reference', msg);
    for (const f of [...suggestions.filter(f => f.cue >= c.firstCue && f.cue <= c.lastCue), ...c.shot.findings ?? []]) {
      add('plan_' + f.category, f.reason + ' ' + f.correction);
    }
    return { ...c, issues };
  });
}
