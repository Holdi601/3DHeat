/**
 * A replay table's columns by name, read for the per-game suspicion modules:
 * numbers as float64 (NaN where empty), text as codes into a list of labels.
 * Only the columns asked for are read, a column chunk at a time (no row
 * objects), so a 500,000-row War Thunder table costs a few columns of memory.
 */

import { parquetMetadataAsync, parquetRead, type AsyncBuffer, type Compressors } from 'hyparquet';
import { decompress as zstd } from 'fzstd';
import { openContainer } from '../../../data/container';

const COMPRESSORS: Compressors = { ZSTD: (input, outputLength) => zstd(input, new Uint8Array(outputLength)) };

export interface TextColumn {
  codes: Int32Array;
  labels: string[];
}

/** Columns by name; a column the table lacks is absent. */
export interface Columns {
  n: number;
  num: Map<string, Float64Array>;
  text: Map<string, TextColumn>;
}

export function bufferOf(file: Blob): AsyncBuffer {
  return { byteLength: file.size, slice: (s: number, e?: number) => file.slice(s, e ?? file.size).arrayBuffer() };
}

function toNum(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

/**
 * The columns `numeric` (as numbers) and `textual` (as labels) of a parquet table; names the table does not have
 * are left out. Booleans read as 1 / 0.
 */
export async function readColumns(file: Blob, numeric: readonly string[], textual: readonly string[]): Promise<Columns> {
  const buf = bufferOf(file);
  const metadata = await parquetMetadataAsync(buf);
  const have = new Set(metadata.schema.slice(1).map((s) => s.name));
  const n = Number(metadata.num_rows);
  const num = new Map<string, Float64Array>();
  const text = new Map<string, TextColumn>();
  const dict = new Map<string, Map<string, number>>();
  for (const c of numeric) if (have.has(c)) num.set(c, new Float64Array(n).fill(NaN));
  for (const c of textual)
    if (have.has(c) && !num.has(c)) {
      text.set(c, { codes: new Int32Array(n), labels: [''] });
      dict.set(c, new Map([['', 0]]));
    }
  const columns = [...num.keys(), ...text.keys()];
  if (!columns.length || !n) return { n, num, text };
  await parquetRead({
    file: buf,
    metadata,
    columns,
    compressors: COMPRESSORS,
    onChunk: (chunk) => {
      const data = chunk.columnData as ArrayLike<unknown>;
      const start = chunk.rowStart;
      const count = Math.min(data.length, n - start);
      const out = num.get(chunk.columnName);
      if (out) {
        for (let i = 0; i < count; i++) out[start + i] = toNum(data[i]);
        return;
      }
      const t = text.get(chunk.columnName);
      const d = dict.get(chunk.columnName);
      if (!t || !d) return;
      for (let i = 0; i < count; i++) {
        const v = data[i];
        const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : String(v);
        let k = d.get(s);
        if (k === undefined) {
          k = t.labels.length;
          t.labels.push(s);
          d.set(s, k);
        }
        t.codes[start + i] = k;
      }
    },
  });
  return { n, num, text };
}

/** A text column's label at row i ('' where the column is absent). */
export function textAt(c: Columns, name: string, i: number): string {
  const t = c.text.get(name);
  return t ? t.labels[t.codes[i]] : '';
}

/** A number column's value at row i (NaN where the column is absent). */
export function numAt(c: Columns, name: string, i: number): number {
  const a = c.num.get(name);
  return a ? a[i] : NaN;
}

/** The code of `label` in a text column, -1 where it never occurs. */
export function codeOf(c: Columns, name: string, label: string): number {
  const t = c.text.get(name);
  return t ? t.labels.indexOf(label) : -1;
}

/** A picked match: its table, its sidecars by role, its manifest and match document where it came in a container. */
export interface MatchFiles {
  name: string;
  table: File;
  sidecars: Map<string, File>;
  manifest: Record<string, unknown> | null;
  doc: Record<string, unknown> | null;
}

/** A `.3dheat` container's table and sidecars, or a loose table with its sidecars beside it (`<stem>.<role>.parquet`). */
export async function matchFiles(files: File[]): Promise<MatchFiles | null> {
  const box = files.find((f) => /\.3dheat$/i.test(f.name));
  if (box) {
    const c = await openContainer(box);
    if (!c.table) return null;
    const sidecars = new Map<string, File>();
    for (const m of c.manifest.members ?? []) {
      if (!m.role || m.role === 'table' || m.role === 'manifest') continue;
      const f = await c.member(m.role).catch(() => null);
      if (f) sidecars.set(m.role, f);
    }
    const doc = (await c.json('match').catch(() => null)) as Record<string, unknown> | null;
    return { name: box.name.replace(/\.3dheat$/i, ''), table: c.table, sidecars, manifest: c.manifest as unknown as Record<string, unknown>, doc };
  }
  const tables = files.filter((f) => /\.parquet$/i.test(f.name));
  const stemOf = (f: File) => f.name.replace(/\.parquet$/i, '');
  const main = tables.find((f) => !tables.some((g) => g !== f && stemOf(f).startsWith(stemOf(g) + '.')));
  if (!main) return null;
  const stem = stemOf(main);
  const sidecars = new Map<string, File>();
  for (const f of tables) if (f !== main && stemOf(f).startsWith(stem + '.')) sidecars.set(stemOf(f).slice(stem.length + 1), f);
  const docFile = files.find((f) => f.name.toLowerCase() === `${stem.toLowerCase()}.match.json`);
  const doc = docFile ? ((await docFile.text().then(JSON.parse).catch(() => null)) as Record<string, unknown> | null) : null;
  return { name: stem, table: main, sidecars, manifest: null, doc };
}

/** The table's own reading instructions (the `heat3d` key in its footer), or null. */
export async function tableHints(file: Blob): Promise<Record<string, unknown> | null> {
  const md = await parquetMetadataAsync(bufferOf(file));
  const kv = md.key_value_metadata?.find((k) => k.key === 'heat3d');
  if (!kv?.value) return null;
  try {
    return JSON.parse(kv.value) as Record<string, unknown>;
  } catch {
    return null;
  }
}
