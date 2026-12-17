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

// Words a tag starts with before its person ("the young man"), and the words that join the person to their look.
const TAG_LINKS = new Set(['in', 'with', 'wearing']);
const TAG_FILLER_WORDS = new Set(['the', 'a', 'an', 'and', 'in', 'with', 'wearing', 'his', 'her', 'their', 'its', 'of']);

function tagWords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length >= 3 && !TAG_FILLER_WORDS.has(w)));
}

/** The parts of a tag a paraphrase keeps: who they are ("elder", "man") and the thing they always wear ("coat"). */
function tagShape(tag: string): { core: string; head: string; link: string; last: string; after: number } | undefined {
  const core = tag.trim().replace(/^(?:the|a|an)\s+/i, '');
  const parts = core.split(/\s+/);
  const linkAt = parts.findIndex((w, i) => i > 0 && TAG_LINKS.has(w.toLowerCase()));
  if (linkAt < 1 || linkAt >= parts.length - 1) return undefined;
  const last = parts[parts.length - 1].replace(/[^A-Za-z-]/g, '');
  if (last.length < 3) return undefined;
  return { core, head: parts[linkAt - 1], link: parts[linkAt], last, after: parts.length - linkAt - 1 };
}

/**
 * A prompt with each near-copy of a character's tag put back word for word: "the elder in the dark-blue linen coat"
 * for "the elder in the midnight-blue linen coat". A paraphrase keeps who they are and what they wear but changes
 * a colour or a word, and then no longer binds to their reference picture (the storyboard swaps only the exact tag
 * for <Subject N>), nor names them to the checker. A phrase counts when it has the tag's person word and its last
 * noun, and half of the tag's words or more; between two characters it goes to the one it matches best.
 */
export function withExactTags(text: string, characters: TreatmentCharacter[]): string {
  const shapes = characters
    .map((c) => ({ c, shape: tagShape(c.tag || '') }))
    .filter((x): x is { c: TreatmentCharacter; shape: NonNullable<ReturnType<typeof tagShape>> } => Boolean(x.shape));
  let out = text || '';
  for (const { shape } of shapes) {
    const pattern = new RegExp(
      `\\b(the|a|an)\\s+((?:[A-Za-z-]+\\s+){0,2}?)${escapeRegExp(shape.head)}\\s+(?:in|with|wearing)\\s+((?:[A-Za-z'-]+\\s+){0,${shape.after + 1}}?)${escapeRegExp(shape.last)}\\b`,
      'gi'
    );
    out = out.replace(pattern, (found: string, article: string) => {
      const said = found.replace(/^(?:the|a|an)\s+/i, '');
      if (said.toLowerCase() === shape.core.toLowerCase()) return found;
      const words = tagWords(said);
      const share = (core: string) => {
        const own = tagWords(core);
        return own.size > 0 ? [...own].filter((w) => words.has(w)).length / own.size : 0;
      };
      const scored = shapes
        .filter((x) => new RegExp(`\\b${escapeRegExp(x.shape.head)}\\b`, 'i').test(said) && new RegExp(`\\b${escapeRegExp(x.shape.last)}$`, 'i').test(said))
        .map((x) => ({ core: x.shape.core, score: share(x.shape.core) }))
        .sort((a, b) => b.score - a.score);
      const best = scored[0];
      if (!best || best.core !== shape.core || best.score < 0.5 || (scored[1] && scored[1].score === best.score)) return found;
      return `${/^[A-Z]/.test(article) ? 'The' : 'the'} ${shape.core}`;
    });
  }
  return out;
}
