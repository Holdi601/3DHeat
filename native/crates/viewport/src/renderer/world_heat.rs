//! Surface and volume heat (`src/render/worldHeat.ts` says what they are), as the WebGPU renderer
//! draws them: `GpuWorldHeat` (src/render/webgpu/worldHeat.ts), driven as its `drawWorldHeat` and
//! `binWorld` drive it, with the same WGSL (`wgsl/world_*.wgsl`, exported from the engine).
//!
//! Each packet's rows go into a grid fixed in the world (the splat's own vertex shader as a compute
//! pass); a publish folds the sums into a 3D texture over the next frames (a budget of kernel taps
//! a frame) and shows it when done. The field shown keeps the grid it was folded on, so a grid of
//! new settings builds behind it and the picture never goes blank. The paint reads it at every
//! visible surface into the heat target, the cloud ray-marches it into a target of its own laid
//! over the picture in the composite; the first field fades in over the sprites.
//!
//! What differs from the web: packets that queued up are taken in one encoder, so every uniform
//! goes through the frame's ring and every array written for a pass is a buffer of its own; the
//! pipelines are made on a thread of their own when the viewport starts (`ready`), so no frame
//! waits for the ray-march's compile; a fold under way asks the viewport for frames itself.

use std::sync::OnceLock;

use super::*;
use crate::packet::{WorldBars, WorldBricks, WorldFold, WorldFrame};

/// Words of brick sums written into the grid a frame (`UPLOAD_BYTES_PER_FRAME` on the web: 8 MB).
const BRICK_WORDS_PER_FRAME: usize = 2 << 20;

const W_BIN: &str = include_str!("../../wgsl/world_bin.wgsl");
const W_STAMP: &str = include_str!("../../wgsl/world_stamp.wgsl");
const W_LINES: &str = include_str!("../../wgsl/world_lines.wgsl");
const W_FOLD: &str = include_str!("../../wgsl/world_fold.wgsl");
const W_PAINT: &str = include_str!("../../wgsl/world_paint.wgsl");
const W_MARCH: &str = include_str!("../../wgsl/world_march.wgsl");
const W_BLIT: &str = include_str!("../../wgsl/world_blit.wgsl");
const W_BARS_FOLD: &str = include_str!("../../wgsl/world_bars_fold.wgsl");
const W_BARS: &str = include_str!("../../wgsl/world_bars.wgsl");
const W_BARS_HALO: &str = include_str!("../../wgsl/world_bars_halo.wgsl");

const PARAM_BYTES: usize = 64;
const FOLD_PARAM_BYTES: usize = 32;
const CLOUD_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
const METER_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::R32Float;
const FIELD_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;

/// Which compute pipeline bins a frame's rows (`WorldBinKind`).
#[derive(Clone, Copy, PartialEq, Eq)]
enum BinKind {
    Bin,
    Stamp,
    Lines,
}

pub(super) struct Pipes {
    bin: wgpu::ComputePipeline,
    stamp: wgpu::ComputePipeline,
    lines: wgpu::ComputePipeline,
    across: wgpu::ComputePipeline,
    up: wgpu::ComputePipeline,
    /// The paint into each heat target format (one channel and four), mixed in by the fade.
    paint: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    march: wgpu::RenderPipeline,
    blit: wgpu::RenderPipeline,
    /// Bars (`webgpu/worldBars.ts`): the field folded into a list of bars, and their draw.
    bars_fold: wgpu::ComputePipeline,
    /// What glows, a quarter the size (`BARS_HALO_WGSL`): the blit blurs it into the halo.
    bars_halo: wgpu::RenderPipeline,
    bars: wgpu::RenderPipeline,
}

fn build(device: &wgpu::Device, heat_formats: [wgpu::TextureFormat; 2], out_format: wgpu::TextureFormat) -> Pipes {
    let m_fold = module(device, "world heat fold", W_FOLD);
    let m_paint = module(device, "world heat paint", W_PAINT);
    let m_march = module(device, "world heat cloud", W_MARCH);
    let m_blit = module(device, "world heat blit", W_BLIT);
    // Over the sprites while it fades in: the paint mixed in by the blend constant (1: the paint alone).
    let mix = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Constant, dst_factor: wgpu::BlendFactor::OneMinusConstant, operation: wgpu::BlendOperation::Add };
    let paint = heat_formats
        .into_iter()
        .map(|f| (f, render_pipe(device, &m_paint, "vsFull", "fsPaint", f, Some(wgpu::BlendState { color: mix, alpha: mix }), &[], None)))
        .collect();
    let target = |format| Some(wgpu::ColorTargetState { format, blend: None, write_mask: wgpu::ColorWrites::ALL });
    let march = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("world heat cloud"),
        layout: None,
        vertex: wgpu::VertexState { module: &m_march, entry_point: Some("vsFull"), buffers: &[], compilation_options: Default::default() },
        fragment: Some(wgpu::FragmentState {
            module: &m_march,
            entry_point: Some("fsMarch"),
            targets: &[target(CLOUD_FORMAT), target(METER_FORMAT)],
            compilation_options: Default::default(),
        }),
        primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    });
    let over = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add };
    let m_bars = module(device, "bars", W_BARS);
    // Four samples a pixel, nearer larger (`GPU_DEPTH_TEST`); the scene's depth cuts them a pixel at a time.
    let bars_depth = wgpu::DepthStencilState {
        format: DEPTH_FORMAT,
        depth_write_enabled: Some(true),
        depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
        stencil: Default::default(),
        bias: Default::default(),
    };
    Pipes {
        bars_fold: compute(device, &module(device, "bars fold", W_BARS_FOLD), "csBars"),
        bars: device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("bars"),
            layout: None,
            vertex: wgpu::VertexState { module: &m_bars, entry_point: Some("vsBars"), buffers: &[], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState { module: &m_bars, entry_point: Some("fsBars"), targets: &[target(CLOUD_FORMAT), target(CLOUD_FORMAT)], compilation_options: Default::default() }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: Some(bars_depth),
            multisample: wgpu::MultisampleState { count: BARS_SAMPLES, ..Default::default() },
            multiview_mask: None,
            cache: None,
        }),
        bars_halo: render_pipe(device, &module(device, "bars halo", W_BARS_HALO), "vsFull", "fsHalo", CLOUD_FORMAT, None, &[], None),
        bin: compute(device, &module(device, "world heat bin", W_BIN), "csWorld"),
        stamp: compute(device, &module(device, "world heat stamp", W_STAMP), "csWorld"),
        lines: compute(device, &module(device, "world heat lines", W_LINES), "csWorld"),
        across: compute(device, &m_fold, "csAcross"),
        up: compute(device, &m_fold, "csUp"),
        paint,
        march,
        blit: render_pipe(device, &m_blit, "vsFull", "fsBlit", out_format, Some(wgpu::BlendState { color: over, alpha: over }), &[], None),
    }
}

/// The bars (`GpuBars`): their list (a record a bar with heat), the indirect draw's arguments (the
/// count filled in on the GPU, never read back), every bar's density for the exposure meter, and the
/// colour and depth targets at the scene's size.
struct Bars {
    list: wgpu::Buffer,
    cap: u64,
    args: wgpu::Buffer,
    meter: (wgpu::Texture, wgpu::TextureView),
    size: (u32, u32),
    /// The halo's strength last drawn (0: none).
    halo: f32,
    /// What the list was folded from: the field shown, the layout, the ground, the radius.
    key: Option<(u32, u32, u32, u32, u32, u32)>,
    verts: u32,
}

/// What each view (the host's, every video member's) draws its cloud and bars into, and whether
/// its last frame did: swapped in with the rest of a member's view (`member_view.rs`). Kept on the
/// renderer, a member looking round drew its cloud and bars into the host's, and the host's next
/// frame that only laid its picture together showed the member's (user 2026-12-20).
#[derive(Default)]
pub struct WorldViewTargets {
    cloud: Option<CloudTargets>,
    cloud_shown: bool,
    cloud_fade: f32,
    bars: Option<BarTargets>,
    bars_shown: bool,
}

