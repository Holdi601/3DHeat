//! What a page of the app leaves in the core goes when the page does (`Core::page_gone`): a reload, a page whose
//! renderer died and a closed window give nothing back themselves, and their load's rows stayed until the app ended.

use heat3d_core::service::{Access, Core};
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};

const ROWS: usize = 4000;

fn ask(core: &Core, page: u64, body: Body, payload: &[u8]) -> Body {
    let out = core.handle_as(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, payload), Access { paths: true, page });
    unframe(&out).unwrap().0.body.unwrap()
}

/// A made-up load's one block, added to the build `token`.
fn begin(core: &Core, page: u64, token: &str) {
    assert!(matches!(ask(core, page, Body::BeginBuild(v1::BeginBuild { token: token.into(), expected_rows: ROWS as u64, ..Default::default() }), &[]), Body::BuildBegun(_)));
    let mut data = Vec::new();
    let mut col = |of: &dyn Fn(usize) -> f32| {
        let offset = data.len() as u64;
        (0..ROWS).for_each(|i| data.extend_from_slice(&of(i).to_le_bytes()));
        Some(v1::Buffer { offset, length: data.len() as u64 - offset })
    };
    let block = v1::AppendBlock { token: token.into(), rows: ROWS as u64, x: col(&|i| i as f32), y: col(&|_| 1.0), z: col(&|i| (i % 7) as f32), ..Default::default() };
    let got = ask(core, page, Body::AppendBlock(block), &data);
    assert!(!matches!(got, Body::Error(_)), "{got:?}");
}

fn load(core: &Core, page: u64, token: &str) -> u64 {
    begin(core, page, token);
    match ask(core, page, Body::FinishBuild(v1::FinishBuild { token: token.into(), chunk_rows: 1024, ..Default::default() }), &[]) {
        Body::DatasetBuilt(b) => {
            assert_eq!(b.rows, ROWS as u64);
            b.handle
        }
        other => panic!("{other:?}"),
    }
}

fn hits(core: &Core, page: u64) -> u64 {
    let columns = vec![v1::HitColumnSpec { name: "weapon".into(), width: 1 }];
    match ask(core, page, Body::HitStoreAppend(v1::HitStoreAppend { columns, rows: 64, reserve_bytes: 1, ..Default::default() }), &[1; 64]) {
        Body::HitStoreInfo(h) => h.handle,
        other => panic!("{other:?}"),
    }
}

fn held(core: &Core) -> u64 {
    match ask(core, 0, Body::Hello(v1::Hello { client: "test".into() }), &[]) {
        Body::HelloReply(h) => h.held_bytes,
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_page_that_is_gone_leaves_nothing() {
    let core = Core::new();
    let mut one = 0;
    // Reloaded five times: each load of the page brings its data again.
    for _ in 0..5 {
        let page = core.page_opened();
        load(&core, page, "t");
        let h = hits(&core, page);
        if one == 0 {
            one = held(&core);
            assert!(one > 0);
        }
        assert_eq!(held(&core), one, "one page's data at a time");
        core.page_gone(page);
        assert_eq!(held(&core), 0);
        assert!(matches!(ask(&core, 0, Body::HitStoreCount(v1::HitStoreCount { handle: h, ..Default::default() }), &[]), Body::Error(_)), "its hits are gone");
    }
}

#[test]
fn another_window_keeps_its_own() {
    let core = Core::new();
    let (a, b) = (core.page_opened(), core.page_opened());
    let of_a = load(&core, a, "a");
    let of_b = load(&core, b, "b");
    let both = held(&core);
    core.page_gone(a);
    assert_eq!(held(&core) * 2, both);
    let read = |handle| ask(&core, b, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle, names: vec!["@px".into()], ..Default::default() }), &[]);
    assert!(matches!(read(of_a), Body::Error(_)));
    assert!(matches!(read(of_b), Body::DatasetColumns(_)));
    // Closed by its page: nothing left for the end of the page to do twice.
    ask(&core, b, Body::CloseDataset(v1::CloseDataset { handle: of_b }), &[]);
    assert_eq!(held(&core), 0);
    core.page_gone(b);
}

#[test]
fn a_load_still_under_way_goes_too() {
    let core = Core::new();
    let page = core.page_opened();
    begin(&core, page, "half");
    core.page_gone(page);
    let left = ask(&core, 0, Body::FinishBuild(v1::FinishBuild { token: "half".into(), ..Default::default() }), &[]);
    assert!(matches!(left, Body::Error(_)), "the half-read build is gone");
    // A request that was on its way when the page went: nobody will ask for what it made.
    let late = hits(&core, page);
    assert!(matches!(ask(&core, 0, Body::HitStoreCount(v1::HitStoreCount { handle: late, ..Default::default() }), &[]), Body::Error(_)));
    ask(&core, page, Body::BeginBuild(v1::BeginBuild { token: "late".into(), expected_rows: ROWS as u64, ..Default::default() }), &[]);
    assert!(matches!(ask(&core, 0, Body::FinishBuild(v1::FinishBuild { token: "late".into(), ..Default::default() }), &[]), Body::Error(_)));
    assert_eq!(held(&core), 0);
    // Who did not say which page keeps it until it is closed.
    load(&core, 0, "t");
    assert!(held(&core) > 0);
}
