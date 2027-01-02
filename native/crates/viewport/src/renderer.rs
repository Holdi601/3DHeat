//! The native viewport's renderer: the WebGPU engine's heat path (src/render/webgpu/renderer.ts)
//! on wgpu, with the same WGSL (`wgsl/`, exported from the engine).
//!
//! What it draws today: the level's ground (a model level's mesh), the heat as points - splatted,
//! or binned and folded (Stage 0's compute path, `heatBin.ts`) where that matches the splat - with
//! the frame's filters folded into pass bits, its time window as the plan's row bounds, the
//! lifetime fade, the group signs and team colours, accumulation across frames, and the
//! composite through the colour ramp. Reverse-Z depth throughout (`render/depth.ts`).
//!
//! Every uniform is packed as the WebGPU renderer packs it, lane for lane; the comments name the
//! TypeScript each block follows.

use std::collections::HashMap;
use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Instant;


use crate::generated::*;
use crate::overlays::ZoneSlot;
use crate::packet::{FilterSet, Packet, NO_CUT};

/// A member's own view for the video fallback (Stage 8): its targets, drawn with the host's packet.
pub mod member_view;
/// Surface and volume heat (`worldHeat.ts`): the world grid, its fold, the paint and the cloud.
mod world_heat;

pub const SCENE_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
pub const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
/// What the scene clears to (`SCENE_CLEAR` in the WebGPU renderer).
/// How long a heat read waits for the packet it names before it takes what is drawn.
const HEAT_WAIT: std::time::Duration = std::time::Duration::from_millis(250);
const SCENE_CLEAR: [f64; 3] = [0.086, 0.09, 0.102];
const SCENE_UNIFORM_BYTES: usize = 64 + 16 * 12;
const BIN_PARAM_BYTES: usize = crate::generated::BIN_PARAM_BYTES as usize;
/// Binned only where rows outnumber texels this much (`BIN_MIN_ROWS_PER_TEXEL`).
const BIN_MIN_ROWS_PER_TEXEL: f64 = 0.25;
/// Sprites wider than this many texels splat (`BIN_TYPICAL_MAX`).
const BIN_TYPICAL_MAX: f32 = 24.0;
const BIN_RELEASE_FRAMES: u32 = 120;
/// Uniform slots a frame: heat ones are `HEAT_STRIDE` apart, everything else 256.
const RING_BYTES: u64 = 8 << 20;
const HEAT_STRIDE: u64 = 512;
const SIGN_TABLE_SIZE: usize = FILTER_MASK_WIDTH as usize;

fn align(n: u64, a: u64) -> u64 {
    n.div_ceil(a) * a
}

/// f32 to IEEE half bits, round to nearest (the curve table is r16float, as on the web).
pub fn f16_bits(v: f32) -> u16 {
    let x = v.to_bits();
    let sign = ((x >> 16) & 0x8000) as u16;
    let exp = ((x >> 23) & 0xff) as i32;
    let man = x & 0x7f_ffff;
    if exp == 0xff {
        return sign | 0x7c00 | if man != 0 { 0x200 } else { 0 };
    }
    let e = exp - 127 + 15;
    if e >= 0x1f {
        return sign | 0x7c00;
    }
    if e <= 0 {
        if e < -10 {
            return sign;
        }
        let m = (man | 0x80_0000) >> (1 - e);
        let round = (m >> 12) & 1;
        return sign | ((m >> 13) + round) as u16;
    }
    let half = sign as u32 | ((e as u32) << 10) | (man >> 13);
    let round = (man >> 12) & 1;
    (half + round) as u16
}

/// One chunk of rows on the GPU, as `WebgpuRenderer.landChunk` keeps it.
pub struct GpuChunk {
    pub index: usize,
    pub start: usize,
    pub rows: usize,
    pub aabb_min: [f32; 3],
    pub aabb_size: [f32; 3],
    pub time_min: f32,
    pub time_scale: f32,
    pub life_scale: f32,
    pub positions: wgpu::Buffer,
    pub times: Option<wgpu::Buffer>,
    pub pass_bits: Option<wgpu::Buffer>,
    pub pass_keys: Vec<String>,
    /// Filter columns, by the core's name, one f32 a row.
    pub columns: HashMap<String, wgpu::Buffer>,
    /// The split's and the weight's columns end to end (`filterValues`, binding 5), and for which.
    pub values: Option<wgpu::Buffer>,
    pub values_key: String,
    pub split_slot: i32,
    pub weight_slot: i32,
    pub bytes: u64,
}

/// The level's mesh: interleaved position + normal, optional colour, ground indices; the
/// structures' triangles and edges and the water's triangles (`occlusion.rs`).
#[derive(Default)]
pub struct LevelMesh {
    pub vertices: Vec<f32>,
    pub colours: Option<Vec<f32>>,
    /// Texture coordinates (-1: none), the repeating images' numbers and their rectangles.
    pub uvs: Option<Vec<f32>>,
    pub uv_tiles: Option<Vec<u32>>,
    pub tile_rects: Option<Vec<f32>>,
    /// Painted ground's layer weights (`ModelLevel.uvBlend`): four bytes a vertex, with the tiles that name its
    /// blend sets (`blendTable` in the page's atlas.ts).
    pub uv_blend: Option<Vec<u32>>,
    pub indices: Vec<u32>,
    pub structure: Vec<u32>,
    /// The structures' glass (`ModelLevel.structureGlass`), apart: drawn only see-through.
    pub glass: Vec<u32>,
    pub edges: Vec<u32>,
    pub water: Vec<u32>,
    /// A world tile's bounds (min x, y, z, max x, y, z).
    pub bounds: [f32; 6],
}

/// This frame's uniform slots for the level (`pushMeshUniforms`): `[without a texture, with one]`
/// where the texture decides, the ground's by `[level, tile]` too.
#[derive(Default)]
struct LevelSlots {
    on: bool,
    ground: [[u64; 2]; 2],
    faces: [u64; 2],
    /// The glass (`drawLevelGlass`): see-through over solid textured structures, as the shells are.
    glass: [u64; 2],
    seal: [u64; 2],
    wire: u64,
    ground_wire: Option<u64>,
    water: u64,
    /// Textured and fully opaque structures are a surface like the ground: drawn with it.
    solid: bool,
    /// An image level's quad.
    map: Option<u64>,
    /// A tiled terrain's ground, its nodes written for this frame.
    terrain: Option<u64>,
    /// The terrain's placed objects in view (drawn with the structures).
    boxes: bool,
    /// The level's plants and placed models, their uniform slot when any are drawn (`plants.rs`).
    plants: Option<u64>,
    /// Drawn once: after the trails where there are figures, else after the scene's solid parts.
    shells_drawn: std::cell::Cell<bool>,
}

struct HeatSet {
    tex: wgpu::Texture,
    view: wgpu::TextureView,
    scratch_view: wgpu::TextureView,
    _scratch: wgpu::Texture,
}

struct BinGrid {
    sums_view: wgpu::TextureView,
    radii_view: wgpu::TextureView,
    edge_sums_view: wgpu::TextureView,
    edge_radii_view: wgpu::TextureView,
    tiles: wgpu::Buffer,
    reach: wgpu::Buffer,
    /// The fold's coarse cells (`coarseBytes`): each tile's 2 x 2 blocks, then its 4 x 4.
    coarse: wgpu::Buffer,
    w: u32,
    h: u32,
    _textures: [wgpu::Texture; 4],
}

/// The level's occlusion as the splat's uniforms carry it (`BinFrame.occlusion`): rows across its
/// edges are binned with their depth, and the fold tests each texel.
#[derive(Clone, Copy)]
struct BinOcclusion {
    dim: f32,
    extra: f32,
    floor: f32,
    layers: f32,
    cut: bool,
    depth_scale: f32,
}

/// Stage 0's binning (`GpuHeatBin`): pipelines, buffers, the grid.
struct HeatBin {
    bin: wgpu::ComputePipeline,
    resolve: wgpu::ComputePipeline,
    dilate: wgpu::ComputePipeline,
    lut: wgpu::ComputePipeline,
    args_pipe: wgpu::ComputePipeline,
    fold: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    list_pipe: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    params: wgpu::Buffer,
    lut_params: wgpu::Buffer,
    lut_buf: wgpu::Buffer,
    list: wgpu::Buffer,
    /// Rows the list holds now (`list_capacity`), and this frame's rounds of plan entries (`listRounds`).
    list_rows: u32,
    rounds: Vec<Vec<usize>>,
    /// The most rows a frame asked to list, with room to spare (`list_need_after`): the list is sized by
    /// it, not by every row of the plan (4 B a row of the card, 1.5 GB at 400M rows, almost all unused).
    list_need: u32,
    /// Read-backs of the list's counters (rows asked and room per entry), never waited on.
    list_reads: Vec<ListRead>,
    /// Frames drawn with too little room: their heat is drawn again (`heatRedo` in the snapshot).
    list_redo: u32,
    args: wgpu::Buffer,
    bins: Option<wgpu::Buffer>,
    grid: Option<BinGrid>,
    lut_key: String,
    /// The kernel table made from the line sums' sprite (`lut_line_wgsl`), made on first use.
    lut_line: Option<wgpu::ComputePipeline>,
    /// The fold with the line sums' sprite as its kernel for the sparse cells (`fold_line_wgsl`), made on first use.
    fold_line: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    idle: u32,
}

/// What one binned frame needs (`BinFrame`).
struct BinFrame {
    width: u32,
    height: u32,
    perspective: bool,
    uniform_radius: f32,
    signed: bool,
    team: bool,
    weight: f32,
    centre: f32,
    edge: f32,
    falloff: f32,
    ramp_flags: u32,
    curve_dirty: bool,
    occlusion: Option<BinOcclusion>,
    /// Line cells: the fold's kernel is the line sums' sprite (its key and table), not the ramp.
    line_kernel: Option<(String, wgpu::Buffer)>,
}

/// `slotWordsFor`: position, weight and radius, the team colour, the depth across an edge.
fn slot_words_for(f: &BinFrame) -> u32 {
    (if f.team { 3 } else { 2 }) + f.occlusion.is_some() as u32
}

/// `binCellBytes`: sums, count, sparse slots, and with occlusion the rows across an edge.
fn bin_cell_bytes(f: &BinFrame) -> u64 {
    let ch = channels_for(f) as u64;
    ch * 8 + 4 + BIN_SPARSE as u64 * slot_words_for(f) as u64 * 4 + if f.occlusion.is_some() { ch * 8 + 4 } else { 0 }
}

/// Bytes a texel of the binning grid's four float textures (sums, radii and their edge copies) beside its sums.
const BIN_GRID_TEXEL_BYTES: u64 = 4 * 16;

/// Whether a binning grid of `cells` cells of `cell_bytes` fits (`GpuHeatBin.fits`): its sums within one storage
/// binding and the largest buffer (`binding`, with a quarter to spare as the page has it), and the whole grid - sums
/// and textures - within `room`, what the card's account leaves the binning (`Renderer::heat_room`). Without a room
/// (no budget from the page yet) the sums within the page's own cap (`BIN_MAX_BYTES`, 768 MiB), as a browser has it.
pub fn bin_fits(cells: f64, cell_bytes: u64, room: Option<u64>, binding: f64) -> bool {
    let sums = cells * cell_bytes as f64 * 1.25;
    sums <= binding
        && match room {
            Some(r) => cells * (cell_bytes + BIN_GRID_TEXEL_BYTES) as f64 <= r as f64,
            None => sums <= BIN_MAX_BYTES as f64,
        }
}

/// `listRounds`: each plan entry's list base, and the rounds whose rows fit `capacity` (an entry never split).
fn list_rounds(slots: &[u32], capacity: u32) -> (Vec<u32>, Vec<Vec<usize>>) {
    let mut bases = Vec::with_capacity(slots.len());
    let mut rounds: Vec<Vec<usize>> = Vec::new();
    let mut base = 0u64;
    for (i, &n) in slots.iter().enumerate() {
        if rounds.is_empty() || (base > 0 && base + n as u64 > capacity as u64) {
            rounds.push(Vec::new());
            base = 0;
        }
        bases.push(base as u32);
        rounds.last_mut().unwrap().push(i);
        base += n as u64;
    }
    (bases, rounds)
}

/// A read-back of the heat list's counters (`HeatBin::list_reads`), as `prof.rs` reads its stamps.
struct ListRead {
    buf: wgpu::Buffer,
    state: Arc<std::sync::atomic::AtomicU8>,
}

const LIST_READ_FREE: u8 = 0;
const LIST_READ_WRITTEN: u8 = 1;
const LIST_READ_MAPPING: u8 = 2;
const LIST_READ_MAPPED: u8 = 3;
const LIST_READ_FAILED: u8 = 4;

/// The rows the list holds for a plan of `total` rows: every row while that is few (at most `BIN_LIST_ROWS`,
/// or what frames asked for, `need`), else the need; never past the card's `max_rows`. A need past the card's
/// limit holds every row the card allows, in rounds (`list_rounds`), as before.
fn list_capacity(total: u64, need: u32, max_rows: u32) -> u32 {
    let floor = (BIN_LIST_ROWS as u64).max(need as u64);
    total.max(BIN_LIST_ROWS as u64).min(floor).min(max_rows as u64) as u32
}

/// Each plan entry's room in a list of `capacity` rows: all its rows when the plan fits, else a share by its
/// rows (the sum within `capacity`, so one round). Rows asked past an entry's room are binned at the largest
/// radius for that frame; the read-back grows the list and the frame is drawn again (`list_need_after`).
fn list_rooms(slots: &[u32], capacity: u32) -> Vec<u32> {
    let total: u64 = slots.iter().map(|&n| n as u64).sum();
    if total <= capacity as u64 {
        return slots.to_vec();
    }
    slots.iter().map(|&n| ((n as u64 * capacity as u64) / total) as u32).collect()
}

/// After a frame's counters (rows asked and room, per entry): the need to size the list by, when some entry
/// asked past its room - every row asked, half again, at most the card's - else None.
fn list_need_after(asked: &[u32], room: &[u32], max_rows: u32) -> Option<u32> {
    let over = asked.iter().zip(room).any(|(a, r)| a > r);
    if !over {
        return None;
    }
    let sum: u64 = asked.iter().map(|&a| a as u64).sum();
    Some((sum + sum / 2).max(BIN_LIST_ROWS as u64).min(max_rows as u64) as u32)
}

impl HeatBin {
    /// This frame's list counters into a free read-back slot (none free: this frame goes unread).
    fn copy_list_counts(&self, encoder: &mut wgpu::CommandEncoder) {
        use std::sync::atomic::Ordering;
        if let Some(r) = self.list_reads.iter().find(|r| r.state.load(Ordering::Acquire) == LIST_READ_FREE) {
            encoder.copy_buffer_to_buffer(&self.list, 0, &r.buf, 0, BIN_LIST_HEAD as u64 * 4);
            r.state.store(LIST_READ_WRITTEN, Ordering::Release);
        }
    }

    /// After the submit: the written read-backs mapped, never waited on.
    fn list_read_submitted(&self) {
        use std::sync::atomic::Ordering;
        for r in &self.list_reads {
            if r.state.load(Ordering::Acquire) == LIST_READ_WRITTEN {
                r.state.store(LIST_READ_MAPPING, Ordering::Release);
                let state = r.state.clone();
                r.buf.slice(..).map_async(wgpu::MapMode::Read, move |res| state.store(if res.is_ok() { LIST_READ_MAPPED } else { LIST_READ_FAILED }, Ordering::Release));
            }
        }
    }

    /// The counters that have come back: an entry that asked past its room grows the list, and the frame's
    /// heat is drawn again (`list_redo`).
    fn read_list(&mut self, max_rows: u32) {
        use std::sync::atomic::Ordering;
        let mut grow = None;
        for r in &self.list_reads {
            match r.state.load(Ordering::Acquire) {
                LIST_READ_MAPPED => {
                    if let Ok(data) = r.buf.slice(..).get_mapped_range() {
                        let w: &[u32] = bytemuck::cast_slice(&data);
                        let (asked, room) = w.split_at(BIN_SLOTS as usize);
                        if let Some(n) = list_need_after(asked, &room[..BIN_SLOTS as usize], max_rows) {
                            grow = Some(grow.unwrap_or(0).max(n));
                        }
                    }
                    r.buf.unmap();
                    r.state.store(LIST_READ_FREE, Ordering::Release);
                }
                LIST_READ_FAILED => r.state.store(LIST_READ_FREE, Ordering::Release),
                _ => {}
            }
        }
        if let Some(n) = grow.filter(|&n| n > self.list_need) {
            crate::note(&format!("viewport: heat list asked for more room: sized for {n} rows, the frame drawn again"));
            self.list_need = n;
            self.list_redo += 1;
        }
    }
}

/// `listMaxRows`: the rows the device's limits let the list hold (one storage binding, one buffer, less the counters).
fn list_max_rows(limits: &wgpu::Limits) -> u32 {
    ((limits.max_storage_buffer_binding_size as u64).min(limits.max_buffer_size) / 4).saturating_sub(BIN_LIST_HEAD as u64).min(u32::MAX as u64) as u32
}


fn channels_for(f: &BinFrame) -> u32 {
    3 + f.perspective as u32 + (f.perspective && f.signed) as u32 + if f.team { 3 } else { 0 }
}

/// Per-frame uniforms, written in one go before the submit.
struct Ring {
    buf: wgpu::Buffer,
    data: Vec<u8>,
}

impl Ring {
    fn push(&mut self, bytes: &[u8], stride: u64) -> u64 {
        let at = align(self.data.len() as u64, stride.max(256));
        self.data.resize(at as usize, 0);
        self.data.extend_from_slice(bytes);
        at
    }

    fn binding(&self, offset: u64, size: usize) -> wgpu::BindingResource<'_> {
        wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &self.buf, offset, size: NonZeroU64::new(size as u64) })
    }
}

/// Frame times and counts, for the page and the parity probe.
#[derive(Default, Clone)]
pub struct Stats {
    pub adapter: String,
    pub backend: String,
    pub heat_format: String,
    pub resident_rows: u64,
    pub dropped_rows: u64,
    pub gpu_bytes: u64,
    pub level_bytes: u64,
    pub frames: u64,
    pub packets: u64,
    /// Packets whose heat was not drawn: a later one in the same present started the heat over.
    pub superseded: u64,
    pub binned: bool,
    /// The heat list (`list_capacity`): rows it holds, the most the card's limits let it hold, and
    /// the rounds the last binned frame took (1 unless the card's limits are small).
    pub list_rows: u32,
    pub list_max_rows: u32,
    pub list_rounds: u32,
    pub filters_pending: bool,
    /// Present-to-present intervals and CPU encode times since the last `take_times`, ms.
    pub intervals: Vec<f32>,
    pub cpu: Vec<f32>,
    /// When each present was (wall ms, `crate::wall_ms`), since the last `Msg::Times`: set beside
    /// the packets' way here (`viewport_times` "transit").
    pub present_at: Vec<f64>,
    pub last_seq: u32,
    /// Pictures of the viewport's own clock: the page's scene with the camera carried on (`clock.rs`).
    pub carried: u64,
    /// The heat's sums (`Presum::json`): their stage, levels, bytes, and whether the last frame drew from them.
    pub presum: String,
    /// The line heat's sums, the same way.
    pub line_presum: String,
}

impl Stats {
    pub fn json(&self) -> String {
        let list = |v: &[f32]| v.iter().map(|x| format!("{x:.3}")).collect::<Vec<_>>().join(",");
        format!(
            "{{\"adapter\":{:?},\"backend\":{:?},\"heatFormat\":{:?},\"residentRows\":{},\"droppedRows\":{},\"gpuBytes\":{},\"levelBytes\":{},\"frames\":{},\"packets\":{},\"binned\":{},\"filtersPending\":{},\"lastSeq\":{},\"intervals\":[{}],\"cpu\":[{}],\"presum\":{},\"linePresum\":{}}}",
            self.adapter,
            self.backend,
            self.heat_format,
            self.resident_rows,
            self.dropped_rows,
            self.gpu_bytes,
            self.level_bytes,
            self.frames,
            self.packets,
            self.binned,
            self.filters_pending,
            self.last_seq,
            list(&self.intervals),
            list(&self.cpu),
            if self.presum.is_empty() { "null" } else { &self.presum },
            if self.line_presum.is_empty() { "null" } else { &self.line_presum }
        )
    }
}

pub use crate::capture::Captured;

/// The ground-wire id of the level's mesh k (`set_ground_wire`): `LEVEL_WIRE_ID | k`; a world tile's
/// is its own id, which the page counts up from 1.
const LEVEL_WIRE_ID: u32 = 0x8000_0000;

/// A level message made ready on the level thread (`build_level`), for `Renderer::level_ready`.
pub enum LevelReady {
    /// The level's meshes with their buffers: one, or a big level's slabs (none: empty, or past the
    /// device's buffer size); and whether it is the same level again with other index sets, its
    /// texture kept (a slabbed level's new simplification, `setLevelIndices`).
    Mesh(Vec<crate::occlusion::GpuMesh>, bool),
    /// Its atlas as a texture.
    Image(crate::occlusion::BuiltImage),
    /// Its surface atlas (normal, roughness, metal) as a texture: made here too, a 4k one made on the
    /// render thread held a present 58 ms.
    Surface(crate::occlusion::BuiltImage),
    /// A new simplification's index sets (None: past the device's buffer size, the old kept).
    Indices(Option<crate::occlusion::BuiltIndices>),
    /// The level's plants and placed models (`LEVEL_PLANTS`, `plants.rs`): their shapes, the trees to come.
    Plants(Option<crate::plants::BuiltPlants>),
    /// The placed structures' edge lines (`LEVEL_PLANT_EDGES`), after their plants.
    PlantEdges(Option<crate::plants::BuiltEdges>),
    /// Anything else, applied on the render thread as it came (`level_message`): none, world
    /// tiles (queued and made a few ms a frame), terrain, the map image, drops.
    Raw(Vec<u8>),
}

/// The heavy part of a level message, off the render thread: a big theatre's mesh (1.5 GB) was
/// parsed and its buffers made in one piece there, a present gap of half a second at load.
pub fn build_level(device: &wgpu::Device, queue: &wgpu::Queue, b: Vec<u8>) -> anyhow::Result<LevelReady> {
    let w = |k: usize| -> anyhow::Result<u32> {
        anyhow::ensure!(b.len() >= k * 4 + 4, "level message head");
        Ok(u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]]))
    };
    let made = match (w(0)?, b.len() >= 8 && w(1)? == 0) {
        (LEVEL_MESH, true) => {
            let l = LevelMesh::parse(&b[8..]).ok_or_else(|| anyhow::anyhow!("level mesh body"))?;
            let keep = w(11)? >> 31 != 0;
            drop(b);
            return Ok(LevelReady::Mesh(build_level_meshes(device, queue, l, crate::occlusion::slab_bytes()), keep));
        }
        (LEVEL_IMAGE, true) => {
            let (width, height, mips) = (w(2)?, w(3)?, w(4)?);
            LevelReady::Image(crate::occlusion::build_image_with(device, queue, Some(&mut crate::stage::Stager::new(device, queue)), false, width, height, mips, &b[20..])?)
        }
        (LEVEL_SURFACE, true) => {
            let (width, height, mips) = (w(2)?, w(3)?, w(4)?);
            LevelReady::Surface(crate::occlusion::build_image_with(device, queue, Some(&mut crate::stage::Stager::new(device, queue)), false, width, height, mips, &b[20..])?)
        }
        (LEVEL_PLANTS, _) => LevelReady::Plants(crate::plants::build(device, &b)?),
        (LEVEL_PLANT_EDGES, _) => LevelReady::PlantEdges(crate::plants::build_edges(device, &b)?),
        (LEVEL_INDICES, _) => {
            let (ng, ns, ne) = (w(1)? as usize, w(2)? as usize, w(3)? as usize);
            anyhow::ensure!(b.len() >= (4 + ng + ns + ne) * 4, "level indices short");
            let words: Vec<u32> = b[16..(4 + ng + ns + ne) * 4].chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
            // The structure set's glass at its end, in the word after the sets.
            let glass = w(4 + ng + ns + ne).unwrap_or(0) as usize;
            LevelReady::Indices(crate::occlusion::build_indices_with(device, Some(&mut crate::stage::Stager::new(device, queue)), &words[..ng], &words[ng..ng + ns], &words[ng + ns..], glass))
        }
        _ => LevelReady::Raw(b),
    };
    // The buffers' and textures' contents are copied to the card at the next submit: here, on this
    // thread, rather than in the render thread's next frame (a 1.45 GB theatre's was a 65 ms submit).
    // Waited for here too, so the render thread's next frame does not queue behind the copies.
    if !matches!(made, LevelReady::Raw(_)) {
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("level touch") });
        let _scratch = match &made {
            LevelReady::Mesh(m, _) => m.first().map(|m| m.touch(device, &mut encoder)),
            _ => None,
        };
        queue.submit(Some(encoder.finish()));
        crate::stage::wait_for_queue(device, queue);
    }
    Ok(made)
}

/// A level's meshes with their buffers (`build_level`): a big one in slabs of at most `slab_bytes` a
/// buffer, each made, copied to the card and waited for on its own: the render thread's frames go to
/// the card between them, not behind one copy of the whole level.
pub fn build_level_meshes(device: &wgpu::Device, queue: &wgpu::Queue, l: LevelMesh, slab_bytes: usize) -> Vec<crate::occlusion::GpuMesh> {
    let parts = l.into_slabs_of(slab_bytes).unwrap_or_else(|l| vec![l]);
    let mut made = Vec::with_capacity(parts.len());
    let log = std::env::var("HEAT3D_VIEWPORT_PROFILE").is_ok_and(|v| v == "1");
    let mut stager = crate::stage::Stager::new(device, queue);
    for (k, part) in parts.into_iter().enumerate() {
        let t0 = Instant::now();
        let Some(m) = crate::occlusion::GpuMesh::new_staged(device, &mut stager, &part, if k == 0 { "level" } else { "level slab" }) else { continue };
        drop(part);
        let t1 = Instant::now();
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("level touch") });
        let _scratch = m.touch(device, &mut encoder);
        queue.submit(Some(encoder.finish()));
        crate::stage::wait_for_queue(device, queue);
        if log {
            let ms = |a: Instant, b: Instant| (b - a).as_secs_f32() * 1e3;
            crate::note(&format!("viewport: level slab {k}: {} MB made in {:.1} ms, on the card {:.1} ms later", m.bytes >> 20, ms(t0, t1), ms(t1, Instant::now())));
        }
        made.push(m);
    }
    made
}

type Reply<T> = Box<dyn FnOnce(T) + Send>;

struct Readback {
    buffer: wgpu::Buffer,
    ready: Arc<std::sync::atomic::AtomicU8>,
    kind: ReadKind,
}

enum ReadKind {
    Capture { width: u32, height: u32, stride: u32, bgra: bool, free: Arc<std::sync::atomic::AtomicBool>, reply: Reply<Option<Captured>> },
    /// `f32`: the texels are float32 (else half floats).
    Heat { width: u32, height: u32, stride: u32, channels: u32, f32: bool, max: usize, peaks: bool, reply: Reply<Option<Vec<f32>>> },
    Probe { reply: Reply<Option<f32>> },
}

pub struct Renderer {
    /// The parts of the pipelines `new` made, longest first.
    pub pipeline_parts: Vec<PipelinePart>,
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    pub info: wgpu::AdapterInfo,
    /// Set (with why) when the device is lost: the viewport stops drawing and the page's web engine takes over (`viewport.rs` `mark_lost`).
    pub lost: Arc<parking_lot::Mutex<Option<String>>>,
    pub out_format: wgpu::TextureFormat,
    /// The World map's earth, made when the page first sends something of it (`globe.rs`).
    pub globe: Option<crate::globe::Globe>,
    heat_f32: bool,
    ring: Ring,
    sampler: wgpu::Sampler,
    lut_tex: wgpu::Texture,
    lut_view: wgpu::TextureView,
    curve_tex: wgpu::Texture,
    curve_view: wgpu::TextureView,
    block_buf: wgpu::Buffer,
    /// The last frame's packed block starts, kept so a frame packs into it without allocating.
    block_scratch: Vec<u32>,
    sign_buf: wgpu::Buffer,
    signs: Vec<f32>,
    /// The volumes filter's block (`overlays::volume_texture`).
    volume_tex: (wgpu::Texture, wgpu::TextureView),
    filter_table: wgpu::Buffer,
    empty: wgpu::Buffer,
    atlas_view: wgpu::TextureView,
    atlas_tiles: wgpu::Buffer,
    /// The level's surface atlas placeholder (1 x 1: the mesh shader then reads none).
    surface_view: wgpu::TextureView,
    /// The `backed` uniform without a mesh: every attribute its own (never read: no mesh, no draw).
    atlas_backed: wgpu::Buffer,
    // Pipelines.
    splat: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    decay: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    merge: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    composite: wgpu::RenderPipeline,
    mesh: wgpu::RenderPipeline,
    line: wgpu::RenderPipeline,
    grid: Option<(String, wgpu::Buffer, u32)>,
    /// The box replay's figures and cubes (`figures.rs`).
    pub figures: crate::figures::Figures,
    /// The capture zones, spawn marks and volume contours (`overlays.rs`).
    pub overlays: crate::overlays::Overlays,
    /// The heroes' abilities (`ability_fx.rs`).
    pub ability_fx: crate::ability_fx::AbilityFx,
    /// The page's in-world labels over the picture (`labels.rs`).
    pub labels: crate::labels::Labels,
    /// The engagement ranges (`ranges.rs`).
    pub ranges: crate::ranges::Ranges,
    /// Line heat, the wedges' bearings and the direction field (`heatmodes.rs`).
    pub modes: crate::heatmodes::HeatModes,
    /// The level's structures and water, the structure depth and the peeled layers (`occlusion.rs`).
    pub occ: crate::occlusion::Occlusion,
    /// A tiled terrain's ground and placed objects (`terrain.rs`).
    pub terrain: crate::terrain::Terrain,
    /// The level's plants and placed models (`plants.rs`).
    pub plants: crate::plants::Plants,
    /// The heat shader, kept for the formats made on first use (the direction field's).
    m_splat: wgpu::ShaderModule,
    m_decay: wgpu::ShaderModule,
    m_merge: wgpu::ShaderModule,
    /// The GPU tracks (`tracks.rs`).
    pub tracks: crate::tracks::Tracks,
    /// Heat from tiles (`heattiles.rs`).
    pub tiles: crate::heattiles::HeatTiles,
    /// Surface and volume heat (`renderer/world_heat.rs`).
    pub world_heat: world_heat::WorldHeat,
    filter_pass: wgpu::ComputePipeline,
    bin: Option<HeatBin>,
    // Targets.
    width: u32,
    height: u32,
    heat_w: u32,
    heat_h: u32,
    heat_format: wgpu::TextureFormat,
    scene: Option<(wgpu::Texture, wgpu::TextureView)>,
    depth: Option<(wgpu::Texture, wgpu::TextureView)>,
    struct_depth: Option<(wgpu::Texture, wgpu::TextureView)>,
    heat_sets: Vec<((u32, u32, wgpu::TextureFormat), HeatSet)>,
    // Data.
    pub chunks: Vec<Option<GpuChunk>>,
    pub resident_rows: u64,
    pub dropped_rows: u64,
    pub gpu_bytes: u64,
    /// The level's meshes: one, or a big level's slabs and their spill (`LevelMesh::into_slabs`).
    level: Vec<crate::occlusion::GpuMesh>,
    /// The level's atlas and surface atlas while it has no mesh of its own to hold them: a level whose shapes
    /// are all placed kinds (`plants.rs` draws them from these). Put on the level's mesh if one comes.
    loose_images: [Option<crate::occlusion::BuiltImage>; 2],
    /// How many of a slabbed level's meshes are drawn (`meshes`): each is drawn once into one pixel
    /// (`touch_slab`) the frame before it is shown, one a frame, as the web does (`touchSlab`). The
    /// whole of a big level's first draw at once held the card for a long present.
    level_shown: usize,
    /// The slabs touched so far: `level_shown` catches up at the next frame (`draw`).
    level_touched: std::cell::Cell<usize>,
    /// The streamed world tiles (`setWorldTiles`) by the page's mesh id, drawn with a model level.
    world: std::collections::BTreeMap<u32, crate::occlusion::GpuMesh>,
    /// Tile messages (meshes, images) not made yet: a few milliseconds of them a frame, so a
    /// streaming burst costs no frame (`flushTiles`).
    world_queue: std::collections::VecDeque<Vec<u8>>,
    /// Tiles taken out of the set, drawn until their replacements are made (`tile_swap.rs`).
    world_out: std::collections::BTreeMap<u32, crate::occlusion::GpuMesh>,
    /// The bounds of the tiles in the queue, and the tiles made that wait for their siblings.
    world_waiting: HashMap<u32, [f32; 6]>,
    world_hidden: std::collections::HashSet<u32>,
    /// An image level's picture (`LEVEL_MAP`).
    map: Option<(wgpu::Texture, wgpu::TextureView)>,
    /// Bumped per level: the ground's edges built for an older one are dropped.
    level_token: u64,
    /// The tiles' new places in the level's next atlas (`LEVEL_TILES`), and whether a surface atlas follows it: put on
    /// the meshes with that atlas, so the drawn level never pairs the old atlas with the new places.
    pending_tiles: Option<(Vec<f32>, Vec<f32>, bool)>,
    /// Meshes whose ground edges the frame asked for: (mesh id, level token, ground indices), for
    /// the viewport to build off this thread (`take_wire_wanted`).
    wire_wanted: Vec<(u32, u64, std::sync::Arc<Vec<u32>>)>,
    /// The packet being drawn's view: its frustum planes (`frustumPlanes`), so only the tiles and
    /// a big level's cells in view are drawn, and how coarse each cell may be (`occlusion::View`).
    view: Option<crate::occlusion::View>,
    /// The filters drawn, and the ones asked for while their columns are on the way.
    applied: Option<FilterSet>,
    wanted: Option<FilterSet>,
    pub missing_columns: Vec<(usize, String)>,
    /// Columns a chunk cannot have (the dataset has none such): their filter is left out there.
    failed_columns: std::collections::HashSet<(usize, String)>,
    has_time: bool,
    /// The difference split's column and the value weight's, as the last packet named them.
    value_cols: (String, String),
    // State carried between packets.
    last_frame: Option<Packet>,
    /// A picture of the viewport's own clock is drawn (`clock.rs`): not one of the page's packets.
    carried: bool,
    /// The last packet whose heat started over and was binned, with the list's need it was drawn with: drawn
    /// again when the list grew after it (`take_heat_redo`), so a still view shows every listed row exactly.
    last_heat: Option<(Packet, u32)>,
    curve_dirty: bool,
    binned: bool,
    readbacks: Vec<Readback>,
    /// Pictures asked for and the ring they are read back through (`capture.rs`).
    captures: crate::capture::CaptureRing,
    /// The host's heat as the page built it, for members' views (`member_view.rs`).
    pub(crate) heat_log: member_view::HeatLog,
    /// A member's view is being drawn: the host's heat log is left as it is.
    pub(crate) member_drawing: bool,
    /// The tactical display's screen pass (`post.rs`) and its last settings (none while off).
    post: Option<crate::post::Post>,
    post_frame: Option<crate::packet::PostFrame>,
    /// Heat reads asked for: at most `max` values, once packet `after` is drawn, asked when
    /// (`request_heat_after`). Several may wait - the exposure's meter and its follower each read.
    pending_heat: Vec<(usize, u32, Instant, Reply<Option<Vec<f32>>>)>,
    pending_probe: Option<(f32, f32, Reply<Option<f32>>)>,
    pub stats: Stats,
    /// The frames' GPU time for the page's governors (`gputime.rs`).
    pub timer: crate::gputime::GpuTimer,
    /// Per-pass GPU and CPU phase times, with HEAT3D_VIEWPORT_PROFILE=1.
    pub prof: crate::prof::Profile,
    last_present: Option<Instant>,
    /// The last frame's final submit, for `catch_up` before the next image is acquired.
    last_submit: Option<wgpu::SubmissionIndex>,
    /// The load's rows pre-summed into cells (`presum.rs`): the overview's heat from cells, not rows.
    pub presum: crate::presum::Presum,
    /// The load's line segments summed the same way (`presum::Kind::Lines`): the overview's line heat.
    pub line_presum: crate::presum::Presum,
    /// The segment starts the line sums were built from (`HeatModes::lines_gen`), frames without line heat.
    line_presum_gen: u64,
    line_presum_idle: u32,
    /// The ramp curve as the page sent it, for the line sums' sprite (`presum::line_kernel`).
    curve_cpu: Vec<f32>,
    /// The line sums' sprite table (`KERNEL_RINGS` floats, then as many of a cap's disc) and the profile it was made for.
    line_kernel: Option<(Vec<u32>, wgpu::Buffer)>,
    /// This frame's line cells go through the bin and fold (`line_bin_frame`), not as sprites.
    pub line_binned: bool,
    /// `heat_uniform` for the binned line cells' caps (drawn as sprites after the fold).
    line_caps_pass: bool,
    /// The user's volumes filter the heat (the volumes block's mode): the rows are drawn.
    volumes_on: bool,
    /// The page's GPU budget for rows (`Msg::Budget`): the heat's sums take at most half of what the rows leave of it.
    pub card_budget: u64,
}

