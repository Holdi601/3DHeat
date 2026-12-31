//! The insight pass (`src/insights/pass.ts` `stepInsight`), line by line: the same tables from the same rows.

use crate::js;
use crate::out::Bag;
use crate::rows::{Block, Fold, Map};
use serde::Deserialize;

const MID: usize = 4;
const COARSE: usize = 16;
const EARLY: f64 = 60.0;
const APPROACH: f64 = 30.0;
const RING: usize = 6;
const PASS_BLOCKS: usize = 48;
const BLOCK_SESSIONS: usize = 8;
const SPEED_BINS: usize = 20;
const SPEED_MIN: f64 = 1.0 / 8.0;
const SESSION_CELLS_MAX: usize = 8_000_000;
const SESSION_EVENTS_MAX: usize = 3_000_000;

/// The page's `Grid`.
#[derive(Debug, Clone, Deserialize)]
pub struct Grid {
    pub x0: f64,
    pub z0: f64,
    pub f: f64,
    pub nx: usize,
    pub nz: usize,
    pub mx: usize,
    pub mz: usize,
    pub cx: usize,
    pub cz: usize,
}

impl Grid {
    /// The fine cell of a place, held to the grid's edge.
    pub fn fine(&self, x: f64, z: f64) -> (usize, usize) {
        let at = |v: f64, n: usize| if v < 0.0 { 0 } else { (v as usize).min(n - 1) };
        (at(((x - self.x0) / self.f).floor(), self.nx), at(((z - self.z0) / self.f).floor(), self.nz))
    }
    pub fn coarse(&self, ix: usize, iz: usize) -> usize {
        iz / COARSE * self.cx + ix / COARSE
    }
}

/// What the page works out about the data before the count (`InsightMeta`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub persons: usize,
    pub teams: usize,
    pub sessions: usize,
    /// Per session, its start; none without.
    pub session_start: Option<Vec<f64>>,
    pub t0: f64,
    pub dwell_cap: f64,
    pub person_shared: Option<Vec<u8>>,
    pub event_kinds: usize,
    pub vehicle_classes: usize,
    pub actors: usize,
    pub kill: i32,
    pub death: i32,
    pub position: i32,
    pub grid: Grid,
    pub spawn: i32,
    pub contact: Vec<i32>,
}

struct Sess {
    s: usize,
    kinds: usize,
    pres: Vec<f64>,
    pres_c: Vec<f32>,
    total: Vec<f64>,
    ev: Map<u64, u32>,
    full: bool,
}

impl Sess {
    fn count(&mut self, kind: usize, s: usize, m: usize, mi: usize) {
        self.total[s * self.kinds + kind] += 1.0;
        if self.full {
            return;
        }
        let key = ((kind * self.s + s) * m + mi) as u64;
        if let Some(v) = self.ev.get_mut(&key) {
            *v += 1;
        } else if self.ev.len() >= SESSION_EVENTS_MAX {
            self.full = true;
        } else {
            self.ev.insert(key, 1);
        }
    }
}

struct Track {
    cell: i32,
    x: f32,
    z: f32,
    t: f32,
    speed: f32,
    dead: bool,
    life: i32,
    away: bool,
    cls: i32,
    pair: u32,
    ring_cell: [i32; RING],
    ring_t: [f32; RING],
    ring_head: u8,
}

#[derive(Default)]
struct Lives {
    x: Vec<f32>,
    y: Vec<f32>,
    z: Vec<f32>,
    cell: Vec<i32>,
    team: Vec<i32>,
    start: Vec<f32>,
    contact: Vec<f32>,
    early_kills: Vec<u16>,
    early_death: Vec<u8>,
    ai: Vec<u8>,
}

#[derive(Default)]
struct Pairs {
    person: Vec<i32>,
    cls: Vec<i8>,
    presence: Vec<f64>,
    kills: Vec<f64>,
    deaths: Vec<f64>,
    ai: Vec<f64>,
    rows: Vec<f64>,
    index: Map<(i32, i32), u32>,
}

