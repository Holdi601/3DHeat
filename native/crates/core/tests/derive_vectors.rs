//! The columns a load adds, worked out by the core, against the page's own build (FB12-D1): the
//! shared vector `native/vectors/derive` (a jet battle, a shooter's rounds, a strategy game, two
//! Tacview recordings: one whose events the load works out, one with its weapons' launchers). The
//! page derived Event type, Player or AI, Vehicle class, Target class and the value columns and
//! wrote them down with the plan it gives the core (`src/data/native/deriveVectors.test.ts`). Here
//! the core builds each table for derived columns, lists its category columns and label
//! combinations (which must be the page's), applies the page's plan, and every added column must be
//! the page's: name, order, categories, range and every row.

use std::collections::BTreeSet;
use std::path::PathBuf;

use heat3d_core::service::Core;
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};
use serde_json::Value;

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/derive")
}

fn expected() -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir().join("expected.json")).expect("expected.json: UPDATE_VECTORS=1 npx vitest run src/data/native/deriveVectors.test.ts")).unwrap()
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect()
}

fn mapping_of(m: &Value) -> v1::DatasetMapping {
    let s = |k: &str| m[k].as_str().unwrap_or("").to_string();
    v1::DatasetMapping {
        x: s("x"),
        y: s("y"),
        z: s("z"),
        time: s("time"),
        time_unit: "seconds".into(),
        person: s("personId"),
        team: s("teamId"),
        session: s("sessionId"),
        up_z: m["axes"]["up"].as_str() == Some("z"),
        flip_x: m["axes"]["flipX"].as_bool().unwrap_or(false),
        flip_y: m["axes"]["flipY"].as_bool().unwrap_or(false),
        flip_z: m["axes"]["flipZ"].as_bool().unwrap_or(false),
        scale: m["axes"]["scale"].as_f64().unwrap_or(1.0),
        extra: strs(&m["extra"]).into_iter().map(|n| v1::ExtraColumn { numeric: m["extraNumeric"][&n].as_bool().unwrap(), name: n }).collect(),
        ..Default::default()
    }
}

#[test]
fn the_core_adds_the_pages_columns() {
    let e = expected();
    let core = Core::new();
    let ask = |body: Body| -> (Option<Body>, Vec<u8>) {
        let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, &[]));
        let (env, payload) = unframe(&out).unwrap();
        (env.body, payload.to_vec())
    };
    for case in e["cases"].as_array().unwrap() {
        let name = case["file"].as_str().unwrap();
        let path = dir().join(name);
        let file = v1::FileRef { source: Some(v1::file_ref::Source::Path(path.to_string_lossy().into())), member: String::new() };
        let (b, _) = ask(Body::BuildDataset(v1::BuildDataset {
            files: vec![file],
            names: vec![name.into()],
            mapping: Some(mapping_of(&case["mapping"])),
            stride: 1,
            derive: true,
            hold: strs(&case["hold"]),
            ..Default::default()
        }));
        let Some(Body::DatasetBuilt(b)) = b else { panic!("{name}: {b:?}") };
        assert_eq!(b.rows, case["rows"].as_u64().unwrap(), "{name}: rows");

        // The category columns and their combinations, as the page saw them.
        let sets = case["sets"].clone();
        let (r, _) = ask(Body::DeriveColumns(v1::DeriveColumns { handle: b.handle, step: "inputs".into(), json: serde_json::json!({ "sets": sets }).to_string() }));
        let Some(Body::ColumnsDerived(r)) = r else { panic!("{name}: {r:?}") };
        let got: Value = serde_json::from_str(&r.json).unwrap();
        assert_eq!(got["cats"], case["cats"], "{name}: the category columns and their labels");
        let plan = &case["plan"];
        let tables: Vec<&Value> = ["weapon", "actor", "vehicle", "target"].iter().map(|k| &plan["canonical"][k]).filter(|t| !t.is_null()).collect();
        assert_eq!(tables.len(), sets.as_array().unwrap().len(), "{name}: one table a set");
        for (i, t) in tables.iter().enumerate() {
            let set = |v: &Value| -> BTreeSet<Vec<u64>> { v.as_array().unwrap().iter().map(|k| k.as_array().unwrap().iter().map(|x| x.as_u64().unwrap()).collect()).collect() };
            assert_eq!(set(&got["combos"][i]), set(&t["combos"]), "{name}: combinations of {:?}", t["columns"]);
        }

        let (r, _) = ask(Body::DeriveColumns(v1::DeriveColumns { handle: b.handle, step: "apply".into(), json: plan.to_string() }));
        let Some(Body::ColumnsDerived(r)) = r else { panic!("{name}: {r:?}") };
        let want = case["attrs"].as_array().unwrap();
        assert_eq!(r.attrs.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), want.iter().map(|a| a["name"].as_str().unwrap()).collect::<Vec<_>>(), "{name}: the added columns");
        let names: Vec<String> = r.attrs.iter().map(|a| a.name.clone()).collect();
        let (cols, payload) = ask(Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names, ..Default::default() }));
        let Some(Body::DatasetColumns(cols)) = cols else { panic!("{name}: {cols:?}") };
        for ((a, w), c) in r.attrs.iter().zip(want).zip(&cols.columns) {
            let col = &a.name;
            assert_eq!(a.numeric, w["numeric"].as_bool().unwrap(), "{name} {col}: numeric");
            assert_eq!(a.categories, strs(&w["categories"]), "{name} {col}: categories");
            // A float32 range (serde_json may read the page's shortest form one bit off in f64).
            assert_eq!(a.min as f32, w["min"].as_f64().unwrap() as f32, "{name} {col}: min");
            assert_eq!(a.max as f32, w["max"].as_f64().unwrap() as f32, "{name} {col}: max");
            let buf = c.values.as_ref().unwrap();
            let bytes = &payload[buf.offset as usize..(buf.offset + buf.length) as usize];
            let rows: Vec<&Value> = w["data"].as_array().unwrap().iter().collect();
            assert_eq!(c.count as usize, rows.len(), "{name} {col}: rows");
            let mut bad = 0;
            for (i, (word, x)) in bytes.chunks_exact(4).zip(rows).enumerate() {
                let word = u32::from_le_bytes([word[0], word[1], word[2], word[3]]);
                let ok = if a.numeric { f32::from_bits(word).to_bits() == (x.as_f64().unwrap() as f32).to_bits() } else { word as u64 == x.as_u64().unwrap() };
                if !ok {
                    if bad < 5 {
                        eprintln!("{name} {col} row {i}: core {} page {x}", if a.numeric { f32::from_bits(word).to_string() } else { word.to_string() });
                    }
                    bad += 1;
                }
            }
            assert_eq!(bad, 0, "{name} {col}: rows that differ");
        }
        // The plan ran once: what it was made of is given back.
        let (again, _) = ask(Body::DeriveColumns(v1::DeriveColumns { handle: b.handle, step: "apply".into(), json: plan.to_string() }));
        assert!(matches!(again, Some(Body::Error(_))), "{name}: a second apply is refused");
    }
}