/// The cloud's colour and meter targets, at the heat target's size.
type CloudTargets = ((u32, u32), wgpu::TextureView, wgpu::Texture, wgpu::TextureView, wgpu::Texture);

/// The bars' targets: the resolved colour and glow, the multisampled colour, glow and depth drawn into,
/// and the glow a quarter the size (the halo's).
struct BarTargets {
    size: (u32, u32),
    colour: (wgpu::Texture, wgpu::TextureView),
    glow: (wgpu::Texture, wgpu::TextureView),
    colour_ms: wgpu::TextureView,
    glow_ms: wgpu::TextureView,
    depth_ms: wgpu::TextureView,
    halo: (wgpu::Texture, wgpu::TextureView),
}

/// The bar grid on a field's (`barLayout`): field cells a bar is across, bars across x and z, a bar's width.
/// Hexagons: rows 1.5 corners apart, one more column and row for the half-hexagon offsets.
fn bar_layout(nx: u32, nz: u32, cell: f32, radius: f32, max: u32, hex: bool) -> (u32, u32, u32, f32) {
    let counts = |k: u32| {
        if hex {
            (nx.div_ceil(k) + 1, (nz as f64 / (1.5 * k as f64 / 3f64.sqrt())).ceil() as u32 + 1)
        } else {
            (nx.div_ceil(k), nz.div_ceil(k))
        }
    };
    let mut k = ((radius.max(0.0) / cell.max(1e-9)).round() as u32).max(1);
    while counts(k).0 as u64 * counts(k).1 as u64 > max as u64 {
        k += 1;
    }
    let (bx, bz) = counts(k);
    (k, bx, bz, k as f32 * cell)
}

/// A grid's place and size (`WorldGrid`): the field shown keeps the one it was folded on.
#[derive(Clone, Copy, PartialEq)]
struct Geo {
    id: u32,
    channels: u32,
    nx: u32,
    ny: u32,
    nz: u32,
    min_x: f32,
    min_z: f32,
    cell: f32,
    /// The grid's bottom and top, world heights.
    y0: f32,
    y1: f32,
    uniform_y: bool,
    /// The radius the grid was made for (the bars' width on a bar grid): the field shown is laid out
    /// into bars by its own, not by a build of new settings still under way.
    radius: f32,
    /// Rows counted in their own cell (a bar grid's one-tap fold, not stamped): a cell's bar value is
    /// every layer's sum.
    sum_layers: bool,
}

impl Geo {
    fn cells(&self) -> u64 {
        self.nx as u64 * self.ny as u64 * self.nz as u64
    }
}

/// The grid being built: the 64-bit sums, the pass between the folds, the field being folded.
struct Build {
    geo: Geo,
    sums: wgpu::Buffer,
    across: wgpu::Buffer,
    back: (wgpu::Texture, wgpu::TextureView),
    /// The layers' edges relative to the bottom (the view shaders') and in world heights (the bin's).
    edges_rel: wgpu::Buffer,
    edges_abs: wgpu::Buffer,
}

/// The field shown, with its grid and layer edges.
struct Front {
    geo: Geo,
    field: (wgpu::Texture, wgpu::TextureView),
    edges_rel: wgpu::Buffer,
    look: Look,
}

/// What a shown field's colours hang on besides the colour scale (render/worldHeat.ts `WorldLook`): the
/// difference's sign, the team colours, the rate map's sums and the gain its rows were binned at. A field is drawn
/// with the look it was folded for until the next one is shown: with the packet's, a switch to Difference showed
/// the old field in the new mode's colours for as long as the new one took to build (user test 2026-12-12, H4).
#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) struct Look {
    pub signed: bool,
    pub teams: bool,
    pub rate: bool,
    pub gain: f32,
}

impl Look {
    pub fn of(p: &Packet) -> Look {
        Look { signed: p.f(F_MODE) as u32 == 1 || p.flag(F_SIGNED), teams: p.flag(F_TEAM_COLORS), rate: p.flag(F_RATE_ON), gain: p.f(F_HEAT_GAIN) }
    }
}

/// A fold under way: its phase, the next layer, the weights it folds with.
struct Fold {
    /// The packet whose publish it folds (`shown_seq` once shown).
    seq: u32,
    look: Look,
    across: bool,
    next: u32,
    t: u32,
    ty: u32,
    taps: wgpu::Buffer,
}

pub struct WorldHeat {
    /// Made on a thread of their own; None inside: one failed, and world heat stays off here.
    pipes: Arc<OnceLock<Option<Pipes>>>,
    field_sampler: wgpu::Sampler,
    build: Option<Build>,
    front: Option<Front>,
    /// The last layer edges sent, with their grid's id, and the last fold weights.
    edges: Option<(u32, Vec<f32>)>,
    weights: Option<WorldFold>,
    fold: Option<Fold>,
    /// Published while a fold was under way: folded next, with the weights and packet of then.
    again: Option<(WorldFold, u32, Look)>,
    /// The packet whose publish the field shown was folded for: the page meters the exposure once
    /// the field of its first publish is shown (`worldHeatSwaps`).
    pub shown_seq: u32,
    /// Rows of the build whose chunks did not have their filter or value columns yet: binned once
    /// they do (the web uploads them on the spot), then published again.
    deferred: Vec<crate::packet::PlanEntry>,
    /// Folds finished (a new field shown each time), publishes taken.
    pub swaps: u32,
    pub publishes: u32,
    /// The cloud's colour and meter targets, at the heat target's size.
    cloud: Option<CloudTargets>,
    /// The cloud was drawn on the last frame that drew: the composite lays it over the picture.
    pub cloud_shown: bool,
    /// How far the cloud has faded in over the sprites, 0..1.
    cloud_fade: f32,
    /// The bars' list, meter and targets (`world_bars`), and whether they are what the composite lays over.
    bars: Option<Bars>,
    /// The bars' targets at the picture's size (each view its own, `WorldViewTargets`).
    bar_targets: Option<BarTargets>,
    pub bars_shown: bool,
    /// The largest grid buffer binding and 3D texture side (`worldHeatLimits`).
    pub max_binding: u64,
    pub max_3d: u32,
    /// The cloud from heat bricks (`WorldFrame.bricks`): the core's brick store, the sums being laid
    /// off the render thread (version, grid, reply), the sums being written a slice a frame (words,
    /// written so far, version), and the version and grid last written whole.
    pub brick_store: Option<Arc<heat3d_core::bricks::BrickStore>>,
    brick_job: Option<(u32, u32, std::sync::mpsc::Receiver<anyhow::Result<Vec<u32>>>)>,
    brick_upload: Option<(Vec<u32>, usize, u32)>,
    brick_done: (u32, u32),
}

