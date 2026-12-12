//! The heat modes' per-row data built by the core over every row it holds: line heat's segment
//! starts and the wedges' bearings, what the page builds from its own copy (`buildLines` and
//! `packLineStarts` in `src/data/lines.ts`, `computeDirections` in `src/render/direction.ts`),
//! which for a large load is every `page_step`-th row only. Ported step for step, the same numbers
//! on the same rows (`native/vectors/rowmodes`, checked by `tests/rowmode_vectors.rs` here and
//! `src/render/native/coreRows.test.ts` on the page):
//!
//! - line heat: each row's link to its route's previous row, by track (person and session), the
//!   route opened and closed by the chosen events, a jump past `max_jump`, a gap nothing follows
//!   (`lifetime` < 0) or a shared name; then per chunk three words a row (the start quantised to
//!   the whole data's box, its flags, the segment's seconds);
//! - bearings: by movement (the person's previous sample, same session, within 10 s), view yaw,
//!   an aim vector or the other party's sample nearest in time (within 3 s), lowest priority
//!   first, per event kind where the page says so; a byte a row, 255 for none.
//!
//! JavaScript's number rules are kept where they decide a value (`Math.round`, `Math.max`,
//! `atan2` is fdlibm's as V8's).

use anyhow::{anyhow, Result};
use rayon::prelude::*;

use crate::dataset::{Dataset, View};

/// Bits of a row's line flags (`LINE_*`).
pub const LINE_SEGMENT: u8 = 1;
pub const LINE_START_CAP: u8 = 2;
pub const LINE_END_CAP: u8 = 4;
/// A bearing byte that says "no direction" (`DIR_NONE`).
pub const DIR_NONE: u8 = 255;
const DIR_STEPS: f64 = 255.0;
const TAU: f64 = std::f64::consts::PI * 2.0;
/// Seconds a row and the other party's sample may be apart (`LINK_MAX_GAP`).
const LINK_MAX_GAP: f64 = 3.0;
/// Seconds between two samples of one person past which they make no movement (`MOVE_MAX_GAP`).
const MOVE_MAX_GAP: f64 = 10.0;
/// `TrackTable.mark`: the route's next segment is its first; nothing follows the track's last row.
const ROUTE_FRESH: u8 = 1;
const NO_SUCCESSOR: u8 = 2;
/// `DIR_SOURCES` indices.
const SRC_AUTO: u8 = 0;
const SRC_VIEW: u8 = 1;
const SRC_AIM: u8 = 2;
const SRC_MOVEMENT: u8 = 3;
const SRC_OTHER: u8 = 4;

fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// `Math.max(a, b)`: NaN wins.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a >= b {
        a
    } else {
        b
    }
}

/// `packBearing`.
pub fn pack_bearing(rad: f64) -> u8 {
    let mut f = rad / TAU;
    f -= f.floor();
    let q = js_round(f * DIR_STEPS);
    if q >= DIR_STEPS { 0 } else { q as u8 }
}

/// `bearingOf`: the world ground-plane vector's bearing.
fn bearing_of(dx: f64, dz: f64) -> f64 {
    libm::atan2(dx, -dz)
}