impl Pairs {
    fn of(&mut self, person: i32, cls: i32) -> u32 {
        if let Some(&i) = self.index.get(&(person, cls)) {
            return i;
        }
        let i = self.person.len() as u32;
        self.person.push(person);
        self.cls.push(cls as i8);
        for v in [&mut self.presence, &mut self.kills, &mut self.deaths, &mut self.ai, &mut self.rows] {
            v.push(0.0);
        }
        self.index.insert((person, cls), i);
        i
    }
}

pub struct Pass {
    meta: Meta,
    has_time: bool,
    has_life: bool,
    contact: Vec<bool>,
    shown: u64,
    sess_any: Vec<u8>,
    f_pres: Vec<f64>,
    f_kills: Vec<f64>,
    f_deaths: Vec<f64>,
    f_kill_y: Vec<f64>,
    f_y: Vec<f64>,
    f_n: Vec<f64>,
    m_pres: Vec<f64>,
    m_events: Vec<f64>,
    m_passes: Vec<f64>,
    m_pass_blocks: Vec<f32>,
    m_approach: Vec<f64>,
    c_kills: Vec<f64>,
    c_deaths: Vec<f64>,
    c_act_kills: Vec<f64>,
    c_act_deaths: Vec<f64>,
    c_target: Vec<f64>,
    events: Vec<f64>,
    presence: f64,
    team_pres: Vec<f64>,
    team_kills: Vec<f64>,
    team_deaths: Vec<f64>,
    m_team_kills: Vec<f64>,
    m_team_deaths: Vec<f64>,
    sess: Option<Sess>,
    speed_pres: Vec<f64>,
    speed_deaths: Vec<f64>,
    lives: Lives,
    pairs: Pairs,
    /// Per person, the match of the track followed last, and that track.
    seat: Vec<(i32, u32)>,
    tracks: Vec<Track>,
    index: Map<(i32, i32), u32>,
    values: usize,
    val_total: Vec<f64>,
    val_rows: Vec<f64>,
    m_val: Vec<f64>,
    m_val_n: Vec<f64>,
    team_val: Vec<f64>,
    person_val: Vec<f64>,
}

fn speed_bin(v: f64) -> usize {
    if !(v > SPEED_MIN) {
        return 0;
    }
    (libm::log2(v / SPEED_MIN).floor() as usize + 1).min(SPEED_BINS - 1)
}

impl Pass {
    pub fn new(meta: &Meta, has_time: bool, has_life: bool, values: usize) -> Self {
        let g = &meta.grid;
        let (f, m, c) = (g.nx * g.nz, g.mx * g.mz, g.cx * g.cz);
        let (p, t, k, s) = (meta.persons, meta.teams.max(1), meta.vehicle_classes, meta.sessions);
        let mut contact = vec![false; meta.event_kinds.max(1)];
        for &e in &meta.contact {
            if e >= 0 {
                contact[e as usize] = true;
            }
        }
        let kinds = meta.event_kinds + 2;
        let sess = (s >= 2 && s * c <= SESSION_CELLS_MAX).then(|| Sess { s, kinds, pres: vec![0.0; s], pres_c: vec![0.0; s * c], total: vec![0.0; s * kinds], ev: Map::default(), full: false });
        let z = |n: usize| vec![0f64; n];
        Pass {
            has_time,
            has_life,
            contact,
            shown: 0,
            sess_any: vec![0; s],
            f_pres: z(f),
            f_kills: z(f),
            f_deaths: z(f),
            f_kill_y: z(f),
            f_y: z(f),
            f_n: z(f),
            m_pres: z(m),
            m_events: z(meta.event_kinds * m),
            m_passes: z(m),
            m_pass_blocks: vec![0.0; m * PASS_BLOCKS],
            m_approach: z(m),
            c_kills: z(k * c),
            c_deaths: z(k * c),
            c_act_kills: z(meta.actors * c),
            c_act_deaths: z(meta.actors * c),
            c_target: z(k * c),
            events: z(meta.event_kinds),
            presence: 0.0,
            team_pres: z(t),
            team_kills: z(t),
            team_deaths: z(t),
            m_team_kills: z(t * m),
            m_team_deaths: z(t * m),
            sess,
            speed_pres: z(SPEED_BINS),
            speed_deaths: z(SPEED_BINS),
            lives: Lives::default(),
            pairs: Pairs::default(),
            seat: vec![(-2, 0); p],
            tracks: Vec::new(),
            index: Map::default(),
            values,
            val_total: z(values),
            val_rows: z(values),
            m_val: z(values * m),
            m_val_n: z(values * m),
            team_val: z(values * t),
            person_val: z(values * p),
            meta: meta.clone(),
        }
    }
}

