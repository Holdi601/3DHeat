import { frustumPlanes } from '../worldTiles';
import { layoutBytes, PLANT_FLOATS, PLANT_FRAME_BYTES, PLANT_FRAME_MS, PLANT_SPAN, PLANT_UPLOAD_BYTES, plantLayout, PlantPlan, plantPixels, plantShapeSteps, samePlantGeometry, slabCorners, slabOfIndex, type LevelPlants, type PlantLayout, type PlantSlab } from '../plants';
import type { FrameParams } from '../types';
import { compileProgram, UniformCache } from './glutil';
import { PlantHides } from '../plantHides';
import { EDGE_SPAN, PlantEdgeFeed, type PlantEdges } from '../plantEdges';
import { MESH_FS, PEEL_FS, PEEL_PLANT_VS, PLANT_VS, WIRE_FS, WIRE_PLANT_VS } from './shaders';

/** Which of a draw's indices: a plant's all, a structure's solid ones (faces, seal, peel), or its glass. */
export type GlPlantIndices = 'all' | 'solid' | 'glass';

/** One slab of the shapes (`PlantSlab`): its buffers, and the vertex arrays its triangles and its edge lines draw with. */
interface GlSlab {
  vao: WebGLVertexArrayObject;
  edgeVao: WebGLVertexArrayObject;
  shape: WebGLBuffer;
  colour: WebGLBuffer;
  uv: WebGLBuffer | null;
  tile: WebGLBuffer | null;
  index: WebGLBuffer;
  indices: number;
}