/// Category ids of any width.
#[derive(Clone, Copy)]
pub enum Ids<'a> {
    U32(&'a [u32]),
    U16(&'a [u16]),
    U8(&'a [u8]),
}

impl Ids<'_> {
    pub fn len(&self) -> usize {
        match self {
            Ids::U32(v) => v.len(),
            Ids::U16(v) => v.len(),
            Ids::U8(v) => v.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[inline]
    pub fn at(&self, i: usize) -> u32 {
        match self {
            Ids::U32(v) => v[i],
            Ids::U16(v) => v[i] as u32,
            Ids::U8(v) => v[i] as u32,
        }
    }

    pub fn of<'a>(v: Option<View<'a>>) -> Option<Ids<'a>> {
        match v {
            Some(View::U32(x)) => Some(Ids::U32(x)),
            Some(View::U16(x)) => Some(Ids::U16(x)),
            Some(View::U8(x)) => Some(Ids::U8(x)),
            _ => None,
        }
    }
}

/// A person and a session to a track id, made on first sight (`TrackTable`): open addressing.
struct Tracks {
    slots: Vec<u32>,
    keys: Vec<u64>,
    mask: usize,
}

impl Tracks {
    fn new(expected: usize) -> Self {
        let mut cap = 16;
        while cap < expected.max(16) * 2 {
            cap *= 2;
        }
        Self { slots: vec![0; cap], keys: Vec::with_capacity(expected), mask: cap - 1 }
    }

    fn count(&self) -> usize {
        self.keys.len()
    }

    #[inline]
    fn track(&mut self, person: u32, session: u32) -> usize {
        let key = ((person as u64) << 32) | session as u64;
        let mut at = (person.wrapping_mul(0x9e37_79b1) ^ session.wrapping_mul(0x85eb_ca6b)) as usize & self.mask;
        loop {
            let id = self.slots[at];
            if id == 0 {
                break;
            }
            if self.keys[id as usize - 1] == key {
                return id as usize - 1;
            }
            at = (at + 1) & self.mask;
        }
        let id = self.keys.len();
        self.keys.push(key);
        if self.keys.len() * 2 > self.slots.len() {
            let cap = self.slots.len() * 2;
            self.slots = vec![0; cap];
            self.mask = cap - 1;
            for (k, &key) in self.keys.iter().enumerate() {
                let (p, s) = ((key >> 32) as u32, key as u32);
                let mut a = (p.wrapping_mul(0x9e37_79b1) ^ s.wrapping_mul(0x85eb_ca6b)) as usize & self.mask;
                while self.slots[a] != 0 {
                    a = (a + 1) & self.mask;
                }
                self.slots[a] = k as u32 + 1;
            }
        } else {
            self.slots[at] = id as u32 + 1;
        }
        id
    }
}

// ------------------------------------------------------------------ line heat

/// The rows line heat's routes are made from, and the page's settings for them.
pub struct LineInput<'a> {
    pub px: &'a [f32],
    pub py: &'a [f32],
    pub pz: &'a [f32],
    pub time: Option<&'a [f32]>,
    pub person: Option<&'a [u32]>,
    pub session: Option<&'a [u32]>,
    pub lifetime: Option<&'a [f32]>,
    /// Per person: a name worn by several (no route).
    pub shared: Option<&'a [u8]>,
    pub persons: usize,
    /// The events column's ids, and per id whether it begins, ends or lies along a route (None:
    /// none chosen, `lookup`'s null).
    pub events: Option<Ids<'a>>,
    pub starts: Option<&'a [u8]>,
    pub ends: Option<&'a [u8]>,
    pub points: Option<&'a [u8]>,
    pub max_jump: Option<f64>,
}

/// `LineData`: each row's link and flags, the box, the counts.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Lines {
    pub from: Vec<u32>,
    pub flags: Vec<u8>,
    pub min: [f64; 3],
    pub size: [f64; 3],
    pub segments: u64,
    pub routes: u64,
    pub ended: u64,
    pub jumps: u64,
    pub max_seconds: f64,
}

impl Lines {
    /// The box as the page's `viewport_rows` header carries it (f32 min, then size).
    pub fn line_box(&self) -> [f32; 6] {
        [self.min[0] as f32, self.min[1] as f32, self.min[2] as f32, self.size[0] as f32, self.size[1] as f32, self.size[2] as f32]
    }
}

/// The positions' box, as `buildLines`' first loop: NaN never moves it.
fn line_box(px: &[f32], py: &[f32], pz: &[f32]) -> ([f64; 3], [f64; 3]) {
    let n = px.len();
    let part = |lo: usize, hi: usize| {
        let mut mn = [f64::INFINITY; 3];
        let mut mx = [f64::NEG_INFINITY; 3];
        for i in lo..hi {
            for (k, v) in [px[i] as f64, py[i] as f64, pz[i] as f64].into_iter().enumerate() {
                if v < mn[k] {
                    mn[k] = v;
                }
                if v > mx[k] {
                    mx[k] = v;
                }
            }
        }
        (mn, mx)
    };
    const SLICE: usize = 1 << 20;
    let parts: Vec<_> = (0..n.div_ceil(SLICE)).into_par_iter().map(|s| part(s * SLICE, ((s + 1) * SLICE).min(n))).collect();
    let mut mn = [f64::INFINITY; 3];
    let mut mx = [f64::NEG_INFINITY; 3];
    for (a, b) in parts {
        for k in 0..3 {
            if a[k] < mn[k] {
                mn[k] = a[k];
            }
            if b[k] > mx[k] {
                mx[k] = b[k];
            }
        }
    }
    (mn, mx)
}

