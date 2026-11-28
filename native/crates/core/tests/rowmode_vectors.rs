//! The heat modes' per-row data against the shared vectors (`native/vectors/rowmodes`): the rows,
//! the requests the page makes of its settings (`src/render/native/coreRows.ts`) and what the
//! page's `buildLines`, `packLineStarts` and `computeDirections` give, written by
//! `src/render/native/coreRows.test.ts`. The core's port (`rowmodes.rs`) must give the same links,
//! flags, box, counts, segment starts and bearings bit for bit.

use std::path::PathBuf;

use heat3d_core::rowmodes::{build_lines, chunk_dirs_bytes, compute_directions, pack_line_starts, DirInput, DirRequest, Ids, LineInput, LineRequest};

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/rowmodes")
}

fn words(b: &[u8]) -> Vec<u32> {
    b.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn floats(b: &[u8]) -> Vec<f32> {
    words(b).into_iter().map(f32::from_bits).collect()
}

fn doubles(b: &[u8]) -> Vec<f64> {
    b.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect()
}

#[derive(serde::Deserialize)]
struct Case {
    name: String,
    kind: String,
    req: serde_json::Value,
}

#[test]
fn core_rows_are_the_page_rows() {
    let rows = std::fs::read(dir().join("rows.bin")).unwrap();
    let head = words(&rows[..8]);
    let (n, persons) = (head[0] as usize, head[1] as usize);
    let col = |k: usize| &rows[8 + k * n * 4..8 + (k + 1) * n * 4];
    let (px, py, pz, time, life, yaw, ax, ay, az) = (floats(col(0)), floats(col(1)), floats(col(2)), floats(col(3)), floats(col(4)), floats(col(5)), floats(col(6)), floats(col(7)), floats(col(8)));
    let (person, session, event, victim) = (words(col(9)), words(col(10)), words(col(11)), words(col(12)));
    let shared = &rows[8 + 13 * n * 4..8 + 13 * n * 4 + persons];
    let cases: Vec<Case> = serde_json::from_str(&std::fs::read_to_string(dir().join("cases.json")).unwrap()).unwrap();
    assert_eq!(cases.len(), 9);
    for c in cases {
        let want = std::fs::read(dir().join(format!("{}.bin", c.name))).unwrap();
        if c.kind == "lines" {
            let req: LineRequest = serde_json::from_value(c.req).unwrap();
            assert!(req.column.as_deref().is_none_or(|n| n == "Event"));
            let ev = req.column.as_ref().map(|_| Ids::U32(&event));
            let inp = LineInput {
                px: &px,
                py: &py,
                pz: &pz,
                time: Some(&time),
                person: Some(&person),
                session: Some(&session),
                lifetime: Some(&life),
                shared: Some(shared),
                persons: req.persons as usize,
                events: ev,
                starts: req.starts.as_deref().filter(|_| ev.is_some()),
                ends: req.ends.as_deref().filter(|_| ev.is_some()),
                points: req.points.as_deref().filter(|_| ev.is_some()),
                max_jump: req.max_jump,
            };
            let l = build_lines(&inp);
            let w = words(&want[..16]);
            assert_eq!([l.segments, l.routes, l.ended, l.jumps], [w[0] as u64, w[1] as u64, w[2] as u64, w[3] as u64], "{}: counts", c.name);
            let d = doubles(&want[16..72]);
            assert_eq!(l.max_seconds.to_bits(), d[0].to_bits(), "{}: max seconds", c.name);
            for k in 0..3 {
                assert_eq!(l.min[k].to_bits(), d[1 + k].to_bits(), "{}: box min", c.name);
                assert_eq!(l.size[k].to_bits(), d[4 + k].to_bits(), "{}: box size", c.name);
            }
            let mut at = 72;
            assert_eq!(l.from, words(&want[at..at + n * 4]), "{}: links", c.name);
            at += n * 4;
            assert_eq!(&l.flags[..], &want[at..at + n], "{}: flags", c.name);
            at += (n + 3) & !3;
            let mut packed = vec![0u32; n * 3];
            pack_line_starts(&px, &py, &pz, Some(&time), &l, 0, n, &mut packed);
            assert_eq!(packed, words(&want[at..at + n * 12]), "{}: segment starts", c.name);
            // A chunk from the middle packs as those rows of the whole.
            let mut part = vec![7u32; 500 * 3];
            pack_line_starts(&px, &py, &pz, Some(&time), &l, 1000, 500, &mut part);
            assert_eq!(part, packed[3000..4500], "{}: a chunk's starts", c.name);
            println!("{}: {} segments, {} routes, {} ended, {} jumps", c.name, l.segments, l.routes, l.ended, l.jumps);
        } else {
            let req: DirRequest = serde_json::from_value(c.req).unwrap();
            assert_eq!(req.aim.as_deref(), Some(&["aim_x".to_owned(), "aim_y".to_owned(), "aim_z".to_owned()][..]));
            assert_eq!(req.other.as_deref(), Some("victim"));
            assert!(req.events.as_deref().is_none_or(|e| e == "Event"));
            let inp = DirInput {
                px: &px,
                pz: &pz,
                time: Some(&time),
                person: Some(&person),
                session: Some(&session),
                shared: Some(shared),
                persons: req.persons as usize,
                yaw: Some(&yaw),
                source: req.source,
                kinds: req.events.as_ref().filter(|_| !req.kinds.is_empty()).map(|_| (Ids::U32(&event), &req.kinds[..])),
                aim: Some((&ax, &ay, Some(&az))),
                axes: req.axes.as_ref(),
                other: Some((Ids::U32(&victim), &req.other_person[..])),
            };
            let d = compute_directions(&inp);
            let w = words(&want[..16]);
            assert_eq!(d.counts, [w[0] as u64, w[1] as u64, w[2] as u64, w[3] as u64], "{}: counts", c.name);
            assert_eq!(&d.angles[..], &want[16..16 + n], "{}: bearings", c.name);
            assert_eq!(chunk_dirs_bytes(n), want.len() - 16);
            println!("{}: view {} aim {} movement {} other {}", c.name, d.counts[0], d.counts[1], d.counts[2], d.counts[3]);
        }
    }
}

/// How long the core takes over many rows (synthetic walkers): `cargo test --release --test rowmode_vectors -- --ignored --nocapture`.
#[test]
#[ignore]
fn core_rows_speed() {
    let n: usize = std::env::var("ROWS").ok().and_then(|v| v.parse().ok()).unwrap_or(100_000_000);
    let persons = 200_000usize;
    let (mut px, mut pz, mut time, mut person) = (Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n));
    let mut s = 1u32;
    for i in 0..n {
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        let p = (s >> 8) as usize % persons;
        px.push((p % 1000) as f32 * 3.0 + (i / persons) as f32 * 0.5);
        pz.push((p / 1000) as f32 * 3.0 + ((s >> 4) & 15) as f32 * 0.1);
        time.push((i / persons) as f32 * 0.5);
        person.push(p as u32);
    }
    let py = vec![0f32; n];
    let t = std::time::Instant::now();
    let inp = LineInput { px: &px, py: &py, pz: &pz, time: Some(&time), person: Some(&person), session: None, lifetime: None, shared: None, persons, events: None, starts: None, ends: None, points: None, max_jump: None };
    let l = build_lines(&inp);
    let lines_ms = t.elapsed().as_secs_f64() * 1e3;
    let t = std::time::Instant::now();
    let inp = DirInput { px: &px, pz: &pz, time: Some(&time), person: Some(&person), session: None, shared: None, persons, yaw: None, source: 3, kinds: None, aim: None, axes: None, other: None };
    let d = compute_directions(&inp);
    let dirs_ms = t.elapsed().as_secs_f64() * 1e3;
    let t = std::time::Instant::now();
    let mut out = vec![0u32; 1 << 20];
    for start in (0..n).step_by(1 << 18) {
        let rows = (n - start).min(1 << 18);
        pack_line_starts(&px, &py, &pz, Some(&time), &l, start, rows, &mut out);
    }
    println!("{n} rows: lines {lines_ms:.0} ms ({} segments), bearings {dirs_ms:.0} ms ({} by movement), packing {:.0} ms", l.segments, d.counts[2], t.elapsed().as_secs_f64() * 1e3);
}
