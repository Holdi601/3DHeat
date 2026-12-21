//! The GPU tracks' keys built by the core over every row it holds: what the page's
//! `buildSteps` (`src/render/gpuTracks/store.ts`) builds from its own copy, which for a large
//! load is every `page_step`-th row only. Ported step for step, the same numbers on the same
//! rows (`native/vectors/tracks`, checked by `tests/track_vectors.rs` here and
//! `src/render/gpuTracks/coreKeys.test.ts` on the page):
//!
//! - each person's own position samples in time order (an events column's other rows and rows
//!   with no position left out, `positionRows`);
//! - samples that only hold a moving unit's last position marked (`heldSamples`);
//! - lossless (every sample but doubled times) when the keys fit `max_keys`, else the first of
//!   the tolerances whose dead-reckoning test brings them under it;
//! - keys in 16 bits across their chunk's span (`CHUNK_KEYS` keys, `chunkSpan`, q16), the
//!   attitude as a quaternion in four signed bytes from yaw, pitch and roll (`poseFrame`,
//!   `quatOfFrame`), a gap bit on the key before each gap in the samples (`markGaps`);
//! - each person's key range, chunk spans' offset, span of its keys and first and last key time,
//!   for the page's track table (kinds, meshes, colours, hold, dead span stay the page's).
//!
//! Every person's work is its own, so it runs on all cores. JavaScript's number rules are kept
//! where they decide a value: `Math.round` rounds halves up, `Math.min`/`max` pass NaN on and
//! order signed zeros, `Math.hypot` is V8's, and sin/cos are fdlibm's (`libm`).

use rayon::prelude::*;

use crate::people::{self, PeopleInput, PeopleRequest};
pub use crate::rowmodes::Ids;

/// Keys a chunk span holds, and the u32 of one (origin x, y, z, step, first time, time step, two spare).
pub const CHUNK_SHIFT: u32 = 6;
pub const CHUNK_KEYS: usize = 1 << CHUNK_SHIFT;
pub const CHUNK_U32: usize = 8;
/// A key's two u32: x | y << 16, z | t << 16.
pub const KEY_U32: usize = 2;
/// In a key's attitude word: a gap follows the key.
pub const GAP_BIT: u32 = 0x8000_0000;
/// Words a person's entry takes in `TrackKeys::person_words`.
pub const PERSON_U32: usize = 12;
/// A person's entry flag: its samples have gaps.
pub const PERSON_GAPS: u32 = 1;

const STEPS: f64 = 65535.0;
const MAX_GAP: f64 = 4.0;
const TOLERANCES: [f64; 8] = [0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0];
const GAP_MIN_S: f64 = 1.5;
const GAP_FACTOR: f64 = 4.0;
const GAP_MOVED_M: f64 = 1.0;

/// The rows the keys are made from: the core's role columns (and the page's roll and events).
pub struct TrackInput<'a> {
    pub px: &'a [f32],
    pub py: &'a [f32],
    pub pz: &'a [f32],
    pub time: &'a [f32],
    pub person: &'a [u32],
    pub yaw: Option<&'a [f32]>,
    pub pitch: Option<&'a [f32]>,
    /// Degrees (the `roll` column).
    pub roll: Option<&'a [f32]>,
    /// The events column's ids and, per id, whether its rows are the unit's own positions.
    pub events: Option<(Ids<'a>, &'a [bool])>,
    /// Per person: a name worn by several (no track).
    pub shared: Option<&'a [u8]>,
    pub persons: usize,
}

pub struct TrackOptions {
    /// Data units in a metre.
    pub units: f64,
    /// Most keys the GPU can hold.
    pub max_keys: usize,
}

/// A person's keys: where they are and what they span.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PersonKeys {
    pub first: u32,
    /// 0: no track (no samples, a shared name).
    pub count: u32,
    /// Where its chunk spans start in `chunks` (u32).
    pub chunk: u32,
    /// The span of its keys: origin x, y, z, position step, first time, time step (the track's slots 8-13).
    pub span: [f32; 6],
    pub t0: f32,
    pub t1: f32,
    pub gaps: bool,
}

pub struct TrackKeys {
    /// `KEY_U32` a key.
    pub keys_a: Vec<u32>,
    /// One a key: the attitude, snorm8 x4, `GAP_BIT` on a key a gap follows.
    pub keys_b: Vec<u32>,
    /// `CHUNK_U32` a chunk of `CHUNK_KEYS` keys, float32 bits.
    pub chunks: Vec<u32>,
    /// One a key where the data has turrets, guns, aircraft (`packAim`, `GEAR_UP_WORD`) or people (`people.rs`); None for none.
    pub keys_aim: Option<Vec<u32>>,
    pub persons: Vec<PersonKeys>,
    pub keys: usize,
    /// 0: every sample kept; else the metres a reduced curve stays within.
    pub tolerance: f64,
    pub samples: usize,
    pub build_ms: f64,
}

impl TrackKeys {
    /// The persons' entries as the page reads them: first, count, chunk, span (6 x f32), t0, t1 (f32), flags.
    pub fn person_words(&self) -> Vec<u32> {
        let mut out = Vec::with_capacity(self.persons.len() * PERSON_U32);
        for p in &self.persons {
            out.extend_from_slice(&[p.first, p.count, p.chunk]);
            out.extend(p.span.iter().map(|v| v.to_bits()));
            out.extend_from_slice(&[p.t0.to_bits(), p.t1.to_bits(), if p.gaps { PERSON_GAPS } else { 0 }]);
        }
        out
    }

    /// Bytes the keys and spans hold.
    pub fn bytes(&self) -> usize {
        (self.keys_a.len() + self.keys_b.len() + self.chunks.len() + self.keys_aim.as_ref().map_or(0, |a| a.len())) * 4
    }
}

// JavaScript's number rules, where the page's values depend on them.

/// `Math.round`: halves up.
pub(crate) fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// `Math.min` of two: NaN wins, -0 below 0.
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_negative() { a } else { b }
    } else if a < b {
        a
    } else {
        b
    }
}

/// `Math.max` of two: NaN wins, 0 above -0.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_positive() { a } else { b }
    } else if a > b {
        a
    } else {
        b
    }
}

/// `x | 0` of a value in u32 range or NaN (0).
fn js_u(x: f64) -> u32 {
    if x.is_nan() { 0 } else { x as i64 as u32 }
}

