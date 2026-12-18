import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { AlertCircle, CheckCircle2, ScanEye } from 'lucide-react';
import { isAbortError, SpendingCapError } from '../services/geminiClient';
import type { AskImage, AskJsonFn, ClipRecord, ExportSettings, RunRecord, StyleSettings } from '../types';
import {
  FRAME_CHECK_SYSTEM,
  PROBLEM_LABELS,
  fileName,
  frameCheckPrompt,
  framesDrawnFrom,
  isStoryboardFile,
  newestResults,
  normalizeVerdict,
  parseStoryboard,
  picturesToCheck,
  remakeKeys,
  resultKey,
  type FrameVerdict,
  type ResultFile,
} from '../utils/frameCheck';
import { toAskImage } from '../utils/imageData';
import { buildStoryboard, type Storyboard } from '../utils/storyboard';
import { HelpPopover } from './HelpPopover';

interface FrameCheckCardProps {
  run: RunRecord;
  clips: ClipRecord[];
  exportSettings: ExportSettings;
  styleSettings: StyleSettings;
  makeAskJson: () => AskJsonFn;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
}

type Source = () => Promise<Blob>;

/** A verdict, with the take it was given for: a new take of the frame is checked again. */
interface CheckedFrame extends FrameVerdict {
  file: string;
}

const CONCURRENCY = 3;

const buttonClass =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#D4CEC2] dark:border-[#3A3642] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';
const primaryClass =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#9A742B] hover:bg-[#826122] dark:bg-[#C5A059] dark:hover:bg-[#D4B06A] px-5 py-2 text-sm font-semibold text-white dark:text-[#141216] transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';

async function readChosenFiles(list: FileList): Promise<{ files: ResultFile<Source>[]; storyboard: Storyboard | null }> {
  const files: ResultFile<Source>[] = [];
  let storyboard: Storyboard | null = null;
  for (const file of Array.from(list)) {
    const path = file.webkitRelativePath || file.name;
    if (/\.zip$/i.test(file.name)) {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(file);
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        if (isStoryboardFile(entry.name)) {
          storyboard = parseStoryboard(await entry.async('string')) ?? storyboard;
        } else {
          files.push({ path: entry.name, lastModified: entry.date.getTime(), source: () => entry.async('blob') });
        }
      }
    } else if (isStoryboardFile(path)) {
      storyboard = parseStoryboard(await file.text()) ?? storyboard;
    } else {
      files.push({ path, lastModified: file.lastModified, source: async () => file });
    }
  }
  return { files, storyboard };
}

/**
 * Gemini checks the pictures the runner drew, before the video stage: each reference picture against its prompt, and
 * each frame beside the pictures it was drawn from and its prompt. The ones it flags become the keys for the runner's
 * "Make these again" box, with the frames already drawn from a reference that is made again.
 */
