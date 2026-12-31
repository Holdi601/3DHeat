//! The dataset build against the shared vectors (`native/vectors/build`): each
//! case built by the core must give what the web app's build wrote down in
//! `expected.json` (`src/data/native/buildVectors.test.ts`).

use std::path::PathBuf;

use heat3d_core::build::{build, BuildSpec, Built, Col, Look, Mapping};
use heat3d_core::filter::Clause;
use heat3d_core::parquet::ParquetFile;
use heat3d_core::source::map;
use serde_json::Value;

fn dir() -> PathBuf {
    let d = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/build");
    // The text files (CSV, Tacview) are kept in texts.json: written out next to the others when missing.
    static TEXTS: std::sync::Once = std::sync::Once::new();
    TEXTS.call_once(|| {
        let texts: serde_json::Map<String, Value> = serde_json::from_str(&std::fs::read_to_string(d.join("texts.json")).unwrap()).unwrap();
        for (name, text) in texts {
            let at = d.join(&name);
            if !at.exists() {
                std::fs::write(at, text.as_str().unwrap()).unwrap();
            }
        }
    });
    d
}

fn s(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

/// A `ColumnMapping` (over `emptyColumnMapping()`) as the page sends it.
fn spec_of(c: &Value) -> BuildSpec {
    let m = &c["mapping"];
    let numeric = |n: &str| m["extraNumeric"].get(n).and_then(Value::as_bool).unwrap_or(true);
    let look = match m["lookMode"].as_str().unwrap_or("none") {
        "yawPitch" => Look::YawPitch { yaw: s(&m["yaw"]), pitch: s(&m["pitch"]), degrees: m["angleUnit"].as_str().unwrap_or("degrees") == "degrees" },
        "vector" => Look::Vector { x: s(&m["dirX"]), y: s(&m["dirY"]), z: s(&m["dirZ"]) },
        _ => Look::None,
    };
    let axes = &m["axes"];
    let filter = m["rowFilter"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|f| match f["kind"].as_str() {
                    Some("set") => Clause::Set {
                        column: f["column"].as_str().unwrap().into(),
                        values: f["values"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().into()).collect(),
                    },
                    _ => Clause::Range { column: f["column"].as_str().unwrap().into(), min: f["min"].as_f64(), max: f["max"].as_f64() },
                })
                .collect()
        })
        .unwrap_or_default();
    BuildSpec {
        mapping: Mapping {
            x: s(&m["x"]),
            y: s(&m["y"]),
            z: s(&m["z"]),
            time: s(&m["time"]),
            time_unit: m["timeUnit"].as_str().unwrap_or("seconds").into(),
            look,
            person: s(&m["personId"]),
            team: s(&m["teamId"]),
            session: s(&m["sessionId"]),
            extra: m["extra"].as_array().map(|a| a.iter().map(|v| v.as_str().unwrap()).map(|n| (n.to_owned(), numeric(n))).collect()).unwrap_or_default(),
            on_demand: vec![],
            up_z: axes["up"].as_str().unwrap_or("z") == "z",
            flip: [axes["flipX"].as_bool().unwrap_or(false), axes["flipY"].as_bool().unwrap_or(false), axes["flipZ"].as_bool().unwrap_or(false)],
            scale: axes["scale"].as_f64().unwrap_or(1.0),
        },
        filter,
        stride: c["stride"].as_u64().unwrap_or(1) as usize,
        names: c["files"].as_array().unwrap().iter().map(|f| f.as_str().unwrap().into()).collect(),
        max_sessions: 0,
        by_hand: m["byHand"].as_array().map(|a| a.iter().map(|v| v.as_str().unwrap().into()).collect()).unwrap_or_default(),
        ..Default::default()
    }
}

fn b64(s: &str) -> Vec<u8> {
    let val = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => (c - b'A') as u32,
            b'a'..=b'z' => (c - b'a' + 26) as u32,
            b'0'..=b'9' => (c - b'0' + 52) as u32,
            b'+' => 62,
            _ => 63,
        }
    };
    let b: Vec<u8> = s.bytes().filter(|&c| c != b'=').collect();
    let mut out = Vec::with_capacity(b.len() * 3 / 4);
    for q in b.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in q.iter().enumerate() {
            n |= val(c) << (18 - 6 * i);
        }
        for i in 0..q.len().saturating_sub(1) {
            out.push((n >> (16 - 8 * i)) as u8);
        }
    }
    out
}

/// A packed column of the expected file as raw little-endian words.
fn words(v: &Value) -> Option<(String, Vec<u8>)> {
    if v.is_null() {
        return None;
    }
    Some((v["type"].as_str().unwrap().to_owned(), b64(v["b64"].as_str().unwrap())))
}

fn bytes<T: Copy>(v: &[T]) -> Vec<u8> {
    // SAFETY: plain numbers.
    unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, std::mem::size_of_val(v)) }.to_vec()
}

fn check_col(case: &str, what: &str, want: &Value, got: Option<(&str, Vec<u8>)>, ulps: u32) {
    match (words(want), got) {
        (None, None) => {}
        (Some((t, w)), Some((gt, g))) => {
            assert_eq!(t, gt, "{case}: {what} type");
            assert_eq!(w.len(), g.len(), "{case}: {what} length");
            if w != g {
                assert!(t == "f32" && ulps > 0, "{case}: {what} differs");
                for (i, (a, b)) in w.chunks(4).zip(g.chunks(4)).enumerate() {
                    let a = u32::from_le_bytes(a.try_into().unwrap()) as i64;
                    let b = u32::from_le_bytes(b.try_into().unwrap()) as i64;
                    assert!((a - b).abs() <= ulps as i64, "{case}: {what}[{i}] {} vs {}", f32::from_bits(a as u32), f32::from_bits(b as u32));
                }
            }
        }
        (w, g) => panic!("{case}: {what} present {} vs {}", w.is_some(), g.is_some()),
    }
}

