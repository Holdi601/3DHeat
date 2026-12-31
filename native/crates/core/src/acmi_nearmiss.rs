//! The near misses of a Tacview recording read by the core: the rows the page adds to a recording it opens
//! (`src/data/acmiTableNearMisses.ts`, docs/near-misses.md), for the tables the core keeps itself (heat tiles).
//!
//! A port of `acmiNearMiss.ts` (the finder), `acmiLaunchers.ts` (who fired) and `src/nearmiss/pass.ts` (the
//! geometry); whom a weapon struck comes from the events' own finder (`derive_acmi.rs`). The page's comments say
//! why each rule is as it is; here only what differs. The arithmetic is the page's, in f64, `Math.hypot` V8's and
//! sin and cos fdlibm's, and every search walks its candidates in the page's order. Held to the page by
//! `native/vectors/nearmiss` (tests/nearmiss_vectors.rs, src/data/native/nearMissVectors.test.ts).
//!
//! The page leaves recordings past four million rows alone, for its own memory. Here a near miss's columns are kept
//! by row (`Added`) and written out only when asked for, so every recording gets them.

use std::collections::{BTreeMap, HashMap};

use crate::acmi::AcmiTable;
use crate::derive_acmi::{hypot2, hypot3, Finder};
use crate::table::{Column, Dict};

type Vec3 = [f64; 3];

// ---------------------------------------------------------------------------
// The geometry (`pass.ts`)
// ---------------------------------------------------------------------------

/// A box round its owner's recorded point: half length and width, and how far it reaches under and over it.
#[derive(Clone, Copy)]
struct Body {
    hl: f64,
    hw: f64,
    bottom: f64,
    top: f64,
}

/// The target's forward, up and right in the world.
type Frame = [Vec3; 3];

fn frame_of(att: Vec3) -> Frame {
    let rad = |v: f64| (if v.is_finite() { v } else { 0.0 }) * (std::f64::consts::PI / 180.0);
    let (y, p, r) = (rad(att[0]), rad(att[1]), rad(att[2]));
    let (sy, cy, sp, cp) = (libm::sin(y), libm::cos(y), libm::sin(p), libm::cos(p));
    let (sr, cr) = (libm::sin(r), libm::cos(r));
    let r0 = [cy, -sy];
    let u0 = [-sy * sp, -cy * sp, cp];
    [
        [sy * cp, cy * cp, sp],
        [r0[0] * sr + u0[0] * cr, r0[1] * sr + u0[1] * cr, u0[2] * cr],
        [r0[0] * cr - u0[0] * sr, r0[1] * cr - u0[1] * sr, -u0[2] * sr],
    ]
}

fn in_frame(f: &Frame, v: Vec3) -> Vec3 {
    [0, 1, 2].map(|k| f[k][0] * v[0] + f[k][1] * v[1] + f[k][2] * v[2])
}

fn box_gap(b: &Body, f: f64, u: f64, r: f64) -> f64 {
    let a = (f.abs() - b.hl).max(0.0);
    let c = (b.bottom - u).max(u - b.top).max(0.0);
    let e = (r.abs() - b.hw).max(0.0);
    (a * a + c * c + e * e).sqrt()
}

/// Where on a straight piece (0..1) it came nearest, the gap, and the offset there (forward, up, right).
struct Near {
    s: f64,
    gap: f64,
    at: Vec3,
}

fn nearest(body: &Body, a: Vec3, b: Vec3) -> Near {
    let along = |s: f64| [0, 1, 2].map(|k| a[k] + (b[k] - a[k]) * s);
    let gap_at = |s: f64| {
        let p = along(s);
        box_gap(body, p[0], p[1], p[2])
    };
    let (mut lo, mut hi) = (0.0f64, 1.0f64);
    for _ in 0..44 {
        let (m1, m2) = (lo + (hi - lo) / 3.0, hi - (hi - lo) / 3.0);
        if gap_at(m1) <= gap_at(m2) {
            hi = m2;
        } else {
            lo = m1;
        }
    }
    let mut s = (lo + hi) / 2.0;
    let mut gap = gap_at(s);
    for e in [0.0, 1.0] {
        let g = gap_at(e);
        if g <= gap + 1e-9 {
            s = e;
            gap = g;
        }
    }
    Near { s, gap, at: along(s) }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum MissKind {
    Over,
    Under,
    Beside,
    Short,
    Cover,
}

impl MissKind {
    fn name(self) -> &'static str {
        match self {
            MissKind::Over => "over",
            MissKind::Under => "under",
            MissKind::Beside => "beside",
            MissKind::Short => "short",
            MissKind::Cover => "cover",
        }
    }
}

#[derive(Clone, Copy)]
struct Miss {
    kind: MissKind,
    distance: f64,
    right: f64,
    up: f64,
    fwd: f64,
    pass_up: f64,
}

fn passed(body: &Body, gap: f64, at: Vec3) -> Miss {
    let [f, u, r] = at;
    let mid = (body.bottom + body.top) / 2.0;
    let side = (f.abs() - body.hl).max(r.abs() - body.hw);
    let (over, under) = (u - body.top, body.bottom - u);
    let kind = if over > 0.0 && over >= side {
        MissKind::Over
    } else if under > 0.0 && under >= side {
        MissKind::Under
    } else {
        MissKind::Beside
    };
    Miss { kind, distance: gap, right: r, up: u - mid, fwd: f, pass_up: f64::NAN }
}

