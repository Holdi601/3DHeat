import { describe, expect, it } from 'vitest';
import { figureGlslVs, figureWgsl } from '../render/figureShaders';
import { shaderFunctions } from '../render/shaderRun';
import { CATALOG } from './catalog';
import { MESH_STRIDE, meshOf } from './instances';
import { gaitWord, personArticulate, personTint, poseWord, SIT, sitWord, stanceWord, type SeatCode } from './personRig';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Every stance, step, lean, aim and action, at random; a few with no words at all. */
function* words(n: number): Generator<[number, number, number]> {
  const r = rng(11);
  const some = (p: number, v: number) => (r() < p ? v : 0);
  for (let i = 0; i < n; i++) {
    if (i % 97 === 96) yield [0.3, -100, 0];
    // In every seat, whatever the hands do.
    else if (i % 9 === 4) yield [gaitWord(0, 0), poseWord(3, 0, some(0.5, r() - 0.5), Math.floor(r() * 8), r()), sitWord((Math.floor(i / 9) % SIT.length) as SeatCode)];
    else yield [gaitWord(Math.floor(some(0.7, r() * 200)), r()), poseWord((i & 3) as 0 | 1 | 2 | 3, some(0.4, r() * 2 - 1), some(0.6, r() * 2 - 1), some(0.3, Math.floor(r() * 8)), r()), i % 7 ? stanceWord(some(0.7, r() * 2), r() < 0.3, some(0.5, r() * 3 - 1.5), some(0.2, r())) : 0];
  }
}

describe('people in the shaders', () => {
  // One with a weapon in both hands on a ring in their side's colour, and one with free arms: every limb there is.
  const meshes = ['op-ash-rifle-attack', 'dota-tiny'].map((k) => meshOf(CATALOG[k].build()).data);
  const time = 3.7;
  /** A few vertices of each limb of each figure. */
  const picks = meshes.flatMap((m) => {
    const by = new Map<number, number[]>();
    for (let o = 0; o < m.length; o += MESH_STRIDE) {
      const l = Math.floor(m[o + 19] + 0.0005);
      by.set(l, [...(by.get(l) ?? []), o]);
    }
    return [...by].flatMap(([limb, os]) => Array.from({ length: 6 }, (_, i) => ({ m, limb, o: os[Math.floor(((i + 0.5) / 6) * os.length)] })));
  });

  for (const lang of ['glsl', 'wgsl'] as const) {
    it(`${lang}: move every limb as the CPU does`, () => {
      const at: Record<string, number[]> = { aArt0: [0, 0, 0, 0], aArt1: [0, 0, 0, 0], aArt2: [0, 0, 0, 0] };
      const src = lang === 'glsl' ? figureGlslVs() : figureWgsl();
      const out = [0, 0, 0];
      let worst = 0;
      expect(new Set(picks.map((p) => p.limb)).size).toBe(8);
      // The attributes are globals in GLSL: one reader of the source a vertex, each with a run of words.
      for (const { m, o } of picks) {
        const art = [12, 16, 20].map((s) => Array.from(m.subarray(o + s, o + s + 4)));
        [at.aArt0, at.aArt1, at.aArt2] = art;
        const call = shaderFunctions(src, lang, { ...at, uSpinTime: time, 'u.camera': [0, 0, 0, time] });
        for (const [A, B, C] of words(100)) {
          const both = [Array.from(m.subarray(o, o + 3)), Array.from(m.subarray(o + 7, o + 10))];
          const g = lang === 'glsl' ? call('personPose', both, A, B, C) : call('personPose', both, A, B, C, ...art);
          both.forEach((p, col) => {
            personArticulate(m, o, p[0], p[1], p[2], Math.fround(A), Math.fround(B), Math.fround(C), col === 0, time, out);
            worst = Math.max(worst, ...out.map((x, i) => Math.abs(x - g[3 * col + i])));
          });
        }
      }
      expect(worst).toBeLessThan(2e-3);
    });

    it(`${lang}: wash a person with the team as the CPU does`, () => {
      const call = shaderFunctions(lang === 'glsl' ? figureGlslVs() : figureWgsl(), lang, {});
      for (const own of [false, true]) {
        for (const team of [0, 1, 2, 3] as const) {
          for (const tw of [0, 1, 2.4, 3.1, 7]) expect(call('personTint', tw, poseWord(team, 0, 0, 0, 0), own)[0]).toBeCloseTo(personTint(tw, poseWord(team, 0, 0, 0, 0), own), 5);
        }
      }
    });
  }
});
