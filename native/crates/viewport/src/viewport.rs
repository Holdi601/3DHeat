//! The viewport in a window: a thread of its own that owns the renderer and the
//! surface, fed by messages from the app (frames from the page, the dataset,
//! the level, resizes, read-backs).
//!
//! The page drives it: each of the page's frames sends one packet, and the
//! thread draws whatever packets have come since its last present (each one's
//! heat pass in order, so accumulation is the page's), then presents once.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use heat3d_core::dataset::Dataset;
use parking_lot::Mutex;

use crate::loader::{self, PageChunk};
use crate::packet::{self, Packet};
use crate::renderer::{Captured, GpuChunk, Renderer};

type Reply<T> = Box<dyn FnOnce(T) + Send>;

/// A packet that came as a Tauri command (`viewport_frame`), through the window's UI thread.
pub const VIA_IPC: u8 = 0;
/// A packet that came over the viewport's own channel (the app's `frame_channel.rs`), off the UI thread.
pub const VIA_CHANNEL: u8 = 1;
/// Packets timed on their way at most, between two `Msg::Times` (a probe reads them).
const TRANSIT_MAX: usize = 50_000;

pub enum Msg {
    /// A frame packet (`framePacket.ts`); `took`: when the app took it from the page (`wall_ms`),
    /// `via`: by which way (`VIA_IPC`, `VIA_CHANNEL`).
    Packet { bytes: Vec<u8>, took: f64, via: u8 },
    Resize(u32, u32),
    /// A dataset the core built (rows straight from it), or none; `rows` all of them, `budget` GPU bytes for rows.
    CoreDataset {
        ds: Option<Arc<Dataset>>,
        budget: u64,
        /// The page's count of datasets, echoed in the snapshot (`dataGen`): a snapshot from
        /// before this one says nothing about its rows.
        gen: u32,
    },
    /// A load the page built: its chunks follow as `PageChunk`s.
    PageDataset {
        rows: u64,
        has_time: bool,
        budget: u64,
        gen: u32,
    },
    /// The page's GPU budget for rows changed: chunks still to come stop at it, and rows past it
    /// are given back (`Renderer::shrink_to`).
    Budget(u64),
    PageChunk(Vec<u8>),
    /// One chunk's rows of a filter column the page holds (a load the page built).
    PageColumn(Vec<u8>),
    /// One chunk's per-row data for the heat modes (`heatmodes::RowData`).
    Rows(Vec<u8>),
    /// The heat modes' per-row data the core built over every row of its dataset
    /// (`viewport_core_rows`): packed into the chunks' buffers off the render thread.
    CoreRows { kind: u32, gen: u32, ds: Arc<Dataset>, rows: Arc<heat3d_core::rowmodes::CoreRows>, line_box: [f32; 6] },
    /// A part of one of the page's level messages, for the level thread (`loader::Parts`, then
    /// `renderer::build_level`; `Renderer::level_ready` swaps it in).
    Level(Vec<u8>),
    /// Internal: a level message the level thread made ready.
    LevelReady(Box<crate::renderer::LevelReady>),
    /// Internal: the level thread is through with this message of the page (its id), made ready or not.
    LevelDone(u32),
    /// A mesh's ground edges, built off the render thread: mesh id, level token, edges.
    GroundWire(u32, u64, Vec<u32>),
    /// The picture once the page's packet `after` (its sequence number; 0: the next frame) is drawn.
    Capture(u32, Reply<Option<Captured>>),
    /// The heat field once the page's packet `after` (its sequence number) is drawn.
    ReadHeat(usize, u32, Reply<Option<Vec<f32>>>),
    /// The heat under a canvas pixel.
    Probe(f32, f32, Reply<Option<f32>>),
    /// A slice of a figure mesh (`Figures::mesh_slice`).
    Mesh(Vec<u8>),
    /// The glyph atlas (`Figures::set_atlas`).
    Glyphs(Vec<u8>),
    /// The World map's tiles and heat (`globe.rs`, `src/globe/native/globePacket.ts`).
    Globe(Vec<u8>),
    /// Internal: the globe's thread made a message ready.
    GlobeReady,
    /// The GPU tracks' store, a message at a time (`Tracks::message`).
    Tracks(Vec<u8>),
    /// The GPU tracks' keys the core built (`Tracks::core_keys`), for the store of that id.
    CoreTracks(u32, Arc<heat3d_core::tracks::TrackKeys>),
    Times(Reply<String>),
    /// The core's heat-tile store: the tiles a frame's `SECTION_HEAT_TILES` names are read there.
    TileStore(Arc<heat3d_core::tiles::TileStore>),
    /// The core's heat-brick store: the cloud from an octree is laid from it (`renderer/world_heat.rs`).
    BrickStore(Arc<heat3d_core::bricks::BrickStore>),
    Hide(bool),
    /// Present in step with the page (`sync.rs`): the words it reads, in shared memory; none: present
    /// as drawn again (a page that draws its labels in the viewport, after one that held pictures).
    Sync(Option<Arc<dyn heat3d_core::dataset::SharedMemory>>),
    /// The page names a held picture with no packet to carry it (`sync.rs`).
    Show(u32),
    /// A session member's view for the video fallback (`video.rs`): drawn at up to `fps`, frames to `sink`.
    VideoOpen { id: u64, cam: crate::MemberCamera, seq: u32, sent_ms: f64, fps: u32, sink: crate::VideoSink },
    VideoCamera { id: u64, cam: crate::MemberCamera, seq: u32, sent_ms: f64 },
    VideoFps(u64, u32),
    VideoClose(u64),
    /// Test hook (the app's `viewport_test_lose`, only with `HEAT3D_VIEWPORT_TEST=1`): "device"
    /// destroys the GPU device as a driver reset would lose it, "panic" panics the thread.
    TestLose(String),
    Stop,
    // Internal: from the loader threads.
    Chunk(u64, GpuChunk),
    Column(u64, usize, String, Option<wgpu::Buffer>),
    Dropped(u64, u64),
    RowBuffer { kind: u32, seq: u64, chunk: usize, buf: wgpu::Buffer },
    RowsDone,
}

/// What the page reads back after each frame, without a round trip to the thread.
#[derive(Default, Clone)]
pub struct Snapshot {
    pub json: String,
    /// The host's present intervals (p50, p99, max ms) while members' views are drawn (`video.rs`).
    pub host_frames: Option<(f32, f32, f32)>,
    /// No room for another member's view (`video.rs`: the fewest views at the smallest pictures still make the host late).
    pub video_saturated: bool,
    /// The viewport can no longer draw, and why (`mark_lost`).
    pub lost: Option<String>,
}

/// The viewport stopped for good (its GPU device lost, its thread panicked or gone): said once in
/// the log and from then on as the whole snapshot (`{"lost": why}`), which the page reads as the
/// sign to hand everything to its web engine (`NativeRenderer.lost`).
pub fn mark_lost(snap: &Mutex<Snapshot>, why: &str) {
    let mut s = snap.lock();
    // The first reason stands, except the bare "stopped" a send saw while a panic was unwinding.
    if s.lost.as_deref().is_some_and(|w| w != THREAD_STOPPED) {
        return;
    }
    crate::note(&format!("viewport: stopped drawing: {why}"));
    s.json = format!("{{\"lost\":{why:?}}}");
    s.lost = Some(why.to_owned());
}

/// Why, when a message found the thread gone (`Viewport::send`).
const THREAD_STOPPED: &str = "the viewport thread stopped";

