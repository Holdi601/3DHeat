/**
 * The page's half of the globe in the desktop app's native viewport: which tile
 * has which number there, what is sent when, and the frame.
 *
 * It has the methods the view calls on the WebGL renderer (`GlobeGl`), so the
 * tiles' store (`../tiles.ts`) does not know which of the two draws. Not in use
 * yet: the viewport draws the earth and the heat, not the layers on it
 * (docs/globe.md, stage 5).
 */

import type { CameraFrame } from '../camera';
import type { Ellipsoid } from '../geodesy';
import type { DrawStats, GlobeExtras, HeatSettings } from '../gl';
import { baseMesh } from '../groundLook';
import type { Entry } from '../tiles';
import type { PacketWriter } from '../../render/native/framePacket';
import { clearMessage, heatMessages, tileMessage, weightMessages, writeGlobe, type TileOut } from './globePacket';

/** Bytes of tiles sent in one frame at most (one larger tile still goes alone), as the WebGL renderer takes them. */
const SEND_BYTES = 6 * 1024 * 1024;
const NONE = new Uint32Array(0);

/** A bitmap's pixels, through a canvas of its own. */
export function pixelsOf(image: ImageBitmap): NonNullable<TileOut['image']> {
  const c = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!;
  c.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, rgba: c.getImageData(0, 0, image.width, image.height).data };
}

export class NativeGlobe {
  private nextId = 1;
  private base: number | null = null;
  private gone: number[] = [];
  /** Messages still to go: the heat in slices, one a frame, so a big heat never holds one up. */
  private queue: Array<Iterator<Uint8Array<ArrayBuffer>>> = [];
  private points = 0;
  gpuBytes = 0;

  constructor(
    private readonly send: (message: Uint8Array<ArrayBuffer>) => void,
    private readonly pixels: (image: ImageBitmap) => TileOut['image'] = pixelsOf,
  ) {}

  makeBase(el: Ellipsoid): void {
    const m = baseMesh(el);
    this.base = this.nextId++;
    this.send(tileMessage(this.base, { vertices: m.vertices, colours: m.colours, uvs: null, ground: m.indices, water: NONE, structure: NONE, centre: [0, 0, 0], image: null }));
  }

  /** Sends arrived tiles within this frame's byte budget; the rest wait for the next frame. */
  uploadSome(arrived: Entry[], adopt: (e: Entry) => Entry | null): number {
    let bytes = 0;
    let n = 0;
    while (arrived.length && (n === 0 || bytes + arrived[0].bytes <= SEND_BYTES)) {
      const e = arrived.shift()!;
      const t = e.tile;
      const m = t.mesh;
      const id = this.nextId++;
      this.send(tileMessage(id, { vertices: m.vertices, colours: m.colours, uvs: t.uvs, ground: m.indices, water: m.waterIndices, structure: m.structureIndices, centre: t.centre ?? [0, 0, 0], image: t.image && this.pixels(t.image) }));
      t.image?.close();
      t.image = null;
      e.gpu = id;
      this.gpuBytes += e.bytes;
      const old = adopt(e);
      if (old) this.free(old);
      bytes += e.bytes;
      n++;
    }
    return n;
  }

  /** Let go with the next frame, not before: the picture shown may still need it. */
  free(e: Entry): void {
    if (e.gpu === null) return;
    this.gone.push(e.gpu as number);
    this.gpuBytes = Math.max(0, this.gpuBytes - e.bytes);
    e.gpu = null;
  }

  setHeat(packed: Float32Array | null): void {
    this.points = (packed?.length ?? 0) / 7;
    // New points come with their own weights: whatever was on its way for the old ones is of no use.
    this.queue = [heatMessages(packed)];
  }

  setHeatWeights(w: Float32Array | null): void {
    if (w && w.length !== this.points) return;
    this.queue.push(weightMessages(w));
  }

  /** The next slice of the heat; true while there is more. */
  pumpHeat(): boolean {
    while (this.queue.length) {
      const next = this.queue[0].next();
      if (!next.done) {
        this.send(next.value);
        return true;
      }
      this.queue.shift();
    }
    return false;
  }

  /** The frame into a packet already begun; `at`: where the view sits in the window, device pixels. */
  draw(w: PacketWriter, f: CameraFrame, at: { x: number; y: number }, tiles: Entry[], heat: HeatSettings | null, uploads: number, look: Pick<GlobeExtras, 'dark' | 'quiet' | 'atmosphere'>): DrawStats {
    const ids = tiles.filter((t) => t.gpu !== null).map((t) => t.gpu as number);
    if (this.base !== null) ids.unshift(this.base);
    writeGlobe(w, { frame: f, x: at.x, y: at.y, tiles: ids, gone: this.gone, heat: heat && this.points ? heat : null, look });
    this.gone = [];
    return { tiles: tiles.length, triangles: 0, uploads, heatPoints: heat ? this.points : 0 };
  }

  dispose(): void {
    this.queue = [];
    this.send(clearMessage());
  }
}
