//! Heat bricks (the 3D octree) on synthetic files: counts equal a brute-force binning in
//! x/y/z, every level sums to the rows, and an incremental (delta) octree equals the one
//! built from scratch.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use arrow_array::{Float32Array, Float64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use heat3d_core::bricks::{brick_id, bricks_up, decode_brick, encode_brick, BrickQuery, BrickStore, Status, BRICK, BRICK_CELLS};
use heat3d_core::filter::Clause;
use heat3d_core::service::{Access, Core};
use heat3d_core::tiles::{Split, TileQuery};
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};
use parquet::arrow::ArrowWriter;
use parquet::file::properties::WriterProperties;

struct Rows {
    x: Vec<f32>,
    y: Vec<f32>,
    z: Vec<f32>,
    t: Vec<f64>,
    team: Vec<&'static str>,
}

fn rows(seed: u64, n: usize, t0: f64) -> Rows {
    let mut s = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    let mut r = || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        (s >> 11) as f64 / (1u64 << 53) as f64
    };
    let mut out = Rows { x: vec![], y: vec![], z: vec![], t: vec![], team: vec![] };
    for i in 0..n {
        out.x.push((r() * 2000.0 - 1000.0) as f32);
        out.y.push((r() * r() * 1500.0 - 700.0) as f32);
        // Mostly near the ground, some high up: the octree's bricks up follow the data's height.
        out.z.push((if r() < 0.8 { r() * 40.0 } else { 40.0 + r() * 560.0 }) as f32);
        out.t.push(t0 + i as f64 * 0.5);
        out.team.push(if r() < 0.4 { "red" } else { "blue" });
    }
    out
}

fn write(path: &Path, r: &Rows) {
    let schema = Arc::new(Schema::new(vec![
        Field::new("x", DataType::Float32, false),
        Field::new("y", DataType::Float32, false),
        Field::new("z", DataType::Float32, false),
        Field::new("time", DataType::Float64, false),
        Field::new("team", DataType::Utf8, false),
    ]));
    let batch = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(Float32Array::from(r.x.clone())),
            Arc::new(Float32Array::from(r.y.clone())),
            Arc::new(Float32Array::from(r.z.clone())),
            Arc::new(Float64Array::from(r.t.clone())),
            Arc::new(StringArray::from(r.team.clone())),
        ],
    )
    .unwrap();
    let props = WriterProperties::builder().set_max_row_group_row_count(Some(250)).build();
    let mut w = ArrowWriter::try_new(std::fs::File::create(path).unwrap(), schema, Some(props)).unwrap();
    w.write(&batch).unwrap();
    w.close().unwrap();
}

fn wait(store: &Arc<BrickStore>, q: &BrickQuery) -> Status {
    let mut st = store.query(q.clone()).unwrap();
    while !st.complete {
        if let Some(b) = store.build_of(&q.key()) {
            b.wait();
            st = b.status();
        } else {
            st = store.query(q.clone()).unwrap();
        }
        assert!(st.error.is_empty(), "{}", st.error);
    }
    st
}

/// Every cell of level `l`, from its bricks: `n x n x nz` per channel, z then y then x.
fn level_counts(store: &BrickStore, st: &Status, l: u32, channels: usize) -> (Vec<u64>, usize, usize) {
    let m = &st.meta;
    let s = 1u32 << l;
    let bz = bricks_up(m.z_cells, m.leaf_level, l);
    let (n, nz) = (BRICK << l, bz as usize * BRICK);
    let ids: Vec<u64> = (0..bz).flat_map(|z| (0..s).flat_map(move |y| (0..s).map(move |x| brick_id(l, x, y, z)))).collect();
    let r = store.read(&m.key, &ids, u64::MAX).unwrap();
    assert!(r.pending.is_empty() && r.deferred.is_empty());
    let mut out = vec![0u64; n * n * nz * channels];
    for (_, b, est) in r.tiles {
        assert!(!est);
        let k = decode_brick(&b).unwrap();
        for c in 0..channels {
            for z in 0..BRICK {
                for y in 0..BRICK {
                    for x in 0..BRICK {
                        let at = ((c * nz + k.z as usize * BRICK + z) * n + k.y as usize * BRICK + y) * n + k.x as usize * BRICK + x;
                        out[at] += k.cells[c * BRICK_CELLS + (z * BRICK + y) * BRICK + x] as u64;
                    }
                }
            }
        }
    }
    (out, n, nz)
}