/// What to do about a surface that did not give a picture (`SurfaceTrouble::failed`).
#[derive(Debug, PartialEq, Eq)]
pub enum SurfaceStep {
    /// Set the surface up again.
    Configure,
    /// Not yet: the last set-up was a moment ago.
    Wait,
    /// Failing for too long: the viewport is lost (`mark_lost`), the web engine takes over.
    GiveUp,
}

/// A run of surface failures (Validation, Lost, Outdated): set up again at once, then every
/// `RETRY` while it lasts, and given up after `GIVE_UP`, so a broken surface never freezes the
/// picture for good (FB12-R1).
#[derive(Default)]
pub struct SurfaceTrouble {
    since: Option<std::time::Instant>,
    last_configure: Option<std::time::Instant>,
}

impl SurfaceTrouble {
    pub const RETRY: Duration = Duration::from_millis(250);
    pub const GIVE_UP: Duration = Duration::from_secs(8);

    pub fn ok(&mut self) {
        self.since = None;
        self.last_configure = None;
    }

    pub fn failing(&self) -> bool {
        self.since.is_some()
    }

    pub fn failed(&mut self, now: std::time::Instant) -> SurfaceStep {
        let since = *self.since.get_or_insert(now);
        if now.duration_since(since) >= Self::GIVE_UP {
            return SurfaceStep::GiveUp;
        }
        if self.last_configure.is_some_and(|t| now.duration_since(t) < Self::RETRY) {
            return SurfaceStep::Wait;
        }
        self.last_configure = Some(now);
        SurfaceStep::Configure
    }
}

/// How long `Drop` waits for the thread to end: a thread stuck in the GPU driver is left behind
/// rather than holding the caller (the app's UI thread on `viewport_stop`) for good.
const STOP_WAIT: Duration = Duration::from_secs(3);

/// What a panic said, for `mark_lost`.
use crate::failures::panic_text;

/// The level thread: a level's parts put together, parsed and made into buffers, in order. A part
/// whose build panics ends only that level; the thread goes on with the next.
fn spawn_level_thread(r: &Renderer, tx: &Sender<Msg>) -> Sender<Vec<u8>> {
    let (ltx, lrx) = std::sync::mpsc::channel::<Vec<u8>>();
    let (device, queue) = r.level_maker();
    let back = tx.clone();
    let spawned = std::thread::Builder::new().name("viewport level".into()).spawn(move || {
        // Below the render thread, as its helpers (`occlusion::level_pool`).
        if std::env::var("HEAT3D_LEVEL_POOL").as_deref() != Ok("normal") {
            crate::occlusion::lower_this_thread();
        }
        let mut parts = loader::Parts::default();
        for part in lrx {
            let id = part.first_chunk::<4>().map(|b| u32::from_le_bytes(*b));
            parts.only(&part);
            let built = crate::guard_panic("viewport: level build", || match parts.take(&part) {
                Ok(None) => None,
                Ok(Some(b)) => match crate::renderer::build_level(&device, &queue, b) {
                    Ok(ready) => Some(ready),
                    Err(e) => {
                        crate::report_error("viewport: a level did not build", &format!("{e:#}"));
                        None
                    }
                },
                Err(e) => {
                    crate::report_error("viewport: a level's parts did not fit together", &format!("{e:#}"));
                    None
                }
            });
            match built {
                Some(Some(ready)) => {
                    if back.send(Msg::LevelReady(Box::new(ready))).is_err() {
                        break;
                    }
                }
                Some(None) => {}
                // Panicked half way: the parts gathered so far are of a level that will not come.
                None => parts = loader::Parts::default(),
            }
            // Said after what it made, so a snapshot that names it has it in place. Not while more of it is to come.
            if let Some(id) = id.filter(|&id| !parts.waits_for(id)) {
                if back.send(Msg::LevelDone(id)).is_err() {
                    break;
                }
            }
        }
    });
    if let Err(e) = spawned {
        crate::report_error("viewport: the level thread did not start", &format!("{e}"));
    }
    ltx
}

pub struct Viewport {
    tx: Sender<Msg>,
    thread: Option<JoinHandle<()>>,
    pub snapshot: Arc<Mutex<Snapshot>>,
    pub info: String,
}

/// How a surface for the window is made on an instance (called per backend tried).
pub type MakeSurface = Box<dyn Fn(&wgpu::Instance) -> anyhow::Result<wgpu::Surface<'static>> + Send>;

/// Backends in the order tried: `WGPU_BACKEND` when set, else DX12 then Vulkan on Windows, Vulkan
/// elsewhere. DX12 first on Windows since 2026-11-28: its presents were steadier at 10M rows (p99
/// 19.2 vs 23.4 ms), and at 200M rows (2.4 GB of rows on an RTX 5080) Vulkan lost its device at the
/// first heat frame on every run while DX12 drew them (presents p99 22 ms). That loss was wgpu's
/// acquire on Windows taking a slow GPU for a lost device, fixed by `Renderer::catch_up`.
/// Measured again 2026-12-14 (RTX 5080, 60 Hz, heat 3D at 100/120/150M rows, a busy PC): Vulkan's
/// presents p99 19.4/20.6/20.4 ms, DX12's 20.4/19.5/19.0; presents over 19.2 ms in orbit + pan
/// Vulkan 11/28/43, DX12 38/20/9 - the same spread, the PC's load moving it more than the backend.
/// Under DX12 the screen showed a new picture at every refresh but 0 to 2 in about 500
/// (`shown.rs`), which Vulkan cannot tell. DX12 stays first: Vulkan is not steadier.
fn backends() -> Vec<wgpu::Backends> {
    if let Some(b) = wgpu::Backends::from_env().filter(|b| !b.is_empty()) {
        return vec![b];
    }
    if cfg!(windows) { vec![wgpu::Backends::DX12, wgpu::Backends::VULKAN] } else { vec![wgpu::Backends::VULKAN] }
}

/// Percent of the card's memory budget (the OS's, for this process) past which a new buffer or
/// texture is refused with an out-of-memory error, which the viewport handles (the chunk left out,
/// the sums or the world grid not made, "card memory full" said), instead of the driver failing a
/// later submit and losing the device (capacity benchmark 2026-12-13: 700M rows, then bars, lost
/// the device with "Out of memory"). `HEAT3D_VRAM_CREATE_PCT` sets it (1 to 100; a low value makes
/// a full card on any load: the regression probe's way to reach it).
pub const VRAM_CREATE_PCT: u8 = 92;

/// The memory thresholds the instance is made with (`VRAM_CREATE_PCT`); no device loss by budget.
pub fn memory_thresholds() -> wgpu::MemoryBudgetThresholds {
    let pct = std::env::var("HEAT3D_VRAM_CREATE_PCT").ok().and_then(|v| v.trim().parse::<u8>().ok()).filter(|p| (1..=100).contains(p)).unwrap_or(VRAM_CREATE_PCT);
    wgpu::MemoryBudgetThresholds { for_resource_creation: Some(pct), for_device_loss: None }
}

/// An adapter for `surface` (or none), in the order `backends` gives.
pub fn adapter(make: Option<&MakeSurface>) -> anyhow::Result<(wgpu::Instance, wgpu::Adapter, Option<wgpu::Surface<'static>>)> {
    let mut last = anyhow::anyhow!("no GPU adapter");
    // D3D12's breadcrumbs, asked for (`HEAT3D_DRED=1`): which pass a hang was in (`dred.rs`). Before
    // the adapters are listed: wgpu makes each one's D3D12 device then.
    crate::dred::enable();
    for b in backends() {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: b,
            memory_budget_thresholds: memory_thresholds(),
            ..wgpu::InstanceDescriptor::new_without_display_handle_from_env()
        });
        let surface = match make.map(|m| m(&instance)) {
            Some(Ok(s)) => Some(s),
            Some(Err(e)) => {
                last = e;
                continue;
            }
            None => None,
        };
        match pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: surface.as_ref(),
            // `HEAT3D_SOFTWARE_ADAPTER=1`: the processor draws (Windows' WARP, lavapipe) - the GPU tests
            // on a PC whose card is busy with something else.
            force_fallback_adapter: std::env::var("HEAT3D_SOFTWARE_ADAPTER").is_ok_and(|v| v == "1"),
            // The card's own limits, not rounded down to a bucket: one binding per chunk wants all of it.
            apply_limit_buckets: false,
        })) {
            Ok(a) => return Ok((instance, a, surface)),
            Err(e) => last = e.into(),
        }
    }
    Err(last)
}

