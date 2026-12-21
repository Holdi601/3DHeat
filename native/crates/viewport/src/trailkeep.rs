//! The replay's trails kept between frames (`SECTION_TRAILS`, the page's `keptTrails.ts`).
//!
//! Per unit the points of its trail (x, y, z, time, 1 where it joins the point before) stay here;
//! each packet lets points go at either end, adds points at either end and brings the few up to
//! the playhead, which are not kept. The fading is worked out here from each point's time, so a
//! finished point never goes again. Units the section does not name are let go.
//!
//! The points lie in chunks. A full chunk is measured once: how far the line would move without each
//! of its points. Drawing leaves out the points that would not show from the eye's distance, so a long
//! trail far off is a few lines, and nothing is worked out again as the camera moves
//! (`trailLines.ts` is the same for the browser).

use anyhow::{bail, ensure, Result};
use std::collections::{HashMap, VecDeque};

/// Floats a point: x, y, z, time, join.
pub const POINT_FLOATS: usize = 5;
/// Points a chunk.
const CHUNK: usize = 32;
/// Part of the trail's seconds by which its fading may be off before that counts like being off the line.
const FADE_PART: f32 = 1.0 / 32.0;

type Point = [f32; POINT_FLOATS];

/// One unit's part of a frame's section.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct UnitMsg {
    pub person: u32,
    /// Starts again: what was kept of it goes first.
    pub again: bool,
    pub rgb: [f32; 3],
    /// The newest point's alpha; it fades to 0 over `secs`.
    pub scale: f32,
    pub secs: f32,
    /// Points to let go at the old and at the new end.
    pub drop_front: u32,
    pub drop_back: u32,
    /// Points added before the oldest and after the newest, and those up to the playhead.
    pub older: Vec<Point>,
    pub kept: Vec<Point>,
    pub head: Vec<Point>,
}

/// A frame's section: the playhead (from the page's base time), the eye, and the units drawn.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TrailMsg {
    pub now: f32,
    pub eye: [f32; 3],
    /// What a point may be off the line: `per_unit` a unit of distance to the eye, plus `flat`.
    pub per_unit: f32,
    pub flat: f32,
    pub units: Vec<UnitMsg>,
}

/// The section's words (`KeptTrails.write`).
pub fn read(body: &[u32]) -> Result<TrailMsg> {
    let mut at = 0usize;
    let mut take = |n: usize| -> Result<&[u32]> {
        ensure!(n <= body.len() - at, "trails: section ends early");
        let s = &body[at..at + n];
        at += n;
        Ok(s)
    };
    let f = |w: u32| f32::from_bits(w);
    let h = take(7)?;
    let count = h[0] as usize;
    let (now, eye, per_unit, flat) = (f(h[1]), [f(h[2]), f(h[3]), f(h[4])], f(h[5]), f(h[6]));
    let mut units = Vec::with_capacity(count.min(1 << 16));
    for _ in 0..count {
        let h = take(9)?;
        let mut u = UnitMsg { person: h[0], again: h[1] != 0, rgb: [f(h[2]), f(h[3]), f(h[4])], scale: f(h[5]), secs: f(h[6]), drop_front: h[7], drop_back: h[8], ..Default::default() };
        for list in [&mut u.older, &mut u.kept, &mut u.head] {
            let n = take(1)?[0] as usize;
            *list = take(n.saturating_mul(POINT_FLOATS))?.chunks_exact(POINT_FLOATS).map(|c| [f(c[0]), f(c[1]), f(c[2]), f(c[3]), f(c[4])]).collect();
        }
        units.push(u);
    }
    if at != body.len() {
        bail!("trails: {} words left over", body.len() - at);
    }
    Ok(TrailMsg { now, eye, per_unit, flat, units })
}

/// Points `lo` to before `hi` of a chunk, how much each matters, and the box around them.
#[derive(Clone)]
struct Chunk {
    lo: usize,
    hi: usize,
    pts: [Point; CHUNK],
    off: [f32; CHUNK],
    min: [f32; 3],
    max: [f32; 3],
    measured: bool,
    /// The largest measure between its ends: under it, the ends alone are drawn.
    most: f32,
}

