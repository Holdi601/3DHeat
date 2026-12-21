/**
 * Draws a traffic grid's picture tiles into the density picture
 * (`densityGl.ts`), laid on the ground. Finer tiles come as the view comes
 * closer; until one is there the coarser one above it stands in, and the
 * change is a fade, never a jump.
 */

import type { CameraFrame, GlobeCamera } from './camera';
import { geodeticToEcef, WGS84, type Vec3d } from './geodesy';
import { inView, overHorizon, program, type Gl, type Program } from './glCommon';
import { TILE, TILE_SCALE } from './grid';
import { BEHIND_GLSL, setEyeBall } from './tracksGl';

const VS = `#version 300 es
layout(location=0) in vec3 aAt;
layout(location=1) in vec2 aUv;
uniform mat3 uRot;
uniform mat4 uProj;
uniform vec3 uRun;
out vec2 vUv;
out vec3 vP;
void main() {
  vUv = aUv;
  vP = uRun + aAt;
  vec4 c = uProj * vec4(uRot * vP, 1.0);
  gl_Position = vec4(c.xy, 0.0, c.w);
}`;

const FS = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;
in vec3 vP;
uniform sampler2D uOwn;
uniform sampler2D uOver;
uniform vec3 uPart;
uniform float uFade;
uniform float uTimes;
${BEHIND_GLSL}
out vec4 outSum;
void main() {
  if (behindEarth(vP)) discard;
  float v = 0.0;
  if (uFade > 0.0) v += uFade * texture(uOwn, vUv).r;
  if (uFade < 1.0) v += (1.0 - uFade) * texture(uOver, uPart.xy + vUv * uPart.z).r;
  outSum = vec4(v * uTimes, 0.0, 0.0, 1.0);
}`;

const N = 24;

interface Tile {
  z: number;
  x: number;
  y: number;
  key: string;
  centre: Vec3d;
  reach: number;
  vao: WebGLVertexArrayObject | null;
  buf: WebGLBuffer | null;
  /** undefined: not asked; null: nothing in it. */
  tex: WebGLTexture | null | undefined;
  since: number;
  used: number;
  height: boolean;
}

const KEEP = 220;
const latOf = (y: number, n: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;

export class GridGl {
  private readonly prog: Program;
  private readonly index: WebGLBuffer;
  private readonly tiles = new Map<string, Tile>();
  private readonly waiting = new Set<string>();
  private show: Tile[] = [];
  private frame = 0;
  private run = 0;
  drawn = { tiles: 0, waiting: 0 };

  constructor(
    private readonly gl: Gl,
    private readonly ask: (z: number, x: number, y: number) => Promise<Uint16Array | null>,
    private readonly dirty: () => void,
  ) {
    this.prog = program(gl, VS, FS);
    const idx: number[] = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) idx.push(j * (N + 1) + i, (j + 1) * (N + 1) + i, j * (N + 1) + i + 1, j * (N + 1) + i + 1, (j + 1) * (N + 1) + i, (j + 1) * (N + 1) + i + 1);
    this.index = gl.createBuffer()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint16Array.from(idx), gl.STATIC_DRAW);
  }

  private tile(z: number, x: number, y: number): Tile {
    const key = `${z}/${x}/${y}`;
    let t = this.tiles.get(key);
    if (!t) {
      const n = 2 ** z;
      const centre = geodeticToEcef(WGS84, latOf(y + 0.5, n), ((x + 0.5) / n) * 360 - 180, 0, [0, 0, 0]);
      let reach = 0;
      const p: Vec3d = [0, 0, 0];
      for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0.5, 1]]) {
        geodeticToEcef(WGS84, latOf(y + v, n), ((x + u) / n) * 360 - 180, 0, p);
        reach = Math.max(reach, Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]));
      }
      t = { z, x, y, key, centre, reach, vao: null, buf: null, tex: undefined, since: 0, used: 0, height: false };
      this.tiles.set(key, t);
    }
    return t;
  }

  private mesh(t: Tile, heightAt: ((lat: number, lon: number) => number | null) | null): void {
    const gl = this.gl;
    const n = 2 ** t.z;
    const v = new Float32Array((N + 1) * (N + 1) * 5);
    const p: Vec3d = [0, 0, 0];
    let o = 0;
    for (let j = 0; j <= N; j++) {
      const lat = latOf(t.y + j / N, n);
      for (let i = 0; i <= N; i++) {
        const lon = ((t.x + i / N) / n) * 360 - 180;
        geodeticToEcef(WGS84, lat, lon, Math.max(0, heightAt?.(lat, lon) ?? 0), p);
        for (let k = 0; k < 3; k++) v[o++] = p[k] - t.centre[k];
        v[o++] = i / N;
        v[o++] = j / N;
      }
    }
    if (!t.vao) {
      t.vao = gl.createVertexArray()!;
      t.buf = gl.createBuffer()!;
      gl.bindVertexArray(t.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, t.buf);
      gl.enableVertexAttribArray(0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.index);
      gl.bindVertexArray(null);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, t.buf);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.DYNAMIC_DRAW);
    t.height = !!heightAt;
  }

  /** Chooses the tiles for this view and asks for those missing. True while a fade is on. */
  step(f: CameraFrame, cam: GlobeCamera, dpr: number, maxZoom: number, now: number, heightAt: ((lat: number, lon: number) => number | null) | null): boolean {
    this.frame++;
    const out: Tile[] = [];
    const want: Array<{ t: Tile; d: number }> = [];
    const eye = f.eye;
    const walk = (z: number, x: number, y: number) => {
      const t = this.tile(z, x, y);
      const c = t.centre;
      const r = Math.hypot(c[0], c[1], c[2]);
      if (z > 0 && !overHorizon(eye, [c[0] / r, c[1] / r, c[2] / r], 0, t.reach / 6_300_000, 0)) return;
      if (z > 1 && !inView(f, c[0], c[1], c[2], t.reach + 9000)) return;
      t.used = this.frame;
      const d = Math.max(cam.range * 0.2, Math.hypot(c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]) - t.reach);
      const texel = (2 * Math.PI * WGS84.a * Math.cos((latOf(y + 0.5, 2 ** z) * Math.PI) / 180)) / 2 ** z / TILE;
      if (t.tex === undefined) want.push({ t, d: d * 2 ** z });
      if (z < maxZoom && (texel * f.pixelScale) / dpr / d > 1.05) for (let k = 0; k < 4; k++) walk(z + 1, x * 2 + (k & 1), y * 2 + (k >> 1));
      else out.push(t);
    };
    walk(0, 0, 0);
    this.show = out;
    want.sort((a, b) => a.d - b.d);
    for (const { t } of want) {
      if (this.waiting.size >= 6) break;
      if (this.waiting.has(t.key)) continue;
      this.fetch(t);
    }
    let fading = false;
    let meshes = 0;
    for (const t of out) {
      if ((!t.vao || (heightAt && !t.height)) && meshes < 24) {
        this.mesh(t, heightAt);
        meshes++;
      } else if (t.vao && !heightAt && t.height) this.mesh(t, null);
      if (!t.vao) fading = true;
      if (t.tex !== undefined && now - t.since < 260) fading = true;
    }
    // One tile a frame follows the ground as finer heights arrive.
    if (heightAt && out.length && cam.range < 400_000) this.mesh(out[this.frame % out.length], heightAt);
    if (this.tiles.size > KEEP) this.evict();
    this.drawn = { tiles: out.length, waiting: want.length };
    return fading;
  }

  get idle(): boolean {
    return !this.waiting.size && this.drawn.waiting === 0;
  }

  private fetch(t: Tile): void {
    const run = this.run;
    this.waiting.add(t.key);
    this.ask(t.z, t.x, t.y)
      .then((d) => {
        if (run !== this.run) return;
        this.waiting.delete(t.key);
        if (this.tiles.get(t.key) !== t) return;
        t.since = performance.now();
        t.tex = d ? this.texture(d) : null;
        this.dirty();
      })
      .catch(() => {
        if (run !== this.run) return;
        this.waiting.delete(t.key);
        t.tex = null;
        this.dirty();
      });
  }

  private texture(d: Uint16Array): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    gl.texStorage2D(gl.TEXTURE_2D, Math.log2(TILE) + 1, gl.R16F, TILE, TILE);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE, TILE, gl.RED, gl.HALF_FLOAT, d);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  /** The nearest coarser tile that is there, and which part of it this one is. */
  private over(t: Tile): { tex: WebGLTexture | null; part: [number, number, number] } | null {
    for (let k = 1; k <= t.z; k++) {
      const p = this.tiles.get(`${t.z - k}/${t.x >> k}/${t.y >> k}`);
      if (p?.tex === undefined) continue;
      const s = 1 / 2 ** k;
      return { tex: p.tex, part: [(t.x - ((t.x >> k) << k)) * s, (t.y - ((t.y >> k) << k)) * s, s] };
    }
    return null;
  }

  /** Draws the chosen tiles; `times` turns a tile's shares into densities. */
  draw(f: CameraFrame, now: number, top: number): void {
    const gl = this.gl;
    const u = this.prog.u;
    gl.useProgram(this.prog.p);
    const R = f.rotation;
    gl.uniformMatrix3fv(u.uRot, false, new Float32Array([R[0], R[1], R[2], R[4], R[5], R[6], R[8], R[9], R[10]]));
    gl.uniformMatrix4fv(u.uProj, false, f.proj);
    gl.uniform1i(u.uOwn, 0);
    gl.uniform1i(u.uOver, 1);
    gl.uniform1f(u.uTimes, top / TILE_SCALE);
    setEyeBall(gl, u, f);
    // Each place is written once: hills behind hills do not add up.
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    for (const t of this.show) {
      if (!t.vao) continue;
      let fade = t.tex === undefined ? 0 : Math.min(1, (now - t.since) / 250);
      const o = fade < 1 ? this.over(t) : null;
      if (!o) {
        if (t.tex === undefined) continue;
        fade = 1;
      }
      if (fade >= 1 ? !t.tex : !t.tex && !o!.tex) continue;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, o?.tex ?? null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.tex ?? null);
      gl.uniform1f(u.uFade, fade);
      gl.uniform3f(u.uPart, ...(o?.part ?? [0, 0, 1]));
      gl.uniform3f(u.uRun, t.centre[0] - f.eye[0], t.centre[1] - f.eye[1], t.centre[2] - f.eye[2]);
      gl.bindVertexArray(t.vao);
      gl.drawElements(gl.TRIANGLES, N * N * 6, gl.UNSIGNED_SHORT, 0);
    }
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private free(t: Tile): void {
    if (t.tex) this.gl.deleteTexture(t.tex);
    if (t.vao) this.gl.deleteVertexArray(t.vao);
    if (t.buf) this.gl.deleteBuffer(t.buf);
    this.tiles.delete(t.key);
  }

  private evict(): void {
    const old = [...this.tiles.values()].filter((t) => t.used < this.frame - 60 && t.z > 2).sort((a, b) => a.used - b.used);
    for (const t of old.slice(0, this.tiles.size - KEEP)) this.free(t);
  }

  clear(): void {
    this.run++;
    this.waiting.clear();
    for (const t of [...this.tiles.values()]) this.free(t);
    this.show = [];
  }

  dispose(): void {
    this.clear();
    this.gl.deleteBuffer(this.index);
    this.gl.deleteProgram(this.prog.p);
  }
}