impl Viewport {
    pub fn start(make: MakeSurface, size: (u32, u32)) -> anyhow::Result<Self> {
        let (tx, rx) = channel::<Msg>();
        let snapshot = Arc::new(Mutex::new(Snapshot::default()));
        let (ready_tx, ready_rx) = channel::<anyhow::Result<String>>();
        let snap = snapshot.clone();
        let self_tx = tx.clone();
        let thread = std::thread::Builder::new().name("viewport".into()).spawn(move || {
            let (_instance, adapter, surface) = match adapter(Some(&make)) {
                Ok(x) => x,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            let surface = surface.expect("a surface");
            let caps = surface.get_capabilities(&adapter);
            let format = caps.formats.iter().copied().find(|f| !f.is_srgb()).unwrap_or(caps.formats[0]);
            let renderer = match Renderer::new(&adapter, format) {
                Ok(r) => r,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            // Premultiplied alpha where the compositor offers it (a Wayland subsurface); opaque otherwise.
            let alpha = caps.alpha_modes.first().copied().unwrap_or(wgpu::CompositeAlphaMode::Auto);
            let config = wgpu::SurfaceConfiguration {
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                format,
                width: size.0.max(1),
                height: size.1.max(1),
                // Mailbox where offered: each of the page's frames is presented as it comes and the
                // compositor shows the newest at its refresh, so the page's clock paces the view
                // and nothing waits on a vsync of its own. Fifo otherwise (a present every refresh,
                // see `run`). `HEAT3D_VIEWPORT_PRESENT` = fifo | immediate and
                // `HEAT3D_VIEWPORT_LATENCY` = frames queued, for measuring the alternatives.
                present_mode: match std::env::var("HEAT3D_VIEWPORT_PRESENT").as_deref() {
                    Ok("fifo") => wgpu::PresentMode::Fifo,
                    Ok("immediate") if caps.present_modes.contains(&wgpu::PresentMode::Immediate) => wgpu::PresentMode::Immediate,
                    _ if caps.present_modes.contains(&wgpu::PresentMode::Mailbox) => wgpu::PresentMode::Mailbox,
                    _ => wgpu::PresentMode::Fifo,
                },
                desired_maximum_frame_latency: std::env::var("HEAT3D_VIEWPORT_LATENCY").ok().and_then(|v| v.parse().ok()).unwrap_or(2),
                alpha_mode: alpha,
                color_space: wgpu::SurfaceColorSpace::Auto,
                view_formats: vec![],
            };
            surface.configure(&renderer.device, &config);
            // The card's limits ride along, so the page sizes its tables and buffers by them (`gpuLimits`).
            let l = renderer.device.limits();
            let info = format!(
                "{} ({:?}, {:?}, heat {}, texture {}, buffer {}{})",
                renderer.info.name,
                renderer.info.backend,
                format,
                if renderer.heat_precision_f32() { "f32" } else { "f16" },
                l.max_texture_dimension_2d,
                l.max_buffer_size.min(l.max_storage_buffer_binding_size as u64),
                // Figures' atlases may come compressed (`nativeRenderer.ts` `skins`).
                if renderer.device.features().contains(wgpu::Features::TEXTURE_COMPRESSION_BC) { ", bc7" } else { "" }
            );
            let _ = ready_tx.send(Ok(info));
            // A panic in a frame stops the viewport, not the app: the page's web engine takes over.
            let snap2 = snap.clone();
            if let Err(p) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || run(renderer, surface, config, rx, self_tx, snap))) {
                mark_lost(&snap2, &format!("the viewport thread panicked: {}", panic_text(p.as_ref())));
            }
        })?;
        let info = ready_rx.recv().map_err(|_| anyhow::anyhow!("the viewport thread stopped"))??;
        Ok(Self { tx, thread: Some(thread), snapshot, info })
    }

    pub fn send(&self, m: Msg) {
        if self.tx.send(m).is_err() {
            mark_lost(&self.snapshot, THREAD_STOPPED);
        }
    }
}

impl Viewport {
    /// Whether it can no longer draw (`mark_lost`): a new one is made in its place on the next start.
    pub fn is_lost(&self) -> bool {
        self.snapshot.lock().lost.is_some()
    }
}

impl Drop for Viewport {
    fn drop(&mut self) {
        let _ = self.tx.send(Msg::Stop);
        if let Some(t) = self.thread.take() {
            let until = std::time::Instant::now() + STOP_WAIT;
            while !t.is_finished() && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
            if t.is_finished() {
                let _ = t.join();
            } else {
                // FB12-R1: joined for good, a thread stuck in the driver froze the whole window with it.
                crate::note("viewport: the thread did not end in time; left behind");
            }
        }
    }
}

struct Data {
    generation: Arc<AtomicU64>,
    core: Option<Arc<Dataset>>,
    fetching: Arc<AtomicBool>,
    /// The page's dataset count (`Msg::CoreDataset::gen`).
    page_gen: u32,
    /// Chunks and filter columns the page sends in parts (`loader::Parts`).
    chunk_parts: loader::Parts,
    column_parts: loader::Parts,
    /// The rows' GPU budget, read by the chunk uploader as it goes (`Msg::Budget`).
    budget: Arc<AtomicU64>,
}

