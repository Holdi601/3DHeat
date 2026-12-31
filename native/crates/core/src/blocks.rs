//! A dataset of files the page parses itself, built here: what `DatasetBuilder`
//! (src/data/builder.ts) does with the blocks of a load, done in the core.
//!
//! The page's worker parses each file into its block as it always did (CSV,
//! Tacview, OCAP, the geo formats, ISO-8601 times, files made in the page) and,
//! in the app, hands each block here in load order (`AppendBlock`) instead of
//! merging it itself. A `Session` merges them as `DatasetBuilder.append` does -
//! shared dictionaries in first-seen order, columns that appear part-way back-filled,
//! the `Source file` column, a category column past `MAX_INTERNED` values given up -
//! and `FinishBuild` runs the build's own finish (`build::finish`). The page then
//! holds only the blocks in flight, and the rows are judged against the machine.
//!
//! A CSV file the core can open it scans itself and turns into the block
//! `ingestCsv` makes of it (`csv_block`), held until its turn (`pending`), so its
//! rows never pass through the page. Held to the page's build by the shared
//! vectors in `native/vectors/build` (the `blocks` cases).

use std::collections::HashMap;
use std::time::Instant;

use anyhow::{bail, Result};

use crate::build::{Gath, Gathered, Look, Mapping};
use crate::csv::CsvColumns;
use crate::filter::FilterStats;
use crate::table::Dict;

/// `MAX_INTERNED` (src/data/builder.ts): the most values one category column interns before it is given up.
pub const MAX_INTERNED: usize = 1 << 23;
/// `givenUpPast` (src/data/builder.ts): the values a column may have once `rows` rows are read: under this many always,
/// past it one in eight rows (a value every few rows is an id a row, not something to filter by).
fn given_up_past(max: usize, rows: usize) -> usize {
    max.min((1 << 20).max(rows / 8))
}
/// `SERIES_CAMPAIGN`, `SERIES_START` (src/data/builder.ts).
const SERIES_CAMPAIGN: &str = "campaign";
const SERIES_START: &str = "sessionStart";

/// A block's attribute column (`BlockAttr`).
pub enum BlockCol {
    Num(Vec<f32>),
    /// Ids into the block's own labels.
    Cat(Vec<u32>, Vec<String>),
}

/// One parsed file's rows (`SourceBlock`): every array `rows` long.
#[derive(Default)]
pub struct PageBlock {
    pub rows: usize,
    pub rejected: usize,
    pub filtered: Option<FilterStats>,
    pub time_absolute: bool,
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub z: Vec<f32>,
    /// Seconds.
    pub time: Option<Vec<f64>>,
    pub yaw: Option<Vec<f32>>,
    pub pitch: Option<Vec<f32>>,
    pub person: Option<(Vec<u32>, Vec<String>)>,
    pub team: Option<(Vec<u32>, Vec<String>)>,
    pub session: Option<(Vec<u32>, Vec<String>)>,
    pub attrs: Vec<(String, BlockCol)>,
    /// The `Source file` column's value, in a load of several files.
    pub source_name: Option<String>,
}

/// A load's blocks, merged as they come (`DatasetBuilder.append`).
pub struct Session {
    expected: usize,
    max_interned: usize,
    /// Columns the person ticked: kept whatever they hold (`values_kept`).
    by_hand: Vec<String>,
    rows: usize,
    sources: usize,
    rejected: usize,
    time_absolute: bool,
    x: Vec<f32>,
    y: Vec<f32>,
    z: Vec<f32>,
    time: Option<Vec<f64>>,
    yaw: Option<Vec<f32>>,
    pitch: Option<Vec<f32>>,
    person: Option<Vec<u32>>,
    team: Option<Vec<u32>>,
    session: Option<Vec<u32>>,
    person_dict: Dict,
    team_dict: Dict,
    session_dict: Dict,
    nums: HashMap<String, Vec<f32>>,
    cats: HashMap<String, (Vec<u32>, Dict)>,
    /// The order columns were first seen.
    order: Vec<String>,
    overflowed: HashMap<String, usize>,
    b_start: Vec<usize>,
    b_session: Vec<i64>,
    b_campaign: Vec<String>,
    b_real: Vec<f64>,
    /// Blocks the core read itself (`ScanCsvBlock`), by the file's place in the load, until committed.
    pub pending: HashMap<u32, PendingBlock>,
    /// Memory the window writes payloads into (`ShareUpload`), by id, until its block is appended.
    pub uploads: HashMap<u64, std::sync::Arc<dyn crate::dataset::SharedMemory>>,
    /// A block arriving in parts (`AppendBlock.more`), until its last.
    pub staging: Option<PageBlock>,
    pub started: Instant,
    pub touched: Instant,
}

