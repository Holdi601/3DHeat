/**
 * The race tab's cars from a version 2 car file, drawn by the GPU as figure
 * instances (`figures/instances.ts`): each level of detail is built once (in a
 * worker, `carLodWorker.ts`) and uploaded once, and a car on screen is a few
 * instances of it - the body, the tail lamps, the four wheels - so a frame
 * writes 16 floats a part, never the car's triangles.
 *
 * Which level a car is drawn at goes by how big it is on screen: the finest
 * from about 400 pixels long (a chase camera's view), coarser as it shrinks, at the sizes
 * the game itself switches at where the file gives the game's distances
 * (taken at a 60 degree view, 1080 pixels high), else halving the size at
 * each level. A car keeps its level until its size is a tenth past the
 * switch, so it does not flick between two.
 *
 * A level is shown only once all of it is on the GPU. Its meshes are asked
 * for ahead of their draw (`figures/residency.ts`): the renderer that draws
 * them puts a slice on the GPU each frame and says when each is there, while
 * the car stays at the level it had; so no frame waits on a finely made car
 * arriving, and no car is drawn with pieces still missing. A level nobody has
 * drawn for half a minute is let go, and built again when needed.
 *
 * Version 3 cars carry the game's images (`carSkin.ts`): levels drawn big
 * enough to show them (from about `SKIN_MIN_PX` long) carry their places in
 * the car's atlas, which every renderer puts on the GPU a slice a frame and
 * shares between all cars drawing the same images; smaller cars, and any car
 * until its atlas is there, are drawn in their materials' colours.
 */

import { InstanceBatches, newMesh, type FigureBatch, type FigureMesh } from '../figures/instances';
import { makeResident, meshResident } from '../figures/residency';
import { figureSkinReady } from '../render/figureSkins';
import type { SkinRef } from '../figures/skinLayout';
import type { CarPack, PackCar } from './carPack';
import { buildLod, lodTriangles, STRIDE, tyreGain, type CarLook, type LodMeshes } from './carLods';
import { carSkin, type CarSkinPlan } from './carSkin';
import type { LodReply, LodRequest } from './carLodWorker';
import type { Frame3, Rgb, Vec3 } from './geometry';

/** One car this frame: where its body and wheels are and in which colours. */
export interface CarDraw {
  /** The lap it is: its level of detail is kept from frame to frame. */
  key: string;
  pack: CarPack;
  car: PackCar;
  /** Its right drawn on the left (`LapMotion.wheelSide` -1). */
  mirror: boolean;
  /** The body: origin on the road under the car's middle, `f` and `u` unit. */
  body: Frame3;
  /** Each wheel at its hub, turned by the steering and rolled along. */
  wheels: Frame3[];
  scale: number;
  /** The lap's colour: the paint's when `look` is "laps". */
  paint: Rgb;
  brake: Rgb;
  /** Each tyre's temperature colour; null: the tyre as it is. */
  tyres: (Rgb | null)[];
  /** As the game draws the car (the default), or its paint in the lap's colour. */
  look?: CarLook;
}

/** How big a metre is on screen at a distance, in device pixels. */
export interface CarView {
  eye: ArrayLike<number>;
  pxPerMetre: (distance: number) => number;
}

/** The size on screen below which a level gives way to the next, when the file gives no distances. */
const FINEST_PX = 400;
/** The game's view the files' distances are for: 60 degrees, 1080 pixels high. */
const GAME_PX_PER_METRE_AT_1M = 1080 / (2 * Math.tan(Math.PI / 6));
const HYSTERESIS = 0.1;
/** A level not drawn for this many frames may have been dropped by the renderer (it frees after 600): asked for again first. */
const COLD_FRAMES = 300;
/** A level not drawn for this many frames is let go. */
const DROP_FRAMES = 1800;
/** Levels built at once. */
const IN_FLIGHT = 2;
/** A level used for cars at least this long on screen (device pixels) carries the car's images; smaller, its colours. */
export const SKIN_MIN_PX = 150;
const WHITE: Rgb = [1, 1, 1];