impl WorldHeat {
    /// Starts making the pipelines, off the caller's thread.
    pub(super) fn new(device: &wgpu::Device, heat_formats: [wgpu::TextureFormat; 2], out_format: wgpu::TextureFormat) -> Self {
        let pipes: Arc<OnceLock<Option<Pipes>>> = Arc::default();
        let (d, slot) = (device.clone(), pipes.clone());
        let made = std::thread::Builder::new().name("world heat pipelines".into()).spawn(move || {
            let invalid = d.push_error_scope(wgpu::ErrorFilter::Validation);
            let p = build(&d, heat_formats, out_format);
            match pollster::block_on(invalid.pop()) {
                Some(e) => {
                    crate::report_gpu("viewport: the world heat pipelines failed", &format!("{e}"));
                    let _ = slot.set(None);
                }
                None => {
                    let _ = slot.set(Some(p));
                }
            }
        });
        if made.is_err() {
            let _ = pipes.set(None);
        }
        let l = device.limits();
        Self {
            pipes,
            field_sampler: device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("world heat field"),
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                address_mode_u: wgpu::AddressMode::ClampToEdge,
                address_mode_v: wgpu::AddressMode::ClampToEdge,
                address_mode_w: wgpu::AddressMode::ClampToEdge,
                ..Default::default()
            }),
            build: None,
            front: None,
            edges: None,
            weights: None,
            fold: None,
            again: None,
            shown_seq: 0,
            deferred: Vec::new(),
            swaps: 0,
            publishes: 0,
            cloud: None,
            cloud_shown: false,
            cloud_fade: 1.0,
            bars: None,
            bar_targets: None,
            bars_shown: false,
            max_binding: (l.max_storage_buffer_binding_size as u64).min(l.max_buffer_size),
            // At most WebGPU's default side (D3D12's own limit), as the web engine's grid has it: the
            // same data then gets the same grid on both.
            max_3d: l.max_texture_dimension_3d.min(2048),
            brick_store: None,
            brick_job: None,
            brick_upload: None,
            brick_done: (0, 0),
        }
    }

    /// Puts a view's cloud and bars targets in place of these (and these into `s`): the grid, the
    /// field and the bars' list are the world's, the same for every camera.
    pub(super) fn swap_view(&mut self, s: &mut WorldViewTargets) {
        std::mem::swap(&mut self.cloud, &mut s.cloud);
        std::mem::swap(&mut self.cloud_shown, &mut s.cloud_shown);
        std::mem::swap(&mut self.cloud_fade, &mut s.cloud_fade);
        std::mem::swap(&mut self.bar_targets, &mut s.bars);
        std::mem::swap(&mut self.bars_shown, &mut s.bars_shown);
    }

    /// The pipelines are made: Some(true), or failed: Some(false); None while they are being made.
    pub fn ready(&self) -> Option<bool> {
        self.pipes.get().map(|p| p.is_some())
    }

    fn pipes(&self) -> Option<&Pipes> {
        self.pipes.get().and_then(|p| p.as_ref())
    }

    /// A fold is under way: frames are wanted until it is done.
    pub fn folding(&self) -> bool {
        self.fold.is_some()
    }

    /// Rows of the build wait for their chunks' columns: the page keeps sending frames.
    pub fn waiting(&self) -> bool {
        !self.deferred.is_empty() || self.brick_job.is_some() || self.brick_upload.is_some()
    }

    /// A field is shown (`worldHeatShown`: the engine keeps the sprites until one is).
    pub fn shown(&self) -> bool {
        self.front.is_some()
    }

    /// The look the field shown was folded for (`Look`), else this packet's.
    pub(super) fn look(&self, p: &Packet) -> Look {
        self.front.as_ref().map_or_else(|| Look::of(p), |f| f.look)
    }

    /// Bytes the bars hold: their list and their meter.
    pub fn bars_bytes(&self) -> u64 {
        self.bars.as_ref().map_or(0, |b| b.list.size() + b.size.0 as u64 * b.size.1 as u64 * 4)
    }

    /// Bytes held: the grid being built (sums, the pass between the folds, the field being folded) and the field shown.
    pub fn bytes(&self) -> u64 {
        let b = self.build.as_ref().map_or(0, |b| b.geo.cells() * (b.geo.channels as u64 * 12 + 8));
        b + self.front.as_ref().map_or(0, |f| f.geo.cells() * 8)
    }

    /// Free what builds a grid; the field shown stays.
    fn release_build(&mut self) {
        self.build = None;
        self.fold = None;
        self.again = None;
        self.deferred.clear();
        self.brick_job = None;
        self.brick_upload = None;
        self.brick_done = (0, 0);
    }

    /// Free the grid and the field shown (the cloud's targets stay).
    pub fn release(&mut self) {
        self.release_build();
        self.front = None;
        self.edges = None;
        self.weights = None;
        self.cloud_shown = false;
        self.bars_shown = false;
        if let Some(b) = self.bars.as_mut() {
            b.key = None;
        }
    }

    /// The grid's buffers for this frame's, made again when its size or channels change. False when they cannot be.
    fn ensure(&mut self, device: &wgpu::Device, w: &WorldFrame) -> bool {
        if self.build.as_ref().is_some_and(|b| b.geo.id == w.grid_id && b.geo.channels == w.channels) {
            return true;
        }
        self.release_build();
        let Some((_, edges)) = self.edges.as_ref().filter(|e| e.0 == w.grid_id) else { return false };
        let (nx, ny, nz) = (w.nx, w.ny, w.nz);
        if nx == 0 || ny == 0 || nz == 0 || edges.len() != ny as usize + 1 || !(w.channels == 1 || w.channels == 4) {
            return false;
        }
        let geo = Geo {
            id: w.grid_id,
            channels: w.channels,
            nx,
            ny,
            nz,
            min_x: w.min_x,
            min_z: w.min_z,
            cell: w.cell,
            y0: edges[0],
            y1: edges[ny as usize],
            uniform_y: w.has(WORLD_UNIFORM_Y),
            radius: w.radius,
            sum_layers: w.bars.is_some() && !w.has(WORLD_FLAG_STAMP) && self.weights.as_ref().is_some_and(|f| f.t == 0 && f.ty == 0),
        };
        let cells = geo.cells();
        let sum_bytes = cells * w.channels as u64 * 8;
        if sum_bytes > self.max_binding || !crate::occlusion::buffer_fits(device, sum_bytes) || nx.max(ny).max(nz) > self.max_3d {
            return false;
        }
        // A grid the card has no room for is let go, not drawn into.
        let oom = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let storage = wgpu::BufferUsages::STORAGE;
        let sums = device.create_buffer(&wgpu::BufferDescriptor { label: Some("world heat sums"), size: sum_bytes, usage: storage | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        let across = device.create_buffer(&wgpu::BufferDescriptor { label: Some("world heat across"), size: cells * w.channels as u64 * 4, usage: storage, mapped_at_creation: false });
        let back = field_texture(device, &geo);
        // At least four floats, as the web's 16-byte buffers.
        let words = |v: Vec<f32>| -> Vec<f32> {
            let mut v = v;
            v.resize(v.len().max(4), 0.0);
            v
        };
        let y0 = edges[0] as f64;
        let rel = words(edges.iter().map(|e| (*e as f64 - y0) as f32).collect());
        let abs = words(edges.clone());
        let edges_rel = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some("world heat layers"), contents: bytemuck::cast_slice(&rel), usage: storage });
        let edges_abs = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some("world heat layers (world)"), contents: bytemuck::cast_slice(&abs), usage: storage });
        if let Some(e) = pollster::block_on(oom.pop()) {
            crate::report_memory("viewport: no room for the world heat grid", &format!("{nx} x {ny} x {nz}: {e}"));
            return false;
        }
        self.build = Some(Build { geo, sums, across, back, edges_rel, edges_abs });
        true
    }

    /// Start folding the sums into a new field, done over the next frames by `step`.
    fn publish(&mut self, device: &wgpu::Device, seq: u32, look: Look) {
        let Some(weights) = self.weights.clone() else { return };
        // One under way finishes first, then this one starts (a played window that publishes
        // faster than a fold takes would otherwise never show a field).
        if self.fold.is_some() {
            self.again = Some((weights, seq, look));
            return;
        }
        self.start(device, weights, seq, look);
    }

    fn start(&mut self, device: &wgpu::Device, w: WorldFold, seq: u32, look: Look) {
        let mut taps = w.taps;
        taps.resize(taps.len().max(4), 0.0);
        let taps = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some("world heat taps"), contents: bytemuck::cast_slice(&taps), usage: wgpu::BufferUsages::STORAGE });
        self.fold = Some(Fold { seq, look, across: true, next: 0, t: w.t, ty: w.ty, taps });
    }

    /// This frame's share of the fold (`step`): as many layers as `WORLD_FOLD_TAPS_PER_FRAME`
    /// allows, across then up, the field shown when the last layer is up.
    fn step(&mut self, device: &wgpu::Device, ring: &mut Ring, encoder: &mut wgpu::CommandEncoder) {
        let made = self.pipes.clone();
        let (Some(pipes), Some(b), Some(job)) = (made.get().and_then(|p| p.as_ref()), self.build.as_mut(), self.fold.as_mut()) else { return };
        let g = b.geo;
        let plane = g.nx as u64 * g.nz as u64 * g.channels as u64;
        let max_groups = device.limits().max_compute_workgroups_per_dimension;
        let mut budget = WORLD_FOLD_TAPS_PER_FRAME as i64;
        let mut work: Vec<(bool, u64, u32)> = Vec::new();
        let mut done = false;
        for _ in 0..2 {
            if budget <= 0 || done {
                break;
            }
            let per_layer = plane * if job.across { (2 * job.t as u64 + 1).pow(2) } else { 2 * job.ty as u64 + 1 };
            let left = g.ny - job.next;
            let layers = (budget / per_layer.max(1) as i64).clamp(1, left as i64).min(max_groups as i64) as u32;
            budget -= layers as i64 * per_layer as i64;
            let mut fp = [0u32; FOLD_PARAM_BYTES / 4];
            fp[..4].copy_from_slice(&[g.nx, g.ny, g.nz, g.channels]);
            for (k, v) in [job.t as f32, job.ty as f32, 1.0 / WORLD_SCALE, job.next as f32].into_iter().enumerate() {
                fp[4 + k] = v.to_bits();
            }
            work.push((job.across, ring.push(bytemuck::cast_slice(&fp), 256), layers));
            job.next += layers;
            if job.next >= g.ny {
                if job.across {
                    job.across = false;
                    job.next = 0;
                } else {
                    done = true;
                }
            }
        }
        let binds: Vec<wgpu::BindGroup> = work
            .iter()
            .map(|(across, off, _)| {
                let pipe = if *across { &pipes.across } else { &pipes.up };
                let p = ring.binding(*off, FOLD_PARAM_BYTES);
                let entries = if *across {
                    vec![
                        wgpu::BindGroupEntry { binding: 0, resource: p },
                        wgpu::BindGroupEntry { binding: 1, resource: b.sums.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 2, resource: b.across.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 3, resource: job.taps.as_entire_binding() },
                    ]
                } else {
                    vec![
                        wgpu::BindGroupEntry { binding: 0, resource: p },
                        wgpu::BindGroupEntry { binding: 3, resource: job.taps.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&b.back.1) },
                        wgpu::BindGroupEntry { binding: 5, resource: b.across.as_entire_binding() },
                    ]
                };
                device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("world heat fold"), layout: &pipe.get_bind_group_layout(0), entries: &entries })
            })
            .collect();
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("world heat fold"), timestamp_writes: None });
            for ((across, _, layers), bg) in work.iter().zip(&binds) {
                pass.set_pipeline(if *across { &pipes.across } else { &pipes.up });
                pass.set_bind_group(0, bg, &[]);
                pass.dispatch_workgroups(g.nx.div_ceil(8), g.nz.div_ceil(8), *layers);
            }
        }
        if done {
            // The folded field is shown from now on; the old one becomes the next one folded into
            // where it is of this grid, else it goes.
            let reuse = self.front.take().filter(|o| o.geo == g).map(|o| o.field);
            let next = reuse.unwrap_or_else(|| field_texture(device, &g));
            let folded = std::mem::replace(&mut b.back, next);
            self.front = Some(Front { geo: g, field: folded, edges_rel: b.edges_rel.clone(), look: job.look });
            self.swaps += 1;
            self.shown_seq = job.seq;
            self.fold = None;
            if let Some((again, seq, look)) = self.again.take() {
                self.start(device, again, seq, look);
            }
        }
    }

    /// The cloud over the picture, for the composite pass: its pipeline and bindings (its fade in the ring).
    pub(super) fn cloud_group(&self, device: &wgpu::Device, sampler: &wgpu::Sampler, ring: &mut Ring) -> Option<(wgpu::RenderPipeline, wgpu::BindGroup)> {
        if !self.cloud_shown {
            return None;
        }
        let pipes = self.pipes()?;
        // The bars' halo round what glows; the cloud has none (its own texture bound in its place, strength 0).
        let (view, halo, k) = if self.bars_shown {
            let b = self.bars.as_ref()?;
            let c = self.bar_targets.as_ref()?;
            let (hw, hh) = (c.halo.0.width() as f32, c.halo.0.height() as f32);
            (&c.colour.1, &c.halo.1, [self.cloud_fade, b.halo, 1.0 / hw, 1.0 / hh])
        } else {
            let c = &self.cloud.as_ref()?.1;
            (c, c, [self.cloud_fade, 0.0, 0.0, 0.0])
        };
        let off = ring.push(bytemuck::cast_slice(&k), 256);
        let g = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("world heat blit"),
            layout: &pipes.blit.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(sampler) },
                wgpu::BindGroupEntry { binding: 2, resource: ring.binding(off, 16) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(halo) },
            ],
        });
        Some((pipes.blit.clone(), g))
    }

    /// The meter holds the bars, one a texel (`meter`).
    pub(super) fn meter_is_bars(&self) -> bool {
        self.cloud_shown && self.bars_shown
    }

    /// The cloud's meter (the densest value along each ray), read for the exposure in place of the heat target.
    pub(super) fn meter(&self) -> Option<(&wgpu::Texture, (u32, u32))> {
        if !self.cloud_shown {
            return None;
        }
        if self.bars_shown {
            return self.bars.as_ref().map(|b| (&b.meter.0, b.size));
        }
        self.cloud.as_ref().map(|c| (&c.2, c.0))
    }
}

