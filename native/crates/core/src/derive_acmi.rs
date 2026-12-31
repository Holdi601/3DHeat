//! A Tacview recording's derived columns that need more than a lookup (FB12-D1), the core's twin of
//! two passes of src/data/canonical.ts:
//!
//!   `infer`              `inferAcmiEvents`: a recording converted before its events were worked out
//!                        has them found by `AcmiEventFinder` (src/data/acmiEvents.ts) and set on the
//!                        rows they stand on (a weapon's removal its hit, miss or kill, a unit's
//!                        removal its death or crash, a sample its take-off, landing, stop, rearm or
//!                        spawn, a parachutist's first sample its ejection)
//!   `give_to_launchers`  `giveToLaunchers`: each weapon track's rows take the player-or-AI of the
//!                        unit nearest where and when it appeared
//!
//! Only what decides a row's event is ported: bursts, damage, a hit's geometry and every event's
//! detail stand on no row (or change none) and are left out. The arithmetic is the page's, in f64,
//! `Math.hypot` V8's, and every search walks its candidates in the page's order (a cell's units in
//! the order they entered it), so ties fall the same way. Rows are in sorted (time) order here and in
//! load order in the page: the finder takes them in time order either way (ties in time in load
//! order, which the sort kept), and the launcher search breaks a tie by the load order.
//! Held to the page by `native/vectors/derive` (tacview-old, tacview-new).

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use rayon::prelude::*;
use serde::Deserialize;

use crate::derive::{Cat, Tracks};

/// What the page tells of the recording's labels (`InferPlan` in src/data/derivePlan.ts).
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InferPlan {
    /// The `type` column.
    pub r#type: String,
    /// The `Removed` label's index (-1: none).
    pub removed: i32,
    /// Per event label: a sample (a position).
    pub sample: Vec<bool>,
    /// Per type label: its `ACMI_KINDS` index.
    pub kinds: Vec<u8>,
    /// Per type label: a fixed object (no spawn).
    pub fixed: Vec<bool>,
    /// Per `EVENT_KINDS` entry: the rank a row's event keeps (`RANK`).
    pub rank: Vec<i32>,
    /// Per label the finder tells: its `EVENT_KINDS` index.
    pub told: HashMap<String, i32>,
}

// The constants of src/data/acmiEvents.ts.
const HIT_REACH_M: f64 = 40.0;
const SHELL_REACH_M: f64 = 15.0;
const KILL_WINDOW_S: f64 = 60.0;
const AIR_WINDOW_S: f64 = 120.0;
const QUICK_S: f64 = 10.0;
const FLYING_MS: f64 = 20.0;
const GROUND_MS: f64 = 35.0;
const FLY_MS: f64 = 50.0;
const STOP_S: f64 = 20.0;
const SETTLE_S: f64 = 3.0;
const REARM_S: f64 = 120.0;
const STALE_S: f64 = 3.0;
const STRETCH_S: f64 = 1.0;
const ENDED_S: f64 = 0.02;
const CUT_SHORT: f64 = 0.75;
const LAUNCH_REACH_M: f64 = 1500.0;
const EJECT_REACH_M: f64 = 500.0;
const PAD_REACH_M: f64 = 5000.0;
const CELL: f64 = 2000.0;
const RING: usize = 32;

/// `ACMI_KINDS`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Other,
    Target,
    Air,
    Heli,
    Pad,
    Weapon,
    Shell,
    Chute,
}

impl Kind {
    fn of(i: u8) -> Kind {
        match i {
            1 => Kind::Target,
            2 => Kind::Air,
            3 => Kind::Heli,
            4 => Kind::Pad,
            5 => Kind::Weapon,
            6 => Kind::Shell,
            7 => Kind::Chute,
            _ => Kind::Other,
        }
    }
    fn located(self) -> bool {
        matches!(self, Kind::Target | Kind::Air | Kind::Heli | Kind::Pad)
    }
    fn aircraft(self) -> bool {
        matches!(self, Kind::Air | Kind::Heli)
    }
}

/// The events that stand on a row (`tell` with a ref).
#[derive(Clone, Copy)]
enum Told {
    Launch,
    Hit,
    Miss,
    Kill,
    Death,
    Crash,
    Takeoff,
    Landing,
    Touchdown,
    Stop,
    Rearm,
    Eject,
    Spawn,
}

