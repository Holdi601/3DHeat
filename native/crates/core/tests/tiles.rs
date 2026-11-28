//! Heat tiles on synthetic files: counts equal a brute-force binning, and an
//! incremental (delta) pyramid equals the one built from scratch.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use arrow_array::{Float32Array, Float64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use heat3d_core::filter::Clause;
use heat3d_core::tiles::{bucket_of, decode_tile, tile_id, Sides, Split, TileQuery, TileStore, TILE};
use parquet::arrow::ArrowWriter;
use parquet::file::properties::WriterProperties;

struct Rows {
    x: Vec<f32>,
    y: Vec<f32>,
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
    let mut out = Rows { x: vec![], y: vec![], t: vec![], team: vec![] };
    for i in 0..n {
        out.x.push((r() * 2000.0 - 1000.0) as f32);
        out.y.push((r() * r() * 1500.0 - 700.0) as f32);
        out.t.push(t0 + i as f64 * 0.5);
        out.team.push(if r() < 0.4 { "red" } else { "blue" });
    }
    out
}

fn write(path: &Path, r: &Rows) {
    let schema = Arc::new(Schema::new(vec![
        Field::new("x", DataType::Float32, false),
        Field::new("y", DataType::Float32, false),
        Field::new("time", DataType::Float64, false),
        Field::new("team", DataType::Utf8, false),
    ]));
    let batch = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(Float32Array::from(r.x.clone())),
            Arc::new(Float32Array::from(r.y.clone())),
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

fn leaf_counts(store: &TileStore, key: &str, leaf: u32, channels: usize) -> Vec<u64> {
    let n = TILE << leaf;
    let mut out = vec![0u64; n * n * channels];
    let ids: Vec<u64> = (0..1u32 << leaf).flat_map(|y| (0..1u32 << leaf).map(move |x| tile_id(leaf, x, y))).collect();
    let r = store.read(key, &ids, u64::MAX).unwrap();
    for (_, b, est) in r.tiles {
        assert!(!est);
        let t = decode_tile(&b).unwrap();
        for c in 0..channels {
            for row in 0..TILE {
                for col in 0..TILE {
                    out[c * n * n + (t.y as usize * TILE + row) * n + t.x as usize * TILE + col] += t.cells[c * TILE * TILE + row * TILE + col] as u64;
                }
            }
        }
    }
    out
}

fn wait(store: &Arc<TileStore>, q: &TileQuery) -> heat3d_core::tiles::Status {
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

#[test]
fn pyramid_counts_and_deltas() {
    let dir = std::env::temp_dir().join(format!("heat3d-tiles-test-{}", std::process::id()));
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
    let store = Arc::new(TileStore::open(dir.join("cache"), 1 << 30).unwrap());
    // "red" listed: blue rows go to the other channel.
    let split = Some(Split { column: "team".into(), values: vec!["red".into()], sides: None, ..Default::default() });
    let q = |filter: Vec<Clause>| TileQuery { files: files.clone(), x: "x".into(), y: "y".into(), filter, split: split.clone(), leaf_level: 1, time: None, ..Default::default() };

    // Full: every row in its cell and channel.
    let all = wait(&store, &q(vec![]));
    assert_eq!(all.meta.how, "full");
    assert_eq!(all.meta.rows_counted, 15_000);
    assert_eq!((all.meta.channels, all.meta.other, all.meta.channel_names.clone()), (2, true, vec!["red".to_string(), String::new()]));
    let m = &all.meta;
    let n = TILE << m.leaf_level;
    let brute = |lo: f64, hi: f64| {
        let mut v = vec![0u64; n * n * 2];
        for r in &data {
            for i in 0..r.x.len() {
                if r.t[i] < lo || r.t[i] > hi {
                    continue;
                }
                let cx = ((r.x[i] as f64 - m.x0) * n as f64 / m.size).floor() as usize;
                let cy = ((r.y[i] as f64 - m.y0) * n as f64 / m.size).floor() as usize;
                let c = if r.team[i] == "red" { 0 } else { 1 };
                v[c * n * n + cy * n + cx] += 1;
            }
        }
        v
    };
    assert_eq!(leaf_counts(&store, &m.key, m.leaf_level, 2), brute(f64::NEG_INFINITY, f64::INFINITY));
    // Level 0 sums to every row.
    let r0 = store.read(&m.key, &[tile_id(0, 0, 0)], u64::MAX).unwrap();
    let t0 = decode_tile(&r0.tiles[0].1).unwrap();
    assert_eq!(t0.cells.iter().map(|&v| v as u64).sum::<u64>(), 15_000);

    // A time window inside the second file: a pass over the groups it may keep only.
    let w = |lo: f64, hi: f64| vec![Clause::Range { column: "time".into(), min: Some(lo), max: Some(hi) }];
    let a = wait(&store, &q(w(10_400.0, 11_900.0)));
    assert_eq!(a.meta.how, "full");
    assert!(a.meta.groups_read < a.meta.groups / 3, "read {} of {}", a.meta.groups_read, a.meta.groups);
    assert_eq!(leaf_counts(&store, &a.meta.key, a.meta.leaf_level, 2), brute(10_400.0, 11_900.0));
    // Moved: incrementally from the cached window, only the groups at the moved edge read.
    let b = wait(&store, &q(w(10_600.0, 11_900.0)));
    assert_eq!(b.meta.how, "delta");
    assert!(b.meta.groups_read <= 3, "read {}", b.meta.groups_read);
    assert_eq!(leaf_counts(&store, &b.meta.key, b.meta.leaf_level, 2), brute(10_600.0, 11_900.0));
    // Asked again: cached.
    let again = store.query(q(w(10_600.0, 11_900.0))).unwrap();
    assert!(again.cached && again.complete && again.meta.how == "delta");

    // No values listed: the column's values found in the rows, sorted, then the other channel (empty here).
    let auto = TileQuery { split: Some(Split { column: "team".into(), values: vec![], sides: None, ..Default::default() }), ..q(vec![]) };
    let st = wait(&store, &auto);
    assert_eq!(st.meta.channel_names, vec!["blue".to_string(), "red".to_string(), String::new()]);
    let c = leaf_counts(&store, &st.meta.key, st.meta.leaf_level, 3);
    let plane = n * n;
    let b = brute(f64::NEG_INFINITY, f64::INFINITY);
    assert_eq!(&c[..plane], &b[plane..]);
    assert_eq!(&c[plane..2 * plane], &b[..plane]);
    assert!(c[2 * plane..].iter().all(|&v| v == 0));
    let _ = std::fs::remove_dir_all(&dir);
}

/// The tile both builds read (`native/vectors/tiles/tile.bin`, `src/render/heatTiles/tileFormat.test.ts`):
/// level 3, tile (2, 5), two channels, a u32 cell; `UPDATE_VECTORS=1` writes it again.
#[test]
fn shared_tile_vector() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/tiles/tile.bin");
    let mut cells = vec![0u32; TILE * TILE * 2];
    cells[1] = 3;
    cells[TILE + 2] = 70_000;
    cells[TILE * TILE + 1] = 4;
    if std::env::var_os("UPDATE_VECTORS").is_some() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, heat3d_core::tiles::encode_tile(3, 2, 5, 2, &cells, false)).unwrap();
    }
    let t = decode_tile(&std::fs::read(&path).expect("native/vectors/tiles/tile.bin (UPDATE_VECTORS=1 writes it)")).unwrap();
    assert_eq!((t.level, t.x, t.y, t.channels, t.max, t.estimate), (3, 2, 5, 2, 70_000, false));
    assert_eq!(t.cells, cells);
}

