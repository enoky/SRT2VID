import type { SrtCue, SrtParseResult } from '../types';

const TIMESTAMP_RE =
  /(\d+):(\d\d):(\d\d)[,.](\d{1,3})\s*-+>\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})/;

function parseTimeParts(h: string, m: string, s: string, msStr: string): number {
  const hours = Number(h);
  const mins = Number(m);
  const secs = Number(s);
  let ms = Number(msStr);
  if (msStr.length === 1) ms *= 100;
  else if (msStr.length === 2) ms *= 10;
  return hours * 3600 + mins * 60 + secs + ms / 1000;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

function unescapeHtml(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (body.startsWith('#')) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    const mapped = NAMED_ENTITIES[body.toLowerCase()];
    return mapped !== undefined ? mapped : full;
  });
}

function cleanCueText(raw: string): string {
  let text = raw;
  // Strip ASS/SSA override tags such as {\an8}
  text = text.replace(/\{\\[^}]*\}/g, '');
  // Strip HTML-style tags such as <i>, </i>, <font color="...">
  text = text.replace(/<[^>]+>/g, '');
  // Unescape HTML entities
  text = unescapeHtml(text);
  // Turn multi-line text into one line and collapse whitespace
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

export function decodeSrtBytes(bytes: Uint8Array): {
  text: string;
  encoding: 'utf-8' | 'windows-1252';
  hadBom: boolean;
} {
  const hasUtf8Bom =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const cleaned = decoded.startsWith('\uFEFF') ? decoded.slice(1) : decoded;
    return { text: cleaned, encoding: 'utf-8', hadBom: hasUtf8Bom || decoded.startsWith('\uFEFF') };
  } catch {
    const decoded = new TextDecoder('windows-1252').decode(bytes);
    const cleaned = decoded.startsWith('\uFEFF') ? decoded.slice(1) : decoded;
    return { text: cleaned, encoding: 'windows-1252', hadBom: decoded.startsWith('\uFEFF') };
  }
}

export function parseSrt(
  rawText: string,
  encoding: 'utf-8' | 'windows-1252' = 'utf-8',
  hadBom = false
): SrtParseResult {
  const repairs: string[] = [];
  if (encoding === 'windows-1252') {
    repairs.push('Decoded as Windows-1252 after UTF-8 decoding failed.');
  }
  if (hadBom || rawText.startsWith('\uFEFF')) {
    repairs.push('Stripped UTF-8 byte order mark (BOM).');
  }

  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  interface RawMatch {
    lineIndex: number;
    start: number;
    end: number;
  }

  const matches: RawMatch[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TIMESTAMP_RE);
    if (m) {
      const start = parseTimeParts(m[1], m[2], m[3], m[4]);
      const end = parseTimeParts(m[5], m[6], m[7], m[8]);
      matches.push({ lineIndex: i, start, end });
    }
  }

  let droppedEmpty = 0;
  let fixedReversed = 0;
  const cues: SrtCue[] = [];

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextLineIndex = i + 1 < matches.length ? matches[i + 1].lineIndex : lines.length;
    const bodyLines = lines.slice(cur.lineIndex + 1, nextLineIndex);

    // Trim trailing empty lines
    while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === '') {
      bodyLines.pop();
    }
    // If there is a following cue, strip a trailing cue-index number line
    if (
      i + 1 < matches.length &&
      bodyLines.length > 0 &&
      /^\d+$/.test(bodyLines[bodyLines.length - 1].trim())
    ) {
      bodyLines.pop();
      while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === '') {
        bodyLines.pop();
      }
    }

    const cleaned = cleanCueText(bodyLines.join(' '));
    if (!cleaned) {
      droppedEmpty++;
      continue;
    }

    let start = cur.start;
    let end = cur.end;
    if (end < start) {
      end = start;
      fixedReversed++;
    }

    cues.push({
      number: cues.length + 1,
      start,
      end,
      text: cleaned,
    });
  }

  if (droppedEmpty > 0) {
    repairs.push(`Dropped ${droppedEmpty} empty cue${droppedEmpty === 1 ? '' : 's'}.`);
  }
  if (fixedReversed > 0) {
    repairs.push(
      `Clamped ${fixedReversed} cue${fixedReversed === 1 ? '' : 's'} whose end time was before start time.`
    );
  }

  const totalDuration = cues.reduce((max, c) => Math.max(max, c.end), 0);

  return {
    cues,
    totalDuration,
    repairs,
    encoding,
  };
}