fn f32s(v: &Option<Vec<f32>>) -> Option<(&'static str, Vec<u8>)> {
    v.as_ref().map(|v| ("f32", bytes(v)))
}

fn close(case: &str, what: &str, want: &Value, got: f64) {
    let w = want.as_f64().unwrap_or(f64::NAN);
    assert!(w == got || (w - got).abs() <= 1e-9 * w.abs().max(1.0), "{case}: {what} {w} vs {got}");
}

fn compare(case: &str, e: &Value, b: &Built, failed: &[String], by_hand: &[String]) {
    assert_eq!(e["count"].as_u64().unwrap() as usize, b.rows, "{case}: rows");
    let want_failed: Vec<String> = e["failed"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().into()).collect();
    assert_eq!(want_failed, failed, "{case}: failed files");
    check_col(case, "px", &e["px"], Some(("f32", bytes(&b.x))), 0);
    check_col(case, "py", &e["py"], Some(("f32", bytes(&b.y))), 0);
    check_col(case, "pz", &e["pz"], Some(("f32", bytes(&b.z))), 0);
    check_col(case, "time", &e["time"], f32s(&b.time), 0);
    let look_ulps = if case.contains("vector") { 1 } else { 0 };
    check_col(case, "yaw", &e["yaw"], f32s(&b.yaw), look_ulps);
    check_col(case, "pitch", &e["pitch"], f32s(&b.pitch), look_ulps);
    check_col(case, "personId", &e["personId"], b.person.as_ref().map(|v| ("u32", bytes(v))), 0);
    check_col(case, "teamId", &e["teamId"], b.team.as_ref().map(|v| ("u16", bytes(v))), 0);
    check_col(case, "sessionId", &e["sessionId"], b.session.as_ref().map(|v| ("u32", bytes(v))), 0);
    check_col(case, "sessionRows", &e["sessionRows"], b.session_rows.as_ref().map(|v| ("u32", bytes(v))), 0);
    check_col(case, "sessionStart", &e["sessionStart"], f32s(&b.session_start), 0);
    check_col(case, "sessionEnd", &e["sessionEnd"], f32s(&b.session_end), 0);
    check_col(case, "personTeam", &e["personTeam"], b.person_team.as_ref().map(|v| ("u16", bytes(v))), 0);
    check_col(case, "personSlot", &e["personSlot"], b.person_slot.as_ref().map(|v| ("u16", bytes(v))), 0);
    check_col(case, "teamSizes", &e["teamSizes"], b.team_sizes.as_ref().map(|v| ("u32", bytes(v))), 0);
    check_col(case, "lifetime", &e["lifetime"], f32s(&b.lifetime), 0);
    check_col(case, "personShared", &e["personShared"], b.person_shared.as_ref().map(|v| ("u8", v.clone())), 0);
    let labels = |v: &Value| -> Vec<String> { v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().into()).collect() };
    assert_eq!(labels(&e["personLabels"]), b.person_labels, "{case}: person labels");
    assert_eq!(labels(&e["teamLabels"]), b.team_labels, "{case}: team labels");
    assert_eq!(labels(&e["sessionLabels"]), b.session_labels, "{case}: session labels");
    close(case, "maxLifetimeGap", &e["maxLifetimeGap"], b.max_lifetime_gap);
    close(case, "timeOrigin", &e["timeOrigin"], b.time_origin);
    match b.epoch_ms {
        Some(v) => close(case, "epochMs", &e["epochMs"], v),
        None => assert!(e["epochMs"].is_null(), "{case}: epochMs"),
    }
    close(case, "timeRange[0]", &e["timeRange"][0], b.time_range[0]);
    close(case, "timeRange[1]", &e["timeRange"][1], b.time_range[1]);
    for (k, name) in ["X", "Y", "Z"].iter().enumerate() {
        close(case, &format!("min{name}"), &e["bounds"][format!("min{name}")], b.bounds.min[k]);
        close(case, &format!("max{name}"), &e["bounds"][format!("max{name}")], b.bounds.max[k]);
    }
    assert_eq!(e["recordingsAligned"].as_u64().unwrap() as usize, b.aligned, "{case}: aligned");
    match (&e["series"], &b.series) {
        (Value::Null, None) => {}
        (s, Some(g)) => {
            assert_eq!(s["campaign"].as_str().unwrap(), g.campaign, "{case}: campaign");
            let ss = s["sessions"].as_array().unwrap();
            assert_eq!(ss.len(), g.sessions.len(), "{case}: series sessions");
            for (w, g) in ss.iter().zip(&g.sessions) {
                assert_eq!(w["session"].as_u64().unwrap() as u32, g.session, "{case}: series session");
                close(case, "series start", &w["start"], g.start);
                close(case, "series end", &w["end"], g.end);
                close(case, "series realStart", &w["realStart"], g.real_start);
            }
        }
        (w, g) => panic!("{case}: series {w} vs {}", g.is_some()),
    }
    let attrs = e["attrs"].as_array().unwrap();
    assert_eq!(attrs.iter().map(|a| a["name"].as_str().unwrap().to_owned()).collect::<Vec<_>>(), b.attrs.iter().map(|a| a.name.clone()).collect::<Vec<_>>(), "{case}: attrs");
    for (w, g) in attrs.iter().zip(&b.attrs) {
        let what = format!("attr {}", g.name);
        close(case, &format!("{what} min"), &w["min"], g.min);
        close(case, &format!("{what} max"), &w["max"], g.max);
        match (&w["categories"], &g.categories) {
            (Value::Null, None) => {}
            (c, Some(l)) => assert_eq!(&labels(c), l, "{case}: {what} categories"),
            _ => panic!("{case}: {what} kind"),
        }
        let data = match &g.data {
            Col::F32(v) => ("f32", bytes(v)),
            Col::U32(v) => ("u32", bytes(v)),
            Col::U16(v) => ("u16", bytes(v)),
            Col::U8(v) => ("u8", v.clone()),
        };
        check_col(case, &what, &w["data"], Some(data), 0);
    }
    // The warnings the build decides, as facts.
    let warn = e["warnings"].as_array().unwrap();
    let dropped: Vec<(String, usize)> = warn
        .iter()
        .filter(|w| w["key"] == "data.builder.columnDropped")
        .map(|w| (w["values"]["column"].as_str().unwrap().into(), w["values"]["count"].as_u64().unwrap() as usize))
        .collect();
    // The page tells of the ones ticked by hand; the core names every one it gave up.
    let told: Vec<(String, usize)> = b.dropped_columns.iter().filter(|(n, _)| by_hand.contains(n)).cloned().collect();
    assert_eq!(dropped, told, "{case}: dropped columns");
    let shared = warn.iter().find(|w| w["key"] == "data.builder.sharedNames").map_or(0, |w| w["values"]["shared"]["int"].as_u64().unwrap() as usize);
    assert_eq!(shared, b.shared_count, "{case}: names worn twice");
    let notes = e["notes"].as_array().unwrap();
    let files = notes.iter().find(|w| w["key"] == "data.builder.files").map_or(1, |w| w["values"]["count"].as_u64().unwrap() as usize);
    assert_eq!(files, b.sources.max(1), "{case}: files");
    let rejected = notes.iter().find(|w| w["key"] == "data.builder.rejected").map_or(0, |w| w["values"]["count"].as_u64().unwrap() as usize);
    assert_eq!(rejected, b.rejected, "{case}: rejected");
}

