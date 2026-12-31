//! The lens metrics' walk (`src/insights/lensMetrics.ts` `stepLens`), line by line: who was near a kill, at what range,
//! how strong each side was, how long a launch took to kill.

use crate::js;
use crate::out::Bag;
use crate::pass::Meta;
use crate::rows::{Block, Fold, Map};

const STALE: f64 = 10.0;
const RADII: usize = 9;
const MAX_KILLS: usize = 400_000;
const MAX_SAMPLES: usize = 400_000;
const AIR_MAX: i32 = 4;
const INFANTRY: i32 = 12;
const WEAPON: i32 = 13;
const DECOY: i32 = 14;
const STRUCTURE: i32 = 15;
const LANCHESTER_BIN: f64 = 20.0;
const TRADE_SECS: f64 = 5.0;
const FIRE_SAMPLE: f64 = 5.0;
const CHAIN_SECS: f64 = 120.0;
const GROUPS: usize = 5;
const FIELDS: usize = 6;
const SORTIE_FIELDS: usize = 5;

/// The taxonomy's places of the shot and flight events; -1 none.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Events {
    pub launch: i32,
    pub fire: i32,
    pub takeoff: i32,
    pub landing: i32,
}

fn group_of(k: i32) -> usize {
    match k {
        i32::MIN..=-1 => 4,
        0..=AIR_MAX => 0,
        INFANTRY => 3,
        10 | 11 => 2,
        5..=9 => 1,
        _ => 4,
    }
}

type ByGroup = [Vec<f64>; GROUPS];

fn push(g: &mut ByGroup, group: usize, v: f64) {
    if v.is_finite() {
        g[group].push(v);
    }
}

struct Track {
    x: f64,
    y: f64,
    z: f64,
    t: f64,
    team: i32,
    alive: bool,
    bin: i64,
    energy: f64,
    group: usize,
    launch: f64,
    first: f64,
    engaged: bool,
    sample: f64,
    sess: i32,
}

struct Death {
    sess: i32,
    t: f64,
    x: f64,
    y: f64,
    z: f64,
    team: i32,
    trade: f64,
}

struct Kill {
    near: f64,
    team: i32,
    sess: i32,
    t: f64,
    x: f64,
    z: f64,
}

pub struct Lens {
    meta: Meta,
    ev: Option<Events>,
    has_shooter: bool,
    teams: usize,
    radii: [f64; RADII],
    g2: f64,
    index: Map<(i32, i32), u32>,
    tracks: Vec<Track>,
    by_session: Map<i32, Vec<u32>>,
    rows: [u64; 5],
    /// Per (session, bin): its place in `bins`, `teams * FIELDS` numbers each.
    bin_at: [Map<(i32, u32), u32>; 2],
    bin_key: [Vec<(i32, u32)>; 2],
    bins: [Vec<f64>; 2],
    kills: Vec<Kill>,
    counts: Vec<u16>,
    r_kill: ByGroup,
    r_launch: ByGroup,
    r_first: ByGroup,
    c_launch: ByGroup,
    c_first: ByGroup,
    sorties: Vec<f64>,
    e_kill: Vec<f64>,
    e_death: Vec<f64>,
    kt_at: Map<(i32, u32), u32>,
    kt: Vec<(i32, u32, u32)>,
    deaths: Vec<Death>,
    recent: Map<i32, Vec<u32>>,
}

impl Lens {
    pub fn new(meta: &Meta, ev: Option<Events>, upm: f64, has_shooter: bool) -> Self {
        let teams = meta.teams.clamp(1, 32);
        let mut radii = [0.0; RADII];
        for (k, r) in radii.iter_mut().enumerate() {
            *r = 2.0 * meta.grid.f * f64::from(1u32 << k);
        }
        Lens {
            ev,
            has_shooter,
            teams,
            radii,
            g2: 2.0 * 9.81 * if upm > 0.0 { upm } else { 1.0 },
            index: Map::default(),
            tracks: Vec::new(),
            by_session: Map::default(),
            rows: [0; 5],
            bin_at: Default::default(),
            bin_key: Default::default(),
            bins: Default::default(),
            kills: Vec::new(),
            counts: Vec::new(),
            r_kill: Default::default(),
            r_launch: Default::default(),
            r_first: Default::default(),
            c_launch: Default::default(),
            c_first: Default::default(),
            sorties: vec![0.0; teams * SORTIE_FIELDS],
            e_kill: Vec::new(),
            e_death: Vec::new(),
            kt_at: Map::default(),
            kt: Vec::new(),
            deaths: Vec::new(),
            recent: Map::default(),
            meta: meta.clone(),
        }
    }

