import { frustumPlanes } from '../worldTiles';
import { PLANT_FLOATS, PLANT_SPAN, PLANT_UPLOAD_BYTES, PlantPlan, plantPixels, plantShapes, samePlantGeometry, type LevelPlants } from '../plants';
import type { FrameParams } from '../types';
import { compileProgram, UniformCache } from './glutil';
import { PlantHides } from '../plantHides';
import { EDGE_SPAN, PlantEdgeFeed, type PlantEdges } from '../plantEdges';
import { MESH_FS, PEEL_FS, PEEL_PLANT_VS, PLANT_VS, WIRE_FS, WIRE_PLANT_VS } from './shaders';

/** Which of a draw's indices: a plant's all, a structure's solid ones (faces, seal, peel), or its glass. */
export type GlPlantIndices = 'all' | 'solid' | 'glass';

/**
 * A level's plants and placed models on WebGL2 (`../plants.ts`); the WebGPU renderer's `plants.ts` does the same. The
 * shapes in one vertex, colour, UV, tile and index buffer, the trees in one instance buffer written a slice a frame
 * when the level arrives, then per frame the patches in view (`PlantPlan`) as instanced draws. WebGL2 has no first
 * instance, so each draw points the tree attributes at its run. `prog` takes the level mesh's uniforms (`MESH_FS`):
 * the plants, and the kinds drawn as structures in each structure pass (faces, glass, depth seal, structure depth);
 * `peel` the peeled layers' (`PEEL_FS`). The caller sets their uniforms and binds the atlas.
 */
