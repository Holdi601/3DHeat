//! Datasets built by the core (`build`), held under a handle for the viewer to
//! take apart: its columns (`ReadDatasetColumns`), the engine's chunks packed on
//! request (`ReadChunk`), and the columns left in the files until asked for.
//!
//! Every column lives in one place. In the app's window a column the viewer takes
//! whole goes out in shared memory (`SharedSink`), and the core then reads that
//! same memory: one copy for both. A copy the viewer takes thinned (every k-th
//! row, past `page_rows`) is made when asked and not kept; the core keeps every
//! row, and the chunks hold every row.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};

use anyhow::{anyhow, bail, Result};
use rayon::prelude::*;

use crate::build::{self, Built, ChunkInfo, Col, DeriveSource, MAX_VALUES};
use crate::parquet::{Kind, Out, ParquetFile, Spec};
use crate::table::Dict;

/// Memory the core and the viewer's window both see (a WebView2 shared buffer).
pub trait SharedMemory: Send + Sync {
    fn ptr(&self) -> *mut u8;
    fn len(&self) -> usize;
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Makes shared memory and hands it to the window, tagged with an id the window
/// matches to the reply that names it.
pub trait SharedSink: Send + Sync {
    fn create(&self, bytes: usize) -> Result<Arc<dyn SharedMemory>>;
    fn post(&self, mem: &Arc<dyn SharedMemory>, id: u64) -> Result<()>;
}

/// Where a column's values are.
enum Stored {
    Owned(Col),
    /// In shared memory: its element type and row count.
    Shared(Arc<dyn SharedMemory>, Elem, usize),
    /// As the viewer keeps it (`packed.rs`), in the memory the viewer has where it is shared: made whole while something
    /// reads it (`Opened`).
    Packed(crate::packed::Kept),
}

impl Stored {
    fn elem(&self) -> Elem {
        match self {
            Stored::Packed(k) => k.elem,
            s => s.view().elem(),
        }
    }

    fn rows(&self) -> usize {
        match self {
            Stored::Packed(k) => k.rows,
            s => s.view().len(),
        }
    }

    fn held(&self) -> usize {
        match self {
            Stored::Packed(k) => k.bytes(),
            s => s.view().bytes().len(),
        }
    }
}

/// Packed columns made whole for a reader (the figures' tracks, the added columns, one read whole by the viewer): let go
/// `OPEN_FOR` after the last read.
#[derive(Default)]
struct Opened {
    cols: HashMap<String, (std::time::Instant, Arc<Col>)>,
    sweeping: bool,
}

const OPEN_FOR: std::time::Duration = std::time::Duration::from_secs(15);

fn whole_of(opened: &Arc<Mutex<Opened>>, name: &str, kept: &crate::packed::Kept) -> Arc<Col> {
    if let Some(e) = opened.lock().unwrap().cols.get_mut(name) {
        e.0 = std::time::Instant::now();
        return e.1.clone();
    }
    let col = Arc::new(kept.whole());
    let mut o = opened.lock().unwrap();
    o.cols.insert(name.to_owned(), (std::time::Instant::now(), col.clone()));
    if !o.sweeping {
        o.sweeping = true;
        let all = opened.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(OPEN_FOR / 3);
            let mut o = all.lock().unwrap();
            o.cols.retain(|_, (t, _)| t.elapsed() < OPEN_FOR);
            if o.cols.is_empty() {
                o.sweeping = false;
                return;
            }
        });
    }
    col
}

fn view_of(c: &Col) -> View<'_> {
    match c {
        Col::F32(v) => View::F32(v),
        Col::U32(v) => View::U32(v),
        Col::U16(v) => View::U16(v),
        Col::U8(v) => View::U8(v),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Elem {
    F32,
    U32,
    U16,
    U8,
}

impl Elem {
    pub fn name(self) -> &'static str {
        match self {
            Elem::F32 => "f32",
            Elem::U32 => "u32",
            Elem::U16 => "u16",
            Elem::U8 => "u8",
        }
    }

    pub fn size(self) -> usize {
        match self {
            Elem::F32 | Elem::U32 => 4,
            Elem::U16 => 2,
            Elem::U8 => 1,
        }
    }
}

