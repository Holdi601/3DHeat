//! Pre-summed heat: a frame's cost in the overview follows the cells on screen, not the rows.
//!
//! Once a load's chunks are in, the card sums its rows once into a sparse grid of cells over
//! the load's box (`wgsl/presum.wgsl`): a cell a group, with the rows' count in each of a few
//! time leaves (as prefix sums) and the mean of their positions. Coarser levels follow, each
//! from the next finer one (2 x 2 x 2 cells), so a level's cells are as many as the data
//! covers at that size, whatever the row count.
//!
//! A frame of plain heat, team heat or Difference (split by group) then bins one level's cells
//! as rows - a cell's position its rows' mean, its weight its rows in the time window - through
//! the same bin pass, fold and list as the rows, instead of every row: the level is the coarsest
//! whose cells are at most `PRESUM_CELL` (1/8) of a sprite's radius, so the picture is the rows'
//! within the stated tolerance (docs/app-limits.md). A time window covers whole leaves from the
//! sums and the rows of the leaves it cuts exactly (`split_window`). The path is picked before
//! the frame from known costs (`choose_level`, the cells against the rows); close zoom, column
//! filters, volumes, lifetimes, value weights, a split by column, lines and wedges keep every
//! row.
//!
//! Memory (`Presum::bytes`): 8 B a cell for its position, 4 B a leaf for its sums, 4 B for the
//! frame's weight; the leaves (1 to 32) are as many as the budget (`PRESUM_BYTES`) gives for the
//! cells, so the sums are sized by the cells, never by the rows.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;

use crate::packet::PlanEntry;
use crate::renderer::GpuChunk;

/// The plan's chunk number for the active level's cells.
pub const PRESUM_CHUNK: u32 = crate::generated::PRESUM_CHUNK_INDEX;
/// The plan's chunk number for the line sums' active level (`Kind::Lines`).
pub const LINE_SUM_CHUNK: u32 = PRESUM_CHUNK + 1;
/// Rows a block of the plan (`SAMPLE_BLOCK`).
const BLOCK: u64 = crate::generated::SAMPLE_BLOCK as u64;
const PARAM_BYTES: u64 = crate::generated::PRESUM_PARAM_BYTES as u64;
/// The most time leaves, and the most group bits a key holds (64 groups; more are summed together).
pub const LEAVES_MAX: u32 = 32;
pub const GROUP_BITS_MAX: u32 = 6;
/// The most lane bits (a column's values 0..1023): more take the cells' bits and leave them too coarse.
pub const LANE_BITS_MAX: u32 = 10;
/// A row's value at most this many fixed-point steps (`addValue`): 2^33 rows of it fit a leaf's 64 bits.
const VALUE_STEPS: f32 = (1u32 << 30) as f32;
/// Bits of the longest axis at the finest level (4,096 cells across the load).
const TOP_BITS: u32 = 12;
/// Below this many rows the rows are cheap: no sums are built.
const MIN_ROWS: u64 = 4 << 20;
/// The most rows a build step reads. A step's rows are sized by the card's time (`STEP_MS`), from
/// `STEP_START` rows up to this, so no step runs long enough to freeze the screen or to reach Windows'
/// ~2 s limit on GPU work (TDR: the device lost). A step of a whole 10M-row chunk was a fixed size
/// before: 3-4 s steps on a card past its memory at 700M rows, 0.6-0.9 s line steps at 50-100M.
const STEP_ROWS: u64 = 32 << 20;
/// The same for line sums: a segment is many pieces and a cell crossed is some 30 atomics (a step of
/// 4 million segments took the card 0.6-0.9 s at 50-100M rows).
const LINE_STEP_ROWS: u64 = 4 << 20;
/// The rows of a build's first step, before its time is known: points, then lines.
const STEP_START: u64 = 1 << 21;
const LINE_STEP_START: u64 = 1 << 16;
/// The fewest rows a step reads (however slow the card), and the multiple a step's start in a chunk is
/// (its buffers are bound from there: a multiple of 4,096 rows is 256-byte aligned for 4, 8 and 12 bytes a row).
const STEP_MIN: u64 = 1 << 14;
const STEP_ALIGN: u64 = 4096;
/// The card's time a build step aims for (ms, env `HEAT3D_PRESUM_STEP_MS`): a frame's share, far below a hang.
const STEP_MS: f32 = 4.0;
/// A build step's time past which it is said in the log (ms).
const STEP_SLOW_MS: f32 = 100.0;
/// Frames with no new chunk before the build starts (the load is in).
const QUIET_FRAMES: u32 = 20;
/// The largest a cell may be against a sprite's radius on screen.
pub const PRESUM_CELL: f32 = 0.125;
/// The same for line heat, against the line's half width on screen (`line_kernel`): a quarter, as an
/// eighth drew no closer (tests/line_presum.rs; the error is the line sprite's, where paths bend).
pub const LINE_CELL: f32 = 0.25;
/// The most pieces a segment is cut into for its cells (each at most half the finest cell).
const LINE_PIECES: f32 = 64.0;
/// Fixed-point units of length a finest cell's edge (the leaves hold lengths as u32).
const LINE_UNITS: f32 = 16.0;
/// Words of the line build's per-cell sums (`LSUM` in presum.wgsl) and of a line level's extra (tensor, caps).
const LSUM_WORDS: u64 = 14;
const EXTRA_WORDS: u64 = 4;
/// The least card memory a build needs free (its hash and a level).
const MIN_ROOM: u64 = 512 << 20;
/// The card memory the sums may take where the page sent no budget for the card; with one, the room the card's
/// account leaves them (`sums_budget`). Env `HEAT3D_PRESUM_BYTES` caps it either way.
pub const PRESUM_BYTES: u64 = 1 << 30;
/// The cells (and the rows of the leaves a window cuts) cost at most this share of the rows.
pub const COST_SHARE: f64 = 0.5;
/// A finest level whose cells are more than this share of the rows saves nothing: built coarser.
const MAX_CELL_SHARE: f64 = 0.25;
/// The coarser levels' cells as a share of the finest level's, for the leaves' budget.
const LEVELS_SHARE: f64 = 2.0;

fn env_f(name: &str) -> Option<f64> {
    std::env::var(name).ok().and_then(|v| v.parse::<f64>().ok())
}

/// Bits a cell coordinate keeps per axis at the finest level: the longest axis `top`, the others so
/// cells are about cubes, all within `room` bits.
pub fn grid_bits(size: [f32; 3], top: u32, room: u32) -> [u32; 3] {
    let longest = size.iter().cloned().fold(1e-9f32, f32::max);
    let mut b = [0u32; 3];
    for k in 0..3 {
        let fewer = (longest / size[k].max(longest * 1e-6)).log2().round().max(0.0) as u32;
        b[k] = top.saturating_sub(fewer).min(16);
    }
    while b.iter().sum::<u32>() > room {
        let k = (0..3).max_by_key(|&k| (b[k], 3 - k)).unwrap();
        b[k] -= 1;
    }
    b
}

/// Group bits for groups 0..=`max_group`; None past `GROUP_BITS_MAX` (the groups summed together).
pub fn group_bits(max_group: u32) -> Option<u32> {
    let bits = 32 - max_group.leading_zeros();
    (bits <= GROUP_BITS_MAX).then_some(bits)
}

/// Rows a leaf: the rows shared over the leaves, in whole blocks.
pub fn leaf_rows(total: u64, leaves: u32) -> u64 {
    total.div_ceil(leaves.max(1) as u64).div_ceil(BLOCK).max(1) * BLOCK
}

/// Bytes a cell holds with `leaves` time leaves: position, the leaves' sums, the frame's weight.
pub fn cell_bytes(leaves: u32) -> u64 {
    8 + 4 * leaves as u64 + 4
}

/// What the sums hold beside the rows' counts: a lane column (the split's or the filters', its value
/// a lane of each cell) and a value column (the leaves sum it instead of counting rows). Empty: none.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Spec {
    pub lane: String,
    pub weight: String,
}

impl Spec {
    /// Bytes a cell takes beside `cell_bytes`: its rows (by value), its lane twice (a column, and the
    /// split's slot of its values).
    pub fn extra_bytes(&self) -> u64 {
        (!self.weight.is_empty()) as u64 * 4 + (!self.lane.is_empty()) as u64 * 8
    }

    /// Whether sums built for `self` draw a frame that needs `want`: the same weight, and the lane
    /// the frame filters or splits by (or none).
    pub fn serves(&self, want: &Spec) -> bool {
        self.weight == want.weight && (want.lane.is_empty() || self.lane == want.lane)
    }
}

/// Lane bits for lanes 0..=`max_lane` (at least 1 with lanes); None past `LANE_BITS_MAX`.
pub fn lane_bits(max_lane: u32) -> Option<u32> {
    let bits = (32 - max_lane.leading_zeros()).max(1);
    (bits <= LANE_BITS_MAX).then_some(bits)
}

/// The value's fixed-point scale: a power of two that puts the largest |value| at `VALUE_STEPS` or
/// under. None for a value that is not finite.
pub fn value_scale(max_abs: f32) -> Option<f32> {
    if !max_abs.is_finite() {
        return None;
    }
    if !(max_abs > 0.0) {
        return Some(1.0);
    }
    Some(2f32.powi((VALUE_STEPS / max_abs).log2().floor().clamp(-120.0, 120.0) as i32))
}

/// What a `Presum` sums: rows as points, or each row's segment of its route (line heat).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Points,
    Lines,
}

impl Kind {
    /// Bytes a cell: a line cell adds its direction tensor and caps (16 B) and a second weight (4 B).
    pub fn cell_bytes(self, leaves: u32) -> u64 {
        match self {
            Kind::Points => cell_bytes(leaves),
            Kind::Lines => cell_bytes(leaves) + 4 * EXTRA_WORDS + 8,
        }
    }
}

/// The line heat's segment starts for a line build: each chunk's buffer (`heatmodes.rs` lines), the
/// box they are quantised to (min, size), and whether the frame lies the segments on the ground.
pub struct LineSrc<'a> {
    pub starts: &'a std::collections::HashMap<usize, wgpu::Buffer>,
    pub line_box: [f32; 6],
    pub ground: bool,
}

/// The most leaves (a power of two, 1 to `LEAVES_MAX`) for `cells` at the finest level within
/// `budget` bytes, the coarser levels taken as many cells again (a level of a map's lanes and spots
/// holds a half to a quarter of the finer one's; measured on the CS2-sized map at 100M rows, 0.88 more).
/// A build stops adding levels where the next would pass `budget` (`Stage::UpCount`).
/// The sums' budget at a build's start: the room the renderer gives them (`Renderer::sums_room`, from the card's
/// account) less the build's own peak; without a budget from the page (`budgeted` false) at most `PRESUM_BYTES`, as
/// it was; `env` (`HEAT3D_PRESUM_BYTES`) caps it either way.
pub fn sums_budget(room: u64, peak: u64, budgeted: bool, env: Option<u64>) -> u64 {
    env.unwrap_or(if budgeted { u64::MAX } else { PRESUM_BYTES }).min(room.saturating_sub(peak))
}

pub fn leaves_for(cells: u64, budget: u64, extra: u64) -> u32 {
    let mut l = LEAVES_MAX;
    while l > 1 && (cells as f64 * LEVELS_SHARE) * (cell_bytes(l) + extra) as f64 > budget as f64 {
        l /= 2;
    }
    l
}

/// A window of rows `[g0, g1)` as whole leaves `[a, b)` from the sums, and the rows of the leaves it
/// cuts (at most two ranges, each under a leaf) drawn as rows. None when it holds no whole leaf.
#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub a: u32,
    pub b: u32,
    pub edges: Vec<(u64, u64)>,
}

pub fn split_window(g0: u64, g1: u64, leaf_rows: u64, leaves: u32, total: u64) -> Option<Window> {
    let g1 = g1.min(total);
    if g1 <= g0 {
        return None;
    }
    // Leaf j holds [j * leaf_rows, (j + 1) * leaf_rows), the last one up to the end.
    let bound = |j: u32| if j >= leaves { total } else { (j as u64 * leaf_rows).min(total) };
    let a = (0..=leaves).find(|&j| bound(j) >= g0)?;
    let b = (0..=leaves).rev().find(|&j| bound(j) <= g1)?;
    if b <= a {
        return None;
    }
    let mut edges = Vec::new();
    if g0 < bound(a) {
        edges.push((g0, bound(a)));
    }
    if bound(b) < g1 {
        edges.push((bound(b), g1));
    }
    Some(Window { a, b, edges })
}

