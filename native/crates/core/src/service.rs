//! The core behind the protocol: one request frame in, one reply frame out.
//!
//! Transport-free on purpose. The native app's window reaches it over Tauri's
//! custom protocol; Stage 2b's browser clients will reach the same `Core` over
//! WSS. Bulk data goes in the frame's payload, never in protobuf fields.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;

use anyhow::{anyhow, bail, Result};
use heat3d_proto::v1::{self, envelope::Body, ColumnKind, ErrorCode};
use heat3d_proto::{frame, unframe, PROTOCOL};

use crate::chunks::{build, ChunkSet};
use crate::dataset::{SharedMemory, SharedSink};
use crate::filter::Clause;
use crate::parquet::{Kind, Out, ParquetFile, Spec, Unsupported};
use crate::source::{self, Format, Source};
use crate::table::{Column, Dict};

/// Bytes of a reply's payload, each buffer at an 8-byte boundary.
#[derive(Default)]
pub struct Payload {
    pub bytes: Vec<u8>,
}

impl Payload {
    pub fn push(&mut self, data: &[u8]) -> v1::Buffer {
        while self.bytes.len() % 8 != 0 {
            self.bytes.push(0);
        }
        let offset = self.bytes.len() as u64;
        self.bytes.extend_from_slice(data);
        v1::Buffer { offset, length: data.len() as u64 }
    }

    pub fn f32s(&mut self, v: &[f32]) -> v1::Buffer {
        self.push(as_bytes(v))
    }

    pub fn f64s(&mut self, v: &[f64]) -> v1::Buffer {
        self.push(as_bytes(v))
    }

    pub fn u32s(&mut self, v: &[u32]) -> v1::Buffer {
        self.push(as_bytes(v))
    }
}

/// A slice of plain numbers as its little-endian bytes (every target this builds for is little-endian).
fn as_bytes<T: Copy>(v: &[T]) -> &[u8] {
    // SAFETY: f32, f64 and u32 have no padding and any byte pattern is a valid u8.
    unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, std::mem::size_of_val(v)) }
}

#[cfg(not(target_endian = "little"))]
compile_error!("the protocol's buffers are little-endian");

/// What a caller may ask for.
#[derive(Debug, Clone, Copy)]
pub struct Access {
    /// Name files by path on this machine. The app's own window may; a client of
    /// the server from elsewhere may not, and names only files the host shared.
    pub paths: bool,
    /// The page load that asks (`Core::page_opened`): what it makes here goes with it. 0: not told, kept until closed.
    pub page: u64,
}

impl Access {
    pub const OWNER: Access = Access { paths: true, page: 0 };
    pub const REMOTE: Access = Access { paths: false, page: 0 };
}

/// What a page load holds here, by handle or token: none of it can be asked for again once that page is gone.
#[derive(Default)]
struct PageHeld {
    handles: Vec<u64>,
    builds: Vec<String>,
}

pub struct Core {
    /// Files the window handed over, by token.
    tokens: RwLock<HashMap<String, PathBuf>>,
    next: AtomicU64,
    chunk_sets: Mutex<HashMap<u64, Arc<ChunkSet>>>,
    datasets: Mutex<HashMap<u64, Vec<(PathBuf, String)>>>,
    served: Mutex<HashMap<String, u64>>,
    /// Datasets built here (`BuildDataset`), by handle.
    built: Mutex<HashMap<u64, Arc<crate::dataset::Dataset>>>,
    /// Where shared memory comes from: the app's window, when there is one.
    sink: RwLock<Option<Arc<dyn SharedSink>>>,
    /// What each running build is doing, by the viewer's token.
    progress: Arc<Mutex<HashMap<String, (String, f64)>>>,
    /// The heat-tile cache, opened on first use.
    tiles: std::sync::OnceLock<Result<Arc<crate::tiles::TileStore>, String>>,
    /// The heat-brick (octree) cache, opened on first use.
    bricks: std::sync::OnceLock<Result<Arc<crate::bricks::BrickStore>, String>>,
    /// Pyramids session members may read by key: shared by the owner, or queried by a member by token.
    tiles_shared: Mutex<std::collections::HashSet<String>>,
    /// Builds of the page's parsed blocks (`BeginBuild`), by the viewer's token.
    builds: Mutex<HashMap<String, Arc<Mutex<crate::blocks::Session>>>>,
    /// The vehicle-hit store (`hits.rs`), by handle: one at a time, a new one drops the others.
    hits: Mutex<HashMap<u64, crate::hits::HitStore>>,
    /// "Find what stands out" under way (`search.rs`).
    pub searches: crate::search::Searches,
    /// The page loads there are now, and what each holds (`page_opened`, `page_gone`).
    pages: Mutex<HashMap<u64, PageHeld>>,
}

/// A build of blocks nobody added to for this long is given up (a load whose page went away).
const BUILD_IDLE: std::time::Duration = std::time::Duration::from_secs(30 * 60);

impl Default for Core {
    fn default() -> Self {
        Self::new()
    }
}

impl Core {
    pub fn new() -> Self {
        Self {
            tokens: RwLock::new(HashMap::new()),
            next: AtomicU64::new(1),
            chunk_sets: Mutex::new(HashMap::new()),
            datasets: Mutex::new(HashMap::new()),
            served: Mutex::new(HashMap::new()),
            built: Mutex::new(HashMap::new()),
            sink: RwLock::new(None),
            progress: Arc::new(Mutex::new(HashMap::new())),
            tiles: std::sync::OnceLock::new(),
            bricks: std::sync::OnceLock::new(),
            tiles_shared: Mutex::new(std::collections::HashSet::new()),
            builds: Mutex::new(HashMap::new()),
            hits: Mutex::new(HashMap::new()),
            searches: Default::default(),
            pages: Mutex::new(HashMap::new()),
        }
    }

    /// A page was loaded: its number, for `Access::page`.
    pub fn page_opened(&self) -> u64 {
        let page = self.next.fetch_add(1, Ordering::Relaxed);
        self.pages.lock().unwrap().insert(page, PageHeld::default());
        page
    }

    /// That page is gone (reloaded, crashed, its window closed) and gave nothing back: its datasets, chunks, hits and
    /// half-read builds go here. A dataset of gigabytes stayed until the app ended, beside the new page's.
    pub fn page_gone(&self, page: u64) {
        let Some(held) = self.pages.lock().unwrap().remove(&page) else { return };
        for h in held.handles {
            self.close(h);
        }
        for t in &held.builds {
            self.builds.lock().unwrap().remove(t);
        }
    }

    pub fn page_known(&self, page: u64) -> bool {
        self.pages.lock().unwrap().contains_key(&page)
    }

    fn close(&self, handle: u64) {
        self.datasets.lock().unwrap().remove(&handle);
        self.built.lock().unwrap().remove(&handle);
        self.chunk_sets.lock().unwrap().remove(&handle);
        self.hits.lock().unwrap().remove(&handle);
        self.searches.closed(handle);
    }

    /// Notes what an answer left here for `page`; for a page gone meanwhile it goes at once.
    fn hold_for(&self, page: u64, begun: Option<String>, answer: &Body) {
        if page == 0 {
            return;
        }
        let handle = match answer {
            Body::DatasetInfo(d) => d.handle,
            Body::DatasetBuilt(d) => d.handle,
            Body::ChunkSet(c) => c.handle,
            Body::HitStoreInfo(h) => h.handle,
            _ => 0,
        };
        if handle == 0 && begun.is_none() {
            return;
        }
        if let Some(held) = self.pages.lock().unwrap().get_mut(&page) {
            if handle != 0 && !held.handles.contains(&handle) {
                held.handles.push(handle);
            }
            held.builds.extend(begun);
            return;
        }
        if handle != 0 {
            self.close(handle);
        }
        if let Some(t) = begun {
            self.builds.lock().unwrap().remove(&t);
        }
    }

    /// Notes something under `handle` for `page`; for a page gone meanwhile it goes at once.
    fn hold_handle(&self, page: u64, handle: u64) {
        if page == 0 {
            return;
        }
        match self.pages.lock().unwrap().get_mut(&page) {
            Some(held) if held.handles.contains(&handle) => return,
            Some(held) => return held.handles.push(handle),
            None => {}
        }
        self.close(handle);
    }

    /// Lets the core hand columns and chunks to the app's window in shared memory.
    pub fn set_shared_sink(&self, sink: Arc<dyn SharedSink>) {
        *self.sink.write().unwrap() = Some(sink);
    }

    fn shared_sink(&self) -> Option<Arc<dyn SharedSink>> {
        self.sink.read().unwrap().clone()
    }

    /// Lets the window name a file by token rather than by path.
    pub fn register_file(&self, path: PathBuf) -> String {
        // Unguessable: a file's token is all it takes to read it.
        let mut r = [0u8; 16];
        getrandom::fill(&mut r).expect("the system's random source");
        let token = format!("f{}", r.iter().map(|b| format!("{b:02x}")).collect::<String>());
        self.tokens.write().unwrap().insert(token.clone(), path);
        token
    }

    pub fn token_path(&self, token: &str) -> Option<PathBuf> {
        self.tokens.read().unwrap().get(token).cloned()
    }

    fn resolve(&self, f: &Option<v1::FileRef>, access: Access) -> Result<(PathBuf, String)> {
        let f = f.as_ref().ok_or_else(|| anyhow!("no file named"))?;
        let path = match &f.source {
            Some(v1::file_ref::Source::Path(_)) if !access.paths => bail!(Denied("files by path".into())),
            Some(v1::file_ref::Source::Path(p)) => PathBuf::from(p),
            Some(v1::file_ref::Source::Token(t)) => self.token_path(t).ok_or_else(|| anyhow!("unknown file token {t}"))?,
            None => bail!("no file named"),
        };
        Ok((path, f.member.clone()))
    }

    fn open(&self, f: &Option<v1::FileRef>, access: Access) -> Result<Source> {
        let (p, m) = self.resolve(f, access)?;
        source::open(&p, &m)
    }

    /// Answers one request frame from the owner (the app's own window).
    pub fn handle(&self, request: &[u8]) -> Vec<u8> {
        self.handle_as(request, Access::OWNER)
    }

