//! The page's thinned copy has where everybody started (`dataset::start_rows`, `DatasetBuilt.starts_kept`): the
//! first row of each person in each match and round. The viewer tells a map's sides from those rows
//! (`src/data/teamSides.ts`), so they come out of the copy as they would out of every row.

use heat3d_core::service::Core;
use heat3d_proto::v1::{self, envelope::Body};

fn ask(core: &Core, body: Body, payload: &[u8]) -> (Body, Vec<u8>) {
    use heat3d_proto::{frame, unframe, PROTOCOL};
    let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, payload));
    let (env, data) = unframe(&out).unwrap();
    (env.body.unwrap(), data.to_vec())
}

const MATCHES: usize = 12;
const ROUNDS: usize = 4;
const STEPS: usize = 50;
const PLAYERS: usize = 10;

/// Made-up matches of the same ten players, `ROUNDS` rounds each: person, match and round per row, in time order.
fn rows() -> Vec<(u32, u32, u32)> {
    let mut out = vec![];
    for m in 0..MATCHES {
        for r in 0..ROUNDS {
            for _ in 0..STEPS {
                out.extend((0..PLAYERS).map(|p| (p as u32, m as u32, r as u32)));
            }
        }
    }
    out
}

/// Builds them with `page_rows` for the page: the answer, the page's core rows and which of them are kept whole.
fn build(core: &Core, token: &str, page_rows: u64, rounds: bool, by_keys: bool) -> (v1::DatasetBuilt, Vec<u32>, Vec<u8>) {
    let rows = rows();
    let mut payload: Vec<u8> = vec![];
    let mut put = |bytes: Vec<u8>| -> Option<v1::Buffer> {
        while payload.len() % 8 != 0 {
            payload.push(0);
        }
        let at = payload.len() as u64;
        let length = bytes.len() as u64;
        payload.extend(bytes);
        Some(v1::Buffer { offset: at, length })
    };
    let f32b = |v: Vec<f32>| -> Vec<u8> { v.iter().flat_map(|x| x.to_le_bytes()).collect() };
    let u32b = |v: Vec<u32>| -> Vec<u8> { v.iter().flat_map(|x| x.to_le_bytes()).collect() };
    let names = |of: &str, n: usize| (0..n).map(|i| format!("{of} {i}")).collect::<Vec<_>>();
    let block = v1::AppendBlock {
        token: token.into(),
        rows: rows.len() as u64,
        x: put(f32b(rows.iter().enumerate().map(|(i, r)| (i as f32 * 0.37).sin() * 100.0 + r.0 as f32).collect())),
        y: put(f32b(vec![0.0; rows.len()])),
        z: put(f32b(rows.iter().map(|r| r.0 as f32).collect())),
        time: put((0..rows.len()).flat_map(|i| ((i / PLAYERS) as f64).to_le_bytes()).collect()),
        person: Some(v1::BlockIds { ids: put(u32b(rows.iter().map(|r| r.0).collect())), labels: names("player", PLAYERS) }),
        team: Some(v1::BlockIds { ids: put(u32b(rows.iter().map(|r| r.0 % 2).collect())), labels: vec!["alpha".into(), "beta".into()] }),
        session: Some(v1::BlockIds { ids: put(u32b(rows.iter().map(|r| r.1).collect())), labels: names("match", MATCHES) }),
        attrs: if rounds {
            vec![v1::BlockAttr { name: "round".into(), numeric: true, values: put(f32b(rows.iter().map(|r| r.2 as f32 + 1.0).collect())), categories: vec![] }]
        } else {
            vec![]
        },
        ..Default::default()
    };
    ask(core, Body::BeginBuild(v1::BeginBuild { token: token.into(), expected_rows: 0, by_hand: Vec::new() }), &[]);
    let (a, _) = ask(core, Body::AppendBlock(block), &payload);
    assert!(matches!(a, Body::BlockAppended(_)), "{a:?}");
    let page_by_keys = by_keys.then(|| v1::PageByKeys { units: 1.0, ..Default::default() });
    let (b, _) = ask(core, Body::FinishBuild(v1::FinishBuild { token: token.into(), page_rows, page_by_keys, ..Default::default() }), &[]);
    let Body::DatasetBuilt(b) = b else { panic!("{b:?}") };
    let read = |name: &str| -> Vec<u8> {
        if !b.columns.iter().any(|c| c == name) {
            return vec![];
        }
        let (c, data) = ask(core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec![name.into()], ..Default::default() }), &[]);
        let Body::DatasetColumns(c) = c else { panic!("{c:?}") };
        let v = c.columns[0].values.clone().unwrap();
        data[v.offset as usize..(v.offset + v.length) as usize].to_vec()
    };
    let idx = read("@coreRow").chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect();
    let whole = read("@pageWhole");
    (b, idx, whole)
}

/// The first row of each player in each part.
fn starts(rounds: bool) -> Vec<u32> {
    let mut met = std::collections::HashSet::new();
    rows().iter().enumerate().filter(|(_, r)| met.insert((r.0, r.1, if rounds { r.2 } else { 0 }))).map(|(i, _)| i as u32).collect()
}

#[test]
fn the_copy_has_everybodys_first_row_in_each_match_and_round() {
    let core = Core::new();
    let n = rows().len();
    assert_eq!(starts(true).len(), MATCHES * ROUNDS * PLAYERS);
    for (token, page_rows, rounds, by_keys) in [("rounds", 4000, true, false), ("matches", 2000, false, false), ("keys", 6000, true, true)] {
        let (b, idx, whole) = build(&core, token, page_rows, rounds, by_keys);
        assert_eq!(b.rows as usize, n);
        assert!(b.page_step > 1 && b.starts_kept, "{token}: step {}, kept {}", b.page_step, b.starts_kept);
        assert!(idx.len() as u64 <= page_rows, "{token}: {} rows", idx.len());
        assert!(idx.windows(2).all(|w| w[0] < w[1]), "{token}: in order");
        for r in starts(rounds) {
            assert!(idx.binary_search(&r).is_ok(), "{token}: row {r} is where somebody started");
        }
        if by_keys {
            continue;
        }
        // The rest are every `page_step`-th of each player: with the rows marked they stand for every row.
        assert_eq!(whole.len(), idx.len());
        let of: usize = whole.iter().map(|&w| if w == 1 { 1 } else { b.page_step as usize }).sum();
        assert!(of.abs_diff(n) <= b.page_step as usize * PLAYERS, "{token}: {of} of {n}");
    }
}

#[test]
fn a_copy_without_room_for_them_says_so() {
    let core = Core::new();
    let (b, idx, _) = build(&core, "small", 400, true, false);
    assert!(b.page_step > 1 && !b.starts_kept);
    assert!(idx.len() <= 400);
}