#[test]
fn the_core_builds_what_the_web_builds() {
    let cases: Value = serde_json::from_str(&std::fs::read_to_string(dir().join("cases.json")).unwrap()).unwrap();
    let expected: Value = serde_json::from_str(&std::fs::read_to_string(dir().join("expected.json")).unwrap()).unwrap();
    for c in cases.as_array().unwrap() {
        if c["blocks"].as_bool() == Some(true) {
            // Built of the page's blocks: `the_core_builds_the_pages_blocks_as_the_page_does`.
            continue;
        }
        let name = c["name"].as_str().unwrap();
        let spec = spec_of(c);
        let files: Vec<ParquetFile> = spec.names.iter().map(|f| ParquetFile::open(map(&dir().join(f)).unwrap()).unwrap()).collect();
        let b = build(&files, &spec, &|_, _| {}).unwrap_or_else(|e| panic!("{name}: {e:#}"));
        let failed: Vec<String> = b.files.iter().zip(&spec.names).filter(|(r, _)| r.failure.is_some()).map(|(_, n)| n.clone()).collect();
        compare(name, &expected[name], &b, &failed, &spec.by_hand);
    }
}

/// The same through the protocol: a dataset built, its columns read, its chunks packed.
#[test]
fn the_protocol_hands_a_built_dataset_out() {
    use heat3d_core::service::{Access, Core};
    use heat3d_proto::v1::{self, envelope::Body};
    use heat3d_proto::{frame, unframe, PROTOCOL};
    let core = Core::new();
    let ask = |body: Body| -> (v1::Envelope, Vec<u8>) {
        let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, &[]));
        let (env, payload) = unframe(&out).unwrap();
        (env, payload.to_vec())
    };
    let file = |n: &str| v1::FileRef { source: Some(v1::file_ref::Source::Path(dir().join(n).to_string_lossy().into())), member: String::new() };
    let mapping = v1::DatasetMapping {
        x: "x".into(),
        y: "y".into(),
        z: "z".into(),
        time: "time".into(),
        time_unit: "seconds".into(),
        person: "player".into(),
        team: "team".into(),
        up_z: true,
        scale: 1.0,
        extra: vec![v1::ExtraColumn { name: "speed".into(), numeric: true }],
        on_demand: vec![v1::ExtraColumn { name: "gear".into(), numeric: false }],
        ..Default::default()
    };
    let (env, _) = ask(Body::BuildDataset(v1::BuildDataset { files: vec![file("a.parquet")], names: vec!["a.parquet".into()], mapping: Some(mapping), stride: 1, chunk_rows: 128, page_rows: 100, ..Default::default() }));
    let Some(Body::DatasetBuilt(b)) = env.body else { panic!("{:?}", env.body) };
    assert_eq!(b.rows, 297);
    assert_eq!(b.chunks.len(), 3);
    // Thinned per person (each unit's every k-th row, its first always), k widened until the copy fits 100.
    assert_eq!((b.page_step, b.page_rows), (4, 76));
    assert!(b.columns.iter().any(|c| c == "@px") && b.columns.iter().any(|c| c == "speed"));
    // The viewer's copy: those rows, and which of the core's each is (`@coreRow`, rising, every person in it).
    assert!(b.columns.iter().any(|c| c == "@coreRow"));
    let (env, payload) = ask(Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@px".into(), "@lifetime".into(), "gear".into(), "@coreRow".into(), "@person".into()], ..Default::default() }));
    let Some(Body::DatasetColumns(c)) = env.body else { panic!() };
    assert_eq!(c.columns.len(), 5);
    assert_eq!(c.columns[0].values.as_ref().unwrap().length, 76 * 4);
    assert_eq!(c.columns[1].values.as_ref().unwrap().length, 76 * 4);
    let u32s = |k: usize| {
        let buf = c.columns[k].values.as_ref().unwrap();
        payload[buf.offset as usize..(buf.offset + buf.length) as usize].chunks_exact(4).map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect::<Vec<u32>>()
    };
    let core_row = u32s(3);
    assert_eq!(core_row.len(), 76);
    assert!(core_row.windows(2).all(|w| w[0] < w[1]) && core_row[0] == 0);
    let persons: std::collections::HashSet<u32> = u32s(4).into_iter().collect();
    assert_eq!(persons.len(), b.person_labels.len(), "every person keeps a row");
    let gear = &c.columns[2];
    // Category ids held and handed out in 16 bits (FB12-D1: every kept category column of up to 65,536 values).
    assert_eq!((gear.element.as_str(), gear.numeric), ("u16", false));
    assert_eq!(gear.categories[0], "");
    assert!(payload.len() >= 3 * 76 * 4);
    // A chunk's filter column, and its packed parts.
    let (env, _) = ask(Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["speed".into()], by_chunk: true, chunk: 2, ..Default::default() }));
    let Some(Body::DatasetColumns(c)) = env.body else { panic!() };
    assert_eq!(c.columns[0].values.as_ref().unwrap().length, (297 - 256) * 4);
    for (part, per) in [(v1::ChunkPart::Positions, 8), (v1::ChunkPart::Times, 4)] {
        let (env, _) = ask(Body::ReadChunk(v1::ReadChunk { handle: b.handle, index: 1, part: part as i32, shared: false, team_map: 0 }));
        let Some(Body::ChunkData(d)) = env.body else { panic!() };
        assert_eq!(d.data.unwrap().length, 128 * per);
    }
    // Teams lined up by the viewer (`SetTeamMap`): every team one up, wrapping, in every part; the packed
    // groups follow, the rest of each row stays; `teamRaw` reads the data's own team.
    let teams = b.team_labels.len() as u32;
    assert!(teams >= 2);
    let up: Vec<u32> = (0..teams).map(|t| (t + 1) % teams).collect();
    let (env, _) = ask(Body::SetTeamMap(v1::SetTeamMap { handle: b.handle, id: 7, fallback: up.clone(), ..Default::default() }));
    assert!(matches!(env.body, Some(Body::TeamMapSet(v1::TeamMapSet { id: 7 }))), "{:?}", env.body);
    let words = |map: u32| {
        let (env, payload) = ask(Body::ReadChunk(v1::ReadChunk { handle: b.handle, index: 0, part: v1::ChunkPart::Positions as i32, shared: false, team_map: map }));
        let Some(Body::ChunkData(d)) = env.body else { panic!("{:?}", env.body) };
        let buf = d.data.unwrap();
        payload[buf.offset as usize..(buf.offset + buf.length) as usize].chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<u32>>()
    };
    let (raw, shown) = (words(0), words(7));
    assert_eq!(raw.len(), shown.len());
    let mut moved = 0;
    for (k, (a, s)) in raw.iter().zip(&shown).enumerate() {
        if k % 2 == 0 {
            assert_eq!(a, s);
        } else {
            assert_eq!(s & 0xffff, a & 0xffff);
            assert_eq!(s >> 16, up[(a >> 16) as usize]);
            moved += (s >> 16 != a >> 16) as usize;
        }
    }
    assert!(moved > 0);
    let (env, _) = ask(Body::ReadChunk(v1::ReadChunk { handle: b.handle, index: 0, part: v1::ChunkPart::Positions as i32, shared: false, team_map: 8 }));
    assert!(matches!(env.body, Some(Body::Error(_))), "an unknown team map is an error");
    let (env, payload) = ask(Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["teamRaw".into()], by_chunk: true, chunk: 0, ..Default::default() }));
    let Some(Body::DatasetColumns(c)) = env.body else { panic!() };
    let buf = c.columns[0].values.as_ref().unwrap();
    let vals: Vec<f32> = payload[buf.offset as usize..(buf.offset + buf.length) as usize].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    assert!(vals.iter().zip(raw.iter().skip(1).step_by(2)).all(|(v, w)| *v as u32 == w >> 16), "teamRaw is the data's own team");
    // What the window loaded is the window's alone: another caller neither reads nor changes nor closes it.
    let (env, _) = ask(Body::OpenDataset(v1::OpenDataset { files: vec![file("a.parquet")] }));
    let Some(Body::DatasetInfo(opened)) = env.body else { panic!("{:?}", env.body) };
    let one = |names: Vec<String>| v1::ReadDatasetColumns { handle: b.handle, names, ..Default::default() };
    for body in [
        Body::ReadDatasetColumns(one(vec!["@px".into()])),
        Body::ReadChunk(v1::ReadChunk { handle: b.handle, index: 0, part: v1::ChunkPart::Positions as i32, shared: false, team_map: 0 }),
        Body::SetTeamMap(v1::SetTeamMap { handle: b.handle, id: 9, fallback: up, ..Default::default() }),
        Body::CloseDataset(v1::CloseDataset { handle: b.handle }),
        Body::HeatTileQuery(v1::HeatTileQuery { dataset: opened.handle, x: "x".into(), y: "z".into(), ..Default::default() }),
        Body::BeginBuild(v1::BeginBuild { token: "t".into(), expected_rows: 1 << 40, ..Default::default() }),
        Body::Echo(v1::Echo { payload_bytes: 1 << 20 }),
    ] {
        let what = format!("{body:?}");
        let out = core.handle_as(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, &[]), Access::REMOTE);
        assert!(matches!(unframe(&out).unwrap().0.body, Some(Body::Error(_))), "{what}");
    }
    let (env, _) = ask(Body::ReadDatasetColumns(one(vec!["@px".into()])));
    assert!(matches!(env.body, Some(Body::DatasetColumns(_))), "still there for the window");
}