/// Teams lined up by their side of the map (`Sides`): a team named `1` in one match is side `2`
/// there, a clan is side `1` in one round and `2` in the next; rows of no entry keep their own
/// team's channel (a clan of no entry: the other channel). Every row counted in its side's channel.
#[test]
fn lined_up_sides() {
    let dir = std::env::temp_dir().join(format!("heat3d-tiles-sides-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let mut s = 99u64;
    let mut r = || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        (s >> 11) as f64 / (1u64 << 53) as f64
    };
    let (mut x, mut y, mut session, mut round, mut team) = (vec![], vec![], vec![], vec![], vec![]);
    const TEAMS: [&str; 4] = ["1", "2", "clanA", "clanB"];
    for _ in 0..6000 {
        x.push((r() * 100.0) as f32);
        y.push((r() * 100.0) as f32);
        session.push(if r() < 0.5 { "m1" } else { "m2" });
        round.push(if r() < 0.5 { 1.0 } else { 2.0 });
        team.push(TEAMS[(r() * 4.0) as usize]);
    }
    let schema = Arc::new(Schema::new(vec![
        Field::new("x", DataType::Float32, false),
        Field::new("y", DataType::Float32, false),
        Field::new("session", DataType::Utf8, false),
        Field::new("round", DataType::Float64, false),
        Field::new("team", DataType::Utf8, false),
    ]));
    let batch = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(Float32Array::from(x.clone())),
            Arc::new(Float32Array::from(y.clone())),
            Arc::new(StringArray::from(session.clone())),
            Arc::new(Float64Array::from(round.clone())),
            Arc::new(StringArray::from(team.clone())),
        ],
    )
    .unwrap();
    let path = dir.join("s.parquet");
    let props = WriterProperties::builder().set_max_row_group_row_count(Some(1000)).build();
    let mut w = ArrowWriter::try_new(std::fs::File::create(&path).unwrap(), schema, Some(props)).unwrap();
    w.write(&batch).unwrap();
    w.close().unwrap();

    let e = |s: &str, r: &str, t: &str, v: &str| ((s.to_string(), r.to_string(), t.to_string()), v.to_string());
    // m1: the data's 1 and 2 swapped (both rounds); m2: clanA is side 1 in round 1, side 2 in round 2.
    let map = [e("m1", "1", "1", "2"), e("m1", "1", "2", "1"), e("m1", "2", "1", "2"), e("m1", "2", "2", "1"), e("m2", "1", "clanA", "1"), e("m2", "2", "clanA", "2")].into_iter().collect();
    let sides = Sides { session: "session".into(), round: "round".into(), round_numeric: true, map };
    let split = |sides: Option<Sides>| Some(Split { column: "team".into(), values: vec!["1".into(), "2".into()], sides, ..Default::default() });
    let q = |sides: Option<Sides>| TileQuery { files: vec![path.clone()], x: "x".into(), y: "y".into(), filter: vec![], split: split(sides), leaf_level: 0, time: None, ..Default::default() };
    let store = Arc::new(TileStore::open(dir.join("cache"), 1 << 30).unwrap());
    let plain = wait(&store, &q(None));
    let lined = wait(&store, &q(Some(sides.clone())));
    assert_ne!(plain.meta.key, lined.meta.key);
    let m = &lined.meta;
    assert_eq!(m.channel_names, vec!["1".to_string(), "2".to_string(), String::new()]);
    let n = TILE;
    let mut want = vec![0u64; n * n * 3];
    for i in 0..x.len() {
        let key = (session[i].to_string(), format!("{}", round[i] as i64), team[i].to_string());
        let side = sides.map.get(&key).map(String::as_str).unwrap_or(team[i]);
        let c = match side {
            "1" => 0,
            "2" => 1,
            _ => 2,
        };
        let cx = ((x[i] as f64 - m.x0) * n as f64 / m.size).floor() as usize;
        let cy = ((y[i] as f64 - m.y0) * n as f64 / m.size).floor() as usize;
        want[c * n * n + cy * n + cx] += 1;
    }
    assert_eq!(leaf_counts(&store, &m.key, 0, 3), want);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Time buckets: a plain pyramid of a time column keeps its rows in 16 buckets at two levels