fn run(mut r: Renderer, surface: wgpu::Surface<'static>, mut config: wgpu::SurfaceConfiguration, rx: Receiver<Msg>, tx: Sender<Msg>, snap: Arc<Mutex<Snapshot>>) {
    let fifo = config.present_mode == wgpu::PresentMode::Fifo;
    let mut data = Data { generation: Arc::new(AtomicU64::new(0)), core: None, fetching: Arc::new(AtomicBool::new(false)), page_gen: 0, chunk_parts: Default::default(), column_parts: Default::default(), budget: Arc::new(AtomicU64::new(u64::MAX)) };
    // A full-page view covers the stage (`Msg::Hide`): nothing drawn or presented. The packets
    // meanwhile are kept from the last one with a frame on (`held`; the earlier ones' tables taken
    // as they are let go) and drawn once it shows again; a read-back asked meanwhile is drawn for
    // offscreen.
    let mut hidden = false;
    // The level thread (`Msg::Level`), started with the first level message.
    let mut level_thread: Option<std::sync::mpsc::Sender<Vec<u8>>> = None;
    // The last of the page's level messages it is through with (`levelDone` in the snapshot).
    let mut level_done: Option<u32> = None;
    let mut held: Vec<Packet> = Vec::new();
    let mut dirty = true;
    // While the page sends frames, a present every display refresh (Fifo paces it): a refresh no
    // packet reached shows the last picture again rather than skipping, so the display's cadence
    // is the viewport's and not the beat between the page's clock and the display's.
    let mut active_until = std::time::Instant::now();
    // Where a frame goes that the surface does not take this time (`CurrentSurfaceTexture::Occluded`).
    let mut offscreen: Option<(wgpu::Texture, wgpu::TextureView, (u32, u32))> = None;
    // Time waited for messages since the last present, and per present (`Msg::Times`).
    let mut idle = 0f32;
    let mut idles: Vec<f32> = Vec::new();
    // Session members' views for the video fallback, drawn between the host's frames.
    let mut videos = crate::video::Videos::default();
    // When the page last sent frames (any present mode): while it does, members' views are drawn
    // only right after a host frame, as the governor allows, never on their own clock.
    let mut page_drawing_until = std::time::Instant::now();
    // A lost device draws nothing more and reads nothing back (each call would only log an error):
    // the thread ends, and the snapshot says why.
    let lost = |r: &Renderer| {
        r.lost
            .lock()
            .clone()
            .map(|why| {
                // Once: whose commands hung the card, and where (`dred.rs`).
                if snap.lock().lost.is_none() {
                    if let Some(d) = crate::dred::report(&r.device) {
                        crate::note(&format!("viewport: device lost: {d}"));
                    }
                }
                mark_lost(&snap, &why)
            })
            .is_some()
    };
    let mut surface_trouble = SurfaceTrouble::default();
    // In step with the page (`Msg::Sync`, mailbox only): drawn pictures held until it names them,
    // and the packets that come meanwhile kept for the next picture.
    let mut sync: Option<crate::sync::PresentSync> = None;
    let mut queued: Vec<Packet> = Vec::new();
    // The viewport's own clock (`clock.rs`): with the page's frame late and the camera moving, the
    // last scene drawn again with the camera carried on, so a slow page frame never holds the view.
    let mut clock = crate::clock::Clock::new();
    // Each page frame presented on the page's beat (`pace.rs`).
    let mut pacer = crate::pace::Pacer::new();
    // The trails kept between packets (`trailkeep.rs`): every packet's section applied in order as it arrives.
    let mut kept_trails = crate::trailkeep::KeptTrails::default();
    // Each packet's way here, for `Msg::Times`: its number, when the app took it, when this thread
    // did (wall ms), and the way it came. A packet held on the way shows as a gap between the two,
    // or before the first (the page keeps when it sent each one).
    let mut transit: Vec<[f64; 5]> = Vec::new();
    // Each present's own way (`Msg::Times` `steps`): when its batch woke the thread, the messages'
    // time (decoding the packets in it), the image's acquire, the encode, the present call (ms), the
    // frames drawn, whether it was the viewport's own picture, and its wait for its beat (`pace.rs`).
    // What a long present spent its time on.
    let mut steps: Vec<[f32; 9]> = Vec::new();
    // What the screen showed of the presents (`shown.rs`, DX12): read after each present.
    let mut shown = crate::shown::Shown::default();
    let mut woke = 0f64;
    let mut msgs_ms = 0f32;
    let mut decode_ms = 0f32;
    loop {
        if lost(&r) {
            return;
        }
        let active = !hidden && std::time::Instant::now() < active_until;
        let page_drawing = std::time::Instant::now() < page_drawing_until;
        let first = if active {
            match rx.try_recv() {
                Ok(m) => Some(m),
                Err(std::sync::mpsc::TryRecvError::Empty) => None,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => return,
            }
        } else {
            // A read-back on its way (a video render's picture, a heat read) is handed over at the
            // next poll: polled again within a couple of milliseconds rather than at the next packet.
            // Members' views (the video fallback) wake it when one is due, unless the page draws.
            let wait = if r.readbacks_pending() {
                Duration::from_millis(2)
            } else if page_drawing {
                Duration::from_millis(50)
            } else {
                videos.wait().unwrap_or(Duration::from_millis(50)).min(Duration::from_millis(50))
            };
            let wait = sync.as_ref().and_then(|s| s.wait_hint()).map_or(wait, |h| wait.min(h));
            // Woken when a picture of the viewport's own clock is due.
            let wait = match clock.due(r.last_present()) {
                Some(due) if !hidden && sync.is_none() => wait.min(due.saturating_duration_since(std::time::Instant::now())),
                _ => wait,
            };
            let t = std::time::Instant::now();
            let got = rx.recv_timeout(wait);
            idle += t.elapsed().as_secs_f32() * 1e3;
            match got {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        };
        let got_any = first.is_some();
        let t_msgs = std::time::Instant::now();
        if got_any && woke == 0.0 {
            woke = crate::wall_ms();
        }
        let mut packets: Vec<Packet> = Vec::new();
        let mut want_capture = false;
        for m in first.into_iter().chain(rx.try_iter()) {
            match m {
                Msg::Stop => return,
                Msg::Packet { bytes, took, via } => match {
                    let t = std::time::Instant::now();
                    let d = packet::decode(&bytes);
                    decode_ms += t.elapsed().as_secs_f32() * 1e3;
                    d
                } {
                    Ok(mut p) => {
                        if let Some(m) = p.kept_trails.take() {
                            kept_trails.apply(&m, &mut p.trails);
                        }
                        if let Some(m) = p.sample_blocks.take() {
                            p.samples = r.keep_samples(m);
                        }
                        if transit.len() < TRANSIT_MAX {
                            // and the page's clock of its frame (`F_FRAME_TIME`; -1: no frame): how long after its
                            // frame began the page sent it.
                            let ft = p.frame.as_ref().filter(|f| f.len() > crate::generated::F_FRAME_TIME).map_or(-1.0, |f| f[crate::generated::F_FRAME_TIME] as f64);
                            transit.push([p.seq as f64, took, crate::wall_ms(), via as f64, ft]);
                        }
                        if let (Some(s), Some(seq)) = (sync.as_mut(), p.show) {
                            s.name(seq);
                        }
                        clock.seen(&p, std::time::Instant::now());
                        if let Some(f) = p.frame.as_ref().filter(|f| f.len() > crate::generated::F_FRAME_TIME) {
                            pacer.seen(f[crate::generated::F_FRAME_TIME] as f64, std::time::Instant::now());
                        }
                        packets.push(p)
                    }
                    Err(e) => crate::report_error("viewport: a frame packet did not decode", &format!("{e:#}")),
                },
                Msg::Resize(w, h) => {
                    if w > 0 && h > 0 && (w, h) != (config.width, config.height) {
                        // The held picture goes first: the surface cannot be set up again around it.
                        if sync.as_mut().is_some_and(|s| s.present_now(&r.queue)) {
                            r.presented();
                        }
                        config.width = w;
                        config.height = h;
                        surface.configure(&r.device, &config);
                        dirty = true;
                    }
                }
                Msg::Hide(h) => {
                    if h && sync.as_mut().is_some_and(|s| s.present_now(&r.queue)) {
                        r.presented();
                    }
                    if h != hidden {
                        let mut s = snap.lock();
                        if s.lost.is_none() {
                            s.json = s.json.replacen(&format!("\"hidden\":{hidden}"), &format!("\"hidden\":{h}"), 1);
                        }
                    }
                    hidden = h;
                    dirty = true;
                }
                Msg::CoreDataset { ds, budget, gen: page_gen } => {
                    crate::trace(|| format!("core dataset ({} chunks)", ds.as_ref().map_or(0, |d| d.chunks.len())));
                    data.page_gen = page_gen;
                    let gen = data.generation.fetch_add(1, Ordering::SeqCst) + 1;
                    r.clear_dataset(ds.as_ref().is_some_and(|d| loader::has_times(d)));
                    data.core = ds.clone();
                    data.budget.store(budget, Ordering::SeqCst);
                    r.card_budget = budget;
                    // The last load's units held while this one's come, where the card has room beside its rows.
                    let planned = ds.as_ref().map_or(0, |d| d.chunks.iter().map(|c| c.rows as u64).sum::<u64>() * if loader::has_times(d) { 12 } else { 8 });
                    let hold = r.hold_room(planned);
                    r.tracks.clear(hold);
                    if let Some(ds) = ds {
                        let (device, queue, tx, g, budget) = (r.device.clone(), r.queue.clone(), tx.clone(), data.generation.clone(), data.budget.clone());
                        std::thread::Builder::new()
                            .name("viewport chunks".into())
                            .spawn(move || {
                                let mut used = 0u64;
                                let mut dropped = 0u64;
                                // The card refused a chunk (out of memory): the rest stay off it too.
                                let mut full = false;
                                for i in 0..ds.chunks.len() {
                                    if g.load(Ordering::SeqCst) != gen {
                                        return;
                                    }
                                    let rows = ds.chunks[i].rows as u64;
                                    let bytes = rows * if loader::has_times(&ds) { 12 } else { 8 };
                                    if full || used + bytes > budget.load(Ordering::SeqCst) {
                                        dropped += rows;
                                        continue;
                                    }
                                    // A chunk whose upload panics is left out like one that failed; the rest still come.
                                    match crate::guard_panic("viewport: chunk upload", || loader::upload_chunk(&device, &ds, i)) {
                                        Some(Ok(c)) => {
                                            used += bytes;
                                            // The chunk's copy to the card in this thread's own submit, waited for
                                            // before the next chunk is packed: its staging (as big as the chunk) is
                                            // freed at once instead of piling up until a frame's submit takes every
                                            // waiting copy along (host RAM a row at the load's peak, and frames
                                            // carrying hundreds of megabytes of copies).
                                            queue.submit(std::iter::empty());
                                            crate::stage::wait_for_queue(&device, &queue);
                                            let _ = tx.send(Msg::Chunk(gen, c));
                                        }
                                        Some(Err(e)) if e.downcast_ref::<loader::CardFull>().is_some() => {
                                            crate::report_memory("viewport: the graphics card's memory is full; the rows after it stay off the card", &format!("chunk {i} of {}: {e:#}", ds.chunks.len()));
                                            full = true;
                                            dropped += rows;
                                        }
                                        Some(Err(e)) => {
                                            crate::report_error("viewport: a chunk did not upload", &format!("chunk {i}: {e:#}"));
                                            dropped += rows;
                                        }
                                        None => dropped += rows,
                                    }
                                }
                                let _ = tx.send(Msg::Dropped(gen, dropped));
                            })
                            .ok();
                    }
                    dirty = true;
                }
                Msg::PageDataset { rows, has_time, gen, budget } => {
                    crate::trace(|| "page dataset".into());
                    data.page_gen = gen;
                    data.budget.store(budget, Ordering::SeqCst);
                    r.card_budget = budget;
                    data.generation.fetch_add(1, Ordering::SeqCst);
                    data.core = None;
                    data.chunk_parts.clear();
                    data.column_parts.clear();
                    r.clear_dataset(has_time);
                    let hold = r.hold_room(rows * if has_time { 12 } else { 8 });
                    r.tracks.clear(hold);
                    dirty = true;
                }
                Msg::PageChunk(part) => match data.chunk_parts.take(&part).and_then(|m| m.map(|b| PageChunk::parse(&b)).transpose()) {
                    Ok(None) => {}
                    Ok(Some(c)) => {
                        if let Some(c) = c.upload(&r.device) {
                            r.add_chunk(c);
                        }
                    }
                    Err(e) => crate::report_error("viewport: a page chunk did not read", &format!("{e:#}")),
                },
                Msg::Rows(bytes) => match {
                    // Counted whatever they hold: the page waits until every one it sent is taken.
                    r.modes.taken += 1;
                    crate::heatmodes::RowData::parse(&bytes)
                } {
                    // Rows of an older dataset say nothing about this one's.
                    Ok(rows) if rows.gen == data.page_gen => {
                        r.modes.put(&r.device, &r.queue, rows);
                        dirty = true;
                    }
                    Ok(_) => {}
                    Err(e) => crate::report_error("viewport: per-row data did not read", &format!("{e:#}")),
                },
                Msg::CoreRows { kind, gen, ds, rows, line_box } => {
                    crate::trace(|| format!("core rows kind {kind}"));
                    // Rows of an older dataset (or another one) say nothing about this one's: counted at once.
                    if gen != data.page_gen || !data.core.as_ref().is_some_and(|c| Arc::ptr_eq(c, &ds)) {
                        r.modes.taken += 1;
                        continue;
                    }
                    let seq = r.modes.drop_kind(kind);
                    if kind == crate::heatmodes::ROW_LINES {
                        r.modes.line_box = line_box;
                    }
                    let (device, tx, seqs) = (r.device.clone(), tx.clone(), r.modes.seq.clone());
                    let spawned = std::thread::Builder::new().name("viewport core rows".into()).spawn(move || {
                        // Done however it ends (a panic too): the page waits until every message it sent is taken.
                        let done_tx = tx.clone();
                        let _done = crate::Finally::new(move || {
                            let _ = done_tx.send(Msg::RowsDone);
                        });
                        crate::heatmodes::core_rows(&device, &ds, &rows, kind, seq, &seqs, |chunk, buf| tx.send(Msg::RowBuffer { kind, seq, chunk, buf }).is_ok());
                    });
                    if spawned.is_err() {
                        r.modes.taken += 1;
                    }
                    dirty = true;
                }
                Msg::RowBuffer { kind, seq, chunk, buf } => {
                    r.modes.install(kind, seq, chunk, buf);
                    dirty = true;
                }
                Msg::RowsDone => {
                    r.modes.taken += 1;
                    dirty = true;
                }
                Msg::PageColumn(part) => match data.column_parts.take(&part).and_then(|m| m.map(|b| loader::page_column(&r.device, &b)).transpose()) {
                    Ok(None) => {}
                    Ok(Some((chunk, name, Some(buf)))) => {
                        r.add_column(chunk, name, buf);
                        r.columns_settled();
                        // Composited again so the counters (filtersPending) follow.
                        dirty = true;
                    }
                    Ok(Some((chunk, name, None))) => {
                        r.column_failed(chunk, &name);
                        dirty = true;
                    }
                    Err(e) => crate::report_error("viewport: a page column did not read", &format!("{e:#}")),
                },
                Msg::Chunk(gen, c) => {
                    if gen == data.generation.load(Ordering::SeqCst) {
                        r.add_chunk(c);
                        dirty = true;
                    }
                }
                Msg::Budget(bytes) => {
                    crate::trace(|| format!("budget {bytes}"));
                    data.budget.store(bytes, Ordering::SeqCst);
                    r.card_budget = bytes;
                    if r.shrink_to(bytes) {
                        dirty = true;
                    }
                }
                Msg::Dropped(gen, n) => {
                    if gen == data.generation.load(Ordering::SeqCst) {
                        // Added: rows given back to a lower budget meanwhile are counted already.
                        r.dropped_rows += n;
                    }
                }
                Msg::Column(gen, chunk, name, buf) => {
                    if gen == data.generation.load(Ordering::SeqCst) {
                        match buf {
                            Some(b) => r.add_column(chunk, name, b),
                            None => r.column_failed(chunk, &name),
                        }
                        r.columns_settled();
                        dirty = true;
                    }
                }
                Msg::Level(part) => {
                    // Put together, parsed and made into buffers on the level thread, in order. A level whose
                    // build panics ends only that level (`guard_panic`); a thread gone all the same is made anew.
                    let mut part = Some(part);
                    for _ in 0..2 {
                        let maker = level_thread.get_or_insert_with(|| spawn_level_thread(&r, &tx));
                        match maker.send(part.take().unwrap_or_default()) {
                            Ok(()) => break,
                            Err(std::sync::mpsc::SendError(back)) => {
                                crate::report_error("viewport: the level thread had stopped", "made again");
                                level_thread = None;
                                part = Some(back);
                            }
                        }
                    }
                }
                Msg::LevelReady(ready) => {
                    if std::env::var("HEAT3D_VIEWPORT_PROFILE").is_ok_and(|v| v == "1") {
                        crate::note("viewport: level part ready");
                    }
                    if let Err(e) = r.level_ready(*ready) {
                        crate::report_error("viewport: a level did not go on the card", &format!("{e:#}"));
                    }
                    dirty = true;
                }
                Msg::LevelDone(id) => {
                    level_done = Some(id);
                    // For the snapshot after the frame: the page draws the scene again once it reads this.
                    dirty = true;
                }
                Msg::GroundWire(id, token, edges) => {
                    r.set_ground_wire(id, token, &edges);
                    dirty = true;
                }
                Msg::Capture(after, reply) => {
                    r.request_capture_after(after, reply);
                    want_capture = true;
                }
                Msg::ReadHeat(max, after, reply) => {
                    r.request_heat_after(max, after, reply);
                    dirty = true;
                    want_capture = true;
                }
                Msg::Glyphs(bytes) => {
                    if let Err(e) = r.figures.set_atlas(&r.device, &r.queue, &bytes) {
                        crate::report_error("viewport: the label glyphs did not read", &format!("{e:#}"));
                    }
                }
                Msg::Globe(bytes) => {
                    let tx = tx.clone();
                    r.globe_message(bytes, move || {
                        let _ = tx.send(Msg::GlobeReady);
                    });
                }
                Msg::GlobeReady => dirty |= r.globe_ready(),
                Msg::Tracks(bytes) => {
                    let hold = r.hold_room(r.gpu_bytes + r.modes.bytes);
                    if let Err(e) = r.tracks.message(&r.device, &r.queue, &bytes, hold) {
                        crate::report_error("viewport: a tracks message did not read", &format!("{e:#}"));
                    }
                    dirty = true;
                }
                Msg::CoreTracks(id, keys) => r.tracks.core_keys(id, keys),
                Msg::Mesh(bytes) => {
                    if let Err(e) = r.figures.mesh_slice(&r.device, &r.queue, &bytes) {
                        crate::report_error("viewport: a figure mesh did not read", &format!("{e:#}"));
                    }
                }
                Msg::TileStore(store) => r.tiles.set_store(store),
                Msg::BrickStore(store) => r.world_heat.brick_store = Some(store),
                Msg::Probe(x, y, reply) => {
                    r.request_probe(x, y, reply);
                    want_capture = true;
                }
                Msg::VideoOpen { id, cam, seq, sent_ms, fps, sink } => videos.open(id, cam, seq, sent_ms, fps, sink),
                Msg::VideoCamera { id, cam, seq, sent_ms } => videos.camera(id, cam, seq, sent_ms),
                Msg::VideoFps(id, fps) => videos.fps(id, fps),
                Msg::TestLose(kind) => match kind.as_str() {
                    "device" => r.device.destroy(),
                    "panic" => panic!("test: the viewport thread panics"),
                    _ => {}
                },
                Msg::VideoClose(id) => {
                    videos.close(id);
                    if !videos.active() {
                        snap.lock().video_saturated = false;
                    }
                }
                Msg::Sync(mem) => {
                    if let Some(s) = sync.as_mut() {
                        s.present_now(&r.queue);
                    }
                    // A swap chain that shows every refresh (Fifo) presents on its own clock: not in step.
                    // `HEAT3D_VIEWPORT_SYNC=off`: presented as drawn, as before (to measure the difference).
                    let off = std::env::var("HEAT3D_VIEWPORT_SYNC").as_deref() == Ok("off");
                    sync = match mem {
                        Some(mem) if !fifo && !off => crate::sync::PresentSync::new(mem, r.device.clone()),
                        _ => None,
                    };
                    crate::note(&format!("viewport: presents in step with the page: {}", sync.is_some()));
                }
                Msg::Show(seq) => {
                    if let Some(s) = sync.as_mut() {
                        s.name(seq);
                    }
                }
                Msg::Times(reply) => {
                    let (iv, cpu) = r.take_times();
                    let list = |v: &[f32]| v.iter().map(|x| format!("{x:.3}")).collect::<Vec<_>>().join(",");
                    // `idle`: of each present interval, the time spent waiting for the page (no packet
                    // came): a long interval that is all idle is a picture with nothing new, not a drop.
                    let waited = std::mem::take(&mut idles);
                    let at = std::mem::take(&mut r.stats.present_at).iter().map(|x| format!("{x:.3}")).collect::<Vec<_>>().join(",");
                    let ways = std::mem::take(&mut transit).iter().map(|t| format!("[{},{:.3},{:.3},{},{:.3}]", t[0], t[1], t[2], t[3], t[4])).collect::<Vec<_>>().join(",");
                    let st = std::mem::take(&mut steps).iter().map(|t| format!("[{:.1},{:.2},{:.2},{:.2},{:.2},{:.2},{},{},{:.2}]", t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8])).collect::<Vec<_>>().join(",");
                    reply(format!(
                        "{{\"intervals\":[{}],\"cpu\":[{}],\"idle\":[{}],\"presentAt\":[{at}],\"transit\":[{ways}],\"steps\":[{st}],\"frames\":{},\"packets\":{},\"carried\":{},\"clock\":{},\"passes\":{},\"vram\":{},\"core\":{},\"shown\":{}}}",
                        list(&iv),
                        list(&cpu),
                        list(&waited),
                        r.stats.frames,
                        r.stats.packets,
                        r.stats.carried,
                        clock.refused_json(),
                        // Per pass and phase since the last call (profiling on), the card's memory by
                        // buffer and the core's by column: the capacity probe's limiter (docs/app-limits.md).
                        r.prof.take_json(),
                        crate::memreport::vram_json(&r.device),
                        crate::memreport::core_json(data.core.as_deref()),
                        shown.take_json()
                    ));
                }
            }
        }
        msgs_ms += t_msgs.elapsed().as_secs_f32() * 1e3;
        // Filter columns the frames asked for, fetched from the core off this thread.
        let wanted = r.wanted_columns();
        if !wanted.is_empty() && !data.fetching.load(Ordering::SeqCst) {
            if let Some(ds) = data.core.clone() {
                data.fetching.store(true, Ordering::SeqCst);
                let (device, tx, g, fetching) = (r.device.clone(), tx.clone(), data.generation.clone(), data.fetching.clone());
                let gen = g.load(Ordering::SeqCst);
                let spawned = std::thread::Builder::new().name("viewport columns".into()).spawn(move || {
                    // Cleared however the thread ends: a flag left set stopped every later fetch (filters pending for good).
                    let f2 = fetching.clone();
                    let _clear = crate::Finally::new(move || f2.store(false, Ordering::SeqCst));
                    for (chunk, name) in wanted {
                        if g.load(Ordering::SeqCst) != gen {
                            break;
                        }
                        // A column whose upload panics counts as failed (its filter left out), not asked for again each frame.
                        let buf = crate::guard_panic("viewport: column upload", || loader::upload_column(&device, &ds, chunk, &name)).unwrap_or_else(|| Ok(None)).unwrap_or_else(|e| {
                            crate::report_error("viewport: a filter column did not upload", &format!("{e:#}"));
                            None
                        });
                        let _ = tx.send(Msg::Column(gen, chunk, name, buf));
                    }
                });
                if spawned.is_err() {
                    data.fetching.store(false, Ordering::SeqCst);
                }
            }
        }
        // The ground's edges a frame asked for (`ensureGroundWire`), built off this thread.
        for (id, token, idx) in r.take_wire_wanted() {
            let tx = tx.clone();
            let _ = std::thread::Builder::new().name("viewport ground wire".into()).spawn(move || {
                if let Some(edges) = crate::guard_panic("viewport: ground wire", || crate::occlusion::edge_list(&idx)) {
                    let _ = tx.send(Msg::GroundWire(id, token, edges));
                }
            });
        }
        r.poll();
        if !packets.is_empty() && fifo {
            active_until = std::time::Instant::now() + Duration::from_millis(500);
        }
        // Tile meshes still to make: another frame (they are made a few milliseconds a frame).
        if r.world_pending() {
            dirty = true;
        }
        // A fold of the world heat under way with the page gone quiet: done a share a frame, and
        // shown when it is (while the page draws, its frames carry the fold: drawing between them
        // too would march the cloud twice a frame).
        if r.world_heat_folding() && std::time::Instant::now() >= page_drawing_until {
            dirty = true;
        }
        if !packets.is_empty() {
            page_drawing_until = std::time::Instant::now() + Duration::from_millis(500);
        }
        if hidden {
            // Packets before the last one with a frame are not drawn: their tables now, in order.
            held.append(&mut packets);
            if let Some(last) = held.iter().rposition(Packet::pictures) {
                for p in held.drain(..last) {
                    r.absorb(&p);
                }
            }
            // Drawn for when one is asked, when a frame came for one waiting, or one waited too long.
            let fresh = held.iter().any(Packet::pictures);
            if !want_capture && !(fresh && r.readbacks_asked()) && !r.heat_overdue() && !r.capture_overdue() {
                // The counters go on (rows taken, filters, tracks): the page may wait on them.
                if got_any {
                    let mut sn = snap.lock();
                    if sn.lost.is_none() {
                        sn.json = snapshot_json(&r, data.page_gen, level_done, true, &videos.members_json());
                    }
                }
                // Members' views (the video fallback) go on: they are not this window's picture.
                if videos.active() {
                    videos.tick(&mut r, false);
                    r.poll();
                }
                continue;
            }
            packets = std::mem::take(&mut held);
        } else if !held.is_empty() {
            held.append(&mut packets);
            packets = std::mem::take(&mut held);
        }
        if let Some(s) = sync.as_mut() {
            s.batch();
            if s.present_due(&r.queue) {
                r.presented();
                idles.push(idle);
                idle = 0.0;
                videos.host_presented();
            }
            // A read-back waits on a frame: the held picture goes now, unnamed.
            if s.holding() && (want_capture || r.heat_overdue() || r.capture_overdue()) && s.present_now(&r.queue) {
                r.presented();
            }
            if s.holding() {
                // The next picture once this one is shown: the packets wait, in order.
                queued.append(&mut packets);
                continue;
            }
            if !queued.is_empty() {
                queued.append(&mut packets);
                packets = std::mem::take(&mut queued);
            }
        }
        // No frame from the page by the refresh it was due for, the camera moving: the last scene with
        // the camera carried on to now (`clock.rs`). Not while the page holds pictures (`sync`).
        let mut carried = false;
        if !hidden && sync.is_none() && !want_capture && !r.globe_showing() && !packets.iter().any(Packet::pictures) {
            if let Some(p) = clock.picture(std::time::Instant::now(), r.last_present(), r.gpu_ms()) {
                packets.push(p);
                carried = true;
            }
        }
        // The last heat again where the list had too little room for it (`take_heat_redo`).
        if !hidden && sync.is_none() && !r.globe_showing() && !packets.iter().any(Packet::pictures) {
            if let Some(p) = r.take_heat_redo() {
                packets.push(p);
            }
        }
        if packets.is_empty() && !want_capture && !dirty && !active && !r.heat_overdue() && !r.capture_overdue() {
            // The page idle: members' views on their own clock. The page drawing: only after its frames.
            if videos.active() && !page_drawing {
                videos.tick(&mut r, false);
                r.poll();
            }
            continue;
        }
        dirty = false;
        if lost(&r) {
            return;
        }
        // Hidden: a read-back's frame drawn offscreen, nothing presented.
        if !hidden {
            let behind = r.catch_up();
            r.prof.cpu_add("catchup", behind);
            if behind > 250.0 {
                crate::note(&format!("viewport: waited {behind:.0} ms for the GPU before the next image"));
            }
        }
        let t_acquire = std::time::Instant::now();
        let acquired = if hidden { None } else { Some(surface.get_current_texture()) };
        r.prof.cpu_add("acquire", t_acquire.elapsed().as_secs_f32() * 1e3);
        let (frame, view) = match acquired.unwrap_or(wgpu::CurrentSurfaceTexture::Occluded) {
            // Suboptimal still shows, as before (the surface is set up again on the next resize).
            wgpu::CurrentSurfaceTexture::Success(f) | wgpu::CurrentSurfaceTexture::Suboptimal(f) => {
                surface_trouble.ok();
                let v = f.texture.create_view(&Default::default());
                (Some(f), v)
            }
            wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                // Set up again; a run of them that never ends (a surface wgpu cannot set up again)
                // hands the view to the web engine instead of spinning here for good (FB12-R1).
                match surface_trouble.failed(std::time::Instant::now()) {
                    SurfaceStep::GiveUp => {
                        mark_lost(&snap, "the window's surface stopped working (lost or outdated without end)");
                        return;
                    }
                    SurfaceStep::Wait => std::thread::sleep(Duration::from_millis(5)),
                    SurfaceStep::Configure => surface.configure(&r.device, &config),
                }
                dirty = true;
                // The packets' heat passes still count: drawn on the next frame.
                continue;
            }
            other => {
                // Not shown this time (the window covered, or the compositor slow): drawn offscreen
                // all the same, so the heat passes and the read-backs the page waits on go on.
                if matches!(other, wgpu::CurrentSurfaceTexture::Validation) {
                    // Said once a run of them (a lost device gives one every frame).
                    if !surface_trouble.failing() {
                        crate::note("viewport: surface: validation error");
                    }
                    // A surface left unconfigured (a set-up that failed: wgpu clears the old one first,
                    // and DX12 reports a removed device there as a plain error) answers Validation for
                    // ever. Set up again now and then; still failing after a while, the view goes to
                    // the web engine (FB12-R1: the picture froze until the app was restarted).
                    match surface_trouble.failed(std::time::Instant::now()) {
                        SurfaceStep::GiveUp => {
                            mark_lost(&snap, "the window's surface stopped working (it cannot be set up again)");
                            return;
                        }
                        SurfaceStep::Configure => surface.configure(&r.device, &config),
                        SurfaceStep::Wait => {}
                    }
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                }
                if offscreen.as_ref().is_none_or(|o| o.2 != (config.width, config.height)) {
                    let t = r.device.create_texture(&wgpu::TextureDescriptor {
                        label: Some("viewport offscreen"),
                        size: wgpu::Extent3d { width: config.width.max(1), height: config.height.max(1), depth_or_array_layers: 1 },
                        mip_level_count: 1,
                        sample_count: 1,
                        dimension: wgpu::TextureDimension::D2,
                        format: config.format,
                        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                        view_formats: &[],
                    });
                    let v = t.create_view(&Default::default());
                    offscreen = Some((t, v, (config.width, config.height)));
                }
                (None, offscreen.as_ref().unwrap().1.clone())
            }
        };
        let n_packets = packets.iter().filter(|p| p.pictures()).count();
        let acquire_ms = t_acquire.elapsed().as_secs_f32() * 1e3;
        let t_draw = std::time::Instant::now();
        if carried {
            r.draw_carried(&packets, &view, (config.width, config.height));
            if let Some(p) = packets.pop() {
                clock.give_back(p);
            }
        } else {
            r.draw(&packets, &view, (config.width, config.height), false);
            // The scene just drawn, kept to be drawn again with the camera carried on.
            if let Some(i) = packets.iter().rposition(|p| p.frame.is_some() && !p.flag(crate::generated::F_COMPOSITE_ONLY)) {
                clock.keep(packets.swap_remove(i));
            }
        }
        let frame = match (frame, sync.as_mut()) {
            // In step with the page: held until it names this picture (`sync.rs`).
            (Some(f), Some(s)) => {
                if s.hold(f, r.stats.last_seq, r.last_submission(), &r.queue) {
                    r.presented();
                }
                None
            }
            (None, Some(s)) => {
                s.drawn_unseen(r.stats.last_seq);
                None
            }
            (f, None) => f,
        };
        let draw_ms = t_draw.elapsed().as_secs_f32() * 1e3;
        if let Some(f) = frame {
            // A page frame drawn before it is due waits for its beat (`pace.rs`); the viewport's own
            // pictures are late already, a swap chain on its own clock (Fifo) paces itself.
            let held = if !carried && n_packets > 0 && !fifo { pacer.hold() } else { 0.0 };
            let t_present = std::time::Instant::now();
            r.queue.present(f);
            shown.sample(&surface);
            if steps.len() < TRANSIT_MAX {
                // Wall ms of the wake relative to the present's (negative: before it).
                let now = crate::wall_ms();
                let since = if woke > 0.0 { (woke - now) as f32 } else { 0.0 };
                steps.push([since, msgs_ms, decode_ms, acquire_ms, draw_ms, t_present.elapsed().as_secs_f32() * 1e3, n_packets as f32, carried as u8 as f32, held]);
            }
            woke = 0.0;
            msgs_ms = 0.0;
            decode_ms = 0.0;
            r.prof.cpu_add("present", t_present.elapsed().as_secs_f32() * 1e3);
            r.prof.cpu_add("packets", n_packets as f32);
            if !carried {
                if let Some(prev) = r.last_present() {
                    clock.gap(prev.elapsed().as_secs_f64() * 1e3);
                }
            }
            r.presented();
            if idles.len() < 100_000 {
                idles.push(idle);
            }
            idle = 0.0;
            videos.host_presented();
        }
        r.prof.cpu_frame();
        r.poll();
        if r.prof.on() {
            let extra = format!(" | gpuMs {:?} heatMs {:?} binned {} packets {} superseded {}", r.timer.ms(), r.timer.heat_ms(), r.stats.binned, r.stats.packets, r.stats.superseded);
            r.prof.collect(&extra);
        }
        snap.lock().json = snapshot_json(&r, data.page_gen, level_done, hidden, &videos.members_json());
        if videos.active() {
            {
                let mut s = snap.lock();
                s.host_frames = videos.host_frames();
                s.video_saturated = videos.saturated();
            }
            // A member's view after the host's frame, in the gap before the next.
            videos.tick(&mut r, std::time::Instant::now() < page_drawing_until);
            r.poll();
        }
    }
}