// ---------------------------------------------------------------- datasets of the page's blocks

/// The dataset the core built and finished, as the page takes it: every column, by name.
struct Taken {
    built: heat3d_proto::v1::DatasetBuilt,
    attrs: Vec<heat3d_proto::v1::BuiltAttr>,
    cols: std::collections::HashMap<String, (String, Vec<u8>)>,
}

fn ask(core: &heat3d_core::service::Core, body: heat3d_proto::v1::envelope::Body, payload: &[u8]) -> (heat3d_proto::v1::envelope::Body, Vec<u8>) {
    use heat3d_proto::{frame, unframe, v1, PROTOCOL};
    let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, payload));
    let (env, data) = unframe(&out).unwrap();
    (env.body.unwrap(), data.to_vec())
}

/// A recorded request, sent as it is: its answer, which must not be an error.
fn replay(core: &heat3d_core::service::Core, case: &str, frame: &[u8]) -> heat3d_proto::v1::envelope::Body {
    use heat3d_proto::{unframe, v1::envelope::Body};
    let out = core.handle(frame);
    let body = unframe(&out).unwrap().0.body.unwrap();
    if let Body::Error(e) = &body {
        panic!("{case}: {}", e.message);
    }
    body
}

/// `FinishBuild`, the page's plan for the added columns, and every column read.
fn finish_blocks(core: &heat3d_core::service::Core, case: &str, v: &Value) -> Taken {
    use heat3d_proto::v1::{self, envelope::Body};
    let strs = |x: &Value| -> Vec<String> { x.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_owned()).collect() };
    let (b, _) = ask(core, Body::FinishBuild(v1::FinishBuild { token: "vectors".into(), page_rows: 0, derive: v["derive"].as_bool().unwrap(), hold: strs(&v["hold"]), ..Default::default() }), &[]);
    let Body::DatasetBuilt(built) = b else { panic!("{case}: {b:?}") };
    let mut attrs = built.attrs.clone();
    if !v["plan"].is_null() {
        let (r, _) = ask(core, Body::DeriveColumns(v1::DeriveColumns { handle: built.handle, step: "inputs".into(), json: serde_json::json!({ "sets": v["sets"] }).to_string() }), &[]);
        let Body::ColumnsDerived(r) = r else { panic!("{case}: {r:?}") };
        let got: Value = serde_json::from_str(&r.json).unwrap();
        assert_eq!(got["cats"], v["cats"], "{case}: the category columns the added ones are worked out from");
        let (r, _) = ask(core, Body::DeriveColumns(v1::DeriveColumns { handle: built.handle, step: "apply".into(), json: v["plan"].to_string() }), &[]);
        let Body::ColumnsDerived(r) = r else { panic!("{case}: {r:?}") };
        attrs.extend(r.attrs);
    }
    let mut names = built.columns.clone();
    names.extend(attrs.iter().skip(built.attrs.len()).map(|a| a.name.clone()));
    let (r, payload) = ask(core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: built.handle, names, ..Default::default() }), &[]);
    let Body::DatasetColumns(r) = r else { panic!("{case}: {r:?}") };
    let cols = r
        .columns
        .iter()
        .map(|c| {
            let buf = c.values.as_ref().unwrap();
            (c.name.clone(), (c.element.clone(), payload[buf.offset as usize..(buf.offset + buf.length) as usize].to_vec()))
        })
        .collect();
    Taken { built, attrs, cols }
}

