/**
 * The level cut at a height: what a level line at that height can meet, as pieces of line in a grid. Thousands of
 * lines go out from every pair of eyes, and nearly all of them are level.
 */

/** Two heights closer than this share a cut, m. */
const FINE = 0.05;
const BAND = 0.5;
const CELL = 1;

interface Cut {
  /** x0 z0 x1 z1 a piece. */
  seg: Float32Array;
  x0: number;
  z0: number;
  w: number;
  h: number;
  start: Uint32Array;
  item: Uint32Array;
  /** The last line that asked a piece, so none is asked twice. */
  asked: Uint32Array;
}

export class Slices {
  private readonly cuts = new Map<number, Cut>();
  private readonly bands = new Map<number, Uint32Array>();
  private turn = 0;

  constructor(
    private readonly v: Float32Array,
    private readonly ix: Uint32Array,
  ) {
    const count = new Map<number, number>();
    const each = (tell: (band: number, tri: number) => void) => {
      for (let i = 0; i + 2 < ix.length; i += 3) {
        const [a, b, c] = [v[ix[i] * 6 + 1], v[ix[i + 1] * 6 + 1], v[ix[i + 2] * 6 + 1]];
        const lo = Math.min(a, b, c);
        const hi = Math.max(a, b, c);
        // A flat one is a floor or a table: no level line meets it.
        if (hi - lo < 1e-4) continue;
        for (let k = Math.floor(lo / BAND); k <= Math.floor(hi / BAND); k++) tell(k, i);
      }
    };
    each((k) => count.set(k, (count.get(k) ?? 0) + 1));
    for (const [k, n] of count) this.bands.set(k, new Uint32Array(n));
    count.clear();
    each((k, i) => {
      const n = count.get(k) ?? 0;
      this.bands.get(k)![n] = i;
      count.set(k, n + 1);
    });
  }

  private cut(q: number): Cut {
    // Off the round numbers walls and sills are built to.
    const y = q * FINE + 0.0137;
    const { v, ix } = this;
    const out: number[] = [];
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const i of this.bands.get(Math.floor(y / BAND)) ?? []) {
      let n = 0;
      const at = out.length;
      for (let e = 0; e < 3; e++) {
        const a = ix[i + e] * 6;
        const b = ix[i + ((e + 1) % 3)] * 6;
        const [ya, yb] = [v[a + 1], v[b + 1]];
        if (ya < y === yb < y) continue;
        const f = (y - ya) / (yb - ya);
        out.push(v[a] + (v[b] - v[a]) * f, v[a + 2] + (v[b + 2] - v[a + 2]) * f);
        n++;
      }
      if (n !== 2) {
        out.length = at;
        continue;
      }
      x0 = Math.min(x0, out[at], out[at + 2]);
      x1 = Math.max(x1, out[at], out[at + 2]);
      z0 = Math.min(z0, out[at + 1], out[at + 3]);
      z1 = Math.max(z1, out[at + 1], out[at + 3]);
    }
    const seg = Float32Array.from(out);
    const n = seg.length / 4;
    if (!n) return { seg, x0: 0, z0: 0, w: 0, h: 0, start: new Uint32Array(1), item: new Uint32Array(0), asked: new Uint32Array(0) };
    x0 = Math.floor(x0 / CELL);
    z0 = Math.floor(z0 / CELL);
    const w = Math.floor(x1 / CELL) - x0 + 1;
    const h = Math.floor(z1 / CELL) - z0 + 1;
    const start = new Uint32Array(w * h + 1);
    const cells = (tell: (cell: number, s: number) => void) => {
      for (let s = 0; s < n; s++) {
        const [ax, az, bx, bz] = [seg[s * 4], seg[s * 4 + 1], seg[s * 4 + 2], seg[s * 4 + 3]];
        const [i0, i1] = [Math.floor(Math.min(ax, bx) / CELL) - x0, Math.floor(Math.max(ax, bx) / CELL) - x0];
        const [j0, j1] = [Math.floor(Math.min(az, bz) / CELL) - z0, Math.floor(Math.max(az, bz) / CELL) - z0];
        const slant = i1 > i0 && j1 > j0;
        const [nx, nz] = [bz - az, ax - bx];
        const reach = ((Math.abs(nx) + Math.abs(nz)) * CELL) / 2 + 1e-6;
        for (let j = j0; j <= j1; j++)
          for (let i = i0; i <= i1; i++) {
            if (slant && Math.abs(((i + x0 + 0.5) * CELL - ax) * nx + ((j + z0 + 0.5) * CELL - az) * nz) > reach) continue;
            tell(j * w + i, s);
          }
      }
    };
    cells((c) => start[c + 1]++);
    for (let c = 0; c < w * h; c++) start[c + 1] += start[c];
    const item = new Uint32Array(start[w * h]);
    const put = start.slice(0, w * h);
    cells((c, s) => (item[put[c]++] = s));
    return { seg, x0, z0, w, h, start, item, asked: new Uint32Array(n) };
  }

  /** How far a level line from `x, y, z` along the unit `dx, dz` goes, at most `max`. */
  reach(x: number, y: number, z: number, dx: number, dz: number, max: number): number {
    const q = Math.round(y / FINE);
    let c = this.cuts.get(q);
    if (!c) this.cuts.set(q, (c = this.cut(q)));
    if (!c.w) return max;
    const id = ++this.turn;
    let best = max;
    let i = Math.floor(x / CELL);
    let j = Math.floor(z / CELL);
    const si = dx > 0 ? 1 : -1;
    const sj = dz > 0 ? 1 : -1;
    const di = dx ? Math.abs(CELL / dx) : Infinity;
    const dj = dz ? Math.abs(CELL / dz) : Infinity;
    let ti = dx ? ((dx > 0 ? i + 1 : i) * CELL - x) / dx : Infinity;
    let tj = dz ? ((dz > 0 ? j + 1 : j) * CELL - z) / dz : Infinity;
    const { seg, asked, start, item } = c;
    for (let t = 0; t <= best; ) {
      const a: number = i - c.x0;
      const b: number = j - c.z0;
      if (a >= 0 && b >= 0 && a < c.w && b < c.h) {
        const cell: number = b * c.w + a;
        for (let k: number = start[cell]; k < start[cell + 1]; k++) {
          const s = item[k];
          if (asked[s] === id) continue;
          asked[s] = id;
          const px = seg[s * 4] - x;
          const pz = seg[s * 4 + 1] - z;
          const ex = seg[s * 4 + 2] - seg[s * 4];
          const ez = seg[s * 4 + 3] - seg[s * 4 + 1];
          const det = dx * ez - dz * ex;
          if (Math.abs(det) < 1e-12) continue;
          const far = (px * ez - pz * ex) / det;
          const u = (px * dz - pz * dx) / det;
          if (far > 1e-6 && far < best && u >= -1e-6 && u <= 1 + 1e-6) best = far;
        }
      }
      if (ti < tj) {
        t = ti;
        ti += di;
        i += si;
      } else {
        t = tj;
        tj += dj;
        j += sj;
      }
    }
    return best;
  }
}
