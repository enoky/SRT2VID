import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fileName,
  FRAME_CHECK_SYSTEM,
  frameCheckPrompt,
  framesDrawnFrom,
  framesToCheck,
  picturesToCheck,
  isStoryboardFile,
  newestResults,
  normalizeVerdict,
  parseStoryboard,
  remakeKeys,
  resultKey,
  type FrameVerdict,
} from './frameCheck';
import { SAME_PLACE_LINE, type Storyboard } from './storyboard';

const storyboard: Storyboard = {
  format: 'srt2vid-storyboard',
  version: 2,
  generated_by: 'SRT2VID',
  title: 'Test',
  srt_file_name: 'narration.srt',
  pause_after: ['frames'],
  stages: [
    {
      name: 'references',
      tasks: [
        { key: 'char_C1', label: 'Lena (C1)', params: { prompt: 'sheet' } },
        { key: 'loc_L1', label: 'The car (L1)', params: { prompt: 'place' } },
      ],
    },
    {
      name: 'frames',
      tasks: [
        {
          key: 'frame_clip0001',
          label: 'First frame of clip 1 (cues 1-2)',
          narration: 'She waited.',
          params: { prompt: '<Picture 1> shows Lena. A still frame.', image_refs: ['@char_C1', '@loc_L1'] },
        },
        {
          key: 'frame_clip0002',
          label: 'First frame of clip 2 (cues 3-4)',
          params: { prompt: 'Lena turns.', image_refs: ['@char_C1', '@loc_L1', '@frame_clip0001'] },
        },
        { key: 'frame_clip0003', label: 'First frame of clip 3', params: { prompt: 'A key on a table.' } },
      ],
    },
    { name: 'video', tasks: [] },
  ],
};

test('result files map to their task keys, skipping set-aside takes and videos', () => {
  assert.equal(resultKey('X001/frames/frame_clip0004_seed123456.png'), 'frame_clip0004');
  assert.equal(resultKey('frames\\frame_clip0004_seed1.JPG'), 'frame_clip0004');
  assert.equal(resultKey('references/loc_L1_passenger_seed9.webp'), 'loc_L1_passenger');
  assert.equal(resultKey('frames/replaced/frame_clip0004_seed1_1700000000.png'), null);
  assert.equal(resultKey('frames/replaced/frame_clip0004_seed1.png'), null);
  assert.equal(resultKey('video/clip0004_seed1.mp4'), null);
  assert.equal(resultKey('frames/notes.png'), null);
});

test('the newest take of each key wins, as in the runner', () => {
  const files = [
    { path: 'frames/frame_clip0001_seed1.png', lastModified: 10, source: 'a' },
    { path: 'frames/frame_clip0001_seed2.png', lastModified: 30, source: 'b' },
    { path: 'frames/replaced/frame_clip0001_seed3_99.png', lastModified: 50, source: 'c' },
    { path: 'references/char_C1_seed5.png', lastModified: 5, source: 'd' },
  ];
  const best = newestResults(files);
  assert.equal(best.get('frame_clip0001')?.source, 'b');
  assert.equal(best.get('char_C1')?.source, 'd');
  assert.equal(best.size, 2);
  assert.equal(fileName('a/b/frame_clip0001_seed2.png'), 'frame_clip0001_seed2.png');
});

test('storyboard.json is recognised and read', () => {
  assert.ok(isStoryboardFile('Run_storyboard/storyboard.json'));
  assert.ok(!isStoryboardFile('manifest.json'));
  assert.equal(parseStoryboard(JSON.stringify(storyboard))?.stages.length, 3);
  assert.equal(parseStoryboard('{"format":"other","stages":[]}'), null);
  assert.equal(parseStoryboard('not json'), null);
});

