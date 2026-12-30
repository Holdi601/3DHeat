//! The columns a load adds, worked out by the core (FB12-D1): *Event type*,
//! *Player or AI*, *Vehicle class*, *Target class* (src/data/canonical.ts) and
//! the value columns (src/data/cost.ts), for a load the core built.
//!
//! The page decides everything that depends on names and labels - which columns
//! feed what, the taxonomy, the figure catalogue's classes, the cost tables -
//! and sends it as a plan (src/data/derivePlan.ts): per label, or per distinct
//! combination of labels over a few columns, an answer. Here the per-row passes
//! run over every row the core holds: the lookups, a weapon track's first row
//! its launch, a thrown object's flights, one death a destruction
//! (src/data/oneDeath.ts), and the prices, fuel, totals and net; a Tacview
//! recording's unsaid events and its weapons' launchers in `derive_acmi.rs`.
//!
//! Two steps: `inputs` lists the load's category columns and the distinct
//! combinations of the sets the page asks for; `apply` runs the plan and adds
//! the columns to the dataset. Rows are in sorted order here and in load order
//! in the page's build; every pass gives the same answer either way (ties in
//! time keep the load order, and the one pass that needs load order - a victim's
//! first row by name - reads it from the sort). Held to the page's own build
//! by `native/vectors/derive` (tests/derive_vectors.rs).

use std::collections::{HashMap, HashSet};

use anyhow::{anyhow, bail, ensure, Result};
use rayon::prelude::*;
use serde::Deserialize;

use crate::build::{Attr, Col, DeriveSource, MAX_VALUES};
use crate::dataset::{Dataset, View};
use crate::rowmodes::Ids;

pub const EVENT_KINDS: [&str; 24] = [
    "position", "fire", "launch", "hit", "miss", "explosion", "damage", "kill", "death", "destroyed", "crash", "eject", "spawn", "despawn", "takeoff", "landing", "touchdown", "stop", "rearm",
    "capture", "decoy", "message", "other", "nearmiss",
];
pub const ACTORS: [&str; 2] = ["player", "ai"];
pub const VEHICLE_CLASSES: [&str; 17] =
    ["fighter", "attack", "bomber", "otherAir", "helicopter", "tank", "armoured", "spaa", "artillery", "truck", "ship", "submarine", "infantry", "weapon", "decoy", "structure", "other"];
const CANON_EVENT: &str = "Event type";
const CANON_ACTOR: &str = "Player or AI";
const CANON_VEHICLE: &str = "Vehicle class";
const CANON_TARGET: &str = "Target class";
/// `COST_SOURCE`, `COST_SOURCES`.
const COST_SOURCE: &str = "Cost source";
const COST_SOURCES: [&str; 4] = ["none", "table", "class average", "estimate"];
/// `MAX_INTERNED` (src/data/builder.ts): a category column past it is dropped while the page reads.
pub const MAX_INTERNED: usize = 1 << 23;

const POS: i32 = 0;
const FIRE: i32 = 1;
const LAUNCH: i32 = 2;
const HIT: i32 = 3;
const DAMAGE: i32 = 6;
const KILL: i32 = 7;
const DEATH: i32 = 8;
const DESTROYED: i32 = 9;
const CRASH: i32 = 10;
const SPAWN: i32 = 12;
const OTHER: i32 = 22;
const WEAPON: i32 = 13;
/// No value: an unknown row of a derived column.
const NONE: u8 = 255;
/// A label index past a raw column's labels (`undefined` in the page): no kind, and not below 0.
const UNDEF: i32 = 1000;