/// `buildLines`.
pub fn build_lines(inp: &LineInput) -> Lines {
    let n = inp.px.len();
    let mut from = vec![0u32; n];
    let mut flags = vec![0u8; n];
    let (mut min, mut size) = ([0.0; 3], [0.0; 3]);
    if n > 0 {
        let (mn, mx) = line_box(inp.px, inp.py, inp.pz);
        min = mn;
        size = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    }
    for s in &mut size {
        *s = js_max(1e-6, *s);
    }
    let (Some(person), Some(time)) = (inp.person, inp.time) else {
        return Lines { from, flags, min, size, ..Default::default() };
    };
    if n == 0 {
        return Lines { from, flags, min, size, ..Default::default() };
    }
    let (px, py, pz) = (inp.px, inp.py, inp.pz);
    let people = inp.persons;
    let mut tracks = Tracks::new(people.max(1024));
    // Per track: its route's last row (-1: none open), its marks, and x, y, z, time of that row.
    let mut last: Vec<i64> = Vec::new();
    let mut mark: Vec<u8> = Vec::new();
    let mut where_: Vec<f32> = Vec::new();
    let (mut segments, mut routes, mut ended, mut jumps) = (0u64, 0u64, 0u64, 0u64);
    let mut max_seconds = 0.0f64;
    let max_jump_sq = match inp.max_jump {
        Some(j) if j != 0.0 && !j.is_nan() => j * j,
        _ => f64::INFINITY,
    };
    let is = |set: Option<&[u8]>, e: u32| set.is_some_and(|s| (e as usize) < s.len() && s[e as usize] == 1);

    macro_rules! keep {
        ($t:expr, $row:expr) => {{
            let (t, row) = ($t, $row);
            last[t] = row as i64;
            let at = t * 4;
            where_[at] = px[row];
            where_[at + 1] = py[row];
            where_[at + 2] = pz[row];
            where_[at + 3] = time[row];
            if inp.lifetime.is_some_and(|l| l[row] < 0.0) {
                mark[t] |= NO_SUCCESSOR;
            } else {
                mark[t] &= !NO_SUCCESSOR;
            }
        }};
    }
    macro_rules! close {
        ($t:expr) => {{
            let t = $t;
            let r = last[t];
            if r >= 0 && flags[r as usize] & LINE_SEGMENT != 0 {
                flags[r as usize] |= LINE_END_CAP;
            }
            last[t] = -1;
        }};
    }
    macro_rules! open {
        ($t:expr, $row:expr) => {{
            let t = $t;
            keep!(t, $row);
            mark[t] |= ROUTE_FRESH;
            routes += 1;
        }};
    }

    for i in 0..n {
        let p = person[i];
        if p as usize >= people || inp.shared.is_some_and(|s| (p as usize) < s.len() && s[p as usize] != 0) {
            continue;
        }
        let e = inp.events.map_or(0, |ev| ev.at(i));
        let starts = is(inp.starts, e);
        let ends = is(inp.ends, e);
        // Neither a start, an end nor a chosen point: on no route.
        if !starts && !ends && inp.points.is_some() && !is(inp.points, e) {
            continue;
        }
        let t = tracks.track(p, inp.session.map_or(0, |s| s[i]));
        if t >= last.len() {
            last.push(-1);
            mark.push(0);
            where_.extend_from_slice(&[0.0; 4]);
        }
        if last[t] >= 0 && mark[t] & NO_SUCCESSOR != 0 {
            close!(t);
        }
        if last[t] >= 0 {
            let at = t * 4;
            let dx = px[i] as f64 - where_[at] as f64;
            let dy = py[i] as f64 - where_[at + 1] as f64;
            let dz = pz[i] as f64 - where_[at + 2] as f64;
            if dx * dx + dy * dy + dz * dz > max_jump_sq {
                close!(t);
                jumps += 1;
                if !starts && !ends {
                    open!(t, i);
                }
                if !starts {
                    continue;
                }
            }
        }
        if starts {
            if last[t] >= 0 {
                close!(t);
            }
            open!(t, i);
        } else if last[t] < 0 {
            if inp.starts.is_none() && !ends {
                open!(t, i);
            }
            continue;
        } else {
            let a = last[t] as usize;
            from[i] = a as u32;
            flags[i] = LINE_SEGMENT | if mark[t] & ROUTE_FRESH != 0 { LINE_START_CAP } else { 0 };
            mark[t] &= !ROUTE_FRESH;
            segments += 1;
            let seconds = time[i] as f64 - where_[t * 4 + 3] as f64;
            if seconds > max_seconds {
                max_seconds = seconds;
            }
            keep!(t, i);
        }
        if ends && last[t] >= 0 {
            ended += 1;
            close!(t);
        }
    }
    for t in 0..tracks.count() {
        if last[t] >= 0 {
            close!(t);
        }
    }
    Lines { from, flags, min, size, segments, routes, ended, jumps, max_seconds }
}

