import { SYSTEM_IMAGES, SYSTEM_LOOK, SYSTEM_SCENES, SYSTEM_SHOTS } from '../constants';
import type {
  AskJsonFn,
  ClipRecord,
  ModelSettings,
  RunRecord,
  SrtCue,
  Treatment,
  TreatmentCharacter,
  TreatmentLocation,
  TreatmentLook,
  TreatmentScene,
} from '../types';
import {
  analyzeVisualVariety,
  checkSceneClips,
  overlayRunVarietyIssues,
  targetWords,
} from '../utils/checker';
import { buildClipRecordsFromCut, planCut } from '../utils/cut';
import {
  buildCastBlock,
  buildCreativeDirectionBlock,
  buildWhereaboutsBlock,
  buildSceneUserMessage,
  getStoryCues,
  groupClipsByScene,
  normalizeCharacterKind,
  normalizeLocationKind,
  poseTagWarnings,
  reconcileSceneCast,
  repeatedImageRuns,
  repairScenes,
  resolveCreativeDirection,
  sceneSettingIds,
  shotsAlreadyShown,
  withFirstNamedCues,
  type PlacedImages,
  type RawSceneInput,
} from '../utils/treatment';
import { isAbortError, SpendingCapError } from './geminiClient';

export async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal
): Promise<{ stoppedByCap: boolean; aborted: boolean }> {
  const limit = Math.max(1, Math.min(16, Math.floor(concurrency || 4)));
  let nextIndex = 0;
  let stoppedByCap = false;
  let aborted = false;

  async function runner() {
    while (true) {
      if (signal?.aborted) {
        aborted = true;
        return;
      }
      if (stoppedByCap) return;
      const idx = nextIndex++;
      if (idx >= items.length) return;
      try {
        await worker(items[idx], idx);
      } catch (err: unknown) {
        if (err instanceof SpendingCapError) {
          stoppedByCap = true;
          return;
        }
        if (isAbortError(err) || signal?.aborted) {
          aborted = true;
          return;
        }
        throw err;
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runner());
  await Promise.all(workers);
  return { stoppedByCap, aborted };
}

interface LookResponse {
  title?: string;
  look?: Partial<TreatmentLook>;
  characters?: Array<{
    id?: string;
    name?: string;
    kind?: string;
    lines?: string;
    tag?: string;
    appearance?: string;
  }>;
  locations?: Array<{
    id?: string;
    kind?: string;
    name?: string;
    description?: string;
  }>;
}

interface ImagesResponse {
  images?: Array<{ cue?: number | string; image?: string }>;
}

interface ScenesResponse {
  scenes?: RawSceneInput[];
}

interface ShotsResponse {
  shots?: Array<{ clip?: number | string; prompt?: string }>;
}

export interface WriteTreatmentResult {
  treatment: Treatment;
  clips: ClipRecord[];
  cutSummary: RunRecord['cutSummary'];
  recutHappened: boolean;
}

/** The most story cues one treatment call plans; a longer narration is split into balanced chunks. */
export const TREATMENT_CHUNK_MAX = 120;
/** Narration lines and images from before a chunk that its images call sees, for context. */
const STORY_CONTEXT_LINES = 30;
const STORY_CONTEXT_IMAGES = 5;

/**
 * Splits items into the fewest chunks of at most max, as even as can be: 110 stays one chunk, 130 is
 * 65 + 65 (never 120 + 10, which would leave a short tail planned with almost no story around it).
 */
export function balancedChunks<T>(items: T[], max: number): T[][] {
  if (items.length === 0) return [];
  const count = Math.ceil(items.length / Math.max(1, max));
  const base = Math.floor(items.length / count);
  const extra = items.length % count;
  const chunks: T[][] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const size = base + (i < extra ? 1 : 0);
    chunks.push(items.slice(at, at + size));
    at += size;
  }
  return chunks;
}

export async function runWriteTreatment(params: {
  run: RunRecord;
  clips: ClipRecord[];
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  onProgress?: (detail: string) => void;
  signal?: AbortSignal;
}): Promise<WriteTreatmentResult> {
  const { run, clips, modelSettings, askJson, onLog, onProgress, signal } = params;
  const storyCues = getStoryCues(run.cues, run.brandingApplied, run.introCueEnd, run.outroCueStart);

  if (storyCues.length === 0) {
    throw new Error('There are no story cues to plan. Check your SRT file or branding line counts.');
  }

  // Stage 6a: The Look
  onProgress?.('Planning the look, cast, and locations…');
  const direction = resolveCreativeDirection(run.style);
  const directionBlock = buildCreativeDirectionBlock(direction);
  const numberedNarration = storyCues.map((c) => `[${c.number}] ${c.text}`).join('\n');
  let lookUser = `${directionBlock}\n\nThe narration, ${storyCues.length} cues, numbered:\n\n${numberedNarration}\n\nWrite the look, characters and locations now.`;
  const fixedLook = run.style.look.trim();
  if (fixedLook) {
    lookUser += `\n\nTHE STYLE IS FIXED: ${fixedLook}. Use it as look.style, choose the palette, camera, light and texture to suit it, and design characters and locations that read clearly in this style.`;
  }

  const lookRaw = await askJson<LookResponse>(SYSTEM_LOOK, lookUser, 'look', {
    maxOutputTokens: 24000,
    temperature: 0.7,
    thinking: modelSettings.treatmentThinking,
    label: 'The look',
    signal,
  });

  const look: TreatmentLook = {
    style: fixedLook || lookRaw.look?.style?.trim() || 'Muted atmospheric documentary visual style.',
    palette: lookRaw.look?.palette?.trim() || 'Muted slate, ochre, deep indigo, warm candlelight gold.',
    camera: lookRaw.look?.camera?.trim() || 'Measured medium and close compositions with deliberate single camera moves.',
    light: lookRaw.look?.light?.trim() || 'Chiaroscuro practical candlelight and cool moonlight.',
    texture: lookRaw.look?.texture?.trim() || 'Soft grain and hand-finished tonal shading.',
  };

  const draftCharacters: TreatmentCharacter[] = (lookRaw.characters || []).map((c, idx) => {
    const kind = normalizeCharacterKind(c.kind);
    return {
      id: (c.id || `C${idx + 1}`).trim(),
      name: (c.name || `Character ${idx + 1}`).trim(),
      kind,
      ...(kind === 'example' && c.lines ? { lines: String(c.lines).trim() } : {}),
      tag: (c.tag || c.name || `figure ${idx + 1}`).trim(),
      appearance: (c.appearance || '').trim(),
    };
  });
  // Characters the narration introduces by name stay off screen until that line.
  const characters = withFirstNamedCues(
    draftCharacters,
    storyCues.map((c) => ({ number: c.number, text: c.text }))
  );

  const locations: TreatmentLocation[] = (lookRaw.locations || []).map((l, idx) => ({
    id: (l.id || `L${idx + 1}`).trim(),
    name: (l.name || `Location ${idx + 1}`).trim(),
    description: (l.description || '').trim(),
    ...(normalizeLocationKind(l.kind) ? { kind: normalizeLocationKind(l.kind) } : {}),
  }));

  const fallbackLocation = locations[0]?.id || 'L1';
  const castBlock = buildCastBlock(look, characters, locations);
  onLog('info', 'look written');
  for (const warning of poseTagWarnings(characters)) onLog('warn', warning);

  // Stage 6b: Chunks of story cues. Images go in order, each chunk told where the last left the story;
  // scenes then run in parallel, since every image is known by then.
  const chunks = balancedChunks(storyCues, TREATMENT_CHUNK_MAX);
  const imagesByCue: Record<number, string> = {};
  const scenesByChunk: TreatmentScene[][] = Array.from({ length: chunks.length }, () => []);
  const placed = (): PlacedImages => ({ images: { ...imagesByCue }, locations, characters, look, scenes: [] });
  const storySoFar = (chunkIdx: number): string => {
    if (chunkIdx === 0) return '';
    const firstNum = chunks[chunkIdx][0].number;
    const before = storyCues.filter((c) => c.number < firstNum);
    const narration = before
      .slice(-STORY_CONTEXT_LINES)
      .map((c) => `[${c.number}] ${c.text}`)
      .join('\n');
    const images = before
      .filter((c) => imagesByCue[c.number])
      .slice(-STORY_CONTEXT_IMAGES)
      .map((c) => `[${c.number}] ${imagesByCue[c.number]}`)
      .join('\n');
    const whereabouts = buildWhereaboutsBlock(placed(), firstNum);
    return [
      `THE STORY SO FAR (the narration just before this stretch, for context only):\n${narration}`,
      images ? `THE LAST IMAGES BEFORE THIS STRETCH:\n${images}` : '',
      whereabouts,
    ]
      .filter(Boolean)
      .join('\n\n') + '\n\n';
  };

  let completedImages = 0;
  const imagesResult = await runPool(
    chunks,
    1,
    async (chunk, chunkIdx) => {
      const firstNum = chunk[0].number;
      const lastNum = chunk[chunk.length - 1].number;
      const linesBlock = chunk.map((c) => `[${c.number}] ${c.text}`).join('\n');
      const imagesUser = `${directionBlock}\n\n${castBlock}\n\n${storySoFar(chunkIdx)}THE LINES (${firstNum} to ${lastNum}):\n${linesBlock}\n\nGive every line from ${firstNum} to ${lastNum} its image now.`;

      const imgRes = await askJson<ImagesResponse>(SYSTEM_IMAGES, imagesUser, 'images', {
        maxOutputTokens: 24000,
        temperature: 0.7,
        thinking: modelSettings.treatmentThinking,
        label: `Line images (chunk ${chunkIdx + 1}/${chunks.length})`,
        signal,
      });

      const chunkCueSet = new Set(chunk.map((c) => c.number));
      for (const entry of imgRes.images || []) {
        const cueNum =
          typeof entry.cue === 'number' ? Math.trunc(entry.cue) : parseInt(String(entry.cue), 10);
        const imgText = (entry.image || '').replace(/\s+/g, ' ').trim();
        if (chunkCueSet.has(cueNum) && imgText) imagesByCue[cueNum] = imgText;
      }
      completedImages++;
      onLog('info', `images: chunk ${completedImages} of ${chunks.length}`);
      onProgress?.(`Line images planned: chunk ${completedImages} of ${chunks.length}`);
    },
    signal
  );

  // Lines whose images show the same people in the same place over and over get new images, once.
  const varyResult =
    imagesResult.aborted || imagesResult.stoppedByCap
      ? imagesResult
      : await runPool(
          [0],
          1,
          async () => {
            const runs = repeatedImageRuns(placed());
            if (runs.length === 0) return;
            const cueText = new Map(storyCues.map((c) => [c.number, c.text]));
            const groups = runs.map((r) => {
              const lines = [];
              for (let cue = r.first; cue <= r.last; cue++) {
                const keep = cue === r.first ? ' (keep)' : '';
                lines.push(`[${cue}] ${cueText.get(cue) ?? ''}\n     image${keep}: ${imagesByCue[cue] ?? ''}`);
              }
              return `Lines ${r.first} to ${r.last} (${r.characterIds.join(', ')}${r.locationId ? ` in ${r.locationId}` : ''}):\n${lines.join('\n')}`;
            });
            const varyUser = `${directionBlock}\n\n${castBlock}\n\nREPEATED IMAGES: in each group below, more than two lines in a row show the same people in the same place, so their clips would look the same. Keep each group's first image. Give every other line a new image that looks clearly different: another scale (the hands alone, the object they hold, the place without them, a wide of the whole room), that line's own claim, or an everyday echo of it. Keep the people where the story has them and keep the narration's exact details.\n\n${groups.join('\n\n')}\n\nGive a new image for every line not marked (keep), and only for those.`;
            const fixable = new Set(runs.flatMap((r) => Array.from({ length: r.last - r.first }, (_, i) => r.first + 1 + i)));
            let res: ImagesResponse;
            try {
              res = await askJson<ImagesResponse>(SYSTEM_IMAGES, varyUser, 'images', {
                maxOutputTokens: 12000,
                temperature: 0.7,
                thinking: modelSettings.treatmentThinking,
                label: 'Line images (varying repeats)',
                signal,
              });
            } catch (err: unknown) {
              if (err instanceof SpendingCapError || isAbortError(err) || signal?.aborted) throw err;
              onLog('warn', `Could not vary the repeated images, so they stay as planned: ${err instanceof Error ? err.message : String(err)}`);
              return;
            }
            let changed = 0;
            for (const entry of res.images || []) {
              const cueNum = typeof entry.cue === 'number' ? Math.trunc(entry.cue) : parseInt(String(entry.cue), 10);
              const imgText = (entry.image || '').replace(/\s+/g, ' ').trim();
              if (fixable.has(cueNum) && imgText) {
                imagesByCue[cueNum] = imgText;
                changed++;
              }
            }
            onLog('info', `images: varied ${changed} repeated image${changed === 1 ? '' : 's'} in ${runs.length} stretch${runs.length === 1 ? '' : 'es'} (lines ${runs.map((r) => `${r.first}-${r.last}`).join(', ')})`);
          },
          signal
        );

  let completedChunks = 0;
  const poolResult =
    varyResult.aborted || varyResult.stoppedByCap
      ? varyResult
      : await runPool(
          chunks,
          modelSettings.concurrency,
          async (chunk, chunkIdx) => {
            const firstNum = chunk[0].number;
            const lastNum = chunk[chunk.length - 1].number;
            const prevCue = chunkIdx > 0 ? chunks[chunkIdx - 1][chunks[chunkIdx - 1].length - 1] : null;
            const prevLine = prevCue ? `The narration just before this stretch ends: ${prevCue.text}\n\n` : '';
            const whereabouts = chunkIdx > 0 ? buildWhereaboutsBlock(placed(), firstNum) : '';
            const cuesWithImages = chunk
              .map((c) => {
                const img = imagesByCue[c.number];
                return img ? `[${c.number}] ${c.text}\n     image: ${img}` : `[${c.number}] ${c.text}`;
              })
              .join('\n');

            const scenesUser = `${directionBlock}\n\n${castBlock}\n\n${prevLine}${whereabouts ? `${whereabouts}\n\n` : ''}THE CUES TO DIVIDE (${firstNum} to ${lastNum}):\n${cuesWithImages}\n\nDivide cues ${firstNum} to ${lastNum} into scenes now.`;

            const sceneRes = await askJson<ScenesResponse>(SYSTEM_SCENES, scenesUser, 'scenes', {
              maxOutputTokens: 24000,
              temperature: 0.7,
              thinking: modelSettings.treatmentThinking,
              label: `Scenes (chunk ${chunkIdx + 1}/${chunks.length})`,
              signal,
            });

            scenesByChunk[chunkIdx] = repairScenes(sceneRes.scenes || [], firstNum, lastNum, fallbackLocation);

            completedChunks++;
            onLog('info', `scenes: chunk ${completedChunks} of ${chunks.length}`);
            onProgress?.(`Scenes planned: chunk ${completedChunks} of ${chunks.length}`);
          },
          signal
        );

  if (poolResult.aborted) {
    throw new Error('Treatment writing was stopped before all chunks finished.');
  }
  if (poolResult.stoppedByCap) {
    throw new SpendingCapError(
      'Treatment writing paused because the spending cap was reached.'
    );
  }

  // Scenes keep the people they were built around; an example cast outside its lines gets wider lines.
  const cast = reconcileSceneCast(scenesByChunk.flat(), characters);
  for (const note of cast.notes) onLog('info', note);
  const allScenes = cast.scenes;

  const treatment: Treatment = {
    title: (lookRaw.title || run.name || 'Untitled Documentary').trim(),
    look,
    characters: cast.characters,
    locations,
    scenes: allScenes,
    images: imagesByCue,
    styleFixed: fixedLook,
    sound: run.style.sound,
    direction,
  };

  // Re-cut after treatment ONLY if no story clip has a prompt yet
  const recut = maybeRecutForTreatment(run, clips, treatment, onLog);

  return {
    treatment,
    clips: recut.clips,
    cutSummary: recut.cutSummary,
    recutHappened: recut.recutHappened,
  };
}

export function maybeRecutForTreatment(
  run: RunRecord,
  clips: ClipRecord[],
  treatment: Treatment,
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void
): { clips: ClipRecord[]; cutSummary: RunRecord['cutSummary']; recutHappened: boolean } {
  const anyStoryClipHasPrompt = clips.some(
    (c) => c.source !== 'brand' && c.prompt.trim().length > 0
  );
  if (anyStoryClipHasPrompt) {
    // Attach scene numbers without changing cut boundaries
    const updated = assignSceneNumbers(clips, treatment.scenes);
    return { clips: updated, cutSummary: run.cutSummary, recutHappened: false };
  }

  const oldCount = clips.length;
  const sceneStarts = treatment.scenes.map((s) => s.first_cue);
  const newCut = planCut(run.cues, run.cutSettings, run.branding, sceneStarts);
  const newClips = assignSceneNumbers(
    buildClipRecordsFromCut(run.id, newCut, clips),
    treatment.scenes
  );
  onLog?.(
    'info',
    `Cut redone so no clip spans two scenes: ${oldCount} clips became ${newClips.length}`
  );
  return {
    clips: newClips,
    cutSummary: newCut.summary,
    recutHappened: true,
  };
}

export function assignSceneNumbers(
  clips: ClipRecord[],
  scenes: TreatmentScene[]
): ClipRecord[] {
  return clips.map((clip) => {
    if (clip.source === 'brand') {
      return { ...clip, sceneNumber: undefined };
    }
    const scene =
      scenes.find((s) => clip.firstCue >= s.first_cue && clip.firstCue <= s.last_cue) ||
      scenes[scenes.length - 1];
    return { ...clip, sceneNumber: scene?.number };
  });
}

/**
 * The treatment with each character's first-named line worked out from the clips' narration, for
 * treatments saved before that was recorded or edited by hand.
 */
export function withIntroductions(treatment: Treatment, clips: ClipRecord[]): Treatment {
  const lines = clips
    .filter((c) => c.source !== 'brand')
    .map((c) => ({ number: c.firstCue, text: c.narration }));
  return { ...treatment, characters: withFirstNamedCues(treatment.characters, lines) };
}

export function recheckAllClips(clips: ClipRecord[], treatment: Treatment | null): ClipRecord[] {
  const styleFixed = treatment?.styleFixed ?? '';
  const scenes = treatment?.scenes ?? [];
  const characters = treatment?.characters ?? [];

  if (scenes.length === 0) {
    const map = checkSceneClips(clips, styleFixed, characters);
    return overlayRunVarietyIssues(
      clips.map((c) => ({
        ...c,
        issues: c.source === 'brand' ? [] : map.get(c.index) ?? [],
      }))
    );
  }

  const byScene = groupClipsByScene(clips, scenes);
  const issueMap = new Map<number, ClipRecord['issues']>();
  for (const sceneClips of byScene.values()) {
    const checked = checkSceneClips(sceneClips, styleFixed, characters);
    for (const [clipIdx, list] of checked.entries()) {
      issueMap.set(clipIdx, list);
    }
  }

  return overlayRunVarietyIssues(
    clips.map((c) => ({
      ...c,
      issues: c.source === 'brand' ? [] : issueMap.get(c.index) ?? [],
    }))
  );
}

export async function runWritePrompts(params: {
  clips: ClipRecord[];
  treatment: Treatment;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onSceneComplete: (updatedSceneClips: ClipRecord[], scenesDone: number, scenesTotal: number) => void;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  /** Clips are rendered from reference pictures of the cast (the Ref2VA storyboard). */
  appearanceFromReferences?: boolean;
}): Promise<{ clips: ClipRecord[]; stoppedByCap: boolean; aborted: boolean }> {
  const { modelSettings, askJson, onSceneComplete, onLog, signal, appearanceFromReferences } = params;
  const treatment = withIntroductions(params.treatment, params.clips);
  const workingClips = assignSceneNumbers(
    params.clips.map((c) => ({ ...c })),
    treatment.scenes
  );
  const byScene = groupClipsByScene(workingClips, treatment.scenes);

  // Only scenes that still have at least one non-branded, non-manual clip without a prompt
  const scenesToProcess = treatment.scenes.filter((sc) => {
    const scClips = byScene.get(sc.number) || [];
    return scClips.some(
      (c) => c.source !== 'brand' && c.source !== 'manual' && !c.prompt.trim()
    );
  });

  const totalScenes = treatment.scenes.length;
  let scenesDone = totalScenes - scenesToProcess.length;

  if (scenesToProcess.length === 0) {
    onLog('info', 'All scenes already have prompts. Nothing new to write.');
    return { clips: workingClips, stoppedByCap: false, aborted: false };
  }

  const clipIndexMap = new Map<number, number>();
  workingClips.forEach((c, idx) => clipIndexMap.set(c.index, idx));

  const direction = resolveCreativeDirection(treatment.direction);
  const openingHookClipIndices = new Set<number>();
  if (direction.hookBoost) {
    let hookSeconds = 0;
    for (const clip of workingClips) {
      if (clip.source === 'brand') continue;
      if (openingHookClipIndices.size >= 4 || hookSeconds >= 45) break;
      openingHookClipIndices.add(clip.index);
      hookSeconds += clip.actualSeconds;
    }
  }

  const poolRes = await runPool(
    scenesToProcess,
    modelSettings.concurrency,
    async (scene) => {
      if (signal?.aborted) return;

      const scIndex = treatment.scenes.findIndex((s) => s.number === scene.number);
      const prevScene = scIndex > 0 ? treatment.scenes[scIndex - 1] : undefined;
      const nextScene =
        scIndex >= 0 && scIndex < treatment.scenes.length - 1
          ? treatment.scenes[scIndex + 1]
          : undefined;

      const currentSceneClips = (byScene.get(scene.number) || []).map((c) => ({ ...c }));
      const clipsToAsk = currentSceneClips.filter(
        (c) => c.source !== 'brand' && c.source !== 'manual' && !c.prompt.trim()
      );
      if (clipsToAsk.length === 0) return;

      const askedSet = new Set(clipsToAsk.map((c) => c.index));
      const wordSum = clipsToAsk.reduce((sum, c) => sum + targetWords(c.actualSeconds), 0);
      const maxOutputTokens = 8000 + 4 * wordSum;

      const saturatedSoFar = analyzeVisualVariety(workingClips)
        .filter((m) => m.saturated)
        .map((m) => m.label);

      // What earlier scenes already showed in the places this scene is staged in.
      const alreadyShown = shotsAlreadyShown(
        treatment,
        workingClips,
        sceneSettingIds(treatment, scene, currentSceneClips),
        new Set(currentSceneClips.map((c) => c.index))
      );

      const userMessage = buildSceneUserMessage({
        appearanceFromReferences,
        treatment,
        scene,
        prevScene,
        nextScene,
        sceneClips: clipsToAsk,
        openingHookClipIndices,
        avoidMotifs: saturatedSoFar,
        alreadyShown,
      });

      try {
        const shotsRes = await askJson<ShotsResponse>(SYSTEM_SHOTS, userMessage, 'shots', {
          maxOutputTokens,
          temperature: 0.7,
          thinking: modelSettings.shotsThinking,
          label: `Scene ${scene.number} shots`,
          signal,
        });

        const returnedMap = new Map<number, string>();
        for (const item of shotsRes.shots || []) {
          const num =
            typeof item.clip === 'number'
              ? Math.trunc(item.clip)
              : parseInt(String(item.clip), 10);
          if (askedSet.has(num)) {
            returnedMap.set(num, (item.prompt || '').replace(/\s+/g, ' ').trim());
          }
        }

        for (const clip of currentSceneClips) {
          if (!askedSet.has(clip.index)) continue;
          const text = returnedMap.get(clip.index) ?? '';
          clip.prompt = text;
          clip.source = text ? 'ai' : 'pending';
          clip.status = text ? 'ready' : 'failed';
          clip.error = text ? undefined : 'Model omitted this clip from its response.';
          clip.rewritten = false;
        }

        // First check
        let checked = checkSceneClips(currentSceneClips, treatment.styleFixed, treatment.characters);
        for (const clip of currentSceneClips) {
          clip.issues = checked.get(clip.index) ?? [];
        }

        // Rewrite ONCE if any asked clip has errors
        const rewriteProblems = new Map<number, string[]>();
        for (const clip of currentSceneClips) {
          if (!askedSet.has(clip.index)) continue;
          const errs = clip.issues.filter((i) => i.severity === 'error');
          if (errs.length > 0) {
            rewriteProblems.set(
              clip.index,
              errs.map((e) => `${e.rule}: ${e.message}`)
            );
          }
        }

        if (rewriteProblems.size > 0 && !signal?.aborted) {
          onLog(
            'info',
            `Scene ${scene.number}: rewriting ${rewriteProblems.size} flagged clip${rewriteProblems.size === 1 ? '' : 's'} once…`
          );
          const rewriteWordSum = currentSceneClips
            .filter((c) => rewriteProblems.has(c.index))
            .reduce((sum, c) => sum + targetWords(c.actualSeconds), 0);
          const rewriteMaxTokens = 8000 + 4 * rewriteWordSum;

          const rewriteMsg = buildSceneUserMessage({
            appearanceFromReferences,
            treatment,
            scene,
            prevScene,
            nextScene,
            sceneClips: currentSceneClips,
            rewriteProblems,
            openingHookClipIndices,
            avoidMotifs: saturatedSoFar,
            alreadyShown,
          });

          try {
            const rewriteRes = await askJson<ShotsResponse>(SYSTEM_SHOTS, rewriteMsg, 'shots', {
              maxOutputTokens: rewriteMaxTokens,
              temperature: 0.7,
              thinking: modelSettings.shotsThinking,
              label: `Scene ${scene.number} rewrite`,
              signal,
            });

            const rewriteMap = new Map<number, string>();
            for (const item of rewriteRes.shots || []) {
              const num =
                typeof item.clip === 'number'
                  ? Math.trunc(item.clip)
                  : parseInt(String(item.clip), 10);
              if (rewriteProblems.has(num)) {
                rewriteMap.set(num, (item.prompt || '').replace(/\s+/g, ' ').trim());
              }
            }

            for (const clip of currentSceneClips) {
              if (!rewriteProblems.has(clip.index)) continue;
              const newPrompt = rewriteMap.get(clip.index);
              if (newPrompt) {
                clip.prompt = newPrompt;
                clip.source = 'ai';
                clip.status = 'ready';
                clip.error = undefined;
              }
              clip.rewritten = true;
            }

            // Re-check once after rewrite
            checked = checkSceneClips(currentSceneClips, treatment.styleFixed, treatment.characters);
            for (const clip of currentSceneClips) {
              clip.issues = checked.get(clip.index) ?? [];
            }
          } catch (rewriteErr: unknown) {
            if (rewriteErr instanceof SpendingCapError || isAbortError(rewriteErr)) {
              throw rewriteErr;
            }
            onLog(
              'warn',
              `Scene ${scene.number}: rewrite attempt failed (${rewriteErr instanceof Error ? rewriteErr.message : String(rewriteErr)}); keeping initial prompts.`
            );
          }
        }

        // Commit updated scene clips
        for (const updated of currentSceneClips) {
          const pos = clipIndexMap.get(updated.index);
          if (pos !== undefined) {
            workingClips[pos] = updated;
          }
        }

        scenesDone++;
        const remainingErrors = currentSceneClips.filter((c) =>
          c.issues.some((i) => i.severity === 'error')
        ).length;
        onLog(
          'info',
          `Scene ${scene.number} done (${clipsToAsk.length} clips${remainingErrors > 0 ? `, ${remainingErrors} with errors` : ''}).`
        );
        onSceneComplete(currentSceneClips, scenesDone, totalScenes);
      } catch (err: unknown) {
        if (err instanceof SpendingCapError || isAbortError(err)) {
          throw err;
        }
        // Never let one failed scene lose the rest of the run
        const friendly = err instanceof Error ? err.message : String(err);
        onLog('error', `Scene ${scene.number} failed: ${friendly}`);
        for (const clip of currentSceneClips) {
          if (!askedSet.has(clip.index)) continue;
          clip.status = 'failed';
          clip.error = friendly;
          const pos = clipIndexMap.get(clip.index);
          if (pos !== undefined) {
            workingClips[pos] = clip;
          }
        }
        onSceneComplete(currentSceneClips, scenesDone, totalScenes);
      }
    },
    signal
  );

  const finalizedClips = overlayRunVarietyIssues(workingClips);

  return {
    clips: finalizedClips,
    stoppedByCap: poolRes.stoppedByCap,
    aborted: poolRes.aborted,
  };
}

export async function runRegenerateSingleClip(params: {
  allClips: ClipRecord[];
  targetClipIndex: number;
  treatment: Treatment;
  modelSettings: ModelSettings;
  askJson: AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  signal?: AbortSignal;
  /** Clips are rendered from reference pictures of the cast (the Ref2VA storyboard). */
  appearanceFromReferences?: boolean;
}): Promise<ClipRecord[]> {
  const { allClips, targetClipIndex, modelSettings, askJson, onLog, signal, appearanceFromReferences } = params;
  const treatment = withIntroductions(params.treatment, allClips);
  const target = allClips.find((c) => c.index === targetClipIndex);
  if (!target) {
    throw new Error(`Clip ${targetClipIndex} not found.`);
  }

  const scene =
    treatment.scenes.find(
      (s) => target.firstCue >= s.first_cue && target.firstCue <= s.last_cue
    ) || treatment.scenes[0];

  if (!scene) {
    throw new Error('Write or save a treatment first so this clip has scene context.');
  }

  const scIdx = treatment.scenes.findIndex((s) => s.number === scene.number);
  const prevScene = scIdx > 0 ? treatment.scenes[scIdx - 1] : undefined;
  const nextScene =
    scIdx >= 0 && scIdx < treatment.scenes.length - 1
      ? treatment.scenes[scIdx + 1]
      : undefined;

  const byScene = groupClipsByScene(allClips, treatment.scenes);
  const sceneClips = (byScene.get(scene.number) || [target]).map((c) => ({ ...c }));

  const existingFlags = target.issues.map((i) => `${i.rule}: ${i.message}`);
  const rewriteProblems = new Map<number, string[]>([
    [
      target.index,
      existingFlags.length > 0
        ? existingFlags
        : ['write a visually fresher, more compelling alternative with a distinct framing and light source that shows this narration more exactly'],
    ],
  ]);

  const avoidMotifs = analyzeVisualVariety(allClips, target.index)
    .filter((m) => m.saturated)
    .map((m) => m.label);

  const direction = resolveCreativeDirection(treatment.direction);
  const openingHookClipIndices = new Set<number>();
  if (direction.hookBoost) {
    let hookSeconds = 0;
    for (const clip of allClips) {
      if (clip.source === 'brand') continue;
      if (openingHookClipIndices.size >= 4 || hookSeconds >= 45) break;
      openingHookClipIndices.add(clip.index);
      hookSeconds += clip.actualSeconds;
    }
  }

  const alreadyShown = shotsAlreadyShown(
    treatment,
    allClips,
    sceneSettingIds(treatment, scene, sceneClips),
    new Set(sceneClips.map((c) => c.index))
  );

  const userMsg = buildSceneUserMessage({
    appearanceFromReferences,
    treatment,
    scene,
    prevScene,
    nextScene,
    sceneClips,
    rewriteProblems,
    openingHookClipIndices,
    avoidMotifs,
    alreadyShown,
  });

  const maxOutputTokens = 8000 + 4 * targetWords(target.actualSeconds);
  const res = await askJson<ShotsResponse>(SYSTEM_SHOTS, userMsg, 'shots', {
    maxOutputTokens,
    temperature: 0.75,
    thinking: modelSettings.shotsThinking,
    label: `Regenerate clip ${target.index}`,
    signal,
  });

  const match = (res.shots || []).find((s) => Number(s.clip) === target.index);
  const newPrompt = (match?.prompt || '').replace(/\s+/g, ' ').trim();
  if (!newPrompt) {
    throw new Error(`Gemini did not return a prompt for clip ${target.index}.`);
  }

  const updatedSceneClips = sceneClips.map((c) =>
    c.index === target.index
      ? {
          ...c,
          prompt: newPrompt,
          source: 'ai' as const,
          status: 'ready' as const,
          error: undefined,
          rewritten: true,
        }
      : c
  );

  const checked = checkSceneClips(updatedSceneClips, treatment.styleFixed, treatment.characters);
  const updatedByIdx = new Map<number, ClipRecord>();
  for (const c of updatedSceneClips) {
    updatedByIdx.set(c.index, {
      ...c,
      issues: checked.get(c.index) ?? [],
    });
  }

  onLog('info', `Regenerated clip ${target.index} in scene ${scene.number}.`);

  return overlayRunVarietyIssues(allClips.map((c) => updatedByIdx.get(c.index) ?? c));
}
