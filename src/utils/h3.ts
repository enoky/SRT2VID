import type { ClipRecord, VisualAsset } from '../types';
import { REF2VA_MAX_IMAGES } from '../constants';

const sentence = (s: string) => clean(s).replace(/([^.!?])$/, '$1.');
const quiet = 'Quiet natural ambience of the setting, no speech, no dialogue.';
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
// Supply variant details even when Gemini keeps them separate from the common likeness.
export function assetDescription(a: VisualAsset) {
  const fields = a.kind === 'character' ? [a.ageStage, a.wardrobe] :
    a.kind === 'location' ? [a.environment, a.period, a.constraints] : [a.constraints];
  return [a.description, ...fields.filter(value => value?.trim() && !/^(?:none|n\/a)$/i.test(value) &&
    !a.description.toLowerCase().includes(value.toLowerCase()))].map(s => sentence(s!)).join(' ');
}

export const token = (asset: VisualAsset) => `{${asset.id}}`;
export const assetKey = (a: VisualAsset) =>
  `${{ character: 'char', location: 'loc', object: 'obj' }[a.kind]}_${a.id}`;

/** References and start pictures are separate namespaces. Never let the writer number them. */
export function bindAssets(text: string, assets: VisualAsset[], numbered: VisualAsset[] = []) {
  return clean(text).replace(/\{([A-Z]\d+)\}/g, (match, id) => {
    const i = numbered.findIndex(a => a.id === id);
    const asset = assets.find(a => a.id === id);
    return i >= 0 ? `<Subject ${i + 1}>` : asset ? `${asset.name} (${asset.description})` : match;
  });
}

export function shotTimeline(first: string, clip?: ClipRecord, second = '') {
  const cut = clip?.shot?.cut;
  if (!cut) return '[Shot 1] ' + clean(first);
  const ms = Math.round(cut.seconds * 1000);
  const at = `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
  return `[Shot 1] ${clean(first)} [Shot 2] At ${at}, ${clean(second)}`;
}

// A character sheet specifies likeness. Action-specific footwear wins.
function adapted(clip: ClipRecord, assets: VisualAsset[]) {
  const description = [clip.framePrompt, clip.prompt, clip.secondPrompt].join(' ');
  return assets.map(original => {
    const a = { ...original, description: assetDescription(original) };
    if (a.kind !== 'character' || !/\b(?:barefoot|bare feet|without shoes)\b/i.test(description)) return a;
    return { ...a, description: a.description.replace(/(?:,? and |, | with | wears )?(?:(?:simple|dark|light|brown|black|leather|white|worn|polished|canvas) ){0,5}\b(?:shoes|sandals|boots|sneakers)\b/gi, '') };
  });
}

export function compileBase(clip: ClipRecord, first: string, audio = '') {
  const bind = (s: string) => bindAssets(s, adapted(clip, clip.shot?.references ?? []));
  return [
    'integrated_multimodal_description: ' + shotTimeline(bind(first), clip, bind(clip.secondPrompt ?? '')),
    'overall_soundscape: ' + (clean(audio) || quiet),
    'non_diegetic_music: N/A',
  ].join('\n');
}

export function compileReference(input: {
  definitions: string[]; retention: string[]; summary: string; style: string;
  first: string; start: boolean; audio?: string; clip?: ClipRecord; second?: string;
}) {
  const { definitions, retention, start, first, clip, second } = input;
  const roles = [start && 'keyframe completion', definitions.length && 'reference generation'].filter(Boolean);
  const beginning = start ? 'The shot begins from <Picture 1>. ' : '';
  return [
    'subject_definitions:',
    ...(start ? ['<Picture 1> is the first frame of [Shot 1] at 0.00 seconds.'] : []),
    ...(!roles.length ? ['N/A'] : definitions.map(clean)),
    'summary:',
    `${roles.length ? '[' + roles.join(' + ') + '] ' : ''}${start ? 'Begin with <Picture 1>. ' : ''}${clean(input.summary)}`,
    'retention_analysis:',
    ...(start ? ['<Picture 1> ([Shot 1] first frame): fully_preserved - preserve the opening composition, identities, light and pose at 0.00 seconds.'] : []),
    ...(!roles.length ? ['N/A'] : retention.map(clean)),
    'detailed_description:',
    sentence(input.style) || 'The target video has natural depth and clear, deliberate framing.',
    shotTimeline(beginning + first, clip, second),
    'overall_soundscape: ' + (clean(input.audio || '') || quiet),
    'non_diegetic_music: N/A',
  ].join('\n');
}

export function directedVideo(clip: ClipRecord, refs: VisualAsset[], start: boolean, style: string) {
  const all = adapted(clip, clip.shot!.references);
  refs = adapted(clip, refs);
  const bind = (s: string) => bindAssets(s, all, refs);
  const first = (start ? '' : (clip.framePrompt ?? '') + ' ') + clip.prompt;
  const second = clip.secondPrompt ?? '';
  const subjects = refs.map((a, i) => `<Subject ${i + 1}>`);
  const definitions = refs.map((a, i) =>
    `${subjects[i]} is the ${a.kind} from <Picture ${i + 1 + Number(start)}>, ${a.name}. ${a.description}`);
  const retention = refs.map((a, i) => {
    const shots = [first.includes(token(a)) && '[Shot 1]', second.includes(token(a)) && '[Shot 2]'].filter(Boolean);
    const how = a.kind === 'character' ? 'partially_preserved - match face, age and build. Follow the requested pose, clothing and footwear' :
      a.kind === 'object' ? 'partially_preserved - match design and materials. Follow the requested physical state' : 'partially_preserved - match geography and materials with new framing and lighting';
    return `${subjects[i]} (appears in ${shots.join(', ')}): ${how}.`;
  });
  // The concept is an editing brief. Only summarize the reviewed render directions.
  const opening = (s: string) => sentence(clean(s).split(/(?<=[.!?])\s+/)[0]);
  const summary = opening(clip.prompt) + (clip.shot!.cut ? ' After the cut, ' + opening(second) : '');
  return compileReference({ definitions, retention, summary: bind(summary), style, first: bind(first), start, clip, audio: clip.ambience, second: bind(second) });
}

export function directedFrame(clip: ClipRecord, refs: VisualAsset[], carry: boolean, style: string) {
  refs = adapted(clip, refs);
  const composition = bindAssets(clip.framePrompt ?? '', adapted(clip, clip.shot!.references), refs)
    .replace(/<Subject (\d+)>/g, (_, n) => refs[Number(n) - 1]?.name ?? '');
  const pictures = refs.map((a, i) =>
    `<Picture ${i + 1}> supplies the ${a.kind} ${a.name}. Preserve identifying features. ${a.description} Follow the requested pose and physical state.`);
  if (carry) pictures.push(`<Picture ${refs.length + 1}> supplies the preceding shot's physical state. Follow the new composition.`);
  return [
    pictures.length ? 'Using <Picture 1> as a reference, compose this opening still.' : 'Compose one opening still.',
    composition, ...pictures, sentence(style), 'No lettering, captions, borders or watermarks.',
  ].map(clean).filter(Boolean).join(' ');
}