pub(crate) fn tex2d(device: &wgpu::Device, label: &str, w: u32, h: u32, format: wgpu::TextureFormat, usage: wgpu::TextureUsages) -> (wgpu::Texture, wgpu::TextureView) {
    let t = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d { width: w.max(1), height: h.max(1), depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage,
        view_formats: &[],
    });
    let v = t.create_view(&Default::default());
    (t, v)
}

/// One part of `Renderer::new`'s pipelines (made on a thread of its own): how long it took, and the CPU
/// time of its thread (`thread_cpu`; None where it is not read).
#[derive(Clone, Debug)]
pub struct PipelinePart {
    pub what: &'static str,
    pub wall: std::time::Duration,
    pub cpu: Option<std::time::Duration>,
}

/// The calling thread's CPU time, kernel and user (Windows only, else None).
pub fn thread_cpu() -> Option<std::time::Duration> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::FILETIME;
        use windows::Win32::System::Threading::{GetCurrentThread, GetThreadTimes};
        let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        // SAFETY: the current thread's pseudo handle, four out-parameters of ours.
        unsafe { GetThreadTimes(GetCurrentThread(), &mut c, &mut e, &mut k, &mut u) }.ok()?;
        let t = |f: FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
        Some(std::time::Duration::from_nanos((t(k) + t(u)) * 100))
    }
    #[cfg(not(windows))]
    None
}

pub(crate) fn module(device: &wgpu::Device, label: &str, src: &str) -> wgpu::ShaderModule {
    device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(src.into()) })
}

fn compute(device: &wgpu::Device, m: &wgpu::ShaderModule, entry: &str) -> wgpu::ComputePipeline {
    device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: Some(entry),
        layout: None,
        module: m,
        entry_point: Some(entry),
        compilation_options: Default::default(),
        cache: None,
    })
}

/// `compute` for a shader that sets every word of its workgroup memory itself before reading it
/// (the heat bin's gather tables, the resolve's coarse cells): wgpu's zeroing of it left out. On
/// DX12 that zeroing is a loop over the thousands of words that the HLSL compiler (FXC) unrolls: 41 s
/// of the app's start for the bin, 27 s for the resolve (`tests/pipeline_times.rs`).
fn compute_own_init(device: &wgpu::Device, m: &wgpu::ShaderModule, entry: &str) -> wgpu::ComputePipeline {
    device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: Some(entry),
        layout: None,
        module: m,
        entry_point: Some(entry),
        compilation_options: wgpu::PipelineCompilationOptions { zero_initialize_workgroup_memory: false, ..Default::default() },
        cache: None,
    })
}

pub(crate) const ADD: wgpu::BlendState = wgpu::BlendState {
    color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::One, operation: wgpu::BlendOperation::Add },
    alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::One, operation: wgpu::BlendOperation::Add },
};