#[test]
fn octree_counts_and_deltas() {
    let dir = std::env::temp_dir().join(format!("heat3d-bricks-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let data: Vec<Rows> = (0..3).map(|i| rows(i + 1, 5000, i as f64 * 10_000.0)).collect();
    let files: Vec<PathBuf> = data
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let p = dir.join(format!("m{i}.parquet"));
            write(&p, r);
            p
        })
        .collect();
    let store = Arc::new(BrickStore::open(dir.join("cache"), 1 << 30).unwrap());
    let split = Some(Split { column: "team".into(), values: vec!["red".into()], sides: None, ..Default::default() });
    let q = |filter: Vec<Clause>| BrickQuery { tiles: TileQuery { files: files.clone(), x: "x".into(), y: "y".into(), filter, split: split.clone(), leaf_level: 2, time: None, ..Default::default() }, z: "z".into() };

    let all = wait(&store, &q(vec![]));
    let m = all.meta.clone();
    assert_eq!((m.how.as_str(), m.rows_counted, m.channels, m.leaf_level), ("full", 15_000, 2, 2));
    assert!(m.key.starts_with('o'));
    // 2000 across, 600 up: the cube's lower third holds data, two bricks up at the leaf (256 across).
    assert_eq!(bricks_up(m.z_cells, 2, 2), 2, "z cells {}", m.z_cells);
    let brute = |l: u32, lo: f64, hi: f64| {
        let n = BRICK << l;
        let nz = bricks_up(m.z_cells, m.leaf_level, l) as usize * BRICK;
        let f = (1usize << (m.leaf_level - l)) as f64;
        let leaf_n = (BRICK << m.leaf_level) as f64;
        let mut v = vec![0u64; n * n * nz * 2];
        for r in &data {
            for i in 0..r.x.len() {
                if r.t[i] < lo || r.t[i] > hi {
                    continue;
                }
                // The leaf cell, then its ancestor at level l.
                let cell = |v: f32, o: f64| (((v as f64 - o) * leaf_n / m.size).floor() / f).floor() as usize;
                let (cx, cy, cz) = (cell(r.x[i], m.x0), cell(r.y[i], m.y0), cell(r.z[i], m.z0));
                let c = if r.team[i] == "red" { 0 } else { 1 };
                v[((c * nz + cz) * n + cy) * n + cx] += 1;
            }
        }
        v
    };
    for l in 0..=m.leaf_level {
        let (got, _, _) = level_counts(&store, &all, l, 2);
        assert_eq!(got.iter().sum::<u64>(), 15_000, "level {l}");
        assert_eq!(got, brute(l, f64::NEG_INFINITY, f64::INFINITY), "level {l}");
    }

    // A time window: a pass over the groups it may keep; then moved: a delta from it.
    let w = |lo: f64, hi: f64| vec![Clause::Range { column: "time".into(), min: Some(lo), max: Some(hi) }];
    let a = wait(&store, &q(w(10_400.0, 11_900.0)));
    assert_eq!(a.meta.how, "full");
    assert!(a.meta.groups_read < a.meta.groups / 3);
    assert_eq!(level_counts(&store, &a, a.meta.leaf_level, 2).0, brute(a.meta.leaf_level, 10_400.0, 11_900.0));
    let b = wait(&store, &q(w(10_600.0, 11_900.0)));
    assert_eq!(b.meta.how, "delta");
    assert!(b.meta.groups_read <= 3, "read {}", b.meta.groups_read);
    for l in 0..=b.meta.leaf_level {
        assert_eq!(level_counts(&store, &b, l, 2).0, brute(l, 10_600.0, 11_900.0), "delta level {l}");
    }
    assert!(b.meta.bricks_written > 0);
    let again = store.query(q(w(10_600.0, 11_900.0))).unwrap();
    assert!(again.cached && again.complete);

    // A store opened again adopts what is on disk.
    drop(store);
    let store = Arc::new(BrickStore::open(dir.join("cache"), 1 << 30).unwrap());
    assert!(store.is_complete(&b.meta.key));
    // No vertical column: refused.
    assert!(store.query(BrickQuery { z: String::new(), ..q(vec![]) }).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// The brick both builds read (`native/vectors/tiles/brick.bin`, `src/render/heatTiles/brickFormat.test.ts`):
/// level 2, brick (1, 3, 0), two channels, a u32 cell; `UPDATE_VECTORS=1` writes it again.
#[test]
fn shared_brick_vector() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/tiles/brick.bin");
    let mut cells = vec![0u32; BRICK_CELLS * 2];
    cells[1] = 3;
    cells[BRICK + 2] = 70_000;
    cells[BRICK * BRICK * 5 + 7] = 9;
    cells[BRICK_CELLS + 1] = 4;
    if std::env::var_os("UPDATE_VECTORS").is_some() {
        std::fs::write(&path, encode_brick(2, 1, 3, 0, 2, &cells, false)).unwrap();
    }
    let b = decode_brick(&std::fs::read(&path).expect("native/vectors/tiles/brick.bin (UPDATE_VECTORS=1 writes it)")).unwrap();
    assert_eq!((b.level, b.x, b.y, b.z, b.channels, b.max, b.estimate), (2, 1, 3, 0, 2, 70_000, false));
    assert_eq!(b.cells, cells);
}

/// Over the protocol: `HeatTileQuery.bricks` builds the octree (key `o...`), `ReadHeatTiles` reads its
/// bricks by id; members read only octrees shared with them, and never start one by path.
#[test]
fn bricks_over_the_protocol() {
    let dir = std::env::temp_dir().join(format!("heat3d-bricks-proto-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // This test binary's own cache (the variable is read when the store first opens).
    std::env::set_var("HEAT3D_BRICK_CACHE", dir.join("cache"));
    let file = dir.join("a.parquet");
    write(&file, &rows(9, 4000, 0.0));
    let core = Core::new();
    let req = |body| frame(&v1::Envelope { protocol: PROTOCOL, id: 3, body: Some(body), ..Default::default() }, &[]);
    let path = v1::FileRef { source: Some(v1::file_ref::Source::Path(file.to_string_lossy().into())), member: String::new() };
    let q = v1::HeatTileQuery { files: vec![path], x: "x".into(), y: "y".into(), z: "z".into(), bricks: true, leaf_level: 1, ..Default::default() };
    let pyramid = |out: Vec<u8>| match unframe(&out).unwrap().0.body {
        Some(Body::HeatPyramid(p)) => p,
        other => panic!("{other:?}"),
    };
    // A member may not name files by path.
    assert!(matches!(unframe(&core.handle_as(&req(Body::HeatTileQuery(q.clone())), Access::REMOTE)).unwrap().0.body, Some(Body::Error(_))));
    // No vertical column: refused.
    let flat = v1::HeatTileQuery { z: String::new(), ..q.clone() };
    assert!(matches!(unframe(&core.handle_as(&req(Body::HeatTileQuery(flat)), Access::OWNER)).unwrap().0.body, Some(Body::Error(_))));
    let mut p = pyramid(core.handle_as(&req(Body::HeatTileQuery(q.clone())), Access::OWNER));
    for _ in 0..2000 {
        if p.complete {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
        p = pyramid(core.handle_as(&req(Body::HeatTileQuery(q.clone())), Access::OWNER));
    }
    assert!(p.complete && p.error.is_empty(), "{}", p.error);
    assert!(p.bricks && p.key.starts_with('o') && p.has_z && p.z_cells > 0);
    assert!(p.x_min >= -1000.0 && p.x_max <= 1000.0 && p.x_min < p.x_max && p.z_min >= 0.0);
    assert_eq!(p.rows_counted, 4000);
    let r = core.handle_as(&req(Body::ReadHeatTiles(v1::ReadHeatTiles { key: p.key.clone(), tiles: vec![brick_id(0, 0, 0, 0)], budget_bytes: 0 })), Access::OWNER);
    let (env, payload) = unframe(&r).unwrap();
    let Some(Body::HeatTiles(t)) = env.body else { panic!("{:?}", env.body) };
    let d = t.tiles[0].data.as_ref().unwrap();
    let b = decode_brick(&payload[d.offset as usize..(d.offset + d.length) as usize]).unwrap();
    assert_eq!(b.cells.iter().map(|&v| v as u64).sum::<u64>(), 4000);
    // Not shared: a member gets neither its state nor its bricks.
    let by_key = v1::HeatTileQuery { key: p.key.clone(), ..Default::default() };
    assert!(matches!(unframe(&core.handle_as(&req(Body::HeatTileQuery(by_key.clone())), Access::REMOTE)).unwrap().0.body, Some(Body::Error(_))));
    // Shared by the owner: the member reads it by key.
    let shared = v1::HeatTileQuery { share: true, ..q };
    pyramid(core.handle_as(&req(Body::HeatTileQuery(shared)), Access::OWNER));
    let m = pyramid(core.handle_as(&req(Body::HeatTileQuery(by_key)), Access::REMOTE));
    assert!(m.bricks && m.complete && m.key == p.key);
    let _ = std::fs::remove_dir_all(&dir);
}