    /// Answers one request frame from a caller with `access`.
    pub fn handle_as(&self, request: &[u8], access: Access) -> Vec<u8> {
        self.handle_shown(request, access, None)
    }

    /// As `handle_as`, for a session's member: of the heat, only what the session shows now (`shown`: the pyramids'
    /// keys). None: every heat the owner shared.
    pub fn handle_shown(&self, request: &[u8], access: Access, shown: Option<&[String]>) -> Vec<u8> {
        let (env, data) = match unframe(request) {
            Ok(x) => x,
            Err(e) => return reply(0, error(ErrorCode::Invalid, format!("bad frame: {e}")), Payload::default()),
        };
        let id = env.id;
        let mut payload = Payload::default();
        let begun = match &env.body {
            Some(Body::BeginBuild(b)) => Some(b.token.clone()),
            _ => None,
        };
        let body = match self.dispatch(env.body, data, &mut payload, access, shown) {
            Ok(b) => {
                self.hold_for(access.page, begun, &b);
                b
            }
            Err(e) => {
                payload = Payload::default();
                let code = if e.downcast_ref::<Unsupported>().is_some() {
                    ErrorCode::Unsupported
                } else if e.downcast_ref::<Denied>().is_some() {
                    ErrorCode::Invalid
                } else {
                    ErrorCode::Internal
                };
                error(code, format!("{e:#}"))
            }
        };
        reply(id, body, payload)
    }

    fn dispatch(&self, body: Option<Body>, data: &[u8], out: &mut Payload, access: Access, shown: Option<&[String]>) -> Result<Body> {
        let body = body.ok_or_else(|| anyhow!("empty request"))?;
        if !access.paths && !for_members(&body, shown) {
            bail!(Denied(kind_of(&body).into()));
        }
        *self.served.lock().unwrap().entry(kind_of(&body).into()).or_default() += 1;
        Ok(match body {
            Body::Hello(_) => Body::HelloReply(v1::HelloReply {
                core: "heat3d-core".into(),
                core_version: env!("CARGO_PKG_VERSION").into(),
                threads: rayon::current_num_threads() as u32,
                memory_bytes: crate::memory::total_bytes(),
                formats: vec!["parquet".into(), "csv".into(), "acmi".into(), "3dheat".into()],
                served: self.served.lock().unwrap().clone(),
                held_bytes: self.built.lock().unwrap().values().map(|d| d.held_bytes() as u64).sum(),
            }),
            Body::Echo(e) => {
                let n = e.payload_bytes.min(1 << 32) as usize;
                let mut v = vec![0u8; n];
                for (i, b) in v.iter_mut().enumerate().step_by(4096) {
                    *b = i as u8;
                }
                out.push(&v);
                Body::Echo(e)
            }
            Body::OpenDataset(o) => self.open_dataset(o, access)?,
            Body::CloseDataset(c) => {
                self.close(c.handle);
                if let Some(held) = self.pages.lock().unwrap().get_mut(&access.page) {
                    held.handles.retain(|&h| h != c.handle);
                }
                Body::Closed(v1::Closed {})
            }
            Body::ReadColumns(r) => self.read_columns(r, out, access)?,
            Body::ReadTable(r) => self.read_table(r, out, access)?,
            Body::ScanCsv(r) => self.scan_csv(r, out, access)?,
            Body::BuildChunks(r) => self.build_chunks(r, access)?,
            // Shared memory reaches the app's own window only: never a request from elsewhere.
            Body::ReadChunk(mut r) if self.built.lock().unwrap().contains_key(&r.handle) => {
                r.shared &= access.paths;
                self.read_built_chunk(r, out)?
            }
            Body::BuildDataset(r) => self.build_dataset(r, access)?,
            Body::BeginBuild(r) => {
                let mut builds = self.builds.lock().unwrap();
                builds.retain(|_, s| s.try_lock().map_or(true, |s| s.touched.elapsed() < BUILD_IDLE));
                builds.insert(r.token, Arc::new(Mutex::new(crate::blocks::Session::new(r.expected_rows as usize).with_by_hand(r.by_hand))));
                Body::BuildBegun(v1::BuildBegun {})
            }
            Body::ShareUpload(r) => self.share_upload(r, access)?,
            Body::AppendBlock(r) => self.append_block(r, data)?,
            Body::ScanCsvBlock(r) => self.scan_csv_block(r, data, access)?,
            Body::FinishBuild(r) => {
                if let Some(held) = self.pages.lock().unwrap().get_mut(&access.page) {
                    held.builds.retain(|t| *t != r.token);
                }
                self.finish_build(r)?
            }
            Body::DropBuild(r) => {
                if let Some(held) = self.pages.lock().unwrap().get_mut(&access.page) {
                    held.builds.retain(|t| *t != r.token);
                }
                self.builds.lock().unwrap().remove(&r.token);
                Body::Closed(v1::Closed {})
            }
            Body::ReadDatasetColumns(mut r) => {
                r.shared &= access.paths;
                self.read_dataset_columns(r, out)?
            }
            Body::SetTeamMap(m) => {
                let ds = self.dataset(m.handle)?;
                let tm = crate::dataset::TeamMap {
                    round: (!m.round_column.is_empty()).then(|| m.round_column.clone()),
                    parts: m.parts.iter().map(|p| ((p.session, p.round), p.teams.iter().map(|&t| t.min(65535) as u16).collect())).collect(),
                    fallback: m.fallback.iter().map(|&t| t.min(65535) as u16).collect(),
                };
                ds.set_team_map(m.id, tm)?;
                Body::TeamMapSet(v1::TeamMapSet { id: m.id })
            }
            Body::DeriveColumns(d) => self.derive_columns(d)?,
            Body::BuildProgress(p) => {
                let (phase, fraction) = self.progress.lock().unwrap().get(&p.token).cloned().unwrap_or_default();
                Body::BuildProgressReply(v1::BuildProgressReply { phase, fraction })
            }
            Body::ReadChunk(r) => {
                let set = self.chunk_sets.lock().unwrap().get(&r.handle).cloned().ok_or_else(|| anyhow!("no such chunks"))?;
                let c = set.chunks.get(r.index as usize).ok_or_else(|| anyhow!("no chunk {}", r.index))?;
                let data = match v1::ChunkPart::try_from(r.part).unwrap_or_default() {
                    v1::ChunkPart::Positions => out.u32s(&c.positions),
                    v1::ChunkPart::Times => out.u32s(&c.times),
                    _ => bail!("no such chunk part"),
                };
                Body::ChunkData(v1::ChunkData { index: r.index, part: r.part, data: Some(data), ..Default::default() })
            }
            Body::Query(q) => match q.kind {
                Some(v1::query::Kind::Count(c)) => {
                    let clauses = clauses_of(&c.filter);
                    let mut rc = v1::RowCount::default();
                    for f in &c.files {
                        let s = self.open(&Some(f.clone()), access)?;
                        let pf = ParquetFile::open(s.bytes)?;
                        let st = pf.count(&clauses)?;
                        rc.matched += st.kept;
                        rc.scanned_rows += st.rows;
                        rc.rows_skipped += st.rows_skipped;
                        rc.groups += st.groups;
                        rc.groups_skipped += st.groups_skipped;
                        rc.scanned_files += 1;
                    }
                    Body::QueryReply(v1::QueryReply { kind: Some(v1::query_reply::Kind::Count(rc)) })
                }
                None => bail!("empty query"),
            },
            Body::HeatTileQuery(q) => self.heat_tile_query(q, access)?,
            Body::ReadHeatTiles(r) => self.read_heat_tiles(r, out, access)?,
            // The hit store holds the owner's loads only: never a request from elsewhere.
            Body::HitStoreAppend(_) | Body::HitStoreCount(_) | Body::HitStoreSelect(_) | Body::HitStoreRelease(_) if !access.paths => bail!(Denied("the hit store".into())),
            Body::HitStoreAppend(a) => self.hit_store_append(a, data)?,
            Body::HitStoreCount(c) => {
                let hits = self.hits.lock().unwrap();
                let s = hits.get(&c.handle).ok_or_else(|| anyhow!("no hit store {}", c.handle))?;
                let mut counts = Vec::with_capacity(c.columns.len());
                for name in &c.columns {
                    counts.push(out.f64s(&s.count(name)?));
                }
                Body::HitStoreCounts(v1::HitStoreCounts { counts, rows: s.rows as u64 })
            }
            Body::HitStoreSelect(q) => {
                let mut hits = self.hits.lock().unwrap();
                let s = hits.get_mut(&q.handle).ok_or_else(|| anyhow!("no hit store {}", q.handle))?;
                let idx = s.select(&q.column, &q.codes)?;
                let from = (q.offset as usize).min(idx.len());
                let to = if q.limit == 0 { idx.len() } else { (from + q.limit as usize).min(idx.len()) };
                let page = &idx[from..to];
                let index = out.u32s(page);
                let columns = (0..s.columns.len()).map(|k| out.push(&s.gather(k, page))).collect();
                Body::HitStoreRows(v1::HitStoreRows { total: idx.len() as u64, rows: page.len() as u64, index: Some(index), columns })
            }
            // On this machine's disk only for its own window.
            Body::Search(q) if q.step == "shelve" && !access.paths => bail!("not for a client from elsewhere"),
            Body::Search(q) if q.step == "shelve" => {
                let (answer, handle) = self.searches.shelve(&*self.dataset(q.handle)?, &q.json, || self.next.fetch_add(1, Ordering::Relaxed), out)?;
                self.hold_handle(access.page, handle);
                answer
            }
            Body::Search(q) => match self.searches.shelf(q.handle) {
                Some(on) => self.searches.step_over(&on, &q, out)?,
                None => self.searches.step(&*self.dataset(q.handle)?, &q, out)?,
            },
            Body::SearchControl(c) => self.searches.control(&c),
            Body::HitStoreRelease(r) => {
                self.hits.lock().unwrap().remove(&r.handle);
                Body::HitStoreInfo(self.hit_info(r.handle, None, 0, false))
            }
            _ => return Err(Unsupported("this request".into()).into()),
        })
    }

