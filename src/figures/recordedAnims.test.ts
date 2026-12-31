import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { sliceBudget } from '../data/slices';
import { actionClip, recordedAnimAt, recordedAnimsSoon } from './recordedAnims';
import { readFileSync } from 'node:fs';

/** A made-up mission: a suspect reloads a revolver, an officer checks a magazine (rows as Ready or Not's recorder writes them). */
function mission(): Dataset {
  const rows: [number, number, string, string][] = [
    [0, 0, 'position', ''],
    [0, 10, 'reload', 'animation tp_spct_python_reload_morale_01'],
    [0, 10, 'reload', 'animation tp_spct_python_reload_morale_01'],
    [1, 12, 'magCheck', 'animation tp_swt_stand_g3_add_mag_check'],
    [1, 13, 'speech', 'Multicast_PlayRawVO'],
    [0, 20, 'position', ''],
  ];
  const ev = [...new Set(rows.map((r) => r[2]))];
  const det = [...new Set(rows.map((r) => r[3]))];
  return {
    count: rows.length,
    time: Float64Array.from(rows, (r) => r[1]),
    personId: Uint32Array.from(rows, (r) => r[0]),
    personLabels: ['Suspect 3', 'SWAT 1'],
    attrs: [
      { name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => ev.indexOf(r[2])), categories: ev },
      { name: 'detail', kind: 'category', data: Uint32Array.from(rows, (r) => det.indexOf(r[3])), categories: det },
    ],
  } as unknown as Dataset;
}

describe("the game's own animation a row names", () => {
  it("plays the revolver's own reload for its length, not the rifle's; the generic one where the pack lacks the weapon's own", () => {
    sliceBudget.ms = Infinity;
    const a = recordedAnimsSoon(mission())!;
    expect(a.clip).toEqual([actionClip('tp_spct_python_reload_morale_01'), actionClip('tp_swt_stand_g3_add_mag_check')]);
    const seconds = (c: string) => (c === 'action/tp_spct_python_reload_morale_01' ? 2.3 : c === 'swat/magCheck' ? 2 : 0);
    expect(recordedAnimAt(a, 0, 9.9, seconds)).toBeNull();
    const mid = recordedAnimAt(a, 0, 11.15, seconds)!;
    expect(mid.clip).toBe('action/tp_spct_python_reload_morale_01');
    expect(mid.at).toBeCloseTo(0.5, 6);
    expect(recordedAnimAt(a, 0, 12.4, seconds)).toBeNull();
    // The G3's mag check is not readable from the game's files (another codec): the generic one, for its own length.
    expect(recordedAnimAt(a, 1, 13, seconds)).toEqual({ clip: 'swat/magCheck', at: 0.5 });
    expect(recordedAnimAt(a, 1, 14.5, seconds)).toBeNull();
  });

  it('the figures play it over the upper body, the generic reload where there is none', () => {
    const src = readFileSync('src/figures/replay.ts', 'utf8');
    expect(src).toContain('recordedAnimAt(this.frameAnims');
    expect(src).toContain("s.over = rec ? rec.clip : act === ACTION.reload");
  });
});
