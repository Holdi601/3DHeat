//! The rows, block by block: read from whoever holds them, resolved once into the small numbers the counts read, and
//! handed to each count in the rows' own order.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

use serde::Deserialize;

use crate::cqb;
use crate::js;
use crate::out::Bag;

/// Rows a block: a few megabytes of columns.
pub const BLOCK: usize = 1 << 16;

/// A hasher for small numbers: the tables here are asked at every row.
#[derive(Default, Clone, Copy)]
pub struct Quick(u64);

impl Hasher for Quick {
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 29)
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(b as u64);
        }
    }
    fn write_u32(&mut self, v: u32) {
        self.write_u64(v as u64);
    }
    fn write_i32(&mut self, v: i32) {
        self.write_u64(v as u32 as u64);
    }
    fn write_i64(&mut self, v: i64) {
        self.write_u64(v as u64);
    }
    fn write_usize(&mut self, v: usize) {
        self.write_u64(v as u64);
    }
    fn write_u64(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(26) ^ v).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    }
}

pub type Map<K, V> = HashMap<K, V, BuildHasherDefault<Quick>>;
pub type Set<K> = HashSet<K, BuildHasherDefault<Quick>>;

/// What a column holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Numbers.
    Number,
    /// Ids: categories, people, teams, sessions.
    Id,
}

/// Where the rows are. The roles are columns too: `@px`, `@time`, `@person`...
pub trait Source: Sync {
    fn rows(&self) -> usize;
    /// None where there is no such column.
    fn kind(&self, name: &str) -> Option<Kind>;
    fn numbers(&self, name: &str, start: usize, out: &mut [f32]) -> Result<(), String>;
    fn ids(&self, name: &str, start: usize, out: &mut [u32]) -> Result<(), String>;
    /// The values at some rows, in order, all from one block. Whoever has them at hand need not read the block.
    fn numbers_at(&self, name: &str, rows: &[u32], out: &mut Vec<f32>) -> Result<(), String> {
        let Some(&first) = rows.first() else { return Ok(()) };
        let mut v = vec![0.0; (rows[rows.len() - 1] - first) as usize + 1];
        self.numbers(name, first as usize, &mut v)?;
        out.extend(rows.iter().map(|&r| v[(r - first) as usize]));
        Ok(())
    }
    fn ids_at(&self, name: &str, rows: &[u32], out: &mut Vec<u32>) -> Result<(), String> {
        let Some(&first) = rows.first() else { return Ok(()) };
        let mut v = vec![0; (rows[rows.len() - 1] - first) as usize + 1];
        self.ids(name, first as usize, &mut v)?;
        out.extend(rows.iter().map(|&r| v[(r - first) as usize]));
        Ok(())
    }
}

/// Asked before each block: waits as long as it has to (a game runs), false to stop.
pub trait Gate: Sync {
    fn go(&self) -> bool;
    /// Rows done of all, of the pass under way.
    fn at(&self, _done: usize, _of: usize) {}
}

/// The error of a stopped search.
pub const STOPPED: &str = "stopped";

/// A column the page asked for that is not here: the page then counts itself.
pub fn missing(name: &str) -> String {
    format!("no column {name}")
}

#[derive(Debug, Clone)]
pub enum Raw {
    Number(Vec<f32>),
    Id(Vec<u32>),
}

impl Raw {
    pub fn f64_at(&self, j: usize) -> f64 {
        match self {
            Raw::Number(v) => v[j] as f64,
            Raw::Id(v) => v[j] as f64,
        }
    }
    /// The value as a key: ids as they are, numbers by their bits (every NaN alike).
    pub fn key(&self, j: usize) -> u32 {
        match self {
            Raw::Number(v) if v[j].is_nan() => u32::MAX,
            Raw::Number(v) if v[j] == 0.0 => 0,
            Raw::Number(v) => v[j].to_bits(),
            Raw::Id(v) => v[j],
        }
    }
    pub fn f32s(&self) -> Vec<f32> {
        match self {
            Raw::Number(v) => v.clone(),
            Raw::Id(v) => v.iter().map(|&x| x as f32).collect(),
        }
    }
}

