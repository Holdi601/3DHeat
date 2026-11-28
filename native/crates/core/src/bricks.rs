//! Heat bricks (Stage 6, 3D): heat over data of any size as an octree of bricks, for the cloud.
//!
//! The 3D twin of `tiles.rs`, built the same way from the same files:
//!
//! - Out of core: the row groups are streamed through once, every core binning
//!   one group's rows into a shared x/y/z leaf grid; rows are never held, so
//!   memory is the grid's, whatever the row count.
//! - Level `l` covers the extent with `2^l x 2^l` bricks across and as many up as
//!   the data's height needs, each brick 64 x 64 x 64 cells; each level is the next
//!   finer one summed 2 x 2 x 2. Cells are cubes: the extent is a cube on the
//!   largest of the three spans, cut off above the data's top.
//! - Coarse first: groups visited in the tiles' shuffled order; after the first
//!   sixteenth the coarse levels are published as an estimate (the sample scaled up).
//! - Keyed as tiles are (files, axes, filter, split, leaf level), plus the vertical
//!   column; keys start with `o` so a reader tells them from tile keys.
//! - Incremental as tiles are: a new filter starts from the cached octree whose
//!   filter differs least, reading only the groups the change can touch, and
//!   rewrites only the bricks whose cells changed (and their ancestors).
//! - On disk (`BrickStore`): one folder per key, `bricks.bin` and `meta.json`,
//!   evicted least recently used past a byte budget; a store of its own (the tile
//!   store adopts or removes every folder in its root).
//!
//! A brick's bytes: a 32-byte header, then a zstd frame of its cells, channel
//! after channel, layer (z) after layer, row (y) after row, u16 or u32:
//!
//! | at | size | field |
//! |----|------|-------|
//! | 0  | 4 | magic `H3DB` |
//! | 4  | 1 | version (1) |
//! | 5  | 1 | bytes per cell (2 or 4) |
//! | 6  | 1 | channels |
//! | 7  | 1 | flags (bit 0: estimate) |
//! | 8  | 1 | level |
//! | 12 | 4 | x |
//! | 16 | 4 | y |
//! | 20 | 4 | z |
//! | 24 | 4 | largest cell |
//! | 28 | 4 | cell bytes uncompressed |

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::AtomicU64 as AtomicBits;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Instant, SystemTime};

use anyhow::{anyhow, bail, Result};
use bytes::Bytes;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::filter::Clause;
use crate::parquet::{Kind, Out, Spec};
use crate::tiles::{canonical, clause_text, discover, may_differ, open_sources, parse_clauses, shuffled, side_channels, wants_of, Source, TileQuery, TileRead, SAMPLE_SHARE, SPLIT_GRID_BYTES, SPLIT_NAMED};
use crate::tiletable::Want;

pub const BRICK: usize = 64;
pub const BRICK_CELLS: usize = BRICK * BRICK * BRICK;
pub const MAGIC: &[u8; 4] = b"H3DB";
pub const HEADER: usize = 32;
/// Level 4: 1024 cells across (a full cube of them is 4 GiB a channel).
pub const MAX_LEVEL: u32 = 4;
pub const DEFAULT_LEVEL: u32 = 3;
/// The first published estimate covers levels 0..ESTIMATE_LEVELS.
pub const ESTIMATE_LEVELS: u32 = 3;

/// `level << 56 | z << 38 | y << 19 | x`.
pub fn brick_id(level: u32, x: u32, y: u32, z: u32) -> u64 {
    (level as u64) << 56 | (z as u64) << 38 | (y as u64) << 19 | x as u64
}

/// (level, x, y, z) of a brick id.
pub fn brick_of(id: u64) -> (u32, u32, u32, u32) {
    ((id >> 56) as u32, (id & 0x7_ffff) as u32, ((id >> 19) & 0x7_ffff) as u32, ((id >> 38) & 0x3_ffff) as u32)
}

/// What an octree is of: a tile query's files, x/y, filter, split and leaf level, plus the vertical column.
#[derive(Debug, Clone, Default)]
pub struct BrickQuery {
    pub tiles: TileQuery,
    pub z: String,
}

impl BrickQuery {
    /// Everything but the filter: queries with equal bases can start from each other.
    pub fn base(&self) -> String {
        format!("heat-bricks-1\u{1d}{}\u{1d}{}", self.tiles.base(), self.z)
    }

    /// The filter hash, `o` and 24 hex digits: equal queries, equal keys.
    pub fn key(&self) -> String {
        let f: Vec<String> = canonical(&self.tiles.filter).iter().map(clause_text).collect();
        let h = Sha256::digest(format!("{}\u{1d}{}", self.base(), f.join("\u{1d}")).as_bytes());
        format!("o{}", h.iter().take(12).map(|b| format!("{b:02x}")).collect::<String>())
    }
}

/// Whether a key names an octree (else a tile pyramid).
pub fn is_brick_key(key: &str) -> bool {
    key.starts_with('o')
}

/// An octree's description, on disk as `meta.json`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Meta {
    pub key: String,
    pub base: String,
    pub filter: Vec<String>,
    /// The cube's corner: x and y as tiles, z its bottom; `size` its side.
    pub x0: f64,
    pub y0: f64,
    pub z0: f64,
    pub size: f64,
    pub leaf_level: u32,
    /// Leaf cells up that hold data (the rest of the cube is above every row).
    pub z_cells: u32,
    pub channels: u32,
    pub channel_names: Vec<String>,
    #[serde(default)]
    pub other: bool,
    pub rows_total: u64,
    pub rows_counted: u64,
    pub level_max: Vec<u32>,
    pub how: String,
    pub delta_base: String,
    pub groups: u64,
    pub groups_read: u64,
    pub first_ms: f64,
    pub total_ms: f64,
    /// Per level, brick `(z * s + y) * s + x` (s = 2^l) -> [offset, length] in `bricks.bin`; empty bricks absent.
    pub index: Vec<HashMap<u32, [u64; 2]>>,
    pub bytes: u64,
    #[serde(default)]
    pub bricks_written: u64,
    /// The files' x, y and z spans from their statistics: [x lo, x hi, y lo, y hi, z lo, z hi].
    #[serde(default)]
    pub span: Vec<f64>,
}

/// Bricks up at level `l` of an octree whose leaf `leaf` holds `z_cells` cells up.
pub fn bricks_up(z_cells: u32, leaf: u32, l: u32) -> u32 {
    let per = (BRICK as u64) << (leaf - l.min(leaf));
    (z_cells as u64).div_ceil(per).max(1) as u32
}

// ---------------------------------------------------------------- bricks

/// Encodes one brick of `cells` (channel after channel, 64^3 each, z then y then x).
pub fn encode_brick(level: u32, x: u32, y: u32, z: u32, channels: usize, cells: &[u32], estimate: bool) -> Vec<u8> {
    let max = cells.iter().copied().max().unwrap_or(0);
    let wide = max > u16::MAX as u32;
    let raw: Vec<u8> = if wide { cells.iter().flat_map(|v| v.to_le_bytes()).collect() } else { cells.iter().flat_map(|&v| (v as u16).to_le_bytes()).collect() };
    let zb = zstd::bulk::compress(&raw, 3).expect("zstd on memory");
    let mut out = Vec::with_capacity(HEADER + zb.len());
    out.extend_from_slice(MAGIC);
    out.push(1);
    out.push(if wide { 4 } else { 2 });
    out.push(channels as u8);
    out.push(estimate as u8);
    out.push(level as u8);
    out.extend_from_slice(&[0, 0, 0]);
    out.extend_from_slice(&x.to_le_bytes());
    out.extend_from_slice(&y.to_le_bytes());
    out.extend_from_slice(&z.to_le_bytes());
    out.extend_from_slice(&max.to_le_bytes());
    out.extend_from_slice(&(raw.len() as u32).to_le_bytes());
    out.extend_from_slice(&zb);
    out
}

