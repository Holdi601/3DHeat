//! The close-quarters walk (`src/insights/cqb/walk.ts` `stepWalk`), line by line: each round's players, and at every
//! death the duel as it stood.

use std::collections::VecDeque;

use crate::js;
use crate::out::Bag;
use crate::rows::{Block, Fold, Map, Set};

const RING: usize = 16;
const SPEED_WINDOW: f64 = 1.0;
const PRE_AIM: f64 = 0.75;
const TRADE_SECS: f64 = 5.0;
const FLASH_SECS: f64 = 3.0;
const UTIL_RANGE: f64 = 15.0;
const SMOKE_SECS: f64 = 18.0;
const CROSS_RANGE: f64 = 25.0;
const CROSS_ANGLE: f64 = 35.0;
const STILL: f64 = 0.75;
const LURK: f64 = 30.0;
const STACK: f64 = 10.0;
const AWAY: f64 = 30.0;
const NEAR: f64 = 12.0;
const FUNNEL_SECS: f64 = 2.5;
const EARLY_SECS: f64 = 25.0;
const CLOCK: f64 = 10.0;
const MAX_TEAMS: usize = 8;
const MAX_DUELS: usize = 400_000;
const PI: f64 = std::f64::consts::PI;

const K_POS: i8 = 0;
const K_KILL: i8 = 1;
const K_DEATH: i8 = 2;
const K_SPAWN: i8 = 3;
const K_FLASH: i8 = 4;
const K_SMOKE: i8 = 5;
const K_FIRE: i8 = 7;
const K_PLANT: i8 = 8;
const K_DEFUSE: i8 = 9;
/// Any other event: its result and loadout columns still count.
pub const K_EVENT: i8 = 10;
const K_SKIP: i8 = 11;

const NONE: u32 = u32::MAX;

struct Slot {
    person: i32,
    team: i32,
    up: bool,
    seen: bool,
    deaths: u32,
    last_death: f64,
    rt: [f64; RING],
    rx: [f32; RING],
    ry: [f32; RING],
    rz: [f32; RING],
    ryaw: [f32; RING],
    head: usize,
    cnt: usize,
    place: i32,
    entry: i64,
    entry_t: f64,
    buy: f64,
    last_t: f64,
    watch_open: i64,
    watch_plant: i64,
    lt: f64,
    lx: f64,
    lz: f64,
    lately: i32,
    older: u32,
    newer: u32,
    mate: u32,
}

impl Slot {
    fn new(person: i32, team: i32) -> Self {
        Slot {
            person,
            team,
            up: false,
            seen: false,
            deaths: 0,
            last_death: -1e9,
            rt: [0.0; RING],
            rx: [0.0; RING],
            ry: [0.0; RING],
            rz: [0.0; RING],
            ryaw: [0.0; RING],
            head: 0,
            cnt: 0,
            place: -1,
            entry: -1,
            entry_t: -1e9,
            buy: f64::NAN,
            last_t: f64::NAN,
            watch_open: -1,
            watch_plant: -1,
            lt: 0.0,
            lx: 0.0,
            lz: 0.0,
            lately: -1,
            older: NONE,
            newer: NONE,
            mate: NONE,
        }
    }

    fn push(&mut self, t: f64, x: f32, y: f32, z: f32, yaw: f32) {
        let h = self.head;
        (self.rt[h], self.rx[h], self.ry[h], self.rz[h], self.ryaw[h]) = (t, x, y, z, yaw);
        (self.lt, self.lx, self.lz) = (t, x as f64, z as f64);
        self.head = (h + 1) % RING;
        self.cnt = (self.cnt + 1).min(RING);
    }

    /// The latest sample at or before `t` (the oldest if none is).
    fn at(&self, t: f64) -> Option<usize> {
        for k in 1..=self.cnt {
            let i = (self.head + RING - k) % RING;
            if self.rt[i] <= t + 1e-6 {
                return Some(i);
            }
        }
        (self.cnt > 0).then(|| (self.head + RING - self.cnt) % RING)
    }

    fn latest(&self) -> Option<usize> {
        (self.cnt > 0).then(|| (self.head + RING - 1) % RING)
    }

    fn xz(&self, i: usize) -> (f64, f64) {
        (self.rx[i] as f64, self.rz[i] as f64)
    }

    fn speed(&self, t: f64, win: f64) -> f64 {
        let Some(a) = self.at(t) else { return f64::NAN };
        let mut b = a;
        for k in 1..=self.cnt {
            b = (self.head + RING - k) % RING;
            if self.rt[b] <= self.rt[a] - win + 1e-6 {
                break;
            }
        }
        let dt = self.rt[a] - self.rt[b];
        if dt < win * 0.4 {
            return f64::NAN;
        }
        dist(self.xz(a), self.xz(b)) / dt
    }
}

fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    js::hypot(&[a.0 - b.0, a.1 - b.1])
}

fn wrap(a: f64) -> f64 {
    let mut v = (a + PI) % (2.0 * PI);
    if v < 0.0 {
        v += 2.0 * PI;
    }
    (v - PI).abs()
}

/// Radians between a's view and the bearing from a to b.
fn offset(a: &Slot, ia: Option<usize>, b: &Slot, ib: Option<usize>) -> f64 {
    let (Some(ia), Some(ib)) = (ia, ib) else { return f64::NAN };
    let yaw = a.ryaw[ia] as f64;
    if !yaw.is_finite() {
        return f64::NAN;
    }
    let ((ax, az), (bx, bz)) = (a.xz(ia), b.xz(ib));
    let (dx, dz) = (bx - ax, bz - az);
    if dx == 0.0 && dz == 0.0 {
        return f64::NAN;
    }
    wrap(yaw - libm::atan2(dx, -dz))
}

struct Util {
    t: f64,
    x: f64,
    z: f64,
    team: i32,
    kind: i8,
    thrower: i32,
}

struct Round {
    id: i32,
    start: f64,
    last_t: f64,
    slots: Vec<Slot>,
    standing: [i32; MAX_TEAMS],
    newest: [u32; MAX_TEAMS],
    unsorted: [bool; MAX_TEAMS],
    by: Map<i32, u32>,
    plant_t: f64,
    plant_team: i32,
    plant_x: f64,
    plant_z: f64,
    plant_alive: Option<[i32; MAX_TEAMS]>,
    defused: bool,
    util: VecDeque<Util>,
    won_sum: [f64; MAX_TEAMS],
    won_n: [f64; MAX_TEAMS],
    next_clock: f64,
    duels: Vec<u32>,
    /// A duel of two sides was among them.
    fought: bool,
    snapped: bool,
    pending: VecDeque<(i32, f64)>,
    stack: Option<[i8; MAX_TEAMS]>,
    clutch: Vec<(i32, i32, u32)>,
    util_n: [f64; MAX_TEAMS],
    flashes: Vec<u32>,
    place_at: Map<i64, u32>,
    place_t: Vec<(i64, f64)>,
    place_e: Vec<i64>,
    early: Set<i64>,
}

impl Round {
    fn alive(&mut self, i: usize, v: bool) {
        let s = &mut self.slots[i];
        if s.up == v {
            return;
        }
        s.up = v;
        if s.team >= 0 && (s.team as usize) < MAX_TEAMS {
            self.standing[s.team as usize] += if v { 1 } else { -1 };
        }
    }

    fn team(&mut self, i: usize, team: i32) {
        let was = self.slots[i].up;
        self.alive(i, false);
        self.slots[i].team = team;
        self.alive(i, was);
    }

    fn slot(&mut self, person: i32, team: i32) -> usize {
        let next = self.slots.len() as u32;
        let i = *self.by.entry(person).or_insert(next) as usize;
        if i == next as usize {
            self.slots.push(Slot::new(person, team));
        } else if team >= 0 && self.slots[i].team < 0 {
            self.team(i, team);
        }
        i
    }

    /// Keeps a side's players in the order they were last seen (`Lately`).
    fn seen(&mut self, i: usize, t: f64) {
        let side = self.slots[i].team as usize;
        let top = self.newest[side];
        if top != NONE && t < self.slots[top as usize].lt {
            self.unsorted[side] = true;
        }
        if top == i as u32 {
            return;
        }
        let (was, older, newer) = (self.slots[i].lately, self.slots[i].older, self.slots[i].newer);
        if was >= 0 {
            if newer != NONE {
                self.slots[newer as usize].older = older;
            } else {
                self.newest[was as usize] = older;
            }
            if older != NONE {
                self.slots[older as usize].newer = newer;
            }
        }
        let top = self.newest[side];
        let s = &mut self.slots[i];
        (s.lately, s.older, s.newer) = (side as i32, top, NONE);
        if top != NONE {
            self.slots[top as usize].newer = i as u32;
        }
        self.newest[side] = i as u32;
    }

    fn nearest_mate(&self, i: usize, t: f64, upm: f64) -> f64 {
        let s = &self.slots[i];
        let Some(a) = s.latest() else { return f64::NAN };
        let mut best = f64::INFINITY;
        for (q, o) in self.slots.iter().enumerate() {
            if q == i || !o.up || o.team != s.team {
                continue;
            }
            let Some(j) = o.latest() else { continue };
            if t - o.rt[j] > 2.0 {
                continue;
            }
            best = js::min(best, dist(o.xz(j), s.xz(a)));
        }
        best / upm
    }