/// The plan's entries cut to `edges` (global rows): each entry's blocks that touch them, its row range narrowed.
pub fn edge_plan(plan: &[PlanEntry], start_of: impl Fn(u32) -> Option<u64>, edges: &[(u64, u64)]) -> Vec<PlanEntry> {
    let mut out = Vec::new();
    for e in plan {
        let Some(s) = start_of(e.chunk) else { continue };
        for &(g0, g1) in edges {
            let lo = (g0.saturating_sub(s)).max(e.min_row as u64);
            let hi = (g1.saturating_sub(s)).min(e.max_row as u64);
            if hi <= lo {
                continue;
            }
            let first = e.starts.partition_point(|&b| (b as u64) + BLOCK <= lo);
            let last = e.starts.partition_point(|&b| (b as u64) < hi);
            if last > first {
                out.push(PlanEntry { chunk: e.chunk, min_row: lo as u32, max_row: hi as u32, starts: e.starts[first..last].to_vec() });
            }
        }
    }
    out
}

/// Rows `[lo, hi)` of a plan entry that its blocks draw.
pub fn entry_rows(e: &PlanEntry, rows: u64) -> u64 {
    let top = (e.max_row as u64).min(rows);
    e.starts.iter().map(|&s| (s as u64 + BLOCK).min(top).saturating_sub((s as u64).max(e.min_row as u64))).sum()
}

/// What decides a level's fit: the frame's view and sprite.
#[derive(Debug, Clone, Copy)]
pub struct View {
    pub perspective: bool,
    /// The projection's y scale (`proj[5]`): perspective 1 / tan(fov / 2), parallel 2 / its height.
    pub proj5: f32,
    pub heat_w: f32,
    pub heat_h: f32,
    /// The widest a sprite is drawn, heat texels.
    pub max_px: f32,
    /// The sprite's radius, world units.
    pub radius: f32,
    pub camera: [f32; 3],
    /// The 2D map: rows on the ground (height plays no part).
    pub ground: bool,
}

/// The radius a cell is held against: the sprite's, or where the nearest rows' sprites are held at
/// `max_px` the radius that is on screen there. None where the camera is in the box (close in).
pub fn held_radius(v: &View, box_min: [f32; 3], box_max: [f32; 3]) -> Option<f32> {
    if !(v.radius > 0.0) || !(v.proj5 > 0.0) || !(v.heat_h > 0.0) {
        return None;
    }
    if !v.perspective {
        let px_per_unit = v.proj5 * v.heat_h * 0.5;
        let px = v.radius * px_per_unit;
        return Some(if px > v.max_px { v.max_px / px_per_unit } else { v.radius });
    }
    let mut d2 = 0.0f32;
    for k in 0..3 {
        if v.ground && k == 1 {
            continue;
        }
        let c = v.camera[k];
        let e = if c < box_min[k] { box_min[k] - c } else if c > box_max[k] { c - box_max[k] } else { 0.0 };
        d2 += e * e;
    }
    if v.ground {
        // Rows on the ground plane: the height from it (the box's floor stands for it).
        let e = v.camera[1] - box_min[1];
        d2 += e * e;
    }
    let d = d2.sqrt();
    // The nearest depth a row in view can have: off the axis by at most the frustum's corner.
    let aspect = v.heat_w / v.heat_h;
    let tan2 = (1.0 + aspect * aspect) / (v.proj5 * v.proj5);
    let depth = d / (1.0 + tan2).sqrt();
    if !(depth > 1e-6) {
        return None;
    }
    let px = v.radius * v.proj5 * v.heat_h * 0.5 / depth;
    Some(if px > v.max_px { v.radius * v.max_px / px } else { v.radius })
}

/// The radius a line cell is held against: the line's half width after the pixel clamps (`min_px`, at
/// least the 2.5 pixels a line is never thinner than, and `max_px`) where the box comes nearest the
/// camera, in world units there. None where the camera is in the box.
pub fn held_line_radius(v: &View, min_px: f32, box_min: [f32; 3], box_max: [f32; 3]) -> Option<f32> {
    let k = nearest_px_per_unit(v, box_min, box_max)?;
    let lo = min_px.max(2.5);
    let hi = v.max_px.max(lo);
    Some((v.radius * k).clamp(lo, hi) / k)
}

/// Heat texels a world unit where the box comes nearest the camera (parallel: everywhere). None where
/// the camera is in the box or the view is degenerate.
pub fn nearest_px_per_unit(v: &View, box_min: [f32; 3], box_max: [f32; 3]) -> Option<f32> {
    if !(v.radius > 0.0) || !(v.proj5 > 0.0) || !(v.heat_h > 0.0) {
        return None;
    }
    if !v.perspective {
        return Some(v.proj5 * v.heat_h * 0.5);
    }
    let mut d2 = 0.0f32;
    for k in 0..3 {
        if v.ground && k == 1 {
            continue;
        }
        let c = v.camera[k];
        let e = if c < box_min[k] { box_min[k] - c } else if c > box_max[k] { c - box_max[k] } else { 0.0 };
        d2 += e * e;
    }
    if v.ground {
        let e = v.camera[1] - box_min[1];
        d2 += e * e;
    }
    let aspect = v.heat_w / v.heat_h;
    let tan2 = (1.0 + aspect * aspect) / (v.proj5 * v.proj5);
    let depth = d2.sqrt() / (1.0 + tan2).sqrt();
    if !(depth > 1e-6) {
        return None;
    }
    Some(v.proj5 * v.heat_h * 0.5 / depth)
}

/// A line's cross-section at `d` (0 on its centre line, 1 at its edge) as `heat_line.wgsl` shades it:
/// the ramp from the edge's intensity to the centre's, by the falloff (smoothed) or the drawn curve.
pub fn line_profile(centre: f32, edge: f32, falloff: f32, smooth: bool, curve: Option<&[f32]>, d: f32) -> f32 {
    if !(0.0..=1.0).contains(&d) {
        return 0.0;
    }
    let t = match curve.filter(|c| c.len() > 1) {
        Some(c) => {
            // As the texture is sampled: half a texel in from each end, linear between texels.
            let x = d * (c.len() - 1) as f32;
            let i = (x.floor() as usize).min(c.len() - 2);
            let f = x - i as f32;
            c[i] * (1.0 - f) + c[i + 1] * f
        }
        None => {
            let t = (1.0 - d).max(0.0).powf(falloff.max(0.01));
            if smooth {
                t * t * (3.0 - 2.0 * t)
            } else {
                t
            }
        }
    };
    edge + (centre - edge) * t
}

/// Rings of the line sums' sprite (`heat_line_sum.wgsli`).
pub const KERNEL_RINGS: usize = 128;

/// The round sprite whose sum along a line is the line's cross-section `profile` (its inverse Abel
/// transform), constant on each of `KERNEL_RINGS` rings of the unit disc: solved from the rim in, so the
/// line integral through the rings meets the profile at each ring's middle ("onion peeling").
pub fn line_kernel(profile: impl Fn(f32) -> f32) -> Vec<f32> {
    let n = KERNEL_RINGS;
    let r = |j: usize| j as f64 / n as f64;
    // The chord of ring m at distance y from the centre (both halves of the line through it).
    let chord = |y: f64, m: usize| {
        let (a, b) = (r(m), r(m + 1));
        if b <= y {
            return 0.0;
        }
        2.0 * ((b * b - y * y).max(0.0).sqrt() - (a.max(y) * a.max(y) - y * y).max(0.0).sqrt())
    };
    let mut k = vec![0f64; n];
    for i in (0..n).rev() {
        let y = (i as f64 + 0.5) / n as f64;
        let rest: f64 = (i + 1..n).map(|m| k[m] * chord(y, m)).sum();
        k[i] = (profile(y as f32) as f64 - rest) / chord(y, i);
    }
    k.into_iter().map(|v| v as f32).collect()
}

/// A level's cell edge in world units (the largest of the axes that count).
pub fn cell_edge(size: [f32; 3], bits: [u32; 3], ground: bool) -> f32 {
    (0..3).filter(|&k| !(ground && k == 1)).map(|k| size[k] / (1u32 << bits[k]) as f32).fold(0.0, f32::max)
}

/// The coarsest level whose cells are at most `frac` of `radius`, keeping `prev` while it is within a
/// fifth of the mark (no level flipping back and forth on the edge). `edges[k]`: level k's cell edge.
pub fn choose_level(edges: &[f32], radius: f32, frac: f32, prev: Option<usize>) -> Option<usize> {
    let mark = frac * radius;
    let best = (0..edges.len()).rev().find(|&k| edges[k] <= mark)?;
    if let Some(j) = prev.filter(|&j| j < edges.len()) {
        if j > best && edges[j] <= mark * 1.2 {
            return Some(j);
        }
        if j < best && edges[best] > mark * 0.83 {
            return Some(j);
        }
    }
    Some(best)
}

/// One level on the card: its cells as a chunk the bin pass reads (positions, the frame's weights
/// as its value column), and the leaves' sums.
pub struct Level {
    pub chunk: GpuChunk,
    pub prefix: wgpu::Buffer,
    /// Each cell's rows, where the leaves sum a value (the next level's positions are weighed by them).
    rows: Option<wgpu::Buffer>,
    /// Each cell's lane (f32), where the sums have lanes: the next level's lanes, the filters' column.
    lanes: Option<wgpu::Buffer>,
    pub cells: u32,
    pub bits: [u32; 3],
    /// Line cells: each cell's direction tensor (six 16-bit numbers) and caps, 4 words.
    pub extra: Option<wgpu::Buffer>,
    /// The window the weights hold, (leaf a, leaf b).
    window: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Stage {
    /// Nothing built, or waiting for the load to settle.
    Idle,
    /// The rows' keys into the hash, a chunk a frame.
    Keys(usize),
    /// The finest level's cells counted on the card, read back.
    Count,
    /// The rows into their cells, a chunk a frame.
    Accum(usize),
    /// Level k's keys from level k - 1's cells, its count read back.
    UpCount(usize),
    /// The last level's counters read back (a sum that wrapped drops it).
    Last,
    Ready,
    /// Not built for this load (too few rows, a chunk missing, the card's limits).
    Off,
}

impl Stage {
    pub fn name(&self) -> &'static str {
        match self {
            Stage::Idle => "idle",
            Stage::Keys(_) => "keys",
            Stage::Count => "count",
            Stage::Accum(_) => "accum",
            Stage::UpCount(_) => "levels",
            Stage::Last => "levels",
            Stage::Ready => "ready",
            Stage::Off => "off",
        }
    }
}

struct Pipes {
    keys: wgpu::ComputePipeline,
    compact: wgpu::ComputePipeline,
    accum_rows: wgpu::ComputePipeline,
    accum_cells: wgpu::ComputePipeline,
    finish: wgpu::ComputePipeline,
    weights: wgpu::ComputePipeline,
    line_keys: Option<wgpu::ComputePipeline>,
    line_accum: Option<wgpu::ComputePipeline>,
    line_level: Option<wgpu::ComputePipeline>,
    line_finish: Option<wgpu::ComputePipeline>,
    line_weights: Option<wgpu::ComputePipeline>,
    line_screen: Option<wgpu::ComputePipeline>,
}

/// What a build works with until it is done.
struct Build {
    /// The hash's keys, its index, the cells' keys (`slots` words each), then each level's counters (`H`).
    hash: wgpu::Buffer,
    sums: Option<wgpu::Buffer>,
    read: wgpu::Buffer,
    read_state: Arc<AtomicU8>,
    slots: u32,
    params: Vec<wgpu::Buffer>,
    /// The finest level's bits (this try).
    top: u32,
    group_bits: u32,
    groups_merged: bool,
    chunks: usize,
    /// Level k's cells as read back.
    counts: Vec<u32>,
    /// The level being made: its leaves' counts and positions (sized by its cells).
    leaf_counts: Option<wgpu::Buffer>,
    positions: Option<wgpu::Buffer>,
    /// Value mode: its prefix sums and rows; lanes: its lanes.
    prefix_out: Option<wgpu::Buffer>,
    cell_rows: Option<wgpu::Buffer>,
    lanes: Option<wgpu::Buffer>,
    lane_bits: u32,
    /// The value's fixed-point scale (value mode), once its largest is known.
    scale: f32,
    /// Line builds: the per-cell sums beside `sums` (reused, cleared a level) and the level's extra.
    lsums: Option<wgpu::Buffer>,
    extra: Option<wgpu::Buffer>,
}

impl Build {
    /// Byte offset of level k's counters in `hash`.
    fn counter_at(&self, k: usize) -> u64 {
        (self.slots as u64 * 3 + k as u64 * COUNTER_WORDS) * 4
    }
}