fn landed(body: &Body, frame: &Frame, e: Vec3, v: Vec3, line: [f64; 2]) -> Miss {
    let at = in_frame(frame, e);
    let mid = (body.bottom + body.top) / 2.0;
    let h = hypot2(v[0], v[1]);
    let (mut dx, mut dy, mut n) = (v[0], v[1], h);
    if !(h > 0.05 * v[2].abs()) || !(h > 1e-9) {
        [dx, dy] = line;
        n = hypot2(dx, dy);
    }
    if n > 1e-9 {
        dx /= n;
        dy /= n;
    } else {
        (dx, dy) = (1.0, 0.0);
    }
    let along = e[0] * dx + e[1] * dy;
    let side = (e[0] * dy - e[1] * dx).abs();
    let (fx, fy) = (frame[0][0], frame[0][1]);
    let fl = match hypot2(fx, fy) {
        l if l > 0.0 => l,
        _ => 1.0,
    };
    let c = ((fx * dx + fy * dy) / fl).abs();
    let s = (1.0 - c * c).max(0.0).sqrt();
    let off_along = along.abs() - (body.hl * c + body.hw * s);
    let off_side = side - (body.hl * s + body.hw * c);
    let kind = if off_side > off_along {
        MissKind::Beside
    } else if along < 0.0 {
        MissKind::Short
    } else {
        MissKind::Over
    };
    let mut pass_up = f64::NAN;
    if kind == MissKind::Short && h > 1e-9 {
        pass_up = e[2] + (v[2] / h) * -along - mid;
    }
    let distance = hypot2((at[0].abs() - body.hl).max(0.0), (at[2].abs() - body.hw).max(0.0));
    Miss { kind, distance, right: at[2], up: at[1] - mid, fwd: at[0], pass_up }
}

fn covered(body: &Body, frame: &Frame, e: Vec3, v: Vec3, reach: f64) -> Option<Miss> {
    let h = hypot3(v[0], v[1], v[2]);
    if !(h > 1e-9) {
        return None;
    }
    let k = reach / h;
    let n = nearest(body, in_frame(frame, e), in_frame(frame, [e[0] + v[0] * k, e[1] + v[1] * k, e[2] + v[2] * k]));
    if n.s <= 0.0 || n.s >= 1.0 {
        return None;
    }
    let mid = (body.bottom + body.top) / 2.0;
    Some(Miss { kind: MissKind::Cover, distance: n.gap, right: n.at[2], up: n.at[1] - mid, fwd: n.at[0], pass_up: f64::NAN })
}

// ---------------------------------------------------------------------------
// What a Tacview type is (`acmiEvents.ts`, `acmiLaunchers.ts`, `bodyOf`)
// ---------------------------------------------------------------------------

/// `ACMI_KINDS`' numbers.
const TARGET: u8 = 1;
const AIR: u8 = 2;
const HELI: u8 = 3;
const PAD: u8 = 4;
const WEAPON: u8 = 5;
const SHELL: u8 = 6;
const CHUTE: u8 = 7;

#[derive(Clone, Copy)]
struct TypeOf {
    kind: u8,
    body: Option<Body>,
    /// Fired by someone, and nobody's (`acmiLaunchers.ts`' own words).
    launched: bool,
    nobody: bool,
}

fn type_of(label: &str) -> TypeOf {
    let t = label.to_ascii_lowercase();
    // `/(^|\+)(A|B)(\+|$)/i` and `/A|B/i`.
    let word = |of: &[&str]| t.split('+').any(|w| of.contains(&w));
    let has = |of: &[&str]| of.iter().any(|w| t.contains(w));
    let kind = if has(&["parachutist"]) {
        CHUTE
    } else if word(&["shell", "bullet", "projectile"]) && !has(&["missile", "rocket", "bomb", "torpedo"]) {
        SHELL
    } else if word(&["missile", "rocket", "bomb", "torpedo", "weapon"]) && !has(&["decoy", "flare", "chaff"]) {
        WEAPON
    } else if has(&["aerodrome", "farp", "aircraftcarrier"]) {
        PAD
    } else if !word(&["air", "ground", "sea"])
        || has(&[
            "bullseye", "navaid", "waypoint", "decoy", "flare", "chaff", "shrapnel", "debris", "container", "weapon", "missile", "rocket", "bomb",
            "shell", "bullet", "projectile", "torpedo", "grenade",
        ])
    {
        0
    } else if word(&["air"]) && !word(&["ground"]) {
        if has(&["rotorcraft", "helicopter"]) {
            HELI
        } else {
            AIR
        }
    } else {
        TARGET
    };
    let b = |hl, hw, bottom, top| Some(Body { hl, hw, bottom, top });
    let body = if has(&["aircraftcarrier"]) {
        b(160.0, 35.0, 0.0, 30.0)
    } else if word(&["static", "building"]) {
        None
    } else {
        match kind {
            AIR => b(8.0, 6.0, -1.5, 2.5),
            HELI => b(7.0, 3.0, -2.0, 2.0),
            TARGET if has(&["human", "infantry", "parachutist"]) => b(0.3, 0.3, 0.0, 1.8),
            TARGET if has(&["sea", "watercraft"]) => {
                if has(&["warship", "frigate", "cruiser", "destroyer", "corvette"]) {
                    b(70.0, 8.0, 0.0, 25.0)
                } else {
                    b(25.0, 5.0, 0.0, 8.0)
                }
            }
            TARGET => b(3.5, 1.6, 0.0, 2.6),
            _ => None,
        }
    };
    TypeOf {
        kind,
        body,
        launched: word(&["weapon", "missile", "rocket", "bomb", "torpedo", "projectile", "shell", "bullet", "grenade"]),
        nobody: has(&["decoy", "flare", "chaff", "shrapnel", "debris", "container", "bullseye", "navaid", "waypoint", "misc", "aerodrome", "farp"]),
    }
}

