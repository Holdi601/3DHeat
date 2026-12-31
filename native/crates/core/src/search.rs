//! "Find what stands out" over a dataset the core holds: the counting itself is `heat3d-search`; here are its rows, the
//! searches under way, and when they wait or stop. A search is one page's: each step runs on a thread of its own below
//! everything else's, reads the columns as they are kept (packed ones piece by piece, never made whole) and holds what
//! its counts need, whatever the number of rows.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_search as search;
use serde::Deserialize;

use crate::dataset::{Dataset, View, TEAM_RAW};
use crate::service::Payload;
use crate::shelf::{self, Shelf, ShelfPlan};

/// Seconds between two looks whether a game runs, and between two while one does.
const LOOK: Duration = Duration::from_secs(5);
const NAP: Duration = Duration::from_millis(200);

type Pause = Arc<dyn Fn() -> bool + Send + Sync>;

/// The searches under way, by the page's names for them.
#[derive(Default)]
pub struct Searches {
    open: Mutex<HashMap<String, Arc<One>>>,
    /// Recordings put aside for a search over many of them, by their handle.
    shelves: Mutex<HashMap<u64, Arc<Shelf>>>,
    pause: RwLock<Option<Pause>>,
}

struct One {
    handle: u64,
    stop: AtomicBool,
    waiting: AtomicBool,
    /// Of the step under way: rows done and all.
    done: AtomicU64,
    of: AtomicU64,
    looked: Mutex<Option<Instant>>,
    pause: Option<Pause>,
    kept: Mutex<Option<Arc<(search::KeepPlan, search::Kept)>>>,
    /// The rows around the fights.
    added: Mutex<Arc<Vec<u32>>>,
}

/// One step's way through the rows; `told`: it is the one the page shows the progress of.
struct Way<'a> {
    one: &'a One,
    told: bool,
}

impl search::Gate for Way<'_> {
    fn go(&self) -> bool {
        self.one.go()
    }
    fn at(&self, done: usize, of: usize) {
        if self.told {
            self.one.of.store(of as u64, Relaxed);
            self.one.done.store(done as u64, Relaxed);
        }
    }
}

impl One {
    fn go(&self) -> bool {
        if let Some(pause) = &self.pause {
            let mut looked = self.looked.lock().unwrap();
            if looked.is_none_or(|t| t.elapsed() > LOOK) {
                while !self.stop.load(Relaxed) && pause() {
                    self.waiting.store(true, Relaxed);
                    let from = Instant::now();
                    while from.elapsed() < LOOK && !self.stop.load(Relaxed) {
                        std::thread::sleep(NAP);
                    }
                }
                self.waiting.store(false, Relaxed);
                *looked = Some(Instant::now());
            }
        }
        !self.stop.load(Relaxed)
    }
}

#[derive(Deserialize)]
struct Gather {
    names: Vec<String>,
    added: bool,
}

struct Rows<'a> {
    ds: &'a Dataset,
    /// The data's own team is a column of its own here too.
    raw: bool,
}

impl Rows<'_> {
    /// The data's own team under the viewer's name for it is the team here.
    fn name<'n>(&self, name: &'n str) -> &'n str {
        if name == TEAM_RAW && !self.raw { "@team" } else { name }
    }
    fn read(&self, name: &str, f: impl FnOnce(std::result::Result<View<'_>, &crate::packed::Kept>)) -> std::result::Result<(), String> {
        self.ds.with_kept(self.name(name), f).map_err(|e| format!("{e:#}"))?.ok_or_else(|| format!("no column {name}"))
    }
}

