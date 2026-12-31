//! Recordings put aside for a search over many of them (`search.rs`): the columns of one after another, packed and
//! pressed, in a file of their own that is gone with the shelf. A search reads them as one table, the recordings end to
//! end, and holds only the stretch it is at (`HOLD`), however many there are.
//!
//! People, teams and labels are numbered recording by recording; the viewer keeps the shared list
//! (`src/insights/many/shelf.ts`) and says with each recording what its numbers are in it.

use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex, RwLock};

use anyhow::{anyhow, bail, Context, Result};
use heat3d_search as search;
use heat3d_search::Source;
use serde::Deserialize;

use crate::dataset::{Elem, View};
use crate::packed::{self, Bytes, Form, Kept, Packed};

/// Bytes of columns read back that a shelf holds at a time: a stretch of every column of a wide recording, and more.
pub const HOLD: usize = 256 << 20;
/// Rows a stretch: what is packed, pressed and read back in one piece.
const STRETCH: usize = 8 * search::BLOCK;
/// People, each counted once a match, that one search takes: its tables grow with them (about a kilobyte each).
pub const MOST_UNITS: usize = 2_000_000;
/// Room left on the disk whatever a search would like to put there, once it has put `SMALL` there.
const LEAVE_FREE: u64 = 10 << 30;
const SMALL: u64 = 1 << 30;
/// Threads that pack a recording, each below everything else on the machine.
const PACKERS: usize = 4;
/// What the viewer knows the ends of the road by (`src/insights/many/run.ts`).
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
    /// What the rows of recordings without such a column read.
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

/// Bytes in the file: `len` there, `whole` unpressed.
#[derive(Clone, Copy)]
struct At {
    from: u64,
    len: usize,
    whole: usize,
}

/// A stretch of a column, as `packed.rs` has it.
enum Held {
    Same(f64),
    Whole(At),
    Narrow(At),
    Sparse { rest: f64, presence: At, elem: Elem, values: At },
}

struct Part {
    first: usize,
    rows: usize,
    columns: HashMap<String, Held>,
}

enum Loaded {
    Whole(Vec<u8>),
    Kept(Kept),
}

impl Loaded {
    fn bytes(&self) -> usize {
        match self {
            Loaded::Whole(b) => b.len(),
            Loaded::Kept(k) => k.bytes(),
        }
    }
    fn floats(&self, start: usize, out: &mut [f32]) {
        match self {
            Loaded::Whole(b) => words(b, start).zip(out).for_each(|(w, o)| *o = f32::from_bits(w)),
            Loaded::Kept(k) => k.floats(start, out),
        }
    }
    fn ids(&self, start: usize, out: &mut [u32]) {
        match self {
            Loaded::Whole(b) => words(b, start).zip(out).for_each(|(w, o)| *o = w),
            Loaded::Kept(k) => k.ids(start, out),
        }
    }
}

fn words(b: &[u8], start: usize) -> impl Iterator<Item = u32> + '_ {
    b[start * 4..].chunks_exact(4).map(|w| u32::from_le_bytes(w.try_into().unwrap()))
}

/// The stretches read back, the one asked for longest ago going first.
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
    dir: PathBuf,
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