    fn open_dataset(&self, o: v1::OpenDataset, access: Access) -> Result<Body> {
        let mut files = Vec::new();
        let mut refs = Vec::new();
        for f in &o.files {
            let (path, member) = self.resolve(&Some(f.clone()), access)?;
            let s = source::open(&path, &member)?;
            let mut info = v1::FileInfo { name: s.name.clone(), bytes: s.bytes.len() as u64, ..Default::default() };
            match s.format {
                Format::Parquet => {
                    let pf = ParquetFile::open(s.bytes.clone())?;
                    info.format = v1::Format::Parquet as i32;
                    info.rows = pf.rows();
                    info.rows_exact = true;
                    info.row_groups = pf.row_groups() as u32;
                    info.hints_json = pf.hints().unwrap_or_default();
                    info.columns = pf
                        .columns()
                        .into_iter()
                        .map(|c| v1::ColumnInfo { name: c.name, physical: c.physical, logical: c.logical, text: c.text, timestamp: c.timestamp })
                        .collect();
                }
                Format::Container => {
                    let c = crate::container::Container::open(&s.bytes)?;
                    info.format = v1::Format::Container as i32;
                    info.manifest_json = c.manifest_json.clone();
                    let roles: HashMap<String, String> = c.members().into_iter().collect();
                    info.members = c
                        .entries
                        .iter()
                        .map(|e| v1::ContainerMember {
                            name: e.name.clone(),
                            role: roles.get(&e.name).cloned().unwrap_or_default(),
                            method: e.method as u32,
                            compressed_bytes: e.compressed,
                            bytes: e.size,
                            data_offset: e.data,
                        })
                        .collect();
                }
                Format::Acmi => info.format = v1::Format::Acmi as i32,
                Format::Csv => info.format = v1::Format::Csv as i32,
            }
            files.push(info);
            refs.push((path, member));
        }
        let handle = self.next.fetch_add(1, Ordering::Relaxed);
        self.datasets.lock().unwrap().insert(handle, refs);
        Ok(Body::DatasetInfo(v1::DatasetInfo { handle, files }))
    }

    fn read_columns(&self, r: v1::ReadColumns, out: &mut Payload, access: Access) -> Result<Body> {
        let t0 = Instant::now();
        let s = self.open(&r.file, access)?;
        if s.format != Format::Parquet {
            bail!("{} is not a Parquet table", s.name);
        }
        let pf = ParquetFile::open(s.bytes)?;
        let specs: Vec<Spec> = r
            .columns
            .iter()
            .map(|c| Spec {
                name: c.name.clone(),
                kind: match ColumnKind::try_from(c.kind).unwrap_or_default() {
                    ColumnKind::F64 => Kind::F64,
                    ColumnKind::Dict => Kind::Dict,
                    _ => Kind::F32,
                },
            })
            .collect();
        let res = pf.read(&specs, &clauses_of(&r.filter), r.kept_rows)?;
        let read_ms = t0.elapsed().as_secs_f64() * 1e3;
        let mut cols = Vec::with_capacity(res.columns.len());
        for (spec, col) in specs.iter().zip(res.columns) {
            cols.push(match col {
                Out::F32(v) => v1::ColumnData { name: spec.name.clone(), kind: ColumnKind::F32 as i32, values: Some(out.f32s(&v)), labels: vec![] },
                Out::F64(v) => v1::ColumnData { name: spec.name.clone(), kind: ColumnKind::F64 as i32, values: Some(out.f64s(&v)), labels: vec![] },
                Out::Dict(d) => dict_column(&spec.name, d, out),
            });
        }
        let kept_rows = res.kept_rows.map(|k| out.u32s(&k));
        Ok(Body::Columns(v1::Columns {
            rows_total: res.rows_total,
            rows: res.rows as u64,
            filtered: res.filtered.map(stats_of),
            columns: cols,
            kept_rows,
            timing: Some(v1::Timing {
                read_ms,
                total_ms: t0.elapsed().as_secs_f64() * 1e3,
                threads: rayon::current_num_threads() as u32,
                ..Default::default()
            }),
        }))
    }

    fn read_table(&self, r: v1::ReadTable, out: &mut Payload, access: Access) -> Result<Body> {
        let s = self.open(&r.file, access)?;
        if s.format != Format::Acmi {
            bail!("{} is not a recording", s.name);
        }
        let text = crate::acmi::acmi_text(&s.bytes)?;
        let stem = strip_acmi_ext(&s.name);
        let t = crate::acmi::parse_acmi(&text, &stem);
        drop(text);
        let mut cols = Vec::with_capacity(t.columns.len());
        for (name, col) in t.columns.iter().zip(t.data) {
            cols.push(match col {
                Column::Num(v) => v1::ColumnData { name: name.clone(), kind: ColumnKind::F64 as i32, values: Some(out.f64s(&v)), labels: vec![] },
                Column::Text(d) => dict_column(name, d, out),
            });
        }
        let info = serde_json::json!({
            "title": t.title,
            "referenceTime": t.reference_time,
            "reference": { "lon": t.reference_lon, "lat": t.reference_lat },
            "flatWorld": t.flat_world,
            "globals": serde_json::Map::from_iter(t.globals.into_iter().map(|(k, v)| (k, serde_json::Value::String(v)))),
            "completeness": serde_json::Map::from_iter(t.completeness.into_iter().map(|(k, c)| (k, serde_json::json!({
                "seen": c.seen, "decoded": c.decoded, "partial": c.partial, "raw": c.raw, "lost": c.lost
            })))),
        });
        Ok(Body::Table(v1::Table { rows: t.rows as u64, columns: cols, info_json: info.to_string() }))
    }

    fn scan_csv(&self, r: v1::ScanCsv, out: &mut Payload, access: Access) -> Result<Body> {
        let t0 = Instant::now();
        let s = self.open(&r.file, access)?;
        let plan = csv_plan(&r)?;
        let res = crate::csv::scan_csv(&s.bytes, &plan)?;
        let numbers = res
            .numbers
            .iter()
            .enumerate()
            .map(|(i, v)| {
                if Some(i) == plan.wide_slot {
                    let w = res.wide.as_deref().unwrap_or(&[]);
                    v1::ColumnData { kind: ColumnKind::F64 as i32, values: Some(out.f64s(w)), ..Default::default() }
                } else {
                    v1::ColumnData { kind: ColumnKind::F32 as i32, values: Some(out.f32s(v)), ..Default::default() }
                }
            })
            .collect();
        let texts = res.texts.into_iter().map(|d| dict_column("", d, out)).collect();
        Ok(Body::CsvColumns(v1::CsvColumns {
            rows: res.rows as u64,
            rejected: res.rejected as u64,
            filtered: res.filtered.map(stats_of),
            numbers,
            texts,
            timing: Some(v1::Timing { total_ms: t0.elapsed().as_secs_f64() * 1e3, threads: rayon::current_num_threads() as u32, ..Default::default() }),
        }))
    }

    fn build_chunks(&self, r: v1::BuildChunks, access: Access) -> Result<Body> {
        let t0 = Instant::now();
        let mut files = Vec::with_capacity(r.files.len());
        for f in &r.files {
            let s = self.open(&Some(f.clone()), access)?;
            if s.format != Format::Parquet {
                return Err(Unsupported("chunks from anything but Parquet".into()).into());
            }
            files.push(ParquetFile::open(s.bytes)?);
        }
        let name = |s: &str| (!s.is_empty()).then(|| s.to_owned());
        let spec = crate::bulk::BulkSpec {
            x: name(&r.x),
            y: name(&r.y),
            z: name(&r.z),
            time: name(&r.time),
            person: name(&r.person),
            group: name(&r.group),
            time_scale: r.time_scale,
            filter: clauses_of(&r.filter),
            stride: r.stride.max(1) as usize,
        };
        let bulk = crate::bulk::load(&files, &spec)?;
        drop(files);
        let read_ms = bulk.read_ms;
        let (rows_read, labels) = (bulk.rows_read, bulk.group_labels);
        let set = build(bulk.rows, r.chunk_rows as usize);
        let handle = self.next.fetch_add(1, Ordering::Relaxed);
        let reply = v1::ChunkSet {
            handle,
            rows: set.rows as u64,
            rows_read,
            time_min: set.time_min,
            time_max: set.time_max,
            max_lifetime_gap: set.max_lifetime_gap,
            chunks: set
                .chunks
                .iter()
                .enumerate()
                .map(|(i, c)| v1::ChunkInfo {
                    index: i as u32,
                    start: c.start as u64,
                    rows: c.rows as u32,
                    aabb_min: c.aabb_min.to_vec(),
                    aabb_size: c.aabb_size.to_vec(),
                    time_min: c.time_min,
                    time_scale: c.time_scale,
                    life_scale: c.life_scale,
                })
                .collect(),
            timing: Some(v1::Timing {
                read_ms,
                sort_ms: set.timing.sort_ms + set.timing.lifetime_ms,
                pack_ms: set.timing.pack_ms,
                total_ms: t0.elapsed().as_secs_f64() * 1e3,
                threads: rayon::current_num_threads() as u32,
                ..Default::default()
            }),
            peak_memory_bytes: crate::memory::peak_bytes(),
            group_labels: labels,
        };
        self.chunk_sets.lock().unwrap().insert(handle, Arc::new(set));
        Ok(Body::ChunkSet(reply))
    }
}

impl Core {
    fn build_dataset(&self, r: v1::BuildDataset, access: Access) -> Result<Body> {
        let t0 = Instant::now();
        let mut files = Vec::with_capacity(r.files.len());
        for f in &r.files {
            let s = self.open(&Some(f.clone()), access)?;
            if s.format != Format::Parquet {
                return Err(Unsupported("datasets from anything but Parquet".into()).into());
            }
            files.push(ParquetFile::open(s.bytes)?);
        }
        let spec = crate::build::BuildSpec {
            mapping: mapping_of(&r.mapping.clone().unwrap_or_default()),
            filter: clauses_of(&r.filter),
            stride: r.stride.max(1) as usize,
            names: r.names.clone(),
            max_sessions: 0,
            derive: r.derive,
            hold: r.hold.clone(),
            by_hand: r.by_hand.clone(),
        };
        let token = r.progress_token.clone();
        let progress = self.progress.clone();
        let report = move |phase: &str, f: f64| {
            if !token.is_empty() {
                progress.lock().unwrap().insert(token.clone(), (phase.to_owned(), f));
            }
        };
        let built = crate::build::build(&files, &spec, &report);
        let b = match built {
            Ok(b) => b,
            Err(e) => {
                self.progress.lock().unwrap().remove(&r.progress_token);
                return match e.downcast::<crate::build::NoRows>() {
                    Ok(none) => Ok(Body::DatasetBuilt(v1::DatasetBuilt { files: none.0.iter().map(built_file).collect(), ..Default::default() })),
                    Err(e) => Err(e),
                };
            }
        };
        Ok(self.hold_built(b, files, spec, r.chunk_rows, (r.page_rows, r.page_room), &r.progress_token, t0))
    }

