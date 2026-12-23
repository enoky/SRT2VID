/**
 * Select the smallest runnable subgraph for a set of narration cues.
 * Usage: npm run render-sample -- essay_storyboard.zip 1,6,16,26,28,38,55,71,72,100,103,114
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

export function selectSample(storyboard, manifest, cues) {
  const result = structuredClone(storyboard);
  const tasks = result.stages.flatMap(s => s.tasks);
  const byKey = new Map(tasks.map(t => [t.key, t]));
  const videos = result.stages.find(s => s.name === 'video').tasks;
  const required = new Set();
  const matches = [];
  function include(task, seed) {
    if (!task) throw new Error('Missing storyboard dependency.');
    if (required.has(task.key)) return;
    required.add(task.key);
    const { image_refs = [], image_start, image_end } = task.params;
    for (const name of [...image_refs, image_start, image_end]) {
      if (name?.startsWith('@')) include(byKey.get(name.slice(1)));
    }
    // Video seeds match by requested narration cue across differently cut runs.
    task.params.seed = seed ?? [...task.key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 2147483647, 100);
  }
  for (const n of cues) {
    const rows = manifest.clips.filter(c => c.cue <= n && c.cue_last >= n);
    if (!rows.length) throw new Error(`Cue ${n} not present in this storyboard.`);
    for (const [part, row] of rows.entries()) {
      const video = videos.find(v => v.queue_id === row.queue_id);
      if (!video) throw new Error(`Missing video for cue ${n}.`);
      include(video, 100000 + n + part * 1000000);
      matches.push({ cue: n, part: part + 1, video: video.key, seed: video.params.seed, narration: row.narration });
    }
  }
  for (const stage of result.stages) {
    stage.tasks = stage.tasks.filter(t => required.has(t.key)).map(t => byKey.get(t.key));
  }
  return { storyboard: result, matches };
}

async function main([source, selection]) {
  const cues = selection?.split(',').map(Number);
  if (!source || !cues?.length || cues.some(n => !Number.isInteger(n) || n < 1)) {
    throw new Error('Supply a storyboard ZIP and comma-separated cue numbers.');
  }
  const zip = await JSZip.loadAsync(await readFile(source));
  const read = async name => JSON.parse(await zip.file(name).async('string'));
  const { storyboard, matches } = selectSample(await read('storyboard.json'), await read('manifest.json'), cues);
  const sample = new JSZip();
  sample.file('storyboard.json', JSON.stringify(storyboard, null, 2));
  sample.file('comparison.json', JSON.stringify(matches, null, 2));
  const keys = new Set(storyboard.stages.flatMap(s => s.tasks.map(t => t.key)));
  for (const entry of Object.values(zip.files)) {
    const m = /^references\/([A-Za-z0-9_-]+)\.(png|webp|jpe?g)$/i.exec(entry.name);
    if (m && keys.has(m[1])) sample.file(entry.name, await entry.async('nodebuffer'));
  }
  const path = source.replace(/\.zip$/i, '') + '_sample.zip';
  await writeFile(path, await sample.generateAsync({ type: 'nodebuffer' }), { flag: 'wx' });
  console.log(`${path} · ${new Set(matches.map(m => m.video)).size} unique clips for ${cues.length} cues`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
}