/// A decoded brick.
#[derive(Debug, Clone)]
pub struct Brick {
    pub level: u32,
    pub x: u32,
    pub y: u32,
    pub z: u32,
    pub channels: usize,
    pub estimate: bool,
    pub max: u32,
    pub cells: Vec<u32>,
}

pub fn decode_brick(b: &[u8]) -> Result<Brick> {
    if b.len() < HEADER || &b[..4] != MAGIC || b[4] != 1 {
        bail!("not a heat brick");
    }
    let width = b[5] as usize;
    let channels = b[6] as usize;
    let raw_len = u32::from_le_bytes(b[28..32].try_into()?) as usize;
    if !(width == 2 || width == 4) || channels == 0 || raw_len != BRICK_CELLS * channels * width {
        bail!("bad heat brick header");
    }
    let raw = zstd::bulk::decompress(&b[HEADER..], raw_len)?;
    let cells: Vec<u32> = if width == 4 {
        raw.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect()
    } else {
        raw.chunks_exact(2).map(|c| u16::from_le_bytes(c.try_into().unwrap()) as u32).collect()
    };
    Ok(Brick {
        level: b[8] as u32,
        x: u32::from_le_bytes(b[12..16].try_into()?),
        y: u32::from_le_bytes(b[16..20].try_into()?),
        z: u32::from_le_bytes(b[20..24].try_into()?),
        channels,
        estimate: b[7] & 1 != 0,
        max: u32::from_le_bytes(b[24..28].try_into()?),
        cells,
    })
}

fn header_max(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[24..28].try_into().unwrap())
}

// ---------------------------------------------------------------- the grid

/// One level's cells: `n x n` across, `nz` up (whole bricks), every channel; cell
/// `((c * nz + z) * n + y) * n + x`.
struct Grid {
    n: usize,
    nz: usize,
    channels: usize,
    cells: Vec<u32>,
}

impl Grid {
    fn new(n: usize, nz: usize, channels: usize) -> Self {
        Self { n, nz, channels, cells: vec![0u32; n * n * nz * channels] }
    }
    fn atomics(&self) -> &[AtomicU32] {
        // SAFETY: AtomicU32 has u32's size and alignment; while the slice is shared every access goes through it.
        unsafe { std::slice::from_raw_parts(self.cells.as_ptr() as *const AtomicU32, self.cells.len()) }
    }
}

/// `g` summed 2 x 2 x 2 into a grid of `nz` cells up (cells past the finer one's top are zero).
fn downsample(g: &Grid, nz: usize) -> Grid {
    let (n, nc) = (g.n, g.n / 2);
    let mut out = Grid::new(nc, nz, g.channels);
    out.cells.par_chunks_mut(nc).enumerate().for_each(|(r, dst)| {
        let y = r % nc;
        let z = (r / nc) % nz;
        let c = r / nc / nz;
        let mut acc = vec![0u64; nc];
        for dz in 0..2 {
            let sz = z * 2 + dz;
            if sz >= g.nz {
                continue;
            }
            for dy in 0..2 {
                let row = ((c * g.nz + sz) * n + y * 2 + dy) * n;
                let src = &g.cells[row..row + n];
                for (x, a) in acc.iter_mut().enumerate() {
                    *a += src[x * 2] as u64 + src[x * 2 + 1] as u64;
                }
            }
        }
        for (d, a) in dst.iter_mut().zip(acc) {
            *d = a.min(u32::MAX as u64) as u32;
        }
    });
    out
}

/// Levels 0..=leaf from the leaf grid, each the next finer summed 2 x 2 x 2.
fn octree(leaf: Grid, leaf_level: u32, z_cells: u32) -> Vec<Grid> {
    let mut out = vec![leaf];
    for l in (0..leaf_level).rev() {
        let nz = bricks_up(z_cells, leaf_level, l) as usize * BRICK;
        let g = downsample(out.last().unwrap(), nz);
        out.push(g);
    }
    out.reverse();
    out
}

/// The cells of brick (bx, by, bz) of `g`, channel after channel; None when all are zero.
fn brick_cells(g: &Grid, bx: usize, by: usize, bz: usize) -> Option<Vec<u32>> {
    let mut buf = vec![0u32; BRICK_CELLS * g.channels];
    let mut any = false;
    for c in 0..g.channels {
        for z in 0..BRICK {
            for y in 0..BRICK {
                let src = ((c * g.nz + bz * BRICK + z) * g.n + by * BRICK + y) * g.n + bx * BRICK;
                let dst = c * BRICK_CELLS + (z * BRICK + y) * BRICK;
                let s = &g.cells[src..src + BRICK];
                any |= s.iter().any(|&v| v != 0);
                buf[dst..dst + BRICK].copy_from_slice(s);
            }
        }
    }
    any.then_some(buf)
}

/// One level's bricks, encoded: (index in the level, bytes), empty ones left out.
fn encode_level(g: &Grid, level: u32, estimate: bool, scale: f64) -> Vec<(u32, Vec<u8>)> {
    let s = g.n / BRICK;
    let bz = g.nz / BRICK;
    (0..s * s * bz)
        .into_par_iter()
        .filter_map(|i| {
            let (x, y, z) = (i % s, (i / s) % s, i / s / s);
            let mut cells = brick_cells(g, x, y, z)?;
            if scale != 1.0 {
                for v in cells.iter_mut() {
                    *v = ((*v as f64) * scale).round().min(u32::MAX as f64) as u32;
                }
            }
            Some((i as u32, encode_brick(level, x as u32, y as u32, z as u32, g.channels, &cells, estimate)))
        })
        .collect()
}

/// An octree's bricks, packed: the bytes of `bricks.bin`, its index, each level's largest cell.
struct Packed {
    pack: Vec<u8>,
    index: Vec<HashMap<u32, [u64; 2]>>,
    level_max: Vec<u32>,
    written: u64,
}

fn pack_full(levels: &[Grid]) -> Packed {
    let mut out = Packed { pack: Vec::new(), index: Vec::new(), level_max: Vec::new(), written: 0 };
    for (l, g) in levels.iter().enumerate() {
        out.level_max.push(g.cells.par_iter().copied().max().unwrap_or(0));
        let mut idx = HashMap::new();
        for (i, b) in encode_level(g, l as u32, false, 1.0) {
            idx.insert(i, [out.pack.len() as u64, b.len() as u64]);
            out.pack.extend_from_slice(&b);
            out.written += 1;
        }
        out.index.push(idx);
    }
    out
}

// ---------------------------------------------------------------- reading the files

struct Frame {
    x0: f64,
    y0: f64,
    z0: f64,
    cell: f64,
    n: usize,
    /// Cells up holding data (rows above them are out).
    z_cells: usize,
    /// The grid's cells up (whole bricks).
    nz: usize,
}

