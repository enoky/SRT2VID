import { editorialGroups, phraseTime } from './narrativeCut';
import { FPS } from '../constants';
import type {
  BrandingSettings,
  ClipRecord,
  CutClipPlan,
  CutPlanResult,
  CutSettings,
  NarrativeDraft,
  WordTime,
  SrtCue,
} from '../types';
import { getFrameGrid, legalFramesAtLeast, maxCutFrames, nearestLegalFrames } from './frameGrid';

interface CueSlot {
  cue: SrtCue;
  slotStart: number;
  slotEnd: number;
  slotDuration: number;
  cueDuration: number;
}

interface CueGroup {
  slots: CueSlot[];
  brandSlot?: {
    section: 'intro' | 'outro';
    itemIndex: number;
    prompt: string;
  };
}

/**
 * The cues that start a new paragraph: those following a gap of at least `minGapSeconds` after the cue before.
 * Returns their 1-based cue numbers, in order; none when minGapSeconds is 0 or missing.
 */
export function paragraphStarts(cues: Pick<SrtCue, 'number' | 'start' | 'end'>[], minGapSeconds: number | undefined): number[] {
  const min = Number(minGapSeconds) || 0;
  if (min <= 0) return [];
  const starts: number[] = [];
  for (let i = 1; i < cues.length; i++) {
    if (cues[i].start - cues[i - 1].end >= min - 1e-6) starts.push(cues[i].number);
  }
  return starts;
}

