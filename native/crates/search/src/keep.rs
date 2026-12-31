//! The few rows the page judges from, picked out of all of them: everything that happened, and of the walking only the
//! rows at which something about a track changes. Each kept row says how many rows it stands for, so what is weighed by
//! rows weighs the same. While at it: when each is dead (the rows of a wreck count for nothing, `Ghosts`), the longest
//! wait that is still standing somewhere, how fast each goes.

use serde::Deserialize;

use crate::js;
use crate::out::Bag;
use crate::rows::{missing, Block, Gate, Kind, Map, Named, Raw, Reader, Source, BLOCK, STOPPED};

/// Seconds after a death in which an alive row does not count (`data/deaths.ts` `SETTLE`).
const SETTLE: f64 = 0.1;
/// Seconds from which another death is a new one, where nothing says who is back (`AGAIN`).
const AGAIN: f64 = 10.0;
/// Seconds between two looks at what a side has gathered (`insights/matchFacts.ts` `LOOK`).
const LOOK: f64 = 15.0;
/// Rows the usual wait is taken from (`volumes/stats.ts` `dwellCapOf`).
const WAITS: usize = 20_000;
/// Steps of a track its speed is told from, and the shortest one (`ui/replay/domain.ts`).
const SPEED_STEPS: u32 = 400;
const SPEED_SPAN: f64 = 0.5;

