//! The behaviour analysis' walk (`src/insights/behaviour/feed.ts` and `acc.ts`), line by line: each unit's track, a
//! point every two seconds, and what happened to it.

use crate::js;
use crate::out::Bag;
use crate::pass::Meta;
use crate::rows::{Block, Fold, Map, Set};

const BIN: f64 = 2.0;
const NO: i32 = -1;
const MAX_SAMPLES: f64 = 3_000_000.0;
const KILL: u8 = 0;
const DEATH: u8 = 1;
const FIRE: u8 = 2;
const HURT: u8 = 3;
const SPAWN: u8 = 4;

struct Unit {
    m: i32,
    team: i32,
    cb: i32,
    pb: i32,
    lx: f32,
    lz: f32,
    px: f32,
    pz: f32,
    dead: f64,
    dx: f32,
    dz: f32,
    round: i32,
}

struct Round {
    k: u32,
    round: f64,
    equip: f64,
    live: bool,
    t0: f64,
    t1: f64,
}

pub struct Behaviour {
    meta: Meta,
    launch: i32,
    fire: i32,
    damage: i32,
    has_shooter: bool,
    on: bool,
    upm: f64,
    units: Vec<Unit>,
    keys: Map<(i32, i32), u32>,
    e_k: Vec<i32>,
    e_b: Vec<i32>,
    e: [Vec<f32>; 4],
    v_kind: Vec<u8>,
    v_k: Vec<i32>,
    v_t: Vec<f64>,
    round_at: Map<(u32, u32), u32>,
    rounds: Vec<Round>,
    admitted: Set<i32>,
    sampled: bool,
}

impl Behaviour {
    /// `on`: the data has time and people. `shots`: the taxonomy's launch and fire, where the page follows shots.
    pub fn new(meta: &Meta, upm: f64, shots: Option<(i32, i32)>, has_shooter: bool, on: bool) -> Self {
        let (launch, fire) = shots.unwrap_or((-9, -9));
        Behaviour {
            launch,
            fire,
            damage: meta.contact.get(3).copied().unwrap_or(-1),
            has_shooter,
            on,
            upm: if upm > 0.0 { upm } else { 1.0 },
            units: Vec::new(),
            keys: Map::default(),
            e_k: Vec::new(),
            e_b: Vec::new(),
            e: Default::default(),
            v_kind: Vec::new(),
            v_k: Vec::new(),
            v_t: Vec::new(),
            round_at: Map::default(),
            rounds: Vec::new(),
            admitted: Set::default(),
            sampled: false,
            meta: meta.clone(),
        }
    }

    fn unit(&mut self, person: i32, session: i32, team: i32) -> usize {
        let next = self.units.len() as u32;
        let k = *self.keys.entry((person, session)).or_insert(next);
        if k == next {
            let n = f32::NAN;
            self.units.push(Unit { m: session, team, cb: NO, pb: NO, lx: n, lz: n, px: n, pz: n, dead: f64::NAN, dx: n, dz: n, round: -1 });
        }
        k as usize
    }

    fn open(&mut self, k: usize) -> bool {
        let m = self.units[k].m;
        let n = self.e_k.len() as f64;
        if self.admitted.contains(&m) {
            return n < MAX_SAMPLES * 1.5;
        }
        if n >= MAX_SAMPLES {
            self.sampled = true;
            return false;
        }
        self.admitted.insert(m);
        true
    }

    fn emit(&mut self, k: usize) {
        let u = &mut self.units[k];
        let prev = u.pb == u.cb.wrapping_sub(1);
        self.e_k.push(k as i32);
        self.e_b.push(u.cb);
        let v = |a: f32, b: f32| if prev { ((a as f64 - b as f64) / BIN) as f32 } else { f32::NAN };
        for (e, x) in self.e.iter_mut().zip([u.lx, u.lz, v(u.lx, u.px), v(u.lz, u.pz)]) {
            e.push(x);
        }
        (u.pb, u.px, u.pz) = (u.cb, u.lx, u.lz);
    }

    fn pos(&mut self, k: usize, t: f64, x: f32, z: f32) {
        if !self.open(k) {
            return;
        }
        let u = &mut self.units[k];
        if !u.dead.is_nan() {
            if t >= u.dead && (u.round >= 0 || js::hypot(&[x as f64 - u.dx as f64, z as f64 - u.dz as f64]) < 2.0 * self.upm) {
                return;
            }
            u.dead = f64::NAN;
        }
        let b = js::to_int32((t / BIN).floor());
        if u.cb == NO {
            u.cb = b;
        } else if b > u.cb {
            self.emit(k);
            self.units[k].cb = b;
        } else if b < u.cb {
            return;
        }
        (self.units[k].lx, self.units[k].lz) = (x, z);
    }

