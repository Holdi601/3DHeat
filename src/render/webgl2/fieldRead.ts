/**
 * Values of a float target read back while the picture goes on.
 *
 * The exposure meters the heat after every filter, load and stop of the camera. Read whole, that was
 * a copy of up to 30 MB on the main thread, and asking the context for errors around it waited for
 * everything queued before: together a third of the longest frame of a new filter on a big load.
 * Here the target is first drawn down to the few thousand texels asked for, on the graphics card, only those are
 * fetched, and nothing is asked of the context until its fence has passed.
 */
export class FieldReader {
  /** A read is under way: there is one buffer. */
  private reading = false;
  private pbo: WebGLBuffer | null = null;
  private pboBytes = 0;
  private small: WebGLTexture | null = null;
  private smallFbo: WebGLFramebuffer | null = null;
  private smallW = 0;
  private smallH = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    /** Whether 32-bit float targets can be drawn to; half floats otherwise. */
    private readonly f32: boolean,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /**
   * RGBA of at most `maxTexels` texels on an even grid over the target, or of every texel with Infinity;
   * null while another read is under way or when the context is lost.
   */
  async read(fbo: WebGLFramebuffer, w: number, h: number, maxTexels: number): Promise<{ data: Float32Array; w: number; h: number } | null> {
    if (this.reading || w <= 0 || h <= 0) return null;
    const gl = this.gl;
    const size = gridSize(w, h, maxTexels);
    const bytes = size.w * size.h * 16;
    let from = fbo;
    if (size.w < w || size.h < h) {
      from = this.shrinkTo(size.w, size.h);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, from);
      // A blit keeps to the scissor box, which a read does not.
      gl.disable(gl.SCISSOR_TEST);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, size.w, size.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, from);
    this.pbo ??= gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    if (this.pboBytes < bytes) {
      gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
      this.pboBytes = bytes;
    }
    // RGBA as floats: what every float target can be read as, so the format need not be asked for.
    gl.readPixels(0, 0, size.w, size.h, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) return null;
    gl.flush();

    this.reading = true;
    try {
      for (;;) {
        const state = gl.clientWaitSync(sync, 0, 0);
        if (state === gl.ALREADY_SIGNALED || state === gl.CONDITION_SATISFIED) break;
        if (state === gl.WAIT_FAILED || gl.isContextLost()) return null;
        await this.wait(4);
      }
      const data = new Float32Array(size.w * size.h * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      return { data, w: size.w, h: size.h };
    } finally {
      gl.deleteSync(sync);
      this.reading = false;
    }
  }

  private shrinkTo(w: number, h: number): WebGLFramebuffer {
    const gl = this.gl;
    if (this.smallFbo && w <= this.smallW && h <= this.smallH) return this.smallFbo;
    if (this.small) gl.deleteTexture(this.small);
    this.smallFbo ??= gl.createFramebuffer();
    this.smallW = Math.max(w, this.smallW);
    this.smallH = Math.max(h, this.smallH);
    this.small = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.small);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.f32 ? gl.RGBA32F : gl.RGBA16F, this.smallW, this.smallH);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.smallFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.small, 0);
    return this.smallFbo!;
  }
}

/** The even grid over `w` x `h` texels with at most `max` points: the same step both ways. */
export function gridSize(w: number, h: number, max: number): { w: number; h: number } {
  if (w * h <= max) return { w, h };
  const step = Math.sqrt((w * h) / Math.max(1, max));
  const gh = Math.max(1, Math.floor(h / step));
  // A target a texel or two wide does not shrink that way: the other side takes the whole share.
  const gw = Math.max(1, Math.min(w, Math.floor(w / step), Math.floor(max / gh)));
  return { w: gw, h: Math.max(1, Math.min(gh, Math.floor(max / gw))) };
}