interface LodState {
  status: 'queued' | 'loading' | 'ready' | 'failed';
  body: FigureMesh[];
  lamps: FigureMesh[];
  decals: FigureMesh[];
  wheels: FigureMesh[][];
  /** Every mesh, in upload order; whether they were asked for, and whether all are on the GPU. */
  all: FigureMesh[];
  asked: boolean;
  resident: boolean;
  lastFrame: number;
  /** The car's atlas its meshes draw with, when the level shows the car's images. */
  skin?: SkinRef;
}

interface Request {
  state: LodState;
  pack: CarPack;
  car: PackCar;
  lod: number;
  mirror: boolean;
  look: CarLook;
}

/** Whether level `k` of a car is drawn big enough to show the car's images. */
export function skinnedLevel(car: Pick<PackCar, 'lods' | 'length'>, k: number): boolean {
  return k === 0 || lodThreshold(car, k - 1) >= SKIN_MIN_PX;
}

const EMPTY: FigureMesh[] = [];

export class RaceCars {
  private readonly batches = new InstanceBatches();
  private readonly states = new WeakMap<PackCar, Map<string, LodState>>();
  /** Every state, to let go of the unused ones. */
  private readonly live = new Set<{ car: PackCar; key: string; state: LodState }>();
  private readonly shown = new Map<string, number>();
  private readonly queue: Request[] = [];
  private inFlight = 0;
  private frameNo = 0;
  private worker: Worker | null | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, (r: LodReply) => void>();
  /** Cars whose data could not be read: drawn without a body (`glyph.ts`). */
  readonly failed = new WeakSet<PackCar>();
  /** Something is still being built or uploaded: the next frames must be drawn, not recomposited. */
  busy = false;
  /** A level became ready since the last frame. */
  private arrived = false;

  /** This frame's instances for `draws`; positions relative to `origin` (`FrameParams.viewProjRel`). */
  frame(draws: CarDraw[], view: CarView, origin: ArrayLike<number>): FigureBatch[] {
    this.frameNo++;
    this.batches.reset();
    let uploading = false;
    const seen = new Set<string>();
    for (const d of draws) {
      seen.add(d.key);
      const sizes = lodTriangles(d.car);
      if (!sizes.length) continue;
      const distance = Math.hypot(d.body.o[0] - view.eye[0], d.body.o[1] - view.eye[1], d.body.o[2] - view.eye[2]);
      const px = (d.car.length || 4.5) * d.scale * view.pxPerMetre(Math.max(distance, 0.01));
      const want = pickLod(d.car, px, this.shown.get(d.key));
      // The wanted level, and the coarsest as something to show while it comes.
      const target = this.state(d, want);
      const coarsest = this.state(d, sizes.length - 1);
      let show = -1;
      let shown: LodState | undefined;
      if (ready(target)) show = want;
      else {
        const before = this.shown.get(d.key);
        if (before !== undefined && ready(this.peek(d, before))) show = before;
        else if (before !== undefined && ready((shown = this.peek(d, before, other(d))))) show = before;
        else {
          for (let k = 0; k < sizes.length && show < 0; k++) {
            for (const j of [want - k, want + k]) {
              if (j >= 0 && j < sizes.length && ready(this.peek(d, j))) {
                show = j;
                break;
              }
            }
          }
        }
      }
      // Ask for what is wanted to be put on the GPU: the coarsest first when nothing shows yet.
      for (const s of show < 0 ? [coarsest, target] : [target]) {
        if (s.status !== 'ready' || ready(s)) continue;
        if (!s.asked) {
          makeResident(s.all);
          s.asked = true;
        }
        s.lastFrame = this.frameNo;
        uploading = true;
      }
      if (show < 0) continue;
      this.shown.set(d.key, show);
      // The level in the look asked for; the other look's while that one comes (the look was just switched).
      const s = ready(this.peek(d, show)) ? this.peek(d, show)! : shown!;
      s.lastFrame = this.frameNo;
      for (const m of s.body) this.batches.add(m, d.body, d.scale, d.paint);
      for (const m of s.lamps) this.batches.add(m, d.body, d.scale, d.brake);
      // Decals only with their images: until the car's atlas is on the GPU the paint shows bare.
      if (s.decals.length && s.skin && figureSkinReady(s.skin)) for (const m of s.decals) this.batches.add(m, d.body, d.scale, d.paint);
      const gain = tyreGain(d.car);
      s.wheels.forEach((ms, w) => {
        const t = d.tyres[w];
        const tyre: Rgb = t ? [t[0] * gain, t[1] * gain, t[2] * gain] : WHITE;
        for (const m of ms) this.batches.add(m, d.wheels[w], d.scale, tyre);
      });
    }
    for (const key of this.shown.keys()) if (!seen.has(key)) this.shown.delete(key);
    this.sweep();
    this.pump();
    // Instances relative to the origin, as every figure batch is.
    for (const b of this.batches.list) {
      for (let i = 0; i < b.count; i++) {
        const o = i * 16;
        b.data[o] -= origin[0];
        b.data[o + 1] -= origin[1];
        b.data[o + 2] -= origin[2];
      }
    }
    this.busy = uploading || this.inFlight > 0 || this.queue.length > 0 || this.arrived;
    this.arrived = false;
    return this.batches.list;
  }