/// V8's `Math.hypot` of three: scaled by the largest, Kahan-summed.
fn js_hypot3(a: f64, b: f64, c: f64) -> f64 {
    let v = [a.abs(), b.abs(), c.abs()];
    let mut max = 0.0f64;
    let mut nan = false;
    for &x in &v {
        if x.is_nan() {
            nan = true;
        } else if x > max {
            max = x;
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0.0f64, 0.0f64);
    for &x in &v {
        let n = x / max;
        let s = n * n - comp;
        let p = sum + s;
        comp = (p - sum) - s;
        sum = p;
    }
    sum.sqrt() * max
}

fn q16(v: f64, o: f64, st: f64) -> f64 {
    js_max(0.0, js_min(STEPS, js_round((v - o) / st)))
}

/// A float32 as JavaScript reads it back from a `Float32Array`.
fn f32r(v: f64) -> f64 {
    v as f32 as f64
}

/// `packQuat`: snorm8 x4.
fn pack_quat(q: &[f64; 4]) -> u32 {
    let b = |x: f64| {
        let v = js_round(js_max(-1.0, js_min(1.0, x)) * 127.0);
        (if v.is_nan() { 0 } else { v as i32 }) as u32 & 0xff
    };
    b(q[0]) | (b(q[1]) << 8) | (b(q[2]) << 16) | (b(q[3]) << 24)
}

/// `quatOfFrame(poseFrame({yaw, pitch, roll}))`.
fn attitude(yaw: f64, pitch: f64, roll: f64) -> [f64; 4] {
    let (s, c) = (libm::sin(yaw), libm::cos(yaw));
    let mut f = [s, 0.0, c];
    let mut r = [-c, 0.0, s];
    let mut u = [0.0, 1.0, 0.0];
    if pitch != 0.0 && !pitch.is_nan() {
        let (cp, sp) = (libm::cos(pitch), libm::sin(pitch));
        let f2 = [f[0] * cp + u[0] * sp, f[1] * cp + u[1] * sp, f[2] * cp + u[2] * sp];
        u = [u[0] * cp - f[0] * sp, u[1] * cp - f[1] * sp, u[2] * cp - f[2] * sp];
        f = f2;
    }
    if roll != 0.0 && !roll.is_nan() {
        let (cr, sr) = (libm::cos(roll), libm::sin(roll));
        let r2 = [r[0] * cr - u[0] * sr, r[1] * cr - u[1] * sr, r[2] * cr - u[2] * sr];
        u = [u[0] * cr + r[0] * sr, u[1] * cr + r[1] * sr, u[2] * cr + r[2] * sr];
        r = r2;
    }
    let (m00, m01, m02) = (f[0], u[0], r[0]);
    let (m10, m11, m12) = (f[1], u[1], r[1]);
    let (m20, m21, m22) = (f[2], u[2], r[2]);
    let tr = m00 + m11 + m22;
    let mut q = [0.0; 4];
    if tr > 0.0 {
        let s = (tr + 1.0).sqrt() * 2.0;
        q[3] = 0.25 * s;
        q[0] = (m21 - m12) / s;
        q[1] = (m02 - m20) / s;
        q[2] = (m10 - m01) / s;
    } else if m00 > m11 && m00 > m22 {
        let s = (1.0 + m00 - m11 - m22).sqrt() * 2.0;
        q[3] = (m21 - m12) / s;
        q[0] = 0.25 * s;
        q[1] = (m01 + m10) / s;
        q[2] = (m02 + m20) / s;
    } else if m11 > m22 {
        let s = (1.0 + m11 - m00 - m22).sqrt() * 2.0;
        q[3] = (m02 - m20) / s;
        q[0] = (m01 + m10) / s;
        q[1] = 0.25 * s;
        q[2] = (m12 + m21) / s;
    } else {
        let s = (1.0 + m22 - m00 - m11).sqrt() * 2.0;
        q[3] = (m10 - m01) / s;
        q[0] = (m02 + m20) / s;
        q[1] = (m12 + m21) / s;
        q[2] = 0.25 * s;
    }
    q
}

/// The columns as f64 at a row.
struct Cols<'a> {
    px: &'a [f32],
    py: &'a [f32],
    pz: &'a [f32],
    time: &'a [f32],
}

impl Cols<'_> {
    #[inline]
    fn x(&self, r: u32) -> f64 {
        self.px[r as usize] as f64
    }
    #[inline]
    fn y(&self, r: u32) -> f64 {
        self.py[r as usize] as f64
    }
    #[inline]
    fn z(&self, r: u32) -> f64 {
        self.pz[r as usize] as f64
    }
    #[inline]
    fn t(&self, r: u32) -> f64 {
        self.time[r as usize] as f64
    }
}

/// A pointer shared by threads that each write their own part.
#[derive(Clone, Copy)]
struct Part<T>(*mut T);
unsafe impl<T> Send for Part<T> {}
unsafe impl<T> Sync for Part<T> {}

/// Rows per person in row order (time order: the rows are), own positions only: `start` (persons + 1) and the rows.
fn group(inp: &TrackInput) -> (Vec<usize>, Vec<u32>) {
    let n = inp.time.len().min(inp.px.len()).min(inp.person.len());
    let ok = |r: usize| -> bool { inp.events.is_none_or(|(ids, own)| own.get(ids.at(r) as usize).copied().unwrap_or(false)) && inp.px[r].is_finite() };
    group_rows(inp.person, inp.persons, n, &ok)
}

/// The first `n` rows that pass `ok`, by person (`start`, persons + 1) and in row order within each.
fn group_rows(person: &[u32], persons: usize, n: usize, ok: &(dyn Fn(usize) -> bool + Sync)) -> (Vec<usize>, Vec<u32>) {
    // A stable counting sort over blocks of rows, each block on a core.
    let blocks = (rayon::current_num_threads() * 2).min(n / 65536 + 1).max(1);
    let per = n.div_ceil(blocks);
    let mut counts: Vec<Vec<u32>> = (0..blocks)
        .into_par_iter()
        .map(|b| {
            let mut c = vec![0u32; persons];
            for r in b * per..((b + 1) * per).min(n) {
                let p = person[r] as usize;
                if p < persons && ok(r) {
                    c[p] += 1;
                }
            }
            c
        })
        .collect();
    let mut start = vec![0usize; persons + 1];
    for p in 0..persons {
        let mut at = start[p];
        for c in counts.iter_mut() {
            let k = c[p] as usize;
            c[p] = at as u32;
            at += k;
        }
        start[p + 1] = at;
    }
    let mut rows = vec![0u32; start[persons]];
    let out = Part(rows.as_mut_ptr());
    counts.into_par_iter().enumerate().for_each(|(b, mut at)| {
        let out = out;
        for r in b * per..((b + 1) * per).min(n) {
            let p = person[r] as usize;
            if p < persons && ok(r) {
                // SAFETY: each block writes the places its counts gave it, disjoint from every other's.
                unsafe { *out.0.add(at[p] as usize) = r as u32 };
                at[p] += 1;
            }
        }
    });
    (start, rows)
}

/// Cuts `v` into consecutive parts of the given lengths.
fn cut<'a, T>(mut v: &'a mut [T], lens: impl Iterator<Item = usize>) -> Vec<&'a mut [T]> {
    let mut out = Vec::new();
    for n in lens {
        let (a, b) = v.split_at_mut(n);
        out.push(a);
        v = b;
    }
    out
}

/// `heldSamples` for one person's rows.
fn held_person(rows: &[u32], c: &Cols, units: f64, held: &mut [u8]) {
    let b = rows.len();
    let same = |i: usize, j: usize| c.x(rows[i]) == c.x(rows[j]) && c.y(rows[i]) == c.y(rows[j]) && c.z(rows[i]) == c.z(rows[j]);
    let dist = |i: usize, j: usize| js_hypot3(c.x(rows[j]) - c.x(rows[i]), c.y(rows[j]) - c.y(rows[i]), c.z(rows[j]) - c.z(rows[i]));
    let mut k = 1;
    while k + 1 < b {
        if !same(k, k - 1) {
            k += 1;
            continue;
        }
        let mut e = k;
        while e + 1 < b && same(e + 1, k - 1) {
            e += 1;
        }
        let from = k - 1;
        if from > 0 && e < b - 1 && c.t(rows[e + 1]) - c.t(rows[from]) < MAX_GAP {
            let v_in = dist(from - 1, from) / js_max(1e-3, c.t(rows[from]) - c.t(rows[from - 1]));
            let v_out = dist(e, e + 1) / js_max(1e-3, c.t(rows[e + 1]) - c.t(rows[from]));
            if v_in > units && (v_out - v_in).abs() < 0.3 * v_in {
                for h in held.iter_mut().take(e + 1).skip(k) {
                    *h = 1;
                }
            }
        }
        k = e + 1;
    }
}