    fn track(&mut self, person: i32, session: i32) -> usize {
        let next = self.tracks.len() as u32;
        let a = *self.index.entry((person, session)).or_insert(next);
        if a == next {
            self.tracks.push(Track { x: f64::NAN, y: f64::NAN, z: f64::NAN, t: f64::NAN, team: -1, alive: true, bin: -1, energy: f64::NAN, group: 4, launch: f64::NAN, first: f64::NAN, engaged: false, sample: f64::NEG_INFINITY, sess: session });
            self.by_session.entry(session).or_default().push(a);
        }
        a as usize
    }

    /// The numbers of a match's bin; `sea` those of its ships alone.
    fn bin(&mut self, sea: usize, s: i32, bin: i64) -> &mut [f64] {
        let w = self.teams * FIELDS;
        let key = (s, bin.min(65535) as u32);
        let (at, keys, v) = (&mut self.bin_at[sea], &mut self.bin_key[sea], &mut self.bins[sea]);
        let i = *at.entry(key).or_insert_with(|| {
            keys.push(key);
            v.resize(v.len() + w, 0.0);
            keys.len() as u32 - 1
        }) as usize;
        &mut v[i * w..i * w + w]
    }

    fn nearest_enemy(&self, sess: i32, team: i32, x: f64, y: f64, z: f64, t: f64) -> f64 {
        let mut near = f64::INFINITY;
        for &u in self.by_session.get(&sess).into_iter().flatten() {
            let u = &self.tracks[u as usize];
            if u.team < 0 || u.team == team || !u.alive || u.t.is_nan() || t - u.t > STALE || t - u.t < -STALE {
                continue;
            }
            let d = js::hypot(&[x - u.x, y - u.y, z - u.z]);
            if d < near {
                near = d;
            }
        }
        near
    }

    fn shot(&mut self, a: usize, launch: bool, x: f64, y: f64, z: f64, t: f64) {
        let u = &mut self.tracks[a];
        if launch {
            u.launch = t;
        }
        if u.first.is_nan() {
            u.first = t;
        }
        let (team, group, first, sess) = (u.team, u.group, !u.engaged, u.sess);
        let sample = launch || first || t - u.sample >= FIRE_SAMPLE;
        if team < 0 || !sample || self.r_launch[group].len() + self.r_first[group].len() >= MAX_SAMPLES {
            return;
        }
        u.sample = t;
        if first {
            u.engaged = true;
        }
        let near = self.nearest_enemy(sess, team, x, y, z, t);
        if launch {
            push(&mut self.r_launch, group, near);
        }
        if first {
            push(&mut self.r_first, group, near);
        }
    }

    fn kill(&mut self, a: Option<usize>, team: i32, s: i32, at: [f64; 3], t: f64, group: usize) {
        let [x, y, z] = at;
        let base = self.counts.len();
        self.counts.resize(base + RADII * 2, 0);
        let r_max = self.radii[RADII - 1];
        let mut near = f64::INFINITY;
        for &i in self.by_session.get(&s).into_iter().flatten() {
            let u = &self.tracks[i as usize];
            if !u.alive || u.t.is_nan() || t - u.t > STALE || t - u.t < -STALE || u.team < 0 {
                continue;
            }
            let d = js::hypot(&[x - u.x, y - u.y, z - u.z]);
            let friend = u.team == team || Some(i as usize) == a;
            if !friend && d < near {
                near = d;
            }
            if d > r_max {
                continue;
            }
            let r0 = self.radii.iter().take_while(|&&r| r < d).count();
            for r in r0..RADII {
                let c = &mut self.counts[base + r * 2 + !friend as usize];
                *c = c.saturating_add(1);
            }
        }
        if a.is_none_or(|a| self.tracks[a].t.is_nan() || t - self.tracks[a].t > STALE) {
            for r in 0..RADII {
                let c = &mut self.counts[base + r * 2];
                *c = c.wrapping_add(1);
            }
        }
        self.kills.push(Kill { near, team, sess: s, t, x, z });
        push(&mut self.r_kill, group, near);
    }
}