/// A block the core read, waiting for its turn: and with ISO-8601 times, the time column's ids
/// until the page has read its labels.
pub struct PendingBlock {
    pub block: PageBlock,
    pub iso: Option<IsoTimes>,
}

/// A time column of ISO-8601 labels, read by the page: each row's label, and the seconds of the labels so far.
pub struct IsoTimes {
    pub ids: Vec<u32>,
    pub labels: usize,
    pub seconds: Vec<f64>,
}

impl PendingBlock {
    /// The page's seconds for labels `offset..`: once every label has its seconds, the block's time.
    pub fn read_times(&mut self, offset: usize, secs: &[f64]) -> Result<()> {
        let Some(iso) = self.iso.as_mut() else { bail!("no times to read") };
        if offset != iso.seconds.len() || offset + secs.len() > iso.labels {
            bail!("times {offset}..{} of {} labels, {} read", offset + secs.len(), iso.labels, iso.seconds.len());
        }
        iso.seconds.extend_from_slice(secs);
        if iso.seconds.len() == iso.labels {
            let iso = self.iso.take().unwrap();
            self.block.time = Some(iso.ids.iter().map(|&i| iso.seconds.get(i as usize).copied().unwrap_or(f64::NAN)).collect());
        }
        Ok(())
    }
}

impl PageBlock {
    /// The next part of a block sent in parts: its rows after these, its labels already here.
    pub fn extend(&mut self, mut part: PageBlock) -> Result<()> {
        fn cat<T: Copy>(a: &mut Option<Vec<T>>, b: Option<Vec<T>>) {
            if let (Some(a), Some(b)) = (a.as_mut(), b) {
                a.extend_from_slice(&b);
            }
        }
        fn ids(a: &mut Option<(Vec<u32>, Vec<String>)>, b: Option<(Vec<u32>, Vec<String>)>) {
            if let (Some(a), Some(b)) = (a.as_mut(), b) {
                a.0.extend_from_slice(&b.0);
            }
        }
        if part.attrs.len() != self.attrs.len() {
            bail!("a part of a block with other columns");
        }
        self.rows += part.rows;
        self.rejected += part.rejected;
        self.x.append(&mut part.x);
        self.y.append(&mut part.y);
        self.z.append(&mut part.z);
        cat(&mut self.time, part.time);
        cat(&mut self.yaw, part.yaw);
        cat(&mut self.pitch, part.pitch);
        ids(&mut self.person, part.person);
        ids(&mut self.team, part.team);
        ids(&mut self.session, part.session);
        for ((_, a), (_, b)) in self.attrs.iter_mut().zip(part.attrs) {
            match (a, b) {
                (BlockCol::Num(a), BlockCol::Num(b)) => a.extend_from_slice(&b),
                (BlockCol::Cat(a, _), BlockCol::Cat(b, _)) => a.extend_from_slice(&b),
                _ => bail!("a part of a block with other columns"),
            }
        }
        Ok(())
    }
}

/// A zero-filled column of `len` rows, room for `cap`.
fn zeros<T: Copy + Default>(len: usize, cap: usize) -> Vec<T> {
    let mut v = Vec::with_capacity(cap.max(len));
    v.resize(len, T::default());
    v
}

/// `remapDictionary`: each of a block's labels as the load's id, interned in order.
fn remap_labels(labels: &[String], dict: &mut Dict) -> Vec<u32> {
    labels.iter().map(|l| dict.intern(l)).collect()
}

