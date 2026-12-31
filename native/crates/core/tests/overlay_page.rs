//! The figure overlay's page copy chosen by the keys (`FinishBuild.page_by_keys`, `tracks::key_rows`):
//! the viewer keeps each unit's rows as its GPU keys keep them, at the narrowest tolerance that fits,
//! and every event row; every k-th row of each unit without it.

use heat3d_core::service::Core;
use heat3d_proto::v1::{self, envelope::Body};

fn ask(core: &Core, body: Body, payload: &[u8]) -> (Body, Vec<u8>) {
    use heat3d_proto::{frame, unframe, PROTOCOL};
    let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, payload));
    let (env, data) = unframe(&out).unwrap();
    (env.body.unwrap(), data.to_vec())
}

/// Two units 10 Hz for 100 s: one on a straight line at 10 m/s, one weaving 5 m each side every
/// 2 s; every 50th row of the weaving one a `kill` event (not a position).
struct Rows {
    x: Vec<f32>,
    z: Vec<f32>,
    t: Vec<f64>,
    person: Vec<u32>,
    event: Vec<u32>,
}

fn rows() -> Rows {
    let mut r = Rows { x: vec![], z: vec![], t: vec![], person: vec![], event: vec![] };
    for k in 0..1000 {
        let t = k as f64 / 10.0;
        // Straight.
        r.x.push((10.0 * t) as f32);
        r.z.push(0.0);
        r.t.push(t);
        r.person.push(0);
        r.event.push(0);
        // Weaving.
        r.x.push((5.0 * t) as f32);
        r.z.push((100.0 + 5.0 * (t * std::f64::consts::PI).sin()) as f32);
        r.t.push(t);
        r.person.push(1);
        r.event.push(if k % 50 == 25 { 1 } else { 0 });
    }
    r
}

/// Builds the rows with `page_rows` for the page, by the keys or not: the answer and the page's core rows.
fn build(core: &Core, token: &str, page_rows: u64, by_keys: bool) -> (v1::DatasetBuilt, Vec<u32>) {
    build_rows(core, token, page_rows, by_keys, rows(), &["position", "kill"])
}

