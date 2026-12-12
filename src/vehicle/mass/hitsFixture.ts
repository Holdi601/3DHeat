/**
 * For the tests (`coreHits.test.ts`): made-up vehicle hits as files' blocks, and a stand-in for the native core's
 * hit store that speaks its protocol (`HitStoreAppend`, `HitStoreCount`, `HitStoreSelect`, `HitStoreRelease`). The
 * real core is held to the same answers by the shared vectors (`native/vectors/hits`,
 * `native/crates/core/tests/hit_vectors.rs`). Every name here is made up.
 */

import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf';
import { EnvelopeSchema, ErrorCode, ProtocolVersion, type Envelope } from '../../data/native/gen/heat3d/v1/heat3d_pb';
import { allocColumns, FLAG_DIR, FLAG_DIST, FLAG_LOCAL, FLAG_POSE, FLAG_RESULT_KNOWN, FLAG_WON, FLAG2_DAMAGE, FLAG2_SPEED, NONE16, type HitBlock } from './types';

const VEHICLES = ['tank_a', 'tank_b', 'tank_c', 'spaa_d', 'td_e', 'tank_f', 'heli_g'];
const AMMO = [['APFSDS', '120mm_dart'], ['HE', '105mm_he'], ['APDS', '30mm_apds'], ['HEAT-FS', '90mm_heatfs'], ['APHE', '75mm_aphe'], ['ATGM', '130mm_9m120_1']];

/** A seeded random source (the same blocks every run). */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

/** `files` matches of `hits` hits each, on a handful of vehicles, with every column filled the way the scan fills it. */
export function syntheticBlocks(seed: number, files: number, hits: number): HitBlock[] {
  const R = rng(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(R() * xs.length)];
  const out: HitBlock[] = [];
  for (let f = 0; f < files; f++) {
    const n = Math.max(0, Math.round(hits * (0.5 + R())));
    // Each file's own short dictionaries, in its own order: the store merges them.
    const vehicles = ['', ...VEHICLES.filter(() => R() < 0.8)];
    if (vehicles.length < 3) vehicles.push('tank_a', 'tank_b');
    const players = ['', ...Array.from({ length: 6 }, (_, k) => `p${(f * 3 + k) % 11}`)];
    const teams = ['', '1', '2'];
    const ammo = AMMO.filter(() => R() < 0.8);
    if (!ammo.length) ammo.push(AMMO[0]);
    const ammoTypes = ['', ...ammo.map((a) => a[0])];
    const ammoNames = ['', ...ammo.map((a) => a[1])];
    const c = allocColumns(n);
    for (let i = 0; i < n; i++) {
      c.match[i] = 0;
      c.time[i] = Math.round(R() * 1800 * 10) / 10;
      c.victim[i] = 1 + Math.floor(R() * (vehicles.length - 1));
      c.attacker[i] = 1 + Math.floor(R() * (vehicles.length - 1));
      c.victimPlayer[i] = 1 + Math.floor(R() * 6);
      c.attackerPlayer[i] = 1 + Math.floor(R() * 6);
      c.victimTeam[i] = 1 + (i % 2);
      c.attackerTeam[i] = 2 - (i % 2);
      c.part[i] = R() < 0.7 ? Math.floor(R() * 3) : -1;
      const a = 1 + Math.floor(R() * ammo.length);
      c.ammoType[i] = a;
      c.ammoName[i] = a;
      c.calibre[i] = R() < 0.9 ? [1200, 1050, 300, 900, 750, 1300][a - 1] ?? 0 : 0;
      let flags = 0;
      if (R() < 0.8) {
        flags |= FLAG_LOCAL;
        c.lx[i] = Math.round((R() * 6 - 3) * 1000);
        c.ly[i] = Math.round(R() * 2000);
        c.lz[i] = Math.round((R() * 2 - 1) * 1000);
      } else c.lx[i] = c.ly[i] = c.lz[i] = NONE16;
      if (R() < 0.75) {
        flags |= FLAG_DIR;
        const x = R() * 2 - 1, y = R() * 0.4 - 0.3, z = R() * 2 - 1, l = Math.hypot(x, y, z) || 1;
        c.dx[i] = Math.round((x / l) * 127);
        c.dy[i] = Math.round((y / l) * 127);
        c.dz[i] = Math.round((z / l) * 127);
      } else c.dx[i] = c.dy[i] = c.dz[i] = -128;
      if (R() < 0.5) {
        flags |= FLAG_POSE;
        c.yaw[i] = Math.round((R() * 6 - 3) * 1e4);
        c.pitch[i] = Math.round((R() * 0.4 - 0.1) * 1e4);
      } else c.yaw[i] = c.pitch[i] = NONE16;
      if (R() < 0.85) {
        flags |= FLAG_DIST;
        c.dist[i] = Math.round((50 + R() * 2500) * 4);
        c.dh[i] = Math.round((R() * 40 - 20) * 4);
      } else {
        c.dist[i] = 0xffff;
        c.dh[i] = NONE16;
      }
      if (R() < 0.6) flags |= FLAG_RESULT_KNOWN | (R() < 0.5 ? FLAG_WON : 0);
      c.flags[i] = flags;
      c.result[i] = Math.floor(R() * 5);
      c.effects[i] = Math.floor(R() * (1 << 22)) & Math.floor(R() * (1 << 22));
      let f2 = 0;
      if (R() < 0.1) {
        f2 |= FLAG2_SPEED;
        c.speed[i] = 300 + Math.floor(R() * 900);
      }
      if (R() < 0.1) {
        f2 |= FLAG2_DAMAGE;
        c.damage[i] = Math.floor(R() * 1000);
      }
      c.flags2[i] = f2;
    }
    out.push({
      cols: c,
      vehicles,
      players,
      teams,
      ammoTypes,
      ammoNames,
      match: { id: `m${f}`, file: f, map: pick(['map_one', 'map_two', 'map_three']), mode: pick(['RB ground', 'AB ground']), started: Date.UTC(2026, 10, 1 + f), gameVersion: pick(['1.0', '1.1']), converterVersion: '0.2.4', winner: pick(['1', '2', '']) },
      rows: n * 3,
      kept: n,
      ms: 1,
      native: false,
    });
  }
  return out;
}