/// The cube the files' x/y/z statistics span: (x0, y0, z0, size, z span), and the spans.
fn extent(sources: &[Source], x: &str, y: &str, z: &str) -> Result<(f64, f64, f64, f64, f64, Vec<f64>)> {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for s in sources {
        for g in 0..s.file.row_groups() {
            for (k, col) in [x, y, z].iter().enumerate() {
                let (a, b) = s.file.group_span(g, col).ok_or_else(|| anyhow!("no statistics for {col}: the extent needs them"))?;
                lo[k] = lo[k].min(a);
                hi[k] = hi[k].max(b);
            }
        }
    }
    if !lo.iter().all(|v| v.is_finite()) {
        bail!("no rows");
    }
    let span = |k: usize| hi[k] - lo[k];
    let size = span(0).max(span(1)).max(span(2)).max(1e-6) * 1.000_01;
    let (cx, cy) = ((lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5);
    let spans = vec![lo[0], hi[0], lo[1], hi[1], lo[2], hi[2]];
    Ok((cx - size * 0.5, cy - size * 0.5, lo[2] - size * 0.000_005, size, span(2), spans))
}

/// Leaf cells up for a z span in a cube of `size` at `n` cells across.
fn z_cells_for(zspan: f64, size: f64, n: usize) -> usize {
    (((zspan + size * 0.000_005) / size * n as f64).floor() as usize + 1).min(n)
}

/// Bins one row group's rows that `clauses` keep, adding `sign` (1, or u32::MAX to subtract);
/// `touched` (a bit per leaf brick) gets the bricks a row went into.
#[allow(clippy::too_many_arguments)]
fn bin_group(src: &Source, g: usize, q: &BrickQuery, names: &[String], clauses: &[Clause], f: &Frame, grid: &[AtomicU32], sign: u32, touched: Option<&[AtomicBits]>) -> Result<u64> {
    let t = &q.tiles;
    let mut specs = vec![Spec { name: t.x.clone(), kind: Kind::F64 }, Spec { name: t.y.clone(), kind: Kind::F64 }, Spec { name: q.z.clone(), kind: Kind::F64 }];
    let sides = t.split.as_ref().and_then(|s| s.sides.as_ref());
    if let Some(s) = &t.split {
        specs.push(Spec { name: s.column.clone(), kind: Kind::Dict });
    }
    if let Some(d) = sides {
        if !d.session.is_empty() {
            specs.push(Spec { name: d.session.clone(), kind: Kind::Dict });
        }
        if !d.round.is_empty() {
            specs.push(Spec { name: d.round.clone(), kind: if d.round_numeric { Kind::F64 } else { Kind::Dict } });
        }
    }
    let cols = src.file.read_group_where(g, &specs, clauses)?;
    let (Out::F64(xs), Out::F64(ys), Out::F64(zs)) = (&cols[0], &cols[1], &cols[2]) else { bail!("x/y/z not numeric") };
    let channel: Option<(Vec<i32>, &[u32])> = match (&t.split, cols.get(3)) {
        (Some(_), Some(Out::Dict(d))) => Some((d.labels.iter().map(|l| names.iter().position(|v| v == l).unwrap_or(names.len()) as i32).collect(), &d.ids)),
        _ => None,
    };
    let per_row: Option<Vec<i32>> = match (sides, cols.get(3)) {
        (Some(d), Some(Out::Dict(team))) => Some(side_channels(d, names, team, &cols[4..])?),
        _ => None,
    };
    let (n, nz) = (f.n, f.nz);
    let inv = 1.0 / f.cell;
    let vol = n * n * nz;
    let side = n / BRICK;
    let mut mine = vec![0u64; if touched.is_some() { (side * side * (nz / BRICK)).div_ceil(64) } else { 0 }];
    let mut counted = 0u64;
    for i in 0..xs.len() {
        let cx = ((xs[i] - f.x0) * inv).floor();
        let cy = ((ys[i] - f.y0) * inv).floor();
        let cz = ((zs[i] - f.z0) * inv).floor();
        if !(cx >= 0.0 && cy >= 0.0 && cz >= 0.0 && cx < n as f64 && cy < n as f64 && cz < f.z_cells as f64) {
            continue;
        }
        let c = match (&per_row, &channel) {
            (Some(p), _) if p[i] < 0 => continue,
            (Some(p), _) => p[i] as usize,
            (None, Some((map, ids))) if map[ids[i] as usize] < 0 => continue,
            (None, Some((map, ids))) => map[ids[i] as usize] as usize,
            (None, None) => 0,
        };
        let (x, y, z) = (cx as usize, cy as usize, cz as usize);
        grid[c * vol + (z * n + y) * n + x].fetch_add(sign, Ordering::Relaxed);
        if !mine.is_empty() {
            let b = ((z / BRICK) * side + y / BRICK) * side + x / BRICK;
            mine[b / 64] |= 1 << (b % 64);
        }
        counted += 1;
    }
    if let Some(all) = touched {
        for (a, &m) in all.iter().zip(&mine) {
            if m != 0 {
                a.fetch_or(m, Ordering::Relaxed);
            }
        }
    }
    Ok(counted)
}

// ---------------------------------------------------------------- building

/// What a build is doing.
#[derive(Debug, Clone, Default)]
pub struct Status {
    pub meta: Meta,
    pub fraction: f64,
    pub complete: bool,
    pub estimate_levels: u32,
    pub error: String,
    pub cached: bool,
}

pub struct Build {
    status: Mutex<Status>,
    estimate: RwLock<HashMap<u64, Bytes>>,
    done: (Mutex<bool>, Condvar),
    cancelled: AtomicBool,
}

impl Build {
    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }
    pub fn wait(&self) {
        let (m, cv) = &self.done;
        let mut d = m.lock().unwrap();
        while !*d {
            d = cv.wait(d).unwrap();
        }
    }
}

/// Bytes the leaf grid and its levels take at leaf `l` (levels an eighth more each, one copy while summing).
fn grid_bytes(l: u32, zspan: f64, size: f64, channels: usize) -> u64 {
    let n = BRICK << l;
    let nz = z_cells_for(zspan, size, n).div_ceil(BRICK) * BRICK;
    (n * n * nz * channels) as u64 * 4 * 9 / 7
}

/// Leaf level that fits `budget` bytes.
fn fitting_level(want: u32, zspan: f64, size: f64, channels: usize, budget: u64) -> u32 {
    let mut l = want.min(MAX_LEVEL);
    while l > 0 && grid_bytes(l, zspan, size, channels) > budget {
        l -= 1;
    }
    l
}

