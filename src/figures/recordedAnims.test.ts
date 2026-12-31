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

  it("any event's animation plays (a flashbang's blinding); one the pack lacks leaves the one before playing", () => {
    sliceBudget.ms = Infinity;
    const rows: [number, number, string, string][] = [
      [0, 0, 'position', ''],
      [0, 5, 'flashed', 'animation tp_hits_rif_flashbang_eyes_A'],
      [0, 10, 'reload', 'animation tp_spct_python_reload_morale_01'],
      [0, 10.5, 'pain', 'animation npc_wp_stand_hit_c'],
    ];
    const ev = [...new Set(rows.map((r) => r[2]))];
    const det = [...new Set(rows.map((r) => r[3]))];
    const d = {
      count: rows.length,
      time: Float64Array.from(rows, (r) => r[1]),
      personId: Uint32Array.from(rows, (r) => r[0]),
      personLabels: ['Suspect 5'],
      attrs: [
        { name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => ev.indexOf(r[2])), categories: ev },
        { name: 'detail', kind: 'category', data: Uint32Array.from(rows, (r) => det.indexOf(r[3])), categories: det },
      ],
    } as unknown as Dataset;
    const a = recordedAnimsSoon(d)!;
    const seconds = (c: string) => (c === 'action/tp_hits_rif_flashbang_eyes_a' ? 3 : c === 'action/tp_spct_python_reload_morale_01' ? 2 : 0);
    expect(recordedAnimAt(a, 0, 6.5, seconds)).toEqual({ clip: 'action/tp_hits_rif_flashbang_eyes_a', at: 0.5 });
    // The hit at 10.5 has no clip in the pack: the reload goes on.
    expect(recordedAnimAt(a, 0, 11, seconds)).toEqual({ clip: 'action/tp_spct_python_reload_morale_01', at: 0.5 });
  });

  it('a person of two matches loaded together plays those of the match shown: both run on one clock', () => {
    sliceBudget.ms = Infinity;
    const one = mission();
    const two = { ...one, personId: new Uint32Array(one.count), sessionId: Uint32Array.from({ length: one.count }, (_, r) => (r < 3 ? 0 : 1)), sessionLabels: ['a', 'b'] } as Dataset;
    const a = recordedAnimsSoon(two)!;
    const seconds = () => 5;
    expect(recordedAnimAt(a, 0, 13, seconds, 0)?.clip).toBe(actionClip('tp_spct_python_reload_morale_01'));
    expect(recordedAnimAt(a, 0, 13, seconds, 1)?.clip).toBe(actionClip('tp_swt_stand_g3_add_mag_check'));
    expect(recordedAnimAt(a, 0, 11, seconds, 1)).toBeNull();
  });

  it('the figures play it over the upper body, the generic reload where there is none', () => {
    const src = readFileSync('src/figures/replay.ts', 'utf8');
    expect(src).toContain('recordedAnimAt(this.frameAnims');
    expect(src).toContain("s.over = rec ? rec.clip : act === ACTION.reload");
  });
});
