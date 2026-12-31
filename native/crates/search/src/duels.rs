//! The rows that say how a fight's two sides stood just before it, and who of the others was near
//! (`src/insights/conditions.ts` `duelStates`, checked again by `validate.ts` `recountDuels` and `recountMates`): picked
//! for the page, which works on them as it would on every row.

use serde::Deserialize;

use crate::js;
use crate::keep::Marks;
use crate::rows::{Gate, Map, Raw, Reader, Source};

/// A row this long before a kill still says where someone was, seconds.
const FRESH: f64 = 6.0;
/// Seconds between the two rows a speed is worked out from, at least.
const APART: f64 = 1.0;
/// A teammate this near counts at least, metres.
const LEAST_NEAR: f64 = 10.0;
/// Rounds of "a row more changes who is near" (one is usual).
const AGAIN: usize = 8;

#[derive(Debug, Clone, Deserialize)]
pub struct DuelPlan {
    /// The match a row is of: a column, or `@session`; none for one match.
    pub of: Option<String>,
    pub event: String,
    /// The category that is plain walking; -1 for none: then every row is a place.
    pub walk: i32,
    pub ahead: Vec<String>,
    pub upm: f64,
    pub team: bool,
    /// Killer, victim, time, match.
    pub duels: Vec<(u32, u32, f64, u32)>,
}

#[derive(Clone, Copy)]
struct At {
    row: u32,
    t: f64,
    p: [f32; 3],
}

const NOWHERE: At = At { row: u32::MAX, t: f64::NEG_INFINITY, p: [f32::NAN; 3] };

impl At {
    fn is(&self) -> bool {
        self.row != u32::MAX
    }
    fn later(&mut self, a: At) {
        if !self.is() || a.t >= self.t {
            *self = a;
        }
    }
    fn to(&self, b: &At, upm: f64) -> f64 {
        let d = |i: usize| self.p[i] as f64 - b.p[i] as f64;
        js::hypot(&[d(0), d(1), d(2)]) / upm
    }
}

/// Each match's fights in time order.
struct Fights {
    of: Map<u32, (Vec<f64>, Vec<u32>)>,
}

/// What a row is to a fight that is not over yet: `(row, fight, side, seconds before)`; side 2 is neither of the two.
struct Seen {
    at: At,
    who: u32,
    fight: usize,
    side: usize,
    back: f64,
    place: bool,
}

impl Fights {
    fn new(p: &DuelPlan) -> Self {
        let mut of: Map<u32, (Vec<f64>, Vec<u32>)> = Map::default();
        let mut order: Vec<u32> = (0..p.duels.len() as u32).collect();
        order.sort_by(|&a, &b| p.duels[a as usize].2.total_cmp(&p.duels[b as usize].2));
        for i in order {
            let d = &p.duels[i as usize];
            let e = of.entry(d.3).or_default();
            e.0.push(d.2);
            e.1.push(i);
        }
        Fights { of }
    }

    /// Every row of the seconds before a fight; `after` hears the rows' time, block by block.
    fn each(&self, src: &dyn Source, p: &DuelPlan, gate: &dyn Gate, mut see: impl FnMut(&Seen, &[Raw], usize), mut after: impl FnMut()) -> Result<(), String> {
        let mut r = Reader::new(src);
        let (who, time, event) = (r.col("@person")?, r.col("@time")?, r.col(&p.event)?);
        let pos = [r.col("@px")?, r.col("@py")?, r.col("@pz")?];
        let of = r.opt(&p.of)?;
        // Read last, so `see` finds them behind the six and the match.
        for a in &p.ahead {
            r.col(a)?;
        }
        r.each(gate, |start, n, c| {
            let (Raw::Number(px), Raw::Number(py), Raw::Number(pz)) = (&c[pos[0]], &c[pos[1]], &c[pos[2]]) else { return Err("places are numbers".into()) };
            let mut last: Option<(u32, Option<&(Vec<f64>, Vec<u32>)>)> = None;
            for j in 0..n {
                let m = of.map_or(0, |i| c[i].key(j));
                let list = match last {
                    Some((k, l)) if k == m => l,
                    _ => self.of.get(&m),
                };
                last = Some((m, list));
                let Some((ts, ids)) = list else { continue };
                let t = c[time].f64_at(j);
                let mut i = ts.partition_point(|&x| x < t);
                if i >= ts.len() || ts[i] > t + FRESH + APART {
                    continue;
                }
                let at = At { row: (start + j) as u32, t, p: [px[j], py[j], pz[j]] };
                let person = c[who].key(j);
                let place = (p.walk < 0 || c[event].key(j) as i32 == p.walk) && at.p != [0.0; 3] && !at.p[0].is_nan();
                while i < ts.len() && ts[i] <= t + FRESH + APART {
                    let fight = ids[i] as usize;
                    let d = &p.duels[fight];
                    let side = if person == d.0 { 0 } else if person == d.1 { 1 } else { 2 };
                    see(&Seen { at, who: person, fight, side, back: ts[i] - t, place }, c, j);
                    i += 1;
                }
            }
            after();
            Ok(())
        })
    }
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_unstable_by(f64::total_cmp);
    if v.is_empty() { 0.0 } else { v[(v.len() - 1) >> 1] }
}

