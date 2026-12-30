import { describe, expect, it } from 'vitest';
// @ts-expect-error a tool, plain JavaScript
import { checkRecording, reportLine } from '../../tools/recording-check.mjs';

type Row = [t: number, x: number, y: number, who: string, event?: string, shooter?: string, target?: string];
const verdict = (rows: Row[], completeness: object = { lines: { seen: 10, decoded: 10, partial: 0, raw: 0, lost: 0 } }) => {
  const at: Record<string, number> = { Time: 0, X: 1, Y: 2, Object: 3, Event: 4, Shooter: 5, Target: 6 };
  const col = (name: string) => (name in at ? rows.map((r) => r[at[name]] ?? '') : undefined);
  return checkRecording(col, rows.length, completeness);
};
const flight = (who: string, speed = 200, n = 60): Row[] => Array.from({ length: n }, (_, i) => [1.7e9 + i, 1000 + i * speed, 500, who]);
const failed = (v: { checks: { id: string; ok: boolean | null }[] }) => v.checks.filter((c) => c.ok === false).map((c) => c.id);

describe('the verdict on a converted recording', () => {
  it('is good for units that fly, with a kill naming both', () => {
    const v = verdict([...flight('a #1'), ...flight('b #2'), [1.7e9 + 30, 1000, 500, 'b #2', 'kill', 'a #1', 'b #2']]);
    expect(v).toMatchObject({ v: 1, verdict: 'good', reasons: [], game: 'dcs' });
    expect(v.checks.map((c: { id: string }) => c.id)).toEqual(['people', 'undecoded', 'positions', 'moving', 'speed', 'duration', 'kills']);
  });

  it('is incomplete without units, without movement, with jumps, with lost data', () => {
    expect(failed(verdict([]))).toEqual(['people', 'positions', 'moving']);
    expect(failed(verdict(flight('a #1', 0)))).toEqual(['moving']);
    expect(failed(verdict(flight('a #1', 20_000)))).toEqual(['speed']);
    expect(failed(verdict(flight('a #1'), { lines: { seen: 10, decoded: 8, partial: 0, raw: 0, lost: 2 } }))).toEqual(['undecoded']);
  });

  it('is incomplete when no kill names killer and victim', () => {
    expect(failed(verdict([...flight('a #1'), [1.7e9 + 9, 1000, 500, 'a #1', 'kill', '', 'a #1']]))).toEqual(['kills']);
  });

  it('is reported in one ASCII line', () => {
    const line = reportLine('C:/x/Gelände.3dheat', verdict(flight('a #1')));
    expect(line).toMatch(/^HEAT3D_CHECK [\x20-\x7e]+$/);
    expect(JSON.parse(line.slice(13)).file).toBe('C:/x/Gelände.3dheat');
  });
});
