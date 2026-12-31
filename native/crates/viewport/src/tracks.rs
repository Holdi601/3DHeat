//! The GPU tracks (`src/render/webgpu/tracks.ts`): every unit of a large load placed by the GPU.
//!
//! The page sends the store once (`viewport_tracks`, `src/render/native/nativeTracks.ts`): a
//! begin message with the meshes' ids, the runs and the draws' arguments as the web lays them
//! out (`gpuLayout.ts`), then the tracks, keys and attitudes in slices. Each frame's packet
//! carries the place shader's uniform and, when they change, the visibility bits. The frame
//! then runs the same WGSL as the web (`tracks_place.wgsl`, `tracks_finish.wgsl`): place puts
//! every unit at the playhead and appends its instance to its mesh's run, finish writes each
//! run's count into the indirect draws, and the scene pass draws one indirect instanced draw a
//! mesh with the figures' pipeline (`figures.rs`, meshes resident by id). No CPU work per unit.
//!
//! Trails, drop lines and weapon streaks: the place shader writes them as line segments into
//! the trail buffer (as big as the trails need, `TrailRoom`), the deaths' marks pass
//! (`tracks_marks.wgsl`, from the store's markers) adds theirs, finish writes the vertex count
//! into an indirect line draw. The far-off glyphs' run (after the meshes' runs in the
//! instances) is drawn with the figures' glyph pipeline, one indirect quad draw.
//!
//! A load the core holds more rows of than the page (`pageStep` > 1) is drawn from the core's
//! keys (`heat3d_core::tracks`, over every row): the app builds them from the dataset handle and
//! hands them over here (`core_keys`, no IPC), and the page's begin message for such a store
//! (`BEGIN_CORE`) sends only its track table, which the core's chunk spans follow in the same
//! buffer; keys and attitudes go from the core's arrays straight into buffers mapped at creation.
//!
//! A new dataset keeps a whole store (`held`) and draws it while the page sends the next, as long as
//! the page's frames name it: a dataset of the same rows sent again (the sides lined up anew) never
//! leaves the units undrawn for the frames the next store takes (`tools/check-figure-flicker.mjs`).

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;

use heat3d_core::tracks::TrackKeys;

use crate::figures::Figures;
use crate::generated::*;
use crate::packet::TracksFrame;

const W_PLACE: &str = include_str!("../wgsl/tracks_place.wgsl");
const W_FINISH: &str = include_str!("../wgsl/tracks_finish.wgsl");
const W_MARKS: &str = include_str!("../wgsl/tracks_marks.wgsl");
const W_TRAIL: &str = include_str!("../wgsl/tracks_trail.wgsl");
const W_EVENTS: &str = include_str!("../wgsl/tracks_events.wgsl");
/// The arrays the page sends: tracks (+ aim keys), keys, keys past the first buffer, attitudes,
/// the deaths' marks (x, y, z, time) and their colours, every turret's rows (`guns.ts`), and the
/// shots, flashes and bursts in time order (`events.ts`).
const ARRAYS: usize = 8;
const GUNS: usize = 6;
const EVENTS: usize = 7;
/// A mesh's flags in the begin and re-table messages, in a word of their own after the meshes' ids (`mesh_words`): its
/// turrets name their guns.
const MESH_GUNS: u32 = 1;
/// People are drawn with it.
const MESH_PEOPLE: u32 = 2;

/// The meshes of a begin or re-table message from word `head`: their ids, every bit of them the mesh's own, then a word
/// of flags each (`MESH_GUNS`, `MESH_PEOPLE`; `nativeTracks.ts` `meshWords`). Never flags in the ids' own bits: the
/// model worker's ids start at 1 << 30 and the darts' are below 0, and from 2026-12-21 the people's bit (1 << 30), taken
/// off every id here, made the worker's meshes unknown and no unit placed by the card was drawn (2026-12-22).
fn mesh_words(all: &[u32], head: usize, m: usize) -> (Vec<u32>, Vec<u32>) {
    (all[head..head + m].to_vec(), all[head + m..head + 2 * m].to_vec())
}

/// Message kinds (`nativeTracks.ts`).
const BEGIN: u32 = 0;
const SLICE: u32 = 1;
const FREE: u32 = 2;
/// A begin message for a store drawn from the core's keys (`core_keys`, same id).
const BEGIN_CORE: u32 = 3;
/// A store that is a whole one with another table and mesh list (models that came late, `fillSteps`): its
/// keys, attitudes, guns and events are the other's buffers, shared; only the arrays the message counts
/// bytes for come (the table, the marks' colours). Re-sending the keys was 357 MB a fill at 43 War Thunder
/// battles, every 2 s while models came (2026-12-22).
const RETABLE: u32 = 4;
/// The arrays a re-tabled store has of its own (copied from the other's, then written over).
const OWN_ON_RETABLE: [usize; 2] = [0, 5];
/// Keys the first key buffer holds (`KEYS_PER_BUFFER` in `store.ts`); the rest go in the second.
const KEYS_PER_BUFFER: u64 = (1 << 28) - (1 << 16);

/// The trail buffer's size and the trails' tolerance from frame to frame, by what the last ones needed (`trailWalk.ts` the
/// same): a fixed 128 MB held a unit's trail to 48 pieces, two seconds of the eight set (2026-12-21).
#[derive(Debug, Clone, Copy, PartialEq)]
struct TrailRoom {
    /// Vertices the buffer holds, and should hold.
    room: u32,
    want: u32,
    /// How far off a trail's line a key may be to be left out, pixels.
    tolerance: f32,
    first: u32,
    most: u32,
}

const TRAIL_VERTEX_BYTES: u64 = 32;

impl TrailRoom {
    /// `binding`: the bytes a shader may write in one buffer.
    fn new(tracks: u32, binding: u64) -> Self {
        let most = (binding.min(1 << 29) / TRAIL_VERTEX_BYTES) as u32;
        let first = most.min(tracks.saturating_mul(64).max(1 << 16));
        Self { room: first, want: first, tolerance: TRAIL_TOLERANCE_PX, first, most }
    }

