/**
 * A person's team colour on a textured model (the R6 operators): only the paint (`extras.kind` "paint", the
 * `TINT_WASH` bit) takes it; the face, skin and hair keep their own colours. Washed with the rest, faces turned violet
 * at the Subtle default. A built figure (no atlas) is washed all over as before. Read from the shader's own text.
 */
import { describe, expect, it } from 'vitest';
import { figureGlslVs, figureWgsl } from './figureShaders';
import { POSE_MARK, TEAM_WASH } from '../figures/personRig';
import { TINT_TEAM, TINT_WASH } from '../figures/tint';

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
