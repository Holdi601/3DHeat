//! How a person holds themselves at each of their GPU keys: the core's port of the page's `trackSteps`
//! (`src/figures/personMotion.ts`) and `packPerson` (`src/render/gpuTracks/personWord.ts`), step for step, for the
//! keys the core builds over every row (`tracks.rs`). The stride from the way gone, stepping back, the stance between
//! standing, crouched and lying, on the back, the lean, being in the air: a word a key, which the place shader turns
//! into the walking figure (`people.ts`). Held to the page's by the people case of `native/vectors/tracks`.

use std::f64::consts::PI;

use crate::rowmodes::Ids;
use crate::tracks::js_round;

const STEP_S: f64 = 0.3;
const SHARE_S: f64 = 0.15;
const DENSE_S: f64 = 0.35;
const LEAN_S: f64 = 0.12;
const AIR_S: f64 = 0.1;
const SPEED_HALF_S: f64 = 0.2;
const STILL_BELOW: f64 = 0.1;
const WALK_FROM: f64 = 0.3;
const TOO_FAST: f64 = 14.0;
const SPEED_STEPS: f64 = 16.0;
const SPEED_MAX: f64 = 255.0;
const AIM_STEP: f64 = PI / 126.0;

/// A column of words, each category's value as the page read it (NaN: none said), or of numbers.
#[derive(Clone, Copy)]
pub enum Said<'a> {
    Words(Ids<'a>, &'a [f32]),
    Numbers(&'a [f32]),
}

/// What says how the people hold themselves (`PostureColumns`), and who they are.
#[derive(Clone, Copy, Default)]
pub struct PeopleInput<'a> {
    /// Per person: the figure's leg length in metres, 0 for what is no person with joints.
    pub legs: &'a [f32],
    /// Per person: the page's track number, where the stride starts from.
    pub seeds: &'a [u32],
    /// 0 stand, 1 crouch, 2 prone, 3 on the back.
    pub stance: Option<Said<'a>>,
    pub crouch: Option<&'a [f32]>,
    pub prone: Option<&'a [f32]>,
    pub downed: Option<&'a [f32]>,
    pub lean: Option<Said<'a>>,
    pub air: Option<&'a [f32]>,
    /// `air` says when they are on the ground.
    pub ground: bool,
}

impl PeopleInput<'_> {
    pub fn is_person(&self, p: usize) -> bool {
        self.legs.get(p).is_some_and(|&l| l > 0.0)
    }

    fn any(&self) -> bool {
        self.stance.is_some() || self.crouch.is_some() || self.prone.is_some() || self.downed.is_some() || self.lean.is_some() || self.air.is_some()
    }

    /// `stanceCode`: None where the row says none.
    fn code(&self, r: usize) -> Option<i32> {
        let down = self.downed.map_or(f64::NAN, |d| d[r] as f64);
        // Down lies face up, unless the word says face down (one cuffed where they fell: hands bound on the back).
        if down > 0.0 {
            return Some(if self.word(r) == Some(2) { 2 } else { 3 });
        }
        match self.stance {
            None => (down == 0.0 && self.crouch.is_none() && self.prone.is_none()).then_some(0),
            Some(_) => self.word(r),
        }
    }

    /// The stance word's code in a row (`wordCode`); None where there is no word or it says none.
    fn word(&self, r: usize) -> Option<i32> {
        match self.stance {
            None => None,
            Some(Said::Words(ids, of)) => of.get(ids.at(r) as usize).filter(|v| v.is_finite()).map(|&v| v as i32),
            Some(Said::Numbers(v)) => v[r].is_finite().then(|| js_round(v[r] as f64).clamp(0.0, 3.0) as i32),
        }
    }

    /// `shareAt`: NaN where the row says none.
    fn share(&self, r: usize) -> f64 {
        let k = self.crouch.map_or(f64::NAN, |c| c[r] as f64);
        let p = self.prone.map_or(f64::NAN, |c| c[r] as f64);
        if !k.is_finite() && !p.is_finite() {
            return f64::NAN;
        }
        let lie = if p.is_finite() { p.clamp(0.0, 1.0) } else { 0.0 };
        if lie > 0.0 {
            1.0 + lie
        } else if k.is_nan() {
            0.0
        } else {
            k.clamp(0.0, 1.0)
        }
    }

    /// `leanAt`: -1 (left) to 1.
    fn lean_at(&self, r: usize) -> f64 {
        match self.lean {
            None => 0.0,
            Some(Said::Words(ids, of)) => of.get(ids.at(r) as usize).copied().map_or(0.0, |v| if v.is_finite() { v as f64 } else { 0.0 }),
            Some(Said::Numbers(n)) => {
                let v = n[r] as f64;
                if !v.is_finite() {
                    return 0.0;
                }
                let a = v.abs();
                let x = if a <= 1.0 {
                    v
                } else if a <= 100.0 && v.fract() == 0.0 && a > 45.0 {
                    v / 100.0
                } else {
                    v / 45.0
                };
                x.clamp(-1.0, 1.0)
            }
        }
    }
}