/// `remapWithin`: `remap_labels`, or None once the dictionary holds more than `max` values.
fn remap_within(labels: &[String], dict: &mut Dict, max: usize) -> Option<Vec<u32>> {
    let mut out = Vec::with_capacity(labels.len());
    for l in labels {
        out.push(dict.intern(l));
        if dict.labels.len() > max {
            return None;
        }
    }
    Some(out)
}

/// A block's ids through `remap`: an id past it reads 0, as a typed array's `undefined` does.
fn push_ids(out: &mut Vec<u32>, ids: &[u32], remap: &[u32]) {
    out.extend(ids.iter().map(|&i| remap.get(i as usize).copied().unwrap_or(0)));
}

impl Session {
    pub fn new(expected: usize) -> Self {
        let now = Instant::now();
        Session {
            expected,
            max_interned: MAX_INTERNED,
            by_hand: Vec::new(),
            rows: 0,
            sources: 0,
            rejected: 0,
            time_absolute: false,
            x: Vec::with_capacity(expected),
            y: Vec::with_capacity(expected),
            z: Vec::with_capacity(expected),
            time: None,
            yaw: None,
            pitch: None,
            person: None,
            team: None,
            session: None,
            person_dict: Dict::new(),
            team_dict: Dict::new(),
            session_dict: Dict::new(),
            nums: HashMap::new(),
            cats: HashMap::new(),
            order: Vec::new(),
            overflowed: HashMap::new(),
            b_start: Vec::new(),
            b_session: Vec::new(),
            b_campaign: Vec::new(),
            b_real: Vec::new(),
            pending: HashMap::new(),
            uploads: HashMap::new(),
            staging: None,
            started: now,
            touched: now,
        }
    }

    /// With a lower `MAX_INTERNED`, for tests.
    pub fn with_by_hand(mut self, names: Vec<String>) -> Self {
        self.by_hand = names;
        self
    }

    pub fn by_hand(&self) -> &[String] {
        &self.by_hand
    }

    pub fn with_max_interned(mut self, max: usize) -> Self {
        self.max_interned = max;
        self
    }

    pub fn rows(&self) -> usize {
        self.rows
    }

    /// Room for a column that appears part-way: the expected rows, or what is there.
    fn cap(&self, n: usize) -> usize {
        self.expected.max(self.rows + n)
    }

