import { describe, expect, it } from 'vitest';
import { MESH_FS } from './shaders';

const WORDS = new Set(
  'if else for while return discard break continue void const in out inout uniform precision highp mediump lowp layout location version es struct true false'.split(' '),
);

/** The names a shader uses that nothing in it declares: no type before them, no `#define`, no call. */
export function undeclared(shader: string): string[] {
  const src = shader.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const declared = new Set<string>();
  for (const m of src.matchAll(/\b(?:float|int|uint|bool|[iu]?vec[234]|mat[234]|sampler2D|sampler2DArray|usampler2D|isampler2D)\s+([a-zA-Z_]\w*)/g)) declared.add(m[1]);
  // Several at once: `float a, b = 1.0, c;`.
  for (const m of src.matchAll(/\b(?:float|int|uint|bool|[iu]?vec[234])\s+[^;(){}]*;/g)) for (const n of m[0].matchAll(/,\s*([a-zA-Z_]\w*)/g)) declared.add(n[1]);
  for (const m of src.matchAll(/#define\s+([a-zA-Z_]\w*)/g)) declared.add(m[1]);
  const out = new Set<string>();
  for (const m of src.matchAll(/(?<![.\w#])([a-zA-Z_]\w*)\b(?!\s*\()/g)) {
    const n = m[1];
    if (!declared.has(n) && !WORDS.has(n) && !n.startsWith('gl_') && !/^(float|int|uint|bool|[iu]?vec[234]|mat[234]|[iu]?sampler\w*)$/.test(n)) out.add(n);
  }
  return [...out];
}

/**
 * A browser compiles the level's fragment shader only when it draws: a name left over from a merge (the cut's
 * `trace`, gone with its dots) failed every level at load. Every name the shader uses is declared in it.
 */
describe('the level shader', () => {
  it('declares every name it uses', () => {
    expect(undeclared(MESH_FS)).toEqual([]);
  });

  it('the check finds a name nothing declares', () => {
    expect(undeclared('void main() { float a = 1.0; outColor.rgb *= trace * a; }')).toEqual(['outColor', 'trace']);
  });
});
