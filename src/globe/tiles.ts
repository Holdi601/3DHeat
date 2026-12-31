/**
 * The globe's tiles between the LOD and the GPU: which are asked for, which
 * stand in while others load, which are kept.
 *
 * Tiles are built in the world backdrop's worker (src/world/streamWorker.ts,
 * `buildTile` with `globe` options): terrain from Mapterhorn, map features
 * from OpenFreeMap, imagery from EOX and the national orthophotos, the same
 * sources and caching as the flat backdrop (docs/world-backdrop-sources.md),
 * at most four tiles in hand at once so no source sees more than four
 * requests in parallel.
 *
 * Coarse first: a missing tile asks for its ancestor two levels up too, so a
 * fast zoom from space fills at once and sharpens. While a tile loads its
 * nearest built ancestor stands in for it, else its built children; the base
 * ellipsoid shows where nothing is built yet.
 */

import type { StreamWorkerRequest, StreamWorkerResponse } from '../world/streamWorker';
import type { BuiltTile, GlobeTileOptions, TileRequest } from '../world/tileBuild';
import { TILE_GRID } from '../world/tileBuild';
import type { GeoReference } from '../state/types';
import { tileKey, tileNumber, type Selected, type TileKey } from './lod';

/** Tiles asked of the worker at once; it works on four. */
const IN_FLIGHT = 8;
/** A tile that failed is asked for again after this long, ms. */
const RETRY_MS = 20_000;
/**
 * A tile not answered after this long means the worker is stuck (a download
 * or a cache operation that never returns): the worker is started afresh and
 * everything in hand asked for again.
 */
const STUCK_MS = 45_000;
/** The deepest zoom whose height grid is looked up. */
const HEIGHT_ZOOM_MAX = 16;
/** Height ranges remembered past their tile's eviction (16 bytes each), for the LOD's bounds. */
const HEIGHTS_KEPT = 200_000;

/** Unused for globe tiles (they are not on a plane); the request type wants one. */
const NO_GEO: GeoReference = { lat0: 0, lon0: 0, projection: 'tangent-plane' };

export interface TileSource {
  request(id: number, req: TileRequest): void;
  drop(ids: number[]): void;
  /** Set by the tile set: a finished tile or an error. */
  onDone: ((r: StreamWorkerResponse) => void) | null;
  /** Drops everything in hand and starts again (a stuck worker). */
  restart(): void;
  dispose(): void;
}

/** The backdrop's worker as a tile source. */
export function workerSource(): TileSource {
  const start = () => {
    const w = new Worker(new URL('../world/streamWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<StreamWorkerResponse>) => src.onDone?.(ev.data);
    return w;
  };
  const src: TileSource = {
    request: (id, req) => worker.postMessage({ kind: 'build', id, req } satisfies StreamWorkerRequest),
    drop: (ids) => worker.postMessage({ kind: 'drop', ids } satisfies StreamWorkerRequest),
    onDone: null,
    restart: () => {
      worker.terminate();
      worker = start();
    },
    dispose: () => worker.terminate(),
  };
  let worker = start();
  return src;
}

export interface Entry extends TileKey {
  key: string;
  tile: BuiltTile;
  /** The renderer's handle once uploaded. */
  gpu: unknown;
  bytes: number;
  lastUsed: number;
}

/**
 * What to draw for the wanted tiles: each one if built, else its nearest built
 * ancestor, else its built children and grandchildren; never a tile together
 * with one of its own ancestors (they would fight for the same ground).
 */
export function drawSet(wanted: TileKey[], built: (key: string) => boolean): TileKey[] {
  const out = new Map<string, TileKey>();
  for (const t of wanted) {
    if (built(tileKey(t))) {
      out.set(tileKey(t), t);
      continue;
    }
    let found = false;
    for (let up = 1; up <= t.z; up++) {
      const a = { z: t.z - up, x: t.x >> up, y: t.y >> up };
      if (built(tileKey(a))) {
        out.set(tileKey(a), a);
        found = true;
        break;
      }
    }
    if (found) continue;
    for (let down = 1; down <= 2; down++) {
      const n = 1 << down;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const c = { z: t.z + down, x: t.x * n + i, y: t.y * n + j };
          if (built(tileKey(c))) out.set(tileKey(c), c);
        }
      }
    }
  }
  // Drop any tile whose ancestor is drawn.
  const keys = new Set(out.keys());
  for (const [k, t] of out) {
    for (let up = 1; up <= t.z; up++) {
      if (keys.has(`${t.z - up}/${t.x >> up}/${t.y >> up}`)) {
        out.delete(k);
        break;
      }
    }
  }
  return [...out.values()];
}

