//! The answers the page's side is tested with (`src/insights/core/vectors.test.ts`), given again from the same columns:
//! every array by name, value for value.

use std::collections::HashMap;

use heat3d_search::{count, duels, gather, keep, Bag, Gate, Kept, KeepPlan, Kind, Source};
use serde_json::json;

mod read;
use read::{arrays, bytes, vector};

struct Columns {
    rows: usize,
    of: HashMap<String, (String, Vec<u8>)>,
}

impl Source for Columns {
    fn rows(&self) -> usize {
        self.rows
    }
    fn kind(&self, name: &str) -> Option<Kind> {
        self.of.get(name).map(|c| if c.0 == "f32" { Kind::Number } else { Kind::Id })
    }
    fn numbers(&self, name: &str, start: usize, out: &mut [f32]) -> Result<(), String> {
        for (o, c) in out.iter_mut().zip(self.of[name].1[start * 4..].chunks_exact(4)) {
            *o = f32::from_le_bytes(c.try_into().unwrap());
        }
        Ok(())
    }
    fn ids(&self, name: &str, start: usize, out: &mut [u32]) -> Result<(), String> {
        let (t, b) = &self.of[name];
        let wide = if t == "u16" { 2 } else { 4 };
        for (o, c) in out.iter_mut().zip(b[start * wide..].chunks_exact(wide)) {
            *o = c.iter().rev().fold(0, |v, &x| v << 8 | x as u32);
        }
        Ok(())
    }
}

struct On;
impl Gate for On {
    fn go(&self) -> bool {
        true
    }
}

fn same(name: &str) {
    let v = vector(name);
    let src = Columns {
        rows: v["rows"].as_u64().unwrap() as usize,
        of: v["columns"].as_array().unwrap().iter().map(|c| (c[0].as_str().unwrap().to_owned(), (c[1].as_str().unwrap().to_owned(), bytes(c[2].as_str().unwrap())))).collect(),
    };
    let mut kept: Option<(KeepPlan, Kept)> = None;
    for a in v["asks"].as_array().unwrap() {
        let q = a["json"].clone();
        let step = a["step"].as_str().unwrap();
        let bag = match step {
            "keep" => {
                let p: KeepPlan = serde_json::from_value(q).unwrap();
                let (k, bag) = keep(&src, &p, &On).unwrap();
                let (head, some) = gather(&src, &k.rows, &["@pz".into(), "@team".into(), "weapon".into()], &On).unwrap().done();
                for (name, _, got) in arrays(&serde_json::from_str(&head).unwrap(), &some) {
                    let wide = if name == "@team" { 2 } else { 4 };
                    // Ids come as 32 bits whatever they are kept in.
                    let want: Vec<u8> = k.rows.iter().flat_map(|&r| [src.of[&name].1[r as usize * wide..][..wide].to_vec(), vec![0; 4 - wide]].concat()).collect();
                    assert!(got == want, "{name} gathered");
                }
                kept = Some((p, k));
                bag
            }
            "duels" => {
                let (_, k) = kept.as_ref().unwrap();
                let mut b = Bag::default();
                b.u32s("rows", &duels(&src, &serde_json::from_value(q).unwrap(), &mut k.marks.clone(), &On).unwrap());
                b
            }
            _ => {
                let (p, k) = kept.as_ref().unwrap();
                count(&src, &serde_json::from_value(q).unwrap(), p, k, &On).unwrap()
            }
        };
        let (head, got) = bag.done();
        let got = arrays(&serde_json::from_str(&head).unwrap(), &got);
        let want = arrays(&a["head"], &bytes(a["bytes"].as_str().unwrap()));
        assert_eq!(got.len(), want.len(), "{name} {step}");
        for (g, w) in got.iter().zip(&want) {
            assert!(g == w, "{name} {step}: {} differs", w.0);
        }
    }
}

#[test]
fn counts_as_written_down() {
    for name in ["rounds", "air", "sessions"] {
        same(name);
    }
}

/// A stopped search ends with the word the page knows, from every step.
#[test]
fn stops() {
    struct Off;
    impl Gate for Off {
        fn go(&self) -> bool {
            false
        }
    }
    let src = Columns { rows: 1, of: ["@person", "@time", "@px", "@py", "@pz", "e"].into_iter().map(|c| (c.to_owned(), (if c == "e" || c == "@person" { "u32" } else { "f32" }.to_owned(), vec![0; 4]))).collect() };
    let p: KeepPlan = serde_json::from_value(json!({ "team": false, "session": false, "life": false, "event": "e", "walk": 0, "parts": [], "filled": [], "persons": 1 })).unwrap();
    assert_eq!(keep(&src, &p, &Off).err().unwrap(), heat3d_search::STOPPED);
    assert_eq!(gather(&src, &[0], &["@px".into()], &Off).err().unwrap(), heat3d_search::STOPPED);
    assert!(gather(&src, &[0], &["none".into()], &On).err().unwrap().contains("no column none"));
}