/// What the page built (`expected.json`) against what the core built of the page's blocks.
fn compare_taken(case: &str, e: &Value, t: &Taken) {
    let b = &t.built;
    assert_eq!(e["count"].as_u64().unwrap(), b.rows, "{case}: rows");
    assert_eq!(b.page_step, 1, "{case}: the whole dataset taken");
    let col = |name: &str| t.cols.get(name).map(|(el, bytes)| (el.as_str(), bytes.clone()));
    let look_ulps = if case.contains("vector") { 1 } else { 0 };
    for (what, name, ulps) in [
        ("px", "@px", 0),
        ("py", "@py", 0),
        ("pz", "@pz", 0),
        ("time", "@time", 0),
        ("yaw", "@yaw", look_ulps),
        ("pitch", "@pitch", look_ulps),
        ("personId", "@person", 0),
        ("teamId", "@team", 0),
        ("sessionId", "@session", 0),
        ("sessionRows", "@sessionRows", 0),
        ("sessionStart", "@sessionStart", 0),
        ("sessionEnd", "@sessionEnd", 0),
        ("personTeam", "@personTeam", 0),
        ("personSlot", "@personSlot", 0),
        ("teamSizes", "@teamSizes", 0),
        ("lifetime", "@lifetime", 0),
        ("personShared", "@personShared", 0),
    ] {
        check_col(case, what, &e[what], col(name), ulps);
    }
    let labels = |v: &Value| -> Vec<String> { v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().into()).collect() };
    assert_eq!(labels(&e["personLabels"]), b.person_labels, "{case}: person labels");
    assert_eq!(labels(&e["teamLabels"]), b.team_labels, "{case}: team labels");
    assert_eq!(labels(&e["sessionLabels"]), b.session_labels, "{case}: session labels");
    close(case, "maxLifetimeGap", &e["maxLifetimeGap"], b.max_lifetime_gap);
    close(case, "timeOrigin", &e["timeOrigin"], b.time_origin);
    match b.epoch_ms {
        Some(v) => close(case, "epochMs", &e["epochMs"], v),
        None => assert!(e["epochMs"].is_null(), "{case}: epochMs"),
    }
    if b.has_time {
        close(case, "timeRange[0]", &e["timeRange"][0], b.time_range[0]);
        close(case, "timeRange[1]", &e["timeRange"][1], b.time_range[1]);
    }
    for (k, name) in ["X", "Y", "Z"].iter().enumerate() {
        close(case, &format!("min{name}"), &e["bounds"][format!("min{name}")], b.bounds[k]);
        close(case, &format!("max{name}"), &e["bounds"][format!("max{name}")], b.bounds[3 + k]);
    }
    assert_eq!(e["recordingsAligned"].as_u64().unwrap(), b.aligned, "{case}: aligned");
    let series: Value = if b.series_json.is_empty() { Value::Null } else { serde_json::from_str(&b.series_json).unwrap() };
    assert_eq!(e["series"].is_null(), series.is_null(), "{case}: series");
    if !series.is_null() {
        assert_eq!(e["series"]["campaign"], series["campaign"], "{case}: campaign");
        assert_eq!(e["series"]["sessions"].as_array().unwrap().len(), series["sessions"].as_array().unwrap().len(), "{case}: series sessions");
    }
    let want = e["attrs"].as_array().unwrap();
    assert_eq!(want.iter().map(|a| a["name"].as_str().unwrap()).collect::<Vec<_>>(), t.attrs.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), "{case}: attrs");
    for (w, g) in want.iter().zip(&t.attrs) {
        let what = format!("attr {}", g.name);
        // A float32 range (serde_json may read the page's shortest form one bit off in f64).
        assert_eq!(w["min"].as_f64().unwrap() as f32, g.min as f32, "{case}: {what} min");
        assert_eq!(w["max"].as_f64().unwrap() as f32, g.max as f32, "{case}: {what} max");
        if g.numeric {
            assert!(w["categories"].is_null(), "{case}: {what} kind");
        } else {
            assert_eq!(labels(&w["categories"]), g.categories, "{case}: {what} categories");
        }
        // The core holds and hands out category ids in 16 bits (FB12-D1), the page's build 32: the same ids.
        let got = col(&g.name).map(|(el, bytes)| {
            if g.numeric {
                (el, bytes)
            } else {
                assert_eq!(el, "u16", "{case}: {what} ids in 16 bits");
                ("u32", bytes.chunks_exact(2).flat_map(|w| (u16::from_le_bytes([w[0], w[1]]) as u32).to_le_bytes()).collect())
            }
        });
        check_col(case, &what, &w["data"], got, 0);
    }
    let warn = e["warnings"].as_array().unwrap();
    let shared = warn.iter().find(|w| w["key"] == "data.builder.sharedNames").map_or(0, |w| w["values"]["shared"]["int"].as_u64().unwrap());
    assert_eq!(shared, b.shared_count, "{case}: names worn twice");
    let notes = e["notes"].as_array().unwrap();
    let files = notes.iter().find(|w| w["key"] == "data.builder.files").map_or(1, |w| w["values"]["count"].as_u64().unwrap());
    assert_eq!(files, (b.sources as u64).max(1), "{case}: files");
    let rejected = notes.iter().find(|w| w["key"] == "data.builder.rejected").map_or(0, |w| w["values"]["count"].as_u64().unwrap());
    assert_eq!(rejected, b.rejected, "{case}: rejected");
}

