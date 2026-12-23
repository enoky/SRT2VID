import { wrongCoast } from './staging';
import type { ClipRecord, NarrativeDraft, StoryFinding, StyleSettings, VisualAsset, VisualBeat } from '../types';
import { DEFAULT_CHANNEL_BRIEF, DEFAULT_STYLE_SETTINGS, REF2VA_MAX_IMAGES } from '../constants';

export function artStyle(style: StyleSettings) {
  const art = 'Fantasy-realism anime, natural proportions, clean thin ink lines, crisp cel shading, detailed hand-painted backgrounds, rich softened colours and clear silhouettes';
  return {
    ...style,
    look: style.look === DEFAULT_STYLE_SETTINGS.look ? art : style.look,
    line: style.line === DEFAULT_STYLE_SETTINGS.line ? art : style.line,
    channelBrief: style.channelBrief === DEFAULT_CHANNEL_BRIEF
      ? 'Make the subject accessible to a mature audience through specific, uncluttered images. Keep the illustration technique consistent. Let each passage determine light, colour and camera distance.'
      : style.channelBrief,
  };
}

export function finding(b: VisualBeat, category: StoryFinding['category'], reason: string,
  correction: string, severity: StoryFinding['severity'] = 'blocking'): StoryFinding {
  return { cue: b.cue, category, severity, reason, correction, preserve: b.meaning };
}

export function conceptChecks(b: VisualBeat) {
  const result: StoryFinding[] = [];
  if (b.temporalMode === 'simultaneous' && b.reveal) {
    result.push(finding(b, 'timing', 'A simultaneous event is split in time.', 'Stage the elements together.'));
  }
  if (b.temporalMode === 'sequence' && !b.reveal && /\b(?:simultaneously|side by side|at once|together in one)\b/i.test(b.image)) {
    result.push(finding(b, 'timing', 'Ordered events share a single instant.', 'Give the second event a quoted reveal anchor.'));
  }
  if (b.depictionMode === 'reaction' && b.requiredElements?.length && !b.visualEvidence?.trim()) {
    result.push(finding(b, 'meaning', 'Reaction lacks visual evidence.', 'Show the relationship through an action or physical analogy.', 'major'));
  }
  if (b.reveal && b.temporalMode && (!b.before?.trim() || !b.after?.trim())) {
    result.push(finding(b, 'timing', 'A reveal lacks a composition for each side.', 'Specify distinct opening and destination images.'));
  }
  if ([...b.essentialRefs ?? [], ...b.beforeRefs ?? [], ...b.afterRefs ?? []].some(id => !b.references.includes(id)) ||
      (b.reveal && b.beforeRefs && b.afterRefs && b.references.some(id => !b.beforeRefs!.includes(id) && !b.afterRefs!.includes(id)))) {
    result.push(finding(b, 'identity', 'Reference roles disagree with the selected IDs.', 'Assign every visible reference to its shot.'));
  }
  if (new Set(b.essentialRefs).size >= REF2VA_MAX_IMAGES && !b.reveal) {
    result.push(finding(b, 'identity', 'Too many indispensable references.', 'Simplify the staging or separate the images.'));
  }
  return result;
}

// Candidates for the global critic, never automatic instructions to vary a deliberate hold.
export function repetition(beats: VisualBeat[]) {
  const flags: StoryFinding[] = [];
  const lights = new Map<string, VisualBeat[]>();
  const normalize = (s: string) => s.toLowerCase().trim();
  const key = (b: VisualBeat) => b.signature && [b.signature.subject, b.signature.environment,
    b.signature.action, b.signature.framing].map(normalize).join('|');
  beats.forEach((b, i) => {
    if (!b.signature) return;
    const light = normalize(b.signature.lighting);
    if (light) {
      if (!lights.has(light)) lights.set(light, []);
      lights.get(light)!.push(b);
    }
    if (i >= 2 && key(b) === key(beats[i - 1]) && key(b) === key(beats[i - 2])) {
      flags.push(finding(b, 'variety', 'Three consecutive compositions match.', 'Check whether the hold adds meaning.', 'advisory'));
    }
  });
  for (const [name, group] of lights) {
    if (beats.length >= 12 && group.length > beats.length * 0.6) {
      flags.push(finding(group[0], 'lighting', name + ' dominates ' + group.length + ' cues.', 'Check against the emotional arc.', 'advisory'));
    }
  }
  return flags;
}

export function storyDigest(plan: NarrativeDraft, narration: Map<number, string>, groups: number[][], risks: number[], budget = 180000) {
  const highlights = new Set(risks);
  const rows = plan.beats.map(b => [b.cue, narration.get(b.cue), b.visualClaim, b.image, b.visualEvidence,
    b.requiredElements, b.temporalMode, b.depictionMode, b.references, b.reveal, b.signature, b.motif, b.emotionalIntent,
    b.before, b.after, b.beforeRefs, b.afterRefs]);
  const outline = plan.outline;
  const full = JSON.stringify({ outline, groups, rows, candidates: repetition(plan.beats) });
  if (full.length <= budget) return full;
  const passages = outline.passages.map(p => [p.first, p.last, p.purpose.slice(0, 100), p.essential.slice(0, 120)]);
  const selected = rows.filter(row => highlights.has(Number(row[0])));
  const compact = { arc: outline.arc.slice(0, 1200), passages, candidates: repetition(plan.beats).slice(0, 24) };
  const remaining = budget - JSON.stringify(compact).length - 200;
  const excerpt = (items: unknown[][], size: number) => items.map(row =>
    [row[0], String(row[1]).slice(0, size), String(row[3]).slice(0, size), row[6], row[8]]);
  const detailed = excerpt(selected, 240);
  const samples = rows.filter(row => !highlights.has(Number(row[0])));
  const stride = Math.max(1, Math.ceil(samples.length * 500 / Math.max(1, remaining - JSON.stringify(detailed).length)));
  const result = JSON.stringify({ ...compact, risks: detailed, samples: excerpt(samples.filter((_, i) => !(i % stride)), 160) });
  if (result.length <= budget) return result;
  const brief = JSON.stringify({ ...compact, risks: excerpt(selected, 60) });
  if (brief.length > budget) throw new Error('The story review exceeds the context budget. Split the script into shorter chapters.');
  return brief;
}