/// `Keyed`: straight between its keys, held outside them.
#[derive(Default)]
struct Keyed {
    t: Vec<f64>,
    v: Vec<f64>,
}

/// The last of `t` at or before `x` (`t[0] <= x`).
fn at_or_before(t: &[f64], x: f64) -> usize {
    t.partition_point(|&a| a <= x) - 1
}

impl Keyed {
    fn add(&mut self, t: f64, v: f64) {
        let n = self.t.len();
        if n > 0 && t <= self.t[n - 1] {
            self.v[n - 1] = v;
            return;
        }
        if n >= 2 && self.v[n - 1] == v && self.v[n - 2] == v {
            self.t[n - 1] = t;
            return;
        }
        self.t.push(t);
        self.v.push(v);
    }

    fn last(&self) -> f64 {
        self.v.last().copied().unwrap_or(0.0)
    }

    fn at(&self, t: f64) -> f64 {
        let n = self.t.len();
        if n == 0 {
            return 0.0;
        }
        if t <= self.t[0] {
            return self.v[0];
        }
        if t >= self.t[n - 1] {
            return self.v[n - 1];
        }
        let k = at_or_before(&self.t, t);
        let s = (t - self.t[k]) / (self.t[k + 1] - self.t[k]);
        self.v[k] + (self.v[k + 1] - self.v[k]) * s
    }

    /// `follow`: a target known at rows, no faster than `least` seconds a unit.
    fn follow(&mut self, t0: f64, t1: f64, v: f64, least: f64) {
        let cur = self.last();
        let dt = t1 - t0;
        let gap = v - cur;
        let need = gap.abs() * least;
        if need < 1e-6 {
            self.add(t1, v);
        } else if need > dt {
            self.add(t1, cur + gap * (dt / need));
        } else {
            let dur = dt.min(DENSE_S).max(need);
            if dur < dt {
                self.add(t1 - dur, cur);
            }
            self.add(t1, v);
        }
    }
}

fn leg_speed(v: f64) -> f64 {
    if v <= STILL_BELOW {
        0.0
    } else if v >= WALK_FROM {
        v
    } else {
        (v * (v - STILL_BELOW)) / (WALK_FROM - STILL_BELOW)
    }
}

fn speed_q(v: f64) -> f64 {
    js_round(v * SPEED_STEPS).clamp(0.0, SPEED_MAX)
}

/// `gaitStride`: metres a stride at `v` m/s on legs `l` long.
fn stride(v: f64, l: f64) -> f64 {
    if !(v > 0.0 && l > 0.0) {
        return 0.0;
    }
    let vn = v / l;
    l * (1.0 + 0.43 * vn.max(0.5)) * (vn / 0.5).min(1.0)
}

/// The stance's way from word to word (`posture`): where it goes to, and whether over a crouch onto the other side.
struct Way {
    goal: i32,
    flip: bool,
}

impl Way {
    fn step(&mut self, level: &mut Keyed, back: &mut Keyed, from: f64, to: f64) {
        let mut at = from;
        if self.flip {
            let down = (level.last() - 1.0) * STEP_S;
            if at + down > to {
                level.add(to, level.last() - (to - at) / STEP_S);
                return;
            }
            at += down;
            level.add(at, 1.0);
            back.add(at - 1e-4, back.last());
            back.add(at, if self.goal == 3 { 1.0 } else { 0.0 });
            self.flip = false;
        }
        let want = self.goal.min(2) as f64;
        let cur = level.last();
        let need = (want - cur).abs() * STEP_S;
        if need < 1e-6 {
            level.add(to, want);
        } else if at + need <= to {
            level.add(at, cur);
            level.add(at + need, want);
            level.add(to, want);
        } else {
            level.add(at, cur);
            level.add(to, cur + (want - cur).signum() * ((to - at) / STEP_S));
        }
    }
}

/// The rows as the page reads them.
pub struct Places<'a> {
    pub px: &'a [f32],
    pub py: &'a [f32],
    pub pz: &'a [f32],
    pub time: &'a [f32],
    pub yaw: Option<&'a [f32]>,
    /// Data units a metre.
    pub units: f64,
}

