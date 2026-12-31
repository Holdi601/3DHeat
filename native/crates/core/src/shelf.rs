//! Recordings put aside for a search over many of them (`search.rs`): the columns of one after another, as packed as
//! the core keeps them, in a file of their own that is gone with the shelf. A search reads them as one table, the
//! recordings end to end, and holds only the columns of the ones it is at (`HOLD`), however many there are.
//!
//! People, teams and labels are numbered recording by recording; the viewer keeps the shared list
//! (`src/insights/many/shelf.ts`) and says with each recording what its numbers are in it.

use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};

use anyhow::{anyhow, bail, Context, Result};
use heat3d_search as search;
use serde::Deserialize;

use crate::dataset::{Elem, View};
use crate::packed::{self, Bytes, Form, Kept, Packed};

/// Bytes of columns read back that a shelf holds at a time.
pub const HOLD: usize = 256 << 20;
/// People, each counted once a match, that one search takes: its tables grow with them (about a kilobyte each).
pub const MOST_UNITS: usize = 2_000_000;
/// What the viewer knows the two ends of the road by (`src/insights/many/run.ts`).
pub const NO_DISK: &str = "no room on the disk for the search";
pub const TOO_MANY: &str = "too many people for one search";

/// What the viewer says of a column of the recording put aside.
#[derive(Debug, Clone, Deserialize)]
pub struct ColumnPlan {
    /// Its name on the shelf.
    pub name: String,
    /// Ids (labels, people, teams, sessions), else numbers.
    pub id: bool,
    /// The recording's own column; none: every row is `value`.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub value: Option<f64>,
    /// Per id of the recording, the one it has on the shelf; none: as they are.
    #[serde(default)]
    pub map: Option<Vec<u32>>,
    /// What the rows of recordings that had no such column read.
    #[serde(default)]
    pub absent: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct ShelfPlan {
    pub columns: Vec<ColumnPlan>,
}

struct Known {
    id: bool,
    absent: f64,
}

/// Bytes in the file.
#[derive(Clone, Copy)]
struct At {
    from: u64,
    len: usize,
}

enum Held {
    Same(f64),
    Whole(At, Elem),
    Narrow(At),
    Sparse { rest: f64, presence: At, elem: Elem, values: At },
}

struct Column {
    held: Held,
    elem: Elem,
    map: Option<Vec<u32>>,
}

struct Part {
    first: usize,
    rows: usize,
    columns: HashMap<String, Column>,
}

enum Loaded {
    Whole(Vec<u8>, Elem),
    Kept(Kept),
}

impl Loaded {
    fn bytes(&self) -> usize {
        match self {
            Loaded::Whole(b, _) => b.len(),
            Loaded::Kept(k) => k.bytes(),
        }
    }
    fn floats(&self, start: usize, out: &mut [f32]) {
        match self {
            Loaded::Whole(b, Elem::F32) => out.iter_mut().zip(b[start * 4..].as_chunks::<4>().0).for_each(|(o, w)| *o = f32::from_le_bytes(*w)),
            Loaded::Whole(b, e) => out.iter_mut().enumerate().for_each(|(j, o)| *o = id_at(b, *e, start + j) as f32),
            Loaded::Kept(k) => k.floats(start, out),
        }
    }
    fn ids(&self, start: usize, out: &mut [u32]) {
        match self {
            Loaded::Whole(b, e) => out.iter_mut().enumerate().for_each(|(j, o)| *o = id_at(b, *e, start + j)),
            Loaded::Kept(k) => k.ids(start, out),
        }
    }
}

fn id_at(b: &[u8], e: Elem, i: usize) -> u32 {
    match e {
        Elem::F32 => f32::from_le_bytes(b[i * 4..i * 4 + 4].try_into().unwrap()) as u32,
        Elem::U32 => u32::from_le_bytes(b[i * 4..i * 4 + 4].try_into().unwrap()),
        Elem::U16 => u16::from_le_bytes([b[i * 2], b[i * 2 + 1]]) as u32,
        Elem::U8 => b[i] as u32,
    }
}

/// The columns read back, the one asked for longest ago going first.
#[derive(Default)]
struct Hand {
    of: HashMap<(usize, String), (Arc<Loaded>, u64)>,
    bytes: usize,
    clock: u64,
}

pub struct Shelf {
    file: File,
    /// Its name goes with it where the system does not do that itself.
    _gone: Gone,
    len: Mutex<u64>,
    table: RwLock<Table>,
    hand: Mutex<Hand>,
    hold: usize,
}

#[derive(Default)]
struct Table {
    parts: Vec<Arc<Part>>,
    known: HashMap<String, Known>,
    rows: usize,
}

struct Gone(#[cfg_attr(windows, allow(dead_code))] std::path::PathBuf);

impl Drop for Gone {
    fn drop(&mut self) {
        // On Windows the system deletes it with its last handle, also after a crash.
        #[cfg(not(windows))]
        let _ = std::fs::remove_file(&self.0);
    }
}

fn open_file(dir: &Path) -> Result<(File, Gone)> {
    std::fs::create_dir_all(dir)?;
    let mut r = [0u8; 8];
    getrandom::fill(&mut r).map_err(|e| anyhow!("{e}"))?;
    let path = dir.join(format!("search-{}.tmp", r.iter().map(|b| format!("{b:02x}")).collect::<String>()));
    let mut o = File::options();
    o.read(true).write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_DELETE_ON_CLOSE, FILE_ATTRIBUTE_TEMPORARY; nobody else opens it.
        o.custom_flags(0x0400_0000).attributes(0x100).share_mode(4);
    }
    let file = o.open(&path).with_context(|| format!("{}", dir.display()))?;
    Ok((file, Gone(path)))
}

fn read_at(f: &File, at: At) -> std::io::Result<Vec<u8>> {
    let mut b = vec![0u8; at.len];
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileExt;
        let mut done = 0;
        while done < b.len() {
            let n = f.seek_read(&mut b[done..], at.from + done as u64)?;
            if n == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            done += n;
        }
    }
    #[cfg(unix)]
    std::os::unix::fs::FileExt::read_exact_at(f, &mut b, at.from)?;
    Ok(b)
}

