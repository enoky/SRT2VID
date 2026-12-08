import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClipRecord } from '../types';
import { clipsInBatch, HISTORY_LIMIT, pushSnapshot, recordChanges, restoreVersion, snapshotOf, undoBatch } from './history';
import { cloneRun } from './runBackup';

const NOW = new Date('2026-12-08T10:00:00Z');

function clip(index: number, prompt: string, extra: Partial<ClipRecord> = {}): ClipRecord {
  return {
    runId: 'r', index, firstCue: index, lastCue: index, partIndex: 1, partTotal: 1, narration: `Line ${index}`,
    cueStart: 0, cueEnd: 1, slotStart: 0, slotEnd: 1, cueSeconds: 5, slotSeconds: 5, targetSeconds: 5, frames: 121,
    actualSeconds: 5.04, deltaSeconds: 0, driftAfter: 0, timelineIn: 0, timelineOut: 5.04,
    prompt, source: prompt ? 'ai' : 'pending', status: prompt ? 'ready' : 'pending', issues: [], rewritten: false,
    ...extra,
  } as ClipRecord;
}

test('Only clips whose prompt, frame or view changed keep the version they had, and an empty one is not kept', () => {
  const before = [
    clip(1, 'Old one.', { framePrompt: 'Old still.', view: 'door', writtenForFirstFrame: true }),
    clip(2, 'Unchanged.'),
    clip(3, ''),
    clip(4, 'Same words.', { framePrompt: 'Still A.' }),
  ];
  const after = [
    clip(1, 'New one.', { framePrompt: 'New still.', writtenForFirstFrame: true }),
    clip(2, 'Unchanged.', { issues: [{ rule: 'x', severity: 'warning', message: 'only the findings changed' }] }),
    clip(3, 'Written now.'),
    clip(4, 'Same words.', { framePrompt: 'Still B.' }),
  ];
  const out = recordChanges(before, after, 'fix', { now: NOW, batch: 'b1' });
  assert.deepEqual(out[0].history, [
    { savedAt: NOW.toISOString(), reason: 'fix', batch: 'b1', source: 'ai', prompt: 'Old one.', framePrompt: 'Old still.', view: 'door', writtenForFirstFrame: true },
  ]);
  assert.equal(out[1].history, undefined);
  assert.equal(out[2].history, undefined, 'nothing was written before');
  assert.equal(out[3].history?.[0].framePrompt, 'Still A.', 'a new frame alone is a change');
  // Comparing with the clips as they were at the start gives the same result twice: scene saves and the final save agree.
  assert.deepEqual(recordChanges(before, out, 'fix', { now: NOW, batch: 'b1' }), out);
  assert.deepEqual(clipsInBatch(out, 'b1').map((c) => c.index), [1, 4]);
});

test('History keeps the newest few versions and never the same text twice in a row', () => {
  let history = undefined as ReturnType<typeof pushSnapshot> | undefined;
  for (let i = 1; i <= HISTORY_LIMIT + 2; i++) history = pushSnapshot(history, snapshotOf(clip(1, `Version ${i}.`), 'regenerate', NOW));
  assert.deepEqual(history!.map((h) => h.prompt), ['Version 3.', 'Version 4.', 'Version 5.']);
  history = pushSnapshot(history, snapshotOf(clip(1, 'Version 5.'), 'edit', NOW));
  assert.equal(history.length, HISTORY_LIMIT);
  assert.equal(history[history.length - 1].reason, 'edit');
});

test('Restoring a version brings back its prompt, frame, view and format, and can itself be undone', () => {
  const edited = clip(1, 'My own words.', {
    source: 'manual',
    issues: [{ rule: 'cut', severity: 'error', message: 'old finding' }],
    history: [
      { savedAt: NOW.toISOString(), reason: 'edit', source: 'ai', prompt: 'The AI take.', framePrompt: 'AI still.', view: 'door', writtenForFirstFrame: true, writtenForReferences: true },
    ],
  });
  const back = restoreVersion(edited, 0, NOW);
  assert.equal(back.prompt, 'The AI take.');
  assert.equal(back.framePrompt, 'AI still.');
  assert.equal(back.view, 'door');
  assert.equal(back.source, 'ai', 'an AI version comes back as AI, so bulk actions may rewrite it again');
  assert.equal(back.writtenForFirstFrame, true);
  assert.deepEqual(back.history!.map((h) => [h.reason, h.source, h.prompt]), [['restore', 'manual', 'My own words.']]);
  const again = restoreVersion(back, 0, NOW);
  assert.equal(again.prompt, 'My own words.');
  assert.equal(again.source, 'manual', 'a hand edit comes back protected');

  // A version from before a reset holds a prompt; the reset clip had none, so it leaves no version of its own.
  const reset = clip(2, '', { history: [{ savedAt: NOW.toISOString(), reason: 'reset', source: 'ai', prompt: 'Cleared by reset.' }] });
  const unreset = restoreVersion(reset, 0, NOW);
  assert.equal(unreset.prompt, 'Cleared by reset.');
  assert.equal(unreset.status, 'ready');
  assert.deepEqual(unreset.history, []);
});

test('Undoing a batch puts back only the clips nothing has changed since', () => {
  const before = [clip(1, 'One.'), clip(2, 'Two.'), clip(3, 'Three.')];
  const afterBatch = recordChanges(before, [clip(1, 'One, fixed.'), clip(2, 'Two, fixed.'), clip(3, 'Three.')], 'fix', { now: NOW, batch: 'b1' });
  // Clip 2 is edited by hand after the batch: undoing the batch must not take that edit away.
  const editedLater = recordChanges(afterBatch, afterBatch.map((c) => (c.index === 2 ? { ...c, prompt: 'Two, by hand.', source: 'manual' as const } : c)), 'edit', { now: NOW });
  assert.deepEqual(clipsInBatch(editedLater, 'b1').map((c) => c.index), [1]);
  const { clips, restored } = undoBatch(editedLater, 'b1', NOW);
  assert.equal(restored, 1);
  assert.deepEqual(clips.map((c) => c.prompt), ['One.', 'Two, by hand.', 'Three.']);
  assert.equal(clipsInBatch(clips, 'b1').length, 0, 'undone once, the batch has nothing left to undo');
});

test('A treatment-only copy starts with no versions and nothing to undo', () => {
  const run = { id: 'r', name: 'Run', lastBatch: { id: 'b1', label: 'Fix flagged', at: NOW.toISOString() }, usage: {}, logs: [] } as never;
  const clips = recordChanges([clip(1, 'Old.')], [clip(1, 'New.')], 'fix', { now: NOW, batch: 'b1' });
  const fresh = cloneRun(run, clips, 'treatment', { id: 'r2' });
  assert.equal(fresh.clips[0].history, undefined);
  assert.equal(fresh.run.lastBatch, undefined);
  const full = cloneRun(run, clips, 'full', { id: 'r3' });
  assert.equal(full.clips[0].history?.length, 1);
});