fn field_texture(device: &wgpu::Device, g: &Geo) -> (wgpu::Texture, wgpu::TextureView) {
    let t = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("world heat field"),
        size: wgpu::Extent3d { width: g.nx, height: g.ny, depth_or_array_layers: g.nz },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D3,
        format: FIELD_FORMAT,
        usage: wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
    });
    let v = t.create_view(&Default::default());
    (t, v)
}

/// A column-major 4x4's inverse, in double precision (`invert4`); None when it has none.
fn invert4(m: &[f32]) -> Option<[f32; 16]> {
    let mut a = [[0f64; 8]; 4];
    for r in 0..4 {
        for c in 0..4 {
            a[r][c] = m[c * 4 + r] as f64;
        }
        a[r][4 + r] = 1.0;
    }
    for col in 0..4 {
        let pivot = (col..4).max_by(|&i, &j| a[i][col].abs().total_cmp(&a[j][col].abs()))?;
        if !(a[pivot][col].abs() > 1e-300) || !a[pivot][col].is_finite() {
            return None;
        }
        a.swap(col, pivot);
        let d = a[col][col];
        for k in 0..8 {
            a[col][k] /= d;
        }
        for r in 0..4 {
            if r != col {
                let f = a[r][col];
                for k in 0..8 {
                    a[r][k] -= f * a[col][k];
                }
            }
        }
    }
    let mut out = [0f32; 16];
    for r in 0..4 {
        for c in 0..4 {
            out[c * 4 + r] = a[r][4 + c] as f32;
        }
    }
    Some(out)
}

impl Renderer {
    /// The world heat's pipelines are made (Some(true)) or failed (Some(false)); None meanwhile.
    pub fn world_heat_ready(&self) -> Option<bool> {
        self.world_heat.ready()
    }

    /// A fold is under way: the viewport draws on until it is shown.
    pub fn world_heat_folding(&self) -> bool {
        self.world_heat.folding()
    }

