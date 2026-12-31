//! The viewport's own clock: a picture every display refresh while the camera moves, whether or not
//! the page's frame came in time.
//!
//! The page moves the camera and sends each frame's packet (`framePacket.ts`); a page frame that runs
//! long (a layout, a collection, a long task) left the view standing for that long. Now the viewport
//! keeps the last scene it drew and, when the next packet is late, draws that scene again with the
//! camera carried on as it was moving: its pose between the page's last two frames, by the page's
//! own clock (`F_FRAME_TIME`), extrapolated to now. The labels are placed by the drawn frame's camera
//! (`labels.rs`), so they stay on their anchors in these pictures too. The page's next frame takes
//! over as it comes. Only the camera moves in such a picture: what the page moves itself (the units
//! on the timeline) waits for the page.
//!
//! Drawn only where a scene can simply be drawn again: its heat started over each frame (no
//! accumulation, no world heat being stamped), and the GPU with time to spare.
//! `HEAT3D_VIEWPORT_CLOCK=off` turns it off.

use crate::generated::*;
use crate::packet::Packet;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// The page's frame clock wraps here (`FRAME_TIME_WRAP` in framePacket.ts), ms.
pub const FRAME_TIME_WRAP: f64 = (1u32 << 20) as f64;
/// How far past the page's last frame the camera is carried on, at most, ms: a page stopped for
/// longer is left standing rather than guessed further.
pub const MAX_LEAD_MS: f64 = 100.0;
/// The GPU's time a frame may take, in the page's frame intervals, for pictures of our own: one is
/// drawn at most every `LATE` intervals, so up to that the GPU keeps up with them; past it the GPU is
/// what holds the page, and drawing more would hold it longer.
pub const GPU_SHARE: f64 = LATE;
/// The camera counts as moving for this many frame intervals after its last step.
pub const RECENT: f64 = 2.5;
/// A picture is drawn once the page is this many of its frame intervals late.
pub const LATE: f64 = 1.25;

type M4 = [f64; 16];