const TOLD: [(&str, Told); 13] = [
    ("launch", Told::Launch),
    ("hit", Told::Hit),
    ("miss", Told::Miss),
    ("kill", Told::Kill),
    ("death", Told::Death),
    ("crash", Told::Crash),
    ("takeoff", Told::Takeoff),
    ("landing", Told::Landing),
    ("touchdown", Told::Touchdown),
    ("stop", Told::Stop),
    ("rearm", Told::Rearm),
    ("eject", Told::Eject),
    ("spawn", Told::Spawn),
];

/// V8's `Math.hypot`: scaled by the largest, Kahan-summed.
pub(crate) fn js_hypot(v: &[f64]) -> f64 {
    let mut max = 0.0f64;
    let mut nan = false;
    for &x in v {
        let a = x.abs();
        if a.is_nan() {
            nan = true;
        } else if a > max {
            max = a;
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
    for &x in v {
        let n = x.abs() / max;
        let s = n * n - comp;
        let p = sum + s;
        comp = (p - sum) - s;
        sum = p;
    }
    sum.sqrt() * max
}

pub(crate) fn hypot2(a: f64, b: f64) -> f64 {
    js_hypot(&[a, b])
}

pub(crate) fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    js_hypot(&[a, b, c])
}

/// `Math.min` / `Math.max` of two (NaN wins).
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == b && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b || (a == b && b.is_sign_negative()) {
        a
    } else {
        b
    }
}

/// `cellKey`: as the page's float arithmetic, exact in i64.
fn cell_key(cx: i64, cy: i64) -> i64 {
    (cx + 0x8000) * 0x10000 + (cy + 0x8000)
}

fn cell_of(x: f64, y: f64) -> i64 {
    cell_key((x / CELL).floor() as i64, (y / CELL).floor() as i64)
}

/// A sample kept for later: when, how high, and its row.
#[derive(Clone, Copy)]
struct Snap {
    t: f64,
    z: f64,
    r: u32,
}

/// The last hit on a unit: when, whether its weapon had a launcher, the weapon's removal row.
#[derive(Clone, Copy)]
struct Hit {
    t: f64,
    shooter: bool,
    r: u32,
}

struct Obj {
    key: u64,
    kind: Kind,
    shooter: Option<u32>,
    x: f64,
    y: f64,
    z: f64,
    t: f64,
    vx: f64,
    vy: f64,
    vz: f64,
    n: u32,
    /// A shell's last step was much shorter than the one before: it ended within it.
    cut: bool,
    cell: i64,
    /// Its place in its cell (the order it entered), while in one.
    seq: Option<u64>,
    gone: f64,
    r: u32,
    hit: Option<Hit>,
    state: u8,
    gref: f64,
    gx: f64,
    gy: f64,
    ring: VecDeque<Snap>,
    stop: Option<Snap>,
    landed: f64,
    long_stop: Option<Snap>,
    touch: Option<Snap>,
    slow: f64,
    moved: f64,
    climbed: bool,
}

impl Obj {
    fn snap(&self) -> Snap {
        Snap {
            t: self.t,
            z: self.z,
            r: self.r,
        }
    }
}

/// Units by cell, each cell's in the order they entered it (a JS `Set`).
type Grid = HashMap<i64, BTreeMap<u64, u32>>;

#[derive(Clone, Copy)]
enum Want {
    /// Any unit but an airfield.
    Unit,
    /// An aircraft or helicopter.
    Aircraft,
    /// An aerodrome, FARP or carrier.
    Pad,
}

/// `AcmiEventFinder`, as far as it decides rows: its events go straight onto `data`.
pub(crate) struct Finder<'a> {
    /// The caller names the launchers it knows, and only wants to know whom a weapon struck.
    hits_only: bool,
    objs: Vec<Obj>,
    free: Vec<u32>,
    live: HashMap<u64, u32>,
    /// Located units that are no airfield, and the airfields: a cell's order in each is its order in the page's one set.
    units: Grid,
    pads: Grid,
    seq: u64,
    pending: VecDeque<u32>,
    data: &'a mut [u8],
    rank: Vec<i32>,
    told: [i32; 13],
}