export class GlPlants {
  readonly prog: WebGLProgram;
  readonly u: UniformCache;
  readonly peel: { prog: WebGLProgram; u: UniformCache };
  /** The structures' edge lines (`plantEdges.ts`), with the wire's uniforms (`WIRE_FS`). */
  readonly wire: { prog: WebGLProgram; u: UniformCache };
  private readonly feed = new PlantEdgeFeed();
  private edges: PlantEdges | null = null;
  private edgesWritten = 0;
  private readonly hides = new PlantHides();
  private readonly edgeBuf: WebGLBuffer;
  private readonly edgeVao: WebGLVertexArrayObject;
  private readonly vao: WebGLVertexArrayObject;
  private readonly shapeBuf: WebGLBuffer;
  private readonly colourBuf: WebGLBuffer;
  private readonly uvBuf: WebGLBuffer;
  private readonly tileBuf: WebGLBuffer;
  private readonly indexBuf: WebGLBuffer;
  private readonly treeBuf: WebGLBuffer;
  private plants: LevelPlants | null = null;
  private spans: Uint32Array = new Uint32Array(0);
  private kindAt: Uint32Array = new Uint32Array(0);
  /** Instance bytes written so far; the plants are drawn once all are. */
  private written = 0;
  private readonly planner = new PlantPlan();
  private readonly planes = new Float32Array(20);
  private hasUvs = false;
  private hasTiles = false;
  /** The plants' own tile table (`LevelPlants.tileRects`), made by the renderer; null without. */
  tileTex: WebGLTexture | null = null;
  bytes = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly makeTileTable: (rects: Float32Array) => WebGLTexture | null,
  ) {
    this.prog = compileProgram(gl, PLANT_VS, MESH_FS, 'plants');
    this.u = new UniformCache(gl, this.prog);
    const peel = compileProgram(gl, PEEL_PLANT_VS, PEEL_FS, 'plants peel');
    this.peel = { prog: peel, u: new UniformCache(gl, peel) };
    const wire = compileProgram(gl, WIRE_PLANT_VS, WIRE_FS, 'plants wire');
    this.wire = { prog: wire, u: new UniformCache(gl, wire) };
    this.edgeBuf = gl.createBuffer()!;
    this.edgeVao = gl.createVertexArray()!;
    this.vao = gl.createVertexArray()!;
    this.shapeBuf = gl.createBuffer()!;
    this.colourBuf = gl.createBuffer()!;
    this.uvBuf = gl.createBuffer()!;
    this.tileBuf = gl.createBuffer()!;
    this.indexBuf = gl.createBuffer()!;
    this.treeBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colourBuf);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 12, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tileBuf);
    // As floats, as the level mesh's (`MESH_VS`): Direct3D has no vertex format reading an integer as a float.
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 4, 0);
    for (const l of [5, 6, 7]) {
      gl.enableVertexAttribArray(l);
      gl.vertexAttribDivisor(l, 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.bindVertexArray(this.edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    for (const l of [5, 6, 7]) {
      gl.enableVertexAttribArray(l);
      gl.vertexAttribDivisor(l, 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** The level's plants (or none): the shapes at once, the trees' buffer made empty and filled by `pump`. */
  set(plants: LevelPlants | null): void {
    if (plants === this.plants) return;
    const gl = this.gl;
    this.plants = plants;
    this.written = 0;
    this.bytes = 0;
    this.feed.reset();
    this.hides.reset();
    if (this.edges) {
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, 4, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }
    this.edges = null;
    this.edgesWritten = 0;
    if (this.tileTex) gl.deleteTexture(this.tileTex);
    this.tileTex = null;
    if (!plants || !plants.count) {
      this.plants = null;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
      gl.bufferData(gl.ARRAY_BUFFER, 4, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return;
    }
    const s = plantShapes(plants);
    this.spans = s.spans;
    this.kindAt = s.kindAt;
    this.hasUvs = !!s.uvs;
    this.hasTiles = !!s.tiles && !!plants.tileRects;
    gl.bindVertexArray(null);
    const fill = (buf: WebGLBuffer, data: ArrayBufferView) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    };
    fill(this.shapeBuf, s.vertices);
    fill(this.colourBuf, s.colours);
    // Without a texture next to nothing: the attributes are left off and read their constants (`draw`).
    fill(this.uvBuf, s.uvs ?? new Float32Array(2));
    fill(this.tileBuf, this.hasTiles && s.tiles ? new Float32Array(s.tiles) : new Float32Array(1));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, s.indices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, plants.instances.byteLength, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(this.vao);
    for (const [loc, on] of [
      [3, this.hasUvs],
      [4, this.hasTiles],
    ] as const) {
      if (on) gl.enableVertexAttribArray(loc);
      else gl.disableVertexAttribArray(loc);
    }
    gl.bindVertexArray(null);
    if (this.hasTiles) this.tileTex = this.makeTileTable(plants.tileRects!);
    this.bytes = plants.instances.byteLength + s.vertices.byteLength + s.colours.byteLength + s.indices.byteLength + (s.uvs?.byteLength ?? 0) + (this.hasTiles ? (s.tiles?.byteLength ?? 0) : 0);
  }

  /**
   * The same shapes and trees drawn from another atlas (`setLevelTextures`): only the tiles' places are made anew, at
   * the moment its texture takes the old one's place. Or with others of them hidden (`setLevelPlants`): `pump` writes that.
   */
  retile(plants: LevelPlants | null | undefined): void {
    if (!this.plants || !plants || plants === this.plants || !samePlantGeometry(this.plants, plants)) return;
    const had = this.plants.tileRects;
    this.plants = plants;
    if (!this.hasTiles || !plants.tileRects || plants.tileRects === had) return;
    if (this.tileTex) this.gl.deleteTexture(this.tileTex);
    this.tileTex = this.makeTileTable(plants.tileRects);
  }

  /** Whether a shape has UVs (the level's atlas then means something to them). */
  get textured(): boolean {
    return !!this.plants && this.hasUvs;
  }

  /** The edge lines are shown this frame: built the first time, then written a slice a frame (as WebGPU's `wantEdges`). */
  wantEdges(): void {
    if (!this.plants || !this.structures) return;
    const gl = this.gl;
    // No VAO current, or the upload would replace that VAO's element buffer.
    if (!this.edges) {
      const e = this.feed.want(this.plants);
      if (!e || !e.indices.length) return;
      this.edges = e;
      this.bytes += e.indices.byteLength;
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, e.indices.byteLength, gl.STATIC_DRAW);
    }
    const all = this.edges.indices;
    if (this.edgesWritten < all.byteLength) {
      const n = Math.min(PLANT_UPLOAD_BYTES, all.byteLength - this.edgesWritten);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, this.edgesWritten, all, this.edgesWritten / 4, n / 4);
      this.edgesWritten += n;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  }

  /** Whether edge lines asked for are still being built or written (another frame is wanted). */
  get edgesPending(): boolean {
    return this.feed.building || (!!this.edges && this.edgesWritten < this.edges.indices.byteLength);
  }

  /** The edges of `plan`'s structure draws, each of the shape drawn, with `wire` in use and its uniforms set. */
  drawEdges(plan: PlantPlan): void {
    if (!this.edges || this.edgesPending) return;
    const gl = this.gl;
    const stride = PLANT_FLOATS * 4;
    gl.bindVertexArray(this.edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    const l = plan.list;
    for (let i = plan.split; i < plan.draws; i++) {
      const o = (this.kindAt[l[i * 4]] + l[i * 4 + 1]) * EDGE_SPAN;
      const count = this.edges.spans[o + 1];
      if (!count) continue;
      const at = l[i * 4 + 2] * stride;
      for (let r = 0; r < 3; r++) gl.vertexAttribPointer(5 + r, 4, gl.FLOAT, false, stride, at + r * 16);
      gl.drawElementsInstanced(gl.LINES, count, gl.UNSIGNED_INT, this.edges.spans[o] * 4, l[i * 4 + 3]);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(null);
  }

  /** Whether some kind is drawn as a structure. */
  get structures(): boolean {
    return !!this.plants && this.plants.firstStructure < this.plants.kinds.length;
  }

  /** Whether trees are still to be written (another frame is wanted). */
  get pending(): boolean {
    return !!this.plants && this.written < this.plants.instances.byteLength;
  }

  /** Writes the next slice of the trees, `PLANT_UPLOAD_BYTES` at most; once all are there, what of them is hidden. */
  pump(): void {
    const p = this.plants;
    if (!p) return;
    const gl = this.gl;
    if (this.written >= p.instances.byteLength) {
      const put = (target: number, buf: WebGLBuffer, at: number, data: ArrayBufferView) => {
        // No VAO current, or the write would go to (and stay with) that VAO's element buffer.
        gl.bindVertexArray(null);
        gl.bindBuffer(target, buf);
        gl.bufferSubData(target, at, data);
        gl.bindBuffer(target, null);
      };
      this.hides.apply(p, this.edgesPending ? null : this.edges, {
        tree: (i, rows) => put(gl.ARRAY_BUFFER, this.treeBuf, i * PLANT_FLOATS * 4, rows),
        indices: (first, data) => put(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf, first * 4, data),
        edges: (first, data) => put(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf, first * 4, data),
      });
      return;
    }
    const n = Math.min(PLANT_UPLOAD_BYTES, p.instances.byteLength - this.written);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, this.written, p.instances, this.written / 4, n / 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.written += n;
  }

  /** This frame's runs (the kinds drawn as plants and those drawn as structures, as wanted), or null. */
  plan(params: FrameParams, bias = 1, want: { plants: boolean; structures: boolean } = { plants: true, structures: true }): PlantPlan | null {
    const p = this.plants;
    if (!p || this.pending) return null;
    frustumPlanes(params.viewProj, this.planes);
    this.planner.plan(p, this.planes, { camera: params.cameraPos, ...plantPixels(params.proj, params.height, params.perspective), bias, ...want });
    return this.planner.draws ? this.planner : null;
  }

  /** Whether any of `plan`'s structure draws has glass (`PlantShape.glass`). */
  anyGlass(plan: PlantPlan): boolean {
    const l = plan.list;
    for (let i = plan.split; i < plan.draws; i++) if (this.spans[(this.kindAt[l[i * 4]] + l[i * 4 + 1]) * PLANT_SPAN + 2] > 0) return true;
    return false;
  }

  /** Draws `plan`'s draws `from` to `to`, `which` of their indices, with a program in use and its uniforms set. */
  draw(plan: PlantPlan, from: number, to: number, which: GlPlantIndices = 'all'): void {
    if (from >= to) return;
    const gl = this.gl;
    const stride = PLANT_FLOATS * 4;
    gl.bindVertexArray(this.vao);
    // A level whose shapes have no texture: the UV and tile constants of an untextured vertex (generic attribute
    // values are context state, not the VAO's).
    if (!this.hasUvs) gl.vertexAttrib2f(3, -1, -1);
    if (!this.hasTiles) gl.vertexAttrib1f(4, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    const l = plan.list;
    for (let i = from; i < to; i++) {
      const o = (this.kindAt[l[i * 4]] + l[i * 4 + 1]) * PLANT_SPAN;
      const solid = this.spans[o + 1];
      const glass = this.spans[o + 2];
      const first = which === 'glass' ? this.spans[o] + solid : this.spans[o];
      const count = which === 'all' ? solid + glass : which === 'solid' ? solid : glass;
      if (count <= 0) continue;
      const at = l[i * 4 + 2] * stride;
      gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, at);
      gl.vertexAttribPointer(6, 4, gl.FLOAT, false, stride, at + 16);
      gl.vertexAttribPointer(7, 4, gl.FLOAT, false, stride, at + 32);
      gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * 4, l[i * 4 + 3]);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    for (const b of [this.shapeBuf, this.colourBuf, this.uvBuf, this.tileBuf, this.indexBuf, this.treeBuf, this.edgeBuf]) gl.deleteBuffer(b);
    gl.deleteVertexArray(this.edgeVao);
    gl.deleteProgram(this.wire.prog);
    if (this.tileTex) gl.deleteTexture(this.tileTex);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.prog);
    gl.deleteProgram(this.peel.prog);
  }
}