    /// A frame needed so many vertices.
    fn needed(&mut self, need: u32) {
        let small = self.first.max(need.saturating_mul(3));
        self.want = if need as f64 > self.room as f64 * 0.9 {
            self.most.min(self.room.max((need as f64 * 1.5).ceil().min(u32::MAX as f64) as u32))
        } else if self.room > small.saturating_mul(3) {
            small
        } else {
            self.room
        };
        if need > self.most {
            self.tolerance = (self.tolerance * 2.0).min(TRAIL_TOLERANCE_PX * 1024.0);
        } else if self.tolerance > TRAIL_TOLERANCE_PX && (need as f64) < self.most as f64 * 0.3 {
            self.tolerance = (self.tolerance / 2.0).max(TRAIL_TOLERANCE_PX);
        }
    }

    /// The card has no room for a bigger one: no bigger than now, the trails coarser instead.
    fn refused(&mut self) {
        self.most = self.most.min(self.room).max(1);
        self.want = self.room;
    }
}

/// States of the read-back of the trails' vertex count.
const READ_FREE: u8 = 0;
const READ_COPIED: u8 = 1;
const READ_MAPPING: u8 = 2;
const READ_MAPPED: u8 = 3;

struct Store {
    id: u32,
    tracks: u32,
    /// The meshes' ids, as the page has them.
    meshes: Vec<u32>,
    /// Those whose turrets name their guns (`MESH_GUNS`).
    guns: Vec<bool>,
    run_first: Vec<u32>,
    run_room: Vec<u32>,
    /// Every turret's rows with the tracks' uniform, for the figures' gun pipelines; none without rows.
    gun_group: Option<wgpu::BindGroup>,
    /// Where the glyphs' run starts in the instances (after the meshes' runs, `gpuLayout.ts`).
    glyph_first: u32,
    /// The `ARRAYS`; the bytes each will hold and has.
    bufs: Vec<wgpu::Buffer>,
    want: [u64; ARRAYS],
    /// The bytes of each array still to come before it is whole (`want` on a begin; a re-table's own).
    need: [u64; ARRAYS],
    got: [u64; ARRAYS],
    counts: wgpu::Buffer,
    args: wgpu::Buffer,
    args_init: wgpu::Buffer,
    args_bytes: u64,
    instances: wgpu::Buffer,
    vis: wgpu::Buffer,
    /// The events' uniform and the shown tracks' bits: a hit goes with the unit it struck.
    event_group: wgpu::BindGroup,
    trail: wgpu::Buffer,
    trail_room: TrailRoom,
    runs: wgpu::Buffer,
    trail_args: wgpu::Buffer,
    /// The meshes people are drawn with, and a draw each of their instances as blobs (`people.wgsl`).
    people: Vec<u32>,
    people_args: Option<wgpu::Buffer>,
    place_group: wgpu::BindGroup,
    finish_group: wgpu::BindGroup,
    /// The marks pass's bindings and how many marks, when the store has any.
    marks: Option<(wgpu::BindGroup, u32)>,
    bytes: u64,
}

impl Store {
    fn whole(&self) -> bool {
        whole(&self.need, &self.got)
    }
}

/// Whether every array has what it waits for.
fn whole(need: &[u64; ARRAYS], got: &[u64; ARRAYS]) -> bool {
    need.iter().zip(got).all(|(n, g)| g >= n)
}

/// The words of a begin or re-table message: where its meshes start (after `from` in a re-table).
fn head_words(kind: u32) -> usize {
    5 + ARRAYS + usize::from(kind == RETABLE)
}

/// What a re-tabled store waits for: of the arrays it owns, the bytes the message says come; the others
/// are the store's it shares them with, whole already. Its buffers are as large as the other's.
fn retable_need(sizes: &[u64; ARRAYS], old_want: &[u64; ARRAYS]) -> anyhow::Result<[u64; ARRAYS]> {
    let mut need = [0u64; ARRAYS];
    for i in 0..ARRAYS {
        if OWN_ON_RETABLE.contains(&i) {
            anyhow::ensure!(sizes[i] <= old_want[i], "re-table of array {i}: {} bytes over {}", sizes[i], old_want[i]);
            need[i] = sizes[i];
        } else {
            anyhow::ensure!(sizes[i] == 0, "re-table sends array {i}, which it shares");
        }
    }
    Ok(need)
}

pub struct Tracks {
    place: wgpu::ComputePipeline,
    finish: wgpu::ComputePipeline,
    marks: wgpu::ComputePipeline,
    trail_pipeline: wgpu::RenderPipeline,
    event_pipeline: wgpu::RenderPipeline,
    /// This frame's events under way: the first and how many.
    events: (u32, u32),
    gun_layout: wgpu::BindGroupLayout,
    uniform: wgpu::Buffer,
    mesh_count: wgpu::Buffer,
    /// The trails' vertex count of a frame before, on its way back (never waited for): the buffer, its state, the store it is of.
    trail_read: (wgpu::Buffer, Arc<AtomicU8>, u32),
    store: Option<Store>,
    /// The whole store of the dataset before, drawn while the next comes (`clear`), until it is let go.
    held: Option<Store>,
    /// Whether this frame places from `held` (the frame named it).
    from_held: bool,
    /// The core's keys for the store of this id, until its begin message takes them (`core_keys`).
    core: Option<(u32, Arc<TrackKeys>)>,
    /// Whether this frame placed the units (the scene pass draws them).
    placed: bool,
    /// Whether this frame's trails draw (`writeTracksUniform`'s `trailsOn`).
    trails_on: bool,
    /// Whether this frame's people show through walls (`TRACKS_PEOPLE_BIT`).
    people_on: bool,
}

/// The largest store held while the next one comes where the page sent no budget for the card; with one,
/// `hold_fits` by the room the card's account leaves (`Renderer::hold_room`). Past it the units go undrawn for the
/// frames the next one takes.
pub const HOLD_MAX_BYTES: u64 = 2 << 30;

/// Whether a whole store of `bytes` is held while the next comes: within `room` (what the card's account leaves beside
/// the rows coming and the viewport's other buffers) with the next store, as large, beside it; without a budget within
/// `HOLD_MAX_BYTES`.
pub fn hold_fits(bytes: u64, room: Option<u64>) -> bool {
    match room {
        Some(r) => bytes.saturating_mul(2) <= r,
        None => bytes <= HOLD_MAX_BYTES,
    }
}

