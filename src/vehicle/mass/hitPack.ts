/**
 * A vehicle's hits as one file for a session (docs/vehicle-hits.md, "In a session"): the hits on the vehicle shown
 * (its grouping, every hit, unfiltered) with only the names, players, shells and matches they use, packed as the
 * worker's columns - about 60 bytes a hit before compression - so a member's hit analysis holds the same hits as
 * the host's and every filter answers the same. The host publishes it by its hash (`session/dataShare.ts`); a
 * member loads it into its own worker (`hitWorker.ts`, `pack`).
 *
 *   'HHP1', u32 header bytes, the header (JSON), padding to 8, then each column (`COLUMN_NAMES` order) and the
 *   worked-out speed, speed source, descent and descent source, each padded to 8.
 *
 * A match's file index is the host's: a member cannot open the host's files, so it is -1 here.
 */

import { HitStore } from './store';
import { COLUMN_NAMES, COLUMN_TYPES, type HitColumns, type HitMatch } from './types';

const MAGIC = 0x31504848; // 'HHP1'

export interface HitPackHead {
  format: '3dheat-hitpack';
  version: 1;
  vehicle: string;
  grouping: string;
  n: number;
  vehicles: string[];
  players: string[];
  teams: string[];
  ammoTypes: string[];
  ammoNames: string[];
  matches: HitMatch[];
}

const pad8 = (n: number) => (n + 7) & ~7;

/** The rows `rows` of `store` as a pack. */
export function packHits(store: HitStore, rows: ArrayLike<number>, vehicle: string, grouping: string): ArrayBuffer {
  const n = rows.length;
  const c = store.cols;
  /** A column's codes on a list of only the names used, '' first. */
  const remap = (col: ArrayLike<number>, list: readonly string[]) => {
    const to = new Map<number, number>([[0, 0]]);
    const out: string[] = [''];
    const codes = new Uint32Array(n);
    for (let k = 0; k < n; k++) {
      const v = col[rows[k]];
      let m = to.get(v);
      if (m === undefined) {
        m = out.length;
        out.push(list[v] ?? '');
        to.set(v, m);
      }
      codes[k] = m;
    }
    return { codes, list: out, to };
  };
  // Victims and attackers share the vehicles' list; players both sides theirs, teams theirs.
  const joint = (a: ArrayLike<number>, b: ArrayLike<number>, list: readonly string[]) => {
    const to = new Map<number, number>([[0, 0]]);
    const out: string[] = [''];
    const code = (v: number) => {
      let m = to.get(v);
      if (m === undefined) {
        m = out.length;
        out.push(list[v] ?? '');
        to.set(v, m);
      }
      return m;
    };
    const ca = new Uint32Array(n), cb = new Uint32Array(n);
    for (let k = 0; k < n; k++) {
      ca[k] = code(a[rows[k]]);
      cb[k] = code(b[rows[k]]);
    }
    return { a: ca, b: cb, list: out };
  };
  const veh = joint(c.victim, c.attacker, store.vehicles.list);
  const pl = joint(c.victimPlayer, c.attackerPlayer, store.players.list);
  const tm = joint(c.victimTeam, c.attackerTeam, store.teams.list);
  const at = remap(c.ammoType, store.ammoTypes.list);
  const an = remap(c.ammoName, store.ammoNames.list);
  // Matches: only those the rows are from, in order of first use.
  const mTo = new Map<number, number>();
  const matches: HitMatch[] = [];
  const mc = new Uint32Array(n);
  for (let k = 0; k < n; k++) {
    const v = c.match[rows[k]];
    let m = mTo.get(v);
    if (m === undefined) {
      m = matches.length;
      matches.push({ ...store.matches[v], file: -1 });
      mTo.set(v, m);
    }
    mc[k] = m;
  }
  const head: HitPackHead = { format: '3dheat-hitpack', version: 1, vehicle, grouping, n, vehicles: veh.list, players: pl.list, teams: tm.list, ammoTypes: at.list, ammoNames: an.list, matches };
  const own: Partial<Record<keyof HitColumns, ArrayLike<number>>> = {
    match: mc,
    victim: veh.a,
    attacker: veh.b,
    victimPlayer: pl.a,
    attackerPlayer: pl.b,
    victimTeam: tm.a,
    attackerTeam: tm.b,
    ammoType: at.codes,
    ammoName: an.codes,
  };
  const cols = COLUMN_NAMES.map((k) => {
    const T = COLUMN_TYPES[k];
    const out = new T(n);
    const src = own[k];
    if (src) for (let i = 0; i < n; i++) out[i] = src[i];
    else {
      const from = c[k] as ArrayLike<number>;
      for (let i = 0; i < n; i++) out[i] = from[rows[i]];
    }
    return out as unknown as Uint8Array;
  });
  const derived = [new Uint16Array(n), new Uint8Array(n), new Int16Array(n), new Uint8Array(n)];
  const done = store.derived;
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    if (r >= done) continue;
    derived[0][i] = store.speed[r];
    derived[1][i] = store.speedSrc[r];
    derived[2][i] = store.descent[r];
    derived[3][i] = store.descentSrc[r];
  }
  const json = new TextEncoder().encode(JSON.stringify(head));
  const parts = [...cols, ...derived] as unknown as Uint8Array[];
  const at0 = pad8(8 + json.length);
  let size = at0;
  for (const p of parts) size += pad8(p.byteLength);
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, json.length, true);
  new Uint8Array(buf, 8, json.length).set(json);
  let o = at0;
  for (const p of parts) {
    new Uint8Array(buf, o, p.byteLength).set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
    o += pad8(p.byteLength);
  }
  return buf;
}