test('frames carry their pictures in prompt order, labelled from their tasks', () => {
  const frames = framesToCheck(storyboard);
  assert.deepEqual(
    frames.map((f) => f.key),
    ['frame_clip0001', 'frame_clip0002', 'frame_clip0003']
  );
  assert.deepEqual(frames[0].pictures, [
    { key: 'char_C1', label: 'Lena (C1)' },
    { key: 'loc_L1', label: 'The car (L1)' },
  ]);
  assert.match(frames[1].pictures[2].label, /^an earlier shot of this scene with the same people \(First frame of clip 1/);
  assert.deepEqual(frames[2].pictures, []);
  // A frame of a later scene drawn from the first frame made in its place is labelled as that, not as a previous shot.
  const back: Storyboard = JSON.parse(JSON.stringify(storyboard));
  back.stages[1].tasks[1].params.prompt = `<Picture 3> ${SAME_PLACE_LINE}\nLena turns.`;
  assert.match(framesToCheck(back)[1].pictures[2].label, /^an earlier shot in this same place \(First frame of clip 1/);
  assert.equal(frames[0].narration, 'She waited.');
});

test('the prompt maps each <Picture N> to the image sent, and says which are missing', () => {
  const [first, , third] = framesToCheck(storyboard);
  const all = frameCheckPrompt(first, new Set(['char_C1', 'loc_L1']));
  assert.match(all, /<Picture 1>: Lena \(C1\) \(image 1 above\)/);
  assert.match(all, /<Picture 2>: The car \(L1\) \(image 2 above\)/);
  assert.match(all, /The frame to check is image 3/);
  assert.match(all, /narration over this shot \(for context only\): She waited\./);

  const partial = frameCheckPrompt(first, new Set(['loc_L1']));
  assert.match(partial, /<Picture 1>: Lena \(C1\) \(not shown here/);
  assert.match(partial, /<Picture 2>: The car \(L1\) \(image 1 above\)/);
  assert.match(partial, /The frame to check is image 2/);

  const textOnly = frameCheckPrompt(third, new Set());
  assert.match(textOnly, /drawn from text alone/);
  assert.match(textOnly, /image 1, the last/);
});

test('reference pictures are checked first, against their own prompt, and name the frames drawn from them', () => {
  const all = picturesToCheck(storyboard);
  assert.deepEqual(
    all.map((p) => [p.key, p.stage]),
    [['char_C1', 'references'], ['loc_L1', 'references'], ['frame_clip0001', 'frames'], ['frame_clip0002', 'frames'], ['frame_clip0003', 'frames']]
  );
  const sheet = frameCheckPrompt(all[0], new Set());
  assert.match(sheet, /^This is a reference picture, not a frame: a character sheet \(Lena \(C1\)\)\. Every frame of this person copies it/);
  assert.match(sheet, /The character sheet to check is image 1, the last image above\./);
  assert.match(frameCheckPrompt(all[1], new Set()), /a place picture \(The car \(L1\)\)\. Every frame of this place copies it/);
  assert.doesNotMatch(frameCheckPrompt(all[2], new Set()), /reference picture/);
  // A sash the sheet's prompt never named, and trees on a bare ground, are remakes (XEh0001b).
  assert.match(FRAME_CHECK_SYSTEM, /a character sheet in clothes, accessories or props its prompt does not name\s+\(a sash, a cape, a hat, a bag\)[^.]*is a remake identity problem/);
  assert.match(FRAME_CHECK_SYSTEM, /trees, grass or a building on a bare ground/);
  // A frame that repeats the earlier shot's pose where another was asked is flagged.
  assert.match(FRAME_CHECK_SYSTEM, /walking up asked,\s+'?\s*walking down drawn as in the earlier shot/);
  assert.deepEqual(framesDrawnFrom(storyboard).get('char_C1'), ['frame_clip0001', 'frame_clip0002']);
  assert.deepEqual(framesDrawnFrom(storyboard).get('frame_clip0001'), ['frame_clip0002']);
});

test('verdicts are made consistent with their problems', () => {
  assert.deepEqual(normalizeVerdict({ verdict: 'ok', problems: [] }), { verdict: 'ok', problems: [] });
  assert.equal(
    normalizeVerdict({ verdict: 'ok', problems: [{ kind: 'text', severity: 'remake', detail: ' Sign reads EXIT. ' }] })
      .verdict,
    'remake'
  );
  const minor = normalizeVerdict({ verdict: 'ok', problems: [{ kind: 'anatomy', severity: 'small', detail: 'x' }] });
  assert.equal(minor.verdict, 'minor');
  assert.equal(minor.problems[0].severity, 'minor');
  assert.deepEqual(normalizeVerdict({ verdict: 'weird', problems: [{ kind: 'nope', detail: 'x' }, null] }), {
    verdict: 'ok',
    problems: [],
  });
  assert.deepEqual(normalizeVerdict(undefined), { verdict: 'ok', problems: [] });
});

test('remake keys come out sorted, minor ones only when asked', () => {
  const verdicts = new Map<string, FrameVerdict>([
    ['frame_clip0010', { verdict: 'remake', problems: [] }],
    ['frame_clip0002', { verdict: 'minor', problems: [] }],
    ['frame_clip0004', { verdict: 'remake', problems: [] }],
    ['frame_clip0001', { verdict: 'ok', problems: [] }],
  ]);
  assert.equal(remakeKeys(verdicts), 'frame_clip0004 frame_clip0010');
  assert.equal(remakeKeys(verdicts, true), 'frame_clip0002 frame_clip0004 frame_clip0010');
});