const pad8 = (n: number) => Math.ceil(n / 8) * 8;

/** A frame as the core sends one: length, envelope, padding, payload. */
export function frameOf(env: Envelope, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  const bytes = toBinary(EnvelopeSchema, env);
  const start = pad8(4 + bytes.length);
  const out = new Uint8Array(start + payload.length);
  new DataView(out.buffer).setUint32(0, bytes.length, true);
  out.set(bytes, 4);
  out.set(payload, start);
  return out;
}

/** Buffers laid out as the core lays out a reply's payload: each at an 8-byte boundary. */
export class PayloadWriter {
  bytes: number[] = [];
  push(b: Uint8Array): { offset: bigint; length: bigint } {
    while (this.bytes.length % 8) this.bytes.push(0);
    const offset = this.bytes.length;
    for (let k = 0; k < b.length; k++) this.bytes.push(b[k]);
    return { offset: BigInt(offset), length: BigInt(b.length) };
  }
  done(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

interface FakeStore {
  schema: { name: string; width: number }[];
  data: Uint8Array[];
  rows: number;
}

/** How many hits hold each code of a column (`width` bytes an element, unsigned), up to the largest held. */
export function countColumn(data: Uint8Array, width: number, rows: number): number[] {
  const out: number[] = [];
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < rows; i++) {
    const v = width === 1 ? dv.getUint8(i) : width === 2 ? dv.getUint16(i * 2, true) : dv.getUint32(i * 4, true);
    while (out.length <= v) out.push(0);
    out[v]++;
  }
  return out;
}

/**
 * The core's hit store as a `fetch` stand-in: what `CoreHits` sends, answered as `hits.rs` answers it. `available`
 * and `reserve` are the machine's memory it reports; `refuseAfter`: rows past which it answers `full`.
 */
export function fakeCore(opts: { available?: number; reserve?: number; refuseAfter?: number } = {}) {
  const stores = new Map<number, FakeStore>();
  let next = 1;
  const calls: string[] = [];
  const info = (handle: number, s: FakeStore | undefined, full: boolean) => ({
    handle: BigInt(handle),
    rows: BigInt(s?.rows ?? 0),
    bytes: BigInt(s ? s.data.reduce((a, d) => a + d.length, 0) : 0),
    totalBytes: 64n << 30n,
    availableBytes: BigInt(opts.available ?? 32 * 1024 ** 3),
    reserveBytes: BigInt(opts.reserve ?? 2 * 1024 ** 3),
    full,
  });
  const answer = (env: Envelope, input: Uint8Array): Uint8Array => {
    const b = env.body;
    const out = new PayloadWriter();
    const reply = (body: MessageInitShape<typeof EnvelopeSchema>['body']) => frameOf(create(EnvelopeSchema, { protocol: ProtocolVersion.CURRENT, replyTo: env.id, body }), out.done());
    calls.push(b.case ?? '');
    switch (b.case) {
      case 'hitStoreAppend': {
        let h = Number(b.value.handle);
        if (h === 0) {
          stores.clear();
          h = next++;
          stores.set(h, { schema: b.value.columns.map((c) => ({ name: c.name, width: c.width })), data: b.value.columns.map(() => new Uint8Array(0)), rows: 0 });
        }
        const s = stores.get(h);
        if (!s) return reply({ case: 'error', value: { code: ErrorCode.INTERNAL, message: `no hit store ${h}` } });
        const rows = Number(b.value.rows);
        if (opts.refuseAfter !== undefined && rows > 0 && s.rows + rows > opts.refuseAfter) return reply({ case: 'hitStoreInfo', value: info(h, s, true) });
        let at = 0;
        s.schema.forEach((c, k) => {
          const add = input.subarray(at, at + rows * c.width);
          const d = new Uint8Array(s.data[k].length + add.length);
          d.set(s.data[k]);
          d.set(add, s.data[k].length);
          s.data[k] = d;
          at += pad8(rows * c.width);
        });
        s.rows += rows;
        return reply({ case: 'hitStoreInfo', value: info(h, s, false) });
      }
      case 'hitStoreCount': {
        const s = stores.get(Number(b.value.handle))!;
        const counts = b.value.columns.map((name) => {
          const k = s.schema.findIndex((c) => c.name === name);
          return out.push(new Uint8Array(Float64Array.from(countColumn(s.data[k], s.schema[k].width, s.rows)).buffer));
        });
        return reply({ case: 'hitStoreCounts', value: { counts, rows: BigInt(s.rows) } });
      }
      case 'hitStoreSelect': {
        const s = stores.get(Number(b.value.handle))!;
        const k = s.schema.findIndex((c) => c.name === b.value.column);
        const want = new Set(b.value.codes);
        const w = s.schema[k].width;
        const dv = new DataView(s.data[k].buffer);
        const idx: number[] = [];
        for (let i = 0; i < s.rows; i++) if (want.has(w === 1 ? dv.getUint8(i) : w === 2 ? dv.getUint16(i * 2, true) : dv.getUint32(i * 4, true))) idx.push(i);
        const from = Math.min(Number(b.value.offset), idx.length);
        const to = b.value.limit === 0n ? idx.length : Math.min(idx.length, from + Number(b.value.limit));
        const page = idx.slice(from, to);
        const index = out.push(new Uint8Array(Uint32Array.from(page).buffer));
        const columns = s.schema.map((c, j) => {
          const g = new Uint8Array(page.length * c.width);
          page.forEach((i, r) => g.set(s.data[j].subarray(i * c.width, (i + 1) * c.width), r * c.width));
          return out.push(g);
        });
        return reply({ case: 'hitStoreRows', value: { total: BigInt(idx.length), rows: BigInt(page.length), index, columns } });
      }
      case 'hitStoreRelease':
        stores.delete(Number(b.value.handle));
        return reply({ case: 'hitStoreInfo', value: info(Number(b.value.handle), undefined, false) });
      default:
        return reply({ case: 'error', value: { code: ErrorCode.UNSUPPORTED, message: 'not here' } });
    }
  };
  const fetch = async (_url: unknown, init?: { body?: Uint8Array }) => {
    const req = init!.body!;
    const len = new DataView(req.buffer, req.byteOffset).getUint32(0, true);
    const env = fromBinary(EnvelopeSchema, req.subarray(4, 4 + len));
    const frame = answer(env, req.subarray(pad8(4 + len)));
    return { ok: true, status: 200, arrayBuffer: async () => frame.slice().buffer };
  };
  return { fetch, stores, calls };
}