/// The octree of `q` (from `base` when given: a cached octree of another filter), written to `dir`.
fn run_build(q: BrickQuery, key: String, dir: PathBuf, base: Option<(Meta, PathBuf)>, build: Arc<Build>, threads: Option<&rayon::ThreadPool>) -> Result<Meta> {
    let t0 = Instant::now();
    let base_filter = base.as_ref().map(|(m, _)| parse_clauses(&m.filter)).unwrap_or_default();
    let mut wants = wants_of(&q.tiles, &base_filter);
    wants.push((q.z.clone(), Want::Number));
    let sources = open_sources(&q.tiles.files, &q.tiles.members, &wants, None)?;
    let filter = canonical(&q.tiles.filter);
    let rows_total: u64 = sources.iter().map(|s| s.file.rows()).sum();
    let all: Vec<(usize, usize)> = sources.iter().enumerate().flat_map(|(f, s)| (0..s.file.row_groups()).map(move |g| (f, g))).collect();
    let order = shuffled(all.iter().copied().filter(|&(f, g)| sources[f].file.group_may_match(g, &filter)).collect());
    let names: Vec<String> = match (&q.tiles.split, &base) {
        (None, _) => Vec::new(),
        (Some(_), Some((m, _))) => m.channel_names[..m.channel_names.len().saturating_sub(m.other as usize)].to_vec(),
        (Some(s), None) if s.values.is_empty() => discover(&sources, &order, &s.column, &filter)?,
        (Some(s), None) => s.values.iter().take(SPLIT_NAMED).cloned().collect(),
    };
    let other = q.tiles.split.is_some();
    let channels = (names.len() + other as usize).max(1);
    let channel_names = if other { names.iter().cloned().chain([String::new()]).collect() } else { vec![String::new()] };
    let (x0, y0, z0, size, leaf, z_cells, span) = match &base {
        Some((m, _)) => (m.x0, m.y0, m.z0, m.size, m.leaf_level, m.z_cells as usize, m.span.clone()),
        None => {
            let (x0, y0, z0, size, zspan, span) = extent(&sources, &q.tiles.x, &q.tiles.y, &q.z)?;
            let mut budget = (crate::memory::available_bytes() / 3).max(256 << 20);
            if channels > 1 {
                budget = budget.min(SPLIT_GRID_BYTES);
            }
            let leaf = fitting_level(q.tiles.leaf_level, zspan, size, channels, budget);
            (x0, y0, z0, size, leaf, z_cells_for(zspan, size, BRICK << leaf), span)
        }
    };
    let n = BRICK << leaf;
    let nz = bricks_up(z_cells as u32, leaf, leaf) as usize * BRICK;
    let frame = Frame { x0, y0, z0, cell: size / n as f64, n, z_cells, nz };
    let mut meta = Meta {
        key: key.clone(),
        base: q.base(),
        filter: filter.iter().map(clause_text).collect(),
        x0,
        y0,
        z0,
        size,
        leaf_level: leaf,
        z_cells: z_cells as u32,
        channels: channels as u32,
        channel_names,
        other,
        rows_total,
        groups: all.len() as u64,
        span,
        ..Default::default()
    };
    build.status.lock().unwrap().meta = meta.clone();

    let grid = Grid::new(n, nz, channels);
    let counted = AtomicU64::new(0);
    let read = AtomicU64::new(0);
    let failed: Mutex<Option<anyhow::Error>> = Mutex::new(None);
    let cancelled = || build.cancelled.load(Ordering::Relaxed);
    let visit = |items: &[(usize, usize)], clauses: &[Clause], sign: u32, touched: Option<&[AtomicBits]>| {
        let atoms = grid.atomics();
        let work = || {
            items.par_iter().for_each(|&(f, g)| {
                if cancelled() || failed.lock().unwrap().is_some() {
                    return;
                }
                match bin_group(&sources[f], g, &q, &names, clauses, &frame, atoms, sign, touched) {
                    Ok(c) if sign == 1 => _ = counted.fetch_add(c, Ordering::Relaxed),
                    Ok(c) => _ = counted.fetch_sub(c, Ordering::Relaxed),
                    Err(e) => *failed.lock().unwrap() = Some(e),
                }
                let r = read.fetch_add(1, Ordering::Relaxed) + 1;
                if r % 8 == 0 {
                    build.status.lock().unwrap().fraction = r as f64 / all.len().max(1) as f64;
                }
            })
        };
        match threads {
            Some(p) => p.install(work),
            None => work(),
        }
    };
    let stopped = || -> Result<()> {
        if let Some(e) = failed.lock().unwrap().take() {
            return Err(e);
        }
        if cancelled() {
            bail!("cancelled");
        }
        Ok(())
    };
    // The first picture: levels 0..ESTIMATE_LEVELS of `cells` (a leaf grid, or the base plus a change) scaled up.
    let publish = |est: HashMap<u64, Bytes>, levels: u32, level_max: Vec<u32>, meta: &mut Meta| {
        *build.estimate.write().unwrap() = est;
        let mut st = build.status.lock().unwrap();
        st.estimate_levels = levels;
        st.meta.first_ms = t0.elapsed().as_secs_f64() * 1e3;
        st.meta.level_max = level_max;
        st.meta.rows_counted = counted.load(Ordering::Relaxed);
        meta.first_ms = st.meta.first_ms;
    };

    let packed = if let Some((bm, bdir)) = &base {
        meta.how = "delta".into();
        meta.delta_base = bm.key.clone();
        let old = parse_clauses(&bm.filter);
        counted.store(bm.rows_counted, Ordering::Relaxed);
        let groups = shuffled(all.iter().copied().filter(|&(f, g)| may_differ(&sources[f], g, &old, &filter)).collect());
        let side = 1usize << leaf;
        let touched: Vec<AtomicBits> = (0..(side * side * (nz / BRICK)).div_ceil(64)).map(|_| AtomicBits::new(0)).collect();
        let first = groups.len().div_ceil(SAMPLE_SHARE).max(1).min(groups.len());
        visit(&groups[..first], &old, u32::MAX, Some(&touched));
        visit(&groups[..first], &filter, 1, Some(&touched));
        if first < groups.len() && failed.lock().unwrap().is_none() && !cancelled() {
            let rows = |gs: &[(usize, usize)]| gs.iter().map(|&(f, g)| sources[f].file.group_rows(g)).sum::<u64>();
            let scale = rows(&groups) as f64 / rows(&groups[..first]).max(1) as f64;
            let base_pack = crate::source::map(&bdir.join("bricks.bin"))?;
            let (est, lv, lm) = delta_estimate(&grid, scale, bm, &base_pack)?;
            publish(est, lv, lm, &mut meta);
        }
        visit(&groups[first..], &old, u32::MAX, Some(&touched));
        visit(&groups[first..], &filter, 1, Some(&touched));
        meta.groups_read = groups.len() as u64;
        stopped()?;
        let bits: Vec<u64> = touched.iter().map(|a| a.load(Ordering::Relaxed)).collect();
        let base_pack = crate::source::map(&bdir.join("bricks.bin"))?;
        pack_delta(&grid, &bits, bm, &base_pack)?
    } else {
        meta.how = "full".into();
        let candidate_rows: u64 = order.iter().map(|&(f, g)| sources[f].file.group_rows(g)).sum();
        let first = order.len().div_ceil(SAMPLE_SHARE).max(1).min(order.len());
        visit(&order[..first], &filter, 1, None);
        if first < order.len() && !cancelled() && failed.lock().unwrap().is_none() {
            let sampled: u64 = order[..first].iter().map(|&(f, g)| sources[f].file.group_rows(g)).sum();
            let scale = candidate_rows as f64 / sampled.max(1) as f64;
            let (est, lv, lm) = estimate_of(&grid, leaf, z_cells as u32, scale);
            publish(est, lv, lm, &mut meta);
        }
        visit(&order[first..], &filter, 1, None);
        meta.groups_read = order.len() as u64;
        stopped()?;
        pack_full(&octree(grid, leaf, z_cells as u32))
    };
    meta.rows_counted = counted.load(Ordering::Relaxed);
    let Packed { pack, index, level_max, written } = packed;
    meta.level_max = level_max;
    meta.index = index;
    meta.bricks_written = written;
    meta.bytes = pack.len() as u64;
    meta.total_ms = t0.elapsed().as_secs_f64() * 1e3;
    if meta.first_ms == 0.0 {
        meta.first_ms = meta.total_ms;
    }
    std::fs::create_dir_all(&dir)?;
    let tmp = dir.join("bricks.bin.part");
    std::fs::write(&tmp, &pack)?;
    std::fs::rename(&tmp, dir.join("bricks.bin"))?;
    std::fs::write(dir.join("meta.json"), serde_json::to_vec(&meta)?)?;
    Ok(meta)
}

/// Estimate bricks of levels 0..ESTIMATE_LEVELS from a leaf grid (a sample's), times `scale`.
fn estimate_of(leaf: &Grid, leaf_level: u32, z_cells: u32, scale: f64) -> (HashMap<u64, Bytes>, u32, Vec<u32>) {
    let est_levels = ESTIMATE_LEVELS.min(leaf_level + 1);
    let top = est_levels - 1;
    // Down to the top estimate level first (the leaf's own grid is not kept twice).
    let mut g: Option<Grid> = None;
    for l in (top..leaf_level).rev() {
        let nz = bricks_up(z_cells, leaf_level, l) as usize * BRICK;
        g = Some(downsample(g.as_ref().unwrap_or(leaf), nz));
    }
    let mut levels = vec![g.unwrap_or_else(|| Grid { n: leaf.n, nz: leaf.nz, channels: leaf.channels, cells: leaf.cells.clone() })];
    for l in (0..top).rev() {
        let nz = bricks_up(z_cells, leaf_level, l) as usize * BRICK;
        let d = downsample(levels.last().unwrap(), nz);
        levels.push(d);
    }
    levels.reverse();
    let mut est = HashMap::new();
    let mut level_max = Vec::new();
    for (l, g) in levels.iter().enumerate() {
        level_max.push((g.cells.par_iter().copied().max().unwrap_or(0) as f64 * scale) as u32);
        let s = (g.n / BRICK) as u32;
        for (i, b) in encode_level(g, l as u32, true, scale) {
            est.insert(brick_id(l as u32, i % s, (i / s) % s, i / s / s), Bytes::from(b));
        }
    }
    (est, est_levels, level_max)
}

