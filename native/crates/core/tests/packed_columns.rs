//! The page's columns packed (`ReadDatasetColumns.packed`, core packed.rs): over the protocol, in the reply and in
//! shared memory, each reads the same as the column whole; columns of the same contents go once. And which text columns
//! a load keeps by how many values they hold (`values_kept`, src/data/values.ts).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use heat3d_core::dataset::{SharedMemory, SharedSink};
use heat3d_core::service::Core;
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};

/// 330,000 rows: over the 65,536 from which columns are packed, and 5,000 matches at 66 rows each.
const ROWS: usize = 330_000;

fn ask(core: &Core, body: Body, payload: &[u8]) -> (Body, Vec<u8>) {
    let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, payload));
    let (env, data) = unframe(&out).unwrap();
    let body = env.body.unwrap();
    if let Body::Error(e) = &body {
        panic!("{}", e.message);
    }
    (body, data.to_vec())
}

struct Payload(Vec<u8>);

impl Payload {
    fn f32s(&mut self, f: impl Fn(usize) -> f32) -> Option<v1::Buffer> {
        self.words((0..ROWS).map(|i| f(i).to_bits()))
    }
    fn ids(&mut self, f: impl Fn(usize) -> u32) -> Option<v1::Buffer> {
        self.words((0..ROWS).map(f))
    }
    fn words(&mut self, it: impl Iterator<Item = u32>) -> Option<v1::Buffer> {
        while self.0.len() % 8 != 0 {
            self.0.push(0);
        }
        let offset = self.0.len() as u64;
        for w in it {
            self.0.extend_from_slice(&w.to_le_bytes());
        }
        Some(v1::Buffer { offset, length: self.0.len() as u64 - offset })
    }
}

/// A load of one block: columns of each kind, no time (so the rows stay in order).
fn load(core: &Core, by_hand: &[&str]) -> v1::DatasetBuilt {
    load_within(core, by_hand, 0, 0)
}

fn load_within(core: &Core, by_hand: &[&str], page_rows: usize, page_room: usize) -> v1::DatasetBuilt {
    let mut p = Payload(Vec::new());
    let labels = |n: usize, of: &str| (0..n).map(|k| format!("{of}{k}")).collect::<Vec<_>>();
    let num = |name: &str, values| v1::BlockAttr { name: name.into(), numeric: true, values, ..Default::default() };
    let cat = |name: &str, values, categories| v1::BlockAttr { name: name.into(), numeric: false, values, categories };
    let block = v1::AppendBlock {
        token: "t".into(),
        rows: ROWS as u64,
        x: p.f32s(|i| i as f32),
        y: p.f32s(|_| 0.0),
        z: p.f32s(|i| -(i as f32)),
        attrs: vec![
            num("speed", p.f32s(|i| i as f32 * 0.5)),
            num("damage", p.f32s(|i| if i % 40 == 0 { i as f32 } else { f32::NAN })),
            num("kills", p.f32s(|i| if i % 40 == 0 { 1.0 + (i % 7) as f32 } else { 0.0 })),
            num("none", p.f32s(|_| f32::NAN)),
            cat("vehicle", p.ids(|i| (i / 900) as u32 % 200), labels(200, "v")),
            cat("vehicleName", p.ids(|i| (i / 900) as u32 % 200), labels(200, "Name ")),
            cat("weapon", p.ids(|i| if i % 40 == 0 { 1 + (i / 40) as u32 % 30 } else { 0 }), { let mut l = labels(31, "w"); l[0] = String::new(); l }),
            cat("one", p.ids(|_| 0), labels(1, "same")),
            cat("match", p.ids(|i| (i / 66) as u32), labels(5000, "m")),
            cat("shotId", p.ids(|i| (i / 10) as u32), labels(33_000, "s")),
        ],
        ..Default::default()
    };
    ask(core, Body::BeginBuild(v1::BeginBuild { token: "t".into(), expected_rows: ROWS as u64, by_hand: by_hand.iter().map(|s| s.to_string()).collect() }), &[]);
    ask(core, Body::AppendBlock(block), &p.0);
    let (b, _) = ask(core, Body::FinishBuild(v1::FinishBuild { token: "t".into(), page_rows: page_rows as u64, page_room: page_room as u64, ..Default::default() }), &[]);
    let Body::DatasetBuilt(b) = b else { panic!("{b:?}") };
    b
}