fn unb64(v: &Value) -> Vec<u8> {
    b64(v.as_str().unwrap())
}

/// The loads the page parses (CSV, ISO-8601 times, Tacview, OCAP, a mix), built by the core of the
/// blocks the page sends (`blocks.json`), must be the page's own build (`expected.json`). Each case
/// twice where it holds CSV files: every block from the page, and each CSV file scanned by the core.
#[test]
fn the_core_builds_the_pages_blocks_as_the_page_does() {
    use heat3d_core::service::Core;
    use heat3d_proto::v1::{self, envelope::Body};
    use heat3d_proto::unframe;
    let cases: Value = serde_json::from_str(&std::fs::read_to_string(dir().join("cases.json")).unwrap()).unwrap();
    let expected: Value = serde_json::from_str(&std::fs::read_to_string(dir().join("expected.json")).unwrap()).unwrap();
    let blocks: Value = serde_json::from_str(&std::fs::read_to_string(dir().join("blocks.json")).expect("blocks.json: UPDATE_VECTORS=1 npx vitest run src/data/native/buildVectors.test.ts")).unwrap();
    let mut seen = 0;
    for c in cases.as_array().unwrap().iter().filter(|c| c["blocks"].as_bool() == Some(true)) {
        seen += 1;
        let name = c["name"].as_str().unwrap();
        let v = &blocks[name];
        let e = &expected[name];
        let frames: Vec<Vec<u8>> = v["frames"].as_array().unwrap().iter().map(unb64).collect();

        // Every block as the page parsed it.
        let core = Core::new();
        for f in &frames {
            replay(&core, name, f);
        }
        compare_taken(name, e, &finish_blocks(&core, name, v));

        // Each CSV file scanned into its block by the core, the rest as the page sent them.
        let scans = v["scans"].as_object().unwrap();
        if scans.is_empty() {
            continue;
        }
        let core = Core::new();
        replay(&core, name, &frames[0]);
        // The block frames of each file, in order: a block ends with its part that has no `more`.
        let mut per_block: Vec<Vec<&Vec<u8>>> = vec![vec![]];
        for f in &frames[1..] {
            per_block.last_mut().unwrap().push(f);
            let Some(Body::AppendBlock(a)) = unframe(f).unwrap().0.body else { panic!("{name}: not a block") };
            if !a.more {
                per_block.push(vec![]);
            }
        }
        per_block.pop();
        let names: Vec<String> = v["names"].as_array().unwrap().iter().map(|n| n.as_str().unwrap().to_owned()).collect();
        let block_files: Vec<usize> = v["blockFiles"].as_array().unwrap().iter().map(|i| i.as_u64().unwrap() as usize).collect();
        assert_eq!(per_block.len(), block_files.len(), "{name}: a block a file read");
        for (k, &file) in block_files.iter().enumerate() {
            let Some(scan) = scans.get(&file.to_string()) else {
                for f in &per_block[k] {
                    replay(&core, name, f);
                }
                continue;
            };
            let Some(Body::ScanCsvBlock(mut req)) = unframe(&unb64(scan)).unwrap().0.body else { panic!("{name}: not a scan") };
            req.scan.as_mut().unwrap().file = Some(v1::FileRef { source: Some(v1::file_ref::Source::Path(dir().join(&names[file]).to_string_lossy().into())), member: String::new() });
            let (r, _) = ask(&core, Body::ScanCsvBlock(req), &[]);
            let Body::CsvBlockScanned(r) = r else { panic!("{name}: {r:?}") };
            if !r.time_labels.is_empty() {
                // The page reads each label as `Date.parse` does (written down beside the frames).
                let secs: Vec<f64> = r.time_labels.iter().map(|l| v["isoSeconds"][l].as_f64().unwrap_or(f64::NAN)).collect();
                let bytes: Vec<u8> = secs.iter().flat_map(|s| s.to_le_bytes()).collect();
                let (r, _) = ask(
                    &core,
                    Body::ScanCsvBlock(v1::ScanCsvBlock { token: "vectors".into(), index: file as u32, iso_seconds: Some(v1::Buffer { offset: 0, length: bytes.len() as u64 }), ..Default::default() }),
                    &bytes,
                );
                assert!(matches!(r, Body::CsvBlockScanned(_)), "{name}: {r:?}");
            }
            let source_name = (names.len() > 1).then(|| names[file].clone());
            let (r, _) = ask(&core, Body::AppendBlock(v1::AppendBlock { token: "vectors".into(), pending: Some(file as u32), source_name, ..Default::default() }), &[]);
            assert!(matches!(r, Body::BlockAppended(_)), "{name}: {r:?}");
        }
        compare_taken(&format!("{name} (CSV scanned by the core)"), e, &finish_blocks(&core, name, v));
    }
    assert!(seen >= 6, "the block cases");
}

