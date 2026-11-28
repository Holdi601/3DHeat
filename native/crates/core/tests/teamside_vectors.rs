//! Team sides on the core's loads against the shared vector `native/vectors/teamsides`: matches with
//! and without the converters' `mapSide` / `mapSideFrom` columns, swapped spawns, declared sides,
//! rounds and a diagonal spawn line. The page lines the teams up and is the one source of the sides
//! (`src/data/teamSides.ts`); what it made is in `expected.json`
//! (`src/data/native/teamSideVectors.test.ts`). Here the core, given the page's team map and side
//! table, must give every row the page's team: in the chunks it packs, as `teamRaw` and `mapSide`
//! filter columns, and in a heat tile pyramid split by side.

use std::path::PathBuf;
use std::sync::Arc;

use heat3d_core::service::Core;
use heat3d_core::tiles::{decode_tile, tile_id, Sides, Split, TileQuery, TileStore, TILE};
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};
use serde_json::Value;

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/teamsides")
}

fn expected() -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir().join("expected.json")).expect("expected.json: UPDATE_VECTORS=1 npx vitest run src/data/native/teamSideVectors.test.ts")).unwrap()
}

fn u32s(v: &Value) -> Vec<u32> {
    v.as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u32).collect()
}

fn words(payload: &[u8], buf: &v1::Buffer) -> Vec<u32> {
    payload[buf.offset as usize..(buf.offset + buf.length) as usize].chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

#[test]
fn the_core_gives_every_row_the_pages_side() {
    let e = expected();
    let core = Core::new();
    let ask = |body: Body| -> (v1::Envelope, Vec<u8>) {
        let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, &[]));
        let (env, payload) = unframe(&out).unwrap();
        (env, payload.to_vec())
    };
    let m = &e["mapping"];
    let s = |k: &str| m[k].as_str().unwrap().to_string();
    let mapping = v1::DatasetMapping {
        x: s("x"),
        y: s("y"),
        z: s("z"),
        time: s("time"),
        time_unit: "seconds".into(),
        person: s("personId"),
        team: s("teamId"),
        session: s("sessionId"),
        up_z: false,
        scale: 1.0,
        extra: m["extra"].as_array().unwrap().iter().map(|n| n.as_str().unwrap()).map(|n| v1::ExtraColumn { name: n.into(), numeric: m["extraNumeric"][n].as_bool().unwrap() }).collect(),
        ..Default::default()
    };
    let path = dir().join("sides.parquet");
    let file = v1::FileRef { source: Some(v1::file_ref::Source::Path(path.to_string_lossy().into())), member: String::new() };
    // Chunks of 128 rows, and a page copy thinned per unit (as a large load's).
    let (env, _) = ask(Body::BuildDataset(v1::BuildDataset { files: vec![file], names: vec!["sides.parquet".into()], mapping: Some(mapping), stride: 1, chunk_rows: 128, page_rows: 200, ..Default::default() }));
    let Some(Body::DatasetBuilt(b)) = env.body else { panic!("{:?}", env.body) };
    let raw = u32s(&e["raw"]);
    let lined = u32s(&e["lined"]);
    assert_eq!(b.rows as usize, raw.len());
    assert!(b.page_step > 1, "the page copy is thinned");
    assert_eq!(b.team_labels, e["teamLabels"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect::<Vec<_>>());
    // The page's copy carries what it lines the teams up by.
    for c in ["mapSide", "mapSideFrom", "round"] {
        assert!(b.columns.iter().any(|n| n == c), "the page copy has {c}");
    }
    let from = b.attrs.iter().find(|a| a.name == "mapSideFrom").expect("mapSideFrom");
    assert!(!from.numeric && from.categories.iter().any(|v| v == "spawn") && from.categories.iter().any(|v| v == "declared"));

    // The page's team map.
    let tm = &e["teamMap"];
    let parts = tm["parts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| v1::TeamMapPart { session: p["session"].as_u64().unwrap() as u32, round: p["round"].as_i64().unwrap(), teams: u32s(&p["teams"]) })
        .collect();
    let round_column = tm["roundColumn"].as_str().unwrap_or("").to_string();
    assert_eq!(round_column, "round");
    let (env, _) = ask(Body::SetTeamMap(v1::SetTeamMap { handle: b.handle, id: 3, round_column, parts, fallback: u32s(&tm["fallback"]) }));
    assert!(matches!(env.body, Some(Body::TeamMapSet(_))), "{:?}", env.body);

    let side: Vec<f32> = e["mapSide"].as_array().unwrap().iter().map(|v| v.as_f64().map_or(f32::NAN, |x| x as f32)).collect();
    let (mut at, mut swapped) = (0usize, 0usize);
    for (k, ch) in b.chunks.iter().enumerate() {
        let packed = |map: u32| {
            let (env, payload) = ask(Body::ReadChunk(v1::ReadChunk { handle: b.handle, index: k as u32, part: v1::ChunkPart::Positions as i32, shared: false, team_map: map }));
            let Some(Body::ChunkData(d)) = env.body else { panic!("{:?}", env.body) };
            words(&payload, &d.data.unwrap())
        };
        let (own, shown) = (packed(0), packed(3));
        let n = ch.rows as usize;
        for i in 0..n {
            let r = ch.start as usize + i;
            assert_eq!(own[i * 2 + 1] >> 16, raw[r], "row {r}: the data's team, in the page's row order");
            assert_eq!(shown[i * 2 + 1] >> 16, lined[r], "row {r}: the page's side");
            swapped += (raw[r] != lined[r]) as usize;
        }
        // Filter columns of the chunk: the data's own team and the converter's side.
        let column = |name: &str| {
            let (env, payload) = ask(Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec![name.into()], by_chunk: true, chunk: k as u32, ..Default::default() }));
            let Some(Body::DatasetColumns(c)) = env.body else { panic!() };
            words(&payload, c.columns[0].values.as_ref().unwrap()).into_iter().map(f32::from_bits).collect::<Vec<f32>>()
        };
        let team_raw = column("teamRaw");
        let map_side = column("mapSide");
        for i in 0..n {
            let r = ch.start as usize + i;
            assert_eq!(team_raw[i] as u32, raw[r]);
            assert!(map_side[i] == side[r] || (map_side[i].is_nan() && side[r].is_nan()), "row {r}: mapSide {} vs {}", map_side[i], side[r]);
        }
        at += n;
    }
    assert_eq!(at, raw.len());
    assert!(swapped > 0, "some match is numbered against its data");

    // Heat tiles split by the page's side table: each side's rows in its channel.
    let t = &e["sideTable"];
    let map = t["sides"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| ((x["session"].as_str().unwrap().into(), x["round"].as_str().unwrap().into(), x["team"].as_str().unwrap().into()), x["side"].as_str().unwrap().into()))
        .collect();
    let sides = Sides { session: s("sessionId"), round: t["round"].as_str().unwrap().into(), round_numeric: t["roundNumeric"].as_bool().unwrap(), map };
    let q = TileQuery { files: vec![path], x: "x".into(), y: "z".into(), filter: vec![], split: Some(Split { column: s("teamId"), values: vec!["1".into(), "2".into()], sides: Some(sides), ..Default::default() }), leaf_level: 0, time: None, ..Default::default() };
    let cache = std::env::temp_dir().join(format!("heat3d-teamside-tiles-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&cache);
    let store = Arc::new(TileStore::open(cache.clone(), 1 << 28).unwrap());
    let mut st = store.query(q.clone()).unwrap();
    while !st.complete {
        if let Some(bd) = store.build_of(&q.key()) {
            bd.wait();
            st = bd.status();
        } else {
            st = store.query(q.clone()).unwrap();
        }
        assert!(st.error.is_empty(), "{}", st.error);
    }
    assert_eq!(st.meta.channel_names, vec!["1".to_string(), "2".to_string(), String::new()]);
    let r = store.read(&st.meta.key, &[tile_id(0, 0, 0)], u64::MAX).unwrap();
    let mut per = [0u64; 3];
    for (_, bytes, _) in r.tiles {
        let tile = decode_tile(&bytes).unwrap();
        for (c, p) in per.iter_mut().enumerate() {
            *p += tile.cells[c * TILE * TILE..(c + 1) * TILE * TILE].iter().map(|&v| v as u64).sum::<u64>();
        }
    }
    let want = |k: &str| e["sideRows"][k].as_u64().unwrap_or(0);
    assert_eq!(per, [want("1"), want("2"), want("other")]);
    let _ = std::fs::remove_dir_all(&cache);
}
