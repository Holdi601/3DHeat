/**
 * Reading a tar archive as it is published, without unpacking it to disk: also
 * one cut into parts (`.tar.aa`, `.tar.ab`, ...), which are read one after the
 * other as if they were whole. Sixteen megabytes are in memory at a time.
 */

export interface TarEntry {
  name: string;
  /** The file's bytes; only good until the next entry is asked for. */
  data: Uint8Array;
}

const BLOCK = 512;
const CHUNK = 16 * 1024 * 1024;

const text = (b: Uint8Array, at: number, n: number): string => {
  let s = '';
  for (let i = at; i < at + n && b[i]; i++) s += String.fromCharCode(b[i]);
  return s;
};

/** A size field: octal digits, or (from 8 GB) a big-endian number with the top bit set. */
function sizeAt(b: Uint8Array, at: number): number {
  if (b[at] & 0x80) {
    let v = 0;
    for (let i = at + 4; i < at + 12; i++) v = v * 256 + b[i];
    return v;
  }
  return parseInt(text(b, at, 12).trim() || '0', 8);
}

export class TarError extends Error {}

/** The parts of one archive in order: `.aa` before `.ab`, `.001` before `.002`. Different archives stay apart. */
export function tarGroups<F extends { name: string }>(files: F[]): Array<{ name: string; parts: F[] }> {
  const groups = new Map<string, F[]>();
  for (const f of files) {
    const m = /^(.*\.tar)(\.[a-z]{2}|\.\d{2,4})?$/i.exec(f.name);
    if (!m) continue;
    const g = groups.get(m[1]);
    if (g) g.push(f);
    else groups.set(m[1], [f]);
  }
  return [...groups]
    .map(([name, parts]) => ({ name, parts: parts.sort((a, b) => (a.name < b.name ? -1 : 1)) }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The parts missing at the start or in between, by their endings. (A missing last part shows only at the end of the reading.) */
export function missingParts(parts: Array<{ name: string }>): string[] {
  const ends = parts.map((p) => /\.([a-z]{2})$/i.exec(p.name)?.[1].toLowerCase());
  if (ends.some((e) => !e)) return [];
  const no = (e: string) => (e.charCodeAt(0) - 97) * 26 + e.charCodeAt(1) - 97;
  const out: string[] = [];
  let want = 0;
  for (const e of ends as string[]) {
    for (; want < no(e); want++) out.push(String.fromCharCode(97 + Math.floor(want / 26), 97 + (want % 26)));
    want = no(e) + 1;
  }
  return out;
}

/** Every file in the archive, in order. `whole` says at the end whether the archive ended as a tar does. */
export async function* tarEntries(parts: Blob[], progress?: (bytes: number, of: number) => void, chunk = CHUNK): AsyncGenerator<TarEntry, { whole: boolean }> {
  const total = parts.reduce((a, p) => a + p.size, 0);
  let part = 0;
  let inPart = 0;
  let done = 0;
  let buf: Uint8Array = new Uint8Array(0);
  let at = 0;
  /** At least `n` bytes from `at` on, if there are that many. */
  const fill = async (n: number): Promise<boolean> => {
    while (buf.length - at < n) {
      while (part < parts.length && inPart >= parts[part].size) {
        part++;
        inPart = 0;
      }
      if (part >= parts.length) return false;
      const want = Math.max(chunk, n);
      const b = new Uint8Array(await parts[part].slice(inPart, inPart + want).arrayBuffer());
      if (!b.length) throw new TarError('read');
      inPart += b.length;
      done += b.length;
      if (at === buf.length) buf = b;
      else {
        const j = new Uint8Array(buf.length - at + b.length);
        j.set(buf.subarray(at));
        j.set(b, buf.length - at);
        buf = j;
      }
      at = 0;
      progress?.(done, total);
    }
    return true;
  };
  let long: string | null = null;
  for (;;) {
    if (!(await fill(BLOCK))) return { whole: false };
    if (buf[at] === 0) return { whole: true };
    if (text(buf, at + 257, 5) !== 'ustar') throw new TarError('format');
    const size = sizeAt(buf, at + 124);
    if (!Number.isFinite(size) || size < 0) throw new TarError('format');
    const type = String.fromCharCode(buf[at + 156] || 48);
    const prefix = text(buf, at + 345, 155);
    const own = text(buf, at, 100);
    const name = long ?? (prefix && !text(buf, at + 257, 8).startsWith('ustar  ') ? `${prefix}/${own}` : own);
    at += BLOCK;
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    if (!(await fill(size))) return { whole: false };
    const data = buf.subarray(at, at + size);
    if (type === 'L') long = text(data, 0, size);
    else if (type === 'x') long = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(new TextDecoder().decode(data))?.[1] ?? null;
    else {
      long = null;
      if (type === '0') yield { name, data };
    }
    // The padding may be cut off after the very last file.
    await fill(padded);
    at = Math.min(buf.length, at + padded);
  }
}