/// `packLineStarts` with a stride of 3: `rows` rows from `start` into `out` (three words a row).
pub fn pack_line_starts(px: &[f32], py: &[f32], pz: &[f32], time: Option<&[f32]>, lines: &Lines, start: usize, rows: usize, out: &mut [u32]) {
    let [mx, my, mz] = lines.min;
    let sx = 65535.0 / lines.size[0];
    let sy = 65535.0 / lines.size[1];
    let sz = 65535.0 / lines.size[2];
    // `Math.max(0, Math.min(65535, Math.round(v)))`, then `| 0`: NaN is 0.
    let q = |v: f64| -> u32 {
        let r = js_round(v);
        if r.is_nan() {
            0
        } else {
            r.clamp(0.0, 65535.0) as u32
        }
    };
    // On all cores, each slice of rows front to back (the mapping may be write-combining).
    const SLICE: usize = 8192;
    out[..rows * 3].par_chunks_mut(SLICE * 3).enumerate().for_each(|(c, out)| {
        out.fill(0);
        for k in 0..out.len() / 3 {
            let r = start + c * SLICE + k;
            let f = lines.flags[r];
            if f & LINE_SEGMENT == 0 {
                continue;
            }
            let a = lines.from[r] as usize;
            let o = k * 3;
            out[o] = q((px[a] as f64 - mx) * sx) | (q((py[a] as f64 - my) * sy) << 16);
            out[o + 1] = q((pz[a] as f64 - mz) * sz) | ((f as u32) << 16);
            out[o + 2] = (time.map_or(0.0, |t| t[r] as f64 - t[a] as f64) as f32).to_bits();
        }
    });
}

// ------------------------------------------------------------------ bearings

/// `AxisMapping`, as the page sends it.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Axes {
    pub up: String,
    #[serde(default)]
    pub flip_x: bool,
    #[serde(default)]
    pub flip_y: bool,
    #[serde(default)]
    pub flip_z: bool,
    #[serde(default)]
    pub scale: f64,
}

/// The rows bearings are made from, and the page's choice of source.
pub struct DirInput<'a> {
    pub px: &'a [f32],
    pub pz: &'a [f32],
    pub time: Option<&'a [f32]>,
    pub person: Option<&'a [u32]>,
    pub session: Option<&'a [u32]>,
    pub shared: Option<&'a [u8]>,
    pub persons: usize,
    pub yaw: Option<&'a [f32]>,
    /// `DIR_SOURCES` index of the source for every row.
    pub source: u8,
    /// The event column's ids and per id its own source (255: `source`), where the page names any.
    pub kinds: Option<(Ids<'a>, &'a [u8])>,
    /// The aim vector's x, y and z columns (data frame) and the axes they turn into the world by.
    pub aim: Option<(&'a [f32], &'a [f32], Option<&'a [f32]>)>,
    pub axes: Option<&'a Axes>,
    /// The other party's column and per id the person it names (-1: none).
    pub other: Option<(Ids<'a>, &'a [i32])>,
}

