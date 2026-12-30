import { describe, expect, it } from 'vitest';
import type { Volley } from '../salvo/volleys';
import { END_COLOURS, SalvoLayer } from './salvoLines';

/** A synthetic volley of 12 shells fired north at a ship 400 units out, aimed 6 short and 5 right of its course. */
function volley(time: number, person: number): Volley {
  const n = 12;
  const shellH = Array.from({ length: n }, (_, i) => Math.sin(i * 1.7) * 0.8);
  const shellV = Array.from({ length: n }, (_, i) => Math.cos(i * 2.3) * 0.8);
  return {
    row: time * 100 + person, person, session: 0, time, aim: [5 + person * 50, 0, 394], fwd: [0, 1], right: [1, 0], shells: n,
    distance: 12000, dispH: 200, dispV: 140, sigma: 2, fall: 0.3, unitMetres: 30, ellipseSide: 6, ellipseAlong: 15,
    aimSideError: 18, close: false, target: 'B', targetPerson: 1, targetHow: 'nearest', alsoNear: '',
    targetAt: [person * 50, 0, 400], targetFwd: [1, 0], targetLength: 16, targetHeight: 1, targetBeam: 2, own: false,
    aimSide: 5, aimUp: NaN, cover: false, coverAt: NaN, missReason: '', upLift: NaN, upOff: NaN, from: null,
    aimRange: -6, leadSide: 5, leadRange: -6, turnSide: 0, turnRange: 0, lead: [person * 50, 0, 400], targetSideSpeed: 0,
    turned: false, turnDegrees: 0, speedChange: 0, hits: 1, hitsExpected: 1, hitsBest: 2, luckP: 0.5, luckBelow: NaN,
    luckAt: NaN, luckRho: NaN, luckJudged: true, spreadP: 0.5, endsSeen: 1, hitsOther: 0, seconds: 7, weapon: 'main_gun',
    ammo: 'AP', calibre: 410, shellH, shellV,
    shellFrom: Array.from({ length: n }, () => [person * 50, 1, 0] as [number, number, number]),
    shellId: Array.from({ length: n }, (_, i) => i),
    ends: [{ at: [person * 50, 0.5, 400], hit: true, onTarget: true, shot: 3 }],
  };
}

interface Inner {
  n: number;
  labels: unknown[];
  volley(v: Volley, t: number, scale: number, fade: number, newest: boolean): void;
}

describe('the aim lines of a volley', () => {
  it('draws, once landed, a line and a cross per shell end and the arrow with its words', () => {
    const layer = new SalvoLayer() as unknown as Inner;
    layer.volley(volley(10, 0), 15, 1, 1, true);
    const flying = layer.n;
    layer.n = 0;
    layer.labels = [];
    layer.volley(volley(10, 0), 18, 1, 1, true);
    // Landed: 12 ends x (line + cross) on top, and the arrow.
    expect(layer.n - flying).toBeGreaterThan(12 * 3 * 2);
    expect(layer.labels).toHaveLength(1);
    // An older kept volley: no arrow.
    layer.labels = [];
    layer.volley(volley(10, 0), 18, 1, 0.5, false);
    expect(layer.labels).toHaveLength(0);
  });
  it('has a colour for every kind of end', () => {
    for (const k of ['hit', 'other', 'short', 'over', 'beside', 'free'] as const) expect(END_COLOURS[k]).toHaveLength(3);
  });
  it('builds the worst case within the frame: every ship of a match with its last 10 volleys kept', () => {
    const layer = new SalvoLayer() as unknown as Inner;
    const vs: Volley[] = [];
    for (let p = 0; p < 24; p++) for (let k = 0; k < 10; k++) vs.push(volley(k * 15, p));
    const run = () => {
      layer.n = 0;
      layer.labels = [];
      for (const v of vs) layer.volley(v, 160, 1, 1, v.time === 135);
    };
    run();
    const times: number[] = [];
    for (let i = 0; i < 15; i++) {
      const a = performance.now();
      run();
      times.push(performance.now() - a);
    }
    times.sort((a, b) => a - b);
    // Measured 1.1 ms (median) on the user's PC; generous for a loaded CI runner.
    expect(times[7]).toBeLessThan(15);
    expect(layer.labels).toHaveLength(24);
  });
});