    /// The page's view of it (`NativeRenderer.worldHeat*`): pipelines made (null while being made),
    /// a fold under way, a field shown, folds finished, publishes taken, bytes held, the limits the
    /// grid is sized in.
    pub fn world_heat_json(&self) -> String {
        let w = &self.world_heat;
        let ready = w.ready().map_or("null".to_string(), |r| r.to_string());
        format!(
            "{{\"ready\":{ready},\"folding\":{},\"waiting\":{},\"shown\":{},\"shownSeq\":{},\"swaps\":{},\"publishes\":{},\"bytes\":{},\"barsBytes\":{},\"maxBinding\":{},\"max3D\":{}}}",
            w.folding(),
            w.waiting(),
            w.shown(),
            w.shown_seq,
            w.swaps,
            w.publishes,
            w.bytes(),
            w.bars_bytes(),
            w.max_binding,
            w.max_3d
        )
    }

    /// The bin pass's kind for this packet (`drawWorldHeat`): line heat where there are routes, a
    /// stamp for wedges and the rate map, else a cell a row.
    fn world_kind(&self, p: &Packet, w: &WorldFrame) -> BinKind {
        if p.flag(F_LINE_HEAT) && !self.modes.lines.is_empty() {
            BinKind::Lines
        } else if w.has(WORLD_FLAG_STAMP) {
            BinKind::Stamp
        } else {
            BinKind::Bin
        }
    }

    /// A drawing packet's world heat: its rows into the grid, a publish asked for. True when there
    /// is a grid (`drawWorldHeat` up to the fold); false when there is none (the heat is cleared
    /// then, as on the web).
    pub(super) fn world_take(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, w: &WorldFrame) -> bool {
        if let Some(e) = &w.edges {
            self.world_heat.edges = Some((w.grid_id, e.clone()));
        }
        if let Some(f) = &w.fold {
            self.world_heat.weights = Some(f.clone());
        }
        // A member's view (`member_view.rs`) shows the host's field from its own camera: it never
        // bins, publishes or makes the grid again (the rows waiting for their columns included).
        if self.member_drawing {
            return self.world_heat.pipes().is_some() && self.world_heat.build.as_ref().is_some_and(|b| b.geo.id == w.grid_id && b.geo.channels == w.channels);
        }
        if self.world_heat.pipes().is_none() || !self.world_heat.ensure(&self.device, w) {
            return false;
        }
        let kind = self.world_kind(p, w);
        if w.has(WORLD_RESET) || !w.plan.is_empty() {
            let params = self.world_params(p, w, kind);
            if w.has(WORLD_RESET) {
                encoder.clear_buffer(&self.world_heat.build.as_ref().unwrap().sums, 0, None);
                // A fold of the sums just cleared would publish part of nothing: the next build publishes again.
                self.world_heat.fold = None;
                self.world_heat.again = None;
                self.world_heat.deferred.clear();
            }
            if !w.plan.is_empty() {
                let wait = self.world_bin(encoder, p, &w.plan, w, kind, params);
                self.world_heat.deferred.extend(wait);
            }
        }
        let mut publish = w.has(WORLD_PUBLISH);
        if let Some(b) = &w.bricks {
            publish |= self.world_bricks(b, w);
        }
        // Rows that waited for their chunks' columns, binned now that they are there (the same
        // settings: a change would have reset), and the field published again with them.
        if !w.has(WORLD_RESET) && !self.world_heat.deferred.is_empty() {
            let waiting = std::mem::take(&mut self.world_heat.deferred);
            let params = self.world_params(p, w, kind);
            let left = self.world_bin(encoder, p, &waiting, w, kind, params);
            publish |= left.len() < waiting.len();
            self.world_heat.deferred = left;
        }
        if publish {
            self.world_heat.publishes += 1;
            self.world_heat.publish(&self.device, p.seq, Look::of(p));
        }
        true
    }