/// `DirectionData` as the viewport needs it: a byte a row, and the rows each source gave.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Dirs {
    pub angles: Vec<u8>,
    /// view, aim, movement, other.
    pub counts: [u64; 4],
}

/// `vectorBearing`: NaN without a horizontal part.
fn vector_bearing(x: f64, y: f64, z: f64, axes: Option<&Axes>) -> f64 {
    let (wx, wz) = match axes {
        None => (x, z),
        Some(a) => {
            let s = if a.scale == 0.0 || a.scale.is_nan() { 1.0 } else { a.scale };
            let fx = if a.flip_x { -1.0 } else { 1.0 };
            let fy = if a.flip_y { -1.0 } else { 1.0 };
            let fz = if a.flip_z { -1.0 } else { 1.0 };
            if a.up == "z" { (x * fx * s, y * fy * s) } else { (x * fx * s, z * fz * s) }
        }
    };
    if !wx.is_finite() || !wz.is_finite() || wx.abs() + wz.abs() < 1e-9 {
        return f64::NAN;
    }
    bearing_of(wx, wz)
}

/// `computeDirections`.
pub fn compute_directions(inp: &DirInput) -> Dirs {
    let n = inp.px.len();
    let mut angles = vec![DIR_NONE; n];
    let mut counts = [0u64; 4];
    let fallback = inp.source;
    let source_of = |i: usize| -> u8 {
        let Some((ids, ks)) = inp.kinds else { return fallback };
        let c = ids.at(i) as usize;
        let k = if c < ks.len() { ks[c] } else { 255 };
        if k == 255 { fallback } else { k }
    };
    let want = |k: u8| fallback == SRC_AUTO || fallback == k || inp.kinds.is_some_and(|(_, ks)| ks.iter().any(|&v| v == SRC_AUTO || v == k));
    let ok = |i: usize, s: u8| {
        let k = source_of(i);
        k == SRC_AUTO || k == s
    };
    let (px, pz) = (inp.px, inp.pz);
    let shared = |p: usize| inp.shared.is_some_and(|s| p < s.len() && s[p] != 0);

    // Per row on all cores, a slice of rows each: the bearing or none; the rows that got one.
    const SLICE: usize = 1 << 16;
    let per_row = |angles: &mut [u8], base: usize, f: &(dyn Fn(usize) -> Option<u8> + Sync)| -> u64 {
        angles
            .par_chunks_mut(SLICE)
            .enumerate()
            .map(|(c, a)| {
                let mut got = 0u64;
                for (k, v) in a.iter_mut().enumerate() {
                    if let Some(b) = f(base + c * SLICE + k) {
                        *v = b;
                        got += 1;
                    }
                }
                got
            })
            .sum()
    };
    if want(SRC_MOVEMENT) {
        if let Some(pid) = inp.person {
            // The previous sample is found in row order, a block at a time; the bearings of the
            // block then on all cores.
            const BLOCK: usize = 1 << 20;
            let mut last = vec![-1i64; inp.persons];
            let mut prev = vec![u32::MAX; BLOCK.min(n)];
            for b in (0..n).step_by(BLOCK) {
                let e = (b + BLOCK).min(n);
                for i in b..e {
                    prev[i - b] = u32::MAX;
                    let p = pid[i] as usize;
                    if p >= last.len() {
                        continue;
                    }
                    let j = last[p];
                    last[p] = i as i64;
                    if j < 0 || shared(p) {
                        continue;
                    }
                    let j = j as usize;
                    if inp.session.is_some_and(|s| s[j] != s[i]) {
                        continue;
                    }
                    if inp.time.is_some_and(|t| (t[i] as f64 - t[j] as f64).abs() > MOVE_MAX_GAP) {
                        continue;
                    }
                    prev[i - b] = j as u32;
                }
                let prev = &prev;
                counts[2] += per_row(&mut angles[b..e], b, &|i| {
                    let j = prev[i - b];
                    if j == u32::MAX {
                        return None;
                    }
                    let j = j as usize;
                    let dx = px[i] as f64 - px[j] as f64;
                    let dz = pz[i] as f64 - pz[j] as f64;
                    if dx.abs() + dz.abs() < 1e-6 || !ok(i, SRC_MOVEMENT) {
                        return None;
                    }
                    Some(pack_bearing(bearing_of(dx, dz)))
                });
            }
        }
    }
    if want(SRC_VIEW) {
        if let Some(yaw) = inp.yaw {
            counts[0] += per_row(&mut angles, 0, &|i| {
                let y = yaw[i] as f64;
                if !y.is_finite() || !ok(i, SRC_VIEW) {
                    return None;
                }
                Some(pack_bearing(y))
            });
        }
    }
    if want(SRC_AIM) {
        if let Some((ax, ay, az)) = inp.aim {
            counts[1] += per_row(&mut angles, 0, &|i| {
                let b = vector_bearing(ax[i] as f64, ay[i] as f64, az.map_or(0.0, |z| z[i] as f64), inp.axes);
                if b.is_nan() || !ok(i, SRC_AIM) {
                    return None;
                }
                Some(pack_bearing(b))
            });
        }
    }
    if want(SRC_OTHER) {
        if let (Some((data, person)), Some(pid)) = (inp.other, inp.person) {
            let people = inp.persons;
            let mut rows: Vec<u32> = Vec::new();
            let mut prev: Vec<i64> = Vec::new();
            let mut last = vec![-1i64; people];
            let party = |i: usize| -> i64 {
                let c = data.at(i) as usize;
                if c < person.len() { person[c] as i64 } else { -1 }
            };
            for i in 0..n {
                let q = party(i);
                if q >= 0 && q != pid[i] as i64 {
                    rows.push(i as u32);
                    prev.push(last.get(q as usize).copied().unwrap_or(-1));
                }
                if (pid[i] as usize) < people {
                    last[pid[i] as usize] = i as i64;
                }
            }
            let mut links: Vec<(u32, u32)> = Vec::new();
            last.fill(-1);
            let mut k = rows.len() as i64 - 1;
            let mut i = n;
            while i > 0 && k >= 0 {
                i -= 1;
                while k >= 0 && rows[k as usize] as usize == i {
                    let q = party(i) as usize;
                    let a = prev[k as usize];
                    let b = last.get(q).copied().unwrap_or(-1);
                    let gap = |j: i64| -> f64 {
                        if j < 0 {
                            f64::INFINITY
                        } else if let Some(t) = inp.time {
                            (t[j as usize] as f64 - t[i] as f64).abs()
                        } else {
                            (j - i as i64).abs() as f64
                        }
                    };
                    let same = |j: i64| j >= 0 && inp.session.is_none_or(|s| s[j as usize] == s[i]);
                    let ga = if same(a) { gap(a) } else { f64::INFINITY };
                    let gb = if same(b) { gap(b) } else { f64::INFINITY };
                    let j = if ga <= gb { a } else { b };
                    // `Math.min`: NaN wins (a time that is NaN links nothing).
                    let g = if ga.is_nan() || gb.is_nan() { f64::NAN } else { ga.min(gb) };
                    if j >= 0 && g <= if inp.time.is_some() { LINK_MAX_GAP } else { 1e9 } {
                        links.push((i as u32, j as u32));
                    }
                    k -= 1;
                }
                if (pid[i] as usize) < people {
                    last[pid[i] as usize] = i as i64;
                }
            }
            for &(i, j) in links.iter().rev() {
                let (i, j) = (i as usize, j as usize);
                let dx = px[j] as f64 - px[i] as f64;
                let dz = pz[j] as f64 - pz[i] as f64;
                if dx.abs() + dz.abs() < 1e-6 || !ok(i, SRC_OTHER) {
                    continue;
                }
                angles[i] = pack_bearing(bearing_of(dx, dz));
                counts[3] += 1;
            }
        }
    }
    Dirs { angles, counts }
}