export function chooseAssets(beats: VisualBeat[], library: VisualAsset[]) {
  const wanted = new Set(beats.flatMap(b => b.references));
  const essential = new Set(beats.flatMap(b => b.essentialRefs ?? []));
  const priority = (a: VisualAsset) => (essential.has(a.id) ? 0 : 3) + ['character', 'object', 'location'].indexOf(a.kind);
  const choices = library.filter(a => wanted.has(a.id)).sort((a, b) => priority(a) - priority(b));
  const remaining = choices.slice(REF2VA_MAX_IMAGES - 1);
  return { references: choices.slice(0, REF2VA_MAX_IMAGES - 1), remaining,
    overflow: remaining.some(a => essential.has(a.id)) };
}

const posture = (text: string) => /\b(seated|sits?|sitting)\b/i.test(text) ? 'seated' :
  /\b(stands?|standing)\b/i.test(text) ? 'standing' : '';
const crowd = (text: string) => /\b(three figures|three ages|flanked|child self|elderly self|side by side)\b/i.test(text);
export function carryConflict(prev: ClipRecord | undefined, current: ClipRecord) {
  if (current.shot?.continuity !== 'continue') return '';
  if (!prev?.shot || prev.shot.cut) return 'No compatible preceding opening picture.';
  const last = prev.framePrompt || '', next = current.framePrompt || '';
  const visible = (c: ClipRecord) => c.shot!.references.filter(a => a.kind !== 'object' &&
    c.framePrompt?.includes('{' + a.id + '}')).map(a => a.id).sort().join(',');
  if (visible(prev) !== visible(current) || crowd(last) !== crowd(next)) return 'Visible cast or place changed.';
  if (posture(last) && posture(next) && posture(last) !== posture(next)) return 'Opening poses differ.';
  if (current.shot.semantic && (current.source === 'manual' || prev.source === 'manual')) return 'An edited shot needs fresh staging.';
  if (prev.states || current.states) {
    if (!prev.states?.unchanged || !prev.states.ending || !current.states?.opening || prev.states.ending.trim().toLowerCase() !== current.states.opening.trim().toLowerCase())
      return 'The preceding opening picture does not establish the required physical state.';
  } else if (current.shot.semantic && last !== next) return 'Physical continuity is unverified.';
  return '';
}

export function referenceProblems(c: ClipRecord) {
  const conflicts: string[] = [];
  if (!c.shot) return conflicts;
  for (const text of [c.framePrompt, c.prompt, c.secondPrompt]) {
    if (!text) continue;
    for (const a of c.shot.references) {
      const token = '{' + a.id + '}';
      if (!text.includes(token)) continue;
      if (wrongCoast(a, text)) {
        conflicts.push('Open water conflicts with the shoreline sheet ' + a.id + '. Choose open ocean or omit the location sheet.');
      }
      if (a.kind !== 'character') continue;
      if (/\b(?:unborn|prenatal)\b/i.test(text) && /\b(?:departed|deceased|elderly|elder)\b/i.test(text) &&
          /\b(?:ages|selves|silhouettes|incarnations)\b/i.test(text) &&
          c.shot.references.filter(r => r.kind === 'character' && text.includes('{' + r.id + '}')).length === 1) {
        conflicts.push('Use distinct age references for ' + a.id + '.');
      }
      const stages = new Set<string>();
      if (c.shot.references.filter(r => r.kind === 'character').length === 1 &&
          /\b(?:child self|childhood self|small child)\b/i.test(text) && /\b(?:elderly self|elderly man|elderly woman|elderly figure)\b/i.test(text)) {
        conflicts.push('Use distinct age references for ' + a.id + '.');
      }
      for (const part of text.split(token).slice(0, -1)) {
        const clause = part.split(/[.!?]/).at(-1)!.slice(-55);
        if (/\b(child|childhood|little) (?:version of |self of )?$/i.test(clause)) stages.add('child');
        if (/\b(elderly|older|aged) (?:version of |self of )?$/i.test(clause)) stages.add('elder');
        if (/\b(?:young )?adult $/i.test(clause)) stages.add('adult');
      }
      if (stages.size > 1 || (stages.has('child') && /adult|twenties|thirties/i.test(a.ageStage || a.description)) ||
          (stages.has('elder') && /young|twenties|thirties/i.test(a.ageStage || a.description))) {
        conflicts.push('Use distinct age references for ' + a.id + '.');
      }
    }
  }
  return [...new Set(conflicts)];
}