    /// A built dataset held under a new handle: the reply that says what it is.
    #[allow(clippy::too_many_arguments)]
    fn hold_built(&self, b: crate::build::Built, files: Vec<ParquetFile>, spec: crate::build::BuildSpec, chunk_rows: u32, page: (u64, u64), progress_token: &str, t0: Instant) -> Body {
        self.hold_built_with(b, files, spec, chunk_rows, page, None, progress_token, t0)
    }

    #[allow(clippy::too_many_arguments)]
    fn hold_built_with(
        &self,
        b: crate::build::Built,
        files: Vec<ParquetFile>,
        spec: crate::build::BuildSpec,
        chunk_rows: u32,
        // The viewer's copy: `page_rows`, `page_room`.
        page: (u64, u64),
        by_keys: Option<&crate::dataset::PageByKeys>,
        progress_token: &str,
        t0: Instant,
    ) -> Body {
        let token = progress_token.to_owned();
        let progress = self.progress.clone();
        let report = move |phase: &str, f: f64| {
            if !token.is_empty() {
                progress.lock().unwrap().insert(token.clone(), (phase.to_owned(), f));
            }
        };
        report("chunks", 0.0);
        let mut reply = v1::DatasetBuilt {
            rows: b.rows as u64,
            files: b.files.iter().map(built_file).collect(),
            sources: b.sources as u32,
            rejected: b.rejected as u64,
            has_time: b.time.is_some(),
            epoch_ms: b.epoch_ms,
            time_origin: b.time_origin,
            time_range: b.time_range.to_vec(),
            person_labels: b.person_labels.clone(),
            team_labels: b.team_labels.clone(),
            teams_dropped: b.teams_dropped as u64,
            session_labels: b.session_labels.clone(),
            sessions_dropped: b.sessions_dropped as u64,
            max_lifetime_gap: b.max_lifetime_gap,
            shared_count: b.shared_count as u64,
            attrs: b
                .attrs
                .iter()
                .map(|a| v1::BuiltAttr { name: a.name.clone(), numeric: a.categories.is_none(), min: a.min, max: a.max, categories: a.categories.clone().unwrap_or_default() })
                .collect(),
            dropped_columns: b
                .dropped_columns
                .iter()
                .map(|(n, c)| v1::DroppedColumn { name: n.clone(), count: *c as u64, overflowed: false })
                .chain(b.overflowed_columns.iter().map(|(n, c)| v1::DroppedColumn { name: n.clone(), count: *c as u64, overflowed: true }))
                .collect(),
            bounds: [b.bounds.min.to_vec(), b.bounds.max.to_vec()].concat(),
            aligned: b.aligned as u64,
            series_json: b.series.as_ref().map_or(String::new(), |s| {
                serde_json::json!({
                    "campaign": s.campaign,
                    "breakSeconds": crate::build::SERIES_BREAK_S,
                    "sessions": s.sessions.iter().map(|x| serde_json::json!({"session": x.session, "start": x.start, "end": x.end, "realStart": x.real_start})).collect::<Vec<_>>(),
                })
                .to_string()
            }),
            on_demand: spec.mapping.on_demand.iter().map(|(c, _)| c.clone()).collect(),
            shared: self.shared_sink().is_some(),
            ..Default::default()
        };
        let timing = b.timing.clone();
        let t_pack = Instant::now();
        // What the machine has to spare now that the core holds its rows, less a margin (`ramMargin` in src/data/memory.ts).
        let margin = (crate::memory::total_bytes() / 20).clamp(2 << 30, 4 << 30);
        let free = crate::memory::available_bytes().saturating_sub(margin);
        let page_rows = crate::dataset::page_rows_for(&b, page.0 as usize, page.1 as usize, free as usize);
        let (ds, names, page_gap) = crate::dataset::Dataset::new_with(b, files, spec, chunk_rows as usize, page_rows, by_keys);
        reply.chunks = ds
            .chunks
            .iter()
            .enumerate()
            .map(|(i, c)| v1::DatasetChunk {
                index: i as u32,
                start: c.start as u64,
                rows: c.rows as u32,
                aabb_min: c.aabb_min.to_vec(),
                aabb_size: c.aabb_size.to_vec(),
                time_min: c.time_min,
                time_scale: c.time_scale,
                life_scale: c.life_scale,
            })
            .collect();
        reply.page_rows = ds.page_rows() as u64;
        reply.page_step = ds.page_step as u32;
        reply.page_max_lifetime_gap = page_gap;
        reply.page_tolerance = ds.page_tolerance.unwrap_or(-1.0);
        reply.starts_kept = ds.starts_kept;
        reply.columns = names;
        reply.timing = Some(v1::Timing {
            read_ms: timing.read_ms,
            filter_ms: timing.merge_ms,
            sort_ms: timing.sort_ms + timing.lifetime_ms,
            pack_ms: t_pack.elapsed().as_secs_f64() * 1e3,
            total_ms: t0.elapsed().as_secs_f64() * 1e3,
            threads: rayon::current_num_threads() as u32,
        });
        reply.peak_memory_bytes = crate::memory::peak_bytes();
        let handle = self.next.fetch_add(1, Ordering::Relaxed);
        reply.handle = handle;
        self.built.lock().unwrap().insert(handle, Arc::new(ds));
        self.progress.lock().unwrap().remove(progress_token);
        Body::DatasetBuilt(reply)
    }

    fn block_session(&self, token: &str) -> Result<Arc<Mutex<crate::blocks::Session>>> {
        self.builds.lock().unwrap().get(token).cloned().ok_or_else(|| anyhow!("no build {token}"))
    }

    /// `ShareUpload`: memory the window writes a block's payload into, kept with the build until
    /// its `AppendBlock` names it. The window's own uploads run at some 25 MB/s; this at memory speed.
    fn share_upload(&self, r: v1::ShareUpload, access: Access) -> Result<Body> {
        let session = self.block_session(&r.token)?;
        let sink = match (access.paths, self.shared_sink()) {
            (true, Some(sink)) => sink,
            _ => return Err(Unsupported("no memory shared with a window here".into()).into()),
        };
        let mem = sink.create((r.bytes as usize).max(8))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        {
            let mut s = session.lock().unwrap();
            s.uploads.insert(id, mem.clone());
            s.touched = Instant::now();
        }
        sink.post(&mem, id)?;
        Ok(Body::UploadShared(v1::UploadShared { shared_id: id }))
    }

    /// `AppendBlock`: the next parsed file's rows, or the one the core read itself (`pending`). Its
    /// payload's shared memory is given back once read, or kept for the next part (`keep_shared`).
    fn append_block(&self, r: v1::AppendBlock, data: &[u8]) -> Result<Body> {
        let session = self.block_session(&r.token)?;
        let mut s = session.lock().unwrap();
        // The payload in memory shared for it (`ShareUpload`), given back once read.
        let mem = match r.shared {
            Some(id) => {
                let m = if r.keep_shared { s.uploads.get(&id).cloned() } else { s.uploads.remove(&id) };
                Some(m.ok_or_else(|| anyhow!("no shared memory {id} for this build"))?)
            }
            None => None,
        };
        // SAFETY: memory this build made and still holds (`mem`), `len` bytes from `ptr`.
        let data: &[u8] = match &mem {
            Some(m) => unsafe { std::slice::from_raw_parts(m.ptr() as *const u8, m.len()) },
            None => data,
        };
        let block = match r.pending {
            Some(i) => {
                let p = s.pending.remove(&i).ok_or_else(|| anyhow!("no block read for file {i}"))?;
                if p.iso.is_some() {
                    bail!("file {i}: its times were not read");
                }
                let mut b = p.block;
                b.source_name = r.source_name;
                b
            }
            None => {
                let part = block_of(&r, data)?;
                let block = match s.staging.take() {
                    Some(mut b) => {
                        b.extend(part)?;
                        b
                    }
                    None => part,
                };
                if r.more {
                    s.staging = Some(block);
                    s.touched = Instant::now();
                    return Ok(Body::BlockAppended(v1::BlockAppended { rows: s.rows() as u64 }));
                }
                block
            }
        };
        s.append(block)?;
        Ok(Body::BlockAppended(v1::BlockAppended { rows: s.rows() as u64 }))
    }

    /// `ScanCsvBlock`: a CSV file scanned into its block, held until committed; or the page's reading of its ISO-8601 times.
    fn scan_csv_block(&self, r: v1::ScanCsvBlock, data: &[u8], access: Access) -> Result<Body> {
        let session = self.block_session(&r.token)?;
        if r.scan.is_none() {
            // The page read the time labels: each row's seconds.
            let secs = f64s_of(data, r.iso_seconds.as_ref())?;
            let mut s = session.lock().unwrap();
            let p = s.pending.get_mut(&r.index).ok_or_else(|| anyhow!("no block read for file {}", r.index))?;
            p.read_times(r.iso_offset as usize, &secs).map_err(|e| anyhow!("file {}: {e:#}", r.index))?;
            return Ok(Body::CsvBlockScanned(v1::CsvBlockScanned { rows: p.block.rows as u64, rejected: p.block.rejected as u64, ..Default::default() }));
        }
        let scan = r.scan.as_ref().unwrap();
        let plan = r.plan.clone().unwrap_or_default();
        let s = self.open(&scan.file, access)?;
        let cols = crate::csv::scan_csv(&s.bytes, &csv_plan(scan)?)?;
        drop(s);
        let slot = |v: i32| (v >= 0).then_some(v as usize);
        let roles = crate::blocks::CsvRoles {
            axes: [slot(plan.x), slot(plan.y), slot(plan.z)],
            yaw: slot(plan.yaw),
            pitch: slot(plan.pitch),
            dir: [slot(plan.dir_x), slot(plan.dir_y), slot(plan.dir_z)],
            time: slot(plan.time),
            iso: plan.iso_time,
            person: slot(plan.person),
            team: slot(plan.team),
            session: slot(plan.session),
            extra: plan.extra.iter().filter(|e| e.slot >= 0).map(|e| (e.name.clone(), e.numeric, e.slot as usize)).collect(),
        };
        let dm = plan.mapping.clone().unwrap_or_default();
        let (spec, degrees) = (mapping_of(&dm), dm.degrees);
        let (block, iso) = crate::blocks::csv_block(cols, &roles, &spec, degrees);
        let reply = v1::CsvBlockScanned {
            rows: block.rows as u64,
            rejected: block.rejected as u64,
            filtered: block.filtered.map(stats_of),
            time_labels: iso.as_ref().map(|(_, l)| l.clone()).unwrap_or_default(),
        };
        let pending = crate::blocks::PendingBlock { iso: iso.map(|(ids, l)| crate::blocks::IsoTimes { ids, labels: l.len(), seconds: Vec::new() }), block };
        let mut s = session.lock().unwrap();
        s.pending.insert(r.index, pending);
        s.touched = Instant::now();
        Ok(Body::CsvBlockScanned(reply))
    }