  private peek(d: CarDraw, lod: number, look: CarLook = d.look ?? 'game'): LodState | undefined {
    return this.states.get(d.car)?.get(`${lod}|${d.mirror ? 1 : 0}|${look}`);
  }

  /** A level's state, asked for if it is not yet. */
  private state(d: CarDraw, lod: number): LodState {
    let byCar = this.states.get(d.car);
    if (!byCar) {
      byCar = new Map();
      this.states.set(d.car, byCar);
    }
    const look = d.look ?? 'game';
    const key = `${lod}|${d.mirror ? 1 : 0}|${look}`;
    let s = byCar.get(key);
    if (!s) {
      s = { status: 'queued', body: EMPTY, lamps: EMPTY, decals: EMPTY, wheels: [], all: EMPTY, asked: false, resident: false, lastFrame: this.frameNo };
      byCar.set(key, s);
      this.live.add({ car: d.car, key, state: s });
      this.queue.push({ state: s, pack: d.pack, car: d.car, lod, mirror: d.mirror, look });
    }
    return s;
  }

  /** Lets go of levels nobody draws; marks cold the ones the renderer may have freed. */
  private sweep(): void {
    for (const entry of this.live) {
      const s = entry.state;
      if (s.status !== 'ready') continue;
      const idle = this.frameNo - s.lastFrame;
      if (idle > DROP_FRAMES) {
        this.states.get(entry.car)?.delete(entry.key);
        this.live.delete(entry);
      } else if (idle > COLD_FRAMES) s.asked = s.resident = false;
    }
  }

