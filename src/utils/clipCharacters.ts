import type { TreatmentCharacter, TreatmentScene } from '../types';

/**
 * Who a clip shows, matched from its prompt against the treatment's cast. Shared by the storyboard, which gives
 * each of them a reference picture, and the checker, which needs that same cast to see whether a first frame
 * places everyone whose picture it gets.
 */

/** A clip carries at most this many character references, leaving room for its location. */
export const MAX_CHARACTERS_PER_CLIP = 4;

export const TAG_STOPWORDS = new Set([
  'with', 'and', 'the', 'from', 'into', 'over', 'under', 'wearing', 'wears', 'their', 'her', 'his',
  'who', 'that', 'this', 'years', 'year', 'aged', 'late', 'early', 'tall', 'short', 'small', 'large',
  'long', 'young', 'older', 'old', 'woman', 'man', 'person', 'figure',
]);

export function words(text: string): string[] {
  return (text || '').toLowerCase().match(/[a-z0-9]+/g) || [];
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsPhrase(haystackLower: string, phrase: string): boolean {
  const p = (phrase || '').trim().toLowerCase();
  if (p.length < 4) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(p)}([^a-z0-9]|$)`).test(haystackLower);
}

/** Share of the tag's distinctive words found in the prompt. */
function tagOverlap(promptWords: Set<string>, tag: string): number {
  const distinctive = Array.from(new Set(words(tag).filter((w) => w.length >= 4 && !TAG_STOPWORDS.has(w))));
  if (distinctive.length === 0) return 0;
  return distinctive.filter((w) => promptWords.has(w)).length / distinctive.length;
}

/**
 * The characters a clip shows: first those its planned images name, then the scene's cast, then others.
 * Prompts refer to characters by their tag, or by their full appearance on a first close shot, so a
 * character the images name or the scene casts counts on a loose match of the tag; anyone else counts
 * only on their exact tag, name or id.
 */
export function charactersInClip(
  prompt: string,
  scene: TreatmentScene | undefined,
  characters: TreatmentCharacter[],
  namedIds: string[] = []
): TreatmentCharacter[] {
  const lower = (prompt || '').toLowerCase();
  const promptWords = new Set(words(prompt));
  const sceneIds = new Set(scene?.characters || []);
  const exact = (c: TreatmentCharacter) =>
    containsPhrase(lower, c.tag) ||
    containsPhrase(lower, c.name) ||
    new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(c.id)}([^A-Za-z0-9]|$)`).test(prompt || '');
  const loose = (c: TreatmentCharacter) =>
    tagOverlap(promptWords, c.tag) >= 0.6 || tagOverlap(promptWords, c.appearance) >= 0.6;

  const expected = (c: TreatmentCharacter) => namedIds.includes(c.id) || sceneIds.has(c.id);
  const rank = (c: TreatmentCharacter) => {
    const named = namedIds.indexOf(c.id);
    if (named >= 0) return named;
    const cast = (scene?.characters || []).indexOf(c.id);
    return cast >= 0 ? namedIds.length + cast : Number.MAX_SAFE_INTEGER;
  };
  const found = characters.filter((c) => (expected(c) ? exact(c) || loose(c) : exact(c)));
  // Images first, then the cast as the director listed it, then anyone else in treatment order.
  return found
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c)
    .slice(0, MAX_CHARACTERS_PER_CLIP);
}
