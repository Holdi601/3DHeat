/**
 * Where a frame is copied to be read back (`captureFrame`): a picture of the view's size and the buffer it is read
 * from. Made again whenever the view's width or height changed. By the width alone, a view that only grew or shrank in
 * height (the time bar taking another line) copied past the picture's edge: the frame was refused whole and the
 * screenshot was empty.
 */
export class CaptureTarget {
  texture: GPUTexture | null = null;
  buffer: GPUBuffer | null = null;
  /** The size the picture was taken at: the view may have another one by the time it is read. */
  width = 0;
  height = 0;
  /** Bytes a row: a multiple of 256, as a texture-to-buffer copy takes it. */
  stride = 0;

  constructor(
    private readonly device: GPUDevice,
    private readonly format: GPUTextureFormat,
  ) {}

  ensure(width: number, height: number): void {
    if (this.texture && this.width === width && this.height === height) return;
    this.destroy();
    this.width = width;
    this.height = height;
    this.stride = Math.ceil((width * 4) / 256) * 256;
    this.texture = this.device.createTexture({
      label: 'capture',
      size: [width, height],
      format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.buffer = this.device.createBuffer({
      label: 'capture readback',
      size: this.stride * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
  }

  destroy(): void {
    this.texture?.destroy();
    this.buffer?.destroy();
    this.texture = null;
    this.buffer = null;
  }
}