/// Which store a frame places from: `store` (id, whole) is the one the page sends, `held` the whole
/// one kept from before a new dataset. The page draws the current store once it is whole and lets
/// the held one go (let go here too); until then it names the held one, which then stays drawn.
#[derive(Debug, PartialEq, Eq)]
struct Pick {
    keep_held: bool,
    from_held: bool,
}

fn pick(store: Option<(u32, bool)>, held: Option<u32>, frame: u32) -> Pick {
    let current = store.is_some_and(|(id, _)| id == frame);
    let keep_held = held.is_some() && !store.is_some_and(|(id, whole)| id == frame && whole);
    Pick { keep_held, from_held: keep_held && held == Some(frame) && !current }
}

fn compute(device: &wgpu::Device, label: &str, src: &str, entry: &str) -> wgpu::ComputePipeline {
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(src.into()) });
    device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: Some(label), layout: None, module: &module, entry_point: Some(entry), compilation_options: Default::default(), cache: None })
}

/// Groups of 64 for `n` threads, in rows of at most 65535 groups (the shader counts rows by `num_workgroups`).
fn dispatch(pass: &mut wgpu::ComputePass<'_>, n: u32) {
    let groups = n.div_ceil(64);
    if groups == 0 {
        return;
    }
    let x = groups.min(65535);
    pass.dispatch_workgroups(x, groups.div_ceil(x), 1);
}

fn e(binding: u32, b: &wgpu::Buffer) -> wgpu::BindGroupEntry<'_> {
    wgpu::BindGroupEntry { binding, resource: b.as_entire_binding() }
}

/// `data` into a buffer mapped at creation, from byte `at`, on every core (it may be a gigabyte).
fn fill_mapped(buf: &wgpu::Buffer, at: u64, data: &[u32]) {
    use rayon::prelude::*;
    if data.is_empty() {
        return;
    }
    let bytes: &[u8] = bytemuck::cast_slice(data);
    let mut view = buf.slice(at..at + bytes.len() as u64).get_mapped_range_mut().expect("mapped at creation");
    let mut w = view.slice(..);
    assert!(bytes.len() <= w.len(), "mapping too small");
    let ptr = w.as_raw_element_ptr().as_ptr() as usize;
    // SAFETY: the mapping is live and at least `bytes` long (checked above); each part writes its
    // own bytes of it, front to back, and nothing else touches it until `view` drops.
    bytes.par_chunks(1 << 22).enumerate().for_each(|(k, src)| unsafe { std::ptr::copy_nonoverlapping(src.as_ptr(), (ptr as *mut u8).add(k << 22), src.len()) });
}

fn words(b: &[u8], k: usize) -> u32 {
    u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]])
}