/// `choose` for one person: marks the rows kept as keys at `tol` metres; returns how many.
fn choose_person(rows: &[u32], held: &[u8], c: &Cols, tol: f64, units: f64, keep: &mut [u8]) -> usize {
    let b = rows.len();
    let tol_u = tol * units;
    let mut n = 0;
    let mut last: Option<usize> = None;
    let (mut vx, mut vy, mut vz) = (0.0f64, 0.0f64, 0.0f64);
    for k in 0..b {
        let r = rows[k];
        keep[k] = 0;
        if held[k] != 0 {
            continue;
        }
        if let Some(l) = last {
            if c.t(r) - c.t(rows[l]) < 1e-3 {
                continue;
            }
            if tol > 0.0 && k != b - 1 {
                let lr = rows[l];
                let dt = c.t(r) - c.t(lr);
                if dt < MAX_GAP {
                    let ex = c.x(r) - (c.x(lr) + vx * dt);
                    let ey = c.y(r) - (c.y(lr) + vy * dt);
                    let ez = c.z(r) - (c.z(lr) + vz * dt);
                    if ex * ex + ey * ey + ez * ez <= tol_u * tol_u {
                        continue;
                    }
                }
            }
        }
        keep[k] = 1;
        n += 1;
        let r0 = rows[k.saturating_sub(1)];
        let r1 = rows[(k + 1).min(b - 1)];
        let h = c.t(r1) - c.t(r0);
        if h > 1e-6 {
            vx = (c.x(r1) - c.x(r0)) / h;
            vy = (c.y(r1) - c.y(r0)) / h;
            vz = (c.z(r1) - c.z(r0)) / h;
        } else {
            vx = 0.0;
            vy = 0.0;
            vz = 0.0;
        }
        last = Some(k);
    }
    n
}

/// `markGaps` for one person's rows: 1 on each sample a gap follows; how many.
fn mark_gaps(rows: &[u32], c: &Cols, units: f64, out: &mut [u8]) -> usize {
    let n = rows.len();
    out.fill(0);
    if n < 3 {
        return 0;
    }
    let mut steps: Vec<f64> = Vec::with_capacity(n);
    for k in 0..n - 1 {
        let dt = c.t(rows[k + 1]) - c.t(rows[k]);
        if dt > 1e-3 {
            steps.push(dt);
        }
    }
    let m = steps.len();
    if m == 0 {
        return 0;
    }
    steps.sort_unstable_by(|a, b| a.total_cmp(b));
    let usual = steps[m >> 1];
    let least = js_max(GAP_MIN_S, GAP_FACTOR * usual);
    if steps[m - 1] <= least {
        return 0;
    }
    let moved = GAP_MOVED_M * units;
    let mut gaps = 0;
    for k in 0..n - 1 {
        let (r0, r1) = (rows[k], rows[k + 1]);
        if c.t(r1) - c.t(r0) <= least {
            continue;
        }
        let (dx, dy, dz) = (c.x(r1) - c.x(r0), c.y(r1) - c.y(r0), c.z(r1) - c.z(r0));
        if dx * dx + dy * dy + dz * dz <= moved * moved {
            continue;
        }
        out[k] = 1;
        gaps += 1;
    }
    gaps
}