impl<'a> Finder<'a> {
    fn new(data: &'a mut [u8], plan: &InferPlan) -> Self {
        let mut told = [-1i32; 13];
        for (label, t) in TOLD {
            told[t as usize] = plan.told.get(label).copied().unwrap_or(-1);
        }
        Finder {
            hits_only: false,
            objs: Vec::new(),
            free: Vec::new(),
            live: HashMap::new(),
            units: HashMap::new(),
            pads: HashMap::new(),
            seq: 0,
            pending: VecDeque::new(),
            data,
            rank: plan.rank.clone(),
            told,
        }
    }

    /// Only whom each weapon struck (`removed` says it), launchers as the caller names them: `AcmiEventFinder` with `named`.
    pub(crate) fn hits() -> Finder<'static> {
        let plan = InferPlan {
            r#type: String::new(),
            removed: -1,
            sample: Vec::new(),
            kinds: Vec::new(),
            fixed: Vec::new(),
            rank: Vec::new(),
            told: HashMap::new(),
        };
        Finder {
            hits_only: true,
            ..Finder::new(&mut [], &plan)
        }
    }

    /// `tell`'s effect on the rows (`inferAcmiEvents`' emit): the event a row keeps by rank.
    fn tell(&mut self, what: Told, r: u32) {
        let k = self.told[what as usize];
        if k < 0 {
            return;
        }
        let rank = |i: i32| self.rank.get(i as usize).copied().unwrap_or(0);
        let cur = self.data[r as usize] as i32;
        if rank(k) >= rank(cur) {
            self.data[r as usize] = k as u8;
        }
    }

    fn grid(&mut self, kind: Kind) -> &mut Grid {
        if kind == Kind::Pad {
            &mut self.pads
        } else {
            &mut self.units
        }
    }

    fn cell_add(&mut self, i: u32) {
        let (kind, cell) = (self.objs[i as usize].kind, self.objs[i as usize].cell);
        let s = self.seq;
        self.seq += 1;
        self.grid(kind).entry(cell).or_default().insert(s, i);
        self.objs[i as usize].seq = Some(s);
    }

    fn cell_delete(&mut self, i: u32) {
        let o = &self.objs[i as usize];
        let (kind, cell) = (o.kind, o.cell);
        if let Some(s) = self.objs[i as usize].seq.take() {
            if let Some(set) = self.grid(kind).get_mut(&cell) {
                set.remove(&s);
            }
        }
    }

    fn alloc(&mut self, o: Obj) -> u32 {
        match self.free.pop() {
            Some(i) => {
                self.objs[i as usize] = o;
                i
            }
            None => {
                self.objs.push(o);
                (self.objs.len() - 1) as u32
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn sample(
        &mut self,
        key: u64,
        r: u32,
        t: f64,
        x: f64,
        y: f64,
        z: f64,
        kind: u8,
        fixed: bool,
        shooter: Option<u64>,
    ) {
        if !x.is_finite() || !y.is_finite() || !t.is_finite() {
            return;
        }
        let z = if z.is_finite() { z } else { 0.0 };
        self.advance(t);
        let Some(&i) = self.live.get(&key) else {
            let kind = Kind::of(kind);
            if kind == Kind::Other {
                return;
            }
            let o = Obj {
                key,
                kind,
                shooter: None,
                x,
                y,
                z,
                t,
                vx: 0.0,
                vy: 0.0,
                vz: 0.0,
                n: 1,
                cut: false,
                cell: cell_of(x, y),
                seq: None,
                gone: f64::NAN,
                r,
                hit: None,
                state: 0,
                gref: f64::NAN,
                gx: f64::NAN,
                gy: f64::NAN,
                ring: VecDeque::new(),
                stop: None,
                landed: f64::NAN,
                long_stop: None,
                touch: None,
                slow: f64::NAN,
                moved: t,
                climbed: false,
            };
            let i = self.alloc(o);
            self.live.insert(key, i);
            self.first(i, fixed, shooter);
            if kind == Kind::Shell {
                return;
            }
            if kind.located() {
                self.cell_add(i);
            }
            return;
        };
        let o = &mut self.objs[i as usize];
        let dt = t - o.t;
        if dt <= 1e-3 {
            o.x = x;
            o.y = y;
            o.z = z;
            o.r = r;
            return;
        }
        let same = x == o.x && y == o.y;
        let held = same && t - o.moved < 2.0 && o.n > 1;
        if !same {
            o.moved = t;
        }
        if !held {
            if o.kind == Kind::Shell {
                o.cut = o.n > 1
                    && hypot3((x - o.x) / dt, (y - o.y) / dt, (z - o.z) / dt) < CUT_SHORT * hypot3(o.vx, o.vy, o.vz);
            }
            o.vx = (x - o.x) / dt;
            o.vy = (y - o.y) / dt;
            o.vz = (z - o.z) / dt;
        }
        o.x = x;
        o.y = y;
        o.z = z;
        o.t = t;
        o.r = r;
        o.n += 1;
        let kind = o.kind;
        if kind.located() {
            let c = cell_of(x, y);
            if c != o.cell {
                self.cell_delete(i);
                self.objs[i as usize].cell = c;
                self.cell_add(i);
            }
        }
        if kind.aircraft() && !self.hits_only {
            self.flight(i);
        }
    }

    /// An object gone; for a weapon, the key of the unit it struck.
    pub(crate) fn removed(&mut self, key: u64, r: u32, t: f64) -> Option<u64> {
        self.advance(t);
        let i = self.live.remove(&key)?;
        let mut struck = None;
        self.objs[i as usize].gone = t;
        match self.objs[i as usize].kind {
            Kind::Weapon | Kind::Shell => {
                struck = self.weapon_end(i, r, t).map(|b| self.objs[b as usize].key);
                self.free.push(i);
            }
            Kind::Target | Kind::Air | Kind::Heli => {
                self.objs[i as usize].r = r;
                self.pending.push_back(i);
            }
            _ => {
                self.cell_delete(i);
                self.free.push(i);
            }
        }
        struck
    }

    fn advance(&mut self, t: f64) {
        while let Some(&u) = self.pending.front() {
            if !(self.objs[u as usize].gone < t) {
                break;
            }
            self.pending.pop_front();
            self.judge(u);
        }
    }

    fn finish(&mut self) {
        while let Some(u) = self.pending.pop_front() {
            self.judge(u);
        }
    }

    /// `nearest`: the unit wanted nearest (x, y, z) at `t` within `reach`; `gone`: removed in this frame too.
    #[allow(clippy::too_many_arguments)]
    fn nearest(
        &self,
        x: f64,
        y: f64,
        z: f64,
        t: f64,
        reach: f64,
        want: Want,
        gone: bool,
    ) -> Option<u32> {
        let cx = (x / CELL).floor() as i64;
        let cy = (y / CELL).floor() as i64;
        let mut best = None;
        let mut bd = reach;
        let span = (reach / CELL).ceil() as i64;
        let grid = if matches!(want, Want::Pad) {
            &self.pads
        } else {
            &self.units
        };
        for i in -span..=span {
            for j in -span..=span {
                let Some(set) = grid.get(&cell_key(cx + i, cy + j)) else {
                    continue;
                };
                for &k in set.values() {
                    let u = &self.objs[k as usize];
                    let ok = match want {
                        Want::Unit | Want::Pad => true,
                        Want::Aircraft => u.kind.aircraft(),
                    };
                    if !ok || (!gone && u.gone < t) {
                        continue;
                    }
                    let lag = if (t - u.t).abs() <= STALE_S {
                        t - u.t
                    } else {
                        0.0
                    };
                    let d = hypot3(
                        u.x + u.vx * lag - x,
                        u.y + u.vy * lag - y,
                        u.z + u.vz * lag - z,
                    );
                    if d < bd {
                        bd = d;
                        best = Some(k);
                    }
                }
            }
        }
        best
    }

    fn pad_z_near(&self, x: f64, y: f64, z: f64, t: f64) -> Option<f64> {
        self.nearest(x, y, z, t, PAD_REACH_M, Want::Pad, true)
            .map(|p| self.objs[p as usize].z)
    }

    /// `groundUnder` (the recording's AGL is not read here: the page passes none).
    fn ground_under(&self, i: u32) -> f64 {
        let o = &self.objs[i as usize];
        if let Some(z) = self.pad_z_near(o.x, o.y, o.z, o.t) {
            return z;
        }
        if o.gref.is_finite() && hypot2(o.x - o.gx, o.y - o.gy) < PAD_REACH_M {
            return o.gref;
        }
        f64::NAN
    }

    /// `first`: a launch, an ejection or a spawn.
    fn first(&mut self, i: u32, fixed: bool, shooter: Option<u64>) {
        let o = &self.objs[i as usize];
        let (kind, x, y, z, t, r) = (o.kind, o.x, o.y, o.z, o.t, o.r);
        match kind {
            Kind::Weapon | Kind::Shell => {
                let s = if self.hits_only {
                    shooter
                        .and_then(|k| self.live.get(&k).copied())
                        .filter(|&u| self.objs[u as usize].kind != Kind::Pad)
                } else {
                    self.nearest(x, y, z, t, LAUNCH_REACH_M, Want::Unit, false)
                };
                self.objs[i as usize].shooter = s;
                if kind == Kind::Weapon {
                    self.tell(Told::Launch, r);
                }
            }
            Kind::Chute => {
                if self
                    .nearest(x, y, z, t, EJECT_REACH_M, Want::Aircraft, true)
                    .is_some()
                {
                    self.tell(Told::Eject, r);
                }
            }
            Kind::Pad => {}
            _ => {
                if !fixed {
                    self.tell(Told::Spawn, r);
                }
            }
        }
    }

    /// `flight`: an aircraft's sample, on the ground or flying, and what changed.
    fn flight(&mut self, i: u32) {
        let ground = self.ground_under(i);
        let mut told: Vec<(Told, u32)> = Vec::new();
        let o = &mut self.objs[i as usize];
        let here = o.snap();
        o.ring.push_back(here);
        if o.ring.len() > RING {
            o.ring.pop_front();
        }
        let hs = hypot2(o.vx, o.vy);
        let above = o.z - ground;
        let heli = o.kind == Kind::Heli;
        let slow = if heli {
            hs < 1.5 && o.vz.abs() < 0.5 && !(above > 25.0)
        } else {
            hs < GROUND_MS && o.vz.abs() < 5.0
        };
        if !slow {
            o.slow = f64::NAN;
        } else if o.slow.is_nan() {
            o.slow = o.t;
        }
        let on_ground = slow && (o.t - o.slow >= SETTLE_S || o.state == 0);
        let flying = if heli {
            hs > 5.0 || above > 10.0
        } else {
            (hs > FLY_MS && !(above < 10.0)) || hs > 90.0
        };
        if o.state != 1 && on_ground {
            if o.state == 2 {
                // `landing`: the touchdown is where its height last settled, some samples back.
                let mut td = here;
                for s in o.ring.iter().rev() {
                    if (s.z - here.z).abs() > 4.0 {
                        break;
                    }
                    td = *s;
                }
                o.touch = None;
                o.landed = td.t;
                told.push((Told::Landing, td.r));
            }
            o.state = 1;
        } else if o.state != 2 && flying {
            if o.state == 1 {
                if o.stop.is_some() && !heli {
                    stop_over(o, &mut told);
                }
                if let Some(l) = o.long_stop {
                    told.push((Told::Rearm, l.r));
                }
                told.push((Told::Takeoff, o.r));
            }
            o.state = 2;
            o.long_stop = None;
            o.stop = None;
            o.touch = None;
            o.climbed = false;
        }
        if o.state == 1 {
            o.gref = o.z;
            o.gx = o.x;
            o.gy = o.y;
            if heli {
                if o.stop.is_none() {
                    o.stop = Some(here);
                }
                if o.landed.is_finite() && o.t - o.stop.unwrap().t >= REARM_S {
                    o.long_stop = o.stop;
                }
            } else if hs < 1.0 {
                if o.stop.is_none() {
                    o.stop = Some(here);
                }
            } else if hs > 2.0 && o.stop.is_some() {
                stop_over(o, &mut told);
            }
        } else if o.state == 2 && above.is_finite() {
            if above > 30.0 {
                o.climbed = true;
            }
            if above < 3.0 && o.touch.is_none() && o.climbed {
                o.touch = Some(here);
            } else if above > 10.0 {
                if let Some(t) = o.touch.take() {
                    told.push((Told::Touchdown, t.r));
                }
            }
        }
        for (k, r) in told {
            self.tell(k, r);
        }
    }

    /// `weaponEnd`: a weapon removed, a hit on the unit its last stretch passed nearest (returned), else a miss.
    fn weapon_end(&mut self, i: u32, r: u32, t: f64) -> Option<u32> {
        let w = &self.objs[i as usize];
        let shell = w.kind == Kind::Shell;
        // Its end is written: it came down there. One that strikes a unit is gone without a last sample.
        if shell && w.cut && t - w.t <= ENDED_S {
            return None;
        }
        let reach = if shell { SHELL_REACH_M } else { HIT_REACH_M };
        let s_max = js_min(STRETCH_S, js_max(0.0, t - w.t) + 0.1);
        let ex = w.x + w.vx * s_max;
        let ey = w.y + w.vy * s_max;
        let cx0 = (js_min(w.x, ex) / CELL).floor() as i64 - 1;
        let cx1 = (js_max(w.x, ex) / CELL).floor() as i64 + 1;
        let cy0 = (js_min(w.y, ey) / CELL).floor() as i64 - 1;
        let cy1 = (js_max(w.y, ey) / CELL).floor() as i64 + 1;
        let mut best: Option<u32> = None;
        let mut best_d = reach;
        for cx in cx0..=cx1 {
            for cy in cy0..=cy1 {
                let Some(set) = self.units.get(&cell_key(cx, cy)) else {
                    continue;
                };
                for &k in set.values() {
                    let u = &self.objs[k as usize];
                    if Some(k) == w.shooter || u.gone < w.t - 1.0 {
                        continue;
                    }
                    let moving = (w.t - u.t).abs() <= STALE_S;
                    let lag = if moving { w.t - u.t } else { 0.0 };
                    let dx = w.x - (u.x + u.vx * lag);
                    let dy = w.y - (u.y + u.vy * lag);
                    let dz = w.z - (u.z + u.vz * lag);
                    let rx = w.vx - if moving { u.vx } else { 0.0 };
                    let ry = w.vy - if moving { u.vy } else { 0.0 };
                    let rz = w.vz - if moving { u.vz } else { 0.0 };
                    let rr = rx * rx + ry * ry + rz * rz;
                    let s = if rr > 1e-9 {
                        js_min(s_max, js_max(0.0, -(dx * rx + dy * ry + dz * rz) / rr))
                    } else {
                        0.0
                    };
                    let d = hypot3(dx + rx * s, dy + ry * s, dz + rz * s);
                    if d < best_d {
                        best_d = d;
                        best = Some(k);
                    }
                }
            }
        }
        let shooter = w.shooter.is_some();
        match best {
            None => {
                if !shell {
                    self.tell(Told::Miss, r);
                }
            }
            Some(b) => {
                self.objs[b as usize].hit = Some(Hit { t, shooter, r });
                self.tell(Told::Hit, r);
            }
        }
        best
    }

    /// `judge`: a unit removed, killed by the last hit on it, crashed, or just gone.
    fn judge(&mut self, i: u32) {
        self.cell_delete(i);
        let u = &self.objs[i as usize];
        let window = if u.kind == Kind::Target {
            KILL_WINDOW_S
        } else {
            AIR_WINDOW_S
        };
        let since = u.hit.map_or(f64::INFINITY, |h| u.gone - h.t);
        if let Some(h) = u.hit {
            if since <= window
                && !(u.kind != Kind::Target
                    && since > QUICK_S
                    && hypot3(u.vx, u.vy, u.vz) < FLYING_MS)
            {
                let r = u.r;
                if h.shooter {
                    self.tell(Told::Kill, h.r);
                }
                self.tell(Told::Death, r);
                return;
            }
        }
        if u.kind != Kind::Target && u.state == 2 {
            let (z, vx, vy, vz, r) = (u.z, u.vx, u.vy, u.vz, u.r);
            let above = z - self.ground_under(i);
            if vz < -15.0 || (above < 30.0 && hypot2(vx, vy) > 40.0) {
                self.tell(Told::Crash, r);
            }
        }
    }
}

/// `stopOver`: a stop on the ground over; a long one after a landing is where it was rearmed.
fn stop_over(o: &mut Obj, told: &mut Vec<(Told, u32)>) {
    let s = o.stop.take().unwrap();
    let dur = o.t - s.t;
    if dur >= STOP_S {
        told.push((Told::Stop, s.r));
    }
    if dur >= REARM_S && o.landed.is_finite() {
        o.long_stop = Some(s);
    }
}

/// `inferAcmiEvents`: the events a Tacview recording leaves unsaid, on the rows they stand on.
/// Positions are the dataset's (metres, y up): the finder's x, y level are its x and z.
#[allow(clippy::too_many_arguments)]
pub(crate) fn infer(
    plan: &InferPlan,
    ev: Cat,
    ty: Cat,
    time: &[f32],
    pos: [&[f32]; 3],
    tracks: &Tracks,
    data: &mut [u8],
) {
    let n = data.len();
    let removed = plan.removed;
    let is_removed = |r: usize| removed >= 0 && ev.data.at(r) == removed as u32;
    let wanted = |r: usize| plan.kinds.get(ty.data.at(r) as usize).is_some_and(|&k| k != 0);
    let sample = |r: usize| {
        plan.sample
            .get(ev.data.at(r) as usize)
            .copied()
            .unwrap_or(false)
    };
    let mut rows: Vec<u32> = (0..n)
        .into_par_iter()
        .filter(|&r| wanted(r) && (is_removed(r) || sample(r)) && (time[r] as f64).is_finite())
        .map(|r| r as u32)
        .collect();
    // In time order, a frame's samples before its removals (ties: the load order, which the sort kept).
    rows.par_sort_unstable_by(|&a, &b| {
        let (ta, tb) = (time[a as usize] as f64, time[b as usize] as f64);
        ta.partial_cmp(&tb)
            .unwrap()
            .then(is_removed(a as usize).cmp(&is_removed(b as usize)))
            .then(a.cmp(&b))
    });
    let mut f = Finder::new(data, plan);
    let [px, py, pz] = pos;
    for r in rows {
        let ri = r as usize;
        let key = tracks.of(ri).to_bits();
        let t = time[ri] as f64;
        if is_removed(ri) {
            f.removed(key, r, t);
        } else {
            let k = ty.data.at(ri) as usize;
            f.sample(
                key,
                r,
                t,
                px[ri] as f64,
                pz[ri] as f64,
                py[ri] as f64,
                plan.kinds[k],
                plan.fixed.get(k).copied().unwrap_or(false),
                None,
            );
        }
    }
    f.finish();
}

/// `LAUNCH_WINDOW_S`, `LAUNCH_REACH_M` of canonical.ts.
const LAUNCH_WINDOW_S: f64 = 2.0;
const GIVE_REACH_M: f64 = 1500.0;

/// `giveToLaunchers`: each weapon track's rows take the player-or-AI of the unit nearest where and
/// when it appeared. `weapon[r] == 0` marks a weapon's row; `actor` is per row, 255 unknown.
#[allow(clippy::too_many_arguments)]
pub(crate) fn give_to_launchers(
    time: &[f32],
    pos: [&[f32]; 3],
    session: Option<&[u32]>,
    order: Option<&[u32]>,
    weapon: &[u8],
    tracks: &Tracks,
    actor: &mut [u8],
    none: u8,
) {
    let n = actor.len();
    // Each weapon track's first row (its launch), in time order: rows are sorted by time.
    let mut seen: HashSet<u64> = HashSet::new();
    let mut launches: Vec<(u64, u32)> = Vec::new();
    for r in 0..n {
        if weapon[r] == 0 {
            let k = tracks.of(r).to_bits();
            if seen.insert(k) {
                launches.push((k, r as u32));
            }
        }
    }
    if launches.is_empty() {
        return;
    }
    // Sorted by time as the page sorts them (a stable sort: ties keep the first row's order).
    launches.sort_by(|a, b| {
        (time[a.1 as usize] as f64)
            .partial_cmp(&(time[b.1 as usize] as f64))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let lt: Vec<f64> = launches.iter().map(|l| time[l.1 as usize] as f64).collect();
    let w_n = lt.len();
    let [px, py, pz] = pos;
    let load = |r: usize| order.map_or(r as u32, |o| o[r]);
    let first_at = |t: f64| {
        let (mut lo, mut hi) = (0usize, w_n);
        while lo < hi {
            let m = (lo + hi) >> 1;
            if lt[m] < t - LAUNCH_WINDOW_S {
                lo = m + 1;
            } else {
                hi = m;
            }
        }
        lo
    };
    // The best unit for each launch: the lowest score, a tie to the row first in load order (the page's
    // walk). Each part of the rows keeps its own for the launches near its times, then the parts merge.
    type Best = (f64, u32, u32);
    let actor_ro: &[u8] = actor;
    let parts: Vec<(usize, Vec<Best>)> = (0..n)
        .into_par_iter()
        .with_min_len(1 << 16)
        .fold(
            || (usize::MAX, Vec::<Best>::new()),
            |(mut base, mut best), r| {
                if weapon[r] == 0 || actor_ro[r] == none {
                    return (base, best);
                }
                let t = time[r] as f64;
                let lo = first_at(t);
                let mut w = lo;
                while w < w_n && lt[w] <= t + LAUNCH_WINDOW_S {
                    let lr = launches[w].1 as usize;
                    if session.is_some_and(|s| s[lr] != s[r]) {
                        w += 1;
                        continue;
                    }
                    let d = hypot3(
                        px[r] as f64 - px[lr] as f64,
                        py[r] as f64 - py[lr] as f64,
                        pz[r] as f64 - pz[lr] as f64,
                    );
                    if !(d > GIVE_REACH_M) {
                        let score = d + (t - lt[w]).abs() * 100.0 * 1.0;
                        if score < f64::INFINITY {
                            // Grow this part's window of launches to take `w`.
                            if base == usize::MAX {
                                base = w;
                            }
                            if w < base {
                                let mut grown = vec![(f64::INFINITY, u32::MAX, u32::MAX); base - w];
                                grown.extend_from_slice(&best);
                                best = grown;
                                base = w;
                            }
                            if w - base >= best.len() {
                                best.resize(w - base + 1, (f64::INFINITY, u32::MAX, u32::MAX));
                            }
                            let b = &mut best[w - base];
                            let l = load(r);
                            if score < b.0 || (score == b.0 && l < b.1) {
                                *b = (score, l, r as u32);
                            }
                        }
                    }
                    w += 1;
                }
                (base, best)
            },
        )
        .collect();
    let mut best: Vec<Best> = vec![(f64::INFINITY, u32::MAX, u32::MAX); w_n];
    for (base, part) in parts {
        for (j, &c) in part.iter().enumerate() {
            let b = &mut best[base + j];
            if c.2 != u32::MAX && (c.0 < b.0 || (c.0 == b.0 && c.1 < b.1)) {
                *b = c;
            }
        }
    }
    let mut given: HashMap<u64, u8> = HashMap::new();
    for (w, b) in best.iter().enumerate() {
        if b.2 != u32::MAX {
            given.insert(launches[w].0, actor[b.2 as usize]);
        }
    }
    if given.is_empty() {
        return;
    }
    actor.par_iter_mut().enumerate().for_each(|(r, a)| {
        if weapon[r] == 0 {
            if let Some(&v) = given.get(&tracks.of(r).to_bits()) {
                *a = v;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hypot_is_v8s() {
        assert_eq!(hypot3(3.0, 4.0, 0.0), 5.0);
        assert_eq!(hypot2(0.0, 0.0), 0.0);
        assert!(hypot2(f64::NAN, 1.0).is_nan());
        assert_eq!(hypot2(f64::INFINITY, f64::NAN), f64::INFINITY);
    }

    #[test]
    fn min_max_are_js() {
        assert!(js_max(0.0, f64::NAN).is_nan());
        assert!(js_min(f64::NAN, 1.0).is_nan());
        assert_eq!(js_max(0.0, -1.0), 0.0);
        assert!(js_max(-0.0, 0.0).is_sign_positive());
        assert!(js_min(0.0, -0.0).is_sign_negative());
    }

    #[test]
    fn cells_as_the_page_numbers_them() {
        assert_eq!(cell_of(0.0, 0.0), 0x8000 * 0x10000 + 0x8000);
        assert_eq!(cell_of(-1.0, 1999.0), 0x7fff * 0x10000 + 0x8000);
    }
}