/// The same with the rows given, their events by these names.
fn build_rows(core: &Core, token: &str, page_rows: u64, by_keys: bool, r: Rows, events: &[&str]) -> (v1::DatasetBuilt, Vec<u32>) {
    let n = r.x.len();
    let mut payload: Vec<u8> = vec![];
    let mut put = |bytes: Vec<u8>| -> Option<v1::Buffer> {
        while payload.len() % 8 != 0 {
            payload.push(0);
        }
        let at = payload.len() as u64;
        let len = bytes.len() as u64;
        payload.extend(bytes);
        Some(v1::Buffer { offset: at, length: len })
    };
    let f32b = |v: &[f32]| -> Vec<u8> { v.iter().flat_map(|x| x.to_le_bytes()).collect() };
    let u32b = |v: &[u32]| -> Vec<u8> { v.iter().flat_map(|x| x.to_le_bytes()).collect() };
    let x = put(f32b(&r.x));
    let y = put(f32b(&vec![0.0; n]));
    let z = put(f32b(&r.z));
    let time = put(r.t.iter().flat_map(|x| x.to_le_bytes()).collect());
    let person = put(u32b(&r.person));
    let event = put(u32b(&r.event));
    let body = Body::AppendBlock(v1::AppendBlock {
        token: token.into(),
        rows: n as u64,
        x,
        y,
        z,
        time,
        person: Some(v1::BlockIds { ids: person, labels: vec!["a".into(), "b".into()] }),
        attrs: vec![v1::BlockAttr { name: "event".into(), numeric: false, values: event, categories: events.iter().map(|e| e.to_string()).collect() }],
        ..Default::default()
    });
    ask(core, Body::BeginBuild(v1::BeginBuild { token: token.into(), expected_rows: 0, by_hand: Vec::new() }), &[]);
    let (a, _) = ask(core, body, &payload);
    assert!(matches!(a, Body::BlockAppended(_)), "{a:?}");
    let page_by_keys = by_keys.then(|| v1::PageByKeys { units: 1.0, events: "event".into(), own: vec!["position".into()] });
    let (b, _) = ask(core, Body::FinishBuild(v1::FinishBuild { token: token.into(), page_rows, page_by_keys, ..Default::default() }), &[]);
    let Body::DatasetBuilt(b) = b else { panic!("{b:?}") };
    let (c, data) = ask(core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@coreRow".into()], ..Default::default() }), &[]);
    let Body::DatasetColumns(c) = c else { panic!("{c:?}") };
    let at = c.columns.iter().find(|c| c.name == "@coreRow").map(|c| c.values.clone().unwrap());
    let idx = at.map(|v| data[v.offset as usize..(v.offset + v.length) as usize].chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect()).unwrap_or_default();
    (b, idx)
}

#[test]
fn the_page_keeps_each_units_rows_as_its_keys_and_every_event() {
    let core = Core::new();
    let (b, idx) = build(&core, "keys", 200, true);
    assert_eq!(b.rows, 2000);
    assert!(b.page_step > 1, "thinned: {}", b.page_step);
    assert!(b.page_tolerance >= 0.0, "chosen by the keys: {}", b.page_tolerance);
    assert_eq!(b.page_rows as usize, idx.len());
    assert!(idx.len() <= 200, "{} rows for a copy of 200", idx.len());
    assert!(idx.windows(2).all(|w| w[0] < w[1]), "rows in order");
    // The built rows are in time order, the two units alternating: read the person and the event back.
    let (c, data) = ask(&core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@person".into(), "event".into()], ..Default::default() }), &[]);
    let Body::DatasetColumns(c) = c else { panic!() };
    let col = |name: &str| -> Vec<u32> {
        let c = c.columns.iter().find(|c| c.name == name).unwrap();
        let v = c.values.clone().unwrap();
        let bytes = &data[v.offset as usize..(v.offset + v.length) as usize];
        match c.element.as_str() {
            "u16" => bytes.chunks(2).map(|w| u16::from_le_bytes(w.try_into().unwrap()) as u32).collect(),
            _ => bytes.chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect(),
        }
    };
    let person = col("@person");
    let event = col("event");
    assert_eq!(person.len(), idx.len(), "the page's copy");
    // Every kill kept (20), the straight unit by a key every 4 s, the weaving one by many more.
    let cats = &b.attrs.iter().find(|a| a.name == "event").unwrap().categories;
    let kill = cats.iter().position(|c| c == "kill").unwrap() as u32;
    let kills = event.iter().filter(|&&e| e == kill).count();
    assert_eq!(kills, 20, "every event row kept");
    let straight = person.iter().zip(&event).filter(|(&p, &e)| p == 0 && e != kill).count();
    let weaving = person.iter().zip(&event).filter(|(&p, &e)| p == 1 && e != kill).count();
    // A key at least every 4 s (`MAX_GAP`), as the GPU keeps them.
    assert!(straight <= 27, "a straight line needs a key every 4 s: {straight}");
    assert!(weaving > 50, "the weaving unit keeps its turns: {weaving}");
}

#[test]
fn without_the_keys_the_page_keeps_every_kth_row_of_each_unit() {
    let core = Core::new();
    let (b, idx) = build(&core, "stride", 200, false);
    assert!(b.page_step >= 10);
    assert!(b.page_tolerance < 0.0, "not by the keys: {}", b.page_tolerance);
    assert!(idx.len() <= 200);
}

/// Which rows of the page's copy it always keeps (`@pageWhole`), beside the core's row of each.
fn whole(core: &Core, b: &v1::DatasetBuilt) -> Vec<u8> {
    if !b.columns.iter().any(|c| c == "@pageWhole") {
        return vec![];
    }
    let (c, data) = ask(core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@pageWhole".into()], ..Default::default() }), &[]);
    let Body::DatasetColumns(c) = c else { panic!("{c:?}") };
    let v = c.columns[0].values.clone().unwrap();
    data[v.offset as usize..(v.offset + v.length) as usize].to_vec()
}

#[test]
fn every_event_is_in_the_pages_copy_and_marked_so() {
    let core = Core::new();
    let (b, idx) = build(&core, "events", 200, false);
    let w = whole(&core, &b);
    assert_eq!(w.len(), idx.len());
    // The weaving unit's row at k is 2k + 1: its kills at k = 25, 75 ...
    let kept: Vec<u32> = idx.iter().zip(&w).filter(|(_, &w)| w == 1).map(|(&r, _)| r).collect();
    assert_eq!(kept, (0..20).map(|i| (25 + 50 * i) * 2 + 1).collect::<Vec<u32>>());
    // The samples are every `page_step`-th of each unit still, the whole copy within its room.
    let straight: Vec<u32> = idx.iter().copied().filter(|r| r % 2 == 0).collect();
    assert!(straight.windows(2).all(|w| w[1] - w[0] == 2 * b.page_step));
    assert!(idx.len() <= 200);
}

#[test]
fn near_misses_are_in_the_copy_where_the_events_do_not_all_fit() {
    let core = Core::new();
    let mut r = rows();
    // Every other row a shot, one in a hundred a near miss.
    for (i, e) in r.event.iter_mut().enumerate() {
        *e = if i % 100 == 7 { 2 } else { (i % 4 < 2) as u32 };
    }
    let (b, idx) = build_rows(&core, "misses", 200, false, r, &["position", "shot", "nearmiss"]);
    let w = whole(&core, &b);
    let kept: Vec<u32> = idx.iter().zip(&w).filter(|(_, &w)| w == 1).map(|(&r, _)| r).collect();
    assert_eq!(kept, (0..20).map(|i| i * 100 + 7).collect::<Vec<u32>>());
    assert!(idx.len() <= 200);
}

#[test]
fn a_copy_too_small_for_the_events_falls_back_to_every_kth_row() {
    let core = Core::new();
    // 20 kill rows do not fit a copy of 10: thinned by the step instead.
    let (b, idx) = build(&core, "small", 10, true);
    assert!(b.page_tolerance < 0.0, "{}", b.page_tolerance);
    assert!(idx.len() <= 10);
}

#[test]
fn a_copy_that_holds_every_row_is_not_thinned() {
    let core = Core::new();
    let (b, idx) = build(&core, "whole", 5000, true);
    assert_eq!(b.page_step, 1);
    assert_eq!(b.page_rows, 2000);
    assert!(idx.is_empty());
}