    /// `DatasetBuilder.append`.
    pub fn append(&mut self, b: PageBlock) -> Result<()> {
        let n = b.rows;
        self.sources += 1;
        self.rejected += b.rejected;
        if n == 0 {
            return Ok(());
        }
        if b.x.len() < n || b.y.len() < n || b.z.len() < n {
            bail!("a block of {n} rows with fewer positions");
        }
        let base = self.rows;
        let cap = self.cap(n);
        self.x.extend_from_slice(&b.x[..n]);
        self.y.extend_from_slice(&b.y[..n]);
        self.z.extend_from_slice(&b.z[..n]);

        match (&b.time, &mut self.time) {
            (Some(t), slot) => {
                let out = slot.get_or_insert_with(|| zeros(base, cap));
                out.extend(t.iter().take(n).copied().chain(std::iter::repeat(0.0)).take(n));
                self.time_absolute |= b.time_absolute;
            }
            (None, Some(out)) => out.resize(base + n, 0.0),
            (None, None) => {}
        }
        for (src, slot) in [(&b.yaw, &mut self.yaw), (&b.pitch, &mut self.pitch)] {
            match (src, slot) {
                (Some(v), slot) => {
                    let out = slot.get_or_insert_with(|| zeros(base, cap));
                    out.extend(v.iter().take(n).copied().chain(std::iter::repeat(0.0)).take(n));
                }
                (None, Some(out)) => out.resize(base + n, 0.0),
                (None, None) => {}
            }
        }
        let ids = |src: &Option<(Vec<u32>, Vec<String>)>, slot: &mut Option<Vec<u32>>, dict: &mut Dict| match (src, slot) {
            (Some((v, labels)), slot) => {
                let out = slot.get_or_insert_with(|| zeros(base, cap));
                let remap = remap_labels(labels, dict);
                push_ids(out, &v[..n.min(v.len())], &remap);
                out.resize(base + n, 0);
            }
            (None, Some(out)) => out.resize(base + n, 0),
            (None, None) => {}
        };
        ids(&b.person, &mut self.person, &mut self.person_dict);

        // The block's one session, if every row has the same (`alignRecordings`).
        self.b_start.push(base);
        match (&b.session, &mut self.session) {
            (Some((v, labels)), slot) => {
                let out = slot.get_or_insert_with(|| zeros(base, cap));
                let remap = remap_labels(labels, &mut self.session_dict);
                push_ids(out, &v[..n.min(v.len())], &remap);
                out.resize(base + n, 0);
                let s = &out[base..];
                let first = s[0];
                self.b_session.push(if s.iter().all(|&v| v == first) { first as i64 } else { -1 });
            }
            (None, slot) => {
                if let Some(out) = slot {
                    out.resize(base + n, 0);
                }
                self.b_session.push(-1);
            }
        }
        // A session of a campaign round: which round, and when the session really began (`series`).
        let mut campaign = String::new();
        let mut real_start = f64::NAN;
        if let Some((_, BlockCol::Cat(ids, labels))) = b.attrs.iter().find(|(name, c)| name == SERIES_CAMPAIGN && matches!(c, BlockCol::Cat(..))) {
            let first = ids[0];
            if ids[..n].iter().all(|&v| v == first) {
                campaign = labels.get(first as usize).cloned().unwrap_or_default();
            }
        }
        if let Some((_, BlockCol::Num(v))) = b.attrs.iter().find(|(name, c)| name == SERIES_START && matches!(c, BlockCol::Num(_))) {
            real_start = v[..n].iter().map(|&t| t as f64).find(|t| t.is_finite()).unwrap_or(f64::NAN);
        }
        if let Some((_, labels)) = &b.session {
            if labels.len() == 1 {
                if let Some(exact) = crate::build::stamp_seconds(&labels[0]) {
                    if !real_start.is_finite() || (exact - real_start).abs() < 300.0 {
                        real_start = exact;
                    }
                }
            }
        }
        self.b_campaign.push(campaign);
        self.b_real.push(real_start);

        ids(&b.team, &mut self.team, &mut self.team_dict);

        // The attributes, the file-origin column after the block's own.
        let past = given_up_past(self.max_interned, base + n);
        let mut cols = b.attrs;
        if let Some(name) = b.source_name {
            cols.push((crate::build::SOURCE_COLUMN.to_owned(), BlockCol::Cat(vec![0; n], vec![name])));
        }
        for (name, col) in cols {
            let past = if self.by_hand.contains(&name) { self.max_interned } else { past };
            if self.overflowed.contains_key(&name) {
                continue;
            }
            if !self.nums.contains_key(&name) && !self.cats.contains_key(&name) {
                self.order.push(name.clone());
            }
            match col {
                BlockCol::Num(v) => {
                    let absent = crate::build::absent_value(&name);
                    let out = self.nums.entry(name).or_insert_with(|| zeros(0, cap));
                    out.resize(base, absent);
                    out.extend(v.iter().take(n).copied().chain(std::iter::repeat(absent)).take(n));
                }
                BlockCol::Cat(v, labels) => {
                    let (out, dict) = self.cats.entry(name.clone()).or_insert_with(|| {
                        // Index 0 is the empty label, so back-filled rows read as missing.
                        let mut d = Dict::new();
                        d.intern("");
                        (zeros(base, cap), d)
                    });
                    let Some(remap) = remap_within(&labels, dict, past) else {
                        // Too many values to be anything but an id: given up now, and in every later block.
                        self.overflowed.insert(name.clone(), past);
                        self.cats.remove(&name);
                        continue;
                    };
                    out.resize(base, 0);
                    push_ids(out, &v[..n.min(v.len())], &remap);
                    out.resize(base + n, 0);
                }
            }
        }
        // Columns this block lacks still need its rows: without a value (NaN, the empty label), not a 0 nobody recorded.
        let total = base + n;
        for (name, v) in self.nums.iter_mut() {
            v.resize(total, crate::build::absent_value(name));
        }
        for (v, _) in self.cats.values_mut() {
            v.resize(total, 0);
        }
        self.rows = total;
        self.touched = Instant::now();
        Ok(())
    }