/// `chunkDirs`: a chunk's bearings, a byte a row, 255 past its rows to the word (four at least).
pub fn chunk_dirs_bytes(rows: usize) -> usize {
    (rows.max(4) + 3) & !3
}

// ------------------------------------------------------------------ from the dataset

/// What the page asks line heat's routes to be made with (`viewport_core_rows`).
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineRequest {
    pub persons: u32,
    /// The events column's name, and per category id whether it starts, ends or lies along a
    /// route (null: none chosen).
    pub column: Option<String>,
    pub starts: Option<Vec<u8>>,
    pub ends: Option<Vec<u8>>,
    pub points: Option<Vec<u8>>,
    pub max_jump: Option<f64>,
}

/// What the page asks the bearings to be made with.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirRequest {
    pub persons: u32,
    pub source: u8,
    /// The event column and per category id its source (255: `source`).
    pub events: Option<String>,
    #[serde(default)]
    pub kinds: Vec<u8>,
    /// The aim vector's columns: x, y and z where the data has one.
    pub aim: Option<Vec<String>>,
    pub axes: Option<Axes>,
    /// The other party's column and per category id the person it names (-1: none).
    pub other: Option<String>,
    #[serde(default)]
    pub other_person: Vec<i32>,
}

/// Per-row data the core built for the viewport: the routes or the bearings.
pub enum CoreRows {
    Lines(Lines),
    Dirs(Dirs),
}