// ---------------------------------------------------------------------------
// Who fired (`Launchers`)
// ---------------------------------------------------------------------------

/// No label, no key.
const NONE: u32 = u32::MAX;
const CELL: f64 = 2000.0;
const LAUNCH_REACH_M: f64 = 1500.0;
const LAUNCH_WINDOW_S: f64 = 3.0;
const STILL_REACH_M: f64 = 400.0;

type Cell = (i64, i64);

fn cell_of(x: f64, y: f64) -> Cell {
    ((x / CELL).floor() as i64, (y / CELL).floor() as i64)
}

/// Things by cell, each cell's in the order they entered it (a JS `Set`).
#[derive(Default)]
struct Cells {
    of: HashMap<Cell, BTreeMap<u64, u32>>,
    next: u64,
}

impl Cells {
    fn add(&mut self, c: Cell, i: u32) -> u64 {
        let s = self.next;
        self.next += 1;
        self.of.entry(c).or_default().insert(s, i);
        s
    }

    fn delete(&mut self, c: Cell, s: u64) {
        if let Some(set) = self.of.get_mut(&c) {
            set.remove(&s);
            if set.is_empty() {
                self.of.remove(&c);
            }
        }
    }

    fn at(&self, c: Cell) -> impl Iterator<Item = u32> + '_ {
        self.of.get(&c).into_iter().flat_map(|s| s.values().copied())
    }
}

struct Seen {
    x: f64,
    y: f64,
    alt: f64,
    t: f64,
    label: u32,
    side: u32,
    cell: Cell,
    seq: u64,
}

/// A weapon's launcher: its label and its key, `NONE` for none known.
#[derive(Clone, Copy)]
struct By {
    label: u32,
    key: u32,
}
const NOBODY: By = By { label: NONE, key: NONE };

#[derive(Default)]
struct Launchers {
    units: HashMap<u32, Seen>,
    cells: Cells,
    weapons: HashMap<u32, By>,
}

impl Launchers {
    #[allow(clippy::too_many_arguments)]
    fn row(&mut self, key: u32, removed: bool, ty: &TypeOf, label: u32, side: u32, x: f64, y: f64, alt: f64, t: f64) -> By {
        if ty.launched {
            let by = match self.weapons.get(&key) {
                Some(&b) => b,
                None => {
                    let b = self.nearest(x, y, alt, t, side);
                    self.weapons.insert(key, b);
                    b
                }
            };
            if removed {
                self.weapons.remove(&key);
            }
            return by;
        }
        if removed {
            if let Some(u) = self.units.remove(&key) {
                self.cells.delete(u.cell, u.seq);
            }
        } else if !ty.nobody && x.is_finite() && y.is_finite() {
            let cell = cell_of(x, y);
            let seq = match self.units.get(&key) {
                Some(u) if u.cell == cell => u.seq,
                had => {
                    if let Some(u) = had {
                        self.cells.delete(u.cell, u.seq);
                    }
                    self.cells.add(cell, key)
                }
            };
            self.units.insert(key, Seen { x, y, alt: if alt.is_finite() { alt } else { 0.0 }, t, label, side, cell, seq });
        }
        NOBODY
    }

    fn nearest(&self, x: f64, y: f64, alt: f64, t: f64, side: u32) -> By {
        if !x.is_finite() || !y.is_finite() {
            return NOBODY;
        }
        let (cx, cy) = cell_of(x, y);
        let mut best = NOBODY;
        let mut score = f64::INFINITY;
        for i in -1..=1 {
            for j in -1..=1 {
                for key in self.cells.at((cx + i, cy + j)) {
                    let u = &self.units[&key];
                    if side != 0 && u.side != 0 && u.side != side {
                        continue;
                    }
                    let d = hypot3(u.x - x, u.y - y, u.alt - if alt.is_finite() { alt } else { u.alt });
                    let dt = (t - u.t).abs();
                    if d > if dt > LAUNCH_WINDOW_S { STILL_REACH_M } else { LAUNCH_REACH_M } {
                        continue;
                    }
                    let s = d + dt.min(LAUNCH_WINDOW_S * 10.0) * 100.0;
                    if s < score {
                        score = s;
                        best = By { label: u.label, key };
                    }
                }
            }
        }
        best
    }
}

// ---------------------------------------------------------------------------
// The finder (`AcmiNearMissFinder`)
// ---------------------------------------------------------------------------

const SHELL_NEAR: f64 = 10.0;
const SHELL_FAR: f64 = 50.0;
const WEAPON_NEAR: f64 = 50.0;
const WEAPON_FAR: f64 = 200.0;
const STALE_S: f64 = 3.0;
const SAME_S: f64 = 0.02;
const BURST_GAP_S: f64 = 1.0;

