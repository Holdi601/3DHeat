//! The replay's trails kept between frames (`SECTION_TRAILS`, the page's `keptTrails.ts`).
//!
//! Per unit the points of its trail (x, y, z, time, 1 where it joins the point before) stay here;
//! each packet lets the oldest go, adds the ones finished since and brings the few points up to
//! the playhead, which are not kept. The fading is worked out here from each point's time, so a
//! finished point never goes again. Units the section does not name are let go.

use anyhow::{bail, ensure, Result};
use std::collections::{HashMap, VecDeque};

/// Floats a point: x, y, z, time, join.
pub const POINT_FLOATS: usize = 5;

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
    pub drop_front: u32,
    pub kept: Vec<[f32; POINT_FLOATS]>,
    pub head: Vec<[f32; POINT_FLOATS]>,
}

/// A frame's section: the playhead (from the page's base time) and the units drawn.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TrailMsg {
    pub now: f32,
    pub units: Vec<UnitMsg>,
}

/// The section's words (`KeptTrails.write`).
pub fn read(body: &[u32]) -> Result<TrailMsg> {
    let mut at = 0usize;
    let mut take = |n: usize| -> Result<&[u32]> {
        ensure!(at + n <= body.len(), "trails: section ends early");
        let s = &body[at..at + n];
        at += n;
        Ok(s)
    };
    let f = |w: u32| f32::from_bits(w);
    let count = take(1)?[0] as usize;
    let now = f(take(1)?[0]);
    let points = |w: &[u32]| w.chunks_exact(POINT_FLOATS).map(|c| [f(c[0]), f(c[1]), f(c[2]), f(c[3]), f(c[4])]).collect::<Vec<_>>();
    let mut units = Vec::with_capacity(count.min(1 << 16));
    for _ in 0..count {
        let h = take(8)?;
        let (person, again, rgb, scale, secs, drop_front) = (h[0], h[1] != 0, [f(h[2]), f(h[3]), f(h[4])], f(h[5]), f(h[6]), h[7]);
        let n = take(1)?[0] as usize;
        let kept = points(take(n * POINT_FLOATS)?);
        let n = take(1)?[0] as usize;
        let head = points(take(n * POINT_FLOATS)?);
        units.push(UnitMsg { person, again, rgb, scale, secs, drop_front, kept, head });
    }
    if at != body.len() {
        bail!("trails: {} words left over", body.len() - at);
    }
    Ok(TrailMsg { now, units })
}

/// The units' kept points.
#[derive(Default)]
pub struct KeptTrails {
    units: HashMap<u32, VecDeque<[f32; POINT_FLOATS]>>,
}

impl KeptTrails {
    /// Points kept over all units (for probes and tests).
    pub fn points(&self) -> usize {
        self.units.values().map(|u| u.len()).sum()
    }

