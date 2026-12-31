/**
 * No shader holds a large uniform block. DirectX's shader compiler (FXC, which wgpu uses in the app) takes longer the
 * larger a uniform block is, for every shader that declares it, whatever the code reads of it: the volumes' block of
 * 48 KiB made the heat splat 0.3 s -> 1.0 s and the contours 0.25 s -> 0.9 s to compile, the app's start about 4.5 s
 * more CPU, and failed `native/crates/viewport/tests/pipeline_times.rs` on CI (2026-12-31). Big tables go in a texture
 * or a storage buffer (`volumes/gpu.ts`).
 */
import { describe, expect, it } from 'vitest';
import { nativeShaders } from './shaderExport';

/** The largest uniform block a shader may declare, in bytes. */
const MOST = 8 * 1024;

const SCALAR: Record<string, number> = { f32: 4, u32: 4, i32: 4, vec2f: 8, vec3f: 12, vec4f: 16, vec4u: 16, vec4i: 16, mat4x4f: 64 };

/** A WGSL type's bytes in a uniform block, roughly (each array element at least 16 bytes, as uniform layout pads). */
function bytesOf(type: string, structs: Map<string, string>): number {
  const t = type.replace(/\s+/g, '').replace(/<f32>/g, 'f').replace(/<u32>/g, 'u').replace(/<i32>/g, 'i');
  const arr = /^array<(.+),(\d+)u?>$/.exec(t);
  if (arr) return Math.max(16, bytesOf(arr[1], structs)) * Number(arr[2]);
  if (SCALAR[t] !== undefined) return SCALAR[t];
  if (/^vec[234][fiu]$/.test(t)) return 16;
  if (/^mat\dx\d[f]$/.test(t)) return 64;
  const body = structs.get(t);
  if (body === undefined) return 16;
  let n = 0;
  for (const field of fields(body)) {
    const m = /^\s*(?:@\w+\([^)]*\)\s*)*\w+\s*:\s*(.+?)\s*$/s.exec(field.replace(/\/\/[^\n]*/g, ''));
    if (m) n += bytesOf(m[1], structs);
  }
  return n;
}

/** A struct body's fields: split at the commas outside `<...>`. */
function fields(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let at = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '<') depth++;
    else if (c === '>') depth--;
    else if (c === ',' && depth === 0) {
      out.push(body.slice(at, i));
      at = i + 1;
    }
  }
  out.push(body.slice(at));
  return out;
}

/** Each `var<uniform>` of `src` with its bytes. */
export function uniformBlocks(src: string): Array<{ name: string; bytes: number }> {
  const structs = new Map<string, string>();
  for (const m of src.matchAll(/struct\s+(\w+)\s*\{([\s\S]*?)\}\s*;?/g)) structs.set(m[1], m[2].replace(/\/\/[^\n]*/g, ''));
  return [...src.matchAll(/var<uniform>\s+(\w+)\s*:\s*([^;]+);/g)].map((m) => ({ name: m[1], bytes: bytesOf(m[2], structs) }));
}

describe('uniform blocks of the shaders', () => {
  it('measures a block as uniform layout lays it out', () => {
    const src = 'struct U { cfg : vec4<f32>, m : array<vec4<f32>, 768>, k : f32, };\n@group(0) @binding(0) var<uniform> u : U;';
    expect(uniformBlocks(src)).toEqual([{ name: 'u', bytes: 16 + 768 * 16 + 4 }]);
  });

  it(`holds none over ${MOST / 1024} KiB in any shader the app compiles`, () => {
    const over: string[] = [];
    for (const [file, text] of Object.entries(nativeShaders())) {
      for (const b of uniformBlocks(text)) if (b.bytes > MOST) over.push(`${file}: ${b.name} ${b.bytes} bytes`);
    }
    expect(over).toEqual([]);
  });
});