impl Fold for Lens {
    fn step(&mut self, b: &Block) {
        let (kill, death, spawn, pos) = (self.meta.kill, self.meta.death, self.meta.spawn, self.meta.position);
        let cap = self.meta.dwell_cap;
        let none = Events { launch: -9, fire: -9, takeoff: -9, landing: -9 };
        let ev = self.ev.clone().unwrap_or(none);
        let tt = self.teams;
        for j in 0..b.n {
            let (x, y, z) = (b.px[j] as f64, b.py[j] as f64, b.pz[j] as f64);
            if b.ghost[j] || x.is_nan() || y.is_nan() || z.is_nan() || !b.shown[j] {
                continue;
            }
            let k = b.class[j] as i32;
            let kind = b.event[j] as i32;
            let s = b.session[j];
            let t = b.time[j] as f64;
            if k == WEAPON || k == DECOY || k == STRUCTURE {
                if self.has_shooter && (kind == ev.launch || kind == ev.fire) {
                    let sp = b.shooter[j];
                    if sp >= 0 && !t.is_nan() {
                        let a = self.track(sp, s);
                        self.shot(a, kind == ev.launch, x, y, z, t);
                    }
                }
                continue;
            }
            let moving = pos < 0 || kind == pos;
            let grp = group_of(k);
            let air = grp == 0;
            if moving && k >= 0 {
                self.rows[4] += 1;
                if grp < 4 {
                    self.rows[grp] += 1;
                }
            }
            let tm = if b.team[j] >= 0 && (b.team[j] as usize) < tt { b.team[j] } else { -1 };
            let has_t = !t.is_nan();
            let t0 = match &self.meta.session_start {
                Some(v) if s >= 0 && (s as usize) < self.meta.sessions => v[s as usize],
                _ => self.meta.t0,
            };
            let bin = if has_t { ((t - t0) / LANCHESTER_BIN).floor().max(0.0) as i64 } else { -1 };
            let p = b.person[j];
            let shared = p >= 0 && self.meta.person_shared.as_ref().is_some_and(|v| v[p as usize] == 1);
            let a = (p >= 0 && !shared).then(|| self.track(p, s));
            if tm >= 0 && self.ev.is_some() {
                let so = tm as usize * SORTIE_FIELDS;
                if kind == ev.takeoff {
                    self.sorties[so] += 1.0;
                } else if kind == ev.landing {
                    self.sorties[so + 1] += 1.0;
                } else if kind == spawn && air {
                    self.sorties[so + 2] += 1.0;
                }
            }
            if let Some(a) = a {
                let u = &mut self.tracks[a];
                if tm >= 0 {
                    u.team = tm;
                }
                if k >= 0 {
                    u.group = grp;
                }
                if kind == spawn {
                    (u.alive, u.first, u.engaged) = (true, f64::NAN, false);
                }
                if moving {
                    if !u.alive && kind != death {
                        (u.alive, u.first, u.engaged) = (true, f64::NAN, false);
                    }
                    let lt = u.t;
                    if air && has_t && !lt.is_nan() && t > lt && t - lt <= cap {
                        let v = js::hypot(&[x - u.x, y - u.y, z - u.z]) / (t - lt);
                        u.energy = y + (v * v) / self.g2;
                    } else if !air {
                        u.energy = f64::NAN;
                    }
                    (u.x, u.y, u.z) = (x, y, z);
                    if has_t {
                        u.t = t;
                    }
                    if bin >= 0 && tm >= 0 && u.alive && u.bin != bin {
                        u.bin = bin;
                        for sea in 0..if grp == 2 { 2 } else { 1 } {
                            let v = self.bin(sea, s, bin);
                            let tm = tm as usize;
                            v[tm] += 1.0;
                            v[3 * tt + tm] += x;
                            v[4 * tt + tm] += z;
                            v[5 * tt + tm] += x * x + z * z;
                        }
                    }
                }
                if self.ev.is_some() && has_t && (kind == ev.launch || kind == ev.fire) {
                    self.shot(a, kind == ev.launch, x, y, z, t);
                }
            }
            if kind == death {
                if bin >= 0 && tm >= 0 {
                    self.bin(0, s, bin)[tt + tm as usize] += 1.0;
                    if grp == 2 {
                        self.bin(1, s, bin)[tt + tm as usize] += 1.0;
                    }
                }
                if air && tm >= 0 {
                    self.sorties[tm as usize * SORTIE_FIELDS + 3] += 1.0;
                }
                if let Some(a) = a {
                    let e = self.tracks[a].energy;
                    if air && !e.is_nan() {
                        self.e_death.push(e);
                    }
                    self.tracks[a].alive = false;
                }
                if has_t && tm >= 0 {
                    let r = self.recent.entry(s).or_default();
                    r.push(self.deaths.len() as u32);
                    if r.len() > 256 {
                        r.drain(..r.len() - 128);
                    }
                    self.deaths.push(Death { sess: s, t, x, y, z, team: tm, trade: f64::INFINITY });
                }
            } else if kind == kill {
                let (ix, iz) = self.meta.grid.fine(x, z);
                let key = (s, self.meta.grid.coarse(ix, iz) as u32);
                let kt = &mut self.kt;
                let i = *self.kt_at.entry(key).or_insert_with(|| {
                    kt.push((key.0, key.1, 0));
                    kt.len() as u32 - 1
                });
                self.kt[i as usize].2 += 1;
                if bin >= 0 && tm >= 0 {
                    self.bin(0, s, bin)[2 * tt + tm as usize] += 1.0;
                    if grp == 2 {
                        self.bin(1, s, bin)[2 * tt + tm as usize] += 1.0;
                    }
                }
                if air && tm >= 0 {
                    self.sorties[tm as usize * SORTIE_FIELDS + 4] += 1.0;
                }
                if let Some(a) = a {
                    let e = self.tracks[a].energy;
                    let tk = b.target[j] as i32;
                    if air && !e.is_nan() && tk <= AIR_MAX {
                        self.e_kill.push(e);
                    }
                    if has_t {
                        let dl = t - self.tracks[a].launch;
                        if (0.0..=CHAIN_SECS).contains(&dl) {
                            push(&mut self.c_launch, grp, dl);
                        }
                        let df = t - self.tracks[a].first;
                        if (0.0..=CHAIN_SECS).contains(&df) {
                            push(&mut self.c_first, grp, df);
                        }
                        self.tracks[a].first = f64::NAN;
                    }
                }
                if has_t && tm >= 0 {
                    for &i in self.recent.get(&s).into_iter().flatten().rev() {
                        let d = &mut self.deaths[i as usize];
                        let dt = t - d.t;
                        if dt > TRADE_SECS {
                            break;
                        }
                        if dt < 0.0 || d.team != tm {
                            continue;
                        }
                        let dd = js::hypot(&[x - d.x, y - d.y, z - d.z]);
                        if dd < d.trade {
                            d.trade = dd;
                        }
                    }
                    if self.kills.len() < MAX_KILLS && self.by_session.contains_key(&s) {
                        self.kill(a, tm, s, [x, y, z], t, grp);
                    }
                }
            }
        }
    }