/// The cells of brick `i` at level `l` of a packed octree (zeros where it holds none).
fn base_cells(bm: &Meta, base: &[u8], l: usize, i: u32) -> Result<Vec<u32>> {
    match bm.index.get(l).and_then(|m| m.get(&i)) {
        Some(&[o, len]) => Ok(decode_brick(&base[o as usize..(o + len) as usize])?.cells),
        None => Ok(vec![0u32; BRICK_CELLS * bm.channels as usize]),
    }
}

/// A delta's first picture: the base's coarse levels plus `diff` (the leaf's change so far, wrapping) times `scale`.
fn delta_estimate(diff: &Grid, scale: f64, bm: &Meta, base: &[u8]) -> Result<(HashMap<u64, Bytes>, u32, Vec<u32>)> {
    let leaf = bm.leaf_level;
    let est_levels = ESTIMATE_LEVELS.min(leaf + 1);
    let top = est_levels - 1;
    let ch = diff.channels;
    // The change summed down to the top estimate level, as signed numbers.
    let f = 1usize << (leaf - top);
    let (nt, nzt) = (BRICK << top, bricks_up(bm.z_cells, leaf, top) as usize * BRICK);
    let mut change = vec![0i64; nt * nt * nzt * ch];
    let (n, nz) = (diff.n, diff.nz);
    change.par_chunks_mut(nt).enumerate().for_each(|(r, dst)| {
        let (y, z, c) = (r % nt, (r / nt) % nzt, r / nt / nzt);
        for dz in 0..f {
            let sz = z * f + dz;
            if sz >= nz {
                continue;
            }
            for dy in 0..f {
                let row = ((c * nz + sz) * n + y * f + dy) * n;
                for (x, d) in dst.iter_mut().enumerate() {
                    *d += diff.cells[row + x * f..row + x * f + f].iter().map(|&v| v as i32 as i64).sum::<i64>();
                }
            }
        }
    });
    let mut cells = Grid::new(nt, nzt, ch);
    let s = nt / BRICK;
    for (&i, &[o, len]) in bm.index.get(top as usize).into_iter().flatten() {
        let b = decode_brick(&base[o as usize..(o + len) as usize])?;
        let (bx, by, bz) = (i as usize % s, (i as usize / s) % s, i as usize / s / s);
        for c in 0..ch.min(b.channels) {
            for z in 0..BRICK {
                for y in 0..BRICK {
                    let dst = ((c * nzt + bz * BRICK + z) * nt + by * BRICK + y) * nt + bx * BRICK;
                    let src = c * BRICK_CELLS + (z * BRICK + y) * BRICK;
                    cells.cells[dst..dst + BRICK].copy_from_slice(&b.cells[src..src + BRICK]);
                }
            }
        }
    }
    cells.cells.par_iter_mut().zip(change.par_iter()).for_each(|(d, &v)| {
        if v != 0 {
            *d = (*d as f64 + v as f64 * scale).round().clamp(0.0, u32::MAX as f64) as u32;
        }
    });
    let (est, lv, lm) = estimate_of(&cells, top, bm.z_cells.div_ceil(1 << (leaf - top)).max(1), 1.0);
    Ok((est, lv, lm))
}

