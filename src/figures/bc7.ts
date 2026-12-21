/**
 * RGBA8 to BC7, a quarter of the size on the graphics card, off the page's thread (`skinWorker.ts`). One of the
 * format's eight ways of writing a block is used (mode 6: one line of colours with alpha, sixteen steps on it),
 * which is simple and quick. Measured over the 1,071 colour images of a hero pack, each at its atlas size: median
 * 44 dB, the 5th percentile 38 dB; blocks more than 8 levels off a median 5 % of an image, up to 44 % in small noisy
 * images that were already JPEG (2.8 % median at 512 px and up). Alike by eye at 4x; where a picture shows it, the
 * partitioned modes or an uncompressed atlas are the way on.
 */

const W4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];

/** Bytes a level of `w` x `h` takes: 16 a block of 4 x 4, the last blocks reaching past the edge. */
export function bc7Bytes(w: number, h: number): number {
  return Math.ceil(w / 4) * Math.ceil(h / 4) * 16;
}

const px = new Float64Array(64);
const mean = new Float64Array(4);
const dir = new Float64Array(4);
const cov = new Float64Array(16);
const next = new Float64Array(4);
const E = new Float64Array(8);
const Q = new Int32Array(8);
const P = new Int32Array(2);
const D = new Float64Array(8);
const idx = new Uint8Array(16);
const best = { err: Infinity, Q: new Int32Array(8), P: new Int32Array(2), idx: new Uint8Array(16) };

/** Rounds the two ends to seven bits and a shared last bit each, the one nearer; `D` what they decode to. */
function quantise(): void {
  for (let e = 0; e < 2; e++) {
    let least = Infinity;
    for (let p = 0; p < 2; p++) {
      let err = 0;
      for (let c = 0; c < 4; c++) {
        const q = Math.max(0, Math.min(127, Math.round((E[e * 4 + c] - p) / 2)));
        err += (q * 2 + p - E[e * 4 + c]) ** 2;
      }
      if (err < least) {
        least = err;
        P[e] = p;
      }
    }
    for (let c = 0; c < 4; c++) {
      Q[e * 4 + c] = Math.max(0, Math.min(127, Math.round((E[e * 4 + c] - P[e]) / 2)));
      D[e * 4 + c] = Q[e * 4 + c] * 2 + P[e];
    }
  }
}

/** Each pixel's step on the line; the error, kept in `best` where it is the least so far. */
function place(): void {
  let len = 0;
  for (let c = 0; c < 4; c++) len += (D[4 + c] - D[c]) ** 2;
  let err = 0;
  for (let i = 0; i < 16; i++) {
    let along = 0;
    for (let c = 0; c < 4; c++) along += (px[i * 4 + c] - D[c]) * (D[4 + c] - D[c]);
    const t = len > 0 ? (along / len) * 15 : 0;
    const guess = Math.max(0, Math.min(15, Math.round(t)));
    let least = Infinity;
    for (let k = Math.max(0, guess - 1); k <= Math.min(15, guess + 1); k++) {
      let e = 0;
      for (let c = 0; c < 4; c++) e += (px[i * 4 + c] - ((D[c] * (64 - W4[k]) + D[4 + c] * W4[k] + 32) >> 6)) ** 2;
      if (e < least) {
        least = e;
        idx[i] = k;
      }
    }
    err += least;
  }
  if (err < best.err) {
    best.err = err;
    best.Q.set(Q);
    best.P.set(P);
    best.idx.set(idx);
  }
}

/** The ends that fit the steps chosen best (least squares); false: every pixel on one step. */
function refit(): boolean {
  let aa = 0;
  let bb = 0;
  let ab = 0;
  E.fill(0);
  for (let i = 0; i < 16; i++) {
    const b = W4[best.idx[i]] / 64;
    const a = 1 - b;
    aa += a * a;
    bb += b * b;
    ab += a * b;
    for (let c = 0; c < 4; c++) {
      E[c] += a * px[i * 4 + c];
      E[4 + c] += b * px[i * 4 + c];
    }
  }
  const det = aa * bb - ab * ab;
  if (Math.abs(det) < 1e-6) return false;
  for (let c = 0; c < 4; c++) {
    const [x, y] = [E[c], E[4 + c]];
    E[c] = Math.max(0, Math.min(255, (bb * x - ab * y) / det));
    E[4 + c] = Math.max(0, Math.min(255, (aa * y - ab * x) / det));
  }
  return true;
}