/// The span of a person's kept keys (the track's slots 8-13), its first and last key time; None for no keys.
fn span_of(rows: &[u32], keep: &[u8], c: &Cols) -> Option<([f32; 6], f32, f32)> {
    let (mut x0, mut y0, mut z0, mut x1, mut y1, mut z1) = (f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let (mut t0, mut t1) = (f64::INFINITY, f64::NEG_INFINITY);
    for (k, &r) in rows.iter().enumerate() {
        if keep[k] == 0 {
            continue;
        }
        x0 = js_min(x0, c.x(r));
        x1 = js_max(x1, c.x(r));
        y0 = js_min(y0, c.y(r));
        y1 = js_max(y1, c.y(r));
        z0 = js_min(z0, c.z(r));
        z1 = js_max(z1, c.z(r));
        t0 = js_min(t0, c.t(r));
        t1 = js_max(t1, c.t(r));
    }
    // `!(t1k >= t0k)`: no keys, or a time that is not a number.
    if t1 < t0 || t1.is_nan() || t0.is_nan() {
        return None;
    }
    let step = js_max(js_max(js_max(x1 - x0, y1 - y0), z1 - z0), 1e-6) / STEPS;
    let t_step = js_max(t1 - t0, 1e-6) / STEPS;
    Some(([x0 as f32, y0 as f32, z0 as f32, step as f32, t0 as f32, t_step as f32], t0 as f32, t1 as f32))
}

/// `retime` (`src/data/retime.ts`): each kept key's time evened out where the recording stamped it late
/// or early (bunched packets), from its neighbours' pace along the track. Same arithmetic in the same
/// order as the page's, so the keys match bit for bit.
const RETIME_SIDE: usize = 3;
const RETIME_BREAK_S: f64 = 1.5;
const RETIME_FIT: f64 = 0.2;
const RETIME_MOST: f64 = 1.5;
const RETIME_LEAST: f64 = 0.25;
const RETIME_PACE: f64 = 1.5;
const RETIME_MOVING: f64 = 0.05;
const RETIME_PASSES: usize = 2;

fn retime(kept: &[u32], c: &Cols, units: f64) -> Vec<f64> {
    let n = kept.len();
    let mut out: Vec<f64> = kept.iter().map(|&r| c.t(r)).collect();
    if n < 2 * RETIME_SIDE + 1 {
        return out;
    }
    let mut s = vec![0.0f64; n];
    for i in 1..n {
        let (a, b) = (kept[i - 1], kept[i]);
        s[i] = s[i - 1] + js_hypot3(c.x(b) - c.x(a), c.y(b) - c.y(a), c.z(b) - c.z(a));
    }
    for _ in 0..RETIME_PASSES {
        let was = out.clone();
        even_pass(&was, &s, RETIME_MOVING * units, &mut out);
    }
    out
}

struct Line {
    slope: f64,
    ms: f64,
    mt: f64,
    scatter: f64,
    worst: usize,
}

fn retime_line(time: &[f64], s: &[f64], a: usize, b: usize, used: &[bool]) -> Option<Line> {
    let (mut m, mut ms, mut mt) = (0.0f64, 0.0f64, 0.0f64);
    for k in a..=b {
        if !used[k - a] {
            continue;
        }
        ms += s[k];
        mt += time[k];
        m += 1.0;
    }
    if m < 3.0 {
        return None;
    }
    ms /= m;
    mt /= m;
    let (mut sst, mut sss) = (0.0f64, 0.0f64);
    for k in a..=b {
        if !used[k - a] {
            continue;
        }
        let ds = s[k] - ms;
        sst += ds * (time[k] - mt);
        sss += ds * ds;
    }
    if !(sss > 0.0) {
        return None;
    }
    let slope = sst / sss;
    let (mut scatter, mut worst, mut far) = (0.0f64, 0usize, -1.0f64);
    for k in a..=b {
        if !used[k - a] {
            continue;
        }
        let e = (time[k] - (mt + slope * (s[k] - ms))).abs();
        scatter += e * e;
        if e > far {
            far = e;
            worst = k;
        }
    }
    Some(Line { slope, ms, mt, scatter: (scatter / m).sqrt(), worst })
}

fn even_pass(time: &[f64], s: &[f64], moving: f64, out: &mut [f64]) {
    let n = time.len();
    let mut last = f64::NEG_INFINITY;
    let mut used = [false; 2 * RETIME_SIDE + 1];
    for i in 0..n {
        let own = time[i];
        let mut t = own;
        let (mut a, mut b) = (i, i);
        while a > 0 && i - a < RETIME_SIDE && time[a] - time[a - 1] < RETIME_BREAK_S {
            a -= 1;
        }
        while b < n - 1 && b - i < RETIME_SIDE && time[b + 1] - time[b] < RETIME_BREAK_S {
            b += 1;
        }
        let count = b - a;
        if i >= a + 2 && b >= i + 2 {
            let usual = (time[b] - time[a]) / count as f64;
            let (mut lo, mut hi) = (f64::INFINITY, 0.0f64);
            for k in a + 1..=b {
                let step = s[k] - s[k - 1];
                if step < lo {
                    lo = step;
                }
                if step > hi {
                    hi = step;
                }
            }
            if usual > 0.0 && (s[b] - s[a]) / count as f64 > moving && lo > 0.0 && hi < RETIME_PACE * lo {
                for k in a..=b {
                    used[k - a] = k != i;
                }
                let mut fit = retime_line(time, s, a, b, &used);
                if let Some(f) = &fit {
                    if f.scatter >= RETIME_FIT * usual && count >= 5 {
                        used[f.worst - a] = false;
                        fit = retime_line(time, s, a, b, &used);
                    }
                }
                if let Some(f) = fit {
                    if f.slope > 0.0 && f.scatter < RETIME_FIT * usual {
                        let even = f.mt + f.slope * (s[i] - f.ms);
                        let off = (even - own).abs();
                        if off >= RETIME_LEAST * usual && off < RETIME_MOST * usual {
                            t = even;
                        }
                    }
                }
            }
        }
        if !(t > last + 1e-3) || (i + 1 < n && !(t < time[i + 1] - 1e-3)) {
            t = own;
        }
        if !(t > last + 1e-3) {
            t = last + 1e-3;
        }
        out[i] = t;
        last = t;
    }
}

/// `chunkSpan`: the span of kept rows `kept[from..to]` into `out` (float32 bits).
fn chunk_span(kept: &[u32], times: &[f64], c: &Cols, out: &mut [u32]) {
    let (mut x0, mut y0, mut z0, mut x1, mut y1, mut z1) = (f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &r in kept {
        x0 = js_min(x0, c.x(r));
        x1 = js_max(x1, c.x(r));
        y0 = js_min(y0, c.y(r));
        y1 = js_max(y1, c.y(r));
        z0 = js_min(z0, c.z(r));
        z1 = js_max(z1, c.z(r));
    }
    let (ox, oy, oz) = (f32r(x0), f32r(y0), f32r(z0));
    let st = (js_max(js_max(js_max(x1 - ox, y1 - oy), z1 - oz), 1e-6) / STEPS) * (1.0 + 1e-6);
    let t0 = f32r(times[0]);
    let ts = (js_max(times[times.len() - 1] - t0, 1e-6) / STEPS) * (1.0 + 1e-6);
    out[0] = (ox as f32).to_bits();
    out[1] = (oy as f32).to_bits();
    out[2] = (oz as f32).to_bits();
    out[3] = (st as f32).to_bits();
    out[4] = (t0 as f32).to_bits();
    out[5] = (ts as f32).to_bits();
}

/// One person's keys, attitudes and chunk spans into their parts; whether a gap bit was set.
#[allow(clippy::too_many_arguments)]
fn fill_person(rows: &[u32], keep: &[u8], c: &Cols, inp: &TrackInput, units: f64, keys_a: &mut [u32], keys_b: &mut [u32], chunks: &mut [u32]) -> bool {
    let kept: Vec<u32> = rows.iter().zip(keep).filter(|(_, &k)| k != 0).map(|(&r, _)| r).collect();
    let m = kept.len();
    let times = retime(&kept, c, units);
    let mut last_qt = -1.0f64;
    for n in 0..m {
        let r = kept[n];
        let ci = (n / CHUNK_KEYS) * CHUNK_U32;
        if n % CHUNK_KEYS == 0 {
            chunk_span(&kept[n..(n + CHUNK_KEYS).min(m)], &times[n..(n + CHUNK_KEYS).min(m)], c, &mut chunks[ci..ci + CHUNK_U32]);
            last_qt = -1.0;
        }
        let f = |k: usize| f32::from_bits(chunks[ci + k]) as f64;
        let st = f(3);
        let qt = js_min(STEPS, js_max(last_qt + 1.0, q16(times[n], f(4), f(5))));
        last_qt = qt;
        keys_a[n * 2] = js_u(q16(c.x(r), f(0), st)) | (js_u(q16(c.y(r), f(1), st)) << 16);
        keys_a[n * 2 + 1] = js_u(q16(c.z(r), f(2), st)) | (js_u(qt) << 16);
        if let Some(yaw) = inp.yaw {
            let rl = inp.roll.map_or(0.0, |v| (v[r as usize] as f64 * std::f64::consts::PI) / 180.0);
            let pitch = inp.pitch.map_or(0.0, |v| {
                let p = v[r as usize] as f64;
                if p.is_nan() { 0.0 } else { p }
            });
            let mut q = attitude(std::f64::consts::PI - yaw[r as usize] as f64, pitch, if rl.is_finite() { rl } else { 0.0 });
            if q[3] < 0.0 {
                for v in q.iter_mut() {
                    *v = -*v;
                }
            }
            keys_b[n] = pack_quat(&q);
        } else {
            keys_b[n] = 0;
        }
    }
    let mut marks = vec![0u8; rows.len()];
    if mark_gaps(rows, c, units, &mut marks) == 0 {
        return false;
    }
    let mut gaps = false;
    let mut cur: i64 = -1;
    let mut n: i64 = 0;
    for k in 0..rows.len() {
        if keep[k] != 0 {
            cur = n;
            n += 1;
        }
        if marks[k] != 0 && cur >= 0 && cur < m as i64 - 1 && keys_b[cur as usize] & GAP_BIT == 0 {
            keys_b[cur as usize] |= GAP_BIT;
            gaps = true;
        }
    }
    gaps
}

/// Every person's keys; None when they do not fit `max_keys` even at the coarsest tolerance.
pub fn build_keys(inp: &TrackInput, o: &TrackOptions) -> Option<TrackKeys> {
    build_keys_with(inp, o, None, None, None)
}

/// `build_keys` with the turret, gun and landing gear at each key (`aimKeys`) where `aim` or `gear` says, and how `people` hold themselves.
pub fn build_keys_with(inp: &TrackInput, o: &TrackOptions, aim: Option<&AimInput>, gear: Option<&GearInput>, crowd: Option<&PeopleInput>) -> Option<TrackKeys> {
    let t_start = std::time::Instant::now();
    let c = Cols { px: inp.px, py: inp.py, pz: inp.pz, time: inp.time };
    let persons = inp.persons;
    let (start, rows) = group(inp);
    let samples = rows.len();
    let lens = || (0..persons).map(|p| start[p + 1] - start[p]);
    let row_parts: Vec<&[u32]> = (0..persons).map(|p| &rows[start[p]..start[p + 1]]).collect();

    let mut held = vec![0u8; samples];
    cut(&mut held, lens()).into_par_iter().zip(row_parts.par_iter()).for_each(|(h, r)| held_person(r, &c, o.units, h));
    let mut keep = vec![0u8; samples];
    let choose = |keep: &mut Vec<u8>, tol: f64| -> usize {
        cut(keep, lens()).into_par_iter().zip(row_parts.par_iter()).enumerate().map(|(p, (k, r))| choose_person(r, &held[start[p]..start[p + 1]], &c, tol, o.units, k)).sum()
    };
    let mut tolerance = 0.0;
    let mut keys = choose(&mut keep, 0.0);
    for tol in TOLERANCES {
        if keys <= o.max_keys {
            break;
        }
        tolerance = tol;
        keys = choose(&mut keep, tol);
    }
    if keys > o.max_keys {
        return None;
    }

    // Each person's span and key count; the ones that get a track laid out one after the other.
    let mut entries: Vec<(PersonKeys, usize)> = (0..persons)
        .into_par_iter()
        .map(|p| {
            let (a, b) = (start[p], start[p + 1]);
            if a >= b || inp.shared.is_some_and(|s| s.get(p).copied().unwrap_or(0) != 0) {
                return (PersonKeys::default(), 0);
            }
            let k = &keep[a..b];
            match span_of(&rows[a..b], k, &c) {
                Some((span, t0, t1)) => {
                    let n = k.iter().filter(|&&v| v != 0).count();
                    (PersonKeys { count: n as u32, span, t0, t1, ..Default::default() }, n)
                }
                None => (PersonKeys::default(), 0),
            }
        })
        .collect();
    let (mut key, mut chunk) = (0usize, 0usize);
    for (e, n) in entries.iter_mut().filter(|e| e.1 > 0) {
        e.first = key as u32;
        e.chunk = chunk as u32;
        key += *n;
        chunk += n.div_ceil(CHUNK_KEYS) * CHUNK_U32;
    }
    let mut keys_a = vec![0u32; key * KEY_U32];
    let mut keys_b = vec![0u32; key];
    let mut chunks = vec![0u32; chunk];
    let a_parts = cut(&mut keys_a, entries.iter().map(|e| e.1 * KEY_U32));
    let b_parts = cut(&mut keys_b, entries.iter().map(|e| e.1));
    let c_parts = cut(&mut chunks, entries.iter().map(|e| e.1.div_ceil(CHUNK_KEYS) * CHUNK_U32));
    let gaps: Vec<bool> = a_parts
        .into_par_iter()
        .zip(b_parts)
        .zip(c_parts)
        .enumerate()
        .map(|(p, ((ka, kb), kc))| if entries[p].1 == 0 { false } else { fill_person(row_parts[p], &keep[start[p]..start[p + 1]], &c, inp, o.units, ka, kb, kc) })
        .collect();
    let keys_aim = aim_keys(inp, &c, o.units, aim, gear, crowd, &row_parts, &keep, &start, &entries, key);
    let persons_out: Vec<PersonKeys> = entries.into_iter().zip(gaps).map(|((e, _), g)| PersonKeys { gaps: g, ..e }).collect();
    Some(TrackKeys { keys_a, keys_b, chunks, keys_aim, persons: persons_out, keys: key, tolerance, samples, build_ms: t_start.elapsed().as_secs_f64() * 1000.0 })
}

// ---------------------------------------------------------------- the viewer's rows by the keys

/// The rows of a load the viewer keeps when it holds `budget` of them, chosen as the keys are
/// (the figure overlay's thinned copy, `Dataset::new_with`): each person's own position samples
/// at the first tolerance (none, then `TOLERANCES`) whose dead-reckoning test brings them and the
/// rest under `budget`, and every row that is not an own position sample (an events column's
/// other rows, a row of no position or no known person) whole. So the viewer's copy follows each
/// unit within that tolerance of every row, where every k-th row cuts its corners, and keeps every
/// event. Rows in order, and the tolerance (metres); None when even the widest does not fit.
pub fn key_rows(inp: &TrackInput, units: f64, budget: usize) -> Option<(Vec<u32>, f64)> {
    let c = Cols { px: inp.px, py: inp.py, pz: inp.pz, time: inp.time };
    let n = inp.time.len().min(inp.px.len()).min(inp.person.len());
    let persons = inp.persons;
    let (start, rows) = group(inp);
    let samples = rows.len();
    let others = n - samples;
    if others > budget {
        return None;
    }
    let lens = || (0..persons).map(|p| start[p + 1] - start[p]);
    let row_parts: Vec<&[u32]> = (0..persons).map(|p| &rows[start[p]..start[p + 1]]).collect();
    let mut held = vec![0u8; samples];
    cut(&mut held, lens()).into_par_iter().zip(row_parts.par_iter()).for_each(|(h, r)| held_person(r, &c, units, h));
    let mut keep = vec![0u8; samples];
    let choose = |keep: &mut Vec<u8>, tol: f64| -> usize {
        cut(keep, lens()).into_par_iter().zip(row_parts.par_iter()).enumerate().map(|(p, (k, r))| choose_person(r, &held[start[p]..start[p + 1]], &c, tol, units, k)).sum()
    };
    let mut tolerance = 0.0;
    let mut kept = choose(&mut keep, 0.0);
    for tol in TOLERANCES {
        if others + kept <= budget {
            break;
        }
        tolerance = tol;
        kept = choose(&mut keep, tol);
    }
    if others + kept > budget {
        return None;
    }
    // Every row that is not a sample, and the samples kept: marked, then read off in order.
    let mut mark = vec![1u8; n];
    for &r in &rows {
        mark[r as usize] = 0;
    }
    for (k, &r) in rows.iter().enumerate() {
        if keep[k] != 0 {
            mark[r as usize] = 1;
        }
    }
    drop(keep);
    drop(held);
    let out: Vec<u32> = (0..n as u32).filter(|&r| mark[r as usize] != 0).collect();
    Some((out, tolerance))
}

// ---------------------------------------------------------------- turrets, guns, landing gear

/// A key's aim word with no turret or gun whose landing gear is up (`GEAR_UP_WORD`).
pub const GEAR_UP_WORD: u32 = (0xffff << 16) | 0xfffe;
const DEG: f64 = std::f64::consts::PI / 180.0;
const TAU: f64 = 2.0 * std::f64::consts::PI;
const PI: f64 = std::f64::consts::PI;

/// Where turrets and guns point (`figures/aim.ts` `aimSteps`), the decisions the page made over its rows
/// (degrees or radians, a turret column left out) and the columns, the core's.
pub struct AimInput<'a> {
    /// The turret's yaw column; radians where `yaw_radians`, else degrees.
    pub yaw: Option<&'a [f32]>,
    pub yaw_radians: bool,
    /// The gun's elevation, degrees; else World of Tanks' gun step (0-63).
    pub pitch: Option<&'a [f32]>,
    pub step: Option<&'a [f32]>,
    /// Where the player looks in the world (compass degrees, degrees up), and the hull (radians).
    pub view_yaw: Option<&'a [f32]>,
    pub view_pitch: Option<&'a [f32]>,
    pub hull_yaw: Option<&'a [f32]>,
    pub hull_pitch: Option<&'a [f32]>,
    /// The turret column lies as far from the view as random angles (`turretOffView`): left out.
    pub dropped: bool,
    /// The kind column and, per category, whether it flies (no turret from its view).
    pub kind: Option<(Ids<'a>, &'a [bool])>,
    /// The alive column (below 0.5: dead), the events column and per category whether it is a death.
    pub alive: Option<&'a [f32]>,
    pub death: Option<(Ids<'a>, &'a [bool])>,
    /// The gun's elevation is radians (rows per gun), not degrees.
    pub pitch_radians: bool,
    /// Rows per gun (`perGun` in aim.ts): the gun index column and the weapon column with, per category, whether
    /// it is the main gun. The yaw and pitch are taken from the first main gun's rows only (gun 0).
    pub gun: Option<(&'a [f32], Option<(Ids<'a>, &'a [bool])>)>,
}

/// Landing gear (`figures/gearstate.ts`): the gear and height-above-ground columns, and per person 1 for an
/// aeroplane, 2 for a helicopter (0: neither; the page's figures say).
pub struct GearInput<'a> {
    pub gear: Option<&'a [f32]>,
    pub agl: Option<&'a [f32]>,
    pub flying: &'a [u8],
}

fn fround(v: f64) -> f64 {
    v as f32 as f64
}

/// `packAim`.
pub fn pack_aim(yaw: f64, pitch: f64) -> u32 {
    let y = if yaw.is_finite() { (js_round((((yaw + PI) % TAU + TAU) % TAU) / TAU * 65534.0) % 65534.0) as u32 } else { 0xffff };
    let p = if pitch.is_finite() { js_round((js_max(-PI / 2.0, js_min(PI / 2.0, pitch)) + PI / 2.0) / PI * 65534.0) as u32 } else { 0xffff };
    y | (p << 16)
}

/// `lerpAngle`.
fn lerp_angle(a: f64, b: f64, f: f64) -> f64 {
    if !a.is_finite() {
        return b;
    }
    if !b.is_finite() {
        return a;
    }
    let mut d = (b - a) % TAU;
    if d > PI {
        d -= TAU;
    }
    if d < -PI {
        d += TAU;
    }
    a + d * f
}

/// `fromWorld` at one row: `world` (degrees) less `hull` (radians), a half turn either way, as float32.
fn from_world(world: f32, hull: f32) -> f64 {
    if !world.is_finite() || !hull.is_finite() {
        return f64::NAN;
    }
    let mut a = (world as f64 * DEG - hull as f64) % TAU;
    if a > PI {
        a -= TAU;
    }
    if a < -PI {
        a += TAU;
    }
    fround(a)
}

impl AimInput<'_> {
    /// Whether the data has a turret or gun at all (`aimOf` not null).
    fn any(&self) -> bool {
        let own = !self.dropped && (self.yaw.is_some() || self.pitch.is_some() || self.step.is_some());
        own || self.view_yaw.is_some() && self.hull_yaw.is_some() || self.view_pitch.is_some() && self.hull_pitch.is_some()
    }

    /// One person's turret yaw and gun pitch at each of its rows (`rows`, in time order), as `aimSteps` leaves them:
    /// own columns, filled from the view where it has none, a wreck's frozen at its last living aim.
    fn person(&self, rows: &[u32], time: &[f32]) -> (Option<Vec<f32>>, Option<Vec<f32>>) {
        let yaw_col = if self.dropped { None } else { self.yaw };
        let pitch_col = if self.dropped { None } else { self.pitch };
        let step_col = if self.dropped || self.pitch.is_some() { None } else { self.step };
        // `firstGunOnly`: rows per gun give the aim of gun 0 of the main gun alone.
        let first_gun = |r: u32| match self.gun {
            None => true,
            Some((g, w)) => g[r as usize] == 0.0 && w.is_none_or(|(ids, main)| main.get(ids.at(r as usize) as usize).copied().unwrap_or(false)),
        };
        let mut y: Option<Vec<f32>> = yaw_col.map(|v| {
            rows.iter()
                .map(|&r| {
                    if !first_gun(r) {
                        f32::NAN
                    } else if self.yaw_radians {
                        v[r as usize]
                    } else {
                        fround(v[r as usize] as f64 * DEG) as f32
                    }
                })
                .collect()
        });
        let mut p: Option<Vec<f32>> = pitch_col
            .map(|v| {
                rows.iter()
                    .map(|&r| {
                        if !first_gun(r) {
                            f32::NAN
                        } else if self.pitch_radians {
                            v[r as usize]
                        } else {
                            fround(v[r as usize] as f64 * DEG) as f32
                        }
                    })
                    .collect()
            })
            .or_else(|| {
            step_col.map(|v| {
                rows.iter()
                    .map(|&r| {
                        let st = v[r as usize] as f64;
                        if st.is_finite() { fround((20.0 + (-28.0 * st) / 63.0) * DEG) as f32 } else { f32::NAN }
                    })
                    .collect()
            })
        });
        let vy = match (self.view_yaw, self.hull_yaw) {
            (Some(w), Some(h)) => Some(rows.iter().map(|&r| from_world(w[r as usize], h[r as usize]) as f32).collect::<Vec<f32>>()),
            _ => None,
        };
        let vp = match (self.view_pitch, self.hull_pitch) {
            (Some(w), Some(h)) => Some(rows.iter().map(|&r| from_world(w[r as usize], h[r as usize]) as f32).collect::<Vec<f32>>()),
            _ => None,
        };
        // `fillFromView`: a person with no turret row of its own takes its view, unless it flies.
        if vy.is_some() || vp.is_some() {
            let fin = |v: &Option<Vec<f32>>, i: usize| v.as_ref().is_some_and(|v| v[i].is_finite());
            let own = (y.is_some() || p.is_some()) && (0..rows.len()).any(|i| fin(&y, i) || fin(&p, i));
            if y.is_none() && vy.is_some() {
                y = Some(vec![f32::NAN; rows.len()]);
            }
            if p.is_none() && vp.is_some() {
                p = Some(vec![f32::NAN; rows.len()]);
            }
            if !own {
                for (i, &r) in rows.iter().enumerate() {
                    if let Some((ids, flies)) = self.kind {
                        if flies.get(ids.at(r as usize) as usize).copied().unwrap_or(false) {
                            continue;
                        }
                    }
                    let a = vy.as_ref().map_or(f32::NAN, |v| v[i]);
                    let b = vp.as_ref().map_or(f32::NAN, |v| v[i]);
                    if !a.is_finite() && !b.is_finite() {
                        continue;
                    }
                    if let Some(y) = y.as_mut() {
                        y[i] = a;
                    }
                    if let Some(p) = p.as_mut() {
                        p[i] = b;
                    }
                }
            }
        }
        // `freezeDead`: its alive column below a half, or at or after its first death.
        if (y.is_some() || p.is_some()) && (self.alive.is_some() || self.death.is_some()) {
            let mut died = f64::INFINITY;
            if let Some((ids, death)) = self.death {
                for &r in rows {
                    if death.get(ids.at(r as usize) as usize).copied().unwrap_or(false) && (time[r as usize] as f64) < died {
                        died = time[r as usize] as f64;
                    }
                }
            }
            let (mut ly, mut lp) = (f32::NAN, f32::NAN);
            for (i, &r) in rows.iter().enumerate() {
                let dead = self.alive.is_some_and(|a| a[r as usize] < 0.5) || (self.death.is_some() && time[r as usize] as f64 >= died);
                if !dead {
                    if let Some(v) = y.as_ref().map(|y| y[i]).filter(|v| v.is_finite()) {
                        ly = v;
                    }
                    if let Some(v) = p.as_ref().map(|p| p[i]).filter(|v| v.is_finite()) {
                        lp = v;
                    }
                    continue;
                }
                if let Some(y) = y.as_mut() {
                    y[i] = ly;
                }
                if let Some(p) = p.as_mut() {
                    p[i] = lp;
                }
            }
        }
        (y, p)
    }
}

