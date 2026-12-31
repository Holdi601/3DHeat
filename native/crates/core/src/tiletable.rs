//! Heat tiles of CSV and ACMI files (Stage 6): the rows read once whole by the
//! core's own readers (`csv.rs`, `acmi.rs`), the columns a pyramid needs kept in
//! memory, and cut into groups of `TABLE_GROUP_ROWS` rows with each numeric
//! column's span and nulls per group - what a Parquet file's row groups and their
//! statistics give - so the pyramid's build (extent, shuffle, pruning, deltas)
//! treats them as it treats a Parquet file.
//!
//! A recording gets the near-miss rows the page would add (`acmi_nearmiss.rs`).
//!
//! Read tables stay cached by file (path, size, modified time) up to a byte
//! budget, the columns of each added as queries ask for them: a build polled
//! every few milliseconds, or a time window moved, never reads the file again.
//!
//! A `.3dheat` container's tables (members) are read the same way: a CSV / ACMI
//! member as a table, cached by the container's stamp and the member's name; a
//! Parquet member in place where it is stored, inflated once and kept (within
//! the same budget) where it is deflated (`member_bytes`).

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use anyhow::{anyhow, bail, Result};
use bytes::Bytes;

use crate::acmi_nearmiss::Added;
use crate::filter::{Clause, Test};
use crate::parquet::{Kind, Out, Spec};
use crate::source::Format;
use crate::table::{Column, Dict};

/// Rows a table's group holds: the unit of the shuffle, the statistics and the deltas.
pub const TABLE_GROUP_ROWS: usize = 1 << 20;

/// What a pyramid reads of a column: numbers, or text (a split, a set clause).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Want {
    Number,
    Text,
}

/// A column as kept: its values and, for numbers, per group of `TABLE_GROUP_ROWS` (or the table's
/// group) the (lowest, highest) of its finite values (None: none) and its non-finite count.
pub struct Col {
    pub data: Column,
    stats: Vec<(Option<(f64, f64)>, u64)>,
}

impl Col {
    pub fn new(data: Column, group: usize) -> Self {
        let stats = match &data {
            Column::Num(v) => v.chunks(group.max(1)).map(span_of).collect(),
            Column::Text(_) => Vec::new(),
        };
        Self { data, stats }
    }
}

/// A table in memory, its rows in groups.
pub struct TableFile {
    rows: usize,
    group: usize,
    columns: HashMap<String, Arc<Col>>,
}

impl TableFile {
    /// `columns` of `rows` rows each, in groups of `group` (the one their statistics were made for).
    pub fn new(columns: HashMap<String, Arc<Col>>, rows: usize, group: usize) -> Self {
        Self { rows, group: group.max(1), columns }
    }

    /// From plain columns (tests, small tables).
    pub fn of(columns: HashMap<String, Column>, rows: usize, group: usize) -> Self {
        Self::new(columns.into_iter().map(|(n, c)| (n, Arc::new(Col::new(c, group)))).collect(), rows, group)
    }

    fn stat(&self, g: usize, name: &str) -> Option<&(Option<(f64, f64)>, u64)> {
        self.columns.get(name)?.stats.get(g)
    }

    pub fn rows(&self) -> u64 {
        self.rows as u64
    }

    pub fn row_groups(&self) -> usize {
        self.rows.div_ceil(self.group)
    }

    pub fn group_rows(&self, g: usize) -> u64 {
        (self.rows.min((g + 1) * self.group) - (g * self.group).min(self.rows)) as u64
    }

    pub fn group_span(&self, g: usize, name: &str) -> Option<(f64, f64)> {
        self.stat(g, name)?.0
    }

    pub fn group_nulls(&self, g: usize, name: &str) -> Option<u64> {
        Some(self.stat(g, name)?.1)
    }

    /// Whether `clauses` may keep rows of group `g`: a range whose span the group's numbers miss
    /// keeps none; a clause on a column the table lacks keeps none unless it keeps a missing value.
    pub fn group_may_match(&self, g: usize, clauses: &[Clause]) -> bool {
        for c in crate::filter::active(clauses) {
            let t = c.compile();
            if !self.columns.contains_key(c.column()) {
                if t.null() {
                    continue;
                }
                return false;
            }
            if let (Clause::Range { min, max, .. }, Some(st)) = (&c, self.stat(g, c.column())) {
                let (lo, hi) = (min.unwrap_or(f64::NEG_INFINITY), max.unwrap_or(f64::INFINITY));
                match st.0 {
                    Some((a, b)) if b < lo || a > hi => return false,
                    None => return false,
                    _ => {}
                }
            }
        }
        true
    }