/// A delta's octree: `diff` added to the base's bricks where a row went (`touched`, a bit per
/// leaf brick) and a cell changed; those bricks and their ancestors encoded again, every other
/// brick's bytes copied from the base.
fn pack_delta(diff: &Grid, touched: &[u64], bm: &Meta, base: &[u8]) -> Result<Packed> {
    let leaf = bm.leaf_level as usize;
    let ch = diff.channels;
    let side = 1usize << leaf;
    let bz = diff.nz / BRICK;
    let cand: Vec<u32> = (0..(side * side * bz) as u32).filter(|&t| touched[t as usize / 64] >> (t % 64) & 1 == 1).collect();
    let mut cur: HashMap<u32, Vec<u32>> = cand
        .par_iter()
        .filter_map(|&i| {
            let (x, y, z) = (i as usize % side, (i as usize / side) % side, i as usize / side / side);
            let d = brick_cells(diff, x, y, z)?;
            let mut cells = match base_cells(bm, base, leaf, i) {
                Ok(c) => c,
                Err(e) => return Some(Err(e)),
            };
            for (c, v) in cells.iter_mut().zip(&d) {
                *c = c.wrapping_add(*v);
            }
            Some(Ok((i, cells)))
        })
        .collect::<Result<_>>()?;
    let mut dirty: Vec<HashSet<u32>> = vec![HashSet::new(); leaf + 1];
    let mut encoded: Vec<Vec<(u32, Vec<u8>)>> = vec![Vec::new(); leaf + 1];
    for l in (0..=leaf).rev() {
        let s = 1u32 << l;
        dirty[l] = cur.keys().copied().collect();
        encoded[l] = cur
            .par_iter()
            .filter(|(_, c)| c.iter().any(|&v| v != 0))
            .map(|(&i, c)| (i, encode_brick(l as u32, i % s, (i / s) % s, i / s / s, ch, c, false)))
            .collect();
        if l == 0 {
            break;
        }
        let ps = s / 2;
        let pz = bricks_up(bm.z_cells, leaf as u32, l as u32 - 1);
        let cz = bricks_up(bm.z_cells, leaf as u32, l as u32);
        let parents: HashSet<u32> = cur.keys().map(|&i| ((i / s / s) / 2 * ps + (i / s) % s / 2) * ps + (i % s) / 2).collect();
        let parents: Vec<u32> = parents.into_iter().collect();
        let next: HashMap<u32, Vec<u32>> = parents
            .par_iter()
            .map(|&p| -> Result<(u32, Vec<u32>)> {
                let (px, py, pzi) = (p % ps, (p / ps) % ps, p / ps / ps);
                debug_assert!(pzi < pz);
                let mut out = vec![0u32; BRICK_CELLS * ch];
                for k in 0..8u32 {
                    let (dx, dy, dz) = (k & 1, (k >> 1) & 1, k >> 2);
                    let zc = pzi * 2 + dz;
                    if zc >= cz {
                        continue;
                    }
                    let ci = (zc * s + py * 2 + dy) * s + px * 2 + dx;
                    let owned;
                    let child: &[u32] = match cur.get(&ci) {
                        Some(c) => c,
                        None => {
                            owned = base_cells(bm, base, l, ci)?;
                            &owned
                        }
                    };
                    let (ox, oy, oz) = (dx as usize * BRICK / 2, dy as usize * BRICK / 2, dz as usize * BRICK / 2);
                    for c in 0..ch {
                        for z in 0..BRICK {
                            for y in 0..BRICK {
                                let src = c * BRICK_CELLS + (z * BRICK + y) * BRICK;
                                let dst = c * BRICK_CELLS + ((oz + z / 2) * BRICK + oy + y / 2) * BRICK + ox;
                                for x in 0..BRICK {
                                    out[dst + x / 2] = out[dst + x / 2].saturating_add(child[src + x]);
                                }
                            }
                        }
                    }
                }
                Ok((p, out))
            })
            .collect::<Result<_>>()?;
        cur = next;
    }
    let mut out = Packed { pack: Vec::with_capacity(base.len()), index: vec![HashMap::new(); leaf + 1], level_max: vec![0; leaf + 1], written: 0 };
    for l in 0..=leaf {
        for (&i, &[o, len]) in &bm.index[l] {
            if dirty[l].contains(&i) {
                continue;
            }
            let b = &base[o as usize..(o + len) as usize];
            out.level_max[l] = out.level_max[l].max(header_max(b));
            out.index[l].insert(i, [out.pack.len() as u64, len]);
            out.pack.extend_from_slice(b);
        }
        for (i, b) in &encoded[l] {
            out.level_max[l] = out.level_max[l].max(header_max(b));
            out.index[l].insert(*i, [out.pack.len() as u64, b.len() as u64]);
            out.pack.extend_from_slice(b);
            out.written += 1;
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- the cloud's sums

/// The volume heat's world grid (`render/worldHeat.ts` `WorldGrid`, even layers): corner x / z, the
/// bottom, the cell (across and up), cells across x, layers, cells across z.
#[derive(Debug, Clone, Copy)]
pub struct CloudGrid {
    pub min_x: f64,
    pub min_z: f64,
    pub y0: f64,
    pub cell: f64,
    pub layer: f64,
    pub nx: usize,
    pub ny: usize,
    pub nz: usize,
}

/// Grid cells `[a, b)` (grid units) overlaps and each one's share, into `out`.
fn overlaps(mut a: f64, mut b: f64, n: usize, out: &mut Vec<(usize, f64)>) {
    out.clear();
    if b < a {
        std::mem::swap(&mut a, &mut b);
    }
    let len = b - a;
    if len <= 1e-12 {
        let i = a.floor();
        if i >= 0.0 && (i as usize) < n {
            out.push((i as usize, 1.0));
        }
        return;
    }
    let i0 = a.floor().max(0.0) as i64;
    let i1 = (b.ceil() as i64 - 1).min(n as i64 - 1);
    for i in i0..=i1 {
        let s = b.min(i as f64 + 1.0) - a.max(i as f64);
        if s > 0.0 {
            out.push((i as usize, s / len));
        }
    }
}

/// The cloud grid's sums from `bricks` of an octree at `frame` (x0, y0, z0, size), placed in the world by
/// `place` (X = sx * x, Z = sz * y, up = sv * z), each row weighing `scale`: `heatBricks/cloudGrid.ts`
/// `cloudSums`, the same numbers. `2 * cells` words, low then high, cell `(layer * nz + z) * nx + x`.
pub fn cloud_sums(g: &CloudGrid, frame: [f64; 4], place: [f64; 3], bricks: &[Brick], scale: f64) -> Vec<u32> {
    let cells = g.nx * g.ny * g.nz;
    let mut acc = vec![0f64; cells];
    let inv = 1.0 / g.cell;
    let (mut ax, mut ay, mut az) = (Vec::new(), Vec::new(), Vec::new());
    let [sx, sz, sv] = place;
    for b in bricks {
        let c = frame[3] / (BRICK as f64 * (1u64 << b.level) as f64);
        let bx = frame[0] + (b.x as usize * BRICK) as f64 * c;
        let by = frame[1] + (b.y as usize * BRICK) as f64 * c;
        let bz = frame[2] + (b.z as usize * BRICK) as f64 * c;
        for i in 0..BRICK_CELLS {
            let mut v = 0u64;
            for ch in 0..b.channels {
                v += b.cells[ch * BRICK_CELLS + i] as u64;
            }
            if v == 0 {
                continue;
            }
            let (cx, cy, cz) = (i % BRICK, (i / BRICK) % BRICK, i / BRICK / BRICK);
            let (x, y, z) = (bx + cx as f64 * c, by + cy as f64 * c, bz + cz as f64 * c);
            overlaps((x * sx - g.min_x) * inv, ((x + c) * sx - g.min_x) * inv, g.nx, &mut ax);
            overlaps((y * sz - g.min_z) * inv, ((y + c) * sz - g.min_z) * inv, g.nz, &mut az);
            overlaps((z * sv - g.y0) / g.layer, ((z + c) * sv - g.y0) / g.layer, g.ny, &mut ay);
            let v = v as f64 * scale;
            for &(jy, wy) in &ay {
                for &(jz, wz) in &az {
                    let row = (jy * g.nz + jz) * g.nx;
                    for &(jx, wx) in &ax {
                        acc[row + jx] += v * wy * wz * wx;
                    }
                }
            }
        }
    }
    let mut out = vec![0u32; cells * 2];
    for (i, &a) in acc.iter().enumerate() {
        let v = a.round().max(0.0) as u64;
        out[i * 2] = v as u32;
        out[i * 2 + 1] = (v >> 32) as u32;
    }
    out
}

// ---------------------------------------------------------------- the store

struct Entry {
    meta: Arc<Meta>,
    pack: Option<Bytes>,
    used: u64,
}

/// The brick cache on disk, its builds, its LRU.
pub struct BrickStore {
    root: PathBuf,
    budget: u64,
    entries: Mutex<HashMap<String, Entry>>,
    builds: Mutex<HashMap<String, Arc<Build>>>,
    clock: AtomicU64,
    gate: Mutex<()>,
    pool: Option<rayon::ThreadPool>,
}

/// Where bricks go when nothing says: `HEAT3D_BRICK_CACHE`, else beside the tile cache.
pub fn default_root() -> PathBuf {
    if let Some(p) = std::env::var_os("HEAT3D_BRICK_CACHE") {
        return PathBuf::from(p);
    }
    crate::tiles::default_root().with_file_name("heat-bricks")
}

impl BrickStore {
    pub fn open(root: PathBuf, budget: u64) -> Result<Self> {
        std::fs::create_dir_all(&root)?;
        let mut found: Vec<(SystemTime, Meta)> = Vec::new();
        for e in std::fs::read_dir(&root)?.flatten() {
            let mp = e.path().join("meta.json");
            let Ok(b) = std::fs::read(&mp) else {
                let _ = std::fs::remove_dir_all(e.path());
                continue;
            };
            let Ok(m) = serde_json::from_slice::<Meta>(&b) else { continue };
            let t = std::fs::metadata(&mp).and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH);
            found.push((t, m));
        }
        found.sort_by_key(|f| f.0);
        let entries: HashMap<String, Entry> = found.into_iter().enumerate().map(|(i, (_, m))| (m.key.clone(), Entry { meta: Arc::new(m), pack: None, used: i as u64 })).collect();
        let n = entries.len() as u64;
        let threads = std::env::var("HEAT3D_TILE_THREADS").ok().and_then(|v| v.parse().ok());
        let pool = threads.and_then(|t: usize| rayon::ThreadPoolBuilder::new().num_threads(t).build().ok());
        Ok(Self { root, budget, entries: Mutex::new(entries), builds: Mutex::new(HashMap::new()), clock: AtomicU64::new(n + 1), gate: Mutex::new(()), pool })
    }

    fn tick(&self) -> u64 {
        self.clock.fetch_add(1, Ordering::Relaxed)
    }

    /// The octree for `q`: cached, being built, or started now (in the background).
    pub fn query(self: &Arc<Self>, q: BrickQuery) -> Result<Status> {
        if q.tiles.files.is_empty() {
            bail!("no files");
        }
        if q.z.is_empty() {
            bail!("heat bricks need the vertical column");
        }
        let key = q.key();
        if let Some(st) = self.cached(&key) {
            return Ok(st);
        }
        let mut builds = self.builds.lock().unwrap();
        if let Some(b) = builds.get(&key) {
            return Ok(b.status());
        }
        let build = Arc::new(Build { status: Mutex::new(Status::default()), estimate: RwLock::new(HashMap::new()), done: (Mutex::new(false), Condvar::new()), cancelled: AtomicBool::new(false) });
        {
            let mut st = build.status.lock().unwrap();
            st.meta.how = "queued".into();
            st.meta.key = key.clone();
        }
        builds.insert(key.clone(), build.clone());
        drop(builds);
        let me = self.clone();
        let k = key.clone();
        std::thread::Builder::new().name("heat-bricks".into()).spawn(move || {
            let gate = me.gate.lock().unwrap();
            let dir = me.root.join(&k);
            let r = if build.cancelled.load(Ordering::Relaxed) {
                Err(anyhow!("cancelled"))
            } else {
                let base = me.delta_base(&q);
                run_build(q, k.clone(), dir.clone(), base, build.clone(), me.pool.as_ref())
            };
            drop(gate);
            match r {
                Ok(meta) => {
                    me.entries.lock().unwrap().insert(k.clone(), Entry { meta: Arc::new(meta.clone()), pack: None, used: me.tick() });
                    let mut st = build.status.lock().unwrap();
                    st.meta = meta;
                    st.meta.index = Vec::new();
                    st.complete = true;
                    st.fraction = 1.0;
                    drop(st);
                    me.evict();
                }
                Err(e) => {
                    let _ = std::fs::remove_dir_all(&dir);
                    build.status.lock().unwrap().error = format!("{e:#}");
                }
            }
            let failed = !build.status.lock().unwrap().error.is_empty() && !build.cancelled.load(Ordering::Relaxed);
            {
                let (m, cv) = &build.done;
                *m.lock().unwrap() = true;
                cv.notify_all();
            }
            if failed {
                // Kept with its error a moment, so the asker sees it; asked again later, tried again.
                std::thread::sleep(std::time::Duration::from_secs(2));
            }
            me.builds.lock().unwrap().remove(&k);
        })?;
        Ok(self.status_of(&key).unwrap_or_default())
    }

    fn cached(&self, key: &str) -> Option<Status> {
        let mut entries = self.entries.lock().unwrap();
        let e = entries.get_mut(key)?;
        e.used = self.tick();
        let mut m = (*e.meta).clone();
        m.index = Vec::new();
        Some(Status { meta: m, fraction: 1.0, complete: true, estimate_levels: 0, error: String::new(), cached: true })
    }

    /// The octree of `key`, cached or building; None when there is none. Starts nothing.
    pub fn status_of(&self, key: &str) -> Option<Status> {
        self.cached(key).or_else(|| self.build_of(key).map(|b| b.status()))
    }

    pub fn is_complete(&self, key: &str) -> bool {
        self.entries.lock().unwrap().contains_key(key)
    }

    pub fn builds_running(&self) -> usize {
        self.builds.lock().unwrap().len()
    }

    pub fn build_of(&self, key: &str) -> Option<Arc<Build>> {
        self.builds.lock().unwrap().get(key).cloned()
    }

    /// Stops the build of `key` (queued: never starts; running: before its next row group).
    pub fn cancel(&self, key: &str) -> bool {
        match self.builds.lock().unwrap().get(key) {
            Some(b) => {
                b.cancelled.store(true, Ordering::Relaxed);
                true
            }
            None => false,
        }
    }

    /// A cached octree whose filter differs from `q`'s, cheaper to start from than a full pass.
    fn delta_base(&self, q: &BrickQuery) -> Option<(Meta, PathBuf)> {
        let base = q.base();
        let want: HashSet<String> = canonical(&q.tiles.filter).iter().map(clause_text).collect();
        let m = {
            let entries = self.entries.lock().unwrap();
            let best = entries
                .values()
                .filter(|e| e.meta.base == base && !e.meta.index.is_empty())
                .map(|e| {
                    let have: HashSet<String> = e.meta.filter.iter().cloned().collect();
                    let cols: HashSet<String> = want.symmetric_difference(&have).map(|t| t.split('\u{1f}').nth(1).unwrap_or("").to_owned()).collect();
                    (cols.len(), e.used, e.meta.clone())
                })
                .min_by_key(|(c, used, _)| (*c, u64::MAX - used))?;
            (*best.2).clone()
        };
        let old = parse_clauses(&m.filter);
        let new = canonical(&q.tiles.filter);
        let mut wants = wants_of(&q.tiles, &old);
        wants.push((q.z.clone(), Want::Number));
        let sources = open_sources(&q.tiles.files, &q.tiles.members, &wants, None).ok()?;
        let (mut delta, mut full) = (1usize, 0usize);
        for s in &sources {
            for g in 0..s.file.row_groups() {
                let may_new = s.file.group_may_match(g, &new) as usize;
                full += may_new;
                if may_differ(s, g, &old, &new) {
                    delta += may_new + s.file.group_may_match(g, &old) as usize;
                }
            }
        }
        (delta < full).then(|| (m.clone(), self.root.join(&m.key)))
    }

    /// Bricks of `key` by id, at most `budget` bytes; estimates while it builds.
    pub fn read(&self, key: &str, ids: &[u64], budget: u64) -> Result<TileRead> {
        let mut out = TileRead::default();
        let mut spent = 0u64;
        let (meta, pack) = {
            let mut entries = self.entries.lock().unwrap();
            match entries.get_mut(key) {
                Some(e) => {
                    e.used = self.tick();
                    if e.pack.is_none() {
                        e.pack = Some(crate::source::map(&self.root.join(key).join("bricks.bin"))?);
                    }
                    (Some(e.meta.clone()), e.pack.clone())
                }
                None => (None, None),
            }
        };
        let building = if meta.is_none() { self.build_of(key) } else { None };
        if meta.is_none() && building.is_none() {
            bail!("no heat bricks {key}: query them first");
        }
        for &id in ids {
            let (l, x, y, z) = brick_of(id);
            let bytes: Option<Bytes> = match (&meta, &pack) {
                (Some(m), Some(p)) => {
                    let s = 1u32 << l.min(31);
                    if l > m.leaf_level || x >= s || y >= s || z >= bricks_up(m.z_cells, m.leaf_level, l) {
                        out.empty.push(id);
                        continue;
                    }
                    m.index[l as usize].get(&((z * s + y) * s + x)).map(|&[o, n]| p.slice(o as usize..(o + n) as usize))
                }
                _ => {
                    let b = building.as_ref().unwrap();
                    if l >= b.status.lock().unwrap().estimate_levels {
                        out.pending.push(id);
                        continue;
                    }
                    b.estimate.read().unwrap().get(&id).cloned()
                }
            };
            match bytes {
                None => out.empty.push(id),
                Some(b) => {
                    if spent > 0 && spent + b.len() as u64 > budget {
                        out.deferred.push(id);
                        continue;
                    }
                    spent += b.len() as u64;
                    out.tiles.push((id, b, meta.is_none()));
                }
            }
        }
        Ok(out)
    }

    fn evict(&self) {
        let mut entries = self.entries.lock().unwrap();
        let mut total: u64 = entries.values().map(|e| e.meta.bytes).sum();
        while total > self.budget && entries.len() > 1 {
            let Some(k) = entries.iter().min_by_key(|(_, e)| e.used).map(|(k, _)| k.clone()) else { break };
            let e = entries.remove(&k).unwrap();
            total -= e.meta.bytes;
            drop(e);
            let _ = std::fs::remove_dir_all(self.root.join(&k));
        }
    }

    pub fn cached_bytes(&self) -> u64 {
        self.entries.lock().unwrap().values().map(|e| e.meta.bytes).sum()
    }

    /// The cloud grid's sums from bricks `ids` of the octree `key` (`cloud_sums`): what the native
    /// viewport folds and marches, read here rather than through the page.
    pub fn cloud(&self, key: &str, ids: &[u64], g: &CloudGrid, place: [f64; 3], scale: f64) -> Result<Vec<u32>> {
        let frame = {
            let entries = self.entries.lock().unwrap();
            let m = &entries.get(key).ok_or_else(|| anyhow!("no heat bricks {key}"))?.meta;
            [m.x0, m.y0, m.z0, m.size]
        };
        let got = self.read(key, ids, u64::MAX)?;
        let bricks: Vec<Brick> = got.tiles.par_iter().map(|(_, b, _)| decode_brick(b)).collect::<Result<_>>()?;
        Ok(cloud_sums(g, frame, place, &bricks, scale))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brick_round_trip() {
        let mut cells = vec![0u32; BRICK_CELLS * 2];
        cells[5] = 7;
        cells[BRICK_CELLS + 9] = 70_000;
        let b = encode_brick(3, 2, 5, 1, 2, &cells, true);
        let t = decode_brick(&b).unwrap();
        assert_eq!((t.level, t.x, t.y, t.z, t.channels, t.estimate, t.max), (3, 2, 5, 1, 2, true, 70_000));
        assert_eq!(t.cells, cells);
        assert_eq!(brick_of(brick_id(4, 15, 3, 9)), (4, 15, 3, 9));
        assert!(is_brick_key(&BrickQuery { z: "z".into(), ..Default::default() }.key()));
    }

    #[test]
    fn levels_sum_to_the_same() {
        // Leaf 1 (128 across), 70 cells up: two bricks up at the leaf, one at level 0.
        let z_cells = 70u32;
        assert_eq!((bricks_up(z_cells, 1, 1), bricks_up(z_cells, 1, 0)), (2, 1));
        let mut g = Grid::new(128, 128, 1);
        let at = |x: usize, y: usize, z: usize| (z * 128 + y) * 128 + x;
        g.cells[at(0, 0, 0)] = 1;
        g.cells[at(127, 3, 69)] = 5;
        g.cells[at(64, 64, 64)] = 2;
        let l = octree(g, 1, z_cells);
        assert_eq!((l[0].n, l[0].nz), (64, 64));
        assert_eq!(l[0].cells.iter().map(|&v| v as u64).sum::<u64>(), 8);
        assert_eq!(l[0].cells[(34 * 64 + 1) * 64 + 63], 5);
        assert_eq!(l[0].cells[(32 * 64 + 32) * 64 + 32], 2);
    }

    #[test]
    fn the_cloud_sums_are_the_pages() {
        // As heatBricks/brickFormat.test.ts: a cell of the grid's size into its own cell; a coarse one spread.
        let read = |s: &[u32], i: usize| s[i * 2] as u64 + ((s[i * 2 + 1] as u64) << 32);
        let brick = |level: u32, i: usize, v: u32| {
            let mut cells = vec![0u32; BRICK_CELLS];
            cells[i] = v;
            Brick { level, x: 0, y: 0, z: 0, channels: 1, estimate: false, max: v, cells }
        };
        let g = CloudGrid { min_x: 0.0, min_z: 0.0, y0: 0.0, cell: 1.0, layer: 1.0, nx: 64, ny: 64, nz: 64 };
        let s = cloud_sums(&g, [0.0, 0.0, 0.0, 64.0], [1.0, 1.0, 1.0], &[brick(0, (2 * 64 + 5) * 64 + 3, 10)], 4096.0);
        assert_eq!(read(&s, (2 * 64 + 5) * 64 + 3), 40960);
        assert_eq!((0..64 * 64 * 64).map(|i| read(&s, i)).sum::<u64>(), 40960);
        let g = CloudGrid { nx: 16, ny: 16, nz: 16, ..g };
        let s = cloud_sums(&g, [0.0, 0.0, 0.0, 256.0], [1.0, 1.0, 1.0], &[brick(0, 0, 1 << 30)], 4096.0);
        assert_eq!(read(&s, 0), (1u64 << 30) * 4096 / 64);
        assert_eq!(read(&s, (3 * 16 + 3) * 16 + 3), (1u64 << 30) * 4096 / 64);
        assert_eq!(read(&s, 4), 0);
        let g = CloudGrid { min_x: -8.0, nx: 8, ny: 8, nz: 8, ..g };
        let s = cloud_sums(&g, [0.0, 0.0, 0.0, 64.0], [-1.0, 1.0, 1.0], &[brick(0, 2, 1)], 1.0);
        assert_eq!(read(&s, 5), 1);
    }

    #[test]
    fn a_split_keeps_its_grid_bounded() {
        // Flat data (a twentieth of the cube up) keeps a fine leaf; a full cube of channels gives up levels.
        assert_eq!(fitting_level(4, 0.05, 1.0, 1, 1 << 30), 4);
        assert_eq!(fitting_level(4, 1.0, 1.0, 1, 1 << 30), 3);
        assert_eq!(fitting_level(4, 1.0, 1.0, 16, SPLIT_GRID_BYTES), 2);
    }

    #[test]
    fn a_delta_rewrites_only_the_bricks_that_changed() {
        // Leaf 1: 2 x 2 bricks across, 2 up (100 cells), two channels, pseudo-random cells.
        let (leaf, ch, z_cells) = (1u32, 2usize, 100u32);
        let (n, nz) = (BRICK << leaf, 128usize);
        let mut s: u64 = 11;
        let mut a = Grid::new(n, nz, ch);
        for (i, v) in a.cells.iter_mut().enumerate() {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            let z = (i / n / n) % nz;
            let (bx, by) = ((i % n) / BRICK, ((i / n) % n) / BRICK);
            if z < z_cells as usize && (bx + by) % 2 == 0 && s % 7 == 0 {
                *v = (s % 900) as u32;
            }
        }
        let copy = |g: &Grid| Grid { n: g.n, nz: g.nz, channels: g.channels, cells: g.cells.clone() };
        let base = pack_full(&octree(copy(&a), leaf, z_cells));
        let bm = Meta { leaf_level: leaf, z_cells, channels: ch as u32, index: base.index.clone(), ..Default::default() };
        let mut b = copy(&a);
        let mut diff = Grid::new(n, nz, ch);
        let mut touched = vec![0u64; 1];
        let mut change = |x: usize, y: usize, z: usize, c: usize, d: i64| {
            let i = ((c * nz + z) * n + y) * n + x;
            let nv = (b.cells[i] as i64 + d) as u32;
            diff.cells[i] = diff.cells[i].wrapping_add(nv.wrapping_sub(b.cells[i]));
            b.cells[i] = nv;
            let t = ((z / BRICK) * 2 + y / BRICK) * 2 + x / BRICK;
            touched[0] |= 1 << t;
        };
        // Into an empty brick (1, 0, 0), up in brick (0, 0, 1), a no-op in (1, 1, 1).
        change(70, 3, 4, 0, 9);
        change(5, 5, 90, 1, 4);
        change(100, 100, 80, 0, 3);
        change(100, 100, 80, 0, -3);
        let delta = pack_delta(&diff, &touched, &bm, &base.pack).unwrap();
        let full = pack_full(&octree(copy(&b), leaf, z_cells));
        let bricks = |p: &Packed| -> Vec<HashMap<u32, Vec<u32>>> { p.index.iter().map(|idx| idx.iter().map(|(&t, &[o, len])| (t, decode_brick(&p.pack[o as usize..(o + len) as usize]).unwrap().cells)).collect()).collect() };
        assert_eq!(delta.level_max, full.level_max);
        assert_eq!(bricks(&delta), bricks(&full));
        assert_eq!(delta.written, 2 + 1);
        // The first picture with the whole change seen: the full octree's levels, as estimates.
        let (est, levels, level_max) = delta_estimate(&diff, 1.0, &bm, &base.pack).unwrap();
        assert_eq!((levels, level_max), (leaf + 1, full.level_max.clone()));
        let want = bricks(&full);
        let mut got: Vec<HashMap<u32, Vec<u32>>> = vec![HashMap::new(); levels as usize];
        for (id, bytes) in &est {
            let t = decode_brick(bytes).unwrap();
            assert!(t.estimate);
            let (l, x, y, z) = brick_of(*id);
            let s = 1u32 << l;
            got[l as usize].insert((z * s + y) * s + x, t.cells);
        }
        assert_eq!(got, want);
    }
}