/// One track's landing gear up (1) or down (0) at each of its keys (`gearUpKeys`; `rows` its keys' rows).
fn gear_up_keys(g: &GearInput, c: &Cols, rows: &[u32], units: f64, heli: bool, out: &mut [u8]) {
    let n = rows.len();
    let mut lowest = f64::INFINITY;
    if g.agl.is_none() {
        for &r in rows {
            if c.y(r) < lowest {
                lowest = c.y(r);
            }
        }
    }
    let (low, slow) = if heli { (30.0, 25.0) } else { (300.0, 90.0) };
    for k in 0..n {
        let r = rows[k];
        let gv = g.gear.map_or(f64::NAN, |v| v[r as usize] as f64);
        if gv.is_finite() {
            out[k] = if (if gv > 1.5 { gv / 100.0 } else { gv }) < 0.5 { 1 } else { 0 };
            continue;
        }
        let a = match g.agl.map(|v| v[r as usize] as f64).filter(|v| v.is_finite()) {
            Some(v) => v,
            None => (c.y(r) - lowest) / units,
        };
        if !a.is_finite() || a < 5.0 {
            out[k] = 0;
            continue;
        }
        let ra = rows[k.saturating_sub(1)];
        let rb = rows[(k + 1).min(n - 1)];
        let dt = c.t(rb) - c.t(ra);
        let v = if dt > 0.0 { js_hypot3(c.x(rb) - c.x(ra), c.y(rb) - c.y(ra), c.z(rb) - c.z(ra)) / units / dt } else { 0.0 };
        out[k] = if a < low && v < slow { 0 } else { 1 };
    }
}

