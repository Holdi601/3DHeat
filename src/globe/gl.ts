/**
 * The globe's WebGL2 renderer: the base ellipsoid, the streamed tiles (ground,
 * water, buildings, optionally draped imagery) and the heat layer.
 *
 * Precision: every tile's vertices are float offsets from its own centre, and
 * each tile is drawn with the centre minus the eye worked out in double on the
 * CPU (`relativeModelView`); heat points carry their position as a high and
 * a low float and are made relative to the eye on the GPU. Depth is
 * logarithmic (written per fragment), so a building a few metres away and the
 * far side of the horizon share one depth buffer without fighting.
 *
 * Nothing is read back from the GPU. Tiles are taken up a few a frame within a
 * byte budget (`UPLOAD_BYTES`), so a burst of arrivals never stalls a frame.
 */

import { relativeModelView, type CameraFrame } from './camera';
import { geodeticToEcef, norm, type Ellipsoid, type Vec3d } from './geodesy';
import { MIN_PX } from './heat';
import { compile } from './glCommon';
import { SkyGl } from './skyGl';
import { TILE_GRID } from '../world/tileBuild';
import type { Entry } from './tiles';

/** Bytes taken up to the GPU in one frame at most (one larger tile still goes alone). */
const UPLOAD_BYTES = 6 * 1024 * 1024;

const TILE_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColour;
layout(location=3) in vec2 aUv;
uniform mat4 uModelView;
uniform mat4 uProj;
out vec3 vNormal;
out vec3 vColour;
out vec2 vUv;
out float vLogZ;
out float vDist;
void main() {
  vec4 v = uModelView * vec4(aPos, 1.0);
  gl_Position = uProj * v;
  vLogZ = 1.0 + gl_Position.w;
  vDist = length(v.xyz);
  vNormal = aNormal;
  vColour = aColour;
  vUv = aUv;
}`;

const TILE_FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vColour;
in vec2 vUv;
in float vLogZ;
in float vDist;
uniform vec3 uLight;
uniform sampler2D uTex;
uniform float uHasTex;
uniform float uLogC;
uniform float uKind;
uniform vec3 uHaze;
uniform float uHazeRange;
uniform float uQuiet;
uniform float uDark;
out vec4 outColour;
void main() {
  gl_FragDepth = log2(vLogZ) * uLogC;
  vec3 c = vColour;
  if (uHasTex > 0.5 && vUv.x >= 0.0) c = texture(uTex, vUv).rgb;
  if (uQuiet > 0.5) {
    // The quiet look: one muted land, one dark sea (the bare globe under the tiles is sea), buildings a little lighter.
    vec3 q = uKind > 2.5 || (uKind > 0.5 && uKind < 1.5) ? vec3(0.043, 0.071, 0.118) : uKind > 1.5 ? vec3(0.30, 0.34, 0.41) : vec3(0.172, 0.205, 0.262);
    float ql = uKind > 0.5 && uKind < 1.5 || uKind > 2.5 ? 1.0 : 0.72 + 0.28 * max(dot(normalize(vNormal), uLight), 0.0);
    outColour = vec4(mix(q * ql, vec3(0.10, 0.14, 0.20), (1.0 - exp(-vDist / uHazeRange)) * 0.5), 1.0);
    return;
  }
  if (uDark > 0.0) {
    float g = dot(c, vec3(0.3, 0.59, 0.11));
    c = mix(c, mix(vec3(g), c, 1.15) * mix(0.34, 0.62, g), uDark);
  }
  vec3 n = normalize(vNormal);
  float d = max(dot(n, uLight), 0.0);
  float l = uKind > 1.5 && uKind < 2.5 ? 0.42 + 0.58 * d : 0.6 + 0.4 * d;
  vec3 col = c * l;
  if (uKind > 0.5 && uKind < 1.5) col = mix(col, vec3(0.55, 0.7, 0.85), 0.12 * d);
  float h = 1.0 - exp(-vDist / uHazeRange);
  outColour = vec4(mix(col, uHaze * (1.0 - 0.55 * uDark), h * 0.55), 1.0);
}`;

