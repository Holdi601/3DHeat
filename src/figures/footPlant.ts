/**
 * Feet that stand still while they are on the ground, in a cycle of a game's own movement (`peoplePose.ts`). A game
 * moves its people as its recorded steps go, faster and slower within one stride, or slides them; a replay has the way
 * they went, and a cycle played over it at an even speed lets its feet drift. So each cycle is put right once, when it
 * is first played: while a foot is down it goes back under the body at exactly the cycle's own speed, on its way to the
 * next step the difference fades, and the knee follows. Nothing of it is left to do in a frame.
 */

import { KEY_FLOATS, type Clip } from './clips';

type Vec = [number, number, number];
type Quat = [number, number, number, number];

const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const turn = (q: Quat, v: Vec): Vec => {
  const [x, y, z, w] = q;
  const a = 2 * (y * v[2] - z * v[1]), b = 2 * (z * v[0] - x * v[2]), c = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * a + y * c - z * b, v[1] + w * b + z * a - x * c, v[2] + w * c + x * b - y * a];
};
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** The turn that takes direction `a` to `b`. */
const between = (a: Vec, b: Vec): Quat => {
  const u = unit(a), v = unit(b);
  const q: Quat = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0], 1 + dot(u, v)];
  const l = Math.hypot(...q);
  return l < 1e-6 ? [0, 0, 0, 1] : [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};

/** A foot this little over its lowest is on the ground, metres. */
export const DOWN_M = 0.03;
/** A leg is never stretched further than this share of its length. */
const STRETCH = 0.96;

/** Which keys of a stride (`along`: how far ahead of the body, `high`: how far up, metres; the last key is the first) have the foot down: from the furthest ahead it goes back, low. */
export function downKeys(along: readonly number[], high: readonly number[]): boolean[] {
  const n = along.length - 1;
  let a = 0;
  let b = 0;
  for (let i = 1; i < n; i++) {
    if (along[i] > along[a]) a = i;
    if (along[i] < along[b]) b = i;
  }
  const low = Math.min(...high) + DOWN_M;
  const out = new Array<boolean>(n).fill(false);
  // The longest low piece of the way back: one stand a stride.
  let best: [number, number] = [0, 0];
  const len = (b - a + n) % n;
  for (let i = 0, from = -1; i <= len + 1; i++) {
    const down = i <= len && high[(a + i) % n] <= low;
    if (down && from < 0) from = i;
    if (!down && from >= 0) {
      if (i - from > best[1] - best[0]) best = [from, i];
      from = -1;
    }
  }
  for (let i = best[0]; i < best[1]; i++) out[(a + i) % n] = true;
  return out;
}

const SIDES = [
  ['thigh_le', 'calf_le', 'foot_le', 'ball_le'],
  ['thigh_ri', 'calf_ri', 'foot_ri', 'ball_ri'],
] as const;

/** A clip with a key more between each two, so a foot comes down and leaves nearer to when it does. */
function finer(c: Clip): Clip {
  const row = c.joints.length * KEY_FLOATS;
  const keys = 2 * c.keys - 1;
  const data = new Float32Array(keys * row);
  for (let k = 0; k < c.keys; k++) {
    data.set(c.data.subarray(k * row, (k + 1) * row), 2 * k * row);
    if (k + 1 === c.keys) break;
    for (let o = 0; o < row; o += KEY_FLOATS) {
      const [a, b, to] = [k * row + o, (k + 1) * row + o, (2 * k + 1) * row + o];
      let same = 0;
      for (let m = 0; m < 4; m++) same += c.data[a + m] * c.data[b + m];
      let l = 0;
      for (let m = 0; m < 4; m++) {
        data[to + m] = c.data[a + m] + (same < 0 ? -1 : 1) * c.data[b + m];
        l += data[to + m] ** 2;
      }
      l = Math.sqrt(l) || 1;
      for (let m = 0; m < 4; m++) data[to + m] /= l;
      for (let m = 4; m < KEY_FLOATS; m++) data[to + m] = (c.data[a + m] + c.data[b + m]) / 2;
    }
  }
  return { ...c, keys, data };
}

