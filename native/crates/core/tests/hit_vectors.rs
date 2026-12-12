//! The vehicle-hit store in the core (docs/vehicle-hits.md#in-the-app) against the page's own answers: the shared
//! vector `native/vectors/hits/expected.json`, written by `src/vehicle/mass/coreHits.test.ts` from the page's
//! columns (`UPDATE_VECTORS=1`). The page's batches are appended as it sends them (the same bytes); the counts of
//! each code the panel lists, and every selection page (the hits' indices and each column's bytes, laid out as the
//! page reads them) must be the page's. Also: only the window may use the store, a full machine refuses rows, a new
//! store drops the last one.

use std::path::PathBuf;

use heat3d_core::service::{Access, Core};
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};
use serde_json::Value;

fn expected() -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/hits/expected.json");
    serde_json::from_str(&std::fs::read_to_string(p).expect("expected.json: UPDATE_VECTORS=1 npx vitest run src/vehicle/mass/coreHits.test.ts")).unwrap()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

fn call(core: &Core, body: Body, input: &[u8], access: Access) -> (Body, Vec<u8>) {
    let out = core.handle_as(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, input), access);
    let (env, payload) = unframe(&out).unwrap();
    (env.body.unwrap(), payload.to_vec())
}

fn schema(v: &Value) -> Vec<v1::HitColumnSpec> {
    v["schema"].as_array().unwrap().iter().map(|c| v1::HitColumnSpec { name: c["name"].as_str().unwrap().into(), width: c["width"].as_u64().unwrap() as u32 }).collect()
}

fn info(b: Body) -> v1::HitStoreInfo {
    match b {
        Body::HitStoreInfo(i) => i,
        other => panic!("expected hit store info, got {other:?}"),
    }
}

/// A store with the vector's batches, appended as the page sends them.
fn filled(core: &Core, v: &Value) -> u64 {
    let cols = schema(v);
    let start = info(call(core, Body::HitStoreAppend(v1::HitStoreAppend { handle: 0, columns: cols.clone(), rows: 0, reserve_bytes: 0 }), &[], Access::OWNER).0);
    assert!(start.handle > 0);
    for b in v["batches"].as_array().unwrap() {
        let rows = b["rows"].as_u64().unwrap();
        // A reserve of one byte: the test's rows never meet a full machine.
        let i = info(call(core, Body::HitStoreAppend(v1::HitStoreAppend { handle: start.handle, columns: cols.clone(), rows, reserve_bytes: 1 }), &unhex(b["payload"].as_str().unwrap()), Access::OWNER).0);
        assert!(!i.full);
    }
    start.handle
}

#[test]
fn counts_and_selections_are_the_pages() {
    let v = expected();
    let core = Core::new();
    let h = filled(&core, &v);
    let rows = v["rows"].as_u64().unwrap();
    let width: u64 = schema(&v).iter().map(|c| c.width as u64).sum();

    let names: Vec<String> = v["counts"].as_object().unwrap().keys().cloned().collect();
    let (b, payload) = call(&core, Body::HitStoreCount(v1::HitStoreCount { handle: h, columns: names.clone() }), &[], Access::OWNER);
    let Body::HitStoreCounts(c) = b else { panic!("{b:?}") };
    assert_eq!(c.rows, rows);
    for (k, name) in names.iter().enumerate() {
        let buf = &c.counts[k];
        let got: Vec<f64> = payload[buf.offset as usize..(buf.offset + buf.length) as usize].chunks_exact(8).map(|x| f64::from_le_bytes(x.try_into().unwrap())).collect();
        let want: Vec<f64> = v["counts"][name].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
        assert_eq!(got, want, "counts of {name}");
    }

    for q in v["selections"].as_array().unwrap() {
        let sel = v1::HitStoreSelect {
            handle: h,
            column: q["column"].as_str().unwrap().into(),
            codes: q["codes"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u32).collect(),
            offset: q["offset"].as_u64().unwrap(),
            limit: q["limit"].as_u64().unwrap(),
        };
        let (b, payload) = call(&core, Body::HitStoreSelect(sel.clone()), &[], Access::OWNER);
        let Body::HitStoreRows(r) = b else { panic!("{b:?}") };
        let index: Vec<u64> = q["index"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap()).collect();
        assert_eq!(r.total, q["total"].as_u64().unwrap(), "{sel:?}");
        assert_eq!(r.rows, index.len() as u64);
        assert_eq!(r.columns.len(), schema(&v).len());
        // The payload byte for byte: the page reads its buffers where they are.
        assert_eq!(payload, unhex(q["payload"].as_str().unwrap()), "{sel:?}");
        let ix = r.index.unwrap();
        let got: Vec<u64> = payload[ix.offset as usize..(ix.offset + ix.length) as usize].chunks_exact(4).map(|x| u32::from_le_bytes(x.try_into().unwrap()) as u64).collect();
        assert_eq!(got, index);
    }

    // The store's size, and its rows gone once released.
    let i = info(call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: h, columns: vec![], rows: 0, reserve_bytes: 0 }), &[], Access::OWNER).0);
    assert_eq!(i.rows, rows);
    assert_eq!(i.bytes, rows * width);
    info(call(&core, Body::HitStoreRelease(v1::HitStoreRelease { handle: h }), &[], Access::OWNER).0);
    let (b, _) = call(&core, Body::HitStoreCount(v1::HitStoreCount { handle: h, columns: names }), &[], Access::OWNER);
    assert!(matches!(b, Body::Error(_)));
}

#[test]
fn refuses_rows_on_a_full_machine_and_from_elsewhere() {
    let v = expected();
    let core = Core::new();
    let cols = schema(&v);
    let b = &v["batches"][0];
    let rows = b["rows"].as_u64().unwrap();
    let payload = unhex(b["payload"].as_str().unwrap());
    // A session member's request: the hit store is the window's only.
    let (e, _) = call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: 0, columns: cols.clone(), rows: 0, reserve_bytes: 0 }), &[], Access::REMOTE);
    assert!(matches!(e, Body::Error(_)));
    let h = info(call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: 0, columns: cols.clone(), rows: 0, reserve_bytes: 0 }), &[], Access::OWNER).0).handle;
    // More reserve than the machine has: full, nothing kept.
    let i = info(call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: h, columns: cols.clone(), rows, reserve_bytes: u64::MAX / 4 }), &payload, Access::OWNER).0);
    assert!(i.full);
    assert_eq!(i.rows, 0);
    assert!(i.total_bytes > 0 && i.available_bytes > 0);
    // Rows of another schema, and a payload too short, are refused.
    let other = vec![v1::HitColumnSpec { name: "victim".into(), width: 4 }];
    assert!(matches!(call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: h, columns: other, rows: 1, reserve_bytes: 1 }), &[0u8; 8], Access::OWNER).0, Body::Error(_)));
    assert!(matches!(call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: h, columns: cols.clone(), rows, reserve_bytes: 1 }), &payload[..payload.len() / 2], Access::OWNER).0, Body::Error(_)));
    // A new store drops the last.
    let h2 = info(call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: 0, columns: cols.clone(), rows: 0, reserve_bytes: 0 }), &[], Access::OWNER).0).handle;
    assert_ne!(h, h2);
    assert!(matches!(call(&core, Body::HitStoreCount(v1::HitStoreCount { handle: h, columns: vec!["victim".into()] }), &[], Access::OWNER).0, Body::Error(_)));
}