/// The card's time of each build step, by timestamps around its passes in its own submit, read back
/// through a ring of small buffers that is never waited on (as `gputime.rs`). Without timestamps the
/// steps stay at their first size.
struct StepClock {
    set: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    slots: Vec<(wgpu::Buffer, Arc<AtomicU8>, u64)>,
    period_ns: f32,
    /// The slot this step writes, and whether it was written.
    current: Option<usize>,
}

const CLOCK_SLOTS: usize = 4;

impl StepClock {
    fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Option<Self> {
        let need = wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS;
        if !device.features().contains(need) {
            return None;
        }
        Some(Self {
            set: device.create_query_set(&wgpu::QuerySetDescriptor { label: Some("presum step time"), ty: wgpu::QueryType::Timestamp, count: 2 * CLOCK_SLOTS as u32 }),
            resolve: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("presum step time resolve"),
                size: wgpu::QUERY_RESOLVE_BUFFER_ALIGNMENT * CLOCK_SLOTS as u64,
                usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            }),
            slots: (0..CLOCK_SLOTS)
                .map(|_| {
                    let b = device.create_buffer(&wgpu::BufferDescriptor { label: Some("presum step time read"), size: 16, usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
                    (b, Arc::new(AtomicU8::new(READ_FREE)), 0)
                })
                .collect(),
            period_ns: queue.get_timestamp_period(),
            current: None,
        })
    }

    fn begin(&mut self, encoder: &mut wgpu::CommandEncoder) {
        self.current = self.slots.iter().position(|s| s.1.load(Ordering::Acquire) == READ_FREE);
        if let Some(i) = self.current {
            encoder.write_timestamp(&self.set, 2 * i as u32);
        }
    }

    /// After the step's passes: its rows (0: a step of a level's cells, timed but not sized by it);
    /// `work` false: nothing was encoded, nothing timed.
    fn end(&mut self, encoder: &mut wgpu::CommandEncoder, rows: u64, work: bool) {
        let Some(i) = self.current else { return };
        if !work {
            self.current = None;
            return;
        }
        let q = 2 * i as u32;
        encoder.write_timestamp(&self.set, q + 1);
        let at = wgpu::QUERY_RESOLVE_BUFFER_ALIGNMENT * i as u64;
        encoder.resolve_query_set(&self.set, q..q + 2, &self.resolve, at);
        encoder.copy_buffer_to_buffer(&self.resolve, at, &self.slots[i].0, 0, 16);
        self.slots[i].2 = rows;
        self.slots[i].1.store(READ_MAPPING, Ordering::Release);
    }

    /// After the step's submit: its slot mapped.
    fn submitted(&mut self) {
        let Some(i) = self.current.take() else { return };
        let state = self.slots[i].1.clone();
        self.slots[i].0.slice(..).map_async(wgpu::MapMode::Read, move |r| state.store(if r.is_ok() { READ_MAPPED } else { READ_FAILED }, Ordering::Release));
    }

    /// The steps timed since the last call: (rows, ms).
    fn collect(&mut self) -> Vec<(u64, f32)> {
        let mut out = Vec::new();
        for (buf, state, rows) in &self.slots {
            match state.load(Ordering::Acquire) {
                READ_MAPPED => {
                    if let Ok(d) = buf.slice(..).get_mapped_range() {
                        let a = u64::from_le_bytes(d[0..8].try_into().unwrap());
                        let b = u64::from_le_bytes(d[8..16].try_into().unwrap());
                        if b >= a {
                            out.push((*rows, (b - a) as f32 * self.period_ns / 1e6));
                        }
                    }
                    buf.unmap();
                    state.store(READ_FREE, Ordering::Release);
                }
                READ_FAILED => state.store(READ_FREE, Ordering::Release),
                _ => {}
            }
        }
        out
    }
}

/// The next step's rows from a timed one: as many as `target_ms` takes at its rate, at most twice the
/// last (a slow step shrinks the next at once), within [`STEP_MIN`, `max`], in whole `STEP_ALIGN`s.
pub fn next_step_rows(last: u64, timed_rows: u64, ms: f32, target_ms: f32, max: u64) -> u64 {
    let want = if ms > 0.0 && timed_rows > 0 { (timed_rows as f64 * (target_ms / ms) as f64) as u64 } else { last.saturating_mul(2) };
    let n = want.min(last.saturating_mul(2)).clamp(STEP_MIN, max.max(STEP_MIN));
    (n / STEP_ALIGN).max(1) * STEP_ALIGN
}

const READ_FREE: u8 = 0;
const READ_MAPPING: u8 = 1;
const READ_MAPPED: u8 = 2;
const READ_FAILED: u8 = 3;
/// Words a level's counters take (cells, failed, largest group, largest lane, largest |value|, a lane
/// not a whole number, spare).
const COUNTER_WORDS: u64 = crate::generated::PRESUM_COUNTER_WORDS as u64;
/// Words read back: a level's counters, then the level before's (its sums' failures show after them).
const READ_WORDS: u64 = 2 * COUNTER_WORDS;
const MAX_LEVELS: usize = 17;

pub struct Presum {
    pub kind: Kind,
    device: wgpu::Device,
    pipes: Option<Pipes>,
    pub stage: Stage,
    pub levels: Vec<Level>,
    build: Option<Build>,
    /// Frames since the dataset last changed.
    quiet: u32,
    pub total: u64,
    pub leaves: u32,
    pub leaf_rows: u64,
    pub box_min: [f32; 3],
    pub box_size: [f32; 3],
    pub group_bits: u32,
    /// Groups summed together (more than 64): team heat and Difference keep the rows.
    pub groups_merged: bool,
    /// What the sums are built (or being built) for, and the specs that could not be built for this load.
    pub spec: Spec,
    failed: Vec<Spec>,
    pub lane_bits: u32,
    /// The value's fixed-point scale (by value), for the frame's weights.
    pub scale: f32,
    /// The level the last frame drew from, and whether it did.
    pub active: Option<usize>,
    pub drew: bool,
    /// Why the last frame kept the rows (`HEAT3D_PRESUM_WHY=1` notes it when it changes).
    pub why: &'static str,
    /// When the build started, for the note when it is done.
    started: Option<std::time::Instant>,
    /// Card bytes held now (levels) and the most a build held for a while.
    pub held: u64,
    pub peak: u64,
    /// Card bytes the levels may take (`sums_budget`).
    budget: u64,
    /// Whether the room given to `step` is the card's account's (the page sent a budget); else `PRESUM_BYTES` caps it.
    pub budgeted: bool,
    tries: u32,
    /// Bound where a pass reads no finer level's sums (or no column); `dummy_rw` where it writes none (a
    /// buffer is never bound read-only and writable in one pass).
    dummy: wgpu::Buffer,
    dummy_rw: wgpu::Buffer,
    /// A buffer of the build the card refused (out of memory): the build stops before it is used.
    oom: std::cell::Cell<bool>,
    /// The rows a build step reads now (`next_step_rows`), where in its chunk the next step starts, the rows
    /// the step being encoded (or the last one) read, the card's time of its steps (`StepClock`), and the
    /// longest step (ms).
    pub step_rows: u64,
    row_at: u64,
    pub step_done: u64,
    clock: Option<StepClock>,
    pub step_ms_max: f32,
    /// The steps' times since the profile last took them (ms).
    pub step_times: Vec<f32>,
    /// Line builds: the segment starts' box, and whether the segments were laid on the ground.
    pub line_box: [f32; 6],
    pub ground: bool,
    /// `line_screen`'s view uniform and bind group, for the level they were made for.
    screen: Option<(usize, wgpu::Buffer, wgpu::BindGroup)>,
}

impl Presum {
    pub fn new(device: &wgpu::Device) -> Self {
        Self::of(device, Kind::Points)
    }

    pub fn of(device: &wgpu::Device, kind: Kind) -> Self {
        Self {
            kind,
            line_box: [0.0, 0.0, 0.0, 1.0, 1.0, 1.0],
            ground: false,
            screen: None,
            device: device.clone(),
            pipes: None,
            stage: Stage::Idle,
            levels: Vec::new(),
            build: None,
            quiet: 0,
            total: 0,
            leaves: 1,
            leaf_rows: 1,
            box_min: [0.0; 3],
            box_size: [1.0; 3],
            group_bits: 0,
            groups_merged: false,
            spec: Spec::default(),
            failed: Vec::new(),
            lane_bits: 0,
            scale: 1.0,
            active: None,
            drew: false,
            why: "",
            started: None,
            held: 0,
            peak: 0,
            budget: 0,
            budgeted: false,
            tries: 0,
            dummy: device.create_buffer(&wgpu::BufferDescriptor { label: Some("presum none"), size: 16, usage: wgpu::BufferUsages::STORAGE, mapped_at_creation: false }),
            dummy_rw: device.create_buffer(&wgpu::BufferDescriptor { label: Some("presum none (written)"), size: 16, usage: wgpu::BufferUsages::STORAGE, mapped_at_creation: false }),
            oom: std::cell::Cell::new(false),
            step_rows: if kind == Kind::Lines { LINE_STEP_START } else { STEP_START },
            row_at: 0,
            step_done: 0,
            clock: None,
            step_ms_max: 0.0,
            step_times: Vec::new(),
        }
    }

    /// The build's steps timed by the card (`StepClock`), where it has timestamps: sized by their time.
    pub fn timed(mut self, queue: &wgpu::Queue) -> Self {
        self.clock = StepClock::new(&self.device, queue);
        self
    }

    fn step_max(&self) -> u64 {
        env_f("HEAT3D_PRESUM_STEP_ROWS").map_or(if self.kind == Kind::Lines { LINE_STEP_ROWS } else { STEP_ROWS }, |v| (v as u64).max(1))
    }

    /// The rows the next steps read, from the steps timed since the last frame.
    fn learn_step(&mut self) {
        self.step_rows = self.step_rows.min(self.step_max());
        let Some(c) = self.clock.as_mut() else { return };
        let target = env_f("HEAT3D_PRESUM_STEP_MS").map_or(STEP_MS, |v| v as f32);
        for (rows, ms) in c.collect() {
            self.step_ms_max = self.step_ms_max.max(ms);
            if self.step_times.len() < 4096 {
                self.step_times.push(ms);
            }
            if ms > STEP_SLOW_MS {
                crate::note(&format!("viewport: a heat sums build step took the card {ms:.0} ms for {rows} rows; the next read fewer"));
            }
            if rows > 0 {
                self.step_rows = next_step_rows(self.step_rows, rows, ms, target, self.step_max());
            }
        }
    }

    /// The chunk ranges the next step reads from chunk `i` at `self.row_at`: (chunk, first row in it, rows),
    /// `self.step_rows` in all (`HEAT3D_PRESUM_STEP_ROWS` caps it), and where the step after starts.
    fn ranges_this_step(&self, chunks: &[Option<GpuChunk>], i: usize) -> (Vec<(usize, u64, u64)>, usize, u64) {
        let mut left = self.step_rows.min(self.step_max()).max(1);
        let (mut ci, mut at) = (i, self.row_at);
        let mut out = Vec::new();
        while ci < chunks.len() && left > 0 {
            let rows = chunks[ci].as_ref().map_or(0, |c| c.rows as u64);
            if at >= rows {
                ci += 1;
                at = 0;
                continue;
            }
            let mut n = (rows - at).min(left);
            if at + n < rows {
                // A step that ends inside the chunk ends on a whole `STEP_ALIGN` (the next one is bound from there).
                n = ((at + n) / STEP_ALIGN * STEP_ALIGN).saturating_sub(at).max(STEP_ALIGN.min(rows - at));
            }
            out.push((ci, at, n));
            left = left.saturating_sub(n);
            at += n;
            if at >= rows {
                ci += 1;
                at = 0;
            }
        }
        (out, ci, at)
    }

    pub fn enabled() -> bool {
        std::env::var("HEAT3D_PRESUM").as_deref() != Ok("off")
    }

    /// `HEAT3D_PRESUM` for points, `HEAT3D_LINE_PRESUM` for lines: off, on (wherever they can), or unset;
    /// for lines also `auto` (as the heat's unset: where they cost less).
    pub fn env_mode(&self) -> Option<String> {
        std::env::var(if self.kind == Kind::Lines { "HEAT3D_LINE_PRESUM" } else { "HEAT3D_PRESUM" }).ok()
    }

    /// Whether the sums are built. Line sums only when asked (`HEAT3D_LINE_PRESUM=auto|on`): their build
    /// still costs frames of up to a second at 50 to 100 million rows (docs/heat-binning.md).
    pub fn on(&self) -> bool {
        match self.kind {
            Kind::Points => self.env_mode().as_deref() != Some("off"),
            Kind::Lines => matches!(self.env_mode().as_deref(), Some("auto" | "on")),
        }
    }