/// The event column as the file has it: which labels are a death, a return, a place of its own.
#[derive(Debug, Clone, Deserialize)]
pub struct RawEvents {
    pub col: String,
    pub death: Vec<u8>,
    pub revive: Vec<u8>,
    pub own: Vec<u8>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Said {
    pub col: String,
    /// Per category its number; none: the column is numbers.
    pub map: Option<Vec<Option<f64>>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepPlan {
    /// The match a row is of: a column, or `@session`; none for one match.
    pub of: Option<String>,
    /// What a death is taken apart by (`data/deaths.ts` `byMatchSteps`); none: by person alone.
    pub apart: Option<String>,
    /// Another way the page takes deaths apart (the teams' own view): its turns are kept too.
    pub also: Option<String>,
    pub team: bool,
    pub session: bool,
    pub life: bool,
    /// The canonical event, and its category that is plain walking.
    pub event: String,
    pub walk: i32,
    pub raw: Option<RawEvents>,
    pub alive: Option<Said>,
    pub health: Option<String>,
    /// The round deaths end with; a category's blank labels are none (`map` null there).
    pub round: Option<Said>,
    /// Columns whose every change on a track is kept.
    pub parts: Vec<String>,
    /// What a side gathers (`matchFacts.ts`).
    pub gathered: Option<String>,
    /// Columns whose share of named walking rows is asked: 1 for a name.
    pub filled: Vec<Named>,
    pub persons: usize,
    /// Data units a metre, where each track's speed is asked.
    pub speeds: Option<f64>,
}

/// When each track is dead: spans in their order, by (person, match).
#[derive(Default)]
pub struct Spans {
    unit: Map<(u32, u32), u32>,
    list: Vec<Vec<(f64, f64)>>,
}

impl Spans {
    fn push(&mut self, key: (u32, u32), span: (f64, f64)) {
        let next = self.list.len() as u32;
        let i = *self.unit.entry(key).or_insert(next);
        if i == next {
            self.list.push(Vec::new());
        }
        self.list[i as usize].push(span);
    }
}

/// One track's state on its way through its rows (`data/deaths.ts` `spansSteps`).
#[derive(Clone, Copy)]
struct Life {
    since: f64,
    died_in: f64,
    seen: f64,
}

const ALIVE: Life = Life { since: f64::NAN, died_in: f64::NAN, seen: f64::NAN };

struct Row {
    t: f64,
    state: f64,
    round: f64,
    death: bool,
    revive: bool,
    own: bool,
}

impl Life {
    /// Whether the row changed anything, and the span that ended with it.
    fn step(&mut self, r: &Row, unsaid: bool, rounds: bool) -> (bool, Option<(f64, f64)>) {
        if self.since.is_nan() {
            if r.death || r.state <= 0.0 {
                *self = Life { since: r.t, died_in: if rounds { r.round } else { f64::NAN }, seen: f64::NAN };
                return (true, None);
            }
        } else if unsaid {
            if r.death {
                if r.t - self.since > AGAIN {
                    let span = (self.since, if self.seen.is_nan() { r.t } else { self.seen });
                    (self.since, self.seen) = (r.t, f64::NAN);
                    return (true, Some(span));
                }
            } else if self.seen.is_nan() && r.t > self.since + SETTLE && r.own {
                self.seen = r.t;
                return (true, None);
            }
        } else if r.revive || (r.t > self.since + SETTLE && (r.state > 0.0 || (rounds && !(r.state <= 0.0) && (r.round - self.died_in).abs() > 0.0))) {
            let span = (self.since, r.t);
            self.since = f64::NAN;
            return (true, Some(span));
        }
        (false, None)
    }
}

/// Rows marked: a bit each.
#[derive(Clone)]
pub struct Marks(Vec<u64>);

impl Marks {
    pub fn new(rows: usize) -> Self {
        Marks(vec![0; rows / 64 + 1])
    }
    pub fn set(&mut self, r: usize) {
        self.0[r / 64] |= 1 << (r % 64);
    }
    pub fn has(&self, r: usize) -> bool {
        self.0[r / 64] >> (r % 64) & 1 != 0
    }
    pub fn count(&self) -> usize {
        self.0.iter().map(|w| w.count_ones() as usize).sum()
    }
    pub fn rows(&self) -> Vec<u32> {
        let mut out = Vec::with_capacity(self.count());
        for (i, &w) in self.0.iter().enumerate() {
            let mut b = w;
            while b != 0 {
                out.push((i * 64) as u32 + b.trailing_zeros());
                b &= b - 1;
            }
        }
        out
    }
}

struct Unit {
    last: u32,
    /// The kept row the ones after it are weighed with, and how many they are.
    head: u32,
    n: u32,
    /// The look the last thing gathered was read in, and that row.
    look: i64,
    got: u32,
}

/// First and last row of a match, and those at its edges.
struct Span {
    first: u32,
    last: u32,
    start: f64,
    end: [f64; 2],
    ends: [u32; 2],
    edge: [f32; 6],
    at: [u32; 6],
}

#[derive(Clone)]
struct Pace {
    n: u32,
    at: [f32; 3],
    t: f64,
    low: f64,
    high: f64,
    v: [u32; 4],
}

/// The rows kept, the weight of each, and what counting all of them needs of the deaths.
pub struct Kept {
    /// People counted once in each match and session: what a count's tables grow with.
    pub units: usize,
    pub marks: Marks,
    pub rows: Vec<u32>,
    pub spans: Spans,
}

/// Goes through every row once (twice where speeds are asked) and picks. The bag: `rows`, `weight`, `filled`, `cap`, `pace`.
pub fn keep(src: &dyn Source, p: &KeepPlan, gate: &dyn Gate) -> Result<(Kept, Bag), String> {
    let rows = src.rows();
    if rows > u32::MAX as usize - 1 {
        return Err("too many rows".into());
    }
    let mut stride = Vec::new();
    if p.speeds.is_some() {
        stride = vec![0u32; p.persons];
        let mut r = Reader::new(src);
        let who = r.col("@person")?;
        r.each(gate, |_, n, c| {
            for j in 0..n {
                if let Some(s) = stride.get_mut(c[who].key(j) as usize) {
                    *s += 1;
                }
            }
            Ok(())
        })?;
    }
    let mut pace = vec![Pace { n: 0, at: [0.0; 3], t: 0.0, low: f64::INFINITY, high: f64::NEG_INFINITY, v: [0; 4] }; if p.speeds.is_some() { p.persons } else { 0 }];
    let k = p.speeds.unwrap_or(1.0);

    let mut r = Reader::new(src);
    let (person, time, event) = (r.col("@person")?, r.col("@time")?, r.col(&p.event)?);
    let pos = [r.col("@px")?, r.col("@py")?, r.col("@pz")?];
    let of = r.opt(&p.of)?;
    let aparts = [r.opt(&p.apart)?, r.opt(&p.also)?];
    let session = p.session.then(|| r.col("@session")).transpose()?;
    let life = p.life.then(|| r.col("@lifetime")).transpose()?;
    let raw = p.raw.as_ref().map(|e| r.col(&e.col)).transpose()?;
    let alive = p.alive.as_ref().map(|e| r.col(&e.col)).transpose()?;
    let health = r.opt(&p.health)?;
    let round = p.round.as_ref().map(|e| r.col(&e.col)).transpose()?;
    let gathered = r.opt(&p.gathered)?;
    let filled = p.filled.iter().map(|f| r.col(&f.col)).collect::<Result<Vec<_>, _>>()?;
    let mut parts = p.parts.iter().map(|c| r.col(c)).collect::<Result<Vec<_>, _>>()?;
    if p.team {
        parts.push(r.col("@team")?);
    }
    let width = parts.len();

    let says_death = p.raw.as_ref().is_some_and(|e| e.death.contains(&1));
    let dies = says_death || p.alive.is_some() || p.health.is_some();
    let unsaid = p.alive.is_none() && p.health.is_none() && p.round.is_none() && !p.raw.as_ref().is_some_and(|e| e.revive.contains(&1));
    let said = |s: &Said, c: &Raw, j: usize| match &s.map {
        Some(m) => m.get(c.key(j) as usize).copied().flatten().unwrap_or(f64::NAN),
        None => c.f64_at(j),
    };

    let mut marks = Marks::new(rows);
    let mut spans = Spans::default();
    let mut lives = vec![ALIVE; if dies { p.persons } else { 0 }];
    let mut apart_lives: [Map<(u32, u32), Life>; 2] = Default::default();
    let mut units: Vec<Unit> = Vec::new();
    let mut was: Vec<u32> = Vec::new();
    let mut index: Map<(u64, u32), u32> = Map::default();
    let mut seat: Vec<(u32, u32, u32)> = vec![(0, 0, u32::MAX); p.persons];
    let mut heads: Vec<(u32, u32)> = Vec::new();
    let mut matches: Map<u32, Span> = Map::default();
    let mut walked = 0u64;
    let mut named = vec![0u64; filled.len()];
    let mut waits: Vec<f32> = Vec::new();
    let every = (rows / WAITS).max(1);

    r.each(gate, |start, n, c| {
        let (Raw::Number(px), Raw::Number(py), Raw::Number(pz)) = (&c[pos[0]], &c[pos[1]], &c[pos[2]]) else { return Err("places are numbers".into()) };
        for j in 0..n {
            let row = start + j;
            let r32 = row as u32;
            if let Some(l) = life {
                if row % every == 0 && waits.len() < WAITS {
                    let v = c[l].f64_at(j) as f32;
                    if v >= 0.0 {
                        waits.push(v);
                    }
                }
            }
            let who = c[person].key(j);
            if who as usize >= p.persons {
                marks.set(row);
                heads.push((r32, 1));
                continue;
            }
            let t = c[time].f64_at(j);
            let walk = c[event].key(j) as i32 == p.walk;
            let m = of.map_or(0, |i| c[i].key(j));
            let s = session.map_or(0, |i| c[i].key(j));
            if walk {
                walked += 1;
                for (f, (&i, q)) in filled.iter().zip(&p.filled).enumerate() {
                    named[f] += (q.of(c[i].key(j)) == 1) as u64;
                }
            }

            // The match's ends and edges.
            let xyz = [px[j], py[j], pz[j]];
            let sp = matches.entry(m).or_insert_with(|| Span { first: r32, last: r32, start: t, end: [f64::INFINITY, f64::NEG_INFINITY], ends: [r32; 2], edge: [f32::INFINITY, f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY], at: [r32; 6] });
            sp.last = r32;
            if t < sp.end[0] {
                (sp.end[0], sp.ends[0], sp.start) = (t, r32, t);
            }
            if t > sp.end[1] {
                (sp.end[1], sp.ends[1]) = (t, r32);
            }
            for a in 0..3 {
                if xyz[a] < sp.edge[a] {
                    (sp.edge[a], sp.at[a]) = (xyz[a], r32);
                }
                if xyz[a] > sp.edge[a + 3] {
                    (sp.edge[a + 3], sp.at[a + 3]) = (xyz[a], r32);
                }
            }
            let began = sp.start;

            // The track in this match and session.
            let u = match seat[who as usize] {
                (a, b, u) if u != u32::MAX && a == m && b == s => u,
                _ => {
                    let next = units.len() as u32;
                    let u = *index.entry(((who as u64) << 32 | m as u64, s)).or_insert(next);
                    if u == next {
                        units.push(Unit { last: u32::MAX, head: r32, n: 0, look: i64::MIN, got: u32::MAX });
                        was.resize(was.len() + width, 0);
                    }
                    seat[who as usize] = (m, s, u);
                    u
                }
            } as usize;
            let unit = &mut units[u];
            let born = unit.last == u32::MAX;
            let mut turned = false;
            for (q, &i) in parts.iter().enumerate() {
                let v = c[i].key(j);
                let w = &mut was[u * width + q];
                if born || *w != v {
                    *w = v;
                    turned = !born;
                }
            }
            if turned {
                marks.set(unit.last as usize);
            }
            let mut keep = !walk || born || turned;

            if let Some(g) = gathered {
                if !c[g].f64_at(j).is_nan() {
                    let look = ((t - began) / LOOK).floor() as i64;
                    if look != unit.look && unit.got != u32::MAX {
                        marks.set(unit.got as usize);
                    }
                    (unit.look, unit.got) = (look, r32);
                }
            }

            if dies {
                let e = raw.map(|i| c[i].key(j) as usize);
                let flag = |v: &Vec<u8>| e.is_some_and(|e| v.get(e) == Some(&1));
                let ev = p.raw.as_ref();
                let own = ev.is_none_or(|x| flag(&x.own));
                let mut state = p.alive.as_ref().zip(alive).map_or(f64::NAN, |(a, i)| said(a, &c[i], j));
                if state < 0.0 {
                    state = f64::NAN;
                }
                if let (true, true, Some(h)) = (state.is_nan(), own, health) {
                    state = c[h].f64_at(j);
                }
                let now = Row {
                    t,
                    state,
                    round: p.round.as_ref().zip(round).map_or(f64::NAN, |(a, i)| said(a, &c[i], j)),
                    death: ev.is_some_and(|x| flag(&x.death)),
                    revive: ev.is_some_and(|x| flag(&x.revive)),
                    own,
                };
                let (a, ended) = lives[who as usize].step(&now, unsaid, round.is_some());
                keep |= a;
                if let (None, Some(e)) = (aparts[0], ended) {
                    spans.push((who, 0), e);
                }
                for (w, i) in aparts.iter().enumerate() {
                    if let Some(i) = *i {
                        let apart_lives = &mut apart_lives[w];
                        let key = (who, c[i].key(j));
                        // Only the dead are remembered: most rows are of the living.
                        let had = if apart_lives.is_empty() { None } else { apart_lives.get_mut(&key) };
                        match had {
                            Some(l) => {
                                let (b, ended) = l.step(&now, unsaid, round.is_some());
                                keep |= b;
                                if l.since.is_nan() {
                                    apart_lives.remove(&key);
                                }
                                if let (Some(e), 0) = (ended, w) {
                                    spans.push(key, e);
                                }
                            }
                            None => {
                                let mut l = ALIVE;
                                if l.step(&now, unsaid, round.is_some()).0 {
                                    apart_lives.insert(key, l);
                                    keep = true;
                                }
                            }
                        }
                    }
                }
            }

            if let Some(q) = pace.get_mut(who as usize) {
                let of = (stride[who as usize] / SPEED_STEPS).max(1);
                if q.n == 0 {
                    (q.at, q.t) = (xyz, t);
                } else if q.n % of == 0 && !(t - q.t < SPEED_SPAN) {
                    let d = |a: usize| xyz[a] as f64 - q.at[a] as f64;
                    let v = js::hypot(&[d(0), d(1), d(2)]) / k / (t - q.t);
                    q.v[0] += 1;
                    q.v[1] += (v <= 0.2) as u32;
                    q.v[2] += (v < 12.0) as u32;
                    q.v[3] += (v < 40.0) as u32;
                    let y = xyz[1] as f64 / k;
                    (q.low, q.high) = (js::min(q.low, y), js::max(q.high, y));
                    (q.at, q.t) = (xyz, t);
                }
                q.n += 1;
            }

            if keep {
                marks.set(row);
                if unit.n > 0 {
                    heads.push((unit.head, unit.n));
                }
                (unit.head, unit.n) = (r32, 0);
            }
            unit.n += 1;
            unit.last = r32;
        }
        Ok(())
    })?;

    for u in &units {
        heads.push((u.head, u.n));
        marks.set(u.last as usize);
        if u.got != u32::MAX {
            marks.set(u.got as usize);
        }
    }
    for s in matches.values() {
        for r in [s.first, s.last].into_iter().chain(s.ends).chain(s.at) {
            marks.set(r as usize);
        }
    }
    // Who is dead to the end.
    if aparts[0].is_some() {
        let [first, _] = apart_lives;
        for (key, l) in first {
            spans.push(key, (l.since, f64::INFINITY));
        }
    } else {
        for (who, l) in lives.iter().enumerate().filter(|(_, l)| !l.since.is_nan()) {
            spans.push((who as u32, 0), (l.since, f64::INFINITY));
        }
    }
    let list = marks.rows();
    let mut weight = vec![0u32; list.len()];
    heads.sort_unstable();
    let mut at = 0;
    for (r, n) in heads {
        while list[at] < r {
            at += 1;
        }
        weight[at] += n;
    }
    let mut o = Bag::default();
    o.u32s("rows", &list);
    o.u32s("weight", &weight);
    o.f64s("filled", &named.iter().map(|&n| if walked > 0 { n as f64 / walked as f64 } else { 0.0 }).collect::<Vec<_>>());
    waits.sort_unstable_by(f32::total_cmp);
    o.num("cap", if waits.is_empty() { f64::INFINITY } else { js::max(1.0, waits[waits.len() >> 1] as f64 * 10.0) });
    if p.speeds.is_some() {
        // 1 in the air, 2 on foot, 3 on wheels; 0 where the speed does not say.
        let said: Vec<u8> = pace
            .iter()
            .map(|q| {
                let i = (q.v[0] as f64 * 0.9).floor() as u32;
                if q.v[0] < 8 || q.v[1] > i {
                    0
                } else if q.high - q.low > 400.0 || q.v[3] <= i {
                    1
                } else if q.v[2] > i {
                    2
                } else {
                    3
                }
            })
            .collect();
        o.u8s("pace", &said);
    }
    Ok((Kept { units: units.len(), marks, rows: list, spans }, o))
}

/// Marks the rows that are not what they seem once a unit is dead (`data/deaths.ts` `ghostRowsSteps`).
pub struct Ghosts<'a> {
    spans: &'a Spans,
    person: usize,
    apart: Option<usize>,
    time: usize,
    raw: Option<usize>,
    events: Option<RawEvents>,
    /// Per unit with spans: the one it is in, and the last one whose death was counted.
    state: Vec<(u32, i64)>,
    seat: Vec<(u32, u32)>,
}

impl<'a> Ghosts<'a> {
    pub fn new(spans: &'a Spans, p: &KeepPlan, r: &mut Reader) -> Result<Self, String> {
        Ok(Ghosts {
            spans,
            person: r.col("@person")?,
            apart: r.opt(&p.apart)?,
            time: r.col("@time")?,
            raw: p.raw.as_ref().map(|e| r.col(&e.col)).transpose()?,
            events: p.raw.clone(),
            state: vec![(0, -1); spans.list.len()],
            seat: vec![(0, u32::MAX - 1); p.persons],
        })
    }