fn element(e: &str, b: &[u8], k: usize) -> f64 {
    match e {
        "f32" => f32::from_le_bytes(b[k * 4..k * 4 + 4].try_into().unwrap()) as f64,
        "u32" => u32::from_le_bytes(b[k * 4..k * 4 + 4].try_into().unwrap()) as f64,
        "u16" => u16::from_le_bytes(b[k * 2..k * 2 + 2].try_into().unwrap()) as f64,
        _ => b[k] as f64,
    }
}

/// A column's values as the page reads them (src/data/packed.ts).
fn values(c: &v1::DatasetColumn, payload: &[u8], shared: &HashMap<u64, Arc<Mem>>) -> Vec<f64> {
    let bytes = |at: &Option<v1::Buffer>, id: u64| -> Vec<u8> {
        match at {
            Some(b) => payload[b.offset as usize..(b.offset + b.length) as usize].to_vec(),
            None => shared[&id].0.lock().unwrap().to_vec(),
        }
    };
    let rows = c.count.max(if c.form.is_empty() { c.values.as_ref().map_or(0, |b| b.length / if c.element == "u8" { 1 } else if c.element == "u16" { 2 } else { 4 }) } else { 0 }) as usize;
    match c.form.as_str() {
        "same" => vec![c.rest; rows],
        "sparse" => {
            let (at, v) = (bytes(&c.presence, c.presence_id), bytes(&c.values, c.shared_id));
            let words = rows.div_ceil(32);
            let mut n = 0;
            let out = (0..rows)
                .map(|r| {
                    let word = |k: usize| u32::from_le_bytes(at[k * 4..k * 4 + 4].try_into().unwrap());
                    let bits = word(r / 32);
                    if bits >> (r % 32) & 1 == 0 {
                        return c.rest;
                    }
                    let k = word(words + r / 32) + (bits & ((1u32 << (r % 32)) - 1)).count_ones();
                    assert_eq!(k, n, "{}: the value's place", c.name);
                    n += 1;
                    element(&c.element, &v, k as usize)
                })
                .collect();
            assert_eq!(n as u64, c.filled, "{}", c.name);
            out
        }
        _ => {
            let v = bytes(&c.values, c.shared_id);
            (0..rows).map(|r| element(&c.element, &v, r)).collect()
        }
    }
}