    /// The load changed (a chunk came or went, a new dataset): the sums are dropped and built again once it settles.
    pub fn invalidate(&mut self) {
        self.failed.clear();
        self.drop_sums();
    }

    fn drop_sums(&mut self) {
        self.screen = None;
        self.levels.clear();
        self.build = None;
        self.stage = Stage::Idle;
        self.quiet = 0;
        self.active = None;
        self.held = 0;
        self.tries = 0;
    }

    /// The sums a frame needs (a lane, a value): kept where the built ones serve it, else built again
    /// for it once the load is still. False where they cannot be (tried for this load and failed).
    pub fn want(&mut self, spec: &Spec) -> bool {
        if self.spec.serves(spec) {
            return !self.failed.contains(&self.spec);
        }
        if self.failed.contains(spec) {
            return false;
        }
        self.drop_sums();
        self.spec = spec.clone();
        true
    }

    /// This frame draws every row, and why.
    pub fn keep_rows(&mut self, why: &'static str) {
        if std::env::var("HEAT3D_PRESUM_WHY").as_deref() == Ok("1") && why != self.why {
            let what = if self.kind == Kind::Lines { "line heat" } else { "heat" };
            crate::note(&format!("viewport: {what} from the rows: {why}"));
        }
        self.drew = false;
        self.why = why;
        if why != "building" {
            self.active = None;
        }
    }

    /// The active level's cells as a chunk.
    pub fn chunk(&self) -> Option<&GpuChunk> {
        self.active.and_then(|k| self.levels.get(k)).map(|l| &l.chunk)
    }

    /// Card bytes the levels hold, and each cell's.
    pub fn bytes(&self) -> u64 {
        self.levels.iter().map(|l| l.cells as u64 * self.per_cell()).sum()
    }

    /// Bytes a cell of these sums takes.
    pub fn per_cell(&self) -> u64 {
        self.kind.cell_bytes(self.leaves) + self.spec.extra_bytes()
    }

    pub fn json(&self) -> String {
        let cells: Vec<String> = self.levels.iter().map(|l| l.cells.to_string()).collect();
        format!(
            "{{\"stage\":{:?},\"levels\":[{}],\"leaves\":{},\"cellBytes\":{},\"bytes\":{},\"buildPeak\":{},\"groupBits\":{},\"groupsMerged\":{},\"lane\":{:?},\"laneBits\":{},\"weight\":{:?},\"active\":{},\"drew\":{},\"why\":{:?},\"stepRows\":{},\"stepMsMax\":{:.2}}}",
            self.stage.name(),
            cells.join(","),
            self.leaves,
            self.per_cell(),
            self.bytes(),
            self.peak,
            self.group_bits,
            self.groups_merged,
            self.spec.lane,
            self.lane_bits,
            self.spec.weight,
            self.active.map_or(-1, |k| k as i64),
            self.drew,
            self.why,
            self.step_rows,
            self.step_ms_max
        )
    }

