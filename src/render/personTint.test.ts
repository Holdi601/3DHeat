/**
 * A person's team colour on a textured model (the R6 operators): only the paint (`extras.kind` "paint", the
 * `TINT_WASH` bit) takes it; the face, skin and hair keep their own colours. Washed with the rest, faces turned violet
 * at the Subtle default. A built figure (no atlas) is washed all over as before. Read from the shader's own text.
 */
import { describe, expect, it } from 'vitest';
import { figureGlslFs, figureGlslVs, figureWgsl } from './figureShaders';
import { POSE_MARK, TEAM_WASH } from '../figures/personRig';
import { PAINT_WASH, SKIN_SPARE, TINT_TEAM, TINT_WASH, skinLike, washed } from '../figures/tint';
import { shaderFunctions } from './shaderRun';

/** The GLSL `personTint` as a JavaScript function (its own text, the types taken out). */
function personTintOf(src: string): (tw: number, B: number, own: boolean) => number {
  const m = /float personTint\(float tw, float B, bool own\) \{([\s\S]*?)\n\}/.exec(src);
  if (!m) throw new Error('personTint not found');
  const body = m[1]
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/uint t = uint\(B\) & 3u;/, 'const t = Math.trunc(B) & 3;')
    .replace(/(\d)u\b/g, '$1')
    .replace(/mod\(/g, 'md(')
    .replace(/floor\(/g, 'Math.floor(');
  return new Function('tw', 'B', 'own', `const md = (a, b) => a - b * Math.floor(a / b);${body}`) as (tw: number, B: number, own: boolean) => number;
}

describe("a person's team colour", () => {
  const tint = personTintOf(figureGlslVs(true));
  const subtle = POSE_MARK + 1;
  const strong = POSE_MARK + 2;
  it('washes only the paint of a textured model', () => {
    expect(tint(TINT_WASH, subtle, true)).toBeCloseTo(2 + TEAM_WASH[1]);
    expect(tint(TINT_WASH, strong, true)).toBeCloseTo(2 + TEAM_WASH[2]);
    expect(tint(0, subtle, true)).toBe(0); // face, skin, hair: their own colours
    expect(tint(0, strong, true)).toBe(0);
  });
  it('washes a built figure all over, and keeps parts in the team colour and Off as they were', () => {
    expect(tint(0, subtle, false)).toBeCloseTo(2 + TEAM_WASH[1]);
    expect(tint(TINT_TEAM, subtle, true)).toBe(TINT_TEAM);
    expect(tint(TINT_WASH, POSE_MARK, true)).toBe(0);
    expect(tint(TINT_WASH, 0, true)).toBe(TINT_WASH); // no person word
  });
  it('is the same rule in the WebGPU and the app shaders', () => {
    for (const w of [figureWgsl(false), figureWgsl(true), figureWgsl(true, true)]) {
      expect(w).toContain('fn personTint(tw : f32, B : f32, own : bool) -> f32');
      expect(w).toContain('if (own && hb - 2.0 * floor(hb * 0.5) < 0.5) { return tw; }');
      expect(w).toContain('personTint(tw, team.w, art2.w < -0.5)');
    }
    expect(figureGlslVs(false)).toContain('personTint(tw, iTeam.w, aArt2.w < -0.5)');
  });
});

/** Bare arms are part of a model's body texture, so they carry the clothing's mark: skin-coloured texels are spared by half. */
describe("a person's team colour on skin-coloured texels", () => {
  const skins = [[0.92, 0.74, 0.62], [0.78, 0.55, 0.42], [0.45, 0.3, 0.22], [0.27, 0.18, 0.13]];
  const cloth = [[0.3, 0.3, 0.32], [0.2, 0.28, 0.4], [0.25, 0.32, 0.2], [0.6, 0.6, 0.6]];
  it("is in the shader that colours a model's texels", () => {
    expect(figureGlslFs(true)).toContain('skinLike(own)');
    expect(figureWgsl(true)).toContain('skinLike(own)');
  });
  it('knows skin from cloth', () => {
    for (const c of skins) expect(skinLike(c)).toBeGreaterThan(0.9);
    for (const c of cloth) expect(skinLike(c)).toBe(0);
  });
  const team = [0.2, 0.45, 1];
  const moved = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  it("a person's wash moves skin half as far; a vehicle's paint as before", () => {
    for (const c of skins) {
      const full = moved(washed(c, team, TEAM_WASH[1]), c);
      expect(moved(washed(c, team, TEAM_WASH[1], true), c)).toBeCloseTo(full * (1 - SKIN_SPARE), 4);
      expect(washed(c, team, PAINT_WASH)).toEqual(washed(c, team));
    }
    for (const c of cloth) expect(washed(c, team, TEAM_WASH[1], true)).toEqual(washed(c, team, TEAM_WASH[1]));
  });
  for (const [lang, src] of [['glsl', figureGlslVs()], ['wgsl', figureWgsl(true)]] as const) {
    it(`${lang}: the shader washes as the CPU does`, () => {
      const call = shaderFunctions(src, lang);
      for (const c of [...skins, ...cloth]) {
        expect(call('skinLike', c)[0]).toBeCloseTo(skinLike(c), 5);
        // A person's word: the wash bit and the strength as its fraction; a vehicle's: the bit alone.
        const person = call('lookColour', c, team, TINT_WASH + TEAM_WASH[1]);
        const cpu = washed(c, team, TEAM_WASH[1], true);
        for (let i = 0; i < 3; i++) expect(person[i]).toBeCloseTo(cpu[i], 4);
        const paint = call('lookColour', c, team, TINT_WASH);
        const before = washed(c, team);
        for (let i = 0; i < 3; i++) expect(paint[i]).toBeCloseTo(before[i], 4);
      }
    });
  }
});