/// The columns a pass reads, each once, by place.
pub struct Reader<'a> {
    src: &'a dyn Source,
    names: Vec<(String, Kind)>,
    pub cols: Vec<Raw>,
}

impl<'a> Reader<'a> {
    pub fn new(src: &'a dyn Source) -> Self {
        Reader { src, names: Vec::new(), cols: Vec::new() }
    }

    pub fn col(&mut self, name: &str) -> Result<usize, String> {
        if let Some(i) = self.names.iter().position(|n| n.0 == name) {
            return Ok(i);
        }
        let kind = self.src.kind(name).ok_or_else(|| missing(name))?;
        self.names.push((name.to_owned(), kind));
        self.cols.push(if kind == Kind::Number { Raw::Number(Vec::new()) } else { Raw::Id(Vec::new()) });
        Ok(self.names.len() - 1)
    }

    pub fn opt(&mut self, name: &Option<String>) -> Result<Option<usize>, String> {
        name.as_deref().map(|n| self.col(n)).transpose()
    }

    pub fn read(&mut self, start: usize, n: usize) -> Result<(), String> {
        for ((name, _), c) in self.names.iter().zip(&mut self.cols) {
            match c {
                Raw::Number(v) => {
                    v.resize(n, 0.0);
                    self.src.numbers(name, start, v)?;
                }
                Raw::Id(v) => {
                    v.resize(n, 0);
                    self.src.ids(name, start, v)?;
                }
            }
        }
        Ok(())
    }

    /// Every block in order, `f(first row, rows, columns)`.
    pub fn each(mut self, gate: &dyn Gate, mut f: impl FnMut(usize, usize, &[Raw]) -> Result<(), String>) -> Result<(), String> {
        let rows = self.src.rows();
        for start in (0..rows).step_by(BLOCK) {
            if !gate.go() {
                return Err(STOPPED.into());
            }
            let n = BLOCK.min(rows - start);
            self.read(start, n)?;
            f(start, n, &self.cols)?;
            gate.at(start + n, rows);
        }
        Ok(())
    }
}

/// A category column and what each of its categories is here; one past its end is `-1`.
#[derive(Debug, Clone, Deserialize)]
pub struct Named {
    pub col: String,
    pub map: Vec<i32>,
}

impl Named {
    pub fn of(&self, c: u32) -> i32 {
        self.map.get(c as usize).copied().unwrap_or(-1)
    }
}

/// The teams lined up by their side of the map (`data/teamSides.ts` `TeamMapSpec`).
#[derive(Debug, Clone, Deserialize)]
pub struct Sides {
    pub round: Option<String>,
    pub parts: Vec<(u32, i64, Vec<u32>)>,
    pub fallback: Vec<u32>,
}

/// The team of a row: a column, or the teams lined up.
pub struct Team {
    col: usize,
    session: Option<usize>,
    round: Option<usize>,
    parts: Map<(u32, i64), Vec<u32>>,
    fallback: Vec<u32>,
}

impl Team {
    pub fn new(r: &mut Reader, col: &str, sides: &Option<Sides>) -> Result<Self, String> {
        let mut t = Team { col: r.col(col)?, session: None, round: None, parts: Map::default(), fallback: Vec::new() };
        if let (Some(s), "@team") = (sides, col) {
            t.session = r.col("@session").ok();
            t.round = r.opt(&s.round)?;
            t.parts = s.parts.iter().map(|p| ((p.0, p.1), p.2.clone())).collect();
            t.fallback = s.fallback.clone();
        }
        Ok(t)
    }

