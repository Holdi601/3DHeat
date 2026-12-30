//! Is a converted match good? Asked before the replay it was made from is
//! moved or deleted, and before an older conversion is replaced. Two answers:
//!
//! - broken: it does not open, a checksum is wrong, a table is cut off;
//! - doubts: it opens, but something says that not everything came over. The
//!   original then stays, whatever the settings say.
//!
//! A converter once wrote matches without a single person in them, and only
//! the original saved those matches: so the people are counted in the table
//! itself, not only believed from the match document.

use std::collections::HashSet;
use std::path::Path;

use anyhow::{anyhow, bail, Context, Result};
use heat3d_core::container::{member_bytes, Container};
use heat3d_core::parquet::{Kind as K, Out, ParquetFile, Spec};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::meta;

/// Why a match is not sure to hold all its replay held (the page has a sentence for each).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Doubt {
    /// Nobody is in it: no people, no units.
    Nobody,
    /// Shorter or longer than a match can be, or than its replay says.
    Length,
    /// The converter counted things it could not take over.
    Lost,
    /// The converter says it did not get to the end.
    Incomplete,
    /// The match document does not say whether everything was taken over.
    NoCheck,
    /// The converter gave no verdict of its own on the match (`heat3d_check`), or one this version cannot read.
    NoVerdict,
    /// The converter does not count what it could not read (its check `undecoded` says neither yes nor no).
    Uncounted,
    /// It does not say which converter version made it.
    NoVersion,
    /// Its parts carry no checksum.
    NoSum,
}