/// coarser (each bucket's cells = a brute-force binning by `bucket_of`), and a time window's
/// first picture from them = the brute-force sum of the buckets it covers; its whole pyramid
/// stays exact.
#[test]
fn time_buckets_give_a_window_at_once() {
    let dir = std::env::temp_dir().join(format!("heat3d-tiles-buckets-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let data: Vec<Rows> = (0..3).map(|i| rows(i + 11, 5000, i as f64 * 2_500.0)).collect();
    let files: Vec<PathBuf> = data
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let p = dir.join(format!("b{i}.parquet"));
            write(&p, r);
            p
        })
        .collect();
    let store = Arc::new(TileStore::open(dir.join("cache"), 1 << 30).unwrap());
    let split = Some(Split { column: "team".into(), values: vec!["red".into()], sides: None, ..Default::default() });
    let q = |filter: Vec<Clause>| TileQuery { files: files.clone(), x: "x".into(), y: "y".into(), filter, split: split.clone(), leaf_level: 3, time: Some("time".into()), ..Default::default() };
    let all = wait(&store, &q(vec![]));
    let m = &all.meta;
    assert_eq!((m.leaf_level, m.channels), (3, 2));
    let bk = q(vec![]).bucket_key().unwrap();
    let bm = store.status_of(&bk).expect("the time buckets kept").meta;
    assert_eq!((bm.how.as_str(), bm.leaf_level, bm.buckets, bm.channels, bm.main_leaf), ("buckets", 1, 16, 32, 3));
    assert_eq!(bm.bucket_rows.iter().sum::<u64>(), 15_000);
    let width = (bm.t1 - bm.t0) / 16.0;
    // Brute force: each row in its bucket's channel, at the buckets' leaf (leaf cells >> 2).
    let n = TILE << m.leaf_level;
    let nb = TILE << bm.leaf_level;
    let binned = |keep: &dyn Fn(usize) -> bool| {
        let mut v = vec![0u64; nb * nb * 32];
        for r in &data {
            for i in 0..r.x.len() {
                let k = bucket_of(r.t[i], bm.t0, width, 16);
                if !keep(k) {
                    continue;
                }
                let cx = ((r.x[i] as f64 - m.x0) * n as f64 / m.size).floor() as usize >> 2;
                let cy = ((r.y[i] as f64 - m.y0) * n as f64 / m.size).floor() as usize >> 2;
                let c = if r.team[i] == "red" { 0 } else { 1 };
                v[(k * 2 + c) * nb * nb + cy * nb + cx] += 1;
            }
        }
        v
    };
    assert_eq!(leaf_counts(&store, &bk, bm.leaf_level, 32), binned(&|_| true));
    // A window's buckets are its plain query's; no time column, no buckets.
    assert_eq!(q(vec![Clause::Range { column: "time".into(), min: Some(0.0), max: None }]).bucket_key(), Some(bk.clone()));
    assert_eq!(TileQuery { time: None, ..q(vec![]) }.bucket_key(), None);

    // A window of buckets 3..9 (its edges a hair before theirs): the buckets' sum, per channel.
    let eps = width * 1e-7;
    let (lo, hi) = (bm.t0 + 3.0 * width - eps, bm.t0 + 10.0 * width - eps);
    let wq = q(vec![Clause::Range { column: "time".into(), min: Some(lo), max: Some(hi) }]);
    let (est, rows) = store.window_estimate(&wq).unwrap().expect("a first picture from the buckets");
    let want = binned(&|k| (3..10).contains(&k));
    assert_eq!(rows, (3..10).map(|k| bm.bucket_rows[k]).sum::<u64>());
    let mut got = vec![0u64; nb * nb * 2];
    let mut root = 0u64;
    for (id, t) in &est {
        assert!(t.estimate && t.channels == 2);
        let (l, _, _) = heat3d_core::tiles::tile_of(*id);
        if l == 0 {
            root += t.cells.iter().map(|&v| v as u64).sum::<u64>();
        }
        if l != bm.leaf_level {
            continue;
        }
        for c in 0..2 {
            for row in 0..TILE {
                for col in 0..TILE {
                    got[c * nb * nb + (t.y as usize * TILE + row) * nb + t.x as usize * TILE + col] += t.cells[c * TILE * TILE + row * TILE + col] as u64;
                }
            }
        }
    }
    let mut sum = vec![0u64; nb * nb * 2];
    for k in 3..10 {
        for c in 0..2 {
            for i in 0..nb * nb {
                sum[c * nb * nb + i] += want[(k * 2 + c) * nb * nb + i];
            }
        }
    }
    assert_eq!(got, sum);
    assert_eq!(root, rows);
    // The window's own pyramid: exact, every row of the window in its leaf cell.
    let exact = wait(&store, &wq);
    assert_eq!(exact.meta.leaf_level, 3);
    let lc = leaf_counts(&store, &exact.meta.key, 3, 2);
    let mut brute = vec![0u64; n * n * 2];
    for r in &data {
        for i in 0..r.x.len() {
            if r.t[i] < lo || r.t[i] > hi {
                continue;
            }
            let cx = ((r.x[i] as f64 - m.x0) * n as f64 / m.size).floor() as usize;
            let cy = ((r.y[i] as f64 - m.y0) * n as f64 / m.size).floor() as usize;
            brute[(if r.team[i] == "red" { 0 } else { 1 }) * n * n + cy * n + cx] += 1;
        }
    }
    assert_eq!(lc, brute);
    let _ = std::fs::remove_dir_all(&dir);
}