    /// Group `g`'s `specs`, only the rows `clauses` keep (the Parquet reader's rules).
    pub fn read_group_where(&self, g: usize, specs: &[Spec], clauses: &[Clause]) -> Result<Vec<Out>> {
        for s in specs {
            if !self.columns.contains_key(&s.name) {
                bail!("the file has no column {}", s.name);
            }
        }
        let (a, b) = ((g * self.group).min(self.rows), ((g + 1) * self.group).min(self.rows));
        let mut tests: Vec<(&Column, Test)> = Vec::new();
        for c in crate::filter::active(clauses) {
            let t = c.compile();
            match self.columns.get(c.column()) {
                Some(col) => tests.push((&col.data, t)),
                None if t.null() => {}
                None => return Ok(specs.iter().map(|s| Out::new(s.kind, 0)).collect()),
            }
        }
        let keep: Vec<usize> = (a..b)
            .filter(|&i| {
                tests.iter().all(|(col, t)| match col {
                    Column::Num(v) => v[i].is_finite() && t.number(v[i]) || !v[i].is_finite() && t.null(),
                    Column::Text(d) => t.text(&d.labels[d.ids[i] as usize]),
                })
            })
            .collect();
        Ok(specs
            .iter()
            .map(|s| {
                let col = &self.columns[&s.name].data;
                match (s.kind, col) {
                    (Kind::F64 | Kind::F32, Column::Num(v)) => Out::F64(keep.iter().map(|&i| v[i]).collect()),
                    (Kind::F64 | Kind::F32, Column::Text(d)) => Out::F64(keep.iter().map(|&i| crate::jsnum::js_number(&d.labels[d.ids[i] as usize])).collect()),
                    (Kind::Dict, Column::Text(d)) => Out::Dict(Dict::with_parts(d.labels.clone(), keep.iter().map(|&i| d.ids[i]).collect())),
                    (Kind::Dict, Column::Num(v)) => {
                        let mut d = Dict::new();
                        for &i in &keep {
                            d.push(&if v[i].is_finite() { crate::jsnum::js_string(v[i]) } else { String::new() });
                        }
                        Out::Dict(d)
                    }
                }
            })
            .collect())
    }

}

fn span_of(v: &[f64]) -> (Option<(f64, f64)>, u64) {
    let (mut lo, mut hi, mut bad) = (f64::INFINITY, f64::NEG_INFINITY, 0u64);
    for &x in v {
        if x.is_finite() {
            lo = lo.min(x);
            hi = hi.max(x);
        } else {
            bad += 1;
        }
    }
    ((lo <= hi).then_some((lo, hi)), bad)
}

// ---------------------------------------------------------------- reading the files

/// The delimiter the web app picks (`detectDelimiter`, `src/data/csv.ts`): the one giving the same
/// field count (at least 2) on each of the first 20 non-empty lines, else the one giving the most.
pub fn detect_delimiter(text: &str) -> u8 {
    let lines: Vec<&str> = text.split('\n').map(|l| l.trim_end_matches('\r')).filter(|l| !l.trim().is_empty()).take(20).collect();
    let mut best = (b',', -1i64);
    for d in [b',', b';', b'\t', b'|'] {
        let Some(first) = lines.first().map(|l| split_line(l, d).len()) else { break };
        if first < 2 {
            continue;
        }
        let consistent = lines.iter().all(|l| split_line(l, d).len() == first);
        let score = if consistent { 1000 } else { 0 } + first as i64;
        if score > best.1 {
            best = (d, score);
        }
    }
    best.0
}

