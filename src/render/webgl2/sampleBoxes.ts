import { BOX_WORDS, type SampleBoxes } from '../sampleBoxes';

interface Held {
  buf: WebGLBuffer;
  /** The cubes' and the look lines' arrays, and the box each starts at now. */
  vaos: [WebGLVertexArrayObject, WebGLVertexArrayObject];
  at: [number, number];
}

/** What a vertex array of the cubes (0) or the look lines (1) needs beside the boxes: its own corners bound. */
export type BindCorners = (kind: 0 | 1) => void;

/** The raw samples' boxes on the card, a buffer a block (`render/sampleBoxes.ts`). */
export class GlSampleBoxes {
  private held = new Map<number, Held>();

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly corners: BindCorners,
  ) {}

  /** What came since the last frame goes up, what is over goes. */
  upload(s: SampleBoxes): void {
    const gl = this.gl;
    for (const id of s.takeGone()) this.free(id);
    for (const { block } of s.draws) {
      if (!block.data) continue;
      const buf = gl.createBuffer();
      const cube = gl.createVertexArray();
      const look = gl.createVertexArray();
      if (!buf || !cube || !look) return;
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, block.data, gl.STATIC_DRAW);
      const h: Held = { buf, vaos: [cube, look], at: [0, 0] };
      for (const kind of [0, 1] as const) {
        gl.bindVertexArray(h.vaos[kind]);
        this.corners(kind);
        this.point(h, kind, 0);
      }
      gl.bindVertexArray(null);
      this.held.set(block.id, h);
      s.took(block);
    }
  }

  /** `draw` once a block with its arrays bound. */
  each(s: SampleBoxes, kind: 0 | 1, draw: (count: number) => void): void {
    for (const d of s.draws) {
      const h = this.held.get(d.block.id);
      if (!h) continue;
      this.gl.bindVertexArray(h.vaos[kind]);
      // No first instance in WebGL2: a window that starts within a block points its arrays there.
      if (h.at[kind] !== d.first) this.point(h, kind, d.first);
      draw(d.count);
    }
    this.gl.bindVertexArray(null);
  }

  private point(h: Held, kind: 0 | 1, first: number): void {
    const gl = this.gl;
    const a = 2 - kind;
    const stride = BOX_WORDS * 4;
    const o = first * stride;
    gl.bindBuffer(gl.ARRAY_BUFFER, h.buf);
    gl.vertexAttribPointer(a, 3, gl.FLOAT, false, stride, o);
    gl.vertexAttribPointer(a + 1, 4, gl.UNSIGNED_BYTE, true, stride, o + 12);
    gl.vertexAttribPointer(a + 2, 2, gl.FLOAT, false, stride, o + 16);
    for (let k = a; k < a + 3; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribDivisor(k, 1);
    }
    h.at[kind] = first;
  }

  private free(id: number): void {
    const h = this.held.get(id);
    if (!h) return;
    this.gl.deleteBuffer(h.buf);
    for (const v of h.vaos) this.gl.deleteVertexArray(v);
    this.held.delete(id);
  }

  dispose(): void {
    for (const id of [...this.held.keys()]) this.free(id);
  }
}
