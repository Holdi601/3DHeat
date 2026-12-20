import { describe, expect, it } from 'vitest';
import { syntheticBlocks } from './hitsFixture';
import { HitStore } from './store';
import { isHitPack, packHits, storeFromPack } from './hitPack';
import { compileFilter } from './analyze';
import { rowsOf } from './queries';
import { COLUMN_NAMES } from './types';

function loaded(): HitStore {
  const s = new HitStore();
  for (const b of syntheticBlocks(5, 6, 400)) s.add(b);
  s.deriveFlights();
  return s;
}

describe('hit pack (a session shares the vehicle shown)', () => {
  it('carries the hits of a vehicle whole: the same hits, names and matches on the member', () => {
    const host = loaded();
    const vehicle = host.vehicles.list[host.cols.victim[0]];
    const rows = rowsOf(host, vehicle, 'model');
    expect(rows.length).toBeGreaterThan(10);
    const buf = packHits(host, rows, vehicle, 'model');
    expect(isHitPack(buf)).toBe(true);
    const { store: m, head } = storeFromPack(buf);
    expect(head.vehicle).toBe(vehicle);
    expect(m.n).toBe(rows.length);
    for (let k = 0; k < rows.length; k++) {
      const i = rows[k];
      expect(m.vehicles.list[m.cols.victim[k]]).toBe(host.vehicles.list[host.cols.victim[i]]);
      expect(m.vehicles.list[m.cols.attacker[k]]).toBe(host.vehicles.list[host.cols.attacker[i]]);
      expect(m.players.list[m.cols.attackerPlayer[k]]).toBe(host.players.list[host.cols.attackerPlayer[i]]);
      expect(m.ammoNames.list[m.cols.ammoName[k]]).toBe(host.ammoNames.list[host.cols.ammoName[i]]);
      expect(m.matches[m.cols.match[k]].id).toBe(host.matches[host.cols.match[i]].id);
      for (const c of ['lx', 'ly', 'lz', 'dx', 'calibre', 'result', 'effects', 'flags', 'dist'] as const) expect(m.cols[c][k]).toBe(host.cols[c][i]);
      expect(m.speed[k]).toBe(host.speed[i]);
      expect(m.descent[k]).toBe(host.descent[i]);
    }
    // A member cannot open the host's files.
    expect(m.matches.every((x) => x.file === -1)).toBe(true);
    // The same filter keeps the same hits.
    const shells = [host.ammoTypes.list[host.cols.ammoType[rows[0]]]];
    const kh = compileFilter(host, { ammoTypes: shells, distance: [100, 1500] }, null);
    const km = compileFilter(m, { ammoTypes: shells, distance: [100, 1500] }, null);
    let a = 0, b = 0;
    for (let k = 0; k < rows.length; k++) {
      if (kh(rows[k])) a++;
      if (km(k)) b++;
    }
    expect(b).toBe(a);
    expect(COLUMN_NAMES.length).toBeGreaterThan(20);
  });

  it('refuses a pack whose codes point past its lists', () => {
    const host = loaded();
    const vehicle = host.vehicles.list[host.cols.victim[0]];
    const buf = packHits(host, rowsOf(host, vehicle, 'model'), vehicle, 'model');
    const dv = new DataView(buf);
    const len = dv.getUint32(4, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
    // The match column is first: its first code set far past the matches.
    const at = (8 + len + 7) & ~7;
    dv.setUint32(at, head.matches.length + 5, true);
    expect(() => storeFromPack(buf)).toThrow(/codes/);
    expect(() => storeFromPack(new ArrayBuffer(16))).toThrow();
  });
});

describe('the filters added with the surface heat', () => {
  it('keeps exactly the hits of the calibres, matches and match time asked, combined', () => {
    const s = loaded();
    const c = s.cols;
    const cal = c.calibre[0] / 10, other = [...c.calibre].find((v) => v && v !== c.calibre[0])! / 10;
    const ids = [s.matches[c.match[0]].id, s.matches[s.matches.length - 1].id];
    const time: [number, number] = [30, 200];
    const keep = compileFilter(s, { calibres: [cal, other], matches: ids, time }, null);
    let want = 0, got = 0;
    for (let i = 0; i < s.n; i++) {
      const ok = (Math.round(c.calibre[i]) === Math.round(cal * 10) || Math.round(c.calibre[i]) === Math.round(other * 10)) && ids.includes(s.matches[c.match[i]].id) && c.time[i] >= time[0] && c.time[i] <= time[1];
      if (ok) want++;
      if (keep(i)) {
        got++;
        expect(ok).toBe(true);
      }
    }
    expect(got).toBe(want);
    expect(want).toBeGreaterThan(0);
    // Nothing asked: every hit.
    const all = compileFilter(s, { calibres: null, matches: null }, null);
    let n = 0;
    for (let i = 0; i < s.n; i++) if (all(i)) n++;
    expect(n).toBe(s.n);
  });
});