    pub fn read(&self, c: &[Raw], out: &mut Vec<i32>) {
        let Raw::Id(raw) = &c[self.col] else { return out.clear() };
        out.clear();
        if self.parts.is_empty() && self.fallback.is_empty() {
            out.extend(raw.iter().map(|&v| v as i32));
            return;
        }
        let mut last: Option<((u32, i64), &Vec<u32>)> = None;
        for (j, &t) in raw.iter().enumerate() {
            let s = self.session.map_or(0, |s| c[s].key(j));
            // `Math.round(v) + 1`, 0 for a row without a round (`segmentsOf`).
            let q = self.round.map_or(0, |q| {
                let v = c[q].f64_at(j);
                if v.is_finite() { (v + 0.5).floor() as i64 + 1 } else { 0 }
            });
            let m = match last {
                Some((k, m)) if k == (s, q) => m,
                _ => self.parts.get(&(s, q)).unwrap_or(&self.fallback),
            };
            last = Some(((s, q), m));
            out.push(m.get(t as usize).copied().unwrap_or(t) as i32);
        }
    }
}

/// What a session is: a column, or each round of each match (`insights/view.ts`).
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Session {
    Column { col: String },
    /// `table`: (match, round, session); the round -1 where the row says none.
    Parts { of: Option<String>, round: Option<String>, table: Vec<(u32, f64, i32)> },
}

#[derive(Debug, Clone, Deserialize)]
pub struct Filter {
    pub column: String,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    /// Per category whether it shows; none: a range.
    #[serde(default)]
    pub mask: Option<Vec<u8>>,
}

/// What the page's filters leave (`volumes/compare.ts` `rowShown`; the time never cuts here).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    pub session: i32,
    pub group_shown: Option<Vec<u8>>,
    pub filters: Vec<Filter>,
}