/// One line's fields, double quotes honoured (`splitCsvLine`).
fn split_line(line: &str, d: u8) -> Vec<String> {
    let b = line.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        let mut f = Vec::new();
        if i < b.len() && b[i] == b'"' {
            i += 1;
            while i < b.len() {
                if b[i] == b'"' {
                    if i + 1 < b.len() && b[i + 1] == b'"' {
                        f.push(b'"');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                f.push(b[i]);
                i += 1;
            }
            while i < b.len() && b[i] != d {
                i += 1;
            }
        } else {
            while i < b.len() && b[i] != d {
                f.push(b[i]);
                i += 1;
            }
        }
        out.push(String::from_utf8_lossy(&f).into_owned());
        if i < b.len() && b[i] == d {
            i += 1;
            continue;
        }
        return out;
    }
}

/// The CSV's header: the delimiter and the column names (an empty one is `column_<i>`).
fn csv_header(bytes: &[u8]) -> (u8, Vec<String>) {
    let head = &bytes[..bytes.len().min(1 << 20)];
    let text = String::from_utf8_lossy(head);
    let text = text.trim_start_matches('\u{feff}');
    let d = detect_delimiter(text);
    let first = text.split('\n').map(|l| l.trim_end_matches('\r')).find(|l| !l.trim().is_empty()).unwrap_or("");
    let names = split_line(first, d).into_iter().enumerate().map(|(i, c)| if c.is_empty() { format!("column_{i}") } else { c }).collect();
    (d, names)
}

/// `wants` of a CSV's columns, read in one scan: numbers as f64 (the time's at full width when it
/// is `wide`, the rest as the viewer reads them, f32), texts dictionary-encoded.
fn read_csv(bytes: &[u8], wants: &[(String, Want)], wide: Option<&str>) -> Result<(HashMap<String, Column>, usize)> {
    let (delimiter, names) = csv_header(bytes);
    let index = |n: &str| names.iter().position(|c| c == n);
    let mut number_columns = Vec::new();
    let mut number_names = Vec::new();
    let mut text_columns = Vec::new();
    let mut text_names = Vec::new();
    let mut wide_slot = None;
    for (n, w) in wants {
        let Some(i) = index(n) else { continue };
        match w {
            Want::Number => {
                if wide == Some(n.as_str()) && wide_slot.is_none() {
                    wide_slot = Some(number_columns.len());
                }
                number_columns.push(i);
                number_names.push(n.clone());
            }
            Want::Text => {
                text_columns.push(i);
                text_names.push(n.clone());
            }
        }
    }
    let plan = crate::csv::CsvPlan { delimiter, number_columns, wide_slot, text_columns, axis_slots: [None; 3], number_tests: vec![], text_tests: vec![], stride: 1, has_header: true };
    let got = crate::csv::scan_csv(bytes, &plan)?;
    let mut out = HashMap::new();
    for (k, n) in number_names.into_iter().enumerate() {
        let v: Vec<f64> = if Some(k) == wide_slot { got.wide.clone().unwrap_or_default() } else { got.numbers[k].iter().map(|&x| x as f64).collect() };
        out.insert(n, Column::Num(v));
    }
    for (k, n) in text_names.into_iter().enumerate() {
        out.insert(n, Column::Text(got.texts[k].clone()));
    }
    Ok((out, got.rows))
}

/// A file's table as cached: the columns read so far (by kind).
struct Cached {
    rows: usize,
    columns: HashMap<(String, Want), Arc<Col>>,
    /// Every column of the file (an ACMI recording is read whole).
    whole: bool,
    /// Asked for and not in the file: never read for again.
    absent: std::collections::HashSet<(String, Want)>,
    /// A recording's near misses: their own columns, written out as they are asked for.
    near: Option<Arc<Added>>,
    used: u64,
}

impl Cached {
    fn bytes(&self) -> u64 {
        self.columns
            .values()
            .map(|c| match &c.data {
                Column::Num(v) => v.len() as u64 * 8,
                Column::Text(d) => d.ids.len() as u64 * 4,
            })
            .sum::<u64>()
            + self.near.as_ref().map_or(0, |n| n.bytes())
    }
}

static CACHE: Mutex<Option<(HashMap<String, Cached>, u64)>> = Mutex::new(None);

/// The read tables kept at most (bytes): a quarter of the free memory, at least 1 GiB.
fn cache_budget() -> u64 {
    (crate::memory::available_bytes() / 4).max(1 << 30)
}

/// Deflated Parquet members, inflated: by stamp (container's version and member), the bytes and when last used.
static MEMBERS: Mutex<Option<(HashMap<String, (Bytes, u64)>, u64)>> = Mutex::new(None);

/// Member `member` of the container at `path`, as a reader reads it: a stored one a slice of the
/// container's mapping, a deflated one inflated once and kept by `stamp` (the least recently used
/// let go past the tables' budget).
pub fn member_bytes(path: &Path, member: &str, stamp: &str) -> Result<Bytes> {
    if let Some((m, clock)) = MEMBERS.lock().unwrap().as_mut() {
        *clock += 1;
        let now = *clock;
        if let Some(e) = m.get_mut(stamp) {
            e.1 = now;
            return Ok(e.0.clone());
        }
    }
    let file = crate::source::map(path)?;
    let c = crate::container::Container::open(&file)?;
    let e = c.entry(member).ok_or_else(|| anyhow!("{} has no member {member}", path.display()))?;
    if e.method == 0 {
        return Ok(file.slice(e.data as usize..(e.data + e.compressed) as usize));
    }
    let b = Bytes::from(crate::container::member_bytes(&file, e)?.into_owned());
    let mut guard = MEMBERS.lock().unwrap();
    let (m, clock) = guard.get_or_insert_with(|| (HashMap::new(), 0));
    *clock += 1;
    m.insert(stamp.to_owned(), (b.clone(), *clock));
    let budget = cache_budget();
    let mut total: u64 = m.values().map(|v| v.0.len() as u64).sum();
    while total > budget && m.len() > 1 {
        let Some(k) = m.iter().filter(|(k, _)| k.as_str() != stamp).min_by_key(|(_, v)| v.1).map(|(k, _)| k.clone()) else { break };
        total -= m.remove(&k).map_or(0, |v| v.0.len() as u64);
    }
    Ok(b)
}

/// File `path` (CSV or ACMI), or its member `member` when it is a `.3dheat` container, as a table
/// of (at least) `wants`, from the cache when it has them; `stamp` names the file's version (path,
/// size, modified time, and the member). `wide`: the number column kept at full width (the time).
pub fn open_table(path: &Path, member: &str, stamp: &str, wants: &[(String, Want)], wide: Option<&str>) -> Result<Arc<TableFile>> {
    let name = if member.is_empty() { path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() } else { member.rsplit('/').next().unwrap_or(member).to_owned() };
    let format = crate::source::format_of(&name);
    // What the cache lacks. No lock is held while a file is read: the readers run on the thread
    // pool, and a pool thread waiting on a lock could be the one the reading waits for.
    let missing: Option<Vec<(String, Want)>> = {
        let mut guard = CACHE.lock().unwrap();
        let (tables, _) = guard.get_or_insert_with(|| (HashMap::new(), 0));
        match tables.get(stamp) {
            Some(c) if c.whole => None,
            Some(c) => Some(wants.iter().filter(|w| !c.columns.contains_key(w) && !c.absent.contains(w)).cloned().collect::<Vec<_>>()).filter(|m| !m.is_empty()),
            None => Some(wants.to_vec()),
        }
    };
    if let Some(missing) = missing {
        let bytes = if member.is_empty() { crate::source::map(path)? } else { crate::source::open(path, member)?.bytes };
        let mut near = None;
        let (cols, rows, whole): (HashMap<(String, Want), Arc<Col>>, usize, bool) = match format {
            Format::Acmi => {
                let text = crate::acmi::acmi_text(&bytes)?;
                let stem = name.clone();
                let stem = stem.strip_suffix(".zip.acmi").or_else(|| stem.strip_suffix(".txt.acmi")).or_else(|| stem.strip_suffix(".acmi")).unwrap_or(&stem).to_owned();
                let mut t = crate::acmi::parse_acmi(&text, &stem);
                drop(text);
                near = crate::acmi_nearmiss::add_near_misses(&mut t).map(Arc::new);
                let m = t
                    .columns
                    .into_iter()
                    .zip(t.data)
                    .map(|(n, c)| {
                        let w = if c.is_numeric() { Want::Number } else { Want::Text };
                        ((n, w), Arc::new(Col::new(c, TABLE_GROUP_ROWS)))
                    })
                    .collect();
                (m, t.rows, true)
            }
            Format::Csv => {
                let (m, rows) = read_csv(&bytes, &missing, wide)?;
                let m = m
                    .into_iter()
                    .map(|(n, c)| {
                        let w = if c.is_numeric() { Want::Number } else { Want::Text };
                        ((n, w), Arc::new(Col::new(c, TABLE_GROUP_ROWS)))
                    })
                    .collect();
                (m, rows, false)
            }
            _ => bail!("not a table file: {}", path.display()),
        };
        let mut guard = CACHE.lock().unwrap();
        let (tables, clock) = guard.get_or_insert_with(|| (HashMap::new(), 0));
        *clock += 1;
        let now = *clock;
        let e = tables.entry(stamp.to_owned()).or_insert_with(|| Cached { rows, columns: HashMap::new(), whole: false, absent: Default::default(), near: None, used: now });
        e.rows = rows;
        e.whole |= whole;
        e.near = near.or(e.near.take());
        for w in &missing {
            if !cols.contains_key(w) {
                e.absent.insert(w.clone());
            }
        }
        e.columns.extend(cols);
        // Within the budget, the least recently used first out (never the one just read).
        let budget = cache_budget();
        let mut total: u64 = tables.values().map(|c| c.bytes()).sum();
        while total > budget && tables.len() > 1 {
            let Some(k) = tables.iter().filter(|(k, _)| k.as_str() != stamp).min_by_key(|(_, c)| c.used).map(|(k, _)| k.clone()) else { break };
            total -= tables.remove(&k).map(|c| c.bytes()).unwrap_or(0);
        }
    }
    let mut guard = CACHE.lock().unwrap();
    let (tables, clock) = guard.get_or_insert_with(|| (HashMap::new(), 0));
    *clock += 1;
    let now = *clock;
    let c = tables.get_mut(stamp).ok_or_else(|| anyhow::anyhow!("{} let go while read", path.display()))?;
    c.used = now;
    if let Some(near) = c.near.clone() {
        for (n, _) in wants {
            if [Want::Number, Want::Text].iter().any(|&w| c.columns.contains_key(&(n.clone(), w))) {
                continue;
            }
            if let Some(col) = near.column(n, c.rows) {
                let w = if col.is_numeric() { Want::Number } else { Want::Text };
                c.columns.insert((n.clone(), w), Arc::new(Col::new(col, TABLE_GROUP_ROWS)));
            }
        }
    }
    // By name: the kind asked for, else the one there is.
    let mut cols = HashMap::new();
    for ((n, w), col) in &c.columns {
        let wanted = wants.iter().any(|(wn, ww)| wn == n && ww == w);
        if wanted || !cols.contains_key(n) {
            cols.insert(n.clone(), col.clone());
        }
    }
    let rows = c.rows;
    drop(guard);
    Ok(Arc::new(TableFile::new(cols, rows, TABLE_GROUP_ROWS)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> TableFile {
        let mut cols = HashMap::new();
        cols.insert("x".to_string(), Column::Num((0..10).map(|i| i as f64).collect()));
        cols.insert("t".to_string(), Column::Num(vec![0.0, 1.0, 2.0, f64::NAN, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0]));
        let mut d = Dict::new();
        for s in ["a", "b", "a", "c", "", "a", "b", "b", "a", "c"] {
            d.push(s);
        }
        cols.insert("team".to_string(), Column::Text(d));
        TableFile::of(cols, 10, 4)
    }

    #[test]
    fn groups_and_their_statistics() {
        let t = table();
        assert_eq!((t.rows(), t.row_groups(), t.group_rows(0), t.group_rows(2)), (10, 3, 4, 2));
        assert_eq!(t.group_span(0, "t"), Some((0.0, 2.0)));
        assert_eq!(t.group_nulls(0, "t"), Some(1));
        assert_eq!(t.group_span(2, "x"), Some((8.0, 9.0)));
        let r = |lo: f64, hi: f64| vec![Clause::Range { column: "t".into(), min: Some(lo), max: Some(hi) }];
        assert!(!t.group_may_match(0, &r(5.0, 6.0)));
        assert!(t.group_may_match(1, &r(5.0, 6.0)));
        assert!(!t.group_may_match(0, &[Clause::Set { column: "nope".into(), values: vec!["a".into()] }]));
        assert!(t.group_may_match(0, &[Clause::Set { column: "nope".into(), values: vec!["".into()] }]));
    }

    #[test]
    fn reads_a_group_where_the_clauses_keep_rows() {
        let t = table();
        let specs = [Spec { name: "x".into(), kind: Kind::F64 }, Spec { name: "team".into(), kind: Kind::Dict }, Spec { name: "t".into(), kind: Kind::Dict }];
        let out = t.read_group_where(1, &specs, &[Clause::Set { column: "team".into(), values: vec!["a".into(), "b".into()] }]).unwrap();
        let (Out::F64(x), Out::Dict(team), Out::Dict(tt)) = (&out[0], &out[1], &out[2]) else { panic!() };
        // Group 1 is rows 4..8: "", a, b, b.
        assert_eq!(x, &vec![5.0, 6.0, 7.0]);
        assert_eq!(team.ids.iter().map(|&i| team.labels[i as usize].as_str()).collect::<Vec<_>>(), ["a", "b", "b"]);
        assert_eq!(tt.ids.iter().map(|&i| tt.labels[i as usize].as_str()).collect::<Vec<_>>(), ["5", "6", "7"]);
        // A non-finite time fails a range.
        let out = t.read_group_where(0, &specs[..1], &[Clause::Range { column: "t".into(), min: Some(0.0), max: None }]).unwrap();
        assert!(matches!(&out[0], Out::F64(v) if v == &vec![0.0, 1.0, 2.0]));
    }

    #[test]
    fn delimiters_as_the_web_app_picks_them() {
        assert_eq!(detect_delimiter("a;b;c\n1;2;3\n"), b';');
        assert_eq!(detect_delimiter("a,b\n\"1,5\",2\n"), b',');
        assert_eq!(detect_delimiter("a\tb\n1\t2"), b'\t');
        assert_eq!(split_line("\"x \"\"y\"\"\",2,", b','), vec!["x \"y\"".to_string(), "2".into(), "".into()]);
    }
}