    /// The cloud from heat bricks: a new set's sums laid from the core's octree off the render thread,
    /// then written into the grid a slice a frame between folds (`uploadStep` on the web). True when
    /// they are written whole: the field is published.
    fn world_bricks(&mut self, b: &WorldBricks, w: &WorldFrame) -> bool {
        let wh = &mut self.world_heat;
        let geo = wh.build.as_ref().unwrap().geo;
        let writing = wh.brick_upload.as_ref().map(|u| u.2);
        if wh.brick_job.is_none() && writing != Some(b.version) && wh.brick_done != (b.version, geo.id) {
            if let Some(store) = wh.brick_store.clone() {
                let g = heat3d_core::bricks::CloudGrid {
                    min_x: w.min_x as f64,
                    min_z: w.min_z as f64,
                    y0: geo.y0 as f64,
                    cell: w.cell as f64,
                    // The cloud's layers are even, a cell thick.
                    layer: ((geo.y1 - geo.y0) / geo.ny.max(1) as f32) as f64,
                    nx: geo.nx as usize,
                    ny: geo.ny as usize,
                    nz: geo.nz as usize,
                };
                let (key, ids, scale) = (b.key.clone(), b.ids.clone(), b.scale as f64);
                let place = [b.place[0] as f64, b.place[1] as f64, b.place[2] as f64];
                let (tx, rx) = std::sync::mpsc::channel();
                let spawned = std::thread::Builder::new().name("world-bricks".into()).spawn(move || {
                    let _ = tx.send(store.cloud(&key, &ids, &g, place, scale));
                });
                if spawned.is_ok() {
                    wh.brick_job = Some((b.version, geo.id, rx));
                }
            }
        }
        if let Some((v, gid, rx)) = &wh.brick_job {
            match rx.try_recv() {
                Ok(Ok(sums)) => {
                    if *gid == geo.id {
                        wh.brick_upload = Some((sums, 0, *v));
                    }
                    wh.brick_job = None;
                }
                Ok(Err(e)) => {
                    crate::report_error("viewport: world heat bricks did not build", &format!("{e:#}"));
                    // Not asked again for this set: the next one tries.
                    wh.brick_done = (*v, *gid);
                    wh.brick_job = None;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => {}
                Err(std::sync::mpsc::TryRecvError::Disconnected) => wh.brick_job = None,
            }
        }
        if wh.fold.is_some() {
            return false;
        }
        let Some((sums, at, v)) = wh.brick_upload.as_mut() else { return false };
        let buf = &wh.build.as_ref().unwrap().sums;
        if (sums.len() * 4) as u64 != buf.size() {
            wh.brick_upload = None;
            return false;
        }
        let n = (sums.len() - *at).min(BRICK_WORDS_PER_FRAME);
        self.queue.write_buffer(buf, (*at * 4) as u64, bytemuck::cast_slice(&sums[*at..*at + n]));
        *at += n;
        if *at < sums.len() {
            return false;
        }
        wh.brick_done = (*v, geo.id);
        wh.brick_upload = None;
        true
    }

    /// The grid's parameters (`begin`), into the ring.
    fn world_params(&mut self, p: &Packet, w: &WorldFrame, kind: BinKind) -> u64 {
        let g = self.world_heat.build.as_ref().unwrap().geo;
        let mut u = [0u32; PARAM_BYTES / 4];
        let ramp = if p.flag(F_USE_CURVE) { FLAG_USE_CURVE } else { 0 } | if p.flag(F_SMOOTH_RAMP) { FLAG_SMOOTH_RAMP } else { 0 };
        let f = [w.min_x, g.y0, w.min_z, w.radius, w.cell, 1.0 / w.cell, g.ny as f32, WORLD_SCALE];
        for (i, v) in f.into_iter().enumerate() {
            u[i] = v.to_bits();
        }
        let flags = if kind != BinKind::Bin { WORLD_W_STAMP } else { 0 }
            | if g.channels > 1 { WORLD_W_TEAM } else { 0 }
            | if w.has(WORLD_PROJECT_DOWN) { WORLD_W_PROJECT } else { 0 }
            | if kind == BinKind::Lines { WORLD_W_LINES } else { 0 }
            | if w.has(WORLD_FLAG_RATE) { WORLD_W_RATE } else { 0 };
        u[8..12].copy_from_slice(&[g.nx, g.ny, g.nz, flags]);
        for (i, v) in [w.centre, w.edge, w.falloff.max(0.01), ramp as f32].into_iter().enumerate() {
            u[12 + i] = v.to_bits();
        }
        self.ring.push(bytemuck::cast_slice(&u), 256)
    }

    /// The world bin (`binWorld`): every row of `plan`, by the splat's rules, into the grid. Returns
    /// the entries whose chunks are still waiting for their rows or columns (the web has them at once).
    fn world_bin(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, plan: &[crate::packet::PlanEntry], w: &WorldFrame, kind: BinKind, params: u64) -> Vec<crate::packet::PlanEntry> {
        self.build_pass_bits(encoder, plan);
        let mut wait = Vec::new();
        // Every block of the plan: the buffer is made to its size (the web's table is fixed, `MAX_PLAN_BLOCKS`).
        let mut packed: Vec<u32> = Vec::new();
        let mut bases = Vec::new();
        for e in plan {
            bases.push(packed.len());
            packed.extend_from_slice(&e.starts);
        }
        let max = packed.len();
        if packed.is_empty() {
            return wait;
        }
        let blocks = crate::buffer_init(&self.device, &wgpu::util::BufferInitDescriptor { label: Some("world heat blocks"), contents: bytemuck::cast_slice(&packed), usage: wgpu::BufferUsages::STORAGE });
        let wedges = kind != BinKind::Bin && p.flag(F_DIRECTION_ON) && p.f(F_DIR_HALF) < std::f32::consts::PI;
        let mut jobs: Vec<(usize, u64, u32)> = Vec::new();
        for (i, e) in plan.iter().enumerate() {
            let n = e.starts.len().min(max);
            if n == 0 || bases[i] + n > max {
                continue;
            }
            // A chunk not on the GPU is left out (as on the web); one whose filter columns are on their way waits.
            let ready = match self.chunks.get(e.chunk as usize) {
                Some(Some(c)) => self.filterable(c),
                _ => continue,
            };
            if !ready {
                wait.push(e.clone());
                continue;
            }
            let Some((split_slot, weight_slot)) = self.ensure_values(encoder, e.chunk as usize) else {
                wait.push(e.clone());
                continue;
            };
            if p.f(F_SPLIT_MODE) as u32 != 0 && split_slot < 0 {
                continue;
            }
            let has_dirs = wedges && self.modes.dirs.contains_key(&(e.chunk as usize));
            let rows = n as u32 * SAMPLE_BLOCK;
            let u = self.heat_uniform(p, e.chunk as usize, e.min_row, e.max_row, w.weight, bases[i] as u32, Some([0, e.chunk, i as u32, rows]), (split_slot, weight_slot), None, has_dirs, w.cut.unwrap_or(NO_CUT));
            jobs.push((e.chunk as usize, self.ring.push(&u, HEAT_STRIDE), rows));
        }
        if jobs.is_empty() {
            return wait;
        }
        let made = self.world_heat.pipes.clone();
        let pipes = made.get().and_then(|p| p.as_ref()).unwrap();
        let b = self.world_heat.build.as_ref().unwrap();
        let pipe = match kind {
            BinKind::Bin => &pipes.bin,
            BinKind::Stamp => &pipes.stamp,
            BinKind::Lines => &pipes.lines,
        };
        let layout = pipe.get_bind_group_layout(0);
        let groups: Vec<(wgpu::BindGroup, u32)> = jobs
            .iter()
            .map(|&(chunk, off, rows)| {
                let c = self.chunks[chunk].as_ref().unwrap();
                // The bindings the bin pipeline reads of the splat's (`WORLD_BIN_BINDINGS`), then its own.
                let mut entries = vec![
                    wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, HEAT_UNIFORM_BYTES as usize) },
                    wgpu::BindGroupEntry { binding: 1, resource: c.positions.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 2, resource: c.times.as_ref().unwrap_or(&self.empty).as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 3, resource: blocks.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 4, resource: self.sign_buf.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 5, resource: c.values.as_ref().unwrap_or(&self.empty).as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 6, resource: c.pass_bits.as_ref().unwrap_or(&self.empty).as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 7, resource: wgpu::BindingResource::TextureView(&self.curve_view) },
                    wgpu::BindGroupEntry { binding: 8, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 15, resource: wgpu::BindingResource::TextureView(&self.volume_tex.1) },
                    wgpu::BindGroupEntry { binding: 17, resource: self.ring.binding(params, PARAM_BYTES) },
                    wgpu::BindGroupEntry { binding: 18, resource: b.sums.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 19, resource: b.edges_abs.as_entire_binding() },
                ];
                if kind != BinKind::Bin {
                    entries.push(wgpu::BindGroupEntry { binding: 16, resource: self.modes.dirs.get(&chunk).unwrap_or(&self.empty).as_entire_binding() });
                }
                if kind == BinKind::Lines {
                    entries.push(wgpu::BindGroupEntry { binding: 14, resource: self.modes.lines.get(&chunk).unwrap_or(&self.empty).as_entire_binding() });
                }
                (self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("world heat bin"), layout: &layout, entries: &entries }), rows)
            })
            .collect();
        let max_groups = self.device.limits().max_compute_workgroups_per_dimension;
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("world heat bin"), timestamp_writes: None });
        pass.set_pipeline(pipe);
        for (bg, rows) in &groups {
            pass.set_bind_group(0, bg, &[]);
            let n = rows.div_ceil(256);
            let x = n.min(32768).min(max_groups);
            pass.dispatch_workgroups(x, n.div_ceil(x).min(max_groups), 1);
        }
        wait
    }

    /// `writeView`: the paint's and the cloud's view of the field shown (on the grid it was folded
    /// on), from the frame's numbers.
    fn world_view(&self, p: &Packet, w: &WorldFrame) -> Option<[f32; WORLD_VIEW_BYTES as usize / 4]> {
        let g = self.world_heat.front.as_ref()?.geo;
        let f = p.frame.as_ref()?;
        let mut v = [0f32; WORLD_VIEW_BYTES as usize / 4];
        if let Some(inv) = invert4(&f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16]) {
            v[..16].copy_from_slice(&inv);
        }
        let o = [f[F_ORIGIN] as f64, f[F_ORIGIN + 1] as f64, f[F_ORIGIN + 2] as f64];
        let rel = |x: f32, k: usize| (x as f64 - o[k]) as f32;
        let height = (g.y1 as f64 - g.y0 as f64) as f32;
        v[16] = rel(g.min_x, 0);
        v[17] = rel(g.y0, 1);
        v[18] = rel(g.min_z, 2);
        v[19] = if g.uniform_y { 1.0 } else { 0.0 };
        v[20] = (g.nx as f64 * g.cell as f64) as f32;
        v[21] = height;
        v[22] = (g.nz as f64 * g.cell as f64) as f32;
        v[23] = g.ny as f32;
        v[24] = self.heat_w as f32;
        v[25] = self.heat_h as f32;
        v[26] = self.width as f32 / self.heat_w.max(1) as f32;
        v[27] = g.cell.min(height / g.ny as f32);
        // As the field shown was folded (`Look`).
        let look = self.world_heat.look(p);
        v[28] = 1.0 / look.gain.max(1e-9);
        v[29] = p.f(F_SATURATION);
        v[30] = if look.signed { 1.0 } else { 0.0 };
        v[31] = p.f(F_RESPONSE);
        v[32] = p.f(F_FLOOR);
        v[33] = if look.teams { 1.0 } else { 0.0 };
        v[34] = p.f(F_TEAM_BOOST);
        v[35] = w.opacity;
        let (lo, hi) = w.band.map_or((1.0, 0.0), |(lo, hi)| (rel(lo, 1), rel(hi, 1)));
        v[36] = lo;
        v[37] = hi;
        v[39] = WORLD_MARCH_STEPS as f32;
        v[42] = rel(p.f(F_GROUND_Y), 1);
        v[43] = if w.has(WORLD_NO_LEVEL) { 1.0 } else { 0.0 };
        // `cloudDepth`: the cloud's opacity per a third of the kernel radius, not per cell.
        v[44] = g.radius.max(1e-6) / WORLD_CELLS_PER_RADIUS as f32;
        // The data's cut as it is this frame, from the origin (`cutFrom`); one that leaves a trace is in the rows alone (`hardCut`).
        let c = Some(p.cut_data()).filter(|c| c[3] <= 0.0).unwrap_or(NO_CUT);
        v[48..60].copy_from_slice(&c);
        for k in 0..3 {
            v[48 + k] = rel(c[k], k);
            v[52 + k] = rel(c[4 + k], k);
        }
        let along = o[0] * c[8] as f64 + o[2] * c[9] as f64;
        v[58] = (c[10] as f64 - along) as f32;
        v[59] = (c[11] as f64 - along) as f32;
        Some(v)
    }

    fn world_view_group(&mut self, p: &Packet, w: &WorldFrame, layout: &wgpu::BindGroupLayout, cloud: bool) -> Option<wgpu::BindGroup> {
        let v = self.world_view(p, w)?;
        let off = self.ring.push(bytemuck::cast_slice(&v), 256);
        let front = self.world_heat.front.as_ref()?;
        let depth = &self.depth.as_ref()?.1;
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, WORLD_VIEW_BYTES as usize) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(depth) },
            wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&front.field.1) },
            wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&self.world_heat.field_sampler) },
            wgpu::BindGroupEntry { binding: 4, resource: front.edges_rel.as_entire_binding() },
        ];
        if cloud {
            entries.push(wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&self.lut_view) });
            entries.push(wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::Sampler(&self.sampler) });
        }
        Some(self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("world heat view"), layout, entries: &entries }))
    }

    /// The heat target times `k` (`scaleHeat`: the decay pass of the merge).
    fn scale_heat(&mut self, encoder: &mut wgpu::CommandEncoder, k: f32) {
        let off = self.ring.push(bytemuck::cast_slice(&[k, 0.0, 0.0, 0.0]), 256);
        let pipe = &self.decay[&self.heat_format];
        let g = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("heat fade"),
            layout: &pipe.get_bind_group_layout(0),
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, 16) }],
        });
        let view = &self.heat().view;
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("heat fade"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        pass.set_pipeline(pipe);
        pass.set_bind_group(0, &g, &[]);
        pass.draw(0..3, 0..1);
    }

    /// `GpuBars.render`: the field shown folded into the bars' list when it is new (or the layout,
    /// the ground or the radius are), then the listed bars drawn indirect into their target,
    /// depth-tested against a copy of the scene's depth; the composite lays it over the picture.
    fn world_bars(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, _w: &WorldFrame, look: WorldBars, fade: f32) {
        self.world_heat.bars_shown = false;
        let made = self.world_heat.pipes.clone();
        let Some(pipes) = made.get().and_then(|p| p.as_ref()) else { return };
        let Some(front) = self.world_heat.front.as_ref() else { return };
        let Some(f) = p.frame.as_ref() else { return };
        let Some((_, scene_depth)) = self.depth.as_ref() else { return };
        let g = front.geo;
        // As the field shown was folded (`Look`).
        let folded = front.look;
        // As many as the page laid the grid out for (`barsMaxFor`), every one listed: a bar with heat is never left out.
        let (k, bnx, bnz, width) = bar_layout(g.nx, g.nz, g.cell, g.radius, look.max, look.hex);
        let count = bnx as u64 * bnz as u64;
        let listed = count.max(1);
        let size = (self.width.max(1), self.height.max(1));
        let dev = &self.device;
        if self.world_heat.bars.as_ref().is_none_or(|b| b.cap < listed || b.size != (bnx, bnz)) {
            let list = dev.create_buffer(&wgpu::BufferDescriptor { label: Some("bars"), size: (listed * BAR_BYTES as u64).max(64), usage: wgpu::BufferUsages::STORAGE, mapped_at_creation: false });
            let args = dev.create_buffer(&wgpu::BufferDescriptor {
                label: Some("bars draw"),
                size: 16,
                usage: wgpu::BufferUsages::INDIRECT | wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let meter = tex2d(dev, "bars meter", bnx, bnz, METER_FORMAT, wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::TEXTURE_BINDING);
            self.world_heat.bars = Some(Bars { list, cap: listed, args, meter, size: (bnx, bnz), halo: 0.0, key: None, verts: 0 });
        }
        if self.world_heat.bar_targets.as_ref().is_none_or(|c| c.size != size) {
            let shown = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING;
            let ms = |label: &str, format| {
                dev.create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: BARS_SAMPLES,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                    view_formats: &[],
                })
                .create_view(&Default::default())
            };
            let hs = (size.0.div_ceil(BARS_HALO_SCALE).max(1), size.1.div_ceil(BARS_HALO_SCALE).max(1));
            self.world_heat.bar_targets = Some(BarTargets {
                size,
                colour: tex2d(dev, "bars", size.0, size.1, CLOUD_FORMAT, shown),
                glow: tex2d(dev, "bars glow", size.0, size.1, CLOUD_FORMAT, shown),
                colour_ms: ms("bars (samples)", CLOUD_FORMAT),
                glow_ms: ms("bars glow (samples)", CLOUD_FORMAT),
                depth_ms: ms("bars depth", DEPTH_FORMAT),
                halo: tex2d(dev, "bars halo", hs.0, hs.1, CLOUD_FORMAT, shown),
            });
        }
        let b = self.world_heat.bars.as_mut().unwrap();
        let verts = if look.hex { BAR_HEX_VERTS } else { BAR_COLUMN_VERTS };
        let key = (self.world_heat.swaps, k, bnx, bnz | (look.hex as u32) << 31, look.ground.map_or(u32::MAX, f32::to_bits), g.radius.to_bits());
        if b.key != Some(key) {
            b.key = Some(key);
            b.verts = verts;
            self.queue.write_buffer(&b.args, 0, bytemuck::cast_slice(&[verts, 0u32, 0, 0]));
            let ground = look.ground.map(|y| (y as f64 - g.y0 as f64) as f32);
            let sum = if g.sum_layers { 1.0f32 } else { 0.0 };
            let u: [u32; 12] = [g.nx, g.ny, g.nz, k, bnx, bnz, ground.is_some() as u32, look.hex as u32, ground.unwrap_or(0.0).to_bits(), (g.radius * 0.5).to_bits(), sum.to_bits(), 0];
            let off = self.ring.push(bytemuck::cast_slice(&u), 256);
            let group = dev.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("bars fold"),
                layout: &pipes.bars_fold.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, BARS_FOLD_BYTES as usize) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&front.field.1) },
                    wgpu::BindGroupEntry { binding: 2, resource: front.edges_rel.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 3, resource: b.list.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 4, resource: b.args.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&b.meter.1) },
                ],
            });
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("bars fold"), timestamp_writes: None });
            pass.set_pipeline(&pipes.bars_fold);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(bnx.div_ceil(8), bnz.div_ceil(8), 1);
        } else if b.verts != verts {
            // Another shape: the vertices a bar, the count kept.
            b.verts = verts;
            self.queue.write_buffer(&b.args, 0, bytemuck::cast_slice(&[verts]));
        }
        let c = self.world_heat.bar_targets.as_ref().unwrap();
        let o = [f[F_ORIGIN] as f64, f[F_ORIGIN + 1] as f64, f[F_ORIGIN + 2] as f64];
        let mut v = [0f32; BARS_VIEW_BYTES as usize / 4];
        v[..16].copy_from_slice(&f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16]);
        v[16] = (g.min_x as f64 - o[0]) as f32;
        v[17] = (g.y0 as f64 - o[1]) as f32;
        v[18] = (g.min_z as f64 - o[2]) as f32;
        v[19] = width;
        v[20] = 1.0 / folded.gain.max(1e-9);
        v[21] = p.f(F_SATURATION);
        v[22] = if folded.signed { 1.0 } else { 0.0 };
        v[23] = p.f(F_RESPONSE);
        v[24] = p.f(F_FLOOR);
        v[25] = if folded.teams { 1.0 } else { 0.0 };
        v[26] = p.f(F_TEAM_BOOST);
        v[27] = fade;
        v[28] = if look.hex { 1.0 } else { 0.0 };
        v[29] = BAR_TALL * (if look.span > 0.0 { look.span } else { g.nx.max(g.nz) as f32 * g.cell }) * look.height.max(0.01);
        v[30] = 0.0;
        v[31] = bnx as f32;
        // A pixel's size in the world at clip w 1, the least width in pixels, the depth reversed.
        v[32] = 2.0 / (size.1 as f32 * p.f(F_PROJ5).abs().max(1e-9));
        v[33] = BAR_LEAST_PX;
        v[34] = 1.0;
        // Where the glow starts on the colour scale, its strength, a log height.
        v[36] = look.glow_from.clamp(0.0, 1.0);
        v[37] = look.glow.max(0.0);
        v[38] = if look.log { 1.0 } else { 0.0 };
        // The log's span: the scale's top in bars of one row (worldBars.ts barLogRange).
        v[39] = if !look.log { 0.0 } else if look.one_row > 0.0 { (p.f(F_SATURATION) / look.one_row).max(1.0) } else { 1000.0 };
        let off = self.ring.push(bytemuck::cast_slice(&v), 256);
        let group = dev.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("bars"),
            layout: &pipes.bars.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, BARS_VIEW_BYTES as usize) },
                wgpu::BindGroupEntry { binding: 1, resource: b.list.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&self.lut_view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(scene_depth) },
            ],
        });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("bars"),
                color_attachments: &[
                    Some(wgpu::RenderPassColorAttachment {
                        view: &c.colour_ms,
                        resolve_target: Some(&c.colour.1),
                        depth_slice: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Discard },
                    }),
                    Some(wgpu::RenderPassColorAttachment {
                        view: &c.glow_ms,
                        resolve_target: Some(&c.glow.1),
                        depth_slice: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Discard },
                    }),
                ],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &c.depth_ms,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&pipes.bars);
            pass.set_bind_group(0, &group, &[]);
            pass.draw_indirect(&b.args, 0);
        }
        // What glows, a quarter the size: the blit blurs it into the halo.
        let hg = dev.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("bars halo"),
            layout: &pipes.bars_halo.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&c.glow.1) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.sampler) },
            ],
        });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("bars halo"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &c.halo.1,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&pipes.bars_halo);
            pass.set_bind_group(0, &hg, &[]);
            pass.draw(0..3, 0..1);
        }
        b.halo = look.glow.max(0.0);
        self.world_heat.bars_shown = true;
        self.world_heat.cloud_shown = true;
        self.world_heat.cloud_fade = fade;
    }

    /// The rest of `drawWorldHeat` for the packet shown: this frame's share of a fold, then the
    /// paint into the heat target or the cloud beside it. Until a field is shown the sprites drawn
    /// under it stand in; while the first fades in, the paint is mixed over them and they fade out
    /// under the cloud.
    pub(super) fn world_show(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, w: &WorldFrame) {
        // The fold runs on the host's frames only: a member's never moves it on.
        if self.world_heat.folding() && !self.member_drawing {
            self.world_heat.step(&self.device, &mut self.ring, encoder);
        }
        self.binned = false;
        let made = self.world_heat.pipes.clone();
        let Some(pipes) = made.get().and_then(|p| p.as_ref()) else { return };
        let sprites = w.has(WORLD_SPRITES);
        let heat = self.heat().view.clone();
        if !self.world_heat.shown() {
            if !sprites {
                Self::clear_target(encoder, &heat, "clear heat");
            }
            self.world_heat.cloud_shown = false;
            self.world_heat.bars_shown = false;
            return;
        }
        let fade = if sprites { w.fade.clamp(0.0, 1.0) } else { 1.0 };
        if let Some(look) = w.bars {
            // The sprites fade out as the bars rise; the bars have a target of their own, the heat target none.
            if sprites {
                self.scale_heat(encoder, 1.0 - fade);
            } else {
                Self::clear_target(encoder, &heat, "clear heat");
            }
            self.world_bars(encoder, p, w, look, fade);
            return;
        }
        self.world_heat.bars_shown = false;
        if !w.volume {
            self.world_heat.cloud_shown = false;
            let pipe = pipes.paint.get(&self.heat_format).cloned();
            let group = match &pipe {
                Some(pipe) => self.world_view_group(p, w, &pipe.get_bind_group_layout(0), false),
                None => None,
            };
            let load = if sprites { wgpu::LoadOp::Load } else { wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT) };
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("world heat paint"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &heat,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations { load, store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            let f = fade as f64;
            pass.set_blend_constant(wgpu::Color { r: f, g: f, b: f, a: f });
            if let (Some(pipe), Some(group)) = (pipe, group) {
                pass.set_pipeline(&pipe);
                pass.set_bind_group(0, &group, &[]);
                pass.draw(0..3, 0..1);
            }
            return;
        }
        let march = pipes.march.clone();
        // The sprites fade out as the cloud fades in.
        if sprites {
            self.scale_heat(encoder, 1.0 - fade);
        } else {
            Self::clear_target(encoder, &heat, "clear heat");
        }
        let size = (self.heat_w, self.heat_h);
        if self.world_heat.cloud.as_ref().is_none_or(|c| c.0 != size) {
            let att = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING;
            let (cloud_tex, cloud) = tex2d(&self.device, "world heat cloud", size.0, size.1, CLOUD_FORMAT, att);
            let (meter, meter_view) = tex2d(&self.device, "world heat meter", size.0, size.1, METER_FORMAT, wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC);
            self.world_heat.cloud = Some((size, cloud, meter, meter_view, cloud_tex));
        }
        let group = self.world_view_group(p, w, &march.get_bind_group_layout(0), true);
        let c = self.world_heat.cloud.as_ref().unwrap();
        let att = |view| {
            Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
            })
        };
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("world heat cloud"),
                color_attachments: &[att(&c.1), att(&c.3)],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            if let Some(group) = group {
                pass.set_pipeline(&march);
                pass.set_bind_group(0, &group, &[]);
                pass.draw(0..3, 0..1);
            }
        }
        self.world_heat.cloud_shown = true;
        self.world_heat.cloud_fade = fade;
    }
}

#[cfg(test)]
mod tests {
    use super::invert4;

    #[test]
    fn inverse_of_a_view() {
        // Scale, then a translation: column-major.
        let m = [2.0, 0.0, 0.0, 0.0, 0.0, 4.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 1.0, 2.0, 3.0, 1.0];
        let inv = invert4(&m).unwrap();
        assert_eq!(&inv[..3], &[0.5, 0.0, 0.0]);
        assert_eq!(inv[5], 0.25);
        assert_eq!(inv[10], 2.0);
        assert_eq!(&inv[12..15], &[-0.5, -0.5, -6.0]);
        assert!(invert4(&[0.0; 16]).is_none());
    }
}