fn write_at(f: &File, b: &[u8], from: u64) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileExt;
        let mut done = 0;
        while done < b.len() {
            let n = f.seek_write(&b[done..], from + done as u64)?;
            if n == 0 {
                return Err(std::io::ErrorKind::WriteZero.into());
            }
            done += n;
        }
        Ok(())
    }
    #[cfg(unix)]
    std::os::unix::fs::FileExt::write_all_at(f, b, from)
}

fn view_bytes(v: View<'_>) -> Vec<u8> {
    match v {
        View::F32(s) => s.iter().flat_map(|x| x.to_le_bytes()).collect(),
        View::U32(s) => s.iter().flat_map(|x| x.to_le_bytes()).collect(),
        View::U16(s) => s.iter().flat_map(|x| x.to_le_bytes()).collect(),
        View::U8(s) => s.to_vec(),
    }
}

impl Shelf {
    /// An empty one, its file in `dir`.
    pub fn new(dir: &Path, hold: usize) -> Result<Self> {
        let (file, gone) = open_file(dir)?;
        Ok(Shelf { file, _gone: gone, len: Mutex::new(0), table: Default::default(), hand: Default::default(), hold })
    }

    pub fn rows(&self) -> usize {
        self.table.read().unwrap().rows
    }

    /// Bytes on the disk.
    pub fn bytes(&self) -> u64 {
        *self.len.lock().unwrap()
    }

    fn write(&self, b: &[u8]) -> Result<At> {
        let mut len = self.len.lock().unwrap();
        write_at(&self.file, b, *len).context(NO_DISK)?;
        let at = At { from: *len, len: b.len() };
        *len += b.len() as u64;
        Ok(at)
    }

