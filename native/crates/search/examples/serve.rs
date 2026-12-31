//! The counts over columns in files, for the tests of the page's side (`src/insights/core/serve.testkit.ts`): a folder
//! with `meta.json` (`{"rows", "columns": [[name, "f32" | "u32" | "u16" | "u8", file]]}`) and one file of values each,
//! read piece by piece, so what this program holds is what the counts themselves need. A question a line comes in:
//! `{"id", "cmd": "keep" | "gather" | "duels" | "count", "plan", "names", "added", "out"}`; the answer's arrays go to
//! the file `out`, their names to a line on the way back, with progress lines before it.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, Read, Seek, SeekFrom};
use std::path::PathBuf;

use heat3d_search::{count, duels, gather, keep, Bag, CountPlan, DuelPlan, Gate, KeepPlan, Kept, Kind, Source};
use serde_json::{json, Value};

struct Files {
    dir: PathBuf,
    rows: usize,
    columns: HashMap<String, (u8, bool, String)>,
}

thread_local! {
    static OPEN: RefCell<HashMap<String, File>> = RefCell::default();
}

impl Files {
    fn open(dir: PathBuf) -> Self {
        let meta: Value = serde_json::from_slice(&std::fs::read(dir.join("meta.json")).expect("meta.json")).expect("json");
        let columns = meta["columns"].as_array().expect("columns").iter().map(|c| {
            let t = c[1].as_str().unwrap();
            let wide = match t { "u8" => 1, "u16" => 2, _ => 4 };
            (c[0].as_str().unwrap().to_owned(), (wide, t == "f32", c[2].as_str().unwrap().to_owned()))
        });
        Files { dir, rows: meta["rows"].as_u64().unwrap() as usize, columns: columns.collect() }
    }
    fn bytes(&self, name: &str, start: usize, n: usize) -> Result<Vec<u8>, String> {
        let (wide, _, file) = &self.columns[name];
        let wide = *wide as usize;
        OPEN.with_borrow_mut(|open| {
            let f = open.entry(file.clone()).or_insert_with(|| File::open(self.dir.join(file)).expect("a column's file"));
            let mut b = vec![0u8; n * wide];
            f.seek(SeekFrom::Start((start * wide) as u64)).and_then(|_| f.read_exact(&mut b)).map_err(|e| format!("{name}: {e}"))?;
            Ok(b)
        })
    }
}

impl Source for Files {
    fn rows(&self) -> usize {
        self.rows
    }
    fn kind(&self, name: &str) -> Option<Kind> {
        self.columns.get(name).map(|c| if c.1 { Kind::Number } else { Kind::Id })
    }
    fn numbers(&self, name: &str, start: usize, out: &mut [f32]) -> Result<(), String> {
        let b = self.bytes(name, start, out.len())?;
        for (o, c) in out.iter_mut().zip(b.chunks_exact(4)) {
            *o = f32::from_le_bytes(c.try_into().unwrap());
        }
        Ok(())
    }
    fn ids(&self, name: &str, start: usize, out: &mut [u32]) -> Result<(), String> {
        let wide = self.columns[name].0 as usize;
        let b = self.bytes(name, start, out.len())?;
        for (o, c) in out.iter_mut().zip(b.chunks_exact(wide)) {
            *o = c.iter().rev().fold(0, |v, &x| v << 8 | x as u32);
        }
        Ok(())
    }
}

struct Say(u64);

impl Gate for Say {
    fn go(&self) -> bool {
        true
    }
    fn at(&self, done: usize, of: usize) {
        println!("{}", json!({ "id": self.0, "done": done, "of": of }));
    }
}

/// The most memory this program held, in MB.
fn peak() -> f64 {
    #[cfg(windows)]
    {
        #[repr(C)]
        #[derive(Default)]
        struct Counters {
            size: u32,
            faults: u32,
            peak: usize,
            rest: [usize; 7],
        }
        extern "system" {
            fn GetCurrentProcess() -> isize;
            fn K32GetProcessMemoryInfo(p: isize, c: *mut Counters, n: u32) -> i32;
        }
        let mut c = Counters::default();
        let n = std::mem::size_of::<Counters>() as u32;
        // SAFETY: this very process, and a struct of the size given.
        unsafe {
            K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, n);
        }
        c.peak as f64 / 1e6
    }
    #[cfg(not(windows))]
    0.0
}

fn main() {
    let src = Files::open(std::env::args().nth(1).expect("the folder").into());
    let mut kept: Option<(KeepPlan, Kept, Vec<u32>)> = None;
    for line in std::io::stdin().lock().lines() {
        let q: Value = serde_json::from_str(&line.expect("a line")).expect("a question");
        let id = q["id"].as_u64().unwrap();
        let gate = Say(id);
        let mut answer = || -> Result<Bag, String> {
            let bad = |e: serde_json::Error| e.to_string();
            match q["cmd"].as_str().unwrap() {
                "keep" => {
                    let p: KeepPlan = serde_json::from_value(q["plan"].clone()).map_err(bad)?;
                    let (k, bag) = keep(&src, &p, &gate)?;
                    kept = Some((p, k, Vec::new()));
                    Ok(bag)
                }
                "gather" => {
                    let names: Vec<String> = serde_json::from_value(q["names"].clone()).map_err(bad)?;
                    let (_, k, more) = kept.as_ref().ok_or("nothing kept")?;
                    gather(&src, if q["added"] == json!(true) { more } else { &k.rows }, &names, &gate)
                }
                "duels" => {
                    let p: DuelPlan = serde_json::from_value(q["plan"].clone()).map_err(bad)?;
                    let (_, k, more) = kept.as_mut().ok_or("nothing kept")?;
                    *more = duels(&src, &p, &mut k.marks, &gate)?;
                    let mut b = Bag::default();
                    b.u32s("rows", more);
                    Ok(b)
                }
                "count" => {
                    let p: CountPlan = serde_json::from_value(q["plan"].clone()).map_err(bad)?;
                    let (kp, k, _) = kept.as_ref().ok_or("nothing kept")?;
                    count(&src, &p, kp, k, &gate)
                }
                c => Err(format!("no question {c}")),
            }
        };
        match answer() {
            Ok(b) => {
                let (head, bytes) = b.done();
                std::fs::write(q["out"].as_str().unwrap(), bytes).expect("the answer");
                println!("{{\"id\":{id},\"peak\":{},\"head\":{head}}}", peak());
            }
            Err(e) => println!("{}", json!({ "id": id, "error": e })),
        }
    }
}