impl Tracks {
    /// The pipelines, made when the viewport starts (the place shader is the largest the web compiles).
    pub fn new(device: &wgpu::Device) -> Self {
        let place = compute(device, "tracks place", W_PLACE, "place");
        let finish = compute(device, "tracks finish", W_FINISH, "finish");
        let marks = compute(device, "tracks marks", W_MARKS, "marks");
        // The trails: position + colour a vertex, a line list, blended, depth tested but not written (`GpuTracks.create`).
        let tm = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("tracks trail"), source: wgpu::ShaderSource::Wgsl(W_TRAIL.into()) });
        let attrs = wgpu::vertex_attr_array![0 => Float32x4, 1 => Float32x4];
        let trail_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("tracks trail"),
            layout: None,
            vertex: wgpu::VertexState {
                module: &tm,
                entry_point: Some("vsTrail"),
                compilation_options: Default::default(),
                buffers: &[Some(wgpu::VertexBufferLayout { array_stride: 32, step_mode: wgpu::VertexStepMode::Vertex, attributes: &attrs })],
            },
            fragment: Some(wgpu::FragmentState {
                module: &tm,
                entry_point: Some("fsTrail"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format: crate::renderer::SCENE_FORMAT, blend: Some(crate::figures::alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::LineList, ..Default::default() },
            depth_stencil: crate::figures::depth(false),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let buf = |label: &str, size: u64, usage: wgpu::BufferUsages| device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage, mapped_at_creation: false });
        let uniform = buf("tracks uniforms", TRACKS_UNIFORM_BYTES as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let mesh_count = buf("tracks mesh count", 16, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        // The shots, flashes and bursts: an instance each, triangles blended as the trails are (`GpuTracks.create`).
        let em = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("tracks events"), source: wgpu::ShaderSource::Wgsl(W_EVENTS.into()) });
        let event_attrs = wgpu::vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4];
        let event_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("tracks events"),
            layout: None,
            vertex: wgpu::VertexState {
                module: &em,
                entry_point: Some("vsEvent"),
                compilation_options: Default::default(),
                buffers: &[Some(wgpu::VertexBufferLayout { array_stride: TRACKS_EVENT_F32 as u64 * 4, step_mode: wgpu::VertexStepMode::Instance, attributes: &event_attrs })],
            },
            fragment: Some(wgpu::FragmentState {
                module: &em,
                entry_point: Some("fsEvent"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format: crate::renderer::SCENE_FORMAT, blend: Some(crate::figures::alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: crate::figures::depth(false),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let gun_layout = crate::figures::gun_layout(device);
        let trail_read = (buf("track trails needed", 16, wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST), Arc::new(AtomicU8::new(READ_FREE)), 0);
        Self { place, finish, marks, trail_pipeline, event_pipeline, events: (0, 0), gun_layout, uniform, mesh_count, trail_read, store: None, held: None, from_held: false, core: None, placed: false, trails_on: false, people_on: false }
    }

    /// GPU bytes the stores hold (the held one too).
    pub fn bytes(&self) -> u64 {
        self.store.as_ref().map_or(0, |s| s.bytes) + self.held.as_ref().map_or(0, |s| s.bytes)
    }

    /// The id of the store whole here (0: none), for the snapshot.
    pub fn ready_id(&self) -> u32 {
        self.store.as_ref().filter(|s| s.whole()).map_or(0, |s| s.id)
    }

    /// A new dataset: a whole store is held and drawn while the page names it (until it sends the
    /// next or lets it go), any other let go.
    /// `room`: `Renderer::hold_room` for the rows the new dataset brings.
    pub fn clear(&mut self, room: Option<u64>) {
        if let Some(s) = self.store.take().filter(|s| s.whole() && hold_fits(s.bytes, room)) {
            self.held = Some(s);
        }
        self.core = None;
    }

    /// The store this frame placed its units from.
    fn active(&self) -> Option<&Store> {
        if self.from_held { self.held.as_ref() } else { self.store.as_ref() }
    }

    /// The core's keys for the store the page begins next with this id (`BEGIN_CORE`).
    pub fn core_keys(&mut self, id: u32, keys: Arc<TrackKeys>) {
        self.core = Some((id, keys));
    }

    /// One `viewport_tracks` message: a store begun, a slice of one of its arrays, or the store let go. `room`: what
    /// the card's account leaves a store held while another is begun over it (`Renderer::hold_room`).
    pub fn message(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, b: &[u8], room: Option<u64>) -> anyhow::Result<()> {
        anyhow::ensure!(b.len() >= 8 && b.len() % 4 == 0, "tracks message of {} bytes", b.len());
        crate::trace(|| format!("tracks message kind {} id {} ({} bytes)", words(b, 0), words(b, 1), b.len()));
        match words(b, 0) {
            kind @ (BEGIN | BEGIN_CORE | RETABLE) => {
                let head = head_words(kind);
                anyhow::ensure!(b.len() >= head * 4, "tracks begin");
                let (id, tracks, m, vis_words) = (words(b, 1), words(b, 2), words(b, 3) as usize, words(b, 4) as u64);
                let want: [u64; ARRAYS] = std::array::from_fn(|i| words(b, 5 + i) as u64);
                anyhow::ensure!(b.len() / 4 == head + 2 * m + (m + 1) * 2 + (m + 1) * 4, "tracks begin of {} words for {m} meshes", b.len() / 4);
                let all: Vec<u32> = (0..b.len() / 4).map(|k| words(b, k)).collect();
                let meshes = mesh_words(&all, head, m);
                let runs = &all[head + 2 * m..head + 2 * m + (m + 1) * 2];
                let args = &all[head + 2 * m + (m + 1) * 2..];
                let run_first: Vec<u32> = (0..m).map(|i| runs[i * 2]).collect();
                let run_room: Vec<u32> = (0..m).map(|i| runs[i * 2 + 1]).collect();
                let total = runs[m * 2] as u64 + runs[m * 2 + 1] as u64;
                if kind == RETABLE {
                    let from = words(b, 5 + ARRAYS);
                    // The store it shares its keys with: the current one whole, or the held one.
                    let old = self.store.as_ref().filter(|s| s.id == from && s.whole()).or(self.held.as_ref().filter(|s| s.id == from));
                    let Some(old) = old else { anyhow::bail!("re-table of tracks store {from}, which is not here") };
                    anyhow::ensure!(old.tracks == tracks, "re-table of {} tracks over {}", tracks, old.tracks);
                    let need = retable_need(&want, &old.want)?;
                    let next = self.make(device, queue, id, tracks, meshes, run_first, run_room, runs, args, old.want, vis_words, total, None, Some((old, need)));
                    if let Some(s) = self.store.take().filter(|s| s.whole() && s.id != id && hold_fits(s.bytes, room)) {
                        self.held = Some(s);
                    }
                    self.store = Some(next);
                    return Ok(());
                }
                let core = match kind {
                    // Taken: once on the GPU the CPU copy goes (a gigabyte at 100M rows).
                    BEGIN_CORE => Some(self.core.take().filter(|c| c.0 == id).map(|c| c.1).ok_or_else(|| anyhow::anyhow!("no core keys for tracks store {id}"))?),
                    _ => None,
                };
                if core.is_none() {
                    self.core = None;
                }
                // A whole store the page begins another over (no new dataset): held while the next comes.
                if let Some(s) = self.store.take().filter(|s| s.whole() && s.id != id && hold_fits(s.bytes, room)) {
                    self.held = Some(s);
                }
                self.store = Some(self.make(device, queue, id, tracks, meshes, run_first, run_room, runs, args, want, vis_words, total, core.as_deref(), None));
            }
            SLICE => {
                anyhow::ensure!(b.len() >= 16, "tracks slice");
                let (id, which, at) = (words(b, 1), words(b, 2) as usize, words(b, 3) as u64);
                let Some(s) = self.store.as_mut().filter(|s| s.id == id) else { return Ok(()) };
                let data = &b[16..];
                anyhow::ensure!(which < ARRAYS && at + data.len() as u64 <= s.want[which], "tracks slice out of bounds");
                queue.write_buffer(&s.bufs[which], at, data);
                // A recolour sends the tracks' table again over what is there: counted once.
                s.got[which] = s.got[which].max(at + data.len() as u64);
            }
            FREE => {
                let id = words(b, 1);
                if self.store.as_ref().is_some_and(|s| s.id == id) {
                    self.store = None;
                }
                if self.held.as_ref().is_some_and(|s| s.id == id) {
                    self.held = None;
                }
            }
            k => anyhow::bail!("tracks message kind {k}"),
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn make(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        tracks: u32,
        (meshes, flags): (Vec<u32>, Vec<u32>),
        run_first: Vec<u32>,
        run_room: Vec<u32>,
        runs: &[u32],
        args: &[u32],
        want: [u64; ARRAYS],
        vis_words: u64,
        total: u64,
        core: Option<&TrackKeys>,
        reuse: Option<(&Store, [u64; ARRAYS])>,
    ) -> Store {
        let s = wgpu::BufferUsages::STORAGE;
        let dst = wgpu::BufferUsages::COPY_DST;
        let buf = |label: &str, size: u64, usage: wgpu::BufferUsages| {
            device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size: size.max(16).next_multiple_of(4), usage, mapped_at_creation: false })
        };
        let labels = ["tracks", "track keys", "track keys (2)", "track attitudes", "track marks", "track mark colours", "track guns", "track events"];
        let mut want = want;
        let mut got = [0u64; ARRAYS];
        // The table and the marks' colours can be copied into a re-tabled store (`RETABLE`).
        let usage = |i: usize| if i == EVENTS { wgpu::BufferUsages::VERTEX } else { s } | dst | if OWN_ON_RETABLE.contains(&i) { wgpu::BufferUsages::COPY_SRC } else { wgpu::BufferUsages::empty() };
        let bufs: Vec<wgpu::Buffer> = match (core, reuse) {
            (_, Some((old, _))) => {
                // The other's buffers, shared; of the table and the colours a copy, written over by the slices.
                let mut enc = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("tracks re-table") });
                let v = (0..ARRAYS)
                    .map(|i| {
                        if !OWN_ON_RETABLE.contains(&i) {
                            return old.bufs[i].clone();
                        }
                        let b = buf(labels[i], old.bufs[i].size(), usage(i));
                        enc.copy_buffer_to_buffer(&old.bufs[i], 0, &b, 0, old.bufs[i].size());
                        b
                    })
                    .collect();
                queue.submit([enc.finish()]);
                v
            }
            (None, None) => labels.iter().zip(want).enumerate().map(|(i, (l, n))| buf(l, n, usage(i))).collect(),
            (Some(k), None) => {
                // The page sends the table only; the core's chunk spans after it, its keys and
                // attitudes whole, written now into buffers mapped at creation.
                let keys = k.keys as u64;
                let first = keys.min(KEYS_PER_BUFFER) as usize;
                let a = &k.keys_a[..];
                let parts: [&[u32]; 4] = [&k.chunks, &a[..first * 2], &a[first * 2..], &k.keys_b];
                let aim: &[u32] = k.keys_aim.as_deref().unwrap_or(&[]);
                let at0 = want[0];
                let mut v = Vec::with_capacity(ARRAYS);
                for (i, l) in labels.iter().enumerate() {
                    if i < 4 {
                        // The table, its chunk spans, then the aim keys (`writeTracksUniform` lane 41 says where).
                        let (at, n) = if i == 0 { (at0, at0 + (parts[0].len() + aim.len()) as u64 * 4) } else { (0, parts[i].len() as u64 * 4) };
                        // In a scope of its own: a refused buffer has no mapping to fill (a full card,
                        // `crate::buffer_init`); it is said as memory and stays empty, the device stays.
                        let scope = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
                        let b = device.create_buffer(&wgpu::BufferDescriptor { label: Some(l), size: n.max(16).next_multiple_of(4), usage: usage(i), mapped_at_creation: true });
                        if let Some(e) = pollster::block_on(scope.pop()) {
                            crate::report_memory("viewport: the graphics card's memory is full", &format!("{l} ({n} bytes): {e}"));
                        } else {
                            fill_mapped(&b, at, parts[i]);
                            if i == 0 {
                                fill_mapped(&b, at + parts[0].len() as u64 * 4, aim);
                            }
                            b.unmap();
                        }
                        if i > 0 {
                            want[i] = n;
                            got[i] = n;
                        }
                        v.push(b);
                    } else {
                        v.push(buf(l, want[i], usage(i)));
                    }
                }
                v
            }
        };
        let m = meshes.len();
        let people: Vec<u32> = (0..m as u32).filter(|&i| flags[i as usize] & MESH_PEOPLE != 0).collect();
        let guns: Vec<bool> = flags.iter().map(|f| f & MESH_GUNS != 0).collect();
        let people_args = (!people.is_empty()).then(|| {
            let b = buf("track people draws", people.len() as u64 * 16, wgpu::BufferUsages::INDIRECT | dst);
            queue.write_buffer(&b, 0, bytemuck::cast_slice(&people.iter().map(|_| [VERTS_A_PERSON, 0, 0, 0]).collect::<Vec<[u32; 4]>>()));
            b
        });
        let runs_buf = buf("track runs", (runs.len() * 4) as u64, s | dst);
        queue.write_buffer(&runs_buf, 0, bytemuck::cast_slice(runs));
        let counts = buf("track counts", ((m + 2) * 4) as u64, s | dst);
        let args_bytes = (args.len() * 4) as u64;
        let args_buf = buf("track draws", args_bytes, s | wgpu::BufferUsages::INDIRECT | dst | wgpu::BufferUsages::COPY_SRC);
        let args_init = buf("track draws at the start", args_bytes, wgpu::BufferUsages::COPY_SRC | dst);
        queue.write_buffer(&args_init, 0, bytemuck::cast_slice(args));
        let instances = buf("track instances", (total * INSTANCE_STRIDE as u64 * 4).max(64), s | wgpu::BufferUsages::VERTEX);
        let vis = buf("track visibility", vis_words * 4, s | dst);
        let event_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("tracks events"),
            layout: &self.event_pipeline.get_bind_group_layout(0),
            entries: &[e(0, &self.uniform), e(1, &vis)],
        });
        let trail_room = TrailRoom::new(tracks, device.limits().max_storage_buffer_binding_size.into());
        let trail = buf("track trails", trail_room.room as u64 * TRAIL_VERTEX_BYTES, s | wgpu::BufferUsages::VERTEX);
        let trail_args = buf("track trail draw", 32, s | wgpu::BufferUsages::INDIRECT | dst | wgpu::BufferUsages::COPY_SRC);
        // One instance; finish writes the vertex count.
        queue.write_buffer(&trail_args, 0, bytemuck::cast_slice(&[0u32, 1, 0, 0]));
        let finish_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("tracks finish"),
            layout: &self.finish.get_bind_group_layout(0),
            entries: &[e(0, &runs_buf), e(1, &counts), e(2, &args_buf), e(3, &self.mesh_count), e(4, &trail_args)],
        });
        // A mark is a vec4 (x, y, z, time).
        let mark_count = (want[4] / 16) as u32;
        let (place_group, marks) = self.trail_groups(device, &bufs, &runs_buf, &counts, &instances, &vis, mark_count, &trail);
        let gun_group = (want[GUNS] > 0).then(|| device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("track guns"), layout: &self.gun_layout, entries: &[e(0, &self.uniform), e(1, &bufs[GUNS])] }));
        // A re-tabled store counts only the buffers it owns: the rest are the other's.
        let owned = |i: usize| reuse.is_none() || OWN_ON_RETABLE.contains(&i);
        let bytes = bufs.iter().enumerate().filter(|(i, _)| owned(*i)).map(|(_, b)| b.size()).sum::<u64>() + runs_buf.size() + counts.size() + 2 * args_bytes + instances.size() + vis.size() + trail.size();
        let need = reuse.map_or(want, |(_, n)| n);
        Store { id, tracks, meshes, guns, run_first, run_room, gun_group, glyph_first: runs[m * 2], bufs, want, need, got, counts, args: args_buf, args_init, args_bytes, instances, vis, event_group, trail, trail_room, runs: runs_buf, trail_args, people, people_args, place_group, finish_group, marks, bytes }
    }

    /// What writes into the trail buffer `trail`: the place pass's bindings and the marks'.
    #[allow(clippy::too_many_arguments)]
    fn trail_groups(
        &self,
        device: &wgpu::Device,
        bufs: &[wgpu::Buffer],
        runs: &wgpu::Buffer,
        counts: &wgpu::Buffer,
        instances: &wgpu::Buffer,
        vis: &wgpu::Buffer,
        mark_count: u32,
        trail: &wgpu::Buffer,
    ) -> (wgpu::BindGroup, Option<(wgpu::BindGroup, u32)>) {
        let place = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("tracks place"),
            layout: &self.place.get_bind_group_layout(0),
            entries: &[
                e(0, &self.uniform),
                e(1, &bufs[0]),
                e(2, &bufs[1]),
                e(3, &bufs[3]),
                e(4, runs),
                e(5, counts),
                e(6, instances),
                e(7, trail),
                e(8, vis),
                e(9, &bufs[2]),
            ],
        });
        let marks = (mark_count > 0).then(|| {
            let g = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("tracks marks"),
                layout: &self.marks.get_bind_group_layout(0),
                entries: &[e(0, &self.uniform), e(1, &bufs[4]), e(2, &bufs[5]), e(3, counts), e(4, trail)],
            });
            (g, mark_count)
        });
        (place, marks)
    }

    /// What a frame before needed for its trails, once it is back, and the drawn store's trail buffer in another size
    /// where that asks for one: made beside the old one, which stays where the card refuses. Written anew each frame,
    /// so nothing is copied.
    fn follow_trails(&mut self, device: &wgpu::Device) {
        let (buf, state, of) = &self.trail_read;
        let mut need = None;
        if state.load(Ordering::Acquire) == READ_MAPPED {
            if let Ok(d) = buf.slice(..).get_mapped_range() {
                need = Some((u32::from_le_bytes(d[0..4].try_into().unwrap()), *of));
            }
            buf.unmap();
            state.store(READ_FREE, Ordering::Release);
        }
        let Some(s) = (if self.from_held { self.held.as_mut() } else { self.store.as_mut() }) else { return };
        if let Some((n, _)) = need.filter(|n| n.1 == s.id) {
            s.trail_room.needed(n);
        }
        let want = s.trail_room.want;
        if want == s.trail_room.room {
            return;
        }
        let scope = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let next = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("track trails"),
            size: want as u64 * TRAIL_VERTEX_BYTES,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::VERTEX,
            mapped_at_creation: false,
        });
        if pollster::block_on(scope.pop()).is_some() {
            s.trail_room.refused();
            return;
        }
        let was = std::mem::replace(&mut s.trail, next);
        s.bytes = s.bytes + s.trail.size() - was.size();
        s.trail_room.room = want;
        let mark_count = s.marks.as_ref().map_or(0, |m| m.1);
        let s = (if self.from_held { self.held.as_ref() } else { self.store.as_ref() }).expect("the store above");
        let groups = self.trail_groups(device, &s.bufs, &s.runs, &s.counts, &s.instances, &s.vis, mark_count, &s.trail);
        let s = (if self.from_held { self.held.as_mut() } else { self.store.as_mut() }).expect("the store above");
        (s.place_group, s.marks) = groups;
    }

    /// After the frame's submit: the trails' vertex count asked for.
    pub fn submitted(&mut self) {
        let (buf, state, _) = &self.trail_read;
        if state.compare_exchange(READ_COPIED, READ_MAPPING, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return;
        }
        let state = state.clone();
        buf.slice(..).map_async(wgpu::MapMode::Read, move |r| state.store(if r.is_ok() { READ_MAPPED } else { READ_FREE }, Ordering::Release));
    }

    /// A packet's visibility bits, sent only when they change: taken from every packet, the ones
    /// not drawn (an earlier packet of a present, a composite-only frame) too, or they were lost.
    pub fn take_vis(&mut self, queue: &wgpu::Queue, f: &TracksFrame) {
        let (Some(v), Some(s)) = (&f.vis, self.store.as_ref().filter(|s| s.id == f.id).or(self.held.as_ref().filter(|s| s.id == f.id))) else { return };
        let n = (v.len() as u64 * 4).min(s.vis.size()) as usize / 4;
        queue.write_buffer(&s.vis, 0, bytemuck::cast_slice(&v[..n]));
    }

    /// Places every unit for this packet's frame: a compute pass before the scene pass that draws
    /// them. False when the packet has no tracks or the store is not whole here yet.
    pub fn compute(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, encoder: &mut wgpu::CommandEncoder, f: Option<&TracksFrame>) -> bool {
        self.placed = false;
        self.trails_on = false;
        self.people_on = false;
        let Some(f) = f else { return false };
        let p = pick(self.store.as_ref().map(|s| (s.id, s.whole())), self.held.as_ref().map(|h| h.id), f.id);
        if !p.keep_held {
            self.held = None;
        }
        self.from_held = p.from_held;
        self.follow_trails(device);
        // Fields, not `named`: the pass below sets `trails_on` while it reads the store.
        let Some(s) = (if self.from_held { self.held.as_ref() } else { self.store.as_ref().filter(|s| s.id == f.id && s.whole()) }) else { return false };
        let mut uniform = f.uniform.clone();
        // The trails' room and tolerance are this side's (`writeTracksUniform`).
        uniform[30] = s.trail_room.room;
        uniform[31] = s.trail_room.tolerance.to_bits();
        queue.write_buffer(&self.uniform, 0, bytemuck::cast_slice(&uniform));
        // Of the store drawn: a held one's meshes are not the next one's.
        queue.write_buffer(&self.mesh_count, 0, bytemuck::cast_slice(&[s.meshes.len() as u32, s.trail_room.room, 0, 0]));
        // Counters to zero and the draws' instance counts with them, in the encoder: each packet of a
        // present places afresh.
        encoder.clear_buffer(&s.counts, 0, None);
        encoder.copy_buffer_to_buffer(&s.args_init, 0, &s.args, 0, s.args_bytes);
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("tracks"), timestamp_writes: None });
        pass.set_pipeline(&self.place);
        pass.set_bind_group(0, &s.place_group, &[]);
        dispatch(&mut pass, s.tracks);
        // The uniform's lanes as `writeTracksUniform` fills them: the marks' seconds (0: their pass
        // does not run), trail seconds, weapons' streak, drop lines.
        let lane = |k: usize| f32::from_bits(f.uniform[k]);
        let mark_seconds = lane(34);
        if let Some((g, n)) = s.marks.as_ref().filter(|_| mark_seconds > 0.0) {
            pass.set_pipeline(&self.marks);
            pass.set_bind_group(0, g, &[]);
            dispatch(&mut pass, *n);
        }
        self.events = if s.want[EVENTS] > 0 { (f.uniform[48], f.uniform[49]) } else { (0, 0) };
        self.trails_on = lane(32) > 0.0 || lane(33) > 0.0 || mark_seconds > 0.0 || f.uniform[38] & 1 != 0;
        pass.set_pipeline(&self.finish);
        pass.set_bind_group(0, &s.finish_group, &[]);
        pass.dispatch_workgroups((s.meshes.len() as u32 + 2).div_ceil(64), 1, 1);
        drop(pass);
        // The people's meshes' instance counts into the draws of their blobs.
        self.people_on = f.uniform[38] & TRACKS_PEOPLE_BIT != 0 && s.people_args.is_some();
        if let Some(b) = s.people_args.as_ref().filter(|_| self.people_on) {
            for (i, &m) in s.people.iter().enumerate() {
                encoder.copy_buffer_to_buffer(&s.args, m as u64 * 16 + 4, b, i as u64 * 16 + 4, 4);
            }
        }
        let (read, state, of) = &mut self.trail_read;
        if state.load(Ordering::Acquire) == READ_FREE {
            // The most any pass needed since it was read last: the members' pictures are placed with cameras of their own.
            encoder.copy_buffer_to_buffer(&s.trail_args, 16, read, 0, 4);
            encoder.clear_buffer(&s.trail_args, 16, Some(4));
            state.store(READ_COPIED, Ordering::Release);
            *of = s.id;
        }
        self.placed = true;
        true
    }

    /// The units, inside the scene pass: one indirect instanced draw a mesh whole here, the solid
    /// parts (`see` false) or, after everything solid, the see-through ones.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, figures: &Figures, group: &wgpu::BindGroup, see: bool) {
        let Some(s) = self.active().filter(|_| self.placed) else { return };
        let mut cur = 0u8;
        for (i, &id) in s.meshes.iter().enumerate() {
            if s.run_room[i] == 0 {
                continue;
            }
            let guns = s.gun_group.as_ref().filter(|_| s.guns[i]);
            let Some((mesh, has_see)) = figures.mesh_whole(id) else { continue };
            if see && !has_see {
                continue;
            }
            figures.bind_mesh_guns(pass, id, see, group, &mut cur, 0, guns);
            pass.set_vertex_buffer(0, mesh.slice(..));
            pass.set_vertex_buffer(1, s.instances.slice(s.run_first[i] as u64 * INSTANCE_STRIDE as u64 * 4..));
            pass.draw_indirect(&s.args, i as u64 * 16);
        }
    }

    /// Whether people among the placed units show through walls this frame.
    pub fn has_people(&self) -> bool {
        self.placed && self.people_on
    }

    /// Those people as blobs, from the instances their figures are drawn from: pipeline and group are set (`Figures::draw_people`).
    pub fn draw_people(&self, pass: &mut wgpu::RenderPass<'_>) {
        let Some(s) = self.active().filter(|_| self.has_people()) else { return };
        let Some(args) = &s.people_args else { return };
        for (i, &m) in s.people.iter().enumerate() {
            if s.run_room[m as usize] == 0 {
                continue;
            }
            pass.set_vertex_buffer(0, s.instances.slice(s.run_first[m as usize] as u64 * INSTANCE_STRIDE as u64 * 4..));
            pass.draw_indirect(args, i as u64 * 16);
        }
    }

    /// The trails, drop lines, streaks and marks, inside the scene pass after the units: one
    /// indirect line draw (`drawTrails`), with the scene uniform at `plain` in `ring`.
    pub fn draw_trails(&self, pass: &mut wgpu::RenderPass<'_>, device: &wgpu::Device, ring: &wgpu::Buffer, plain: u64) {
        let Some(s) = self.active().filter(|_| self.placed && self.trails_on) else { return };
        let g = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("tracks trail"),
            layout: &self.trail_pipeline.get_bind_group_layout(0),
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: ring, offset: plain, size: wgpu::BufferSize::new(crate::figures::SCENE_UNIFORM_BYTES) }) }],
        });
        pass.set_pipeline(&self.trail_pipeline);
        pass.set_bind_group(0, &g, &[]);
        pass.set_vertex_buffer(0, s.trail.slice(..));
        pass.draw_indirect(&s.trail_args, 0);
    }

    /// Whether the store drawn has turrets with rows of their own (`Figures::want_guns`).
    pub fn has_guns(&self) -> bool {
        self.store.as_ref().is_some_and(|s| s.gun_group.is_some())
    }

    /// The shots, flashes and bursts under way (`drawEvents`), inside the scene pass after the trails: one instanced draw.
    pub fn draw_events(&self, pass: &mut wgpu::RenderPass<'_>) {
        let Some(s) = self.active().filter(|_| self.placed && self.events.1 > 0) else { return };
        // Never past what is there, whatever the packet says.
        let have = (s.want[EVENTS] / (TRACKS_EVENT_F32 as u64 * 4)) as u32;
        let (first, last) = (self.events.0.min(have), self.events.0.saturating_add(self.events.1).min(have));
        if first >= last {
            return;
        }
        pass.set_pipeline(&self.event_pipeline);
        pass.set_bind_group(0, &s.event_group, &[]);
        pass.set_vertex_buffer(0, s.bufs[EVENTS].slice(..));
        pass.draw(0..TRACKS_EVENT_VERTS, first..last);
    }

    /// The far-off glyphs' run (symbols, weapons, decoys), over everything in the scene: one
    /// indirect quad draw with the glyph pipeline (`drawGlyphs`); its count is after the meshes' draws.
    pub fn draw_glyphs(&self, pass: &mut wgpu::RenderPass<'_>, figures: &Figures, group: &wgpu::BindGroup) {
        let Some(s) = self.active().filter(|_| self.placed) else { return };
        figures.draw_glyphs_indirect(pass, group, &s.instances, s.glyph_first as u64 * INSTANCE_STRIDE as u64 * 4, &s.args, s.meshes.len() as u64 * 16);
    }
}

