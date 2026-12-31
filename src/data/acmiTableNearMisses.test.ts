import { describe, expect, it } from 'vitest';
import type { AcmiTable } from './acmi';
import type { BlockAttr } from './builder';
import { parseAcmi } from './acmiTable';
import { valueAt, type FewNumbers, type Words } from './words';
import { withAcmiNearMisses } from './acmiTableNearMisses';
import { previewTable, tableToBlock } from './tableIngest';
import { DEFAULT_AXIS_MAPPING, type ColumnMapping } from '../state/types';

/** A made-up recording: a red gun, a blue tank 900 m north of it and one beside that, shells every 0.25 s. */
function recording(shells: { id: string; x: number; from: number; removed?: boolean }[]): string {
  const deg = (m: number) => m / 111_000;
  const place = (east: number, north: number, alt: number) => `T=${deg(east) / Math.cos((42 * Math.PI) / 180)}|${deg(north)}|${alt}`;
  const lines = ['FileType=text/acmi/tacview', 'FileVersion=2.2', '0,ReferenceTime=2026-01-01T10:00:00Z', '0,ReferenceLongitude=41', '0,ReferenceLatitude=42', '#0',
    `a1,${place(0, 0, 10)},Type=Ground+Heavy+Armor+Vehicle+Tank,Name=Gun-A,Pilot=Red-1,Color=Red,Coalition=Enemies`,
    `b1,${place(0, 900, 10)},Type=Ground+Heavy+Armor+Vehicle+Tank,Name=Tank-B,Pilot=Blue-1,Color=Blue,Coalition=Allies`,
    `b2,${place(20, 900, 10)},Type=Ground+Heavy+Armor+Vehicle+Tank,Name=Tank-B,Pilot=Blue-2,Color=Blue,Coalition=Allies`];
  const at: [number, string][] = [];
  for (const s of shells) {
    for (let k = 0; k < 8; k++) at.push([s.from + k * 0.25, `${s.id},${place(s.x, 20 + 150 * k, 11.5)}${k ? '' : ',Type=Projectile+Shell,Name=Shell-A,Color=Red,Coalition=Enemies'}`]);
    at.push([s.from + 2, `-${s.id}`]);
  }
  at.sort((a, b) => a[0] - b[0]);
  for (const [t, l] of at) lines.push(`#${t}`, l);
  lines.push('#10', `b1,${place(0, 900, 10)}`);
  return lines.join('\n');
}

const rowsOf = (t: AcmiTable) => Array.from({ length: t.rows }, (_, r) => Object.fromEntries(t.columns.map((c, i) => [c, valueAt(t.data[i], r)])));

describe('near misses of a Tacview recording as it is opened', () => {
  it('adds a row at each unit a shell passed, in its place in time', () => {
    const plain = parseAcmi(recording([{ id: 'c1', x: 8, from: 1 }]), 'x');
    const before = rowsOf(plain);
    const t = withAcmiNearMisses(plain);
    const rows = rowsOf(t);
    const near = rows.filter((r) => r.Event === 'nearmiss');
    expect(near.map((r) => [r.Pilot, r.missRole, r.missKind])).toEqual(expect.arrayContaining([['Blue-1', 'target', 'beside'], ['Blue-2', 'bystander', 'beside']]));
    expect(near).toHaveLength(2);
    const one = near.find((r) => r.Pilot === 'Blue-1')!;
    // 8 m from its middle, its box 1.6 m to each side.
    expect(one.missDistance).toBeCloseTo(6.4, 1);
    expect(one).toMatchObject({ other: 'Red-1 (Gun-A) #a1', Weapon: 'Shell-A', WeaponType: 'Projectile+Shell', Name: 'Tank-B', Coalition: 'Allies', missCalc: 0 });
    expect(one.fromY as number).toBeCloseTo(0, 0);
    expect(rows.every((r, i) => !i || (r.Time as number) >= (rows[i - 1].Time as number))).toBe(true);
    expect(t.rows).toBe(before.length + 2);
    // The other rows stay as they were, the new columns empty.
    const others = rows.filter((r) => r.Event !== 'nearmiss');
    expect(others.map((r) => [r.Time, r.X, r.Object])).toEqual(before.map((r) => [r.Time, r.X, r.Object]));
    expect(others.every((r) => r.missKind === '' && Number.isNaN(r.missDistance as number))).toBe(true);
  });

  it('holds the columns only a near miss has at the size of the near misses, and reaches a block with them', () => {
    const t = withAcmiNearMisses(parseAcmi(recording([{ id: 'c1', x: 8, from: 1 }]), 'x'));
    const col = (name: string) => t.data[t.columns.indexOf(name)];
    expect((col('missDistance') as FewNumbers).values).toHaveLength(2);
    expect((col('missKind') as Words).ids.BYTES_PER_ELEMENT).toBe(1);
    const mapping: ColumnMapping = {
      x: 'X', y: 'Y', z: 'Altitude', lookMode: 'none', yaw: null, pitch: null, dirX: null, dirY: null, dirZ: null,
      angleUnit: 'degrees', personId: 'Object', teamId: null, sessionId: null, time: 'Time', timeUnit: 'seconds',
      extra: ['missDistance', 'missKind'], extraNumeric: {}, delimiter: ',', axes: { ...DEFAULT_AXIS_MAPPING },
    };
    const b = tableToBlock(t, new File([], 'a.acmi'), mapping, () => {});
    const at = [...(col('missDistance') as FewNumbers).rows];
    const [distance, kind] = b.attrs;
    expect(distance.data).toHaveLength(t.rows);
    expect(Array.from(distance.data).flatMap((v, i) => (Number.isNaN(v) ? [] : [i]))).toEqual(at);
    expect(at.map((i) => (kind as BlockAttr & { categories: string[] }).categories[kind.data[i]])).toEqual(['beside', 'beside']);
    expect(previewTable(t, {}).rows[0][t.columns.indexOf('missDistance')]).toBe('');
  });

  it('leaves a recording without any as it is', () => {
    const plain = parseAcmi(recording([]), 'x');
    expect(withAcmiNearMisses(plain)).toBe(plain);
  });
});