export function bindingErrors(clip: ClipRecord): string[] {
  if (!clip.shot) return [];
  const errors: string[] = [];
  const { cut, references } = clip.shot;
  if (!clip.framePrompt?.trim()) errors.push('Missing opening composition.');
  if (cut && !(cut.seconds > 0 && cut.seconds < clip.actualSeconds)) errors.push('Cut outside the clip.');
  if (Boolean(cut) !== Boolean(clip.secondPrompt?.trim())) errors.push('Second shot and planned cut disagree.');
  if (references.some(a => !/^[CLO][1-9]\d*$/.test(a.id)) || new Set(references.map(a => a.id)).size !== references.length) {
    errors.push('Invalid or duplicate reference IDs.');
  }
  if (references.length > REF2VA_MAX_IMAGES - 1) errors.push('Too many references for a start frame.');
  for (const id of clip.shot.secondOnly ?? []) {
    if (cut && (clip.prompt.includes('{' + id + '}') || clip.framePrompt?.includes('{' + id + '}'))) {
      errors.push('Premature reveal of second-shot asset ' + id);
    }
  }
  const motion = [clip.prompt, clip.secondPrompt].join(' ');
  const text = [motion, clip.ambience, clip.framePrompt, clip.shot.concept, ...references.map(a => a.name + ' ' + assetDescription(a))].join(' ');
  for (const a of references) {
    if (cut && clip.framePrompt?.includes(token(a)) && !clip.prompt.includes(token(a)) && clip.secondPrompt?.includes(token(a))) {
      errors.push('Second-shot reference appears in opening frame: ' + token(a));
    }
    if (!motion.includes(token(a))) errors.push('Missing reference in video direction: ' + token(a));
  }
  const expanded = bindAssets(text, references);
  if (/[{}]|\b[CLO]\d+\b|<(?:Picture|Subject|Video|Audio)\b|\[Shot\b|<d>|(?:subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music):/i.test(expanded)) {
    errors.push('Unresolved reference or embedded H3 control syntax.');
  }
  return errors;
}
