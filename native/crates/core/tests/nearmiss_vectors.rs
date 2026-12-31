//! The near misses the core adds to a Tacview recording for its heat tiles, against the shared vectors
//! (`native/vectors/nearmiss`): made-up recordings and the rows the page adds to each, written down by
//! `src/data/native/nearMissVectors.test.ts`. The core must add the same rows at the same places.
//!
//! `HEAT3D_NEARMISS_CASES=<file>`: other cases in place of them (local recordings, never in the repository).

use std::collections::HashMap;
use std::path::PathBuf;

use heat3d_core::acmi::parse_acmi;
use heat3d_core::acmi_nearmiss::{add_near_misses, NUM, TEXT};
use heat3d_core::table::Column;
use heat3d_core::tiletable::{open_table, Want};
use serde_json::Value;

fn cases() -> Vec<Value> {
    let own = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/nearmiss/cases.json");
    let p = std::env::var_os("HEAT3D_NEARMISS_CASES").map_or(own, PathBuf::from);
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

/// Where on its way the shell was closest. The distance hardly changes along the way there, so the last digit of
/// a position (it goes through sin and cos) moves the place by far more than itself, the distance not at all.
const PLACE: [&str; 6] = ["missRight", "missUp", "missFwd", "closeX", "closeY", "closeZ"];

/// How far the value is from the page's: text alike or not at all, numbers by their difference.
fn off(got: &Column, r: usize, want: &Value) -> f64 {
    let alike = |yes: bool| if yes { 0.0 } else { f64::INFINITY };
    match got {
        Column::Text(d) => alike(want.as_str() == Some(d.labels[d.ids[r] as usize].as_str())),
        Column::Num(v) => want.as_f64().map_or(alike(!v[r].is_finite()), |w| (v[r] - w).abs()),
    }
}

#[test]
fn the_core_finds_the_pages_near_misses() {
    let mut worst = HashMap::new();
    for (n, c) in cases().iter().enumerate() {
        let mut t = parse_acmi(c["text"].as_str().unwrap(), "made-up");
        let near = add_near_misses(&mut t).unwrap();
        let rows = c["rows"].as_u64().unwrap() as usize;
        assert_eq!((t.rows, near.at.len()), (rows, c["added"].as_array().unwrap().len()), "case {n}");
        let mut columns: HashMap<String, Column> = t.columns.iter().cloned().zip(t.data).collect();
        for name in TEXT.iter().chain(&NUM) {
            columns.insert(name.to_string(), near.column(name, rows).unwrap());
        }
        assert!(columns.values().all(|c| c.len() == rows));
        for (a, &at) in c["added"].as_array().unwrap().iter().zip(&near.at) {
            assert_eq!(a["at"].as_u64(), Some(at as u64), "case {n}");
            for (name, want) in c["columns"].as_array().unwrap().iter().zip(a["values"].as_array().unwrap()) {
                let name = name.as_str().unwrap();
                let off = off(&columns[name], at as usize, want);
                let most = if PLACE.contains(&name) { 1e-3 } else { 1e-6 };
                assert!(off <= most, "case {n}, row {at}, {name}: {off:e} from {want}");
                let w = worst.entry(name.to_string()).or_insert(0.0f64);
                *w = w.max(off);
            }
        }
        let Column::Text(objects) = &columns["Object"] else { panic!() };
        assert_eq!(objects.labels, c["objects"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect::<Vec<_>>(), "case {n}");
    }
    println!("largest differences: {worst:?}");
}

#[test]
fn a_tile_table_has_them() {
    let c = &cases()[0];
    let dir = std::env::temp_dir().join(format!("heat3d-nearmiss-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("made-up.acmi");
    std::fs::write(&file, c["text"].as_str().unwrap()).unwrap();
    let wants = [("X".to_string(), Want::Number), ("missDistance".to_string(), Want::Number), ("missKind".to_string(), Want::Text)];
    // Asked for one by one: the columns are made as they are wanted, the file read once.
    for n in 1..=wants.len() {
        let t = open_table(&file, "", "nearmiss-test", &wants[..n], None).unwrap();
        assert_eq!(t.rows(), c["rows"].as_u64().unwrap());
        assert!(n < 2 || t.group_nulls(0, "missDistance") == Some(t.rows() - c["added"].as_array().unwrap().len() as u64));
    }
    let _ = std::fs::remove_dir_all(&dir);
}