/** Whether `buf` is a hit pack. */
export function isHitPack(buf: ArrayBuffer): boolean {
  return buf.byteLength >= 8 && new DataView(buf).getUint32(0, true) === MAGIC;
}

/** A pack as a store of its own (the worker's whole load on a member); throws on a pack that does not read. */
export function storeFromPack(buf: ArrayBuffer): { store: HitStore; head: HitPackHead } {
  if (!isHitPack(buf)) throw new Error('not a hit pack');
  const dv = new DataView(buf);
  const len = dv.getUint32(4, true);
  if (8 + len > buf.byteLength) throw new Error('hit pack: header');
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len))) as HitPackHead;
  if (head.format !== '3dheat-hitpack' || head.version !== 1 || !(head.n >= 0)) throw new Error('hit pack: format');
  const n = head.n;
  for (const list of [head.vehicles, head.players, head.teams, head.ammoTypes, head.ammoNames]) {
    if (!Array.isArray(list) || list[0] !== '' || new Set(list).size !== list.length || list.some((x) => typeof x !== 'string')) throw new Error('hit pack: lists');
  }
  if (!Array.isArray(head.matches)) throw new Error('hit pack: matches');
  let o = pad8(8 + len);
  const take = <T extends ArrayBufferView>(T: { new (b: ArrayBuffer, o: number, n: number): T; BYTES_PER_ELEMENT: number }): T => {
    const bytes = n * T.BYTES_PER_ELEMENT;
    if (o + bytes > buf.byteLength) throw new Error('hit pack: short');
    const a = new T(buf, o, n);
    o += pad8(bytes);
    return a;
  };
  const cols = { n } as HitColumns;
  for (const k of COLUMN_NAMES) (cols as unknown as Record<string, unknown>)[k] = take(COLUMN_TYPES[k] as never);
  const speed = take(Uint16Array), speedSrc = take(Uint8Array), descent = take(Int16Array), descentSrc = take(Uint8Array);
  // Every code within its list, so nothing reads past one.
  const within = (col: ArrayLike<number>, size: number) => {
    for (let i = 0; i < n; i++) if (col[i] >= size) throw new Error('hit pack: codes');
  };
  within(cols.victim, head.vehicles.length);
  within(cols.attacker, head.vehicles.length);
  within(cols.victimPlayer, head.players.length);
  within(cols.attackerPlayer, head.players.length);
  within(cols.victimTeam, head.teams.length);
  within(cols.attackerTeam, head.teams.length);
  within(cols.ammoType, head.ammoTypes.length);
  within(cols.ammoName, head.ammoNames.length);
  within(cols.match, head.matches.length);
  const store = new HitStore();
  for (const s of head.vehicles) store.vehicles.code(s);
  for (const s of head.players) store.players.code(s);
  for (const s of head.teams) store.teams.code(s);
  for (const s of head.ammoTypes) store.ammoTypes.code(s);
  for (const s of head.ammoNames) store.ammoNames.code(s);
  for (const m of head.matches) store.matches.push({ ...m, file: -1, started: typeof m.started === 'number' ? m.started : NaN });
  store.appendRows(cols, { speed, speedSrc, descent, descentSrc });
  return { store, head };
}