/// `aimKeys`: the turret and gun at each key (`Aim.at` at the key's row and time), an aircraft's gear up where
/// it is (`GEAR_UP_WORD` on a key with no aim); None where the data has neither.
#[allow(clippy::too_many_arguments)]
fn aim_keys(inp: &TrackInput, c: &Cols, units: f64, aim: Option<&AimInput>, gear: Option<&GearInput>, crowd: Option<&PeopleInput>, row_parts: &[&[u32]], keep: &[u8], start: &[usize], entries: &[(PersonKeys, usize)], keys: usize) -> Option<Vec<u32>> {
    let aim = aim.filter(|a| a.any());
    let flying = |p: usize| gear.map_or(0, |g| g.flying.get(p).copied().unwrap_or(0));
    let any_flying = gear.is_some() && entries.iter().enumerate().any(|(p, e)| e.1 > 0 && flying(p) != 0);
    let crowd = crowd.filter(|c| entries.iter().enumerate().any(|(p, e)| e.1 > 0 && c.is_person(p)));
    let places = people::Places { px: inp.px, py: inp.py, pz: inp.pz, time: inp.time, yaw: inp.yaw, units };
    if aim.is_none() && !any_flying && crowd.is_none() {
        return None;
    }
    // Every row of each person, in row order (`personRowsSteps`), for the turret's last and next sample.
    let all = aim.map(|_| {
        let n = inp.time.len().min(inp.person.len());
        group_rows(inp.person, inp.persons, n, &|_| true)
    });
    let mut out = vec![0xffff_ffffu32; keys];
    let parts = cut(&mut out, entries.iter().map(|e| e.1));
    parts.into_par_iter().enumerate().for_each(|(p, o)| {
        if o.is_empty() {
            return;
        }
        let kept: Vec<u32> = row_parts[p].iter().zip(&keep[start[p]..start[p + 1]]).filter(|(_, &k)| k != 0).map(|(&r, _)| r).collect();
        let person = crowd.filter(|c| c.is_person(p));
        let mut pitches = vec![f64::NAN; if person.is_some() { kept.len() } else { 0 }];
        if let (Some(a), Some((s, rows))) = (aim, all.as_ref()) {
            let mine = &rows[s[p]..s[p + 1]];
            let (y, pt) = a.person(mine, inp.time);
            if y.is_some() || pt.is_some() {
                let has = |i: usize| y.as_ref().is_some_and(|v| v[i].is_finite()) || pt.as_ref().is_some_and(|v| v[i].is_finite());
                // `Aim.build`: each row's last aim at or before it, each aim's next.
                let mut prev = vec![-1i64; mine.len()];
                let mut next = vec![-1i64; mine.len()];
                let mut last = -1i64;
                for i in 0..mine.len() {
                    if has(i) {
                        last = i as i64;
                    }
                    prev[i] = last;
                }
                let mut after = -1i64;
                for i in (0..mine.len()).rev() {
                    next[i] = after;
                    if has(i) {
                        after = i as i64;
                    }
                }
                let tm = |i: i64| inp.time[mine[i as usize] as usize] as f64;
                for (k, &r) in kept.iter().enumerate() {
                    let Ok(i) = mine.binary_search(&r) else { continue };
                    let t = inp.time[r as usize] as f64;
                    let (mut yaw, mut pitch) = (f64::NAN, f64::NAN);
                    let a0 = prev[i];
                    if a0 >= 0 {
                        let b0 = next[a0 as usize];
                        let ta = tm(a0);
                        let f = if b0 >= 0 && tm(b0) > ta && t > ta { ((t - ta) / (tm(b0) - ta)).min(1.0) } else { 0.0 };
                        if let Some(v) = y.as_ref() {
                            let ya = v[a0 as usize] as f64;
                            yaw = if f > 0.0 { lerp_angle(ya, v[b0 as usize] as f64, f) } else { ya };
                        }
                        if let Some(v) = pt.as_ref() {
                            let pa = v[a0 as usize] as f64;
                            let pb = if f > 0.0 { v[b0 as usize] as f64 } else { pa };
                            pitch = if pb.is_finite() { pa + (pb - pa) * f } else { pa };
                        }
                    }
                    o[k] = pack_aim(yaw, pitch);
                    if let Some(v) = pitches.get_mut(k) {
                        *v = pitch;
                    }
                }
            } else {
                for v in o.iter_mut() {
                    *v = pack_aim(f64::NAN, f64::NAN);
                }
            }
        }
        if let Some(g) = gear.filter(|_| flying(p) != 0) {
            let mut up = vec![0u8; kept.len()];
            gear_up_keys(g, c, &kept, units, flying(p) == 2, &mut up);
            for (v, u) in o.iter_mut().zip(up) {
                if u != 0 && *v == 0xffff_ffff {
                    *v = GEAR_UP_WORD;
                }
            }
        }
        // A person's keys say their stride, stance and the like in place of a turret.
        if let Some(c) = person {
            people::words(c, &places, p, &kept, &|k| pitches[k], o);
        }
    });
    Some(out)
}