impl search::Source for Rows<'_> {
    fn rows(&self) -> usize {
        self.ds.rows
    }
    fn kind(&self, name: &str) -> Option<search::Kind> {
        let of = |e| if e == crate::dataset::Elem::F32 { search::Kind::Number } else { search::Kind::Id };
        let got = self.ds.with_kept(self.name(name), |c| match c {
            Ok(v) => (of(v.elem()), v.len()),
            Err(k) => (of(k.elem), k.rows),
        });
        // Only what has a value a row.
        got.ok().flatten().filter(|g| g.1 == self.ds.rows).map(|g| g.0)
    }
    fn numbers(&self, name: &str, start: usize, out: &mut [f32]) -> std::result::Result<(), String> {
        self.read(name, |c| match c {
            Ok(View::F32(v)) => out.copy_from_slice(&v[start..start + out.len()]),
            Ok(v) => out.iter_mut().enumerate().for_each(|(j, o)| *o = v.f32_at(start + j)),
            Err(k) => k.floats(start, out),
        })
    }
    fn ids(&self, name: &str, start: usize, out: &mut [u32]) -> std::result::Result<(), String> {
        let to = start + out.len();
        self.read(name, |c| match c {
            Ok(View::U32(v)) => out.copy_from_slice(&v[start..to]),
            Ok(View::U16(v)) => out.iter_mut().zip(&v[start..to]).for_each(|(o, &x)| *o = x as u32),
            Ok(View::U8(v)) => out.iter_mut().zip(&v[start..to]).for_each(|(o, &x)| *o = x as u32),
            Ok(View::F32(v)) => out.iter_mut().zip(&v[start..to]).for_each(|(o, &x)| *o = x as u32),
            Err(k) => k.ids(start, out),
        })
    }
    fn numbers_at(&self, name: &str, rows: &[u32], out: &mut Vec<f32>) -> std::result::Result<(), String> {
        self.read(name, |c| match c {
            Ok(v) => out.extend(rows.iter().map(|&r| v.f32_at(r as usize))),
            Err(k) => out.extend(rows.iter().map(|&r| {
                let mut one = [0f32];
                k.floats(r as usize, &mut one);
                one[0]
            })),
        })
    }
    fn ids_at(&self, name: &str, rows: &[u32], out: &mut Vec<u32>) -> std::result::Result<(), String> {
        self.read(name, |c| match c {
            Ok(View::U32(v)) => out.extend(rows.iter().map(|&r| v[r as usize])),
            Ok(View::U16(v)) => out.extend(rows.iter().map(|&r| v[r as usize] as u32)),
            Ok(View::U8(v)) => out.extend(rows.iter().map(|&r| v[r as usize] as u32)),
            Ok(View::F32(v)) => out.extend(rows.iter().map(|&r| v[r as usize] as u32)),
            Err(k) => out.extend(rows.iter().map(|&r| {
                let mut one = [0u32];
                k.ids(r as usize, &mut one);
                one[0]
            })),
        })
    }
}

impl Searches {
    /// Searches wait while this says so (a game runs).
    pub fn wait_while(&self, pause: impl Fn() -> bool + Send + Sync + 'static) {
        *self.pause.write().unwrap() = Some(Arc::new(pause));
    }

    /// The recordings put aside under this handle.
    pub fn shelf(&self, handle: u64) -> Option<Arc<Shelf>> {
        self.shelves.lock().unwrap().get(&handle).cloned()
    }

    /// Step `shelve`: puts a built recording on the shelf `on` (0: a new one, under `new`). The bag: the shelf's
    /// `handle`, its `rows` and the `bytes` it takes on the disk.
    pub fn shelve(&self, ds: &Dataset, json: &str, new: impl FnOnce() -> u64, out: &mut Payload) -> Result<(Body, u64)> {
        #[derive(Deserialize)]
        struct Put {
            on: u64,
            #[serde(flatten)]
            plan: ShelfPlan,
        }
        let q: Put = serde_json::from_str(json)?;
        let (handle, on) = match q.on {
            0 => {
                let dir = crate::tiles::default_root().with_file_name("search");
                let s = Arc::new(Shelf::new(&dir, shelf::HOLD)?);
                let h = new();
                self.shelves.lock().unwrap().insert(h, s.clone());
                (h, s)
            }
            h => (h, self.shelf(h).ok_or_else(|| anyhow!(search::STOPPED))?),
        };
        if let Err(e) = on.add(&Rows { ds, raw: false }, &q.plan) {
            // One never answered for is nobody's to close.
            if q.on == 0 {
                self.shelves.lock().unwrap().remove(&handle);
            }
            return Err(e);
        }
        let mut b = search::Bag::default();
        b.num("handle", handle as f64);
        b.num("rows", search::Source::rows(&*on) as f64);
        b.num("bytes", on.bytes() as f64);
        let (head, bytes) = b.done();
        Ok((Body::SearchAnswer(v1::SearchAnswer { head, data: Some(out.push(&bytes)) }), handle))
    }

    /// A dataset is gone: so are its searches.
    pub fn closed(&self, handle: u64) {
        self.shelves.lock().unwrap().remove(&handle);
        self.open.lock().unwrap().retain(|_, s| {
            if s.handle == handle {
                s.stop.store(true, Relaxed);
            }
            s.handle != handle
        });
    }

    /// `SearchControl`: how far it is; `stop` ends it.
    pub fn control(&self, c: &v1::SearchControl) -> Body {
        let mut open = self.open.lock().unwrap();
        let mut s = v1::SearchStatus::default();
        if let Some(one) = open.get(&c.token) {
            s.fraction = one.done.load(Relaxed) as f64 / (one.of.load(Relaxed) as f64).max(1.0);
            s.waiting = one.waiting.load(Relaxed);
        }
        if c.stop {
            if let Some(one) = open.remove(&c.token) {
                one.stop.store(true, Relaxed);
            }
        }
        Body::SearchStatus(s)
    }

    /// `Search`: one step, answered when it is done.
    pub fn step(&self, ds: &Dataset, q: &v1::Search, out: &mut Payload) -> Result<Body> {
        self.steps(&Rows { ds, raw: ds.columns_held().iter().any(|c| c.0 == TEAM_RAW) }, usize::MAX, q, out)
    }

