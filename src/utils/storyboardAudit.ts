import type { ClipRecord, Treatment, TreatmentCharacter } from '../types';
import { shotPrompt } from './exporter';
import { characterKey, MAX_CHARACTERS_PER_CLIP, namesCharacterExactly, tagWordMatch, type StoryboardResult } from './storyboard';

export type BindingKind = 'unbound-tag' | 'altered-tag' | 'over-cap' | 'picture-numbers' | 'subject-numbers' | 'missing-task';

/** Something in a clip's Ref2VA task that would leave a reference picture unused, missing, or pointing at the wrong thing. */
export interface BindingFinding {
  clipIndex: number;
  severity: 'error' | 'warning';
  kind: BindingKind;
  message: string;
  characterId?: string;
  /** What a rewrite of the clip should change to fix it; missing when no rewrite can (a bundle fault). */
  fix?: string;
}

/** Pictures this close to a tag (half its distinctive words, two at least) are read as that person, altered. */
const ALTERED_TAG_SHARE = 0.5;
const ALTERED_TAG_MIN_WORDS = 2;

function numbersIn(text: string, word: 'Picture' | 'Subject'): Set<number> {
  return new Set([...text.matchAll(new RegExp(`<${word} (\\d+)>`, 'g'))].map((m) => Number(m[1])));
}

function exactTagFix(c: TreatmentCharacter): string {
  return `name ${c.name.trim()} by their exact tag "${c.tag.trim()}", word for word, wherever they appear, so their reference picture binds to them`;
}

/**
 * Checks the video stage of a built storyboard clip by clip, the way the runner and MiniMax H3 will read it:
 * every picture numbered and defined, every <Subject N> one of the clip's pictures, every character with a
 * picture named by their exact tag (only that binds them to it), no one the shot seems to show left without a
 * picture, and every task a clip points at present in the bundle. Works on the bundle itself, so it agrees with
 * the export by construction.
 */