    fn done(self: Box<Self>, o: &mut Bag) {
        o.f64s("lens.rows", &self.rows.map(|v| v as f64));
        for (sea, name) in ["bins", "seaBins"].iter().enumerate() {
            let mut v: Vec<f64> = Vec::with_capacity(self.bin_key[sea].len() * 2);
            for k in &self.bin_key[sea] {
                v.extend([k.0 as f64, k.1 as f64]);
            }
            o.f64s(&format!("lens.{name}.keys"), &v);
            o.f64s(&format!("lens.{name}"), &self.bins[sea]);
        }
        let k = &self.kills;
        let col = |f: fn(&Kill) -> f64| k.iter().map(f).collect::<Vec<_>>();
        o.f64s("lens.frNear", &col(|k| k.near));
        o.f64s("lens.frTeam", &col(|k| k.team as f64));
        o.f64s("lens.frSess", &col(|k| k.sess as f64));
        o.f64s("lens.frT", &col(|k| k.t));
        o.f64s("lens.frX", &col(|k| k.x));
        o.f64s("lens.frZ", &col(|k| k.z));
        o.u16s("lens.frCounts", &self.counts);
        for (name, g) in [("rKill", &self.r_kill), ("rLaunch", &self.r_launch), ("rFirst", &self.r_first), ("cLaunch", &self.c_launch), ("cFirst", &self.c_first)] {
            for (i, v) in g.iter().enumerate() {
                o.f64s(&format!("lens.{name}.{i}"), v);
            }
        }
        o.f64s("lens.sorties", &self.sorties);
        o.f64s("lens.eKill", &self.e_kill);
        o.f64s("lens.eDeath", &self.e_death);
        let mut kt = Vec::with_capacity(self.kt.len() * 3);
        for (s, c, n) in &self.kt {
            kt.extend([*s as f64, *c as f64, *n as f64]);
        }
        o.f64s("lens.kt", &kt);
        let d = &self.deaths;
        let col = |f: fn(&Death) -> f64| d.iter().map(f).collect::<Vec<_>>();
        o.f64s("lens.dSess", &col(|d| d.sess as f64));
        o.f64s("lens.dT", &col(|d| d.t));
        o.f64s("lens.dX", &col(|d| d.x));
        o.f64s("lens.dY", &col(|d| d.y));
        o.f64s("lens.dZ", &col(|d| d.z));
        o.f64s("lens.dTeam", &col(|d| d.team as f64));
        o.f64s("lens.dTrade", &col(|d| d.trade));
    }
}
