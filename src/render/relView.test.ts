/**
 * A level far from its map's middle stands still while the camera creeps. DCS Beslan lies 850 km out, where 32 bits step
 * by 6 cm: turned with the plain view, corners 5 m before the camera jumped by up to 20 pixels (2026-12-31).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { relView, worldView } from './relView';

const f = Math.fround;
const W = 1920;
const H = 1080;

/** A shader's `m * vec4(p, 1.0)` in 32 bits, as pixels. */
function pixels32(m: Float32Array, p: readonly number[]): [number, number] {
  const row = (r: number) => f(f(f(f(m[r]! * p[0]!) + f(m[4 + r]! * p[1]!)) + f(m[8 + r]! * p[2]!)) + m[12 + r]!);
  const w = row(3);
  return [(f(row(0) / w) * 0.5 + 0.5) * W, (0.5 - f(row(1) / w) * 0.5) * H];
}

function pixels64(m: ArrayLike<number>, p: readonly number[]): [number, number] {
  const row = (r: number) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!;
  return [(row(0) / row(3) / 2 + 0.5) * W, (0.5 - row(1) / row(3) / 2) * H];
}

/** The largest error in pixels of one corner while the camera moves by centimetres, both ways of drawing it. */
function creep(corner: readonly number[], away: number): { plain: number; near: number; label: number } {
  const cam = new PerspectiveCamera(60, W / H, 0.1, 100_000);
  const v = corner.map(f);
  const out = { plain: 0, near: 0, label: 0 };
  for (let i = 0; i < 200; i++) {
    cam.position.set(corner[0]! - away + i * 0.01, corner[1]! + 1.7, corner[2]! + 0.4 + i * 0.013);
    cam.lookAt(new Vector3(corner[0]! + 0.3, corner[1]!, corner[2]!));
    cam.updateMatrixWorld(true);
    const m = new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
    const origin = Float32Array.from(cam.position.toArray());
    const rel = relView(m, origin, new Float32Array(16));
    const want = pixels64(m, v);
    const off = (p: [number, number]) => Math.hypot(p[0] - want[0], p[1] - want[1]);
    out.plain = Math.max(out.plain, off(pixels32(Float32Array.from(m), v)));
    out.near = Math.max(out.near, off(pixels32(rel, v.map((x, k) => f(x - origin[k]!)))));
    out.label = Math.max(out.label, off(pixels64(worldView(rel, origin), v)));
  }
  return out;
}

describe('a level far from the middle of its map', () => {
  it('stands still while the camera creeps, at any distance', () => {
    for (const corner of [[-166_102.2, 664.7, 852_263.3], [850_000, 12, -420_000], [12_000, 3, -9_000], [40, 2, 7]]) {
      for (const away of [5, 20, 100, 2000]) {
        const e = creep(corner, away);
        expect(e.near, `${corner} from ${away} m`).toBeLessThan(0.5);
        expect(e.label, `label ${corner} from ${away} m`).toBeLessThan(0.5);
      }
    }
    // What it was: many pixels.
    expect(creep([-166_102.2, 664.7, 852_263.3], 5).plain).toBeGreaterThan(5);
  });

  it('every shader takes the camera off a world position before it turns it', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|wgsli?)$/.test(n) && !/\.test\.ts$/.test(n)) files.push(p);
      }
    };
    walk('src/render');
    walk('src/ranges');
    // The desktop core's: most are written from the ones above, its line sums are its own (missed at first, 2026-12-31).
    walk('native/crates/viewport/wgsl');
    // Given relative to the camera already.
    const near = /worldBars\.ts$|shellShaders\.ts$|world_bars\.wgsl$|range_shell\.wgsl$/;
    const bad: string[] = [];
    let turned = 0;
    for (const file of files) {
      if (near.test(file)) continue;
      readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
        const m = /(?:uViewProj|\w+\.viewProj) \* vec4(?:<f32>|f)?\((.*)$/.exec(line);
        if (!m || /, 0\.0\)/.test(m[1]!)) return;
        turned++;
        if (!/ - (?:uOrigin|u\.|SP\.eye)|[nN]ear/.test(m[1]!)) bad.push(`${file}:${i + 1} ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
    expect(turned).toBeGreaterThan(50);
  });
});