#[cfg(test)]
mod tests {
    use super::{head_words, hold_fits, mesh_words, pick, retable_need, whole, Pick, TrailRoom, ARRAYS, BEGIN, HOLD_MAX_BYTES, MESH_GUNS, MESH_PEOPLE, RETABLE};

    /// The last load's units are held while the next comes by the card's room, not up to 2 GiB: a 3 GB store on a card
    /// with room is held (drawn on), one with no room beside the next load's rows is not; without a budget 2 GiB.
    #[test]
    fn held_store_follows_the_cards_room() {
        const GB: u64 = 1 << 30;
        assert_eq!(HOLD_MAX_BYTES, 2 * GB);
        assert!(!hold_fits(3 * GB, None));
        assert!(hold_fits(2 * GB, None));
        // 3 GB held, the next store as large beside it: 6 GB of room needed.
        assert!(hold_fits(3 * GB, Some(10 * GB)));
        assert!(!hold_fits(3 * GB, Some(5 * GB)));
        // A small store with little room: still held.
        assert!(hold_fits(200 << 20, Some(GB)));
    }
    use crate::generated::TRAIL_TOLERANCE_PX;

    #[test]
    fn the_trail_buffer_follows_the_need_and_a_full_card_makes_trails_coarser() {
        let mut r = TrailRoom::new(4293, 1 << 30);
        // 43 battles: 9 MB instead of 128.
        assert!(r.room as u64 * super::TRAIL_VERTEX_BYTES < 10_000_000);
        r.needed(r.room / 2);
        assert_eq!(r.want, r.room);
        r.needed(r.room * 2);
        assert_eq!(r.want, r.room * 3);
        r.room = r.want;
        r.needed(r.room / 2);
        assert_eq!((r.want, r.tolerance), (r.room, TRAIL_TOLERANCE_PX));
        r.refused();
        r.needed(r.room * 2);
        assert_eq!(r.want, r.room);
        assert_eq!(r.tolerance, TRAIL_TOLERANCE_PX * 2.0);
        r.room = r.first * 4;
        r.needed(1000);
        assert_eq!((r.want, r.tolerance), (r.first, TRAIL_TOLERANCE_PX));
        // Nothing overflows, whatever a counter says.
        let mut r = TrailRoom::new(u32::MAX, 1 << 40);
        r.needed(u32::MAX);
        assert_eq!(r.want, r.most);
    }