export class GlobeTiles {
  readonly entries = new Map<string, Entry>();
  /** The ground of those that have one, by `tileNumber`: asked for each unit of a recording every frame. */
  private readonly grounds = new Map<number, ArrayLike<number>>();
  private readonly inFlight = new Map<string, { id: number; z: number; at: number }>();
  /** Times the worker was found stuck and started again. */
  restarts = 0;
  private readonly failedAt = new Map<string, number>();
  /** Finished tiles waiting for the renderer to take them up. */
  readonly arrived: Entry[] = [];
  private nextId = 1;
  private byId = new Map<number, string>();
  private options: GlobeTileOptions & { imagery: boolean } = { flat: false, buildings: true, imagery: false };
  /** Bytes downloaded (not from the cache) so far. */
  downloaded = 0;
  /** Credits of the tiles drawn last. */
  credits: BuiltTile['sources'] = [];
  /** Called when something arrived, so the view draws again. */
  onArrive: (() => void) | null = null;
  errors = 0;

  constructor(private readonly source: TileSource) {
    source.onDone = (r) => this.received(r);
  }

  /** The way tiles are built; a change starts again (the old ones are dropped as new ones arrive). */
  setOptions(o: GlobeTileOptions & { imagery: boolean }): boolean {
    if (o.flat === this.options.flat && o.buildings === this.options.buildings && o.imagery === this.options.imagery) return false;
    // Flat ground and terrain have other heights (and buildings stand on either): learnt again.
    if (o.flat !== this.options.flat || o.buildings !== this.options.buildings) this.heights.clear();
    this.options = { ...o };
    // Every tile on screen is wanted again with the new look; the old ones stand in meanwhile.
    for (const e of this.entries.values()) e.lastUsed = -1;
    this.stale = new Set(this.entries.keys());
    // Come in the old look and not taken up yet: taken up now they would count as built in the new one.
    for (const e of this.arrived.splice(0)) e.tile.image?.close();
    this.source.drop([...this.inFlight.values()].map((f) => f.id));
    this.inFlight.clear();
    this.byId.clear();
    this.failedAt.clear();
    return true;
  }

  /** Built under older options: drawn as a stand-in, asked for again. */
  private stale = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stuckTimer: ReturnType<typeof setTimeout> | null = null;
  /** The last frame's wanted tiles (stand-in ancestors asked for included), and its number. */
  private wanted = new Set<string>();
  private frame = 0;

  isBuilt = (key: string) => this.entries.has(key);