/// A block in parts (`AppendBlock.more`), as one larger than a request carries goes: the same as whole.
#[test]
fn a_block_in_parts_is_the_block_whole() {
    use heat3d_core::service::Core;
    use heat3d_proto::v1::{self, envelope::Body};
    let core = Core::new();
    let f32s = |v: &[f32]| -> Vec<u8> { v.iter().flat_map(|x| x.to_le_bytes()).collect() };
    let send = |core: &Core, token: &str, rows: std::ops::Range<usize>, more: bool, labels: bool| {
        let xs: Vec<f32> = rows.clone().map(|i| i as f32).collect();
        let ids: Vec<u8> = rows.clone().flat_map(|i| ((i % 3) as u32).to_le_bytes()).collect();
        let n = xs.len() as u64 * 4;
        let mut payload = f32s(&xs);
        payload.extend(&ids);
        let buf = |offset: u64, length: u64| Some(v1::Buffer { offset, length });
        let body = Body::AppendBlock(v1::AppendBlock {
            token: token.into(),
            rows: xs.len() as u64,
            x: buf(0, n),
            y: buf(0, n),
            z: buf(0, n),
            time: None,
            person: Some(v1::BlockIds { ids: buf(n, n), labels: if labels { vec!["a".into(), "b".into(), "c".into()] } else { vec![] } }),
            more,
            ..Default::default()
        });
        let (r, _) = ask(core, body, &payload);
        assert!(matches!(r, Body::BlockAppended(_)), "{r:?}");
    };
    let mut got = vec![];
    for (token, parts) in [("whole", vec![0..10]), ("parts", vec![0..4, 4..9, 9..10])] {
        ask(&core, Body::BeginBuild(v1::BeginBuild { token: token.into(), expected_rows: 0, by_hand: Vec::new() }), &[]);
        let last = parts.len() - 1;
        for (k, p) in parts.into_iter().enumerate() {
            send(&core, token, p, k < last, k == 0);
        }
        let (b, _) = ask(&core, Body::FinishBuild(v1::FinishBuild { token: token.into(), ..Default::default() }), &[]);
        let Body::DatasetBuilt(b) = b else { panic!("{b:?}") };
        let (c, payload) = ask(&core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@px".into(), "@person".into()], ..Default::default() }), &[]);
        let Body::DatasetColumns(c) = c else { panic!() };
        let bytes: Vec<Vec<u8>> = c.columns.iter().map(|c| payload[c.values.as_ref().unwrap().offset as usize..][..c.values.as_ref().unwrap().length as usize].to_vec()).collect();
        got.push((b.rows, b.sources, b.person_labels, bytes));
    }
    assert_eq!(got[0].0, 10);
    assert_eq!(got[0], got[1]);
    // A build nobody finished is given up; one finished is gone.
    let (r, _) = ask(&core, Body::FinishBuild(v1::FinishBuild { token: "whole".into(), ..Default::default() }), &[]);
    assert!(matches!(r, Body::Error(_)));
}

/// Memory a test "window" shares: plain heap, every buffer posted kept by id.
struct HeapMemory {
    ptr: *mut u8,
    len: usize,
}
// SAFETY: the test's heap memory, freed once on drop; the core writes it only through `ptr`.
unsafe impl Send for HeapMemory {}
unsafe impl Sync for HeapMemory {}
impl heat3d_core::dataset::SharedMemory for HeapMemory {
    fn ptr(&self) -> *mut u8 {
        self.ptr
    }
    fn len(&self) -> usize {
        self.len
    }
}
impl Drop for HeapMemory {
    fn drop(&mut self) {
        // SAFETY: made by `Box::into_raw` of a boxed slice of `len` bytes.
        unsafe { drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(self.ptr, self.len))) };
    }
}
#[derive(Default)]
struct HeapWindow {
    posted: std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<dyn heat3d_core::dataset::SharedMemory>>>,
}
impl heat3d_core::dataset::SharedSink for HeapWindow {
    fn create(&self, bytes: usize) -> anyhow::Result<std::sync::Arc<dyn heat3d_core::dataset::SharedMemory>> {
        let ptr = Box::into_raw(vec![0u8; bytes].into_boxed_slice()) as *mut u8;
        Ok(std::sync::Arc::new(HeapMemory { ptr, len: bytes }))
    }
    fn post(&self, mem: &std::sync::Arc<dyn heat3d_core::dataset::SharedMemory>, id: u64) -> anyhow::Result<()> {
        self.posted.lock().unwrap().insert(id, mem.clone());
        Ok(())
    }
}