/// The close quarters' own columns (`insights/cqb/feed.ts`).
#[derive(Debug, Clone, Deserialize)]
pub struct CqbPlan {
    pub upm: f64,
    /// The canonical event as the walk's kind.
    pub event: Named,
    pub yaw: bool,
    pub raw: Option<Named>,
    pub other: Option<Named>,
    pub place: Option<String>,
    pub weapon: Option<String>,
    pub won: Option<String>,
    pub flashed: Option<String>,
    pub buy: Option<Buy>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Buy {
    pub col: String,
    pub map: Vec<Option<f32>>,
}

/// Which columns say what (`src/insights/core/plan.ts`).
#[derive(Debug, Clone, Deserialize)]
pub struct Columns {
    pub time: bool,
    pub life: bool,
    pub person: bool,
    pub team: Option<String>,
    pub sides: Option<Sides>,
    pub session: Option<Session>,
    pub event: Option<Named>,
    pub actor: Option<Named>,
    pub class: Option<Named>,
    pub target: Option<Named>,
    pub shooter: Option<Named>,
    pub values: Vec<String>,
    pub round: Option<String>,
    pub equip: Option<String>,
    pub clock: Option<String>,
    pub scope: Scope,
    pub cqb: Option<CqbPlan>,
}

/// Rows resolved. The vectors of what the data lacks hold what the page reads there: -1, NaN.
#[derive(Default)]
pub struct Block {
    pub n: usize,
    pub px: Vec<f32>,
    pub py: Vec<f32>,
    pub pz: Vec<f32>,
    pub time: Vec<f32>,
    pub life: Vec<f32>,
    pub person: Vec<i32>,
    pub team: Vec<i32>,
    pub session: Vec<i32>,
    pub shooter: Vec<i32>,
    pub event: Vec<i8>,
    pub actor: Vec<i8>,
    pub class: Vec<i8>,
    pub target: Vec<i8>,
    pub shown: Vec<bool>,
    pub ghost: Vec<bool>,
    pub values: Vec<Vec<f32>>,
    pub round: Option<Vec<f32>>,
    pub equip: Option<Vec<f32>>,
    pub clock: Option<Vec<f32>>,
    /// The close quarters' (`cqb.rs`).
    pub cqb: Vec<i8>,
    pub yaw: Option<Vec<f32>>,
    pub other: Option<Vec<i32>>,
    pub place: Option<Vec<i32>>,
    pub weapon: Option<Vec<i32>>,
    pub won: Option<Vec<f32>>,
    pub flashed: Option<Vec<f32>>,
    pub buy: Option<Vec<f32>>,
}

/// A count: every block in the rows' order, then its tables.
pub trait Fold: Send {
    fn step(&mut self, b: &Block);
    fn done(self: Box<Self>, o: &mut Bag);
}

type Tables = (Option<usize>, Option<usize>, Map<(u32, u64), i32>);

/// The columns' places in a reader, to make blocks of what it read.
pub struct Resolver {
    p: Columns,
    pos: [usize; 3],
    time: Option<usize>,
    life: Option<usize>,
    person: Option<usize>,
    team: Option<Team>,
    session: Option<Result<usize, Tables>>,
    named: [Option<(usize, Vec<i32>)>; 5],
    values: Vec<usize>,
    round: Option<usize>,
    equip: Option<usize>,
    clock: Option<usize>,
    filters: Vec<usize>,
    cqb: [Option<usize>; 9],
}

impl Resolver {
    pub fn new(p: &Columns, r: &mut Reader) -> Result<Self, String> {
        let role = |on: bool, n: &str, r: &mut Reader| on.then(|| r.col(n)).transpose();
        let named = |c: &Option<Named>, r: &mut Reader| -> Result<_, String> { c.as_ref().map(|c| Ok((r.col(&c.col)?, c.map.clone()))).transpose() };
        let session = match &p.session {
            None => None,
            Some(Session::Column { col }) => Some(Ok(r.col(col)?)),
            Some(Session::Parts { of, round, table }) => Some(Err((r.opt(of)?, r.opt(round)?, table.iter().map(|t| ((t.0, t.1.to_bits()), t.2)).collect()))),
        };
        let q = p.cqb.as_ref();
        let own = |n: Option<&str>, r: &mut Reader| n.map(|n| r.col(n)).transpose();
        Ok(Resolver {
            pos: [r.col("@px")?, r.col("@py")?, r.col("@pz")?],
            time: role(p.time, "@time", r)?,
            life: role(p.life, "@lifetime", r)?,
            person: role(p.person, "@person", r)?,
            team: p.team.as_deref().map(|t| Team::new(r, t, &p.sides)).transpose()?,
            session,
            named: [named(&p.event, r)?, named(&p.actor, r)?, named(&p.class, r)?, named(&p.target, r)?, named(&p.shooter, r)?],
            values: p.values.iter().map(|v| r.col(v)).collect::<Result<_, _>>()?,
            round: r.opt(&p.round)?,
            equip: r.opt(&p.equip)?,
            clock: r.opt(&p.clock)?,
            filters: p.scope.filters.iter().map(|f| r.col(&f.column)).collect::<Result<_, _>>()?,
            cqb: [
                own(q.map(|q| q.event.col.as_str()), r)?,
                own(q.filter(|q| q.yaw).map(|_| "@yaw"), r)?,
                own(q.and_then(|q| q.raw.as_ref()).map(|c| c.col.as_str()), r)?,
                own(q.and_then(|q| q.other.as_ref()).map(|c| c.col.as_str()), r)?,
                own(q.and_then(|q| q.place.as_deref()), r)?,
                own(q.and_then(|q| q.weapon.as_deref()), r)?,
                own(q.and_then(|q| q.won.as_deref()), r)?,
                own(q.and_then(|q| q.flashed.as_deref()), r)?,
                own(q.and_then(|q| q.buy.as_ref()).map(|c| c.col.as_str()), r)?,
            ],
            p: p.clone(),
        })
    }