/// A column's values, wherever they are.
#[derive(Clone, Copy)]
pub enum View<'a> {
    F32(&'a [f32]),
    U32(&'a [u32]),
    U16(&'a [u16]),
    U8(&'a [u8]),
}

impl View<'_> {
    pub fn len(&self) -> usize {
        match self {
            View::F32(v) => v.len(),
            View::U32(v) => v.len(),
            View::U16(v) => v.len(),
            View::U8(v) => v.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn elem(&self) -> Elem {
        match self {
            View::F32(_) => Elem::F32,
            View::U32(_) => Elem::U32,
            View::U16(_) => Elem::U16,
            View::U8(_) => Elem::U8,
        }
    }

    #[inline]
    pub fn f32_at(&self, i: usize) -> f32 {
        match self {
            View::F32(v) => v[i],
            View::U32(v) => v[i] as f32,
            View::U16(v) => v[i] as f32,
            View::U8(v) => v[i] as f32,
        }
    }

    pub fn bytes(&self) -> &[u8] {
        match self {
            View::F32(v) => as_bytes(v),
            View::U32(v) => as_bytes(v),
            View::U16(v) => as_bytes(v),
            View::U8(v) => v,
        }
    }

    /// The rows `index` names, as little-endian bytes into `out`.
    fn gather_into(&self, index: &[u32], out: &mut [u8]) {
        let size = self.elem().size();
        let src = self.bytes();
        out.par_chunks_mut(size * 65536).enumerate().for_each(|(k, o)| {
            for (j, d) in o.chunks_mut(size).enumerate() {
                let r = index[k * 65536 + j] as usize;
                d.copy_from_slice(&src[r * size..r * size + size]);
            }
        });
    }

    /// Every `step`-th row, as little-endian bytes into `out`.
    fn thin_into(&self, step: usize, out: &mut [u8]) {
        let size = self.elem().size();
        let src = self.bytes();
        out.par_chunks_mut(size * 65536).enumerate().for_each(|(k, o)| {
            for (j, d) in o.chunks_mut(size).enumerate() {
                let r = (k * 65536 + j) * step;
                d.copy_from_slice(&src[r * size..r * size + size]);
            }
        });
    }
}

fn as_bytes<T: Copy>(v: &[T]) -> &[u8] {
    // SAFETY: plain numbers, no padding.
    unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, std::mem::size_of_val(v)) }
}

impl Stored {
    /// The values of a column that is not packed (`Dataset::open` first, where it may be).
    fn view(&self) -> View<'_> {
        match self {
            Stored::Packed(_) => unreachable!("a packed column is read through `open`"),
            Stored::Owned(c) => view_of(c),
            // SAFETY: the memory lives as long as `mem`, holds `n` elements of `e`, and
            // is aligned (a shared buffer starts on a page).
            Stored::Shared(mem, e, n) => unsafe {
                match e {
                    Elem::F32 => View::F32(std::slice::from_raw_parts(mem.ptr() as *const f32, *n)),
                    Elem::U32 => View::U32(std::slice::from_raw_parts(mem.ptr() as *const u32, *n)),
                    Elem::U16 => View::U16(std::slice::from_raw_parts(mem.ptr() as *const u16, *n)),
                    Elem::U8 => View::U8(std::slice::from_raw_parts(mem.ptr(), *n)),
                }
            },
        }
    }
}

/// `name`'s values: `open`'s where it is held packed (`Dataset::open`).
fn read_of<'a>(cols: &'a HashMap<String, Stored>, name: &str, open: &'a Option<Arc<Col>>) -> Option<View<'a>> {
    match open {
        Some(c) => Some(view_of(c)),
        None => cols.get(name).map(|s| s.view()),
    }
}

/// A column read on demand: its values in sorted order and what the viewer is told of it.
pub struct OnDemand {
    pub numeric: bool,
    pub categories: Vec<String>,
    pub min: f64,
    pub max: f64,
}

/// Teams lined up by side (`SetTeamMap`, the viewer's `data/teamSides.ts`): per part of the load
/// (a session, or a session's round), the data's team -> the shown one.
pub struct TeamMap {
    /// The round column the parts are cut by; None: the sessions are the parts.
    pub round: Option<String>,
    /// (session, round key) -> the data's team -> the shown one.
    pub parts: HashMap<(u32, i64), Vec<u16>>,
    /// For a part not listed.
    pub fallback: Vec<u16>,
}

impl TeamMap {
    /// The shown team of each of a run of rows (`team`, their sessions, the round column whole and
    /// the run's first row in it).
    pub fn shown(&self, team: &[u16], session: Option<&[u32]>, round: Option<&View>, first: usize) -> Vec<u16> {
        let mut out = vec![0u16; team.len()];
        out.par_chunks_mut(65536).enumerate().for_each(|(k, o)| {
            let mut last: Option<((u32, i64), &[u16])> = None;
            for (j, v) in o.iter_mut().enumerate() {
                let i = k * 65536 + j;
                let s = session.map_or(0, |s| s[i]);
                let r = round.map_or(0, |c| {
                    let x = c.f32_at(first + i) as f64;
                    // `Math.round(v) + 1` (`segmentsOf`), 0 for a row without a round.
                    if x.is_finite() { crate::tracks::js_round(x) as i64 + 1 } else { 0 }
                });
                let key = (s, r);
                let m = match last {
                    Some((lk, m)) if lk == key => m,
                    _ => {
                        let m = self.parts.get(&key).map_or(&self.fallback[..], |v| &v[..]);
                        last = Some((key, m));
                        m
                    }
                };
                let t = team[i];
                *v = m.get(t as usize).copied().unwrap_or(t);
            }
        });
        out
    }
}

/// Category ids of a column with `labels` values, in 16 bits where they fit, else as they are.
pub fn narrow_ids(c: Col, labels: usize) -> Col {
    match c {
        Col::U32(v) if labels <= u16::MAX as usize + 1 => {
            let out: Vec<u16> = v.par_iter().map(|&x| x as u16).collect();
            drop(v);
            Col::U16(out)
        }
        c => c,
    }
}

/// Bytes the viewer's copy of every row of `b` takes, its attributes as they are best kept (`packed.rs`).
pub fn whole_page_bytes(b: &Built) -> usize {
    let some = |has: bool, bytes: usize| if has { bytes } else { 0 };
    let roles = 12 + some(b.time.is_some(), 4) + some(b.yaw.is_some(), 4) + some(b.pitch.is_some(), 4) + some(b.person.is_some(), 4) + some(b.team.is_some(), 2) + some(b.session.is_some(), 4) + some(b.lifetime.is_some(), 4);
    let attrs: usize = b
        .attrs
        .iter()
        .map(|a| crate::packed::packed_bytes(view_of(&a.data)))
        .sum();
    b.rows * roles + attrs
}

/// The most rows the viewer keeps of `b`: every one where they fit `room` bytes and what the machine has `free`, else
/// `page_rows` (0: every one). `page_rows` is worked out before the files are read, at a whole column's bytes a row,
/// and a wide load of mostly empty columns takes a third of that.
pub fn page_rows_for(b: &Built, page_rows: usize, room: usize, free: usize) -> usize {
    if page_rows == 0 || b.rows <= page_rows || room == 0 || b.rows > MAX_PAGE_ROWS {
        return page_rows;
    }
    if whole_page_bytes(b) <= room.min(free) { 0 } else { page_rows }
}

/// `NATIVE_PAGE_ROWS` (src/data/memory.ts): 4 bytes a row in one array under 2 GiB.
const MAX_PAGE_ROWS: usize = ((1 << 31) - 1) / 4;

/// A built dataset held by the core.
pub struct Dataset {
    pub rows: usize,
    pub chunks: Vec<ChunkInfo>,
    pub max_lifetime_gap: f64,
    pub page_step: usize,
    /// Where the viewer's copy was chosen by the keys (`new_with`): the tolerance its units follow
    /// every row within, metres.
    pub page_tolerance: Option<f64>,
    /// The viewer's thinned copy has the first row of each person in each match and round (`start_rows`).
    pub starts_kept: bool,
    columns: RwLock<HashMap<String, Stored>>,
    opened: Arc<Mutex<Opened>>,
    /// What a load reads its later columns from: the files, the spec, where each
    /// file's rows went, and the sort.
    files: Vec<ParquetFile>,
    spec: build::BuildSpec,
    kept: Option<(Vec<Vec<u32>>, Vec<usize>)>,
    order: Option<Vec<u32>>,
    on_demand: Mutex<HashMap<String, OnDemand>>,
    read_lock: Mutex<()>,
    /// The viewer's team maps (`set_team_map`) and the one `pack` uses.
    team_maps: Mutex<HashMap<u32, Arc<TeamMap>>>,
    team_map: std::sync::atomic::AtomicU32,
    /// What the added columns are worked out from (`derive.rs`), until they are.
    derive: Mutex<Option<DeriveSource>>,
}

/// The viewer's name for the data's own team once it lines up the sides (`data/teamSides.ts` `TEAM_RAW`).
pub const TEAM_RAW: &str = "teamRaw";

/// The role columns' names, as `ReadDatasetColumns` asks for them.
pub const ROLE_COLUMNS: [&str; 19] = [
    "@px",
    "@py",
    "@pz",
    "@time",
    "@lifetime",
    "@yaw",
    "@pitch",
    "@person",
    "@team",
    "@session",
    "@sessionRows",
    "@sessionStart",
    "@sessionEnd",
    "@personTeam",
    "@personSlot",
    "@teamSizes",
    "@personShared",
    "@personSession",
    "@personManySessions",
];

/// Columns of the viewer's copy, rather than one value a row.
fn per_row(name: &str) -> bool {
    !matches!(name, "@sessionRows" | "@sessionStart" | "@sessionEnd" | "@personTeam" | "@personSlot" | "@teamSizes" | "@personShared" | "@personSession" | "@personManySessions" | CORE_ROW | PAGE_WHOLE)
}

/// The viewer's copy of a thinned load: the core's row each of its rows is (u32, one a page row).
pub const CORE_ROW: &str = "@coreRow";

/// Which rows of the viewer's thinned copy it always keeps (u8, one a page row, 1 where so): the rest are every
/// `page_step`-th. Absent where it keeps none so (`build::whole_labels`, `start_rows`).
pub const PAGE_WHOLE: &str = "@pageWhole";

/// Every `step`-th row of each person (its first always), in row order: a thinned copy in which no
/// unit loses every row, however its rows fall among the others'. And every row `whole` says, which
/// no count takes part in.
fn per_person_rows(person: &[u32], persons: usize, step: usize, whole: &impl Fn(usize) -> bool, start: &impl Fn(usize) -> bool) -> (Vec<u32>, Vec<u8>) {
    let mut seen = vec![0u32; persons.max(1)];
    let mut out = Vec::with_capacity(person.len() / step + persons);
    let mut kept = Vec::with_capacity(out.capacity());
    for (r, &p) in person.iter().enumerate() {
        // A start the step keeps anyway is one of its rows; another is kept beside them.
        if whole(r) || (start(r) && seen.get(p as usize).is_none_or(|&c| c as usize % step != 0)) {
            out.push(r as u32);
            kept.push(1);
            continue;
        }
        let c = match seen.get_mut(p as usize) {
            Some(c) => c,
            None => {
                // A row of no known person: every step-th of those.
                if r % step == 0 {
                    out.push(r as u32);
                    kept.push(0);
                }
                continue;
            }
        };
        if *c as usize % step == 0 {
            out.push(r as u32);
            kept.push(0);
        }
        *c += 1;
    }
    (out, kept)
}

/// A round number column (`ROUND_COLUMN` in src/data/teamSides.ts: `round`, `roundNumber`, `round_index`, `round-no`...).
fn is_round_column(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let Some(rest) = n.strip_prefix("round") else { return false };
    let said = |s: &str| matches!(s, "num" | "number" | "index" | "no");
    let mut c = rest.chars();
    c.next();
    rest.is_empty() || said(rest) || said(c.as_str())
}

/// Pairs of a part and a person marked in bits up to this many of them (256 MB), else in a set.
const PAIR_BITS: u128 = 1 << 31;

/// Where everybody started: the first row of each person in each match, and in each of its rounds where the data has
/// them (the viewer lines teams up by side from these rows, `spawns` in src/data/teamSides.ts). The viewer's thinned
/// copy keeps them, so its sides are those of every row. Rows are in time order. Without teams there are no sides; None.
pub fn start_rows(b: &Built) -> Option<Vec<u32>> {
    let (Some(person), Some(_)) = (&b.person, &b.team) else { return None };
    let round = b.attrs.iter().find(|a| is_round_column(&a.name) && a.categories.as_ref().map_or(a.max < 10_000.0, |c| c.len() < 10_000));
    // The round keys there can be: 0 for a row of no round, else the round and one more (`segmentsSteps`).
    let (lo, hi) = round.map_or((0, 0), |a| match &a.categories {
        Some(c) => (0, c.len() as i64),
        None => (a.min.clamp(-1e15, 0.0).floor() as i64, a.max.max(0.0).ceil() as i64 + 1),
    });
    let round_at = |r: usize| -> i64 {
        let Some(a) = round else { return 0 };
        let v = view_of(&a.data).f32_at(r) as f64;
        if v.is_finite() { ((v + 0.5).floor() as i64 + 1).clamp(lo, hi) } else { 0 }
    };
    let persons = person.iter().max().map_or(1, |&p| p as usize + 1);
    // The part each person was in last: the next rows of theirs are mostly of the same one.
    let mut last: Vec<Option<(u32, i64)>> = vec![None; persons];
    let sessions = b.session.as_ref().map_or(1, |s| s.iter().max().map_or(1, |&m| m as usize + 1));
    let rounds = (hi - lo + 1) as u128;
    let pairs = sessions as u128 * rounds * persons as u128;
    let mut bits = vec![0u64; if pairs <= PAIR_BITS { (pairs as usize).div_ceil(64) } else { 0 }];
    let mut set: std::collections::HashSet<(u32, i64, u32)> = std::collections::HashSet::new();
    let mut out = Vec::new();
    for (r, &p) in person.iter().enumerate() {
        let part = (b.session.as_ref().map_or(0, |s| s[r]), round_at(r));
        let was = &mut last[p as usize];
        if *was == Some(part) {
            continue;
        }
        *was = Some(part);
        let first = if bits.is_empty() {
            set.insert((part.0, part.1, p))
        } else {
            let i = ((part.0 as u128 * rounds + (part.1 - lo) as u128) * persons as u128 + p as u128) as usize;
            let had = bits[i / 64] >> (i % 64) & 1;
            bits[i / 64] |= 1 << (i % 64);
            had == 0
        };
        if first {
            out.push(r as u32);
        }
    }
    Some(out)
}

/// How the viewer's copy is chosen by the keys (`Dataset::new_with`): the data units a metre, and the
/// events column with its labels whose rows are a unit's own positions.
#[derive(Debug, Clone, Default)]
pub struct PageByKeys {
    pub units: f64,
    pub events: Option<String>,
    pub own: Vec<String>,
}

/// `tracks::key_rows` over a build's columns.
fn key_rows_of(b: &Built, k: &PageByKeys, person: &[u32], time: &[f32], page_rows: usize) -> Option<(Vec<u32>, f64)> {
    let mut own: Vec<bool> = Vec::new();
    let events = match &k.events {
        Some(name) => {
            let a = b.attrs.iter().find(|a| &a.name == name && a.categories.is_some())?;
            own = a.categories.as_ref().unwrap().iter().map(|c| k.own.iter().any(|o| o == c.trim())).collect();
            match &a.data {
                Col::U32(ids) => Some(crate::rowmodes::Ids::U32(ids)),
                Col::U16(ids) => Some(crate::rowmodes::Ids::U16(ids)),
                Col::U8(ids) => Some(crate::rowmodes::Ids::U8(ids)),
                _ => return None,
            }
        }
        None => None,
    };
    let events = events.map(|ids| (ids, &own[..]));
    let inp = crate::tracks::TrackInput {
        px: &b.x,
        py: &b.y,
        pz: &b.z,
        time,
        person,
        yaw: None,
        pitch: None,
        roll: None,
        events,
        shared: None,
        persons: b.person_labels.len().max(1),
    };
    crate::tracks::key_rows(&inp, if k.units > 0.0 { k.units } else { 1.0 }, page_rows)
}

impl Dataset {
    /// Takes a build apart into columns. `page_rows` (0: all) decides the viewer's copy.
    pub fn new(b: Built, files: Vec<ParquetFile>, spec: build::BuildSpec, chunk_rows: usize, page_rows: usize) -> (Self, Vec<String>, f64) {
        Self::new_with(b, files, spec, chunk_rows, page_rows, None)
    }

    /// `new`, the viewer's copy chosen by the keys (`by_keys`, the figure overlay's): each unit's rows
    /// kept as its GPU keys are, at the narrowest tolerance that fits `page_rows`, and every event row
    /// (`tracks::key_rows`); every k-th row of each unit where that does not fit.
    pub fn new_with(mut b: Built, files: Vec<ParquetFile>, spec: build::BuildSpec, chunk_rows: usize, page_rows: usize, by_keys: Option<&PageByKeys>) -> (Self, Vec<String>, f64) {
        let n = b.rows;
        let mut page_step = if page_rows > 0 && n > page_rows { n.div_ceil(page_rows) } else { 1 };
        // Thinned per person where the load has persons (a unit's every step-th row, its first always), the
        // step widened until the copy fits; else every step-th row of all.
        let mut page_index: Option<Vec<u32>> = None;
        let mut page_tolerance: Option<f64> = None;
        // Where everybody started stays in the copy, for an eighth of its room at most.
        let starts = if page_step > 1 { start_rows(&b).filter(|s| s.len() <= page_rows / 8) } else { None };
        let starts_kept = starts.is_some();
        let mut start_at = vec![0u64; if starts_kept { n.div_ceil(64) } else { 0 }];
        for &r in starts.iter().flatten() {
            start_at[r as usize / 64] |= 1 << (r % 64);
        }
        let start_count = starts.map_or(0, |s| s.len());
        let is_start = |r: usize| start_at.get(r / 64).is_some_and(|w| w >> (r % 64) & 1 == 1);
        if page_step > 1 {
            if let (Some(k), Some(p), Some(t)) = (by_keys, &b.person, &b.time) {
                if let Some((mut idx, tol)) = key_rows_of(&b, k, p, t, page_rows - start_count) {
                    if starts_kept {
                        let mut keep = start_at.clone();
                        idx.iter().for_each(|&r| keep[r as usize / 64] |= 1 << (r % 64));
                        idx = (0..n as u32).filter(|&r| keep[r as usize / 64] >> (r % 64) & 1 == 1).collect();
                    }
                    page_step = n.div_ceil(idx.len().max(1)).max(2);
                    page_index = Some(idx);
                    page_tolerance = Some(tol);
                }
            }
        }
        let mut page_whole: Option<Vec<u8>> = None;
        if page_step > 1 && page_index.is_none() {
            if let Some(p) = &b.person {
                // The events whole, the samples of the units thinned to the room beside them.
                let whole = build::whole_labels(&b.attrs, page_rows);
                let k = whole.as_ref().map_or(0, |w| w.2) + start_count;
                if k > 0 {
                    page_step = n.saturating_sub(k).div_ceil(page_rows.saturating_sub(k).max(1)).max(2);
                }
                let is_whole = |r: usize| whole.as_ref().is_some_and(|(ids, keep, _)| keep.get(ids[r] as usize).copied().unwrap_or(false));
                loop {
                    let (idx, kept) = per_person_rows(p, b.person_labels.len(), page_step, &is_whole, &is_start);
                    if idx.len() <= page_rows || page_step >= n {
                        if whole.is_some() || starts_kept {
                            page_whole = Some(kept);
                        }
                        page_index = Some(idx);
                        break;
                    }
                    page_step += 1;
                }
            }
        }
        let chunk_rows = if chunk_rows == 0 { crate::chunks::CHUNK_ROWS } else { chunk_rows };
        let chunks = build::chunk_infos(&b.x, &b.y, &b.z, b.time.as_deref(), b.lifetime.is_some(), b.max_lifetime_gap, chunk_rows);
        let mut cols: HashMap<String, Stored> = HashMap::new();
        let mut put = |name: &str, c: Option<Col>| {
            if let Some(c) = c {
                cols.insert(name.to_owned(), Stored::Owned(c));
            }
        };
        // The viewer's copy, when thinned, has lifetimes of its own: the gap to the next of its rows.
        let mut page_gap = b.max_lifetime_gap;
        let mut page_life = None;
        if page_step > 1 {
            if let (Some(t), Some(p)) = (&b.time, &b.person) {
                // Read in place, every k-th row: no copy of the columns for it.
                let cat_refs: Vec<&[u32]> = b
                    .attrs
                    .iter()
                    .filter(|a| a.categories.is_some())
                    .filter_map(|a| match &a.data {
                        Col::U32(v) => Some(&v[..]),
                        _ => None,
                    })
                    .collect();
                let d = [b.bounds.max[0] - b.bounds.min[0], b.bounds.max[1] - b.bounds.min[1], b.bounds.max[2] - b.bounds.min[2]];
                let sep = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt() * 0.01;
                let rows = build::Rows { time: t, person: p, session: b.session.as_deref(), x: &b.x, y: &b.y, z: &b.z, cats: &cat_refs, step: page_step, index: page_index.as_deref(), events: None };
                let l = build::lifetimes(&rows, b.person_labels.len(), sep * sep);
                page_gap = l.max_gap;
                page_life = Some(l.lifetime);
            }
        }
        let thinned_by_person = page_index.is_some();
        put(CORE_ROW, page_index.map(Col::U32));
        let marks_whole = page_whole.is_some();
        put(PAGE_WHOLE, page_whole.map(Col::U8));
        put("@px", Some(Col::F32(std::mem::take(&mut b.x))));
        put("@py", Some(Col::F32(std::mem::take(&mut b.y))));
        put("@pz", Some(Col::F32(std::mem::take(&mut b.z))));
        put("@time", b.time.take().map(Col::F32));
        put("@lifetime", b.lifetime.take().map(Col::F32));
        put("@pageLifetime", page_life.map(Col::F32));
        put("@yaw", b.yaw.take().map(Col::F32));
        put("@pitch", b.pitch.take().map(Col::F32));
        put("@person", b.person.take().map(Col::U32));
        put("@team", b.team.take().map(Col::U16));
        put("@session", b.session.take().map(Col::U32));
        put("@sessionRows", b.session_rows.take().map(Col::U32));
        put("@sessionStart", b.session_start.take().map(Col::F32));
        put("@sessionEnd", b.session_end.take().map(Col::F32));
        put("@personTeam", b.person_team.take().map(Col::U16));
        put("@personSlot", b.person_slot.take().map(Col::U16));
        put("@teamSizes", b.team_sizes.take().map(Col::U32));
        put("@personShared", b.person_shared.take().map(Col::U8));
        put("@personSession", b.person_session.take().map(Col::U32));
        put("@personManySessions", b.person_many_sessions.take().map(Col::U32));
        let mut names: Vec<String> = ROLE_COLUMNS.iter().filter(|c| cols.contains_key(**c)).map(|c| c.to_string()).collect();
        if thinned_by_person {
            names.push(CORE_ROW.to_owned());
        }
        if marks_whole {
            names.push(PAGE_WHOLE.to_owned());
        }
        // Category ids in 16 bits (FB12-D1: half the bytes a row of every category column), before the
        // added columns are worked out too: `derive.rs` reads ids of any width.
        for a in std::mem::take(&mut b.attrs) {
            names.push(a.name.clone());
            let data = match &a.categories {
                Some(c) => narrow_ids(a.data, c.len()),
                None => a.data,
            };
            cols.insert(a.name, Stored::Owned(data));
        }
        let ds = Dataset {
            rows: n,
            chunks,
            max_lifetime_gap: b.max_lifetime_gap,
            page_step,
            page_tolerance,
            starts_kept,
            columns: RwLock::new(cols),
            files,
            spec,
            kept: b.kept.take(),
            order: b.order.take(),
            on_demand: Mutex::new(HashMap::new()),
            read_lock: Mutex::new(()),
            team_maps: Mutex::new(HashMap::new()),
            team_map: std::sync::atomic::AtomicU32::new(0),
            derive: Mutex::new(b.derive.take()),
            opened: Arc::default(),
        };
        (ds, names, page_gap)
    }

    /// Rows of the viewer's copy.
    pub fn page_rows(&self) -> usize {
        self.with(CORE_ROW, |v| v.len()).unwrap_or_else(|| self.rows.div_ceil(self.page_step))
    }

    fn with<R>(&self, name: &str, f: impl FnOnce(View) -> R) -> Option<R> {
        let cols = self.columns.read().unwrap();
        let open = self.open(&cols, name);
        read_of(&cols, name, &open).map(f)
    }

    /// `name`'s values made whole, where it is held packed.
    fn open(&self, cols: &HashMap<String, Stored>, name: &str) -> Option<Arc<Col>> {
        match cols.get(name) {
            Some(Stored::Packed(k)) => Some(whole_of(&self.opened, name, k)),
            _ => None,
        }
    }

    /// `name` held packed by the core alone (the viewer has every k-th row of it).
    pub fn pack_own(&self, name: &str) {
        if self.rows < crate::packed::PACK_MIN_ROWS {
            return;
        }
        if let Some(k) = self.with(name, |v| crate::packed::kept_of(v)).flatten() {
            self.adopt_packed(name, k);
        }
    }

    /// The viewer has `name` as `kept`: the core holds it so too, instead of a value a row of its own.
    pub fn adopt_packed(&self, name: &str, kept: crate::packed::Kept) {
        let mut cols = self.columns.write().unwrap();
        if cols.get(name).is_some_and(|s| s.rows() == kept.rows) {
            cols.insert(name.to_owned(), Stored::Packed(kept));
        }
    }

    /// A column of the viewer's copy, written by `write` into memory of `bytes`.
    /// Returns its element type, or None when there is no such column.
    pub fn page_column(&self, name: &str, alloc: &mut dyn FnMut(usize) -> Result<*mut u8>) -> Result<Option<(Elem, usize)>> {
        let src = if name == "@lifetime" && self.page_step > 1 { "@pageLifetime" } else { name };
        if !self.columns.read().unwrap().contains_key(src) {
            if !self.on_demand.lock().unwrap().contains_key(name) && !self.is_on_demand(name) {
                return Ok(None);
            }
            self.read_on_demand(name)?;
        }
        let step = if per_row(name) && src != "@pageLifetime" { self.page_step } else { 1 };
        let cols = self.columns.read().unwrap();
        // The rows of the viewer's copy, where it is thinned per person.
        let index = match cols.get(CORE_ROW).map(|s| s.view()) {
            Some(View::U32(i)) if step > 1 => Some(i),
            _ => None,
        };
        let open = self.open(&cols, src);
        let got = read_of(&cols, src, &open).map(|v| -> Result<(Elem, usize)> {
            let e = v.elem();
            let rows = match index {
                Some(i) => i.len(),
                None if step > 1 => v.len().div_ceil(step),
                None => v.len(),
            };
            let bytes = rows * e.size();
            let ptr = alloc(bytes)?;
            // SAFETY: `alloc` gave `bytes` writable bytes.
            let out = unsafe { std::slice::from_raw_parts_mut(ptr, bytes) };
            if let Some(i) = index {
                v.gather_into(i, out);
            } else if step > 1 {
                v.thin_into(step, out);
            } else {
                let src = v.bytes();
                out.par_chunks_mut(1 << 24).zip(src.par_chunks(1 << 24)).for_each(|(o, s)| o.copy_from_slice(s));
            }
            Ok((e, rows))
        });
        got.transpose()
    }

    /// Whether the page takes this column packed (`packed.rs`): an attribute of enough rows. The role columns go to
    /// readers that need them whole.
    pub fn packs(&self, name: &str) -> bool {
        !name.starts_with('@') && self.rows.div_ceil(self.page_step) >= crate::packed::PACK_MIN_ROWS
    }

    /// The page's copy of a column as it is best kept, its rows and its element type; None when there is no such column.
    pub fn page_packed(&self, name: &str) -> Result<Option<(usize, Elem, crate::packed::Packed)>> {
        if self.page_step == 1 {
            if !self.columns.read().unwrap().contains_key(name) {
                if !self.is_on_demand(name) {
                    return Ok(None);
                }
                self.read_on_demand(name)?;
            }
            return Ok(self.with(name, |v| (v.len(), v.elem(), crate::packed::pack(v))));
        }
        // Whole words: the values are read back at their own alignment.
        let mut room: Vec<u32> = Vec::new();
        let got = self.page_column(name, &mut |bytes| {
            room = vec![0u32; bytes.div_ceil(4)];
            Ok(room.as_mut_ptr() as *mut u8)
        })?;
        Ok(got.map(|(elem, rows)| {
            let p = room.as_ptr();
            // SAFETY: `room` holds `rows` values of `elem`, just written, and is aligned for all of them.
            let v = unsafe {
                match elem {
                    Elem::F32 => View::F32(std::slice::from_raw_parts(p as *const f32, rows)),
                    Elem::U32 => View::U32(std::slice::from_raw_parts(p, rows)),
                    Elem::U16 => View::U16(std::slice::from_raw_parts(p as *const u16, rows)),
                    Elem::U8 => View::U8(std::slice::from_raw_parts(p as *const u8, rows)),
                }
            };
            (rows, elem, crate::packed::pack(v))
        }))
    }

    /// Several columns' values at once, under one read of the columns (`tracks::build_for`).
    pub fn with_views<R>(&self, names: &[&str], f: impl FnOnce(&[Option<View<'_>>]) -> R) -> R {
        let cols = self.columns.read().unwrap();
        let open: Vec<Option<Arc<Col>>> = names.iter().map(|n| self.open(&cols, n)).collect();
        let views: Vec<Option<View>> = names.iter().zip(&open).map(|(n, o)| read_of(&cols, n, o)).collect();
        f(&views)
    }

    /// Reads a column left in the files, where it is one not read yet.
    pub fn ensure_column(&self, name: &str) -> Result<()> {
        if !self.columns.read().unwrap().contains_key(name) && self.is_on_demand(name) {
            self.read_on_demand(name)?;
        }
        Ok(())
    }

    /// `f` on a column's values as they are kept, a packed one not made whole; None when there is no such column.
    /// One left in the files is read first.
    pub(crate) fn with_kept<R>(&self, name: &str, f: impl FnOnce(std::result::Result<View<'_>, &crate::packed::Kept>) -> R) -> Result<Option<R>> {
        self.ensure_column(name)?;
        Ok(self.columns.read().unwrap().get(name).map(|s| match s {
            Stored::Packed(k) => f(Err(k)),
            s => f(Ok(s.view())),
        }))
    }

    /// The column now lives in `mem` (the viewer took it whole): the core reads it there.
    pub fn adopt_shared(&self, name: &str, mem: Arc<dyn SharedMemory>) {
        let mut cols = self.columns.write().unwrap();
        if let Some(s) = cols.get(name) {
            let (e, n) = (s.elem(), s.rows());
            if mem.len() >= n * e.size() {
                cols.insert(name.to_owned(), Stored::Shared(mem, e, n));
            }
        }
    }

    /// One chunk's rows of a column, as float32 (the GPU's filter columns).
    pub fn chunk_column(&self, name: &str, chunk: usize, out: &mut [f32]) -> Result<bool> {
        let c = *self.chunks.get(chunk).ok_or_else(|| anyhow!("no chunk {chunk}"))?;
        // `teamRaw` (the viewer's copy of the data's own team, kept when it lines up the sides) is `@team` here.
        let name = if name == TEAM_RAW && !self.columns.read().unwrap().contains_key(name) && !self.is_on_demand(name) { "@team" } else { name };
        if !self.columns.read().unwrap().contains_key(name) {
            if !self.is_on_demand(name) {
                return Ok(false);
            }
            self.read_on_demand(name)?;
        }
        // A packed one straight from its bytes: the graphics card takes a filter's column chunk by chunk.
        if let Some(Stored::Packed(k)) = self.columns.read().unwrap().get(name) {
            k.floats(c.start, &mut out[..c.rows]);
            return Ok(true);
        }
        Ok(self
            .with(name, |v| {
                out[..c.rows].par_chunks_mut(65536).enumerate().for_each(|(k, o)| {
                    for (j, d) in o.iter_mut().enumerate() {
                        *d = v.f32_at(c.start + k * 65536 + j);
                    }
                });
            })
            .is_some())
    }

    /// Bytes of one chunk part: positions (8 a row) or times (4 a row).
    pub fn chunk_bytes(&self, chunk: usize, times: bool) -> Result<usize> {
        let c = self.chunks.get(chunk).ok_or_else(|| anyhow!("no chunk {chunk}"))?;
        if times && !self.columns.read().unwrap().contains_key("@lifetime") {
            bail!("no times");
        }
        Ok(c.rows * if times { 4 } else { 8 })
    }

    /// A team map the viewer made (`SetTeamMap`), under its id; reads its round column now.
    pub fn set_team_map(&self, id: u32, map: TeamMap) -> Result<()> {
        anyhow::ensure!(id != 0, "team map 0 is the data's own teams");
        if let Some(c) = &map.round {
            self.ensure_column(c)?;
            anyhow::ensure!(self.columns.read().unwrap().contains_key(c), "no round column {c}");
        }
        self.team_maps.lock().unwrap().insert(id, Arc::new(map));
        Ok(())
    }

    /// The team map `pack` packs with (0: the data's own teams): the native viewport's choice.
    pub fn use_team_map(&self, id: u32) {
        self.team_map.store(id, std::sync::atomic::Ordering::Relaxed);
    }

    /// Packs one chunk part into `out` (`chunk_bytes` long), groups by the team map in use.
    pub fn pack(&self, chunk: usize, times: bool, out: &mut [u32]) -> Result<()> {
        self.pack_with(chunk, times, out, self.team_map.load(std::sync::atomic::Ordering::Relaxed))
    }

    /// Packs one chunk part, groups by team map `map` (0: the data's own teams).
    pub fn pack_with(&self, chunk: usize, times: bool, out: &mut [u32], map: u32) -> Result<()> {
        let c = *self.chunks.get(chunk).ok_or_else(|| anyhow!("no chunk {chunk}"))?;
        let tm = match map {
            0 => None,
            id => Some(self.team_maps.lock().unwrap().get(&id).cloned().ok_or_else(|| anyhow!("no team map {id}"))?),
        };
        let cols = self.columns.read().unwrap();
        let f = |n: &str| -> Result<&[f32]> {
            match cols.get(n).map(|s| s.view()) {
                Some(View::F32(v)) => Ok(v),
                _ => Err(anyhow!("no column {n}")),
            }
        };
        if times {
            let life = f("@lifetime")?;
            build::pack_times(&c, f("@time")?, life, self.max_lifetime_gap, out);
        } else {
            let group = match cols.get("@team").map(|s| s.view()) {
                Some(View::U16(v)) => Some(v),
                _ => None,
            };
            match (tm, group) {
                (Some(m), Some(g)) => {
                    // The chunk's rows' shown teams, then packed as a chunk that starts at row 0.
                    let session = match cols.get("@session").map(|s| s.view()) {
                        Some(View::U32(v)) => Some(v),
                        _ => None,
                    };
                    let open = m.round.as_ref().and_then(|n| self.open(&cols, n));
                    let round = m.round.as_ref().and_then(|n| read_of(&cols, n, &open));
                    let shown = m.shown(&g[c.start..c.start + c.rows], session.map(|s| &s[c.start..c.start + c.rows]), round.as_ref(), c.start);
                    let at = build::ChunkInfo { start: 0, ..c };
                    let (x, y, z) = (f("@px")?, f("@py")?, f("@pz")?);
                    build::pack_positions(&at, &x[c.start..], &y[c.start..], &z[c.start..], Some(&shown), out);
                }
                _ => build::pack_positions(&c, f("@px")?, f("@py")?, f("@pz")?, group, out),
            }
        }
        Ok(())
    }

    fn is_on_demand(&self, name: &str) -> bool {
        self.spec.mapping.on_demand.iter().any(|(c, _)| c == name)
    }

    /// What the viewer is told of a column read on demand.
    pub fn on_demand_info(&self, name: &str) -> Option<(bool, Vec<String>, f64, f64)> {
        self.on_demand.lock().unwrap().get(name).map(|o| (o.numeric, o.categories.clone(), o.min, o.max))
    }

    /// Reads a column left in the files: each file's kept rows, in load order,
    /// then sorted as every other column was.
    fn read_on_demand(&self, name: &str) -> Result<()> {
        let _one = self.read_lock.lock().unwrap();
        if self.columns.read().unwrap().contains_key(name) {
            return Ok(());
        }
        let numeric = self.spec.mapping.on_demand.iter().find(|(c, _)| c == name).map(|(_, n)| *n).ok_or_else(|| anyhow!("no column {name}"))?;
        let (kept, starts) = self.kept.as_ref().ok_or_else(|| anyhow!("no row map"))?;
        let n = self.rows;
        let spec = [Spec { name: name.to_owned(), kind: if numeric { Kind::F32 } else { Kind::Dict } }];
        let parts: Vec<Option<Out>> = self
            .files
            .par_iter()
            .enumerate()
            .map(|(i, f)| -> Result<Option<Out>> {
                if kept[i].is_empty() || !f.has_column(name) {
                    return Ok(None);
                }
                let mut r = f.read(&spec, &self.spec.filter, false)?;
                Ok(r.columns.pop())
            })
            .collect::<Result<_>>()?;
        let (col, info) = if numeric {
            let mut v = vec![0f32; n];
            for (i, p) in parts.iter().enumerate() {
                if let Some(Out::F32(src)) = p {
                    for (j, &r) in kept[i].iter().enumerate() {
                        v[starts[i] + j] = src[r as usize];
                    }
                } else {
                    // A file without the column says nothing, not 0.
                    v[starts[i]..starts[i] + kept[i].len()].fill(crate::build::absent_value(name));
                }
            }
            let (mut mn, mut mx) = (f32::INFINITY, f32::NEG_INFINITY);
            for &x in v.iter().filter(|x| x.is_finite()) {
                mn = mn.min(x);
                mx = mx.max(x);
            }
            let (mn, mx) = (if mn.is_finite() { mn as f64 } else { 0.0 }, if mx.is_finite() { mx as f64 } else { 0.0 });
            (Col::F32(v), OnDemand { numeric: true, categories: vec![], min: mn, max: mx })
        } else {
            let mut d = Dict::new();
            d.intern("");
            let mut v = vec![0u32; n];
            for (i, p) in parts.iter().enumerate() {
                if let Some(Out::Dict(src)) = p {
                    let map: Vec<u32> = src.labels.iter().map(|l| d.intern(l)).collect();
                    for (j, &r) in kept[i].iter().enumerate() {
                        v[starts[i] + j] = map[src.ids[r as usize] as usize];
                    }
                }
            }
            if d.labels.len() > MAX_VALUES {
                bail!("{name} has {} values, past the {MAX_VALUES} a category column can hold", d.labels.len());
            }
            let max = d.labels.len().saturating_sub(1) as f64;
            (Col::U32(v), OnDemand { numeric: false, categories: d.labels, min: 0.0, max })
        };
        let col = match &self.order {
            Some(o) => col.gather(o),
            None => col,
        };
        let col = if info.numeric { col } else { narrow_ids(col, info.categories.len()) };
        self.put(vec![(name.to_owned(), col)]);
        self.on_demand.lock().unwrap().insert(name.to_owned(), info);
        Ok(())
    }

    /// What a build for derived columns kept (`derive::inputs`), while it is held.
    pub fn with_derive<R>(&self, f: impl FnOnce(Option<&DeriveSource>) -> R) -> R {
        f(self.derive.lock().unwrap().as_ref())
    }

    /// Takes what a build for derived columns kept (`derive::apply`): its memory goes once used.
    pub fn take_derive(&self) -> Option<DeriveSource> {
        self.derive.lock().unwrap().take()
    }

    /// Bytes this dataset holds of its own: its columns (those in shared memory too), the row map of
    /// its columns read later and what the added columns are still to be worked out from.
    pub fn held_bytes(&self) -> usize {
        let cols: usize = self.columns.read().unwrap().values().map(|c| c.held()).sum();
        let kept: usize = self.kept.as_ref().map_or(0, |(k, s)| k.iter().map(|v| v.len() * 4).sum::<usize>() + s.len() * 8);
        let order = self.order.as_ref().map_or(0, |o| o.len() * 4);
        let derive = self.derive.lock().unwrap().as_ref().map_or(0, |d| d.order.as_ref().map_or(0, |o| o.len() * 4) + d.held.iter().map(|(_, v)| v.len() * 4).sum::<usize>());
        cols + kept + order + derive
    }

    /// What this dataset holds, part by part (`held_bytes` summed is the same): each column (bytes, and
    /// whether it lives in memory shared with the viewer's window), then the row map of the columns
    /// read later (`kept`), the load order (`order`) and what the added columns are still to be worked
    /// out from (`derive`). The capacity probe books the app's memory by it.
    pub fn held_parts(&self) -> Vec<(String, usize, bool)> {
        let mut v: Vec<(String, usize, bool)> = self.columns.read().unwrap().iter().map(|(n, c)| (n.clone(), c.held(), matches!(c, Stored::Shared(..)) || matches!(c, Stored::Packed(k) if k.shared()))).collect();
        v.sort_by(|a, b| a.0.cmp(&b.0));
        let kept: usize = self.kept.as_ref().map_or(0, |(k, s)| k.iter().map(|v| v.len() * 4).sum::<usize>() + s.len() * 8);
        let order = self.order.as_ref().map_or(0, |o| o.len() * 4);
        let derive = self.derive.lock().unwrap().as_ref().map_or(0, |d| d.order.as_ref().map_or(0, |o| o.len() * 4) + d.held.iter().map(|(_, v)| v.len() * 4).sum::<usize>());
        for (name, bytes) in [("(kept)", kept), ("(order)", order), ("(derive)", derive)] {
            if bytes > 0 {
                v.push((name.to_owned(), bytes, false));
            }
        }
        v
    }

    /// Each column held: its name, element type and length.
    pub fn columns_held(&self) -> Vec<(String, Elem, usize)> {
        let mut v: Vec<(String, Elem, usize)> = self.columns.read().unwrap().iter().map(|(n, c)| (n.clone(), c.elem(), c.rows())).collect();
        v.sort_by(|a, b| a.0.cmp(&b.0));
        v
    }

    /// The load order of each row (sorted -> load order), where the dataset keeps it (a load with
    /// columns read later); None when it does not, or the rows were not sorted.
    pub fn order(&self) -> Option<&[u32]> {
        self.order.as_deref()
    }

    /// Category columns of 32-bit ids held here narrowed to 16 bits (`narrow_ids`), each with its
    /// label count; a column given to the viewer already (shared) stays as it is.
    pub fn narrow_categories(&self, cats: &[(String, usize)]) {
        let mut map = self.columns.write().unwrap();
        for (name, labels) in cats {
            if let Some(Stored::Owned(Col::U32(_))) = map.get(name.as_str()) {
                let Some(Stored::Owned(c)) = map.remove(name.as_str()) else { unreachable!() };
                map.insert(name.clone(), Stored::Owned(narrow_ids(c, *labels)));
            }
        }
    }

    /// Columns made from the others (`derive::apply`), each one value a row.
    pub fn add_columns(&self, cols: Vec<(String, Col)>) {
        self.put(cols);
    }

    fn put(&self, cols: Vec<(String, Col)>) {
        let mut map = self.columns.write().unwrap();
        for (name, c) in cols {
            self.opened.lock().unwrap().cols.remove(&name);
            map.insert(name, Stored::Owned(c));
        }
    }

    /// Gives back a column read on demand (the viewer evicted it).
    pub fn drop_column(&self, name: &str) {
        if self.is_on_demand(name) {
            self.columns.write().unwrap().remove(name);
            self.opened.lock().unwrap().cols.remove(name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_of_a_round_column() {
        for n in ["round", "Round", "roundNumber", "round_num", "round-index", "roundNo", "round no"] {
            assert!(is_round_column(n), "{n}");
        }
        for n in ["rounds", "roundEndReason", "ground", "round_", "round__num", "roundEnd"] {
            assert!(!is_round_column(n), "{n}");
        }
    }

    #[test]
    fn thins_every_kth_row() {
        let v = View::U32(&[0, 1, 2, 3, 4, 5, 6]);
        let mut out = vec![0u8; 3 * 4];
        v.thin_into(3, &mut out);
        let got: Vec<u32> = out.chunks(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect();
        assert_eq!(got, [0, 3, 6]);
    }
}