    /// Puts a recording of `rows` rows behind the others; `read` hands out its columns.
    pub fn add(&self, rows: usize, plan: &ShelfPlan, read: impl Fn(&str, &mut dyn FnMut(std::result::Result<View<'_>, &Kept>)) -> Result<()>) -> Result<()> {
        let mut columns = HashMap::new();
        for c in &plan.columns {
            let Some(from) = &c.from else {
                columns.insert(c.name.clone(), Column { held: Held::Same(c.value.unwrap_or(f64::NAN)), elem: if c.id { Elem::U32 } else { Elem::F32 }, map: None });
                continue;
            };
            let mut got: Option<Result<(Held, Elem)>> = None;
            read(from, &mut |v| {
                got = Some((|| {
                    Ok(match v {
                        Ok(v) if v.len() != rows => bail!("{from}: {} rows of {rows}", v.len()),
                        Ok(v) => (
                            match packed::pack(v) {
                                Packed::Whole => Held::Whole(self.write(&view_bytes(v))?, v.elem()),
                                Packed::Same(x) => Held::Same(x),
                                Packed::Narrow(b) => Held::Narrow(self.write(&b)?),
                                Packed::Sparse { rest, presence, elem, values, .. } => Held::Sparse { rest, presence: self.write(&packed::le_bytes(&presence))?, elem, values: self.write(&values)? },
                            },
                            v.elem(),
                        ),
                        Err(k) if k.rows != rows => bail!("{from}: {} rows of {rows}", k.rows),
                        Err(k) => (
                            match &k.form {
                                Form::Same(x) => Held::Same(*x),
                                Form::Narrow(b) => Held::Narrow(self.write(b.get())?),
                                Form::Sparse { rest, presence, elem, values } => Held::Sparse { rest: *rest, presence: self.write(presence.get())?, elem: *elem, values: self.write(values.get())? },
                            },
                            k.elem,
                        ),
                    })
                })());
            })?;
            let (held, elem) = got.ok_or_else(|| anyhow!("no column {from}"))??;
            columns.insert(c.name.clone(), Column { held, elem, map: c.map.clone() });
        }
        let mut t = self.table.write().unwrap();
        for c in &plan.columns {
            t.known.entry(c.name.clone()).or_insert(Known { id: c.id, absent: c.absent.unwrap_or(if c.id { 0.0 } else { f64::NAN }) });
        }
        let first = t.rows;
        if first + rows > u32::MAX as usize - 1 {
            bail!("too many rows");
        }
        t.rows += rows;
        t.parts.push(Arc::new(Part { first, rows, columns }));
        Ok(())
    }

    fn load(&self, part: usize, name: &str, c: &Column, rows: usize) -> std::io::Result<Arc<Loaded>> {
        let key = (part, name.to_owned());
        {
            let mut h = self.hand.lock().unwrap();
            h.clock += 1;
            let now = h.clock;
            if let Some(l) = h.of.get_mut(&key) {
                l.1 = now;
                return Ok(l.0.clone());
            }
        }
        let own = |at: At| read_at(&self.file, at).map(Bytes::Own);
        let kept = |form| Loaded::Kept(Kept { rows, elem: c.elem, form });
        let l = Arc::new(match &c.held {
            Held::Same(x) => kept(Form::Same(*x)),
            Held::Whole(at, e) => Loaded::Whole(read_at(&self.file, *at)?, *e),
            Held::Narrow(at) => kept(Form::Narrow(own(*at)?)),
            Held::Sparse { rest, presence, elem, values } => kept(Form::Sparse { rest: *rest, presence: own(*presence)?, elem: *elem, values: own(*values)? }),
        });
        let mut h = self.hand.lock().unwrap();
        let now = h.clock;
        h.bytes += l.bytes();
        if let Some((old, _)) = h.of.insert(key, (l.clone(), now)) {
            h.bytes -= old.bytes();
        }
        while h.bytes > self.hold && h.of.len() > 1 {
            // The longest unused, never the one just read.
            let Some(k) = h.of.iter().filter(|(_, v)| !Arc::ptr_eq(&v.0, &l)).min_by_key(|(_, v)| v.1).map(|(k, _)| k.clone()) else { break };
            if let Some((old, _)) = h.of.remove(&k) {
                h.bytes -= old.bytes();
            }
        }
        Ok(l)
    }

    /// The rows from `start` on into `out`, recording by recording.
    fn each<T>(&self, name: &str, start: usize, out: &mut [T], mut read: impl FnMut(Option<(&Loaded, Option<&[u32]>)>, f64, usize, &mut [T])) -> std::result::Result<(), String> {
        let (parts, absent, mut p) = {
            let t = self.table.read().unwrap();
            let absent = t.known.get(name).ok_or_else(|| search::missing(name))?.absent;
            let end = start + out.len();
            let from = t.parts.partition_point(|p| p.first + p.rows <= start);
            let to = t.parts.partition_point(|p| p.first < end);
            (t.parts[from..to.max(from)].to_vec(), absent, from)
        };
        let mut at = start;
        let mut rest = out;
        for part in parts {
            let n = (part.first + part.rows - at).min(rest.len());
            let (here, more) = rest.split_at_mut(n);
            match part.columns.get(name) {
                Some(c) => {
                    let l = self.load(p, name, c, part.rows).map_err(|e| e.to_string())?;
                    read(Some((&l, c.map.as_deref())), absent, at - part.first, here);
                }
                None => read(None, absent, 0, here),
            }
            rest = more;
            at += n;
            p += 1;
        }
        Ok(())
    }
}

impl search::Source for Shelf {
    fn rows(&self) -> usize {
        Shelf::rows(self)
    }
    fn kind(&self, name: &str) -> Option<search::Kind> {
        self.table.read().unwrap().known.get(name).map(|k| if k.id { search::Kind::Id } else { search::Kind::Number })
    }
    fn numbers(&self, name: &str, start: usize, out: &mut [f32]) -> std::result::Result<(), String> {
        self.each(name, start, out, |l, absent, from, out| match l {
            Some((l, _)) => l.floats(from, out),
            None => out.fill(absent as f32),
        })
    }
    fn ids(&self, name: &str, start: usize, out: &mut [u32]) -> std::result::Result<(), String> {
        self.each(name, start, out, |l, absent, from, out| match l {
            Some((l, map)) => {
                l.ids(from, out);
                if let Some(m) = map {
                    // One past the list is nobody's here as it is on the page.
                    out.iter_mut().for_each(|x| *x = m.get(*x as usize).copied().unwrap_or(u32::MAX));
                }
            }
            None => out.fill(absent as u32),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use search::Source;

    fn plan(columns: Vec<ColumnPlan>) -> ShelfPlan {
        ShelfPlan { columns }
    }
    fn col(name: &str, id: bool) -> ColumnPlan {
        ColumnPlan { name: name.into(), id, from: Some(name.into()), value: None, map: None, absent: None }
    }

    #[test]
    fn recordings_read_as_one_table_in_their_shared_numbers() {
        let dir = std::env::temp_dir().join(format!("heat3d-shelf-{}", std::process::id()));
        // Room for hardly one column: everything is read back again and again.
        let s = Shelf::new(&dir, 1000).unwrap();
        let sizes = [70_000usize, 1, 300, 80_000];
        for (k, &rows) in sizes.iter().enumerate() {
            let x: Vec<f32> = (0..rows).map(|i| (k * 1_000_000 + i) as f32).collect();
            let who: Vec<u32> = (0..rows).map(|i| i as u32 % 3).collect();
            let hits: Vec<f32> = (0..rows).map(|i| if i % 97 == 5 { i as f32 } else { f32::NAN }).collect();
            let mut cs = vec![col("x", false), ColumnPlan { map: Some(vec![k as u32 * 10, 7, k as u32 * 10 + 2]), ..col("@person", true) }, ColumnPlan { from: None, value: Some(k as f64), ..col("file", true) }];
            // A column only later recordings have.
            if k >= 2 {
                cs.push(ColumnPlan { absent: Some(1.0), ..col("hits", false) });
            }
            s.add(rows, &plan(cs), |name, f| {
                match name {
                    "x" => f(Ok(View::F32(&x))),
                    "hits" => f(Ok(View::F32(&hits))),
                    _ => f(Ok(View::U32(&who))),
                }
                Ok(())
            })
            .unwrap();
        }
        let n: usize = sizes.iter().sum();
        assert_eq!(s.rows(), n);
        let place = |mut r: usize| {
            for (k, &rows) in sizes.iter().enumerate() {
                if r < rows {
                    return (k, r);
                }
                r -= rows;
            }
            unreachable!()
        };
        for (from, len) in [(0, 10), (69_990, 400), (70_000, 1), (0, n), (n - 3, 3), (70_100, 70_000)] {
            let (mut x, mut who, mut file, mut hits) = (vec![0f32; len], vec![0u32; len], vec![9u32; len], vec![0f32; len]);
            s.numbers("x", from, &mut x).unwrap();
            s.numbers("hits", from, &mut hits).unwrap();
            s.ids("@person", from, &mut who).unwrap();
            s.ids("file", from, &mut file).unwrap();
            for j in 0..len {
                let (k, i) = place(from + j);
                assert_eq!(x[j], (k * 1_000_000 + i) as f32);
                assert_eq!(who[j], [k as u32 * 10, 7, k as u32 * 10 + 2][i % 3]);
                assert_eq!(file[j], k as u32);
                let h = if k < 2 { 1.0 } else if i % 97 == 5 { i as f32 } else { f32::NAN };
                assert!(hits[j] == h || (hits[j].is_nan() && h.is_nan()), "row {}", from + j);
            }
        }
        let mut few = vec![];
        s.ids_at("@person", &[2, 69_999, 70_301], &mut few).unwrap();
        assert_eq!(few, [2, 0, 30]);
        assert!(s.numbers("nothing", 0, &mut [0.0]).is_err());
        assert!(s.hand.lock().unwrap().of.len() <= 2, "it holds what it has room for");
        assert!(s.bytes() > 0 && std::fs::read_dir(&dir).unwrap().count() == 1);
        drop(s);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "its file goes with it");
        let _ = std::fs::remove_dir(&dir);
    }
}