/// How far `q` is off the straight line from `a` to `b`; where the fading is off too, off its place at its time.
fn off_line(a: &Point, b: &Point, q: &Point, fade: f32) -> f32 {
    let d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let e = [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
    let dot = |x: &[f32; 3], y: &[f32; 3]| x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    let span = b[3] - a[3];
    let by_time = if span > 0.0 { (q[3] - a[3]) / span } else { 0.0 };
    let l2 = dot(&d, &d);
    let u = if l2 > 0.0 { (dot(&e, &d) / l2).clamp(0.0, 1.0) } else { by_time };
    let at = if (u - by_time).abs() * span > fade { by_time } else { u };
    let r = [e[0] - d[0] * at, e[1] - d[1] * at, e[2] - d[2] * at];
    dot(&r, &r).sqrt()
}

impl Chunk {
    fn new(at: usize) -> Self {
        Chunk { lo: at, hi: at, pts: [[0.0; POINT_FLOATS]; CHUNK], off: [f32::INFINITY; CHUNK], min: [0.0; 3], max: [0.0; 3], measured: false, most: f32::INFINITY }
    }

    /// The same point put back (played backwards and on) leaves what was measured.
    fn put(&mut self, i: usize, p: Point) {
        self.measured &= self.pts[i] == p;
        self.pts[i] = p;
    }

    /// Each point's measure (Douglas and Peucker's way of splitting a line); a full chunk's, once.
    fn measure(&mut self, secs: f32) {
        let fade = secs * FADE_PART;
        (self.min, self.max) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
        for p in &self.pts {
            for a in 0..3 {
                self.min[a] = self.min[a].min(p[a]);
                self.max[a] = self.max[a].max(p[a]);
            }
        }
        self.off = [f32::INFINITY; CHUNK];
        let mut todo = Vec::with_capacity(CHUNK);
        let mut a = 0;
        while a < CHUNK {
            let mut b = a;
            while b + 1 < CHUNK && self.pts[b + 1][4] != 0.0 {
                b += 1;
            }
            todo.push((a, b, f32::INFINITY));
            a = b + 1;
        }
        while let Some((a, b, most)) = todo.pop() {
            if b - a < 2 {
                continue;
            }
            let (mut far, mut at) = (-1f32, a + 1);
            for i in a + 1..b {
                let o = off_line(&self.pts[a], &self.pts[b], &self.pts[i], fade);
                if o > far {
                    (far, at) = (o, i);
                }
            }
            let o = most.min(far);
            self.off[at] = o;
            todo.push((a, at, o));
            todo.push((at, b, o));
        }
        self.most = self.off[1..CHUNK - 1].iter().copied().fold(0.0, f32::max);
        self.measured = true;
    }
}

/// One unit's points, oldest first.
#[derive(Default)]
struct Trail(VecDeque<Chunk>);

impl Trail {
    fn drop(&mut self, mut front: usize, mut back: usize) {
        while let Some(c) = self.0.front_mut().filter(|_| front > 0) {
            let n = front.min(c.hi - c.lo);
            c.lo += n;
            front -= n;
            if c.lo < c.hi {
                break;
            }
            self.0.pop_front();
        }
        while let Some(c) = self.0.back_mut().filter(|_| back > 0) {
            let n = back.min(c.hi - c.lo);
            c.hi -= n;
            back -= n;
            if c.lo < c.hi {
                break;
            }
            self.0.pop_back();
        }
    }

    fn add(&mut self, older: &[Point], newer: &[Point]) {
        for p in older.iter().rev() {
            if self.0.front().is_none_or(|c| c.lo == 0) {
                self.0.push_front(Chunk::new(CHUNK));
            }
            let c = self.0.front_mut().unwrap();
            c.lo -= 1;
            c.put(c.lo, *p);
        }
        for p in newer {
            if self.0.back().is_none_or(|c| c.hi == CHUNK) {
                self.0.push_back(Chunk::new(0));
            }
            let c = self.0.back_mut().unwrap();
            c.put(c.hi, *p);
            c.hi += 1;
        }
    }
}

/// The units' kept points.
#[derive(Default)]
pub struct KeptTrails {
    units: HashMap<u32, Trail>,
}

impl KeptTrails {
    /// Points kept over all units (for probes and tests).
    pub fn points(&self) -> usize {
        self.units.values().flat_map(|u| &u.0).map(|c| c.hi - c.lo).sum()
    }

    /// A packet's section applied, the frame's trail lines (two vertices a segment, seven floats a
    /// vertex: xyz, rgba) added to `out`.
    pub fn apply(&mut self, m: &TrailMsg, out: &mut Vec<f32>) {
        let mut next = HashMap::with_capacity(m.units.len());
        for u in &m.units {
            let mut trail = if u.again { Trail::default() } else { self.units.remove(&u.person).unwrap_or_default() };
            trail.drop(u.drop_front as usize, u.drop_back as usize);
            trail.add(&u.older, &u.kept);
            let secs = u.secs.max(1e-6);
            let from = m.now - secs;
            let mut prev: Option<Point> = None;
            let mut point = |q: &Point| {
                if let (Some(p), true) = (prev, q[4] != 0.0 && q[3] > from) {
                    // From where the trail begins on.
                    let s = if p[3] < from { (from - p[3]) / (q[3] - p[3]) } else { 0.0 };
                    for (at, t) in [(s, p[3].max(from)), (1.0, q[3])] {
                        let alpha = (1.0 - (m.now - t) / secs).clamp(0.0, 1.0) * u.scale;
                        out.extend_from_slice(&[p[0] + (q[0] - p[0]) * at, p[1] + (q[1] - p[1]) * at, p[2] + (q[2] - p[2]) * at, u.rgb[0], u.rgb[1], u.rgb[2], alpha]);
                    }
                }
                prev = Some(*q);
            };
            for c in &mut trail.0 {
                if !c.measured && c.lo == 0 && c.hi == CHUNK {
                    c.measure(secs);
                }
                let mut tol = -1.0;
                if c.measured {
                    let d2: f32 = (0..3).map(|a| (c.min[a] - m.eye[a]).max(m.eye[a] - c.max[a]).max(0.0).powi(2)).sum();
                    tol = d2.sqrt() * m.per_unit + m.flat;
                }
                if c.most <= tol {
                    point(&c.pts[c.lo]);
                    if c.hi - 1 > c.lo {
                        point(&c.pts[c.hi - 1]);
                    }
                    continue;
                }
                for i in c.lo..c.hi {
                    if i == c.lo || i == c.hi - 1 || c.off[i] > tol {
                        point(&c.pts[i]);
                    }
                }
            }
            u.head.iter().for_each(&mut point);
            next.insert(u.person, trail);
        }
        self.units = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(m: &TrailMsg) -> Vec<u32> {
        let mut w = vec![m.units.len() as u32];
        w.extend([m.now, m.eye[0], m.eye[1], m.eye[2], m.per_unit, m.flat].map(f32::to_bits));
        for u in &m.units {
            w.extend([u.person, u.again as u32, u.rgb[0].to_bits(), u.rgb[1].to_bits(), u.rgb[2].to_bits(), u.scale.to_bits(), u.secs.to_bits(), u.drop_front, u.drop_back]);
            for list in [&u.older, &u.kept, &u.head] {
                w.push(list.len() as u32);
                for p in list {
                    w.extend(p.iter().map(|x| x.to_bits()));
                }
            }
        }
        w
    }

    fn unit(person: u32, again: bool, drop_front: u32, kept: &[Point], head: &[Point]) -> UnitMsg {
        UnitMsg { person, again, rgb: [1.0, 0.5, 0.25], scale: 0.8, secs: 10.0, drop_front, kept: kept.to_vec(), head: head.to_vec(), ..Default::default() }
    }

    fn msg(now: f32, units: Vec<UnitMsg>) -> TrailMsg {
        TrailMsg { now, units, ..Default::default() }
    }

    /// A unit going round a circle of 10, a point every 0.05 s, seconds `a` to `b`.
    fn circle(a: usize, b: usize) -> Vec<Point> {
        (a..b).map(|i| { let t = i as f32 * 0.05; [t.cos() * 10.0, 0.0, t.sin() * 10.0, t, 1.0] }).collect()
    }

    #[test]
    fn reads_what_the_page_writes() {
        let mut m = msg(12.5, vec![unit(7, true, 0, &[[1.0, 2.0, 3.0, 4.0, 0.0], [2.0, 2.0, 3.0, 5.0, 1.0]], &[[3.0, 2.0, 3.0, 6.0, 1.0]]), unit(9, false, 3, &[], &[])]);
        (m.eye, m.per_unit, m.flat) = ([1.0, 2.0, 3.0], 0.5, 0.25);
        (m.units[1].drop_back, m.units[1].older) = (2, vec![[0.5, 0.0, 0.0, 3.0, 1.0]]);
        assert_eq!(read(&words(&m)).unwrap(), m);
        let mut short = words(&m);
        short.pop();
        assert!(read(&short).is_err());
        let mut long = words(&m);
        long.push(0);
        assert!(read(&long).is_err());
        // A count no section can hold.
        let mut wild = words(&m);
        wild[16] = u32::MAX;
        assert!(read(&wild).is_err());
    }

    #[test]
    fn keeps_the_points_and_fades_them_by_their_time() {
        let mut k = KeptTrails::default();
        let mut out = Vec::new();
        // Two kept points and one at the playhead: two segments.
        k.apply(&msg(10.0, vec![unit(1, true, 0, &[[0.0, 0.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 5.0, 1.0]], &[[2.0, 0.0, 0.0, 10.0, 1.0]])]), &mut out);
        assert_eq!(out.len(), 4 * 7);
        // The oldest point is a whole trail old (alpha 0), the middle one half (0.4), the newest 0.8.
        assert_eq!(out[6], 0.0);
        assert!((out[13] - 0.4).abs() < 1e-6);
        assert!((out[27] - 0.8).abs() < 1e-6);
        assert_eq!(k.points(), 2);
        // A frame later: the first point let go, one more kept, a new head.
        out.clear();
        k.apply(&msg(11.0, vec![unit(1, false, 1, &[[2.0, 0.0, 0.0, 10.0, 1.0]], &[[3.0, 0.0, 0.0, 11.0, 1.0]])]), &mut out);
        assert_eq!(k.points(), 2);
        assert_eq!(out.len(), 4 * 7);
        assert_eq!(&out[0..3], &[1.0, 0.0, 0.0]);
        assert_eq!(&out[21..24], &[3.0, 0.0, 0.0]);
        // A break (join 0) starts a new piece: no segment across it.
        out.clear();
        k.apply(&msg(12.0, vec![unit(1, false, 0, &[[9.0, 0.0, 0.0, 11.5, 0.0]], &[[9.5, 0.0, 0.0, 12.0, 1.0]])]), &mut out);
        assert_eq!(out.len(), 4 * 7);
        assert_eq!(&out[14..17], &[9.0, 0.0, 0.0]);
    }

    #[test]
    fn a_trail_begins_at_its_seconds_between_two_points() {
        let mut out = Vec::new();
        // Points 20 s apart under a trail of 10 s: it starts half way.
        KeptTrails::default().apply(&msg(20.0, vec![unit(1, true, 0, &[[0.0, 0.0, 0.0, 0.0, 0.0], [20.0, 0.0, 0.0, 20.0, 1.0]], &[])]), &mut out);
        assert_eq!(out[0], 10.0);
        assert_eq!(out[6], 0.0);
        assert_eq!(out[7], 20.0);
    }

    #[test]
    fn units_not_named_go_and_a_unit_starting_again_forgets_its_points() {
        let mut k = KeptTrails::default();
        let mut out = Vec::new();
        let pts = [[0.0, 0.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 1.0, 1.0]];
        k.apply(&msg(1.0, vec![unit(1, true, 0, &pts, &[]), unit(2, true, 0, &pts, &[])]), &mut out);
        assert_eq!(k.points(), 4);
        k.apply(&msg(1.0, vec![unit(2, false, 0, &[], &[])]), &mut out);
        assert_eq!(k.points(), 2);
        k.apply(&msg(1.0, vec![unit(2, true, 0, &pts[..1], &[])]), &mut out);
        assert_eq!(k.points(), 1);
        // More let go than it holds: all of it.
        k.apply(&msg(1.0, vec![unit(2, false, 5, &[], &[])]), &mut out);
        assert_eq!(k.points(), 0);
    }

    #[test]
    fn points_taken_off_and_put_on_at_either_end_draw_the_same_as_all_at_once() {
        let mut k = KeptTrails::default();
        let mut out = Vec::new();
        let long = |u: UnitMsg| UnitMsg { secs: 100.0, ..u };
        k.apply(&msg(10.0, vec![long(unit(1, true, 0, &circle(90, 200), &[]))]), &mut out);
        // Older ones filled in, the newest 47 taken off, 13 put on again.
        k.apply(&msg(10.0, vec![UnitMsg { older: circle(5, 90), drop_back: 47, ..long(unit(1, false, 0, &[], &[])) }]), &mut out);
        out.clear();
        k.apply(&msg(10.0, vec![long(unit(1, false, 3, &circle(153, 166), &[]))]), &mut out);
        let mut whole = Vec::new();
        KeptTrails::default().apply(&msg(10.0, vec![long(unit(1, true, 0, &circle(8, 166), &[]))]), &mut whole);
        assert_eq!(out, whole);
    }

    #[test]
    fn a_far_trail_is_a_few_lines_that_cut_no_corner() {
        let pts = circle(0, 32 * 40);
        let lines = |eye: f32| {
            let mut out = Vec::new();
            let m = TrailMsg { now: 64.0, eye: [eye, 0.0, 0.0], per_unit: 0.0003, flat: 0.0, units: vec![UnitMsg { secs: 100.0, ..unit(1, true, 0, &pts, &[]) }] };
            KeptTrails::default().apply(&m, &mut out);
            out
        };
        let (near, far) = (lines(12.0), lines(2000.0));
        assert!(far.len() * 3 < near.len(), "{} of {}", far.len(), near.len());
        // 2,000 off, 0.6 may go unseen: every point is that close to a line drawn.
        for p in &pts {
            let d = far.chunks_exact(14).map(|s| off_line(&[s[0], s[1], s[2], 0.0, 1.0], &[s[7], s[8], s[9], 0.0, 1.0], p, f32::INFINITY)).fold(f32::INFINITY, f32::min);
            assert!(d <= 0.61, "{d}");
        }
    }
}