    /// A packet's section applied, the frame's trail lines (two vertices a segment, seven floats a
    /// vertex: xyz, rgba) added to `out`, as the page drew them before (`smoothTrails`).
    pub fn apply(&mut self, m: &TrailMsg, out: &mut Vec<f32>) {
        let mut next = HashMap::with_capacity(m.units.len());
        for u in &m.units {
            let mut pts = if u.again { VecDeque::new() } else { self.units.remove(&u.person).unwrap_or_default() };
            let d = (u.drop_front as usize).min(pts.len());
            pts.drain(..d);
            pts.extend(u.kept.iter().copied());
            let secs = u.secs.max(1e-6);
            let alpha = |t: f32| (1.0 - (m.now - t) / secs).clamp(0.0, 1.0) * u.scale;
            let mut prev: Option<&[f32; POINT_FLOATS]> = None;
            for q in pts.iter().chain(u.head.iter()) {
                if let (Some(p), true) = (prev, q[4] != 0.0) {
                    for v in [p, q] {
                        out.extend_from_slice(&[v[0], v[1], v[2], u.rgb[0], u.rgb[1], u.rgb[2], alpha(v[3])]);
                    }
                }
                prev = Some(q);
            }
            next.insert(u.person, pts);
        }
        self.units = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(m: &TrailMsg) -> Vec<u32> {
        let mut w = vec![m.units.len() as u32, m.now.to_bits()];
        for u in &m.units {
            w.extend([u.person, u.again as u32, u.rgb[0].to_bits(), u.rgb[1].to_bits(), u.rgb[2].to_bits(), u.scale.to_bits(), u.secs.to_bits(), u.drop_front]);
            for list in [&u.kept, &u.head] {
                w.push(list.len() as u32);
                for p in list {
                    w.extend(p.iter().map(|x| x.to_bits()));
                }
            }
        }
        w
    }

    fn unit(person: u32, again: bool, drop_front: u32, kept: &[[f32; 5]], head: &[[f32; 5]]) -> UnitMsg {
        UnitMsg { person, again, rgb: [1.0, 0.5, 0.25], scale: 0.8, secs: 10.0, drop_front, kept: kept.to_vec(), head: head.to_vec() }
    }

    #[test]
    fn reads_what_the_page_writes() {
        let m = TrailMsg { now: 12.5, units: vec![unit(7, true, 0, &[[1.0, 2.0, 3.0, 4.0, 0.0], [2.0, 2.0, 3.0, 5.0, 1.0]], &[[3.0, 2.0, 3.0, 6.0, 1.0]]), unit(9, false, 3, &[], &[])] };
        assert_eq!(read(&words(&m)).unwrap(), m);
        let mut short = words(&m);
        short.pop();
        assert!(read(&short).is_err());
        let mut long = words(&m);
        long.push(0);
        assert!(read(&long).is_err());
    }

    #[test]
    fn keeps_the_points_and_fades_them_by_their_time() {
        let mut k = KeptTrails::default();
        let mut out = Vec::new();
        // Two kept points and one at the playhead: two segments.
        let m = TrailMsg { now: 10.0, units: vec![unit(1, true, 0, &[[0.0, 0.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 5.0, 1.0]], &[[2.0, 0.0, 0.0, 10.0, 1.0]])] };
        k.apply(&m, &mut out);
        assert_eq!(out.len(), 4 * 7);
        // The oldest point is a whole trail old (alpha 0), the middle one half (0.4), the newest 0.8.
        assert_eq!(out[6], 0.0);
        assert!((out[13] - 0.4).abs() < 1e-6);
        assert!((out[27] - 0.8).abs() < 1e-6);
        assert_eq!(k.points(), 2);
        // A frame later: the first point let go, one more kept, a new head.
        out.clear();
        let m = TrailMsg { now: 11.0, units: vec![unit(1, false, 1, &[[2.0, 0.0, 0.0, 10.0, 1.0]], &[[3.0, 0.0, 0.0, 11.0, 1.0]])] };
        k.apply(&m, &mut out);
        assert_eq!(k.points(), 2);
        assert_eq!(out.len(), 4 * 7);
        assert_eq!(&out[0..3], &[1.0, 0.0, 0.0]);
        assert_eq!(&out[21..24], &[3.0, 0.0, 0.0]);
        // A break (join 0) starts a new piece: no segment across it.
        out.clear();
        let m = TrailMsg { now: 12.0, units: vec![unit(1, false, 0, &[[9.0, 0.0, 0.0, 11.5, 0.0]], &[[9.5, 0.0, 0.0, 12.0, 1.0]])] };
        k.apply(&m, &mut out);
        assert_eq!(out.len(), 4 * 7);
        assert_eq!(&out[14..17], &[9.0, 0.0, 0.0]);
    }

    #[test]
    fn units_not_named_go_and_a_unit_starting_again_forgets_its_points() {
        let mut k = KeptTrails::default();
        let mut out = Vec::new();
        let pts = [[0.0, 0.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 1.0, 1.0]];
        k.apply(&TrailMsg { now: 1.0, units: vec![unit(1, true, 0, &pts, &[]), unit(2, true, 0, &pts, &[])] }, &mut out);
        assert_eq!(k.points(), 4);
        k.apply(&TrailMsg { now: 1.0, units: vec![unit(2, false, 0, &[], &[])] }, &mut out);
        assert_eq!(k.points(), 2);
        k.apply(&TrailMsg { now: 1.0, units: vec![unit(2, true, 0, &pts[..1], &[])] }, &mut out);
        assert_eq!(k.points(), 1);
        // More let go than it holds: all of it.
        k.apply(&TrailMsg { now: 1.0, units: vec![unit(2, false, 5, &[], &[])] }, &mut out);
        assert_eq!(k.points(), 0);
    }
}