    /// `FinishBuild`: the blocks appended, built as `BuildDataset` builds.
    fn finish_build(&self, r: v1::FinishBuild) -> Result<Body> {
        let t0 = Instant::now();
        let session = self.builds.lock().unwrap().remove(&r.token).ok_or_else(|| anyhow!("no build {}", r.token))?;
        let session = Arc::try_unwrap(session).map_err(|_| anyhow!("build {} is still being added to", r.token))?.into_inner().unwrap();
        let spec = crate::build::BuildSpec { derive: r.derive, hold: r.hold.clone(), by_hand: session.by_hand().to_vec(), stride: 1, ..Default::default() };
        let token = r.progress_token.clone();
        let progress = self.progress.clone();
        let report = move |phase: &str, f: f64| {
            if !token.is_empty() {
                progress.lock().unwrap().insert(token.clone(), (phase.to_owned(), f));
            }
        };
        let g = session.gathered();
        if g.n == 0 {
            return Ok(Body::DatasetBuilt(v1::DatasetBuilt { sources: g.sources as u32, rejected: g.rejected as u64, ..Default::default() }));
        }
        let b = crate::build::finish(g, &spec, t0, &report);
        let b = match b {
            Ok(b) => b,
            Err(e) => {
                self.progress.lock().unwrap().remove(&r.progress_token);
                return Err(e);
            }
        };
        let by_keys = r.page_by_keys.as_ref().map(|k| crate::dataset::PageByKeys { units: k.units, events: (!k.events.is_empty()).then(|| k.events.clone()), own: k.own.clone() });
        Ok(self.hold_built_with(b, Vec::new(), spec, r.chunk_rows, (r.page_rows, r.page_room), by_keys.as_ref(), &r.progress_token, t0))
    }

    /// `DeriveColumns`: the columns the viewer's load adds, by its plan (`derive.rs`).
    fn derive_columns(&self, d: v1::DeriveColumns) -> Result<Body> {
        let t0 = Instant::now();
        let ds = self.dataset(d.handle)?;
        let unsupported = |e: anyhow::Error| -> anyhow::Error { Unsupported(format!("derived columns: {e:#}")).into() };
        let json = |s: &str| -> Result<serde_json::Value> { serde_json::from_str(s).map_err(|e| unsupported(e.into())) };
        let reply = match d.step.as_str() {
            "inputs" => {
                let v = json(&d.json)?;
                let sets: Vec<Vec<String>> = serde_json::from_value(v["sets"].clone()).map_err(|e| unsupported(e.into()))?;
                let got = crate::derive::inputs(&ds, &sets).map_err(unsupported)?;
                let cats: Vec<serde_json::Value> = got.cats.iter().map(|(n, l)| serde_json::json!({"name": n, "labels": l})).collect();
                v1::ColumnsDerived { json: serde_json::json!({"cats": cats, "combos": got.combos}).to_string(), ..Default::default() }
            }
            "apply" => {
                let plan: crate::derive::Plan = serde_json::from_str(&d.json).map_err(|e| unsupported(e.into()))?;
                let added = crate::derive::apply(&ds, &plan).map_err(unsupported)?;
                v1::ColumnsDerived {
                    attrs: added.into_iter().map(|a| v1::BuiltAttr { name: a.name, numeric: a.numeric, min: a.min, max: a.max, categories: a.categories }).collect(),
                    ..Default::default()
                }
            }
            s => bail!("no derive step {s}"),
        };
        Ok(Body::ColumnsDerived(v1::ColumnsDerived {
            timing: Some(v1::Timing { total_ms: t0.elapsed().as_secs_f64() * 1e3, threads: rayon::current_num_threads() as u32, ..Default::default() }),
            ..reply
        }))
    }

    fn dataset(&self, handle: u64) -> Result<Arc<crate::dataset::Dataset>> {
        self.built.lock().unwrap().get(&handle).cloned().ok_or_else(|| anyhow!("no dataset {handle}"))
    }

    /// A dataset built here, for the native viewport: it packs the chunks straight into GPU memory.
    pub fn built_dataset(&self, handle: u64) -> Option<Arc<crate::dataset::Dataset>> {
        self.built.lock().unwrap().get(&handle).cloned()
    }

    /// Memory for `bytes` the window will see: shared when asked and possible, else none (the payload).
    fn shared_memory(&self, want: bool, bytes: usize) -> Result<Option<(Arc<dyn SharedSink>, Arc<dyn SharedMemory>)>> {
        match (want, self.shared_sink()) {
            (true, Some(sink)) => {
                let mem = sink.create(bytes.max(8))?;
                Ok(Some((sink, mem)))
            }
            _ => Ok(None),
        }
    }

    /// Appends hits to a store (`handle` 0: a new one, every other dropped), unless the machine's memory
    /// would fall under the reserve: then the reply says `full` and nothing is kept.
    fn hit_store_append(&self, a: v1::HitStoreAppend, input: &[u8]) -> Result<Body> {
        let spec: Vec<(String, usize)> = a.columns.iter().map(|c| (c.name.clone(), c.width as usize)).collect();
        let mut hits = self.hits.lock().unwrap();
        let handle = if a.handle == 0 {
            // A new load: the last one's hits go first, so their memory is free for it.
            hits.clear();
            let h = self.next.fetch_add(1, Ordering::Relaxed);
            hits.insert(h, crate::hits::HitStore::new(&spec)?);
            h
        } else {
            a.handle
        };
        let s = hits.get_mut(&handle).ok_or_else(|| anyhow!("no hit store {handle}"))?;
        if a.handle != 0 && !spec.is_empty() && !s.same_schema(&spec) {
            bail!("hit rows of another schema");
        }
        let rows = a.rows as usize;
        let reserve = if a.reserve_bytes > 0 { a.reserve_bytes } else { crate::hits::default_reserve(crate::memory::total_bytes()) };
        let need = s.bytes_for(rows);
        let full = rows > 0 && crate::memory::available_bytes() < need.saturating_add(reserve);
        if !full && rows > 0 {
            s.append(rows, input)?;
        }
        let (n, bytes) = (s.rows as u64, s.bytes());
        drop(hits);
        Ok(Body::HitStoreInfo(self.hit_info(handle, Some((n, bytes)), reserve, full)))
    }

    fn hit_info(&self, handle: u64, held: Option<(u64, u64)>, reserve: u64, full: bool) -> v1::HitStoreInfo {
        let total = crate::memory::total_bytes();
        let (rows, bytes) = held.unwrap_or((0, 0));
        v1::HitStoreInfo {
            handle,
            rows,
            bytes,
            total_bytes: total,
            available_bytes: crate::memory::available_bytes(),
            reserve_bytes: if reserve > 0 { reserve } else { crate::hits::default_reserve(total) },
            full,
        }
    }

    /// One attribute as the page keeps it (`packed.rs`) into `col`; false where that is a value a row at its own width
    /// (it goes the usual way then, in memory the core goes on reading).
    fn packed_column(&self, ds: &crate::dataset::Dataset, col: &mut v1::DatasetColumn, shared: bool, pieces: &mut Pieces, out: &mut Payload) -> Result<bool> {
        use crate::packed::{Bytes, Form, Kept, Packed};
        let Some((rows, elem, packed)) = ds.page_packed(&col.name)? else { return Ok(false) };
        let sink = if shared { self.shared_sink() } else { None };
        // The piece where the page finds it, and as the core keeps it: the same memory where it is shared.
        let mut piece = |bytes: Vec<u8>| -> Result<(Option<v1::Buffer>, u64, Bytes)> {
            let (at, id, mem) = pieces.put(&bytes, sink.as_ref(), &self.next, out)?;
            Ok((at, id, match mem { Some(m) => Bytes::Shared(m, bytes.len()), None => Bytes::Own(bytes) }))
        };
        let form = match packed {
            Packed::Whole => return Ok(false),
            Packed::Same(v) => {
                col.form = "same".into();
                col.rest = v;
                col.element = elem.name().into();
                Form::Same(v)
            }
            Packed::Narrow(v) => {
                col.element = "u8".into();
                let (at, id, own) = piece(v)?;
                (col.values, col.shared_id) = (at, id);
                Form::Narrow(own)
            }
            Packed::Sparse { rest, presence, elem: of, values, filled } => {
                col.form = "sparse".into();
                col.rest = rest;
                col.filled = filled as u64;
                col.element = of.name().into();
                let (at, id, presence) = piece(crate::packed::le_bytes(&presence))?;
                (col.presence, col.presence_id) = (at, id);
                let (at, id, values) = piece(values)?;
                (col.values, col.shared_id) = (at, id);
                Form::Sparse { rest, presence, elem: of, values }
            }
        };
        col.count = rows as u64;
        if ds.page_step == 1 {
            ds.adopt_packed(&col.name, Kept { rows, elem, form });
        } else {
            ds.pack_own(&col.name);
        }
        Ok(true)
    }