    /// The merged load, for `build::finish`.
    pub(crate) fn gathered(mut self) -> Gathered {
        let t = Instant::now();
        let mut attrs = Vec::with_capacity(self.order.len());
        for name in std::mem::take(&mut self.order) {
            if let Some(v) = self.nums.remove(&name) {
                attrs.push((name, Gath::Num(v)));
            } else if let Some(&max) = self.overflowed.get(&name) {
                attrs.push((name, Gath::Overflowed(max)));
            } else if let Some((v, d)) = self.cats.remove(&name) {
                attrs.push((name, Gath::Cat(v, d.labels)));
            }
        }
        Gathered {
            n: self.rows,
            outcomes: Vec::new(),
            sources: self.sources,
            rejected: self.rejected,
            time_absolute: self.time_absolute,
            x: self.x,
            y: self.y,
            z: self.z,
            time: self.time,
            yaw: self.yaw,
            pitch: self.pitch,
            person: self.person,
            team: self.team,
            session: self.session,
            person_dict: self.person_dict,
            team_dict: self.team_dict,
            session_dict: self.session_dict,
            attrs,
            b_start: self.b_start,
            b_session: self.b_session,
            b_campaign: self.b_campaign,
            b_real: self.b_real,
            kept: None,
            deferred: false,
            read_ms: (t - self.started).as_secs_f64() * 1e3,
            merge_ms: t.elapsed().as_secs_f64() * 1e3,
        }
    }
}

/// Which slot of a CSV scan feeds which role, as `ingestCsv` laid them out.
#[derive(Debug, Clone, Default)]
pub struct CsvRoles {
    pub axes: [Option<usize>; 3],
    pub yaw: Option<usize>,
    pub pitch: Option<usize>,
    pub dir: [Option<usize>; 3],
    /// The wide number slot, or with `iso` the text slot.
    pub time: Option<usize>,
    pub iso: bool,
    pub person: Option<usize>,
    pub team: Option<usize>,
    pub session: Option<usize>,
    /// Name, numeric, slot (a number slot or a text slot).
    pub extra: Vec<(String, bool, usize)>,
}

/// `TIME_SCALE` (src/data/ingest.ts): seconds per unit.
fn time_scale(unit: &str) -> f64 {
    match unit {
        "milliseconds" | "unix_milliseconds" => 1e-3,
        "microseconds" => 1e-6,
        "nanoseconds" => 1e-9,
        _ => 1.0,
    }
}

/// `isAbsoluteUnit` (src/data/ingest.ts).
fn is_absolute(unit: &str) -> bool {
    matches!(unit, "unix_seconds" | "unix_milliseconds" | "iso8601")
}

/// `v || 0`, as a double.
#[inline]
fn or_zero(v: f32) -> f64 {
    if v.is_nan() || v == 0.0 {
        0.0
    } else {
        v as f64
    }
}