impl Fold for Pass {
    fn step(&mut self, b: &Block) {
        let g = self.meta.grid.clone();
        let (m, c) = (g.mx * g.mz, g.cx * g.cz);
        let sessions = self.meta.sessions;
        let (kill, death, spawn, pos) = (self.meta.kill, self.meta.death, self.meta.spawn, self.meta.position);
        let cap = self.meta.dwell_cap;
        let teams = self.team_pres.len();
        let persons = self.meta.persons;
        for j in 0..b.n {
            let (x, y, z) = (b.px[j] as f64, b.py[j] as f64, b.pz[j] as f64);
            if b.ghost[j] || x.is_nan() || y.is_nan() || z.is_nan() || (x == 0.0 && y == 0.0 && z == 0.0) || !b.shown[j] {
                continue;
            }
            self.shown += 1;
            let s = b.session[j];
            let in_sess = s >= 0 && (s as usize) < sessions;
            if in_sess {
                self.sess_any[s as usize] = 1;
            }
            let kind = b.event[j] as i32;
            let moving = pos < 0 || kind == pos;
            let d = if self.has_life {
                let l = b.life[j] as f64;
                if l > 0.0 { if l < cap { l } else { cap } } else { 0.0 }
            } else if moving {
                1.0
            } else {
                0.0
            };
            let (ix, iz) = g.fine(x, z);
            let fi = iz * g.nx + ix;
            let mi = iz / MID * g.mx + ix / MID;
            let ci = g.coarse(ix, iz);
            self.f_pres[fi] += d;
            self.f_y[fi] += y;
            self.f_n[fi] += 1.0;
            self.m_pres[mi] += d;
            self.presence += d;
            let tm = b.team[j];
            let p = b.person[j];
            for v in 0..self.values {
                let a = b.values[v][j] as f64;
                if a == 0.0 || a.is_nan() {
                    continue;
                }
                self.val_total[v] += a;
                self.val_rows[v] += 1.0;
                self.m_val[v * m + mi] += a;
                self.m_val_n[v * m + mi] += 1.0;
                if tm >= 0 && (tm as usize) < teams {
                    self.team_val[v * teams + tm as usize] += a;
                }
                if p >= 0 && (p as usize) < persons {
                    self.person_val[v * persons + p as usize] += a;
                }
            }
            let k = b.class[j] as i32;
            let ac = b.actor[j] as i32;
            let team = (tm >= 0 && (tm as usize) < teams).then_some(tm as usize);
            if let Some(t) = team {
                self.team_pres[t] += d;
            }
            if let (Some(st), true) = (self.sess.as_mut(), in_sess) {
                let s = s as usize;
                st.pres[s] += d;
                // A float32 array takes the sum rounded.
                st.pres_c[s * c + ci] = (st.pres_c[s * c + ci] as f64 + d) as f32;
                if kind >= 0 {
                    st.count(kind as usize, s, m, mi);
                }
            }
            if kind >= 0 {
                self.events[kind as usize] += 1.0;
                self.m_events[kind as usize * m + mi] += 1.0;
                if kind == kill {
                    self.f_kills[fi] += 1.0;
                    self.f_kill_y[fi] += y;
                    if k >= 0 {
                        self.c_kills[k as usize * c + ci] += 1.0;
                    }
                    if ac >= 0 {
                        self.c_act_kills[ac as usize * c + ci] += 1.0;
                    }
                    let tk = b.target[j] as i32;
                    if k >= 0 && tk >= 0 {
                        self.c_target[tk as usize * c + ci] += 1.0;
                    }
                    if let Some(t) = team {
                        self.team_kills[t] += 1.0;
                        self.m_team_kills[t * m + mi] += 1.0;
                    }
                } else if kind == death {
                    self.f_deaths[fi] += 1.0;
                    if k >= 0 {
                        self.c_deaths[k as usize * c + ci] += 1.0;
                    }
                    if ac >= 0 {
                        self.c_act_deaths[ac as usize * c + ci] += 1.0;
                    }
                    if let Some(t) = team {
                        self.team_deaths[t] += 1.0;
                        self.m_team_deaths[t * m + mi] += 1.0;
                    }
                }
            }
            if p < 0 || p as usize >= persons || self.meta.person_shared.as_ref().is_some_and(|v| v[p as usize] != 0) {
                continue;
            }
            let t = b.time[j] as f64;
            let mut born = false;
            let seat = self.seat[p as usize];
            let a = if seat.0 == s {
                seat.1 as usize
            } else {
                let next = self.tracks.len() as u32;
                let a = *self.index.entry((p, s)).or_insert(next);
                if a == next {
                    born = true;
                    self.tracks.push(Track { cell: -1, x: 0.0, z: 0.0, t: f32::NAN, speed: f32::NAN, dead: false, life: -1, away: false, cls: -2, pair: 0, ring_cell: [-1; RING], ring_t: [0.0; RING], ring_head: 0 });
                }
                self.seat[p as usize] = (s, a);
                a as usize
            };
            let tr = &mut self.tracks[a];
            if kind == spawn || (tr.dead && moving && kind != death) {
                born = true;
            }
            let lv = &mut self.lives;
            if born && self.has_time {
                tr.life = lv.x.len() as i32;
                lv.x.push(b.px[j]);
                lv.y.push(b.py[j]);
                lv.z.push(b.pz[j]);
                lv.cell.push(mi as i32);
                lv.team.push(tm);
                lv.start.push(b.time[j]);
                lv.contact.push(f32::NAN);
                lv.early_kills.push(0);
                lv.early_death.push(0);
                lv.ai.push((ac == 1) as u8);
                tr.dead = false;
                tr.away = false;
            }
            if !tr.away && (tr.life < 0 || lv.cell[tr.life as usize] != mi as i32) {
                tr.away = true;
            }
            if moving && self.has_time {
                let lt = tr.t as f64;
                if !lt.is_nan() && t > lt {
                    let dt = t - lt;
                    if dt <= cap {
                        tr.speed = (js::hypot(&[x - tr.x as f64, z - tr.z as f64]) / dt) as f32;
                    }
                }
                tr.x = b.px[j];
                tr.z = b.pz[j];
                tr.t = b.time[j];
            }
            let sp = tr.speed as f64;
            if !sp.is_nan() && tr.away {
                let q = speed_bin(sp);
                self.speed_pres[q] += d;
                if kind == death {
                    self.speed_deaths[q] += 1.0;
                }
            }
            if tr.life >= 0 && self.has_time && kind >= 0 {
                let li = tr.life as usize;
                let since = t - lv.start[li] as f64;
                if self.contact[kind as usize] && lv.contact[li].is_nan() {
                    lv.contact[li] = since as f32;
                }
                if since <= EARLY {
                    if kind == kill {
                        lv.early_kills[li] = lv.early_kills[li].saturating_add(1);
                    } else if kind == death {
                        lv.early_death[li] = 1;
                    }
                }
            }
            if kind == death {
                tr.dead = true;
                tr.life = -1;
            }
            if moving && mi as i32 != tr.cell {
                self.m_passes[mi] += 1.0;
                let block = if sessions >= BLOCK_SESSIONS && s >= 0 { s as usize } else { p as usize } % PASS_BLOCKS;
                self.m_pass_blocks[block * m + mi] += 1.0;
                if let (Some(st), true) = (self.sess.as_mut(), in_sess) {
                    st.count(self.meta.event_kinds, s as usize, m, mi);
                }
                tr.cell = mi as i32;
                let h = tr.ring_head as usize;
                tr.ring_cell[h] = mi as i32;
                tr.ring_t[h] = if self.has_time { b.time[j] } else { 0.0 };
                tr.ring_head = ((h + 1) % RING) as u8;
            }
            if kind == kill {
                for r in 0..RING {
                    let q = tr.ring_cell[r];
                    if q < 0 || q == mi as i32 || (self.has_time && t - tr.ring_t[r] as f64 > APPROACH) || tr.ring_cell[..r].contains(&q) {
                        continue;
                    }
                    self.m_approach[q as usize] += 1.0;
                    if let (Some(st), true) = (self.sess.as_mut(), in_sess) {
                        st.count(self.meta.event_kinds + 1, s as usize, m, q as usize);
                    }
                }
            }
            if tr.cls != k {
                tr.cls = k;
                tr.pair = self.pairs.of(p, k);
            }
            let (pr, i) = (&mut self.pairs, tr.pair as usize);
            pr.presence[i] += d;
            pr.rows[i] += 1.0;
            if ac == 1 {
                pr.ai[i] += 1.0;
            }
            if kind == kill {
                pr.kills[i] += 1.0;
            } else if kind == death {
                pr.deaths[i] += 1.0;
            }
        }
    }