    fn near(&self, i: usize, q: usize, t: f64, limit: f64) -> bool {
        let (s, o) = (&self.slots[i], &self.slots[q]);
        q != i && o.up && o.team == s.team && o.cnt > 0 && t - o.lt <= 2.0 && dist((o.lx, o.lz), (s.lx, s.lz)) <= limit
    }

    /// Whether the nearest living teammate stands farther off than `limit`; none alone.
    fn far(&mut self, i: usize, t: f64, limit: f64) -> Option<bool> {
        let (team, mate, x, z) = (self.slots[i].team, self.slots[i].mate, self.slots[i].lx, self.slots[i].lz);
        if mate != NONE && self.near(i, mate as usize, t, limit) {
            return Some(false);
        }
        if !(x + z).is_finite() {
            return None;
        }
        let mut any = false;
        let sorted = !self.unsorted[team as usize];
        let mut q = if sorted { self.newest[team as usize] } else { 0 };
        while q != NONE && (q as usize) < self.slots.len() {
            let o = &self.slots[q as usize];
            let next = if sorted { o.older } else { q + 1 };
            let old = t - o.lt > 2.0;
            if sorted && old {
                break;
            }
            if q as usize != i && o.up && o.cnt > 0 && !old && o.team == team {
                if self.near(i, q as usize, t, limit) {
                    self.slots[i].mate = q;
                    return Some(false);
                }
                any |= (o.lx + o.lz).is_finite();
            }
            q = next;
        }
        any.then_some(true)
    }

    fn crossers(&self, s: usize, foe: usize, t: f64, upm: f64) -> f64 {
        let (Some(fi), Some(si)) = (self.slots[foe].at(t), self.slots[s].at(t)) else { return 0.0 };
        let (fx, fz) = self.slots[foe].xz(fi);
        let (sx, sz) = self.slots[s].xz(si);
        let b0 = libm::atan2(sx - fx, -(sz - fz));
        let mut n = 0.0;
        for (q, o) in self.slots.iter().enumerate() {
            if q == s || !o.up || o.team != self.slots[s].team {
                continue;
            }
            let Some(j) = o.at(t) else { continue };
            if t - o.rt[j] > 2.0 {
                continue;
            }
            let (dx, dz) = (o.xz(j).0 - fx, o.xz(j).1 - fz);
            if js::hypot(&[dx, dz]) > CROSS_RANGE * upm {
                continue;
            }
            let still = o.speed(t, SPEED_WINDOW) / upm <= STILL;
            if still && wrap(libm::atan2(dx, -dz) - b0) >= (CROSS_ANGLE * PI) / 180.0 {
                n += 1.0;
            }
        }
        n
    }

    /// Whether a side's flash or smoke went off near either duellist; `by` gathers who threw it.
    #[allow(clippy::too_many_arguments)]
    fn support(&self, team: i32, t: f64, a: Option<(f64, f64)>, b: Option<(f64, f64)>, kind: i8, secs: f64, range: f64, mut by: Option<&mut Vec<i32>>) -> bool {
        let mut hit = false;
        for u in &self.util {
            if u.kind != kind || u.team != team || u.t > t || t - u.t > secs {
                continue;
            }
            let near = |p: Option<(f64, f64)>| p.is_some_and(|p| dist(p, (u.x, u.z)) <= range);
            if near(a) || near(b) {
                hit = true;
                if let Some(by) = by.as_deref_mut() {
                    if !by.contains(&u.thrower) {
                        by.push(u.thrower);
                    }
                }
            }
        }
        hit
    }

    fn stacks(&self, upm: f64) -> [i8; MAX_TEAMS] {
        let mut out = [0i8; MAX_TEAMS];
        fn find(c: &mut [usize], mut i: usize) -> usize {
            while c[i] != i {
                c[i] = c[c[i]];
                i = c[i];
            }
            i
        }
        for (team, o) in out.iter_mut().enumerate() {
            let at: Vec<(f64, f64)> = self.slots.iter().filter(|s| s.up && s.team == team as i32 && s.cnt > 0).map(|s| (s.lx, s.lz)).collect();
            let mut comp: Vec<usize> = (0..at.len()).collect();
            for i in 0..at.len() {
                for j in i + 1..at.len() {
                    if dist(at[i], at[j]) <= STACK * upm {
                        let (a, b) = (find(&mut comp, i), find(&mut comp, j));
                        comp[a] = b;
                    }
                }
            }
            let mut size = vec![0u32; at.len()];
            for i in 0..at.len() {
                size[find(&mut comp, i)] += 1;
            }
            *o = size.into_iter().max().unwrap_or(0) as i8;
        }
        out
    }
}