    fn read_dataset_columns(&self, r: v1::ReadDatasetColumns, out: &mut Payload) -> Result<Body> {
        let ds = self.dataset(r.handle)?;
        let mut cols = Vec::with_capacity(r.names.len());
        let mut pieces = Pieces::default();
        for name in &r.names {
            let mut col = v1::DatasetColumn { name: name.clone(), ..Default::default() };
            if r.by_chunk {
                let rows = ds.chunks.get(r.chunk as usize).ok_or_else(|| anyhow!("no chunk {}", r.chunk))?.rows;
                let shared = self.shared_memory(r.shared, rows * 4)?;
                let mut tmp: Vec<f32> = Vec::new();
                let ok = match &shared {
                    Some((_, mem)) => {
                        // SAFETY: fresh shared memory of at least `rows * 4` bytes, page aligned.
                        let dst = unsafe { std::slice::from_raw_parts_mut(mem.ptr() as *mut f32, rows) };
                        ds.chunk_column(name, r.chunk as usize, dst)?
                    }
                    None => {
                        tmp = vec![0f32; rows];
                        ds.chunk_column(name, r.chunk as usize, &mut tmp)?
                    }
                };
                if !ok {
                    continue;
                }
                col.element = "f32".into();
                col.count = rows as u64;
                match shared {
                    Some((sink, mem)) => {
                        col.shared_id = self.next.fetch_add(1, Ordering::Relaxed);
                        sink.post(&mem, col.shared_id)?;
                    }
                    None => col.values = Some(out.f32s(&tmp)),
                }
            } else if r.packed && ds.packs(name) && self.packed_column(&ds, &mut col, r.shared, &mut pieces, out)? {
                // Its description is filled in below.
                describe(&ds, name, &mut col);
            } else {
                let sink = if r.shared { self.shared_sink() } else { None };
                let mut mem: Option<Arc<dyn SharedMemory>> = None;
                let mut tmp: Vec<u8> = Vec::new();
                let got = ds.page_column(name, &mut |bytes| match &sink {
                    Some(s) => {
                        let m = s.create(bytes.max(8))?;
                        let p = m.ptr();
                        mem = Some(m);
                        Ok(p)
                    }
                    None => {
                        tmp = vec![0u8; bytes];
                        Ok(tmp.as_mut_ptr())
                    }
                })?;
                let Some((elem, rows)) = got else { continue };
                col.element = elem.name().into();
                col.count = rows as u64;
                match (sink, mem) {
                    (Some(sink), Some(mem)) => {
                        col.shared_id = self.next.fetch_add(1, Ordering::Relaxed);
                        sink.post(&mem, col.shared_id)?;
                        // Taken whole: from now on the core reads the window's copy.
                        if ds.page_step == 1 {
                            ds.adopt_shared(name, mem);
                        }
                    }
                    _ => col.values = Some(out.push(&tmp)),
                }
                describe(&ds, name, &mut col);
            }
            cols.push(col);
        }
        Ok(Body::DatasetColumns(v1::DatasetColumns { columns: cols }))
    }

    fn read_built_chunk(&self, r: v1::ReadChunk, out: &mut Payload) -> Result<Body> {
        let ds = self.dataset(r.handle)?;
        let times = match v1::ChunkPart::try_from(r.part).unwrap_or_default() {
            v1::ChunkPart::Positions => false,
            v1::ChunkPart::Times => true,
            _ => bail!("no such chunk part"),
        };
        let bytes = ds.chunk_bytes(r.index as usize, times)?;
        let mut reply = v1::ChunkData { index: r.index, part: r.part, ..Default::default() };
        match self.shared_memory(r.shared, bytes)? {
            Some((sink, mem)) => {
                // SAFETY: fresh shared memory of `bytes`, page aligned.
                let words = unsafe { std::slice::from_raw_parts_mut(mem.ptr() as *mut u32, bytes / 4) };
                ds.pack_with(r.index as usize, times, words, r.team_map)?;
                reply.shared_id = self.next.fetch_add(1, Ordering::Relaxed);
                sink.post(&mem, reply.shared_id)?;
            }
            None => {
                let mut words = vec![0u32; bytes / 4];
                ds.pack_with(r.index as usize, times, &mut words, r.team_map)?;
                reply.data = Some(out.u32s(&words));
            }
        }
        Ok(Body::ChunkData(reply))
    }
}


/// A piece of a packed column under this many bytes goes in the reply itself: shared memory comes in 64 KiB blocks.
const PIECE_SHARED_MIN: usize = 1 << 16;

/// The buffers of one reply's packed columns: the same bytes go once (a vehicle's id, its name and its short name;
/// the rows of a shot's columns).
#[derive(Default)]
struct Pieces {
    seen: std::collections::HashMap<(usize, u64), Vec<Piece>>,
}

enum Piece {
    Shared(u64, Arc<dyn SharedMemory>),
    Inline(v1::Buffer, Vec<u8>),
}

impl Pieces {
    /// Where the page finds `bytes`: in the reply, or as a shared buffer's id and that memory.
    fn put(&mut self, bytes: &[u8], sink: Option<&Arc<dyn SharedSink>>, next: &AtomicU64, out: &mut Payload) -> Result<(Option<v1::Buffer>, u64, Option<Arc<dyn SharedMemory>>)> {
        let step = (bytes.len() / 4096).max(1);
        let hash = bytes.iter().step_by(step).fold(0xcbf2_9ce4_8422_2325u64, |h, &b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3));
        let list = self.seen.entry((bytes.len(), hash)).or_default();
        for p in list.iter() {
            match p {
                // SAFETY: shared memory this reply filled with `bytes.len()` bytes; nothing writes there.
                Piece::Shared(id, mem) if unsafe { std::slice::from_raw_parts(mem.ptr(), bytes.len()) } == bytes => return Ok((None, *id, Some(mem.clone()))),
                Piece::Inline(at, own) if own == bytes => return Ok((Some(at.clone()), 0, None)),
                _ => {}
            }
        }
        match sink {
            Some(sink) if bytes.len() >= PIECE_SHARED_MIN => {
                let mem = sink.create(bytes.len())?;
                // SAFETY: fresh shared memory of at least `bytes.len()` bytes.
                unsafe { std::slice::from_raw_parts_mut(mem.ptr(), bytes.len()) }.copy_from_slice(bytes);
                let id = next.fetch_add(1, Ordering::Relaxed);
                sink.post(&mem, id)?;
                list.push(Piece::Shared(id, mem.clone()));
                Ok((None, id, Some(mem)))
            }
            _ => {
                let at = out.push(bytes);
                list.push(Piece::Inline(at.clone(), bytes.to_vec()));
                Ok((Some(at), 0, None))
            }
        }
    }
}

/// What the page is to know of a column read on demand: its categories, or its range.
fn describe(ds: &crate::dataset::Dataset, name: &str, col: &mut v1::DatasetColumn) {
    if let Some((numeric, cats, min, max)) = ds.on_demand_info(name) {
        col.numeric = numeric;
        col.categories = cats;
        col.min = min;
        col.max = max;
    }
}

// ---------------------------------------------------------------- heat tiles

/// Bytes of tiles one reply carries at most: the owner's window, a session member.
const TILE_REPLY_OWNER: u64 = 16 << 20;
const TILE_REPLY_REMOTE: u64 = 4 << 20;
/// Tile ids one request may name.
const TILE_IDS_MAX: usize = 4096;
/// Builds a session member may have queued or running at once (each takes every core).
const TILE_BUILDS_REMOTE: usize = 2;
/// The finest level a session member may ask for (level 6: 16384^2 cells, 1 GiB per channel).
const TILE_LEVEL_REMOTE: u32 = 6;

impl Core {
    /// The heat-tile store (opened on first use): the native viewport reads tiles by key there.
    pub fn tile_store(&self) -> Result<Arc<crate::tiles::TileStore>> {
        self.tiles
            .get_or_init(|| {
                let budget = std::env::var("HEAT3D_TILE_CACHE_BYTES").ok().and_then(|v| v.parse().ok()).unwrap_or(8u64 << 30);
                crate::tiles::TileStore::open(crate::tiles::default_root(), budget).map(Arc::new).map_err(|e| format!("{e:#}"))
            })
            .clone()
            .map_err(|e| anyhow!("the heat-tile cache: {e}"))
    }

    /// The heat-brick store (opened on first use), beside the tiles'.
    pub fn brick_store(&self) -> Result<Arc<crate::bricks::BrickStore>> {
        self.bricks
            .get_or_init(|| {
                let budget = std::env::var("HEAT3D_BRICK_CACHE_BYTES").ok().and_then(|v| v.parse().ok()).unwrap_or(8u64 << 30);
                crate::bricks::BrickStore::open(crate::bricks::default_root(), budget).map(Arc::new).map_err(|e| format!("{e:#}"))
            })
            .clone()
            .map_err(|e| anyhow!("the heat-brick cache: {e}"))
    }