    fn pipes(&mut self) -> &Pipes {
        if self.pipes.is_none() {
            // The heat's sums as the browser builds them; the line sums (desktop only) in a module of their own.
            let m = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("presum"), source: wgpu::ShaderSource::Wgsl(include_str!("../wgsl/presum.wgsl").into()) });
            let lines = self.kind == Kind::Lines;
            let ml = lines.then(|| {
                let src = concat!(include_str!("../wgsl/presum.wgsl"), "\n", include_str!("../wgsl/presum_line.wgsli"));
                self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("line sums"), source: wgpu::ShaderSource::Wgsl(src.into()) })
            });
            let mk = |m: &wgpu::ShaderModule, entry: &str| {
                self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                    label: Some(entry),
                    layout: None,
                    module: m,
                    entry_point: Some(entry),
                    compilation_options: Default::default(),
                    cache: None,
                })
            };
            let line = |entry: &str| ml.as_ref().map(|m| mk(m, entry));
            self.pipes = Some(Pipes {
                keys: mk(&m, "csKeys"),
                compact: mk(&m, "csCompact"),
                accum_rows: mk(&m, "csAccumRows"),
                accum_cells: mk(&m, "csAccumCells"),
                finish: mk(&m, "csFinish"),
                weights: mk(&m, "csWeights"),
                line_keys: line("csLineKeys"),
                line_accum: line("csLineAccum"),
                line_level: line("csLineLevel"),
                line_finish: line("csLineFinish"),
                line_weights: line("csLineWeights"),
                line_screen: line("csLineScreen"),
            });
        }
        self.pipes.as_ref().unwrap()
    }

    /// A buffer of the build; one the card has no room for sets `oom` (the build stops, the rows are drawn).
    fn buffer(&self, label: &str, bytes: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
        let scope = self.device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let b = self.device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size: bytes.max(16).next_multiple_of(16), usage, mapped_at_creation: false });
        if let Some(e) = pollster::block_on(scope.pop()) {
            if !self.oom.replace(true) {
                crate::report_memory("viewport: no room on the card for the heat sums", &format!("{label} ({bytes} bytes): {e}"));
            }
        }
        b
    }

    /// Whether a buffer of the build was refused since the last check; the build is then let go.
    fn refused(&mut self) -> bool {
        if self.oom.replace(false) {
            self.off("card memory full");
            return true;
        }
        false
    }

    /// One step of the build, encoded into the frame (`STEP_ROWS` rows at most). `chunks`: the load's
    /// chunks (all present, none dropped, else nothing is built); `groups`: the frame's group count;
    /// `room`: card bytes the sums may take (`Renderer::sums_room`: half of what the card's account leaves the heat).
    #[allow(clippy::too_many_arguments)]
    pub fn step(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, chunks: &[Option<GpuChunk>], dropped: u64, groups: u32, room: u64, lines: Option<&LineSrc>) {
        self.learn_step();
        let before = self.stage;
        self.step_done = 0;
        if let Some(c) = self.clock.as_mut() {
            c.begin(encoder);
        }
        self.step_inner(encoder, queue, chunks, dropped, groups, room, lines);
        // Work was encoded where rows were read, or a level was made (its cells' passes).
        let work = self.step_done > 0 || matches!(before, Stage::UpCount(_) | Stage::Keys(_) | Stage::Accum(_)) && before != self.stage;
        let rows = self.step_done;
        if let Some(c) = self.clock.as_mut() {
            c.end(encoder, rows, work);
        }
        // Each step's stage and rows in the log (`HEAT3D_PRESUM_TRACE=1`): the last one before a hang.
        if work && std::env::var("HEAT3D_PRESUM_TRACE").as_deref() == Ok("1") {
            let mem = crate::dred::vram_mb(&self.device).map_or(String::new(), |[u, b, o]| format!(", card {u} of {b} MB, system {o} MB"));
            crate::note(&format!("viewport: {:?} sums step {before:?} -> {:?}, {rows} rows (step {}), timed {:?} ms{mem}", self.kind, self.stage, self.step_rows, self.step_times));
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn step_inner(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, chunks: &[Option<GpuChunk>], dropped: u64, groups: u32, room: u64, lines: Option<&LineSrc>) {
        if !self.on() {
            return;
        }
        if self.kind == Kind::Lines && lines.is_none() {
            return;
        }
        self.quiet = self.quiet.saturating_add(1);
        let quiet = env_f("HEAT3D_PRESUM_QUIET").map_or(QUIET_FRAMES, |v| v as u32);
        match self.stage {
            Stage::Off | Stage::Ready => {}
            Stage::Idle => {
                if self.quiet < quiet || chunks.is_empty() {
                    return;
                }
                let total: u64 = chunks.iter().flatten().map(|c| c.rows as u64).sum();
                let min_rows = env_f("HEAT3D_PRESUM_MIN_ROWS").map_or(MIN_ROWS, |v| v as u64);
                if dropped > 0 || chunks.iter().any(|c| c.is_none()) || total < min_rows || total > u32::MAX as u64 {
                    self.stage = Stage::Off;
                    self.why = "load not whole or too small";
                    return;
                }
                if room < MIN_ROOM {
                    self.stage = Stage::Off;
                    self.why = "card memory";
                    return;
                }
                // The lane's and the value's columns on every chunk first (the page sends them as it does a filter's).
                let has = |name: &str| name.is_empty() || chunks.iter().flatten().all(|c| c.columns.contains_key(name));
                if !has(&self.spec.lane) || !has(&self.spec.weight) {
                    self.why = "columns not in";
                    return;
                }
                if let Some(l) = lines {
                    if (0..chunks.len()).any(|i| !l.starts.contains_key(&i)) {
                        // Waits for every chunk's segment starts (they come after the rows).
                        self.why = "line starts not in";
                        return;
                    }
                    self.line_box = l.line_box;
                    self.ground = l.ground;
                }
                let gb = group_bits(groups.max(1));
                let lb = (!self.spec.lane.is_empty()) as u32;
                self.begin(chunks, total, gb.unwrap_or(0), gb.is_none(), env_f("HEAT3D_PRESUM_BITS").map_or(TOP_BITS, |v| v as u32), lb);
            }
            Stage::Keys(i) => {
                if i < chunks.len() {
                    // `step_rows` rows (sized by the card's time), a chunk's part or several chunks.
                    let (ranges, next, at) = self.ranges_this_step(chunks, i);
                    for (ci, off, n) in ranges {
                        let Some(c) = chunks[ci].as_ref() else { return self.off("a chunk went") };
                        let starts = lines.and_then(|l| l.starts.get(&c.index));
                        if self.kind == Kind::Lines && starts.is_none() {
                            return self.off("line starts went");
                        }
                        self.rows_pass(encoder, queue, c, true, starts, off, n);
                        self.step_done += n;
                    }
                    self.row_at = at;
                    self.stage = Stage::Keys(next);
                } else {
                    self.compact(encoder, queue, 0);
                    let b = self.build.as_ref().unwrap();
                    encoder.copy_buffer_to_buffer(&b.hash, b.counter_at(0), &b.read, 0, COUNTER_WORDS * 4);
                    self.stage = Stage::Count;
                }
            }
            Stage::Count => {
                let Some(w) = self.read_back(0) else { return };
                let (cells, failed, max_group, max_lane, max_abs, not_whole) = (w[0], w[1], w[2], w[3], f32::from_bits(w[4]), w[5]);
                if std::env::var("HEAT3D_PRESUM_WHY").as_deref() == Ok("1") {
                    crate::note(&format!("viewport: heat sums counted: {cells} cells, failed {failed}, groups to {max_group}, lanes to {max_lane}, |value| to {max_abs}, lane not whole {not_whole}"));
                }
                let b = self.build.as_ref().unwrap();
                let (top, slots, gb, merged, lb) = (b.top, b.slots, b.group_bits, b.groups_merged, b.lane_bits);
                if !merged && max_group >= (1 << gb) {
                    // More groups than the frame said: keys with room for them, or the groups summed together.
                    let gb2 = group_bits(max_group);
                    return self.begin(chunks, self.total, gb2.unwrap_or(0), gb2.is_none(), top, lb);
                }
                if lb > 0 {
                    // The lane's column: whole numbers, as many lanes as the keys have bits for.
                    if not_whole != 0 {
                        return self.fail("the lane's column holds more than whole numbers");
                    }
                    match lane_bits(max_lane) {
                        None => return self.fail("the lane's column has too many values"),
                        Some(lb2) if lb2 > lb => return self.begin(chunks, self.total, gb, merged, top, lb2),
                        _ => {}
                    }
                }
                if !self.spec.weight.is_empty() {
                    match value_scale(max_abs) {
                        Some(sc) => {
                            self.build.as_mut().unwrap().scale = sc;
                            self.scale = sc;
                        }
                        None => return self.fail("the value is not a number everywhere"),
                    }
                }
                if failed != 0 || cells as u64 * 10 > slots as u64 * 7 || cells as f64 > self.total as f64 * MAX_CELL_SHARE {
                    if top <= 4 || self.tries > 8 {
                        return self.off("cells too many for the hash");
                    }
                    return self.begin(chunks, self.total, gb, merged, top - 1, lb);
                }
                let budget = sums_budget(room, self.peak, self.budgeted, env_f("HEAT3D_PRESUM_BYTES").map(|v| v as u64));
                let extra = self.spec.extra_bytes() + self.kind.cell_bytes(1) - cell_bytes(1);
                if cells as u64 * (cell_bytes(1) + extra) > budget {
                    return self.off("card memory");
                }
                self.budget = budget;
                self.leaves = env_f("HEAT3D_PRESUM_LEAVES").map_or_else(|| leaves_for(cells as u64, budget, extra), |v| (v as u32).clamp(1, LEAVES_MAX));
                self.leaf_rows = leaf_rows(self.total, self.leaves);
                self.level_buffers(cells);
                if self.refused() {
                    return;
                }
                self.build.as_mut().unwrap().counts.push(cells);
                self.row_at = 0;
                self.stage = Stage::Accum(0);
            }
            Stage::Accum(i) => {
                if i < chunks.len() {
                    // `step_rows` rows (sized by the card's time), a chunk's part or several chunks.
                    let (ranges, next, at) = self.ranges_this_step(chunks, i);
                    for (ci, off, n) in ranges {
                        let Some(c) = chunks[ci].as_ref() else { return self.off("a chunk went") };
                        let starts = lines.and_then(|l| l.starts.get(&c.index));
                        if self.kind == Kind::Lines && starts.is_none() {
                            return self.off("line starts went");
                        }
                        self.rows_pass(encoder, queue, c, false, starts, off, n);
                        self.step_done += n;
                    }
                    self.row_at = at;
                    self.stage = Stage::Accum(next);
                } else {
                    self.finish_level(encoder, queue, 0);
                    if self.refused() {
                        return;
                    }
                    self.up(encoder, queue, 1);
                }
            }
            Stage::UpCount(k) => {
                let Some(w) = self.read_back(k) else { return };
                if w[COUNTER_WORDS as usize + 1] != 0 {
                    // Level k - 1's sums failed (a key not found, a length past 32 bits): the levels before it.
                    return self.drop_last(w[COUNTER_WORDS as usize + 1]);
                }
                let cells = w[0];
                if w[1] != 0 || cells == 0 {
                    return self.off("a level did not build");
                }
                if self.bytes() + cells as u64 * self.per_cell() > self.budget {
                    // The levels built so far: the farthest views draw more cells, or the rows.
                    return self.done();
                }
                self.level_buffers(cells);
                if self.refused() {
                    return;
                }
                let b = self.build.as_mut().unwrap();
                b.counts.push(cells);
                encoder.clear_buffer(b.sums.as_ref().unwrap(), 0, Some(cells as u64 * 24));
                if let Some(l) = b.lsums.as_ref() {
                    encoder.clear_buffer(l, 0, Some(cells as u64 * LSUM_WORDS * 4));
                }
                // Level k's rows (level k - 1's cells) into its cells, then the next level.
                self.level_pass(encoder, queue, k, false);
                self.finish_level(encoder, queue, k);
                if self.refused() {
                    return;
                }
                self.up(encoder, queue, k + 1);
            }
            Stage::Last => {
                let Some(w) = self.read_back(0) else { return };
                if w[COUNTER_WORDS as usize + 1] != 0 {
                    return self.drop_last(w[COUNTER_WORDS as usize + 1]);
                }
                self.done();
            }
        }
    }

    /// The last level's sums failed: kept without it (none left: not built).
    fn drop_last(&mut self, code: u32) {
        self.levels.pop();
        self.held = self.bytes();
        if self.levels.is_empty() {
            return self.off(if code == 3 { "a sum past 32 bits" } else { "a level did not build" });
        }
        crate::note(&format!("viewport: heat sums stop at {} levels (the next failed, code {code})", self.levels.len()));
        self.done();
    }


    /// The sums cannot be built for this spec on this load: every row is drawn while it is wanted.
    fn fail(&mut self, why: &'static str) {
        self.failed.push(self.spec.clone());
        self.off(why);
    }

    fn off(&mut self, why: &'static str) {
        crate::note(&format!("viewport: heat sums not built ({why}); every row is drawn"));
        self.build = None;
        self.levels.clear();
        self.held = 0;
        self.stage = Stage::Off;
        self.why = why;
    }

    /// A build from the start: the box, the bits, the hash.
    fn begin(&mut self, chunks: &[Option<GpuChunk>], total: u64, gb: u32, merged: bool, top: u32, lb: u32) {
        self.tries += 1;
        self.row_at = 0;
        self.screen = None;
        self.levels.clear();
        self.total = total;
        let mut lo = [f32::INFINITY; 3];
        let mut hi = [f32::NEG_INFINITY; 3];
        for c in chunks.iter().flatten() {
            for k in 0..3 {
                lo[k] = lo[k].min(c.aabb_min[k]);
                hi[k] = hi[k].max(c.aabb_min[k] + c.aabb_size[k]);
            }
        }
        self.box_min = lo;
        self.box_size = [0, 1, 2].map(|k| (hi[k] - lo[k]).max(1e-6));
        self.group_bits = gb;
        self.groups_merged = merged;
        self.lane_bits = lb;
        // Slots: twice the cells the finest level could have, at most 2^25 (the rows' count bounds it too).
        let limits = self.device.limits();
        let max_words = (limits.max_storage_buffer_binding_size as u64).min(limits.max_buffer_size) / 4;
        // One buffer holds three words a slot and the counters: a quarter of the binding at most.
        let cap = (total * 2).next_power_of_two().min(1 << 24).min((max_words / 4 + 1).next_power_of_two() / 2).max(1 << 12) as u32;
        let usage = wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::COPY_SRC;
        let hash = self.buffer("presum hash", (cap as u64 * 3 + MAX_LEVELS as u64 * COUNTER_WORDS) * 4, usage);
        let read = self.buffer("presum read", READ_WORDS * 4, wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST);
        if self.refused() {
            return;
        }
        self.build = Some(Build {
            hash,
            sums: None,
            read,
            read_state: Arc::new(AtomicU8::new(READ_FREE)),
            slots: cap,
            params: Vec::new(),
            top,
            group_bits: gb,
            groups_merged: merged,
            chunks: chunks.len(),
            counts: Vec::new(),
            leaf_counts: None,
            positions: None,
            prefix_out: None,
            cell_rows: None,
            lanes: None,
            lane_bits: lb,
            scale: 1.0,
            lsums: None,
            extra: None,
        });
        self.peak = self.peak.max(cap as u64 * 12);
        if self.started.is_none() {
            self.started = Some(std::time::Instant::now());
        }
        self.stage = Stage::Keys(0);
    }

    /// The finest level's cell edge (the axes that count), which the line sums' units and pieces follow.
    pub fn finest_edge(&self) -> f32 {
        // The finest level's own bits once it is built: after the build `bits_at` no longer knows the
        // top it settled on (a load whose finest level was too full is built coarser).
        let bits = self.levels.first().map_or_else(|| self.bits_at(0), |l| l.bits);
        cell_edge(self.box_size, bits, self.ground).max(1e-20)
    }

    /// World length of one fixed-point unit of a line cell's leaves.
    pub fn line_unit(&self) -> f32 {
        self.finest_edge() / LINE_UNITS
    }

    fn bits_at(&self, level: usize) -> [u32; 3] {
        let b = self.build.as_ref().map_or(TOP_BITS, |b| b.top);
        let room = 31 - self.group_bits - self.lane_bits;
        // Segments laid on the ground have no height: its bits go to the map's axes.
        let mut size = self.box_size;
        if self.kind == Kind::Lines && self.ground {
            size[1] = 0.0;
        }
        grid_bits(size, b, room).map(|x| x.saturating_sub(level as u32))
    }

    /// The line passes' own uniform (`LineParams` in presum_line.wgsli): line0 the starts' box min and a
    /// fixed-point unit's length, line1 its size and the ground, line2 the finest cell's edge and the
    /// most pieces a segment.
    fn line_params(&self, queue: &wgpu::Queue) -> wgpu::Buffer {
        let edge = self.finest_edge();
        let mut w = [0f32; 12];
        w[..3].copy_from_slice(&self.line_box[..3]);
        w[3] = edge / LINE_UNITS;
        w[4..7].copy_from_slice(&self.line_box[3..]);
        w[7] = self.ground as u32 as f32;
        w[8] = edge;
        w[9] = LINE_PIECES;
        let buf = self.buffer("line sums params", 48, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        queue.write_buffer(&buf, 0, bytemuck::cast_slice(&w));
        buf
    }

    /// The pass's uniforms (`Params` in the shader): the source's box, this level's bits, the counters.
    fn params(&self, queue: &wgpu::Queue, level: usize, src: Option<&GpuChunk>, src_count: u32, first_row: u64, window: (u32, u32)) -> wgpu::Buffer {
        let bits = self.bits_at(level);
        let (cmin, csize) = src.map_or((self.box_min, self.box_size), |c| (c.aabb_min, c.aabb_size));
        let mut w = [0u32; (PARAM_BYTES / 4) as usize];
        for k in 0..3 {
            w[k] = cmin[k].to_bits();
            w[4 + k] = csize[k].to_bits();
            w[8 + k] = self.box_min[k].to_bits();
            w[12 + k] = (65535.0 / self.box_size[k]).to_bits();
            w[16 + k] = 16 - bits[k];
            w[20 + k] = bits[k];
        }
        w[19] = self.group_bits;
        w[23] = (1u32 << self.group_bits) - 1;
        let slots = self.build.as_ref().map_or(1, |b| b.slots);
        w[24..28].copy_from_slice(&[slots - 1, self.leaves, src_count, first_row as u32]);
        w[28..32].copy_from_slice(&[self.leaf_rows.min(u32::MAX as u64) as u32, src.is_none() as u32, window.0, window.1]);
        w[32] = slots * 3 + level as u32 * COUNTER_WORDS as u32;
        w[33] = slots * 3 + level.saturating_sub(1) as u32 * COUNTER_WORDS as u32;
        let scale = self.build.as_ref().map_or(self.scale, |b| b.scale);
        w[36..40].copy_from_slice(&[self.lane_bits, (!self.spec.weight.is_empty()) as u32, scale.to_bits(), src_count]);
        let buf = self.buffer("presum params", PARAM_BYTES, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        queue.write_buffer(&buf, 0, bytemuck::cast_slice(&w));
        buf
    }

    fn dispatch(pass: &mut wgpu::ComputePass<'_>, n: u64) {
        let groups = n.div_ceil(256).max(1) as u32;
        let x = groups.min(32768);
        pass.dispatch_workgroups(x, groups.div_ceil(x), 1);
    }

    /// `group` with each buffer bound from an offset, for a size (None: to its end).
    #[allow(clippy::type_complexity)]
    fn group_at(&self, pipe: &wgpu::ComputePipeline, entries: &[(u32, &wgpu::Buffer, (u64, Option<u64>))]) -> wgpu::BindGroup {
        let e: Vec<wgpu::BindGroupEntry> = entries
            .iter()
            .map(|(b, buf, (offset, size))| wgpu::BindGroupEntry {
                binding: *b,
                resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: buf, offset: *offset, size: size.and_then(std::num::NonZeroU64::new) }),
            })
            .collect();
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("presum rows"), layout: &pipe.get_bind_group_layout(0), entries: &e })
    }

    fn group(&self, pipe: &wgpu::ComputePipeline, entries: &[(u32, &wgpu::Buffer)]) -> wgpu::BindGroup {
        let e: Vec<wgpu::BindGroupEntry> = entries.iter().map(|(b, buf)| wgpu::BindGroupEntry { binding: *b, resource: buf.as_entire_binding() }).collect();
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("presum"), layout: &pipe.get_bind_group_layout(0), entries: &e })
    }

    /// A chunk's rows: their keys into the hash (`keys`), or into their cells.
    /// Rows [off, off + n) of a chunk: its buffers bound from row `off` (a multiple of `STEP_ALIGN`), so the
    /// shader reads rows 0..n of the binding and the leaves count from the chunk's start plus `off`.
    #[allow(clippy::too_many_arguments)]
    fn rows_pass(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, c: &GpuChunk, keys: bool, starts: Option<&wgpu::Buffer>, off: u64, n: u64) {
        let params = self.params(queue, 0, Some(c), n as u32, c.start as u64 + off, (0, 0));
        let range = |b: &wgpu::Buffer, bytes: u64| -> (u64, Option<u64>) {
            // A stand-in (`dummy`) or a buffer shorter than the rows is bound whole.
            if b.size() < (off + n) * bytes {
                (0, None)
            } else {
                (off * bytes, Some(n * bytes))
            }
        };
        let pos = range(&c.positions, 8);
        if let Some(st) = starts.filter(|_| self.kind == Kind::Lines) {
            let lp = self.line_params(queue);
            self.pipes();
            let p = self.pipes.as_ref().unwrap();
            let b = self.build.as_ref().unwrap();
            let (pipe, g) = if keys {
                (p.line_keys.as_ref().unwrap(), self.group_at(p.line_keys.as_ref().unwrap(), &[(0, &params, (0, None)), (1, &c.positions, pos), (3, &b.hash, (0, None)), (18, &lp, (0, None)), (19, st, range(st, 12))]))
            } else {
                let w = (0, None);
                let g = self.group_at(
                    p.line_accum.as_ref().unwrap(),
                    &[(0, &params, w), (1, &c.positions, pos), (3, &b.hash, w), (7, b.sums.as_ref().unwrap(), w), (8, b.leaf_counts.as_ref().unwrap(), w), (18, &lp, w), (19, st, range(st, 12)), (20, b.lsums.as_ref().unwrap(), w)],
                );
                (p.line_accum.as_ref().unwrap(), g)
            };
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some(if keys { "line sums keys" } else { "line sums accum" }), timestamp_writes: None });
            pass.set_pipeline(pipe);
            pass.set_bind_group(0, &g, &[]);
            Self::dispatch(&mut pass, n);
            drop(pass);
            let b = self.build.as_mut().unwrap();
            b.params.push(params);
            b.params.push(lp);
            return;
        }
        self.pipes();
        let p = self.pipes.as_ref().unwrap();
        let b = self.build.as_ref().unwrap();
        let d = &self.dummy;
        let lane = c.columns.get(&self.spec.lane).unwrap_or(d);
        let value = c.columns.get(&self.spec.weight).unwrap_or(d);
        let w = (0, None);
        let g = if keys {
            self.group_at(&p.keys, &[(0, &params, w), (1, &c.positions, pos), (3, &b.hash, w), (11, lane, range(lane, 4)), (12, value, range(value, 4)), (15, d, w)])
        } else {
            self.group_at(
                &p.accum_rows,
                &[
                    (0, &params, w),
                    (1, &c.positions, pos),
                    (3, &b.hash, w),
                    (7, b.sums.as_ref().unwrap(), w),
                    (8, b.leaf_counts.as_ref().unwrap(), w),
                    (11, lane, range(lane, 4)),
                    (12, value, range(value, 4)),
                    (14, b.cell_rows.as_ref().unwrap_or(&self.dummy_rw), w),
                ],
            )
        };
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some(if keys { "presum keys" } else { "presum accum" }), timestamp_writes: None });
        pass.set_pipeline(if keys { &p.keys } else { &p.accum_rows });
        pass.set_bind_group(0, &g, &[]);
        Self::dispatch(&mut pass, n);
        drop(pass);
        self.build.as_mut().unwrap().params.push(params);
    }

    /// Level k - 1's cells as rows of level k: keys (`keys`), or into its cells.
    fn level_pass(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, k: usize, keys: bool) {
        let src_cells = self.levels[k - 1].cells;
        let params = self.params(queue, k, None, src_cells, 0, (0, 0));
        self.pipes();
        let p = self.pipes.as_ref().unwrap();
        let b = self.build.as_ref().unwrap();
        let src = &self.levels[k - 1];
        let d = &self.dummy;
        let lanes = src.lanes.as_ref().unwrap_or(d);
        let lines = self.kind == Kind::Lines && !keys;
        let g = if keys {
            self.group(&p.keys, &[(0, &params), (1, &src.chunk.positions), (3, &b.hash), (11, d), (12, d), (15, lanes)])
        } else if lines {
            self.group(
                p.line_level.as_ref().unwrap(),
                &[
                    (0, &params),
                    (1, &src.chunk.positions),
                    (2, &src.prefix),
                    (3, &b.hash),
                    (7, b.sums.as_ref().unwrap()),
                    (8, b.leaf_counts.as_ref().unwrap()),
                    (20, b.lsums.as_ref().unwrap()),
                    (22, src.extra.as_ref().unwrap()),
                ],
            )
        } else {
            self.group(
                &p.accum_cells,
                &[
                    (0, &params),
                    (1, &src.chunk.positions),
                    (2, &src.prefix),
                    (3, &b.hash),
                    (7, b.sums.as_ref().unwrap()),
                    (8, b.leaf_counts.as_ref().unwrap()),
                    (13, src.rows.as_ref().unwrap_or(d)),
                    (14, b.cell_rows.as_ref().unwrap_or(&self.dummy_rw)),
                    (15, lanes),
                ],
            )
        };
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("presum level"), timestamp_writes: None });
        pass.set_pipeline(if keys {
            &p.keys
        } else if lines {
            p.line_level.as_ref().unwrap()
        } else {
            &p.accum_cells
        });
        pass.set_bind_group(0, &g, &[]);
        Self::dispatch(&mut pass, src_cells as u64);
        drop(pass);
        self.build.as_mut().unwrap().params.push(params);
    }

    /// The hash's keys listed as level k's cells; its counters copied out for reading.
    fn compact(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, k: usize) {
        let params = self.params(queue, k, None, 0, 0, (0, 0));
        self.pipes();
        let p = self.pipes.as_ref().unwrap();
        let b = self.build.as_ref().unwrap();
        let g = self.group(&p.compact, &[(0, &params), (3, &b.hash)]);
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("presum compact"), timestamp_writes: None });
        pass.set_pipeline(&p.compact);
        pass.set_bind_group(0, &g, &[]);
        Self::dispatch(&mut pass, b.slots as u64);
        drop(pass);
        self.build.as_mut().unwrap().params.push(params);
    }

    /// Buffers for the level about to be summed: its leaves' counts (by value: two words a leaf, and
    /// its prefix sums and rows apart), positions, lanes, and the position sums (cleared).
    fn level_buffers(&mut self, cells: u32) {
        let usage = wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST;
        let value = !self.spec.weight.is_empty();
        let leaf_words = cells as u64 * self.leaves as u64 * if value { 2 } else { 1 };
        let leaf_counts = self.buffer("presum leaves", leaf_words * 4, usage);
        let positions = self.buffer("presum cells", cells as u64 * 8, usage);
        let prefix_out = value.then(|| self.buffer("presum value sums", cells as u64 * self.leaves as u64 * 4, usage));
        let cell_rows = value.then(|| self.buffer("presum cell rows", cells as u64 * 4, usage));
        let lanes = (!self.spec.lane.is_empty()).then(|| self.buffer("presum lanes", cells as u64 * 4, usage));
        let b = self.build.as_ref().unwrap();
        let need = cells as u64 * 24;
        let sums = match b.sums.as_ref() {
            Some(s) if s.size() >= need => None,
            _ => Some(self.buffer("presum sums", need, usage)),
        };
        let lines = self.kind == Kind::Lines;
        let lneed = cells as u64 * LSUM_WORDS * 4;
        let lsums = (lines && b.lsums.as_ref().is_none_or(|s| s.size() < lneed)).then(|| self.buffer("line sums", lneed, usage));
        let extra = lines.then(|| self.buffer("line cells", cells as u64 * EXTRA_WORDS * 4, usage));
        let b = self.build.as_mut().unwrap();
        if let Some(s) = sums {
            b.sums = Some(s);
        }
        if let Some(s) = lsums {
            b.lsums = Some(s);
        }
        b.extra = extra;
        b.leaf_counts = Some(leaf_counts);
        b.positions = Some(positions);
        b.prefix_out = prefix_out;
        b.cell_rows = cell_rows;
        b.lanes = lanes;
    }

    /// Level k's cells summed: leaves into prefix sums, positions, lanes; the level kept.
    fn finish_level(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, k: usize) {
        let cells = *self.build.as_ref().unwrap().counts.last().unwrap();
        let params = self.params(queue, k, None, cells, 0, (0, 0));
        let lane = !self.spec.lane.is_empty();
        let lines = self.kind == Kind::Lines;
        // The frame's weights, then each cell's lane as the split's column (`filterValues` slot 1); a line
        // cell's are three: on screen (the bin's, made a frame), its length in the window, its caps.
        let weights = self.buffer("presum weights", cells as u64 * 4 * if lines { 3 } else if lane { 2 } else { 1 }, wgpu::BufferUsages::STORAGE);
        if self.oom.get() {
            return;
        }
        self.pipes();
        let p = self.pipes.as_ref().unwrap();
        let b = self.build.as_ref().unwrap();
        let (leaf_counts, positions) = (b.leaf_counts.clone().unwrap(), b.positions.clone().unwrap());
        let (prefix_out, cell_rows, lanes) = (b.prefix_out.clone(), b.cell_rows.clone(), b.lanes.clone());
        let g = if lines {
            self.group(
                p.line_finish.as_ref().unwrap(),
                &[(0, &params), (3, &b.hash), (7, b.sums.as_ref().unwrap()), (8, &leaf_counts), (9, &positions), (20, b.lsums.as_ref().unwrap()), (21, b.extra.as_ref().unwrap())],
            )
        } else {
            self.group(
                &p.finish,
                &[
                    (0, &params),
                    (3, &b.hash),
                    (7, b.sums.as_ref().unwrap()),
                    (8, &leaf_counts),
                    (9, &positions),
                    (10, &weights),
                    (14, cell_rows.as_ref().unwrap_or(&self.dummy_rw)),
                    (16, lanes.as_ref().unwrap_or(&self.dummy_rw)),
                    (17, prefix_out.as_ref().unwrap_or(&self.dummy_rw)),
                ],
            )
        };
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("presum finish"), timestamp_writes: None });
        pass.set_pipeline(if lines { p.line_finish.as_ref().unwrap() } else { &p.finish });
        pass.set_bind_group(0, &g, &[]);
        Self::dispatch(&mut pass, cells as u64);
        drop(pass);
        self.build.as_mut().unwrap().params.push(params);
        let bits = self.bits_at(k);
        let extra = self.build.as_mut().unwrap().extra.take();
        let mut columns = std::collections::HashMap::new();
        if let Some(l) = lanes.as_ref() {
            columns.insert(self.spec.lane.clone(), l.clone());
        }
        let chunk = GpuChunk {
            index: if lines { LINE_SUM_CHUNK } else { PRESUM_CHUNK } as usize,
            start: 0,
            rows: cells as usize,
            aabb_min: self.box_min,
            aabb_size: self.box_size,
            time_min: 0.0,
            time_scale: 1.0,
            life_scale: 1.0,
            positions,
            times: None,
            pass_bits: None,
            pass_keys: Vec::new(),
            columns,
            values: Some(weights),
            values_key: String::new(),
            split_slot: if lane { 1 } else { -1 },
            weight_slot: 0,
            bytes: cells as u64 * self.per_cell(),
        };
        // By value the leaves' 64-bit sums are let go once their prefix sums are made.
        let prefix = prefix_out.unwrap_or(leaf_counts);
        self.levels.push(Level { chunk, prefix, rows: cell_rows, lanes, cells, bits, extra, window: None });
        self.held = self.bytes();
        self.peak = self.peak.max(self.held);
    }

    /// The next coarser level k: its keys from level k - 1's cells; done when no axis has bits left
    /// or the level is a handful of cells.
    fn up(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, k: usize) {
        let prev = self.levels[k - 1].cells;
        let b = self.build.as_ref().unwrap();
        // Line sums: level k - 1's counters after its sums (a length past 32 bits fails them), read with
        // level k's, or alone for the last level.
        let lines = self.kind == Kind::Lines;
        if lines {
            encoder.copy_buffer_to_buffer(&b.hash, b.counter_at(k - 1), &b.read, COUNTER_WORDS * 4, COUNTER_WORDS * 4);
        }
        if k >= MAX_LEVELS || self.levels[k - 1].bits.iter().all(|&b| b == 0) || prev <= 64 {
            if lines {
                self.stage = Stage::Last;
                return;
            }
            return self.done();
        }
        encoder.clear_buffer(&b.hash, 0, Some(b.slots as u64 * 4));
        let (hash, read, at) = (b.hash.clone(), b.read.clone(), b.counter_at(k));
        self.level_pass(encoder, queue, k, true);
        self.compact(encoder, queue, k);
        encoder.copy_buffer_to_buffer(&hash, at, &read, 0, COUNTER_WORDS * 4);
        self.stage = Stage::UpCount(k);
    }

    fn done(&mut self) {
        if let Some(b) = self.build.take() {
            self.scale = b.scale;
        }
        self.stage = Stage::Ready;
        let cells: Vec<String> = self.levels.iter().map(|l| l.cells.to_string()).collect();
        let took = self.started.take().map_or(0.0, |t| t.elapsed().as_secs_f64());
        crate::note(&format!(
            "viewport: {} sums built for {} rows in {took:.1} s: {} levels ({} cells), {} leaves, {} groups bits{}, lane {:?} ({} bits), value {:?}, {} MB ({} B a cell)",
            if self.kind == Kind::Lines { "line heat" } else { "heat" },
            self.total,
            self.levels.len(),
            cells.join(", "),
            self.leaves,
            self.group_bits,
            if self.groups_merged { " (groups summed)" } else { "" },
            self.spec.lane,
            self.lane_bits,
            self.spec.weight,
            self.bytes() >> 20,
            self.per_cell()
        ));
    }

    /// After the frame's submit: a counter copy waiting is mapped.
    pub fn submitted(&mut self) {
        if let Some(c) = self.clock.as_mut() {
            c.submitted();
        }
        let Some(b) = self.build.as_ref() else { return };
        if !matches!(self.stage, Stage::Count | Stage::UpCount(_) | Stage::Last) || b.read_state.load(Ordering::Acquire) != READ_FREE {
            return;
        }
        b.read_state.store(READ_MAPPING, Ordering::Release);
        let state = b.read_state.clone();
        b.read.slice(..).map_async(wgpu::MapMode::Read, move |r| state.store(if r.is_ok() { READ_MAPPED } else { READ_FAILED }, Ordering::Release));
    }

    /// Level k's counters once they are read back (never waited for).
    fn read_back(&mut self, _k: usize) -> Option<[u32; READ_WORDS as usize]> {
        let b = self.build.as_ref()?;
        match b.read_state.load(Ordering::Acquire) {
            READ_MAPPED => {
                let w = {
                    let d = b.read.slice(..).get_mapped_range().ok()?;
                    let w: &[u32] = bytemuck::cast_slice(&d);
                    let mut out = [0u32; READ_WORDS as usize];
                    out.copy_from_slice(&w[..READ_WORDS as usize]);
                    out
                };
                b.read.unmap();
                b.read_state.store(READ_FREE, Ordering::Release);
                Some(w)
            }
            READ_FAILED => {
                self.off("a read-back failed");
                None
            }
            _ => None,
        }
    }

    /// The frame's weights on level `k`: each cell's rows in leaves [a, b), made where they changed.
    pub fn weights(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, k: usize, a: u32, b: u32) {
        if self.levels[k].window == Some((a, b)) {
            return;
        }
        let cells = self.levels[k].cells;
        let params = self.params(queue, k, None, cells, 0, (a, b));
        self.pipes();
        let p = self.pipes.as_ref().unwrap();
        let l = &self.levels[k];
        let lp = l.extra.is_some().then(|| self.line_params(queue));
        let (pipe, g) = match (l.extra.as_ref(), lp.as_ref()) {
            (Some(extra), Some(lp)) => (p.line_weights.as_ref().unwrap(), self.group(p.line_weights.as_ref().unwrap(), &[(0, &params), (8, &l.prefix), (10, l.chunk.values.as_ref().unwrap()), (18, lp), (22, extra)])),
            _ => (&p.weights, self.group(&p.weights, &[(0, &params), (8, &l.prefix), (10, l.chunk.values.as_ref().unwrap())])),
        };
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("presum weights"), timestamp_writes: None });
        pass.set_pipeline(pipe);
        pass.set_bind_group(0, &g, &[]);
        Self::dispatch(&mut pass, cells as u64);
        drop(pass);
        self.levels[k].window = Some((a, b));
    }

    /// Line cells: each cell's weight on screen for the bin pass (`csLineScreen`), from the frame's view.
    /// `view`: the view-projection relative to the camera `eye` (16 floats), then radius, proj5, heat width and height, the least and
    /// most half width in pixels, the ground's height, a cap's share; `flags`: perspective, ground, conserve.
    pub fn line_screen(&mut self, encoder: &mut wgpu::CommandEncoder, queue: &wgpu::Queue, k: usize, view: &[f32; 24], flags: [u32; 3], eye: &[f32]) {
        let cells = self.levels[k].cells;
        let mut w = [0u32; 32];
        for (i, v) in view.iter().enumerate() {
            w[i] = v.to_bits();
        }
        w[24..27].copy_from_slice(&flags);
        w[27] = cells;
        for (i, v) in eye[..3].iter().enumerate() {
            w[28 + i] = v.to_bits();
        }
        self.pipes();
        if self.screen.as_ref().is_none_or(|s| s.0 != k) {
            let params = self.params(queue, k, None, cells, 0, (0, 0));
            let sp = self.buffer("line sums view", 128, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
            let p = self.pipes.as_ref().unwrap();
            let l = &self.levels[k];
            let g = self.group(p.line_screen.as_ref().unwrap(), &[(0, &params), (1, &l.chunk.positions), (10, l.chunk.values.as_ref().unwrap()), (22, l.extra.as_ref().unwrap()), (23, &sp)]);
            self.screen = Some((k, sp, g));
        }
        let (_, sp, g) = self.screen.as_ref().unwrap();
        queue.write_buffer(sp, 0, bytemuck::cast_slice(&w));
        let p = self.pipes.as_ref().unwrap();
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("line sums on screen"), timestamp_writes: None });
        pass.set_pipeline(p.line_screen.as_ref().unwrap());
        pass.set_bind_group(0, g, &[]);
        Self::dispatch(&mut pass, cells as u64);
    }

    /// Whether the build is waiting for a read-back (the renderer polls the device meanwhile).
    pub fn reading(&self) -> bool {
        self.build.as_ref().is_some_and(|b| b.read_state.load(Ordering::Acquire) == READ_MAPPING)
    }

    pub fn building(&self) -> bool {
        !matches!(self.stage, Stage::Idle | Stage::Ready | Stage::Off)
    }

    pub fn build_chunks(&self) -> usize {
        self.build.as_ref().map_or(0, |b| b.chunks)
    }
}