    pub fn block(&self, n: usize, c: &[Raw]) -> Result<Block, String> {
        let f = |i: usize| c[i].f32s();
        let ints = |i: Option<usize>| -> Vec<i32> {
            match i.map(|i| &c[i]) {
                Some(Raw::Id(v)) => v.iter().map(|&x| x as i32).collect(),
                Some(Raw::Number(v)) => v.iter().map(|&x| js::to_int32(x as f64)).collect(),
                None => vec![-1; n],
            }
        };
        let mapped = |i: usize, map: &[i32]| -> Vec<i32> { (0..n).map(|j| map.get(c[i].key(j) as usize).copied().unwrap_or(-1)).collect() };
        let small = |i: usize| -> Vec<i8> {
            match &self.named[i] {
                Some((at, map)) => (0..n).map(|j| map.get(c[*at].key(j) as usize).map_or(-1, |&v| v as i8)).collect(),
                None => vec![-1; n],
            }
        };
        let nan = || vec![f32::NAN; n];
        let mut team = Vec::with_capacity(n);
        match &self.team {
            Some(t) => t.read(c, &mut team),
            None => team.resize(n, -1),
        }
        let session = match &self.session {
            None => vec![-1; n],
            Some(Ok(i)) => ints(Some(*i)),
            Some(Err((of, round, table))) => {
                let mut out = Vec::with_capacity(n);
                let mut last: Option<((u32, u64), i32)> = None;
                for j in 0..n {
                    let q = round.map_or(0.0, |i| c[i].f64_at(j));
                    let key = (of.map_or(0, |i| c[i].key(j)), (if q.is_nan() { -1.0 } else { q + 0.0 }).to_bits());
                    let s = match last {
                        Some((k, s)) if k == key => s,
                        _ => *table.get(&key).ok_or("a round the page does not know")?,
                    };
                    last = Some((key, s));
                    out.push(s);
                }
                out
            }
        };
        let mut b = Block {
            n,
            px: f(self.pos[0]),
            py: f(self.pos[1]),
            pz: f(self.pos[2]),
            time: self.time.map_or_else(nan, f),
            life: self.life.map_or_else(Vec::new, f),
            person: ints(self.person),
            shooter: self.named[4].as_ref().map_or_else(|| vec![-1; n], |(i, map)| mapped(*i, map)),
            event: small(0),
            actor: small(1),
            class: small(2),
            target: small(3),
            shown: Vec::new(),
            ghost: vec![false; n],
            values: self.values.iter().map(|&i| f(i)).collect(),
            round: self.round.map(f),
            equip: self.equip.map(f),
            clock: self.clock.map(f),
            team,
            session,
            ..Default::default()
        };
        let sc = &self.p.scope;
        b.shown = (0..n)
            .map(|j| {
                if sc.session >= 0 && self.session.is_some() && b.session[j] != sc.session {
                    return false;
                }
                if let (Some(g), true) = (&sc.group_shown, self.team.is_some()) {
                    if g.get(b.team[j] as usize) == Some(&0) {
                        return false;
                    }
                }
                sc.filters.iter().zip(&self.filters).all(|(f, &i)| {
                    let v = c[i].f64_at(j);
                    match &f.mask {
                        Some(m) => v > -1.0 && m.get(v as usize).is_some_and(|&x| x != 0),
                        None => v >= f.min.unwrap_or(f64::NEG_INFINITY) && v <= f.max.unwrap_or(f64::INFINITY),
                    }
                })
            })
            .collect();
        if let Some(q) = &self.p.cqb {
            let ev = &c[self.cqb[0].unwrap()];
            let raw = q.raw.as_ref().zip(self.cqb[2]);
            b.cqb = (0..n)
                .map(|j| {
                    let mut k = q.event.of(ev.key(j));
                    if let Some((m, i)) = raw {
                        let r = m.of(c[i].key(j));
                        if r >= 0 {
                            k = r;
                        }
                    }
                    if k < 0 { cqb::K_EVENT } else { k as i8 }
                })
                .collect();
            b.yaw = self.cqb[1].map(f);
            b.other = q.other.as_ref().zip(self.cqb[3]).map(|(m, i)| mapped(i, &m.map));
            b.place = self.cqb[4].map(|i| ints(Some(i)));
            b.weapon = self.cqb[5].map(|i| ints(Some(i)));
            b.won = self.cqb[6].map(f);
            b.flashed = self.cqb[7].map(f);
            b.buy = q.buy.as_ref().zip(self.cqb[8]).map(|(m, i)| (0..n).map(|j| m.map.get(c[i].key(j) as usize).copied().flatten().unwrap_or(f32::NAN)).collect());
        }
        Ok(b)
    }
}