/**
 * A level's plants and placed models on WebGL2 (`../plants.ts`); the WebGPU renderer's `plants.ts` does the same. The
 * shapes in vertex, colour, UV, tile and index buffers, a set a slab (`PlantSlab`), the trees in one instance buffer, all
 * written a slice a frame when the level arrives, then per frame the patches in view (`PlantPlan`) as instanced draws. WebGL2 has no first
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
  private readonly treeBuf: WebGLBuffer;
  private plants: LevelPlants | null = null;
  private layout: PlantLayout | null = null;
  private slabs: GlSlab[] = [];
  /** The shapes still to be written (`plantShapeSteps`); null once all are. */
  private steps: Generator<number, void, void> | null = null;
  /** Slabs drawn once already (`touch`). */
  private touched = 0;
  /** Instance bytes written so far; the plants are drawn once all are, and the shapes too. */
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
    const [prog, peel, wire] = GlPlants.warm(gl);
    this.prog = prog;
    this.u = new UniformCache(gl, this.prog);
    this.peel = { prog: peel, u: new UniformCache(gl, peel) };
    this.wire = { prog: wire, u: new UniformCache(gl, wire) };
    this.edgeBuf = gl.createBuffer()!;
    this.treeBuf = gl.createBuffer()!;
  }

  /** The programs; started when the renderer is made (`warmPrograms`), so that a level's arrival does not wait for them. */
  static warm(gl: WebGL2RenderingContext): [WebGLProgram, WebGLProgram, WebGLProgram] {
    return [compileProgram(gl, PLANT_VS, MESH_FS, 'plants'), compileProgram(gl, PEEL_PLANT_VS, PEEL_FS, 'plants peel'), compileProgram(gl, WIRE_PLANT_VS, WIRE_FS, 'plants wire')];
  }

  /** A slab's buffers, made empty, and its vertex arrays. */
  private makeSlab(s: PlantSlab): GlSlab {
    const gl = this.gl;
    gl.bindVertexArray(null);
    const buffer = (target: number, bytes: number) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(target, b);
      gl.bufferData(target, Math.max(4, bytes), gl.STATIC_DRAW);
      return b;
    };
    const shape = buffer(gl.ARRAY_BUFFER, s.corners * 24);
    const colour = buffer(gl.ARRAY_BUFFER, s.corners * 12);
    const uv = this.hasUvs ? buffer(gl.ARRAY_BUFFER, s.corners * 8) : null;
    const tile = this.hasTiles ? buffer(gl.ARRAY_BUFFER, s.corners * 4) : null;
    const index = buffer(gl.ELEMENT_ARRAY_BUFFER, s.indices * 4);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const attribute = (loc: number, buf: WebGLBuffer | null, size: number, stride: number, at: number) => {
      // Without a texture the attribute is left off and reads its constant (`draw`).
      if (!buf) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, at);
    };
    const trees = () => {
      for (const l of [5, 6, 7]) {
        gl.enableVertexAttribArray(l);
        gl.vertexAttribDivisor(l, 1);
      }
    };
    attribute(0, shape, 3, 24, 0);
    attribute(1, shape, 3, 24, 12);
    attribute(2, colour, 3, 12, 0);
    attribute(3, uv, 2, 8, 0);
    // As floats, as the level mesh's (`MESH_VS`): Direct3D has no vertex format reading an integer as a float.
    attribute(4, tile, 1, 4, 0);
    trees();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    const edgeVao = gl.createVertexArray()!;
    gl.bindVertexArray(edgeVao);
    attribute(0, shape, 3, 24, 0);
    trees();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { vao, edgeVao, shape, colour, uv, tile, index, indices: s.indices };
  }

  private freeSlabs(): void {
    for (const s of this.slabs) {
      this.gl.deleteVertexArray(s.vao);
      this.gl.deleteVertexArray(s.edgeVao);
      for (const b of [s.shape, s.colour, s.uv, s.tile, s.index]) if (b) this.gl.deleteBuffer(b);
    }
    this.slabs = [];
    this.layout = null;
    this.steps = null;
    this.touched = 0;
  }

  /** The level's plants (or none): nothing written yet, `pump` does that over the next frames. */
  set(plants: LevelPlants | null): void {
    if (plants === this.plants) return;
    const gl = this.gl;
    this.freeSlabs();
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
    const l = (this.layout = plantLayout(plants));
    this.hasUvs = l.uvs;
    this.hasTiles = l.tiles && !!plants.tileRects;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, plants.instances.byteLength, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    if (this.hasTiles) this.tileTex = this.makeTileTable(plants.tileRects!);
    this.bytes = plants.instances.byteLength + layoutBytes(l, this.hasTiles);
    const put = (target: number, buf: WebGLBuffer | null, at: number, data: ArrayBufferView | null) => {
      if (!buf || !data) return;
      // No VAO current, or the write would go to (and stay with) that VAO's element buffer.
      gl.bindVertexArray(null);
      gl.bindBuffer(target, buf);
      gl.bufferSubData(target, at, data);
      gl.bindBuffer(target, null);
    };
    this.steps = plantShapeSteps(l, {
      slab: (_, s) => this.slabs.push(this.makeSlab(s)),
      corners: (k, at, vertices, colours, uvs, tiles) => {
        const s = this.slabs[k];
        put(gl.ARRAY_BUFFER, s.shape, at * 24, vertices);
        put(gl.ARRAY_BUFFER, s.colour, at * 12, colours);
        put(gl.ARRAY_BUFFER, s.uv, at * 8, uvs);
        put(gl.ARRAY_BUFFER, s.tile, at * 4, s.tile && tiles ? Float32Array.from(tiles) : null);
      },
      indices: (k, at, data) => put(gl.ELEMENT_ARRAY_BUFFER, this.slabs[k].index, at * 4, data),
    });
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
      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, this.edgesWritten, slabCorners(this.layout!, all.subarray(this.edgesWritten / 4, (this.edgesWritten + n) / 4)));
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
    const lay = this.layout;
    if (!lay || !this.edges || this.edgesPending) return;
    const gl = this.gl;
    const stride = PLANT_FLOATS * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    const l = plan.list;
    let slab = -1;
    for (let i = plan.split; i < plan.draws; i++) {
      const pair = lay.kindAt[l[i * 4]] + l[i * 4 + 1];
      const o = pair * EDGE_SPAN;
      const count = this.edges.spans[o + 1];
      if (!count) continue;
      if (lay.slabAt[pair] !== slab) gl.bindVertexArray(this.slabs[(slab = lay.slabAt[pair])].edgeVao);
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

  /** Whether trees or shapes are still to be written (another frame is wanted). */
  get pending(): boolean {
    return !!this.plants && (this.written < this.plants.instances.byteLength || !!this.steps);
  }

  /** Whether all is written but not every slab drawn once (`touch`). */
  get untouched(): boolean {
    return !!this.plants && !this.pending && this.touched < this.slabs.length;
  }

  /**
   * The next slab's first draw, one triangle, with a program in use that writes nothing: ANGLE copies a buffer to the
   * card whole at its first draw, and all of a big level's in one frame held the card for 200 ms and more.
   */
  touch(): void {
    const s = this.slabs[this.touched++];
    if (!s || !s.indices) return;
    const gl = this.gl;
    gl.bindVertexArray(s.vao);
    if (!this.hasUvs) gl.vertexAttrib2f(3, -1, -1);
    if (!this.hasTiles) gl.vertexAttrib1f(4, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    for (let r = 0; r < 3; r++) gl.vertexAttribPointer(5 + r, 4, gl.FLOAT, false, PLANT_FLOATS * 4, r * 16);
    gl.drawElementsInstanced(gl.TRIANGLES, 3, gl.UNSIGNED_INT, 0, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(null);
  }

  /** Writes the next of the trees, then of the shapes, for `PLANT_FRAME_MS`; once all are there, what of them is hidden. */
  pump(): void {
    const p = this.plants;
    if (!p) return;
    const gl = this.gl;
    if (!this.pending) {
      const l = this.layout!;
      const put = (target: number, buf: WebGLBuffer, at: number, data: ArrayBufferView) => {
        // No VAO current, or the write would go to (and stay with) that VAO's element buffer.
        gl.bindVertexArray(null);
        gl.bindBuffer(target, buf);
        gl.bufferSubData(target, at, data);
        gl.bindBuffer(target, null);
      };
      this.hides.apply(p, this.edgesPending ? null : this.edges, {
        tree: (i, rows) => put(gl.ARRAY_BUFFER, this.treeBuf, i * PLANT_FLOATS * 4, rows),
        indices: (first, data) => {
          const k = slabOfIndex(l, first);
          put(gl.ELEMENT_ARRAY_BUFFER, this.slabs[k].index, (first - l.slabs[k].index) * 4, slabCorners(l, data));
        },
        edges: (first, data) => put(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf, first * 4, slabCorners(l, data)),
      });
      return;
    }
    const until = performance.now() + PLANT_FRAME_MS;
    let left = PLANT_FRAME_BYTES;
    while (left > 0 && this.pending && performance.now() < until) {
      const n = Math.min(PLANT_UPLOAD_BYTES, p.instances.byteLength - this.written);
      if (n > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, this.written, p.instances, this.written / 4, n / 4);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        this.written += n;
        left -= n;
        continue;
      }
      const step = this.steps!.next();
      if (step.done) this.steps = null;
      else left -= step.value;
    }
  }

  /** This frame's runs (the kinds drawn as plants and those drawn as structures, as wanted), or null. */
  plan(params: FrameParams, bias = 1, want: { plants: boolean; structures: boolean } = { plants: true, structures: true }): PlantPlan | null {
    const p = this.plants;
    if (!p || this.pending || this.untouched) return null;
    frustumPlanes(params.viewProj, this.planes);
    this.planner.plan(p, this.planes, { camera: params.cameraPos, ...plantPixels(params.proj, params.height, params.perspective), bias, ...want });
    return this.planner.draws ? this.planner : null;
  }

  /** Whether any of `plan`'s structure draws has glass (`PlantShape.glass`). */
  anyGlass(plan: PlantPlan): boolean {
    const l = plan.list;
    const lay = this.layout;
    if (!lay) return false;
    for (let i = plan.split; i < plan.draws; i++) if (lay.spans[(lay.kindAt[l[i * 4]] + l[i * 4 + 1]) * PLANT_SPAN + 2] > 0) return true;
    return false;
  }

  /** Draws `plan`'s draws `from` to `to`, `which` of their indices, with a program in use and its uniforms set. */
  draw(plan: PlantPlan, from: number, to: number, which: GlPlantIndices = 'all'): void {
    const lay = this.layout;
    if (from >= to || !lay) return;
    const gl = this.gl;
    const stride = PLANT_FLOATS * 4;
    let slab = -1;
    // A level whose shapes have no texture: the UV and tile constants of an untextured vertex (generic attribute
    // values are context state, not the VAO's).
    if (!this.hasUvs) gl.vertexAttrib2f(3, -1, -1);
    if (!this.hasTiles) gl.vertexAttrib1f(4, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    const l = plan.list;
    for (let i = from; i < to; i++) {
      const pair = lay.kindAt[l[i * 4]] + l[i * 4 + 1];
      const o = pair * PLANT_SPAN;
      const solid = lay.spans[o + 1];
      const glass = lay.spans[o + 2];
      const count = which === 'all' ? solid + glass : which === 'solid' ? solid : glass;
      if (count <= 0) continue;
      if (lay.slabAt[pair] !== slab) gl.bindVertexArray(this.slabs[(slab = lay.slabAt[pair])].vao);
      const first = lay.spans[o] - lay.slabs[slab].index + (which === 'glass' ? solid : 0);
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
    this.freeSlabs();
    for (const b of [this.treeBuf, this.edgeBuf]) gl.deleteBuffer(b);
    gl.deleteProgram(this.wire.prog);
    if (this.tileTex) gl.deleteTexture(this.tileTex);
    gl.deleteProgram(this.prog);
    gl.deleteProgram(this.peel.prog);
  }
}
