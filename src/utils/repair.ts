import type { ClipIssue, ClipRecord } from '../types';
import { stripBuzzwords, withoutDoubledWords } from './checker';

/**
 * Repairs that need no model: what a rule forbids and code can take out with certainty. They run on every text
 * the shot writer returns, before the checker, so these problems never cost a rewrite call.
 */

const RE_DOUBLE_QUOTES = /["“”„‟«»]/g;
// The "Audio:" sentence and everything after it: it always ends a prompt.
const RE_AUDIO_SENTENCE = /(?:^|\s+)Audio:\s[\s\S]*$/i;
const RE_BUZZWORD = /\b(cinematic|stunning|breathtaking|masterpiece|hyperrealistic|photorealistic|ultra[- ]detailed|award[- ]winning|4k|8k)\b/i;

export interface TidyOptions {
  /** The run renders with sound: the prompt keeps its closing "Audio:" sentence. A first frame never has one. */
  keepAudio?: boolean;
}

/**
 * A written prompt or first frame with the certain fixes made: whitespace on one line, double quotation marks
 * removed (their words stay), AI quality buzzwords taken out, a word written twice said once, and the "Audio:"
 * sentence dropped where the clip has no sound.
 */
export function tidyWrittenText(text: string | undefined, options: TidyOptions = {}): string {
  let out = (text || '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  out = out.replace(RE_DOUBLE_QUOTES, '');
  if (!options.keepAudio) out = out.replace(RE_AUDIO_SENTENCE, '');
  if (RE_BUZZWORD.test(out)) out = stripBuzzwords(out);
  out = withoutDoubledWords(out);
  return out.replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

const errorsOf = (issues: ClipIssue[]) => issues.filter((i) => i.severity === 'error').length;
const warningsOf = (issues: ClipIssue[]) => issues.filter((i) => i.severity === 'warning').length;

/**
 * Whether a rewritten clip is better than the version it replaced: it has text where the old one had none, or
 * fewer errors, or as many errors and fewer warnings. A rewrite that only trades one problem for another is not.
 */
export function isBetterVersion(
  next: Pick<ClipRecord, 'prompt' | 'issues'>,
  previous: Pick<ClipRecord, 'prompt' | 'issues'>
): boolean {
  if (!next.prompt.trim()) return false;
  if (!previous.prompt.trim()) return true;
  const [ne, pe] = [errorsOf(next.issues), errorsOf(previous.issues)];
  if (ne !== pe) return ne < pe;
  return warningsOf(next.issues) < warningsOf(previous.issues);
}

/** Whether automatic repair may rewrite a clip: the AI wrote it, it has text, and a rule blocks its export. */
export function isRepairable(clip: Pick<ClipRecord, 'source' | 'prompt' | 'issues'>): boolean {
  return clip.source === 'ai' && clip.prompt.trim().length > 0 && errorsOf(clip.issues) > 0;
}

export interface PromptReadiness {
  /** Story clips (branded intro and outro clips keep their fixed prompts and are not counted). */
  total: number;
  /** Written and free of blocking errors: these render as they are. */
  ready: number;
  /** Ready, and without a warning either. */
  clean: number;
  unwritten: number;
  /** Clips whose last write failed. */
  failed: number;
  /** Written clips a rule blocks. */
  withErrors: number;
  /** Of those, the ones automatic repair may rewrite (the rest were edited by hand). */
  repairable: number;
  /** Share of story clips that are ready, 0 to 100, rounded down so 100 means every clip. */
  percent: number;
  /** The blocking rules, most frequent first. */
  topErrors: Array<{ rule: string; count: number }>;
}

/** How close a run's prompts are to a clean export, and what stands in the way. */
export function promptReadiness(clips: ClipRecord[]): PromptReadiness {
  const story = clips.filter((c) => c.source !== 'brand');
  const byRule = new Map<string, number>();
  let ready = 0;
  let clean = 0;
  let unwritten = 0;
  let failed = 0;
  let withErrors = 0;
  let repairable = 0;
  for (const clip of story) {
    if (clip.status === 'failed') {
      failed++;
      continue;
    }
    if (!clip.prompt.trim()) {
      unwritten++;
      continue;
    }
    const errors = clip.issues.filter((i) => i.severity === 'error');
    if (errors.length === 0) {
      ready++;
      if (clip.issues.length === 0) clean++;
      continue;
    }
    withErrors++;
    if (isRepairable(clip)) repairable++;
    for (const rule of new Set(errors.map((e) => e.rule))) byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
  }
  return {
    total: story.length,
    ready,
    clean,
    unwritten,
    failed,
    withErrors,
    repairable,
    percent: story.length > 0 ? Math.floor((ready / story.length) * 100) : 0,
    topErrors: [...byRule.entries()].map(([rule, count]) => ({ rule, count })).sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule)),
  };
}