export function planCut(
  cues: SrtCue[],
  cutSettings: CutSettings,
  branding: BrandingSettings,
  sceneStarts: number[] = [],
  placeBreaks: number[] = [],
  draft?: NarrativeDraft,
  timings: WordTime[] = []
): CutPlanResult {
  const grid = getFrameGrid(cutSettings.frameGrid);
  const gridMinSeconds = grid.minFrames / FPS;
  const gridMaxSeconds = grid.maxFrames / FPS;
  // Keep the longest span renderable on this grid (no clamping, so no drift build-up), and long enough
  // that splitting a stretch in two never yields parts shorter than the grid minimum.
  const maxSpanSeconds = Math.min(
    gridMaxSeconds,
    Math.max(Number(cutSettings.maxClipSeconds) || 15, 2 * gridMinSeconds)
  );
  const maxFramesAllowed = maxCutFrames(maxSpanSeconds, grid);

  if (cues.length === 0) {
    return {
      clips: [],
      brandingApplied: false,
      introCueEnd: 0,
      outroCueStart: Number.POSITIVE_INFINITY,
      summary: {
        clipCount: 0,
        totalFrames: 0,
        totalSeconds: 0,
        narrationSeconds: 0,
        finalDriftSeconds: 0,
        finalDriftFrames: 0,
        peakDriftSeconds: 0,
        maxFramesAllowed,
        mergedCount: 0,
        splitCount: 0,
        clampedCount: 0,
        shortCueCount: 0,
        warnings: [],
      },
    };
  }

  // 1. Compute cue slots. The video starts at 0:00 with the audio, so the first slot covers the quiet before
  // the first line; the last slot runs on past the last line by the end gap, the quiet the audio is padded with.
  const endGapSeconds = Math.max(0, Number(cutSettings.endGapSeconds) || 0);
  const slots: CueSlot[] = cues.map((cue, idx) => {
    const slotStart = idx === 0 ? 0 : cue.start;
    let slotEnd: number;
    if (cutSettings.absorbPauses && idx < cues.length - 1) {
      slotEnd = Math.max(slotStart, cues[idx + 1].start);
    } else {
      slotEnd = Math.max(slotStart, cue.end);
    }
    if (idx === cues.length - 1) slotEnd += endGapSeconds;
    return {
      cue,
      slotStart,
      slotEnd,
      slotDuration: Math.max(0, slotEnd - slotStart),
      cueDuration: Math.max(0, cue.end - cue.start),
    };
  });

  let shortCueCount = 0;
  for (const s of slots) {
    if (s.slotDuration < gridMinSeconds) shortCueCount++;
  }

  // 2 & 3. Determine branding forced groups and hard breaks
  const activeIntro = branding.enabled
    ? branding.intro
        .map((item, idx) => ({ item, idx, lines: Math.max(0, Math.floor(item.coversLines || 0)) }))
        .filter((x) => x.lines > 0)
    : [];
  const activeOutro = branding.enabled
    ? branding.outro
        .map((item, idx) => ({ item, idx, lines: Math.max(0, Math.floor(item.coversLines || 0)) }))
        .filter((x) => x.lines > 0)
    : [];

  const totalIntroLines = activeIntro.reduce((sum, x) => sum + x.lines, 0);
  const totalOutroLines = activeOutro.reduce((sum, x) => sum + x.lines, 0);

  // Do no branding if narration has no more cues than intro + outro lines combined
  const brandingApplied =
    branding.enabled &&
    totalIntroLines + totalOutroLines > 0 &&
    cues.length > totalIntroLines + totalOutroLines;

  const introCueEnd = brandingApplied ? totalIntroLines : 0;
  const outroCueStart = brandingApplied ? cues.length - totalOutroLines + 1 : Number.POSITIVE_INFINITY;

  const groups: CueGroup[] = [];

  // Forced intro groups
  if (brandingApplied) {
    let cursor = 0;
    for (const entry of activeIntro) {
      const slice = slots.slice(cursor, cursor + entry.lines);
      if (slice.length > 0) {
        groups.push({
          slots: slice,
          brandSlot: {
            section: 'intro',
            itemIndex: entry.idx,
            prompt: entry.item.prompt.trim(),
          },
        });
      }
      cursor += entry.lines;
    }
  }

  // Story cues range (0-based indices in slots)
  const storyStartIdx = brandingApplied ? totalIntroLines : 0;
  const storyEndIdxExclusive = brandingApplied ? cues.length - totalOutroLines : cues.length;

  // Hard breaks within story cues (1-based cue numbers)
  const hardBreakSet = new Set<number>();
  if (storyStartIdx < storyEndIdxExclusive) {
    hardBreakSet.add(slots[storyStartIdx].cue.number);
  }
  for (const scStart of sceneStarts) {
    if (
      scStart >= (slots[storyStartIdx]?.cue.number ?? 1) &&
      scStart <= (slots[storyEndIdxExclusive - 1]?.cue.number ?? 0)
    ) {
      hardBreakSet.add(scStart);
    }
  }

  // Build stretches between hard breaks
  const stretches: CueSlot[][] = [];
  let currentStretch: CueSlot[] = [];
  for (let i = storyStartIdx; i < storyEndIdxExclusive; i++) {
    const slot = slots[i];
    if (currentStretch.length > 0 && hardBreakSet.has(slot.cue.number)) {
      stretches.push(currentStretch);
      currentStretch = [];
    }
    currentStretch.push(slot);
  }
  if (currentStretch.length > 0) {
    stretches.push(currentStretch);
  }

  // A line whose image puts people in another place than the line before (the boardroom yesterday, the car
  // this morning) starts a clip of its own when both sides can still be rendered: one take shows one place,
  // so merged they lose one of the two. Shorter than the merge length is fine here; the grid minimum is not.
  // A paragraph pause is a breath in the narration: the picture changes there too, on the same terms.
  const placeBreakSet = new Set([...placeBreaks, ...paragraphStarts(cues, cutSettings.paragraphPauseSeconds)]);
  if (!draft && placeBreakSet.size > 0) {
    const split: CueSlot[][] = [];
    for (const stretch of stretches) {
      let start = 0;
      for (let i = 1; i < stretch.length; i++) {
        if (!placeBreakSet.has(stretch[i].cue.number)) continue;
        const sum = (from: number, to: number) => stretch.slice(from, to).reduce((t, x) => t + x.slotDuration, 0);
        if (sum(start, i) >= gridMinSeconds && sum(i, stretch.length) >= gridMinSeconds) {
          split.push(stretch.slice(start, i));
          start = i;
        }
      }
      split.push(stretch.slice(start));
    }
    stretches.splice(0, stretches.length, ...split);
  }

  // 4. Merge short cues within each stretch
  let mergedCount = 0;
  // Never plan a clip shorter than the grid can render, or it gets stretched and drifts
  const mergeMin = Math.max(0, Number(cutSettings.mergeMinSeconds) || 0, gridMinSeconds);

  for (const stretch of stretches) {
    if (draft) {
      for (const group of editorialGroups(stretch, draft, placeBreakSet, gridMinSeconds, maxSpanSeconds, cutSettings)) {
        if (group.length > 1) mergedCount++;
        groups.push({ slots: group });
      }
      continue;
    }
    const stretchGroups: CueSlot[][] = [];
    let acc: CueSlot[] = [];
    let accDur = 0;

    for (const slot of stretch) {
      if (acc.length === 0) {
        acc = [slot];
        accDur = slot.slotDuration;
        continue;
      }
      if (accDur < mergeMin && accDur + slot.slotDuration <= maxSpanSeconds) {
        acc.push(slot);
        accDur += slot.slotDuration;
      } else {
        stretchGroups.push(acc);
        acc = [slot];
        accDur = slot.slotDuration;
      }
    }
    if (acc.length > 0) {
      stretchGroups.push(acc);
    }

    // Fold leftover at the end of a stretch into the clip before if it still fits
    if (stretchGroups.length >= 2) {
      const last = stretchGroups[stretchGroups.length - 1];
      const prev = stretchGroups[stretchGroups.length - 2];
      const lastDur = last.reduce((sum, s) => sum + s.slotDuration, 0);
      const prevDur = prev.reduce((sum, s) => sum + s.slotDuration, 0);
      if (lastDur < mergeMin && prevDur + lastDur <= maxSpanSeconds) {
        stretchGroups[stretchGroups.length - 2] = [...prev, ...last];
        stretchGroups.pop();
      }
    }

    for (const g of stretchGroups) {
      if (g.length > 1) mergedCount++;
      groups.push({ slots: g });
    }
  }

  // Forced outro groups
  if (brandingApplied) {
    let cursor = cues.length - totalOutroLines;
    for (const entry of activeOutro) {
      const slice = slots.slice(cursor, cursor + entry.lines);
      if (slice.length > 0) {
        groups.push({
          slots: slice,
          brandSlot: {
            section: 'outro',
            itemIndex: entry.idx,
            prompt: entry.item.prompt.trim(),
          },
        });
      }
      cursor += entry.lines;
    }
  }

  // 5 & 6. Split long clips (non-branded) and assign frames with drift correction
  const clips: CutClipPlan[] = [];
  let drift = 0;
  let timelineCursor = 0;
  let peakDriftSeconds = 0;
  let splitCount = 0;
  let clampedCount = 0;

  for (const group of groups) {
    const firstSlot = group.slots[0];
    const lastSlot = group.slots[group.slots.length - 1];
    const groupSlotSeconds = group.slots.reduce((sum, s) => sum + s.slotDuration, 0);
    const groupCueSeconds = Math.max(0, lastSlot.cue.end - firstSlot.cue.start);
    const mergedNarration = group.slots.map((s) => s.cue.text).join(' ');

    // Branded forced groups stay one clip; story clips longer than maxSpanSeconds split evenly
    const beat = draft && !group.brandSlot && group.slots.length === 1
      ? draft.beats.find(b => b.cue === firstSlot.cue.number) : undefined;
    const anchor = beat?.before && beat.after && beat.temporalMode !== 'simultaneous'
      ? phraseTime(firstSlot.cue, beat.reveal, timings) : undefined;
    const offset = anchor ? anchor.seconds - firstSlot.slotStart : 0;
    const split = offset >= gridMinSeconds && groupSlotSeconds - offset >= gridMinSeconds &&
      Math.max(offset, groupSlotSeconds - offset) <= maxFramesAllowed / FPS;
    const partTotal = split ? 2 :
      !group.brandSlot && groupSlotSeconds > maxSpanSeconds
        ? Math.ceil(groupSlotSeconds / maxSpanSeconds)
        : 1;

    if (partTotal > 1) {
      splitCount++;
    }

    for (let partIndex = 1; partIndex <= partTotal; partIndex++) {
      const partTarget = split ? (partIndex === 1 ? offset : groupSlotSeconds - offset) : groupSlotSeconds / partTotal;
      const start = split && partIndex === 2 ? anchor!.seconds : firstSlot.cue.start;
      const end = split && partIndex === 1 ? anchor!.seconds : lastSlot.cue.end;
      const want = cutSettings.correctDrift ? partTarget - drift : partTarget;
      // The last clip rounds up, so the video never ends before the audio: the joiner trims what runs over.
      // (The tolerance keeps float noise in an exact frame count from adding a frame.)
      const isLastClip = group === groups[groups.length - 1] && partIndex === partTotal;
      const rawFrames = isLastClip ? Math.ceil(want * FPS - 1e-6) : Math.round(want * FPS);
      const nearest = isLastClip ? legalFramesAtLeast(rawFrames, grid) : nearestLegalFrames(rawFrames, grid);
      const frames = Math.min(nearest, maxFramesAllowed);
      if (nearest > maxFramesAllowed || rawFrames > maxFramesAllowed) {
        clampedCount++;
      }

      const actualSeconds = frames / FPS;
      const deltaSeconds = actualSeconds - partTarget;
      drift += deltaSeconds;
      peakDriftSeconds = Math.max(peakDriftSeconds, Math.abs(drift));

      const timelineIn = timelineCursor;
      const timelineOut = timelineCursor + actualSeconds;
      timelineCursor = timelineOut;

      clips.push({
        index: clips.length + 1,
        firstCue: firstSlot.cue.number,
        lastCue: lastSlot.cue.number,
        partIndex,
        partTotal,
        ...(split ? { phrasePart: partIndex === 1 ? 'before' as const : 'after' as const } : {}),
        narration: mergedNarration,
        cueStart: start,
        cueEnd: end,
        slotStart: split && partIndex === 2 ? start : firstSlot.slotStart,
        slotEnd: split && partIndex === 1 ? end : lastSlot.slotEnd,
        cueSeconds: split ? end - start : partTotal > 1 ? groupCueSeconds / partTotal : groupCueSeconds,
        slotSeconds: partTarget,
        targetSeconds: partTarget,
        frames,
        actualSeconds,
        deltaSeconds,
        driftAfter: drift,
        timelineIn,
        timelineOut,
        brandSlot: group.brandSlot,
      });
    }
  }

  // The last clip may have reached its ceiling before it could repay
  // earlier rounding. Extend the latest available story clip on-grid.
  if (draft && cutSettings.correctDrift && drift < -1e-6) {
    let missing = Math.ceil(-drift * FPS - 1e-6);
    for (let i = clips.length - 1; i >= 0 && missing > 0; i--) {
      const c = clips[i];
      if (c.brandSlot) continue;
      const added = Math.min(maxFramesAllowed - c.frames, Math.ceil(missing / grid.step) * grid.step);
      c.frames += added;
      missing -= added;
    }
    drift = peakDriftSeconds = timelineCursor = 0;
    for (const c of clips) {
      c.actualSeconds = c.frames / FPS;
      c.timelineIn = timelineCursor;
      c.timelineOut = timelineCursor += c.actualSeconds;
      c.deltaSeconds = c.actualSeconds - c.targetSeconds;
      c.driftAfter = drift += c.deltaSeconds;
      peakDriftSeconds = Math.max(peakDriftSeconds, Math.abs(drift));
    }
  }
  const totalFrames = clips.reduce((sum, c) => sum + c.frames, 0);
  const totalSeconds = totalFrames / FPS;
  const narrationSeconds = slots.reduce((sum, s) => sum + s.slotDuration, 0);

  // 7. Warnings
  const warnings: string[] = [];
  if (shortCueCount > 0) {
    warnings.push(
      `${shortCueCount} cue${shortCueCount === 1 ? ' is' : 's are'} shorter than the ${grid.minFrames}-frame ${grid.label} minimum (${gridMinSeconds.toFixed(2)} s).`
    );
  }
  if (mergedCount > 0) {
    warnings.push(
      `Merged short lines into ${mergedCount} multi-cue clip${mergedCount === 1 ? '' : 's'}.`
    );
  }
  if (splitCount > 0) {
    warnings.push(
      `Split ${splitCount} long stretch${splitCount === 1 ? '' : 'es'} exceeding ${Number(maxSpanSeconds.toFixed(2))} s into equal parts.`
    );
  }
  if (clampedCount > 0) {
    warnings.push(
      `Clamped ${clampedCount} clip${clampedCount === 1 ? '' : 's'} to the ${maxFramesAllowed}-frame ceiling (${(maxFramesAllowed / FPS).toFixed(2)} s).`
    );
  }
  if (peakDriftSeconds > 0.5) {
    warnings.push(
      `Peak audio/video drift reached ${peakDriftSeconds.toFixed(2)} s (over 0.50 s).`
    );
  }
  if (!cutSettings.correctDrift) {
    warnings.push('Drift correction is turned off; rounding errors will accumulate across the film.');
  }

  return {
    clips,
    brandingApplied,
    introCueEnd,
    outroCueStart,
    summary: {
      clipCount: clips.length,
      totalFrames,
      totalSeconds,
      narrationSeconds,
      finalDriftSeconds: drift,
      finalDriftFrames: Math.round(drift * FPS),
      peakDriftSeconds,
      maxFramesAllowed,
      mergedCount,
      splitCount,
      clampedCount,
      shortCueCount,
      warnings,
    },
  };
}