  /**
   * The frame's tiles: asks for the missing ones (coarse and near first) and
   * says what to draw now.
   */
  update(wanted: Selected[], frame: number): Entry[] {
    const now = performance.now();
    for (const f of this.inFlight.values()) {
      if (now - f.at > STUCK_MS) {
        this.restarts++;
        this.source.restart();
        this.inFlight.clear();
        this.byId.clear();
        break;
      }
    }
    const want = new Set<string>();
    this.wanted = want;
    this.frame = frame;
    const ask: Array<{ t: TileKey; order: number }> = [];
    const needs = (t: TileKey) => {
      const k = tileKey(t);
      if (want.has(k)) return;
      want.add(k);
      if ((this.entries.has(k) && !this.stale.has(k)) || this.inFlight.has(k)) return;
      const failed = this.failedAt.get(k);
      if (failed !== undefined && now - failed < RETRY_MS) {
        // Asked again once the wait is over, even if nothing else moves the view.
        this.retryTimer ??= setTimeout(() => {
          this.retryTimer = null;
          this.onArrive?.();
        }, RETRY_MS);
        return;
      }
      ask.push({ t, order: t.z * 1e9 + ('distance' in t ? (t as Selected).distance : 0) / 1e3 });
    };
    for (const t of wanted) {
      needs(t);
      // Its ancestor two levels up first, so a quick zoom shows something soon.
      if (t.z >= 4 && !this.entries.has(tileKey(t))) needs({ z: t.z - 2, x: t.x >> 2, y: t.y >> 2 });
    }
    // Requests no longer wanted are dropped while still queued.
    const gone: number[] = [];
    for (const [k, f] of this.inFlight) {
      if (!want.has(k)) {
        gone.push(f.id);
        this.inFlight.delete(k);
        this.byId.delete(f.id);
      }
    }
    if (gone.length) this.source.drop(gone);
    ask.sort((a, b) => a.order - b.order);
    for (const { t } of ask) {
      if (this.inFlight.size >= IN_FLIGHT) break;
      const id = this.nextId++;
      const k = tileKey(t);
      this.inFlight.set(k, { id, z: t.z, at: now });
      this.byId.set(id, k);
      this.source.request(id, {
        z: t.z,
        x: t.x,
        y: t.y,
        geo: NO_GEO,
        axes: null,
        imagery: this.options.imagery,
        runways: true,
        globe: { flat: this.options.flat, buildings: this.options.buildings },
      });
    }
    // Looked at again in a while even if nothing arrives, so a stuck worker is noticed on a still view too.
    if (this.inFlight.size && !this.stuckTimer) {
      this.stuckTimer = setTimeout(() => {
        this.stuckTimer = null;
        this.onArrive?.();
      }, STUCK_MS + 1000);
    }
    const draw = drawSet(wanted, this.isBuilt).map((t) => this.entries.get(tileKey(t))!);
    const credits = new Set<BuiltTile['sources'][number]>();
    for (const e of draw) {
      e.lastUsed = frame;
      for (const s of e.tile.sources) credits.add(s);
    }
    this.credits = [...credits];
    return draw;
  }

  private received(r: StreamWorkerResponse): void {
    const k = this.byId.get(r.id);
    if (!k) {
      // Asked for under other options, or no longer wanted: let it go.
      if (r.kind === 'done') r.tile.image?.close();
      return;
    }
    this.byId.delete(r.id);
    this.inFlight.delete(k);
    if (r.kind === 'error') {
      this.errors++;
      this.failedAt.set(k, performance.now());
      // The slot is free: the next frame asks for the next tile.
      this.onArrive?.();
      return;
    }
    this.failedAt.delete(k);
    const [z, x, y] = k.split('/').map(Number);
    if (r.tile.heightRange) {
      const n = tileNumber(z, x, y);
      this.heights.delete(n);
      this.heights.set(n, r.tile.heightRange);
    }
    if (this.heights.size > HEIGHTS_KEPT) for (const old of this.heights.keys()) if (this.heights.size > HEIGHTS_KEPT * 0.75) this.heights.delete(old); else break;
    const m = r.tile.mesh;
    const bytes =
      m.vertices.byteLength + m.colours.byteLength + m.indices.byteLength + m.structureIndices.byteLength + m.waterIndices.byteLength + (r.tile.uvs?.byteLength ?? 0) + (r.tile.image ? r.tile.image.width * r.tile.image.height * 4 : 0);
    this.downloaded += r.tile.downloaded;
    const old = this.entries.get(k);
    const e: Entry = { key: k, z, x, y, tile: r.tile, gpu: null, bytes, lastUsed: old?.lastUsed ?? 0 };
    this.arrived.push(e);
    this.onArrive?.();
  }