impl Doubt {
    pub fn code(self) -> String {
        serde_json::to_value(self).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Checked {
    pub doubts: Vec<Doubt>,
    /// People or units with a position in the table.
    pub units: usize,
    pub seconds: f64,
    pub rows: u64,
    /// The converter's own words on what is missing.
    pub reason: Option<String>,
    /// Every table says that its match is good.
    good: bool,
}

/// The converter's verdict in a table's metadata: `heat3d_check` { v: 1, verdict: "good" | "incomplete", reasons, unknown }.
/// Read from the written file, never from what the converter printed.
fn verdict(b: &bytes::Bytes, c: &mut Checked, first: bool) -> Result<()> {
    use parquet::file::reader::{FileReader, SerializedFileReader};
    let r = SerializedFileReader::new(b.clone())?;
    let kv = r.metadata().file_metadata().key_value_metadata();
    let v: Value = kv.into_iter().flatten().find(|e| e.key == "heat3d_check").and_then(|e| serde_json::from_str(e.value.as_deref()?).ok()).unwrap_or(Value::Null);
    let good = v["v"] == 1 && v["verdict"] == "good";
    c.good = good && (first || c.good);
    if v["v"] == 1 && v["verdict"] == "incomplete" {
        if !c.doubts.contains(&Doubt::Incomplete) {
            c.doubts.push(Doubt::Incomplete);
        }
        c.reason = c.reason.take().or_else(|| v.pointer("/reasons/0").and_then(Value::as_str).map(|s| s.chars().take(300).collect()));
    } else if !good && !c.doubts.contains(&Doubt::NoVerdict) {
        c.doubts.push(Doubt::NoVerdict);
    }
    // "Good" may leave this open: such a converter knows of nothing missing, but does not look for it either.
    let counted = v["checks"].as_array().into_iter().flatten().any(|k| k["id"] == "undecoded" && k["ok"] == true);
    if good && !counted && !c.doubts.contains(&Doubt::Uncounted) {
        c.doubts.push(Doubt::Uncounted);
    }
    Ok(())
}

/// A match shorter than this is a recording that broke off; longer than a day is a clock that went wrong.
const SHORTEST: f64 = 5.0;
const LONGEST: f64 = 26.0 * 3600.0;

/// What a table holds: who, for how long.
fn table(p: &ParquetFile, c: &mut Checked) -> Result<()> {
    if p.rows() == 0 {
        bail!("its table is empty");
    }
    c.rows += p.rows();
    let h: Value = p.hints().and_then(|h| serde_json::from_str(&h).ok()).unwrap_or(Value::Null);
    let col = |k: &str, d: &str| h.pointer(&format!("/columns/{k}")).and_then(Value::as_str).unwrap_or(d).to_owned();
    let (x, time, who) = (col("x", "x"), col("time", "time"), col("personId", "player"));
    let mut specs = Vec::new();
    for (n, kind) in [(&x, K::F64), (&time, K::F64), (&who, K::Dict)] {
        if !p.has_column(n) {
            return Ok(());
        }
        specs.push(Spec { name: n.clone(), kind });
    }
    let mut seen: HashSet<String> = HashSet::new();
    let (mut from, mut to) = (f64::MAX, f64::MIN);
    // A part of the table at a time: a long match has millions of rows.
    for g in 0..p.row_groups() {
        let r = p.read_group_where(g, &specs, &[])?;
        let [Out::F64(xs), Out::F64(ts), Out::Dict(d)] = &r[..] else { bail!("its table reads wrongly") };
        let mut who_is: HashSet<u32> = HashSet::new();
        for i in 0..xs.len() {
            if !xs[i].is_finite() {
                continue;
            }
            if ts[i].is_finite() {
                (from, to) = (from.min(ts[i]), to.max(ts[i]));
            }
            who_is.insert(d.ids[i]);
        }
        seen.extend(who_is.into_iter().filter_map(|k| d.labels.get(k as usize)).filter(|n| !matches!(n.as_str(), "" | "null" | "None")).cloned());
    }
    c.units = c.units.max(seen.len());
    if to > from {
        let unit = h.pointer("/columns/timeUnit").and_then(Value::as_str).unwrap_or("seconds");
        c.seconds = c.seconds.max((to - from) * if unit.contains("ms") || unit.contains("milli") { 1e-3 } else { 1.0 });
    }
    Ok(())
}

fn len(v: &Value, k: &str) -> usize {
    match v.get(k) {
        Some(Value::Array(a)) => a.len(),
        Some(Value::Object(o)) => o.len(),
        _ => 0,
    }
}

/// What the match document says of its own making.
fn document(d: &Value, game: Option<&str>, c: &mut Checked) {
    let mut doubt = |x: Doubt| if !c.doubts.contains(&x) { c.doubts.push(x) };
    match d.pointer("/selfCheck/completeness") {
        Some(k) => match k.get("lost").and_then(Value::as_f64) {
            Some(0.0) => {}
            Some(_) => doubt(Doubt::Lost),
            None => doubt(Doubt::NoCheck),
        },
        None => doubt(Doubt::NoCheck),
    }
    // `true`, or a list of what is missing.
    let says = |k: &str| match d.get(k) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::String(s)) => !s.is_empty(),
        _ => false,
    };
    if says("incomplete") || says("truncated") {
        doubt(Doubt::Incomplete);
    }
    // Every Ready or Not mission has people besides the players: suspects, civilians.
    if game == Some("readyornot") && len(d, "people") <= len(d, "players") {
        doubt(Doubt::Nobody);
    }
}

/// Every page of every column read: a cut or damaged table fails here.
fn read_whole(b: bytes::Bytes) -> Result<()> {
    use parquet::file::reader::{FileReader, SerializedFileReader};
    let r = SerializedFileReader::new(b)?;
    for g in 0..r.num_row_groups() {
        let g = r.get_row_group(g)?;
        for c in 0..g.num_columns() {
            let mut pages = g.get_column_page_reader(c)?;
            while pages.get_next_page()?.is_some() {}
        }
    }
    Ok(())
}