// ---------------------------------------------------------------- the plan

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ComboTable {
    pub columns: Vec<String>,
    pub combos: Vec<Vec<u32>>,
    pub values: Vec<i32>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EventPlan {
    pub column: String,
    pub kinds: Vec<i32>,
    pub launches: bool,
    pub flight: Option<Vec<bool>>,
    pub repeat: bool,
    pub alive: Option<String>,
    /// A Tacview recording whose events are worked out at load (`derive_acmi::infer`).
    #[serde(default)]
    pub infer: Option<crate::derive_acmi::InferPlan>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CanonPlan {
    pub weapon: Option<ComboTable>,
    pub event: Option<EventPlan>,
    pub actor: Option<ComboTable>,
    /// A weapon's rows take its launcher's player-or-AI (`derive_acmi::give_to_launchers`).
    #[serde(default)]
    pub launchers: bool,
    pub vehicle: Option<ComboTable>,
    pub target: Option<ComboTable>,
}

type Parts = Vec<(String, f64)>;

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FuelPlan {
    pub per_kg: f64,
    pub kg_per_hour: Vec<f64>,
    pub tank_kg: Vec<f64>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EarnPlan {
    pub kill: Option<f64>,
    pub plant: Option<f64>,
    pub defuse: Option<f64>,
    pub round_win: Option<f64>,
    pub round_loss: Option<f64>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Priced {
    pub parts: Parts,
    pub shot: bool,
    #[serde(rename = "use")]
    pub use_: bool,
    pub reward: Option<f64>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LabelPrices {
    pub column: String,
    pub prices: Vec<i32>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Munition {
    pub column: String,
    /// Per label: false (no munition word), null or the price.
    pub values: Vec<serde_json::Value>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RawEvent {
    pub column: String,
    pub kinds: Vec<i32>,
    pub earn: Vec<u8>,
}

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Nums {
    pub damage: Option<String>,
    pub fuel: Option<String>,
    pub throttle: Option<String>,
    pub burner: Option<String>,
    pub equip: Option<String>,
    pub cash: Option<String>,
    pub amount: Option<String>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ByName {
    pub column: String,
    pub r#match: Vec<i32>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Victim {
    pub column: String,
    pub by_name: Option<ByName>,
    pub person: Option<Vec<i32>>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Resource {
    pub column: String,
    pub res: Vec<String>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileCol {
    pub name: String,
    pub flow: String,
    pub kind: Option<String>,
    pub currency: String,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OwnCanonCol {
    pub column: String,
    pub kinds: Vec<i32>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OwnCanon {
    pub event: Option<OwnCanonCol>,
    pub vehicle: Option<OwnCanonCol>,
    pub target: Option<OwnCanonCol>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ValuePlan {
    pub currency: String,
    pub def: String,
    pub real_world: bool,
    pub spawn_is_spent: bool,
    pub class_avg: Vec<Option<Parts>>,
    pub shot_by_class: Vec<Option<f64>>,
    pub fuel: Option<FuelPlan>,
    pub earn: EarnPlan,
    pub priced: Vec<Priced>,
    pub own: Vec<LabelPrices>,
    pub weapon: Vec<LabelPrices>,
    pub target: Vec<LabelPrices>,
    pub munition: Vec<Munition>,
    pub raw_event: Option<RawEvent>,
    pub nums: Nums,
    pub victim: Option<Victim>,
    pub resource: Option<Resource>,
    pub gather_default: String,
    pub table_wanted: bool,
    pub skip_earn: Vec<String>,
    pub multi: bool,
    pub resources: Vec<String>,
    pub weights: HashMap<String, f64>,
    pub file_cols: Vec<FileCol>,
    pub existing: Vec<String>,
    pub canon: Option<OwnCanon>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub canonical: Option<CanonPlan>,
    pub value: Option<ValuePlan>,
}

// ---------------------------------------------------------------- the columns

/// A category column: its rows and how many labels it has.
#[derive(Clone, Copy)]
pub(crate) struct Cat<'a> {
    /// 32-bit ids, or 16 (the core narrows every kept category column, FB12-D1).
    pub(crate) data: Ids<'a>,
    pub(crate) labels: usize,
}

struct Cols<'a> {
    n: usize,
    cats: HashMap<&'a str, Cat<'a>>,
    nums: HashMap<&'a str, &'a [f32]>,
    time: Option<&'a [f32]>,
    person: Option<&'a [u32]>,
    session: Option<&'a [u32]>,
    order: Option<&'a [u32]>,
    /// `@px`, `@py`, `@pz`.
    pos: Option<[&'a [f32]; 3]>,
}

impl<'a> Cols<'a> {
    fn cat(&self, name: &str) -> Result<Cat<'a>> {
        self.cats.get(name).copied().ok_or_else(|| anyhow!("no category column {name}"))
    }
    fn num(&self, name: &Option<String>) -> Result<Option<&'a [f32]>> {
        match name {
            None => Ok(None),
            Some(n) => self.nums.get(n.as_str()).copied().map(Some).ok_or_else(|| anyhow!("no numeric column {n}")),
        }
    }
}

/// Runs `f` over the dataset's columns and the derive build's own (held columns, order).
fn with_cols<R>(ds: &Dataset, src: &DeriveSource, f: impl FnOnce(&Cols) -> Result<R>) -> Result<R> {
    let held: HashMap<&str, &[u32]> = src.held.iter().map(|(n, v)| (n.as_str(), &v[..])).collect();
    let kept: Vec<&str> = src.cats.iter().map(|(n, _)| n.as_str()).filter(|n| !held.contains_key(n)).collect();
    let mut names: Vec<&str> = vec!["@time", "@person", "@session"];
    names.extend(kept.iter().copied());
    names.extend(src.nums.iter().map(|s| s.as_str()));
    let at_pos = names.len();
    names.extend(["@px", "@py", "@pz"]);
    ds.with_views(&names, |views| {
        let at = |i: usize| views[i];
        fn u32s<'v>(v: Option<View<'v>>) -> Option<&'v [u32]> {
            match v {
                Some(View::U32(x)) => Some(x),
                _ => None,
            }
        }
        fn f32s<'v>(v: Option<View<'v>>) -> Option<&'v [f32]> {
            match v {
                Some(View::F32(x)) => Some(x),
                _ => None,
            }
        }
        let mut cats = HashMap::new();
        for (name, labels) in &src.cats {
            if labels.len() > MAX_INTERNED {
                continue;
            }
            let data = match held.get(name.as_str()) {
                Some(d) => Some(Ids::U32(d)),
                None => kept.iter().position(|k| k == name).and_then(|i| Ids::of(at(3 + i))),
            };
            if let Some(data) = data {
                cats.insert(name.as_str(), Cat { data, labels: labels.len() });
            }
        }
        let mut nums = HashMap::new();
        for (i, name) in src.nums.iter().enumerate() {
            if let Some(d) = f32s(at(3 + kept.len() + i)) {
                nums.insert(name.as_str(), d);
            }
        }
        let pos = match (f32s(at(at_pos)), f32s(at(at_pos + 1)), f32s(at(at_pos + 2))) {
            (Some(x), Some(y), Some(z)) => Some([x, y, z]),
            _ => None,
        };
        let cols = Cols { n: ds.rows, cats, nums, time: f32s(at(0)), person: u32s(at(1)), session: u32s(at(2)), order: if src.order_in_dataset { ds.order() } else { src.order.as_deref() }, pos };
        f(&cols)
    })
}

// ---------------------------------------------------------------- step 1: inputs

/// What the page makes its plan of: every category column with its labels, and the distinct label
/// combinations of each set it asks for (indices; past a column's last label is its label count).
pub struct Inputs {
    pub cats: Vec<(String, Vec<String>)>,
    pub combos: Vec<Vec<Vec<u32>>>,
}

/// The radix of each column of a set (labels + 1), and their place values.
fn radix(cols: &[Cat]) -> Result<(Vec<u64>, Vec<u64>)> {
    let mut mult = Vec::with_capacity(cols.len());
    let mut span: u64 = 1;
    let radix: Vec<u64> = cols.iter().map(|c| c.labels as u64 + 1).collect();
    for &r in &radix {
        mult.push(span);
        span = span.checked_mul(r).filter(|&s| s <= 1u64 << 52).ok_or_else(|| anyhow!("too many label combinations"))?;
    }
    Ok((radix, mult))
}

#[inline]
fn key_of(cols: &[Cat], mult: &[u64], r: usize) -> u64 {
    let mut k = 0u64;
    for (c, &m) in cols.iter().zip(mult) {
        k += (c.data.at(r).min(c.labels as u32)) as u64 * m;
    }
    k
}

fn distinct(cols: &[Cat], n: usize) -> Result<Vec<Vec<u32>>> {
    let (radix, mult) = radix(cols)?;
    let keys = (0..n)
        .into_par_iter()
        .with_min_len(1 << 16)
        .fold(HashSet::<u64>::new, |mut s, r| {
            s.insert(key_of(cols, &mult, r));
            s
        })
        .reduce(HashSet::new, |mut a, b| {
            if a.len() < b.len() {
                return b.into_iter().chain(a).collect();
            }
            a.extend(b);
            a
        });
    let mut keys: Vec<u64> = keys.into_iter().collect();
    keys.sort_unstable();
    Ok(keys.into_iter().map(|k| radix.iter().zip(&mult).map(|(&r, &m)| ((k / m) % r) as u32).collect()).collect())
}

pub fn inputs(ds: &Dataset, sets: &[Vec<String>]) -> Result<Inputs> {
    ds.with_derive(|src| {
        let src = src.ok_or_else(|| anyhow!("the dataset was not built for derived columns"))?;
        with_cols(ds, src, |c| {
            let mut combos = Vec::with_capacity(sets.len());
            for set in sets {
                let cols: Vec<Cat> = set.iter().map(|n| c.cat(n)).collect::<Result<_>>()?;
                combos.push(distinct(&cols, c.n)?);
            }
            let cats = src.cats.iter().filter(|(_, l)| l.len() <= MAX_INTERNED).cloned().collect();
            Ok(Inputs { cats, combos })
        })
    })
}

// ---------------------------------------------------------------- step 2: apply

/// A column the plan added, as the page is told of it (`BuiltAttr`).
pub struct Added {
    pub name: String,
    pub numeric: bool,
    pub min: f64,
    pub max: f64,
    pub categories: Vec<String>,
}

/// Each row's answer by its combination (`perRow`): the taxonomy index, or `NONE`.
fn per_row(c: &Cols, t: &ComboTable) -> Result<Vec<u8>> {
    let cols: Vec<Cat> = t.columns.iter().map(|n| c.cat(n)).collect::<Result<_>>()?;
    let (_, mult) = radix(&cols)?;
    ensure!(t.combos.len() == t.values.len(), "a table of {} combinations and {} answers", t.combos.len(), t.values.len());
    let mut map: HashMap<u64, u8> = HashMap::with_capacity(t.combos.len());
    for (k, &v) in t.combos.iter().zip(&t.values) {
        ensure!(k.len() == cols.len(), "a combination of {} columns for {}", k.len(), cols.len());
        let key: u64 = k.iter().zip(&cols).zip(&mult).map(|((&i, c), &m)| (i.min(c.labels as u32)) as u64 * m).sum();
        map.insert(key, if v < 0 { NONE } else { v as u8 });
    }
    let mut out = vec![0u8; c.n];
    out.par_chunks_mut(1 << 16).enumerate().try_for_each(|(k, o)| -> Result<()> {
        let mut last = (u64::MAX, 0u8);
        for (j, d) in o.iter_mut().enumerate() {
            let key = key_of(&cols, &mult, k * (1 << 16) + j);
            if key != last.0 {
                last = (key, *map.get(&key).ok_or_else(|| anyhow!("the plan misses a combination of {:?}", t.columns))?);
            }
            *d = last.1;
        }
        Ok(())
    })?;
    Ok(out)
}

/// `column` of canonical.ts: the values that occur, in the taxonomy's order, an unknown row's '' last.
fn category(name: &str, data: &[u8], labels: &[&str]) -> (Attr, Added) {
    let mut count = vec![0usize; labels.len() + 1];
    for &v in data {
        count[if v == NONE { labels.len() } else { v as usize }] += 1;
    }
    let mut remap = vec![0u32; labels.len() + 1];
    let mut cats = Vec::new();
    for i in 0..=labels.len() {
        if count[i] > 0 {
            remap[i] = cats.len() as u32;
            cats.push(if i < labels.len() { labels[i].to_owned() } else { String::new() });
        }
    }
    let out: Vec<u32> = data.par_iter().map(|&v| remap[if v == NONE { labels.len() } else { v as usize }]).collect();
    let max = cats.len().saturating_sub(1) as f64;
    (Attr { name: name.to_owned(), data: Col::U32(out), categories: Some(cats.clone()), min: 0.0, max }, Added { name: name.to_owned(), numeric: false, min: 0.0, max, categories: cats })
}

/// A track (canonical.ts): a person within a session, as the page's float.
pub(crate) struct Tracks<'a> {
    person: Option<&'a [u32]>,
    session: Option<&'a [u32]>,
    sessions: f64,
}

impl Tracks<'_> {
    #[inline]
    pub(crate) fn of(&self, r: usize) -> f64 {
        self.person.map_or(0.0, |p| p[r] as f64) * self.sessions + self.session.map_or(0.0, |s| s[r] as f64)
    }
}

/// The derived taxonomy columns, before they become categories: the value columns read them.
#[derive(Default)]
struct Canon {
    event: Option<Vec<u8>>,
    vehicle: Option<Vec<u8>>,
    target: Option<Vec<u8>>,
}

fn canonical(c: &Cols, p: &CanonPlan, out: &mut Vec<(Attr, Added)>) -> Result<Canon> {
    let n = c.n;
    let mut canon = Canon::default();
    let sessions = c.session.map_or(1.0, |s| s.par_iter().map(|&v| v as f64 + 1.0).reduce(|| 1.0, f64::max));
    let tracks = Tracks { person: c.person, session: c.session, sessions };
    let weapon = match &p.weapon {
        Some(t) => Some(per_row(c, t)?),
        None => None,
    };

    if let Some(e) = &p.event {
        let ev = c.cat(&e.column)?;
        let kinds: Vec<u8> = (0..=ev.labels).map(|i| e.kinds.get(i).map_or(POS as u8, |&k| k as u8)).collect();
        let mut data: Vec<u8> = (0..ev.data.len()).into_par_iter().map(|r| kinds[(ev.data.at(r) as usize).min(ev.labels)]).collect();
        // A weapon track's first row is its launch, where the source logs none.
        if e.launches {
            if let (Some(w), Some(_), Some(_)) = (&weapon, c.time, c.person) {
                let mut seen = HashSet::new();
                for r in 0..n {
                    if w[r] == 0 && seen.insert(tracks.of(r).to_bits()) && data[r] == POS as u8 {
                        data[r] = LAUNCH as u8;
                    }
                }
            }
        }
        // A thrown object's flights: each one's first sample.
        if let Some(fl) = &e.flight {
            let is = |r: usize| fl.get(ev.data.at(r) as usize).copied().unwrap_or(false);
            match c.time {
                None => {
                    if let Some(r) = (0..n).find(|&r| is(r)) {
                        data[r] = LAUNCH as u8;
                    }
                }
                Some(time) => {
                    let mut rows: Vec<(f64, u32)> = (0..n).filter(|&r| is(r)).map(|r| (tracks.of(r), r as u32)).collect();
                    rows.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                    for i in 0..rows.len() {
                        let (k, r) = rows[i];
                        let new = i == 0 || rows[i - 1].0 != k || time[r as usize] as f64 - time[rows[i - 1].1 as usize] as f64 > 1.0;
                        if new {
                            data[r as usize] = LAUNCH as u8;
                        }
                    }
                }
            }
        }
        // A Tacview recording converted before its events were worked out: found here (`inferAcmiEvents`).
        if let Some(ip) = &e.infer {
            if let (Some(time), Some(_)) = (c.time, c.person) {
                let ty = c.cat(&ip.r#type)?;
                let pos = c.pos.ok_or_else(|| anyhow!("no positions for the Tacview events"))?;
                crate::derive_acmi::infer(ip, ev, ty, time, pos, &tracks, &mut data);
            }
        }
        // One death a destruction (`repeatDeaths`).
        if e.repeat {
            if let (Some(time), Some(_)) = (c.time, c.person) {
                let alive = c.num(&e.alive)?;
                repeat_deaths(n, time, alive, &tracks, &mut data);
            }
        }
        let first = data.first().copied();
        if data.par_iter().any(|&v| Some(v) != first) {
            out.push(category(CANON_EVENT, &data, &EVENT_KINDS));
        }
        canon.event = Some(data);
    }
    if let Some(t) = &p.actor {
        let mut data = per_row(c, t)?;
        // A Tacview weapon names no pilot: it is its launcher's (`giveToLaunchers`).
        if p.launchers {
            if let (Some(w), Some(time), Some(_)) = (&weapon, c.time, c.person) {
                let pos = c.pos.ok_or_else(|| anyhow!("no positions for the weapons' launchers"))?;
                crate::derive_acmi::give_to_launchers(time, pos, c.session, c.order, w, &tracks, &mut data, NONE);
            }
        }
        if data.par_iter().any(|&v| v != NONE) {
            out.push(category(CANON_ACTOR, &data, &ACTORS));
        }
    }
    if let Some(t) = &p.vehicle {
        let data = per_row(c, t)?;
        if data.par_iter().any(|&v| v != NONE) {
            out.push(category(CANON_VEHICLE, &data, &VEHICLE_CLASSES));
            canon.vehicle = Some(data);
        }
    }
    if let Some(t) = &p.target {
        let data = per_row(c, t)?;
        if data.par_iter().any(|&v| v != NONE) {
            out.push(category(CANON_TARGET, &data, &VEHICLE_CLASSES));
            canon.target = Some(data);
        }
    }
    // The event column counts for the value columns only where it was added.
    if !out.iter().any(|(a, _)| a.name == CANON_EVENT) {
        canon.event = None;
    }
    Ok(canon)
}

/// `SETTLE`, `REVIVE_GAP` (src/data/oneDeath.ts).
const SETTLE: f64 = 0.1;
const REVIVE_GAP: f64 = 5.0;

/// `repeatDeaths`: a death row of a track already dead becomes `other`. Rows are in time order.
fn repeat_deaths(n: usize, time: &[f32], alive: Option<&[f32]>, tracks: &Tracks, data: &mut [u8]) {
    let is_death = |k: u8| matches!(k as i32, DEATH | DESTROYED | CRASH);
    let mut by_track: HashMap<u64, Vec<u32>> = HashMap::new();
    for r in 0..n {
        if is_death(data[r]) {
            by_track.entry(tracks.of(r).to_bits()).or_default().push(r as u32);
        }
    }
    by_track.retain(|_, l| l.len() > 1);
    if by_track.is_empty() {
        return;
    }
    let mut life: HashMap<u64, Vec<f64>> = by_track.iter().map(|(&k, l)| (k, vec![f64::NEG_INFINITY; l.len()])).collect();
    for r in 0..n {
        if is_death(data[r]) {
            continue;
        }
        let k = tracks.of(r).to_bits();
        let Some(lb) = life.get_mut(&k) else { continue };
        let gap = if data[r] as i32 == SPAWN {
            0.0
        } else if let Some(a) = alive {
            if a[r] > 0.0 {
                SETTLE
            } else {
                -1.0
            }
        } else if data[r] as i32 == POS {
            REVIVE_GAP
        } else {
            -1.0
        };
        if gap < 0.0 {
            continue;
        }
        let t = time[r] as f64;
        let l = &by_track[&k];
        let lo = l.partition_point(|&d| time[d as usize] as f64 <= t);
        if lo == 0 || lo >= l.len() {
            continue;
        }
        if t >= time[l[lo - 1] as usize] as f64 + gap && t > lb[lo] {
            lb[lo] = t;
        }
    }
    for (k, l) in &by_track {
        let lb = &life[k];
        let mut dead = false;
        for j in 0..l.len() {
            if j > 0 && lb[j] > f64::NEG_INFINITY {
                dead = false;
            }
            if dead {
                data[l[j] as usize] = OTHER as u8;
            } else {
                dead = true;
            }
        }
    }
}

// ---------------------------------------------------------------- value columns

/// `parseValueColumn` (src/data/costs/columns.ts): flow, kind, currency.
pub fn parse_value_column(name: &str) -> Option<(String, Option<String>, String)> {
    let t = name.trim();
    let lower = t.to_ascii_lowercase();
    let (flow, rest) = ["cost_", "earn_", "net_"].iter().find_map(|p| lower.strip_prefix(p).map(|r| (p.trim_end_matches('_'), r)))?;
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_') || !t.is_ascii() {
        return None;
    }
    let parts: Vec<&str> = rest.split('_').collect();
    if parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    const KINDS: [&str; 7] = ["fired", "spent", "lost", "destroyed", "damage", "fuel", "total"];
    if parts.len() == 1 {
        if flow == "cost" && KINDS.contains(&parts[0]) {
            return Some((flow.into(), Some(parts[0].into()), "units".into()));
        }
        return if flow == "cost" { None } else { Some((flow.into(), None, parts[0].into())) };
    }
    if parts.len() != 2 || flow == "net" {
        return None;
    }
    if flow == "cost" && !KINDS.contains(&parts[0]) {
        return None;
    }
    Some((flow.into(), Some(parts[0].into()), parts[1].into()))
}

/// A price as (resource id, amount) pairs.
type IParts = Vec<(usize, f64)>;

struct Res {
    names: Vec<String>,
    ids: HashMap<String, usize>,
}

impl Res {
    fn id(&mut self, s: &str) -> usize {
        if let Some(&i) = self.ids.get(s) {
            return i;
        }
        self.names.push(s.to_owned());
        self.ids.insert(s.to_owned(), self.names.len() - 1);
        self.names.len() - 1
    }
    fn parts(&mut self, p: &Parts) -> IParts {
        p.iter().map(|(r, v)| (self.id(r), *v)).collect()
    }
}

/// Per-track state of `priceRows`.
#[derive(Clone, Copy)]
struct Track {
    t: f64,
    fuel: f32,
    equip: f32,
    cash: f32,
    death: f64,
}

const FRESH: Track = Track { t: f64::NAN, fuel: f32::NAN, equip: f32::NAN, cash: f32::NAN, death: f64::NEG_INFINITY };

/// `trackOf`: a person within a session, in an array where they fit, else a map.
struct TrackTable {
    s: u64,
    direct: Vec<Track>,
    map: HashMap<u64, Track>,
}

impl TrackTable {
    fn new(p: u64, s: u64) -> Self {
        let direct = p.saturating_mul(s) <= 1 << 22;
        TrackTable { s, direct: if direct { vec![FRESH; (p * s) as usize] } else { Vec::new() }, map: HashMap::new() }
    }
    #[inline]
    fn key(&self, p: u32, s: u32) -> u64 {
        p as u64 * self.s + s as u64
    }
    #[inline]
    fn get(&mut self, k: u64) -> &mut Track {
        if (k as usize) < self.direct.len() {
            &mut self.direct[k as usize]
        } else {
            self.map.entry(k).or_insert(FRESH)
        }
    }
    #[inline]
    fn peek(&self, k: u64) -> Track {
        if (k as usize) < self.direct.len() {
            self.direct[k as usize]
        } else {
            self.map.get(&k).copied().unwrap_or(FRESH)
        }
    }
}

fn max_plus1(a: &[u32]) -> u64 {
    a.par_iter().filter(|&&v| v != u32::MAX).map(|&v| v as u64 + 1).max().unwrap_or(0).max(1)
}

const SRC_TABLE: u8 = 1;
const SRC_CLASS: u8 = 2;
const SRC_EST: u8 = 3;
/// `FUEL_GAP`, `DEATH_DEDUP` (cost.ts).
const FUEL_GAP: f64 = 30.0;
const DEATH_DEDUP: f64 = 2.0;

struct PriceCols {
    /// (flow is earn, kind, resource, rows)
    cols: Vec<(bool, String, usize, Vec<f32>)>,
    at: HashMap<(bool, String, usize), usize>,
    skip_earn: HashSet<String>,
    n: usize,
}

impl PriceCols {
    #[inline]
    fn add(&mut self, earn: bool, kind: &str, r: usize, parts: &[(usize, f64)], scale: f64) {
        if earn && self.skip_earn.contains(kind) {
            return;
        }
        for &(res, v) in parts {
            let x = v * scale;
            if !(x != 0.0 && x.is_finite()) {
                continue;
            }
            let i = match self.at.get(&(earn, kind.to_owned(), res)) {
                Some(&i) => i,
                None => {
                    self.cols.push((earn, kind.to_owned(), res, vec![0f32; self.n]));
                    self.at.insert((earn, kind.to_owned(), res), self.cols.len() - 1);
                    self.cols.len() - 1
                }
            };
            let d = &mut self.cols[i].3[r];
            *d = (*d as f64 + x) as f32;
        }
    }
}

/// `priceRows` and the rest of `valueColumns`.
fn values(c: &Cols, v: &ValuePlan, canon: &Canon, out: &mut Vec<(Attr, Added)>) -> Result<()> {
    let n = c.n;
    let mut res = Res { names: Vec::new(), ids: HashMap::new() };
    let def = res.id(&v.def);
    let existing: HashSet<&str> = v.existing.iter().map(|s| s.as_str()).collect();

    // ---- priceRows
    let mut derived: Vec<(bool, String, usize, Vec<f32>)> = Vec::new();
    let mut source: Option<Vec<u32>> = None;
    if v.table_wanted {
        let priced: Vec<(IParts, bool, bool, Option<f64>)> = v.priced.iter().map(|p| (res.parts(&p.parts), p.shot, p.use_, p.reward)).collect();
        fn lp<'a>(c: &Cols<'a>, l: &'a [LabelPrices]) -> Result<Vec<(Cat<'a>, &'a [i32])>> {
            l.iter().map(|x| Ok((c.cat(&x.column)?, &x.prices[..]))).collect()
        }
        let own = lp(c, &v.own)?;
        let weapon = lp(c, &v.weapon)?;
        let target = lp(c, &v.target)?;
        let first = |ls: &[(Cat, &[i32])], r: usize| -> Option<usize> {
            for (col, prices) in ls {
                if let Some(&i) = prices.get(col.data.at(r) as usize) {
                    if i >= 0 {
                        return Some(i as usize);
                    }
                }
            }
            None
        };
        // Per munition column and label: None (no word), Some(None) (no price), Some(Some(price)).
        let munition: Vec<(Cat, Vec<Option<Option<f64>>>)> = v
            .munition
            .iter()
            .map(|m| {
                let vals = m.values.iter().map(|x| if x == &serde_json::Value::Bool(false) { None } else { Some(x.as_f64()) }).collect();
                Ok((c.cat(&m.column)?, vals))
            })
            .collect::<Result<_>>()?;
        let munition_of = |r: usize| -> Option<f64> {
            for (col, vals) in &munition {
                if let Some(Some(p)) = vals.get(col.data.at(r) as usize) {
                    return *p;
                }
            }
            None
        };
        let class_avg: Vec<Option<IParts>> = v.class_avg.iter().map(|p| p.as_ref().map(|p| res.parts(p))).collect();
        let class_price = |k: i32| -> Option<&IParts> { if k >= 0 { class_avg.get(k as usize).and_then(|p| p.as_ref()) } else { None } };
        let damage = c.num(&v.nums.damage)?;
        let fuel = c.num(&v.nums.fuel)?;
        let throttle = c.num(&v.nums.throttle)?;
        let burner = c.num(&v.nums.burner)?;
        let equip = c.num(&v.nums.equip)?;
        let cash = c.num(&v.nums.cash)?;
        let amount = c.num(&v.nums.amount)?;

        // The event kind per row: the source's own canonical column, the derived one, or the raw one.
        let raw = match &v.raw_event {
            Some(e) => Some((c.cat(&e.column)?, e)),
            None => None,
        };
        let raw_kind = |r: usize| -> i32 { raw.as_ref().map_or(UNDEF, |(col, e)| e.kinds.get(col.data.at(r) as usize).copied().unwrap_or(UNDEF)) };
        let own_canon = |pick: fn(&OwnCanon) -> &Option<OwnCanonCol>| -> Result<Option<(Cat, &[i32])>> {
            match v.canon.as_ref().and_then(|o| pick(o).as_ref()) {
                Some(col) => Ok(Some((c.cat(&col.column)?, &col.kinds[..]))),
                None => Ok(None),
            }
        };
        let ev_own = own_canon(|o| &o.event)?;
        let veh_own = own_canon(|o| &o.vehicle)?;
        let tgt_own = own_canon(|o| &o.target)?;
        let has_own = v.canon.is_some();
        let ek_of = |r: usize| -> i32 {
            if let Some((col, kinds)) = &ev_own {
                return kinds.get(col.data.at(r) as usize).copied().unwrap_or(UNDEF);
            }
            if !has_own {
                if let Some(e) = &canon.event {
                    return e[r] as i32;
                }
            }
            if raw.is_some() {
                raw_kind(r)
            } else {
                -1
            }
        };
        let class_of = |own: &Option<(Cat, &[i32])>, derived: &Option<Vec<u8>>, r: usize| -> i32 {
            if let Some((col, kinds)) = own {
                return kinds.get(col.data.at(r) as usize).copied().unwrap_or(UNDEF);
            }
            if has_own {
                return -1;
            }
            match derived {
                Some(d) if d[r] != NONE => d[r] as i32,
                _ => -1,
            }
        };
        let raw_launches = raw.as_ref().is_some_and(|(col, e)| (0..col.data.len()).into_par_iter().any(|r| e.kinds.get(col.data.at(r) as usize) == Some(&LAUNCH)));

        // Tracks: a person within a session.
        let s = c.session.map_or(1, max_plus1);
        let p = c.person.map_or(1, max_plus1);
        let mut tracks = TrackTable::new(p, s);
        // A victim named by player: their track, for the equipment they carried.
        let victim: Option<(Cat, Vec<i32>)> = match (&v.victim, c.person) {
            (Some(vc), Some(person)) if equip.is_some() => {
                let col = c.cat(&vc.column)?;
                let to_person: Vec<i32> = match (&vc.by_name, &vc.person) {
                    (Some(b), _) => {
                        let names = c.cat(&b.column)?;
                        // Each name's person at its first row in the load's order.
                        let mut first: Vec<(u32, u32)> = vec![(u32::MAX, 0); names.labels];
                        for i in 0..n {
                            let li = names.data.at(i) as usize;
                            if li < names.labels {
                                let load = c.order.map_or(i as u32, |o| o[i]);
                                if load < first[li].0 || first[li].0 == u32::MAX {
                                    first[li] = (load, person[i]);
                                }
                            }
                        }
                        b.r#match.iter().map(|&m| if m >= 0 && first[m as usize].0 != u32::MAX { first[m as usize].1 as i32 } else { -1 }).collect()
                    }
                    (None, Some(pp)) => pp.clone(),
                    (None, None) => Vec::new(),
                };
                Some((col, to_person))
            }
            _ => None,
        };
        let resource = match &v.resource {
            Some(rc) => Some((c.cat(&rc.column)?, rc.res.iter().map(|x| res.id(x)).collect::<Vec<_>>())),
            None => None,
        };
        let gather_default = res.id(&v.gather_default);
        let fuel_fraction = fuel.is_some_and(|f| {
            let max = f.par_iter().copied().filter(|x| !x.is_nan()).fold(|| 0f32, f32::max).reduce(|| 0f32, f32::max);
            max > 0.0 && max <= 1.5
        });
        let earn = &v.earn;
        let as_parts = |x: f64| -> IParts { vec![(def, x)] };
        let mut pc = PriceCols { cols: Vec::new(), at: HashMap::new(), skip_earn: v.skip_earn.iter().cloned().collect(), n };
        let mut src = vec![0u8; n];
        let flag = |src: &mut [u8], r: usize, s: u8| {
            if src[r] == 0 || s > src[r] {
                src[r] = s;
            }
        };

        for r in 0..n {
            let pr = c.person.map_or(0, |x| x[r]);
            let sr = c.session.map_or(0, |x| x[r]);
            let tr = tracks.key(pr, sr);
            let t = c.time.map_or(f64::NAN, |x| x[r] as f64);
            let ek = ek_of(r);
            let k = class_of(&veh_own, &canon.vehicle, r);
            {
                let st = tracks.get(tr);
                if let Some(e) = equip {
                    if !e[r].is_nan() {
                        st.equip = e[r];
                    }
                }
                if let Some(cs) = cash {
                    let x = cs[r];
                    if !x.is_nan() {
                        let was = st.cash;
                        st.cash = x;
                        if !was.is_nan() && x > was {
                            pc.add(false, "spent", r, &as_parts(x as f64 - was as f64), 1.0);
                            flag(&mut src, r, SRC_TABLE);
                        }
                    }
                }
            }
            // Fuel along the track.
            if let Some(ft) = &v.fuel {
                if k >= 0 && (ek == POS || ek < 0) {
                    let ku = k as usize;
                    let f = fuel.map_or(f32::NAN, |x| x[r]);
                    let mut kg = 0f64;
                    let st = tracks.get(tr);
                    if !f.is_nan() {
                        let was = st.fuel;
                        if !was.is_nan() && was > f {
                            kg = (was as f64 - f as f64) * if fuel_fraction { ft.tank_kg.get(ku).copied().unwrap_or(0.0) } else { 1.0 };
                        }
                        st.fuel = f;
                    } else if !t.is_nan() {
                        let was = st.t;
                        let rate = ft.kg_per_hour.get(ku).copied().unwrap_or(0.0);
                        if rate > 0.0 && !was.is_nan() && t > was {
                            let mut factor = 1.0;
                            if let Some(th) = throttle {
                                let x = th[r] as f64;
                                if !x.is_nan() {
                                    factor = 0.3 + 0.9 * x.max(0.0).min(1.0);
                                }
                            }
                            if burner.is_some_and(|b| b[r] > 0.0) {
                                factor *= 3.0;
                            }
                            kg = (rate / 3600.0) * FUEL_GAP.min(t - was) * factor;
                            if kg > 0.0 {
                                flag(&mut src, r, SRC_EST);
                            }
                        }
                    }
                    if kg > 0.0 {
                        pc.add(false, "fuel", r, &as_parts(kg * ft.per_kg), 1.0);
                    }
                }
            }
            if !t.is_nan() {
                tracks.get(tr).t = t;
            }

            let own_value = |r: usize, k: i32| -> Option<(IParts, u8)> {
                if let Some(o) = first(&own, r) {
                    if !priced[o].1 {
                        return Some((priced[o].0.clone(), SRC_TABLE));
                    }
                }
                class_price(k).map(|p| (p.clone(), SRC_CLASS))
            };
            let victim_value = |tracks: &TrackTable, r: usize, own_is_victim: bool| -> Option<(IParts, u8)> {
                if let Some(tv) = first(&target, r) {
                    if !priced[tv].1 {
                        return Some((priced[tv].0.clone(), SRC_TABLE));
                    }
                }
                if let Some((col, to_person)) = &victim {
                    if let Some(&vp) = to_person.get(col.data.at(r) as usize) {
                        if vp >= 0 {
                            let st = tracks.peek(tracks.key(vp as u32, c.session.map_or(0, |x| x[r])));
                            if !st.equip.is_nan() {
                                return Some((as_parts(st.equip as f64), SRC_TABLE));
                            }
                        }
                    }
                }
                let tk = class_of(&tgt_own, &canon.target, r);
                if let Some(p) = class_price(tk) {
                    return Some((p.clone(), SRC_CLASS));
                }
                if own_is_victim {
                    if let Some(o) = own_value(r, class_of(&veh_own, &canon.vehicle, r)) {
                        return Some(o);
                    }
                }
                match class_price(VEHICLE_CLASSES.iter().position(|&x| x == "infantry").unwrap() as i32) {
                    Some(p) if !v.real_world => Some((p.clone(), SRC_CLASS)),
                    _ => None,
                }
            };

            if !(ek < 0 || ek == POS) {
                if ek == FIRE || ek == LAUNCH {
                    let inferred = ek == LAUNCH && raw_launches && raw.is_some() && raw_kind(r) != LAUNCH;
                    if !inferred {
                        // `fired`
                        let w = first(&weapon, r).or_else(|| if k == WEAPON { first(&own, r) } else { None });
                        if let Some(w) = w {
                            if v.real_world || priced[w].2 || priced[w].1 {
                                pc.add(false, "fired", r, &priced[w].0, 1.0);
                                flag(&mut src, r, SRC_TABLE);
                            }
                        } else {
                            let m = munition_of(r);
                            if m.is_some() && (v.real_world || k == WEAPON) {
                                pc.add(false, "fired", r, &as_parts(m.unwrap()), 1.0);
                                flag(&mut src, r, SRC_CLASS);
                            } else if k >= 0 && k != WEAPON {
                                if let Some(Some(shot)) = v.shot_by_class.get(k as usize) {
                                    if *shot != 0.0 && !shot.is_nan() {
                                        pc.add(false, "fired", r, &as_parts(*shot), 1.0);
                                        flag(&mut src, r, SRC_CLASS);
                                    }
                                }
                            }
                        }
                    }
                } else if ek == HIT || ek == DAMAGE {
                    let dm = damage.map_or(f64::NAN, |d| d[r] as f64);
                    let share = if !dm.is_nan() && dm > 0.0 {
                        (dm / 100.0).min(1.0)
                    } else if damage.is_some() {
                        0.0
                    } else if ek == DAMAGE {
                        0.25
                    } else {
                        0.1
                    };
                    if share > 0.0 {
                        if let Some((p, s)) = victim_value(&tracks, r, ek == DAMAGE) {
                            pc.add(false, "damage", r, &p, share);
                            flag(&mut src, r, s);
                        }
                    }
                } else if ek == DEATH || ek == DESTROYED {
                    let st = tracks.get(tr);
                    if !t.is_nan() && t - st.death < DEATH_DEDUP {
                        continue;
                    }
                    if !t.is_nan() {
                        st.death = t;
                    }
                    let eq = st.equip;
                    if equip.is_some() && !eq.is_nan() {
                        pc.add(false, "lost", r, &as_parts(eq as f64), 1.0);
                        flag(&mut src, r, SRC_TABLE);
                    } else if let Some((p, s)) = own_value(r, k) {
                        pc.add(false, "lost", r, &p, 1.0);
                        flag(&mut src, r, s);
                    }
                } else if ek == KILL {
                    if let Some((p, s)) = victim_value(&tracks, r, false) {
                        pc.add(false, "destroyed", r, &p, 1.0);
                        flag(&mut src, r, s);
                    }
                    let reward = first(&weapon, r).and_then(|w| priced[w].3).or(earn.kill);
                    if let Some(x) = reward {
                        if x != 0.0 && !x.is_nan() {
                            pc.add(true, "kill", r, &as_parts(x), 1.0);
                        }
                    }
                } else if ek == SPAWN && v.spawn_is_spent {
                    if let Some((p, s)) = own_value(r, k) {
                        pc.add(false, "spent", r, &p, 1.0);
                        flag(&mut src, r, s);
                    }
                }
            }
            // `gatherAndRound`: income the raw event names.
            if let Some((col, e)) = &raw {
                let code = e.earn.get(col.data.at(r) as usize).copied().unwrap_or(0);
                let some = |x: Option<f64>| x.filter(|x| *x != 0.0 && !x.is_nan());
                match code {
                    1 => {
                        if let Some(x) = some(earn.plant) {
                            pc.add(true, "plant", r, &as_parts(x), 1.0)
                        }
                    }
                    2 => {
                        if let Some(x) = some(earn.defuse) {
                            pc.add(true, "defuse", r, &as_parts(x), 1.0)
                        }
                    }
                    3 => {
                        if let Some(x) = earn.round_win {
                            pc.add(true, "round", r, &as_parts(x), 1.0)
                        }
                    }
                    4 => {
                        if let Some(x) = earn.round_loss {
                            pc.add(true, "round", r, &as_parts(x), 1.0)
                        }
                    }
                    5 => {
                        if let Some(a) = amount {
                            let x = a[r] as f64;
                            if !x.is_nan() && x > 0.0 {
                                let known = resource.as_ref().map_or(gather_default, |(col, ids)| ids.get(col.data.at(r) as usize).copied().unwrap_or(gather_default));
                                pc.add(true, "gather", r, &[(known, x)], 1.0);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        // Earnings collapse into one income per resource; costs stay by kind.
        for (earn, kind, rs, data) in pc.cols {
            if !earn {
                derived.push((false, kind, rs, data));
                continue;
            }
            match derived.iter_mut().find(|d| d.0 && d.2 == rs) {
                Some(m) => m.3.par_iter_mut().zip(&data).for_each(|(a, &b)| *a += b),
                None => derived.push((true, "earn".into(), rs, data)),
            }
        }
        if src.par_iter().any(|&x| x != 0) {
            source = Some(src.into_par_iter().map(|x| x as u32).collect());
        }
    }

    // ---- valueColumns: each resource its own column; a multi-resource game's combined value beside them.
    let mut bufs: Vec<Vec<f32>> = Vec::new();
    let mut by_key: Vec<(String, usize)> = Vec::new();
    let set = |by_key: &mut Vec<(String, usize)>, name: String, b: usize| match by_key.iter_mut().find(|(n, _)| *n == name) {
        Some(e) => e.1 = b,
        None => by_key.push((name, b)),
    };
    for (earn, kind, rs, data) in derived {
        let r = &res.names[rs];
        let cur = if v.multi { r.clone() } else { v.currency.clone() };
        let name = if earn { format!("earn_{cur}") } else { format!("cost_{kind}_{cur}") };
        bufs.push(data);
        let b = bufs.len() - 1;
        set(&mut by_key, name, b);
        if v.multi {
            let comb = if earn { format!("earn_{}", v.currency) } else { format!("cost_{kind}_{}", v.currency) };
            let acc = match by_key.iter().find(|(n, _)| *n == comb) {
                Some(&(_, a)) => a,
                None => {
                    bufs.push(vec![0f32; n]);
                    by_key.push((comb, bufs.len() - 1));
                    bufs.len() - 1
                }
            };
            let w = v.weights.get(r).copied().unwrap_or(1.0);
            if acc == b {
                bufs[b].par_iter_mut().for_each(|x| {
                    if *x != 0.0 {
                        *x = (*x as f64 + *x as f64 * w) as f32;
                    }
                });
            } else {
                let (a, d) = if acc < b {
                    let (l, rr) = bufs.split_at_mut(b);
                    (&mut l[acc], &rr[0])
                } else {
                    let (l, rr) = bufs.split_at_mut(acc);
                    (&mut rr[0], &l[b])
                };
                a.par_iter_mut().zip(d.par_iter()).for_each(|(x, &y)| {
                    if y != 0.0 {
                        *x = (*x as f64 + y as f64 * w) as f32;
                    }
                });
            }
        }
    }
    // The value columns so far, as (name, rows): the totals below read them.
    let mut made: Vec<(String, Vec<f32>)> = Vec::new();
    for (name, b) in by_key {
        if !existing.contains(name.as_str()) {
            made.push((name, std::mem::take(&mut bufs[b])));
        }
    }
    drop(bufs);

    // Totals and net per currency, over the file's columns and the derived ones alike.
    struct One<'a> {
        name: &'a str,
        flow: String,
        kind: Option<String>,
        currency: String,
        data: &'a [f32],
    }
    let mut totals: Vec<(Attr, Added)> = Vec::new();
    {
        let mut all: Vec<One> = Vec::new();
        for f in &v.file_cols {
            let data = c.nums.get(f.name.as_str()).copied().ok_or_else(|| anyhow!("no numeric column {}", f.name))?;
            all.push(One { name: &f.name, flow: f.flow.clone(), kind: f.kind.clone(), currency: f.currency.clone(), data });
        }
        for (name, data) in &made {
            if let Some((flow, kind, currency)) = parse_value_column(name) {
                all.push(One { name, flow, kind, currency, data });
            }
        }
        let mut curs: Vec<&str> = Vec::new();
        for o in &all {
            if !curs.contains(&o.currency.as_str()) {
                curs.push(&o.currency);
            }
        }
        const OUTLAY: [&str; 4] = ["fired", "spent", "lost", "fuel"];
        let sum = |cols: &[&One]| -> Vec<f32> {
            let mut out = vec![0f32; n];
            for c in cols {
                out.par_iter_mut().zip(c.data.par_iter()).for_each(|(o, &x)| {
                    if !x.is_nan() {
                        *o += x;
                    }
                });
            }
            out
        };
        for cur in curs {
            if v.multi && v.resources.iter().any(|r| r == cur) {
                continue;
            }
            let outlay: Vec<&One> = all.iter().filter(|c| c.currency == cur && c.flow == "cost" && c.kind.as_deref().is_some_and(|k| OUTLAY.contains(&k))).collect();
            let spends = outlay.iter().any(|c| c.kind.as_deref() == Some("spent"));
            let paid: Vec<&One> = if spends { outlay.iter().copied().filter(|c| matches!(c.kind.as_deref(), Some("spent") | Some("fuel"))).collect() } else { outlay.clone() };
            let earn: Vec<&One> = all.iter().filter(|c| c.currency == cur && c.flow == "earn").collect();
            let total = format!("cost_total_{cur}");
            if outlay.len() > 1 && !existing.contains(total.as_str()) && !all.iter().any(|c| c.name == total) {
                totals.push(number(&total, sum(&outlay)));
            }
            let net_name = format!("net_{cur}");
            if !earn.is_empty() && !existing.contains(net_name.as_str()) {
                let mut net = sum(&earn);
                for c in &paid {
                    net.par_iter_mut().zip(c.data.par_iter()).for_each(|(o, &x)| {
                        if !x.is_nan() {
                            *o -= x;
                        }
                    });
                }
                totals.push(number(&net_name, net));
            }
        }
    }
    out.extend(made.into_iter().map(|(name, data)| number(&name, data)));
    if let Some(s) = source {
        let cats: Vec<String> = COST_SOURCES.iter().map(|s| s.to_string()).collect();
        out.push((
            Attr { name: COST_SOURCE.into(), data: Col::U32(s), categories: Some(cats.clone()), min: 0.0, max: 3.0 },
            Added { name: COST_SOURCE.into(), numeric: false, min: 0.0, max: 3.0, categories: cats },
        ));
    }
    out.extend(totals);
    Ok(())
}

/// `numberColumn` of cost.ts.
fn number(name: &str, data: Vec<f32>) -> (Attr, Added) {
    let (mn, mx) = data.par_iter().filter(|x| !x.is_nan()).fold(|| (f32::INFINITY, f32::NEG_INFINITY), |(a, b), &x| (a.min(x), b.max(x))).reduce(
        || (f32::INFINITY, f32::NEG_INFINITY),
        |(a, b), (c, d)| (a.min(c), b.max(d)),
    );
    let (mn, mx) = (if mn.is_finite() { mn as f64 } else { 0.0 }, if mx.is_finite() { mx as f64 } else { 0.0 });
    (Attr { name: name.to_owned(), data: Col::F32(data), categories: None, min: mn, max: mx }, Added { name: name.to_owned(), numeric: true, min: mn, max: mx, categories: Vec::new() })
}

/// Runs the plan over every row and adds its columns to the dataset; gives back what was kept for it.
pub fn apply(ds: &Dataset, plan: &Plan) -> Result<Vec<Added>> {
    let src = ds.take_derive().ok_or_else(|| anyhow!("the dataset was not built for derived columns, or they were added already"))?;
    let made = with_cols(ds, &src, |c| {
        let mut out: Vec<(Attr, Added)> = Vec::new();
        let canon = match &plan.canonical {
            Some(p) => canonical(c, p, &mut out)?,
            None => Canon::default(),
        };
        if let Some(v) = &plan.value {
            values(c, v, &canon, &mut out)?;
        }
        Ok(out)
    })?;
    // The category columns kept, and the added ones, narrowed to 16 bits once nothing here reads them.
    let mut cats: Vec<(String, usize)> = src.cats.iter().filter(|(n, _)| !src.held.iter().any(|(h, _)| h == n)).map(|(n, l)| (n.clone(), l.len())).collect();
    drop(src);
    let mut added = Vec::with_capacity(made.len());
    let mut cols = Vec::with_capacity(made.len());
    for (a, info) in made {
        if a.categories.as_ref().is_some_and(|c| c.len() > MAX_VALUES) {
            bail!("{} has more than {MAX_VALUES} values", a.name);
        }
        if let Some(c) = &a.categories {
            cats.push((a.name.clone(), c.len()));
        }
        cols.push((a.name, a.data));
        added.push(info);
    }
    ds.add_columns(cols);
    ds.narrow_categories(&cats);
    Ok(added)
}
