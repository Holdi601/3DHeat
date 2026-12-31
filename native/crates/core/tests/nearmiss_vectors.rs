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

/// Text alike, numbers to a micrometre (positions go through sin and cos, which may differ in the last place).
fn same(got: &Column, r: usize, want: &Value) -> bool {
    match got {
        Column::Text(d) => want.as_str() == Some(d.labels[d.ids[r] as usize].as_str()),
        Column::Num(v) => match want.as_f64() {
            None => !v[r].is_finite(),
            Some(w) => (v[r] - w).abs() <= 1e-6,
        },
    }
}

#[test]
fn the_core_finds_the_pages_near_misses() {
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
                assert!(same(&columns[name], at as usize, want), "case {n}, row {at}, {name}: not {want}");
            }
        }
        let Column::Text(objects) = &columns["Object"] else { panic!() };
        assert_eq!(objects.labels, c["objects"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect::<Vec<_>>(), "case {n}");
    }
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