/// What the page asks the core to build tracks with (`viewport_core_tracks`).
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackRequest {
    pub max_keys: u64,
    pub units: f64,
    pub persons: u32,
    /// The events column's name and, per category id, whether its rows are own positions.
    pub events: Option<String>,
    #[serde(default)]
    pub own: Vec<u8>,
    /// The roll column's name (degrees).
    pub roll: Option<String>,
    /// Turrets and guns, where the data has them (`AimInput`, columns by name).
    pub aim: Option<AimRequest>,
    /// Landing gear, where tracks fly (`GearInput`).
    pub gear: Option<GearRequest>,
    /// How the people hold themselves, where tracks are people with joints (`PeopleInput`).
    pub people: Option<PeopleRequest>,
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AimRequest {
    pub yaw: Option<String>,
    pub yaw_radians: bool,
    pub pitch: Option<String>,
    pub step: Option<String>,
    pub view_yaw: Option<String>,
    pub view_pitch: Option<String>,
    pub dropped: bool,
    pub kind: Option<String>,
    pub airborne: Vec<u8>,
    pub alive: Option<String>,
    pub events: Option<String>,
    pub death: Vec<u8>,
    /// Rows per gun (`AimInput::gun`): the gun index column, the weapon column and per weapon whether it is the main gun.
    pub gun_id: Option<String>,
    pub weapon: Option<String>,
    pub main_gun: Vec<u8>,
    pub pitch_radians: bool,
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GearRequest {
    pub gear: Option<String>,
    pub agl: Option<String>,
    pub flying: Vec<u8>,
}

/// The keys of a dataset the core holds, over every row of it.
pub fn build_for(ds: &crate::dataset::Dataset, req: &TrackRequest) -> anyhow::Result<Option<TrackKeys>> {
    use crate::dataset::View;
    use anyhow::anyhow;
    let a = req.aim.clone().unwrap_or_default();
    let g = req.gear.clone().unwrap_or_default();
    let w = req.people.clone().unwrap_or_default();
    let opt = [req.roll.as_deref(), req.events.as_deref(), a.yaw.as_deref(), a.pitch.as_deref(), a.step.as_deref(), a.view_yaw.as_deref(), a.view_pitch.as_deref(), a.kind.as_deref(), a.alive.as_deref(), a.events.as_deref(), g.gear.as_deref(), g.agl.as_deref(), a.gun_id.as_deref(), a.weapon.as_deref(), w.stance.as_deref(), w.crouch.as_deref(), w.prone.as_deref(), w.downed.as_deref(), w.lean.as_deref(), w.air.as_deref()];
    for n in opt.into_iter().flatten() {
        ds.ensure_column(n)?;
    }
    let mut names = vec!["@px", "@py", "@pz", "@time", "@person", "@yaw", "@pitch", "@personShared"];
    names.extend(opt.iter().map(|n| n.unwrap_or("\0")));
    ds.with_views(&names, |v| {
        let f32s = |i: usize| match v[i] {
            Some(View::F32(x)) => Some(x),
            _ => None,
        };
        let need = |i: usize| f32s(i).ok_or_else(|| anyhow!("no column {}", names[i]));
        let person = match v[4] {
            Some(View::U32(x)) => x,
            _ => return Ok(None),
        };
        let shared = match v[7] {
            Some(View::U8(x)) => Some(x),
            _ => None,
        };
        let own: Vec<bool> = req.own.iter().map(|&b| b != 0).collect();
        let events = match (req.events.as_ref(), Ids::of(v[9])) {
            (Some(_), Some(ids)) => Some((ids, &own[..])),
            (Some(n), _) => return Err(anyhow!("no events column {n}")),
            _ => None,
        };
        let roll = match req.roll.as_ref() {
            Some(n) => Some(f32s(8).ok_or_else(|| anyhow!("no roll column {n}"))?),
            None => None,
        };
        let Some(time) = f32s(3) else { return Ok(None) };
        let inp = TrackInput { px: need(0)?, py: need(1)?, pz: need(2)?, time, person, yaw: f32s(5), pitch: f32s(6), roll, events, shared, persons: (req.persons as usize).max(1) };
        // A column the page named that the core does not hold as numbers: the keys are not built (the page's are drawn).
        let num = |i: usize, named: &Option<String>| -> anyhow::Result<Option<&[f32]>> {
            match named {
                Some(n) => Ok(Some(f32s(i).ok_or_else(|| anyhow!("no column {n}"))?)),
                None => Ok(None),
            }
        };
        let cat = |i: usize, named: &Option<String>, flags: &[u8]| -> anyhow::Result<Option<(Ids, Vec<bool>)>> {
            match (named, Ids::of(v[i])) {
                (Some(_), Some(ids)) => Ok(Some((ids, flags.iter().map(|&f| f != 0).collect()))),
                (Some(n), _) => Err(anyhow!("no category column {n}")),
                _ => Ok(None),
            }
        };
        let kind = cat(15, &a.kind, &a.airborne)?;
        let death = cat(17, &a.events, &a.death)?;
        let weapon = cat(21, &a.weapon, &a.main_gun)?;
        let gun_ids = num(20, &a.gun_id)?;
        let aim = req.aim.as_ref().map(|_| -> anyhow::Result<AimInput> {
            Ok(AimInput {
                yaw: num(10, &a.yaw)?,
                yaw_radians: a.yaw_radians,
                pitch: num(11, &a.pitch)?,
                step: num(12, &a.step)?,
                view_yaw: num(13, &a.view_yaw)?,
                view_pitch: num(14, &a.view_pitch)?,
                hull_yaw: f32s(5),
                hull_pitch: f32s(6),
                dropped: a.dropped,
                kind: kind.as_ref().map(|(i, f)| (*i, &f[..])),
                alive: num(16, &a.alive)?,
                death: death.as_ref().map(|(i, f)| (*i, &f[..])),
                pitch_radians: a.pitch_radians,
                gun: gun_ids.map(|g| (g, weapon.as_ref().map(|(i, f)| (*i, &f[..])))),
            })
        });
        let aim = aim.transpose()?;
        let gear = req.gear.as_ref().map(|_| -> anyhow::Result<GearInput> { Ok(GearInput { gear: num(18, &g.gear)?, agl: num(19, &g.agl)?, flying: &g.flying }) }).transpose()?;
        let (codes, leans) = (people::values(&w.stance_codes), people::values(&w.lean_values));
        let said = |i: usize, named: &Option<String>, words: bool| -> anyhow::Result<Option<people::Said>> {
            if words && named.is_some() {
                let ids = Ids::of(v[i]).ok_or_else(|| anyhow!("no category column {named:?}"))?;
                return Ok(Some(people::Said::Words(ids, if i == 22 { &codes } else { &leans })));
            }
            Ok(num(i, named)?.map(people::Said::Numbers))
        };
        let crowd = req.people.as_ref().map(|_| -> anyhow::Result<PeopleInput> {
            Ok(PeopleInput {
                legs: &w.legs,
                seeds: &w.seeds,
                stance: said(22, &w.stance, w.stance_codes.is_some())?,
                crouch: num(23, &w.crouch)?,
                prone: num(24, &w.prone)?,
                downed: num(25, &w.downed)?,
                lean: said(26, &w.lean, w.lean_values.is_some())?,
                air: num(27, &w.air)?,
                ground: w.ground,
            })
        });
        let crowd = crowd.transpose()?;
        Ok(build_keys_with(&inp, &TrackOptions { units: req.units, max_keys: req.max_keys as usize }, aim.as_ref(), gear.as_ref(), crowd.as_ref()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_rules() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert!(js_min(1.0, f64::NAN).is_nan());
        assert!(js_min(0.0, -0.0).is_sign_negative());
        assert!(js_max(-0.0, 0.0).is_sign_positive());
        assert_eq!(js_hypot3(3.0, 4.0, 0.0), 5.0);
        assert_eq!(pack_quat(&[f64::NAN, -1.0, 1.0, 0.5]), (0x81 << 8) | (127 << 16) | (64 << 24));
    }
}