export function buildClipRecordsFromCut(
  runId: string,
  cutPlan: CutPlanResult,
  previousClips: ClipRecord[] = []
): ClipRecord[] {
  // Preserve manual edits on branded clips if cue span matches
  const prevByKey = new Map<string, ClipRecord>();
  for (const c of previousClips) {
    prevByKey.set(`${c.firstCue}-${c.lastCue}-${c.partIndex}/${c.partTotal}`, c);
  }

  return cutPlan.clips.map((plan) => {
    const prev = prevByKey.get(`${plan.firstCue}-${plan.lastCue}-${plan.partIndex}/${plan.partTotal}`);
    if (prev && prev.source === 'manual') {
      return {
        ...plan,
        runId,
        prompt: prev.prompt,
        source: 'manual',
        status: prev.prompt.trim() ? 'ready' : 'pending',
        issues: prev.issues,
        rewritten: prev.rewritten,
        ...(prev.writtenForReferences !== undefined ? { writtenForReferences: prev.writtenForReferences } : {}),
        ...(prev.writtenForFirstFrame !== undefined ? { writtenForFirstFrame: prev.writtenForFirstFrame } : {}),
        ...(prev.framePrompt !== undefined ? { framePrompt: prev.framePrompt } : {}),
        ...(prev.view !== undefined ? { view: prev.view } : {}),
      };
    }

    if (plan.brandSlot && plan.brandSlot.prompt.trim().length > 0) {
      return {
        ...plan,
        runId,
        prompt: plan.brandSlot.prompt.trim(),
        source: 'brand',
        status: 'ready',
        issues: [],
        rewritten: false,
      };
    }

    return {
      ...plan,
      runId,
      prompt: '',
      source: 'pending',
      status: 'pending',
      issues: [],
      rewritten: false,
    };
  });
}

export function syncBrandingOnExistingClips(
  clips: ClipRecord[],
  branding: BrandingSettings,
  brandingApplied: boolean
): ClipRecord[] {
  return clips.map((clip) => {
    // A branded clip the user edited by hand keeps the edit
    if (clip.source === 'manual') {
      return clip;
    }

    if (!clip.brandSlot) {
      return clip;
    }

    if (!branding.enabled || !brandingApplied) {
      if (clip.source === 'brand') {
        return {
          ...clip,
          prompt: '',
          source: 'pending',
          status: 'pending',
          issues: [],
        };
      }
      return clip;
    }

    const list = clip.brandSlot.section === 'intro' ? branding.intro : branding.outro;
    const item = list[clip.brandSlot.itemIndex];
    const promptText = item?.prompt?.trim() ?? '';

    if (!promptText) {
      return {
        ...clip,
        prompt: '',
        source: 'pending',
        status: 'pending',
        issues: [],
      };
    }

    return {
      ...clip,
      prompt: promptText,
      source: 'brand',
      status: 'ready',
      issues: [],
    };
  });
}