/// Checks a converted match. `length`: its replay's own length in seconds, when that is known.
/// An error: it is broken.
pub fn check(path: &Path, game: Option<&str>, length: Option<f64>) -> Result<Checked> {
    let mut c = Checked::default();
    let bytes = heat3d_core::source::map(path)?;
    if bytes.is_empty() {
        bail!("the file is empty");
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    let version;
    if name.ends_with(".3dheat") {
        let k = Container::open(&bytes)?;
        let man = &k.manifest;
        version = man.pointer("/converter/version").and_then(Value::as_str).is_some_and(|v| !v.is_empty());
        let mut doc = false;
        for m in man.get("members").and_then(Value::as_array).ok_or_else(|| anyhow!("it names no members"))? {
            let n = m.get("name").and_then(Value::as_str).ok_or_else(|| anyhow!("a member without a name"))?;
            let e = k.entry(n).ok_or_else(|| anyhow!("{n} is missing in it"))?;
            let b = member_bytes(&bytes, e).with_context(|| n.to_owned())?;
            match m.get("sha256").and_then(Value::as_str) {
                Some(s) if meta::hex(&Sha256::digest(&b)).eq_ignore_ascii_case(s) => {}
                Some(_) => bail!("{n}: the checksum is wrong"),
                None if c.doubts.contains(&Doubt::NoSum) => {}
                None => c.doubts.push(Doubt::NoSum),
            }
            match m.get("role").and_then(Value::as_str) {
                Some("table") => {
                    let whole: bytes::Bytes = match b {
                        // Stored: a piece of the file as it is mapped, nothing copied.
                        std::borrow::Cow::Borrowed(s) => bytes.slice_ref(s),
                        std::borrow::Cow::Owned(v) => v.into(),
                    };
                    let first = c.rows == 0;
                    verdict(&whole, &mut c, first).with_context(|| n.to_owned())?;
                    table(&ParquetFile::open(whole)?, &mut c).with_context(|| n.to_owned())?;
                }
                Some("match") => {
                    document(&serde_json::from_slice(&b).with_context(|| n.to_owned())?, game, &mut c);
                    doc = true;
                }
                _ => {}
            }
        }
        if !doc {
            c.doubts.push(Doubt::NoCheck);
        }
    } else if name.ends_with(".parquet") || name.ends_with(".pq") {
        read_whole(bytes.clone())?;
        verdict(&bytes, &mut c, true)?;
        table(&ParquetFile::open(bytes)?, &mut c)?;
        let stem = meta::display_stem(path);
        // The side tables of the match beside it.
        for e in std::fs::read_dir(path.parent().unwrap_or(Path::new(".")))?.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with(&format!("{stem}.")) && n.ends_with(".parquet") && e.path() != path {
                read_whole(heat3d_core::source::map(&e.path())?).with_context(|| n.clone())?;
            }
        }
        match std::fs::read(path.with_file_name(format!("{stem}.match.json"))) {
            Ok(b) => document(&serde_json::from_slice(&b).context("its match document")?, game, &mut c),
            Err(_) => c.doubts.push(Doubt::NoCheck),
        }
        // A loose table names its converter's version where its converter writes it; the queue knows it anyway.
        version = true;
    } else {
        bail!("not a match file");
    }
    // No table, no verdict. A good one stands in for the document's missing count, never for a count of losses.
    if c.good {
        c.doubts.retain(|d| *d != Doubt::NoCheck);
    } else if !c.doubts.iter().any(|d| matches!(d, Doubt::NoVerdict | Doubt::Incomplete)) {
        c.doubts.push(Doubt::NoVerdict);
    }
    if !version {
        c.doubts.push(Doubt::NoVersion);
    }
    if c.units == 0 && !c.doubts.contains(&Doubt::Nobody) {
        c.doubts.push(Doubt::Nobody);
    }
    let odd = length.is_some_and(|l| l > 60.0 && (c.seconds < l * 0.5 || c.seconds > l * 2.0));
    if c.seconds < SHORTEST || c.seconds > LONGEST || odd {
        c.doubts.push(Doubt::Length);
    }
    Ok(c)
}