/** A cycle whose feet slide by more than this share of the way even so is none to walk by. */
const HOPELESS = 0.25;
/** The hips go down this far at most for a leg too short for its step, metres. */
const SINK_M = 0.07;
/** Over this share of a stride they do, before and after. */
const SOFT = 0.07;
/** Fewer keys a stride than this are doubled. */
const KEYS = 32;

/**
 * `c` going the way `way` (radians from ahead, right positive) with its feet still on the ground, its steps `step`
 * times as long (and as high) and its speed with them. Itself where it has no such legs or no speed; null where its
 * feet cannot be made to stand.
 */
export function planted(own: Clip, way: number, step = 1): Clip | null {
  const speed = own.facts?.speed;
  const c = speed && own.keys > 4 && own.keys < KEYS ? finer(own) : own;
  const low = c.joints.map((x) => x.toLowerCase());
  const legs = SIDES.map((s) => s.map((x) => low.indexOf(x)));
  const n = c.keys - 1;
  if (!speed || n < 4 || legs.some((l) => l.some((j) => j < 0))) return own;
  const data = Float32Array.from(c.data);
  const row = c.joints.length * KEY_FLOATS;
  const q = (k: number, j: number): Quat => [0, 1, 2, 3].map((m) => c.data[k * row + j * KEY_FLOATS + m]) as Quat;
  const p = (k: number, j: number): Vec => [4, 5, 6].map((m) => c.data[k * row + j * KEY_FLOATS + m]) as Vec;
  const S = speed * c.seconds * step;
  const d: Vec = [Math.cos(way), 0, Math.sin(way)];
  const sink = new Array<number>(n).fill(0);
  const worked = legs.map(([thigh, calf, foot, ball]) => {
    const at = Array.from({ length: n }, (_, k) => {
      const q0 = q(k, 0);
      const q1 = mul(q0, q(k, thigh)), q2 = mul(q1, q(k, calf)), q3 = mul(q2, q(k, foot));
      const hip = add(p(k, 0), turn(q0, p(k, thigh)));
      const knee = add(hip, turn(q1, p(k, calf)));
      const ankle = add(knee, turn(q2, p(k, foot)));
      return { q0, q1, q2, q3, hip, knee, ankle, ball: add(ankle, turn(q3, p(k, ball))) };
    });
    // Shorter steps: nearer to the middle of the foot's way, and lifted less.
    const mid = [0, 2].map((m) => at.reduce((x, k) => x + k.ball[m], 0) / n);
    const floor = Math.min(...at.map((k) => k.ball[1]));
    const want = at.map((x): Vec => [mid[0] + (x.ball[0] - mid[0]) * step, floor + (x.ball[1] - floor) * Math.sqrt(step), mid[1] + (x.ball[2] - mid[1]) * step]);
    const around = [...at.map((_, k) => k), 0];
    const down = downKeys(around.map((k) => dot(want[k], d)), around.map((k) => want[k][1]));
    let count = down.filter(Boolean).length;
    if (count >= 2 && count < n) {
      let first = 0;
      while (!(down[first] && !down[(first + n - 1) % n])) first++;
      // The keys beside it too: between them and it the foot is as low.
      if (n < 2 * KEYS && count + 2 <= 0.8 * n) {
        first = (first + n - 1) % n;
        count += 2;
      }
      // Where it stands, the body gone on: the middle of what the keys say, so they change least.
      const spot: Vec = [0, 0, 0];
      for (let i = 0; i < count; i++) for (const m of [0, 2]) spot[m] += (want[(first + i) % n][m] + (d[m] * S * i) / n) / count;
      const off = [0, count - 1].map((i) => {
        const b = want[(first + i) % n];
        return [0, 2].map((m) => spot[m] - (d[m] * S * i) / n - b[m]);
      });
      for (let i = 0; i < n; i++) {
        const w = want[(first + i) % n];
        const f = (i - count + 1) / (n - count + 1);
        const s = f * f * (3 - 2 * f);
        [0, 2].forEach((m, e) => {
          if (i < count) w[m] = spot[m] - (d[m] * S * i) / n;
          else w[m] += off[1][e] * (1 - s) + off[0][e] * s;
        });
      }
    }
    const to = at.map((x, k) => add(x.ankle, sub(want[k], x.ball)));
    const long = Math.hypot(...p(0, calf)) + Math.hypot(...p(0, foot));
    at.forEach((x, k) => {
      const flat = Math.hypot(to[k][0] - x.hip[0], to[k][2] - x.hip[2]);
      const most = STRETCH * long;
      const drop = x.hip[1] - to[k][1] - Math.sqrt(Math.max(0, most * most - flat * flat));
      if (down[k]) sink[k] = Math.max(sink[k], Math.min(SINK_M, drop));
    });
    return { at, to, long, bones: [thigh, calf, foot] as const };
  });
  // The hips go down and up again softly.
  const W = Math.max(1, Math.round(SOFT * n));
  const near = Array.from({ length: 2 * W + 1 }, (_, i) => i - W);
  let soft = sink.map((_, k) => Math.max(...near.map((o) => sink[(k + o + n) % n])));
  for (let r = 0; r < 2; r++) soft = soft.map((_, k) => near.reduce((x, o) => x + soft[(k + o + n) % n], 0) / near.length);
  for (let k = 0; k < n; k++) {
    const put = (j: number, m: number, x: number) => {
      for (const key of k === 0 ? [0, n] : [k]) data[key * row + j * KEY_FLOATS + m] = x;
    };
    if (soft[k] > 0) put(0, 5, c.data[k * row + 5] - soft[k]);
    for (const { at, to: goal, long, bones } of worked) {
      const [thigh, calf, foot] = bones;
      const x = at[k];
      const hip: Vec = [x.hip[0], x.hip[1] - soft[k], x.hip[2]];
      const [l1, l2] = [Math.hypot(...p(k, calf)), Math.hypot(...p(k, foot))];
      const to = sub(goal[k], hip);
      const reach = Math.max(Math.abs(l1 - l2) + 1e-3, Math.min(Math.hypot(...to), 0.9995 * long));
      // The knee stays on the side it bends to; of a leg nearly straight, where that side is anywhere, forward.
      const u = unit(to);
      const old = sub(x.knee, x.hip);
      const pole = add(old, [0.1 * long, 0, 0]);
      const w = unit(sub(pole, [u[0] * dot(pole, u), u[1] * dot(pole, u), u[2] * dot(pole, u)]));
      const cos = Math.max(-1, Math.min(1, (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach)));
      const sin = Math.sqrt(1 - cos * cos);
      const knee: Vec = [0, 1, 2].map((m) => l1 * (u[m] * cos + w[m] * sin)) as Vec;
      const bend = between(old, knee);
      const q1 = mul(bend, x.q1);
      const shin = mul(bend, x.q2);
      const ankle: Vec = [u[0] * reach, u[1] * reach, u[2] * reach];
      const q2 = mul(between(turn(shin, p(k, foot)), sub(ankle, knee)), shin);
      // The foot stays turned as it was.
      for (const [j, r] of [
        [thigh, mul(conj(x.q0), q1)],
        [calf, mul(conj(q1), q2)],
        [foot, mul(conj(q2), x.q3)],
      ] as const) {
        const l = Math.hypot(...r);
        for (let m = 0; m < 4; m++) put(j, m, r[m] / l);
      }
    }
  }
  const out: Clip = { ...c, data, facts: { ...c.facts!, speed: speed * step } };
  return slides(out, way) > HOPELESS ? null : out;
}