    pub fn mark(&mut self, b: &mut Block, c: &[Raw]) {
        const ASK: u32 = u32::MAX - 1;
        const NONE: u32 = u32::MAX;
        if self.spans.list.is_empty() {
            return;
        }
        for j in 0..b.n {
            let who = c[self.person].key(j);
            let Some(seat) = self.seat.get_mut(who as usize) else { continue };
            let m = self.apart.map_or(0, |i| c[i].key(j));
            if seat.1 == ASK || seat.0 != m {
                *seat = (m, self.spans.unit.get(&(who, m)).copied().unwrap_or(NONE));
            }
            if seat.1 == NONE {
                continue;
            }
            let list = &self.spans.list[seat.1 as usize];
            let st = &mut self.state[seat.1 as usize];
            let t = c[self.time].f64_at(j);
            while (st.0 as usize) < list.len() && t >= list[st.0 as usize].1 {
                st.0 += 1;
            }
            let Some(&(from, _)) = list.get(st.0 as usize) else { continue };
            if t < from {
                continue;
            }
            let e = self.raw.map(|i| c[i].key(j) as usize);
            let flag = |v: &Vec<u8>| e.is_some_and(|e| v.get(e) == Some(&1));
            if self.events.as_ref().is_some_and(|x| flag(&x.death)) {
                if st.1 == st.0 as i64 {
                    b.ghost[j] = true;
                } else {
                    st.1 = st.0 as i64;
                }
            } else if t > from + SETTLE && self.events.as_ref().is_none_or(|x| flag(&x.own)) {
                b.ghost[j] = true;
            }
        }
    }
}

/// The values of columns at some rows, in order: the page's few rows. The bag has each column by its name.
pub fn gather(src: &dyn Source, rows: &[u32], names: &[String], gate: &dyn Gate) -> Result<Bag, String> {
    let mut o = Bag::default();
    for (i, name) in names.iter().enumerate() {
        let kind = src.kind(name).ok_or_else(|| missing(name))?;
        let (mut f, mut u) = (Vec::new(), Vec::new());
        let mut rest = rows;
        while !rest.is_empty() {
            if !gate.go() {
                return Err(STOPPED.into());
            }
            let end = (rest[0] as usize / BLOCK + 1) * BLOCK;
            let (here, after) = rest.split_at(rest.partition_point(|&r| (r as usize) < end));
            if kind == Kind::Number {
                src.numbers_at(name, here, &mut f)?;
            } else {
                src.ids_at(name, here, &mut u)?;
            }
            rest = after;
        }
        if kind == Kind::Number {
            o.f32s(name, &f);
        } else {
            o.u32s(name, &u);
        }
        gate.at(i + 1, names.len());
    }
    Ok(o)
}