export function FrameCheckCard({ run, clips, exportSettings, styleSettings, makeAskJson, onLog }: FrameCheckCardProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [files, setFiles] = useState<ResultFile<Source>[]>([]);
  const [givenStoryboard, setGivenStoryboard] = useState<Storyboard | null>(null);
  const [checked, setChecked] = useState<Map<string, CheckedFrame>>(new Map());
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [includeMinor, setIncludeMinor] = useState(false);
  const [withFrames, setWithFrames] = useState(true);
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    folderInputRef.current?.setAttribute('webkitdirectory', '');
  }, []);
  const thumbsRef = useRef(thumbs);
  thumbsRef.current = thumbs;
  useEffect(() => () => thumbsRef.current.forEach((url) => URL.revokeObjectURL(url)), []);
  useEffect(() => () => abortRef.current?.abort(), []);

  // The storyboard the frames were drawn from: the one chosen with them, else the run's own as it is now.
  const storyboard = useMemo(
    () =>
      givenStoryboard ??
      (run.treatment && clips.length ? buildStoryboard(run, clips, exportSettings, styleSettings).storyboard : null),
    [givenStoryboard, run, clips, exportSettings, styleSettings]
  );
  const frames = useMemo(() => (storyboard ? picturesToCheck(storyboard) : []), [storyboard]);
  const drawnFrom = useMemo(() => (storyboard ? framesDrawnFrom(storyboard) : new Map<string, string[]>()), [storyboard]);
  const results = useMemo(() => newestResults(files), [files]);
  const found = frames.filter((f) => results.has(f.key));
  const missing = frames.filter((f) => !results.has(f.key));
  const toCheck = found.filter((f) => checked.get(f.key)?.file !== fileName(results.get(f.key)!.path));

  const handleChoose = async (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list?.length) return;
    setMessage(null);
    try {
      const read = await readChosenFiles(list);
      setFiles((prev) => [...prev, ...read.files]);
      if (read.storyboard) setGivenStoryboard(read.storyboard);
      const images = read.files.filter((f) => resultKey(f.path)).length;
      setMessage({
        kind: 'ok',
        text: `Read ${images} result image${images === 1 ? '' : 's'}${read.storyboard ? ' and the storyboard' : ''}.`,
      });
    } catch (err) {
      setMessage({ kind: 'error', text: `Those files could not be read: ${(err as Error).message}` });
    } finally {
      e.target.value = '';
    }
  };

  const clear = () => {
    setFiles([]);
    setGivenStoryboard(null);
    setChecked(new Map());
    thumbs.forEach((url) => URL.revokeObjectURL(url));
    setThumbs(new Map());
    setMessage(null);
  };

  const runCheck = async () => {
    if (!toCheck.length) return;
    const controller = new AbortController();
    abortRef.current = controller;
    const askJson = makeAskJson();
    const queue = [...toCheck];
    let done = 0;
    let failed = 0;
    let stopped = false;
    setRunning(true);
    setMessage(null);
    setProgress({ done: 0, total: queue.length });
    onLog('info', `Checking ${queue.length} picture${queue.length === 1 ? '' : 's'} with Gemini.`);

    const checkOne = async (frame: (typeof queue)[number]) => {
      const result = results.get(frame.key)!;
      const shown = frame.pictures.filter((p) => results.has(p.key));
      const images: AskImage[] = [];
      for (const picture of shown) images.push(await toAskImage(await results.get(picture.key)!.source()));
      const frameBlob = await result.source();
      images.push(await toAskImage(frameBlob));
      const raw = await askJson<unknown>(
        FRAME_CHECK_SYSTEM,
        frameCheckPrompt(frame, new Set(shown.map((p) => p.key))),
        'framecheck',
        {
          label: `Frame check ${frame.key}`,
          maxOutputTokens: 2048,
          temperature: 0.2,
          thinking: 'low',
          images,
          signal: controller.signal,
        }
      );
      const verdict = { ...normalizeVerdict(raw), file: fileName(result.path) };
      setChecked((prev) => new Map(prev).set(frame.key, verdict));
      if (verdict.verdict !== 'ok') {
        const url = URL.createObjectURL(frameBlob);
        setThumbs((prev) => {
          const old = prev.get(frame.key);
          if (old) URL.revokeObjectURL(old);
          return new Map(prev).set(frame.key, url);
        });
      }
    };

    const worker = async () => {
      while (queue.length && !stopped) {
        const frame = queue.shift()!;
        try {
          await checkOne(frame);
        } catch (err) {
          if (isAbortError(err) || err instanceof SpendingCapError) {
            stopped = true;
            if (err instanceof SpendingCapError) setMessage({ kind: 'error', text: err.message });
            return;
          }
          failed++;
          onLog('error', `Frame check ${frame.key}: ${(err as Error).message}`);
        }
        done++;
        setProgress({ done, total: done + queue.length });
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    abortRef.current = null;
    setRunning(false);
    if (!stopped) {
      setMessage(
        failed
          ? { kind: 'error', text: `${failed} picture${failed === 1 ? '' : 's'} could not be checked; see the log. Check again to retry them.` }
          : { kind: 'ok', text: 'All pictures checked.' }
      );
    }
  };

  const current = new Map([...checked].filter(([key]) => results.has(key)));
  const counts = { ok: 0, minor: 0, remake: 0 };
  current.forEach((v) => counts[v.verdict]++);
  const remade = remakeKeys(current, includeMinor).split(' ').filter(Boolean);
  // A reference made again after its frames were drawn leaves them drawn from the old one: they go too. The runner
  // adds the later frames of the same stage drawn from those.
  const staleFrames = [
    ...new Set(remade.filter((k) => !k.startsWith('frame_')).flatMap((k) => (drawnFrom.get(k) || []).filter((f) => results.has(f)))),
  ].filter((f) => !remade.includes(f));
  const keys = [...remade, ...(withFrames ? staleFrames : [])].join(' ');
  const flagged = frames.filter((f) => {
    const v = current.get(f.key);
    return v && v.verdict !== 'ok';
  });

  const copyKeys = async () => {
    try {
      await navigator.clipboard.writeText(keys);
      setMessage({ kind: 'ok', text: 'Copied. Paste them into "Make these again" in the runner.' });
    } catch {
      setMessage({ kind: 'error', text: 'The browser would not copy; select the keys in the box instead.' });
    }
  };

  return (
    <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">Check the pictures</h2>
          <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
            While the runner waits after the references, and again after the frames, Gemini looks at each picture
            against its prompt, and each frame beside the pictures it was drawn from, and lists the ones to make again.
          </p>
        </div>
        <HelpPopover
          title="Checking the pictures"
          text="Choose the storyboard's output folder (outputs/<storyboard> on the pod, or its copy in Google Drive), or a zip of it downloaded from Drive. The pictures are found by their keys, using the newest take of each and skipping the 'replaced' folder. Add the storyboard zip or storyboard.json if this run's clips or settings have changed since you exported it; otherwise the run's own storyboard is used. Check the references while the runner waits after them, before it draws the frames: every frame of a person or place copies its reference, so a character sheet with a sash its description lacks, or a bare ground drawn with trees, spoils every frame drawn from it. Gemini flags those, and in the frames wrong people, impossible layouts, extra hands, readable text, a missing subject, a copied pose or framing, and a different look. A reference made again after its frames were drawn adds those frames to the keys. A picture you remake is checked again when you choose the folder again. Each picture is one Gemini call with its pictures, counted in the run's usage and spending cap."
        />
      </div>

      <div className="flex flex-wrap gap-2.5">
        <input ref={folderInputRef} type="file" multiple onChange={handleChoose} className="hidden" aria-label="Choose output folder" />
        <input
          ref={filesInputRef}
          type="file"
          multiple
          accept=".zip,.json,image/png,image/jpeg,image/webp"
          onChange={handleChoose}
          className="hidden"
          aria-label="Choose files or zips"
        />
        <button type="button" disabled={running} onClick={() => folderInputRef.current?.click()} className={buttonClass}>
          Choose the output folder
        </button>
        <button type="button" disabled={running} onClick={() => filesInputRef.current?.click()} className={buttonClass}>
          Choose zips or images
        </button>
        {files.length > 0 && (
          <button type="button" disabled={running} onClick={clear} className={buttonClass}>
            Clear
          </button>
        )}
      </div>

      {!storyboard ? (
        <p className="text-sm text-[#6B655E] dark:text-[#A69F93]">Write the run's clips first, or add its storyboard zip.</p>
      ) : frames.length === 0 ? (
        <p className="text-sm text-[#6B655E] dark:text-[#A69F93]">
          This storyboard draws no pictures: turn on "first frames" or reference pictures in the storyboard options.
        </p>
      ) : (
        files.length > 0 && (
          <div className="text-sm text-[#3F3A35] dark:text-[#D9D3C7] space-y-1">
            <p>
              Found {found.length} of {frames.length} pictures
              {givenStoryboard ? ' (from the storyboard you added)' : ''}.
              {missing.length > 0 &&
                ` Not found: ${missing
                  .slice(0, 6)
                  .map((f) => f.key)
                  .join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more` : ''}.`}
            </p>
            {current.size > 0 && (
              <p>
                Checked {current.size}: {counts.ok} fine, {counts.minor} with small problems, {counts.remake} to make
                again.
              </p>
            )}
          </div>
        )
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={running || toCheck.length === 0} onClick={runCheck} className={primaryClass}>
          <ScanEye className="h-4 w-4" aria-hidden="true" />
          {toCheck.length === 0
            ? current.size
              ? 'Every picture found is checked'
              : 'Check the pictures'
            : `Check ${toCheck.length}${current.size ? ' new' : ''} picture${toCheck.length === 1 ? '' : 's'}`}
        </button>
        {running && (
          <>
            <span className="text-sm text-[#6B655E] dark:text-[#A69F93]" aria-live="polite">
              {progress.done} of {progress.total}…
            </span>
            <button type="button" onClick={() => abortRef.current?.abort()} className={buttonClass}>
              Stop
            </button>
          </>
        )}
      </div>

      {message && (
        <p
          role="status"
          className={`flex items-start gap-2 text-sm ${message.kind === 'error' ? 'text-[#B3261E] dark:text-[#F2B8B5]' : 'text-[#2E6B3A] dark:text-[#9FD3A8]'}`}
        >
          {message.kind === 'error' ? (
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          )}
          {message.text}
        </p>
      )}

      {flagged.length > 0 && (
        <div className="space-y-3">
          <div className="space-y-2">
            <label htmlFor="frame-check-keys" className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7]">
              Make these again
            </label>
            <div className="flex gap-2">
              <input
                id="frame-check-keys"
                readOnly
                value={keys}
                onFocus={(e) => e.target.select()}
                className="w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm font-mono-tabular text-[#1C1917] dark:text-[#EDE8DF]"
              />
              <button type="button" disabled={!keys} onClick={copyKeys} className={buttonClass}>
                Copy
              </button>
            </div>
            <label className="inline-flex items-center gap-2 text-sm text-[#3F3A35] dark:text-[#D9D3C7]">
              <input type="checkbox" checked={includeMinor} onChange={(e) => setIncludeMinor(e.target.checked)} />
              Include pictures with small problems
            </label>
            {staleFrames.length > 0 && (
              <label className="flex items-start gap-2 text-sm text-[#3F3A35] dark:text-[#D9D3C7]">
                <input type="checkbox" className="mt-1" checked={withFrames} onChange={(e) => setWithFrames(e.target.checked)} />
                <span>
                  Also the {staleFrames.length} frame{staleFrames.length === 1 ? '' : 's'} already drawn from a reference made
                  again, which would keep the old one
                </span>
              </label>
            )}
          </div>

          <ul className="space-y-3">
            {flagged.map((frame) => {
              const verdict = current.get(frame.key)!;
              const thumb = thumbs.get(frame.key);
              return (
                <li
                  key={frame.key}
                  className="flex gap-3 rounded-lg border border-[#EAE5DA] dark:border-[#2C2834] bg-[#FAF8F4] dark:bg-[#131217] p-3"
                >
                  {thumb && <img src={thumb} alt={`Picture ${frame.key}`} className="w-40 h-auto rounded shrink-0 self-start" />}
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF]">
                      <span className="font-mono-tabular">{frame.key}</span>{' '}
                      <span
                        className={
                          verdict.verdict === 'remake'
                            ? 'text-[#B3261E] dark:text-[#F2B8B5]'
                            : 'text-[#7A5B1F] dark:text-[#DFC180]'
                        }
                      >
                        {verdict.verdict === 'remake' ? 'make again' : 'small problems'}
                      </span>
                    </p>
                    {frame.narration && (
                      <p className="text-xs text-[#6B655E] dark:text-[#A69F93]">“{frame.narration}”</p>
                    )}
                    <ul className="text-sm text-[#3F3A35] dark:text-[#D9D3C7] list-disc pl-5">
                      {verdict.problems.map((problem, i) => (
                        <li key={i}>
                          <span className="font-medium">{PROBLEM_LABELS[problem.kind]}</span>
                          {problem.severity === 'minor' ? ' (small)' : ''}: {problem.detail}
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