/** Keys of a stride halfway between two. */
const HALF_KEYS = 33;

/**
 * The cycle halfway between two of the same set, for one who goes a way or a speed between theirs. Mixed as they are
 * played, one foot is still down where the other's has left, and slides: so the mixture is a cycle of its own, and
 * `planted` puts its feet on the ground like any other's. `ways`: the two ways, radians. Null: they do not go together.
 */
export function halfway(a: Clip, b: Clip, ways: readonly [number, number]): Clip | null {
  const [va, vb] = [a.facts?.speed, b.facts?.speed];
  if (!va || !vb || a.keys < 3 || b.keys < 3) return null;
  const from = a.joints.map((x) => b.joints.indexOf(x));
  const width = a.joints.length * KEY_FLOATS;
  const data = new Float32Array(HALF_KEYS * width);
  const [A, B] = [new Float64Array(KEY_FLOATS), new Float64Array(KEY_FLOATS)];
  for (let k = 0; k < HALF_KEYS; k++) {
    // The last key is the first again.
    const at = (k % (HALF_KEYS - 1)) / (HALF_KEYS - 1);
    for (let j = 0; j < from.length; j++) {
      const to = k * width + j * KEY_FLOATS;
      keyAt(a, j, at, A);
      if (from[j] < 0) B.set(A);
      else keyAt(b, from[j], at, B);
      const s = A[0] * B[0] + A[1] * B[1] + A[2] * B[2] + A[3] * B[3] < 0 ? -1 : 1;
      let l = 0;
      for (let m = 0; m < 4; m++) l += (data[to + m] = A[m] + s * B[m]) ** 2;
      l = Math.sqrt(l) || 1;
      for (let m = 0; m < 4; m++) data[to + m] /= l;
      for (let m = 4; m < KEY_FLOATS; m++) data[to + m] = (A[m] + B[m]) / 2;
    }
  }
  const seconds = (a.seconds + b.seconds) / 2;
  const [la, lb] = [va * a.seconds, vb * b.seconds];
  const step = Math.hypot(la * Math.cos(ways[0]) + lb * Math.cos(ways[1]), la * Math.sin(ways[0]) + lb * Math.sin(ways[1])) / 2;
  return { ...a, name: `${a.name}+${b.name}`, seconds, keys: HALF_KEYS, data, facts: { ...a.facts!, speed: step / seconds } };
}