/// An object's last row, and where its launcher stood when it fired.
#[derive(Clone, Copy)]
struct Info {
    row: u32,
    muzzle: Option<Vec3>,
}

struct Unit {
    key: u32,
    info: Info,
    team: u32,
    body: Body,
    air: bool,
    p: Vec3,
    t: f64,
    /// The sample before the last.
    q: Vec3,
    qt: f64,
    v: Vec3,
    att: Vec3,
    cell: Cell,
    seq: u64,
}

impl Unit {
    /// Where it was at `t`: between its last two samples, or moved on from the last.
    fn place(&self, t: f64) -> Vec3 {
        if t >= self.t {
            let lag = if t - self.t <= STALE_S { t - self.t } else { 0.0 };
            return [0, 1, 2].map(|k| self.p[k] + self.v[k] * lag);
        }
        let span = self.t - self.qt;
        let s = if span > 1e-6 { ((t - self.qt) / span).max(0.0) } else { 1.0 };
        [0, 1, 2].map(|k| self.q[k] + (self.p[k] - self.q[k]) * s)
    }
}

/// How near a shot came to a unit so far.
struct Best {
    unit: u32,
    gap: f64,
    t: f64,
    at: Vec3,
    close: Vec3,
    frame: Frame,
    local: Vec3,
    /// Nearest at the path's last point: it was still coming.
    last: bool,
    /// Found in the piece just measured.
    fresh: bool,
}

struct Shot {
    info: Info,
    team: u32,
    /// The launcher's label.
    shooter: u32,
    shell: bool,
    near: f64,
    far: f64,
    from: Vec3,
    p: Vec3,
    t: f64,
    v: Vec3,
    n: u32,
    /// Pieces of the path not yet measured, the frame they belong to not over.
    todo: Vec<(Vec3, f64)>,
    best: Vec<Best>,
    hit: Vec<u32>,
    gone: f64,
    due: bool,
}

struct Found {
    victim: u32,
    weapon: u32,
    shooter: u32,
    t: f64,
    at: Vec3,
    close: Option<Vec3>,
    from: Vec3,
    impact: Option<Vec3>,
    miss: Miss,
    target: bool,
    calc: bool,
    unchecked: bool,
    near: f64,
    burst: u32,
}

/// What a shot's end says of one unit.
struct End {
    miss: Miss,
    impact: Option<Vec3>,
    close: Option<Vec3>,
    calc: bool,
    unchecked: bool,
    t: f64,
}

struct Nears<'a> {
    /// Per side: neutral.
    neutral: &'a [bool],
    /// Units are kept to the end: a shot still under way may have passed one long gone.
    units: Vec<Unit>,
    unit_of: HashMap<u32, u32>,
    cells: Cells,
    shots: Vec<Shot>,
    free: Vec<u32>,
    shot_of: HashMap<u32, u32>,
    due: Vec<u32>,
    gone_units: Vec<u32>,
    bursts: HashMap<(u32, u32), (u32, f64)>,
    next_burst: u32,
    now: f64,
    out: Vec<Found>,
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