impl CoreRows {
    /// Bytes chunk `chunk` of `ds` takes: three words a row of segment starts, a byte a row of bearings.
    pub fn chunk_bytes(&self, ds: &Dataset, chunk: usize) -> usize {
        let rows = ds.chunks[chunk].rows;
        match self {
            CoreRows::Lines(_) => rows * 12,
            CoreRows::Dirs(_) => chunk_dirs_bytes(rows),
        }
    }

    /// Chunk `chunk`'s bytes into `out` (`chunk_bytes` long), as the page sends them.
    pub fn fill(&self, ds: &Dataset, chunk: usize, out: &mut [u8]) -> Result<()> {
        let c = &ds.chunks[chunk];
        match self {
            CoreRows::Lines(l) => ds.with_views(&["@px", "@py", "@pz", "@time"], |v| {
                let f = |k: usize| match v[k] {
                    Some(View::F32(x)) => Some(x),
                    _ => None,
                };
                let (Some(px), Some(py), Some(pz)) = (f(0), f(1), f(2)) else { return Err(anyhow!("no positions")) };
                let words: &mut [u32] = bytemuck_words(out);
                pack_line_starts(px, py, pz, f(3), l, c.start, c.rows, words);
                Ok(())
            }),
            CoreRows::Dirs(d) => {
                out.fill(DIR_NONE);
                out[..c.rows].copy_from_slice(&d.angles[c.start..c.start + c.rows]);
                Ok(())
            }
        }
    }
}

/// `out` as words (its length a multiple of four, four-aligned: a mapped GPU buffer).
fn bytemuck_words(out: &mut [u8]) -> &mut [u32] {
    assert!(out.len() % 4 == 0 && (out.as_ptr() as usize) % 4 == 0, "row data not word-aligned");
    // SAFETY: the length and alignment are checked; any bit pattern is a valid u32.
    unsafe { std::slice::from_raw_parts_mut(out.as_mut_ptr() as *mut u32, out.len() / 4) }
}

fn f32_view<'a>(v: Option<View<'a>>) -> Option<&'a [f32]> {
    match v {
        Some(View::F32(x)) => Some(x),
        _ => None,
    }
}

fn u32_view<'a>(v: Option<View<'a>>) -> Option<&'a [u32]> {
    match v {
        Some(View::U32(x)) => Some(x),
        _ => None,
    }
}

fn u8_view<'a>(v: Option<View<'a>>) -> Option<&'a [u8]> {
    match v {
        Some(View::U8(x)) => Some(x),
        _ => None,
    }
}