const HEAT_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aHi;
layout(location=2) in vec3 aLo;
layout(location=3) in float aW;
uniform vec3 uEyeHi;
uniform vec3 uEyeLo;
uniform mat3 uRot;
uniform mat4 uProj;
uniform float uRadius;
uniform float uPixelScale;
uniform float uMinPx;
out vec2 vC;
out float vW;
void main() {
  vec3 p = (aHi - uEyeHi) + (aLo - uEyeLo);
  vec3 up = normalize(aHi);
  vec3 e = cross(vec3(0.0, 0.0, 1.0), up);
  e = dot(e, e) < 1e-8 ? vec3(1.0, 0.0, 0.0) : normalize(e);
  vec3 nn = cross(up, e);
  float dist = max(length(p), 1e-3);
  float rPx = uRadius * uPixelScale / dist;
  float r = uRadius;
  float w = aW;
  if (rPx < uMinPx) {
    r = uMinPx * dist / uPixelScale;
    float k = rPx / uMinPx;
    w *= k * k;
  }
  vec3 q = p + (e * aCorner.x + nn * aCorner.y) * r;
  gl_Position = uProj * vec4(uRot * q, 1.0);
  // The far side of the body: the point faces away from the eye.
  if (dot(up, -p) < -0.02 * dist) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vC = aCorner;
  vW = w;
}`;

const HEAT_FS = `#version 300 es
precision highp float;
in vec2 vC;
in float vW;
uniform float uScale;
out vec4 outColour;
void main() {
  float q = dot(vC, vC);
  if (q >= 1.0) discard;
  float k = (1.0 - q) * (1.0 - q);
  outColour = vec4(vW * k * uScale, 0.0, 0.0, 1.0);
}`;

const COMPOSITE_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uAccum;
uniform float uOpacity;
uniform float uGain;
out vec4 outColour;
vec3 ramp(float t) {
  // Dark violet, red, orange, yellow, near white: readable over map and imagery alike.
  vec3 a = vec3(0.23, 0.05, 0.38);
  vec3 b = vec3(0.80, 0.12, 0.23);
  vec3 c = vec3(0.98, 0.50, 0.07);
  vec3 d = vec3(0.99, 0.88, 0.25);
  vec3 e = vec3(1.0, 1.0, 0.85);
  if (t < 0.25) return mix(a, b, t / 0.25);
  if (t < 0.5) return mix(b, c, (t - 0.25) / 0.25);
  if (t < 0.8) return mix(c, d, (t - 0.5) / 0.3);
  return mix(d, e, (t - 0.8) / 0.2);
}
void main() {
  float v = texture(uAccum, vUv).r * uGain;
  if (v <= 0.002) discard;
  float t = clamp(v, 0.0, 1.0);
  float a = clamp(v * 6.0, 0.0, 1.0) * (0.55 + 0.45 * t) * uOpacity;
  outColour = vec4(ramp(t), a);
}`;

interface GpuMesh {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  texture: WebGLTexture | null;
  ground: [number, number];
  water: [number, number];
  structure: [number, number];
  centre: Vec3d;
}

export interface HeatSettings {
  radius: number;
  /** One over the highest density (`maxDensity`). */
  scale: number;
  gain: number;
  opacity: number;
}

/** What else is drawn, and how the ground looks. */
export interface GlobeExtras {
  /** 0 as it is, 1 the dark look. */
  dark: number;
  /** One muted land and one dark sea instead of the map's colours. */
  quiet: boolean;
  atmosphere: boolean;
  /** After the ground and the water, before buildings: things laid on the ground, which lies between the two heights given (metres). */
  onGround?: (low: number, high: number) => void;
  /** After everything solid: things that stand in the scene. */
  onScene?: () => void;
}

/** How far a tile's straight cells sag under the round earth, metres. */
const sagOf = (z: number) => (6_378_137 * ((2 * Math.PI) / 2 ** z / (TILE_GRID - 1)) ** 2) / 8;