function block(out: Uint8Array, at: number): void {
  mean.fill(0);
  for (let i = 0; i < 64; i++) mean[i & 3] += px[i] / 16;
  cov.fill(0);
  for (let i = 0; i < 16; i++) for (let a = 0; a < 4; a++) for (let b = a; b < 4; b++) cov[a * 4 + b] += (px[i * 4 + a] - mean[a]) * (px[i * 4 + b] - mean[b]);
  // The way the colours spread most: the covariance applied a few times over, from its widest row.
  let w = 0;
  for (let a = 1; a < 4; a++) if (cov[a * 5] > cov[w * 5]) w = a;
  for (let b = 0; b < 4; b++) dir[b] = cov[Math.min(w, b) * 4 + Math.max(w, b)];
  for (let n = 0; n < 4; n++) {
    let m = 0;
    for (let a = 0; a < 4; a++) {
      next[a] = 0;
      for (let b = 0; b < 4; b++) next[a] += cov[Math.min(a, b) * 4 + Math.max(a, b)] * dir[b];
      m = Math.max(m, Math.abs(next[a]));
    }
    if (m < 1e-9) break;
    for (let a = 0; a < 4; a++) dir[a] = next[a] / m;
  }
  const l = Math.hypot(dir[0], dir[1], dir[2], dir[3]);
  let lo = 0;
  let hi = 0;
  if (l > 1e-9) {
    for (let a = 0; a < 4; a++) dir[a] /= l;
    lo = Infinity;
    hi = -Infinity;
    for (let i = 0; i < 16; i++) {
      let t = 0;
      for (let c = 0; c < 4; c++) t += (px[i * 4 + c] - mean[c]) * dir[c];
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
  } else dir.fill(0);
  for (let c = 0; c < 4; c++) {
    E[c] = Math.max(0, Math.min(255, mean[c] + dir[c] * lo));
    E[4 + c] = Math.max(0, Math.min(255, mean[c] + dir[c] * hi));
  }
  best.err = Infinity;
  quantise();
  place();
  for (let n = 0; n < 2 && best.err > 16 && refit(); n++) {
    quantise();
    place();
  }
  write(out, at);
}

function write(out: Uint8Array, at: number): void {
  const { Q: q, P: p, idx: k } = best;
  // The first step's top bit is not written: it must be 0, else the line is turned round.
  const turn = k[0] > 7;
  let bit = 0;
  out.fill(0, at, at + 16);
  const put = (v: number, n: number) => {
    for (let i = 0; i < n; i++, bit++) if ((v >> i) & 1) out[at + (bit >> 3)] |= 1 << (bit & 7);
  };
  put(64, 7);
  for (let c = 0; c < 4; c++) for (let e = 0; e < 2; e++) put(q[(turn ? 1 - e : e) * 4 + c], 7);
  put(p[turn ? 1 : 0], 1);
  put(p[turn ? 0 : 1], 1);
  for (let i = 0; i < 16; i++) put(turn ? 15 - k[i] : k[i], i ? 4 : 3);
}

/** A picture as BC7 blocks, row by row. */
export function encodeBc7(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(bc7Bytes(w, h));
  let at = 0;
  for (let y = 0; y < h; y += 4)
    for (let x = 0; x < w; x += 4, at += 16) {
      for (let i = 0; i < 16; i++) {
        const o = (Math.min(h - 1, y + (i >> 2)) * w + Math.min(w - 1, x + (i & 3))) * 4;
        for (let c = 0; c < 4; c++) px[i * 4 + c] = src[o + c];
      }
      block(out, at);
    }
  return out;
}

/** What the card makes of such blocks (tests, comparisons). */
export function decodeBc7(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  let at = 0;
  for (let y = 0; y < h; y += 4)
    for (let x = 0; x < w; x += 4, at += 16) {
      let bit = 0;
      const get = (n: number) => {
        let v = 0;
        for (let i = 0; i < n; i++, bit++) v |= ((src[at + (bit >> 3)] >> (bit & 7)) & 1) << i;
        return v;
      };
      if (get(7) !== 64) throw new Error('bc7: another mode');
      const e = Array.from({ length: 8 }, () => get(7));
      const p = [get(1), get(1)];
      for (let i = 0; i < 16; i++) {
        const k = W4[get(i ? 4 : 3)];
        const [X, Y] = [x + (i & 3), y + (i >> 2)];
        if (X < w && Y < h) for (let c = 0; c < 4; c++) out[(Y * w + X) * 4 + c] = ((e[c * 2] * 2 + p[0]) * (64 - k) + (e[c * 2 + 1] * 2 + p[1]) * k + 32) >> 6;
      }
    }
  return out;
}