/// Column-major, as the page's matrices: `a * b`.
fn mul(a: &M4, b: &M4) -> M4 {
    let mut o = [0.0; 16];
    for c in 0..4 {
        for r in 0..4 {
            o[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    o
}

fn invert(m: &M4) -> Option<M4> {
    // Gauss-Jordan with partial pivoting, on rows of the column-major matrix.
    let mut a = [[0.0f64; 8]; 4];
    for r in 0..4 {
        for c in 0..4 {
            a[r][c] = m[c * 4 + r];
        }
        a[r][4 + r] = 1.0;
    }
    for c in 0..4 {
        let p = (c..4).max_by(|&x, &y| a[x][c].abs().total_cmp(&a[y][c].abs()))?;
        if a[p][c].abs() < 1e-300 {
            return None;
        }
        a.swap(c, p);
        let d = a[c][c];
        for k in 0..8 {
            a[c][k] /= d;
        }
        for r in 0..4 {
            if r != c {
                let f = a[r][c];
                if f != 0.0 {
                    for k in 0..8 {
                        a[r][k] -= f * a[c][k];
                    }
                }
            }
        }
    }
    let mut o = [0.0; 16];
    for r in 0..4 {
        for c in 0..4 {
            o[c * 4 + r] = a[r][4 + c];
        }
    }
    Some(o)
}

/// A unit quaternion (x, y, z, w).
type Quat = [f64; 4];

fn quat_of(r: &[[f64; 3]; 3]) -> Quat {
    let t = r[0][0] + r[1][1] + r[2][2];
    let q = if t > 0.0 {
        let s = (t + 1.0).sqrt() * 2.0;
        [(r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s, 0.25 * s]
    } else if r[0][0] > r[1][1] && r[0][0] > r[2][2] {
        let s = (1.0 + r[0][0] - r[1][1] - r[2][2]).sqrt() * 2.0;
        [0.25 * s, (r[0][1] + r[1][0]) / s, (r[0][2] + r[2][0]) / s, (r[2][1] - r[1][2]) / s]
    } else if r[1][1] > r[2][2] {
        let s = (1.0 + r[1][1] - r[0][0] - r[2][2]).sqrt() * 2.0;
        [(r[0][1] + r[1][0]) / s, 0.25 * s, (r[1][2] + r[2][1]) / s, (r[0][2] - r[2][0]) / s]
    } else {
        let s = (1.0 + r[2][2] - r[0][0] - r[1][1]).sqrt() * 2.0;
        [(r[0][2] + r[2][0]) / s, (r[1][2] + r[2][1]) / s, 0.25 * s, (r[1][0] - r[0][1]) / s]
    };
    let n = q.iter().map(|v| v * v).sum::<f64>().sqrt();
    q.map(|v| v / n)
}

fn mat_of(q: &Quat) -> [[f64; 3]; 3] {
    let [x, y, z, w] = *q;
    [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
        [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
        [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
    ]
}

fn qmul(a: &Quat, b: &Quat) -> Quat {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

/// `q` to the power `s` (the same turn about the same axis, `s` times as far).
fn qpow(q: &Quat, s: f64) -> Quat {
    let q = if q[3] < 0.0 { q.map(|v| -v) } else { *q };
    let half = q[3].clamp(-1.0, 1.0).acos();
    let sin = half.sin();
    if sin.abs() < 1e-12 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let k = (half * s).sin() / sin;
    [q[0] * k, q[1] * k, q[2] * k, (half * s).cos()]
}

/// A camera as a frame carries it: the view's turn (world to camera, rows) and where it stands,
/// with the projection and the origin the frame's figures are given relative to.
#[derive(Clone, Debug)]
pub struct Pose {
    pub q: Quat,
    pub pos: [f64; 3],
    pub proj: M4,
    pub origin: [f64; 3],
}

impl Pose {
    /// From a frame's words: `F_VIEW_PROJ_REL` is `proj * view * translate(origin)`, worked out by
    /// the page in double precision, so the view comes back from it with the precision near the camera.
    pub fn of(f: &[f32]) -> Option<Pose> {
        if f.len() < FRAME_WORDS {
            return None;
        }
        let proj: M4 = std::array::from_fn(|i| f[F_CLOCK_PROJ + i] as f64);
        if proj.iter().all(|v| *v == 0.0) {
            return None;
        }
        let rel: M4 = std::array::from_fn(|i| f[F_VIEW_PROJ_REL + i] as f64);
        let origin = [f[F_ORIGIN] as f64, f[F_ORIGIN + 1] as f64, f[F_ORIGIN + 2] as f64];
        let m = mul(&invert(&proj)?, &rel);
        let r: [[f64; 3]; 3] = std::array::from_fn(|row| std::array::from_fn(|col| m[col * 4 + row]));
        // `m`'s translation is the turn times (origin - camera).
        let t = [m[12], m[13], m[14]];
        let back: [f64; 3] = std::array::from_fn(|i| (0..3).map(|k| r[k][i] * t[k]).sum());
        let pos = [origin[0] - back[0], origin[1] - back[1], origin[2] - back[2]];
        if !pos.iter().all(|v| v.is_finite()) {
            return None;
        }
        Some(Pose { q: quat_of(&r), pos, proj, origin })
    }

    /// The camera moved from `a` to `self`, carried on `s` times as far again.
    pub fn carried(&self, a: &Pose, s: f64) -> Pose {
        self.stepped(a, self, s)
    }

    /// This camera moved on by `s` times the step from `from` to `to`.
    pub fn stepped(&self, from: &Pose, to: &Pose, s: f64) -> Pose {
        let inv = [-from.q[0], -from.q[1], -from.q[2], from.q[3]];
        let step = qmul(&to.q, &inv);
        let q = qmul(&qpow(&step, s), &self.q);
        let pos = std::array::from_fn(|i| self.pos[i] + s * (to.pos[i] - from.pos[i]));
        Pose { q, pos, proj: self.proj, origin: self.origin }
    }

    /// How far it is from `a`: the turn (radians) and the move.
    pub fn moved(&self, a: &Pose) -> (f64, f64) {
        let d = (self.q.iter().zip(&a.q).map(|(x, y)| x * y).sum::<f64>()).abs().min(1.0);
        let dist = (0..3).map(|i| (self.pos[i] - a.pos[i]).powi(2)).sum::<f64>().sqrt();
        (2.0 * d.acos(), dist)
    }

    /// This camera into a frame's words: the views, where it stands and looks. The origin stays the
    /// frame's (its figures are given relative to it).
    pub fn write(&self, f: &mut [f32]) {
        let r = mat_of(&self.q);
        let view_at = |o: [f64; 3]| -> M4 {
            // view * translate(o): the turn, and the turn times (o - camera).
            let d = [o[0] - self.pos[0], o[1] - self.pos[1], o[2] - self.pos[2]];
            let mut v = [0.0; 16];
            for row in 0..3 {
                for col in 0..3 {
                    v[col * 4 + row] = r[row][col];
                }
                v[12 + row] = (0..3).map(|k| r[row][k] * d[k]).sum();
            }
            v[15] = 1.0;
            v
        };
        let vp = mul(&self.proj, &view_at([0.0; 3]));
        let rel = mul(&self.proj, &view_at(self.origin));
        for i in 0..16 {
            f[F_VIEW_PROJ + i] = vp[i] as f32;
            f[F_VIEW_PROJ_REL + i] = rel[i] as f32;
        }
        for i in 0..3 {
            f[F_CAMERA_POS + i] = self.pos[i] as f32;
            // The camera looks down its -z: the turn's third row, negated.
            f[F_CAMERA_FORWARD + i] = -r[2][i] as f32;
        }
    }
}

/// A page frame seen: its camera, its clock (unwrapped, ms) and when it came.
struct Seen {
    pose: Pose,
    page_ms: f64,
}

#[derive(Default)]
pub struct Clock {
    off: bool,
    epoch: Option<Instant>,
    /// The page's last frame with a camera, and its camera's last step (the two frames it moved
    /// between): a frame or two the camera stands in (a mouse read less often than the display
    /// refreshes) does not stop it.
    b: Option<Seen>,
    step: Option<(Seen, Seen)>,
    /// Unwrapping the page's clock.
    last_wrapped: Option<f64>,
    unwrapped: f64,
    /// The page's frame intervals and how late its frames come (arrival minus the page's clock), ms.
    intervals: VecDeque<f64>,
    latency: VecDeque<f64>,
    /// When the last page frame came.
    last_packet: Option<Instant>,
    /// The scene last drawn from the page, kept to be drawn again.
    scene: Option<Packet>,
    /// Pictures of ours drawn, and those due but not drawn by why (`Refused`).
    pub drawn: u64,
    refused: [u64; 6],
    /// Long present intervals with none of ours between, by the clock's state: no scene kept, the
    /// camera standing, moving (refused or not yet due).
    gaps: [u64; 3],
    retry_at: Option<Instant>,
}

#[derive(Clone, Copy)]
enum Refused {
    Period = 0,
    Gpu = 1,
    Standing = 2,
    Gap = 3,
    Lead = 4,
    Scene = 5,
}

fn median(v: &VecDeque<f64>) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    let mut s: Vec<f64> = v.iter().copied().collect();
    s.sort_by(f64::total_cmp);
    Some(s[s.len() / 2])
}

impl Clock {
    pub fn new() -> Clock {
        Clock { off: std::env::var("HEAT3D_VIEWPORT_CLOCK").as_deref() == Ok("off"), ..Default::default() }
    }

    fn ms(&mut self, t: Instant) -> f64 {
        let e = *self.epoch.get_or_insert(t);
        t.saturating_duration_since(e).as_secs_f64() * 1e3
    }

    /// A packet from the page as it comes (frame packets only count).
    pub fn seen(&mut self, p: &Packet, at: Instant) {
        if self.off {
            return;
        }
        let Some(f) = p.frame.as_ref() else { return };
        if f.len() < FRAME_WORDS {
            return;
        }
        let at_ms = self.ms(at);
        self.last_packet = Some(at);
        self.retry_at = None;
        let wrapped = f[F_FRAME_TIME] as f64;
        let page_ms = match self.last_wrapped {
            Some(prev) => self.unwrapped + (wrapped - prev).rem_euclid(FRAME_TIME_WRAP),
            None => wrapped,
        };
        let step = page_ms - self.unwrapped;
        self.last_wrapped = Some(wrapped);
        self.unwrapped = page_ms;
        let Some(pose) = Pose::of(f) else {
            self.step = None;
            self.b = None;
            return;
        };
        if self.b.is_some() {
            // The same frame time again (a frame drawn twice, a composite-only one): no interval.
            if step <= 0.0 {
                self.b = Some(Seen { pose, page_ms });
                return;
            }
            if step < 200.0 {
                self.intervals.push_back(step);
                if self.intervals.len() > 32 {
                    self.intervals.pop_front();
                }
            }
        }
        self.latency.push_back(at_ms - page_ms);
        if self.latency.len() > 64 {
            self.latency.pop_front();
        }
        if let Some(b) = self.b.take() {
            let (turn, dist) = pose.moved(&b.pose);
            if turn > 1e-7 || dist > 1e-6 {
                self.step = Some((b, Seen { pose: pose.clone(), page_ms }));
            }
        }
        self.b = Some(Seen { pose, page_ms });
    }

    /// The page's frame interval, ms (its display's refresh, as it keeps up).
    pub fn period(&self) -> Option<f64> {
        if self.intervals.len() < 8 {
            return None;
        }
        median(&self.intervals).map(|p| p.clamp(4.0, 34.0))
    }

    /// The scene drawn from the page's packet (its last with a frame drawn as a scene), kept to be
    /// drawn again. Its sections that set something (tables, labels, the post pass) were taken as it
    /// was drawn and are not taken again (`Renderer::draw_carried`); what it draws stays.
    pub fn keep(&mut self, mut p: Packet) {
        if self.off {
            return;
        }
        p.show = None;
        p.labels = None;
        self.scene = Some(p);
    }

    /// The camera is moving: its last step, and the page's last frame, at most `RECENT` frame
    /// intervals after that step.
    fn moving(&self) -> Option<(&Seen, &Seen, &Seen)> {
        let ((a, m), b) = (self.step.as_ref()?, self.b.as_ref()?);
        let p = self.period()?;
        (b.page_ms - m.page_ms <= RECENT * p).then_some((a, m, b))
    }

    /// When a picture of ours is due if no page frame comes first: none while the camera stands.
    pub fn due(&self, last_present: Option<Instant>) -> Option<Instant> {
        if self.off || self.scene.is_none() {
            return None;
        }
        self.moving()?;
        let p = self.period()?;
        let since = last_present.max(self.last_packet)?;
        let due = since + Duration::from_secs_f64(p * LATE / 1e3);
        // One not drawn is tried again a frame interval on, not at once (the loop would spin).
        Some(self.retry_at.map_or(due, |r| due.max(r)))
    }

    /// A present that came long after the one before (more than `LATE` frame intervals) with no
    /// picture of ours between: counted by why, to see where the clock did not help.
    pub fn gap(&mut self, interval_ms: f64) {
        let Some(p) = self.period() else { return };
        if interval_ms <= p * LATE + 2.0 {
            return;
        }
        let why = if self.scene.is_none() {
            0
        } else if self.moving().is_none() {
            1
        } else {
            2
        };
        self.gaps[why] += 1;
    }

    /// The scene again with the camera carried on to now, if one is due: the packet to draw (handed
    /// back with `keep` after). `gpu_ms`: the GPU's time a frame, which must leave room.
    pub fn picture(&mut self, now: Instant, last_present: Option<Instant>, gpu_ms: Option<f32>) -> Option<Packet> {
        let due = self.due(last_present)?;
        if now < due {
            return None;
        }
        let r = self.carry(now, gpu_ms);
        match &r {
            Err(why) => {
                self.refused[*why as usize] += 1;
                let p = self.period().unwrap_or(16.7);
                self.retry_at = Some(now + Duration::from_secs_f64(p / 1e3));
            }
            Ok(_) => self.retry_at = None,
        }
        r.ok()
    }

    fn carry(&mut self, now: Instant, gpu_ms: Option<f32>) -> Result<Packet, Refused> {
        let period = self.period().ok_or(Refused::Period)?;
        if gpu_ms.is_some_and(|g| g as f64 > GPU_SHARE * period) {
            return Err(Refused::Gpu);
        }
        let latency = median(&self.latency).ok_or(Refused::Period)?;
        let now_ms = self.ms(now);
        let (a, m, b) = self.moving().ok_or(Refused::Standing)?;
        let dt = m.page_ms - a.page_ms;
        if !(dt > 0.0 && dt < 4.0 * period) {
            return Err(Refused::Gap);
        }
        // The page's clock now, as its frames come: arrival minus their usual lateness.
        let ahead = now_ms - latency - b.page_ms;
        if ahead <= 0.0 || ahead > MAX_LEAD_MS {
            return Err(Refused::Lead);
        }
        let pose = b.pose.stepped(&a.pose, &m.pose, ahead / dt);
        let page_ms = b.page_ms + ahead;
        let scene = self.scene.as_ref().ok_or(Refused::Scene)?;
        let ok = scene.frame.as_ref().is_some_and(|f| {
            !(f[F_COMPOSITE_ONLY] != 0.0)
                && (f[F_MODE] as u32 == 4 || f[F_ACCUM] as u32 == 0)
                && scene.world.as_ref().filter(|w| !w.release).is_none()
        });
        if !ok {
            return Err(Refused::Scene);
        }
        let mut p = self.scene.take().ok_or(Refused::Scene)?;
        let f = p.frame.as_mut().ok_or(Refused::Scene)?;
        pose.write(f);
        f[F_SPIN_TIME] = ((f[F_SPIN_TIME] as f64 + ahead / 1e3) % 3600.0) as f32;
        f[F_FRAME_TIME] = page_ms.rem_euclid(FRAME_TIME_WRAP) as f32;
        self.drawn += 1;
        Ok(p)
    }

    /// Why pictures that were due were not drawn, counted (`Msg::Times`): the page's interval not
    /// known yet, the GPU without room, the camera's last step too long ago, the page gone past the
    /// lead, a scene that cannot be drawn again.
    pub fn refused_json(&self) -> String {
        let [p, g, s, gap, l, sc] = self.refused;
        let [none, standing, moving] = self.gaps;
        format!("{{\"drawn\":{},\"period\":{p},\"gpu\":{g},\"standing\":{s},\"gap\":{gap},\"lead\":{l},\"scene\":{sc},\"gapsNoScene\":{none},\"gapsStanding\":{standing},\"gapsMoving\":{moving}}}", self.drawn)
    }

    /// The scene handed back after a picture of ours: kept as it was from the page (its camera is
    /// the page's again with the next frame anyway, `picture` writes it anew).
    pub fn give_back(&mut self, p: Packet) {
        if self.scene.is_none() {
            self.scene = Some(p);
        }
    }
}

/// A frame's view relative to its camera: `view_proj * translate(camera)`, for the shaders, which take the camera off a
/// world position before they turn it. Far from the map's middle the plain view loses the digits that hold a corner
/// still. Folded in double from the view relative to the origin, which the camera leaves when the clock carries it on.
pub fn eye_view(f: &[f32]) -> [f32; 16] {
    shifted(f, std::array::from_fn(|k| f[F_CAMERA_POS + k] as f64 - f[F_ORIGIN + k] as f64)).map(|v| v as f32)
}

/// A frame's view of world places, in double (the labels').
pub fn world_view(f: &[f32]) -> [f64; 16] {
    shifted(f, std::array::from_fn(|k| -(f[F_ORIGIN + k] as f64)))
}

/// The view relative to the origin, moved on by `d`.
fn shifted(f: &[f32], d: [f64; 3]) -> [f64; 16] {
    let mut m: [f64; 16] = std::array::from_fn(|i| f[F_VIEW_PROJ_REL + i] as f64);
    for r in 0..4 {
        m[12 + r] += (0..3).map(|k| m[k * 4 + r] * d[k]).sum::<f64>();
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A perspective projection as three.js makes it.
    fn perspective(fov_deg: f64, aspect: f64, near: f64, far: f64) -> M4 {
        let f = 1.0 / (fov_deg.to_radians() / 2.0).tan();
        let mut m = [0.0; 16];
        m[0] = f / aspect;
        m[5] = f;
        m[10] = -(far + near) / (far - near);
        m[11] = -1.0;
        m[14] = -2.0 * far * near / (far - near);
        m
    }

    /// A look-at view (world to camera), column-major.
    fn look_at(eye: [f64; 3], at: [f64; 3]) -> M4 {
        let sub = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        let norm = |a: [f64; 3]| {
            let n = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
            [a[0] / n, a[1] / n, a[2] / n]
        };
        let cross = |a: [f64; 3], b: [f64; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        let z = norm(sub(eye, at));
        let x = norm(cross([0.0, 1.0, 0.0], z));
        let y = cross(z, x);
        let rows = [x, y, z];
        let mut v = [0.0; 16];
        for r in 0..3 {
            for c in 0..3 {
                v[c * 4 + r] = rows[r][c];
            }
            v[12 + r] = -(0..3).map(|k| rows[r][k] * eye[k]).sum::<f64>();
        }
        v[15] = 1.0;
        v
    }

    fn translate(o: [f64; 3]) -> M4 {
        let mut t = [0.0; 16];
        t[0] = 1.0;
        t[5] = 1.0;
        t[10] = 1.0;
        t[15] = 1.0;
        t[12] = o[0];
        t[13] = o[1];
        t[14] = o[2];
        t
    }

    /// A frame's camera words as the page writes them (`writeFrame`).
    fn frame(eye: [f64; 3], at: [f64; 3], time: f64) -> Vec<f32> {
        let mut f = vec![0f32; FRAME_WORDS];
        let p = perspective(50.0, 1.6, 1.0, 50_000.0);
        let v = look_at(eye, at);
        let origin = eye.map(|x| x as f32 as f64);
        let vp = mul(&p, &v);
        let rel = mul(&vp, &translate(origin));
        for i in 0..16 {
            f[F_VIEW_PROJ + i] = vp[i] as f32;
            f[F_VIEW_PROJ_REL + i] = rel[i] as f32;
            f[F_CLOCK_PROJ + i] = p[i] as f32;
        }
        for i in 0..3 {
            f[F_CAMERA_POS + i] = eye[i] as f32;
            f[F_ORIGIN + i] = origin[i] as f32;
            f[F_CAMERA_FORWARD + i] = ((at[i] - eye[i]) / (0..3).map(|k| (at[k] - eye[k]).powi(2)).sum::<f64>().sqrt()) as f32;
        }
        f[F_FRAME_TIME] = (time % FRAME_TIME_WRAP) as f32;
        f
    }

    fn orbit(t_ms: f64) -> [f64; 3] {
        // A camera far from the world's origin, as a theatre's: 40 km out, turning at 0.8 rad/s.
        let a = t_ms * 0.8e-3;
        [40_000.0 + 900.0 * a.sin(), 400.0 + 30.0 * a, -25_000.0 + 900.0 * a.cos()]
    }

    const AT: [f64; 3] = [40_000.0, 0.0, -25_000.0];

    fn packet(f: Vec<f32>, seq: u32) -> Packet {
        Packet { seq, frame: Some(f), ..Default::default() }
    }

    /// Where a point lands on screen (NDC), by a frame's view-projection.
    fn ndc(f: &[f32], at: usize, x: [f64; 3]) -> [f64; 2] {
        let m: M4 = std::array::from_fn(|i| f[at + i] as f64);
        let c: [f64; 4] = std::array::from_fn(|r| m[r] * x[0] + m[4 + r] * x[1] + m[8 + r] * x[2] + m[12 + r]);
        [c[0] / c[3], c[1] / c[3]]
    }

    #[test]
    fn a_frame_written_back_is_the_page_frame() {
        let f = frame(orbit(1000.0), AT, 1000.0);
        let pose = Pose::of(&f).unwrap();
        let mut g = f.clone();
        pose.write(&mut g);
        for i in 0..16 {
            let tol = 1e-5 * f[F_VIEW_PROJ + i].abs().max(1.0);
            assert!((g[F_VIEW_PROJ + i] - f[F_VIEW_PROJ + i]).abs() <= tol * 10.0, "viewProj {i}: {} vs {}", g[F_VIEW_PROJ + i], f[F_VIEW_PROJ + i]);
            assert!((g[F_VIEW_PROJ_REL + i] - f[F_VIEW_PROJ_REL + i]).abs() <= 1e-5 * f[F_VIEW_PROJ_REL + i].abs().max(1.0), "rel {i}");
        }
        for i in 0..3 {
            assert!((g[F_CAMERA_FORWARD + i] - f[F_CAMERA_FORWARD + i]).abs() < 1e-5);
            assert!((g[F_CAMERA_POS + i] - f[F_CAMERA_POS + i]).abs() < 0.02);
        }
    }

    #[test]
    fn the_camera_carried_on_lands_where_the_page_would_have_put_it() {
        // Frames 16.7 ms apart; carried one and two intervals on, against the true orbit there.
        let (ta, tb) = (1000.0, 1016.7);
        let a = Pose::of(&frame(orbit(ta), AT, ta)).unwrap();
        let b = Pose::of(&frame(orbit(tb), AT, tb)).unwrap();
        for k in [0.5, 1.0, 2.0] {
            let t = tb + k * (tb - ta);
            let mut got = frame(orbit(tb), AT, tb);
            b.carried(&a, k).write(&mut got);
            let want = frame(orbit(t), AT, t);
            // A point on the ground and the look-at point, in pixels of a 1600 px wide view.
            for x in [AT, [40_300.0, 0.0, -24_800.0], [39_500.0, 50.0, -25_400.0]] {
                let (g, w) = (ndc(&got, F_VIEW_PROJ, x), ndc(&want, F_VIEW_PROJ, x));
                let px = ((g[0] - w[0]) * 800.0).hypot((g[1] - w[1]) * 500.0);
                assert!(px < 0.5 * k.max(1.0), "{k}: {px} px");
            }
        }
    }

    #[test]
    fn pictures_come_when_the_page_is_late_and_stop_when_it_stands() {
        let mut c = Clock::new();
        let t0 = Instant::now();
        let at = |ms: f64| t0 + Duration::from_secs_f64(ms / 1e3);
        let mut t = 0.0;
        for i in 0..12 {
            t = 1000.0 + i as f64 * 16.7;
            let p = packet(frame(orbit(t), AT, t), i);
            c.seen(&p, at(t + 4.0));
            c.keep(p);
        }
        let last = at(t + 4.0);
        assert!((c.period().unwrap() - 16.7).abs() < 0.01);
        // In time: nothing of ours.
        assert!(c.picture(at(t + 4.0 + 10.0), Some(last), Some(2.0)).is_none());
        // Late by a quarter frame: the camera carried on to now.
        let p = c.picture(at(t + 4.0 + 21.0), Some(last), Some(2.0)).expect("a picture");
        let f = p.frame.as_ref().unwrap();
        let want = frame(orbit(t + 21.0), AT, t + 21.0);
        let (g, w) = (ndc(f, F_VIEW_PROJ, AT), ndc(&want, F_VIEW_PROJ, AT));
        assert!(((g[0] - w[0]) * 800.0).abs() < 0.5 && ((g[1] - w[1]) * 500.0).abs() < 0.5);
        // The figures' view: a point given relative to each frame's own origin.
        let x = [40_150.0, 10.0, -24_900.0];
        let rel = |g: &[f32]| [x[0] - g[F_ORIGIN] as f64, x[1] - g[F_ORIGIN + 1] as f64, x[2] - g[F_ORIGIN + 2] as f64];
        let (g, w) = (ndc(f, F_VIEW_PROJ_REL, rel(f)), ndc(&want, F_VIEW_PROJ_REL, rel(&want)));
        assert!(((g[0] - w[0]) * 800.0).abs() < 0.5 && ((g[1] - w[1]) * 500.0).abs() < 0.5, "figures' view");
        c.give_back(p);
        // A GPU without room: none.
        assert!(c.picture(at(t + 4.0 + 21.0), Some(last), Some(25.0)).is_none());
        // The page gone for longer than the lead allows: left standing.
        assert!(c.picture(at(t + 4.0 + 120.0), Some(at(t + 100.0)), Some(2.0)).is_none());
        // A frame the camera stood in (the mouse not read that refresh): still moving, by its last step.
        let p = packet(frame(orbit(t), AT, t + 16.7), 99);
        c.seen(&p, at(t + 20.7));
        c.keep(p);
        let p = c.picture(at(t + 20.7 + 21.0), Some(at(t + 20.7)), Some(2.0)).expect("still moving");
        let f = p.frame.as_ref().unwrap();
        let want = frame(orbit(t + 21.0), AT, t + 21.0);
        let (g, w) = (ndc(f, F_VIEW_PROJ, AT), ndc(&want, F_VIEW_PROJ, AT));
        assert!(((g[0] - w[0]) * 800.0).abs() < 0.5 && ((g[1] - w[1]) * 500.0).abs() < 0.5, "carried from where it stood");
        c.give_back(p);
        // Standing longer: none.
        for k in 2..5 {
            let p = packet(frame(orbit(t), AT, t + 16.7 * k as f64), 100 + k);
            c.seen(&p, at(t + 16.7 * k as f64 + 4.0));
            c.keep(p);
        }
        assert!(c.due(Some(at(t + 16.7 * 4.0 + 4.0))).is_none());
    }

    #[test]
    fn a_corner_far_out_stands_still_while_the_camera_creeps() {
        // 850 km from the map's middle, 5 m before the camera, which moves by a centimetre a frame.
        let corner = [850_003.25f64, 12.0, -420_001.5];
        for step in 0..40 {
            let eye = [849_998.0 + step as f64 * 0.01, 13.5, -420_000.0 + step as f64 * 0.007];
            let mut f = frame(eye, [corner[0], corner[1] + 0.3, corner[2] - 0.4], 0.0);
            // The origin the page's, the camera carried on by the clock.
            for k in 0..3 {
                f[F_CAMERA_POS + k] = (eye[k] + 0.35) as f32;
            }
            let near: [f32; 3] = std::array::from_fn(|k| corner[k] as f32 - f[F_CAMERA_POS + k]);
            let m = eye_view(&f);
            let clip = |r: usize| m[r] * near[0] + m[4 + r] * near[1] + m[8 + r] * near[2] + m[12 + r];
            let got = [clip(0) / clip(3), clip(1) / clip(3)];
            let want = {
                let vp = mul(&perspective(50.0, 1.6, 1.0, 50_000.0), &look_at(eye, [corner[0], corner[1] + 0.3, corner[2] - 0.4]));
                let c = |r: usize| (0..3).map(|k| vp[k * 4 + r] * corner[k]).sum::<f64>() + vp[12 + r];
                [c(0) / c(3), c(1) / c(3)]
            };
            assert!((got[0] as f64 - want[0]).abs() * 960.0 < 0.5 && (got[1] as f64 - want[1]).abs() * 600.0 < 0.5, "step {step}: {got:?} {want:?}");
            let w = world_view(&f);
            let c = |r: usize| (0..3).map(|k| w[k * 4 + r] * corner[k]).sum::<f64>() + w[12 + r];
            assert!((c(0) / c(3) - want[0]).abs() * 960.0 < 0.5 && (c(1) / c(3) - want[1]).abs() * 600.0 < 0.5, "a label, step {step}");
        }
    }

    #[test]
    fn the_page_clock_unwraps() {
        let mut c = Clock::new();
        let t0 = Instant::now();
        for i in 0..12u32 {
            let t = FRAME_TIME_WRAP - 100.0 + i as f64 * 16.0;
            let p = packet(frame(orbit(t), AT, t), i);
            c.seen(&p, t0 + Duration::from_millis(i as u64 * 16));
        }
        assert!((c.period().unwrap() - 16.0).abs() < 0.1);
    }
}