export interface DrawStats {
  tiles: number;
  triangles: number;
  uploads: number;
  heatPoints: number;
}

export class GlobeGl {
  readonly gl: WebGL2RenderingContext;
  private readonly tileProg: WebGLProgram;
  private readonly heatProg: WebGLProgram;
  private readonly compProg: WebGLProgram;
  private readonly sky: SkyGl;
  private readonly u: Record<string, WebGLUniformLocation | null> = {};
  private base: GpuMesh | null = null;
  private heatVao: WebGLVertexArrayObject | null = null;
  private heatBuf: WebGLBuffer | null = null;
  private cornerBuf: WebGLBuffer | null = null;
  private heatCount = 0;
  private accum: { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number } | null = null;
  readonly floatHeat: boolean;
  private readonly mv = new Float32Array(16);
  gpuBytes = 0;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, stencil: true, powerPreference: 'high-performance', preserveDrawingBuffer: false }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.floatHeat = !!gl.getExtension('EXT_color_buffer_float');
    this.tileProg = compile(gl, TILE_VS, TILE_FS);
    this.heatProg = compile(gl, HEAT_VS, HEAT_FS);
    this.compProg = compile(gl, COMPOSITE_VS, COMPOSITE_FS);
    this.sky = new SkyGl(gl);
    for (const [prog, names] of [
      [this.tileProg, ['uModelView', 'uProj', 'uLight', 'uTex', 'uHasTex', 'uLogC', 'uKind', 'uHaze', 'uHazeRange', 'uQuiet', 'uDark']],
      [this.heatProg, ['uEyeHi', 'uEyeLo', 'uRot', 'uProj', 'uRadius', 'uPixelScale', 'uMinPx', 'uScale']],
      [this.compProg, ['uAccum', 'uOpacity', 'uGain']],
    ] as const) {
      for (const n of names) this.u[`${prog === this.tileProg ? 't' : prog === this.heatProg ? 'h' : 'c'}.${n}`] = gl.getUniformLocation(prog, n);
    }
  }

  /** The body itself, under every tile: a coarse ellipsoid a little below sea level, sea blue with ice caps. */
  makeBase(el: Ellipsoid): void {
    const rows = 64;
    const cols = 128;
    const verts = new Float32Array((rows + 1) * (cols + 1) * 6);
    const colours = new Float32Array((rows + 1) * (cols + 1) * 3);
    const p: Vec3d = [0, 0, 0];
    let k = 0;
    for (let j = 0; j <= rows; j++) {
      const lat = 90 - (180 * j) / rows;
      for (let i = 0; i <= cols; i++) {
        const lon = -180 + (360 * i) / cols;
        // Below the deepest sag of a 3-degree chord, so tiles always cover it.
        geodeticToEcef(el, lat, lon, -el.a * 0.0012, p);
        const n = norm(p);
        verts.set([p[0], p[1], p[2], n[0], n[1], n[2]], k * 6);
        const ice = Math.abs(lat) > 84;
        colours.set(ice ? [0.86, 0.89, 0.92] : [0.11, 0.2, 0.33], k * 3);
        k++;
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i;
        const b = a + cols + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    this.base = this.upload(verts, colours, null, new Uint32Array(idx), new Uint32Array(0), new Uint32Array(0), null, [0, 0, 0]);
  }

  private upload(
    vertices: Float32Array,
    colours: Float32Array,
    uvs: Float32Array | null,
    ground: Uint32Array,
    water: Uint32Array,
    structure: Uint32Array,
    image: ImageBitmap | null,
    centre: Vec3d,
  ): GpuMesh {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    const cb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, cb);
    gl.bufferData(gl.ARRAY_BUFFER, colours, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
    const buffers = [vb, cb];
    if (uvs) {
      const ub = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, ub);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0);
      buffers.push(ub);
    } else {
      gl.disableVertexAttribArray(3);
      gl.vertexAttrib2f(3, -1, -1);
    }
    const all = new Uint32Array(ground.length + water.length + structure.length);
    all.set(ground, 0);
    all.set(water, ground.length);
    all.set(structure, ground.length + water.length);
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, all, gl.STATIC_DRAW);
    buffers.push(ib);
    gl.bindVertexArray(null);
    let texture: WebGLTexture | null = null;
    if (image) {
      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      image.close();
    }
    this.gpuBytes += vertices.byteLength + colours.byteLength + (uvs?.byteLength ?? 0) + all.byteLength + (texture && image ? image.width * image.height * 4 : 0);
    return {
      vao,
      buffers,
      texture,
      ground: [0, ground.length],
      water: [ground.length, water.length],
      structure: [ground.length + water.length, structure.length],
      centre,
    };
  }

  /** Takes up arrived tiles within this frame's byte budget; the rest wait for the next frame. */
  uploadSome(arrived: Entry[], adopt: (e: Entry) => Entry | null): number {
    let bytes = 0;
    let n = 0;
    while (arrived.length && (n === 0 || bytes + arrived[0].bytes <= UPLOAD_BYTES)) {
      const e = arrived.shift()!;
      const t = e.tile;
      const m = t.mesh;
      e.gpu = this.upload(m.vertices, m.colours, t.uvs, m.indices, m.waterIndices, m.structureIndices, t.image, t.centre ?? [0, 0, 0]);
      // The mesh lives on the GPU now; the CPU keeps only what the view asks of it (heights, labels).
      t.image = null;
      const old = adopt(e);
      if (old) this.free(old);
      bytes += e.bytes;
      n++;
    }
    return n;
  }

  free(e: Entry): void {
    const g = e.gpu as GpuMesh | null;
    if (!g) return;
    const gl = this.gl;
    gl.deleteVertexArray(g.vao);
    for (const b of g.buffers) gl.deleteBuffer(b);
    if (g.texture) gl.deleteTexture(g.texture);
    this.gpuBytes = Math.max(0, this.gpuBytes - e.bytes);
    e.gpu = null;
  }

  /** Weights of their own for the heat's points, when only some rows are kept: the buffer drawn, and the one being filled. */
  private keptBuf: WebGLBuffer | null = null;
  private nextKept: { buffer: WebGLBuffer; from: Float32Array; at: number } | null = null;

  /**
   * What each of the heat's points weighs now (as many as there are points);
   * null: what they came with. Handed over in slices a frame, and shown once
   * all of it is there.
   */
  setHeatWeights(w: Float32Array | null): void {
    const gl = this.gl;
    if (this.nextKept) gl.deleteBuffer(this.nextKept.buffer);
    this.nextKept = null;
    if (!w) return this.weighBy(null);
    if (!this.heatBuf || w.length !== this.heatCount) return;
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, w.byteLength, gl.DYNAMIC_DRAW);
    this.nextKept = { buffer, from: w, at: 0 };
  }

  /** The next slice of the weights; true while there is more. */
  pumpHeat(numbers = 1024 * 1024): boolean {
    const n = this.nextKept;
    if (!n) return false;
    const gl = this.gl;
    const end = Math.min(n.from.length, n.at + numbers);
    gl.bindBuffer(gl.ARRAY_BUFFER, n.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, n.at * 4, n.from, n.at, end - n.at);
    n.at = end;
    if (end < n.from.length) return true;
    this.nextKept = null;
    this.weighBy(n.buffer);
    return false;
  }

  private weighBy(own: WebGLBuffer | null): void {
    const gl = this.gl;
    if (this.keptBuf) gl.deleteBuffer(this.keptBuf);
    this.keptBuf = own;
    if (!this.heatBuf) return;
    gl.bindVertexArray(this.heatVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, own ?? this.heatBuf);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, own ? 4 : 28, own ? 0 : 24);
    gl.bindVertexArray(null);
  }

  /** The heat's points (`packPoints`), replacing any before. */
  setHeat(packed: Float32Array | null): void {
    const gl = this.gl;
    this.setHeatWeights(null);
    if (this.heatBuf) {
      gl.deleteBuffer(this.heatBuf);
      this.gpuBytes = Math.max(0, this.gpuBytes - this.heatCount * 28);
    }
    this.heatBuf = null;
    this.heatCount = 0;
    if (!packed || !packed.length) return;
    if (!this.heatVao) {
      this.heatVao = gl.createVertexArray()!;
      this.cornerBuf = gl.createBuffer()!;
      gl.bindVertexArray(this.heatVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
    }
    this.heatBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.heatVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.heatBuf);
    gl.bufferData(gl.ARRAY_BUFFER, packed, gl.STATIC_DRAW);
    for (const [loc, size, off] of [
      [1, 3, 0],
      [2, 3, 12],
      [3, 1, 24],
    ] as const) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 28, off);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
    this.heatCount = packed.length / 7;
    this.gpuBytes += packed.byteLength;
  }

  private ensureAccum(w: number, h: number): void {
    const gl = this.gl;
    if (this.accum && this.accum.w === w && this.accum.h === h) return;
    if (this.accum) {
      gl.deleteFramebuffer(this.accum.fb);
      gl.deleteTexture(this.accum.tex);
    }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.floatHeat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, w, h, 0, gl.RED, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.accum = { fb, tex, w, h };
  }

  /** Draws a frame: the base, the tiles, the heat. */
  draw(f: CameraFrame, tiles: Entry[], heat: HeatSettings | null, uploads: number, extra: GlobeExtras | null = null): DrawStats {
    const gl = this.gl;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.02, 0.03, 0.06, 1);
    gl.clearDepth(1);
    gl.clearStencil(0);
    gl.stencilMask(0xff);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    if (extra?.atmosphere) this.sky.draw(f);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.useProgram(this.tileProg);
    const u = (n: string) => this.u[`t.${n}`];
    gl.uniformMatrix4fv(u('uProj'), false, f.proj);
    gl.uniform1f(u('uLogC'), 1 / Math.log2(f.far + 1));
    // The light from over the viewer's shoulder, always: no night side, relief always readable.
    const light = norm([f.up[0] * 0.6 - f.forward[0] * 0.5 + f.right[0] * 0.35, f.up[1] * 0.6 - f.forward[1] * 0.5 + f.right[1] * 0.35, f.up[2] * 0.6 - f.forward[2] * 0.5 + f.right[2] * 0.35]);
    gl.uniform3f(u('uLight'), light[0], light[1], light[2]);
    gl.uniform3f(u('uHaze'), 0.62, 0.72, 0.84);
    const eyeR = Math.hypot(f.eye[0], f.eye[1], f.eye[2]);
    // Haze over the far ground in a tilted low view; none from space.
    gl.uniform1f(u('uHazeRange'), Math.max(20_000, (eyeR - 6_356_000) * 25));
    gl.uniform1i(u('uTex'), 0);
    gl.uniform1f(u('uQuiet'), extra?.quiet ? 1 : 0);
    gl.uniform1f(u('uDark'), extra?.dark ?? 0);
    gl.activeTexture(gl.TEXTURE0);
    let triangles = 0;
    /** `parts`: 1 the ground and water, 2 what stands on it, 3 both. */
    const drawMesh = (g: GpuMesh, parts = 3) => {
      if (parts === 2 && !g.structure[1]) return;
      relativeModelView(f, g.centre, this.mv);
      gl.uniformMatrix4fv(u('uModelView'), false, this.mv);
      gl.bindVertexArray(g.vao);
      if (g.texture) gl.bindTexture(gl.TEXTURE_2D, g.texture);
      gl.uniform1f(u('uHasTex'), g.texture ? 1 : 0);
      for (const [kind, part] of [
        [0, g.ground],
        [1, g.water],
        [2, g.structure],
      ] as const) {
        if (!part[1] || !(parts & (kind === 2 ? 2 : 1))) continue;
        gl.uniform1f(u('uKind'), g === this.base ? 3 : kind);
        // Buildings' walls are wound by their outline; ground and water face up. Walls are drawn both sides.
        if (kind === 2) gl.disable(gl.CULL_FACE);
        gl.drawElements(gl.TRIANGLES, part[1], gl.UNSIGNED_INT, part[0] * 4);
        if (kind === 2) gl.enable(gl.CULL_FACE);
        triangles += part[1] / 3;
      }
    };
    if (this.base) drawMesh(this.base);
    if (extra?.onGround) {
      // The ground first, then what is laid on it, then the buildings over that.
      let low = Infinity;
      let high = -Infinity;
      for (const t of tiles) {
        if (!t.gpu) continue;
        drawMesh(t.gpu as GpuMesh, 1);
        const r = t.tile.heightRange;
        low = Math.min(low, (r?.[0] ?? 0) - sagOf(t.z));
        high = Math.max(high, r?.[1] ?? 0);
      }
      gl.bindVertexArray(null);
      extra.onGround(Number.isFinite(low) ? low - 30 : -14_000, Number.isFinite(high) ? high + 30 : 14_000);
      gl.useProgram(this.tileProg);
      for (const t of tiles) if (t.gpu) drawMesh(t.gpu as GpuMesh, 2);
    } else for (const t of tiles) if (t.gpu) drawMesh(t.gpu as GpuMesh);
    gl.bindVertexArray(null);
    extra?.onScene?.();

    if (heat && this.heatBuf && this.heatCount) {
      this.ensureAccum(w, h);
      const acc = this.accum!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, acc.fb);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.heatProg);
      const hu = (n: string) => this.u[`h.${n}`];
      const split = (v: number) => {
        const hi = Math.fround(v);
        return [hi, Math.fround(v - hi)];
      };
      const [ex, exl] = split(f.eye[0]);
      const [ey, eyl] = split(f.eye[1]);
      const [ez, ezl] = split(f.eye[2]);
      gl.uniform3f(hu('uEyeHi'), ex, ey, ez);
      gl.uniform3f(hu('uEyeLo'), exl, eyl, ezl);
      const R = f.rotation;
      gl.uniformMatrix3fv(hu('uRot'), false, new Float32Array([R[0], R[1], R[2], R[4], R[5], R[6], R[8], R[9], R[10]]));
      gl.uniformMatrix4fv(hu('uProj'), false, f.proj);
      gl.uniform1f(hu('uRadius'), heat.radius);
      gl.uniform1f(hu('uPixelScale'), f.pixelScale);
      gl.uniform1f(hu('uMinPx'), MIN_PX);
      // An 8-bit target holds only 0..1: the sums are kept a quarter as large there and the composite multiplies back.
      gl.uniform1f(hu('uScale'), heat.scale * (this.floatHeat ? 1 : 0.25));
      gl.bindVertexArray(this.heatVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.heatCount);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.compProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, acc.tex);
      gl.uniform1i(this.u['c.uAccum'], 0);
      gl.uniform1f(this.u['c.uOpacity'], heat.opacity);
      gl.uniform1f(this.u['c.uGain'], heat.gain * (this.floatHeat ? 1 : 4));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    }
    return { tiles: tiles.length, triangles, uploads, heatPoints: heat ? this.heatCount : 0 };
  }

  dispose(): void {
    const gl = this.gl;
    if (this.base) {
      gl.deleteVertexArray(this.base.vao);
      for (const b of this.base.buffers) gl.deleteBuffer(b);
    }
    this.setHeat(null);
    if (this.cornerBuf) gl.deleteBuffer(this.cornerBuf);
    if (this.heatVao) gl.deleteVertexArray(this.heatVao);
    if (this.accum) {
      gl.deleteFramebuffer(this.accum.fb);
      gl.deleteTexture(this.accum.tex);
    }
    gl.deleteProgram(this.tileProg);
    gl.deleteProgram(this.heatProg);
    gl.deleteProgram(this.compProg);
    this.sky.dispose();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