/// Line heat's routes over every row of a dataset the core holds.
pub fn lines_for(ds: &Dataset, req: &LineRequest) -> Result<Lines> {
    if let Some(n) = req.column.as_deref() {
        ds.ensure_column(n)?;
    }
    let names = ["@px", "@py", "@pz", "@time", "@person", "@session", "@lifetime", "@personShared", req.column.as_deref().unwrap_or(" ")];
    ds.with_views(&names, |v| {
        let need = |k: usize| f32_view(v[k]).ok_or_else(|| anyhow!("no column {}", names[k]));
        let events = match req.column.as_deref() {
            Some(n) => Some(Ids::of(v[8]).ok_or_else(|| anyhow!("no events column {n}"))?),
            None => None,
        };
        // Without the column every lookup is null, as `lookup` without one.
        let on = events.is_some();
        let inp = LineInput {
            px: need(0)?,
            py: need(1)?,
            pz: need(2)?,
            time: f32_view(v[3]),
            person: u32_view(v[4]),
            session: u32_view(v[5]),
            lifetime: f32_view(v[6]),
            shared: u8_view(v[7]),
            persons: req.persons as usize,
            events,
            starts: req.starts.as_deref().filter(|_| on),
            ends: req.ends.as_deref().filter(|_| on),
            points: req.points.as_deref().filter(|_| on),
            max_jump: req.max_jump,
        };
        Ok(build_lines(&inp))
    })
}

/// The bearings over every row of a dataset the core holds.
pub fn directions_for(ds: &Dataset, req: &DirRequest) -> Result<Dirs> {
    let aim = req.aim.clone().unwrap_or_default();
    for n in aim.iter().map(String::as_str).chain(req.events.as_deref()).chain(req.other.as_deref()) {
        ds.ensure_column(n)?;
    }
    let col = |k: usize| aim.get(k).map(String::as_str).unwrap_or(" ");
    let names = ["@px", "@pz", "@time", "@person", "@session", "@personShared", "@yaw", col(0), col(1), col(2), req.events.as_deref().unwrap_or(" "), req.other.as_deref().unwrap_or(" ")];
    ds.with_views(&names, |v| {
        let need = |k: usize| f32_view(v[k]).ok_or_else(|| anyhow!("no column {}", names[k]));
        let kinds = match req.events.as_deref() {
            Some(n) if !req.kinds.is_empty() => Some((Ids::of(v[10]).ok_or_else(|| anyhow!("no event column {n}"))?, &req.kinds[..])),
            _ => None,
        };
        let aim = if aim.len() >= 2 { Some((need(7)?, need(8)?, if aim.len() > 2 { Some(need(9)?) } else { None })) } else { None };
        let other = match req.other.as_deref() {
            Some(n) => Some((Ids::of(v[11]).ok_or_else(|| anyhow!("no other column {n}"))?, &req.other_person[..])),
            None => None,
        };
        let inp = DirInput {
            px: need(0)?,
            pz: need(1)?,
            time: f32_view(v[2]),
            person: u32_view(v[3]),
            session: u32_view(v[4]),
            shared: u8_view(v[5]),
            persons: req.persons as usize,
            yaw: f32_view(v[6]),
            source: req.source,
            kinds,
            aim,
            axes: req.axes.as_ref(),
            other,
        };
        Ok(compute_directions(&inp))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearings_pack_as_the_page() {
        assert_eq!(pack_bearing(0.0), 0);
        assert_eq!(pack_bearing(TAU - 1e-9), 0);
        assert_eq!(pack_bearing(-std::f64::consts::FRAC_PI_2), 191);
        assert_eq!(bearing_of(1.0, 0.0), std::f64::consts::FRAC_PI_2);
        assert_eq!(chunk_dirs_bytes(1), 4);
        assert_eq!(chunk_dirs_bytes(5), 8);
    }

    #[test]
    fn tracks_keep_their_ids() {
        let mut t = Tracks::new(2);
        let ids: Vec<usize> = (0..100u32).map(|k| t.track(k % 37, k % 3)).collect();
        for (k, &id) in ids.iter().enumerate() {
            assert_eq!(t.track(k as u32 % 37, k as u32 % 3), id);
        }
        assert_eq!(t.count(), 100);
    }
}