/** A joint's key at a share of the clip, into `out`. */
function keyAt(c: Clip, j: number, at: number, out: Float64Array): void {
  const x = at * (c.keys - 1);
  const i = Math.min(c.keys - 2, Math.floor(x));
  const f = x - i;
  const row = c.joints.length * KEY_FLOATS;
  const p = i * row + j * KEY_FLOATS;
  const q = p + row;
  const D = c.data;
  const s = D[p] * D[q] + D[p + 1] * D[q + 1] + D[p + 2] * D[q + 2] + D[p + 3] * D[q + 3] < 0 ? -f : f;
  let l = 0;
  for (let m = 0; m < 4; m++) l += (out[m] = D[p + m] * (1 - f) + D[q + m] * s) ** 2;
  l = Math.sqrt(l) || 1;
  for (let m = 0; m < 4; m++) out[m] /= l;
  for (let m = 4; m < KEY_FLOATS; m++) out[m] = D[p + m] * (1 - f) + D[q + m] * f;
}

/** How far the feet of a cycle slide while they are down, a share of the way the body goes meanwhile: the worse foot's. */
export function slides(c: Clip, way: number): number {
  const low = c.joints.map((x) => x.toLowerCase());
  const n = c.keys - 1;
  const row = c.joints.length * KEY_FLOATS;
  const S = (c.facts?.speed ?? 0) * c.seconds;
  const d = [Math.cos(way), Math.sin(way)];
  let worst = 0;
  for (const s of SIDES) {
    const P = Array.from({ length: n + 1 }, (_, k): Vec => {
      let q: Quat = [0, 0, 0, 1];
      let at: Vec = [0, 0, 0];
      for (const j of [0, ...s.map((x) => low.indexOf(x))]) {
        const o = k * row + j * KEY_FLOATS;
        at = add(at, turn(q, [c.data[o + 4], c.data[o + 5], c.data[o + 6]]));
        q = mul(q, [c.data[o], c.data[o + 1], c.data[o + 2], c.data[o + 3]]);
      }
      return at;
    });
    const down = downKeys(P.map((x) => x[0] * d[0] + x[2] * d[1]), P.map((x) => x[1]));
    let slip = 0;
    let gone = 0;
    for (let i = 0; i < n; i++) {
      if (!down[i] || !down[(i + 1) % n]) continue;
      slip += Math.hypot(P[i + 1][0] - P[i][0] + (d[0] * S) / n, P[i + 1][2] - P[i][2] + (d[1] * S) / n);
      gone += S / n;
    }
    worst = Math.max(worst, gone > 0 ? slip / gone : 1);
  }
  return worst;
}
