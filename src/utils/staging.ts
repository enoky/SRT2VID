import type { ClipRecord, VisualAsset, VisualBeat } from '../types';

// Apply to generated visual fields only. Narration and timing anchors keep their exact wording.
export function calendarMarks(text: string) {
  const day = '(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day';
  return text
    .replace(new RegExp('\\b(red-)?circled ' + day + ' calendar\\b', 'gi'),
      (_, red) => 'blank calendar grid with one square circled' + (red ? ' in red' : ''))
    .replace(new RegExp('\\bcircle around ' + day + '(?: square)?\\b', 'gi'), 'circle around a single blank square')
    .replace(new RegExp('\\bcircled ' + day + '(?: square)?\\b', 'gi'), 'circled blank square')
    .replace(new RegExp('\\b' + day + ' calendar\\b', 'gi'), 'calendar with one marked blank square');
}

const sea = /\b(?:open ocean|open sea|at sea|below deck|ship['’]s (?:hull|hold)|(?:wooden|oak|timber) hull|outside the hull)\b/i;
const landing = /\b(?:beached|aground|docked|moored|harbou?r|shipwreck|stranded|from the (?:beach|shore)|standing on the beach|looking out to sea|offshore|distant shore)\b/i;
const shoreline = /\b(?:shoreline|shore|beach|dunes|wet sand)\b/i;
const vessel = /\b(?:hull|ship['’]s hold|below deck|at sea)\b/i;
export function wrongCoast(asset: VisualAsset, text: string) {
  return asset.kind === 'location' && shoreline.test([asset.name, asset.environment, asset.description].join(' ')) &&
    sea.test(text) && !landing.test(text) && (vessel.test(text) || !/\b(?:coastal|shore|beach|shoreline)\b/i.test(text));
}

function missingStages(words: string, image: string) {
  if (!/\bunborn\b/i.test(words) || !/\b(?:dead|death|departed)\b/i.test(words) ||
      !/\b(?:all at once|at once|together|simultaneously)\b/i.test(words)) return '';
  const missing = [];
  if (!/\b(?:unborn|prenatal|womb|fetal|foetal|embryo|embryonic)\b/i.test(image)) missing.push('unborn');
  if (/\bold\b/i.test(words) && !/\b(?:old|older|aged|elder|elderly)\b/i.test(image)) missing.push('old age');
  if (!/\b(?:dead|death|departed|deceased|grave|shroud|tomb|funeral|lifeless)\b/i.test(image)) missing.push('death');
  return missing.length ? 'Show distinct visual evidence of ' + missing.join(' and ') + ' alongside the other stages. A child and elder alone omit the endpoints.' : '';
}

const layered = /\b(?:double[- ]exposure|superimpos\w*|overlaid silhouette)\b/i;
const duplicate = 'A layered image risks duplicating one person. Stage a single physical subject at the imagined destination, using a visual echo of the origin.';
const ageArc = /\b(?:life.stage silhouettes|life.s ages|every age|all ages of|arc of (?:ages|age silhouettes))\b/i;
const pullback = /\b(?:pull(?:s|ing)? (?:back|out)|widen(?:s|ing)? (?:from|to))\b/i;

export function sequenceRisks(b: VisualBeat, words: string, previous?: VisualBeat) {
  const image = [b.image, b.mustShow, ...b.requiredElements ?? []].join(' ');
  const risks = [missingStages(words, image)];
  if (layered.test(image) && b.references.some(id => id.startsWith('C'))) risks.push(duplicate);
  if (vessel.test(image) && shoreline.test(image) && !landing.test(image))
    risks.push('Keep open water outside the vessel. Drop the shore sheet and all beach details.');
  if (previous && ageArc.test(image) && previous.references.some(id => id.startsWith('C') && !b.references.includes(id)))
    risks.push('Retain the preceding visible age variants with their separate IDs if the full lifespan remains in frame.');
  return risks.filter(Boolean);
}

// Resolve sheet selection before the writer is required to use every ID. Never
// transfer objects across a cut, a change of place or a user-edited composition.
export function reconcileSheets(beats: VisualBeat[], assets: VisualAsset[]) {
  const byId = new Map(assets.map(a => [a.id, a]));
  const result = beats.map(b => ({ ...b, references: [...b.references] }));
  for (const [i, b] of result.entries()) {
    if (b.reveal) continue;
    const image = [b.image, b.mustShow, ...b.requiredElements ?? []].join(' ');
    if (vessel.test(image) && b.temporalMode !== 'comparison') {
      const remove = b.references.filter(id => byId.has(id) && wrongCoast(byId.get(id)!, image));
      if (remove.length) {
        b.references = b.references.filter(id => !remove.includes(id));
        b.essentialRefs = b.essentialRefs?.filter(id => !remove.includes(id));
        const water = (s: string) => s.replace(/\b(?:open )?ocean shore\b|\bshoreline\b|\bbeach\b/gi, 'open water')
          .replace(/\bcoastal daylight\b/gi, 'daylight');
        b.image = water(b.image);
        b.connection = water(b.connection);
        if (b.visualClaim) b.visualClaim = water(b.visualClaim);
        b.mustShow = water(b.mustShow);
        b.requiredElements = b.requiredElements?.map(water);
        if (b.visualEvidence) b.visualEvidence = water(b.visualEvidence);
      }
    }
    const prev = beats[i - 1];
    if (!prev || prev.reveal || b.boundary !== 'continue') continue;
    const add = (id: string) => {
      if (!b.references.includes(id)) b.references.push(id);
      b.essentialRefs = [...new Set([...b.essentialRefs ?? [], id])];
    };
    if (ageArc.test(image)) {
      const identities = new Set(b.references.map(id => byId.get(id)?.identity).filter(Boolean));
      for (const id of prev.references) {
        const a = byId.get(id);
        if (a?.kind === 'character' && a.ageStage && a.identity && identities.has(a.identity)) add(id);
      }
    }
    if (!/\b(?:same|unchanged|identical|still in place)\b/i.test(image) || /\b(?:removed|cleared|put away|gone|missing)\b/i.test(image)) continue;
    const next = beats[i + 1];
    if (!next || next.reveal || next.boundary !== 'continue') continue;
    const prior = beats[i - 2];
    const nearby = prior && !prior.reveal && prev.boundary === 'continue' &&
      prior.references.some(id => id.startsWith('L') && prev.references.includes(id) && b.references.includes(id) && next.references.includes(id))
      ? [...prev.references, ...prior.references] : prev.references;
    const shared = nearby.filter(id => next.references.includes(id));
    if (!shared.some(id => id.startsWith('L') && b.references.includes(id))) continue;
    for (const id of shared) if (id.startsWith('O') && byId.has(id) && !b.references.includes(id)) {
      add(id);
      b.image += ' Keep ' + byId.get(id)!.name + ' in its preceding position and state.';
    }
  }
  return result;
}

export function motionRisks(c: ClipRecord) {
  const risks: string[] = [];
  if (!c.shot || c.shot.splitRole || c.partTotal > 1) return risks;
  const first = c.prompt || '';
  const frame = c.framePrompt || '';
  // Count only visible variants, never the entire library or a later shot.
  const evidence = (text: string) => [text, ...c.shot!.references.filter(a =>
    a.kind === 'character' && text.includes('{' + a.id + '}')).map(a => a.ageStage)].join(' ');
  const gap = missingStages(c.narration, evidence(first));
  const secondGap = c.secondPrompt && missingStages(c.narration, evidence(c.secondPrompt));
  if (gap && (!c.secondPrompt || secondGap)) risks.push(gap);
  for (const text of [first, frame, c.secondPrompt || '']) {
    if (vessel.test(text) && /\b(?:wet|damp|dry|beach|tan) sand\b/i.test(text) && !landing.test(text))
      risks.push('Remove sand beside the moving hull. Keep water against the planks.');
    if (layered.test(text) && c.shot.references.some(a => a.kind === 'character' && text.includes('{' + a.id + '}')) &&
        /\b(?:sits|seated|sitting)\b/i.test(text) && /\b(?:stands|standing)\b/i.test(text)) risks.push(duplicate);
  }
  if (pullback.test(first) && /\breveal(?:s|ing)?\b/i.test(first)) {
    const destination = first.split(/\breveal(?:s|ing)?\b/i).slice(1).join(' ');
    const alreadyVisible = frame.match(/\b(?:bookshel(?:f|ves)|bookcase|skyline|audience|mountain range|crowd|cityscape)\b/gi)
      ?.find(noun => destination.toLowerCase().includes(noun.toLowerCase()));
    if (alreadyVisible) risks.push('The opening already shows the ' + alreadyVisible + '. Begin tight on the preceding foreground detail and reveal the background during the pullback.');
  }
  return [...new Set(risks)];
}