    fn heat_tile_query(&self, q: v1::HeatTileQuery, access: Access) -> Result<Body> {
        if q.files.is_empty() && q.dataset == 0 && !q.key.is_empty() {
            if !access.paths && !self.tiles_shared.lock().unwrap().contains(&q.key) {
                bail!(Denied("a heat pyramid not shared with the session".into()));
            }
            if crate::bricks::is_brick_key(&q.key) {
                let st = self.brick_store()?.status_of(&q.key).ok_or_else(|| anyhow!("no heat bricks {}", q.key))?;
                return Ok(bricks_of(st));
            }
            let st = self.tile_store()?.status_of(&q.key).ok_or_else(|| anyhow!("no heat pyramid {}", q.key))?;
            return Ok(pyramid_of(st, None, None));
        }
        let mut refs: Vec<(PathBuf, String)> = Vec::new();
        for f in &q.files {
            refs.push(self.resolve(&Some(f.clone()), access)?);
        }
        if q.dataset != 0 {
            let ds = self.datasets.lock().unwrap();
            refs.extend(ds.get(&q.dataset).ok_or_else(|| anyhow!("unknown dataset {}", q.dataset))?.iter().cloned());
        }
        let (mut files, mut members) = (Vec::new(), Vec::new());
        for (p, member) in refs {
            // Parquet by its row groups; CSV and ACMI read once whole (tiletable.rs); a container by its tables.
            if member.is_empty() && source::format_of(&p.to_string_lossy()) == Format::Container {
                return Err(Unsupported("heat tiles of a whole container (name one of its tables)".into()).into());
            }
            files.push(p);
            members.push(member);
        }
        if q.x.is_empty() || q.y.is_empty() {
            bail!("heat tiles need the x and y columns");
        }
        if q.bricks && q.z.is_empty() {
            bail!("heat bricks need the vertical column");
        }
        let mut level = match (q.bricks, q.leaf_level) {
            (false, 0) => crate::tiles::DEFAULT_LEVEL,
            (false, l) => l.min(crate::tiles::MAX_LEVEL),
            (true, 0) => crate::bricks::DEFAULT_LEVEL,
            (true, l) => l.min(crate::bricks::MAX_LEVEL),
        };
        if !access.paths {
            level = level.min(TILE_LEVEL_REMOTE);
        }
        // Lined-up sides (the viewer's line-up per match and round): rows by their side's channel.
        let sides = q.split_sides.as_ref().filter(|s| !s.sides.is_empty()).map(|s| crate::tiles::Sides {
            session: s.session.clone(),
            round: s.round.clone(),
            round_numeric: s.round_numeric,
            map: s.sides.iter().map(|e| ((e.session.clone(), e.round.clone(), e.team.clone()), e.side.clone())).collect(),
        });
        let ranges: Vec<(f64, f64)> = q.split_ranges.iter().take(crate::tiles::SPLIT_NAMED).map(|r| (r.min, r.max)).collect();
        let split = (!q.split.is_empty()).then(|| crate::tiles::Split { column: q.split.clone(), values: q.split_values.iter().take(crate::tiles::SPLIT_NAMED).cloned().collect(), sides, ranges });
        if q.bricks {
            let tiles = crate::tiles::TileQuery { files, members, x: q.x, y: q.y, filter: clauses_of(&q.filter), split, leaf_level: level, time: None, ..Default::default() };
            let query = crate::bricks::BrickQuery { tiles, z: q.z };
            let store = self.brick_store()?;
            if access.paths && !q.cancel.is_empty() && q.cancel != query.key() {
                store.cancel(&q.cancel);
            }
            if !access.paths && store.build_of(&query.key()).is_none() && store.builds_running() >= TILE_BUILDS_REMOTE {
                bail!(Denied("more heat-brick builds at once; ask again when one is done".into()));
            }
            let st = store.query(query)?;
            if !access.paths || q.share {
                self.tiles_shared.lock().unwrap().insert(st.meta.key.clone());
            }
            return Ok(bricks_of(st));
        }
        // The ground under the heat: the vertical column's span (statistics only, no rows read).
        let z = if q.z.is_empty() { None } else { crate::tiles::column_span(&files, &members, &q.z) };
        // The timeline's range: the time column's span, the same way.
        let t = if q.time.is_empty() { None } else { crate::tiles::column_span(&files, &members, &q.time) };
        let time = (!q.time.is_empty()).then(|| q.time.clone());
        let query = crate::tiles::TileQuery { files, x: q.x, y: q.y, filter: clauses_of(&q.filter), split, leaf_level: level, time, z: (!q.z.is_empty()).then(|| q.z.clone()), members, ..Default::default() };
        let store = self.tile_store()?;
        // The owner's previous timeline window, still building: stopped, so this one starts now.
        if access.paths && !q.cancel.is_empty() && q.cancel != query.key() {
            store.cancel(&q.cancel);
        }
        if !access.paths && store.build_of(&query.key()).is_none() && store.builds_running() >= TILE_BUILDS_REMOTE {
            bail!(Denied("more heat-tile builds at once; ask again when one is done".into()));
        }
        let st = store.query(query)?;
        if !access.paths || q.share {
            self.tiles_shared.lock().unwrap().insert(st.meta.key.clone());
        }
        Ok(pyramid_of(st, z, t))
    }

    fn read_heat_tiles(&self, r: v1::ReadHeatTiles, out: &mut Payload, access: Access) -> Result<Body> {
        if r.tiles.len() > TILE_IDS_MAX {
            bail!("at most {TILE_IDS_MAX} tiles a request");
        }
        if !access.paths && !self.tiles_shared.lock().unwrap().contains(&r.key) {
            bail!(Denied("a heat pyramid not shared with the session".into()));
        }
        let cap = if access.paths { TILE_REPLY_OWNER } else { TILE_REPLY_REMOTE };
        let budget = if r.budget_bytes == 0 { cap } else { r.budget_bytes.min(cap) };
        let got = if crate::bricks::is_brick_key(&r.key) { self.brick_store()?.read(&r.key, &r.tiles, budget)? } else { self.tile_store()?.read(&r.key, &r.tiles, budget)? };
        Ok(Body::HeatTiles(v1::HeatTiles {
            tiles: got.tiles.iter().map(|(id, b, est)| v1::HeatTile { id: *id, data: Some(out.push(b)), estimate: *est }).collect(),
            empty: got.empty,
            pending: got.pending,
            deferred: got.deferred,
        }))
    }
}

/// An octree build's state as the protocol says it (a pyramid of bricks).
fn bricks_of(st: crate::bricks::Status) -> Body {
    let m = st.meta;
    Body::HeatPyramid(v1::HeatPyramid {
        key: m.key,
        x0: m.x0,
        y0: m.y0,
        size: m.size,
        leaf_level: m.leaf_level,
        channels: m.channels,
        channel_names: m.channel_names,
        other_channel: m.other,
        bricks: true,
        z0: m.z0,
        z_cells: m.z_cells,
        has_z: m.span.len() == 6,
        z_min: m.span.get(4).copied().unwrap_or(0.0),
        z_max: m.span.get(5).copied().unwrap_or(0.0),
        x_min: m.span.first().copied().unwrap_or(0.0),
        x_max: m.span.get(1).copied().unwrap_or(0.0),
        y_min: m.span.get(2).copied().unwrap_or(0.0),
        y_max: m.span.get(3).copied().unwrap_or(0.0),
        rows_total: m.rows_total,
        rows_counted: m.rows_counted,
        fraction: st.fraction,
        complete: st.complete,
        estimate_levels: st.estimate_levels,
        level_max: m.level_max,
        how: m.how,
        delta_base: m.delta_base,
        groups: m.groups,
        groups_read: m.groups_read,
        first_ms: m.first_ms,
        total_ms: m.total_ms,
        error: st.error,
        cached: st.cached,
        ..Default::default()
    })
}

/// A build's state as the protocol says it.
fn pyramid_of(st: crate::tiles::Status, z: Option<(f64, f64)>, t: Option<(f64, f64)>) -> Body {
    let m = st.meta;
    Body::HeatPyramid(v1::HeatPyramid {
        key: m.key,
        x0: m.x0,
        y0: m.y0,
        size: m.size,
        leaf_level: m.leaf_level,
        channels: m.channels,
        channel_names: m.channel_names,
        other_channel: m.other,
        has_z: z.is_some(),
        z_min: z.map_or(0.0, |z| z.0),
        z_max: z.map_or(0.0, |z| z.1),
        has_t: t.is_some(),
        t_min: t.map_or(0.0, |t| t.0),
        t_max: t.map_or(0.0, |t| t.1),
        rows_total: m.rows_total,
        rows_counted: m.rows_counted,
        fraction: st.fraction,
        complete: st.complete,
        estimate_levels: st.estimate_levels,
        level_max: m.level_max,
        how: m.how,
        delta_base: m.delta_base,
        groups: m.groups,
        groups_read: m.groups_read,
        first_ms: m.first_ms,
        total_ms: m.total_ms,
        error: st.error,
        cached: st.cached,
        split_column: m.split_column,
        split_ranges: m.split_ranges.iter().map(|r| v1::SplitRange { min: r[0], max: r[1] }).collect(),
        ..Default::default()
    })
}

/// What a caller from elsewhere may ask: the heat the host shares, by its key (`src/render/heatTiles/tileHeat.ts`),
/// while the session shows it (`shown`).
fn for_members(b: &Body, shown: Option<&[String]>) -> bool {
    let key = match b {
        Body::ReadHeatTiles(r) => &r.key,
        Body::HeatTileQuery(q) if q.dataset == 0 && q.files.is_empty() => &q.key,
        _ => return false,
    };
    !key.is_empty() && shown.is_none_or(|s| s.contains(key))
}

fn kind_of(b: &Body) -> &'static str {
    match b {
        Body::Hello(_) => "hello",
        Body::Echo(_) => "echo",
        Body::OpenDataset(_) => "open_dataset",
        Body::CloseDataset(_) => "close_dataset",
        Body::ReadColumns(_) => "read_columns",
        Body::ReadTable(_) => "read_table",
        Body::ScanCsv(_) => "scan_csv",
        Body::BuildChunks(_) => "build_chunks",
        Body::ReadChunk(_) => "read_chunk",
        Body::BuildDataset(_) => "build_dataset",
        Body::ReadDatasetColumns(_) => "read_dataset_columns",
        Body::BuildProgress(_) => "build_progress",
        Body::SetTeamMap(_) => "set_team_map",
        Body::DeriveColumns(_) => "derive_columns",
        Body::Query(_) => "query",
        Body::HeatTileQuery(_) => "heat_tile_query",
        Body::ReadHeatTiles(_) => "read_heat_tiles",
        Body::HitStoreAppend(_) => "hit_store_append",
        Body::HitStoreCount(_) => "hit_store_count",
        Body::HitStoreSelect(_) => "hit_store_select",
        Body::HitStoreRelease(_) => "hit_store_release",
        Body::Search(_) => "search",
        Body::SearchControl(_) => "search_control",
        _ => "other",
    }
}

/// A request this caller may not make.
#[derive(Debug)]
pub struct Denied(pub String);

impl std::fmt::Display for Denied {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "not allowed from here: {}", self.0)
    }
}

impl std::error::Error for Denied {}

/// `<name>.acmi`, `.zip.acmi`, `.txt.acmi` without the extension, as `acmiTableOf` titles it.
fn strip_acmi_ext(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    for ext in [".zip.acmi", ".txt.acmi", ".acmi"] {
        if lower.ends_with(ext) {
            return name[..name.len() - ext.len()].to_owned();
        }
    }
    name.to_owned()
}