  /** Takes an uploaded tile in, replacing the one it was built over; returns the one replaced. */
  adopt(e: Entry): Entry | null {
    const old = this.entries.get(e.key) ?? null;
    // Fresh: never the first to be given back (it was asked for because it is wanted).
    e.lastUsed = Math.max(e.lastUsed, this.frame);
    this.entries.set(e.key, e);
    const n = tileNumber(e.z, e.x, e.y);
    if (e.tile.heights) this.grounds.set(n, e.tile.heights);
    else this.grounds.delete(n);
    this.stale.delete(e.key);
    return old;
  }

  /**
   * Tiles to give back: least recently drawn first, until the rest fit in
   * `keepBytes`; never one drawn or wanted this frame (giving back a wanted
   * tile would only ask for it again, for ever).
   */
  evictable(keepBytes: number, frame: number): Entry[] {
    let total = 0;
    for (const e of this.entries.values()) total += e.bytes;
    if (total <= keepBytes) return [];
    const list = [...this.entries.values()].filter((e) => e.lastUsed !== frame && !this.wanted.has(e.key)).sort((a, b) => a.lastUsed - b.lastUsed);
    const out: Entry[] = [];
    for (const e of list) {
      if (total <= keepBytes) break;
      total -= e.bytes;
      out.push(e);
      this.entries.delete(e.key);
      this.grounds.delete(tileNumber(e.z, e.x, e.y));
      this.stale.delete(e.key);
    }
    return out;
  }

  /** What is asked for and since when, for the probe. */
  inFlightKeys(): string[] {
    return [...this.inFlight.keys()];
  }

  get pending(): number {
    return this.inFlight.size + this.arrived.length;
  }

  get bytes(): number {
    let total = 0;
    for (const e of this.entries.values()) total += e.bytes;
    return total;
  }

  /** The ground's height at a place from the deepest built tile there, metres; null when none is built. */
  heightAt(lat: number, lon: number): number | null {
    const l = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
    const wx = (lon + 180) / 360;
    const wy = 0.5 - Math.log(Math.tan(Math.PI / 4 + l / 2)) / (2 * Math.PI);
    for (let z = HEIGHT_ZOOM_MAX; z >= 0; z--) {
      const n = 2 ** z;
      const x = Math.max(0, Math.min(n - 1, Math.floor(wx * n)));
      const y = Math.max(0, Math.min(n - 1, Math.floor(wy * n)));
      const h = this.grounds.get(tileNumber(z, x, y));
      if (!h) continue;
      const mx = wx * n - x;
      const my = wy * n - y;
      const G = TILE_GRID;
      const fx = Math.max(0, Math.min(G - 1.001, mx * (G - 1)));
      const fy = Math.max(0, Math.min(G - 1.001, my * (G - 1)));
      const i = Math.floor(fx);
      const j = Math.floor(fy);
      const u = fx - i;
      const v = fy - j;
      return h[j * G + i] * (1 - u) * (1 - v) + h[j * G + i + 1] * u * (1 - v) + h[(j + 1) * G + i] * (1 - u) * v + h[(j + 1) * G + i + 1] * u * v;
    }
    return null;
  }

  /**
   * A tile's height range once it was built, for the LOD's bounds - kept after
   * the tile itself is given back. Taken from the built tiles alone, the
   * choice of tiles changed whenever a coarse tile was given back (its range
   * became unknown, its box grew), which asked for other tiles, which pushed
   * out the tiles just loaded: on High, tilted over a city, the view swapped
   * between sharp and coarse for ever and never finished loading (probe
   * 2026-12-21).
   */
  private readonly heights = new Map<number, [number, number]>();
  heightRange = (z: number, x: number, y: number): [number, number] | null => this.heights.get(tileNumber(z, x, y)) ?? null;

  dispose(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.stuckTimer) clearTimeout(this.stuckTimer);
    this.source.dispose();
    for (const e of this.arrived) e.tile.image?.close();
    this.arrived.length = 0;
  }
}