impl<'a> Nears<'a> {
    fn new(neutral: &'a [bool]) -> Self {
        Nears {
            neutral,
            units: Vec::new(),
            unit_of: HashMap::new(),
            cells: Cells::default(),
            shots: Vec::new(),
            free: Vec::new(),
            shot_of: HashMap::new(),
            due: Vec::new(),
            gone_units: Vec::new(),
            bursts: HashMap::new(),
            next_burst: 1,
            now: f64::NEG_INFINITY,
            out: Vec::new(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn sample(&mut self, key: u32, t: f64, mut p: Vec3, ty: &TypeOf, team: u32, info: Info, att: Vec3, shooter: u32) {
        if !p[0].is_finite() || !p[1].is_finite() || !t.is_finite() {
            return;
        }
        if !p[2].is_finite() {
            p[2] = 0.0;
        }
        self.advance(t);
        if let Some(&i) = self.shot_of.get(&key) {
            let w = &mut self.shots[i as usize];
            w.info = info;
            let dt = t - w.t;
            if dt <= 1e-3 {
                return;
            }
            w.todo.push((w.p, w.t));
            w.v = [0, 1, 2].map(|k| (p[k] - w.p[k]) / dt);
            w.p = p;
            w.t = t;
            w.n += 1;
            self.is_due(i);
            return;
        }
        if let Some(&i) = self.unit_of.get(&key) {
            let u = &mut self.units[i as usize];
            u.info = info;
            u.team = team;
            u.att = att;
            let dt = t - u.t;
            if dt > 1e-3 {
                u.q = u.p;
                u.qt = u.t;
                u.v = [0, 1, 2].map(|k| (p[k] - u.p[k]) / dt);
                u.t = t;
            }
            u.p = p;
            let c = cell_of(p[0], p[1]);
            if c != u.cell {
                self.cells.delete(u.cell, u.seq);
                u.cell = c;
                u.seq = self.cells.add(c, i);
            }
            return;
        }
        if ty.kind == WEAPON || ty.kind == SHELL {
            let shell = ty.kind == SHELL;
            let w = Shot {
                info,
                team,
                shooter,
                shell,
                near: if shell { SHELL_NEAR } else { WEAPON_NEAR },
                far: if shell { SHELL_FAR } else { WEAPON_FAR },
                from: info.muzzle.unwrap_or(p),
                p,
                t,
                v: [0.0; 3],
                n: 1,
                todo: Vec::new(),
                best: Vec::new(),
                hit: Vec::new(),
                gone: f64::NAN,
                due: false,
            };
            let i = match self.free.pop() {
                Some(i) => {
                    self.shots[i as usize] = w;
                    i
                }
                None => {
                    self.shots.push(w);
                    (self.shots.len() - 1) as u32
                }
            };
            self.shot_of.insert(key, i);
            return;
        }
        let Some(body) = ty.body else { return };
        let i = self.units.len() as u32;
        let cell = cell_of(p[0], p[1]);
        let seq = self.cells.add(cell, i);
        self.units.push(Unit { key, info, team, body, air: ty.kind == AIR || ty.kind == HELI, p, t, q: p, qt: t, v: [0.0; 3], att, cell, seq });
        self.unit_of.insert(key, i);
    }

    fn is_due(&mut self, i: u32) {
        let w = &mut self.shots[i as usize];
        if !w.due {
            w.due = true;
            self.due.push(i);
        }
    }

    fn hit(&mut self, weapon: u32, target: u32) {
        if let Some(&i) = self.shot_of.get(&weapon) {
            self.shots[i as usize].hit.push(target);
        }
    }

    fn removed(&mut self, key: u32, t: f64) {
        self.advance(t);
        if let Some(i) = self.shot_of.remove(&key) {
            self.shots[i as usize].gone = t;
            self.is_due(i);
        } else if let Some(i) = self.unit_of.remove(&key) {
            self.gone_units.push(i);
        }
    }

    fn advance(&mut self, t: f64) {
        if t <= self.now {
            return;
        }
        self.settle();
        self.now = t;
    }

    fn settle(&mut self) {
        for i in std::mem::take(&mut self.due) {
            let w = &mut self.shots[i as usize];
            w.due = false;
            let mut todo = std::mem::take(&mut w.todo);
            todo.push((w.p, w.t));
            for k in 1..todo.len() {
                self.piece(i, todo[k - 1], todo[k], k == todo.len() - 1);
            }
            if !self.shots[i as usize].gone.is_nan() {
                self.end(i);
                self.shots[i as usize].best = Vec::new();
                self.free.push(i);
            }
        }
        for i in std::mem::take(&mut self.gone_units) {
            let u = &self.units[i as usize];
            self.cells.delete(u.cell, u.seq);
        }
    }

    fn piece(&mut self, i: u32, a: (Vec3, f64), b: (Vec3, f64), is_last: bool) {
        let w = &mut self.shots[i as usize];
        if w.team == 0 {
            return;
        }
        let far = w.far;
        for k in &mut w.best {
            k.last = false;
        }
        let (c0, c1) = (cell_of(a.0[0].min(b.0[0]) - far, a.0[1].min(b.0[1]) - far), cell_of(a.0[0].max(b.0[0]) + far, a.0[1].max(b.0[1]) + far));
        for cx in c0.0..=c1.0 {
            for cy in c0.1..=c1.1 {
                for k in self.cells.at((cx, cy)) {
                    against(w, k, &self.units[k as usize], self.neutral, a, b, is_last);
                }
            }
        }
    }

    fn end(&mut self, i: u32) {
        let w = &self.shots[i as usize];
        if w.n < 2 || w.team == 0 {
            return;
        }
        let own = w.gone - w.t <= SAME_S;
        let more = if own { 0.0 } else { (w.gone - w.t).min(1.0) };
        if more > 0.0 {
            let a = (w.p, w.t);
            let b = ([0, 1, 2].map(|k| w.p[k] + w.v[k] * more), w.t + more);
            for k in &mut self.shots[i as usize].best {
                k.fresh = false;
            }
            self.piece(i, a, b, true);
            for k in &mut self.shots[i as usize].best {
                k.last = k.fresh;
            }
        }
        let w = &self.shots[i as usize];
        let mut out: Vec<(&Best, End)> = Vec::new();
        for b in &w.best {
            let u = &self.units[b.unit as usize];
            if w.hit.contains(&u.key) {
                continue;
            }
            let r = if b.last {
                ended(w, u, b, own, more)
            } else {
                Some(End { miss: passed(&u.body, b.gap, b.local), impact: own.then_some(w.p), close: Some(b.close), calc: false, unchecked: false, t: b.t })
            };
            let Some(r) = r else { continue };
            if !(r.miss.distance <= 1e-6 && r.miss.kind != MissKind::Cover) && r.miss.distance <= w.far {
                out.push((b, r));
            }
        }
        out.sort_by(|p, q| p.1.miss.distance.partial_cmp(&q.1.miss.distance).unwrap_or(std::cmp::Ordering::Equal));
        for (n, (b, r)) in out.into_iter().enumerate() {
            let u = &self.units[b.unit as usize];
            // One shooter's shells at one unit without a pause; every missile, rocket or bomb its own.
            let burst = if w.shell {
                let had = self.bursts.get(&(w.shooter, u.key)).copied().filter(|h| (r.t - h.1).abs() <= BURST_GAP_S);
                let id = had.map_or(self.next_burst, |h| h.0);
                self.bursts.insert((w.shooter, u.key), (id, had.map_or(r.t, |h| h.1.max(r.t))));
                id
            } else {
                self.next_burst
            };
            if burst == self.next_burst {
                self.next_burst += 1;
            }
            self.out.push(Found {
                victim: u.info.row,
                weapon: w.info.row,
                shooter: w.shooter,
                t: r.t,
                at: b.at,
                close: r.close,
                from: w.from,
                impact: r.impact,
                miss: r.miss,
                target: n == 0 && w.hit.is_empty(),
                calc: r.calc,
                unchecked: r.unchecked,
                near: (r.miss.distance / w.near).min(1.0),
                burst,
            });
        }
    }
}

/// A piece of a shot's way against one unit.
fn against(w: &mut Shot, unit: u32, u: &Unit, neutral: &[bool], a: (Vec3, f64), b: (Vec3, f64), is_last: bool) {
    if u.team == 0 || u.team == w.team || neutral[u.team as usize] || w.hit.contains(&u.key) {
        return;
    }
    let from = sub(a.0, u.place(a.1));
    let to = sub(b.0, u.place(b.1));
    let reach = w.far + hypot3(u.body.hl, u.body.hw, u.body.top.max(-u.body.bottom));
    let d = sub(to, from);
    let dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    let s = if dd > 1e-12 { (-(from[0] * d[0] + from[1] * d[1] + from[2] * d[2]) / dd).clamp(0.0, 1.0) } else { 0.0 };
    if hypot3(from[0] + d[0] * s, from[1] + d[1] * s, from[2] + d[2] * s) > reach {
        return;
    }
    let frame = frame_of(u.att);
    let n = nearest(&u.body, in_frame(&frame, from), in_frame(&frame, to));
    let had = w.best.iter().position(|k| k.unit == unit);
    if had.is_some_and(|k| w.best[k].gap <= n.gap) {
        return;
    }
    let t = a.1 + (b.1 - a.1) * n.s;
    let best = Best {
        unit,
        gap: n.gap,
        t,
        at: u.place(t),
        close: [0, 1, 2].map(|k| a.0[k] + (b.0[k] - a.0[k]) * n.s),
        frame,
        local: n.at,
        last: is_last && n.s >= 1.0,
        fresh: true,
    };
    match had {
        Some(k) => w.best[k] = best,
        None => w.best.push(best),
    }
}

/// The miss of a shot nearest at its very end.
fn ended(w: &Shot, u: &Unit, b: &Best, own: bool, more: f64) -> Option<End> {
    let flying = u.air && hypot3(u.v[0], u.v[1], u.v[2]) > 0.5;
    let floor = b.at[2] + u.body.bottom;
    let mut e = None;
    let mut t = w.t;
    if own {
        if (w.p[2] - floor).abs() < 15.0 || (w.v[2] < 0.0 && !u.air) {
            e = Some(w.p);
        }
    } else if !flying && w.v[2] < 0.0 && w.p[2] >= floor {
        let s = (floor - w.p[2]) / w.v[2];
        if s <= more + 0.1 {
            e = Some([w.p[0] + w.v[0] * s, w.p[1] + w.v[1] * s, floor]);
            t = w.t + s;
        }
    }
    if let Some(e) = e {
        let miss = landed(&u.body, &b.frame, sub(e, u.place(t)), w.v, [e[0] - w.from[0], e[1] - w.from[1]]);
        return Some(End { miss, impact: Some(e), close: Some(e), calc: !own, unchecked: !own, t });
    }
    if !own && w.shell {
        let v = if flying { sub(w.v, u.v) } else { w.v };
        let miss = covered(&u.body, &b.frame, sub(w.p, u.place(w.t)), v, hypot3(w.v[0], w.v[1], w.v[2]) * more.max(1e-3))?;
        return Some(End { miss, impact: None, close: None, calc: true, unchecked: false, t: b.t });
    }
    Some(End { miss: passed(&u.body, b.gap, b.local), impact: own.then_some(w.p), close: Some(b.close), calc: !own, unchecked: !own && !flying, t: b.t })
}

// ---------------------------------------------------------------------------
// The rows (`withAcmiNearMisses`)
// ---------------------------------------------------------------------------

/// The columns the rows bring, texts then numbers.
pub const TEXT: [&str; 5] = ["other", "missKind", "missRole", "Weapon", "WeaponType"];
pub const NUM: [&str; 18] = [
    "missDistance", "missRight", "missUp", "missFwd", "missPassUp", "missCalc", "missNear", "burst", "fromX", "fromY", "fromZ", "impactX", "impactY", "impactZ",
    "closeX", "closeY", "closeZ", "missLevel",
];

/// The added rows' own columns, kept by row: few rows of many hold anything.
pub struct Added {
    /// The table's rows that are near misses, in order.
    pub at: Vec<u32>,
    text: [Vec<String>; 5],
    num: Vec<[f64; 18]>,
}

impl Added {
    /// Whether `name` is one of its columns.
    pub fn has(name: &str) -> bool {
        TEXT.contains(&name) || NUM.contains(&name)
    }

    /// Column `name` over a table of `rows` rows: '' or NaN on every row that is no near miss.
    pub fn column(&self, name: &str, rows: usize) -> Option<Column> {
        if let Some(k) = NUM.iter().position(|n| *n == name) {
            let mut v = vec![f64::NAN; rows];
            for (&r, n) in self.at.iter().zip(&self.num) {
                v[r as usize] = n[k];
            }
            return Some(Column::Num(v));
        }
        let k = TEXT.iter().position(|n| *n == name)?;
        // Labels by first appearance: '' where the first row between near misses stands.
        let mut d = Dict::new();
        let mut empty = None;
        let mut next = 0;
        for (&r, s) in self.at.iter().zip(&self.text[k]) {
            if r > next && empty.is_none() {
                empty = Some(d.intern(""));
            }
            d.intern(s);
            next = r + 1;
        }
        let empty = empty.unwrap_or_else(|| if (next as usize) < rows { d.intern("") } else { 0 });
        let mut ids = vec![empty; rows];
        for (&r, s) in self.at.iter().zip(&self.text[k]) {
            ids[r as usize] = d.intern(s);
        }
        Some(Column::Text(Dict::with_parts(d.labels, ids)))
    }

    /// Roughly what it weighs.
    pub fn bytes(&self) -> u64 {
        self.at.len() as u64 * (4 + 18 * 8 + 5 * 48)
    }
}

fn text<'t>(t: &'t AcmiTable, name: &str) -> Option<&'t Dict> {
    match &t.data[t.columns.iter().position(|c| c == name)?] {
        Column::Text(d) => Some(d),
        Column::Num(_) => None,
    }
}

fn num<'t>(t: &'t AcmiTable, name: &str) -> Option<&'t [f64]> {
    match &t.data[t.columns.iter().position(|c| c == name)?] {
        Column::Num(v) => Some(v),
        Column::Text(_) => None,
    }
}