/// A duel's numbers, in the order the page puts them back (`core/states.ts`).
const DUEL: usize = 36;

struct Rotation {
    round: i32,
    team: i32,
    person: i32,
    kind: u8,
    t0: f64,
    ax: f64,
    az: f64,
    took: f64,
}

struct DuelKey {
    t: f64,
    killer: i32,
    v_team: i32,
    teamkill: bool,
    traded: bool,
}

/// What the page's plan says of the columns (`CqbMeta`), beyond what the block holds resolved.
pub struct Cqb {
    upm: f64,
    has_session: bool,
    rounds: Map<i32, u32>,
    order: Vec<Round>,
    keys: Vec<DuelKey>,
    duels: Vec<[f64; DUEL]>,
    flash_by: Vec<u32>,
    seen: u64,
    plants: Vec<[f64; 5]>,
    rotations: Vec<Rotation>,
    util_count: [f64; 4 * MAX_TEAMS],
    flashes: Vec<([i32; 3], Vec<u32>)>,
    snap_round: Vec<i32>,
    snap_t: Vec<f32>,
    snap_alive: Vec<u8>,
    snap_plant: Vec<i8>,
    snap_tsp: Vec<f32>,
    ent_place: Vec<i32>,
    ent_team: Vec<i16>,
    ent_died: Vec<u8>,
    ent_killed: Vec<u8>,
    lurk: [f64; MAX_TEAMS],
    pack: [f64; MAX_TEAMS],
    multi_death: u64,
}

impl Cqb {
    pub fn new(upm: f64, has_session: bool) -> Self {
        Cqb {
            upm: if upm > 0.0 { upm } else { 1.0 },
            has_session,
            rounds: Map::default(),
            order: Vec::new(),
            keys: Vec::new(),
            duels: Vec::new(),
            flash_by: Vec::new(),
            seen: 0,
            plants: Vec::new(),
            rotations: Vec::new(),
            util_count: [0.0; 4 * MAX_TEAMS],
            flashes: Vec::new(),
            snap_round: Vec::new(),
            snap_t: Vec::new(),
            snap_alive: Vec::new(),
            snap_plant: Vec::new(),
            snap_tsp: Vec::new(),
            ent_place: Vec::new(),
            ent_team: Vec::new(),
            ent_died: Vec::new(),
            ent_killed: Vec::new(),
            lurk: [0.0; MAX_TEAMS],
            pack: [0.0; MAX_TEAMS],
            multi_death: 0,
        }
    }

    fn round(&mut self, s: i32, t: f64) -> usize {
        let next = self.order.len() as u32;
        let i = *self.rounds.entry(s).or_insert(next);
        if i == next {
            self.order.push(Round {
                id: s,
                start: t,
                last_t: t,
                slots: Vec::new(),
                standing: [0; MAX_TEAMS],
                newest: [NONE; MAX_TEAMS],
                unsorted: [false; MAX_TEAMS],
                by: Map::default(),
                plant_t: f64::NAN,
                plant_team: -1,
                plant_x: 0.0,
                plant_z: 0.0,
                plant_alive: None,
                defused: false,
                util: VecDeque::new(),
                won_sum: [0.0; MAX_TEAMS],
                won_n: [0.0; MAX_TEAMS],
                next_clock: CLOCK,
                duels: Vec::new(),
                fought: false,
                snapped: false,
                pending: VecDeque::new(),
                stack: None,
                clutch: Vec::new(),
                util_n: [0.0; MAX_TEAMS],
                flashes: Vec::new(),
                place_at: Map::default(),
                place_t: Vec::new(),
                place_e: Vec::new(),
                early: Set::default(),
            });
        }
        i as usize
    }

    fn snapshot(&mut self, r: usize, t: f64) -> u32 {
        let r = &mut self.order[r];
        let i = self.snap_round.len() as u32;
        self.snap_round.push(r.id);
        self.snap_t.push((t - r.start) as f32);
        self.snap_alive.extend(r.standing.map(|v| v as u8));
        let planted = r.plant_t.is_finite();
        self.snap_plant.push(if planted { r.plant_team as i8 } else { -1 });
        self.snap_tsp.push(if planted { (t - r.plant_t) as f32 } else { 0.0 });
        r.snapped = true;
        i
    }