  private pump(): void {
    while (this.inFlight < IN_FLIGHT && this.queue.length) {
      const r = this.queue.shift()!;
      if (r.state.status !== 'queued') continue;
      r.state.status = 'loading';
      this.inFlight++;
      const skin = skinnedLevel(r.car, r.lod) ? carSkin(r.pack, r.car) : null;
      r.state.skin = skin?.ref;
      void this.build(r, skin?.plan ?? null)
        .then((m) => this.adopt(r.state, m))
        .catch((err: unknown) => {
          r.state.status = 'failed';
          this.failed.add(r.car);
          console.warn(`car ${r.car.key}: ${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          this.inFlight--;
          this.arrived = true;
        });
    }
  }

  private adopt(s: LodState, m: LodMeshes): void {
    const mesh = (a: Float32Array) => newMesh(a, a.length / STRIDE, s.skin);
    s.body = m.body.map(mesh);
    s.lamps = m.lamps.map(mesh);
    s.decals = m.decals.map(mesh);
    s.wheels = m.wheels.map((w) => w.map(mesh));
    s.all = [...s.body, ...s.lamps, ...s.decals, ...s.wheels.flat()];
    s.asked = s.resident = false;
    s.status = 'ready';
  }

  private build(r: Request, skin: CarSkinPlan | null): Promise<LodMeshes> {
    const car = r.car;
    if (!r.pack.blob || car.dataAt === undefined || car.dataBytes === undefined) return Promise.reject(new Error('no data'));
    const opts = { look: r.look, skin };
    const w = this.workerOf();
    if (!w) {
      // No workers (tests): on this thread.
      return readData(r.pack.blob, car).then((raw) => buildLod(raw, car, r.lod, r.mirror, opts));
    }
    const id = this.nextId++;
    return new Promise<LodMeshes>((resolve, reject) => {
      this.pending.set(id, (reply) => ('error' in reply ? reject(new Error(reply.error)) : resolve(reply.meshes)));
      const header = { key: car.key, wheels: car.wheels, materials: car.materials, lods: car.lods, rawBytes: car.rawBytes, dataAt: car.dataAt!, dataBytes: car.dataBytes! };
      w.postMessage({ id, blob: r.pack.blob!, car: header, lod: r.lod, mirror: r.mirror, opts } satisfies LodRequest);
    });
  }

  private workerOf(): Worker | null {
    if (this.worker !== undefined) return this.worker;
    if (typeof Worker === 'undefined') return (this.worker = null);
    try {
      const w = new Worker(new URL('./carLodWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<LodReply>) => {
        const done = this.pending.get(e.data.id);
        this.pending.delete(e.data.id);
        done?.(e.data);
      };
      this.worker = w;
    } catch {
      this.worker = null;
    }
    return this.worker;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const done of this.pending.values()) done({ id: 0, error: 'closed' });
    this.pending.clear();
  }
}

function other(d: CarDraw): CarLook {
  return (d.look ?? 'game') === 'game' ? 'laps' : 'game';
}

/** A level built and all of it on the GPU (checked mesh by mesh until it is, then kept). */
function ready(s: LodState | undefined): boolean {
  if (!s || s.status !== 'ready') return false;
  if (!s.resident && s.asked) s.resident = s.all.every((m) => meshResident(m.id));
  return s.resident;
}

async function readData(blob: Blob, car: PackCar): Promise<ArrayBuffer> {
  const slice = blob.slice(car.dataAt!, car.dataAt! + car.dataBytes!);
  const raw = await new Response(slice.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  if (raw.byteLength !== car.rawBytes) throw new Error(`its data is ${raw.byteLength} bytes, not ${car.rawBytes}`);
  return raw;
}

/** Below this size on screen (device pixels, the car's length) level `k` gives way to level `k + 1`. */
export function lodThreshold(car: Pick<PackCar, 'lods' | 'length'>, k: number): number {
  const d = car.lods?.[k]?.distance;
  if (d && d > 0 && Number.isFinite(d)) return ((car.length || 4.5) * GAME_PX_PER_METRE_AT_1M) / d;
  return FINEST_PX / 2 ** k;
}

/** The level for a car `px` long on screen, keeping `before` until the size is a tenth past its switch. */
export function pickLod(car: Pick<PackCar, 'lods' | 'length'>, px: number, before?: number): number {
  const n = car.lods?.length ?? 0;
  if (n <= 1) return 0;
  let k = 0;
  while (k < n - 1 && px < lodThreshold(car, k)) k++;
  if (before === undefined || before === k || before >= n) return k;
  // Finer than before: only once clearly past the switch; coarser likewise.
  if (k < before) return px > lodThreshold(car, before - 1) * (1 + HYSTERESIS) ? k : before;
  return px < lodThreshold(car, before) * (1 - HYSTERESIS) ? k : before;
}

/** A frame's axes from a forward and a right that need not be square or unit (a body leaning on its springs). */
export function uprightFrame(o: Vec3, f: Vec3, r: Vec3): Frame3 {
  const fl = Math.hypot(f[0], f[1], f[2]) || 1;
  const fu: Vec3 = [f[0] / fl, f[1] / fl, f[2] / fl];
  // Up is right across forward; right is then forward across up, as `InstanceBatches` takes it.
  let u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const ul = Math.hypot(u[0], u[1], u[2]) || 1;
  u = [u[0] / ul, u[1] / ul, u[2] / ul];
  const rr: Vec3 = [fu[1] * u[2] - fu[2] * u[1], fu[2] * u[0] - fu[0] * u[2], fu[0] * u[1] - fu[1] * u[0]];
  return { o, f: fu, r: rr, u };
}