/// Gives `t` a `nearmiss` row for each unit a weapon narrowly missed, in its place in time, and returns those rows'
/// own columns (`Added::column`); None where there is none.
pub fn add_near_misses(t: &mut AcmiTable) -> Option<Added> {
    if t.columns.iter().any(|c| Added::has(c)) {
        return None;
    }
    let t0 = t.reference_time.unwrap_or(0.0);
    let found = find(t, t0)?;
    let names = text(t, "Name")?;
    let types = text(t, "Type")?;
    let label = |d: &Dict, r: u32| d.labels[d.ids[r as usize] as usize].clone();
    let objects = text(t, "Object")?;
    let nowhere = [f64::NAN; 3];
    let mut added = Added { at: Vec::with_capacity(found.len()), text: Default::default(), num: Vec::with_capacity(found.len()) };
    for m in &found {
        let words = [
            if m.shooter == NONE { String::new() } else { objects.labels[m.shooter as usize].clone() },
            m.miss.kind.name().to_owned(),
            (if m.target { "target" } else { "bystander" }).to_owned(),
            label(names, m.weapon),
            label(types, m.weapon),
        ];
        for (c, w) in added.text.iter_mut().zip(words) {
            c.push(w);
        }
        let (i, c) = (m.impact.unwrap_or(nowhere), m.close.unwrap_or(nowhere));
        added.num.push([
            m.miss.distance, m.miss.right, m.miss.up, m.miss.fwd, m.miss.pass_up, m.calc as u8 as f64, m.near, m.burst as f64, m.from[0], m.from[1], m.from[2],
            i[0], i[1], i[2], c[0], c[1], c[2], if m.unchecked { 0.0 } else { f64::NAN },
        ]);
    }

    // Per new row: the table's row, or -1 - the near miss's index.
    let n = t.rows + found.len();
    let time = num(t, "Time")?;
    let mut from: Vec<i64> = Vec::with_capacity(n);
    let (mut k, mut r) = (0usize, 0usize);
    for i in 0..n {
        if k < found.len() && (r >= t.rows || found[k].t + t0 < time[r]) {
            added.at.push(i as u32);
            from.push(-1 - k as i64);
            k += 1;
        } else {
            from.push(r as i64);
            r += 1;
        }
    }
    let row = |i: i64| if i < 0 { found[(-1 - i) as usize].victim as usize } else { i as usize };
    for (name, col) in t.columns.iter().zip(t.data.iter_mut()) {
        match col {
            Column::Num(v) => {
                let mut out: Vec<f64> = from.iter().map(|&i| v[row(i)]).collect();
                let own: Option<fn(&Found, f64) -> f64> = match name.as_str() {
                    "Time" => Some(|m, t0| m.t + t0),
                    "X" => Some(|m, _| m.at[0]),
                    "Y" => Some(|m, _| m.at[1]),
                    "Altitude" => Some(|m, _| m.at[2]),
                    _ => None,
                };
                if let Some(own) = own {
                    for (m, &i) in found.iter().zip(&added.at) {
                        out[i as usize] = own(m, t0);
                    }
                }
                *v = out;
            }
            Column::Text(d) => {
                let own = match name.as_str() {
                    "Event" => Some("nearmiss"),
                    "EventObjects" => Some(""),
                    _ => None,
                };
                // Labels anew by first appearance: a near miss may stand before the row it takes its words from.
                let old = std::mem::take(d);
                let mut map = vec![NONE; old.labels.len()];
                let mut out = Dict::with_capacity(n);
                for &i in &from {
                    let id = match own {
                        Some(w) if i < 0 => out.intern(w),
                        _ => {
                            let o = old.ids[row(i)] as usize;
                            if map[o] == NONE {
                                map[o] = out.intern(&old.labels[o]);
                            }
                            map[o]
                        }
                    };
                    out.ids.push(id);
                }
                *d = out;
            }
        }
    }
    t.rows = n;
    Some(added)
}