struct Gone(#[cfg_attr(windows, allow(dead_code))] PathBuf);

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

fn bytes_of<T: Copy, const N: usize>(v: &[T], of: impl Fn(T) -> [u8; N]) -> Vec<u8> {
    v.iter().flat_map(|&x| of(x)).collect()
}

impl Shelf {
    /// An empty one, its file in `dir`.
    pub fn new(dir: &Path, hold: usize) -> Result<Self> {
        let (file, gone) = open_file(dir)?;
        Ok(Shelf { file, _gone: gone, dir: dir.to_owned(), len: Mutex::new(0), table: Default::default(), hand: Default::default(), hold })
    }

    /// Bytes on the disk.
    pub fn bytes(&self) -> u64 {
        *self.len.lock().unwrap()
    }

    fn write(&self, b: &[u8]) -> Result<At> {
        let pressed = zstd::bulk::compress(b, 1)?;
        let from = {
            let mut len = self.len.lock().unwrap();
            *len += pressed.len() as u64;
            *len - pressed.len() as u64
        };
        write_at(&self.file, &pressed, from).context(NO_DISK)?;
        Ok(At { from, len: pressed.len(), whole: b.len() })
    }

    fn read(&self, at: At) -> std::io::Result<Vec<u8>> {
        zstd::bulk::decompress(&read_at(&self.file, at)?, at.whole)
    }

    fn put(&self, v: View<'_>) -> Result<Held> {
        Ok(match packed::pack(v) {
            Packed::Whole => Held::Whole(self.write(&match v {
                View::F32(s) => bytes_of(s, f32::to_le_bytes),
                View::U32(s) => bytes_of(s, u32::to_le_bytes),
                _ => unreachable!("numbers or ids"),
            })?),
            Packed::Same(x) => Held::Same(x),
            Packed::Narrow(b) => Held::Narrow(self.write(&b)?),
            Packed::Sparse { rest, presence, elem, values, .. } => Held::Sparse { rest, presence: self.write(&packed::le_bytes(&presence))?, elem, values: self.write(&values)? },
        })
    }

    /// One stretch of a column of `src`, its ids those of the shelf.
    fn stretch(&self, src: &dyn Source, c: &ColumnPlan, start: usize, n: usize) -> Result<Held> {
        let Some(from) = &c.from else { return Ok(Held::Same(c.value.unwrap_or(f64::NAN))) };
        let said = |e: String| anyhow!(e);
        if !c.id {
            let mut v = vec![0f32; n];
            src.numbers(from, start, &mut v).map_err(said)?;
            return self.put(View::F32(&v));
        }
        let mut v = vec![0u32; n];
        src.ids(from, start, &mut v).map_err(said)?;
        if let Some(m) = &c.map {
            // One past the list is nobody's here as it is on the page.
            v.iter_mut().for_each(|x| *x = m.get(*x as usize).copied().unwrap_or(u32::MAX));
        }
        self.put(View::U32(&v))
    }

    /// Puts a recording behind the others.
    pub fn add(&self, src: &dyn Source, plan: &ShelfPlan) -> Result<()> {
        let rows = src.rows();
        if self.bytes() > SMALL && fs4::available_space(&self.dir).is_ok_and(|free| free < LEAVE_FREE) {
            bail!(NO_DISK);
        }
        if self.rows() + rows > u32::MAX as usize - 1 {
            bail!(TOO_MANY);
        }
        for c in &plan.columns {
            let kind = if c.id { search::Kind::Id } else { search::Kind::Number };
            if self.kind(&c.name).is_some_and(|k| k != kind) {
                bail!("{}: numbers in one recording, labels in another", c.name);
            }
            if c.from.as_ref().is_some_and(|f| src.kind(f).is_none()) {
                bail!(search::missing(c.from.as_ref().unwrap()));
            }
        }
        let starts: Vec<usize> = (0..rows).step_by(STRETCH).collect();
        let work = AtomicUsize::new(0);
        let jobs = starts.len() * plan.columns.len();
        let done = std::thread::scope(|s| -> Result<Vec<(usize, Held)>> {
            let hands: Vec<_> = (0..PACKERS.min(jobs))
                .map(|_| {
                    s.spawn(|| -> Result<Vec<(usize, Held)>> {
                        search::quietly();
                        let mut out = Vec::new();
                        loop {
                            let j = work.fetch_add(1, Relaxed);
                            if j >= jobs {
                                return Ok(out);
                            }
                            let start = starts[j / plan.columns.len()];
                            let got = self.stretch(src, &plan.columns[j % plan.columns.len()], start, STRETCH.min(rows - start));
                            // The others need not go on.
                            out.push((j, got.inspect_err(|_| work.store(jobs, Relaxed))?));
                        }
                    })
                })
                .collect();
            let mut all = Vec::with_capacity(jobs);
            for h in hands {
                all.extend(h.join().map_err(|_| anyhow!("the search failed"))??);
            }
            Ok(all)
        })?;
        let mut parts: Vec<HashMap<String, Held>> = starts.iter().map(|_| HashMap::new()).collect();
        for (j, held) in done {
            parts[j / plan.columns.len()].insert(plan.columns[j % plan.columns.len()].name.clone(), held);
        }
        let mut t = self.table.write().unwrap();
        for c in &plan.columns {
            t.known.entry(c.name.clone()).or_insert(Known { id: c.id, absent: c.absent.unwrap_or(if c.id { 0.0 } else { f64::NAN }) });
        }
        for (start, columns) in starts.into_iter().zip(parts) {
            let n = STRETCH.min(rows - start);
            let first = t.rows;
            t.parts.push(Arc::new(Part { first, rows: n, columns }));
            t.rows += n;
        }
        Ok(())
    }

    fn load(&self, part: usize, name: &str, held: &Held, id: bool, rows: usize) -> std::io::Result<Arc<Loaded>> {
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
        let own = |at: At| self.read(at).map(Bytes::Own);
        let kept = |form| Loaded::Kept(Kept { rows, elem: if id { Elem::U32 } else { Elem::F32 }, form });
        let l = Arc::new(match held {
            Held::Same(x) => kept(Form::Same(*x)),
            Held::Whole(at) => Loaded::Whole(self.read(*at)?),
            Held::Narrow(at) => kept(Form::Narrow(own(*at)?)),
            Held::Sparse { rest, presence, elem, values } => kept(Form::Sparse { rest: *rest, presence: own(*presence)?, elem: *elem, values: own(*values)? }),
        });
        let mut h = self.hand.lock().unwrap();
        let now = h.clock;
        h.bytes += l.bytes();
        if let Some((old, _)) = h.of.insert(key, (l.clone(), now)) {
            h.bytes -= old.bytes();
        }
        while h.bytes > self.hold {
            // The longest unused, never the one just read.
            let Some(k) = h.of.iter().filter(|(_, v)| !Arc::ptr_eq(&v.0, &l)).min_by_key(|(_, v)| v.1).map(|(k, _)| k.clone()) else { break };
            if let Some((old, _)) = h.of.remove(&k) {
                h.bytes -= old.bytes();
            }
        }
        Ok(l)
    }

    /// The rows from `start` on into `out`, stretch by stretch.
    fn each<T>(&self, name: &str, start: usize, out: &mut [T], mut read: impl FnMut(Option<&Loaded>, f64, usize, &mut [T])) -> std::result::Result<(), String> {
        let (parts, id, absent, from) = {
            let t = self.table.read().unwrap();
            let k = t.known.get(name).ok_or_else(|| search::missing(name))?;
            let end = start + out.len();
            let from = t.parts.partition_point(|p| p.first + p.rows <= start);
            let to = t.parts.partition_point(|p| p.first < end);
            (t.parts[from..to.max(from)].to_vec(), k.id, k.absent, from)
        };
        let mut at = start;
        let mut rest = out;
        for (p, part) in parts.iter().enumerate() {
            let n = (part.first + part.rows - at).min(rest.len());
            let (here, more) = rest.split_at_mut(n);
            let l = part.columns.get(name).map(|c| self.load(from + p, name, c, id, part.rows)).transpose().map_err(|e| e.to_string())?;
            read(l.as_deref(), absent, at - part.first, here);
            rest = more;
            at += n;
        }
        Ok(())
    }
}

impl Source for Shelf {
    fn rows(&self) -> usize {
        self.table.read().unwrap().rows
    }
    fn kind(&self, name: &str) -> Option<search::Kind> {
        self.table.read().unwrap().known.get(name).map(|k| if k.id { search::Kind::Id } else { search::Kind::Number })
    }
    fn numbers(&self, name: &str, start: usize, out: &mut [f32]) -> std::result::Result<(), String> {
        self.each(name, start, out, |l, absent, from, out| match l {
            Some(l) => l.floats(from, out),
            None => out.fill(absent as f32),
        })
    }
    fn ids(&self, name: &str, start: usize, out: &mut [u32]) -> std::result::Result<(), String> {
        self.each(name, start, out, |l, absent, from, out| match l {
            Some(l) => l.ids(from, out),
            None => out.fill(absent as u32),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Recording {
        k: usize,
        rows: usize,
    }

    impl Source for Recording {
        fn rows(&self) -> usize {
            self.rows
        }
        fn kind(&self, name: &str) -> Option<search::Kind> {
            Some(if name == "@person" { search::Kind::Id } else { search::Kind::Number })
        }
        fn numbers(&self, name: &str, start: usize, out: &mut [f32]) -> std::result::Result<(), String> {
            out.iter_mut().enumerate().for_each(|(j, o)| {
                let i = start + j;
                *o = if name == "x" { (self.k * 1_000_000 + i) as f32 } else if i % 97 == 5 { i as f32 } else { f32::NAN };
            });
            Ok(())
        }
        fn ids(&self, _: &str, start: usize, out: &mut [u32]) -> std::result::Result<(), String> {
            out.iter_mut().enumerate().for_each(|(j, o)| *o = (start + j) as u32 % 4);
            Ok(())
        }
    }

    fn col(name: &str, id: bool) -> ColumnPlan {
        ColumnPlan { name: name.into(), id, from: Some(name.into()), value: None, map: None, absent: None }
    }

    #[test]
    fn recordings_read_as_one_table_in_their_shared_numbers() {
        let dir = std::env::temp_dir().join(format!("heat3d-shelf-{}", std::process::id()));
        // Room for hardly one column: everything is read back again and again.
        let s = Shelf::new(&dir, 1000).unwrap();
        let sizes = [70_000usize, 1, 300, STRETCH + 80_000];
        for (k, &rows) in sizes.iter().enumerate() {
            let mut columns = vec![col("x", false), ColumnPlan { map: Some(vec![k as u32 * 1000, 7, k as u32 * 1000 + 2]), ..col("@person", true) }, ColumnPlan { from: None, value: Some(k as f64), ..col("file", true) }];
            // A column only later recordings have.
            if k >= 2 {
                columns.push(ColumnPlan { absent: Some(1.0), ..col("hits", false) });
            }
            s.add(&Recording { k, rows }, &ShelfPlan { columns }).unwrap();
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
        for (from, len) in [(0, 10), (69_990, 400), (70_000, 1), (0, n), (n - 3, 3), (70_100, STRETCH)] {
            let (mut x, mut who, mut file, mut hits) = (vec![0f32; len], vec![0u32; len], vec![9u32; len], vec![0f32; len]);
            s.numbers("x", from, &mut x).unwrap();
            s.numbers("hits", from, &mut hits).unwrap();
            s.ids("@person", from, &mut who).unwrap();
            s.ids("file", from, &mut file).unwrap();
            for j in 0..len {
                let (k, i) = place(from + j);
                assert_eq!(x[j], (k * 1_000_000 + i) as f32);
                // One the list does not name is nobody.
                assert_eq!(who[j], [k as u32 * 1000, 7, k as u32 * 1000 + 2, u32::MAX][i % 4]);
                assert_eq!(file[j], k as u32);
                let h = if k < 2 { 1.0 } else if i % 97 == 5 { i as f32 } else { f32::NAN };
                assert!(hits[j] == h || (hits[j].is_nan() && h.is_nan()), "row {}", from + j);
            }
        }
        let mut few = vec![];
        s.ids_at("@person", &[2, 69_999, 70_301], &mut few).unwrap();
        assert_eq!(few, [2, u32::MAX, 3000]);
        assert!(s.numbers("nothing", 0, &mut [0.0]).is_err());
        // What was numbers does not become labels.
        assert!(s.add(&Recording { k: 9, rows: 5 }, &ShelfPlan { columns: vec![col("x", true)] }).is_err());
        assert_eq!(s.rows(), n);
        assert!(s.hand.lock().unwrap().bytes <= STRETCH * 4, "it holds what it has room for");
        assert!(s.bytes() > 0 && s.bytes() < n as u64 * 4, "pressed");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        drop(s);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "its file goes with it");
        let _ = std::fs::remove_dir(&dir);
    }
}
