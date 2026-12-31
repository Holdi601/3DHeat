//! The search over a dataset the core holds (`Search`, core search.rs), asked over the protocol: the answers the page
//! is tested with, value for value, from columns kept whole and from packed ones.

use heat3d_core::build::Col;
use heat3d_core::dataset::{Dataset, View};
use heat3d_core::packed::kept_of;
use heat3d_core::service::{Access, Core};
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};
use serde_json::{json, Value};

#[path = "../../search/tests/read/mod.rs"]
mod read;
use read::{arrays, bytes, vector};

fn ask(core: &Core, body: Body, payload: &[u8]) -> (Body, Vec<u8>) {
    let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, payload));
    let (env, data) = unframe(&out).unwrap();
    (env.body.unwrap(), data.to_vec())
}

fn column(kind: &str, b: &[u8]) -> Col {
    let words = |b: &[u8]| -> Vec<u32> { b.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect() };
    match kind {
        "f32" => Col::F32(words(b).into_iter().map(f32::from_bits).collect()),
        "u16" => Col::U16(b.chunks_exact(2).map(|c| u16::from_le_bytes(c.try_into().unwrap())).collect()),
        _ => Col::U32(words(b)),
    }
}

/// A dataset with the vector's columns in place of its own.
fn load(core: &Core, v: &Value) -> u64 {
    let rows = v["rows"].as_u64().unwrap();
    let zeros = Some(v1::Buffer { offset: 0, length: rows * 4 });
    let block = v1::AppendBlock { token: "t".into(), rows, x: zeros.clone(), y: zeros.clone(), z: zeros, ..Default::default() };
    ask(core, Body::BeginBuild(v1::BeginBuild { token: "t".into(), expected_rows: rows, ..Default::default() }), &[]);
    ask(core, Body::AppendBlock(block), &vec![0; rows as usize * 4]);
    let (b, _) = ask(core, Body::FinishBuild(v1::FinishBuild { token: "t".into(), ..Default::default() }), &[]);
    let Body::DatasetBuilt(b) = b else { panic!("{b:?}") };
    let columns = v["columns"].as_array().unwrap().iter();
    core.built_dataset(b.handle).unwrap().add_columns(columns.map(|c| (c[0].as_str().unwrap().to_owned(), column(c[1].as_str().unwrap(), &bytes(c[2].as_str().unwrap())))).collect());
    b.handle
}

/// Every column that packs, packed; how many did.
fn pack(ds: &Dataset) -> usize {
    let names = ds.columns_held().into_iter().filter(|c| c.2 == ds.rows).map(|c| c.0);
    let packed = names.filter_map(|n| ds.with_views(&[&n], |v: &[Option<View>]| v[0].and_then(kept_of)).map(|k| ds.adopt_packed(&n, k)));
    packed.count()
}

fn search(handle: u64, step: &str, json: &Value) -> Body {
    Body::Search(v1::Search { token: "s".into(), handle, step: step.into(), json: json.to_string() })
}

fn answered(core: &Core, handle: u64, step: &str, json: &Value) -> Vec<(String, String, Vec<u8>)> {
    let (body, data) = ask(core, search(handle, step, json), &[]);
    let Body::SearchAnswer(a) = body else { panic!("{step}: {body:?}") };
    let at = a.data.unwrap();
    arrays(&serde_json::from_str(&a.head).unwrap(), &data[at.offset as usize..(at.offset + at.length) as usize])
}

#[test]
fn the_core_answers_as_written_down() {
    for name in ["rounds", "air", "sessions"] {
        let v = vector(name);
        let core = Core::default();
        let handle = load(&core, &v);
        for packed in [false, true] {
            if packed {
                assert!(pack(&core.built_dataset(handle).unwrap()) > 3, "{name}: hardly a column packed");
            }
            let mut few = Vec::new();
            for a in v["asks"].as_array().unwrap() {
                let step = a["step"].as_str().unwrap();
                let got = answered(&core, handle, step, &a["json"]);
                let want = arrays(&a["head"], &bytes(a["bytes"].as_str().unwrap()));
                assert_eq!(got.len(), want.len(), "{name} {step}");
                for (g, w) in got.iter().zip(&want) {
                    assert!(g == w, "{name} {step}, packed {packed}: {} differs", w.0);
                }
                if step == "keep" {
                    few = got.into_iter().find(|g| g.0 == "rows").unwrap().2;
                }
            }
            // Columns at the few rows: numbers and ids.
            let rows: Vec<usize> = few.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap()) as usize).collect();
            for (name, _, got) in answered(&core, handle, "gather", &json!({ "names": ["@pz", "@team", "weapon"], "added": false })) {
                let c = v["columns"].as_array().unwrap().iter().find(|c| c[0] == name.as_str()).unwrap();
                let of = column(c[1].as_str().unwrap(), &bytes(c[2].as_str().unwrap()));
                let want: Vec<u8> = rows.iter().flat_map(|&r| match &of {
                    Col::F32(v) => v[r].to_le_bytes(),
                    Col::U32(v) => v[r].to_le_bytes(),
                    Col::U16(v) => (v[r] as u32).to_le_bytes(),
                    Col::U8(v) => (v[r] as u32).to_le_bytes(),
                }).collect();
                assert!(got == want, "{name} gathered, packed {packed}");
            }
        }
        // Closed with its dataset.
        ask(&core, Body::CloseDataset(v1::CloseDataset { handle }), &[]);
        assert!(matches!(ask(&core, search(handle, "count", &json!({})), &[]).0, Body::Error(_)));
    }
}