/// CSV and ACMI files tiled as Parquet is: the same rows as CSV give the same pyramid as Parquet
/// (all rows, a time window, a split), and an ACMI recording's pyramid counts its parsed rows.
#[test]
fn csv_and_acmi_files_are_tiled() {
    let dir = std::env::temp_dir().join(format!("heat3d-tiles-csv-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let data: Vec<Rows> = (0..2).map(|i| rows(i + 21, 4000, i as f64 * 2_000.0)).collect();
    let (mut pq, mut csv) = (Vec::new(), Vec::new());
    for (i, r) in data.iter().enumerate() {
        let p = dir.join(format!("c{i}.parquet"));
        write(&p, r);
        pq.push(p);
        let mut s = String::from("x;y;time;team\n");
        for k in 0..r.x.len() {
            s += &format!("{};{};{};{}\n", r.x[k], r.y[k], r.t[k], r.team[k]);
        }
        let c = dir.join(format!("c{i}.csv"));
        std::fs::write(&c, s).unwrap();
        csv.push(c);
    }
    let store = Arc::new(TileStore::open(dir.join("cache"), 1 << 30).unwrap());
    let split = Some(Split { column: "team".into(), values: vec!["red".into()], sides: None, ..Default::default() });
    let q = |files: &Vec<PathBuf>, filter: Vec<Clause>| TileQuery { files: files.clone(), x: "x".into(), y: "y".into(), filter, split: split.clone(), leaf_level: 2, time: Some("time".into()), ..Default::default() };
    for filter in [vec![], vec![Clause::Range { column: "time".into(), min: Some(1_000.0), max: Some(2_600.0) }], vec![Clause::Set { column: "team".into(), values: vec!["blue".into()] }]] {
        let a = wait(&store, &q(&pq, filter.clone()));
        let b = wait(&store, &q(&csv, filter.clone()));
        assert_eq!((a.meta.x0, a.meta.y0, a.meta.size, a.meta.leaf_level), (b.meta.x0, b.meta.y0, b.meta.size, b.meta.leaf_level));
        assert_eq!(a.meta.rows_counted, b.meta.rows_counted, "{filter:?}");
        assert_eq!(leaf_counts(&store, &a.meta.key, 2, 2), leaf_counts(&store, &b.meta.key, 2, 2), "{filter:?}");
    }
    // The time window's buckets came from the CSV's own pass too.
    assert!(store.status_of(&q(&csv, vec![]).bucket_key().unwrap()).is_some());

    // ACMI: objects flying about; the pyramid of X / Y counts every row the reader gives.
    let mut text = String::from("FileType=text/acmi/tacview\nFileVersion=2.2\n0,ReferenceLongitude=10\n0,ReferenceLatitude=50\n");
    for f in 0..200 {
        text += &format!("#{}\n", f as f64 * 0.5);
        for o in 0..5 {
            let a = f as f64 * 0.01 + o as f64;
            text += &format!("{:x},T={}|{}|{}\n", o + 1, (a.cos() * 0.02 * (o + 1) as f64), (a.sin() * 0.015 * (o + 1) as f64), 1000 + o * 100);
        }
    }
    let ap = dir.join("r.acmi");
    std::fs::write(&ap, &text).unwrap();
    let t = heat3d_core::acmi::parse_acmi(&text, "r");
    let col = |n: &str| match &t.data[t.columns.iter().position(|c| c == n).unwrap()] {
        heat3d_core::table::Column::Num(v) => v.clone(),
        _ => panic!("{n} not numeric"),
    };
    let (xs, ys) = (col("X"), col("Y"));
    let aq = TileQuery { files: vec![ap.clone()], x: "X".into(), y: "Y".into(), leaf_level: 1, ..Default::default() };
    let st = wait(&store, &aq);
    let m = &st.meta;
    let n = TILE << m.leaf_level;
    let mut brute = vec![0u64; n * n];
    let mut kept = 0;
    for i in 0..xs.len() {
        let cx = ((xs[i] - m.x0) * n as f64 / m.size).floor();
        let cy = ((ys[i] - m.y0) * n as f64 / m.size).floor();
        if cx >= 0.0 && cy >= 0.0 && cx < n as f64 && cy < n as f64 {
            brute[cy as usize * n + cx as usize] += 1;
            kept += 1;
        }
    }
    assert!(kept >= 1000, "{kept} rows");
    assert_eq!(m.rows_counted, kept);
    assert_eq!(leaf_counts(&store, &m.key, m.leaf_level, 1), brute);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A numeric column split by ranges: each row in the channel of the first range holding its
/// value (ends included, as the viewer signs a range split), the rest in the other channel;
/// Parquet and the same rows as CSV alike, and a delta of another filter keeps the ranges.
#[test]
fn ranges_split_a_numeric_column() {
    let dir = std::env::temp_dir().join(format!("heat3d-tiles-ranges-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let data: Vec<Rows> = (0..2).map(|i| rows(i + 31, 4000, i as f64 * 2_000.0)).collect();
    let (mut pq, mut csv) = (Vec::new(), Vec::new());
    for (i, r) in data.iter().enumerate() {
        let p = dir.join(format!("r{i}.parquet"));
        write(&p, r);
        pq.push(p);
        let mut s = String::from("x,y,time,team\n");
        for k in 0..r.x.len() {
            s += &format!("{},{},{},{}\n", r.x[k], r.y[k], r.t[k], r.team[k]);
        }
        let c = dir.join(format!("r{i}.csv"));
        std::fs::write(&c, s).unwrap();
        csv.push(c);
    }
    // Overlapping: 1500..2000 lies in both, and goes to the first.
    let ranges = vec![(0.0, 2_000.0), (1_500.0, 2_500.5)];
    let split = Some(Split { column: "time".into(), ranges: ranges.clone(), ..Default::default() });
    let store = Arc::new(TileStore::open(dir.join("cache"), 1 << 30).unwrap());
    let q = |files: &Vec<PathBuf>, filter: Vec<Clause>| TileQuery { files: files.clone(), x: "x".into(), y: "y".into(), filter, split: split.clone(), leaf_level: 1, ..Default::default() };
    let plain = TileQuery { split: Some(Split { column: "time".into(), ..Default::default() }), ..q(&pq, vec![]) };
    assert_ne!(q(&pq, vec![]).key(), plain.key(), "the ranges are part of the key");
    for filter in [vec![], vec![Clause::Set { column: "team".into(), values: vec!["red".into()] }]] {
        let a = wait(&store, &q(&pq, filter.clone()));
        let m = &a.meta;
        assert_eq!((m.channels, m.other, m.split_column.as_str()), (3, true, "time"));
        assert_eq!(m.channel_names, vec!["0..2000".to_string(), "1500..2500.5".into(), String::new()]);
        assert_eq!(m.split_ranges, vec![[0.0, 2_000.0], [1_500.0, 2_500.5]]);
        let n = TILE << m.leaf_level;
        let mut want = vec![0u64; n * n * 3];
        for r in &data {
            for i in 0..r.x.len() {
                if !filter.is_empty() && r.team[i] != "red" {
                    continue;
                }
                let v = r.t[i];
                let c = if (0.0..=2_000.0).contains(&v) { 0 } else if (1_500.0..=2_500.5).contains(&v) { 1 } else { 2 };
                let cx = ((r.x[i] as f64 - m.x0) * n as f64 / m.size).floor() as usize;
                let cy = ((r.y[i] as f64 - m.y0) * n as f64 / m.size).floor() as usize;
                want[c * n * n + cy * n + cx] += 1;
            }
        }
        assert_eq!(leaf_counts(&store, &m.key, m.leaf_level, 3), want, "{filter:?}");
        let b = wait(&store, &q(&csv, filter.clone()));
        assert_eq!(leaf_counts(&store, &b.meta.key, b.meta.leaf_level, 3), want, "csv {filter:?}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}