/// The counters `viewport_frame` and `viewport_snapshot` answer (`NativeSnapshot` in the page).
fn snapshot_json(r: &Renderer, page_gen: u32, level_done: Option<u32>, hidden: bool, members: &str) -> String {
    let s = &r.stats;
    format!(
        "{{\"members\":{},\"residentRows\":{},\"droppedRows\":{},\"gpuBytes\":{},\"heatBytes\":{},\"levelBytes\":{},\"levelDone\":{},\"levelRevealing\":{},\"frames\":{},\"binned\":{},\"filtersPending\":{},\"tilesPending\":{},\"lastSeq\":{},\"globe\":{},\"dataGen\":{},\"rowsTaken\":{},\"gpuMs\":{},\"gpuHeatMs\":{},\"gpuHeatLastMs\":{},\"tracksBytes\":{},\"tracksReady\":{},\"world\":{},\"backend\":{:?},\"adapter\":{:?},\"heatFormat\":{:?},\"heatList\":{{\"rows\":{},\"max\":{},\"rounds\":{}}},\"hidden\":{},\"heatRedo\":{},\"presum\":{},\"linePresum\":{}}}",
        members, r.resident_rows, r.dropped_rows, r.gpu_bytes, r.heat_bytes(), r.level_bytes(), level_done.map_or("null".to_owned(), |id| id.to_string()), r.level_revealing(), s.frames, s.binned, s.filters_pending, r.tiles.pending, s.last_seq, r.globe.as_ref().map_or("null".to_owned(), |g| g.json()), page_gen, r.modes.taken, r.timer.ms().map_or("null".to_owned(), |m| format!("{m:.3}")), r.timer.heat_ms().map_or("null".to_owned(), |m| format!("{:.3}", m.0)), r.timer.heat_ms().map_or("null".to_owned(), |m| format!("{:.3}", m.1)), r.tracks.bytes(), r.tracks.ready_id(), r.world_heat_json(), s.backend, s.adapter, s.heat_format, s.list_rows, s.list_max_rows, s.list_rounds, hidden, r.heat_redo(), r.presum.json(), r.line_presum.json()
    )
}