struct Mem(Mutex<Vec<u8>>);
impl SharedMemory for Mem {
    fn ptr(&self) -> *mut u8 {
        self.0.lock().unwrap().as_mut_ptr()
    }
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

#[derive(Default)]
struct Sink {
    made: Mutex<Vec<Arc<Mem>>>,
    posted: Mutex<HashMap<u64, Arc<Mem>>>,
}
impl SharedSink for Sink {
    fn create(&self, bytes: usize) -> anyhow::Result<Arc<dyn SharedMemory>> {
        let m = Arc::new(Mem(Mutex::new(vec![0; bytes])));
        self.made.lock().unwrap().push(m.clone());
        Ok(m)
    }
    fn post(&self, mem: &Arc<dyn SharedMemory>, id: u64) -> anyhow::Result<()> {
        let m = self.made.lock().unwrap().iter().find(|m| m.ptr() == mem.ptr()).unwrap().clone();
        self.posted.lock().unwrap().insert(id, m);
        Ok(())
    }
}

#[test]
fn packed_columns_read_as_the_whole_ones() {
    let core = Core::new();
    let b = load(&core, &[]);
    let names = b.columns.clone();
    let read = |packed: bool, shared: bool| {
        let (r, payload) = ask(&core, Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: names.clone(), packed, shared, ..Default::default() }), &[]);
        let Body::DatasetColumns(r) = r else { panic!("{r:?}") };
        assert_eq!(r.columns.len(), names.len());
        (r.columns, payload)
    };
    let none = HashMap::new();
    let (whole, whole_bytes) = read(false, false);
    let want: Vec<Vec<f64>> = whole.iter().map(|c| values(c, &whole_bytes, &none)).collect();
    let check = |cols: &[v1::DatasetColumn], payload: &[u8], shared: &HashMap<u64, Arc<Mem>>| {
        for (c, w) in cols.iter().zip(&want) {
            let got = values(c, payload, shared);
            assert_eq!(got.len(), w.len(), "{}", c.name);
            assert!(got.iter().zip(w).all(|(a, b)| a == b || (a.is_nan() && b.is_nan())), "{}", c.name);
        }
    };
    let by = |cols: &[v1::DatasetColumn], n: &str| cols.iter().find(|c| c.name == n).unwrap().clone();

    let held = || match ask(&core, Body::Hello(v1::Hello { client: "test".into() }), &[]).0 {
        Body::HelloReply(h) => h.held_bytes as usize,
        e => panic!("{e:?}"),
    };
    assert!(held() >= ROWS * 38);

    let (cols, payload) = read(true, false);
    check(&cols, &payload, &none);
    // The core holds what it handed out, not a value a row beside it.
    assert!(held() < ROWS * 22, "{} bytes a row", held() / ROWS);
    let form = |n: &str| (by(&cols, n).form, by(&cols, n).element);
    let is = |form: &str, element: &str| (form.to_owned(), element.to_owned());
    assert_eq!(form("speed"), is("", "f32"));
    assert_eq!(form("damage"), is("sparse", "f32"));
    assert_eq!(form("none").0, "same");
    assert_eq!(form("one").0, "same");
    assert_eq!(form("vehicle"), is("", "u8"));
    assert_eq!(form("weapon"), is("sparse", "u8"));
    assert_eq!(form("match"), is("", "u16"));
    // The same contents once: a vehicle's id and its name, the rows a shot's columns hold a value on.
    assert_eq!(by(&cols, "vehicle").values, by(&cols, "vehicleName").values);
    assert_eq!(by(&cols, "damage").presence, by(&cols, "weapon").presence);
    // Beside the three places and the speed (4 bytes a row each) and the matches (2), next to nothing.
    assert!(payload.len() < ROWS * 20, "{} bytes a row", payload.len() / ROWS);
    assert!(whole_bytes.len() >= ROWS * 38);

    // In shared memory, small pieces in the reply; a second reading is the same (the core still holds its columns).
    let sink = Arc::new(Sink::default());
    core.set_shared_sink(sink.clone());
    for _ in 0..2 {
        let (cols, payload) = read(true, true);
        check(&cols, &payload, &sink.posted.lock().unwrap());
        assert!(by(&cols, "vehicle").shared_id != 0 && by(&cols, "vehicle").shared_id == by(&cols, "vehicleName").shared_id);
        assert!(by(&cols, "weapon").shared_id == 0, "8 KB of values go in the reply");
        assert!(payload.len() < 200_000, "{}", payload.len());
    }
    // Read whole again, and chunk by chunk for the graphics card, out of the packed bytes.
    let (again, bytes) = read(false, false);
    check(&again, &bytes, &none);
    for n in ["damage", "vehicle", "one", "weapon", "speed"] {
        let ask_chunk = v1::ReadDatasetColumns { handle: b.handle, names: vec![n.into()], by_chunk: true, chunk: 0, ..Default::default() };
        let (Body::DatasetColumns(r), payload) = ask(&core, Body::ReadDatasetColumns(ask_chunk), &[]) else { panic!() };
        let got = values(&r.columns[0], &payload, &none);
        let w = &want[names.iter().position(|x| x == n).unwrap()];
        assert!(got.len() == w.len() && got.iter().zip(w).all(|(a, b)| a == b || (a.is_nan() && b.is_nan())), "{n}");
    }
}

#[test]
fn a_column_of_thousands_of_matches_is_kept_and_one_of_ids_is_not() {
    let core = Core::new();
    let b = load(&core, &[]);
    let kept = |b: &v1::DatasetBuilt, n: &str| b.attrs.iter().any(|a| a.name == n);
    assert!(kept(&b, "match"), "5,000 matches of 66 rows");
    assert!(!kept(&b, "shotId"), "33,000 ids of 10 rows");
    assert!(b.dropped_columns.iter().any(|d| d.name == "shotId" && d.count == 33_001));
    let b = load(&core, &["shotId"]);
    assert!(kept(&b, "shotId"), "ticked by the person");
}

/// The page's rows are asked for before the files are read, at a whole column's bytes a row; it still gets every row
/// where the packed columns fit what it has (38 bytes a row whole, about 21 packed).
#[test]
fn the_page_keeps_every_row_that_fits_packed() {
    let core = Core::new();
    let step = |page_rows, room| load_within(&core, &[], page_rows, room).page_step;
    assert_eq!(step(ROWS / 4, ROWS * 24), 1);
    assert!(step(ROWS / 4, ROWS * 18) >= 4);
    assert!(step(ROWS / 4, 0) >= 4);
    assert_eq!(step(0, 1), 1);
}