/// A `DatasetMapping` as the build reads it.
fn mapping_of(m: &v1::DatasetMapping) -> crate::build::Mapping {
    let name = |s: &str| (!s.is_empty()).then(|| s.to_owned());
    let look = match m.look_mode.as_str() {
        "yawPitch" => crate::build::Look::YawPitch { yaw: name(&m.yaw), pitch: name(&m.pitch), degrees: m.degrees },
        "vector" => crate::build::Look::Vector { x: name(&m.dir_x), y: name(&m.dir_y), z: name(&m.dir_z) },
        _ => crate::build::Look::None,
    };
    crate::build::Mapping {
        x: name(&m.x),
        y: name(&m.y),
        z: name(&m.z),
        time: name(&m.time),
        time_unit: if m.time_unit.is_empty() { "seconds".into() } else { m.time_unit.clone() },
        look,
        person: name(&m.person),
        team: name(&m.team),
        session: name(&m.session),
        extra: m.extra.iter().map(|e| (e.name.clone(), e.numeric)).collect(),
        on_demand: m.on_demand.iter().map(|e| (e.name.clone(), e.numeric)).collect(),
        up_z: m.up_z,
        flip: [m.flip_x, m.flip_y, m.flip_z],
        scale: m.scale,
    }
}

/// A `ScanCsv` request as the scanner's plan.
fn csv_plan(r: &v1::ScanCsv) -> Result<crate::csv::CsvPlan> {
    let slot = |v: i32| (v >= 0).then_some(v as usize);
    let tests = |v: &[v1::CsvTest]| -> Vec<(usize, Clause)> { v.iter().filter_map(|t| Some((t.slot as usize, clause_of(t.clause.as_ref()?)?))).collect() };
    Ok(crate::csv::CsvPlan {
        delimiter: u8::try_from(r.delimiter).map_err(|_| Unsupported("a separator past one byte".into()))?,
        number_columns: r.number_columns.iter().map(|&c| c.max(0) as usize).collect(),
        wide_slot: slot(r.wide_slot),
        text_columns: r.text_columns.iter().map(|&c| c.max(0) as usize).collect(),
        axis_slots: [0, 1, 2].map(|k| r.axis_slots.get(k).and_then(|&v| slot(v))),
        number_tests: tests(&r.number_tests),
        text_tests: tests(&r.text_tests),
        stride: r.stride.max(1) as usize,
        has_header: true,
    })
}

fn built_file(f: &crate::build::FileResult) -> v1::BuiltFile {
    let fail = f.failure.clone().unwrap_or(crate::build::Failure { key: String::new(), params: vec![], text: String::new() });
    v1::BuiltFile {
        rows: f.rows as u64,
        rejected: f.rejected as u64,
        filtered: f.filtered.map(stats_of),
        failure_key: fail.key,
        failure_params: fail.params.into_iter().collect(),
        failure_text: fail.text,
        hints_json: f.hints.clone().unwrap_or_default(),
        time_absolute: f.time_absolute,
    }
}

/// The bytes of a request's payload buffer.
fn bytes_of<'a>(data: &'a [u8], b: Option<&v1::Buffer>, size: usize) -> Result<Option<&'a [u8]>> {
    let Some(b) = b else { return Ok(None) };
    let (at, len) = (b.offset as usize, b.length as usize);
    if at.checked_add(len).is_none_or(|end| end > data.len()) || len % size != 0 {
        bail!("a buffer past the request's payload");
    }
    Ok(Some(&data[at..at + len]))
}

fn f32s_of(data: &[u8], b: Option<&v1::Buffer>) -> Result<Option<Vec<f32>>> {
    Ok(bytes_of(data, b, 4)?.map(|v| v.chunks_exact(4).map(|w| f32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect()))
}

fn u32s_of(data: &[u8], b: Option<&v1::Buffer>) -> Result<Option<Vec<u32>>> {
    Ok(bytes_of(data, b, 4)?.map(|v| v.chunks_exact(4).map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect()))
}

fn f64s_of(data: &[u8], b: Option<&v1::Buffer>) -> Result<Vec<f64>> {
    Ok(bytes_of(data, b, 8)?.map(|v| v.chunks_exact(8).map(|w| f64::from_le_bytes(w.try_into().unwrap())).collect()).unwrap_or_default())
}

/// An `AppendBlock` and its payload as a block (`SourceBlock`).
fn block_of(r: &v1::AppendBlock, data: &[u8]) -> Result<crate::blocks::PageBlock> {
    use crate::blocks::BlockCol;
    let rows = r.rows as usize;
    let need = |v: Option<Vec<f32>>, what: &str| -> Result<Vec<f32>> {
        let v = v.unwrap_or_default();
        if v.len() < rows {
            bail!("{what}: {} values for {rows} rows", v.len());
        }
        Ok(v)
    };
    let ids = |b: &Option<v1::BlockIds>| -> Result<Option<(Vec<u32>, Vec<String>)>> {
        let Some(b) = b else { return Ok(None) };
        Ok(Some((u32s_of(data, b.ids.as_ref())?.unwrap_or_default(), b.labels.clone())))
    };
    let mut attrs = Vec::with_capacity(r.attrs.len());
    for a in &r.attrs {
        attrs.push((
            a.name.clone(),
            if a.numeric {
                BlockCol::Num(need(f32s_of(data, a.values.as_ref())?, &a.name)?)
            } else {
                BlockCol::Cat(u32s_of(data, a.values.as_ref())?.unwrap_or_default(), a.categories.clone())
            },
        ));
    }
    Ok(crate::blocks::PageBlock {
        rows,
        rejected: r.rejected as usize,
        filtered: None,
        time_absolute: r.time_absolute,
        x: need(f32s_of(data, r.x.as_ref())?, "x")?,
        y: need(f32s_of(data, r.y.as_ref())?, "y")?,
        z: need(f32s_of(data, r.z.as_ref())?, "z")?,
        time: r.time.as_ref().map(|t| f64s_of(data, Some(t))).transpose()?,
        yaw: f32s_of(data, r.yaw.as_ref())?,
        pitch: f32s_of(data, r.pitch.as_ref())?,
        person: ids(&r.person)?,
        team: ids(&r.team)?,
        session: ids(&r.session)?,
        attrs,
        source_name: r.source_name.clone(),
    })
}

fn dict_column(name: &str, d: Dict, out: &mut Payload) -> v1::ColumnData {
    let (labels, ids) = d.into_parts();
    v1::ColumnData { name: name.to_owned(), kind: ColumnKind::Dict as i32, values: Some(out.u32s(&ids)), labels }
}

fn stats_of(s: crate::filter::FilterStats) -> v1::FilterStats {
    v1::FilterStats { rows: s.rows, kept: s.kept, rows_skipped: s.rows_skipped, groups: s.groups, groups_skipped: s.groups_skipped }
}

fn clause_of(c: &v1::RowFilterClause) -> Option<Clause> {
    Some(match c.test.as_ref()? {
        v1::row_filter_clause::Test::Set(s) => Clause::Set { column: c.column.clone(), values: s.values.clone() },
        v1::row_filter_clause::Test::Range(r) => Clause::Range { column: c.column.clone(), min: r.min, max: r.max },
    })
}

fn clauses_of(v: &[v1::RowFilterClause]) -> Vec<Clause> {
    v.iter().filter_map(clause_of).collect()
}

fn error(code: ErrorCode, message: String) -> Body {
    Body::Error(v1::Error { code: code as i32, message })
}

fn reply(reply_to: u64, body: Body, payload: Payload) -> Vec<u8> {
    let env = v1::Envelope { protocol: PROTOCOL, reply_to, body: Some(body), ..Default::default() };
    frame(&env, &payload.bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_and_echo() {
        let core = Core::new();
        let req = |body| frame(&v1::Envelope { protocol: PROTOCOL, id: 5, body: Some(body), ..Default::default() }, &[]);
        let out = core.handle(&req(Body::Hello(v1::Hello { client: "test".into() })));
        let (env, _) = unframe(&out).unwrap();
        assert_eq!(env.reply_to, 5);
        assert!(matches!(env.body, Some(Body::HelloReply(_))));
        let out = core.handle(&req(Body::Echo(v1::Echo { payload_bytes: 1000 })));
        let (_, payload) = unframe(&out).unwrap();
        assert_eq!(payload.len(), 1000);
        let out = core.handle(&req(Body::ReadColumns(v1::ReadColumns { file: Some(v1::FileRef { source: Some(v1::file_ref::Source::Token("x".into())), member: String::new() }), ..Default::default() })));
        assert!(matches!(unframe(&out).unwrap().0.body, Some(Body::Error(_))));
    }

    #[test]
    fn heat_tiles_by_path_are_the_owners() {
        let core = Core::new();
        let req = |body| frame(&v1::Envelope { protocol: PROTOCOL, id: 9, body: Some(body), ..Default::default() }, &[]);
        let q = v1::HeatTileQuery {
            files: vec![v1::FileRef { source: Some(v1::file_ref::Source::Path("C:/secret.parquet".into())), member: String::new() }],
            x: "x".into(),
            y: "y".into(),
            ..Default::default()
        };
        let out = core.handle_as(&req(Body::HeatTileQuery(q)), Access::REMOTE);
        match unframe(&out).unwrap().0.body {
            Some(Body::Error(e)) => assert!(e.message.contains("not allowed"), "{}", e.message),
            other => panic!("{other:?}"),
        }
        let out = core.handle_as(&req(Body::ReadHeatTiles(v1::ReadHeatTiles { key: "k".into(), tiles: vec![0; 5000], budget_bytes: 0 })), Access::REMOTE);
        assert!(matches!(unframe(&out).unwrap().0.body, Some(Body::Error(_))));
        // A key not shared with the session: neither its state nor its tiles.
        let out = core.handle_as(&req(Body::ReadHeatTiles(v1::ReadHeatTiles { key: "k".into(), tiles: vec![0], budget_bytes: 0 })), Access::REMOTE);
        match unframe(&out).unwrap().0.body {
            Some(Body::Error(e)) => assert!(e.message.contains("not shared"), "{}", e.message),
            other => panic!("{other:?}"),
        }
        let out = core.handle_as(&req(Body::HeatTileQuery(v1::HeatTileQuery { key: "k".into(), ..Default::default() })), Access::REMOTE);
        assert!(matches!(unframe(&out).unwrap().0.body, Some(Body::Error(_))));
    }
}
