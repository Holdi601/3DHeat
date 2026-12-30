import { describe, expect, it } from 'vitest';
import { GlTracks } from './tracks';
import { Webgl2Renderer } from './renderer';
import type { GlFigures } from './figures';
import { gpuTrackStore } from '../gpuTracks/store';
import type { GpuTracksParams } from '../types';
import type { Dataset } from '../../state/types';

/**
 * A WebGL2 context that draws nothing and keeps what matters for bindings: the texture on each unit, what it holds, and
 * each program's sampler uniforms with the unit they read (0 until set, as in GL).
 */
function fakeGl() {
  type Tex = { integer?: boolean };
  type Prog = { src: string[]; samplers: Map<string, { integer: boolean; unit: number }> };
  const units = new Map<number, Tex | null>();
  let active = 0;
  let prog: Prog | null = null;
  const wrong: string[] = [];
  const unbound: number[][] = [];
  const names = new Map<string, number>();
  const id = (n: string) => names.get(n) ?? (names.set(n, 1000 + names.size), names.get(n)!);
  const check = () => {
    for (const [n, s] of prog!.samplers) {
      const t = units.get(s.unit);
      if (t && t.integer !== undefined && t.integer !== s.integer) wrong.push(`${n} on unit ${s.unit}`);
    }
  };
  const fn: Record<string, (...a: never[]) => unknown> = {
    getParameter: () => 16384,
    getProgramParameter: () => true,
    getShaderParameter: () => true,
    getExtension: () => null,
    createProgram: () => ({ src: [], samplers: new Map() }),
    createShader: () => ({ src: '' }),
    createTexture: () => ({}),
    createBuffer: () => ({}),
    createVertexArray: () => ({}),
    createTransformFeedback: () => ({}),
    shaderSource: (s: { src: string }, src: string) => void (s.src = src),
    attachShader: (p: Prog, s: { src: string }) => {
      for (const m of s.src.matchAll(/^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?([ui]?)sampler\w+\s+(\w+)/gm)) p.samplers.set(m[2], { integer: m[1] !== '', unit: 0 });
    },
    getUniformLocation: (p: Prog, n: string) => ({ p, n }),
    useProgram: (p: Prog) => void (prog = p),
    uniform1i: (l: { p: Prog; n: string }, v: number) => {
      const s = l.p.samplers.get(l.n);
      if (s) s.unit = v;
    },
    activeTexture: (u: number) => void (active = u - id('TEXTURE0')),
    bindTexture: (_t: number, t: Tex | null) => void units.set(active, t),
    texStorage2D: (_t: number, _l: number, f: number) => {
      const name = [...names].find(([, v]) => v === f)?.[0] ?? '';
      const t = units.get(active);
      if (t) t.integer = /UI$|\dI$/.test(name);
    },
    texSubImage2D: (...a: number[]) => {
      if (!units.get(active)) unbound.push(a.slice(1, 6));
    },
    drawArraysInstanced: check,
    drawArrays: check,
  };
  const gl = new Proxy({}, { get: (_o, k: string) => fn[k] ?? (/^[A-Z]/.test(k) ? id(k) : () => undefined) }) as unknown as WebGL2RenderingContext;
  // The units follow the first one, as in GL.
  id('TEXTURE0');
  return { gl, wrong, unbound };
}

function units(): Dataset {
  const n = 4;
  const steps = 10;
  const count = n * steps;
  const at = (f: (p: number, k: number) => number) => Float32Array.from({ length: count }, (_, i) => f(Math.floor(i / steps), i % steps));
  return {
    id: 'b', name: 'b', count, px: at((p, k) => p * 50 + k), py: at(() => 0), pz: at((_p, k) => k), time: at((_p, k) => k),
    personId: Uint32Array.from({ length: count }, (_, i) => Math.floor(i / steps)), personLabels: ['a', 'b', 'c', 'd'],
    personShared: null, personTeam: null, personSlot: null, teamSizes: null, sessionId: null, lifetime: null, yaw: null, pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 200, maxY: 0, maxZ: 10 }, timeRange: [0, 9], attrs: [],
  } as unknown as Dataset;
}

describe('what WebGL2 has bound when it draws', () => {
  it("every sampler of the units' passes reads a texture of its own kind (the darts read the tracks' integers, and were not drawn)", () => {
    const { gl, wrong, unbound } = fakeGl();
    const tracks = new GlTracks(gl);
    const p = { store: gpuTrackStore(units(), { maxKeys: 1e9 })!, t: 4, focalPx: 900, orthoPx: 0, minPixels: 8, stale: 10, scale: 1, fullPx: 60, dartPx: 12, triangleBudget: 1e6, trailSeconds: 3, dropFloor: 0, markerSeconds: 5 } as GpuTracksParams;
    const m = new Float32Array(16).fill(0);
    m[0] = m[5] = m[10] = m[15] = 1;
    tracks.draw(p, m, [0, 100, 0], { draw: () => undefined } as unknown as GlFigures, { viewProj: m, camera: [0, 100, 0], origin: [0, 0, 0] });
    expect(wrong).toEqual([]);
    expect(unbound).toEqual([]);
  });

  it('a new band of rows is written into while its texture is bound', () => {
    const { gl, unbound } = fakeGl();
    const job = { posTex: [], timeTex: [], rows: 5000 };
    (Webgl2Renderer.prototype as unknown as { makeBand(j: unknown): void }).makeBand.call({ gl, zeroRow: new Uint16Array(0) }, job);
    expect(job.posTex).toHaveLength(1);
    expect(job.timeTex).toHaveLength(1);
    expect(unbound).toEqual([]);
  });
});