/// The block `ingestCsv` makes of a scan (`remapAxesInPlace`, `timeFromNumbers`, `buildLookFrom`,
/// the attributes), and with ISO-8601 times the time column's ids, its labels left for the page to read.
pub fn csv_block(mut c: CsvColumns, roles: &CsvRoles, m: &Mapping, degrees: bool) -> (PageBlock, Option<(Vec<u32>, Vec<String>)>) {
    let rows = c.rows;
    let mut take_num = |slot: Option<usize>| -> Option<Vec<f32>> { slot.map(|s| std::mem::take(&mut c.numbers[s])) };
    let ax = take_num(roles.axes[0]);
    let ay = take_num(roles.axes[1]);
    let az = take_num(roles.axes[2]);
    let yaw_raw = take_num(roles.yaw);
    let pitch_raw = take_num(roles.pitch);
    let dx = take_num(roles.dir[0]);
    let dy = take_num(roles.dir[1]);
    let dz = take_num(roles.dir[2]);
    let extra_nums: Vec<Option<Vec<f32>>> = roles.extra.iter().map(|(_, num, s)| if *num { take_num(Some(*s)) } else { None }).collect();

    // An unmapped axis is zero; scale, flips, and Z-up relabelled to Y-up, in float32 as the page's arrays are.
    let sc = if m.scale != 0.0 { m.scale } else { 1.0 };
    let sgn = |b: bool| if b { -1.0 } else { 1.0 };
    let (sx, sy, sz) = (sgn(m.flip[0]) * sc, sgn(m.flip[1]) * sc, sgn(m.flip[2]) * sc);
    let scaled = |v: Option<Vec<f32>>, k: f64| -> Vec<f32> {
        match v {
            Some(mut v) => {
                v.truncate(rows);
                v.resize(rows, 0.0);
                v.iter_mut().for_each(|a| *a = (*a as f64 * k) as f32);
                v
            }
            None => vec![0.0; rows],
        }
    };
    let (x, y, z) = if m.up_z { (scaled(ax, sx), scaled(az, sz), scaled(ay, sy)) } else { (scaled(ax, sx), scaled(ay, sy), scaled(az, sz)) };

    let mut iso = None;
    let time = match roles.time {
        Some(s) if roles.iso => {
            let d = std::mem::take(&mut c.texts[s]);
            let (labels, ids) = d.into_parts();
            iso = Some((ids, labels));
            None
        }
        Some(_) => {
            let k = time_scale(&m.time_unit);
            c.wide.take().map(|w| w.iter().take(rows).map(|&v| if v.is_finite() { v * k } else { f64::NAN }).collect::<Vec<f64>>())
        }
        None => None,
    };

    let (mut yaw, mut pitch) = (None, None);
    match &m.look {
        Look::YawPitch { .. } => {
            if let Some(yr) = &yaw_raw {
                let k = if degrees { std::f64::consts::PI / 180.0 } else { 1.0 };
                yaw = Some(yr.iter().take(rows).map(|&v| (or_zero(v) * k) as f32).collect::<Vec<f32>>());
                pitch = pitch_raw.as_ref().map(|p| p.iter().take(rows).map(|&v| (or_zero(v) * k) as f32).collect::<Vec<f32>>());
            }
        }
        Look::Vector { .. } => {
            if let (Some(dx), Some(dy), Some(dz)) = (&dx, &dy, &dz) {
                let (gx, gy, gz) = (sgn(m.flip[0]), sgn(m.flip[1]), sgn(m.flip[2]));
                let (mut oy, mut op) = (Vec::with_capacity(rows), Vec::with_capacity(rows));
                for i in 0..rows {
                    let wx = or_zero(dx[i]) * gx;
                    let wy = if m.up_z { or_zero(dz[i]) * gz } else { or_zero(dy[i]) * gy };
                    let wz = if m.up_z { or_zero(dy[i]) * gy } else { or_zero(dz[i]) * gz };
                    oy.push(wx.atan2(-wz) as f32);
                    op.push(wy.atan2(wx.hypot(wz)) as f32);
                }
                yaw = Some(oy);
                pitch = Some(op);
            }
        }
        Look::None => {}
    }

    let mut text = |slot: Option<usize>| -> Option<(Vec<u32>, Vec<String>)> {
        slot.map(|s| {
            let (labels, ids) = std::mem::take(&mut c.texts[s]).into_parts();
            (ids, labels)
        })
    };
    let person = text(roles.person);
    let team = text(roles.team);
    let session = text(roles.session);
    let mut attrs = Vec::with_capacity(roles.extra.len());
    for ((name, num, slot), v) in roles.extra.iter().zip(extra_nums) {
        if *num {
            attrs.push((name.clone(), BlockCol::Num(v.unwrap_or_default())));
        } else {
            let (ids, labels) = text(Some(*slot)).unwrap();
            attrs.push((name.clone(), BlockCol::Cat(ids, labels)));
        }
    }
    let block = PageBlock {
        rows,
        rejected: c.rejected,
        filtered: c.filtered,
        time_absolute: is_absolute(&m.time_unit),
        x,
        y,
        z,
        time,
        yaw,
        pitch,
        person,
        team,
        session,
        attrs,
        source_name: None,
    };
    (block, iso)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(rows: usize, person: &[&str], ids: Vec<u32>) -> PageBlock {
        PageBlock {
            rows,
            x: (0..rows).map(|i| i as f32).collect(),
            y: vec![0.0; rows],
            z: vec![0.0; rows],
            time: Some((0..rows).map(|i| i as f64).collect()),
            person: Some((ids, person.iter().map(|s| s.to_string()).collect())),
            ..Default::default()
        }
    }

    #[test]
    fn dictionaries_are_shared_in_first_seen_order() {
        let mut s = Session::new(0);
        s.append(block(2, &["b", "a"], vec![0, 1])).unwrap();
        s.append(block(2, &["a", "c"], vec![1, 0])).unwrap();
        let g = s.gathered();
        assert_eq!(g.person_dict.labels, vec!["b", "a", "c"]);
        assert_eq!(g.person.unwrap(), vec![0, 1, 2, 1]);
        assert_eq!(g.sources, 2);
    }

    #[test]
    fn columns_that_appear_part_way_are_back_filled() {
        let mut s = Session::new(0);
        s.append(block(2, &["a"], vec![0, 0])).unwrap();
        let mut b = block(1, &["a"], vec![0]);
        b.attrs.push(("speed".into(), BlockCol::Num(vec![5.0])));
        b.attrs.push(("gear".into(), BlockCol::Cat(vec![0], vec!["low".into()])));
        b.attrs.push(("alive".into(), BlockCol::Num(vec![0.0])));
        b.yaw = Some(vec![1.0]);
        s.append(b).unwrap();
        s.append(block(1, &["a"], vec![0])).unwrap();
        let g = s.gathered();
        assert_eq!(g.yaw.unwrap(), vec![0.0, 0.0, 1.0, 0.0]);
        let names: Vec<&str> = g.attrs.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, vec!["speed", "gear", "alive"]);
        // Nobody is dead in a file that never says who is alive.
        assert!(matches!(&g.attrs[2].1, Gath::Num(v) if v == &vec![1.0, 1.0, 0.0, 1.0]));
        match &g.attrs[0].1 {
            Gath::Num(v) => {
                assert_eq!(v[2], 5.0);
                assert!([0, 1, 3].iter().all(|&i| v[i].is_nan()));
            }
            _ => panic!(),
        }
        match &g.attrs[1].1 {
            Gath::Cat(v, l) => {
                assert_eq!(v, &vec![0, 0, 1, 0]);
                assert_eq!(l, &vec!["".to_string(), "low".into()]);
            }
            _ => panic!(),
        }
    }

    #[test]
    fn a_column_past_the_interned_ceiling_is_given_up_for_good() {
        let mut s = Session::new(0).with_max_interned(3);
        let mut b = block(2, &["a"], vec![0, 0]);
        b.attrs.push(("id".into(), BlockCol::Cat(vec![0, 1], vec!["x".into(), "y".into()])));
        s.append(b).unwrap();
        let mut b = block(1, &["a"], vec![0]);
        b.attrs.push(("id".into(), BlockCol::Cat(vec![0], vec!["z".into()])));
        s.append(b).unwrap();
        let mut b = block(1, &["a"], vec![0]);
        b.attrs.push(("id".into(), BlockCol::Cat(vec![0], vec!["x".into()])));
        s.append(b).unwrap();
        let g = s.gathered();
        assert!(matches!(g.attrs[0].1, Gath::Overflowed(3)));
        assert_eq!(g.n, 4);
    }

    #[test]
    fn a_block_of_one_session_says_so() {
        let mut s = Session::new(0);
        let mut b = block(2, &["a"], vec![0, 0]);
        b.session = Some((vec![0, 0], vec!["m 2024-05-01 10:00".into()]));
        s.append(b).unwrap();
        let mut b = block(2, &["a"], vec![0, 0]);
        b.session = Some((vec![0, 1], vec!["p".into(), "q".into()]));
        s.append(b).unwrap();
        let g = s.gathered();
        assert_eq!(g.b_session, vec![0, -1]);
        assert_eq!(g.b_real[0], 1714557600.0);
        assert!(g.b_real[1].is_nan());
    }
}