export function auditStoryboard(result: StoryboardResult, clips: ClipRecord[], treatment: Treatment): BindingFinding[] {
  const findings: BindingFinding[] = [];
  const stages = result.storyboard.stages;
  const video = stages.find((s) => s.name === 'video');
  if (!video) return findings;
  const knownKeys = new Set(stages.flatMap((s) => s.tasks.map((t) => t.key)));
  const byKey = new Map(treatment.characters.map((c) => [characterKey(c), c]));

  video.tasks.forEach((task, i) => {
    const clip = clips[i];
    if (!clip || clip.source === 'brand' || clip.brandSlot || !clip.prompt.trim()) return;
    const add = (f: Omit<BindingFinding, 'clipIndex'>) => findings.push({ clipIndex: clip.index, ...f });
    const params = task.params;
    const refs = Array.isArray(params.image_refs) ? (params.image_refs as string[]) : [];
    const start = typeof params.image_start === 'string' ? params.image_start : '';

    for (const ref of [...refs, ...(start ? [start] : [])]) {
      if (!knownKeys.has(ref.replace(/^@/, ''))) {
        add({ severity: 'error', kind: 'missing-task', message: `Points at ${ref}, which no task of the bundle makes.` });
      }
    }

    const prompt = String(params.prompt || '');
    if (prompt.includes('subject_definitions:')) {
      const total = refs.length + (start ? 1 : 0);
      const pictures = numbersIn(prompt, 'Picture');
      const wrong = [...pictures].filter((n) => n < 1 || n > total);
      const undefinedSlots = Array.from({ length: total }, (_, k) => k + 1).filter((n) => !pictures.has(n));
      if (wrong.length > 0 || undefinedSlots.length > 0) {
        add({
          severity: 'error',
          kind: 'picture-numbers',
          message: `Its prompt numbers its pictures ${[...pictures].sort((a, b) => a - b).map((n) => `<Picture ${n}>`).join(', ') || 'not at all'}, but the task hands it ${total} picture${total === 1 ? '' : 's'}.`,
        });
      }
      // Every section after the definitions may name subjects; only the shot itself binds a person to one (the
      // retention section names every subject whatever the shot says).
      const afterDefinitions = prompt.slice(Math.max(0, prompt.indexOf('summary:')));
      const descStart = prompt.indexOf('detailed_description:');
      const descEnd = prompt.indexOf('overall_soundscape:');
      const shotText = descStart >= 0 ? prompt.slice(descStart, descEnd > descStart ? descEnd : undefined) : afterDefinitions;
      const strays = [...numbersIn(afterDefinitions, 'Subject')].filter((n) => n < 1 || n > refs.length);
      if (strays.length > 0) {
        add({
          severity: 'error',
          kind: 'subject-numbers',
          message: `Its shot names ${strays.map((n) => `<Subject ${n}>`).join(', ')}, but it has only ${refs.length} subject${refs.length === 1 ? '' : 's'}.`,
        });
      }
      refs.forEach((ref, k) => {
        const character = byKey.get(ref.replace(/^@/, ''));
        if (!character || shotText.includes(`<Subject ${k + 1}>`)) return;
        add({
          severity: 'warning',
          kind: 'unbound-tag',
          characterId: character.id,
          message: `${character.name.trim()} (${character.id}) gets a reference picture, but the shot never uses their exact tag "${character.tag.trim()}", so nothing tells the video model which person is <Subject ${k + 1}>.`,
          fix: exactTagFix(character),
        });
      });
    }

    // People the shot seems to show who get no picture.
    const pictured = new Set(refs.map((r) => byKey.get(r.replace(/^@/, ''))?.id).filter(Boolean));
    const whole = shotPrompt(clip);
    const castFull = pictured.size >= MAX_CHARACTERS_PER_CLIP;
    for (const character of treatment.characters) {
      if (pictured.has(character.id)) continue;
      if (namesCharacterExactly(whole, character)) {
        add({
          severity: 'warning',
          kind: 'over-cap',
          characterId: character.id,
          message: castFull
            ? `${character.name.trim()} (${character.id}) is in the shot but gets no picture: a clip carries at most ${MAX_CHARACTERS_PER_CLIP} people's pictures.`
            : `${character.name.trim()} (${character.id}) is named in the shot but gets no picture, as the clip has no room left for one.`,
        });
        continue;
      }
      const { matched, total } = tagWordMatch(whole, character.tag);
      if (total > 0 && matched >= ALTERED_TAG_MIN_WORDS && matched / total >= ALTERED_TAG_SHARE) {
        add({
          severity: 'warning',
          kind: 'altered-tag',
          characterId: character.id,
          message: `The shot seems to show ${character.name.trim()} (${character.id}) in other words than their tag "${character.tag.trim()}", so they get no reference picture and may be drawn as a stranger.`,
          fix: exactTagFix(character),
        });
      }
    }
  });
  return findings;
}

/** The rewrite problems of each clip a binding fix can rewrite (not hand-edited ones), by clip index. */
export function bindingFixes(findings: BindingFinding[], clips: ClipRecord[]): Map<number, string[]> {
  const manual = new Set(clips.filter((c) => c.source === 'manual' || c.source === 'brand').map((c) => c.index));
  const fixes = new Map<number, string[]>();
  for (const f of findings) {
    if (!f.fix || manual.has(f.clipIndex)) continue;
    const list = fixes.get(f.clipIndex) ?? [];
    if (!list.includes(f.fix)) list.push(f.fix);
    fixes.set(f.clipIndex, list);
  }
  return fixes;
}

/** How many chained first frames come before each frame task (1 for a frame drawn from no other frame). */
export function frameWaves(result: StoryboardResult): Map<string, number> {
  const frames = result.storyboard.stages.find((s) => s.name === 'frames')?.tasks ?? [];
  const prevOf = new Map(
    frames.map((t) => {
      const refs = Array.isArray(t.params.image_refs) ? (t.params.image_refs as string[]) : [];
      return [t.key, refs.map((r) => r.replace(/^@/, '')).find((r) => r.startsWith('frame_'))];
    })
  );
  const waves = new Map<string, number>();
  const waveOf = (key: string, seen = new Set<string>()): number => {
    const known = waves.get(key);
    if (known) return known;
    const prev = prevOf.get(key);
    const wave = prev && !seen.has(prev) ? 1 + waveOf(prev, new Set([...seen, key])) : 1;
    waves.set(key, wave);
    return wave;
  };
  for (const t of frames) waveOf(t.key);
  return waves;
}