    /// The same over the recordings of a shelf.
    pub fn step_over(&self, on: &Shelf, q: &v1::Search, out: &mut Payload) -> Result<Body> {
        self.steps(on, shelf::MOST_UNITS, q, out)
    }

    fn steps(&self, src: &dyn search::Source, most: usize, q: &v1::Search, out: &mut Payload) -> Result<Body> {
        let one = match q.step.as_str() {
            "keep" => {
                let one = Arc::new(One {
                    handle: q.handle,
                    stop: AtomicBool::new(false),
                    waiting: AtomicBool::new(false),
                    done: AtomicU64::new(0),
                    of: AtomicU64::new(0),
                    looked: Mutex::new(None),
                    pause: self.pause.read().unwrap().clone(),
                    kept: Mutex::new(None),
                    added: Default::default(),
                });
                if let Some(old) = self.open.lock().unwrap().insert(q.token.clone(), one.clone()) {
                    old.stop.store(true, Relaxed);
                }
                one
            }
            _ => self.open.lock().unwrap().get(&q.token).filter(|s| s.handle == q.handle).cloned().ok_or_else(|| anyhow!(search::STOPPED))?,
        };
        let told = matches!(q.step.as_str(), "keep" | "count");
        if told {
            one.done.store(0, Relaxed);
        }
        // Its own thread, so it alone is slowed.
        let bag = std::thread::scope(|s| {
            std::thread::Builder::new().name("search".into()).spawn_scoped(s, || {
                search::quietly();
                one.run(src, most, q, &Way { one: &one, told })
            })?.join().map_err(|_| anyhow!("the search failed"))?
        })?;
        let (head, bytes) = bag.done();
        // Taken as they are where nothing is there yet: a large load's tables are not held twice.
        let data = if out.bytes.is_empty() {
            let length = bytes.len() as u64;
            out.bytes = bytes;
            v1::Buffer { offset: 0, length }
        } else {
            out.push(&bytes)
        };
        Ok(Body::SearchAnswer(v1::SearchAnswer { head, data: Some(data) }))
    }
}

impl One {
    fn run(&self, src: &dyn search::Source, most: usize, q: &v1::Search, way: &Way) -> Result<search::Bag> {
        let said = |e: String| anyhow!(e);
        if q.step == "keep" {
            let plan: search::KeepPlan = serde_json::from_str(&q.json)?;
            let (k, bag) = search::keep(src, &plan, way).map_err(said)?;
            if k.units > most {
                bail!(shelf::TOO_MANY);
            }
            *self.kept.lock().unwrap() = Some(Arc::new((plan, k)));
            return Ok(bag);
        }
        // Steps may run side by side: a column asked for does not wait for the count.
        let kept = self.kept.lock().unwrap().clone().ok_or_else(|| anyhow!("nothing kept yet"))?;
        let (plan, k) = &*kept;
        match q.step.as_str() {
            "gather" => {
                let g: Gather = serde_json::from_str(&q.json)?;
                let added = self.added.lock().unwrap().clone();
                search::gather(src, if g.added { &added } else { &k.rows }, &g.names, way).map_err(said)
            }
            "duels" => {
                let rows = search::duels(src, &serde_json::from_str(&q.json)?, &mut k.marks.clone(), way).map_err(said)?;
                let mut b = search::Bag::default();
                b.u32s("rows", &rows);
                *self.added.lock().unwrap() = Arc::new(rows);
                Ok(b)
            }
            "count" => search::count(src, &serde_json::from_str(&q.json)?, plan, k, way).map_err(said),
            s => bail!("no such step {s}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(pause: Option<Pause>) -> One {
        One {
            handle: 1,
            stop: AtomicBool::new(false),
            waiting: AtomicBool::new(false),
            done: AtomicU64::new(0),
            of: AtomicU64::new(0),
            looked: Mutex::new(None),
            pause,
            kept: Mutex::new(None),
            added: Default::default(),
        }
    }

    #[test]
    fn waits_for_a_game_and_stops_at_once() {
        let s = Searches::default();
        let o = Arc::new(one(Some(Arc::new(|| true))));
        s.open.lock().unwrap().insert("a".into(), o.clone());
        let t = std::thread::spawn({
            let o = o.clone();
            move || o.go()
        });
        let ask = |stop| match s.control(&v1::SearchControl { token: "a".into(), stop }) {
            Body::SearchStatus(s) => s.waiting,
            _ => unreachable!(),
        };
        while !ask(false) {
            std::thread::sleep(NAP / 10);
        }
        assert!(!t.is_finished());
        ask(true);
        // It neither goes on nor waits for the game's end.
        assert!(!t.join().unwrap());
        assert!(s.open.lock().unwrap().is_empty());
        assert!(one(None).go());
    }
}