/// The CPU's sums of the same rows (tests): level 0 of `grid_bits`, keyed as the shader keys them.
/// Rows: global quantised x, y, z and group; their global row is their index.
#[cfg(test)]
pub fn sums_cpu(rows: &[[u32; 4]], bits: [u32; 3], gb: u32, leaves: u32, leaf_rows: u64) -> std::collections::BTreeMap<u32, (Vec<u32>, [u64; 3])> {
    let mut m: std::collections::BTreeMap<u32, (Vec<u32>, [u64; 3])> = Default::default();
    for (i, r) in rows.iter().enumerate() {
        let c = [r[0] >> (16 - bits[0]), r[1] >> (16 - bits[1]), r[2] >> (16 - bits[2])];
        let key = (((c[0] << (bits[1] + bits[2])) | (c[1] << bits[2]) | c[2]) << gb) | (r[3] & ((1 << gb) - 1));
        let leaf = ((i as u64 / leaf_rows) as u32).min(leaves - 1);
        let e = m.entry(key).or_insert_with(|| (vec![0; leaves as usize], [0; 3]));
        e.0[leaf as usize] += 1;
        for k in 0..3 {
            e.1[k] += r[k] as u64;
        }
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    /// In the app the sums take the room the card's account gives them, not 1 GiB: a load whose cells need more is
    /// summed, with every leaf; without a budget (and with `HEAT3D_PRESUM_BYTES`) the old cap stays.
    #[test]
    fn sums_take_the_accounts_room() {
        const GIB: u64 = 1 << 30;
        let peak = 300 << 20;
        // 80M cells of an open map: 1.3 GB at one leaf, past 1 GiB.
        let cells = 80_000_000u64;
        let need = |budget: u64| cells * cell_bytes(1) <= budget;
        let old = sums_budget(6 * GIB, peak, false, None);
        assert_eq!(old, PRESUM_BYTES);
        assert!(!need(old), "1 GiB turns these sums off (\"card memory\")");
        let app = sums_budget(12 * GIB, peak, true, None);
        assert_eq!(app, 12 * GIB - peak);
        assert!(need(app));
        // And with 16 time leaves (a window cuts at most a sixteenth of the rows on each side).
        assert_eq!(leaves_for(cells, app, 0), 16);
        // The room is the limit: a nearly full card gives what it has.
        assert_eq!(sums_budget(GIB / 2, peak, true, None), GIB / 2 - peak);
        assert_eq!(sums_budget(peak / 2, peak, true, None), 0);
        // The variable caps it either way.
        assert_eq!(sums_budget(12 * GIB, peak, true, Some(GIB)), GIB);
    }

    /// A build step is sized by the card's time it took (2026-12-14: whole 10M-row chunks a step lost
    /// the device or took seconds): a slow step shrinks the next at once, a fast one at most doubles it,
    /// within the least and the most, in whole aligned parts.
    #[test]
    fn steps_follow_the_cards_time() {
        // 1M rows in 40 ms, aiming at 4: a tenth.
        assert_eq!(next_step_rows(1 << 20, 1 << 20, 40.0, 4.0, 32 << 20), 102_400 / STEP_ALIGN * STEP_ALIGN);
        // A step of seconds: the least.
        assert_eq!(next_step_rows(4 << 20, 4 << 20, 3300.0, 4.0, 32 << 20), STEP_MIN);
        // Fast: twice the last at most, never past the most.
        assert_eq!(next_step_rows(1 << 20, 1 << 20, 0.1, 4.0, 32 << 20), 2 << 20);
        assert_eq!(next_step_rows(32 << 20, 32 << 20, 0.1, 4.0, 32 << 20), 32 << 20);
        // No time read (0 ms): doubled, within the most.
        assert_eq!(next_step_rows(1 << 16, 1 << 16, 0.0, 4.0, 4 << 20), 1 << 17);
        for (last, ms) in [(STEP_MIN, 1e9f32), (STEP_MIN, 1e-6), (3 << 20, 7.0)] {
            let n = next_step_rows(last, last, ms, 4.0, 4 << 20);
            assert!(n >= STEP_MIN && n <= 4 << 20 && n % STEP_ALIGN == 0, "{n}");
        }
    }

    #[test]
    fn grid_bits_make_cubes_within_the_key() {
        // A CS2-sized map: 5,000 across, 320 high; two groups' bits.
        let b = grid_bits([5000.0, 320.0, 5000.0], 12, 29);
        assert_eq!(b.iter().sum::<u32>(), 29);
        assert_eq!(b, [10, 8, 11]);
        // A flat map: the height gets no bits; a cube all the same.
        assert_eq!(grid_bits([1000.0, 0.0, 1000.0], 12, 31), [12, 0, 12]);
        assert_eq!(grid_bits([10.0, 10.0, 10.0], 10, 31), [10, 10, 10]);
        assert_eq!(grid_bits([10.0, 10.0, 10.0], 12, 30), [10, 10, 10]);
    }

    #[test]
    fn groups_fit_six_bits() {
        assert_eq!(group_bits(1), Some(1));
        assert_eq!(group_bits(2), Some(2));
        assert_eq!(group_bits(63), Some(6));
        assert_eq!(group_bits(64), None);
        assert_eq!(group_bits(0), Some(0));
    }

    #[test]
    fn leaves_follow_the_cells_not_the_rows() {
        // 2M cells in 1 GiB: 32 leaves (140 B a cell); 20M cells: 8 (44 B); the rows never enter.
        assert_eq!(leaves_for(2_000_000, 1 << 30, 0), 32);
        assert_eq!(leaves_for(4_250_000, 1 << 30, 0), 16);
        assert_eq!(leaves_for(20_000_000, 1 << 30, 0), 2);
        assert_eq!(leaves_for(200_000_000, 1 << 30, 0), 1);
        // A lane and a value take 12 B a cell more: fewer leaves in the same budget.
        assert_eq!((leaves_for(6_500_000, 1 << 30, 0), leaves_for(6_500_000, 1 << 30, 12)), (16, 8));
        assert_eq!(cell_bytes(32), 140);
        assert_eq!(cell_bytes(1), 16);
        // A leaf is whole blocks.
        assert_eq!(leaf_rows(400_000_000, 32) % BLOCK, 0);
        assert!(leaf_rows(400_000_000, 32) * 32 >= 400_000_000);
    }

    #[test]
    fn specs_serve_frames_that_need_no_more() {
        let plain = Spec::default();
        let lane = Spec { lane: "weapon".into(), weight: String::new() };
        let value = Spec { lane: String::new(), weight: "damage".into() };
        // Sums with a lane draw frames with or without it; never a frame by another column or weighed.
        assert!(lane.serves(&plain) && lane.serves(&lane));
        assert!(!plain.serves(&lane));
        assert!(!lane.serves(&Spec { lane: "map".into(), weight: String::new() }));
        // A value is all or nothing: counted rows are not summed values.
        assert!(!plain.serves(&value) && !value.serves(&plain) && value.serves(&value));
        assert_eq!((plain.extra_bytes(), lane.extra_bytes(), value.extra_bytes()), (0, 8, 4));
    }

    #[test]
    fn lanes_and_values_fit_their_bits() {
        assert_eq!(lane_bits(0), Some(1));
        assert_eq!(lane_bits(1), Some(1));
        assert_eq!(lane_bits(2), Some(2));
        assert_eq!(lane_bits(1023), Some(10));
        assert_eq!(lane_bits(1024), None);
        // The largest value lands at or under 2^30 steps, a power of two (exact for every row).
        for m in [1e-6f32, 0.37, 1.0, 3.0, 1000.0, 7.5e9] {
            let s = value_scale(m).unwrap();
            assert!(m * s <= VALUE_STEPS && m * s > VALUE_STEPS / 2.0, "{m}: {s}");
            assert_eq!(s.log2().fract(), 0.0);
        }
        assert_eq!(value_scale(0.0), Some(1.0));
        assert_eq!(value_scale(f32::INFINITY), None);
        assert_eq!(value_scale(f32::NAN), None);
    }

    #[test]
    fn a_window_is_whole_leaves_and_the_rows_it_cuts() {
        let total = 1000 * BLOCK;
        let lr = leaf_rows(total, 10);
        assert_eq!(lr, 100 * BLOCK);
        // Everything: every leaf, nothing cut.
        assert_eq!(split_window(0, total, lr, 10, total), Some(Window { a: 0, b: 10, edges: vec![] }));
        // From the start to the middle of leaf 3: leaves 0..3 and the rows of leaf 3 up to the end.
        let w = split_window(0, 350 * BLOCK, lr, 10, total).unwrap();
        assert_eq!((w.a, w.b), (0, 3));
        assert_eq!(w.edges, vec![(300 * BLOCK, 350 * BLOCK)]);
        // A window inside one leaf has no whole leaf: the rows draw it.
        assert_eq!(split_window(120 * BLOCK, 180 * BLOCK, lr, 10, total), None);
        // Both ends cut: rows on either side, never more than a leaf each.
        let w = split_window(150 * BLOCK + 7, 720 * BLOCK + 3, lr, 10, total).unwrap();
        assert_eq!((w.a, w.b), (2, 7));
        assert_eq!(w.edges, vec![(150 * BLOCK + 7, 200 * BLOCK), (700 * BLOCK, 720 * BLOCK + 3)]);
        // Every row once: the leaves' rows and the cut rows are the window's.
        let leaves_rows = (w.b - w.a) as u64 * lr;
        let cut: u64 = w.edges.iter().map(|e| e.1 - e.0).sum();
        assert_eq!(leaves_rows + cut, 720 * BLOCK + 3 - (150 * BLOCK + 7));
        // A last leaf shorter than the others (the rows not a multiple).
        let total = 1000 * BLOCK - 5;
        let w = split_window(0, total, lr, 10, total).unwrap();
        assert_eq!((w.a, w.b, w.edges.len()), (0, 10, 0));
    }

    #[test]
    fn edges_keep_the_plan_blocks_that_touch_them() {
        // Two chunks of 8 blocks each, every block planned, the window from block 3 of chunk 0 into chunk 1.
        let chunk = 8 * BLOCK as u32;
        let starts: Vec<u32> = (0..8).map(|b| b * BLOCK as u32).collect();
        let plan = vec![
            PlanEntry { chunk: 0, min_row: 3 * BLOCK as u32, max_row: chunk, starts: starts[3..].to_vec() },
            PlanEntry { chunk: 1, min_row: 0, max_row: chunk, starts: starts.clone() },
        ];
        let start_of = |c: u32| Some(c as u64 * chunk as u64);
        // Rows [3.5 blocks, 6 blocks) and [10 blocks, 11.25 blocks).
        let edges = [(3 * BLOCK + BLOCK / 2, 6 * BLOCK), (10 * BLOCK, 11 * BLOCK + BLOCK / 4)];
        let out = edge_plan(&plan, start_of, &edges);
        assert_eq!(out.len(), 2);
        assert_eq!((out[0].chunk, out[0].min_row as u64, out[0].max_row as u64), (0, 3 * BLOCK + BLOCK / 2, 6 * BLOCK));
        assert_eq!(out[0].starts, starts[3..6].to_vec());
        assert_eq!((out[1].chunk, out[1].min_row as u64, out[1].max_row as u64), (1, 2 * BLOCK, 3 * BLOCK + BLOCK / 4));
        assert_eq!(out[1].starts, starts[2..4].to_vec());
        // The rows drawn are the edges' rows exactly.
        let drawn: u64 = out.iter().map(|e| entry_rows(e, chunk as u64)).sum();
        assert_eq!(drawn, edges.iter().map(|e| e.1 - e.0).sum::<u64>());
    }

    #[test]
    fn levels_follow_the_sprite_not_the_rows() {
        // Cells halve each level: 4.9, 2.4, 1.2 units ... the coarsest within an eighth of the radius.
        let edges: Vec<f32> = (0..8).map(|k| 1.2 * (1u32 << k) as f32).collect();
        assert_eq!(choose_level(&edges, 40.0, 0.125, None), Some(2));
        assert_eq!(choose_level(&edges, 400.0, 0.125, None), Some(5));
        // Smaller than the finest cell allows: the rows.
        assert_eq!(choose_level(&edges, 5.0, 0.125, None), None);
        // A level kept near its edge, both ways: no flip-flop between two levels frame to frame.
        assert_eq!(choose_level(&edges, 37.0, 0.125, Some(2)), Some(2));
        assert_eq!(choose_level(&edges, 37.0, 0.125, None), Some(1));
        assert_eq!(choose_level(&edges, 40.0, 0.125, Some(1)), Some(1));
        assert_eq!(choose_level(&edges, 60.0, 0.125, Some(1)), Some(2));
    }

    #[test]
    fn the_held_radius_is_the_screens_where_sprites_are_held() {
        let v = View { perspective: true, proj5: 1.5, heat_w: 1000.0, heat_h: 600.0, max_px: 24.0, radius: 30.0, camera: [0.0, 3000.0, 0.0], ground: false };
        // Far above the map: sprites of 30 units are a few texels, nothing held.
        let r = held_radius(&v, [-2500.0, 0.0, -2500.0], [2500.0, 320.0, 2500.0]).unwrap();
        assert_eq!(r, 30.0);
        // Close in over it: the nearest sprites are held at 24 texels, the cells against that.
        let near = View { camera: [0.0, 400.0, 0.0], ..v };
        let r = held_radius(&near, [-2500.0, 0.0, -2500.0], [2500.0, 320.0, 2500.0]).unwrap();
        assert!(r < 30.0 && r > 1.0, "{r}");
        // Inside the box: the rows.
        let inside = View { camera: [0.0, 100.0, 0.0], ..v };
        assert_eq!(held_radius(&inside, [-2500.0, 0.0, -2500.0], [2500.0, 320.0, 2500.0]), None);
        // The 2D map: the camera's height over the ground counts, the box's height does not.
        let flat = View { camera: [0.0, 100.0, 0.0], ground: true, ..v };
        assert!(held_radius(&flat, [-2500.0, 0.0, -2500.0], [2500.0, 320.0, 2500.0]).is_some());
        // Parallel: sprites as wide as the zoom makes them, held at max_px.
        let par = View { perspective: false, proj5: 2.0 / 5000.0, ..v };
        assert_eq!(held_radius(&par, [0.0; 3], [1.0; 3]), Some(30.0));
        let zoomed = View { perspective: false, proj5: 2.0 / 200.0, ..v };
        let r = held_radius(&zoomed, [0.0; 3], [1.0; 3]).unwrap();
        assert!((r - 24.0 / (2.0 / 200.0 * 300.0)).abs() < 1e-4, "{r}");
        // Cells on the 2D map ignore the height.
        assert_eq!(cell_edge([5000.0, 320.0, 5000.0], [11, 0, 10], true), 5000.0 / 1024.0);
        assert_eq!(cell_edge([5000.0, 320.0, 5000.0], [11, 0, 10], false), 320.0);
    }

    #[test]
    fn the_line_kernel_sums_to_the_line_profile() {
        // Along a line of sprites, each ring's chord adds up to the profile, for each profile in use.
        let shapes: Vec<Box<dyn Fn(f32) -> f32>> = vec![
            Box::new(|d| line_profile(1.0, 0.0, 1.0, false, None, d)),
            Box::new(|d| line_profile(1.0, 0.0, 2.0, true, None, d)),
            Box::new(|d| line_profile(1.0, 0.2, 0.5, false, None, d)),
            Box::new(|d| line_profile(0.8, 0.1, 1.0, false, Some(&[1.0, 0.9, 0.5, 0.1, 0.0]), d)),
        ];
        for (n, prof) in shapes.iter().enumerate() {
            let k = line_kernel(prof);
            // Numerically: the sprite integrated along a line at distance y, against the profile.
            let mut worst = 0f32;
            for i in 0..100 {
                let y = (i as f32 + 0.5) / 100.0;
                let steps = 4000;
                let mut sum = 0f64;
                for s in 0..steps {
                    let t = (s as f64 + 0.5) / steps as f64 * 2.0 - 1.0;
                    let rr = ((y as f64) * (y as f64) + t * t).sqrt();
                    if rr < 1.0 {
                        sum += k[((rr * KERNEL_RINGS as f64) as usize).min(KERNEL_RINGS - 1)] as f64 * 2.0 / steps as f64;
                    }
                }
                worst = worst.max((sum as f32 - prof(y)).abs());
            }
            assert!(worst < 0.03, "profile {n}: {worst}");
            // The sprite's heat is a unit of line's: its area integral is the profile's across.
            let area: f64 = (0..KERNEL_RINGS).map(|j| k[j] as f64 * std::f64::consts::PI * (((j + 1) * (j + 1) - j * j) as f64) / (KERNEL_RINGS * KERNEL_RINGS) as f64).sum();
            let across: f64 = (0..10000).map(|i| prof((i as f32 + 0.5) / 10000.0) as f64 * 2.0 / 10000.0).sum();
            assert!((area - across).abs() < across * 0.01, "profile {n}: {area} vs {across}");
        }
    }

    #[test]
    fn line_cells_are_held_against_the_drawn_width() {
        let v = View { perspective: false, proj5: 2.0 / 5000.0, heat_w: 1000.0, heat_h: 600.0, max_px: 24.0, radius: 3.0, camera: [0.0; 3], ground: true };
        // 3 units are 0.36 pixels: the line is drawn 2.5 pixels wide, 20.8 units.
        let r = held_line_radius(&v, 1.0, [0.0; 3], [1.0; 3]).unwrap();
        assert!((r - 2.5 / (2.0 / 5000.0 * 300.0)).abs() < 1e-3, "{r}");
        // Zoomed in until the radius is clamped at max_px.
        let z = View { proj5: 2.0 / 10.0, ..v };
        let r = held_line_radius(&z, 1.0, [0.0; 3], [1.0; 3]).unwrap();
        assert!((r - 24.0 / (2.0 / 10.0 * 300.0)).abs() < 1e-4, "{r}");
        // Perspective: held where the box is nearest; inside it, none.
        let p = View { perspective: true, proj5: 1.5, camera: [0.0, 3000.0, 0.0], ground: false, ..v };
        assert!(held_line_radius(&p, 1.0, [-2500.0, 0.0, -2500.0], [2500.0, 320.0, 2500.0]).unwrap() >= 3.0);
        let inside = View { camera: [0.0, 100.0, 0.0], ..p };
        assert_eq!(held_line_radius(&inside, 1.0, [-2500.0, 0.0, -2500.0], [2500.0, 320.0, 2500.0]), None);
    }

    #[test]
    fn sums_count_every_row_once_in_its_leaf() {
        // 10,000 rows of a walker: every window over whole leaves sums to its rows.
        let mut rows = Vec::new();
        let mut s = 12345u32;
        for i in 0..10_000u32 {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            rows.push([(i * 6) & 0xffff, s >> 16, (i * 13 + (s & 255)) & 0xffff, i % 3]);
        }
        let (leaves, lr) = (8u32, 1250u64);
        let m = sums_cpu(&rows, [6, 4, 6], 2, leaves, lr);
        let total: u32 = m.values().map(|e| e.0.iter().sum::<u32>()).sum();
        assert_eq!(total, 10_000);
        for a in 0..leaves {
            for b in a + 1..=leaves {
                let n: u32 = m.values().map(|e| e.0[a as usize..b as usize].iter().sum::<u32>()).sum();
                assert_eq!(n as u64, (b - a) as u64 * lr);
            }
        }
        // Fewer cells than rows: summing pays.
        assert!(m.len() < rows.len());
    }
}