pub(crate) fn render_pipe(
    device: &wgpu::Device,
    m: &wgpu::ShaderModule,
    vs: &str,
    fs: &str,
    format: wgpu::TextureFormat,
    blend: Option<wgpu::BlendState>,
    buffers: &[Option<wgpu::VertexBufferLayout>],
    depth: Option<wgpu::DepthStencilState>,
) -> wgpu::RenderPipeline {
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(fs),
        layout: None,
        vertex: wgpu::VertexState { module: m, entry_point: Some(vs), buffers, compilation_options: Default::default() },
        fragment: Some(wgpu::FragmentState {
            module: m,
            entry_point: Some(fs),
            targets: &[Some(wgpu::ColorTargetState { format, blend, write_mask: wgpu::ColorWrites::ALL })],
            compilation_options: Default::default(),
        }),
        primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
        depth_stencil: depth,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

const W_HEAT_SPLAT: &str = include_str!("../wgsl/heat_splat.wgsl");
/// Frames without line heat after which the line sums are given back.
const LINE_PRESUM_RELEASE: u32 = 600;
const W_HEAT_BIN: &str = include_str!("../wgsl/heat_bin.wgsl");
const W_HEAT_LIST: &str = include_str!("../wgsl/heat_list.wgsl");
const W_HEAT_RESOLVE: &str = include_str!("../wgsl/heat_resolve.wgsl");
const W_HEAT_LUT: &str = include_str!("../wgsl/heat_lut.wgsl");

/// The fold's kernel table made from the line sums' sprite (`presum::line_kernel`, its rings at binding 4)
/// instead of the ramp: `heat_lut.wgsl` with its `kernel` read from the rings, so the table is averaged
/// over a texel exactly as the ramp's is.
pub fn lut_line_wgsl() -> String {
    let start = W_HEAT_LUT.find("fn kernel(d : f32) -> f32 {").expect("heat_lut.wgsl kernel");
    // Past the function's closing brace (the file may have either line ending).
    let end = start + W_HEAT_LUT[start..].find("\n}").expect("heat_lut.wgsl kernel end") + 2;
    let rings = crate::presum::KERNEL_RINGS;
    format!(
        "{}@group(0) @binding(4) var<storage, read> rings : array<f32>;\nfn kernel(d : f32) -> f32 {{\n  if (d >= 1.0) {{ return 0.0; }}\n  return rings[min(u32(d * {rings}.0), {}u)];\n}}\n{}",
        &W_HEAT_LUT[..start],
        rings - 1,
        &W_HEAT_LUT[end..]
    )
}
/// The fold for line cells: its kernel (the sparse cells' rows, gathered one by one) the line sums' sprite
/// table at binding 18, as `lut_line_wgsl` makes the dense cells' table from it.
pub fn fold_line_wgsl() -> String {
    let start = W_HEAT_FOLD.find("fn kernel(d : f32) -> f32 {").expect("heat_fold.wgsl kernel");
    // Past the function's closing brace (the file may have either line ending).
    let end = start + W_HEAT_FOLD[start..].find("\n}").expect("heat_fold.wgsl kernel end") + 2;
    let rings = crate::presum::KERNEL_RINGS;
    format!(
        "{}@group(0) @binding(18) var<storage, read> rings : array<f32>;\nfn kernel(d : f32) -> f32 {{\n  if (d >= 1.0) {{ return 0.0; }}\n  return rings[min(u32(d * {rings}.0), {}u)];\n}}\n{}",
        &W_HEAT_FOLD[..start],
        rings - 1,
        &W_HEAT_FOLD[end..]
    )
}
const W_HEAT_FOLD: &str = include_str!("../wgsl/heat_fold.wgsl");
const W_FILTER: &str = include_str!("../wgsl/filter_pass.wgsl");
const W_DECAY: &str = include_str!("../wgsl/decay.wgsl");
const W_MERGE: &str = include_str!("../wgsl/merge.wgsl");
const W_COMPOSITE: &str = include_str!("../wgsl/composite.wgsl");
const W_MESH: &str = include_str!("../wgsl/mesh.wgsl");
const W_LINE: &str = include_str!("../wgsl/line.wgsl");

impl Renderer {
    /// A device on `adapter`, drawing its output in `out_format` (the surface's, or an offscreen one).
    pub fn new(adapter: &wgpu::Adapter, out_format: wgpu::TextureFormat) -> anyhow::Result<Self> {
        let info = adapter.get_info();
        let have = adapter.features();
        // Float32 heat where the card blends and filters it (the web's `float32-blendable`): the
        // adapter's own format capabilities, which wgpu exposes behind this feature.
        let want = wgpu::Features::FLOAT32_FILTERABLE | wgpu::Features::TEXTURE_ADAPTER_SPECIFIC_FORMAT_FEATURES;
        let f32_ok = |f: wgpu::TextureFormat| {
            let flags = adapter.get_texture_format_features(f).flags;
            flags.contains(wgpu::TextureFormatFeatureFlags::BLENDABLE | wgpu::TextureFormatFeatureFlags::FILTERABLE)
        };
        let heat_f32 = have.contains(want) && f32_ok(wgpu::TextureFormat::R32Float) && f32_ok(wgpu::TextureFormat::Rgba32Float);
        let mut limits = adapter.limits();
        // As much as the card gives: one binding per chunk, up to 2 GiB.
        limits.max_storage_buffer_binding_size = limits.max_storage_buffer_binding_size.min(2_147_483_644);
        let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("3DHeat viewport"),
            // The frame timer's timestamps where the card has them (`gputime.rs`).
            required_features: (if heat_f32 { want } else { wgpu::Features::empty() }) | crate::gputime::features(have)
                // Figures' atlases at a quarter of the size (`figures.rs` `skin_slice`).
                | (have & wgpu::Features::TEXTURE_COMPRESSION_BC),
            required_limits: limits,
            ..Default::default()
        }))?;
        // A buffer or texture the card refused outside a scope of its own (`VRAM_CREATE_PCT`): said as
        // memory, not as a bug; the pass that needed it is skipped, the device stays.
        let lost = Arc::new(parking_lot::Mutex::new(None::<String>));
        {
            let (lost, refused) = (lost.clone(), std::sync::atomic::AtomicBool::new(false));
            device.on_uncaptured_error(Arc::new(move |e| match e {
                wgpu::Error::OutOfMemory { .. } => {
                    refused.store(true, std::sync::atomic::Ordering::Relaxed);
                    crate::report_memory("viewport: the graphics card's memory is full", &format!("{e}"));
                }
                _ => {
                    let text = format!("{e:?}");
                    if crate::failures::only_follows(lost.lock().is_some(), refused.load(std::sync::atomic::Ordering::Relaxed), &text) {
                        crate::failures::note_seldom("viewport: a GPU error that follows from the one before", &text);
                    } else {
                        crate::report_gpu("viewport: a GPU error (validation, a shader or pipeline)", &text);
                    }
                }
            }));
        }
        {
            // What the heat list is sized from (`list_max_rows`): said once, as the card has it.
            let l = device.limits();
            crate::note(&format!(
                "viewport: {} ({:?}): storage binding {} MB, buffer {} MB: the heat list holds up to {} rows a round",
                info.name,
                info.backend,
                l.max_storage_buffer_binding_size >> 20,
                l.max_buffer_size >> 20,
                list_max_rows(&l)
            ));
        }
        {
            let lost = lost.clone();
            device.set_device_lost_callback(move |reason, message| {
                crate::note(&format!("viewport: GPU device lost ({reason:?}): {message}"));
                lost.lock().get_or_insert_with(|| format!("GPU device lost ({reason:?}){}", if message.is_empty() { String::new() } else { format!(": {message}") }));
            });
        }
        let heat_format = if heat_f32 { wgpu::TextureFormat::R32Float } else { wgpu::TextureFormat::R16Float };

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Linear,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            ..Default::default()
        });
        let tex_usage = wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST;
        let (lut_tex, lut_view) = tex2d(&device, "colour ramp", LUT_WIDTH, LUT_HEIGHT, wgpu::TextureFormat::Rgba8Unorm, tex_usage);
        let (curve_tex, curve_view) = tex2d(&device, "sprite ramp curve", CURVE_LUT_SIZE, 1, wgpu::TextureFormat::R16Float, tex_usage);
        let storage = wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST;
        let buf = |label: &str, size: u64, usage: wgpu::BufferUsages| device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage, mapped_at_creation: false });
        let block_buf = buf("block starts", MAX_PLAN_BLOCKS as u64 * 4, storage);
        let sign_buf = buf("sign tables", (SIGN_TABLE_SIZE * 2 * 4) as u64, storage);
        let volume_tex = crate::overlays::volume_texture(&device, "volumes");
        let filter_table = buf("filter table", 4096, storage);
        let empty = buf("empty storage", 16, storage);
        let ring = Ring { buf: buf("uniforms", RING_BYTES, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST), data: Vec::with_capacity(1 << 20) };
        // The level's atlas placeholder: opaque white, one tile entry.
        let (atlas_tex, atlas_view) = tex2d(&device, "atlas placeholder", 1, 1, wgpu::TextureFormat::Rgba8Unorm, tex_usage);
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &atlas_tex, mip_level: 0, origin: Default::default(), aspect: Default::default() },
            &[255, 255, 255, 255],
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(4), rows_per_image: None },
            wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
        );
        let atlas_tiles = buf("atlas tiles", 16, storage);
        let (surface_tex, surface_view) = tex2d(&device, "surface atlas placeholder", 1, 1, wgpu::TextureFormat::Rgba8Unorm, tex_usage);
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &surface_tex, mip_level: 0, origin: Default::default(), aspect: Default::default() },
            &[128, 128, 255, 0],
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(4), rows_per_image: None },
            wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
        );
        let atlas_backed = buf("atlas backed", 16, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        queue.write_buffer(&atlas_backed, 0, bytemuck::cast_slice(&[1u32, 1, 1, 0]));
        // Everything visible by default, as the page's first frame has it.
        let signs: Vec<f32> = (0..SIGN_TABLE_SIZE * 2).map(|i| if i < SIGN_TABLE_SIZE { 1.0 } else { 0.0 }).collect();
        queue.write_buffer(&sign_buf, 0, bytemuck::cast_slice(&signs));

        let m_splat = module(&device, "heat", W_HEAT_SPLAT);
        let m_decay = module(&device, "decay", W_DECAY);
        let m_merge = module(&device, "merge", W_MERGE);
        let m_comp = module(&device, "composite", W_COMPOSITE);
        let m_mesh = module(&device, "mesh", W_MESH);
        let m_filter = module(&device, "filter pass", W_FILTER);
        let heat_formats =
            if heat_f32 { [wgpu::TextureFormat::R32Float, wgpu::TextureFormat::Rgba32Float] } else { [wgpu::TextureFormat::R16Float, wgpu::TextureFormat::Rgba16Float] };
        let decay_blend = wgpu::BlendState {
            color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Zero, dst_factor: wgpu::BlendFactor::Src, operation: wgpu::BlendOperation::Add },
            alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Zero, dst_factor: wgpu::BlendFactor::Src, operation: wgpu::BlendOperation::Add },
        };
        let vbuf =
            |stride: u64, attrs: &'static [wgpu::VertexAttribute]| wgpu::VertexBufferLayout { array_stride: stride, step_mode: wgpu::VertexStepMode::Vertex, attributes: attrs };
        let alpha_blend = wgpu::BlendState {
            color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::SrcAlpha, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
            alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
        };
        // The pipelines, on several threads: each compile is the driver's and the shader compiler's
        // CPU time (on DX12 the HLSL compiler's), one after another they held the viewport's start.
        // Each part's own CPU time too (its thread's): what its compiles cost whatever else runs beside them
        // (`tests/pipeline_times.rs` weighs it against a reference compiled in the same run).
        fn timed<T>(took: &std::sync::Mutex<Vec<PipelinePart>>, what: &'static str, f: impl FnOnce() -> T) -> T {
            let (at, cpu) = (std::time::Instant::now(), thread_cpu());
            let made = f();
            let cpu = thread_cpu().zip(cpu).map(|(b, a)| b.saturating_sub(a));
            took.lock().unwrap().push(PipelinePart { what, wall: at.elapsed(), cpu });
            made
        }
        fn join<T>(h: std::thread::ScopedJoinHandle<'_, T>) -> T {
            h.join().unwrap_or_else(|p| std::panic::resume_unwind(p))
        }
        let software = info.device_type == wgpu::DeviceType::Cpu && std::env::var_os("HEAT3D_GPU_SMOKE").is_none();
        let started = std::time::Instant::now();
        // How long each part took: one shader the compiler unrolls holds the whole start (native-app.md, "Start").
        let took = std::sync::Mutex::new(Vec::new());
        let (d, took) = (&device, &took);
        let (heat_pipes, post, figures, overlays, ability_fx, ranges, modes, occ, tracks, (terrain, plants), world_heat, bin_pipes, scene_pipes) = std::thread::scope(|sc| {
            let heat_pipes = sc.spawn(|| timed(took, "heat", || {
                let mut splat = HashMap::new();
                let mut decay = HashMap::new();
                let mut merge = HashMap::new();
                for f in heat_formats {
                    splat.insert(f, render_pipe(d, &m_splat, "vsHeat", "fsHeat", f, Some(ADD), &[], None));
                    decay.insert(f, render_pipe(d, &m_decay, "vsFullscreen", "fsDecay", f, Some(decay_blend), &[], None));
                    merge.insert(f, render_pipe(d, &m_merge, "vsFullscreen", "fsMerge", f, Some(ADD), &[], None));
                }
                (splat, decay, merge)
            }));
            let post = sc.spawn(|| timed(took, "post", || crate::post::Post::new(d, out_format)));
            let figures = sc.spawn(|| timed(took, "figures", || crate::figures::Figures::new(d, out_format)));
            let ability_fx = sc.spawn(|| timed(took, "ability_fx", || crate::ability_fx::AbilityFx::new(d)));
            let overlays = sc.spawn(|| timed(took, "overlays", || crate::overlays::Overlays::new(d, out_format)));
            let ranges = sc.spawn(|| timed(took, "ranges", || crate::ranges::Ranges::new(d)));
            let modes = sc.spawn(|| timed(took, "modes", || crate::heatmodes::HeatModes::new(d, out_format)));
            let occ = sc.spawn(|| timed(took, "occ", || crate::occlusion::Occlusion::new(d)));
            let tracks = sc.spawn(|| timed(took, "tracks", || crate::tracks::Tracks::new(d)));
            let terrain = sc.spawn(|| timed(took, "terrain", || crate::terrain::Terrain::new(d)));
            let plants = sc.spawn(|| timed(took, "plants", || crate::plants::Plants::new(d)));
            let world_heat = sc.spawn(|| timed(took, "world heat", || world_heat::WorldHeat::new(d, heat_formats, out_format)));
            // Not on a software adapter, as the web: no faster than the splat on a CPU, and the grid's
            // memory is the process's there (the smoke tests on lavapipe still bin, to cover the path).
            let bin_pipes = sc.spawn(move || timed(took, "heat bin", || {
                (!software).then(|| {
                    let m_bin = module(d, "heat bin", W_HEAT_BIN);
                    let m_res = module(d, "heat bin resolve", W_HEAT_RESOLVE);
                    (compute_own_init(d, &m_bin, "csBin"), compute_own_init(d, &m_res, "csResolve"), compute(d, &m_res, "csDilate"))
                })
            }));
            let bin_rest = sc.spawn(move || timed(took, "heat bin list", || {
                (!software).then(|| {
                    let m_list = module(d, "heat bin list", W_HEAT_LIST);
                    let m_lut = module(d, "heat bin kernel", W_HEAT_LUT);
                    let m_fold = module(d, "heat bin fold", W_HEAT_FOLD);
                    let mut fold = HashMap::new();
                    let mut list_pipe = HashMap::new();
                    for f in heat_formats {
                        fold.insert(f, render_pipe(d, &m_fold, "vsFold", "fsFold", f, Some(ADD), &[], None));
                        list_pipe.insert(f, render_pipe(d, &m_list, "vsHeat", "fsHeat", f, Some(ADD), &[], None));
                    }
                    (compute(d, &m_lut, "csLut"), compute(d, &m_fold, "csArgs"), fold, list_pipe)
                })
            }));
            // The scene's own pipelines here meanwhile.
            let scene_pipes = timed(took, "scene", || {
                let composite = render_pipe(d, &m_comp, "vsFullscreen", "fsComposite", out_format, None, &[], None);
                let mesh = render_pipe(
                    d,
                    &m_mesh,
                    "vsMesh",
                    "fsMesh",
                    SCENE_FORMAT,
                    Some(alpha_blend),
                    &crate::occlusion::mesh_buffers(),
                    // Reverse-Z: nearer is larger, an equal depth passes (`GPU_DEPTH_TEST`).
                    Some(wgpu::DepthStencilState {
                        format: DEPTH_FORMAT,
                        depth_write_enabled: Some(true),
                        depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
                        stencil: Default::default(),
                        bias: Default::default(),
                    }),
                );
                let filter_pass = compute(d, &m_filter, "main");
                let m_line = module(d, "line", W_LINE);
                const LINE_ATTRS: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x4];
                let line = d.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("line"),
                    layout: None,
                    vertex: wgpu::VertexState { module: &m_line, entry_point: Some("vsLine"), buffers: &[Some(vbuf(28, &LINE_ATTRS))], compilation_options: Default::default() },
                    fragment: Some(wgpu::FragmentState {
                        module: &m_line,
                        entry_point: Some("fsLine"),
                        targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(alpha_blend), write_mask: wgpu::ColorWrites::ALL })],
                        compilation_options: Default::default(),
                    }),
                    primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::LineList, ..Default::default() },
                    depth_stencil: Some(wgpu::DepthStencilState {
                        format: DEPTH_FORMAT,
                        depth_write_enabled: Some(false),
                        depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
                        stencil: Default::default(),
                        bias: Default::default(),
                    }),
                    multisample: Default::default(),
                    multiview_mask: None,
                    cache: None,
                });
                (composite, mesh, filter_pass, line)
            });
            let bin_pipes = join(bin_pipes).zip(join(bin_rest));
            (
                join(heat_pipes),
                join(post),
                join(figures),
                join(overlays),
                join(ability_fx),
                join(ranges),
                join(modes),
                join(occ),
                join(tracks),
                (join(terrain), join(plants)),
                join(world_heat),
                bin_pipes,
                scene_pipes,
            )
        });
        let mut pipeline_parts = took.lock().unwrap().clone();
        pipeline_parts.sort_unstable_by(|a, b| b.wall.cmp(&a.wall));
        let longest: Vec<String> = pipeline_parts.iter().take(3).map(|p| format!("{} {} ms", p.what, p.wall.as_millis())).collect();
        crate::note(&format!("viewport: pipelines made in {} ms (longest: {})", started.elapsed().as_millis(), longest.join(", ")));
        let (splat, decay, merge) = heat_pipes;
        let (composite, mesh, filter_pass, line) = scene_pipes;
        let bin = bin_pipes.map(|((bin, resolve, dilate), (lut, args_pipe, fold, list_pipe))| {
            let lut_n = (BIN_LUT_LEVELS * BIN_LUT_SIDE * BIN_LUT_SIDE) as u64;
            HeatBin {
                bin,
                resolve,
                dilate,
                lut,
                args_pipe,
                fold,
                list_pipe,
                params: buf("heat bin params", BIN_PARAM_BYTES as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                lut_params: buf("heat bin kernel params", 16, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                lut_buf: buf("heat bin kernel", lut_n * 8, storage),
                list: buf("heat bin list", (BIN_LIST_HEAD + BIN_LIST_ROWS) as u64 * 4, storage | wgpu::BufferUsages::COPY_SRC),
                list_rows: BIN_LIST_ROWS,
                rounds: Vec::new(),
                list_need: 0,
                list_reads: (0..3)
                    .map(|_| ListRead {
                        buf: buf("heat list read", BIN_LIST_HEAD as u64 * 4, wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST),
                        state: Arc::new(std::sync::atomic::AtomicU8::new(LIST_READ_FREE)),
                    })
                    .collect(),
                list_redo: 0,
                args: buf("heat bin draws", BIN_SLOTS as u64 * 16, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::INDIRECT),
                bins: None,
                grid: None,
                lut_key: String::new(),
                lut_line: None,
                fold_line: HashMap::new(),
                idle: 0,
            }
        });
        let stats = Stats { adapter: info.name.clone(), backend: format!("{:?}", info.backend), heat_format: format!("{heat_format:?}"), ..Default::default() };
        let timer = crate::gputime::GpuTimer::new(&device, &queue);
        let prof = crate::prof::Profile::new(&device, &queue);
        let labels = crate::labels::Labels::new(&device, out_format);
        let presum = crate::presum::Presum::new(&device).timed(&queue);
        let line_presum = crate::presum::Presum::of(&device, crate::presum::Kind::Lines).timed(&queue);
        Ok(Self {
            pipeline_parts,
            timer,
            prof,
            device,
            queue,
            info,
            lost,
            out_format,
            heat_f32,
            ring,
            sampler,
            lut_tex,
            lut_view,
            curve_tex,
            curve_view,
            block_buf,
            block_scratch: Vec::new(),
            sign_buf,
            signs,
            volume_tex,
            filter_table,
            empty,
            atlas_view,
            atlas_tiles,
            surface_view,
            atlas_backed,
            splat,
            decay,
            merge,
            composite,
            mesh,
            line,
            grid: None,
            figures,
            overlays,
            ability_fx,
            labels,
            ranges,
            modes,
            terrain,
            plants,
            occ,
            m_splat,
            m_decay,
            m_merge,
            tracks,
            tiles: Default::default(),
            world_heat,
            filter_pass,
            bin,
            width: 0,
            height: 0,
            heat_w: 0,
            heat_h: 0,
            heat_format,
            scene: None,
            depth: None,
            struct_depth: None,
            heat_sets: Vec::new(),
            chunks: Vec::new(),
            resident_rows: 0,
            dropped_rows: 0,
            gpu_bytes: 0,
            level: Vec::new(),
            loose_images: [None, None],
            level_shown: 0,
            level_touched: std::cell::Cell::new(0),
            world: Default::default(),
            world_queue: Default::default(),
            world_out: Default::default(),
            world_waiting: Default::default(),
            world_hidden: Default::default(),
            map: None,
            level_token: 0,
            pending_tiles: None,
            wire_wanted: Vec::new(),
            view: None,
            applied: None,
            wanted: None,
            missing_columns: Vec::new(),
            failed_columns: Default::default(),
            has_time: false,
            value_cols: (String::new(), String::new()),
            last_frame: None,
            carried: false,
            last_heat: None,
            curve_dirty: true,
            binned: false,
            readbacks: Vec::new(),
            captures: Default::default(),
            heat_log: Default::default(),
            member_drawing: false,
            // Made at start, as the other pipelines: made at the first tactical frame it held up the frame
            // thread for their compile, packets queued, and the page dropped the one the view settled on.
            post: Some(post),
            post_frame: None,
            globe: None,
            pending_heat: Vec::new(),
            pending_probe: None,
            stats,
            last_present: None,
            last_submit: None,
            presum,
            line_presum,
            line_presum_gen: 0,
            line_presum_idle: 0,
            curve_cpu: Vec::new(),
            line_kernel: None,
            line_binned: false,
            line_caps_pass: false,
            volumes_on: false,
            card_budget: u64::MAX,
        })
    }

    pub fn heat_precision_f32(&self) -> bool {
        self.heat_f32
    }

    // ------------------------------------------------------------ data

    /// Drops every chunk (a new dataset follows, or none).
    pub fn clear_dataset(&mut self, has_time: bool) {
        crate::trace(|| format!("clear dataset ({} chunks)", self.chunks.len()));
        self.presum.invalidate();
        self.line_presum.invalidate();
        self.chunks.clear();
        self.resident_rows = 0;
        self.dropped_rows = 0;
        self.gpu_bytes = 0;
        self.applied = None;
        self.wanted = None;
        self.missing_columns.clear();
        self.failed_columns.clear();
        self.has_time = has_time;
        self.modes.clear();
    }

    pub fn add_chunk(&mut self, c: GpuChunk) {
        let i = c.index;
        if self.chunks.len() <= i {
            self.chunks.resize_with(i + 1, || None);
        }
        crate::trace(|| format!("add chunk {i} ({} rows)", c.rows));
        self.presum.invalidate();
        self.line_presum.invalidate();
        self.resident_rows += c.rows as u64;
        self.gpu_bytes += c.bytes;
        // Filters already asked for need this chunk's columns too; until they come it is not drawn.
        let mut names: Vec<String> = self.wanted.as_ref().or(self.applied.as_ref()).map(|set| set.filters.iter().map(|f| f.column.clone()).collect()).unwrap_or_default();
        names.extend([self.value_cols.0.clone(), self.value_cols.1.clone()].into_iter().filter(|n| !n.is_empty()));
        for name in names {
            if !self.missing_columns.iter().any(|(k, n)| *k == i && *n == name) {
                self.missing_columns.push((i, name));
            }
        }
        self.chunks[i] = Some(c);
    }

    /// Gives GPU memory back while the rows hold more than `budget` (the page's budget dropped:
    /// another program took memory, or the person lowered it), as the web's `shrinkToBudget`:
    /// whole chunks from the last, with their columns, which stay in place drawn by nothing
    /// (the plan skips a chunk that is not there). True when something was given back.
    pub fn shrink_to(&mut self, budget: u64) -> bool {
        let mut gave = false;
        while self.gpu_bytes > budget {
            let Some(i) = self.chunks.iter().rposition(|c| c.is_some()) else { break };
            let c = self.chunks[i].take().unwrap();
            let held = c.bytes + c.pass_bits.as_ref().map_or(0, |b| b.size()) + c.values.as_ref().map_or(0, |b| b.size()) + c.columns.values().map(|b| b.size()).sum::<u64>();
            self.gpu_bytes = self.gpu_bytes.saturating_sub(held);
            self.resident_rows = self.resident_rows.saturating_sub(c.rows as u64);
            self.dropped_rows += c.rows as u64;
            gave = true;
        }
        if gave {
            crate::trace(|| format!("shrink to {budget} bytes"));
            self.presum.invalidate();
            self.line_presum.invalidate();
        }
        gave
    }

    /// Whether a chunk has every column the drawn filters read (or cannot have it).
    fn filterable(&self, chunk: &GpuChunk) -> bool {
        self.applied.as_ref().is_none_or(|a| a.filters.iter().all(|f| chunk.columns.contains_key(&f.column) || self.failed_columns.contains(&(chunk.index, f.column.clone()))))
    }

    pub fn add_column(&mut self, chunk: usize, name: String, buffer: wgpu::Buffer) {
        if let Some(Some(c)) = self.chunks.get_mut(chunk) {
            // Two groups set against each other: the pair before it goes, or every edit of a group kept its rows here.
            if name.starts_with("@pair:") {
                let gone: Vec<String> = c.columns.keys().filter(|k| k.starts_with("@pair:")).cloned().collect();
                for k in gone {
                    let old = c.columns.remove(&k).map_or(0, |b| b.size());
                    self.gpu_bytes = self.gpu_bytes.saturating_sub(old);
                }
            }
            self.gpu_bytes += buffer.size();
            c.columns.insert(name.clone(), buffer);
        }
        self.missing_columns.retain(|(k, n)| !(*k == chunk && *n == name));
    }

    /// The level as a mesh (none: no level), its texture, edges and map gone with the old one.
    pub fn set_level(&mut self, level: Option<&LevelMesh>) {
        self.level_token += 1;
        self.pending_tiles = None;
        self.map = None;
        self.wire_wanted.clear();
        self.level = level.and_then(|l| crate::occlusion::GpuMesh::new(&self.device, l, "level", false)).into_iter().collect();
        self.settle_loose_images(level.is_some());
        self.show_level(true);
    }

    /// The level's atlas (`LEVEL_IMAGE`, `surface` false) or surface atlas: on each of its meshes (a big level's
    /// slabs share it), counted once; held apart while it has none (`loose_images`).
    fn put_level_image(&mut self, img: crate::occlusion::BuiltImage, surface: bool) {
        if self.level.is_empty() {
            if let Some(old) = self.loose_images[surface as usize].replace(img) {
                old.destroy();
            }
            if !surface {
                self.put_pending_tiles();
            }
            return;
        }
        for (k, m) in self.level.iter_mut().enumerate() {
            if surface {
                m.put_surface_shared(&img, k == 0);
            } else {
                m.put_image_shared(&img, k == 0);
            }
        }
        if !surface {
            self.put_pending_tiles();
        }
    }

    /// A new level's meshes in place (`same`: of the level whose images came before them): the images held
    /// apart go onto them; otherwise (no level, another level) they are let go.
    fn settle_loose_images(&mut self, same: bool) {
        for surface in [false, true] {
            let Some(img) = self.loose_images[surface as usize].take() else { continue };
            if same && !self.level.is_empty() {
                self.put_level_image(img, surface);
            } else if !same {
                img.destroy();
            } else {
                self.loose_images[surface as usize] = Some(img);
            }
        }
    }

    /// Whether the level's atlas is held with no mesh of the level to hold it (`loose_images`), for tests.
    pub fn level_atlas_loose(&self) -> bool {
        self.loose_images[0].is_some()
    }

    /// Whether a surface atlas is held apart, and the placed kinds' tile table's bytes, for tests.
    pub fn placed_textures(&self) -> (bool, u64) {
        (self.loose_images[1].is_some(), self.plants.tile_table_bytes())
    }

    /// The level's atlas and surface atlas once here: on its first mesh, or held apart (`loose_images`).
    fn level_images(&self) -> Option<(&wgpu::TextureView, Option<&wgpu::TextureView>)> {
        match self.level.first() {
            Some(m) => m.texture.as_ref().map(|t| (&t.1, m.surface.as_ref().map(|s| &s.1))),
            None => self.loose_images[0].as_ref().map(|a| (a.view(), self.loose_images[1].as_ref().map(|s| s.view()))),
        }
    }

    /// A new level's meshes in place: one shown at once (`all`, or a level in one piece), a
    /// big level's slabs one a frame after a touch each (`touch_slab`).
    fn show_level(&mut self, all: bool) {
        let n = if all || self.level.len() < 2 { self.level.len() } else { 0 };
        self.level_shown = n;
        self.level_touched.set(n);
    }

    /// The level's first mesh: whether it has its atlas and surface atlas, and its tile table's bytes; for tests.
    pub fn level_textures(&self) -> (bool, bool, u64) {
        self.level.first().map_or((false, false, 0), |m| (m.texture.is_some(), m.surface.is_some(), m.tile_table.as_ref().map_or(0, |t| t.size())))
    }

    /// How many of the level's meshes are drawn (`level_shown`), for tests.
    pub fn level_shown(&self) -> (usize, usize) {
        (self.level_shown, self.level.len())
    }

    /// A big level's slabs still to be shown, one a scene drawn (`touch_slab`): the page draws the scene meanwhile.
    pub fn level_revealing(&self) -> bool {
        self.level_shown < self.level.len()
    }

    /// The device and queue the level thread makes a level's buffers and textures with (`build_level`).
    pub fn level_maker(&self) -> (wgpu::Device, wgpu::Queue) {
        (self.device.clone(), self.queue.clone())
    }

    /// A level message `build_level` made ready off this thread: swapped in, nothing made here.
    pub fn level_ready(&mut self, r: LevelReady) -> anyhow::Result<()> {
        match r {
            LevelReady::Mesh(mut m, keep) => {
                self.level_token += 1;
                self.pending_tiles = None;
                self.map = None;
                self.wire_wanted.clear();
                if keep {
                    if let Some(old) = self.level.first() {
                        for (k, n) in m.iter_mut().enumerate() {
                            n.share_texture(old, k == 0);
                        }
                    }
                }
                self.level = m;
                // The images of this level that came before any mesh of it (none came: the level went first).
                self.settle_loose_images(true);
                // The same level again with other index sets (`keep`) is shown at once: its old
                // slabs are gone, and the level must not empty out for a few frames.
                self.show_level(keep);
            }
            LevelReady::Image(img) => self.put_level_image(img, false),
            LevelReady::Surface(img) => self.put_level_image(img, true),
            LevelReady::Indices(sets) => {
                // Ground edges built from the old sets are for another level now.
                self.level_token += 1;
                // A slabbed level's new simplification comes as a new level (`setLevelIndices`).
                if let (true, Some(sets)) = (self.level.len() == 1, sets) {
                    self.level[0].put_indices(sets);
                }
            }
            LevelReady::Plants(p) => self.plants.set(p),
            LevelReady::PlantEdges(e) => self.plants.set_edges(e),
            LevelReady::Raw(b) => self.level_message(&b)?,
        }
        Ok(())
    }

    /// The tiles' places that came with the atlas just put (`LEVEL_TILES`), on every mesh and the placed kinds; its old
    /// surface atlas let go when none follows.
    fn put_pending_tiles(&mut self) {
        if let Some((rects, plants, surface)) = self.pending_tiles.take() {
            self.plants.put_tile_rects(&self.device, &plants);
            if !surface {
                if let Some(old) = self.loose_images[1].take() {
                    old.destroy();
                }
            }
            for m in self.level.iter_mut() {
                m.put_tile_rects(&self.device, &rects);
                if !surface {
                    m.drop_surface();
                }
            }
        }
    }

    /// One of the page's level messages (`src/render/native/levelMessages.ts`): none, the level's
    /// mesh, its atlas, an image level's picture.
    pub fn level_message(&mut self, b: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(b.len() >= 4, "level message");
        let w = |k: usize| -> anyhow::Result<u32> {
            anyhow::ensure!(b.len() >= k * 4 + 4, "level message head");
            Ok(u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]]))
        };
        match w(0)? {
            LEVEL_NONE => {
                self.set_level(None);
                self.plants.set(None);
            }
            LEVEL_PLANTS => self.plants.set(crate::plants::build(&self.device, b)?),
            LEVEL_PLANT_TREES => self.plants.trees(&self.queue, b)?,
            LEVEL_PLANT_INDICES => self.plants.put_indices(&self.queue, b)?,
            LEVEL_PLANT_EDGES => self.plants.set_edges(crate::plants::build_edges(&self.device, b)?),
            LEVEL_MESH if w(1)? != 0 => {
                if let Some(bounds) = crate::tile_swap::message_bounds(b) {
                    self.world_waiting.insert(w(1)?, bounds);
                }
                self.world_queue.push_back(b.to_vec());
            }
            LEVEL_IMAGE if w(1)? != 0 => self.world_queue.push_back(b.to_vec()),
            LEVEL_MESH => {
                let l = LevelMesh::parse(&b[8..]).ok_or_else(|| anyhow::anyhow!("level mesh body"))?;
                self.set_level(Some(&l));
            }
            LEVEL_IMAGE | LEVEL_SURFACE => {
                // Held apart while the level has no mesh (all its shapes placed kinds, drawn from it).
                let (width, height, mips) = (w(2)?, w(3)?, w(4)?);
                let img = crate::occlusion::build_image(&self.device, &self.queue, false, width, height, mips, &b[20..])?;
                self.put_level_image(img, w(0)? == LEVEL_SURFACE);
            }
            LEVEL_TILES => {
                let (n, surface) = (w(1)? as usize, w(2)? != 0);
                anyhow::ensure!(b.len() >= 12 + n * 4, "level tiles short");
                let floats = |b: &[u8]| b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<f32>>();
                self.pending_tiles = Some((floats(&b[12..12 + n * 4]), floats(&b[12 + n * 4..]), surface));
            }
            LEVEL_INDICES => {
                let (ng, ns, ne) = (w(1)? as usize, w(2)? as usize, w(3)? as usize);
                anyhow::ensure!(b.len() >= (4 + ng + ns + ne) * 4, "level indices short");
                let words: Vec<u32> = b[16..(4 + ng + ns + ne) * 4].chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
                let glass = w(4 + ng + ns + ne).unwrap_or(0) as usize;
                // Ground edges built from the old sets are for another level now.
                self.level_token += 1;
                if let [m] = self.level.as_mut_slice() {
                    m.set_indices(&self.device, &words[..ng], &words[ng..ng + ns], &words[ng + ns..], glass);
                }
            }
            LEVEL_TERRAIN | LEVEL_TERRAIN_TILE | LEVEL_BOXES => self.terrain.message(&self.device, &self.queue, b)?,
            LEVEL_DROP => {
                let id = w(1)?;
                let of = |m: &Vec<u8>| u32::from_le_bytes([m[4], m[5], m[6], m[7]]);
                if id == u32::MAX {
                    self.world.clear();
                    self.world_queue.clear();
                    self.world_out.clear();
                    self.world_waiting.clear();
                } else {
                    // One not drawn yet covers nothing; any other stays until its replacements are made.
                    if let Some(m) = self.world.remove(&id) {
                        if !self.world_hidden.contains(&id) {
                            self.world_out.insert(id, m);
                        }
                    }
                    self.world_queue.retain(|m| of(m) != id);
                    self.world_waiting.remove(&id);
                }
                self.settle_world();
            }
            LEVEL_MAP => {
                let (width, height) = (w(1)?, w(2)?);
                let limit = self.device.limits().max_texture_dimension_2d;
                anyhow::ensure!(width >= 1 && height >= 1 && width <= limit && height <= limit, "map {width} x {height} past the device's {limit}");
                let n = width as usize * height as usize * 4;
                anyhow::ensure!(b.len() >= 12 + n, "map pixels short");
                let (tex, view) = tex2d(&self.device, "map", width, height, wgpu::TextureFormat::Rgba8Unorm, wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST);
                self.queue.write_texture(
                    wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: 0, origin: Default::default(), aspect: Default::default() },
                    &b[12..12 + n],
                    wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(width * 4), rows_per_image: Some(height) },
                    wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
                );
                self.map = Some((tex, view));
            }
            k => anyhow::bail!("level message kind {k}"),
        }
        Ok(())
    }

    /// `settleTiles`: the old tiles whose replacements are all made go, and those are drawn from now on.
    fn settle_world(&mut self) {
        let out: Vec<_> = self.world_out.iter().map(|(k, m)| (*k, m.bounds)).collect();
        let made: Vec<_> = if out.is_empty() { Vec::new() } else { self.world.iter().map(|(k, m)| (*k, m.bounds)).collect() };
        let waiting: Vec<_> = self.world_waiting.values().copied().collect();
        let (free, hidden) = crate::tile_swap::settle(&out, &waiting, &made);
        for k in free {
            self.world_out.remove(&k);
        }
        self.world_hidden = hidden;
    }

    /// `flushTiles`: queued tile meshes and images made for up to 3 ms, at least one.
    fn flush_world(&mut self) {
        let until = Instant::now() + std::time::Duration::from_millis(3);
        let mut made = 0;
        let mut meshes = false;
        while let Some(m) = self.world_queue.pop_front() {
            let w = |k: usize| u32::from_le_bytes([m[k * 4], m[k * 4 + 1], m[k * 4 + 2], m[k * 4 + 3]]);
            let id = w(1);
            if w(0) == LEVEL_MESH {
                self.world_waiting.remove(&id);
                meshes = true;
            }
            match w(0) {
                LEVEL_MESH => match LevelMesh::parse(&m[8..]) {
                    Some(l) => match crate::occlusion::GpuMesh::new(&self.device, &l, "tile", true) {
                        Some(g) => {
                            self.world.insert(id, g);
                        }
                        None => {
                            self.world.remove(&id);
                        }
                    },
                    None => crate::note("viewport: tile mesh body"),
                },
                LEVEL_IMAGE if m.len() >= 20 => {
                    if let Some(g) = self.world.get_mut(&id) {
                        if let Err(e) = g.set_image(&self.device, &self.queue, w(2), w(3), w(4), &m[20..]) {
                            crate::report_error("viewport: a level tile image did not read", &format!("{e:#}"));
                        }
                    }
                }
                _ => {}
            }
            made += 1;
            if made > 0 && Instant::now() >= until {
                break;
            }
        }
        if meshes {
            self.settle_world();
        }
    }

    /// Whether tile messages wait to be made (another frame is wanted).
    pub fn world_pending(&self) -> bool {
        !self.world_queue.is_empty()
    }

    /// The level's mesh and the world tiles', as `frameMeshes` (every tile, none culled).
    /// While a packet is drawn, the tiles outside its view are left out (`meshesInView`); the level never is.
    fn meshes(&self) -> impl Iterator<Item = &crate::occlusion::GpuMesh> {
        let planes = self.view.map(|v| v.planes);
        // Tiles waiting for their siblings are left out, the ones they replace still drawn (`settle_world`).
        let tiles = self.world.iter().filter(|(k, _)| !self.world_hidden.contains(k)).map(|(_, m)| m).chain(self.world_out.values());
        self.level.iter().take(self.level_shown).chain(tiles.filter(move |m| planes.is_none_or(|pl| !crate::occlusion::box_outside_frustum(&pl, &m.bounds))))
    }

    /// The ground edges asked for since the last call: (mesh id, level token, ground indices).
    pub fn take_wire_wanted(&mut self) -> Vec<(u32, u64, std::sync::Arc<Vec<u32>>)> {
        std::mem::take(&mut self.wire_wanted)
    }

    /// A mesh's ground edges, built off this thread (`edge_list`).
    pub fn set_ground_wire(&mut self, id: u32, token: u64, edges: &[u32]) {
        let m = if id & LEVEL_WIRE_ID != 0 {
            if token != self.level_token {
                return;
            }
            self.level.get_mut((id & !LEVEL_WIRE_ID) as usize)
        } else {
            self.world.get_mut(&id)
        };
        if let Some(m) = m {
            m.set_ground_wire(&self.device, edges);
        }
    }

    pub fn level_bytes(&self) -> u64 {
        self.meshes().map(|l| l.bytes).sum::<u64>() + self.loose_images.iter().flatten().map(|i| i.bytes()).sum::<u64>() + self.terrain.bytes + self.plants.bytes() + self.map.as_ref().map_or(0, |m| m.0.width() as u64 * m.0.height() as u64 * 4)
    }

    pub fn wanted_columns(&self) -> Vec<(usize, String)> {
        self.missing_columns.clone()
    }

    // ------------------------------------------------------------ targets

    fn ensure_targets(&mut self, width: u32, height: u32, heat_scale: f32, channels: u32) {
        let hw = ((width as f32 * heat_scale).round() as u32).max(1);
        let hh = ((height as f32 * heat_scale).round() as u32).max(1);
        let format = match (channels, self.heat_f32) {
            (4, true) => wgpu::TextureFormat::Rgba32Float,
            (4, false) => wgpu::TextureFormat::Rgba16Float,
            (_, true) => wgpu::TextureFormat::R32Float,
            (_, false) => wgpu::TextureFormat::R16Float,
        };
        if width != self.width || height != self.height || self.scene.is_none() {
            let att = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING;
            self.scene = Some(tex2d(&self.device, "scene", width, height, SCENE_FORMAT, att));
            self.depth = Some(tex2d(&self.device, "depth", width, height, DEPTH_FORMAT, att));
            // The nearest structure surface; nothing draws it yet, so it holds the far plane
            // (0, a new texture's zeros) and the heat tells terrain from walls as with no walls.
            self.struct_depth = Some(tex2d(&self.device, "structure depth", width, height, DEPTH_FORMAT, att));
            self.heat_sets.clear();
            self.width = width;
            self.height = height;
        }
        self.heat_w = hw;
        self.heat_h = hh;
        self.heat_format = format;
        let key = (hw, hh, format);
        if let Some(i) = self.heat_sets.iter().position(|(k, _)| *k == key) {
            let s = self.heat_sets.remove(i);
            self.heat_sets.push(s);
        } else {
            let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC;
            let (tex, view) = tex2d(&self.device, "heat", hw, hh, format, usage);
            let (scratch, scratch_view) = tex2d(&self.device, "heat scratch", hw, hh, format, usage);
            self.heat_sets.push((key, HeatSet { tex, view, scratch_view, _scratch: scratch }));
            // A few levels kept: the heat's resolution moves in powers of two with the sprites.
            while self.heat_sets.len() > 4 {
                self.heat_sets.remove(0);
            }
        }
    }

    fn heat(&self) -> &HeatSet {
        &self.heat_sets.last().expect("heat targets").1
    }

    // ------------------------------------------------------------ frames

    /// Takes a packet's tables, and its frame, without drawing (a frame that is not shown).
    fn take_tables(&mut self, p: &Packet) {
        if let Some(lut) = &p.color_lut {
            if lut.len() >= (LUT_WIDTH * LUT_HEIGHT * 4) as usize {
                self.queue.write_texture(
                    wgpu::TexelCopyTextureInfo { texture: &self.lut_tex, mip_level: 0, origin: Default::default(), aspect: Default::default() },
                    &lut[..(LUT_WIDTH * LUT_HEIGHT * 4) as usize],
                    wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(LUT_WIDTH * 4), rows_per_image: None },
                    wgpu::Extent3d { width: LUT_WIDTH, height: LUT_HEIGHT, depth_or_array_layers: 1 },
                );
            }
        }
        if let Some(curve) = &p.curve_lut {
            if curve.len() == CURVE_LUT_SIZE as usize {
                let half: Vec<u16> = curve.iter().map(|v| f16_bits(*v)).collect();
                self.queue.write_texture(
                    wgpu::TexelCopyTextureInfo { texture: &self.curve_tex, mip_level: 0, origin: Default::default(), aspect: Default::default() },
                    bytemuck::cast_slice(&half),
                    wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(CURVE_LUT_SIZE * 2), rows_per_image: None },
                    wgpu::Extent3d { width: CURVE_LUT_SIZE, height: 1, depth_or_array_layers: 1 },
                );
                self.curve_dirty = true;
                self.curve_cpu.clone_from(curve);
            }
        }
        if let Some(s) = &p.signs {
            // As wide as the groups and the split's values take (`signTableWidth` in src/render/filterTables.ts); the
            // shader reads its width from the buffer.
            if s.len() >= SIGN_TABLE_SIZE * 2 && s.len() % 2 == 0 && *s != self.signs {
                if s.len() != self.signs.len() {
                    self.sign_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                        label: Some("sign tables"),
                        size: s.len() as u64 * 4,
                        usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                        mapped_at_creation: false,
                    });
                }
                self.signs.clone_from(s);
                self.queue.write_buffer(&self.sign_buf, 0, bytemuck::cast_slice(s));
            }
        }
        if let Some(v) = &p.volumes {
            if v.len() == VOLUME_BLOCK_FLOATS as usize {
                self.volumes_on = v[0] >= 0.5;
                crate::overlays::write_volumes(&self.queue, &self.volume_tex.0, v);
            }
        }
        if let Some(f) = &p.filters {
            self.want_filters(f.clone());
        }
        if let Some(top) = &p.top {
            self.figures.take_top(&self.device, top);
        }
        if let Some(k) = &p.scene_static {
            self.figures.take_scene_static(&self.device, k);
        }
        if let Some(o) = &p.overlays {
            self.overlays.take(&self.device, &self.queue, o);
        }
        if let Some(r) = &p.ranges {
            self.ranges.take(&self.device, &self.queue, r);
        }
        if let Some(v) = &p.values {
            self.value_cols = v.clone();
            for name in [v.0.clone(), v.1.clone()] {
                if name.is_empty() {
                    continue;
                }
                for c in self.chunks.iter().flatten() {
                    let k = (c.index, name.clone());
                    if !c.columns.contains_key(&name) && !self.failed_columns.contains(&k) && !self.missing_columns.contains(&k) {
                        self.missing_columns.push(k);
                    }
                }
            }
        }
    }

    /// `ensureFilterValues` with no filters (they are pass bits): the split's column, then the
    /// weight's, copied on the GPU from the chunk's own columns into one buffer. The slots (-1 for
    /// a column the dataset does not have), or None while a column is still on its way: the chunk
    /// is then left out, as with filters, rather than drawn unsplit or unweighted.
    fn ensure_values(&mut self, encoder: &mut wgpu::CommandEncoder, chunk: usize) -> Option<(i32, i32)> {
        // The sums' cells: their weight (rows, or values, in the window) is their value column, slot 0;
        // with a lane, each cell's lane is slot 1 (the split's column).
        if chunk == crate::presum::PRESUM_CHUNK as usize {
            return self.presum.chunk().map(|c| (c.split_slot, 0));
        }
        let (split, weight) = self.value_cols.clone();
        let key = format!("{split}#{weight}");
        let device = self.device.clone();
        let split_failed = self.failed_columns.contains(&(chunk, split.clone()));
        let weight_failed = self.failed_columns.contains(&(chunk, weight.clone()));
        let Some(Some(c)) = self.chunks.get_mut(chunk) else { return None };
        if c.values_key == key {
            return Some((c.split_slot, c.weight_slot));
        }
        let mut srcs: Vec<wgpu::Buffer> = Vec::new();
        let mut slots = [-1i32, -1i32];
        for (k, (name, gone)) in [(&split, split_failed), (&weight, weight_failed)].into_iter().enumerate() {
            if name.is_empty() || gone {
                continue;
            }
            let b = c.columns.get(name)?;
            slots[k] = srcs.len() as i32;
            srcs.push(b.clone());
        }
        let row_bytes = c.rows as u64 * 4;
        if let Some(old) = c.values.take() {
            self.gpu_bytes = self.gpu_bytes.saturating_sub(old.size());
        }
        if !srcs.is_empty() && !crate::buffer_fits(&device, "filter values", row_bytes * srcs.len() as u64, true) {
            // The split and the weight left out of this chunk, as a column the dataset lacks.
            srcs.clear();
            slots = [-1, -1];
        }
        if !srcs.is_empty() {
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("filter values"),
                size: (row_bytes * srcs.len() as u64).max(4),
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            for (k, src) in srcs.iter().enumerate() {
                encoder.copy_buffer_to_buffer(src, 0, &buf, k as u64 * row_bytes, row_bytes);
            }
            self.gpu_bytes += buf.size();
            c.values = Some(buf);
        }
        c.values_key = key;
        c.split_slot = slots[0];
        c.weight_slot = slots[1];
        Some((slots[0], slots[1]))
    }

    /// New filters: drawn once every drawn chunk has their columns, the old ones until then
    /// (`FilterStaging`: the heat never mixes chunks filtered two ways).
    fn want_filters(&mut self, f: FilterSet) {
        let mut missing = Vec::new();
        // The split's and the weight's columns stay wanted when the filters change.
        let values = [self.value_cols.0.clone(), self.value_cols.1.clone()];
        let names = f.filters.iter().map(|flt| flt.column.clone()).chain(values.into_iter().filter(|n| !n.is_empty()));
        for name in names {
            for c in self.chunks.iter().flatten() {
                if !c.columns.contains_key(&name) && !self.failed_columns.contains(&(c.index, name.clone())) {
                    missing.push((c.index, name.clone()));
                }
            }
        }
        missing.sort();
        missing.dedup();
        self.missing_columns = missing;
        self.wanted = Some(f);
        self.promote_filters();
    }

    fn promote_filters(&mut self) {
        if self.missing_columns.is_empty() {
            if let Some(w) = self.wanted.take() {
                let table: &[u32] = &w.table;
                let bytes = (table.len() * 4).max(16) as u64;
                if bytes > self.filter_table.size() {
                    self.filter_table = self.device.create_buffer(&wgpu::BufferDescriptor {
                        label: Some("filter table"),
                        size: align(bytes * 2, 256),
                        usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                        mapped_at_creation: false,
                    });
                }
                if !table.is_empty() {
                    self.queue.write_buffer(&self.filter_table, 0, bytemuck::cast_slice(table));
                }
                self.applied = Some(w);
            }
        }
        // The split's or the weight's column on its way counts too: the page keeps drawing until it lands.
        let values = [&self.value_cols.0, &self.value_cols.1];
        self.stats.filters_pending = self.wanted.is_some() || self.missing_columns.iter().any(|(_, n)| values.iter().any(|v| !v.is_empty() && *v == n));
    }

    /// A column a chunk lacked has arrived, or will never: try the filters again.
    pub fn columns_settled(&mut self) {
        self.promote_filters();
    }

    /// Drops a column nobody can give (the dataset has no such column): its filter is left out.
    pub fn column_failed(&mut self, chunk: usize, name: &str) {
        self.missing_columns.retain(|(k, n)| !(*k == chunk && n == name));
        self.failed_columns.insert((chunk, name.to_owned()));
        self.promote_filters();
    }

    /// Draws one packet's frame into `out` (a surface texture or an offscreen one), at `at` in it.
    /// What a packet sets beside its frame: its tables, the post pass, the tracks' visibility and
    /// the world heat's release, in order. `draw` takes them so; a packet that is not drawn (the
    /// viewport hidden, a later frame drawn in its place: `viewport.rs`) has them taken here.
    /// Taking a packet's sections twice leaves them as once.
    pub fn absorb(&mut self, p: &Packet) {
        // The page's last scene again (`draw_carried`): its sections were taken when it was drawn.
        if self.carried {
            return;
        }
        if p.world.as_ref().is_some_and(|w| w.release) {
            self.world_heat.release();
        }
        self.take_tables(p);
        if let Some(post) = &p.post {
            self.post_frame = post.clone();
        }
        if let Some(t) = &p.tracks {
            self.tracks.take_vis(&self.queue, t);
        }
        if let Some(l) = &p.labels {
            self.labels.take(&self.device, &self.queue, l);
        }
        if let (Some(f), Some(g)) = (&p.globe, self.globe.as_mut()) {
            g.absorb(f);
        }
    }

    /// A message of the World map (`globe.rs`); `wake` is called when it is ready to be drawn.
    pub fn globe_message(&mut self, bytes: Vec<u8>, wake: impl Fn() + Send + 'static) {
        let g = self.globe.get_or_insert_with(|| crate::globe::Globe::new(&self.device, &self.queue, self.out_format));
        g.message(&self.device, &self.queue, bytes, wake);
    }

    /// What the globe's thread made ready taken in; true when the window shows the globe and it changed.
    pub fn globe_ready(&mut self) -> bool {
        self.globe.as_mut().is_some_and(|g| g.take_ready() && g.showing)
    }

    /// The window shows the World map, not the level's scene.
    pub fn globe_showing(&self) -> bool {
        self.globe.as_ref().is_some_and(|g| g.showing)
    }

    /// The globe's frame drawn, if that is what the window shows now: the last picture asked for is
    /// one of it, or nothing new was asked and it was the last. False: the level's scene is wanted.
    fn draw_globe(&mut self, packets: &[Packet], out: &wgpu::TextureView, out_size: (u32, u32)) -> bool {
        let t0 = Instant::now();
        let newest = packets.iter().rposition(Packet::pictures);
        let ask = newest.and_then(|i| packets[i].globe.as_ref().map(|f| (packets[i].seq, f)));
        if let Some((_, f)) = ask {
            let g = self.globe.get_or_insert_with(|| crate::globe::Globe::new(&self.device, &self.queue, self.out_format));
            g.showing = true;
            g.last = Some(f.clone());
        } else if let (Some(_), Some(g)) = (newest, self.globe.as_mut()) {
            g.showing = false;
        }
        if !self.globe_showing() {
            return false;
        }
        for p in packets {
            self.absorb(p);
            if p.pictures() {
                self.stats.packets += 1;
                self.stats.last_seq = p.seq;
            }
        }
        let mut g = self.globe.take().expect("the globe shown");
        g.take_ready();
        let Some(f) = g.last.clone().filter(|_| g.showing) else {
            self.globe = Some(g);
            return false;
        };
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("globe frame") });
        g.draw(&self.device, &self.queue, &mut encoder, out, out_size, &f);
        // Pictures asked for: the same view alone, at its own size. A heat or a probe asked for is the level's.
        for ask in self.captures.due(self.stats.last_seq) {
            let (w, h) = (f.rect[2] as u32, f.rect[3] as u32);
            let Some(slot) = self.captures.take(&self.device, (w, h), self.out_format) else {
                self.captures.asks.push(ask);
                continue;
            };
            let alone = crate::globe::GlobeFrame { rect: [0.0, 0.0, f.rect[2], f.rect[3]], ..f.clone() };
            g.draw(&self.device, &self.queue, &mut encoder, &slot.view, (w, h), &alone);
            encoder.copy_texture_to_buffer(
                slot.tex.as_image_copy(),
                wgpu::TexelCopyBufferInfo { buffer: &slot.buffer, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(slot.stride), rows_per_image: None } },
                wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            );
            let bgra = matches!(self.out_format, wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Bgra8UnormSrgb);
            self.readbacks.push(Readback { buffer: slot.buffer, ready: Arc::new(0.into()), kind: ReadKind::Capture { width: w, height: h, stride: slot.stride, bgra, free: slot.free, reply: ask.reply } });
        }
        self.globe = Some(g);
        self.last_submit = Some(self.queue.submit(Some(encoder.finish())));
        for (.., reply) in std::mem::take(&mut self.pending_heat) {
            reply(None);
        }
        if let Some((.., reply)) = self.pending_probe.take() {
            reply(None);
        }
        self.map_readbacks();
        self.stats.cpu.push(t0.elapsed().as_secs_f32() * 1e3);
        self.stats.frames += 1;
        true
    }

    /// A picture, the heat or a probe asked for and not yet drawn for (`request_capture_after`,
    /// `request_heat_after`, `request_probe`).
    pub fn readbacks_asked(&self) -> bool {
        !self.captures.asks.is_empty() || !self.pending_heat.is_empty() || self.pending_probe.is_some()
    }

    pub fn draw(&mut self, packets: &[Packet], out: &wgpu::TextureView, out_size: (u32, u32), capture: bool) {
        if !self.member_drawing && self.draw_globe(packets, out, out_size) {
            return;
        }
        let t0 = Instant::now();
        // The slab touched last frame is shown from this one on (`touch_slab`).
        self.level_shown = self.level_touched.get().min(self.level.len());
        self.ring.data.clear();
        self.flush_world();
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("frame") });
        self.timer.begin(&mut encoder);
        self.prof.begin(&mut encoder);
        self.prof.cpu_start();
        self.figures.begin();
        // The heat's sums, a step a frame once the load is in (`presum.rs`), in a submit of their own ahead
        // of the frame's: a step is sized by the card's time it took (`next_step_rows`), and no build
        // step shares a submit with the frame's draw. Built in the frame's own submit, the build's first
        // counts at 5M rows lost the device on every run (2026-12-14, a968ffa0: a 3.3 s submit).
        if let Some(groups) = packets.iter().rev().find(|p| p.frame.is_some()).map(|p| p.f(F_TEAM_COUNT)) {
            let (room, budgeted) = self.sums_room(self.presum.held);
            self.presum.budgeted = budgeted;
            let busy = |s: &crate::presum::Presum| !matches!(s.stage, crate::presum::Stage::Ready | crate::presum::Stage::Off);
            if busy(&self.presum) || busy(&self.line_presum) {
                let mut build = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("heat sums build") });
                self.presum.step(&mut build, &self.queue, &self.chunks, self.dropped_rows, groups.max(1.0) as u32, room, None);
                self.line_presum_step(&mut build, packets, groups.max(1.0) as u32);
                self.queue.submit(Some(build.finish()));
                // Its reads (counts, step times) asked for now: a frame that ends early still frees them.
                self.presum.submitted();
                self.line_presum.submitted();
            } else {
                // A line build that starts when line heat is turned on.
                self.line_presum_step(&mut encoder, packets, groups.max(1.0) as u32);
            }
            // The steps' card time, as the profile's passes (`HEAT3D_VIEWPORT_PROFILE`).
            for ms in std::mem::take(&mut self.presum.step_times) {
                self.prof.gpu_add("presum.build", ms);
            }
            for ms in std::mem::take(&mut self.line_presum.step_times) {
                self.prof.gpu_add("lines.build", ms);
            }
        }
        let mut last: Option<Packet> = None;
        // The GPU tracks are placed and drawn for the last packet drawn only: an earlier packet's scene
        // is drawn over by the next (its heat pass is what counts), and placing every unit again for
        // each packet that queued up made a present cost as many placements and figure draws.
        let last_scene = packets.iter().rposition(|p| p.frame.is_some() && !p.flag(F_COMPOSITE_ONLY));
        // The last packet whose plain heat starts over (`reset`): it clears the heat before anything is
        // presented, so an earlier packet's heat in this batch is never seen and is not drawn. With
        // every row drawn a huge load's heat is the frame's cost, and a slow frame let more packets
        // queue: drawing each of them made the next frame slower still.
        // `HEAT3D_VIEWPORT_SUPERSEDE=draw` draws each one all the same (to measure what this saves).
        let draw_all = std::env::var("HEAT3D_VIEWPORT_SUPERSEDE").as_deref() == Ok("draw");
        let restart = packets.iter().rposition(|p| {
            !draw_all
                && p.frame.is_some() && !p.flag(F_COMPOSITE_ONLY) && p.f(F_MODE) as u32 != 4 && p.f(F_ACCUM) as u32 == 0 && p.world.as_ref().filter(|w| !w.release).is_none()
        });
        // The last packet whose world heat is to be shown (`drawWorldHeat`), once every packet's rows are in.
        let mut world_at: Option<usize> = None;
        let mut drew = false;
        for (i, p) in packets.iter().enumerate() {
            self.absorb(p);
            self.prof.cpu("absorb");
            if p.frame.is_none() {
                continue;
            }
            if !self.carried {
                self.stats.packets += 1;
                self.stats.last_seq = p.seq;
            }
            let width = (p.f(F_WIDTH) as u32).max(1);
            let height = (p.f(F_HEIGHT) as u32).max(1);
            let channels = if p.flag(F_TEAM_COLORS) || p.flag(F_RATE_ON) { 4 } else { 1 };
            self.ensure_targets(width, height, p.f(F_HEAT_SCALE).max(1e-3), channels);
            if !p.flag(F_COMPOSITE_ONLY) {
                if !self.member_drawing && !self.carried && p.f(F_MODE) as u32 != 4 {
                    self.heat_log.note(p);
                }
                drew = true;
                let world = p.world.as_ref().filter(|w| !w.release && p.f(F_MODE) as u32 != 4);
                // A packet a later one in this batch draws over, with no heat of its own to draw: its
                // scene, structure depth and layers are never seen either. Drawing them all the same
                // made a slow present slower with every packet that queued meanwhile (a big level:
                // 145 scenes in one present, a second a present, for as long as the queue kept up).
                let later_scene = last_scene.is_some_and(|l| l > i);
                let later = restart.filter(|&r| r > i);
                let unseen = match later {
                    Some(r) => world.is_none() && (p.f(F_DIR_FIELD) <= 0.0 || packets[r].f(F_DIR_FIELD) > 0.0),
                    None => false,
                };
                if later_scene && (unseen || p.f(F_MODE) as u32 == 4) {
                    if p.f(F_MODE) as u32 != 4 {
                        self.stats.superseded += 1;
                    }
                    world_at = None;
                    self.world_heat.cloud_shown = false;
                    self.prof.cpu("heat");
                    last = Some(p.clone());
                    continue;
                }
                // The world tiles in this packet's view (`meshesInView`), for its scene, structure depth and layers.
                // A cell moves no vertex past half a sprite where heat is drawn: the cut behind the
                // ground lets a row lie one sprite radius under the surface.
                let max_err = if p.plan.is_empty() && p.world.is_none() { f32::INFINITY } else { 0.5 * p.f(F_RADIUS).max(0.0) };
                self.view = p.frame.as_ref().map(|f| crate::occlusion::View::new(&f[F_VIEW_PROJ..F_VIEW_PROJ + 16], self.width as f32, self.height as f32, max_err));
                self.draw_scene(&mut encoder, p, Some(i) == last_scene);
                self.prof.mark(&mut encoder, "scene");
                // The structure depth and the peeled layers are for the heat to read (occlusion): a
                // level drawn with no rows to occlude drew its structures four times more for nothing.
                if !p.plan.is_empty() || p.world.is_some() {
                    self.structure_depth(&mut encoder, p);
                    self.peel_layers(&mut encoder, p);
                }
                self.prof.mark(&mut encoder, "structdepth+peel");
                self.prof.cpu("scene");
                self.view = None;
                world_at = None;
                if world.is_none() {
                    self.world_heat.cloud_shown = false;
                }
                if let Some(w) = world {
                    // The sprites under it until its first field is shown and while that fades in (engine.ts).
                    if w.has(WORLD_SPRITES) {
                        self.draw_heat(&mut encoder, p, false);
                    }
                    if self.world_take(&mut encoder, p, w) {
                        world_at = Some(i);
                    } else {
                        self.world_heat.cloud_shown = false;
                        self.clear_heat(&mut encoder);
                    }
                    // The direction field's arrows over it, from the same rows as over the sprites.
                    if p.f(F_DIR_FIELD) > 0.0 {
                        self.draw_heat(&mut encoder, p, true);
                    }
                } else if p.f(F_MODE) as u32 != 4 {
                    let later = restart.filter(|&r| r > i);
                    self.timer.heat_begin(&mut encoder);
                    if later.is_none() {
                        self.draw_heat(&mut encoder, p, false);
                        // Drawn whole (not onto earlier heat): it can be drawn again as it was.
                        // The host's own only: a member's packet kept here was drawn again into the host's
                        // heat from the member's camera (`take_heat_redo`).
                        if !self.member_drawing {
                            self.last_heat = (p.f(F_ACCUM) as u32 == 0 && self.binned).then(|| (p.clone(), self.bin.as_ref().map_or(0, |b| b.list_need)));
                        }
                    }
                    // The direction field is cleared by the later packet only where it draws one.
                    if p.f(F_DIR_FIELD) > 0.0 && !later.is_some_and(|r| packets[r].f(F_DIR_FIELD) > 0.0) {
                        self.draw_heat(&mut encoder, p, true);
                    }
                    self.timer.heat_end(&mut encoder);
                    if later.is_some() {
                        self.stats.superseded += 1;
                    }
                } else {
                    self.clear_heat(&mut encoder);
                }
                // Each queued packet's heat in a submit of its own, as the web draws a frame a submit:
                // three packets of every row of a huge load in one submit ran past the driver's
                // timeout (device lost at 200M rows). The uniforms and instances written so far go first.
                if packets[i + 1..].iter().any(|q| q.frame.is_some() && !q.flag(F_COMPOSITE_ONLY)) {
                    if !self.ring.data.is_empty() {
                        self.queue.write_buffer(&self.ring.buf, 0, &self.ring.data);
                    }
                    self.figures.flush(&self.queue);
                    let next = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("frame") });
                    self.prof.cpu("heat");
                    self.queue.submit(Some(std::mem::replace(&mut encoder, next).finish()));
                    self.prof.cpu("submit.mid");
                } else {
                    self.prof.cpu("heat");
                }
            }
            last = Some(p.clone());
        }
        let p = match last.or_else(|| self.last_frame.clone()) {
            Some(p) => p,
            None => {
                // Nothing asked yet: the scene's background colour.
                let pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("empty"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: out,
                        resolve_target: None,
                        depth_slice: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color { r: SCENE_CLEAR[0], g: SCENE_CLEAR[1], b: SCENE_CLEAR[2], a: 1.0 }),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                drop(pass);
                self.timer.end(&mut encoder);
                self.prof.end(&mut encoder);
                self.last_submit = Some(self.queue.submit(Some(encoder.finish())));
                self.timer.submitted(&self.queue);
                self.tracks.submitted();
        self.prof.submitted();
                return;
            }
        };
        if self.scene.is_none() {
            let channels = if p.flag(F_TEAM_COLORS) { 4 } else { 1 };
            self.ensure_targets((p.f(F_WIDTH) as u32).max(1), (p.f(F_HEIGHT) as u32).max(1), p.f(F_HEAT_SCALE).max(1e-3), channels);
        }
        // The world heat shown: the last packet's that took rows, or with none drawn this time and a
        // fold under way, the last frame's again (the fold's frames come without the page's).
        let shown = match world_at {
            Some(i) => Some(packets[i].clone()),
            None if !drew && self.world_heat.folding() && p.world.as_ref().is_some_and(|w| !w.release) && p.f(F_MODE) as u32 != 4 => Some(p.clone()),
            None => None,
        };
        if let Some(sp) = shown {
            let w = sp.world.as_ref().unwrap();
            self.world_show(&mut encoder, &sp, w);
        }
        self.prof.mark(&mut encoder, "worldshow");
        self.composite_into(&mut encoder, &p, out, out_size, false);
        self.prof.mark(&mut encoder, "composite");
        // The page's labels over it, placed by this picture's own camera.
        if self.labels.any() {
            if let Some(f) = p.frame.as_ref() {
                let origin = (p.f(F_VIEW_X).max(0.0), p.f(F_VIEW_Y).max(0.0));
                let size = (self.width as f32, self.height as f32);
                self.labels.draw(&self.device, &self.queue, &mut encoder, out, out_size, &crate::clock::world_view(f), origin, size);
            }
            self.prof.mark(&mut encoder, "labels");
        }
        self.prof.cpu("composite");
        if capture || !self.captures.asks.is_empty() {
            self.capture(&mut encoder, &p);
        }
        if !self.pending_heat.is_empty() {
            self.read_heat(&mut encoder);
        }
        if self.pending_probe.is_some() {
            self.probe(&mut encoder);
        }
        if !self.ring.data.is_empty() {
            self.queue.write_buffer(&self.ring.buf, 0, &self.ring.data);
        }
        self.figures.flush(&self.queue);
        self.timer.end(&mut encoder);
        self.prof.end(&mut encoder);
        self.prof.cpu("finish");
        self.last_submit = Some(self.queue.submit(Some(encoder.finish())));
        self.timer.submitted(&self.queue);
        self.tracks.submitted();
        self.prof.submitted();
        self.presum.submitted();
        self.line_presum.submitted();
        if let Some(b) = &self.bin {
            b.list_read_submitted();
        }
        self.prof.cpu("submit");
        self.map_readbacks();
        self.last_frame = Some(p);
        let now = Instant::now();
        self.stats.cpu.push((now - t0).as_secs_f32() * 1e3);
        self.stats.frames += 1;
        self.stats.resident_rows = self.resident_rows;
        self.stats.dropped_rows = self.dropped_rows;
        self.stats.gpu_bytes = self.gpu_bytes + self.modes.bytes;
        self.stats.level_bytes = self.level_bytes();
        self.stats.binned = self.binned;
        self.stats.presum = self.presum.json();
        self.stats.line_presum = self.line_presum.json();
        if let Some(b) = &self.bin {
            self.stats.list_rows = b.list_rows;
            self.stats.list_max_rows = list_max_rows(&self.device.limits());
            self.stats.list_rounds = b.rounds.len().max(1) as u32;
        }
    }

    /// The page's last scene drawn again with the camera carried on (`clock.rs`): drawn as a packet
    /// of its own, not counted as one of the page's.
    pub fn draw_carried(&mut self, packets: &[Packet], out: &wgpu::TextureView, out_size: (u32, u32)) {
        self.carried = true;
        self.draw(packets, out, out_size, false);
        self.carried = false;
        self.stats.carried += 1;
    }

    /// When the last picture was presented.
    pub fn last_present(&self) -> Option<Instant> {
        self.last_present
    }

    /// The frames' GPU time, smoothed, ms.
    pub fn gpu_ms(&self) -> Option<f32> {
        self.timer.ms()
    }

    /// After the frame was presented: the present-to-present interval.
    pub fn presented(&mut self) {
        let now = Instant::now();
        if self.stats.present_at.len() < 100_000 {
            self.stats.present_at.push(crate::wall_ms());
        }
        if let Some(prev) = self.last_present {
            self.stats.intervals.push((now - prev).as_secs_f32() * 1e3);
            if self.stats.intervals.len() > 100_000 {
                self.stats.intervals.drain(..50_000);
                self.stats.cpu.drain(..self.stats.cpu.len().min(50_000));
            }
        }
        self.last_present = Some(now);
    }

    /// Before the next image is acquired, Vulkan on Windows: waits until the last frame's work is
    /// done. wgpu waits at most 1 s there for the image's acquire fence and takes a timeout of
    /// that wait for a lost device (`swapchain/native.rs` maps VK_TIMEOUT to `Unexpected`), so a
    /// queue more than a second behind - every row of 200M at full size, the probe's exact budget,
    /// 1.9-15 s a frame on both backends - lost the device though the GPU was fine ("Unexpected
    /// error variant"). Waited here, the acquire finds its image free.
    /// Returns the wait in ms. Elsewhere (DX12, Linux) the acquire times out without harm;
    /// `HEAT3D_VIEWPORT_CATCHUP=all` waits there too, to measure how far behind the queue runs.
    /// The frame's last submission (what a held picture waits on, `sync.rs`).
    pub fn last_submission(&self) -> Option<wgpu::SubmissionIndex> {
        self.last_submit.clone()
    }

    pub fn catch_up(&mut self) -> f32 {
        let Some(i) = self.last_submit.take() else { return 0.0 };
        let all = std::env::var("HEAT3D_VIEWPORT_CATCHUP").as_deref() == Ok("all");
        if !all && !(cfg!(windows) && self.info.backend == wgpu::Backend::Vulkan) {
            return 0.0;
        }
        let t = Instant::now();
        let _ = self.device.poll(wgpu::PollType::Wait { submission_index: Some(i), timeout: Some(std::time::Duration::from_secs(20)) });
        t.elapsed().as_secs_f32() * 1e3
    }

    /// The raw samples' boxes a packet brings, kept; what its picture draws of them (`Packet::samples`).
    pub fn keep_samples(&mut self, m: crate::samples::SampleMsg) -> Vec<[u32; 3]> {
        self.figures.samples.apply(&self.device, m)
    }

    fn scene_uniform(&self, p: &Packet, fade: (f32, f32), size: f32, brightness: f32, relief: bool, vertex_colour: bool) -> Vec<u8> {
        // `pushSceneUniform`.
        let mut u = [0f32; SCENE_UNIFORM_BYTES / 4];
        let f = p.frame.as_ref().unwrap();
        u[..16].copy_from_slice(&crate::clock::eye_view(f));
        u[16..19].copy_from_slice(&f[F_CAMERA_POS..F_CAMERA_POS + 3]);
        // The figures' spinning parts' clock (camera.w), the page's.
        u[19] = p.f(F_SPIN_TIME);
        u[20] = fade.0;
        u[21] = fade.1;
        u[22] = size;
        u[23] = brightness;
        u[24] = 1.0;
        u[25] = 1.0;
        u[26] = 1.0;
        u[27] = 0.0;
        if relief {
            u[28] = p.f(F_RELIEF_SLOPE);
            u[29] = p.f(F_RELIEF_SPACING);
            u[30] = p.f(F_RELIEF_STRENGTH);
            u[31] = p.f(F_RELIEF_INDEX_EVERY);
            u[32] = p.f(F_RELIEF_ELEV_RANGE);
            u[33] = p.f(F_RELIEF_LOW_Y);
            u[34] = p.f(F_RELIEF_HIGH_Y);
        } else {
            u[34] = 1.0;
        }
        u[35] = 0.0;
        // Nothing cut: what is cut puts its lanes over these (`put_cut`).
        u[36..40].copy_from_slice(&NO_CUT[..4]);
        u[48..56].copy_from_slice(&NO_CUT[4..]);
        let cull = p.flag(F_CULL_GEOMETRY);
        u[40..43].copy_from_slice(&f[F_CAMERA_FORWARD..F_CAMERA_FORWARD + 3]);
        u[43] = if p.flag(F_CULL_PLANAR) { 1.0 } else { 0.0 };
        u[44] = if cull { p.f(F_CULL_NEAR).max(0.0) } else { 0.0 };
        u[45] = if cull { p.f(F_CULL_FAR).max(0.0) } else { 0.0 };
        u[46] = if vertex_colour { 1.0 } else { 0.0 };
        u[47] = 0.0;
        bytemuck::cast_slice(&u).to_vec()
    }

    /// The cut's lanes in a scene uniform (`pushSceneUniform`'s `cut`).
    fn put_cut(u: &mut [u8], cut: &[f32; CUT_LANES as usize]) {
        u[36 * 4..40 * 4].copy_from_slice(bytemuck::cast_slice(&cut[..4]));
        u[48 * 4..56 * 4].copy_from_slice(bytemuck::cast_slice(&cut[4..]));
    }

    fn draw_scene(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, last: bool) {
        let lv = self.level_slots(p);
        let grid_on = p.flag(F_SHOW_GRID) || p.flag(F_SHOW_AXES);
        let grid_off = if grid_on {
            self.ensure_grid(p);
            let ext = p.f(F_GRID_EXTENT);
            let u = self.scene_uniform(p, (ext * 0.35, ext * 1.15), 0.0, 1.0, false, false);
            Some(self.ring.push(&u, 256))
        } else {
            None
        };
        let grid_group = grid_off.map(|off| {
            self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("grid"),
                layout: &self.line.get_bind_group_layout(0),
                entries: &[wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, SCENE_UNIFORM_BYTES) }],
            })
        });
        // The figures and cubes: their instances in the frame's vertex buffer, their uniforms as
        // `drawScene` pushes them (the cubes' size, the look lines' length, the figures relative to the origin).
        let figs = self.figures.prepare(&self.device, &self.queue, p);
        // The GPU tracks placed first, in a compute pass of their own (`drawScene`).
        if self.tracks.has_guns() {
            self.figures.want_guns(&self.device);
        }
        let tracks_on = self.tracks.compute(&self.device, &self.queue, encoder, p.tracks.as_ref().filter(|_| last));
        let fig_groups = if figs.is_empty() && p.samples.is_empty() && !tracks_on {
            None
        } else {
            let far = (1e9, 1e9 + 1.0);
            let cube = self.scene_uniform(p, far, p.f(F_CUBE_SIZE), 1.0, false, false);
            let look = self.scene_uniform(p, far, p.f(F_LOOK_LENGTH), 1.0, false, false);
            let mut rel = self.scene_uniform(p, far, 0.0, 1.0, false, false);
            {
                let f = p.frame.as_ref().unwrap();
                let mut put = |lane: usize, v: f32| rel[lane * 4..lane * 4 + 4].copy_from_slice(&v.to_le_bytes());
                // The view stays relative to the camera (`eye_view`), the camera is given from the origin: the
                // shaders take the one off the other.
                for k in 0..3 {
                    put(16 + k, f[F_CAMERA_POS + k] - f[F_ORIGIN + k]);
                }
                // The figures' follow cut moved as the camera is (`relativeCut`); a 0 radius stays none.
                let fc = p.figure_cut();
                if fc[3] > 0.0 {
                    for k in 0..3 {
                        put(56 + k, fc[k] - f[F_ORIGIN + k]);
                    }
                    put(59, fc[3]);
                }
            }
            let mut plain = self.scene_uniform(p, far, 0.0, 1.0, false, false);
            // The GPU-placed people read the figures' follow cut where they are (absolute), as the page's `plainOffset`.
            plain[56 * 4..60 * 4].copy_from_slice(bytemuck::cast_slice(&p.figure_cut()));
            // The trails, the shots and the marks: cut a pixel at a time, as the page's `dataOffset`.
            let mut data = plain.clone();
            Self::put_cut(&mut data, &p.cut_data());
            // The glyphs' uniforms (`GpuSymbols.write`): the view, the canvas, the style, the camera, the sides.
            let mut glyph_uniform = |gl: &crate::packet::Glyphs| {
                let f = p.frame.as_ref().unwrap();
                let mut u = vec![0f32; SYMBOL_UNIFORM_FLOATS as usize];
                u[..16].copy_from_slice(&crate::clock::eye_view(f));
                u[16] = p.f(F_WIDTH);
                u[17] = p.f(F_HEIGHT);
                u[18] = gl.style;
                u[19] = gl.mode;
                u[20] = gl.ticks;
                u[21] = 1.0;
                u[24..27].copy_from_slice(&f[F_CAMERA_POS..F_CAMERA_POS + 3]);
                let n = gl.sides.len().min(64);
                u[28..28 + n].copy_from_slice(&gl.sides[..n]);
                self.ring.push(bytemuck::cast_slice(&u), 256)
            };
            let glyph = p.glyphs.as_ref().filter(|_| crate::figures::Figures::has_glyphs(&figs)).map(&mut glyph_uniform);
            // The GPU tracks' glyph run, with the frame's symbol settings (`drawGlyphs`).
            let track_glyph = p.tracks.as_ref().and_then(|t| t.glyphs.as_ref()).filter(|_| tracks_on).map(glyph_uniform);
            let (c, l, r, o, d) = (self.ring.push(&cube, 256), self.ring.push(&look, 256), self.ring.push(&rel, 256), self.ring.push(&plain, 256), self.ring.push(&data, 256));
            let g = |off| self.figures.group(&self.device, &self.ring.buf, off);
            let glyph = glyph.and_then(|off| self.figures.glyph_group(&self.device, &self.ring.buf, off));
            let track_glyph = track_glyph.and_then(|off| self.figures.glyph_group(&self.device, &self.ring.buf, off));
            Some((g(c), p.flag(F_SHOW_LOOK).then(|| g(l)), g(r), g(o), glyph, track_glyph, d, g(d)))
        };
        let ov = self.overlay_groups(p, true, (0.0, 0.0));
        let fx = (!p.ability_fx.instances.is_empty()).then(|| {
            self.ability_fx.write(&self.device, &self.queue, p);
            let off = self.ring.push(bytemuck::cast_slice(&crate::ability_fx::uniforms(p)), 256);
            self.ability_fx.group(&self.device, &self.ring.buf, off)
        });
        let rg = self.range_groups(encoder, p);
        let occ = &lv;
        let scene = &self.scene.as_ref().unwrap().1;
        let depth = &self.depth.as_ref().unwrap().1;
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("scene"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: scene,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color { r: SCENE_CLEAR[0], g: SCENE_CLEAR[1], b: SCENE_CLEAR[2], a: 1.0 }), store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: depth,
                depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Store }),
                stencil_ops: None,
            }),
            timestamp_writes: self.prof.pass_writes("scene.pass", "scene.before"),
            occlusion_query_set: None,
            multiview_mask: None,
        });
        // An image level's quad (`drawLevel`), or the model level's solid parts.
        if let (Some(off), Some((_, view))) = (lv.map, &self.map) {
            let g = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("map"),
                layout: &self.occ.map.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, MAP_UNIFORM_BYTES as usize) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(view) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                ],
            });
            pass.set_pipeline(&self.occ.map);
            pass.set_bind_group(0, &g, &[]);
            pass.draw(0..6, 0..1);
        }
        self.draw_level(&mut pass, p, &lv);
        if let (Some(g), Some((_, buf, n))) = (&grid_group, &self.grid) {
            if *n > 0 {
                pass.set_pipeline(&self.line);
                pass.set_bind_group(0, g, &[]);
                pass.set_vertex_buffer(0, buf.slice(..));
                pass.draw(0..*n, 0..1);
            }
        }
        // In `drawScene`'s order: cubes, the lines, figures, the scene's triangles; then what is
        // see-through, depth tested but not writing depth (`SEE_THROUGH_BELOW`); the far-off glyphs
        // over all of it; the overlay last.
        // The objectives under the units (`drawObjectivesUnder`): the marks on the ground (the zones'
        // discs among them), the edges, the zones' bands and the lines through it, before the figures.
        let under = p.top.as_ref().is_some_and(|t| t.under);
        let plain = fig_groups.as_ref().map(|g| &g.3);
        if under {
            if let Some(plain) = plain {
                self.figures.draw_ground(&mut pass, p, plain);
            }
            self.overlays.draw_zones(&mut pass, p, ZoneSlot::Ground, ov.zone_ground.as_ref());
            if let Some(plain) = plain {
                self.figures.draw_under_tris(&mut pass, p, plain);
                self.figures.draw_people(&mut pass, &figs, &self.tracks, plain);
            }
            self.overlays.draw_zones(&mut pass, p, ZoneSlot::Under, ov.zone_over.as_ref());
            if let Some(plain) = plain {
                self.figures.draw_under_lines(&mut pass, &figs, plain);
            }
        }
        // The ground the heroes' abilities cover, before the units, so their legs keep their colours.
        self.ability_fx.draw(&mut pass, p, fx.as_ref(), false);
        if let Some((cube, look, rel, plain, _, _, data_at, data)) = &fig_groups {
            self.figures.draw_cubes(&mut pass, &figs, cube, look.as_ref());
            self.figures.samples.draw(&mut pass, &p.samples, cube, look.as_ref());
            // The lines (trails, view cones, look lines, hole outlines) before the figures, writing no depth: a
            // figure drawn after stands over every line, so none crosses a person's body or face.
            self.figures.draw_trails(&mut pass, &figs, data);
            self.figures.draw(&mut pass, &figs, rel, false);
            self.tracks.draw(&mut pass, &self.figures, plain, false);
            self.tracks.draw_trails(&mut pass, &self.device, &self.ring.buf, *data_at);
            self.figures.draw_tris(&mut pass, &figs, data, false);
            self.draw_shells(&mut pass, p, occ);
            self.figures.draw(&mut pass, &figs, rel, true);
            self.tracks.draw(&mut pass, &self.figures, plain, true);
            // The shots and bursts are see-through too: over the see-through level, or its shells hid them.
            self.tracks.draw_events(&mut pass);
            self.figures.draw_tris(&mut pass, &figs, data, true);
        }
        self.draw_shells(&mut pass, p, occ);
        self.ability_fx.draw(&mut pass, p, fx.as_ref(), true);
        if !under {
            // `drawObjectivesOnGround`: the ground triangles, then the zones' discs on the ground.
            if let Some(plain) = plain {
                self.figures.draw_ground(&mut pass, p, plain);
            }
            self.overlays.draw_zones(&mut pass, p, ZoneSlot::Ground, ov.zone_ground.as_ref());
        }
        // The engagement ranges: the ground each unit sees within reach, then the shells over everything solid.
        if let Some(g) = &rg.ground {
            self.ranges.draw_ground(&mut pass, Some(g), &self.range_meshes());
        }
        self.ranges.draw_shells(&mut pass, p, rg.shell.as_ref());
        if let Some((_, _, _, plain, glyph, track_glyph, ..)) = &fig_groups {
            if let Some(g) = track_glyph {
                self.tracks.draw_glyphs(&mut pass, &self.figures, g);
            }
            if let Some(g) = glyph {
                self.figures.draw_glyphs(&mut pass, &figs, g);
            }
            self.figures.draw_overlay(&mut pass, &figs, plain);
        }
        // Last in the pass, and depth only: what changes is the depth the heat pass samples, so a
        // wall occludes the heat behind it (`sealStructures`).
        if lv.on {
            // Only the structures drawn (`structuresOcclude`): a hidden wall hides no heat.
            for m in self.meshes().filter(|m| occludes(p, m.tile)) {
                if let Some(s) = &m.structure {
                    let pipe = if self.plain(p, m.texture.is_some()) { &self.occ.seal_plain } else { &self.occ.seal };
                    self.draw_set(&mut pass, pipe, lv.seal[m.texture.is_some() as usize], m, s);
                }
            }
            if let (true, true, Some(t)) = (lv.boxes, occludes(p, true), &p.terrain) {
                self.draw_boxes_with(&mut pass, self.boxes_depth(p), lv.seal[0], t);
            }
            // The placed kinds drawn as structures: their solid faces, no glass.
            if let Some(pf) = self.plant_structures(p) {
                let tex = self.plant_atlas_arrived();
                let pipe = if self.plain(p, tex) { &self.plants.depth_plain } else { &self.plants.depth };
                self.draw_plants_with(&mut pass, pipe, lv.seal[tex as usize], pf, pf.split..pf.draws.len(), crate::plants::Which::Solid);
            }
        }
    }

    /// The level's solid parts, first in the scene (`drawLevel` with `shells` false): the ground
    /// (or its lines), the ground's own edges over it, the water, and textured opaque structures.
    fn draw_level(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, lv: &LevelSlots) {
        if !lv.on {
            return;
        }
        for m in self.meshes() {
            if let Some(g) = &m.ground {
                let textured = p.flag(if m.tile { F_TILES_TEXTURE } else { F_LEVEL_TEXTURE }) && m.texture.is_some();
                let ground_pipe = if p.flag(F_LEVEL_WIREFRAME) {
                    &self.occ.ground_lines
                } else if self.plain(p, textured) {
                    &self.occ.mesh_plain
                } else {
                    &self.mesh
                };
                self.draw_set(pass, ground_pipe, lv.ground[m.tile as usize][textured as usize], m, g);
            }
        }
        if let (Some(off), Some(t)) = (lv.terrain, &p.terrain) {
            let plain = self.plain(p, false);
            let g0 = self.group0(self.terrain.ground(plain), off);
            let g1 = self.plain_atlas_group(self.terrain.ground(plain));
            self.terrain.draw(pass, t, plain, &g0, &g1);
        }
        // Its triangle edges over the top, not instead of it.
        if let Some(off) = lv.ground_wire {
            let g = self.group0(&self.occ.wire, off);
            for m in self.meshes() {
                if let Some(e) = &m.ground_wire {
                    pass.set_pipeline(&self.occ.wire);
                    pass.set_bind_group(0, &g, &[]);
                    pass.set_vertex_buffer(0, m.vertices.slice(..));
                    pass.set_index_buffer(e.buf.slice(..), wgpu::IndexFormat::Uint32);
                    pass.draw_indexed(0..e.count, 0, 0..1);
                }
            }
        }
        // Water next: a surface, so it writes depth, with its own tint.
        {
            for m in self.meshes().filter(|m| p.flag(if m.tile { F_TILES_WATER } else { F_WATER_SHOW })) {
                if let Some(w) = &m.water {
                    let pipe = if self.plain(p, false) { &self.occ.mesh_plain } else { &self.mesh };
                    self.draw_set(pass, pipe, lv.water, m, w);
                }
            }
        }
        // The plants in view: solid and depth-writing, as the ground (`plants.rs`); from their texture once here.
        if let (Some(off), Some(pf)) = (lv.plants, &p.plants) {
            let pipe = if self.plain(p, pf.texture && self.plant_atlas_arrived()) { &self.plants.plain } else { &self.plants.pipeline };
            self.draw_plants_with(pass, pipe, off, pf, 0..pf.split, crate::plants::Which::All);
        }
        if lv.solid {
            self.draw_faces(pass, p, lv, &self.mesh);
        }
        self.touch_slab(pass, p, lv);
    }

    /// The next slab of a big level not shown yet, drawn once into one pixel, depth only (the
    /// seal's pipeline), the frame before it is shown (`touchSlab` on the web): the card's work
    /// for a big level's first draw grows a slab a frame instead of the whole level at once. One a
    /// frame (`draw` moves `level_shown` on).
    fn touch_slab(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, lv: &LevelSlots) {
        let k = self.level_shown;
        if k >= self.level.len() || self.level_touched.get() != k {
            return;
        }
        self.level_touched.set(k + 1);
        let m = &self.level[k];
        let tex = m.texture.is_some();
        let pipe = if self.plain(p, tex) { &self.occ.seal_plain } else { &self.occ.seal };
        let groups = (self.group0(pipe, lv.seal[tex as usize]), self.atlas_group(pipe, Some(m)));
        pass.set_scissor_rect(0, 0, 1, 1);
        m.buffers().set(pass);
        for set in [&m.ground, &m.structure, &m.water].into_iter().flatten() {
            // Every cell of it, in view or not: the touch is for the buffers, not the picture.
            crate::occlusion::draw_set(pass, pipe, &groups, set, None);
        }
        if let Some((t, _)) = &self.scene {
            pass.set_scissor_rect(0, 0, t.width(), t.height());
        }
    }

    /// The structures' faces with `pipe` (`drawStructureFaces`).
    fn draw_faces(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, lv: &LevelSlots, pipe: &wgpu::RenderPipeline) {
        for m in self.meshes().filter(|m| p.flag(if m.tile { F_TILES_FACES } else { F_STRUCT_FACES })) {
            if let Some(s) = &m.structure {
                // The solid ones without the discards where nothing would discard.
                let pipe = if std::ptr::eq(pipe, &self.mesh) && self.plain(p, m.texture.is_some()) { &self.occ.mesh_plain } else { pipe };
                self.draw_set(pass, pipe, lv.faces[m.texture.is_some() as usize], m, s);
            }
        }
        // A tiled terrain's objects, with the same look: untextured shells (or solid, with the solid pass).
        if let (true, true, Some(t)) = (lv.boxes, p.flag(F_TILES_FACES), &p.terrain) {
            let bp = if std::ptr::eq(pipe, &self.occ.faces) { &self.terrain.shell } else if self.plain(p, false) { &self.terrain.solid_plain } else { &self.terrain.solid };
            self.draw_boxes_with(pass, bp, lv.faces[0], t);
        }
        // The placed kinds drawn as structures, with the same look (planned only while the faces are shown).
        if let Some(pf) = self.plant_structures(p) {
            let tex = self.plant_atlas_arrived();
            let pp = if std::ptr::eq(pipe, &self.occ.faces) { &self.plants.shell } else if self.plain(p, tex) { &self.plants.solid_plain } else { &self.plants.solid };
            self.draw_plants_with(pass, pp, lv.faces[tex as usize], pf, pf.split..pf.draws.len(), crate::plants::Which::Solid);
        }
    }

    /// This frame's draws when some are of placed kinds drawn as structures (`PlantsFrame::split`) and their faces are
    /// shown (they are planned for their edges alone too), their trees all here.
    fn plant_structures<'p>(&self, p: &'p Packet) -> Option<&'p crate::plants::PlantsFrame> {
        p.plants.as_ref().filter(|pf| p.flag(F_STRUCT_FACES) && pf.structures() && self.plants.ready())
    }

    /// This frame's draws when some placed structures' edges are shown and here.
    fn plant_wires<'p>(&self, p: &'p Packet) -> Option<&'p crate::plants::PlantsFrame> {
        p.plants.as_ref().filter(|pf| p.flag(F_STRUCT_WIRE) && pf.structures() && self.plants.ready() && self.plants.has_edges())
    }

    /// Whether the plants draw from the level's atlas: a shape has UVs and the atlas is here.
    fn plant_atlas_arrived(&self) -> bool {
        self.plants.textured() && self.level_images().is_some()
    }

    /// Draws `range` of the frame's plant draws, `which` of their indices, with one of the plants' pipelines, a
    /// uniform slot (or the peel's group 0, `g0`) and the level's atlas (their images are packed into it).
    #[allow(clippy::too_many_arguments)]
    fn draw_plants_with(&self, pass: &mut wgpu::RenderPass<'_>, pipe: &wgpu::RenderPipeline, off: u64, pf: &crate::plants::PlantsFrame, range: std::ops::Range<usize>, which: crate::plants::Which) {
        let g0 = self.group0(pipe, off);
        self.draw_plants_grouped(pass, pipe, &g0, pf, range, which);
    }

    fn draw_plants_grouped(&self, pass: &mut wgpu::RenderPass<'_>, pipe: &wgpu::RenderPipeline, g0: &wgpu::BindGroup, pf: &crate::plants::PlantsFrame, range: std::ops::Range<usize>, which: crate::plants::Which) {
        if range.is_empty() {
            return;
        }
        let got = self.level_images().filter(|_| self.plants.textured());
        let view = got.map_or(&self.atlas_view, |g| g.0);
        let surface = got.and_then(|g| g.1).unwrap_or(&self.surface_view);
        let Some(g1) = self.plants.atlas_group(&self.device, pipe, view, &self.occ.atlas_sampler, surface) else { return };
        pass.set_pipeline(pipe);
        pass.set_bind_group(0, g0, &[]);
        pass.set_bind_group(1, &g1, &[]);
        self.plants.draw(pass, pf, range, which);
    }

    /// The terrain's placed objects in view with one of its box pipelines and a uniform slot.
    fn draw_boxes_with(&self, pass: &mut wgpu::RenderPass<'_>, pipe: &wgpu::RenderPipeline, off: u64, t: &crate::terrain::TerrainFrame) {
        pass.set_pipeline(pipe);
        pass.set_bind_group(0, &self.group0(pipe, off), &[]);
        pass.set_bind_group(1, &self.plain_atlas_group(pipe), &[]);
        self.terrain.draw_boxes(pass, t);
    }

    /// The texture group of a pipeline that draws nothing textured, with the stand-in tile table (the
    /// tiled terrain's ground and boxes, `plainAtlasGroup`).
    fn plain_atlas_group(&self, pipe: &wgpu::RenderPipeline) -> wgpu::BindGroup {
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&self.atlas_view) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.occ.atlas_sampler) },
            // Read by every stage that samples the atlas, which may blend painted layers (`sampleAtlasBlend`).
            wgpu::BindGroupEntry { binding: 2, resource: self.atlas_tiles.as_entire_binding() },
        ];
        // The mesh shader's (`fsMesh`) stand-in surface atlas; the peel reads none.
        if !std::ptr::eq(pipe, &self.terrain.peel) {
            entries.push(wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&self.surface_view) });
        }
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("plain atlas"), layout: &pipe.get_bind_group_layout(1), entries: &entries })
    }

    /// One index set of a mesh with a mesh pipeline, its uniform slot and the mesh's atlas.
    fn draw_set(&self, pass: &mut wgpu::RenderPass<'_>, pipe: &wgpu::RenderPipeline, off: u64, m: &crate::occlusion::GpuMesh, set: &crate::occlusion::Indices) {
        let g0 = self.group0(pipe, off);
        let g1 = self.atlas_group(pipe, Some(m));
        m.buffers().set(pass);
        crate::occlusion::draw_set(pass, pipe, &(g0, g1), set, self.view.as_ref());
    }

    /// The see-through structures, faces then edges, after everything solid (`drawLevel` shells).
    fn draw_shells(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, lv: &LevelSlots) {
        if lv.shells_drawn.get() || !lv.on {
            return;
        }
        lv.shells_drawn.set(true);
        if !lv.solid {
            self.draw_faces(pass, p, lv, &self.occ.faces);
        }
        // The glass (`drawLevelGlass`): see-through, writing no depth, so what stands behind a window
        // shows through it. Not sorted: every pane at one opacity blends alike in any order.
        for m in self.meshes().filter(|m| p.flag(if m.tile { F_TILES_FACES } else { F_STRUCT_FACES })) {
            if let Some(gl) = &m.glass {
                self.draw_set(pass, &self.occ.faces, lv.glass[m.texture.is_some() as usize], m, gl);
            }
        }
        // The placed kinds' glass, as the level's.
        if let Some(pf) = self.plant_structures(p).filter(|pf| self.plants.any_glass(pf)) {
            self.draw_plants_with(pass, &self.plants.shell, lv.glass[self.plant_atlas_arrived() as usize], pf, pf.split..pf.draws.len(), crate::plants::Which::Glass);
        }
        let g = self.group0(&self.occ.wire, lv.wire);
        for m in self.meshes().filter(|m| p.flag(if m.tile { F_TILES_WIRE } else { F_STRUCT_WIRE })) {
            if let Some(e) = &m.edges {
                pass.set_pipeline(&self.occ.wire);
                pass.set_bind_group(0, &g, &[]);
                pass.set_vertex_buffer(0, m.vertices.slice(..));
                pass.set_index_buffer(e.buf.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..e.count, 0, 0..1);
            }
        }
        // The placed structures' edges, with the same look (`plantEdges.ts`).
        if let Some(pf) = self.plant_wires(p) {
            pass.set_pipeline(&self.plants.wire);
            pass.set_bind_group(0, &self.group0(&self.plants.wire, lv.wire), &[]);
            self.plants.draw_edges(pass, pf);
        }
    }

    /// A mesh surface's uniform (`pushSceneUniform` with a tint, a rim, relief, flat shading,
    /// captured colour and the texture: 1 the ground's, 2 the structures').
    #[allow(clippy::too_many_arguments)]
    fn mesh_uniform(&mut self, p: &Packet, fade: (f32, f32), opacity: f32, tint: [f32; 3], fresnel: f32, relief: bool, flat: bool, vertex_colour: bool, texture: f32, solid: bool) -> u64 {
        let mut u = self.scene_uniform(p, fade, opacity, p.f(F_LEVEL_BRIGHTNESS), relief, vertex_colour);
        let mut put = |lane: usize, v: f32| u[lane * 4..lane * 4 + 4].copy_from_slice(&v.to_le_bytes());
        put(24, tint[0]);
        put(25, tint[1]);
        put(26, tint[2]);
        put(27, fresnel);
        put(35, if flat { 1.0 } else { 0.0 });
        put(47, texture);
        // The level's cut; the depth-only slots (their rim is 1 and no colour) leave no trace that could hide what is behind it.
        let mut cut = p.cut_level();
        if solid {
            cut[3] = 0.0;
        }
        Self::put_cut(&mut u, &cut);
        // The follow cut (followCut.ts): what stands between the camera and who it follows is left out.
        let follow = p.follow_cut();
        u[56 * 4..64 * 4].copy_from_slice(bytemuck::cast_slice(&follow));
        self.ring.push(&u, 256)
    }

    /// Whether this frame's mesh draws discard nothing (`occlusion::plain`) for a set drawn
    /// textured or not.
    fn plain(&self, p: &Packet, textured: bool) -> bool {
        crate::occlusion::plain(p.flag(F_CUT_LEVEL_ON) || p.follow_cut()[3] != 0.0, p.flag(F_CULL_GEOMETRY) && (p.f(F_CULL_NEAR) > 0.0 || p.f(F_CULL_FAR) > 0.0), textured)
    }

    /// The placed objects' depth-only pipeline this frame.
    fn boxes_depth(&self, p: &Packet) -> &wgpu::RenderPipeline {
        if self.plain(p, false) { &self.terrain.depth_plain } else { &self.terrain.depth }
    }

    /// A pipeline's group 0: one uniform slot.
    fn group0(&self, pipe: &wgpu::RenderPipeline, off: u64) -> wgpu::BindGroup {
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("level"),
            layout: &pipe.get_bind_group_layout(0),
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, SCENE_UNIFORM_BYTES) }],
        })
    }

    /// A mesh pipeline's texture group: the mesh's texture and tile table, or the placeholders.
    fn atlas_group(&self, pipe: &wgpu::RenderPipeline, m: Option<&crate::occlusion::GpuMesh>) -> wgpu::BindGroup {
        let view = m.and_then(|m| m.texture.as_ref()).map_or(&self.atlas_view, |t| &t.1);
        let tiles = m.and_then(|m| m.tile_table.as_ref()).unwrap_or(&self.atlas_tiles);
        let surface = m.and_then(|m| m.surface.as_ref()).map_or(&self.surface_view, |t| &t.1);
        let backed = m.map_or(&self.atlas_backed, |m| &m.backed);
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(view) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.occ.atlas_sampler) },
            wgpu::BindGroupEntry { binding: 2, resource: tiles.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 3, resource: backed.as_entire_binding() },
        ];
        // Every mesh pipeline's shader reads the surface atlas (the plain depth one too); the peel does not.
        if !std::ptr::eq(pipe, &self.occ.peel) {
            entries.push(wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(surface) });
        }
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("atlas"), layout: &pipe.get_bind_group_layout(1), entries: &entries })
    }

    /// This frame's uniform slots for the level and the map (`pushMeshUniforms`, `pushMapUniform`).
    fn level_slots(&mut self, p: &Packet) -> LevelSlots {
        let mut g = LevelSlots::default();
        if p.flag(F_MAP_ON) && self.map.is_some() {
            let f = p.frame.as_ref().unwrap();
            let mut u = [0f32; MAP_UNIFORM_BYTES as usize / 4];
            u[..16].copy_from_slice(&crate::clock::eye_view(f));
            u[16..20].copy_from_slice(&f[F_MAP_RECT..F_MAP_RECT + 4]);
            u[20] = p.f(F_MAP_Y);
            u[21] = p.f(F_MAP_FLIP_V);
            u[22] = p.f(F_MAP_OPACITY);
            u[23] = p.f(F_MAP_DESATURATE);
            u[24] = p.f(F_MAP_BRIGHTNESS);
            u[25..28].copy_from_slice(&f[F_CAMERA_POS..F_CAMERA_POS + 3]);
            g.map = Some(self.ring.push(bytemuck::cast_slice(&u), 256));
        }
        let terrain = p.terrain.as_ref().filter(|_| p.flag(F_LEVEL_ON) && self.terrain.active());
        // On with a slabbed level none of whose slabs is shown yet: its first is touched (`touch_slab`).
        if !p.flag(F_LEVEL_ON) || (self.level.is_empty() && self.meshes().next().is_none() && terrain.is_none() && !self.plants.ready()) {
            return g;
        }
        g.on = true;
        if let Some(t) = terrain {
            // `pushMeshUniforms`' terrain slot: the level's look, its classes' colours when asked.
            if self.terrain.prepare(&self.device, &self.queue, t) {
                g.terrain = Some(self.mesh_uniform(p, (1e9, 1e9 + 1.0), p.f(F_LEVEL_OPACITY), [1.0; 3], 0.0, true, false, t.colours, 0.0, false));
            }
            g.boxes = self.terrain.any_boxes(Some(t));
        }
        let far = (1e9, 1e9 + 1.0);
        let f = p.frame.as_ref().unwrap();
        let tint = [f[F_STRUCT_TINT], f[F_STRUCT_TINT + 1], f[F_STRUCT_TINT + 2]];
        let water_tint = [f[F_WATER_TINT], f[F_WATER_TINT + 1], f[F_WATER_TINT + 2]];
        let flat = p.flag(F_STRUCT_FLAT);
        let st = p.flag(F_STRUCT_TEXTURED);
        let (opacity, face, wire) = (p.f(F_LEVEL_OPACITY), p.f(F_STRUCT_FACE_OPACITY), p.f(F_STRUCT_WIRE_OPACITY));
        // The placed kinds drawn as structures take the structures' slots, textured once the level's atlas is here.
        let plant_structs = self.plant_structures(p).is_some();
        let plant_tex = self.plant_atlas_arrived();
        let any_tex = self.level.iter().chain(self.meshes()).any(|m| m.texture.is_some()) || (plant_structs && plant_tex);
        let any_bare = self.level.iter().chain(self.meshes()).any(|m| m.texture.is_none()) || (plant_structs && !plant_tex);
        let any_glass = self.meshes().any(|m| m.glass.is_some()) || self.plant_structures(p).is_some_and(|pf| self.plants.any_glass(pf));
        let any_tile = !self.world.is_empty() || !self.world_out.is_empty();
        for tex in 0..2 {
            if (tex == 1 && !any_tex) || (tex == 0 && !any_bare && !p.flag(F_LEVEL_TEXTURE) && !p.flag(F_TILES_TEXTURE)) {
                continue;
            }
            let t = tex == 1;
            g.ground[0][tex] = self.mesh_uniform(p, far, opacity, [1.0; 3], 0.0, true, false, p.flag(F_LEVEL_COLOURS), if t { 1.0 } else { 0.0 }, false);
            if any_tile {
                g.ground[1][tex] = self.mesh_uniform(p, far, opacity, [1.0; 3], 0.0, true, false, p.flag(F_TILES_COLOURS), if t { 1.0 } else { 0.0 }, false);
            }
            // Textured structures in their own colours, no rim: surfaces, not shells.
            g.faces[tex] = self.mesh_uniform(p, far, face, if st { [1.0; 3] } else { tint }, if st { 0.0 } else { 1.0 }, false, flat, st, if st && t { 2.0 } else { 0.0 }, false);
            // Glass: over solid textured structures in its own texture, see-through; over shells, one of them.
            g.glass[tex] = if st && any_glass { self.mesh_uniform(p, far, LEVEL_GLASS_OPACITY * face, [1.0; 3], 0.0, false, false, true, if t { 2.0 } else { 0.0 }, false) } else { g.faces[tex] };
            // The seal's colour is masked: the texture decides only the cut-out, whenever it has arrived.
            g.seal[tex] = self.mesh_uniform(p, far, face, tint, 1.0, false, flat, false, if t { 2.0 } else { 0.0 }, true);
        }
        g.wire = self.mesh_uniform(p, far, wire, tint, 0.0, false, false, false, 0.0, false);
        let gw = p.f(F_GROUND_WIRE_OPACITY);
        if gw > 0.0 {
            g.ground_wire = Some(self.mesh_uniform(p, (f[F_GROUND_WIRE_FADE], f[F_GROUND_WIRE_FADE + 1]), gw, [1.0; 3], 0.0, false, false, false, 0.0, false));
            // `ensureGroundWire`: built off this thread, the first time it is asked for.
            let token = self.level_token;
            for (id, m) in self.level.iter_mut().enumerate().map(|(k, m)| (LEVEL_WIRE_ID | k as u32, m)).chain(self.world.iter_mut().map(|(k, m)| (*k, m))) {
                if m.ground_wire.is_none() && !m.wire_asked {
                    if let Some(idx) = m.ground_cpu.clone() {
                        m.wire_asked = true;
                        self.wire_wanted.push((id, token, idx));
                    }
                }
            }
        }
        g.water = self.mesh_uniform(p, far, p.f(F_WATER_OPACITY), water_tint, 0.0, false, false, false, 0.0, false);
        // The plants: solid, their own colour or the level's grey, no relief cues (`plants.ts`); from their texture,
        // lit whole and from the side seen, as a textured structure (a leaf card is a sheet).
        if let (true, Some(pf)) = (self.plants.ready(), p.plants.as_ref().filter(|pf| pf.plants())) {
            let texture = if pf.texture && plant_tex { 2.0 } else { 0.0 };
            g.plants = Some(self.mesh_uniform(p, far, 1.0, [1.0; 3], 0.0, false, false, pf.colour, texture, false));
        }
        g.solid = st && face >= 0.999;
        g
    }

    /// `renderStructureDepth`: the nearest structure surface in a target of its own, when points
    /// behind the terrain are cut. Cleared even with nothing drawn: no structure in front of anything.
    fn structure_depth(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet) {
        if !p.flag(F_HIDE_BEHIND_GROUND) {
            return;
        }
        let boxes = p.flag(F_LEVEL_ON) && occludes(p, true) && self.terrain.any_boxes(p.terrain.as_ref());
        let plants = p.flag(F_LEVEL_ON) && occludes(p, false) && self.plant_structures(p).is_some();
        let on = p.flag(F_LEVEL_ON) && (self.meshes().any(|m| m.structure.is_some() && occludes(p, m.tile)) || boxes || plants);
        let offs = on.then(|| {
            let f = p.frame.as_ref().unwrap();
            let tint = [f[F_STRUCT_TINT], f[F_STRUCT_TINT + 1], f[F_STRUCT_TINT + 2]];
            let (face, flat) = (p.f(F_STRUCT_FACE_OPACITY), p.flag(F_STRUCT_FLAT));
            let far = (1e9, 1e9 + 1.0);
            [self.mesh_uniform(p, far, face, tint, 1.0, false, flat, false, 0.0, true), self.mesh_uniform(p, far, face, tint, 1.0, false, flat, false, 2.0, true)]
        });
        let scene = &self.scene.as_ref().unwrap().1;
        let sd = &self.struct_depth.as_ref().unwrap().1;
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("structure depth"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: scene,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: sd,
                depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Store }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        if let Some(offs) = offs {
            for m in self.meshes().filter(|m| occludes(p, m.tile)) {
                if let Some(s) = &m.structure {
                    let pipe = if self.plain(p, m.texture.is_some()) { &self.occ.seal_plain } else { &self.occ.seal };
                    self.draw_set(&mut pass, pipe, offs[m.texture.is_some() as usize], m, s);
                }
            }
            if let (true, Some(t)) = (boxes, &p.terrain) {
                self.draw_boxes_with(&mut pass, self.boxes_depth(p), offs[0], t);
            }
            if let (true, Some(pf)) = (plants, self.plant_structures(p)) {
                let tex = self.plant_atlas_arrived();
                let pipe = if self.plain(p, tex) { &self.plants.depth_plain } else { &self.plants.depth };
                self.draw_plants_with(&mut pass, pipe, offs[tex as usize], pf, pf.split..pf.draws.len(), crate::plants::Which::Solid);
            }
        }
    }

    /// `peelDepthLayers`: each layer the structures behind the one before, the scene's depth first.
    fn peel_layers(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet) {
        let layers = self.peel_count(p);
        if layers == 0 {
            return;
        }
        self.occ.ensure_layers(&self.device, self.width, self.height);
        let f = p.frame.as_ref().unwrap();
        // [without a texture, with one]: cfg.w 1 once the atlas has arrived, its cut-out texels no wall.
        let offs = [0.0f32, 1.0].map(|w| {
            let mut u = [0f32; PEEL_UNIFORM_BYTES as usize / 4];
            u[..16].copy_from_slice(&crate::clock::eye_view(f));
            u[16] = self.width as f32;
            u[17] = self.height as f32;
            u[18] = PEEL_EPSILON_REVERSE;
            u[19] = w;
            u[20..32].copy_from_slice(&p.cut_level());
            u[32..35].copy_from_slice(&f[F_CAMERA_POS..F_CAMERA_POS + 3]);
            self.ring.push(bytemuck::cast_slice(&u), 256)
        });
        let depth = &self.depth.as_ref().unwrap().1;
        for i in 0..layers as usize {
            let prev = if i == 0 { depth } else { self.occ.layer(i - 1).unwrap() };
            let g0 = offs.map(|off| {
                self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("depth peel"),
                    layout: &self.occ.peel.get_bind_group_layout(0),
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, PEEL_UNIFORM_BYTES as usize) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(prev) },
                    ],
                })
            });
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("depth peel"),
                color_attachments: &[],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: self.occ.layer(i).unwrap(),
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Store }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.occ.peel);
            for l in self.meshes().filter(|m| occludes(p, m.tile)) {
                let Some(s) = &l.structure else { continue };
                pass.set_bind_group(0, &g0[l.texture.is_some() as usize], &[]);
                pass.set_bind_group(1, &self.atlas_group(&self.occ.peel, Some(l)), &[]);
                pass.set_vertex_buffer(0, l.vertices.slice(..));
                pass.set_vertex_buffer(1, l.uvs.slice(..));
                pass.set_vertex_buffer(2, l.tiles.slice(..));
                crate::occlusion::draw_runs(&mut pass, s, self.view.as_ref());
            }
            if let (true, true, Some(t)) = (occludes(p, true), self.terrain.any_boxes(p.terrain.as_ref()), &p.terrain) {
                // Its own group: a group made from one pipeline's automatic layout is not valid with another's.
                let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("boxes peel"),
                    layout: &self.terrain.peel.get_bind_group_layout(0),
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(offs[0], PEEL_UNIFORM_BYTES as usize) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(prev) },
                    ],
                });
                pass.set_pipeline(&self.terrain.peel);
                pass.set_bind_group(0, &bg, &[]);
                pass.set_bind_group(1, &self.plain_atlas_group(&self.terrain.peel), &[]);
                self.terrain.draw_boxes(&mut pass, t);
            }
            // The placed kinds drawn as structures: their own group too, the atlas's cut-out as the meshes'.
            if let Some(pf) = self.plant_structures(p).filter(|_| occludes(p, false)) {
                let tex = self.plant_atlas_arrived();
                let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("plants peel"),
                    layout: &self.plants.peel.get_bind_group_layout(0),
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(offs[tex as usize], PEEL_UNIFORM_BYTES as usize) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(prev) },
                    ],
                });
                self.draw_plants_grouped(&mut pass, &self.plants.peel, &bg, pf, pf.split..pf.draws.len(), crate::plants::Which::Solid);
            }
        }
    }

    /// How many peeled layers the heat reads this frame (`activeLayers`).
    fn peel_count(&self, p: &Packet) -> u32 {
        if !p.flag(F_LEVEL_ON) {
            return 0;
        }
        let walls = self.meshes().any(|m| m.structure.is_some() && occludes(p, m.tile)) || (occludes(p, false) && self.plant_structures(p).is_some());
        self.occ.active_layers(p.f(F_OCCLUSION), walls || (occludes(p, true) && self.terrain.any_boxes(p.terrain.as_ref())))
    }

    /// The ground grid and the axes (`buildGridVertices`), made again when they change.
    fn ensure_grid(&mut self, p: &Packet) {
        let (spacing, extent, show_grid, show_axes) = (p.f(F_GRID_SPACING), p.f(F_GRID_EXTENT), p.flag(F_SHOW_GRID), p.flag(F_SHOW_AXES));
        let sig = format!("{spacing}|{extent}|{show_grid}|{show_axes}");
        if self.grid.as_ref().is_some_and(|g| g.0 == sig) {
            return;
        }
        let mut v: Vec<f32> = Vec::new();
        let mut push = |x: f32, y: f32, z: f32, r: f32, g: f32, b: f32, a: f32| v.extend_from_slice(&[x, y, z, r, g, b, a]);
        if show_grid && spacing > 0.0 {
            let n = ((extent / spacing).floor() as i64).min(2000);
            for i in -n..=n {
                if i == 0 {
                    continue;
                }
                let q = i as f32 * spacing;
                let major = i % 10 == 0;
                // Quiet lines, as the page's (src/render/quietGround.ts, DESIGN.md RA-21).
                let (c, a) = if major { (0.27, 0.3) } else { (0.2, 0.16) };
                push(-extent, 0.0, q, c, c, c * 1.06, a);
                push(extent, 0.0, q, c, c, c * 1.06, a);
                push(q, 0.0, -extent, c, c, c * 1.06, a);
                push(q, 0.0, extent, c, c, c * 1.06, a);
            }
            let (cc, ca) = (0.3, 0.38);
            push(-extent, 0.0, 0.0, cc, cc, cc * 1.06, ca);
            push(extent, 0.0, 0.0, cc, cc, cc * 1.06, ca);
            push(0.0, 0.0, -extent, cc, cc, cc * 1.06, ca);
            push(0.0, 0.0, extent, cc, cc, cc * 1.06, ca);
        }
        if show_axes {
            let len = extent * 0.06;
            push(0.0, 0.0, 0.0, 1.0, 0.25, 0.25, 1.0);
            push(len, 0.0, 0.0, 1.0, 0.25, 0.25, 1.0);
            push(0.0, 0.0, 0.0, 0.3, 1.0, 0.35, 1.0);
            push(0.0, len, 0.0, 0.3, 1.0, 0.35, 1.0);
            push(0.0, 0.0, 0.0, 0.35, 0.55, 1.0, 1.0);
            push(0.0, 0.0, len, 0.35, 0.55, 1.0, 1.0);
        }
        let n = (v.len() / 7) as u32;
        if v.is_empty() {
            v.resize(7, 0.0);
        }
        let buf = crate::buffer_init(&self.device, &wgpu::util::BufferInitDescriptor { label: Some("grid"), contents: bytemuck::cast_slice(&v), usage: wgpu::BufferUsages::VERTEX });
        self.grid = Some((sig, buf, n));
    }

    fn clear_target(encoder: &mut wgpu::CommandEncoder, view: &wgpu::TextureView, label: &str) {
        let _ = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some(label),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
    }

    fn clear_heat(&mut self, encoder: &mut wgpu::CommandEncoder) {
        let view = self.heat().view.clone();
        Self::clear_target(encoder, &view, "clear heat");
    }

    /// `drawHeat`: the accumulation, the filters, binned or splatted.
    /// The heat pass (`drawHeat`), or with `field` the same sprites into the direction field's
    /// own small target, accumulated the same way.
    fn draw_heat(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, field: bool) {
        let alpha = p.f(F_BLEND_ALPHA).clamp(0.0, 1.0);
        let accum = p.f(F_ACCUM) as u32;
        let extend = accum == 3;
        if accum != 0 && !extend && alpha <= 0.0 {
            return;
        }
        let mut fresh = false;
        let mut field_size = None;
        if field {
            self.modes.ensure_field(&self.device, p.f(F_DIR_CELL), self.heat_w, self.heat_h, self.height);
            let f = self.modes.field.as_mut().unwrap();
            fresh = std::mem::replace(&mut f.fresh, false);
            field_size = Some((f.width, f.height));
            self.heat_pipes_for(crate::heatmodes::FIELD_FORMAT);
        }
        let format = if field { crate::heatmodes::FIELD_FORMAT } else { self.heat_format };
        let direct = extend || accum == 0 || alpha >= 1.0 || fresh;
        let (heat_view, scratch_view) = match self.modes.field.as_ref().filter(|_| field) {
            Some(f) => (f.view.clone(), f.scratch_view.clone()),
            None => {
                let h = self.heat();
                (h.view.clone(), h.scratch_view.clone())
            }
        };
        let target = if direct { heat_view.clone() } else { scratch_view.clone() };
        if !extend || fresh {
            Self::clear_target(encoder, &target, if direct { "clear heat" } else { "clear heat scratch" });
        }
        // Heat from tiles (Stage 6) under the rows, where the target was just cleared (a growing
        // window's first frame too, as the page's pass); the rate map's only with tiles of its sums.
        if !field && p.heat_tiles.is_none() {
            self.tiles.pending = false;
        }
        if !field && (!extend || fresh) {
            if let (Some(t), Some(fr)) = (p.heat_tiles.as_ref().filter(|t| !p.flag(F_RATE_ON) || t.rate()), p.frame.as_ref()) {
                self.tiles.draw(&self.device, &self.queue, encoder, &target, format, t, &crate::clock::eye_view(fr), &fr[F_CAMERA_POS..F_CAMERA_POS + 3]);
            }
        }
        let weight = p.f(F_SAMPLE_WEIGHT) * p.f(F_HEAT_GAIN);
        if p.plan.is_empty() {
            if !direct {
                self.merge_heat(encoder, alpha, &heat_view, &scratch_view, format);
            }
            return;
        }
        self.prof.mark(encoder, "heat.clear+tiles");
        self.build_pass_bits(encoder, &p.plan);
        self.prof.mark(encoder, "passbits");

        // Line heat where there are routes to draw; points otherwise, not nothing.
        let lines = p.flag(F_LINE_HEAT) && !self.modes.lines.is_empty() && !field;
        let mut bin_frame = if field { None } else { self.bin_frame(p, lines, weight) };
        // The overview's heat from the load's sums where they draw it as the rows would (`presum.rs`):
        // a level's cells and the rows of the time leaves the window cuts, instead of every row.
        let summed = if field {
            None
        } else if bin_frame.is_some() {
            self.presum_plan(encoder, p)
        } else {
            self.presum.keep_rows("not binned");
            None
        };
        // Line heat zoomed out from the line sums: a level's cells as sprites of the line's cross-section,
        // and the segments of the time leaves the window cuts (`line_sum_plan`).
        let summed = match (summed, lines && bin_frame.is_none()) {
            (None, true) => self.line_sum_plan(encoder, p),
            (s, _) => {
                if !lines {
                    self.line_presum.drew = false;
                }
                s
            }
        };
        // Line cells are binned and folded with the line sums' sprite as the kernel where the bin can take
        // them (`line_bin_frame`), the cut leaves' segments splatted over them; else each a sprite.
        self.line_binned = false;
        if lines && self.line_presum.drew {
            if let Some(f) = self.line_bin_frame(p, weight) {
                self.line_presum_screen(encoder, p);
                bin_frame = Some(f);
                self.line_binned = true;
            }
        }
        self.prof.mark(encoder, "presum");
        let plan: &[crate::packet::PlanEntry] = summed.as_deref().unwrap_or(&p.plan);
        // The entries the bin takes: all of them, or only the line cells (the first entry).
        let bin_count = if self.line_binned { 1 } else { plan.len() };

        // The plan's block starts, packed with a base per entry. The table grows to the plan: every row of any
        // load in every frame, only the card's limits bound it (the web's table is fixed, `MAX_PLAN_BLOCKS`).
        let mut packed: Vec<u32> = std::mem::take(&mut self.block_scratch);
        packed.clear();
        let mut bases = Vec::with_capacity(plan.len());
        for e in plan {
            bases.push(packed.len() as u32);
            packed.extend_from_slice(&e.starts);
        }
        self.ensure_block_capacity(packed.len());
        if !packed.is_empty() {
            self.queue.write_buffer(&self.block_buf, 0, bytemuck::cast_slice(&packed));
        }
        let table = packed.len();
        self.block_scratch = packed;

        let sprites: Vec<u32> = plan.iter().map(|e| e.starts.len() as u32 * SAMPLE_BLOCK).collect();
        if self.prof.on() && !field {
            let rows: u64 = sprites.iter().map(|&n| n as u64).sum();
            // The rows the plan draws, exactly: its blocks within each entry's row range and the chunk.
            // Drawn from the sums, the page's plan: the cells and the cut leaves' rows stand for exactly
            // its rows (`summed` says how many cells drew them).
            let planned: u64 = p
                .plan
                .iter()
                .map(|e| {
                    let top = match self.chunk_ref(e.chunk as usize) {
                        Some(c) => e.max_row.min(c.rows as u32),
                        _ => 0,
                    } as u64;
                    e.starts.iter().map(|&s| (s as u64 + SAMPLE_BLOCK as u64).min(top).saturating_sub((s as u64).max(e.min_row as u64))).sum::<u64>()
                })
                .sum();
            let ps = if lines { &self.line_presum } else { &self.presum };
            let summed = match (ps.drew, ps.active) {
                (true, Some(k)) => format!(" summed level {k} cells {}", ps.levels[k].cells),
                _ => format!(" rows ({})", ps.why),
            };
            self.prof.info = format!("heat {}x{} spriteTexels {:.1} rows {rows} planned {planned} binned {}{summed}", self.heat_w, self.heat_h, p.f(F_SPRITE_TEXELS), bin_frame.is_some());
        }
        self.prof.cpu("heat.plan");
        let bin_bases = bin_frame.as_ref().map(|f| self.bin_begin(encoder, f, &sprites[..bin_count]));
        self.prof.mark(encoder, "bin.begin");
        if !field {
            self.binned = bin_frame.is_some();
            if let Some(b) = &mut self.bin {
                b.idle = if bin_frame.is_some() { 0 } else { b.idle + 1 };
                if b.idle == BIN_RELEASE_FRAMES {
                    b.bins = None;
                    b.grid = None;
                }
            }
        }
        let want_dirs = field || (p.flag(F_DIRECTION_ON) && p.f(F_DIR_HALF) < std::f32::consts::PI);

        let mut offsets: Vec<Option<u64>> = Vec::new();
        // Binned line cells: their caps drawn after the fold as discs (`vsLineSum` with `binCfg.z`).
        let mut caps_offset: Option<u64> = None;
        for (i, e) in plan.iter().enumerate() {
            let ok = match self.chunk_ref(e.chunk as usize) {
                Some(c) => !e.starts.is_empty() && self.filterable(c),
                _ => false,
            };
            if !ok || bases[i] as usize + e.starts.len() > table {
                offsets.push(None);
                continue;
            }
            if e.chunk == crate::presum::LINE_SUM_CHUNK {
                // The cells' weights are the line sums' own: on screen for the bin (its value weight, slot 0),
                // their lengths and caps for `vsLineSum`.
                let lanes = bin_bases.as_ref().filter(|_| self.line_binned).map(|b| [b[i], e.chunk, i as u32, sprites[i]]);
                let slots = if self.line_binned { (-1, 0) } else { (-1, -1) };
                let u = self.heat_uniform(p, e.chunk as usize, e.min_row, e.max_row, weight, bases[i], lanes, slots, field_size, false, p.cut_data());
                offsets.push(Some(self.ring.push(&u, HEAT_STRIDE)));
                if self.line_binned {
                    self.line_caps_pass = true;
                    let u = self.heat_uniform(p, e.chunk as usize, e.min_row, e.max_row, weight, bases[i], None, (-1, -1), field_size, false, p.cut_data());
                    self.line_caps_pass = false;
                    caps_offset = Some(self.ring.push(&u, HEAT_STRIDE));
                }
                continue;
            }
            let Some((split_slot, weight_slot)) = self.ensure_values(encoder, e.chunk as usize) else {
                offsets.push(None);
                continue;
            };
            // A column split without its column on this chunk leaves the chunk out (as on the web).
            if p.f(F_SPLIT_MODE) as u32 != 0 && split_slot < 0 {
                offsets.push(None);
                continue;
            }
            let lanes = bin_bases.as_ref().filter(|_| i < bin_count).map(|b| [b[i], e.chunk, i as u32, sprites[i]]);
            let has_dirs = want_dirs && self.modes.dirs.contains_key(&(e.chunk as usize));
            let u = self.heat_uniform(p, e.chunk as usize, e.min_row, e.max_row, weight, bases[i], lanes, (split_slot, weight_slot), field_size, has_dirs, p.cut_data());
            offsets.push(Some(self.ring.push(&u, HEAT_STRIDE)));
        }

        self.prof.cpu("heat.uniforms");
        if let Some(f) = bin_frame.as_ref() {
            self.bin_heat(encoder, &plan[..bin_count], f, &target, &offsets[..bin_count], &sprites[..bin_count]);
        }
        // The splat: every entry where nothing is binned, else the cut leaves' segments after the binned cells
        // (and the binned line cells' caps, the cells again).
        let splat_from = if bin_frame.is_some() { bin_count } else { 0 };
        let (mut splat_plan, mut splat_offsets, mut splat_sprites) = (plan[splat_from..].to_vec(), offsets[splat_from..].to_vec(), sprites[splat_from..].to_vec());
        if let Some(off) = caps_offset {
            splat_plan.insert(0, plan[0].clone());
            splat_offsets.insert(0, Some(off));
            splat_sprites.insert(0, sprites[0]);
        }
        if !splat_plan.is_empty() {
            let (plan, offsets, sprites) = (&splat_plan[..], &splat_offsets[..], &splat_sprites[..]);
            let pipe = if lines { self.modes.line_pipe(&self.device, format) } else { self.splat[&format].clone() };
            let is_sum = |e: &crate::packet::PlanEntry| e.chunk == crate::presum::LINE_SUM_CHUNK;
            let sum_pipe = plan.iter().any(is_sum).then(|| self.modes.line_sum_pipe(&self.device, format));
            let groups: Vec<Option<wgpu::BindGroup>> = plan
                .iter()
                .zip(offsets.iter())
                .map(|(e, o)| {
                    o.map(|off| match sum_pipe.as_ref().filter(|_| is_sum(e)) {
                        Some(sp) => self.line_sum_group(&sp.get_bind_group_layout(0), off),
                        None => self.heat_group(&pipe.get_bind_group_layout(0), e.chunk as usize, off, &self.block_buf, false, lines),
                    })
                })
                .collect();
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some(if field { "direction field" } else { "heat" }),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &target,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            let mut on_sums = None;
            for (i, g) in groups.iter().enumerate() {
                if let Some(g) = g {
                    let sums = is_sum(&plan[i]);
                    if on_sums != Some(sums) {
                        pass.set_pipeline(if sums { sum_pipe.as_ref().unwrap() } else { &pipe });
                        on_sums = Some(sums);
                    }
                    pass.set_bind_group(0, g, &[]);
                    pass.draw(0..sprites[i] * if sums { 3 } else if lines { 18 } else { 3 }, 0..1);
                }
            }
            drop(pass);
            self.prof.mark(encoder, "splat");
            self.prof.cpu("heat.encode");
        }
        if !direct {
            self.merge_heat(encoder, alpha, &heat_view, &scratch_view, format);
        }
    }

    /// A chunk of the load, or the sums' active level as one (`presum::PRESUM_CHUNK`).
    fn chunk_ref(&self, i: usize) -> Option<&GpuChunk> {
        if i == crate::presum::PRESUM_CHUNK as usize {
            return self.presum.chunk();
        }
        if i == crate::presum::LINE_SUM_CHUNK as usize {
            return self.line_presum.chunk();
        }
        self.chunks.get(i).and_then(|c| c.as_ref())
    }

    /// The line sums a step a frame while line heat is drawn (`presum::Kind::Lines`), from the segment
    /// starts the page sent; built again when they change or the 2D map lays the segments on the ground,
    /// and given back after `LINE_PRESUM_RELEASE` frames without line heat.
    fn line_presum_step(&mut self, encoder: &mut wgpu::CommandEncoder, packets: &[Packet], groups: u32) {
        let Some(p) = packets.iter().rev().find(|p| p.frame.is_some()) else { return };
        if self.modes.lines_gen != self.line_presum_gen {
            self.line_presum_gen = self.modes.lines_gen;
            self.line_presum.invalidate();
        }
        if !(p.flag(F_LINE_HEAT) && !self.modes.lines.is_empty()) {
            self.line_presum_idle = self.line_presum_idle.saturating_add(1);
            if self.line_presum_idle == LINE_PRESUM_RELEASE {
                self.line_presum.invalidate();
            }
            return;
        }
        self.line_presum_idle = 0;
        let ground = p.flag(F_GROUND_PROJECTED);
        if !matches!(self.line_presum.stage, crate::presum::Stage::Idle | crate::presum::Stage::Off) && self.line_presum.ground != ground {
            self.line_presum.invalidate();
        }
        let (room, budgeted) = self.sums_room(self.line_presum.held);
        self.line_presum.budgeted = budgeted;
        let src = crate::presum::LineSrc { starts: &self.modes.lines, line_box: self.modes.line_box, ground };
        self.line_presum.step(encoder, &self.queue, &self.chunks, self.dropped_rows, groups, room, Some(&src));
    }

    /// The line sums' sprite for the frame's line profile (`presum::line_kernel`), made where it changed.
    fn ensure_line_kernel(&mut self, p: &Packet) {
        let (centre, edge, falloff) = (p.f(F_CENTRE), p.f(F_EDGE), p.f(F_FALLOFF).max(0.01));
        let (smooth, curved) = (p.flag(F_SMOOTH_RAMP), p.flag(F_USE_CURVE) && self.curve_cpu.len() > 1);
        let mut key = vec![centre.to_bits(), edge.to_bits(), falloff.to_bits(), smooth as u32, curved as u32];
        if curved {
            key.extend(self.curve_cpu.iter().map(|v| v.to_bits()));
        }
        if self.line_kernel.as_ref().is_some_and(|k| k.0 == key) {
            return;
        }
        let curve = curved.then_some(self.curve_cpu.as_slice());
        let prof = |d: f32| crate::presum::line_profile(centre, edge, falloff, smooth, curve, d);
        // The sprite of a line, then a cap's disc: the profile itself, at each ring's middle.
        let mut table = crate::presum::line_kernel(prof);
        let rings = crate::presum::KERNEL_RINGS;
        table.extend((0..rings).map(|j| prof((j as f32 + 0.5) / rings as f32)));
        let buf = match self.line_kernel.take() {
            Some((_, b)) => b,
            None => self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("line sums sprite"),
                size: crate::presum::KERNEL_RINGS as u64 * 8,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }),
        };
        self.queue.write_buffer(&buf, 0, bytemuck::cast_slice(&table));
        self.line_kernel = Some((key, buf));
    }

    /// The bin frame for the line cells: the heat's (`bin_frame` as for points), the radius held at the
    /// line's 2.5-pixel floor, the fold's kernel the line sums' sprite. None where the bin cannot take them
    /// (too wide, too large a grid, binning off): the cells are drawn as sprites then.
    fn line_bin_frame(&mut self, p: &Packet, weight: f32) -> Option<BinFrame> {
        if std::env::var("HEAT3D_LINE_PRESUM_BIN").as_deref() == Ok("off") || p.flag(F_RATE_ON) {
            return None;
        }
        let bin = self.bin.as_ref()?;
        if std::env::var("HEAT3D_VIEWPORT_BIN").as_deref() == Ok("off") {
            return None;
        }
        let tpp = self.heat_h as f32 / self.height.max(1) as f32;
        let min_px = p.f(F_MIN_PX);
        let min_r = min_px.min(1.0).max(min_px * tpp).max(2.5);
        let max_r = (p.f(F_MAX_PX) * tpp).max(1.0).max(min_r);
        let mut uniform_radius = 0.0;
        if !p.flag(F_PERSPECTIVE) {
            uniform_radius = (p.f(F_RADIUS) * p.f(F_PROJ5) * self.heat_h as f32 * 0.5).clamp(min_r, max_r);
            if uniform_radius > BIN_RMAX as f32 {
                return None;
            }
        } else if max_r > BIN_RMAX as f32 {
            // The nearest cells' sprites may be wider than the bin's reach.
            let ps = &self.line_presum;
            let f = p.frame.as_ref()?;
            let view = crate::presum::View {
                perspective: true,
                proj5: p.f(F_PROJ5),
                heat_w: self.heat_w as f32,
                heat_h: self.heat_h as f32,
                max_px: f32::MAX,
                radius: p.f(F_RADIUS),
                camera: [f[F_CAMERA_POS], f[F_CAMERA_POS + 1], f[F_CAMERA_POS + 2]],
                ground: p.flag(F_GROUND_PROJECTED),
            };
            let box_max = [0, 1, 2].map(|k| ps.box_min[k] + ps.box_size[k]);
            // Rows wider than the bin's reach are splatted from its list with the point sprite: never for line cells.
            let k = crate::presum::nearest_px_per_unit(&view, ps.box_min, box_max)?;
            if (view.radius * k).clamp(min_r, max_r) > BIN_RMAX as f32 {
                return None;
            }
        }
        let _ = bin;
        self.ensure_line_kernel(p);
        let (key, table) = self.line_kernel.as_ref()?;
        let f = BinFrame {
            width: self.heat_w,
            height: self.heat_h,
            perspective: p.flag(F_PERSPECTIVE),
            uniform_radius,
            signed: p.flag(F_USE_TEAM_SIGN) || p.flag(F_SIGNED) || p.f(F_MODE) as u32 == 1,
            team: p.flag(F_TEAM_COLORS),
            weight,
            centre: p.f(F_CENTRE),
            edge: p.f(F_EDGE),
            falloff: p.f(F_FALLOFF).max(0.01),
            ramp_flags: if p.flag(F_USE_CURVE) { FLAG_USE_CURVE } else { 0 } | if p.flag(F_SMOOTH_RAMP) { FLAG_SMOOTH_RAMP } else { 0 },
            curve_dirty: false,
            occlusion: None,
            line_kernel: Some((key.iter().map(|w| format!("{w:x}")).collect::<Vec<_>>().join(","), table.clone())),
        };
        let dim = if p.flag(F_LEVEL_ON) { p.f(F_OCCLUSION).clamp(0.0, 1.0) } else { 0.0 };
        let cut = p.flag(F_HIDE_BEHIND_GROUND);
        let mut f = f;
        if dim > 0.0 || cut {
            f.occlusion = Some(BinOcclusion {
                dim,
                extra: p.f(F_OCCLUDED_EXTRA),
                floor: p.f(F_OCCLUSION_FLOOR),
                layers: self.peel_count(p) as f32,
                cut,
                depth_scale: if self.heat_w > 0 { self.width as f32 / self.heat_w as f32 } else { 1.0 },
            });
        }
        self.bin_fits(&f).then_some(f)
    }

    /// The active line level's weights on screen for this frame's view (`Presum::line_screen`).
    fn line_presum_screen(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet) {
        let Some(k) = self.line_presum.active else { return };
        let f = p.frame.as_ref().unwrap();
        let tpp = self.heat_h as f32 / self.height.max(1) as f32;
        let min_px = p.f(F_MIN_PX);
        let mut view = [0f32; 24];
        view[..16].copy_from_slice(&crate::clock::eye_view(f));
        view[16] = p.f(F_RADIUS);
        view[17] = p.f(F_PROJ5);
        view[18] = self.heat_w as f32;
        view[19] = self.heat_h as f32;
        view[20] = min_px.min(1.0).max(min_px * tpp);
        view[21] = (p.f(F_MAX_PX) * tpp).max(1.0);
        view[22] = p.f(F_GROUND_Y);
        view[23] = 0.0;
        let flags = [p.flag(F_PERSPECTIVE) as u32, p.flag(F_GROUND_PROJECTED) as u32, p.flag(F_ZOOM_INVARIANT) as u32];
        self.line_presum.line_screen(encoder, &self.queue, k, &view, flags, &f[F_CAMERA_POS..F_CAMERA_POS + 3]);
    }

    /// The line sums' bind group (`vsLineSum` / `fsLineSum`): the active level's cells, their weights and
    /// tensors, the sprite table, the scene's depths.
    fn line_sum_group(&self, layout: &wgpu::BindGroupLayout, offset: u64) -> wgpu::BindGroup {
        let ps = &self.line_presum;
        let l = &ps.levels[ps.active.unwrap()];
        let depth = &self.depth.as_ref().unwrap().1;
        let sd = &self.struct_depth.as_ref().unwrap().1;
        let entries = [
            wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(offset, HEAT_UNIFORM_BYTES as usize) },
            wgpu::BindGroupEntry { binding: 1, resource: l.chunk.positions.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 3, resource: self.block_buf.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 4, resource: self.sign_buf.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 5, resource: l.chunk.values.as_ref().unwrap().as_entire_binding() },
            wgpu::BindGroupEntry { binding: 9, resource: wgpu::BindingResource::TextureView(depth) },
            wgpu::BindGroupEntry { binding: 10, resource: wgpu::BindingResource::TextureView(self.occ.layer(0).unwrap_or(depth)) },
            wgpu::BindGroupEntry { binding: 11, resource: wgpu::BindingResource::TextureView(self.occ.layer(1).unwrap_or(depth)) },
            wgpu::BindGroupEntry { binding: 12, resource: wgpu::BindingResource::TextureView(self.occ.layer(2).unwrap_or(depth)) },
            wgpu::BindGroupEntry { binding: 13, resource: wgpu::BindingResource::TextureView(sd) },
            wgpu::BindGroupEntry { binding: 17, resource: self.line_kernel.as_ref().unwrap().1.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 18, resource: l.extra.as_ref().unwrap().as_entire_binding() },
        ];
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("line sums"), layout, entries: &entries })
    }

    /// The frame's line heat from the line sums (`presum::Kind::Lines`), as `presum_plan` for points: a
    /// level whose cells are at most `LINE_CELL` of the line's drawn half width, the window's whole leaves
    /// from the sums and the segments of the leaves it cuts. None (and why) where the segments are drawn:
    /// what `presum_plan` keeps the rows for, and a playback trail, the rate map, a slice, a distance cut,
    /// or sums built for the other view (2D map or 3D).
    fn line_sum_plan(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet) -> Option<Vec<crate::packet::PlanEntry>> {
        use crate::presum::*;
        let ps = &self.line_presum;
        let mode = ps.env_mode();
        let groups_needed = p.flag(F_USE_TEAM_SIGN) || p.flag(F_TEAM_COLORS) || p.f(F_MODE) as u32 == 1;
        let why = if !ps.on() {
            Some("off (HEAT3D_LINE_PRESUM=auto turns them on)")
        } else if ps.stage != Stage::Ready {
            Some(if ps.stage == Stage::Off || ps.why == "line starts not in" { ps.why } else { "building" })
        } else if p.flag(F_LIFE_ON) {
            Some("lifetimes")
        } else if p.f(F_SPLIT_MODE) as u32 != 0 {
            Some("split by a column")
        } else if self.applied.as_ref().is_some_and(|a| !a.filters.is_empty()) || self.wanted.as_ref().is_some_and(|a| !a.filters.is_empty()) {
            Some("column filters")
        } else if self.volumes_on {
            Some("volumes")
        } else if !self.value_cols.1.is_empty() {
            Some("value weight")
        } else if groups_needed && ps.groups_merged {
            Some("groups summed together")
        } else if p.f(F_SAMPLE_WEIGHT) != 1.0 {
            Some("a sampled plan")
        } else if self.dropped_rows > 0 {
            Some("rows not on the card")
        } else if p.f(F_LINE_TRAIL_TAIL) > 0.0 {
            Some("playback trail")
        } else if p.flag(F_RATE_ON) {
            Some("rate map")
        } else if p.flag(F_CUT_DATA_ON) {
            Some("cut")
        } else if p.f(F_CULL_NEAR) > 0.0 || p.f(F_CULL_FAR) > 0.0 {
            Some("distance cut")
        } else if ps.ground != p.flag(F_GROUND_PROJECTED) {
            Some("sums for the other view")
        } else {
            None
        };
        if let Some(w) = why {
            self.line_presum.keep_rows(w);
            return None;
        }
        let (mut lo, mut hi, mut rows) = (u64::MAX, 0u64, 0u64);
        for e in &p.plan {
            let Some(c) = self.chunks.get(e.chunk as usize).and_then(|c| c.as_ref()) else {
                self.line_presum.keep_rows("a chunk not in");
                return None;
            };
            let a = c.start as u64 + e.min_row as u64;
            let b = c.start as u64 + (e.max_row as u64).min(c.rows as u64);
            if b > a {
                lo = lo.min(a);
                hi = hi.max(b);
                rows += b - a;
            }
        }
        if rows == 0 || rows != hi - lo {
            self.line_presum.keep_rows("plan not one window");
            return None;
        }
        let tpp = self.heat_h as f32 / self.height.max(1) as f32;
        let f = p.frame.as_ref().unwrap();
        let view = View {
            perspective: p.flag(F_PERSPECTIVE),
            proj5: p.f(F_PROJ5),
            heat_w: self.heat_w as f32,
            heat_h: self.heat_h as f32,
            max_px: (p.f(F_MAX_PX) * tpp).max(1.0),
            radius: p.f(F_RADIUS),
            camera: [f[F_CAMERA_POS], f[F_CAMERA_POS + 1], f[F_CAMERA_POS + 2]],
            ground: p.flag(F_GROUND_PROJECTED),
        };
        let min_px = p.f(F_MIN_PX);
        let ps = &self.line_presum;
        let box_max = [0, 1, 2].map(|k| ps.box_min[k] + ps.box_size[k]);
        let Some(radius) = held_line_radius(&view, min_px.min(1.0).max(min_px * tpp), ps.box_min, box_max) else {
            self.line_presum.keep_rows("close in");
            return None;
        };
        let edges: Vec<f32> = ps.levels.iter().map(|l| cell_edge(ps.box_size, l.bits, view.ground)).collect();
        let frac = std::env::var("HEAT3D_LINE_PRESUM_CELL").ok().and_then(|v| v.parse::<f32>().ok()).unwrap_or(LINE_CELL);
        let Some(k) = choose_level(&edges, radius, frac, ps.active) else {
            self.line_presum.keep_rows("cells too coarse for the line");
            return None;
        };
        let Some(w) = split_window(lo, hi, ps.leaf_rows, ps.leaves, ps.total) else {
            self.line_presum.keep_rows("window inside one time leaf");
            return None;
        };
        let cut: u64 = w.edges.iter().map(|e| e.1 - e.0).sum();
        let cells = ps.levels[k].cells;
        if mode.as_deref() != Some("on") && (cells as f64 + cut as f64) > rows as f64 * COST_SHARE {
            self.line_presum.keep_rows("rows cost less");
            return None;
        }
        self.ensure_line_kernel(p);
        self.line_presum.active = Some(k);
        self.line_presum.weights(encoder, &self.queue, k, w.a, w.b);
        let mut plan = vec![crate::packet::PlanEntry { chunk: LINE_SUM_CHUNK, min_row: 0, max_row: cells, starts: (0..cells).step_by(SAMPLE_BLOCK as usize).collect() }];
        let chunks = &self.chunks;
        plan.extend(edge_plan(&p.plan, |c| chunks.get(c as usize).and_then(|c| c.as_ref()).map(|c| c.start as u64), &w.edges));
        self.line_presum.drew = true;
        self.line_presum.why = "";
        Some(plan)
    }

    /// The frame's plan drawn from the load's sums (`presum.rs`): a level's cells, the window's whole
    /// time leaves as their weights, and the plan's rows in the leaves it cuts. None (and why, in
    /// `presum.why`) where the rows are drawn: the sums not ready, something they do not hold (column
    /// filters, volumes, lifetimes, a value weight, a split by column, groups summed together), close
    /// in, or where the rows cost less. Decided before the frame from what is known, never after a late one.
    fn presum_plan(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet) -> Option<Vec<crate::packet::PlanEntry>> {
        use crate::presum::*;
        let groups_needed = p.flag(F_USE_TEAM_SIGN) || p.flag(F_TEAM_COLORS) || p.f(F_MODE) as u32 == 1;
        // What the sums must hold for this frame: the column it splits or filters by as a lane (every
        // row of a cell then shares its value, so the split's sign and the filters are the rows'),
        // and the value it is weighed by summed instead of counted.
        let split = p.f(F_SPLIT_MODE) as u32 != 0;
        let filters: Vec<String> = self.applied.as_ref().map(|a| a.filters.iter().map(|f| f.column.clone()).collect()).unwrap_or_default();
        let mut lanes: Vec<&String> = filters.iter().collect();
        if split {
            lanes.push(&self.value_cols.0);
        }
        lanes.sort();
        lanes.dedup();
        let spec = crate::presum::Spec { lane: lanes.first().map_or(String::new(), |s| (*s).clone()), weight: self.value_cols.1.clone() };
        let pending = self.wanted.as_ref().is_some_and(|w| self.applied.as_ref().is_none_or(|a| a.keys() != w.keys()));
        let why = if std::env::var("HEAT3D_PRESUM").as_deref() == Ok("off") {
            Some("off")
        } else if p.flag(F_LIFE_ON) {
            Some("lifetimes")
        } else if self.volumes_on {
            Some("volumes")
        } else if lanes.len() > 1 {
            Some(if split && !filters.is_empty() { "split and filters on two columns" } else { "filters on more than one column" })
        } else if pending {
            Some("filters changing")
        } else if split && self.value_cols.0.is_empty() {
            Some("split by a column")
        } else if (!spec.lane.is_empty() || !spec.weight.is_empty()) && std::env::var("HEAT3D_PRESUM_LANES").as_deref() != Ok("1") {
            // Sums with a lane or by value: off until their GPU test passes again (docs/heat-binning.md).
            Some("a column's lane or value (HEAT3D_PRESUM_LANES=1 builds them)")
        } else if !self.presum.want(&spec) {
            Some(self.presum.why)
        } else if self.presum.stage != Stage::Ready {
            Some(if self.presum.stage == Stage::Off { self.presum.why } else { "building" })
        } else if groups_needed && self.presum.groups_merged {
            Some("groups summed together")
        } else if p.f(F_SAMPLE_WEIGHT) != 1.0 {
            Some("a sampled plan")
        } else if self.dropped_rows > 0 {
            Some("rows not on the card")
        } else {
            None
        };
        if let Some(w) = why {
            self.presum.keep_rows(w);
            return None;
        }
        // The plan's rows as one window of the load's rows.
        let (mut lo, mut hi, mut rows) = (u64::MAX, 0u64, 0u64);
        for e in &p.plan {
            let Some(c) = self.chunks.get(e.chunk as usize).and_then(|c| c.as_ref()) else {
                self.presum.keep_rows("a chunk not in");
                return None;
            };
            let a = c.start as u64 + e.min_row as u64;
            let b = c.start as u64 + (e.max_row as u64).min(c.rows as u64);
            if b > a {
                lo = lo.min(a);
                hi = hi.max(b);
                rows += b - a;
            }
        }
        if rows == 0 || rows != hi - lo {
            self.presum.keep_rows("plan not one window");
            return None;
        }
        let tpp = self.heat_h as f32 / self.height.max(1) as f32;
        let f = p.frame.as_ref().unwrap();
        let view = View {
            perspective: p.flag(F_PERSPECTIVE),
            proj5: p.f(F_PROJ5),
            heat_w: self.heat_w as f32,
            heat_h: self.heat_h as f32,
            max_px: (p.f(F_MAX_PX) * tpp).max(1.0),
            radius: p.f(F_RADIUS),
            camera: [f[F_CAMERA_POS], f[F_CAMERA_POS + 1], f[F_CAMERA_POS + 2]],
            ground: p.flag(F_GROUND_PROJECTED),
        };
        let ps = &self.presum;
        let box_max = [0, 1, 2].map(|k| ps.box_min[k] + ps.box_size[k]);
        let Some(radius) = held_radius(&view, ps.box_min, box_max) else {
            self.presum.keep_rows("close in");
            return None;
        };
        let edges: Vec<f32> = ps.levels.iter().map(|l| cell_edge(ps.box_size, l.bits, view.ground)).collect();
        let frac = std::env::var("HEAT3D_PRESUM_CELL").ok().and_then(|v| v.parse::<f32>().ok()).unwrap_or(PRESUM_CELL);
        let Some(k) = choose_level(&edges, radius, frac, ps.active) else {
            self.presum.keep_rows("cells too coarse for the sprite");
            return None;
        };
        let Some(w) = split_window(lo, hi, ps.leaf_rows, ps.leaves, ps.total) else {
            self.presum.keep_rows("window inside one time leaf");
            return None;
        };
        let cut: u64 = w.edges.iter().map(|e| e.1 - e.0).sum();
        let cells = ps.levels[k].cells;
        let force = std::env::var("HEAT3D_PRESUM").as_deref() == Ok("on");
        if !force && (cells as f64 + cut as f64) > rows as f64 * COST_SHARE {
            self.presum.keep_rows("rows cost less");
            return None;
        }
        self.presum.active = Some(k);
        self.presum.weights(encoder, &self.queue, k, w.a, w.b);
        if !filters.is_empty() {
            self.presum_pass_bits(encoder, k);
            let keys = self.applied.as_ref().map(|a| a.keys()).unwrap_or_default();
            if self.presum.levels[k].chunk.pass_keys != keys {
                self.presum.keep_rows("filters not on the cells");
                return None;
            }
        }
        let mut plan = vec![crate::packet::PlanEntry { chunk: PRESUM_CHUNK, min_row: 0, max_row: cells, starts: (0..cells).step_by(SAMPLE_BLOCK as usize).collect() }];
        let chunks = &self.chunks;
        plan.extend(edge_plan(&p.plan, |c| chunks.get(c as usize).and_then(|c| c.as_ref()).map(|c| c.start as u64), &w.edges));
        if plan.len() > BIN_SLOTS as usize {
            self.presum.keep_rows("too many plan entries");
            return None;
        }
        self.presum.drew = true;
        self.presum.why = "";
        Some(plan)
    }

    /// The splat's, decay's and merge's pipelines into `format`, made on first use (the direction
    /// field's half-float target where the heat is float32).
    fn heat_pipes_for(&mut self, format: wgpu::TextureFormat) {
        if self.splat.contains_key(&format) {
            return;
        }
        let decay_blend = wgpu::BlendState {
            color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Zero, dst_factor: wgpu::BlendFactor::Src, operation: wgpu::BlendOperation::Add },
            alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Zero, dst_factor: wgpu::BlendFactor::Src, operation: wgpu::BlendOperation::Add },
        };
        self.splat.insert(format, render_pipe(&self.device, &self.m_splat, "vsHeat", "fsHeat", format, Some(ADD), &[], None));
        self.decay.insert(format, render_pipe(&self.device, &self.m_decay, "vsFullscreen", "fsDecay", format, Some(decay_blend), &[], None));
        self.merge.insert(format, render_pipe(&self.device, &self.m_merge, "vsFullscreen", "fsMerge", format, Some(ADD), &[], None));
    }

    /// The splat's bindings for one chunk (`heatEntries`), `blocks` at binding 3. Bindings the
    /// pipeline's shader does not use are left out, as its derived layout has none of them.
    fn heat_group(&self, layout: &wgpu::BindGroupLayout, chunk: usize, offset: u64, blocks: &wgpu::Buffer, bin: bool, lines: bool) -> wgpu::BindGroup {
        let c = self.chunk_ref(chunk).unwrap();
        let depth = &self.depth.as_ref().unwrap().1;
        let sd = &self.struct_depth.as_ref().unwrap().1;
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(offset, HEAT_UNIFORM_BYTES as usize) },
            wgpu::BindGroupEntry { binding: 1, resource: c.positions.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 2, resource: c.times.as_ref().unwrap_or(&self.empty).as_entire_binding() },
            wgpu::BindGroupEntry { binding: 3, resource: blocks.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 4, resource: self.sign_buf.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 5, resource: c.values.as_ref().unwrap_or(&self.empty).as_entire_binding() },
            wgpu::BindGroupEntry { binding: 6, resource: c.pass_bits.as_ref().unwrap_or(&self.empty).as_entire_binding() },
            wgpu::BindGroupEntry { binding: 9, resource: wgpu::BindingResource::TextureView(depth) },
            wgpu::BindGroupEntry { binding: 10, resource: wgpu::BindingResource::TextureView(self.occ.layer(0).unwrap_or(depth)) },
            wgpu::BindGroupEntry { binding: 11, resource: wgpu::BindingResource::TextureView(self.occ.layer(1).unwrap_or(depth)) },
            wgpu::BindGroupEntry { binding: 12, resource: wgpu::BindingResource::TextureView(self.occ.layer(2).unwrap_or(depth)) },
            wgpu::BindGroupEntry { binding: 13, resource: wgpu::BindingResource::TextureView(sd) },
            wgpu::BindGroupEntry { binding: 15, resource: wgpu::BindingResource::TextureView(&self.volume_tex.1) },
        ];
        if !bin {
            entries.push(wgpu::BindGroupEntry { binding: 7, resource: wgpu::BindingResource::TextureView(&self.curve_view) });
            entries.push(wgpu::BindGroupEntry { binding: 8, resource: wgpu::BindingResource::Sampler(&self.sampler) });
            entries.push(wgpu::BindGroupEntry { binding: 16, resource: self.modes.dirs.get(&chunk).unwrap_or(&self.empty).as_entire_binding() });
            if lines {
                entries.push(wgpu::BindGroupEntry { binding: 14, resource: self.modes.lines.get(&chunk).unwrap_or(&self.empty).as_entire_binding() });
            }
        } else {
            let b = self.bin.as_ref().unwrap();
            entries.push(wgpu::BindGroupEntry { binding: 17, resource: b.params.as_entire_binding() });
            entries.push(wgpu::BindGroupEntry { binding: 18, resource: b.bins.as_ref().unwrap().as_entire_binding() });
            entries.push(wgpu::BindGroupEntry { binding: 19, resource: b.list.as_entire_binding() });
        }
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("heat"), layout, entries: &entries })
    }

    /// `writeHeatUniform`, lane for lane.
    #[allow(clippy::too_many_arguments)]
    fn heat_uniform(
        &self,
        p: &Packet,
        chunk: usize,
        min_row: u32,
        max_row: u32,
        weight: f32,
        block_base: u32,
        bin_lanes: Option<[u32; 4]>,
        slots: (i32, i32),
        field: Option<(u32, u32)>,
        has_dirs: bool,
        cut: [f32; CUT_LANES as usize],
    ) -> Vec<u8> {
        let (split_slot, weight_slot) = slots;
        let c = self.chunk_ref(chunk).unwrap();
        let f = p.frame.as_ref().unwrap();
        let mut u = [0f32; HEAT_UNIFORM_BYTES as usize / 4];
        let mut i = [0u32; HEAT_UNIFORM_BYTES as usize / 4];
        let mut ints: Vec<usize> = Vec::new();
        u[..16].copy_from_slice(&crate::clock::eye_view(f));
        let (pass_w, pass_h) = match field {
            Some((w, h)) => (w as f32, h as f32),
            None => (self.heat_w as f32, self.heat_h as f32),
        };
        u[16] = pass_w;
        u[17] = pass_h;
        let tpp = pass_h / (self.height.max(1) as f32);
        let min_px = p.f(F_MIN_PX);
        // Binned line cells: held at the 2.5 pixels a line is never drawn under (their weight has the rest).
        let line_cells = chunk == crate::presum::LINE_SUM_CHUNK as usize && self.line_binned && !self.line_caps_pass;
        // A direction-field cell is many pixels: a sprite under most of one is held at three
        // quarters of a cell (see `writeHeatUniform`).
        u[18] = if field.is_some() { 0.75 } else { min_px.min(1.0).max(min_px * tpp) };
        if line_cells {
            u[18] = u[18].max(2.5);
        }
        u[19] = (p.f(F_MAX_PX) * tpp).max(1.0).max(if line_cells { u[18] } else { 0.0 });
        u[20..23].copy_from_slice(&c.aabb_min);
        u[23] = if p.flag(F_LIFE_ON) { p.f(F_LIFE_FADE) } else { 0.0 };
        u[24..27].copy_from_slice(&c.aabb_size);
        u[27] = p.f(F_TEAM_COUNT).max(1.0);
        u[28] = p.f(F_RADIUS);
        u[29] = p.f(F_PROJ5);
        u[30] = p.f(F_CENTRE);
        u[31] = p.f(F_EDGE);
        u[32] = p.f(F_FALLOFF).max(0.01);
        u[33] = weight;
        u[34] = p.f(F_GROUND_Y);
        u[35] = if p.flag(F_LIFE_ON) { p.f(F_LIFE_NOW) } else { 0.0 };
        u[36] = c.time_min;
        u[37] = c.time_scale;
        u[38] = c.life_scale;
        u[39] = if p.flag(F_LIFE_ON) { p.f(F_LIFE_DEFAULT) } else { 0.0 };
        let use_lifetime = p.flag(F_LIFE_ON) && c.times.is_some();
        let mut flags = 0u32;
        if p.flag(F_PERSPECTIVE) {
            flags |= FLAG_PERSPECTIVE;
        }
        if p.flag(F_GROUND_PROJECTED) {
            flags |= FLAG_GROUND_PROJECTED;
        }
        if p.flag(F_USE_TEAM_SIGN) {
            flags |= FLAG_USE_TEAM_SIGN;
        }
        if use_lifetime {
            flags |= FLAG_USE_LIFETIME;
        }
        if p.flag(F_SMOOTH_RAMP) {
            flags |= FLAG_SMOOTH_RAMP;
        }
        if p.flag(F_USE_CURVE) {
            flags |= FLAG_USE_CURVE;
        }
        if p.flag(F_TEAM_COLORS) {
            flags |= FLAG_TEAM_COLORS;
        }
        if p.flag(F_RATE_ON) {
            flags |= FLAG_RATE;
        }
        if p.flag(F_ZOOM_INVARIANT) && !line_cells {
            flags |= FLAG_CONSERVE;
        }
        if has_dirs {
            flags |= FLAG_HAS_DIRS;
        }
        let mut put = |k: usize, v: u32, ints: &mut Vec<usize>| {
            i[k] = v;
            ints.push(k);
        };
        put(40, min_row, &mut ints);
        put(41, max_row.min(c.rows as u32), &mut ints);
        put(42, SAMPLE_BLOCK.trailing_zeros(), &mut ints);
        put(43, flags, &mut ints);
        let filtered = self.applied.as_ref().is_some_and(|a| !a.filters.is_empty()) && c.pass_bits.is_some() && !c.pass_keys.is_empty();
        put(44, filtered as u32, &mut ints);
        put(45, 0, &mut ints);
        put(46, 0, &mut ints);
        put(47, 0, &mut ints);
        if let Some(l) = bin_lanes {
            put(45, l[0], &mut ints);
            put(46, l[1], &mut ints);
            put(47, l[2], &mut ints);
            put(48, l[3], &mut ints);
        }
        put(56, c.rows as u32, &mut ints);
        put(57, block_base, &mut ints);
        u[58] = p.f(F_CULL_FAR);
        put(59, p.f(F_SPLIT_MODE) as u32 | ((split_slot.max(0) as u32) << 8), &mut ints);
        u[60..63].copy_from_slice(&f[F_CAMERA_POS..F_CAMERA_POS + 3]);
        u[63] = p.f(F_CULL_NEAR);
        u[64] = p.f(F_SPLIT_POSITIVE);
        u[65] = p.f(F_SPLIT_POSITIVE + 1);
        u[66] = p.f(F_SPLIT_NEGATIVE);
        u[67] = p.f(F_SPLIT_NEGATIVE + 1);
        u[68] = if p.flag(F_LEVEL_ON) { p.f(F_OCCLUSION).clamp(0.0, 1.0) } else { 0.0 };
        u[69] = p.f(F_NEAR);
        u[70] = p.f(F_FAR);
        u[71] = if self.heat_w > 0 { self.width as f32 / self.heat_w as f32 } else { 1.0 };
        u[72..76].copy_from_slice(&cut[..4]);
        u[108..116].copy_from_slice(&cut[4..]);
        u[76] = p.f(F_OCCLUDED_EXTRA);
        u[77] = p.f(F_OCCLUSION_FLOOR);
        // How many peeled layers hold structures this frame (`activeLayers`).
        u[78] = self.peel_count(p) as f32;
        u[79] = if p.flag(F_HIDE_BEHIND_GROUND) { 1.0 } else { 0.0 };
        u[80..83].copy_from_slice(&f[F_CAMERA_FORWARD..F_CAMERA_FORWARD + 3]);
        u[83] = if p.flag(F_CULL_PLANAR) { 1.0 } else { 0.0 };
        u[84] = p.f(F_TEAM_NEUTRAL);
        u[85] = p.f(F_TEAM_SLICES).max(1.0);
        u[86] = p.f(F_SPLIT_SCALE);
        u[87] = p.f(F_SPLIT_SCALE + 1);
        // The box line heat's segment starts are quantised to, and playback's playhead and tail
        // (only where this chunk has row times).
        let lb = &self.modes.line_box;
        let trail = p.f(F_LINE_TRAIL_TAIL) > 0.0 && c.times.is_some();
        u[88..91].copy_from_slice(&lb[..3]);
        u[91] = if trail { p.f(F_LINE_TRAIL_NOW) } else { 0.0 };
        u[92..95].copy_from_slice(&lb[3..]);
        u[95] = if trail { p.f(F_LINE_TRAIL_TAIL) } else { 0.0 };
        // Directional heat: the field pass draws discs, the heat pass the wedge.
        let dir = p.flag(F_DIRECTION_ON) && field.is_none();
        u[96] = if dir { p.f(F_DIR_HALF) } else { std::f32::consts::PI };
        u[97] = if dir { p.f(F_DIR_SOFT) } else { 0.0 };
        u[98] = if dir { p.f(F_DIR_NORM) } else { 1.0 };
        u[99] = if field.is_some() { 1.0 } else { 0.0 };
        u[100] = if dir { p.f(F_DIR_CENTROID) } else { 0.0 };
        u[101] = if weight_slot >= 0 { weight_slot as f32 } else { -1.0 };
        // A cell's weight is its rows (a line cell's its length on screen), unscaled, or by value the sum
        // of its rows' values (scaled as theirs).
        u[102] = if (chunk == crate::presum::PRESUM_CHUNK as usize && self.value_cols.1.is_empty()) || line_cells { 1.0 } else { p.f(F_WEIGHT_SCALE) };
        u[103] = p.f(F_PALETTE);
        // A cell of the sums makes its bin cell dense (`binCfg`): folded from the sums, not as a sparse row.
        u[104] = if chunk == crate::presum::PRESUM_CHUNK as usize || line_cells { 1.0 } else { 0.0 };
        // The binned line cells' caps, drawn after the fold as discs (`vsLineSum`).
        u[106] = if self.line_caps_pass { 1.0 } else { 0.0 };
        for k in ints {
            u[k] = f32::from_bits(i[k]);
        }
        bytemuck::cast_slice(&u).to_vec()
    }

    /// `buildPassBits`: each drawn chunk's filters folded into one bit a row, where they changed.
    /// The block table holds `blocks` starts: grown (to the next power of two, so a load that grows does not
    /// make it again every frame) where it is smaller. Bind groups are made per frame, so none holds the old one.
    fn ensure_block_capacity(&mut self, blocks: usize) {
        let need = (blocks.max(1) as u64 * 4).next_power_of_two();
        if self.block_buf.size() >= need {
            return;
        }
        let limits = self.device.limits();
        let cap = (limits.max_storage_buffer_binding_size as u64).min(limits.max_buffer_size);
        let size = need.min(cap.max(self.block_buf.size()));
        crate::note(&format!("viewport: block table grows to {} blocks ({} KB)", size / 4, size >> 10));
        self.block_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("block starts"),
            size,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
    }

    fn build_pass_bits(&mut self, encoder: &mut wgpu::CommandEncoder, plan: &[crate::packet::PlanEntry]) {
        let Some(applied) = self.applied.clone() else { return };
        if applied.filters.is_empty() {
            return;
        }
        let keys = applied.keys();
        let mut stale: Vec<usize> = Vec::new();
        for e in plan {
            let c = e.chunk as usize;
            if let Some(Some(ch)) = self.chunks.get(c) {
                if ch.pass_keys != keys && !stale.contains(&c) {
                    stale.push(c);
                }
            }
        }
        if stale.is_empty() {
            return;
        }
        // Slot 2k: filter k ANDed in; slot 2k + 1: filter k written, the chunk's first.
        let mut params_off = Vec::new();
        for k in 0..applied.filters.len() as u32 {
            let and = self.ring.push(bytemuck::cast_slice(&[k, 0, 0, 0]), 256);
            let first = self.ring.push(bytemuck::cast_slice(&[k, 1, 0, 0]), 256);
            params_off.push((and, first));
        }
        let layout = self.filter_pass.get_bind_group_layout(0);
        let mut work: Vec<(wgpu::BindGroup, u32)> = Vec::new();
        for c in stale {
            let rows = self.chunks[c].as_ref().unwrap().rows;
            let row_words = rows.div_ceil(32);
            if !crate::groups_fit(&self.device, "filter pass", (row_words as u32).div_ceil(64)) {
                continue;
            }
            if self.chunks[c].as_ref().unwrap().pass_bits.is_none() {
                let b = self.device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("pass bits"),
                    size: (row_words * 4).max(4) as u64,
                    usage: wgpu::BufferUsages::STORAGE,
                    mapped_at_creation: false,
                });
                self.gpu_bytes += b.size();
                self.chunks[c].as_mut().unwrap().pass_bits = Some(b);
            }
            let ch = self.chunks[c].as_ref().unwrap();
            let mut dispatched = 0;
            for (k, flt) in applied.filters.iter().enumerate() {
                let Some(col) = ch.columns.get(&flt.column) else { continue };
                let off = if dispatched == 0 { params_off[k].1 } else { params_off[k].0 };
                let g = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("filter pass"),
                    layout: &layout,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, 16) },
                        wgpu::BindGroupEntry { binding: 1, resource: col.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 2, resource: self.filter_table.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 3, resource: ch.pass_bits.as_ref().unwrap().as_entire_binding() },
                    ],
                });
                work.push((g, (row_words as u32).div_ceil(64)));
                dispatched += 1;
            }
            let full = dispatched == applied.filters.len();
            self.chunks[c].as_mut().unwrap().pass_keys = if full { keys.clone() } else { Vec::new() };
        }
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("filter pass"), timestamp_writes: None });
        pass.set_pipeline(&self.filter_pass);
        for (g, n) in &work {
            pass.set_bind_group(0, g, &[]);
            pass.dispatch_workgroups(*n, 1, 1);
        }
    }

    /// The filters into the pass bits of the sums' level `k` (`build_pass_bits` for its cells): each
    /// cell's lane is the filters' column, which every row of the cell shares, so a cell passes
    /// exactly where its rows do.
    fn presum_pass_bits(&mut self, encoder: &mut wgpu::CommandEncoder, k: usize) {
        let Some(applied) = self.applied.clone() else { return };
        let keys = applied.keys();
        let ch = &self.presum.levels[k].chunk;
        if applied.filters.is_empty() || ch.pass_keys == keys {
            return;
        }
        let row_words = ch.rows.div_ceil(32);
        if !crate::groups_fit(&self.device, "filter pass", (row_words as u32).div_ceil(64)) {
            return;
        }
        if ch.pass_bits.is_none() {
            let b = self.device.create_buffer(&wgpu::BufferDescriptor { label: Some("presum pass bits"), size: (row_words * 4).max(4) as u64, usage: wgpu::BufferUsages::STORAGE, mapped_at_creation: false });
            self.presum.levels[k].chunk.pass_bits = Some(b);
        }
        let layout = self.filter_pass.get_bind_group_layout(0);
        let mut work = Vec::new();
        let ch = &self.presum.levels[k].chunk;
        for (j, flt) in applied.filters.iter().enumerate() {
            let Some(col) = ch.columns.get(&flt.column) else { return };
            let off = self.ring.push(bytemuck::cast_slice(&[j as u32, (j == 0) as u32, 0, 0]), 256);
            work.push(self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("presum filter pass"),
                layout: &layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, 16) },
                    wgpu::BindGroupEntry { binding: 1, resource: col.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 2, resource: self.filter_table.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 3, resource: ch.pass_bits.as_ref().unwrap().as_entire_binding() },
                ],
            }));
        }
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("presum filter pass"), timestamp_writes: None });
        pass.set_pipeline(&self.filter_pass);
        for g in &work {
            pass.set_bind_group(0, g, &[]);
            pass.dispatch_workgroups((row_words as u32).div_ceil(64), 1, 1);
        }
        drop(pass);
        self.presum.levels[k].chunk.pass_keys = keys;
    }

    /// `binFrame`: binned where that matches the splat, else None.
    fn bin_frame(&self, p: &Packet, lines: bool, weight: f32) -> Option<BinFrame> {
        let bin = self.bin.as_ref()?;
        if std::env::var("HEAT3D_VIEWPORT_BIN").as_deref() == Ok("off") {
            return None;
        }
        if lines || p.flag(F_RATE_ON) || p.flag(F_DIRECTION_ON) || p.plan.len() > BIN_SLOTS as usize {
            return None;
        }
        if p.f(F_SPRITE_TEXELS) > BIN_TYPICAL_MAX {
            return None;
        }
        let tpp = self.heat_h as f32 / self.height.max(1) as f32;
        let min_px = p.f(F_MIN_PX);
        let min_r = min_px.min(1.0).max(min_px * tpp);
        let max_r = (p.f(F_MAX_PX) * tpp).max(1.0);
        let mut uniform_radius = 0.0;
        if !p.flag(F_PERSPECTIVE) {
            uniform_radius = (p.f(F_RADIUS) * p.f(F_PROJ5) * self.heat_h as f32 * 0.5).max(min_r).min(max_r);
            if uniform_radius > BIN_RMAX as f32 {
                return None;
            }
        }
        if std::env::var("HEAT3D_VIEWPORT_BIN").as_deref() != Ok("on") {
            let rows: u64 = p.plan.iter().map(|e| e.starts.len() as u64 * SAMPLE_BLOCK as u64).sum();
            if (rows as f64) < self.heat_w as f64 * self.heat_h as f64 * BIN_MIN_ROWS_PER_TEXEL {
                return None;
            }
        }
        let f = BinFrame {
            width: self.heat_w,
            height: self.heat_h,
            perspective: p.flag(F_PERSPECTIVE),
            uniform_radius,
            signed: p.flag(F_USE_TEAM_SIGN) || p.flag(F_SIGNED) || p.f(F_MODE) as u32 == 1,
            team: p.flag(F_TEAM_COLORS),
            weight,
            centre: p.f(F_CENTRE),
            edge: p.f(F_EDGE),
            falloff: p.f(F_FALLOFF).max(0.01),
            ramp_flags: if p.flag(F_USE_CURVE) { FLAG_USE_CURVE } else { 0 } | if p.flag(F_SMOOTH_RAMP) { FLAG_SMOOTH_RAMP } else { 0 },
            curve_dirty: self.curve_dirty,
            occlusion: None,
            line_kernel: None,
        };
        // The occlusion the splat's uniforms carry (`heat_uniform`): rows across its edges binned with their depth.
        let dim = if p.flag(F_LEVEL_ON) { p.f(F_OCCLUSION).clamp(0.0, 1.0) } else { 0.0 };
        let cut = p.flag(F_HIDE_BEHIND_GROUND);
        let mut f = f;
        if dim > 0.0 || cut {
            f.occlusion = Some(BinOcclusion {
                dim,
                extra: p.f(F_OCCLUDED_EXTRA),
                floor: p.f(F_OCCLUSION_FLOOR),
                layers: self.peel_count(p) as f32,
                cut,
                depth_scale: if self.heat_w > 0 { self.width as f32 / self.heat_w as f32 } else { 1.0 },
            });
        }
        // `fits`: within one binding and the room the card's account leaves it.
        let _ = bin;
        self.bin_fits(&f).then_some(f)
    }

    /// `bin_fits` for this frame's grid, against the card's limits and the heat's room on the account.
    fn bin_fits(&self, f: &BinFrame) -> bool {
        let cells = (f.width + 2 * BIN_APRON) as f64 * (f.height + 2 * BIN_APRON) as f64;
        let limits = self.device.limits();
        let binding = (limits.max_storage_buffer_binding_size as f64).min(limits.max_buffer_size as f64);
        bin_fits(cells, bin_cell_bytes(f), self.heat_room(self.bin_grid_bytes()), binding)
    }

    /// Card bytes the binning grid holds now: its sums, its textures, tiles and coarse cells.
    fn bin_grid_bytes(&self) -> u64 {
        self.bin.as_ref().map_or(0, |b| {
            b.bins.as_ref().map_or(0, |x| x.size())
                + b.grid.as_ref().map_or(0, |g| g.w as u64 * g.h as u64 * BIN_GRID_TEXEL_BYTES + g.tiles.size() + g.reach.size() + g.coarse.size())
        })
    }

    /// Card bytes the heat's own buffers hold beside the rows: the binning grid and its list, the pre-summed cells of
    /// points and lines, the bars' list and meter. In the snapshot (`heatBytes`); the page counts them on the card's account with the rows
    /// (`App.tsx`), so every other part's room (`cardRoomBeside`) sees them.
    pub fn heat_bytes(&self) -> u64 {
        self.bin_grid_bytes() + self.bin.as_ref().map_or(0, |b| b.list.size()) + self.presum.held + self.line_presum.held + self.world_heat.bars_bytes()
    }

    /// The pre-summed cells' room (`Presum::step`), for sums that hold `mine` bytes now: half of what the card's account
    /// leaves the heat (the other half for the world grid and the binning grid), and whether that is the account's (the
    /// page sent a budget). Before a budget, half of what the rows leave, and `PRESUM_BYTES` caps the sums.
    fn sums_room(&self, mine: u64) -> (u64, bool) {
        match self.heat_room(mine) {
            Some(r) => (r / 2, true),
            None => (self.card_budget.saturating_sub(self.gpu_bytes + self.modes.bytes) / 2, false),
        }
    }

    /// The room for the units' last store held while the next comes (`tracks::hold_fits`): the page's budget less the
    /// rows `rows` bytes (the next load's planned rows, within the budget; the rows here when a store is begun over
    /// another), the world grid and the heat's buffers. None before the page sent a budget.
    pub fn hold_room(&self, rows: u64) -> Option<u64> {
        if self.card_budget == u64::MAX {
            return None;
        }
        Some(self.card_budget.saturating_sub(rows.min(self.card_budget) + self.world_heat.bytes() + self.heat_bytes()))
    }

    /// What the card's account leaves the heat's part that holds `mine` bytes now: the page's budget for this viewport
    /// (`Msg::Budget`: the card's room for this program less the headroom, the level and the figures) less the rows, the
    /// world grid, the units' tracks and the heat's other parts. The rows come first: the heat takes what they leave.
    /// None before the page sent a budget.
    pub fn heat_room(&self, mine: u64) -> Option<u64> {
        if self.card_budget == u64::MAX {
            return None;
        }
        let held = self.gpu_bytes + self.modes.bytes + self.world_heat.bytes() + self.tracks.bytes() + self.heat_bytes();
        Some(self.card_budget.saturating_sub(held.saturating_sub(mine)))
    }

    /// `GpuHeatBin.begin`: grid, parameters, kernel table, list capacities; returns each entry's list base.
    fn bin_begin(&mut self, encoder: &mut wgpu::CommandEncoder, f: &BinFrame, slots: &[u32]) -> Vec<u32> {
        let channels = channels_for(f);
        let slot_words = slot_words_for(f);
        let gw = f.width + 2 * BIN_APRON;
        let gh = f.height + 2 * BIN_APRON;
        let device = self.device.clone();
        let b = self.bin.as_mut().unwrap();
        let bin_bytes = gw as u64 * gh as u64 * bin_cell_bytes(f);
        if b.bins.as_ref().is_none_or(|x| x.size() < bin_bytes) {
            b.bins = Some(device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("heat bins"),
                size: align(bin_bytes, 256),
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }));
        }
        if b.grid.as_ref().is_none_or(|g| g.w != gw || g.h != gh) {
            let usage = wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::TEXTURE_BINDING;
            let (sums, sums_view) = tex2d(&device, "heat bin sums", gw, gh, wgpu::TextureFormat::Rgba32Float, usage);
            let (radii, radii_view) = tex2d(&device, "heat bin radii", gw, gh, wgpu::TextureFormat::Rgba32Float, usage);
            let (edge_sums, edge_sums_view) = tex2d(&device, "heat bin edge sums", gw, gh, wgpu::TextureFormat::Rgba32Float, usage);
            let (edge_radii, edge_radii_view) = tex2d(&device, "heat bin edge radii", gw, gh, wgpu::TextureFormat::Rgba32Float, usage);
            // A tile's reach, then its blocks' (`tileWords`).
            let tile_bytes = ((gw.div_ceil(BIN_TILE) * gh.div_ceil(BIN_TILE) * (1 + (BIN_TILE / BIN_BLOCK).pow(2)) * 4) as u64).max(16);
            let mk =
                |label: &str| device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size: tile_bytes, usage: wgpu::BufferUsages::STORAGE, mapped_at_creation: false });
            b.grid = Some(BinGrid {
                sums_view,
                radii_view,
                edge_sums_view,
                edge_radii_view,
                tiles: mk("heat bin tiles"),
                reach: mk("heat bin reach"),
                coarse: device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("heat bin coarse cells"),
                    size: (gw.div_ceil(BIN_TILE) as u64 * gh.div_ceil(BIN_TILE) as u64 * ((BIN_TILE / 2).pow(2) + (BIN_TILE / 4).pow(2)) as u64 * BIN_COARSE_FLOATS as u64 * 4).max(16),
                    usage: wgpu::BufferUsages::STORAGE,
                    mapped_at_creation: false,
                }),
                w: gw,
                h: gh,
                _textures: [sums, radii, edge_sums, edge_radii],
            });
        }
        let plane = gw * gh * 2;
        let count_at = plane * channels;
        let slot_at = count_at + gw * gh;
        let mut next = 3;
        let ch_r = if f.perspective {
            next += 1;
            next - 1
        } else {
            0
        };
        let ch_a = if f.perspective && f.signed {
            next += 1;
            next - 1
        } else {
            0
        };
        let ch_t = if f.team { next } else { 0 };
        let flags = if f.perspective { BIN_FLAG_RADIUS } else { 0 } | if ch_a != 0 { BIN_FLAG_ABS } else { 0 } | if f.team { BIN_FLAG_TEAM } else { 0 };
        let mut w = [0u32; BIN_PARAM_BYTES / 4];
        w[..8].copy_from_slice(&[gw, gh, BIN_APRON, flags, plane, ch_r, ch_a, ch_t]);
        for (k, v) in [BIN_SCALE_W, BIN_SCALE_R, f.uniform_radius.min(BIN_RMAX as f32), f.weight].iter().enumerate() {
            w[8 + k] = v.to_bits();
        }
        w[12..16].copy_from_slice(&[gw.div_ceil(BIN_TILE), gh.div_ceil(BIN_TILE), f.width, f.height]);
        w[16..20].copy_from_slice(&[count_at, slot_at, BIN_SPARSE, slot_words]);
        for (k, v) in [f.centre, f.edge, f.falloff, f.ramp_flags as f32].iter().enumerate() {
            w[20 + k] = v.to_bits();
        }
        // The rows across a depth edge: their planes after the sparse slots, then their depths (`begin`).
        let cells = gw * gh;
        let edge_at = slot_at + cells * BIN_SPARSE * slot_words;
        let edge_depth_at = edge_at + plane * channels;
        let o = f.occlusion;
        w[24..28].copy_from_slice(&[edge_at, edge_depth_at, o.is_some() as u32, 0]);
        // The fold's coarse cells (`FOLD_COARSE_RATIO`); HEAT3D_FOLD_RATIO=0 folds every cell on its own.
        let ratio = std::env::var("HEAT3D_FOLD_RATIO").ok().and_then(|v| v.parse::<f32>().ok()).unwrap_or(BIN_FOLD_COARSE_RATIO);
        // The line sums' sprite is constant on rings: no curvature to take the rows' spread through.
        let ratio = if f.line_kernel.is_some() { -ratio.abs() } else { ratio };
        let occ = o.map(|o| [o.dim, o.extra, o.floor, o.layers, if o.cut { 1.0 } else { 0.0 }, o.depth_scale, ratio]).unwrap_or([0.0, 0.0, 0.0, 0.0, 0.0, 1.0, ratio]);
        for (k, v) in occ.iter().enumerate() {
            w[28 + k] = v.to_bits();
        }
        self.queue.write_buffer(&b.params, 0, bytemuck::cast_slice(&w));

        // The list: counters zeroed, sized by the rows frames asked to list (not every row of the plan),
        // each entry room for its share; a need past the card's limits holds every row in rounds (`begin`).
        let max_rows = list_max_rows(&device.limits());
        b.read_list(max_rows);
        let total: u64 = slots.iter().map(|&n| n as u64).sum();
        let rows = list_capacity(total, b.list_need, max_rows);
        let rooms = if b.list_need >= max_rows { slots.iter().map(|&n| n.min(rows)).collect() } else { list_rooms(slots, rows) };
        if rows > b.list_rows {
            crate::note(&format!("viewport: heat list grows to {rows} rows ({} MB; the card allows {max_rows})", (rows as u64 * 4) >> 20));
            b.list = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("heat bin list"),
                size: (BIN_LIST_HEAD + rows) as u64 * 4,
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            });
            b.list_rows = rows;
        }
        let (bases, rounds) = list_rounds(&rooms, b.list_rows);
        b.rounds = rounds;
        let mut head = vec![0u32; BIN_LIST_HEAD as usize];
        for (i, &n) in rooms.iter().enumerate().take(BIN_SLOTS as usize) {
            head[BIN_SLOTS as usize + i] = n.min(b.list_rows);
        }
        self.queue.write_buffer(&b.list, 0, bytemuck::cast_slice(&head));
        encoder.clear_buffer(b.bins.as_ref().unwrap(), 0, Some(slot_at as u64 * 4));
        if o.is_some() {
            encoder.clear_buffer(b.bins.as_ref().unwrap(), edge_at as u64 * 4, Some((plane * channels + cells) as u64 * 4));
        }

        if let Some((key, table)) = f.line_kernel.as_ref() {
            // The line sums' sprite as the fold's kernel: the same table, from its rings.
            let lut_key = format!("line|{key}");
            if lut_key != b.lut_key {
                b.lut_key = lut_key;
                if b.lut_line.is_none() {
                    let m = module(&device, "line sums kernel", &lut_line_wgsl());
                    b.lut_line = Some(compute(&device, &m, "csLut"));
                }
                let pipe = b.lut_line.as_ref().unwrap();
                let g = device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("line sums kernel"),
                    layout: &pipe.get_bind_group_layout(0),
                    entries: &[wgpu::BindGroupEntry { binding: 1, resource: b.lut_buf.as_entire_binding() }, wgpu::BindGroupEntry { binding: 4, resource: table.as_entire_binding() }],
                });
                let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("line sums kernel"), timestamp_writes: None });
                pass.set_pipeline(pipe);
                pass.set_bind_group(0, &g, &[]);
                pass.dispatch_workgroups((BIN_LUT_LEVELS * BIN_LUT_SIDE * BIN_LUT_SIDE).div_ceil(64), 1, 1);
            }
            return bases;
        }
        let lut_key = format!("{}|{}|{}|{}", f.centre, f.edge, f.falloff, f.ramp_flags);
        if lut_key != b.lut_key || (f.curve_dirty && f.ramp_flags & FLAG_USE_CURVE != 0) {
            b.lut_key = lut_key;
            self.queue.write_buffer(&b.lut_params, 0, bytemuck::cast_slice(&[f.centre, f.edge, f.falloff, f.ramp_flags as f32]));
            let g = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("heat bin kernel"),
                layout: &b.lut.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: b.lut_params.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 1, resource: b.lut_buf.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&self.curve_view) },
                    wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                ],
            });
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("heat bin kernel"), timestamp_writes: None });
            pass.set_pipeline(&b.lut);
            pass.set_bind_group(0, &g, &[]);
            pass.dispatch_workgroups((BIN_LUT_LEVELS * BIN_LUT_SIDE * BIN_LUT_SIDE).div_ceil(64), 1, 1);
        }
        self.curve_dirty = false;
        bases
    }

    /// `binHeat`: bin every plan entry, resolve, then fold and splat the listed rows into `target`.
    fn bin_heat(&mut self, encoder: &mut wgpu::CommandEncoder, plan: &[crate::packet::PlanEntry], f: &BinFrame, target: &wgpu::TextureView, offsets: &[Option<u64>], sprites: &[u32]) {
        let format = self.heat_format;
        let line_rings = f.line_kernel.as_ref().map(|k| k.1.clone());
        if line_rings.is_some() && !self.bin.as_ref().unwrap().fold_line.contains_key(&format) {
            let m = module(&self.device, "heat bin fold (line sums)", &fold_line_wgsl());
            let pipe = render_pipe(&self.device, &m, "vsFold", "fsFold", format, Some(ADD), &[], None);
            self.bin.as_mut().unwrap().fold_line.insert(format, pipe);
        }
        let b = self.bin.as_ref().unwrap();
        let bin_layout = b.bin.get_bind_group_layout(0);
        let list_pipe = b.list_pipe[&format].clone();
        let list_layout = list_pipe.get_bind_group_layout(0);
        let bin_groups: Vec<Option<wgpu::BindGroup>> =
            plan.iter().zip(offsets).map(|(e, o)| o.map(|off| self.heat_group(&bin_layout, e.chunk as usize, off, &self.block_buf, true, false))).collect();
        let list_groups: Vec<Option<wgpu::BindGroup>> =
            plan.iter().zip(offsets).map(|(e, o)| o.map(|off| self.heat_group(&list_layout, e.chunk as usize, off, &b.list, false, false))).collect();
        let grid = b.grid.as_ref().unwrap();
        let bins = b.bins.as_ref().unwrap();
        let d = &self.device;
        let resolve_g = d.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("heat bin resolve"),
            layout: &b.resolve.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: b.params.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: bins.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: grid.tiles.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&grid.sums_view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&grid.radii_view) },
                wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::TextureView(&grid.edge_sums_view) },
                wgpu::BindGroupEntry { binding: 7, resource: wgpu::BindingResource::TextureView(&grid.edge_radii_view) },
                wgpu::BindGroupEntry { binding: 8, resource: grid.coarse.as_entire_binding() },
            ],
        });
        let dilate_g = d.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("heat bin reach"),
            layout: &b.dilate.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: b.params.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: grid.tiles.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: grid.reach.as_entire_binding() },
            ],
        });
        let args_g = d.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("heat bin draws"),
            layout: &b.args_pipe.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &b.list, offset: 0, size: NonZeroU64::new(BIN_LIST_HEAD as u64 * 4) }),
                },
                wgpu::BindGroupEntry { binding: 6, resource: b.args.as_entire_binding() },
            ],
        });
        let fold_pipe = if line_rings.is_some() { &b.fold_line[&format] } else { &b.fold[&format] };
        let depth = &self.depth.as_ref().unwrap().1;
        let sd = &self.struct_depth.as_ref().unwrap().1;
        let mut fold_entries = vec![
                wgpu::BindGroupEntry { binding: 0, resource: b.params.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&grid.sums_view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&grid.radii_view) },
                wgpu::BindGroupEntry { binding: 3, resource: grid.reach.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: b.lut_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 7, resource: bins.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 8, resource: wgpu::BindingResource::TextureView(&self.curve_view) },
                wgpu::BindGroupEntry { binding: 9, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 10, resource: wgpu::BindingResource::TextureView(&grid.edge_sums_view) },
                wgpu::BindGroupEntry { binding: 11, resource: wgpu::BindingResource::TextureView(&grid.edge_radii_view) },
                // The scene's depths, as the splat binds them (`heat_group`).
                wgpu::BindGroupEntry { binding: 12, resource: wgpu::BindingResource::TextureView(depth) },
                wgpu::BindGroupEntry { binding: 13, resource: wgpu::BindingResource::TextureView(sd) },
                wgpu::BindGroupEntry { binding: 14, resource: wgpu::BindingResource::TextureView(self.occ.layer(0).unwrap_or(depth)) },
                wgpu::BindGroupEntry { binding: 15, resource: wgpu::BindingResource::TextureView(self.occ.layer(1).unwrap_or(depth)) },
                wgpu::BindGroupEntry { binding: 16, resource: wgpu::BindingResource::TextureView(self.occ.layer(2).unwrap_or(depth)) },
                wgpu::BindGroupEntry { binding: 17, resource: grid.coarse.as_entire_binding() },
        ];
        if let Some(rings) = line_rings.as_ref() {
            // The sprite table in place of the ramp (its curve unused).
            fold_entries.retain(|e| e.binding != 8 && e.binding != 9);
            fold_entries.push(wgpu::BindGroupEntry { binding: 18, resource: rings.as_entire_binding() });
        }
        let fold_g = d.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("heat fold"), layout: &fold_pipe.get_bind_group_layout(0), entries: &fold_entries });
        self.prof.cpu("heat.groups");
        fn into<'a>(encoder: &'a mut wgpu::CommandEncoder, target: &wgpu::TextureView) -> wgpu::RenderPass<'a> {
            encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("heat fold"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: target,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            })
        }
        // In rounds whose listed rows all fit the list (`binHeat`): a round's rows binned, then its
        // listed ones splatted, before the next round is binned into the same list.
        let rounds = if b.rounds.is_empty() { vec![(0..plan.len()).collect::<Vec<_>>()] } else { b.rounds.clone() };
        for (r, round) in rounds.iter().enumerate() {
            let last = r + 1 == rounds.len();
            {
                let mut c = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("heat bin"), timestamp_writes: None });
                c.set_pipeline(&b.bin);
                for &i in round {
                    if let Some(g) = &bin_groups[i] {
                        c.set_bind_group(0, g, &[]);
                        let groups = sprites[i].div_ceil(256);
                        let x = groups.min(32768);
                        c.dispatch_workgroups(x, groups.div_ceil(x), 1);
                    }
                }
                c.set_pipeline(&b.args_pipe);
                c.set_bind_group(0, &args_g, &[]);
                c.dispatch_workgroups(1, 1, 1);
            }
            self.prof.mark(encoder, "bin");
            if last {
                let mut c = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("heat bin resolve"), timestamp_writes: None });
                let tw = grid.w.div_ceil(BIN_TILE);
                let th = grid.h.div_ceil(BIN_TILE);
                c.set_pipeline(&b.resolve);
                c.set_bind_group(0, &resolve_g, &[]);
                c.dispatch_workgroups(tw, th, 1);
                c.set_pipeline(&b.dilate);
                c.set_bind_group(0, &dilate_g, &[]);
                c.dispatch_workgroups(tw.div_ceil(8), th.div_ceil(8), 1);
                drop(c);
                self.prof.mark(encoder, "resolve");
                self.prof.copy_list(encoder, &b.list);
                b.copy_list_counts(encoder);
            }
            let mut pass = into(encoder, target);
            if last {
                pass.set_pipeline(fold_pipe);
                pass.set_bind_group(0, &fold_g, &[]);
                pass.draw(0..3, 0..1);
                if self.prof.on() {
                    // Profiled: the fold and the listed rows timed apart.
                    drop(pass);
                    self.prof.mark(encoder, "fold");
                    pass = into(encoder, target);
                }
            }
            pass.set_pipeline(&list_pipe);
            for &i in round {
                if let Some(g) = &list_groups[i] {
                    pass.set_bind_group(0, g, &[]);
                    pass.draw_indirect(&b.args, i as u64 * 16);
                }
            }
            drop(pass);
        }
        self.prof.mark(encoder, "list");
        self.prof.cpu("heat.encode");
    }

    /// `mergeHeat`: acc = acc * (1 - a) + scratch * a.
    fn merge_heat(&mut self, encoder: &mut wgpu::CommandEncoder, alpha: f32, view: &wgpu::TextureView, scratch: &wgpu::TextureView, format: wgpu::TextureFormat) {
        let d_off = self.ring.push(bytemuck::cast_slice(&[1.0 - alpha, 0.0, 0.0, 0.0]), 256);
        let m_off = self.ring.push(bytemuck::cast_slice(&[alpha, 0.0, 0.0, 0.0]), 256);
        let decay = &self.decay[&format];
        let merge = &self.merge[&format];
        let dg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("decay"),
            layout: &decay.get_bind_group_layout(0),
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(d_off, 16) }],
        });
        let mg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("merge"),
            layout: &merge.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(m_off, 16) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(scratch) },
            ],
        });
        for (pipe, g, label) in [(decay, &dg, "heat decay"), (merge, &mg, "heat merge")] {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some(label),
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
            pass.set_bind_group(0, g, &[]);
            pass.draw(0..3, 0..1);
        }
    }

    fn composite_uniform(&self, p: &Packet) -> [f32; COMPOSITE_UNIFORM_BYTES as usize / 4] {
        // `composite`.
        let mut u = [0f32; COMPOSITE_UNIFORM_BYTES as usize / 4];
        // Over a paint, a cloud or bars, coloured as their field was folded (world_heat.rs `Look`).
        let world = self.world_heat.shown() && p.world.as_ref().is_some_and(|w| !w.release) && p.f(F_MODE) as u32 != 4;
        let look = if world { self.world_heat.look(p) } else { world_heat::Look::of(p) };
        let signed = look.signed;
        u[0] = 1.0 / look.gain.max(1e-9);
        u[1] = p.f(F_SATURATION);
        u[2] = if signed { 1.0 } else { 0.0 };
        u[3] = p.f(F_RESPONSE);
        u[4] = p.f(F_FLOOR);
        // Depth of field: a largest blur of 0 switches the gather off in the shader.
        u[5] = p.f(F_DOF_BLUR);
        u[6] = p.f(F_DOF_FOCUS);
        u[7] = p.f(F_DOF_APERTURE);
        u[8] = p.f(F_NEAR);
        u[9] = p.f(F_FAR);
        u[10] = 1.0 / self.width.max(1) as f32;
        u[11] = 1.0 / self.height.max(1) as f32;
        u[12] = if p.flag(F_PERSPECTIVE) { 1.0 } else { 0.0 };
        u[13] = if look.teams { 1.0 } else { 0.0 };
        u[14] = p.f(F_TEAM_BOOST);
        // The rate map's (render/rateMap.ts): composite-only, so moving them never restarts the accumulation.
        u[15] = if p.flag(F_RATE_ON) && (look.rate || !world) { 1.0 } else { 0.0 };
        u[16] = p.f(F_RATE_OVERALL);
        u[17] = p.f(F_RATE_PRIOR);
        u[18] = p.f(F_RATE_MIN);
        u[19] = p.f(F_RATE_SPAN);
        u
    }

    fn composite_group(&mut self, p: &Packet, pipe: &wgpu::RenderPipeline) -> wgpu::BindGroup {
        let u = self.composite_uniform(p);
        let off = self.ring.push(bytemuck::cast_slice(&u), 256);
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("composite"),
            layout: &pipe.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: self.ring.binding(off, COMPOSITE_UNIFORM_BYTES as usize) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&self.scene.as_ref().unwrap().1) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&self.heat().view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&self.lut_view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&self.depth.as_ref().unwrap().1) },
            ],
        })
    }

    /// The picture into `out`, at the canvas's place in it; the rest of `out` the scene's colour.
    /// The direction field's arrows and streamlines over the heat, for one packet.
    fn field_groups(&mut self, p: &Packet) -> crate::heatmodes::FieldGroups {
        if p.f(F_MODE) as u32 != 4 {
            self.modes.field_groups(
                &self.device,
                &self.queue,
                &self.sampler,
                p.f(F_DIR_FIELD) as u32,
                1.0 / p.f(F_HEAT_GAIN).max(1e-9),
                p.f(F_SATURATION),
                p.f(F_DIR_TIME),
                (self.width, self.height),
            )
        } else {
            Default::default()
        }
    }

    fn composite_into(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, out: &wgpu::TextureView, out_size: (u32, u32), _capture: bool) {
        if let Some(frame) = self.post_frame.clone() {
            self.composite_post(encoder, p, out, out_size, &frame);
            return;
        }
        let pipe = self.composite.clone();
        let g = self.composite_group(p, &pipe);
        let top = self.top_group(p);
        let origin = (p.f(F_VIEW_X).max(0.0), p.f(F_VIEW_Y).max(0.0));
        let ov = self.overlay_groups(p, false, origin);
        let cloud = self.world_heat.cloud_group(&self.device, &self.sampler, &mut self.ring);
        let field = self.field_groups(p);
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("composite"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: out,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color { r: SCENE_CLEAR[0], g: SCENE_CLEAR[1], b: SCENE_CLEAR[2], a: 1.0 }), store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        let x = p.f(F_VIEW_X).max(0.0);
        let y = p.f(F_VIEW_Y).max(0.0);
        let w = (self.width as f32).min(out_size.0 as f32 - x);
        let h = (self.height as f32).min(out_size.1 as f32 - y);
        if w >= 1.0 && h >= 1.0 {
            // The canvas's own size: a viewport clipped by the window's edge would squash the picture.
            pass.set_viewport(x, y, self.width as f32, self.height as f32, 0.0, 1.0);
            pass.set_scissor_rect(x as u32, y as u32, w as u32, h as u32);
            pass.set_pipeline(&pipe);
            pass.set_bind_group(0, &g, &[]);
            pass.draw(0..3, 0..1);
            // The cloud of volume heat over the picture (`drawCloud`), under the lines and marks.
            if let Some((cp, cg)) = &cloud {
                pass.set_pipeline(cp);
                pass.set_bind_group(0, cg, &[]);
                pass.draw(0..3, 0..1);
            }
            field.draw(&mut pass);
            self.draw_over(&mut pass, p, &top, &ov);
        }
    }

    /// With the tactical display on: the composite (and everything drawn over it) into the post pass's
    /// own texture at the canvas's size, then the glow and the final pass into `out` at the canvas's
    /// place (`webgpu/renderer.ts` `runPass(postSrc)` + `GpuPost.run`).
    fn composite_post(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet, out: &wgpu::TextureView, out_size: (u32, u32), frame: &crate::packet::PostFrame) {
        let (w, h) = (self.width, self.height);
        let format = self.out_format;
        let src = self.post.get_or_insert_with(|| crate::post::Post::new(&self.device, format)).src_view(&self.device, w, h, frame.quality);
        let pipe = self.composite.clone();
        let g = self.composite_group(p, &pipe);
        let top = self.top_group(p);
        let ov = self.overlay_groups(p, false, (0.0, 0.0));
        let cloud = self.world_heat.cloud_group(&self.device, &self.sampler, &mut self.ring);
        let field = self.field_groups(p);
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("composite"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &src,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::BLACK), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&pipe);
            pass.set_bind_group(0, &g, &[]);
            pass.draw(0..3, 0..1);
            if let Some((cp, cg)) = &cloud {
                pass.set_pipeline(cp);
                pass.set_bind_group(0, cg, &[]);
                pass.draw(0..3, 0..1);
            }
            field.draw(&mut pass);
            self.draw_over(&mut pass, p, &top, &ov);
        }
        let x = p.f(F_VIEW_X).max(0.0);
        let y = p.f(F_VIEW_Y).max(0.0);
        let cw = (w as f32).min(out_size.0 as f32 - x);
        let ch = (h as f32).min(out_size.1 as f32 - y);
        let clear = wgpu::Color { r: SCENE_CLEAR[0], g: SCENE_CLEAR[1], b: SCENE_CLEAR[2], a: 1.0 };
        // A canvas wholly outside the window: only the clear (a zero scissor draws nothing).
        let (cw, ch) = if cw >= 1.0 && ch >= 1.0 { (cw as u32, ch as u32) } else { (0, 0) };
        let place = crate::post::Place { x, y, width: w as f32, height: h as f32, scissor: (x as u32, y as u32, cw, ch) };
        self.post.as_ref().unwrap().run(&self.device, &self.queue, encoder, frame, &self.depth.as_ref().unwrap().1, out, &place, clear);
    }

    /// Over the finished picture, in the composite pass, in `composite`'s order: the volumes'
    /// contours, the objectives' triangles, the zones (unless they went under the units), the
    /// spawn marks, the lines and the kept lines.
    fn draw_over(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, top: &Option<(Option<(u32, u64)>, wgpu::BindGroup)>, ov: &crate::overlays::OverlayGroups) {
        self.overlays.draw_contours(pass, ov.contour.as_ref());
        if let Some((_, group)) = top {
            self.figures.draw_top_tris(pass, p, group);
        }
        if !p.top.as_ref().is_some_and(|t| t.under) {
            self.overlays.draw_zones(pass, p, ZoneSlot::Top, ov.zone_over.as_ref());
        }
        self.overlays.draw_spawns(pass, p, ov.spawn.as_ref());
        if let Some((lines, group)) = top {
            self.figures.draw_top_lines(pass, p, *lines, group);
        }
    }

    /// The ranges' bind groups for one packet, and the faces of the units' views it takes, each in a
    /// pass of its own before the scene's (`takeViews`; only from a level the viewport holds).
    fn range_groups(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet) -> crate::ranges::RangeGroups {
        let mut g = crate::ranges::RangeGroups::default();
        let Some(r) = p.ranges.as_ref() else { return g };
        self.ranges.fit(&self.device, encoder, r);
        let off = self.ring.push(bytemuck::cast_slice(&r.shell_uniform), 256);
        g.shell = Some(self.ranges.view_group(&self.device, &self.ring.buf, off, SHELL_UNIFORM_BYTES as u64));
        if self.level.is_empty() {
            return g;
        }
        if let Some(u) = &r.ground {
            let off = self.ring.push(bytemuck::cast_slice(u), 256);
            g.ground = Some(self.ranges.view_group(&self.device, &self.ring.buf, off, GROUND_UNIFORM_BYTES as u64));
        }
        if !r.captures.is_empty() {
            let offs: Vec<u64> = r.captures.iter().map(|(_, c)| self.ring.push(bytemuck::cast_slice(c), 256)).collect();
            self.ranges.take_views(&self.device, encoder, r, &self.ring.buf, &offs, &self.range_meshes());
        }
        g
    }

    /// The level's mesh and the world tiles', as the views take them (`takeViews` with the level and
    /// every tile; ground and structures).
    fn range_meshes(&self) -> Vec<crate::ranges::RangeMesh<'_>> {
        self.meshes()
            .map(|m| crate::ranges::RangeMesh {
                vertices: &m.vertices,
                sets: [&m.ground, &m.structure].into_iter().flatten().map(|s| (&s.buf, s.count)).collect(),
                bounds: m.bounds,
            })
            .collect()
    }

    /// The overlays' bind groups for one packet, their uniforms in the ring: in the scene the
    /// zones on the ground and under the units; over the picture the zones, the spawn marks and the
    /// contours (`origin`: where the canvas starts in the target).
    fn overlay_groups(&mut self, p: &Packet, scene: bool, origin: (f32, f32)) -> crate::overlays::OverlayGroups {
        use crate::overlays::Overlays;
        let mut g = crate::overlays::OverlayGroups::default();
        let Some(o) = p.overlays.as_ref() else { return g };
        let under = p.top.as_ref().is_some_and(|t| t.under);
        if let Some(z) = &o.zones {
            if scene && z.ground {
                let off = self.ring.push(bytemuck::cast_slice(&Overlays::zone_uniform(p, z, ZoneSlot::Ground)), 256);
                g.zone_ground = self.overlays.zone_group(&self.device, &self.ring.buf, off);
            }
            // Under the units in the scene, else over the picture: at the frame's xray either way.
            if scene == under {
                let off = self.ring.push(bytemuck::cast_slice(&Overlays::zone_uniform(p, z, ZoneSlot::Top)), 256);
                g.zone_over = self.overlays.zone_group(&self.device, &self.ring.buf, off);
            }
        }
        if scene {
            return g;
        }
        if let Some(s) = &o.spawns {
            let off = self.ring.push(bytemuck::cast_slice(&Overlays::spawn_uniform(p, s)), 256);
            g.spawn = Some(self.overlays.spawn_group(&self.device, &self.ring.buf, off));
        }
        if let (Some(c), Some((_, depth))) = (&o.contours, &self.depth) {
            self.overlays.write_contour_volumes(&self.queue, &c.block);
            let u = self.ring.push(bytemuck::cast_slice(&Overlays::contour_uniform(c, self.width as f32, self.height as f32, origin, &p.frame.as_ref().unwrap()[F_ORIGIN..F_ORIGIN + 3])), 256);
            g.contour = Some(self.overlays.contour_group(&self.device, &self.ring.buf, u, depth));
        }
        g
    }

    /// What the lines and marks over the finished picture need: their per-frame lines placed, and the
    /// plain scene uniforms (`topLines`). None when the packet has none.
    fn top_group(&mut self, p: &Packet) -> Option<(Option<(u32, u64)>, wgpu::BindGroup)> {
        p.top.as_ref()?;
        let lines = self.figures.push_top(&self.device, &self.queue, p);
        let u = self.scene_uniform(p, (1e9, 1e9 + 1.0), 0.0, 1.0, false, false);
        let off = self.ring.push(&u, 256);
        Some((lines, self.figures.group(&self.device, &self.ring.buf, off)))
    }

    /// The composite again into an offscreen copy of the render size, read back through the ring
    /// (`captureFrame`) for each capture whose packet is drawn; one with no free slot waits a frame.
    fn capture(&mut self, encoder: &mut wgpu::CommandEncoder, p: &Packet) {
        let due = self.captures.due(self.stats.last_seq);
        if due.is_empty() {
            return;
        }
        let (w, h) = (self.width, self.height);
        let format = self.out_format;
        let bgra = matches!(format, wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Bgra8UnormSrgb);
        let mut drawn: Option<(wgpu::Texture, wgpu::Buffer, u32, Arc<std::sync::atomic::AtomicBool>)> = None;
        for ask in due {
            // Several asks of one frame share its picture's slot only if read back once each: give
            // each its own slot (a video render asks one at a time).
            let Some(slot) = self.captures.take(&self.device, (w, h), format) else {
                self.captures.asks.push(ask);
                continue;
            };
            if drawn.is_none() && self.post_frame.is_some() && self.post.is_some() {
                // The tactical display: its final pass again, over this frame's composite and glow.
                self.post.as_ref().unwrap().final_into(&self.device, encoder, &self.depth.as_ref().unwrap().1, &slot.view);
                drawn = Some((slot.tex.clone(), slot.buffer.clone(), slot.stride, slot.free.clone()));
            }
            if drawn.is_none() {
                let pipe = self.composite.clone();
                let g = self.composite_group(p, &pipe);
                let top = self.top_group(p);
                let ov = self.overlay_groups(p, false, (0.0, 0.0));
                let field = self.field_groups(p);
                let cloud = self.world_heat.cloud_group(&self.device, &self.sampler, &mut self.ring);
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("capture"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &slot.view,
                        resolve_target: None,
                        depth_slice: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::BLACK), store: wgpu::StoreOp::Store },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&pipe);
                pass.set_bind_group(0, &g, &[]);
                pass.draw(0..3, 0..1);
                if let Some((cp, cg)) = &cloud {
                    pass.set_pipeline(cp);
                    pass.set_bind_group(0, cg, &[]);
                    pass.draw(0..3, 0..1);
                }
                field.draw(&mut pass);
                self.draw_over(&mut pass, p, &top, &ov);
                drop(pass);
                drawn = Some((slot.tex.clone(), slot.buffer.clone(), slot.stride, slot.free.clone()));
            }
            let src = &drawn.as_ref().unwrap().0;
            encoder.copy_texture_to_buffer(
                wgpu::TexelCopyTextureInfo { texture: src, mip_level: 0, origin: Default::default(), aspect: Default::default() },
                wgpu::TexelCopyBufferInfo { buffer: &slot.buffer, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(slot.stride), rows_per_image: None } },
                wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            );
            self.readbacks.push(Readback {
                buffer: slot.buffer,
                ready: Arc::new(0.into()),
                kind: ReadKind::Capture { width: w, height: h, stride: slot.stride, bgra, free: slot.free, reply: ask.reply },
            });
        }
    }

    /// The heat target read back, sampled to at most `max` values (`readHeatField`).
    fn read_heat(&mut self, encoder: &mut wgpu::CommandEncoder) {
        let (seq, asked) = (self.stats.last_seq, Instant::now());
        let (ready, waiting): (Vec<_>, Vec<_>) =
            std::mem::take(&mut self.pending_heat).into_iter().partition(|a| seq >= a.1 || asked - a.2 > HEAT_WAIT);
        self.pending_heat = waiting;
        for (max, _, _, reply) in ready {
            self.read_heat_one(encoder, max, reply);
        }
    }

    fn read_heat_one(&mut self, encoder: &mut wgpu::CommandEncoder, max: usize, reply: Reply<Option<Vec<f32>>>) {
        // The cloud of volume heat leaves the heat target empty: its densest value along each ray is metered instead.
        if let Some((tex, (w, h))) = self.world_heat.meter().filter(|_| max > 0) {
            let stride = align(w as u64 * 4, 256) as u32;
            let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("world heat meter read"),
                size: stride as u64 * h as u64,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            encoder.copy_texture_to_buffer(
                wgpu::TexelCopyTextureInfo { texture: tex, mip_level: 0, origin: Default::default(), aspect: Default::default() },
                wgpu::TexelCopyBufferInfo { buffer: &buffer, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(stride), rows_per_image: None } },
                wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            );
            self.readbacks.push(Readback { buffer, ready: Arc::new(0.into()), kind: ReadKind::Heat { width: w, height: h, stride, channels: 1, f32: true, max, peaks: self.world_heat.meter_is_bars(), reply } });
            return;
        }
        let (w, h) = (self.heat_w, self.heat_h);
        let channels = match self.heat_format {
            wgpu::TextureFormat::Rgba32Float | wgpu::TextureFormat::Rgba16Float => 4,
            _ => 1,
        };
        let texel = if self.heat_f32 { 4 } else { 2 } * channels;
        let stride = align(w as u64 * texel as u64, 256) as u32;
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("heat read"),
            size: stride as u64 * h as u64,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo { texture: &self.heat().tex, mip_level: 0, origin: Default::default(), aspect: Default::default() },
            wgpu::TexelCopyBufferInfo { buffer: &buffer, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(stride), rows_per_image: None } },
            wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        );
        self.readbacks.push(Readback { buffer, ready: Arc::new(0.into()), kind: ReadKind::Heat { width: w, height: h, stride, channels, f32: self.heat_f32, max, peaks: false, reply } });
    }

    /// The heat under one canvas pixel (`probeHeat`): the texel the heat target has there.
    fn probe(&mut self, encoder: &mut wgpu::CommandEncoder) {
        let Some((cx, cy, reply)) = self.pending_probe.take() else { return };
        let hx = (cx / self.width.max(1) as f32 * self.heat_w as f32).floor();
        let hy = (cy / self.height.max(1) as f32 * self.heat_h as f32).floor();
        if hx < 0.0 || hy < 0.0 || hx >= self.heat_w as f32 || hy >= self.heat_h as f32 {
            reply(None);
            return;
        }
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("probe"),
            size: 256,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo { texture: &self.heat().tex, mip_level: 0, origin: wgpu::Origin3d { x: hx as u32, y: hy as u32, z: 0 }, aspect: Default::default() },
            wgpu::TexelCopyBufferInfo { buffer: &buffer, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(256), rows_per_image: None } },
            wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
        );
        self.readbacks.push(Readback { buffer, ready: Arc::new(0.into()), kind: ReadKind::Probe { reply } });
    }

    pub fn request_probe(&mut self, x: f32, y: f32, reply: Reply<Option<f32>>) {
        self.pending_probe = Some((x, y, reply));
    }

    pub fn request_capture(&mut self, reply: Reply<Option<Captured>>) {
        self.request_capture_after(0, reply);
    }

    /// As `request_capture`, the picture of packet `after` (the page's sequence number) or later:
    /// a video render parks the camera, sends the frame and asks for exactly that picture.
    pub fn request_capture_after(&mut self, after: u32, reply: Reply<Option<Captured>>) {
        self.captures.asks.push(crate::capture::Ask { after, asked: Instant::now(), reply });
    }

    /// A capture that can be served (waiting for a free slot) or is past its wait for its packet:
    /// drawn again with what there is.
    /// How long a capture waits for its packet before it is served with what is drawn (tests on a
    /// software GPU, where a frame can take longer than the usual wait).
    pub fn set_capture_wait(&mut self, wait: std::time::Duration) {
        self.captures.wait = Some(wait);
    }

    pub fn capture_overdue(&self) -> bool {
        self.captures.overdue(self.stats.last_seq)
    }

    pub fn request_heat(&mut self, max: usize, reply: Reply<Option<Vec<f32>>>) {
        self.request_heat_after(max, 0, reply);
    }

    /// As `request_heat`, read only once packet `after` is drawn: the page meters the frame it
    /// has just sent, and that packet may still be on its way. Reads asked meanwhile all wait
    /// their turn (one replacing another answered the first with nothing: the first exposure
    /// after a load then kept the analytic estimate, 3.6x the metered one).
    pub fn request_heat_after(&mut self, max: usize, after: u32, reply: Reply<Option<Vec<f32>>>) {
        self.pending_heat.push((max, after, Instant::now(), reply));
    }

    /// A heat read still waiting for its packet after `HEAT_WAIT`: served from whatever is drawn
    /// (a packet the page dropped, or a page that started its numbering over).
    pub fn heat_overdue(&self) -> bool {
        self.pending_heat.iter().any(|a| a.2.elapsed() > HEAT_WAIT)
    }

    /// Read-backs mapping, not yet handed over (`poll`).
    pub fn readbacks_pending(&self) -> bool {
        !self.readbacks.is_empty()
    }

    fn map_readbacks(&mut self) {
        for r in &self.readbacks {
            if r.ready.load(std::sync::atomic::Ordering::Acquire) == 0 {
                let flag = r.ready.clone();
                r.ready.store(1, std::sync::atomic::Ordering::Release);
                r.buffer.slice(..).map_async(wgpu::MapMode::Read, move |res| {
                    flag.store(if res.is_ok() { 2 } else { 3 }, std::sync::atomic::Ordering::Release);
                });
            }
        }
    }

    /// The last binned heat packet again, when the list grew after it was drawn (rows it asked to list were
    /// binned at the largest radius for want of room): the viewport draws it once more, still views included.
    pub fn take_heat_redo(&mut self) -> Option<Packet> {
        let need = self.bin.as_ref()?.list_need;
        let (p, drawn) = self.last_heat.as_mut()?;
        if *drawn >= need {
            return None;
        }
        *drawn = need;
        Some(p.clone())
    }

    /// Hands over read-backs that have arrived; call between frames.
    pub fn poll(&mut self) {
        let _ = self.device.poll(wgpu::PollType::Poll);
        if let Some(b) = self.bin.as_mut() {
            b.read_list(list_max_rows(&self.device.limits()));
        }
        self.timer.collect();
        let mut i = 0;
        while i < self.readbacks.len() {
            let state = self.readbacks[i].ready.load(std::sync::atomic::Ordering::Acquire);
            if state < 2 {
                i += 1;
                continue;
            }
            let r = self.readbacks.swap_remove(i);
            let ok = state == 2;
            match r.kind {
                ReadKind::Capture { width, height, stride, bgra, free, reply } => {
                    // The mapped buffer itself goes over: its rows are read on the asker's thread.
                    if ok {
                        reply(Some(crate::capture::handed(width, height, r.buffer, stride, bgra, free)));
                    } else {
                        crate::capture::release(&free);
                        reply(None);
                    }
                }
                ReadKind::Probe { reply } => {
                    let out = ok.then(|| {
                        let d = r.buffer.slice(..).get_mapped_range().expect("mapped");
                        // R, the density, is first in every format.
                        if self.heat_f32 {
                            f32::from_le_bytes([d[0], d[1], d[2], d[3]])
                        } else {
                            half_to_f32(u16::from_le_bytes([d[0], d[1]]))
                        }
                    });
                    r.buffer.unmap();
                    reply(out.filter(|v| v.is_finite()));
                }
                ReadKind::Heat { width, height, stride, channels, f32: wide, max, peaks, reply } => {
                    let out = ok.then(|| {
                        let data = r.buffer.slice(..).get_mapped_range().expect("mapped");
                        let texel = if wide { 4 } else { 2 };
                        let at = |x: usize, y: usize, c: usize| -> f32 {
                            let b = y * stride as usize + (x * channels as usize + c) * texel;
                            if wide {
                                f32::from_le_bytes([data[b], data[b + 1], data[b + 2], data[b + 3]])
                            } else {
                                half_to_f32(u16::from_le_bytes([data[b], data[b + 1]]))
                            }
                        };
                        let (w, h) = (width as usize, height as usize);
                        if max == 0 {
                            // Every channel of every texel, signed (the parity probe's `readHeatField(0, true)`).
                            let mut v = Vec::with_capacity(w * h * channels as usize);
                            for y in 0..h {
                                for x in 0..w {
                                    for c in 0..channels as usize {
                                        v.push(at(x, y, c));
                                    }
                                }
                            }
                            return v;
                        }
                        // As `readHeatField`: every stride-th texel's density, absolute, zeros kept.
                        // The bars' meter keeps the largest of each stretch (`peaksOf`): their tallest is the scale's top.
                        let n = w * h;
                        if peaks {
                            return peaks_of(n, max, |k| at(k % w, k / w, 0));
                        }
                        let step = (n / max).max(1);
                        let mut v = Vec::with_capacity(n / step + 1);
                        let mut k = 0;
                        while k < n {
                            let val = at(k % w, k / w, 0);
                            v.push(if val.is_finite() { val.abs() } else { 0.0 });
                            k += step;
                        }
                        v
                    });
                    r.buffer.unmap();
                    reply(out);
                }
            }
        }
    }

    /// Present intervals and CPU times since the last call.
    /// Frames whose heat asked the list for more room than it had (`HeatBin::read_list`): the page draws
    /// the heat again when this moves (`heatRedo`).
    pub fn heat_redo(&self) -> u32 {
        self.bin.as_ref().map_or(0, |b| b.list_redo)
    }

    pub fn take_times(&mut self) -> (Vec<f32>, Vec<f32>) {
        (std::mem::take(&mut self.stats.intervals), std::mem::take(&mut self.stats.cpu))
    }
}