/// Every near miss of the table, in time order; None where there is none.
fn find(t: &AcmiTable, t0: f64) -> Option<Vec<Found>> {
    let time = num(t, "Time")?;
    let (xs, ys, zs) = (num(t, "X")?, num(t, "Y")?, num(t, "Altitude")?);
    let att = [num(t, "Heading")?, num(t, "Pitch")?, num(t, "Roll")?];
    let (objects, events, types) = (text(t, "Object")?, text(t, "Event")?, text(t, "Type")?);
    let (colors, coalitions) = (text(t, "Color")?, text(t, "Coalition")?);
    let kinds: Vec<TypeOf> = types.labels.iter().map(|l| type_of(l)).collect();
    if !kinds.iter().any(|k| k.kind == WEAPON || k.kind == SHELL) {
        return None;
    }
    // An object's id is the end of its label; `NONE` for the recording's own rows.
    let mut ids = Dict::new();
    let keys: Vec<u32> = objects.labels.iter().map(|l| l.rfind('#').map(|i| &l[i + 1..]).filter(|id| !id.is_empty()).map_or(NONE, |id| ids.intern(id))).collect();
    // A side: the colour, else the coalition; 0 for none.
    let mut sides = Dict::new();
    sides.intern("");
    let mut side_ids = |d: &Dict| d.labels.iter().map(|l| sides.intern(&l.to_lowercase())).collect::<Vec<u32>>();
    let (by_color, by_coalition) = (side_ids(colors), side_ids(coalitions));
    let neutral: Vec<bool> = sides.labels.iter().map(|s| matches!(s.as_str(), "neutral" | "neutrals" | "grey" | "gray" | "white")).collect();
    let sample = events.labels.iter().position(|l| l.is_empty()).map_or(NONE, |i| i as u32);
    let removal = events.labels.iter().position(|l| l == "Removed").map_or(NONE, |i| i as u32);

    let mut near = Nears::new(&neutral);
    let mut hits = Finder::hits();
    let mut launchers = Launchers::default();
    let mut infos: HashMap<u32, Info> = HashMap::new();
    for r in 0..t.rows {
        let removed = events.ids[r] == removal;
        let object = objects.ids[r];
        let key = keys[object as usize];
        if (!removed && events.ids[r] != sample) || key == NONE {
            continue;
        }
        let ty = &kinds[types.ids[r] as usize];
        let side = match by_color[colors.ids[r] as usize] {
            0 => by_coalition[coalitions.ids[r] as usize],
            s => s,
        };
        let s = time[r] - t0;
        let (x, y, z) = (xs[r], ys[r], zs[r]);
        let own = launchers.row(key, removed, ty, object, side, x, y, z, s);
        if removed {
            if let Some(struck) = hits.removed(key as u64, 0, s) {
                near.hit(key, struck as u32);
            }
            near.removed(key, s);
            infos.remove(&key);
            continue;
        }
        let muzzle = infos.get(&key).and_then(|i| i.muzzle).or_else(|| {
            let by = infos.get(&own.key)?.row as usize;
            Some([xs[by], ys[by], if zs[by].is_finite() { zs[by] } else { 0.0 }])
        });
        let info = Info { row: r as u32, muzzle };
        infos.insert(key, info);
        let shooter = (own.key != NONE).then_some(own.key as u64);
        hits.sample(key as u64, 0, s, x, y, z, ty.kind, true, shooter);
        near.sample(key, s, [x, y, z], ty, side, info, [att[0][r], att[1][r], att[2][r]], own.label);
    }
    near.settle();
    let mut found = near.out;
    if found.is_empty() {
        return None;
    }
    found.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn types_as_the_page_reads_them() {
        let kind = |t: &str| type_of(t).kind;
        assert_eq!(kind("Air+FixedWing"), AIR);
        assert_eq!(kind("Air+Rotorcraft"), HELI);
        assert_eq!(kind("Ground+Heavy+Armor+Vehicle+Tank"), TARGET);
        assert_eq!(kind("Projectile+Shell"), SHELL);
        assert_eq!(kind("Medium+Weapon+Bomb"), WEAPON);
        assert_eq!(kind("Misc+Decoy+Flare"), 0);
        assert_eq!(kind("Ground+Static+Aerodrome"), PAD);
        assert_eq!(kind("Air+Parachutist"), CHUTE);
        assert!(type_of("Ground+Static+Building").body.is_none());
        assert_eq!(type_of("Sea+Watercraft+AircraftCarrier").body.unwrap().hl, 160.0);
        assert_eq!(type_of("Ground+Light+Human+Infantry").body.unwrap().top, 1.8);
    }

    #[test]
    fn columns_stand_on_their_rows_only() {
        let a = Added { at: vec![0, 1, 3], text: [vec!["a".into(), "b".into(), "a".into()], vec![], vec![], vec![], vec![]], num: vec![[1.0; 18], [2.0; 18], [3.0; 18]] };
        let Some(Column::Num(v)) = a.column("missUp", 5) else { panic!() };
        assert_eq!((v[0], v[1], v[2].is_nan(), v[3], v[4].is_nan()), (1.0, 2.0, true, 3.0, true));
        let Some(Column::Text(d)) = a.column("other", 5) else { panic!() };
        assert_eq!(d.ids.iter().map(|&i| d.labels[i as usize].as_str()).collect::<Vec<_>>(), ["a", "b", "", "a", ""]);
        assert_eq!(d.labels, ["a", "b", ""]);
        assert!(a.column("Name", 5).is_none());
    }
}