    fn watch(&mut self, r: usize, kind: u8, team: i32, t: f64, ax: f64, az: f64) {
        let r = &mut self.order[r];
        for s in &mut r.slots {
            if !s.up || (team >= 0 && s.team != team) || s.team < 0 {
                continue;
            }
            let Some(i) = s.latest() else { continue };
            if dist(s.xz(i), (ax, az)) <= AWAY * self.upm {
                continue;
            }
            let k = self.rotations.len() as i64;
            self.rotations.push(Rotation { round: r.id, team: s.team, person: s.person, kind, t0: t, ax, az, took: f64::NAN });
            if kind == 0 {
                s.watch_open = k;
            } else {
                s.watch_plant = k;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn death(&mut self, ri: usize, victim: usize, killer: Option<usize>, t: f64, b: &Block, j: usize, from_kill: bool) {
        {
            let v = &mut self.order[ri].slots[victim];
            if t - v.last_death < 0.5 || (!v.up && v.seen && v.deaths > 0) {
                return;
            }
            v.last_death = t;
            v.deaths += 1;
        }
        let pre = self.snapshot(ri, t);
        self.order[ri].alive(victim, false);
        if self.order[ri].slots[victim].deaths == 2 {
            self.multi_death += 1;
        }
        let post = self.snapshot(ri, t);
        let upm = self.upm;
        let entered = |s: &Slot, e: &[i32]| s.entry >= 0 && t - s.entry_t <= FUNNEL_SECS && e[s.entry as usize] == s.place;
        {
            let v = &self.order[ri].slots[victim];
            if entered(v, &self.ent_place) {
                self.ent_died[v.entry as usize] = 1;
            }
            if let Some(k) = killer {
                let k = &self.order[ri].slots[k];
                if entered(k, &self.ent_place) {
                    self.ent_killed[k.entry as usize] = 1;
                }
            }
        }
        let Some(killer) = killer.filter(|&k| k != victim) else { return };
        self.seen += 1;
        if self.duels.len() >= MAX_DUELS {
            return;
        }
        let k = self.duels.len() as u32;
        let r = &self.order[ri];
        let (ks, vs) = (&r.slots[killer], &r.slots[victim]);
        let (ki, vi) = (ks.at(t), vs.at(t));
        let (kp, vp) = (ks.at(t - PRE_AIM), vs.at(t - PRE_AIM));
        let teamkill = ks.team == vs.team;
        let row = (b.px[j] as f64, b.py[j] as f64, b.pz[j] as f64);
        let at = |s: &Slot, i: Option<usize>| i.map_or(row, |i| (s.rx[i] as f64, s.ry[i] as f64, s.rz[i] as f64));
        let (kx, ky, kz) = at(ks, ki);
        let (vx, vy, vz) = at(vs, vi);
        let opening = !teamkill && !r.fought;
        let place = match &b.place {
            Some(p) if !from_kill => p[j],
            _ => vs.place,
        };
        let (kat, vat) = (ki.map(|i| ks.xz(i)), vi.map(|i| vs.xz(i)));
        let mut by = Vec::new();
        let range = UTIL_RANGE * upm;
        let flash_k = r.support(ks.team, t, kat, vat, K_FLASH, FLASH_SECS, range, Some(&mut by));
        let flash_v = r.support(vs.team, t, kat, vat, K_FLASH, FLASH_SECS, range, None);
        let smoke_k = r.support(ks.team, t, kat, vat, K_SMOKE, SMOKE_SECS, range, None);
        let smoke_v = r.support(vs.team, t, kat, vat, K_SMOKE, SMOKE_SECS, range, None);
        let bit = |v: bool| v as u8 as f64;
        let mut d = [
            r.id as f64,
            t,
            t - r.start,
            ks.person as f64,
            vs.person as f64,
            ks.team as f64,
            vs.team as f64,
            (kx + vx) / 2.0,
            (kz + vz) / 2.0,
            js::hypot(&[kx - vx, ky - vy, kz - vz]),
            ks.speed(t, SPEED_WINDOW),
            vs.speed(t, SPEED_WINDOW),
            offset(ks, ki, vs, vi),
            offset(vs, vi, ks, ki),
            offset(ks, kp, vs, vp),
            offset(vs, vp, ks, kp),
            pre as f64,
            post as f64,
            place as f64,
            ks.place as f64,
            b.weapon.as_ref().map_or(-1.0, |w| w[j] as f64),
            bit(!from_kill && b.flashed.as_ref().is_some_and(|f| f[j] > 0.0)),
            bit(flash_k),
            bit(flash_v),
            bit(smoke_k),
            bit(smoke_v),
            r.nearest_mate(killer, t, upm),
            f64::NAN,
            r.crossers(killer, victim, t, upm),
            r.crossers(victim, killer, t, upm),
            bit(teamkill),
            bit(opening),
            bit(r.plant_t.is_finite() && r.plant_t <= t),
            -1.0,
            f64::NAN,
            0.0,
        ];
        let key = DuelKey { t, killer: ks.person, v_team: vs.team, teamkill, traded: false };
        let (dx, dz, k_team, v_person) = (d[7], d[8], ks.team, vs.person);
        let r = &mut self.order[ri];
        r.alive(victim, true);
        d[27] = r.nearest_mate(victim, t, upm);
        r.alive(victim, false);
        self.duels.push(d);
        self.keys.push(key);
        for &p in &by {
            self.flash_by.extend([k, p as u32]);
        }
        if !teamkill {
            for &q in r.duels.iter().rev() {
                let e = &mut self.keys[q as usize];
                if t - e.t > TRADE_SECS {
                    break;
                }
                if !e.teamkill && e.killer == v_person && e.v_team == k_team && !e.traded {
                    e.traded = true;
                    self.duels[q as usize][33] = k as f64;
                    self.duels[q as usize][34] = t - e.t;
                    break;
                }
            }
            for p in by {
                if let Some(&f) = r.flashes.iter().find(|&&f| self.flashes[f as usize].0[2] == p && self.flashes[f as usize].1.len() < 16) {
                    self.flashes[f as usize].1.push(k);
                }
            }
            r.fought = true;
        }
        r.duels.push(k);
        if opening {
            r.alive(victim, true);
            r.stack = Some(r.stacks(upm));
            r.alive(victim, false);
            self.watch(ri, 0, -1, t, dx, dz);
        }
        let r = &mut self.order[ri];
        let all: i32 = r.standing.iter().sum();
        for team in 0..MAX_TEAMS {
            if r.standing[team] != 1 || all - 1 < 1 || r.clutch.iter().any(|c| c.0 == team as i32) {
                continue;
            }
            if let Some(s) = r.slots.iter().find(|s| s.up && s.team == team as i32) {
                r.clutch.push((team as i32, s.person, post));
            }
        }
    }

    fn enter(&mut self, ri: usize, s: usize, place: i32, t: f64) {
        let s = &mut self.order[ri].slots[s];
        (s.entry, s.entry_t) = (self.ent_place.len() as i64, t);
        self.ent_place.push(place);
        self.ent_team.push(s.team as i16);
        self.ent_died.push(0);
        self.ent_killed.push(0);
    }

    fn place(&mut self, ri: usize, s: usize, b: &Block, j: usize, t: f64) {
        let upm = self.upm;
        let (x, y, z) = (b.px[j], b.py[j], b.pz[j]);
        let r = &mut self.order[ri];
        if !r.slots[s].seen {
            r.slots[s].seen = true;
            r.alive(s, true);
        }
        if !r.slots[s].up {
            return;
        }
        let last = r.slots[s].last_t;
        let dt = if last.is_finite() { (t - last).min(1.0) } else { 0.0 };
        r.slots[s].last_t = t;
        let team = r.slots[s].team;
        let side = team >= 0 && (team as usize) < MAX_TEAMS;
        if side {
            r.seen(s, t);
        }
        r.slots[s].push(t, x, y, z, b.yaw.as_ref().map_or(f32::NAN, |v| v[j]));
        let pl = match &b.place {
            Some(p) => p[j],
            None => {
                let cell = 8.0 * upm;
                let at = |v: f32| js::to_int32((v as f64 / cell).floor()) & 0xffff;
                (at(x) << 16) | at(z)
            }
        };
        if pl >= 0 && pl != r.slots[s].place {
            if r.slots[s].place != -1 {
                self.enter(ri, s, pl, t);
            }
            self.order[ri].slots[s].place = pl;
        }
        let r = &mut self.order[ri];
        if side && b.place.is_some() && pl >= 0 {
            let key = pl as i64 * MAX_TEAMS as i64 + team as i64;
            if dt > 0.0 {
                let v = &mut r.place_t;
                let i = *r.place_at.entry(key).or_insert_with(|| {
                    v.push((key, 0.0));
                    v.len() as u32 - 1
                });
                r.place_t[i as usize].1 += dt;
            }
            if t - r.start <= EARLY_SECS && r.early.insert(key) {
                r.place_e.push(key);
            }
        }
        if side && dt > 0.0 {
            match r.far(s, t, LURK * upm) {
                Some(true) => self.lurk[team as usize] += dt,
                Some(false) => self.pack[team as usize] += dt,
                None => {}
            }
        }
        let sl = &mut r.slots[s];
        for k in [sl.watch_open, sl.watch_plant] {
            if k < 0 {
                continue;
            }
            let ro = &mut self.rotations[k as usize];
            if ro.took.is_nan() && dist((x as f64, z as f64), (ro.ax, ro.az)) <= NEAR * upm {
                ro.took = t - ro.t0;
                if k == sl.watch_open {
                    sl.watch_open = -1;
                } else {
                    sl.watch_plant = -1;
                }
            }
        }
    }
}

impl Fold for Cqb {
    fn step(&mut self, b: &Block) {
        for j in 0..b.n {
            let kind = b.cqb[j];
            let t = b.time[j] as f64;
            if !b.shown[j] || kind == K_SKIP || !t.is_finite() {
                continue;
            }
            let ri = self.round(if self.has_session { b.session[j] } else { 0 }, t);
            let (person, team) = (b.person[j], b.team[j]);
            let r = &mut self.order[ri];
            if t > r.last_t {
                r.last_t = t;
            }
            if let (Some(won), true) = (&b.won, team >= 0 && (team as usize) < MAX_TEAMS) {
                let v = won[j] as f64;
                if v == 0.0 || v == 1.0 {
                    r.won_sum[team as usize] += v;
                    r.won_n[team as usize] += 1.0;
                }
            }
            if t - r.start >= r.next_clock {
                r.next_clock = ((t - r.start) / CLOCK).floor() * CLOCK + CLOCK;
                if r.slots.iter().any(|s| s.up) {
                    self.snapshot(ri, t);
                }
            }
            if person < 0 {
                continue;
            }
            let r = &mut self.order[ri];
            let s = r.slot(person, team);
            if let Some(buy) = &b.buy {
                if !r.slots[s].buy.is_finite() && buy[j].is_finite() {
                    r.slots[s].buy = buy[j] as f64;
                }
            }
            let other = b.other.as_ref().map_or(-1, |o| o[j]);
            match kind {
                K_POS => self.place(ri, s, b, j, t),
                K_SPAWN => {
                    r.alive(s, true);
                    let s = &mut r.slots[s];
                    (s.seen, s.cnt, s.place) = (true, 0, -1);
                }
                K_DEATH => {
                    if !r.snapped {
                        self.snapshot(ri, t);
                    }
                    let r = &mut self.order[ri];
                    let killer = if other >= 0 {
                        r.by.get(&other).copied()
                    } else {
                        let team = r.slots[s].team;
                        let at = r.pending.iter().position(|p| (p.1 - t).abs() <= 0.5 && r.by.get(&p.0).is_none_or(|&k| r.slots[k as usize].team != team));
                        at.and_then(|i| r.pending.remove(i)).and_then(|p| r.by.get(&p.0).copied())
                    };
                    if !r.slots[s].seen {
                        r.slots[s].seen = true;
                        r.alive(s, true);
                    }
                    self.death(ri, s, killer.map(|k| k as usize), t, b, j, false);
                    let s = &mut self.order[ri].slots[s];
                    (s.watch_open, s.watch_plant) = (-1, -1);
                }
                K_KILL => {
                    let victim = if other >= 0 { r.by.get(&other).map(|&v| v as usize) } else { None };
                    if let Some(v) = victim {
                        if t - r.slots[v].last_death < 0.5 {
                            continue;
                        }
                        if !r.snapped {
                            self.snapshot(ri, t);
                        }
                        let r = &mut self.order[ri];
                        if !r.slots[v].seen {
                            r.slots[v].seen = true;
                            r.alive(v, true);
                        }
                        self.death(ri, v, Some(s), t, b, j, true);
                        let v = &mut self.order[ri].slots[v];
                        (v.watch_open, v.watch_plant) = (-1, -1);
                    } else if other < 0 {
                        let last = r.duels.last().map(|&d| &self.keys[d as usize]);
                        if !last.is_some_and(|l| (l.t - t).abs() <= 0.5 && l.killer == person) {
                            r.pending.push_back((person, t));
                        }
                        if r.pending.len() > 32 {
                            r.pending.pop_front();
                        }
                    }
                }
                K_FLASH..=K_FIRE => {
                    let team = r.slots[s].team;
                    r.util.push_back(Util { t, x: b.px[j] as f64, z: b.pz[j] as f64, team, kind, thrower: person });
                    if r.util.len() > 64 {
                        r.util.pop_front();
                    }
                    if team >= 0 && (team as usize) < MAX_TEAMS {
                        self.util_count[(kind - K_FLASH) as usize * MAX_TEAMS + team as usize] += 1.0;
                        r.util_n[team as usize] += 1.0;
                    }
                    if kind == K_FLASH {
                        r.flashes.push(self.flashes.len() as u32);
                        self.flashes.push(([r.id, team, person], Vec::new()));
                    }
                }
                K_PLANT => {
                    if r.plant_t.is_finite() {
                        continue;
                    }
                    let team = r.slots[s].team;
                    if !r.snapped {
                        self.snapshot(ri, t);
                    }
                    let pre = self.snapshot(ri, t);
                    let r = &mut self.order[ri];
                    (r.plant_t, r.plant_team, r.plant_x, r.plant_z) = (t, team, b.px[j] as f64, b.pz[j] as f64);
                    r.plant_alive = Some(r.standing);
                    let (id, x, z) = (r.id, r.plant_x, r.plant_z);
                    let post = self.snapshot(ri, t);
                    self.plants.push([id as f64, person as f64, team as f64, pre as f64, post as f64]);
                    for q in 0..MAX_TEAMS as i32 {
                        if q != team {
                            self.watch(ri, 1, q, t, x, z);
                        }
                    }
                }
                K_DEFUSE => r.defused = true,
                _ => {}
            }
        }
    }

    fn done(self: Box<Self>, o: &mut Bag) {
        let bit = |v: bool| v as u8 as f64;
        let (mut rounds, mut slots, mut clutch, mut place_t, mut place_e) = (vec![], vec![], vec![], vec![], vec![]);
        for (i, r) in self.order.iter().enumerate() {
            let i = i as f64;
            rounds.extend([r.id as f64, r.start, r.last_t, r.plant_t, r.plant_team as f64, r.plant_x, r.plant_z, bit(r.defused), r.next_clock, bit(r.plant_alive.is_some()), bit(r.stack.is_some())]);
            rounds.extend(r.plant_alive.unwrap_or_default().map(f64::from));
            rounds.extend(r.stack.unwrap_or_default().map(f64::from));
            rounds.extend(r.won_sum);
            rounds.extend(r.won_n);
            rounds.extend(r.util_n);
            for s in &r.slots {
                slots.extend([i, s.person as f64, s.team as f64, bit(s.up), bit(s.seen), s.buy]);
            }
            clutch.extend(r.clutch.iter().flat_map(|c| [i, c.0 as f64, c.1 as f64, c.2 as f64]));
            place_t.extend(r.place_t.iter().flat_map(|p| [i, p.0 as f64, p.1]));
            place_e.extend(r.place_e.iter().flat_map(|p| [i, *p as f64]));
        }
        o.f64s("cqb.rounds", &rounds);
        o.f64s("cqb.slots", &slots);
        o.f64s("cqb.clutch", &clutch);
        o.f64s("cqb.placeT", &place_t);
        o.f64s("cqb.placeE", &place_e);
        o.f64s("cqb.duels", self.duels.as_flattened());
        o.u32s("cqb.flashBy", &self.flash_by);
        o.num("cqb.duelsSeen", self.seen as f64);
        o.f64s("cqb.plants", self.plants.as_flattened());
        let rot: Vec<f64> = self.rotations.iter().flat_map(|r| [r.round as f64, r.team as f64, r.person as f64, r.kind as f64, r.t0, r.ax, r.az, r.took]).collect();
        o.f64s("cqb.rotations", &rot);
        o.f64s("cqb.utilCount", &self.util_count);
        o.i32s("cqb.flashes", &self.flashes.iter().flat_map(|f| f.0).collect::<Vec<_>>());
        let of: Vec<u32> = self.flashes.iter().enumerate().flat_map(|(i, f)| f.1.iter().flat_map(move |&d| [i as u32, d])).collect();
        o.u32s("cqb.flashDuels", &of);
        o.i32s("cqb.snapRound", &self.snap_round);
        o.f32s("cqb.snapT", &self.snap_t);
        o.u8s("cqb.snapAlive", &self.snap_alive);
        o.i8s("cqb.snapPlant", &self.snap_plant);
        o.f32s("cqb.snapTsp", &self.snap_tsp);
        o.i32s("cqb.entPlace", &self.ent_place);
        o.i16s("cqb.entTeam", &self.ent_team);
        o.u8s("cqb.entDied", &self.ent_died);
        o.u8s("cqb.entKilled", &self.ent_killed);
        o.f64s("cqb.lurkT", &self.lurk);
        o.f64s("cqb.packT", &self.pack);
        o.num("cqb.multiDeath", self.multi_death as f64);
    }
}