    fn event(&mut self, kind: u8, k: usize, t: f64) {
        let u = &mut self.units[k];
        if !self.admitted.contains(&u.m) {
            return;
        }
        if kind == DEATH {
            (u.dead, u.dx, u.dz) = (t, u.lx, u.lz);
        } else if kind == SPAWN {
            u.dead = f64::NAN;
        }
        self.v_kind.push(kind);
        self.v_k.push(k as i32);
        self.v_t.push(t);
    }

    fn loadout(&mut self, k: usize, round: f64, t: f64, equip: f64, live: bool) {
        let u = &mut self.units[k];
        if u.round as f64 != round {
            u.round = js::to_int32(round);
            u.dead = f64::NAN;
        }
        let next = self.rounds.len() as u32;
        let i = *self.round_at.entry((k as u32, (js::to_int32(round) & 4095) as u32)).or_insert(next);
        if i == next {
            self.rounds.push(Round { k: k as u32, round, equip, live: live && !equip.is_nan(), t0: t, t1: t });
            return;
        }
        let r = &mut self.rounds[i as usize];
        r.t0 = if t < r.t0 { t } else { r.t0 };
        r.t1 = if t > r.t1 { t } else { r.t1 };
        #[allow(clippy::neg_cmp_op_on_partial_ord)] // A NaN is less than anything here, as on the page.
        if !equip.is_nan() && !r.live && (live || !(r.equip >= equip)) {
            (r.equip, r.live) = (equip, live);
        }
    }
}

impl Fold for Behaviour {
    fn step(&mut self, b: &Block) {
        if !self.on {
            return;
        }
        let (kill, death, spawn, pos) = (self.meta.kill, self.meta.death, self.meta.spawn, self.meta.position);
        for j in 0..b.n {
            let (x, z, t) = (b.px[j], b.pz[j], b.time[j] as f64);
            if b.ghost[j] || x.is_nan() || z.is_nan() || t.is_nan() || !b.shown[j] {
                continue;
            }
            let s = b.session[j];
            let kind = b.event[j] as i32;
            if matches!(b.class[j], 13..=15) {
                if self.has_shooter && (kind == self.launch || kind == self.fire) && b.shooter[j] >= 0 {
                    let k = self.unit(b.shooter[j], s, -1);
                    self.event(FIRE, k, t);
                }
                continue;
            }
            let p = b.person[j];
            if p < 0 || self.meta.person_shared.as_ref().is_some_and(|v| v[p as usize] == 1) {
                continue;
            }
            let k = self.unit(p, s, b.team[j]);
            if pos < 0 || kind == pos {
                if let Some(r) = &b.round {
                    let rd = r[j] as f64;
                    if !rd.is_nan() {
                        let equip = b.equip.as_ref().map_or(f64::NAN, |v| v[j] as f64);
                        self.loadout(k, rd, t, equip, b.clock.as_ref().is_none_or(|v| v[j] >= 0.0));
                    }
                }
                self.pos(k, t, x, z);
                continue;
            }
            if kind == kill {
                self.event(KILL, k, t);
            } else if kind == death {
                self.event(DEATH, k, t);
            } else if kind == self.fire || kind == self.launch {
                self.event(FIRE, k, t);
            } else if kind == self.damage {
                self.event(HURT, k, t);
            } else if kind == spawn {
                self.event(SPAWN, k, t);
            }
        }
    }

    fn done(self: Box<Self>, o: &mut Bag) {
        o.i32s("beh.tM", &self.units.iter().map(|u| u.m).collect::<Vec<_>>());
        o.i32s("beh.tTeam", &self.units.iter().map(|u| u.team).collect::<Vec<_>>());
        o.i32s("beh.cb", &self.units.iter().map(|u| u.cb).collect::<Vec<_>>());
        o.i32s("beh.pb", &self.units.iter().map(|u| u.pb).collect::<Vec<_>>());
        for (name, f) in [("lx", (|u| u.lx) as fn(&Unit) -> f32), ("lz", |u| u.lz), ("px", |u| u.px), ("pz", |u| u.pz)] {
            o.f32s(&format!("beh.{name}"), &self.units.iter().map(f).collect::<Vec<_>>());
        }
        o.i32s("beh.eK", &self.e_k);
        o.i32s("beh.eB", &self.e_b);
        for (name, v) in ["eX", "eZ", "eVX", "eVZ"].iter().zip(&self.e) {
            o.f32s(&format!("beh.{name}"), v);
        }
        o.u8s("beh.vKind", &self.v_kind);
        o.i32s("beh.vK", &self.v_k);
        o.f64s("beh.vT", &self.v_t);
        let mut r = Vec::with_capacity(self.rounds.len() * 6);
        for x in &self.rounds {
            r.extend([x.k as f64, x.round, x.equip, x.live as u8 as f64, x.t0, x.t1]);
        }
        o.f64s("beh.rounds", &r);
        let mut m: Vec<i32> = self.admitted.into_iter().collect();
        m.sort_unstable();
        o.i32s("beh.admitted", &m);
        o.num("beh.sampled", self.sampled as u8 as f64);
    }
}