/// The rows the fights need that `kept` has not: marks them there and gives them, in order.
pub fn duels(src: &dyn Source, p: &DuelPlan, kept: &mut Marks, gate: &dyn Gate) -> Result<Vec<u32>, String> {
    let n = p.duels.len();
    let fights = Fights::new(p);
    let upm = if p.upm > 0.0 { p.upm } else { 1.0 };
    let mut late = vec![[NOWHERE; 2]; n];
    let mut ahead = vec![[(f64::NEG_INFINITY, u32::MAX); 2]; n * p.ahead.len()];
    let cols: Vec<usize> = {
        // The places `each` gives the columns of its reader.
        let mut r = Reader::new(src);
        for c in ["@person", "@time", &p.event, "@px", "@py", "@pz"] {
            r.col(c)?;
        }
        r.opt(&p.of)?;
        p.ahead.iter().map(|a| r.col(a)).collect::<Result<_, _>>()?
    };
    fights.each(
        src,
        p,
        gate,
        |s, c, j| {
            if s.back > FRESH || s.side > 1 {
                return;
            }
            if s.place {
                late[s.fight][s.side].later(s.at);
            }
            for (q, &i) in cols.iter().enumerate() {
                let a = &mut ahead[s.fight * cols.len() + q][s.side];
                if !c[i].f64_at(j).is_nan() && s.at.t >= a.0 {
                    *a = (s.at.t, s.at.row);
                }
            }
        },
        || {},
    )?;
    let mut early = vec![[NOWHERE; 2]; n];
    fights.each(
        src,
        p,
        gate,
        |s, _, _| {
            if s.side < 2 && s.place && late[s.fight][s.side].is() && late[s.fight][s.side].t - s.at.t >= APART * 0.95 {
                early[s.fight][s.side].later(s.at);
            }
        },
        || {},
    )?;
    let mut added: Vec<u32> = Vec::new();
    let mut add = |r: u32, kept: &mut Marks| {
        if r != u32::MAX && !kept.has(r as usize) {
            kept.set(r as usize);
            added.push(r);
        }
    };
    for r in late.iter().chain(&early).flatten().map(|a| a.row).chain(ahead.iter().flatten().map(|a| a.1)) {
        add(r, kept);
    }
    if p.team {
        let far: Vec<f64> = late.iter().filter(|l| l[0].is() && l[1].is()).map(|l| l[0].to(&l[1], upm)).filter(|d| !d.is_nan()).collect();
        let near = js::max(LEAST_NEAR, median(far));
        for _ in 0..AGAIN {
            // Of everybody else, the last place of all rows and the last among those kept: where the two do not say the
            // same of who is near, the real one is kept too. A fight is judged once the rows are past it.
            let mut open: Map<usize, Map<u32, (At, At)>> = Map::default();
            let mut more: Vec<u32> = Vec::new();
            let judge = |fight: usize, others: &Map<u32, (At, At)>, more: &mut Vec<u32>| {
                let [a, b] = &late[fight];
                if !a.is() || !b.is() {
                    return;
                }
                let of = |x: &At| if x.is() { (a.to(x, upm) <= near, b.to(x, upm) <= near) } else { (false, false) };
                more.extend(others.values().filter(|(all, few)| all.row != few.row && of(all) != of(few)).map(|(all, _)| all.row));
            };
            let now = std::cell::Cell::new(f64::NEG_INFINITY);
            let open_ref = std::cell::RefCell::new(&mut open);
            let more_ref = std::cell::RefCell::new(&mut more);
            fights.each(
                src,
                p,
                gate,
                |s, _, _| {
                    now.set(s.at.t);
                    if s.back > FRESH || s.side < 2 || !s.place {
                        return;
                    }
                    let mut open = open_ref.borrow_mut();
                    let e = open.entry(s.fight).or_default().entry(s.who).or_insert((NOWHERE, NOWHERE));
                    e.0.later(s.at);
                    if kept.has(s.at.row as usize) {
                        e.1.later(s.at);
                    }
                },
                || {
                    let mut open = open_ref.borrow_mut();
                    let mut more = more_ref.borrow_mut();
                    open.retain(|&f, others| {
                        let over = p.duels[f].2 < now.get();
                        if over {
                            judge(f, others, &mut more);
                        }
                        !over
                    });
                },
            )?;
            for (f, others) in &open {
                judge(*f, others, &mut more);
            }
            if more.is_empty() {
                break;
            }
            for r in more {
                add(r, kept);
            }
        }
    }
    added.sort_unstable();
    Ok(added)
}