#[cfg(test)]
mod surface_trouble_tests {
    use super::*;

    // FB12-R1: a surface that kept failing (Validation for ever) froze the picture until the app restarted.
    #[test]
    fn a_failing_surface_is_set_up_again_then_given_up() {
        let t0 = std::time::Instant::now();
        let mut st = SurfaceTrouble::default();
        assert!(!st.failing());
        assert_eq!(st.failed(t0), SurfaceStep::Configure);
        assert!(st.failing());
        assert_eq!(st.failed(t0 + Duration::from_millis(10)), SurfaceStep::Wait);
        assert_eq!(st.failed(t0 + SurfaceTrouble::RETRY), SurfaceStep::Configure);
        assert_eq!(st.failed(t0 + SurfaceTrouble::GIVE_UP), SurfaceStep::GiveUp);
        st.ok();
        assert!(!st.failing());
        let t1 = t0 + Duration::from_secs(60);
        assert_eq!(st.failed(t1), SurfaceStep::Configure);
        assert_eq!(st.failed(t1 + SurfaceTrouble::GIVE_UP - Duration::from_millis(1)), SurfaceStep::Configure);
    }
}

#[cfg(test)]
mod chunk_upload_tests {
    /// Each chunk's copy goes in the chunk thread's own submit and is waited for (without blocking the
    /// device) before the next chunk is packed: staging no longer piles up to the dataset's size.
    #[test]
    fn chunks_go_one_submit_each() {
        let src = include_str!("viewport.rs").replace("\r\n", "\n");
        let a = src.find(".name(\"viewport chunks\".into())").unwrap();
        let body = &src[a..a + src[a..].find("Msg::Dropped(gen, dropped)").unwrap()];
        let up = body.find("loader::upload_chunk(").unwrap();
        let submit = body.find("queue.submit(std::iter::empty());").unwrap();
        let wait = body.find("crate::stage::wait_for_queue(&device, &queue);").unwrap();
        let sent = body.find("tx.send(Msg::Chunk(gen, c))").unwrap();
        assert!(up < submit && submit < wait && wait < sent);
        assert!(!body.contains("PollType::Wait"));
    }
}