/// `rows` of a column.
fn part(c: &Col, r: std::ops::Range<usize>) -> Col {
    match c {
        Col::F32(v) => Col::F32(v[r].to_vec()),
        Col::U32(v) => Col::U32(v[r].to_vec()),
        Col::U16(v) => Col::U16(v[r].to_vec()),
        Col::U8(v) => Col::U8(v[r].to_vec()),
    }
}

/// Nobody's number, the same in every recording.
const NOBODY: u32 = u32::MAX;

#[test]
fn recordings_put_aside_answer_as_one_table() {
    // The shelf's file in a folder of this test's own.
    let dir = std::env::temp_dir().join(format!("heat3d-put-aside-{}", std::process::id()));
    std::env::set_var("HEAT3D_DATA_DIR", &dir);
    for name in ["rounds", "air", "sessions"] {
        let v = vector(name);
        let rows = v["rows"].as_u64().unwrap() as usize;
        let columns: Vec<(String, Col)> = v["columns"].as_array().unwrap().iter().map(|c| (c[0].as_str().unwrap().to_owned(), column(c[1].as_str().unwrap(), &bytes(c[2].as_str().unwrap())))).collect();
        let core = Core::default();
        let mut shelf = 0u64;
        // Three recordings of different lengths, each with its people, teams and labels numbered in its own way.
        let ends = [0, rows / 5, rows / 5 + rows / 2, rows];
        for w in ends.windows(2) {
            let mut own = Vec::new();
            let mut plan = Vec::new();
            for (n, c) in &columns {
                let c = part(c, w[0]..w[1]);
                let Col::U32(ids) = &c else {
                    plan.push(json!({ "name": n, "id": matches!(c, Col::U16(_) | Col::U8(_)), "from": n }));
                    own.push((n.clone(), c));
                    continue;
                };
                let mut map: Vec<u32> = ids.iter().copied().filter(|&x| x != NOBODY).collect();
                map.sort_unstable();
                map.dedup();
                map.reverse();
                let here = ids.iter().map(|x| map.iter().position(|m| m == x).map_or(NOBODY, |p| p as u32)).collect();
                plan.push(json!({ "name": n, "id": true, "from": n, "map": map }));
                own.push((n.clone(), Col::U32(here)));
            }
            let part = load(&core, &json!({ "rows": w[1] - w[0], "columns": [] }));
            core.built_dataset(part).unwrap().add_columns(own);
            let got = answered(&core, part, "shelve", &json!({ "on": shelf, "columns": plan }));
            let num = |n: &str| f64::from_le_bytes(got.iter().find(|g| g.0 == n).unwrap().2[..8].try_into().unwrap());
            assert!(shelf == 0 || shelf == num("handle") as u64);
            shelf = num("handle") as u64;
            assert_eq!(num("rows") as usize, w[1]);
            // On this machine's disk only for its own window.
            let more = search(part, "shelve", &json!({ "on": shelf, "columns": [] }));
            let (no, _) = unframe(&core.handle_as(&frame(&v1::Envelope { protocol: PROTOCOL, id: 2, body: Some(more), ..Default::default() }, &[]), Access::REMOTE)).map(|(e, d)| (e, d.to_vec())).unwrap();
            assert!(matches!(no.body, Some(Body::Error(_))));
            // The recording is not needed any more.
            ask(&core, Body::CloseDataset(v1::CloseDataset { handle: part }), &[]);
        }
        for a in v["asks"].as_array().unwrap() {
            let step = a["step"].as_str().unwrap();
            let got = answered(&core, shelf, step, &a["json"]);
            for (g, w) in got.iter().zip(&arrays(&a["head"], &bytes(a["bytes"].as_str().unwrap()))) {
                assert!(g == w, "{name} {step}: {} differs", w.0);
            }
        }
        ask(&core, Body::CloseDataset(v1::CloseDataset { handle: shelf }), &[]);
        assert!(matches!(ask(&core, search(shelf, "count", &json!({})), &[]).0, Body::Error(_)));
    }
    let _ = std::fs::remove_dir_all(&dir);
}