    #[test]
    fn a_new_dataset_keeps_the_old_figures_until_the_new_store_is_whole() {
        // The team map switched: store 2 uploading, store 1 held, the page names 1: drawn from it.
        assert_eq!(pick(Some((2, false)), Some(1), 1), Pick { keep_held: true, from_held: true });
        // Store 2 whole and named: the held one goes.
        assert_eq!(pick(Some((2, true)), Some(1), 2), Pick { keep_held: false, from_held: false });
        // Named before it is whole: nothing placed from it yet, the held one kept.
        assert_eq!(pick(Some((2, false)), Some(1), 2), Pick { keep_held: true, from_held: false });
        // Nothing sent yet after the switch (the store was cleared): the held one drawn.
        assert_eq!(pick(None, Some(1), 1), Pick { keep_held: true, from_held: true });
        // No held store: the current one as before.
        assert_eq!(pick(Some((3, true)), None, 3), Pick { keep_held: false, from_held: false });
    }

    /// 2026-12-22: the people's flag was the id's bit 30 and taken off every id here; the model worker's meshes have ids
    /// from 1 << 30, so they were looked for under another id and no unit the card placed was drawn in the app. The ids
    /// come through whole (the worker's, a dart's below 0), the flags in their own words.
    #[test]
    fn mesh_ids_keep_every_bit_and_flags_ride_beside_them() {
        let worker = 1u32 << 30;
        let dart = (-4i32) as u32;
        let head = head_words(BEGIN);
        let mut all = vec![0u32; head];
        all.extend_from_slice(&[worker + 3, dart, 7]);
        all.extend_from_slice(&[MESH_PEOPLE, 0, MESH_GUNS | MESH_PEOPLE]);
        all.extend_from_slice(&[0; 8]);
        let (ids, flags) = mesh_words(&all, head, 3);
        assert_eq!(ids, vec![worker + 3, dart, 7]);
        assert_eq!(flags, vec![MESH_PEOPLE, 0, MESH_GUNS | MESH_PEOPLE]);
    }

    #[test]
    fn models_that_came_late_send_the_table_again_not_the_keys() {
        // A whole store's arrays: tracks, keys, keys (2), attitudes, marks, colours, guns, events.
        let old = [64_000u64, 300_000_000, 0, 57_000_000, 1_600, 400, 9_000, 2_000_000];
        // The re-table names the table and the colours; everything else is the old store's.
        let sizes = [64_000u64, 0, 0, 0, 0, 400, 0, 0];
        let need = retable_need(&sizes, &old).unwrap();
        assert_eq!(need, sizes);
        // Whole once the table and the colours are there: the keys never came again.
        let mut got = [0u64; ARRAYS];
        assert!(!whole(&need, &got));
        got[0] = 64_000;
        assert!(!whole(&need, &got));
        got[5] = 400;
        assert!(whole(&need, &got));
        // It may not send what it shares, nor more than the buffer holds.
        assert!(retable_need(&[64_000, 4, 0, 0, 0, 0, 0, 0], &old).is_err());
        assert!(retable_need(&[64_004, 0, 0, 0, 0, 0, 0, 0], &old).is_err());
        // Its meshes start a word later: after the store it shares with.
        assert_eq!(head_words(RETABLE), head_words(BEGIN) + 1);
    }
}