#[test]
fn a_block_through_shared_memory_is_the_block_sent() {
    use heat3d_core::service::Core;
    use heat3d_proto::v1::{self, envelope::Body};
    let window = std::sync::Arc::new(HeapWindow::default());
    let rows = 1000usize;
    let xs: Vec<f32> = (0..rows).map(|i| i as f32 * 0.5).collect();
    let mut payload: Vec<u8> = xs.iter().flat_map(|x| x.to_le_bytes()).collect();
    payload.extend((0..rows).flat_map(|i| ((i % 4) as u32).to_le_bytes()));
    let n = rows as u64 * 4;
    let buf = |offset: u64, length: u64| Some(v1::Buffer { offset, length });
    let block = |token: &str, shared: Option<u64>| {
        Body::AppendBlock(v1::AppendBlock {
            token: token.into(),
            rows: rows as u64,
            x: buf(0, n),
            y: buf(0, n),
            z: buf(0, n),
            attrs: vec![v1::BlockAttr { name: "gear".into(), numeric: false, values: buf(n, n), categories: vec!["a".into(), "b".into(), "c".into(), "d".into()] }],
            shared,
            ..Default::default()
        })
    };
    let mut got = vec![];
    for shared in [false, true] {
        let core = Core::new();
        if shared {
            core.set_shared_sink(window.clone());
        }
        ask(&core, Body::BeginBuild(v1::BeginBuild { token: "t".into(), expected_rows: 0, by_hand: Vec::new() }), &[]);
        if shared {
            let (r, _) = ask(&core, Body::ShareUpload(v1::ShareUpload { token: "t".into(), bytes: payload.len() as u64 }), &[]);
            let Body::UploadShared(u) = r else { panic!("{r:?}") };
            let mem = window.posted.lock().unwrap().remove(&u.shared_id).expect("posted to the window");
            // SAFETY: the posted memory, at least `payload.len()` bytes.
            unsafe { std::ptr::copy_nonoverlapping(payload.as_ptr(), mem.ptr(), payload.len()) };
            let (r, _) = ask(&core, block("t", Some(u.shared_id)), &[]);
            assert!(matches!(r, Body::BlockAppended(_)), "{r:?}");
            // Read once: the same memory is not there for a second block.
            let (r, _) = ask(&core, block("t", Some(u.shared_id)), &[]);
            assert!(matches!(r, Body::Error(_)), "{r:?}");
        } else {
            let (r, _) = ask(&core, block("t", None), &payload);
            assert!(matches!(r, Body::BlockAppended(_)), "{r:?}");
            // Without a window to share with, the core says so: the page sends the payload instead.
            let (r, _) = ask(&core, Body::ShareUpload(v1::ShareUpload { token: "t".into(), bytes: 8 }), &[]);
            let Body::Error(e) = r else { panic!("{r:?}") };
            assert_eq!(e.code, v1::ErrorCode::Unsupported as i32);
        }
        let (b, _) = ask(&core, Body::FinishBuild(v1::FinishBuild { token: "t".into(), ..Default::default() }), &[]);
        let Body::DatasetBuilt(b) = b else { panic!("{b:?}") };
        let (c, data) = ask(&core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@px".into(), "gear".into()], ..Default::default() }), &[]);
        let Body::DatasetColumns(c) = c else { panic!() };
        let bytes: Vec<Vec<u8>> = c.columns.iter().map(|c| data[c.values.as_ref().unwrap().offset as usize..][..c.values.as_ref().unwrap().length as usize].to_vec()).collect();
        got.push((b.rows, bytes));
    }
    assert_eq!(got[0].0, rows as u64);
    assert_eq!(got[0], got[1]);
}

#[test]
fn shared_memory_kept_for_the_next_part_takes_each_part_written_into_it() {
    use heat3d_core::service::Core;
    use heat3d_proto::v1::{self, envelope::Body};
    let window = std::sync::Arc::new(HeapWindow::default());
    let core = Core::new();
    core.set_shared_sink(window.clone());
    let rows = 100usize;
    let n = rows as u64 * 4;
    let part = |shared: u64, keep: bool| {
        Body::AppendBlock(v1::AppendBlock {
            token: "t".into(),
            rows: rows as u64,
            x: Some(v1::Buffer { offset: 0, length: n }),
            y: Some(v1::Buffer { offset: 0, length: n }),
            z: Some(v1::Buffer { offset: 0, length: n }),
            shared: Some(shared),
            keep_shared: keep,
            ..Default::default()
        })
    };
    ask(&core, Body::BeginBuild(v1::BeginBuild { token: "t".into(), expected_rows: 0, by_hand: Vec::new() }), &[]);
    // Room for more than a part: the window writes each part from its start.
    let (r, _) = ask(&core, Body::ShareUpload(v1::ShareUpload { token: "t".into(), bytes: n * 2 }), &[]);
    let Body::UploadShared(u) = r else { panic!("{r:?}") };
    let mem = window.posted.lock().unwrap().remove(&u.shared_id).expect("posted to the window");
    for (k, keep) in [(0u32, true), (1, true), (2, false)] {
        let xs: Vec<u8> = (0..rows).flat_map(|i| ((k as usize * rows + i) as f32).to_le_bytes()).collect();
        // SAFETY: the posted memory, at least `n * 2` bytes.
        unsafe { std::ptr::copy_nonoverlapping(xs.as_ptr(), mem.ptr(), xs.len()) };
        let (r, _) = ask(&core, part(u.shared_id, keep), &[]);
        assert!(matches!(r, Body::BlockAppended(_)), "part {k}: {r:?}");
    }
    // Given back with the last part.
    let (r, _) = ask(&core, part(u.shared_id, false), &[]);
    assert!(matches!(r, Body::Error(_)), "{r:?}");
    let (b, _) = ask(&core, Body::FinishBuild(v1::FinishBuild { token: "t".into(), ..Default::default() }), &[]);
    let Body::DatasetBuilt(b) = b else { panic!("{b:?}") };
    assert_eq!(b.rows, 3 * rows as u64);
    let (c, data) = ask(&core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@px".into()], ..Default::default() }), &[]);
    let Body::DatasetColumns(c) = c else { panic!() };
    let v = c.columns[0].values.as_ref().unwrap();
    let mut xs: Vec<f32> = data[v.offset as usize..][..v.length as usize].chunks(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
    xs.sort_by(f32::total_cmp);
    assert_eq!(xs, (0..3 * rows).map(|i| i as f32).collect::<Vec<_>>());
}