    fn done(self: Box<Self>, o: &mut Bag) {
        o.num("pass.shown", self.shown as f64);
        o.num("pass.presence", self.presence);
        o.u8s("pass.sessAny", &self.sess_any);
        for (name, v) in [
            ("fPres", &self.f_pres),
            ("fKills", &self.f_kills),
            ("fDeaths", &self.f_deaths),
            ("fKillY", &self.f_kill_y),
            ("fY", &self.f_y),
            ("fN", &self.f_n),
            ("mPres", &self.m_pres),
            ("mEvents", &self.m_events),
            ("mPasses", &self.m_passes),
            ("mApproach", &self.m_approach),
            ("cKills", &self.c_kills),
            ("cDeaths", &self.c_deaths),
            ("cActKills", &self.c_act_kills),
            ("cActDeaths", &self.c_act_deaths),
            ("cTarget", &self.c_target),
            ("events", &self.events),
            ("teamPres", &self.team_pres),
            ("teamKills", &self.team_kills),
            ("teamDeaths", &self.team_deaths),
            ("mTeamKills", &self.m_team_kills),
            ("mTeamDeaths", &self.m_team_deaths),
            ("speedPres", &self.speed_pres),
            ("speedDeaths", &self.speed_deaths),
            ("valTotal", &self.val_total),
            ("valRows", &self.val_rows),
            ("mVal", &self.m_val),
            ("mValN", &self.m_val_n),
            ("teamVal", &self.team_val),
            ("personVal", &self.person_val),
        ] {
            o.f64s(&format!("pass.{name}"), v);
        }
        o.f32s("pass.mPassBlocks", &self.m_pass_blocks);
        if let Some(s) = &self.sess {
            o.f64s("sess.pres", &s.pres);
            o.f32s("sess.presC", &s.pres_c);
            o.f64s("sess.total", &s.total);
            o.num("sess.full", s.full as u8 as f64);
            let mut ev: Vec<(u64, u32)> = s.ev.iter().map(|(k, v)| (*k, *v)).collect();
            ev.sort_unstable();
            o.f64s("sess.keys", &ev.iter().map(|e| e.0 as f64).collect::<Vec<_>>());
            o.u32s("sess.counts", &ev.iter().map(|e| e.1).collect::<Vec<_>>());
        }
        let l = &self.lives;
        for (n, v) in [("x", &l.x), ("y", &l.y), ("z", &l.z), ("start", &l.start), ("contact", &l.contact)] {
            o.f32s(&format!("lives.{n}"), v);
        }
        o.i32s("lives.cell", &l.cell);
        o.i32s("lives.team", &l.team);
        o.u16s("lives.earlyKills", &l.early_kills);
        o.u8s("lives.earlyDeath", &l.early_death);
        o.u8s("lives.ai", &l.ai);
        let p = &self.pairs;
        o.i32s("pairs.person", &p.person);
        o.i8s("pairs.cls", &p.cls);
        for (n, v) in [("presence", &p.presence), ("kills", &p.kills), ("deaths", &p.deaths), ("ai", &p.ai), ("rows", &p.rows)] {
            o.f64s(&format!("pairs.{n}"), v);
        }
    }
}
