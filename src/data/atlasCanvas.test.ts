import { afterEach, expect, it, vi } from 'vitest';
import { composeAtlas, composeSurface, readRawAtlas } from './atlas';
import type { RawImage } from './modelParse';

/**
 * The canvases a level's textures are drawn on hold as much as the finished atlas (256 MB for an 8k one, twice over
 * with the picture read from it): they go once read, not when the collector gets to them - the worker makes the mip
 * levels and the copy for the page meanwhile, the most a textured level's load holds.
 */
afterEach(() => vi.unstubAllGlobals());

it('lets the canvases go before the atlas is made of their pixels', async () => {
  const live: { width: number; height: number }[] = [];
  const pixels = () => live.reduce((n, c) => n + c.width * c.height, 0);
  let left = -1;
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {
      live.push(this);
    }
    getContext() {
      return {
        canvas: this,
        fillRect() {}, clearRect() {}, drawImage() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, putImageData() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(90) }),
      };
    }
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 64, height: 64, close() {} }));
  const RealBlob = Blob;
  vi.stubGlobal('Blob', class extends RealBlob {
    constructor(parts?: BlobPart[], o?: BlobPropertyBag) {
      super(parts, o);
      if (o?.type?.includes('3dheat-atlas')) left = pixels();
    }
  });
  const image = { mime: 'image/png', bytes: new Uint8Array(8), surface: { normalScale: 1, rough: 0.5, metal: 0 } } as unknown as RawImage;
  const plan = { width: 128, height: 128, cells: [{ x: 16, y: 16, width: 64, height: 64 }] };
  const atlas = await composeAtlas([image], plan, undefined, true);
  expect(left).toBe(0);
  expect((await readRawAtlas(atlas!, 4096))!.levels[0][0]).toBe(90);
  left = -1;
  expect(await composeSurface([image], plan)).not.toBeNull();
  expect(left).toBe(0);
});
