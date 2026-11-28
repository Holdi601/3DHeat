/**
 * A level's ground for line-of-sight checks: height grids made from the
 * level's ground meshes (a level `.glb` names them `ground:<level>`, the
 * finest first), and a line test that says a line is hidden only where the
 * ground stands clearly above it. Buildings, trees and smoke are not in it,
 * so the test errs on the side of "could see": a target it calls hidden was
 * behind a hill for certain.
 *
 * Coordinates are the detector's (metres, Z up); `flipY` is for levels whose
 * glb north runs along -z (War Thunder's: glb z = -game north).
 */

export interface Grid {
  minX: number;
  minY: number;
  cell: number;
  nx: number;
  ny: number;
  h: Float32Array;
}

export interface Ground {
  /** Ground height (m) at a point, NaN off the level. */
  height(x: number, y: number): number;
  /**
   * Whether the ground hides `b` from `a`: some point of the line lies `margin` metres or more under the ground.
   * Points off the level count as open.
   */
  blocks(ax: number, ay: number, az: number, bx: number, by: number, bz: number, margin?: number): boolean;
  /** The extent the grids cover. */
  box: { minX: number; minY: number; maxX: number; maxY: number };
}

function sample(g: Grid, x: number, y: number): number {
  const fx = (x - g.minX) / g.cell;
  const fy = (y - g.minY) / g.cell;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  if (ix < 0 || iy < 0 || ix >= g.nx - 1 || iy >= g.ny - 1) return NaN;
  const tx = fx - ix;
  const ty = fy - iy;
  const k = iy * g.nx + ix;
  const a = g.h[k];
  const b = g.h[k + 1];
  const c = g.h[k + g.nx];
  const d = g.h[k + g.nx + 1];
  if (!(a === a && b === b && c === c && d === d)) {
    // A cell at the edge of a ring: its nearest corner that is known.
    const near = tx < 0.5 ? (ty < 0.5 ? a : c) : ty < 0.5 ? b : d;
    return near;
  }
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** Ground over the grids, finest first: a point takes the first grid that knows it. */
export function groundOf(grids: Grid[], stepMetres = 8): Ground {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const g of grids) {
    box.minX = Math.min(box.minX, g.minX);
    box.minY = Math.min(box.minY, g.minY);
    box.maxX = Math.max(box.maxX, g.minX + (g.nx - 1) * g.cell);
    box.maxY = Math.max(box.maxY, g.minY + (g.ny - 1) * g.cell);
  }
  const height = (x: number, y: number) => {
    for (const g of grids) {
      const v = sample(g, x, y);
      if (v === v) return v;
    }
    return NaN;
  };
  // A hill that hides a vehicle is wider than a few metres: the line is looked at every `stepMetres`.
  const step = Math.max(stepMetres, Math.min(...grids.map((g) => g.cell)));
  return {
    box,
    height,
    blocks(ax, ay, az, bx, by, bz, margin = 1) {
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (!(len > 0)) return false;
      const n = Math.ceil(len / step);
      // The ends themselves stand on the ground: the test looks between them.
      for (let i = 1; i < n; i++) {
        const f = i / n;
        const h = height(ax + dx * f, ay + dy * f);
        if (h === h && h - (az + (bz - az) * f) >= margin) return true;
      }
      return false;
    },
  };
}

interface GltfAccessor {
  bufferView: number;
  byteOffset?: number;
  count: number;
  componentType: number;
  type: string;
  min?: number[];
  max?: number[];
}

/** Bytes read on demand: a file, or a URL read by ranges. */
export interface ByteSource {
  byteLength: number;
  slice(start: number, end: number): Promise<ArrayBuffer>;
}

/**
 * Height grids from a level glb's ground meshes (names starting `ground:`): each mesh's corners splatted into a
 * grid of its own spacing. Only the glb's header and its ground meshes' corners are read (a level of hundreds of
 * MB reads some tens). `flipY`: the glb's z is minus the detector's y (War Thunder).
 */
export async function gridsFromGlb(src: ByteSource, flipY: boolean): Promise<Grid[]> {
  const head = new DataView(await src.slice(0, 20));
  if (head.byteLength < 20 || head.getUint32(0, true) !== 0x46546c67) return [];
  const jsonLen = head.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(await src.slice(20, 20 + jsonLen))) as {
    meshes?: { name?: string; primitives: { attributes: { POSITION?: number } }[] }[];
    accessors?: GltfAccessor[];
    bufferViews?: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  };
  const binStart = 20 + jsonLen + 8;
  const out: Grid[] = [];
  for (const m of json.meshes ?? []) {
    if (!m.name?.startsWith('ground:')) continue;
    for (const p of m.primitives) {
      const ai = p.attributes.POSITION;
      if (ai === undefined || !json.accessors || !json.bufferViews) continue;
      const a = json.accessors[ai];
      const bv = json.bufferViews[a.bufferView];
      if (a.componentType !== 5126 || a.type !== 'VEC3' || !a.min || !a.max || a.count < 2) continue;
      const stride = bv.byteStride ?? 12;
      const start = binStart + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
      const v = new DataView(await src.slice(start, start + (a.count - 1) * stride + 12));
      // The corners' spacing: the first two corners of a row (a ring around a finer grid has a hole, so its count
      // does not say its side).
      const cell = Math.abs(v.getFloat32(stride, true) - v.getFloat32(0, true));
      if (!(cell > 0)) continue;
      const minX = a.min[0];
      const minY = flipY ? -a.max[2] : a.min[2];
      const nx = Math.round((a.max[0] - a.min[0]) / cell) + 1;
      const ny = Math.round((a.max[2] - a.min[2]) / cell) + 1;
      const h = new Float32Array(nx * ny).fill(NaN);
      for (let i = 0; i < a.count; i++) {
        const o = i * stride;
        const x = v.getFloat32(o, true);
        const z = v.getFloat32(o + 8, true);
        const y = flipY ? -z : z;
        const cx = Math.round((x - minX) / cell);
        const cy = Math.round((y - minY) / cell);
        if (cx < 0 || cy < 0 || cx >= nx || cy >= ny) continue;
        const k = cy * nx + cx;
        const hv = v.getFloat32(o + 4, true);
        if (!(h[k] >= hv)) h[k] = hv;
      }
      out.push({ minX, minY, cell, nx, ny, h });
    }
  }
  return out.sort((a, b) => a.cell - b.cell);
}

/** A URL read by byte ranges (the levels folder route answers them). */
export async function urlSource(url: string): Promise<ByteSource | null> {
  const r = await fetch(url, { headers: { Range: 'bytes=0-19' } });
  if (!r.ok) return null;
  const total = /\/(\d+)$/.exec(r.headers.get('Content-Range') ?? '')?.[1];
  const byteLength = total ? Number(total) : Number(r.headers.get('Content-Length') ?? 0);
  await r.arrayBuffer();
  return {
    byteLength,
    async slice(start, end) {
      const q = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
      if (!q.ok) throw new Error(`level read failed: ${q.status}`);
      const b = await q.arrayBuffer();
      // A server that ignores ranges sends the whole file.
      return q.status === 206 ? b : b.slice(start, end);
    },
  };
}