/// Person `p`'s words at their kept rows, `aim(k)` the aim pitch at key `k` (radians, NaN for none).
pub fn words(c: &PeopleInput, at: &Places, p: usize, rows: &[u32], aim: &dyn Fn(usize) -> f64, out: &mut [u32]) {
    let n = rows.len();
    if n == 0 {
        return;
    }
    let leg = c.legs[p] as f64;
    let col = |v: &[f32], k: f64| -> Vec<f64> { rows.iter().map(|&r| v[r as usize] as f64 / k).collect() };
    let (t, x, y, z) = (col(at.time, 1.0), col(at.px, at.units), col(at.py, at.units), col(at.pz, at.units));
    let mut gone = vec![0f64; n];
    for i in 1..n {
        let ds = (x[i] - x[i - 1]).hypot(z[i] - z[i - 1]);
        gone[i] = gone[i - 1] + if ds > 0.5 + TOO_FAST * (t[i] - t[i - 1]) { 0.0 } else { ds };
    }
    // Backwards: the way gone against the heading, once past a hundred degrees, forward again under eighty.
    let mut reversed = vec![false; n];
    if let Some(yaw) = at.yaw {
        let (mut a, mut b, mut back) = (0usize, 0usize, false);
        for i in 0..n {
            while t[a] < t[i] - SPEED_HALF_S && a < i {
                a += 1;
            }
            b = b.max(i);
            while b + 1 < n && t[b + 1] <= t[i] + SPEED_HALF_S {
                b += 1;
            }
            let (from, to) = if a == b { (i.saturating_sub(1), (i + 1).min(n - 1)) } else { (a, b) };
            let way = gone[to] - gone[from];
            if way / (t[to] - t[from]).max(1e-3) > WALK_FROM {
                let h = yaw[rows[i] as usize] as f64;
                let (fx, fz) = (libm::sin(h), -libm::cos(h));
                let (mx, mz) = (x[to] - x[from], z[to] - z[from]);
                if mx.hypot(mz) > 0.3 * way {
                    let off = libm::atan2(-fz * mx + fx * mz, fx * mx + fz * mz).abs();
                    if off > (100.0 * PI) / 180.0 {
                        back = true;
                    } else if off < (80.0 * PI) / 180.0 {
                        back = false;
                    }
                }
            }
            reversed[i] = back;
        }
    }
    let gone_at = |s: f64| -> f64 {
        if s <= t[0] {
            return 0.0;
        }
        if s >= t[n - 1] {
            return gone[n - 1];
        }
        let k = at_or_before(&t, s);
        gone[k] + ((gone[k + 1] - gone[k]) * (s - t[k])) / (t[k + 1] - t[k])
    };
    let speed_at = |s: f64| -> f64 {
        if n < 2 {
            return 0.0;
        }
        let a = t[0].max(s - SPEED_HALF_S);
        let b = t[n - 1].min(s + SPEED_HALF_S);
        if b - a < 1e-3 { 0.0 } else { (gone_at(b) - gone_at(a)) / (2.0 * SPEED_HALF_S) }
    };
    let mut strides = vec![0f64; n];
    strides[0] = (c.seeds.get(p).copied().unwrap_or(0) as f64 * 0.618034) % 1.0;
    for i in 1..n {
        let ds = gone[i] - gone[i - 1];
        let mut add = 0.0;
        if ds > 0.0 {
            let s = stride(speed_q(leg_speed(speed_at((t[i] + t[i - 1]) / 2.0))) / SPEED_STEPS, leg);
            if s > 0.0 {
                add = (ds / s).min(0.6 * (t[i] - t[i - 1]) + ds / leg);
            }
        }
        strides[i] = strides[i - 1] + if reversed[i] { -add } else { add };
    }

    let (mut level, mut back, mut lean, mut air) = (Keyed::default(), Keyed::default(), Keyed::default(), Keyed::default());
    let said = c.any();
    let shares = c.crouch.is_some() || c.prone.is_some();
    let word = c.stance.is_some() || c.downed.is_some();
    let mut way = Way { goal: -1, flip: false };
    let mut started = false;
    back.add(t[0], 0.0);
    for i in 0..n {
        let r = rows[i] as usize;
        let before = if i > 0 { t[i - 1] } else { t[i] };
        if said {
            let code = c.code(r);
            if shares {
                if let Some(k) = code.filter(|&k| k >= 2) {
                    back.add(t[i], if k == 3 { 1.0 } else { 0.0 });
                }
                let v = c.share(r);
                let w = if c.downed.is_some_and(|d| d[r] > 0.0) {
                    2.0
                } else if v.is_finite() {
                    v
                } else {
                    code.map_or(f64::NAN, |k| k.min(2) as f64)
                };
                if w.is_finite() {
                    if started {
                        level.follow(before, t[i], w, SHARE_S);
                    } else {
                        level.add(t[i], w);
                    }
                    started = true;
                } else if started {
                    level.add(t[i], level.last());
                }
            } else if word {
                if way.goal >= 0 && i > 0 {
                    way.step(&mut level, &mut back, before, t[i]);
                }
                if let Some(k) = code.filter(|&k| k != way.goal) {
                    let lying = if k >= 2 { Some(if k == 3 { 1.0 } else { 0.0 }) } else { None };
                    if way.goal < 0 {
                        level.add(t[i], k.min(2) as f64);
                        back.add(t[i], lying.unwrap_or(0.0));
                    } else {
                        way.flip = lying.is_some_and(|l| l != back.last()) && level.last() > 1.02;
                        if let Some(l) = lying.filter(|_| !way.flip) {
                            back.add(t[i], l);
                        }
                    }
                    way.goal = k;
                }
            }
            if c.lean.is_some() {
                let l = c.lean_at(r);
                if i == 0 {
                    lean.add(t[i], l);
                } else {
                    lean.follow(before, t[i], l, LEAN_S);
                }
            }
        }
        let mut up = 0.0;
        let flag = c.air.map_or(f64::NAN, |a| a[r] as f64);
        if flag.is_finite() {
            up = if (flag > 0.5) != c.ground { 1.0 } else { 0.0 };
        } else if c.air.is_none() && i > 0 && i + 1 < n {
            let (h0, h1) = (t[i] - t[i - 1], t[i + 1] - t[i]);
            if h0 < 0.3 && h1 < 0.3 && h0 > 1e-3 && h1 > 1e-3 {
                let (v0, v1) = ((y[i] - y[i - 1]) / h0, (y[i + 1] - y[i]) / h1);
                let along = (gone[i + 1] - gone[i - 1]) / (h0 + h1);
                let fall = (v1 - v0) / ((h0 + h1) / 2.0);
                let v = (v0 + v1).abs() / 2.0;
                if v < 40.0 && ((v > 1.6 && v > 1.2 * along) || (v > 1.0 && fall < -7.0 && fall > -40.0)) {
                    up = 1.0;
                }
            }
        }
        if i == 0 {
            air.add(t[i], up);
        } else {
            air.follow(before, t[i], up, AIR_S);
        }
    }

    for (k, o) in out.iter_mut().enumerate().take(n) {
        let s = strides[k];
        // Seven bits of stride phase above three for the arms' state (the page's `personWord.ts` KEY_ACT; 0 here:
        // the core does not read hands-up, cuffed or weapon columns yet).
        let phase = ((((s - s.floor()) * 128.0).floor() as u32) & 127) << 3;
        let lv = js_round(level.at(t[k]) * 63.0).clamp(0.0, 126.0) as u32;
        let ln = js_round((lean.at(t[k]).clamp(-1.0, 1.0) + 1.0) * 15.0).clamp(0.0, 30.0) as u32;
        let a = aim(k);
        let am = (js_round((if a.is_finite() { a } else { 0.0 }) / AIM_STEP) + 63.0).clamp(0.0, 126.0) as u32;
        let step_back = k > 0 && strides[k] < strides[k - 1];
        *o = phase | (lv << 10) | (((back.at(t[k]) > 0.5) as u32) << 17) | ((step_back as u32) << 18) | (((air.at(t[k]) > 0.5) as u32) << 19) | (ln << 20) | (am << 25);
    }
}

/// The people part of the page's request (`coreKeys.ts` `peopleRequest`): columns by name, words by category.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PeopleRequest {
    pub legs: Vec<f32>,
    pub seeds: Vec<u32>,
    pub stance: Option<String>,
    /// Per category of `stance` its code (null: none); absent where it holds numbers.
    pub stance_codes: Option<Vec<Option<f32>>>,
    pub crouch: Option<String>,
    pub prone: Option<String>,
    pub downed: Option<String>,
    pub lean: Option<String>,
    pub lean_values: Option<Vec<Option<f32>>>,
    pub air: Option<String>,
    pub ground: bool,
}

/// A request's per-category values as `Said::Words` takes them.
pub fn values(v: &Option<Vec<Option<f32>>>) -> Vec<f32> {
    v.iter().flatten().map(|x| x.unwrap_or(f32::NAN)).collect()
}
