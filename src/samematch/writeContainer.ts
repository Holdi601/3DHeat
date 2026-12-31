/** A `.3dheat` container made in the page (docs/container.md): stored members by their bytes, wherever those lie. */

import { crc32, dosTime } from '../data/zipWrite';
import type { ContainerManifest, ContainerMember } from '../data/container';

export interface MemberIn {
  name: string;
  role: string;
  data: Blob;
  /** Known already (copied out of another container), else worked out here. */
  crc?: number;
  sha256?: string;
  rows?: number | null;
  more?: Partial<ContainerMember>;
}

const LIMIT = 0xffffffff;

const media = (name: string) => (/\.(parquet|pq)$/i.test(name) ? 'application/vnd.apache.parquet' : /\.json$/i.test(name) ? 'application/json' : 'application/octet-stream');

async function hex(data: ArrayBuffer): Promise<string | undefined> {
  // A page without a secure origin has no digests: the member then names none.
  if (!globalThis.crypto?.subtle) return undefined;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The container as a file; every member stored as it is, nothing copied that is on disk already. */
export async function writeContainer(name: string, head: Omit<ContainerManifest, 'format' | 'format_version' | 'roles' | 'members'>, members: MemberIn[], when = new Date(0)): Promise<File> {
  const done: { name: string; data: Blob; crc: number }[] = [];
  const list: ContainerMember[] = [];
  const roles: Record<string, string> = {};
  for (const m of members) {
    let { crc, sha256 } = m;
    if (crc === undefined || sha256 === undefined) {
      const bytes = await m.data.arrayBuffer();
      crc ??= crc32(new Uint8Array(bytes));
      sha256 ??= await hex(bytes);
    }
    done.push({ name: m.name, data: m.data, crc });
    roles[m.role] ??= m.name;
    list.push({ ...m.more, name: m.name, role: m.role, media_type: media(m.name), compression: 'stored', bytes: m.data.size, sha256: sha256 ?? '', ...(m.rows !== undefined ? { rows: m.rows } : {}) });
  }
  const manifest = { format: '3dheat', format_version: '1.0', ...head, roles, members: list };
  const text = new TextEncoder().encode(JSON.stringify(manifest));
  const all = [{ name: 'manifest.json', data: new Blob([text]), crc: crc32(text) }, ...done];
  const { time, date } = dosTime(when);
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let at = 0;
  for (const m of all) {
    const n = new TextEncoder().encode(m.name);
    const size = m.data.size;
    if (at + size > LIMIT) throw new Error('too large for one file');
    const l = new Uint8Array(30 + n.length);
    const lv = new DataView(l.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, m.crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, n.length, true);
    l.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, m.crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, at, true);
    c.set(n, 46);
    central.push(c);
    parts.push(l, m.data);
    at += l.length + size;
  }
  const cd = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, all.length, true);
  ev.setUint16(10, all.length, true);
  ev.setUint32(12, cd, true);
  ev.setUint32(16, at, true);
  return new File([...parts, ...central, end], name, { lastModified: when.getTime() });
}
