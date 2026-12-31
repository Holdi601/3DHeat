/**
 * A table as a spreadsheet writes it, made plain. The CSV readers (`csv.ts`
 * here, `csv.rs` in the app) know one kind of file: UTF-8, a dot in the
 * numbers, the names in the first line. Excel in German, French and most other
 * languages writes `12,5`, in the computer's old character set or in UTF-16,
 * and some programs put `sep=;` above the names. Such a file is found by its
 * first bytes and rewritten once, before anything reads it; every other file
 * is left as it is and costs one look at its head.
 */

import { detectDelimiter, splitCsvLine } from './csvSplit';

export interface CsvQuirks {
  /** For `TextDecoder`. */
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';
  /** The first line is `sep=;`. */
  sepLine: boolean;
  /** Numbers have a decimal comma. */
  comma: boolean;
  delimiter: string;
}

const HEAD_BYTES = 1 << 16;
const SEP_LINE = /^sep=(.)(?:\r\n|\r|\n)/i;

/** The character set of a file, from its first bytes. */
export function encodingOf(b: Uint8Array): CsvQuirks['encoding'] {
  if (b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
  if (b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
  // Without a mark: half the bytes of plain letters are zero, and always the same half.
  let even = 0;
  let odd = 0;
  const n = Math.min(b.length, 4096) & ~1;
  for (let i = 0; i < n; i += 2) {
    if (b[i] === 0) even++;
    if (b[i + 1] === 0) odd++;
  }
  if (n >= 8 && odd > n * 0.35 && !even) return 'utf-16le';
  if (n >= 8 && even > n * 0.35 && !odd) return 'utf-16be';
  try {
    // The head may end in the middle of a character: no error with `stream`.
    new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: true });
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}

const COMMA = /^[+-]?(\d{1,3}(?:\.\d{3})+|\d+),(\d+)$/;
const DOT = /^[+-]?\d+\.\d+$/;

/** Whether the numbers of these lines have a decimal comma: some do, none has a dot, and it is not `1,234` for a thousand. */
export function decimalComma(lines: readonly string[], delimiter: string): boolean {
  let sure = false;
  for (const line of lines) {
    if (!line.includes(',')) {
      if (line.includes('.') && splitCsvLine(line, delimiter).some((f) => DOT.test(f))) return false;
      continue;
    }
    for (const f of splitCsvLine(line, delimiter)) {
      if (DOT.test(f)) return false;
      const m = COMMA.exec(f);
      // `0,125` and `1.234,5` can be nothing else; `1,234` can.
      if (m && (m[2].length !== 3 || m[1].length > 3 || m[1] === '0')) sure = true;
    }
  }
  return sure;
}

/** What is odd about a CSV's text, or null for a plain one. */
export function quirksOf(head: Uint8Array): CsvQuirks | null {
  const encoding = encodingOf(head);
  const text = new TextDecoder(encoding).decode(head, { stream: true });
  const sep = SEP_LINE.exec(text);
  const body = sep ? text.slice(sep[0].length) : text;
  // A recorder's description after '#' is no row (`race/adapters.ts`).
  const lines = body.split(/\r\n|\r|\n/).filter((l) => l.trim() && !l.startsWith('#'));
  if (lines.length > 1 && head.length >= HEAD_BYTES) lines.pop();
  const delimiter = sep ? sep[1] : detectDelimiter(lines.slice(0, 20).join('\n'));
  const comma = decimalComma(lines.slice(1), delimiter);
  return encoding === 'utf-8' && !sep && !comma ? null : { encoding, sepLine: !!sep, comma, delimiter };
}

const known = new WeakMap<File, Promise<CsvQuirks | null>>();

/** The same of a file, looked at once. */
export function csvQuirks(file: File): Promise<CsvQuirks | null> {
  let q = known.get(file);
  if (!q) known.set(file, (q = file.slice(0, HEAD_BYTES).arrayBuffer().then((b) => quirksOf(new Uint8Array(b)))));
  return q;
}

/** `12,5` to `12.5` in fields that are nothing but a number. Between commas only a quoted one can be. */
function toDots(delimiter: string): (text: string) => string {
  const edge = delimiter === ',' ? '"' : `["\\r\\n${delimiter === '\t' ? '\\t' : `\\${delimiter}`}]`;
  const [from, to] = delimiter === ',' ? ['"', '"'] : [`^|${edge}`, `$|${edge}`];
  const re = new RegExp(`(${from})( *[+-]?)(\\d{1,3}(?:\\.\\d{3})+|\\d+),(\\d+(?:[eE][+-]?\\d+)?)(?= *(?:${to}))`, 'g');
  return (text) => text.replace(re, (_, before: string, sign: string, whole: string, part: string) => `${before}${sign}${whole.replaceAll('.', '')}.${part}`);
}

/** The head of an odd file, as the readers would see it. */
export function plainText(bytes: ArrayBuffer, q: CsvQuirks): string {
  let text = new TextDecoder(q.encoding).decode(bytes, { stream: true });
  if (q.sepLine) text = text.replace(SEP_LINE, '');
  return q.comma ? toDots(q.delimiter)(text) : text;
}

const made = new WeakMap<File, Promise<File>>();

/** The file, plain: itself where it is plain already. */
export async function plainCsv(file: File): Promise<File> {
  const q = await csvQuirks(file);
  if (!q) return file;
  let p = made.get(file);
  if (!p) made.set(file, (p = rewrite(file, q)));
  return p;
}

async function rewrite(file: File, q: CsvQuirks): Promise<File> {
  const decoder = new TextDecoder(q.encoding);
  const encoder = new TextEncoder();
  const dots = q.comma ? toDots(q.delimiter) : (s: string) => s;
  const parts: BlobPart[] = [];
  const reader = file.stream().getReader();
  let rest = '';
  let first = q.sepLine;
  const put = (text: string) => {
    if (first && text) {
      text = text.replace(SEP_LINE, '');
      first = false;
    }
    if (text) parts.push(encoder.encode(dots(text)));
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
    // Whole lines only: a number is not cut in two.
    const end = rest.lastIndexOf('\n') + 1;
    if (!end) continue;
    put(rest.slice(0, end));
    rest = rest.slice(end);
  }
  put(rest + decoder.decode());
  return new File(parts, file.name, { type: file.type, lastModified: file.lastModified });
}

/** A text table's text, plain; any other file's as it is. */
export async function tableText(file: File): Promise<string> {
  return (/\.(csv|tsv|txt)$/i.test(file.name) ? await plainCsv(file) : file).text();
}
