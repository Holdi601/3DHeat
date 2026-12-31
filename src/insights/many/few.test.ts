/** The few rows of many recordings, put together by their time. */
import { expect, it } from 'vitest';
import { constantColumn, isPacked } from '../../data/packed';
import { TEAM_RAW, type TeamMapSpec } from '../../data/teamSides';
import type { Dataset } from '../../state/types';
import { Missing } from '../away/parcel';
import type { Bag, BagEntry } from '../core/bag';
import type { CoreSearch } from '../core/few';
import type { DuelPlan, KeepPlan } from '../core/plan';
import { byTime, FewOfMany } from './few';

it('orders rows by their time, those of one time as they lay', () => {
  expect(byTime([1, 2, 2, 5])).toBeNull();
  expect(byTime([])).toBeNull();
  const seq = (n: number, k: number) => Array.from({ length: n }, (_, i) => Math.floor((i * k) / 3));
  for (const runs of [[seq(5, 1), seq(9, 2)], [seq(4, 1), seq(1, 1), seq(30, 1)], [seq(7, 3), seq(7, 3), seq(7, 3), seq(2, 9), seq(50, 1)], [[3], [2], [1], [0]]]) {
    const t = runs.flat();
    expect([...byTime(t)!]).toEqual(t.map((_, i) => i).sort((a, b) => t[a] - t[b] || a - b));
  }
});

it('puts the few rows together by time, packed, with those added in their places', async () => {
  const N = 90_000;
  const NOWHERE = 0xffffffff;
  const rows = Uint32Array.from({ length: N }, (_, r) => r);
  const time = Float32Array.from(rows, (r) => Math.floor((r % 30_000) / 3));
  const cols: Record<string, Float32Array | Uint32Array> = {
    '@time': time,
    '@px': Float32Array.from(rows, (r) => r),
    '@py': Float32Array.from(rows, (r) => -r),
    '@pz': new Float32Array(N),
    '@person': Uint32Array.from(rows, (r) => r % 500),
    '@team': Uint32Array.from(rows, (r) => r % 2),
    '@session': Uint32Array.from(rows, (r) => Math.floor(r / 30_000)),
    rare: Float32Array.from(rows, (r) => (r % 50 ? NaN : r)),
    same: new Float32Array(N).fill(7),
    name: Uint32Array.from(rows, (r) => (r % 9 ? 1 : r % 3)),
    who: Uint32Array.from(rows, (r) => (r % 11 ? 2 : NOWHERE)),
  };
  const added = rows.filter((r) => r % 10 === 3);
  const kept = rows.filter((r) => r % 10 !== 3);
  const bag = (of: Record<string, Float32Array | Uint32Array | Float64Array>): Bag => {
    const list = Object.entries(of);
    const bytes = new Uint8Array(list.reduce((n, [, v]) => n + Math.ceil(v.byteLength / 8) * 8, 0));
    let at = 0;
    const head = list.map(([n, v]): BagEntry => {
      bytes.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at);
      const e: BagEntry = [n, v instanceof Float64Array ? 'f64' : v instanceof Float32Array ? 'f32' : 'u32', at, v.length];
      at += Math.ceil(v.byteLength / 8) * 8;
      return e;
    });
    return { head, bytes: bytes.buffer };
  };
  const core = {
    keep: async () => bag({ rows: kept, weight: kept, filled: new Float64Array(0), cap: Float64Array.of(3) }),
    gather: async (names: string[], more: boolean) => bag(Object.fromEntries(names.map((n) => [n, (cols[n] as Uint32Array).constructor === Uint32Array ? Uint32Array.from(more ? added : kept, (r) => cols[n][r]) : Float32Array.from(more ? added : kept, (r) => cols[n][r])]))),
    duels: async () => bag({ rows: added }),
  } as unknown as CoreSearch;
  const f = new Float32Array(0);
  const u = new Uint32Array(0);
  const attr = (name: string, categories?: string[]) => ({ name, kind: categories ? 'category' : 'number', min: 0, max: 0, data: u, ...(categories ? { categories } : {}) });
  const of = { px: f, py: f, pz: f, time: f, personId: u, teamId: new Uint16Array(0), sessionId: u, attrs: [attr('rare'), attr('same'), attr('name', ['a', 'b', 'c']), attr('who', ['x', 'y', 'z']), attr(TEAM_RAW, ['1', '2']), attr('later')] } as unknown as Dataset;
  // The second recording's teams on the other side.
  const teams = { roundColumn: null, parts: [{ session: 1, round: 0, teams: [1, 0] }], fallback: [0, 1] } as unknown as TeamMapSpec;
  const few = new FewOfMany(of, core, { plan: { filled: [] } as unknown as KeepPlan, rows: N, teams, names: ['rare', 'same', TEAM_RAW] });
  const all = await few.pick();
  await few.fill('all', ['name']);
  const near = await few.around({} as DuelPlan);
  await few.fill('near', ['who', 'name']);
  for (const [ds, there] of [[all, kept], [near, rows]] as const) {
    const order = [...there].sort((a, b) => time[a] - time[b] || a - b);
    const is = (v: ArrayLike<number>, want: ArrayLike<number>) => expect(order.findIndex((r, i) => !Object.is(v[i], want[r]))).toBe(-1);
    expect(ds.count).toBe(order.length);
    is(ds.time!, cols['@time']);
    is(ds.px, cols['@px']);
    is(ds.personId!, cols['@person']);
    is(ds.sessionId!, cols['@session']);
    is(ds.teamId!, rows.map((r) => (cols['@session'][r] === 1 ? 1 - (r % 2) : r % 2)));
    is(ds.whole!.weight!, rows.map((r) => (r % 10 === 3 ? 0 : r)));
    const at = (n: string) => ds.attrs.find((a) => a.name === n)!;
    for (const n of ['rare', 'same', 'name', 'who']) is(at(n).data, cols[n]);
    is(at(TEAM_RAW).data, cols['@team']);
    expect([isPacked(at('rare')), constantColumn(at('same'))]).toEqual([true, true]);
    expect(() => at('later').data).toThrow(Missing);
  }
});