/// `n` values cut to `max` samples at most, each the largest of its stretch (exposure.ts `peaksOf`).
fn peaks_of(n: usize, max: usize, at: impl Fn(usize) -> f32) -> Vec<f32> {
    let step = n.div_ceil(max.max(1)).max(1);
    let mut v = vec![0f32; n.div_ceil(step)];
    for (i, out) in v.iter_mut().enumerate() {
        for k in i * step..((i + 1) * step).min(n) {
            let val = at(k).abs();
            if val.is_finite() && val > *out {
                *out = val;
            }
        }
    }
    v
}

pub fn half_to_f32(h: u16) -> f32 {
    let s = if h & 0x8000 != 0 { -1.0 } else { 1.0 };
    let e = ((h >> 10) & 0x1f) as i32;
    let m = (h & 0x3ff) as f32;
    match e {
        0 => s * m * 2f32.powi(-24),
        31 => {
            if m == 0.0 {
                s * f32::INFINITY
            } else {
                f32::NAN
            }
        }
        _ => s * (1.0 + m / 1024.0) * 2f32.powi(e - 15),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The binning grid in the app grows by the card's account, not to 768 MiB; the cap without a budget stays.
    #[test]
    fn bin_grid_takes_the_room_the_account_leaves() {
        const MIB: f64 = 1024.0 * 1024.0;
        let binding = 2_147_483_644.0;
        // A 4K canvas (3840 x 2160 and the apron) with team colours at full heat resolution: past 768 MiB.
        let cells = (3840.0 + 2.0 * BIN_APRON as f64) * (2160.0 + 2.0 * BIN_APRON as f64);
        let cell = 7 * 8 + 4 + BIN_SPARSE as u64 * 3 * 4;
        assert!(cells * cell as f64 * 1.25 > BIN_MAX_BYTES as f64);
        assert_eq!(BIN_MAX_BYTES as f64, 768.0 * MIB);
        // No budget from the page (a browser's cap): splatted.
        assert!(!bin_fits(cells, cell, None, binding));
        // The app with room on the card: binned.
        assert!(bin_fits(cells, cell, Some(6 << 30), binding));
        // Too little room left by the rows: splatted, nothing missing.
        assert!(!bin_fits(cells, cell, Some(512 << 20), binding));
        // Never past one storage binding, whatever the room.
        assert!(!bin_fits(cells * 2.0, cell, Some(64 << 30), binding));
        // A small grid fits both ways, as before.
        assert!(bin_fits(1920.0 * 1080.0, 64, None, binding));
        assert!(bin_fits(1920.0 * 1080.0, 64, Some(1 << 30), binding));
    }

    /// As exposure.test.ts: every fifth bar alone met the tallest one time in five.
    #[test]
    fn the_bars_meter_finds_the_tallest_bar_on_a_grid_of_more_bars_than_samples() {
        for tall in [0, 1, 3, 777, 99_999, 199_999] {
            let v = peaks_of(200_000, 40_000, |k| if k == tall { -50.0 } else if k == 5 { f32::NAN } else { 1.0 });
            assert!(v.len() <= 40_000);
            assert_eq!(v.iter().cloned().fold(0.0, f32::max), 50.0);
        }
        assert_eq!(peaks_of(3, 100, |k| k as f32), vec![0.0, 1.0, 2.0]);
    }

    /// The level thread waits for its copies without `poll(Wait)`: that holds wgpu's resource
    /// lock (read) for the whole copy, `present` asks for it (write), and every frame stalls
    /// behind the level (draws of 16-67 ms while a big level's slabs came in). And it fills its
    /// buffers and textures through its own staging (`stage.rs`): `buffer_init` (wgpu's `create_buffer_init`) and
    /// `write_texture` leave the copies for whichever thread submits next, the render thread's
    /// frames (draws of 53-57 ms, presents up to 116 ms while a big level came in).
    #[test]
    fn level_thread_never_blocks_the_device() {
        let norm = |s: &str| s.replace("\r\n", "\n");
        let src = norm(include_str!("renderer.rs"));
        let start = src.find("pub fn build_level(").unwrap();
        let end = src[start..].find("\ntype Reply<T>").unwrap() + start;
        let level = &src[start..end];
        assert!(!level.contains("PollType::Wait"), "build_level/build_level_meshes must use wait_for_queue");
        assert_eq!(level.matches("crate::stage::wait_for_queue(device, queue)").count(), 2);
        assert!(level.contains("GpuMesh::new_staged(") && !level.contains("GpuMesh::new("), "level meshes made through the stager");
        assert!(level.contains("build_image_with(device, queue, Some(") && level.contains("build_indices_with(device, Some("), "images and index sets through the stager");
        // The level's atlas and its surface atlas both made here, not on the render thread (`level_message`).
        assert!(level.contains("(LEVEL_IMAGE, true) =>") && level.contains("(LEVEL_SURFACE, true) =>"), "atlas and surface atlas on the level thread");
        let stage = norm(include_str!("stage.rs"));
        let w0 = stage.find("pub fn wait_for_queue(").unwrap();
        let wait = &stage[w0..w0 + stage[w0..].find("\n}\n").unwrap()];
        assert!(wait.contains("PollType::Poll") && !wait.contains("PollType::Wait"));
        // No queue writes and no buffers made with their contents on the stager's path.
        assert!(!stage.contains("write_buffer(") && !stage.contains("write_texture(") && !stage.contains("buffer_init("));
        let occ = norm(include_str!("occlusion.rs"));
        let made = &occ[occ.find("    fn made(").unwrap()..];
        let made = &made[..made.find("\n    }\n").unwrap()];
        assert_eq!(made.matches("crate::buffer_init(").count() - made.matches("contents: &[0u8; 16]").count() - made.matches("contents: bytemuck::cast_slice(&flags)").count(), 1, "the mesh's buffers only through `vb` (stager or not)");
    }

    #[test]
    fn heat_list_holds_every_row() {
        let lim = |binding: u64, buffer: u64| wgpu::Limits { max_storage_buffer_binding_size: binding, max_buffer_size: buffer, ..wgpu::Limits::default() };
        // This PC's card (RTX 5080, DX12): 2 GB a binding; WebGPU's least: 128 MiB, 256 MiB.
        let big = list_max_rows(&lim(2_147_483_644, 1 << 40));
        let small = list_max_rows(&lim(128 << 20, 256 << 20));
        assert_eq!(big, 2_147_483_644 / 4 - BIN_LIST_HEAD);
        assert_eq!(small, (32 << 20) - BIN_LIST_HEAD);
        assert_eq!(list_capacity(100, 0, big), BIN_LIST_ROWS);
        // A small plan: every row has room, one round.
        let slots = vec![200_000u32; 17];
        let rows = list_capacity(3_400_000, 0, big);
        assert_eq!(list_rooms(&slots, rows), slots);
        // 17 matches, 6.8M rows, 6.7M of them across occlusion edges (2026-11-29): the first frame shares 4.2M
        // of room by rows and asks past it; the read-back sizes the list for every row asked, and the next frame
        // has room for all of them.
        let slots = vec![400_000u32; 17];
        let rows = list_capacity(6_800_000, 0, big);
        assert_eq!(rows, BIN_LIST_ROWS);
        let rooms = list_rooms(&slots, rows);
        assert!(rooms.iter().sum::<u32>() <= rows);
        assert_eq!(list_rounds(&rooms, rows).1.len(), 1);
        let asked = vec![394_000u32; 17];
        let need = list_need_after(&asked, &rooms, big).expect("asked past the room");
        let rows = list_capacity(6_800_000, need, big);
        assert_eq!(rows, 6_800_000);
        assert_eq!(list_rooms(&slots, rows), slots);
        assert_eq!(list_need_after(&asked, &slots, big), None);
    }

    // Capacity benchmark 2026-12-13: the list had room for every row of the plan, 4 B a row of the card (1.5 GB at
    // 400M rows) while frames listed almost none: it holds what frames ask for now.
    #[test]
    fn heat_list_sized_by_what_frames_ask() {
        let big = 536_870_399;
        let slots = vec![1u32 << 23; 48];
        let total = 48u64 << 23;
        assert_eq!(list_capacity(total, 0, big), BIN_LIST_ROWS);
        let rooms = list_rooms(&slots, BIN_LIST_ROWS);
        assert_eq!(rooms, vec![(BIN_LIST_ROWS as u64 * (1 << 23) / total) as u32; 48]);
        assert_eq!(list_need_after(&vec![1000; 48], &rooms, big), None);
        // A close view listing many wide sprites: grown to half again what was asked, at most the card's.
        let asked = vec![1u32 << 20; 48];
        assert_eq!(list_need_after(&asked, &rooms, big), Some(((48u64 << 20) * 3 / 2) as u32));
        assert_eq!(list_need_after(&vec![1u32 << 23; 48], &rooms, big), Some(big));
        // A need past the card's limits: every row of each entry, in rounds that fit (small cards, as before).
        let small = (32 << 20) - BIN_LIST_HEAD;
        let rows = list_capacity(total, small, small);
        assert_eq!(rows, small);
        let full: Vec<u32> = slots.iter().map(|&n| n.min(rows)).collect();
        let (bases, rounds) = list_rounds(&full, rows);
        assert_eq!(rounds.len(), 16);
        assert_eq!(rounds.concat(), (0..48).collect::<Vec<_>>());
        assert!(rounds.iter().all(|r| r.iter().map(|&i| full[i]).sum::<u32>() <= rows && r.iter().all(|&i| bases[i] + full[i] <= rows)));
    }

    #[test]
    fn half_round_trip() {
        for v in [0.0f32, 1.0, -2.5, 0.333, 65504.0, 1e-5] {
            let back = half_to_f32(f16_bits(v));
            assert!((back - v).abs() <= v.abs() * 1e-3 + 1e-7, "{v} -> {back}");
        }
    }
}

/// Whether a level's structures stand in front of the heat (`structuresOcclude` in render/level.ts): only where they
/// are drawn - a level mesh by the "Shell faces" switch, a world tile's mesh and boxes by the tiles' own. Hidden walls
/// hid the heat behind them all the same (user test 2026-12-12, H3).
fn occludes(p: &Packet, tile: bool) -> bool {
    p.flag(if tile { F_TILES_FACES } else { F_STRUCT_FACES })
}
