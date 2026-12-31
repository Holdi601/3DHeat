//! Heat tiles (Stage 6): heat over data of any size as a pyramid of tiles.
//!
//! - Out of core: the files' row groups are streamed through once, every core
//!   binning the rows of one group into a shared leaf grid; rows are never held,
//!   so memory is the grid's, whatever the row count.
//! - Level `l` covers the square extent with `2^l x 2^l` tiles of 256 x 256
//!   cells; each level is the next finer one summed 2 x 2.
//! - Coarse first: groups are visited in a shuffled order, and after the first
//!   sixteenth the coarse levels are published as an estimate (the sample scaled
//!   up), so a client sees the picture long before the pass ends.
//! - Keyed by filter hash (`TileQuery::key`): files, axes, filter (the time
//!   window is a range on the time column), split and leaf level. Equal queries
//!   share tiles across clients.
//! - Incremental: a query differing from a cached one in its filter visits only
//!   the row groups whose statistics say the change can touch them, subtracting
//!   their rows under the old filter and adding them under the new (exact:
//!   counts are integers), into a grid of differences. Only the tiles whose
//!   cells changed are decoded, changed and encoded again, and their ancestors;
//!   every other tile is copied from the cached pyramid as it is.
//! - On disk (`TileStore`): one folder per key, `tiles.bin` (every tile, packed)
//!   and `meta.json` (extent, levels, the byte range of each tile), evicted least
//!   recently used past a byte budget.
//!
//! A tile's bytes: a 32-byte header, then a zstd frame of its cells, channel
//! after channel, row after row, u16 or u32 little-endian:
//!
//! | at | size | field |
//! |----|------|-------|
//! | 0  | 4 | magic `H3DT` |
//! | 4  | 1 | version (1) |
//! | 5  | 1 | bytes per cell (2 or 4) |
//! | 6  | 1 | channels |
//! | 7  | 1 | flags (bit 0: estimate) |
//! | 8  | 1 | level |
//! | 12 | 4 | x |
//! | 16 | 4 | y |
//! | 20 | 4 | largest cell |
//! | 24 | 4 | cell bytes uncompressed |
//!
//! Flag bit 1: the tile's heights follow its cells in the same frame (a pyramid
//! of a vertical column, `TileQuery::z`): `HEIGHT` x `HEIGHT` height cells (one
//! per 4 x 4 cells), each its rows' mean height (f32) then its rows (u32), a
//! cell of no row holding its surroundings' height. Levels sum the rows' heights
//! 2 x 2 as they sum the counts, so the tiles lie on the data's ground at every
//! level; the leaf's sums stay on disk (`heights.bin`) for deltas.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::atomic::AtomicU64 as AtomicBits;
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Instant, SystemTime};

use anyhow::{anyhow, bail, Context, Result};
use bytes::Bytes;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::filter::Clause;
use crate::parquet::{Kind, Out, ParquetFile, Spec};
use crate::source::Format;
use crate::table::Dict;
use crate::tiletable::{member_bytes, open_table, TableFile, Want};

pub const TILE: usize = 256;
pub const MAGIC: &[u8; 4] = b"H3DT";
pub const HEADER: usize = 32;
pub const MAX_LEVEL: u32 = 7;
pub const DEFAULT_LEVEL: u32 = 5;
/// The first published estimate covers levels 0..ESTIMATE_LEVELS.
pub const ESTIMATE_LEVELS: u32 = 4;
/// Share of the row groups read before the estimate is published.
pub(crate) const SAMPLE_SHARE: usize = 16;
/// A split's named channels at most; every other value (and null) goes to one more, "other".
pub const SPLIT_NAMED: usize = 15;
/// A split's grid and levels stay under this (a channel more is a grid more): past it the leaf is coarser.
pub(crate) const SPLIT_GRID_BYTES: u64 = 2 << 30;
/// Row groups (of the shuffled order) whose split column names the channels of a split without listed values.
const DISCOVER_GROUPS: usize = 256;
/// Time buckets a plain pyramid keeps its rows in (fewer when a split's channels times them pass 255).
pub const TIME_BUCKETS: usize = 16;
/// The time buckets' leaf is this many levels coarser than the pyramid's: 16 buckets at a quarter the side, the leaf's memory.
const BUCKET_LEVELS_UP: u32 = 2;
/// Height cells a tile's side holds: one per 4 x 4 cells.
pub const HEIGHT: usize = 64;
/// Leaf cells to a height cell: `>> HEIGHT_SHIFT`.
const HEIGHT_SHIFT: u32 = 2;
/// Steps a height is counted in over the files' span (fixed point: sums exact, deltas too).
const HEIGHT_STEPS: f64 = (1u64 << 20) as f64;

/// `level << 56 | y << 28 | x`.
pub fn tile_id(level: u32, x: u32, y: u32) -> u64 {
    (level as u64) << 56 | (y as u64) << 28 | x as u64
}

pub fn tile_of(id: u64) -> (u32, u32, u32) {
    ((id >> 56) as u32, ((id >> 28) & 0x0fff_ffff) as u32, (id & 0x0fff_ffff) as u32)
}

/// One channel per value of a text column, and one more ("other") for the rows of
/// any other value or none. No values: the column's most common ones (at most
/// `SPLIT_NAMED`, in the rows a sample of the row groups keeps), sorted.
/// With `ranges`: a numeric column instead, a channel per range (a row in the first
/// range holding its value, ends included, as the viewer's range split signs it) and
/// the other channel for the rest (no value, or in none).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Split {
    pub column: String,
    pub values: Vec<String>,
    /// Teams lined up by their side of the map per match (and round): see `Sides`.
    pub sides: Option<Sides>,
    /// (lowest, highest) per channel; empty: a text column's values.
    pub ranges: Vec<(f64, f64)>,
}

impl Split {
    /// The channel of a value under `ranges`: the first range holding it, else the other one.
    pub fn range_channel(&self, v: f64) -> usize {
        self.ranges.iter().position(|&(lo, hi)| v >= lo && v <= hi).unwrap_or(self.ranges.len())
    }

    /// A range channel's name: "lowest..highest".
    pub fn range_name(r: (f64, f64)) -> String {
        format!("{}..{}", r.0, r.1)
    }
}

/// Each match's (or round's) teams by their side of the map, as the viewer lines them
/// up (`src/data/teamSides.ts`): a row of `session`, `round` and team goes to the channel
/// of the side `map` names; a row of no entry to its team's own value, as without.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Sides {
    /// The session column ("" = one session; its value "").
    pub session: String,
    /// The round column ("" = none; its value "").
    pub round: String,
    /// The round column is numeric: its value is the rounded number's text.
    pub round_numeric: bool,
    /// (session, round, team) -> side.
    pub map: std::collections::BTreeMap<(String, String, String), String>,
}

impl Sides {
    fn text(&self) -> String {
        let m: Vec<String> = self.map.iter().map(|((s, r, t), v)| format!("{s}\u{1c}{r}\u{1c}{t}\u{1c}{v}")).collect();
        format!("{}\u{1c}{}\u{1c}{}\u{1c}{}", self.session, self.round, self.round_numeric, m.join("\u{1b}"))
    }
}

/// What a pyramid is of.
#[derive(Debug, Clone, Default)]
pub struct TileQuery {
    pub files: Vec<PathBuf>,
    pub x: String,
    pub y: String,
    pub filter: Vec<Clause>,
    pub split: Option<Split>,
    pub leaf_level: u32,
    /// The time column (not part of the key): a pyramid of no clause on it also keeps its rows
    /// in time buckets, and one whose clauses on it make a window starts from those buckets.
    pub time: Option<String>,
    /// The vertical column (part of the key): the tiles carry their cells' mean height.
    pub z: Option<String>,
    /// Per file, the member of a `.3dheat` container it stands for ("" or none: the whole file).
    pub members: Vec<String>,
}

pub(crate) fn clause_text(c: &Clause) -> String {
    match c {
        Clause::Range { column, min, max } => {
            format!("R\u{1f}{column}\u{1f}{}\u{1f}{}", min.map(|v| v.to_string()).unwrap_or_default(), max.map(|v| v.to_string()).unwrap_or_default())
        }
        Clause::Set { column, values } => {
            let mut v = values.clone();
            v.sort();
            v.dedup();
            format!("S\u{1f}{column}\u{1f}{}", v.join("\u{1e}"))
        }
    }
}

/// The active clauses, one per column (several on a column are ANDed by the
/// readers; kept in order), sorted so equal filters give equal keys.
pub(crate) fn canonical(filter: &[Clause]) -> Vec<Clause> {
    let mut v = crate::filter::active(filter);
    v.sort_by_key(clause_text);
    v.dedup_by(|a, b| clause_text(a) == clause_text(b));
    v
}

pub(crate) fn file_stamp(p: &Path) -> String {
    let m = std::fs::metadata(p).ok();
    let len = m.as_ref().map(|m| m.len()).unwrap_or(0);
    let t = m
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}\u{1f}{len}\u{1f}{t}", p.display())
}

/// A file's version, and the member of it read (a `.3dheat` container's table).
pub(crate) fn member_stamp(p: &Path, member: &str) -> String {
    if member.is_empty() {
        file_stamp(p)
    } else {
        format!("{}\u{1f}{member}", file_stamp(p))
    }
}

impl TileQuery {
    /// File `i`'s container member ("" the whole file).
    pub fn member(&self, i: usize) -> &str {
        self.members.get(i).map(String::as_str).unwrap_or("")
    }

    /// Everything but the filter: queries with equal bases can start from each other.
    pub fn base(&self) -> String {
        let mut files: Vec<String> = self.files.iter().enumerate().map(|(i, p)| member_stamp(p, self.member(i))).collect();
        files.sort();
        let split = self
            .split
            .as_ref()
            .map(|s| {
                // Lined-up sides: hashed, so the key stays short whatever the matches.
                let sides = s.sides.as_ref().map(|d| format!("\u{1f}sides:{}", Sha256::digest(d.text().as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>())).unwrap_or_default();
                let ranges = if s.ranges.is_empty() { String::new() } else { format!("\u{1f}ranges:{}", s.ranges.iter().map(|&r| Split::range_name(r)).collect::<Vec<_>>().join(",")) };
                format!("{}\u{1f}{}\u{1f}other{sides}{ranges}", s.column, s.values.join("\u{1e}"))
            })
            .unwrap_or_default();
        let z = self.z.as_deref().filter(|z| !z.is_empty()).map(|z| format!("\u{1d}z:{z}")).unwrap_or_default();
        format!("heat-tiles-1\u{1d}{}\u{1d}{}\u{1d}{}\u{1d}{}\u{1d}{}{z}", files.join("\u{1e}"), self.x, self.y, split, self.leaf_level)
    }

    /// The filter hash: equal queries, equal keys.
    pub fn key(&self) -> String {
        let f: Vec<String> = canonical(&self.filter).iter().map(clause_text).collect();
        let h = Sha256::digest(format!("{}\u{1d}{}", self.base(), f.join("\u{1d}")).as_bytes());
        h.iter().take(12).map(|b| format!("{b:02x}")).collect()
    }

    /// The key of the time-bucketed pyramid this query's rows are in: the query without its
    /// clauses on the time column (None without a time column).
    pub fn bucket_key(&self) -> Option<String> {
        let t = self.time.as_deref().filter(|t| !t.is_empty())?;
        let f: Vec<String> = canonical(&self.filter).iter().filter(|c| c.column() != t).map(clause_text).collect();
        let h = Sha256::digest(format!("{}\u{1d}buckets\u{1d}{t}\u{1d}{}", self.base(), f.join("\u{1d}")).as_bytes());
        Some(format!("b{}", h.iter().take(12).map(|b| format!("{b:02x}")).collect::<String>()))
    }

    /// The time window the clauses on the time column make (their ranges intersected, an open end
    /// infinite); None without a time column, without a clause on it, or with a set on it.
    pub fn time_window(&self) -> Option<(f64, f64)> {
        let t = self.time.as_deref().filter(|t| !t.is_empty())?;
        let on: Vec<Clause> = canonical(&self.filter).into_iter().filter(|c| c.column() == t).collect();
        if on.is_empty() {
            return None;
        }
        let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
        for c in on {
            match c {
                Clause::Range { min, max, .. } => {
                    lo = lo.max(min.unwrap_or(f64::NEG_INFINITY));
                    hi = hi.min(max.unwrap_or(f64::INFINITY));
                }
                Clause::Set { .. } => return None,
            }
        }
        Some((lo, hi))
    }

    /// Whether the filter has a clause on the time column: such a pyramid keeps no time buckets.
    fn filters_time(&self) -> bool {
        self.time.as_deref().is_some_and(|t| canonical(&self.filter).iter().any(|c| c.column() == t))
    }
}

/// A pyramid's description, on disk as `meta.json`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Meta {
    pub key: String,
    pub base: String,
    pub filter: Vec<String>,
    pub x0: f64,
    pub y0: f64,
    pub size: f64,
    pub leaf_level: u32,
    pub channels: u32,
    pub channel_names: Vec<String>,
    /// The last channel holds a split's other rows (its name is empty).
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
    /// Per level, tile `y * 2^l + x` -> [offset, length] in `tiles.bin`; empty tiles absent.
    pub index: Vec<HashMap<u32, [u64; 2]>>,
    pub bytes: u64,
    /// Tiles encoded by this build (a delta copies the others from its base).
    #[serde(default)]
    pub tiles_written: u64,
    /// A time-bucketed pyramid (`how` "buckets"): its time column, the span its buckets cut in
    /// equal parts, their count (channel `bucket * per_bucket + c`), the rows of each, the leaf
    /// level of the pyramid it was built with.
    #[serde(default)]
    pub time: String,
    #[serde(default)]
    pub t0: f64,
    #[serde(default)]
    pub t1: f64,
    #[serde(default)]
    pub buckets: u32,
    #[serde(default)]
    pub bucket_rows: Vec<u64>,
    #[serde(default)]
    pub main_leaf: u32,
    /// The split's column ("" none) and its ranges when it splits a numeric column by them.
    #[serde(default)]
    pub split_column: String,
    #[serde(default)]
    pub split_ranges: Vec<[f64; 2]>,
    /// The vertical column the tiles' heights are of ("" none), and their fixed point: a sum of
    /// `v` steps is `rows * z0 + v * zstep`.
    #[serde(default)]
    pub height_column: String,
    #[serde(default)]
    pub z0: f64,
    #[serde(default)]
    pub zstep: f64,
}

// ---------------------------------------------------------------- tiles

/// A tile's heights (`HEIGHT` x `HEIGHT`): each height cell's mean height (a cell of no row: its
/// surroundings'), and its rows.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Heights {
    pub mean: Vec<f32>,
    pub rows: Vec<u32>,
}

/// Encodes one tile of `cells` (channel after channel, 256 x 256 each).
pub fn encode_tile(level: u32, x: u32, y: u32, channels: usize, cells: &[u32], estimate: bool) -> Vec<u8> {
    encode_tile_h(level, x, y, channels, cells, estimate, None)
}

/// Encodes one tile of `cells`, and its heights when it has them (flag bit 1).
pub fn encode_tile_h(level: u32, x: u32, y: u32, channels: usize, cells: &[u32], estimate: bool, height: Option<&Heights>) -> Vec<u8> {
    let max = cells.iter().copied().max().unwrap_or(0);
    let wide = max > u16::MAX as u32;
    let mut raw: Vec<u8> = if wide {
        cells.iter().flat_map(|v| v.to_le_bytes()).collect()
    } else {
        cells.iter().flat_map(|&v| (v as u16).to_le_bytes()).collect()
    };
    if let Some(h) = height {
        raw.extend(h.mean.iter().flat_map(|v| v.to_le_bytes()));
        raw.extend(h.rows.iter().flat_map(|v| v.to_le_bytes()));
    }
    let z = zstd::bulk::compress(&raw, 3).expect("zstd on memory");
    let mut out = Vec::with_capacity(HEADER + z.len());
    out.extend_from_slice(MAGIC);
    out.push(1);
    out.push(if wide { 4 } else { 2 });
    out.push(channels as u8);
    out.push(estimate as u8 | (height.is_some() as u8) << 1);
    out.push(level as u8);
    out.extend_from_slice(&[0, 0, 0]);
    out.extend_from_slice(&x.to_le_bytes());
    out.extend_from_slice(&y.to_le_bytes());
    out.extend_from_slice(&max.to_le_bytes());
    out.extend_from_slice(&(raw.len() as u32).to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(&z);
    out
}

/// A decoded tile.
#[derive(Debug, Clone)]
pub struct Tile {
    pub level: u32,
    pub x: u32,
    pub y: u32,
    pub channels: usize,
    pub estimate: bool,
    pub max: u32,
    pub cells: Vec<u32>,
    /// The cells' heights, when the pyramid is of a vertical column.
    pub height: Option<Heights>,
}

pub fn decode_tile(b: &[u8]) -> Result<Tile> {
    if b.len() < HEADER || &b[..4] != MAGIC || b[4] != 1 {
        bail!("not a heat tile");
    }
    let width = b[5] as usize;
    let channels = b[6] as usize;
    let raw_len = u32::from_le_bytes(b[24..28].try_into()?) as usize;
    let lifted = b[7] & 2 != 0;
    let cell_bytes = TILE * TILE * channels * width;
    if !(width == 2 || width == 4) || channels == 0 || raw_len != cell_bytes + if lifted { HEIGHT * HEIGHT * 8 } else { 0 } {
        bail!("bad heat tile header");
    }
    let raw = zstd::bulk::decompress(&b[HEADER..], raw_len)?;
    let (raw, rest) = raw.split_at(cell_bytes);
    let cells: Vec<u32> = if width == 4 {
        raw.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect()
    } else {
        raw.chunks_exact(2).map(|c| u16::from_le_bytes(c.try_into().unwrap()) as u32).collect()
    };
    let height = lifted.then(|| {
        let (m, r) = rest.split_at(HEIGHT * HEIGHT * 4);
        Heights { mean: m.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect(), rows: r.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect() }
    });
    Ok(Tile {
        level: b[8] as u32,
        x: u32::from_le_bytes(b[12..16].try_into()?),
        y: u32::from_le_bytes(b[16..20].try_into()?),
        channels,
        estimate: b[7] & 1 != 0,
        max: u32::from_le_bytes(b[20..24].try_into()?),
        cells,
        height,
    })
}

// ---------------------------------------------------------------- the grid

/// The leaf grid, every channel, counted by all cores at once.
struct Grid {
    n: usize,
    channels: usize,
    cells: Vec<u32>,
}

impl Grid {
    fn new(n: usize, channels: usize) -> Self {
        // Zeroed pages straight from the allocator: no pass over hundreds of MB.
        Self { n, channels, cells: vec![0u32; n * n * channels] }
    }

    fn atomics(&self) -> &[AtomicU32] {
        // SAFETY: AtomicU32 has u32's size and alignment; while the slice is
        // shared every access goes through it, never through `cells`.
        unsafe { std::slice::from_raw_parts(self.cells.as_ptr() as *const AtomicU32, self.cells.len()) }
    }

}

/// Levels 0..=top from `cells` (level `top`, `channels` planes), each the next finer summed 2 x 2.
fn pyramid(cells: Vec<u32>, top: u32, channels: usize) -> Vec<Vec<u32>> {
    let mut out: Vec<Vec<u32>> = vec![Vec::new(); top as usize + 1];
    out[top as usize] = cells;
    for l in (0..top as usize).rev() {
        out[l] = downsample(&out[l + 1], TILE << (l + 1), channels, 2);
    }
    out
}

/// `cells` (`n x n` per channel) summed over `f x f` blocks.
fn downsample(cells: &[u32], n: usize, channels: usize, f: usize) -> Vec<u32> {
    let nc = n / f;
    let mut coarse = vec![0u32; nc * nc * channels];
    coarse.par_chunks_mut(nc).enumerate().for_each(|(row, dst)| {
        let c = row / nc;
        let y = row % nc;
        let base = c * n * n;
        let mut acc = vec![0u64; nc];
        for r in 0..f {
            let src = &cells[base + (y * f + r) * n..base + (y * f + r + 1) * n];
            for (x, a) in acc.iter_mut().enumerate() {
                *a += src[x * f..x * f + f].iter().map(|&v| v as u64).sum::<u64>();
            }
        }
        for (d, a) in dst.iter_mut().zip(acc) {
            *d = a.min(u32::MAX as u64) as u32;
        }
    });
    coarse
}

/// One level's tiles, encoded: (x, y, bytes), empty ones left out; with `heights` (the level's,
/// `height_levels`) each with its heights.
fn encode_level(cells: &[u32], level: u32, channels: usize, estimate: bool, scale: f64, heights: Option<&Heights>) -> Vec<(u32, u32, Vec<u8>)> {
    let tiles = 1u32 << level;
    let n = TILE << level;
    (0..tiles * tiles)
        .into_par_iter()
        .filter_map(|t| {
            let (tx, ty) = (t % tiles, t / tiles);
            let mut buf = vec![0u32; TILE * TILE * channels];
            let mut any = false;
            for c in 0..channels {
                for row in 0..TILE {
                    let src = c * n * n + (ty as usize * TILE + row) * n + tx as usize * TILE;
                    let dst = &mut buf[c * TILE * TILE + row * TILE..c * TILE * TILE + (row + 1) * TILE];
                    dst.copy_from_slice(&cells[src..src + TILE]);
                    any |= dst.iter().any(|&v| v != 0);
                }
            }
            if !any {
                return None;
            }
            if scale != 1.0 {
                for v in buf.iter_mut() {
                    *v = ((*v as f64) * scale).round().min(u32::MAX as f64) as u32;
                }
            }
            let h = heights.map(|h| height_tile(h, level, tx, ty));
            Some((tx, ty, encode_tile_h(level, tx, ty, channels, &buf, estimate, h.as_ref())))
        })
        .collect()
}

// ---------------------------------------------------------------- reading the files

pub(crate) struct Source {
    pub(crate) file: TileFile,
}

/// A file a pyramid reads: Parquet (its row groups and their statistics), or a CSV / ACMI table
/// read whole and cut into groups of the same kind (`tiletable.rs`).
pub(crate) enum TileFile {
    Parquet(ParquetFile),
    Table(Arc<TableFile>),
}

impl TileFile {
    pub(crate) fn rows(&self) -> u64 {
        match self {
            TileFile::Parquet(f) => f.rows(),
            TileFile::Table(t) => t.rows(),
        }
    }
    pub(crate) fn row_groups(&self) -> usize {
        match self {
            TileFile::Parquet(f) => f.row_groups(),
            TileFile::Table(t) => t.row_groups(),
        }
    }
    pub(crate) fn group_rows(&self, g: usize) -> u64 {
        match self {
            TileFile::Parquet(f) => f.group_rows(g),
            TileFile::Table(t) => t.group_rows(g),
        }
    }
    pub(crate) fn group_span(&self, g: usize, name: &str) -> Option<(f64, f64)> {
        match self {
            TileFile::Parquet(f) => f.group_span(g, name),
            TileFile::Table(t) => t.group_span(g, name),
        }
    }
    pub(crate) fn group_nulls(&self, g: usize, name: &str) -> Option<u64> {
        match self {
            TileFile::Parquet(f) => f.group_nulls(g, name),
            TileFile::Table(t) => t.group_nulls(g, name),
        }
    }
    pub(crate) fn group_may_match(&self, g: usize, clauses: &[Clause]) -> bool {
        match self {
            TileFile::Parquet(f) => f.group_may_match(g, clauses),
            TileFile::Table(t) => t.group_may_match(g, clauses),
        }
    }
    pub(crate) fn read_group_where(&self, g: usize, specs: &[Spec], clauses: &[Clause]) -> Result<Vec<Out>> {
        match self {
            TileFile::Parquet(f) => f.read_group_where(g, specs, clauses),
            TileFile::Table(t) => t.read_group_where(g, specs, clauses),
        }
    }
}

/// The columns (and kinds) a pyramid of `q` reads, `extra` clauses' too (a delta's base filter):
/// what a CSV is read for.
pub(crate) fn wants_of(q: &TileQuery, extra: &[Clause]) -> Vec<(String, Want)> {
    let mut w = vec![(q.x.clone(), Want::Number), (q.y.clone(), Want::Number)];
    if let Some(s) = &q.split {
        w.push((s.column.clone(), if s.ranges.is_empty() { Want::Text } else { Want::Number }));
        if let Some(d) = &s.sides {
            if !d.session.is_empty() {
                w.push((d.session.clone(), Want::Text));
            }
            if !d.round.is_empty() {
                w.push((d.round.clone(), if d.round_numeric { Want::Number } else { Want::Text }));
            }
        }
    }
    if let Some(t) = q.time.as_ref().filter(|t| !t.is_empty()) {
        w.push((t.clone(), Want::Number));
    }
    if let Some(z) = q.z.as_ref().filter(|z| !z.is_empty()) {
        w.push((z.clone(), Want::Number));
    }
    for c in q.filter.iter().chain(extra) {
        w.push((c.column().to_owned(), if matches!(c, Clause::Range { .. }) { Want::Number } else { Want::Text }));
    }
    w.sort_by(|a, b| a.0.cmp(&b.0).then((a.1 as u8).cmp(&(b.1 as u8))));
    w.dedup();
    w
}

struct Frame {
    x0: f64,
    y0: f64,
    size: f64,
    n: usize,
}

/// The files, Parquet as they are, CSV / ACMI as tables of (at least) `wants` (`wide`: the time
/// column, read at full width). `members[i]`: file `i` is a `.3dheat` container and that member
/// is read (a stored Parquet table in place, a deflated one inflated once and kept, a CSV / ACMI
/// one as a table, all through the readers a whole file goes through).
pub(crate) fn open_sources(files: &[PathBuf], members: &[String], wants: &[(String, Want)], wide: Option<&str>) -> Result<Vec<Source>> {
    files
        .par_iter()
        .enumerate()
        .map(|(i, p)| {
            let member = members.get(i).map(String::as_str).unwrap_or("");
            let what = || if member.is_empty() { p.display().to_string() } else { format!("{member} in {}", p.display()) };
            let name = if member.is_empty() { p.to_string_lossy().into_owned() } else { member.to_owned() };
            let stamp = member_stamp(p, member);
            let file = match crate::source::format_of(&name) {
                Format::Csv | Format::Acmi => TileFile::Table(open_table(p, member, &stamp, wants, wide).with_context(|| format!("reading {}", what()))?),
                Format::Container => bail!("{} is a container: its tables are tiled, one by one", what()),
                Format::Parquet => {
                    let bytes = if member.is_empty() { crate::source::map(p)? } else { member_bytes(p, member, &stamp)? };
                    TileFile::Parquet(ParquetFile::open(bytes).with_context(|| format!("reading {}", what()))?)
                }
            };
            Ok(Source { file })
        })
        .collect()
}

/// The square the files' x/y statistics span (a little margin so the maximum falls inside).
fn extent(sources: &[Source], x: &str, y: &str) -> Result<(f64, f64, f64)> {
    let (mut x0, mut x1, mut y0, mut y1) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for s in sources {
        for g in 0..s.file.row_groups() {
            let (a, b) = s.file.group_span(g, x).ok_or_else(|| anyhow!("no statistics for {x}: the extent needs them"))?;
            let (c, d) = s.file.group_span(g, y).ok_or_else(|| anyhow!("no statistics for {y}: the extent needs them"))?;
            x0 = x0.min(a);
            x1 = x1.max(b);
            y0 = y0.min(c);
            y1 = y1.max(d);
        }
    }
    if !x0.is_finite() || !y0.is_finite() {
        bail!("no rows");
    }
    let size = (x1 - x0).max(y1 - y0).max(1e-6) * 1.000_01;
    let (cx, cy) = ((x0 + x1) * 0.5, (y0 + y1) * 0.5);
    Ok((cx - size * 0.5, cy - size * 0.5, size))
}

/// The lowest and highest value of `column` over the files (`members`: as `TileQuery::members`),
/// from their row groups' statistics (None when a group has none, or there are no rows).
pub fn column_span(files: &[PathBuf], members: &[String], column: &str) -> Option<(f64, f64)> {
    sources_span(&open_sources(files, members, &[(column.to_owned(), Want::Number)], Some(column)).ok()?, column)
}

fn sources_span(sources: &[Source], column: &str) -> Option<(f64, f64)> {
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for s in sources {
        for g in 0..s.file.row_groups() {
            let (a, b) = s.file.group_span(g, column)?;
            lo = lo.min(a);
            hi = hi.max(b);
        }
    }
    (lo.is_finite() && hi.is_finite()).then_some((lo, hi))
}

/// Where a full pass also counts its rows by time (`Meta::buckets`): a coarser grid of a channel
/// per bucket and channel (`bucket * channels + c`), the buckets equal parts of `t0 + k * width`.
struct BucketBin<'a> {
    column: String,
    grid: &'a [AtomicU32],
    n: usize,
    /// Leaf cells to a bucket cell: `>> shift`.
    shift: u32,
    t0: f64,
    width: f64,
    count: usize,
    channels: usize,
    rows: &'a [AtomicU64],
}

impl BucketBin<'_> {
    fn bucket(&self, t: f64) -> usize {
        bucket_of(t, self.t0, self.width, self.count)
    }
}

/// Where a pass counts its rows' heights: per height cell (leaf cells `>> HEIGHT_SHIFT`) the
/// sum of their heights in steps (`z0 + v * step`) and their count, by all cores at once.
pub(crate) struct HeightBin<'a> {
    column: String,
    sum: &'a [AtomicU64],
    rows: &'a [AtomicU32],
    m: usize,
    z0: f64,
    step: f64,
}

/// The leaf's height cells (`HEIGHT << leaf` a side): sums in steps and rows, wrapping (a delta's
/// rows out, rows in).
pub(crate) struct HeightGrid {
    m: usize,
    sum: Vec<u64>,
    rows: Vec<u32>,
}

impl HeightGrid {
    fn new(leaf: u32) -> Self {
        let m = HEIGHT << leaf;
        Self { m, sum: vec![0; m * m], rows: vec![0; m * m] }
    }

    fn bin<'a>(&'a self, column: &str, z0: f64, step: f64) -> HeightBin<'a> {
        // SAFETY: as `Grid::atomics`: while shared, every access goes through these.
        let sum = unsafe { std::slice::from_raw_parts(self.sum.as_ptr() as *const AtomicU64, self.sum.len()) };
        let rows = unsafe { std::slice::from_raw_parts(self.rows.as_ptr() as *const AtomicU32, self.rows.len()) };
        HeightBin { column: column.to_owned(), sum, rows, m: self.m, z0, step }
    }

    /// As kept on disk (`heights.bin`): zstd of the sums (u64) then the rows (u32), little-endian.
    fn to_bytes(&self) -> Vec<u8> {
        let mut raw = Vec::with_capacity(self.sum.len() * 12);
        raw.extend(self.sum.iter().flat_map(|v| v.to_le_bytes()));
        raw.extend(self.rows.iter().flat_map(|v| v.to_le_bytes()));
        zstd::bulk::compress(&raw, 1).expect("zstd on memory")
    }

    fn from_bytes(b: &[u8], leaf: u32) -> Result<Self> {
        let mut g = Self::new(leaf);
        let n = g.m * g.m;
        let raw = zstd::bulk::decompress(b, n * 12)?;
        if raw.len() != n * 12 {
            bail!("heights of another size");
        }
        let (s, r) = raw.split_at(n * 8);
        for (d, c) in g.sum.iter_mut().zip(s.chunks_exact(8)) {
            *d = u64::from_le_bytes(c.try_into().unwrap());
        }
        for (d, c) in g.rows.iter_mut().zip(r.chunks_exact(4)) {
            *d = u32::from_le_bytes(c.try_into().unwrap());
        }
        Ok(g)
    }
}

/// Each level's heights (level `l`: `HEIGHT << l` a side) from the leaf's height grid: sums 2 x 2
/// up as the counts, means; a cell of no row takes its parent's mean (level 0's: every row's), so
/// a tile's heights run on under the reach of its cells' sprites.
fn height_levels(g: &HeightGrid, leaf: u32, z0: f64, step: f64) -> Vec<Heights> {
    let mut sums: Vec<(Vec<u64>, Vec<u64>)> = vec![(Vec::new(), Vec::new()); leaf as usize + 1];
    sums[leaf as usize] = (g.sum.clone(), g.rows.iter().map(|&r| r as u64).collect());
    for l in (0..leaf as usize).rev() {
        let m = HEIGHT << l;
        let (us, ur) = &sums[l + 1];
        let (mut s, mut r) = (vec![0u64; m * m], vec![0u64; m * m]);
        for y in 0..m {
            for x in 0..m {
                for k in 0..4 {
                    let at = (2 * y + k / 2) * 2 * m + 2 * x + k % 2;
                    s[y * m + x] = s[y * m + x].wrapping_add(us[at]);
                    r[y * m + x] += ur[at];
                }
            }
        }
        sums[l] = (s, r);
    }
    let (ts, tr) = sums[0].0.iter().zip(&sums[0].1).fold((0f64, 0u64), |(a, b), (&s, &r)| (a + s as f64, b + r));
    let all = if tr > 0 { (z0 + step * ts / tr as f64) as f32 } else { z0 as f32 };
    let mut out: Vec<Heights> = Vec::with_capacity(leaf as usize + 1);
    for (l, (s, r)) in sums.iter().enumerate() {
        let m = HEIGHT << l;
        let mut mean = vec![0f32; m * m];
        for i in 0..m * m {
            mean[i] = if r[i] > 0 {
                (z0 + step * (s[i] as f64 / r[i] as f64)) as f32
            } else if l == 0 {
                all
            } else {
                let p = &out[l - 1];
                p.mean[(i / m / 2) * (m / 2) + (i % m) / 2]
            };
        }
        out.push(Heights { mean, rows: r.iter().map(|&v| v.min(u32::MAX as u64) as u32).collect() });
    }
    out
}

/// Tile (x, y)'s heights of a level's (`height_levels`).
fn height_tile(h: &Heights, level: u32, tx: u32, ty: u32) -> Heights {
    let m = HEIGHT << level;
    let mut out = Heights { mean: Vec::with_capacity(HEIGHT * HEIGHT), rows: Vec::with_capacity(HEIGHT * HEIGHT) };
    for row in 0..HEIGHT {
        let at = (ty as usize * HEIGHT + row) * m + tx as usize * HEIGHT;
        out.mean.extend_from_slice(&h.mean[at..at + HEIGHT]);
        out.rows.extend_from_slice(&h.rows[at..at + HEIGHT]);
    }
    out
}

/// The bucket of time `t`: `floor((t - t0) / width)`, the last holding the span's end.
pub fn bucket_of(t: f64, t0: f64, width: f64, count: usize) -> usize {
    if width > 0.0 {
        (((t - t0) / width).floor().max(0.0) as usize).min(count - 1)
    } else {
        0
    }
}

/// Bins one row group's rows that `clauses` keep, adding `sign` (1, or u32::MAX to subtract);
/// `touched` (a bit per leaf tile) gets the tiles a row went into. With a split,
/// `names` are its named channels; the rows of any other value go to the channel after them.
/// With `buckets` (a full pass) each row of a finite time is also counted in its time bucket.
#[allow(clippy::too_many_arguments)]
fn bin_group(src: &Source, g: usize, q: &TileQuery, names: &[String], clauses: &[Clause], frame: &Frame, grid: &[AtomicU32], sign: u32, touched: Option<&[AtomicBits]>, buckets: Option<&BucketBin>, heights: Option<&HeightBin>) -> Result<u64> {
    let mut specs = vec![Spec { name: q.x.clone(), kind: Kind::F64 }, Spec { name: q.y.clone(), kind: Kind::F64 }];
    let ranged = q.split.as_ref().filter(|s| !s.ranges.is_empty());
    let sides = q.split.as_ref().filter(|s| s.ranges.is_empty()).and_then(|s| s.sides.as_ref());
    if let Some(s) = &q.split {
        specs.push(Spec { name: s.column.clone(), kind: if ranged.is_some() { Kind::F64 } else { Kind::Dict } });
    }
    if let Some(d) = sides {
        if !d.session.is_empty() {
            specs.push(Spec { name: d.session.clone(), kind: Kind::Dict });
        }
        if !d.round.is_empty() {
            specs.push(Spec { name: d.round.clone(), kind: if d.round_numeric { Kind::F64 } else { Kind::Dict } });
        }
    }
    // The heights' column before the time's: the time stays last.
    let z_at = heights.map(|h| {
        specs.push(Spec { name: h.column.clone(), kind: Kind::F64 });
        specs.len() - 1
    });
    if let Some(b) = buckets {
        specs.push(Spec { name: b.column.clone(), kind: Kind::F64 });
    }
    let cols = src.file.read_group_where(g, &specs, clauses)?;
    let zs: Option<&[f64]> = match z_at.map(|i| &cols[i]) {
        Some(Out::F64(v)) => Some(v),
        Some(_) => bail!("vertical column {} not numeric", heights.map(|h| h.column.as_str()).unwrap_or("")),
        None => None,
    };
    let (Out::F64(xs), Out::F64(ys)) = (&cols[0], &cols[1]) else { bail!("x/y not numeric") };
    let times: Option<&[f64]> = match (buckets, cols.last()) {
        (Some(_), Some(Out::F64(t))) => Some(t),
        (Some(b), _) => bail!("time column {} not numeric", b.column),
        _ => None,
    };
    let mut bucket_rows = vec![0u64; buckets.map_or(0, |b| b.count)];
    // A numeric column split by ranges: each row's channel by its value.
    let range_channels: Option<Vec<i32>> = match (ranged, cols.get(2)) {
        (Some(s), Some(Out::F64(v))) => Some(v.iter().map(|&x| s.range_channel(x) as i32).collect()),
        (Some(s), _) => bail!("split column {} not numeric", s.column),
        _ => None,
    };
    let channel: Option<(Vec<i32>, &[u32])> = match (&q.split, cols.get(2)) {
        (Some(_), Some(Out::Dict(d))) => {
            let map = d.labels.iter().map(|l| names.iter().position(|v| v == l).unwrap_or(names.len()) as i32).collect();
            Some((map, &d.ids))
        }
        _ => None,
    };
    // Lined-up sides: each row's channel by its match, round and team (the team's own value where none).
    let side_channels: Option<Vec<i32>> = match (sides, cols.get(2)) {
        (Some(d), Some(Out::Dict(team))) => Some(side_channels(d, names, team, &cols[3..])?),
        _ => None,
    };
    let n = frame.n;
    let inv = n as f64 / frame.size;
    let plane = n * n;
    let side = n / TILE;
    let mut mine = vec![0u64; if touched.is_some() { (side * side).div_ceil(64) } else { 0 }];
    let mut counted = 0u64;
    for i in 0..xs.len() {
        let cx = ((xs[i] - frame.x0) * inv).floor();
        let cy = ((ys[i] - frame.y0) * inv).floor();
        if !(cx >= 0.0 && cy >= 0.0 && cx < n as f64 && cy < n as f64) {
            continue;
        }
        let c = match (side_channels.as_ref().or(range_channels.as_ref()), &channel) {
            (Some(per_row), _) => {
                let c = per_row[i];
                if c < 0 {
                    continue;
                }
                c as usize
            }
            (None, Some((map, ids))) => {
                let c = map[ids[i] as usize];
                if c < 0 {
                    continue;
                }
                c as usize
            }
            (None, None) => 0,
        };
        grid[c * plane + cy as usize * n + cx as usize].fetch_add(sign, Ordering::Relaxed);
        if let (Some(h), Some(zs)) = (heights, zs) {
            if zs[i].is_finite() {
                let v = ((zs[i] - h.z0) / h.step).round().clamp(0.0, HEIGHT_STEPS) as u64;
                let at = (cy as usize >> HEIGHT_SHIFT) * h.m + (cx as usize >> HEIGHT_SHIFT);
                h.sum[at].fetch_add(if sign == 1 { v } else { v.wrapping_neg() }, Ordering::Relaxed);
                h.rows[at].fetch_add(sign, Ordering::Relaxed);
            }
        }
        if let (Some(b), Some(ts)) = (buckets, times) {
            if ts[i].is_finite() {
                let k = b.bucket(ts[i]);
                let (bx, by) = (cx as usize >> b.shift, cy as usize >> b.shift);
                b.grid[(k * b.channels + c) * b.n * b.n + by * b.n + bx].fetch_add(1, Ordering::Relaxed);
                bucket_rows[k] += 1;
            }
        }
        if !mine.is_empty() {
            let t = (cy as usize / TILE) * side + cx as usize / TILE;
            mine[t / 64] |= 1 << (t % 64);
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
    if let Some(b) = buckets {
        for (a, &r) in b.rows.iter().zip(&bucket_rows) {
            if r != 0 {
                a.fetch_add(r, Ordering::Relaxed);
            }
        }
    }
    Ok(counted)
}

/// Each row's channel under lined-up sides: its (session, round, team) side's named channel,
/// else its team's own value's (the other channel after the named ones). `rest` holds the
/// session column then the round column, as `Sides` names them.
pub(crate) fn side_channels(d: &Sides, names: &[String], team: &Dict, rest: &[Out]) -> Result<Vec<i32>> {
    let mut at = 0;
    let mut next = || {
        let c = rest.get(at);
        at += 1;
        c
    };
    let session = if d.session.is_empty() { None } else { Some(next().ok_or_else(|| anyhow!("no session column {}", d.session))?) };
    let round = if d.round.is_empty() { None } else { Some(next().ok_or_else(|| anyhow!("no round column {}", d.round))?) };
    let label = |c: Option<&Out>, i: usize| -> String {
        match c {
            Some(Out::Dict(v)) => v.labels[v.ids[i] as usize].clone(),
            Some(Out::F64(v)) if v[i].is_finite() => format!("{}", v[i].round() as i64),
            _ => String::new(),
        }
    };
    let own: Vec<i32> = team.labels.iter().map(|l| names.iter().position(|v| v == l).unwrap_or(names.len()) as i32).collect();
    let mut memo: HashMap<(String, String, u32), i32> = HashMap::new();
    let mut out = Vec::with_capacity(team.ids.len());
    for (i, &t) in team.ids.iter().enumerate() {
        let key = (label(session, i), label(round, i), t);
        let c = match memo.get(&key) {
            Some(&c) => c,
            None => {
                let tl = &team.labels[t as usize];
                let c = match d.map.get(&(key.0.clone(), key.1.clone(), tl.clone())) {
                    Some(side) => names.iter().position(|v| v == side).unwrap_or(names.len()) as i32,
                    None => own[t as usize],
                };
                memo.insert(key, c);
                c
            }
        };
        out.push(c);
    }
    Ok(out)
}

/// A split's named channels when it lists none: its column's most common values
/// in the rows `clauses` keep of the first groups of `order`, sorted.
pub(crate) fn discover(sources: &[Source], order: &[(usize, usize)], column: &str, clauses: &[Clause]) -> Result<Vec<String>> {
    let spec = [Spec { name: column.to_owned(), kind: Kind::Dict }];
    let counts = order[..order.len().min(DISCOVER_GROUPS)]
        .par_iter()
        .map(|&(f, g)| -> Result<HashMap<String, u64>> {
            let cols = sources[f].file.read_group_where(g, &spec, clauses)?;
            let mut m = HashMap::new();
            if let Some(Out::Dict(d)) = cols.first() {
                let mut per = vec![0u64; d.labels.len()];
                for &id in &d.ids {
                    per[id as usize] += 1;
                }
                for (l, c) in d.labels.iter().zip(per) {
                    if c > 0 {
                        *m.entry(l.clone()).or_insert(0) += c;
                    }
                }
            }
            Ok(m)
        })
        .try_reduce(HashMap::new, |mut a, b| {
            for (k, v) in b {
                *a.entry(k).or_insert(0) += v;
            }
            Ok(a)
        })?;
    let mut v: Vec<(String, u64)> = counts.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    // Null reads as "": those rows are the other channel's.
    let mut names: Vec<String> = v.into_iter().filter(|(l, _)| !l.is_empty()).take(SPLIT_NAMED).map(|(l, _)| l).collect();
    names.sort();
    Ok(names)
}

/// Visit order: a fixed shuffle, so any prefix is a fair sample of the files.
pub(crate) fn shuffled(mut work: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    let mut s: u64 = 0x9e37_79b9_7f4a_7c15;
    for i in (1..work.len()).rev() {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        work.swap(i, (s % (i as u64 + 1)) as usize);
    }
    work
}

/// Whether a row group's rows can be kept differently by `old` and `new`, on the statistics.
pub(crate) fn may_differ(src: &Source, g: usize, old: &[Clause], new: &[Clause]) -> bool {
    let by_col = |cs: &[Clause]| -> HashMap<String, Vec<String>> {
        let mut m: HashMap<String, Vec<String>> = HashMap::new();
        for c in cs {
            m.entry(c.column().to_owned()).or_default().push(clause_text(c));
        }
        m
    };
    let (om, nm) = (by_col(old), by_col(new));
    let cols: HashSet<&String> = om.keys().chain(nm.keys()).collect();
    let shared: Vec<Clause> = old.iter().filter(|c| om.get(c.column()) == nm.get(c.column())).cloned().collect();
    // Rows the unchanged clauses drop are dropped under both.
    if !src.file.group_may_match(g, &shared) {
        return false;
    }
    for col in cols {
        if om.get(col) == nm.get(col) {
            continue;
        }
        let o: Vec<Clause> = old.iter().filter(|c| c.column() == col).cloned().collect();
        let n: Vec<Clause> = new.iter().filter(|c| c.column() == col).cloned().collect();
        // Both rule the group out: no row kept either way.
        if !src.file.group_may_match(g, &o) && !src.file.group_may_match(g, &n) {
            continue;
        }
        // Both keep every row: ranges spanning the group's values (no nulls).
        let keeps_all = |cs: &[Clause]| -> bool {
            cs.iter().all(|c| match c {
                Clause::Range { min, max, .. } => match src.file.group_span(g, col) {
                    Some((lo, hi)) => {
                        src.file.group_nulls(g, col) == Some(0) && min.is_none_or(|m| lo >= m) && max.is_none_or(|m| hi <= m)
                    }
                    None => false,
                },
                Clause::Set { .. } => false,
            })
        };
        if keeps_all(&o) && keeps_all(&n) {
            continue;
        }
        return true;
    }
    false
}

// ---------------------------------------------------------------- building

/// What a build is doing, for `HeatPyramid`.
#[derive(Debug, Clone, Default)]
pub struct Status {
    pub meta: Meta,
    pub fraction: f64,
    pub complete: bool,
    pub estimate_levels: u32,
    pub error: String,
    /// Answered from the cache (`meta.how` says how it was built).
    pub cached: bool,
}

pub struct Build {
    status: Mutex<Status>,
    /// Estimate tiles while building: id -> bytes.
    estimate: RwLock<HashMap<u64, Bytes>>,
    done: (Mutex<bool>, Condvar),
    /// Asked to stop (`TileStore::cancel`): checked before it starts and before each row group.
    cancelled: std::sync::atomic::AtomicBool,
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

/// Leaf level that fits `budget` bytes for the grid and its levels.
fn fitting_level(want: u32, channels: usize, budget: u64) -> u32 {
    let mut l = want.min(MAX_LEVEL);
    while l > 0 {
        let n = (TILE << l) as u64;
        // leaf + the levels (a third) + their copy when summing.
        if n * n * channels as u64 * 4 * 7 / 3 <= budget {
            break;
        }
        l -= 1;
    }
    l
}

/// What a build starts from and leaves besides its pyramid.
#[derive(Default)]
struct Plan {
    /// A cached pyramid of another filter: the delta's base.
    base: Option<(Meta, PathBuf)>,
    /// The time-bucketed pyramid of the query without its time window: the first picture at once.
    buckets_from: Option<(Meta, PathBuf)>,
    /// Keep this full pass's rows in time buckets too, as the pyramid of this key in this folder.
    buckets_to: Option<(String, PathBuf)>,
}

/// The pyramid of `q` (and with `plan.buckets_to` its time buckets'), written to `dir`.
fn run_build(q: TileQuery, key: String, dir: PathBuf, plan: Plan, build: Arc<Build>, threads: Option<&rayon::ThreadPool>) -> Result<(Meta, Option<Meta>)> {
    let t0 = Instant::now();
    let Plan { base, buckets_from, buckets_to } = plan;
    let base_filter = base.as_ref().map(|(m, _)| parse_clauses(&m.filter)).unwrap_or_default();
    let sources = open_sources(&q.files, &q.members, &wants_of(&q, &base_filter), q.time.as_deref())?;
    let filter = canonical(&q.filter);
    let rows_total: u64 = sources.iter().map(|s| s.file.rows()).sum();
    let all: Vec<(usize, usize)> = sources.iter().enumerate().flat_map(|(f, s)| (0..s.file.row_groups()).map(move |g| (f, g))).collect();
    // Groups the statistics rule out hold no rows of the filter's; the rest in a fixed shuffle.
    let order = shuffled(all.iter().copied().filter(|&(f, g)| sources[f].file.group_may_match(g, &filter)).collect());
    // The frame and channels come from what the build starts from: a delta's base, else the time buckets.
    let from = base.as_ref().or(buckets_from.as_ref()).map(|(m, _)| m);
    // A split's named channels (kept from what it starts from), then one for the other rows.
    let names: Vec<String> = match (&q.split, from) {
        (None, _) => Vec::new(),
        (Some(_), Some(m)) => m.channel_names[..m.channel_names.len().saturating_sub(m.other as usize)].to_vec(),
        (Some(s), None) if !s.ranges.is_empty() => s.ranges.iter().take(SPLIT_NAMED).map(|&r| Split::range_name(r)).collect(),
        (Some(s), None) if s.values.is_empty() => discover(&sources, &order, &s.column, &filter)?,
        (Some(s), None) => s.values.iter().take(SPLIT_NAMED).cloned().collect(),
    };
    let other = q.split.is_some();
    let channels = names.len() + other as usize;
    let channels = channels.max(1);
    let channel_names = if other { names.iter().cloned().chain([String::new()]).collect() } else { vec![String::new()] };
    let (x0, y0, size, leaf) = match (&base, &buckets_from) {
        (Some((m, _)), _) => (m.x0, m.y0, m.size, m.leaf_level),
        (None, Some((m, _))) => (m.x0, m.y0, m.size, m.main_leaf),
        (None, None) => {
            let (x0, y0, size) = extent(&sources, &q.x, &q.y)?;
            let mut budget = (crate::memory::available_bytes() / 3).max(256 << 20);
            if channels > 1 {
                budget = budget.min(SPLIT_GRID_BYTES);
            }
            (x0, y0, size, fitting_level(q.leaf_level, channels, budget))
        }
    };
    let n = TILE << leaf;
    let frame = Frame { x0, y0, size, n };
    let mut meta = Meta {
        key: key.clone(),
        base: q.base(),
        filter: filter.iter().map(clause_text).collect(),
        x0,
        y0,
        size,
        leaf_level: leaf,
        channels: channels as u32,
        channel_names: channel_names.clone(),
        other,
        rows_total,
        split_column: q.split.as_ref().map(|s| s.column.clone()).unwrap_or_default(),
        split_ranges: q.split.as_ref().map(|s| s.ranges.iter().take(SPLIT_NAMED).map(|&(a, b)| [a, b]).collect()).unwrap_or_default(),
        ..Default::default()
    };
    meta.groups = all.len() as u64;
    // The tiles' heights: the vertical column's span over the files (statistics) cut in fixed steps;
    // a delta counts in its base's steps (into its base's sums).
    let zcol = q.z.clone().filter(|z| !z.is_empty());
    let zfix: Option<(f64, f64)> = match (&base, &zcol) {
        (Some((m, _)), Some(_)) => (!m.height_column.is_empty()).then_some((m.z0, m.zstep)),
        (None, Some(z)) => sources_span(&sources, z).map(|(lo, hi)| (lo, ((hi - lo) / HEIGHT_STEPS).max(1e-12))),
        _ => None,
    };
    if let (Some(z), Some((z0, step))) = (&zcol, zfix) {
        meta.height_column = z.clone();
        meta.z0 = z0;
        meta.zstep = step;
    }
    let hgrid: Option<HeightGrid> = match (zfix, &base) {
        (Some(_), Some((_, bdir))) => Some(HeightGrid::from_bytes(&std::fs::read(bdir.join("heights.bin")).context("the base's heights")?, leaf)?),
        (Some(_), None) => Some(HeightGrid::new(leaf)),
        _ => None,
    };
    let hbin = match (&hgrid, zfix, &zcol) {
        (Some(g), Some((z0, step)), Some(z)) => Some(g.bin(z, z0, step)),
        _ => None,
    };
    let hlevels = || -> Option<Vec<Heights>> { hgrid.as_ref().zip(zfix).map(|(g, (z0, step))| height_levels(g, leaf, z0, step)) };
    build.status.lock().unwrap().meta = meta.clone();

    // A time window over the time buckets: whole buckets summed, the edge ones by their overlap, at once.
    let mut bucketed = false;
    if let (Some((bm, bdir)), Some((lo, hi))) = (&buckets_from, q.time_window()) {
        let fits = (bm.x0, bm.y0, bm.size, bm.main_leaf) == (x0, y0, size, leaf) && bm.channels as usize == bm.buckets as usize * channels;
        if fits {
            let pack = crate::source::map(&bdir.join("tiles.bin"))?;
            let (est, est_levels, level_max, rows) = bucket_estimate_from(bm, &pack, lo, hi)?;
            *build.estimate.write().unwrap() = est;
            let mut st = build.status.lock().unwrap();
            st.estimate_levels = est_levels;
            st.meta.first_ms = t0.elapsed().as_secs_f64() * 1e3;
            st.meta.level_max = level_max;
            st.meta.rows_counted = rows;
            meta.first_ms = st.meta.first_ms;
            bucketed = true;
        }
    }

    let grid = Grid::new(n, channels);
    let counted = AtomicU64::new(0);
    let read = AtomicU64::new(0);
    let failed: Mutex<Option<anyhow::Error>> = Mutex::new(None);
    let cancelled = || build.cancelled.load(Ordering::Relaxed);
    let visit = |items: &[(usize, usize)], clauses: &[Clause], sign: u32, grid: &[AtomicU32], touched: Option<&[AtomicBits]>, buckets: Option<&BucketBin>, heights: Option<&HeightBin>| {
        let work = || {
            items.par_iter().for_each(|&(f, g)| {
                if cancelled() || failed.lock().unwrap().is_some() {
                    return;
                }
                match bin_group(&sources[f], g, &q, &names, clauses, &frame, grid, sign, touched, buckets, heights) {
                    Ok(c) => {
                        if sign == 1 {
                            counted.fetch_add(c, Ordering::Relaxed);
                        } else {
                            counted.fetch_sub(c, Ordering::Relaxed);
                        }
                    }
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

    let mut bucket_meta = None;
    let packed = if let Some((bm, bdir)) = &base {
        // Incremental: only the groups the change touches, into a grid of differences
        // (wrapping: a cell's old rows out, its new rows in), then only the tiles that changed.
        meta.how = "delta".into();
        meta.delta_base = bm.key.clone();
        let old: Vec<Clause> = parse_clauses(&bm.filter);
        counted.store(bm.rows_counted, Ordering::Relaxed);
        let groups = shuffled(all.iter().copied().filter(|&(f, g)| may_differ(&sources[f], g, &old, &filter)).collect());
        let side = 1usize << leaf;
        let touched: Vec<AtomicBits> = (0..(side * side).div_ceil(64)).map(|_| AtomicBits::new(0)).collect();
        let atoms = grid.atomics();
        // Coarse first, as a full pass: a share of the groups, then the base's coarse levels
        // with the change seen there scaled up to all of them, as the first picture (unless
        // the time buckets gave a better one).
        let first = groups.len().div_ceil(SAMPLE_SHARE).max(1).min(groups.len());
        visit(&groups[..first], &old, u32::MAX, atoms, Some(&touched), None, hbin.as_ref());
        visit(&groups[..first], &filter, 1, atoms, Some(&touched), None, hbin.as_ref());
        if !bucketed && first < groups.len() && failed.lock().unwrap().is_none() && !cancelled() {
            let rows = |gs: &[(usize, usize)]| gs.iter().map(|&(f, g)| sources[f].file.group_rows(g)).sum::<u64>();
            let scale = rows(&groups) as f64 / rows(&groups[..first]).max(1) as f64;
            let (est, est_levels, level_max) = delta_estimate(&grid, scale, bm, bdir, hlevels().as_deref())?;
            *build.estimate.write().unwrap() = est;
            let mut st = build.status.lock().unwrap();
            st.estimate_levels = est_levels;
            st.meta.first_ms = t0.elapsed().as_secs_f64() * 1e3;
            st.meta.level_max = level_max;
            meta.first_ms = st.meta.first_ms;
        }
        visit(&groups[first..], &old, u32::MAX, atoms, Some(&touched), None, hbin.as_ref());
        visit(&groups[first..], &filter, 1, atoms, Some(&touched), None, hbin.as_ref());
        meta.groups_read = groups.len() as u64;
        stopped()?;
        let bits: Vec<u64> = touched.iter().map(|a| a.load(Ordering::Relaxed)).collect();
        pack_delta(&grid, &bits, bm, bdir, hlevels().as_deref())?
    } else {
        meta.how = "full".into();
        // The time buckets, when asked for and the time column has statistics.
        let time_col = q.time.clone().unwrap_or_default();
        let span = buckets_to.as_ref().and_then(|_| sources_span(&sources, &time_col));
        let bcount = TIME_BUCKETS.min(255 / channels);
        let bleaf = leaf.saturating_sub(BUCKET_LEVELS_UP);
        let bgrid = span.filter(|_| bcount > 0).map(|_| Grid::new(TILE << bleaf, bcount * channels));
        let brows: Vec<AtomicU64> = (0..bcount).map(|_| AtomicU64::new(0)).collect();
        let bin = match (&bgrid, span) {
            (Some(g), Some((a, b))) => Some(BucketBin {
                column: time_col.clone(),
                grid: g.atomics(),
                n: g.n,
                shift: leaf - bleaf,
                t0: a,
                width: (b - a) / bcount as f64,
                count: bcount,
                channels,
                rows: &brows,
            }),
            _ => None,
        };
        let candidate_rows: u64 = order.iter().map(|&(f, g)| sources[f].file.group_rows(g)).sum();
        let first = order.len().div_ceil(SAMPLE_SHARE).max(1).min(order.len());
        let atoms = grid.atomics();
        visit(&order[..first], &filter, 1, atoms, None, bin.as_ref(), hbin.as_ref());
        if !bucketed && first < order.len() && !cancelled() {
            // Coarse first: the sample, scaled up, as the first picture.
            let sampled: u64 = order[..first].iter().map(|&(f, g)| sources[f].file.group_rows(g)).sum();
            let scale = candidate_rows as f64 / sampled.max(1) as f64;
            let est_levels = ESTIMATE_LEVELS.min(leaf + 1);
            let top = est_levels - 1;
            let levels = pyramid(downsample(&grid.cells, n, channels, 1 << (leaf - top)), top, channels);
            // The sample's heights: means, not scaled.
            let hl = hlevels();
            let mut est = HashMap::new();
            for l in 0..est_levels {
                for (x, y, b) in encode_level(&levels[l as usize], l, channels, true, scale, hl.as_ref().map(|h| &h[l as usize])) {
                    est.insert(tile_id(l, x, y), Bytes::from(b));
                }
            }
            *build.estimate.write().unwrap() = est;
            let mut st = build.status.lock().unwrap();
            st.estimate_levels = est_levels;
            st.meta.first_ms = t0.elapsed().as_secs_f64() * 1e3;
            st.meta.level_max = levels.iter().map(|l| (*l.iter().max().unwrap_or(&0) as f64 * scale) as u32).collect();
            meta.first_ms = st.meta.first_ms;
        }
        visit(&order[first..], &filter, 1, atoms, None, bin.as_ref(), hbin.as_ref());
        meta.groups_read = order.len() as u64;
        stopped()?;
        let hl = hlevels();
        let cut = bin.map(|b| (b.t0, b.width, b.count));
        if let (Some((t0b, width, count)), Some(g), Some((bkey, bdir))) = (cut, bgrid, &buckets_to) {
            // The time buckets first (their grid freed before the leaf's levels are made).
            let bchannels = count * channels;
            let Packed { pack, index, level_max, written } = pack_full(pyramid(g.cells, bleaf, bchannels), bchannels, hl.as_ref().map(|h| &h[..=bleaf as usize]));
            let bucket_rows: Vec<u64> = brows.iter().map(|a| a.load(Ordering::Relaxed)).collect();
            let bm = Meta {
                key: bkey.clone(),
                // Never a delta's base: its channels are buckets.
                base: format!("{}\u{1d}buckets", q.base()),
                filter: filter.iter().map(clause_text).collect(),
                x0,
                y0,
                size,
                leaf_level: bleaf,
                channels: bchannels as u32,
                channel_names: channel_names.clone(),
                other,
                rows_total,
                rows_counted: bucket_rows.iter().sum(),
                level_max,
                how: "buckets".into(),
                groups: all.len() as u64,
                groups_read: order.len() as u64,
                index,
                bytes: pack.len() as u64,
                tiles_written: written,
                time: time_col.clone(),
                t0: t0b,
                t1: t0b + width * count as f64,
                buckets: count as u32,
                bucket_rows,
                main_leaf: leaf,
                split_column: meta.split_column.clone(),
                split_ranges: meta.split_ranges.clone(),
                height_column: meta.height_column.clone(),
                z0: meta.z0,
                zstep: meta.zstep,
                ..Default::default()
            };
            write_pyramid(bdir, &pack, &bm, None)?;
            bucket_meta = Some(bm);
        }
        // Every level, packed.
        pack_full(pyramid(grid.cells, leaf, channels), channels, hl.as_deref())
    };
    meta.rows_counted = counted.load(Ordering::Relaxed);
    let Packed { pack, index, level_max, written } = packed;
    meta.level_max = level_max;
    meta.index = index;
    meta.tiles_written = written;
    // The leaf's height sums, for a delta from this pyramid.
    let heights = hgrid.as_ref().map(HeightGrid::to_bytes);
    meta.bytes = pack.len() as u64 + heights.as_ref().map_or(0, |h| h.len() as u64);
    meta.total_ms = t0.elapsed().as_secs_f64() * 1e3;
    if meta.first_ms == 0.0 {
        meta.first_ms = meta.total_ms;
    }
    write_pyramid(&dir, &pack, &meta, heights.as_deref())?;
    Ok((meta, bucket_meta))
}

/// A pyramid on disk: `tiles.bin` (written whole, then renamed), its leaf's height sums
/// (`heights.bin`, a pyramid of a vertical column) and `meta.json`.
fn write_pyramid(dir: &Path, pack: &[u8], meta: &Meta, heights: Option<&[u8]>) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    if let Some(h) = heights {
        std::fs::write(dir.join("heights.bin"), h)?;
    }
    let tmp = dir.join("tiles.bin.part");
    std::fs::write(&tmp, pack)?;
    std::fs::rename(&tmp, dir.join("tiles.bin"))?;
    std::fs::write(dir.join("meta.json"), serde_json::to_vec(meta)?)?;
    Ok(())
}

/// Each time bucket's share of the window [lo, hi]: the part of its span inside (1 for a
/// bucket wholly inside, 0 outside). A span of no length: its one bucket in or out.
pub fn bucket_weights(m: &Meta, lo: f64, hi: f64) -> Vec<f64> {
    let count = m.buckets as usize;
    let width = (m.t1 - m.t0) / count.max(1) as f64;
    (0..count)
        .map(|k| {
            if width.is_nan() || width <= 0.0 {
                return if k == 0 && lo <= m.t0 && m.t0 <= hi { 1.0 } else { 0.0 };
            }
            let (a, b) = (m.t0 + k as f64 * width, m.t0 + (k + 1) as f64 * width);
            ((hi.min(b) - lo.max(a)) / width).clamp(0.0, 1.0)
        })
        .collect()
}

/// A time window's first picture from a time-bucketed pyramid (`Meta::buckets`): every tile of
/// its levels, each bucket's cells times its weight (`bucket_weights`) summed per channel, as
/// estimate tiles; whole buckets are exact, the edge ones as if their rows were spread evenly.
/// Also each level's largest cell and the window's rows so weighed.
fn bucket_estimate_from(bm: &Meta, pack: &[u8], lo: f64, hi: f64) -> Result<(HashMap<u64, Bytes>, u32, Vec<u32>, u64)> {
    let count = bm.buckets.max(1) as usize;
    let channels = (bm.channels as usize / count).max(1);
    let w = bucket_weights(bm, lo, hi);
    let rows = bm.bucket_rows.iter().zip(&w).map(|(&r, &w)| r as f64 * w).sum::<f64>().round() as u64;
    let cells = TILE * TILE;
    let items: Vec<(u32, u32, [u64; 2])> = bm.index.iter().enumerate().flat_map(|(l, idx)| idx.iter().map(move |(&t, &r)| (l as u32, t, r))).collect();
    let tiles: Vec<(u32, u64, Vec<u8>)> = items
        .par_iter()
        .filter_map(|&(l, t, [o, len])| {
            let tile = match decode_tile(&pack[o as usize..(o + len) as usize]) {
                Ok(t) => t,
                Err(e) => return Some(Err(e)),
            };
            let mut acc = vec![0f64; cells * channels];
            for (k, &wk) in w.iter().enumerate() {
                if wk == 0.0 {
                    continue;
                }
                for c in 0..channels {
                    let src = &tile.cells[(k * channels + c) * cells..(k * channels + c + 1) * cells];
                    for (a, &v) in acc[c * cells..(c + 1) * cells].iter_mut().zip(src) {
                        *a += v as f64 * wk;
                    }
                }
            }
            let out: Vec<u32> = acc.iter().map(|&v| v.round().min(u32::MAX as f64) as u32).collect();
            if out.iter().all(|&v| v == 0) {
                return None;
            }
            let side = 1u32 << l;
            let (x, y) = (t % side, t / side);
            Some(Ok((l, tile_id(l, x, y), encode_tile_h(l, x, y, channels, &out, true, tile.height.as_ref()))))
        })
        .collect::<Result<_>>()?;
    let levels = bm.leaf_level + 1;
    let mut level_max = vec![0u32; levels as usize];
    let mut est = HashMap::with_capacity(tiles.len());
    for (l, id, b) in tiles {
        level_max[l as usize] = level_max[l as usize].max(header_max(&b));
        est.insert(id, Bytes::from(b));
    }
    Ok((est, levels, level_max, rows))
}

pub(crate) fn parse_clauses(texts: &[String]) -> Vec<Clause> {
    texts
        .iter()
        .filter_map(|t| {
            let p: Vec<&str> = t.split('\u{1f}').collect();
            match p.as_slice() {
                ["R", col, lo, hi] => Some(Clause::Range { column: col.to_string(), min: lo.parse().ok(), max: hi.parse().ok() }),
                ["S", col, vals] => Some(Clause::Set { column: col.to_string(), values: vals.split('\u{1e}').map(String::from).collect() }),
                _ => None,
            }
        })
        .collect()
}

/// A pyramid's tiles, packed: the bytes of `tiles.bin`, its index, each level's largest cell.
struct Packed {
    pack: Vec<u8>,
    index: Vec<HashMap<u32, [u64; 2]>>,
    level_max: Vec<u32>,
    written: u64,
}

/// The largest cell, from a tile's header.
fn header_max(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[20..24].try_into().unwrap())
}

/// Every tile of every level encoded (with each level's heights, `height_levels`, when given).
fn pack_full(levels: Vec<Vec<u32>>, channels: usize, heights: Option<&[Heights]>) -> Packed {
    let mut out = Packed { pack: Vec::new(), index: Vec::new(), level_max: Vec::new(), written: 0 };
    for (l, cells) in levels.iter().enumerate() {
        out.level_max.push(cells.iter().copied().max().unwrap_or(0));
        let mut idx = HashMap::new();
        for (x, y, b) in encode_level(cells, l as u32, channels, false, 1.0, heights.map(|h| &h[l])) {
            idx.insert(y * (1 << l) + x, [out.pack.len() as u64, b.len() as u64]);
            out.pack.extend_from_slice(&b);
            out.written += 1;
        }
        out.index.push(idx);
    }
    out
}

/// A delta's first picture (estimate levels): the base's coarse levels plus `diff` (the leaf
/// grid's change so far, wrapping) times `scale`, cells below zero held at zero.
fn delta_estimate(diff: &Grid, scale: f64, bm: &Meta, bdir: &Path, heights: Option<&[Heights]>) -> Result<(HashMap<u64, Bytes>, u32, Vec<u32>)> {
    let base = crate::source::map(&bdir.join("tiles.bin"))?;
    delta_estimate_from(diff, scale, bm, &base, heights)
}

fn delta_estimate_from(diff: &Grid, scale: f64, bm: &Meta, base: &[u8], heights: Option<&[Heights]>) -> Result<(HashMap<u64, Bytes>, u32, Vec<u32>)> {
    let leaf = bm.leaf_level;
    let channels = diff.channels;
    let est_levels = ESTIMATE_LEVELS.min(leaf + 1);
    let top = est_levels - 1;
    let (nt, n, f) = (TILE << top, diff.n, 1usize << (leaf - top));
    let mut cells = vec![0u32; nt * nt * channels];
    let tiles = 1u32 << top;
    for (&t, &[o, len]) in bm.index.get(top as usize).into_iter().flatten() {
        let tile = decode_tile(&base[o as usize..(o + len) as usize])?;
        let (tx, ty) = ((t % tiles) as usize, (t / tiles) as usize);
        for c in 0..channels.min(tile.channels) {
            for row in 0..TILE {
                let src = &tile.cells[c * TILE * TILE + row * TILE..c * TILE * TILE + (row + 1) * TILE];
                let at = c * nt * nt + (ty * TILE + row) * nt + tx * TILE;
                cells[at..at + TILE].copy_from_slice(src);
            }
        }
    }
    let change = &diff.cells;
    cells.par_chunks_mut(nt).enumerate().for_each(|(r, dst)| {
        let (c, y) = (r / nt, r % nt);
        let plane = c * n * n;
        for (x, d) in dst.iter_mut().enumerate() {
            let mut sum = 0i64;
            for k in 0..f {
                let at = plane + (y * f + k) * n + x * f;
                sum += change[at..at + f].iter().map(|&v| v as i32 as i64).sum::<i64>();
            }
            if sum != 0 {
                *d = (*d as f64 + sum as f64 * scale).round().clamp(0.0, u32::MAX as f64) as u32;
            }
        }
    });
    let levels = pyramid(cells, top, channels);
    let level_max = levels.iter().map(|l| l.iter().copied().max().unwrap_or(0)).collect();
    let mut est = HashMap::new();
    for l in 0..est_levels {
        for (x, y, b) in encode_level(&levels[l as usize], l, channels, true, 1.0, heights.map(|h| &h[l as usize])) {
            est.insert(tile_id(l, x, y), Bytes::from(b));
        }
    }
    Ok((est, est_levels, level_max))
}

/// A delta's pyramid: `diff` (the leaf grid's change, wrapping) added to the
/// base's tiles where a row went (`touched`, a bit per leaf tile) and a cell
/// changed; those tiles and their ancestors encoded again, every other tile's
/// bytes copied from the base as they are.
fn pack_delta(diff: &Grid, touched: &[u64], bm: &Meta, bdir: &Path, heights: Option<&[Heights]>) -> Result<Packed> {
    let base = crate::source::map(&bdir.join("tiles.bin"))?;
    pack_delta_from(diff, touched, bm, &base, heights)
}

/// With `heights` (the new pyramid's, `height_levels`) every leaf tile a row went into is written
/// again (a row in and one out of a cell change its height, not its count).
fn pack_delta_from(diff: &Grid, touched: &[u64], bm: &Meta, base: &[u8], heights: Option<&[Heights]>) -> Result<Packed> {
    let leaf = bm.leaf_level as usize;
    let channels = diff.channels;
    let (n, plane, cells_per) = (diff.n, diff.n * diff.n, TILE * TILE * diff.channels);
    let base_tile = |l: usize, t: u32| -> Option<&[u8]> { bm.index.get(l)?.get(&t).map(|&[o, len]| &base[o as usize..(o + len) as usize]) };
    let cells_of = |l: usize, t: u32| -> Result<Vec<u32>> {
        match base_tile(l, t) {
            Some(b) => Ok(decode_tile(b)?.cells),
            None => Ok(vec![0u32; cells_per]),
        }
    };
    // Leaf tiles a row went into whose cells changed: the base's plus the difference.
    let side = 1u32 << leaf;
    let cand: Vec<u32> = (0..side * side).filter(|&t| touched[t as usize / 64] >> (t % 64) & 1 == 1).collect();
    let mut cur: HashMap<u32, Vec<u32>> = cand
        .par_iter()
        .filter_map(|&t| {
            let (tx, ty) = ((t % side) as usize, (t / side) as usize);
            let at = |c: usize, row: usize| c * plane + (ty * TILE + row) * n + tx * TILE;
            let changed = heights.is_some() || (0..channels).any(|c| (0..TILE).any(|row| diff.cells[at(c, row)..at(c, row) + TILE].iter().any(|&v| v != 0)));
            if !changed {
                return None;
            }
            let mut cells = match cells_of(leaf, t) {
                Ok(c) => c,
                Err(e) => return Some(Err(e)),
            };
            for c in 0..channels {
                for row in 0..TILE {
                    let src = &diff.cells[at(c, row)..at(c, row) + TILE];
                    let dst = &mut cells[c * TILE * TILE + row * TILE..c * TILE * TILE + (row + 1) * TILE];
                    for (d, &v) in dst.iter_mut().zip(src) {
                        *d = d.wrapping_add(v);
                    }
                }
            }
            Some(Ok((t, cells)))
        })
        .collect::<Result<_>>()?;
    // Level by level up: the changed tiles encoded, their parents summed 2 x 2 from
    // the changed children and the base's other children.
    let mut dirty: Vec<HashSet<u32>> = vec![HashSet::new(); leaf + 1];
    let mut encoded: Vec<Vec<(u32, Vec<u8>)>> = vec![Vec::new(); leaf + 1];
    for l in (0..=leaf).rev() {
        let ls = 1u32 << l;
        dirty[l] = cur.keys().copied().collect();
        encoded[l] = cur
            .par_iter()
            .filter(|(_, cells)| cells.iter().any(|&v| v != 0))
            .map(|(&t, cells)| {
                let h = heights.map(|h| height_tile(&h[l], l as u32, t % ls, t / ls));
                (t, encode_tile_h(l as u32, t % ls, t / ls, channels, cells, false, h.as_ref()))
            })
            .collect();
        if l == 0 {
            break;
        }
        let ps = ls / 2;
        let parents: HashSet<u32> = cur.keys().map(|&t| (t / ls / 2) * ps + (t % ls) / 2).collect();
        let parents: Vec<u32> = parents.into_iter().collect();
        let next: HashMap<u32, Vec<u32>> = parents
            .par_iter()
            .map(|&p| -> Result<(u32, Vec<u32>)> {
                let (px, py) = (p % ps, p / ps);
                let mut out = vec![0u32; cells_per];
                for q in 0..4u32 {
                    let ct = (py * 2 + q / 2) * ls + px * 2 + q % 2;
                    let owned;
                    let child: &[u32] = match cur.get(&ct) {
                        Some(c) => c,
                        None => {
                            owned = cells_of(l, ct)?;
                            &owned
                        }
                    };
                    let (oy, ox) = ((q / 2) as usize * TILE / 2, (q % 2) as usize * TILE / 2);
                    for c in 0..channels {
                        let (src, dst) = (&child[c * TILE * TILE..(c + 1) * TILE * TILE], c * TILE * TILE);
                        for row in 0..TILE {
                            let d = dst + (oy + row / 2) * TILE + ox;
                            for col in 0..TILE {
                                out[d + col / 2] = out[d + col / 2].saturating_add(src[row * TILE + col]);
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
        for (&t, &[o, len]) in &bm.index[l] {
            if dirty[l].contains(&t) {
                continue;
            }
            let b = &base[o as usize..(o + len) as usize];
            out.level_max[l] = out.level_max[l].max(header_max(b));
            out.index[l].insert(t, [out.pack.len() as u64, len]);
            out.pack.extend_from_slice(b);
        }
        for (t, b) in &encoded[l] {
            out.level_max[l] = out.level_max[l].max(header_max(b));
            out.index[l].insert(*t, [out.pack.len() as u64, b.len() as u64]);
            out.pack.extend_from_slice(b);
            out.written += 1;
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- the store

struct Entry {
    meta: Arc<Meta>,
    pack: Option<Bytes>,
    used: u64,
}

/// The tile cache on disk, its builds, its LRU.
pub struct TileStore {
    root: PathBuf,
    budget: u64,
    entries: Mutex<HashMap<String, Entry>>,
    builds: Mutex<HashMap<String, Arc<Build>>>,
    clock: AtomicU64,
    /// One build at a time: each takes every core.
    gate: Mutex<()>,
    pool: Option<rayon::ThreadPool>,
}

/// Where tiles go when nothing says: `HEAT3D_TILE_CACHE`, else the user's local data folder.
pub fn default_root() -> PathBuf {
    if let Some(p) = std::env::var_os("HEAT3D_TILE_CACHE") {
        return PathBuf::from(p);
    }
    if let Some(d) = std::env::var_os("HEAT3D_DATA_DIR") {
        return PathBuf::from(d).join("heat-tiles");
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("XDG_CACHE_HOME"))
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(std::env::temp_dir);
    crate::own_folders::guarded(base.join("3DHeat").join("heat-tiles"))
}

impl TileStore {
    /// A store at `root` keeping at most `budget` bytes of tiles. Existing pyramids are adopted,
    /// oldest first in line for eviction.
    pub fn open(root: PathBuf, budget: u64) -> Result<Self> {
        std::fs::create_dir_all(&root)?;
        let mut found: Vec<(SystemTime, String, Meta)> = Vec::new();
        for e in std::fs::read_dir(&root)?.flatten() {
            let mp = e.path().join("meta.json");
            let Ok(b) = std::fs::read(&mp) else {
                // A build that never finished.
                let _ = std::fs::remove_dir_all(e.path());
                continue;
            };
            let Ok(m) = serde_json::from_slice::<Meta>(&b) else { continue };
            let t = std::fs::metadata(&mp).and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH);
            found.push((t, m.key.clone(), m));
        }
        found.sort_by_key(|f| f.0);
        let entries = found.into_iter().enumerate().map(|(i, (_, k, m))| (k, Entry { meta: Arc::new(m), pack: None, used: i as u64 })).collect::<HashMap<_, _>>();
        let n = entries.len() as u64;
        let threads = std::env::var("HEAT3D_TILE_THREADS").ok().and_then(|v| v.parse().ok());
        let pool = threads.and_then(|t: usize| rayon::ThreadPoolBuilder::new().num_threads(t).build().ok());
        Ok(Self { root, budget, entries: Mutex::new(entries), builds: Mutex::new(HashMap::new()), clock: AtomicU64::new(n + 1), gate: Mutex::new(()), pool })
    }

    fn tick(&self) -> u64 {
        self.clock.fetch_add(1, Ordering::Relaxed)
    }

    /// The pyramid for `q`: cached, being built, or started now (in the background).
    pub fn query(self: &Arc<Self>, q: TileQuery) -> Result<Status> {
        if q.files.is_empty() {
            bail!("no files");
        }
        let key = q.key();
        if self.entries.lock().unwrap().contains_key(&key) {
            return Ok(self.status_of(&key).expect("cached"));
        }
        let mut builds = self.builds.lock().unwrap();
        if let Some(b) = builds.get(&key) {
            return Ok(b.status());
        }
        let build = Arc::new(Build {
            status: Mutex::new(Status::default()),
            estimate: RwLock::new(HashMap::new()),
            done: (Mutex::new(false), Condvar::new()),
            cancelled: Default::default(),
        });
        build.status.lock().unwrap().meta.how = "queued".into();
        builds.insert(key.clone(), build.clone());
        drop(builds);
        let me = self.clone();
        let k = key.clone();
        std::thread::Builder::new().name("heat-tiles".into()).spawn(move || {
            let gate = me.gate.lock().unwrap();
            let dir = me.root.join(&k);
            // Taken over by a later query while it waited: never started.
            let r = if build.cancelled.load(Ordering::Relaxed) {
                Err(anyhow!("cancelled"))
            } else {
                let base = me.delta_base(&q);
                let buckets_to = if base.is_none() { me.bucket_target(&q) } else { None };
                let plan = Plan { buckets_from: me.bucket_source(&q), buckets_to, base };
                run_build(q, k.clone(), dir.clone(), plan, build.clone(), me.pool.as_ref())
            };
            drop(gate);
            match r {
                Ok((meta, buckets)) => {
                    if let Some(bm) = buckets {
                        let bk = bm.key.clone();
                        me.entries.lock().unwrap().insert(bk, Entry { meta: Arc::new(bm), pack: None, used: me.tick() });
                    }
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
            // A failed build stays listed with its error until asked again (a cancelled one goes now).
            let failed = !build.status.lock().unwrap().error.is_empty() && !build.cancelled.load(Ordering::Relaxed);
            {
                let (m, cv) = &build.done;
                *m.lock().unwrap() = true;
                cv.notify_all();
            }
            if !failed {
                me.builds.lock().unwrap().remove(&k);
            } else {
                // Asked again later: tried again.
                std::thread::sleep(std::time::Duration::from_secs(2));
                me.builds.lock().unwrap().remove(&k);
            }
        })?;
        Ok(self.builds.lock().unwrap().get(&key).map(|b| b.status()).unwrap_or_else(|| {
            let mut s = Status::default();
            s.meta.key = key;
            s
        }))
    }

    /// The pyramid of `key`, cached or building; None when there is none. Starts nothing.
    pub fn status_of(&self, key: &str) -> Option<Status> {
        if let Some(e) = self.entries.lock().unwrap().get_mut(key) {
            e.used = self.tick();
            let mut m = (*e.meta).clone();
            m.index = Vec::new();
            return Some(Status { meta: m, fraction: 1.0, complete: true, estimate_levels: 0, error: String::new(), cached: true });
        }
        self.build_of(key).map(|b| b.status())
    }

    /// Whether the pyramid of `key` is whole (built and cached): cheap, no copy of its index.
    pub fn is_complete(&self, key: &str) -> bool {
        self.entries.lock().unwrap().contains_key(key)
    }

    /// Builds queued or running.
    pub fn builds_running(&self) -> usize {
        self.builds.lock().unwrap().len()
    }

    /// The build of `key`, while one runs.
    pub fn build_of(&self, key: &str) -> Option<Arc<Build>> {
        self.builds.lock().unwrap().get(key).cloned()
    }

    /// Stops the build of `key` (queued: never starts; running: before its next row group);
    /// nothing of it is kept. False when none runs.
    pub fn cancel(&self, key: &str) -> bool {
        match self.builds.lock().unwrap().get(key) {
            Some(b) => {
                b.cancelled.store(true, Ordering::Relaxed);
                true
            }
            None => false,
        }
    }

    /// The first picture of `q`'s time window from the time buckets (what its build publishes at
    /// once): decoded estimate tiles by id, and the window's rows so weighed. None without buckets.
    pub fn window_estimate(&self, q: &TileQuery) -> Result<Option<(HashMap<u64, Tile>, u64)>> {
        let (Some((bm, dir)), Some((lo, hi))) = (self.bucket_source(q), q.time_window()) else { return Ok(None) };
        let pack = crate::source::map(&dir.join("tiles.bin"))?;
        let (est, _, _, rows) = bucket_estimate_from(&bm, &pack, lo, hi)?;
        let tiles = est.into_iter().map(|(id, b)| Ok((id, decode_tile(&b)?))).collect::<Result<_>>()?;
        Ok(Some((tiles, rows)))
    }

    /// The time-bucketed pyramid a query's time window can start from (`TileQuery::bucket_key`).
    fn bucket_source(&self, q: &TileQuery) -> Option<(Meta, PathBuf)> {
        q.time_window()?;
        let key = q.bucket_key()?;
        let mut entries = self.entries.lock().unwrap();
        let e = entries.get_mut(&key)?;
        e.used = self.tick();
        Some(((*e.meta).clone(), self.root.join(&key)))
    }

    /// Where a full pass of `q` keeps its rows' time buckets: a query of a time column and no
    /// clause on it, whose buckets are not cached yet.
    fn bucket_target(&self, q: &TileQuery) -> Option<(String, PathBuf)> {
        if q.filters_time() {
            return None;
        }
        let key = q.bucket_key()?;
        if self.entries.lock().unwrap().contains_key(&key) {
            return None;
        }
        Some((key.clone(), self.root.join(&key)))
    }

    /// A cached pyramid whose filter differs from `q`'s, cheaper to start from than a full pass.
    fn delta_base(&self, q: &TileQuery) -> Option<(Meta, PathBuf)> {
        let base = q.base();
        let want: HashSet<String> = canonical(&q.filter).iter().map(clause_text).collect();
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
        let m = (*best.2).clone();
        drop(entries);
        // Worth it only when the change leaves most groups alone.
        let sources = open_sources(&q.files, &q.members, &wants_of(q, &parse_clauses(&m.filter)), q.time.as_deref()).ok()?;
        let old = parse_clauses(&m.filter);
        let new = canonical(&q.filter);
        // Full: every group the new filter may keep. Delta: each touched group read
        // under the old filter and the new, where each may keep rows; plus the leaf's load.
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

    /// Tiles of `key` by id, at most `budget` bytes; estimates while it builds.
    pub fn read(&self, key: &str, ids: &[u64], budget: u64) -> Result<TileRead> {
        let mut out = TileRead::default();
        let mut spent = 0u64;
        let (meta, pack) = {
            let mut entries = self.entries.lock().unwrap();
            match entries.get_mut(key) {
                Some(e) => {
                    e.used = self.tick();
                    if e.pack.is_none() {
                        e.pack = Some(crate::source::map(&self.root.join(key).join("tiles.bin"))?);
                    }
                    (Some(e.meta.clone()), e.pack.clone())
                }
                None => (None, None),
            }
        };
        let estimate = if meta.is_none() { self.build_of(key) } else { None };
        if meta.is_none() && estimate.is_none() {
            bail!("no pyramid {key}: query it first");
        }
        for &id in ids {
            let (l, y, x) = tile_of(id);
            let bytes: Option<Bytes> = match (&meta, &pack) {
                (Some(m), Some(p)) => {
                    if l > m.leaf_level || x >= 1 << l || y >= 1 << l {
                        out.empty.push(id);
                        continue;
                    }
                    m.index[l as usize].get(&(y * (1 << l) + x)).map(|&[o, n]| p.slice(o as usize..(o + n) as usize))
                }
                _ => {
                    let b = estimate.as_ref().unwrap();
                    let lv = b.status.lock().unwrap().estimate_levels;
                    if l >= lv {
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

    /// Drops least recently used pyramids past the budget.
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
}

#[derive(Default)]
pub struct TileRead {
    /// (id, bytes, estimate)
    pub tiles: Vec<(u64, Bytes, bool)>,
    pub empty: Vec<u64>,
    pub pending: Vec<u64>,
    pub deferred: Vec<u64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_round_trip() {
        let mut cells = vec![0u32; TILE * TILE * 2];
        cells[5] = 7;
        cells[TILE * TILE + 9] = 70_000;
        let b = encode_tile(3, 2, 5, 2, &cells, true);
        let t = decode_tile(&b).unwrap();
        assert_eq!((t.level, t.x, t.y, t.channels, t.estimate, t.max), (3, 2, 5, 2, true, 70_000));
        assert_eq!(t.cells, cells);
        assert_eq!(tile_of(tile_id(7, 127, 3)), (7, 3, 127));
    }

    #[test]
    fn levels_sum_to_the_same() {
        let mut g = Grid::new(TILE * 2, 1);
        g.cells[0] = 1;
        g.cells[TILE * 2 * 300 + 400] = 5;
        let l = pyramid(g.cells, 1, 1);
        assert_eq!(l[0].iter().map(|&v| v as u64).sum::<u64>(), 6);
        assert_eq!(l[0][150 * TILE + 200], 5);
    }

    #[test]
    fn a_split_keeps_its_grid_bounded() {
        // Two teams and the other channel keep the plain leaf; more channels give up levels, never memory.
        assert_eq!(fitting_level(5, 3, SPLIT_GRID_BYTES), 5);
        assert_eq!(fitting_level(5, 4, SPLIT_GRID_BYTES), 4);
        assert_eq!(fitting_level(5, SPLIT_NAMED + 1, SPLIT_GRID_BYTES), 3);
    }

    #[test]
    fn keys_ignore_clause_order() {
        let q = |f: Vec<Clause>| TileQuery { files: vec!["a.parquet".into()], x: "x".into(), y: "y".into(), filter: f, split: None, leaf_level: 5, time: None, ..Default::default() };
        let a = Clause::Range { column: "time".into(), min: Some(1.0), max: None };
        let b = Clause::Set { column: "team".into(), values: vec!["red".into(), "blue".into()] };
        let b2 = Clause::Set { column: "team".into(), values: vec!["blue".into(), "red".into()] };
        assert_eq!(q(vec![a.clone(), b]).key(), q(vec![b2, a.clone()]).key());
        assert_ne!(q(vec![a]).key(), q(vec![]).key());
        assert_eq!(parse_clauses(&[clause_text(&Clause::Range { column: "t".into(), min: Some(2.5), max: None })]), vec![Clause::Range { column: "t".into(), min: Some(2.5), max: None }]);
    }

    #[test]
    fn bucket_weights_are_the_windows_share() {
        let m = Meta { buckets: 4, t0: 0.0, t1: 8.0, ..Default::default() };
        assert_eq!(bucket_weights(&m, 2.0, 6.0), vec![0.0, 1.0, 1.0, 0.0]);
        assert_eq!(bucket_weights(&m, 1.0, 5.0), vec![0.5, 1.0, 0.5, 0.0]);
        assert_eq!(bucket_weights(&m, f64::NEG_INFINITY, f64::INFINITY), vec![1.0; 4]);
        assert_eq!(bucket_weights(&m, 9.0, 12.0), vec![0.0; 4]);
        let flat = Meta { buckets: 4, t0: 3.0, t1: 3.0, ..Default::default() };
        assert_eq!(bucket_weights(&flat, 0.0, 5.0), vec![1.0, 0.0, 0.0, 0.0]);
        assert_eq!((bucket_of(-1.0, 0.0, 2.0, 4), bucket_of(7.9, 0.0, 2.0, 4), bucket_of(8.0, 0.0, 2.0, 4)), (0, 3, 3));
    }

    #[test]
    fn a_cancelled_build_never_starts() {
        let dir = std::env::temp_dir().join(format!("heat3d-tiles-cancel-{}", std::process::id()));
        let store = Arc::new(TileStore::open(dir.clone(), 1 << 20).unwrap());
        let q = TileQuery { files: vec![dir.join("none.parquet")], x: "x".into(), y: "y".into(), ..Default::default() };
        // Another build holds the gate: this one waits, is taken over, and never runs.
        let gate = store.gate.lock().unwrap();
        store.query(q.clone()).unwrap();
        assert!(store.cancel(&q.key()));
        let b = store.build_of(&q.key()).unwrap();
        drop(gate);
        b.wait();
        assert_eq!(b.status().error, "cancelled");
        // Gone at once (not kept as failed), nothing cached.
        for _ in 0..200 {
            if store.build_of(&q.key()).is_none() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(store.build_of(&q.key()).is_none() && !store.is_complete(&q.key()));
        assert!(!store.cancel("nothing"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Every tile of every level, decoded, by level and index.
    fn tiles_of(p: &Packed) -> Vec<HashMap<u32, Vec<u32>>> {
        p.index.iter().map(|idx| idx.iter().map(|(&t, &[o, len])| (t, decode_tile(&p.pack[o as usize..(o + len) as usize]).unwrap().cells)).collect()).collect()
    }

    #[test]
    fn a_delta_rewrites_only_the_tiles_that_changed() {
        // Leaf level 2 (4 x 4 tiles), two channels; cells pseudo-random, some tiles empty.
        let (leaf, ch) = (2u32, 2usize);
        let n = TILE << leaf;
        let mut s: u64 = 7;
        let mut a = vec![0u32; n * n * ch];
        for (i, v) in a.iter_mut().enumerate() {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            let (x, y) = ((i % n) / TILE, ((i / n) % n) / TILE);
            if (x + y) % 3 != 0 && s % 5 == 0 {
                *v = (s % 1000) as u32;
            }
        }
        let base = pack_full(pyramid(a.clone(), leaf, ch), ch, None);
        let bm = Meta { leaf_level: leaf, channels: ch as u32, index: base.index.clone(), ..Default::default() };
        // Rows out of tile (1, 2) and into the empty tile (0, 0); tile (3, 3) touched with no net change.
        let mut b = a.clone();
        let mut diff = Grid::new(n, ch);
        let mut touched = vec![0u64; 1];
        let mut change = |x: usize, y: usize, c: usize, d: i64| {
            let i = c * n * n + y * n + x;
            let nv = (b[i] as i64 + d) as u32;
            diff.cells[i] = diff.cells[i].wrapping_add(nv.wrapping_sub(b[i]));
            b[i] = nv;
            let t = (y / TILE) * (1 << leaf) + x / TILE;
            touched[0] |= 1 << t;
        };
        let at = |tx: usize, ty: usize, o: usize| (tx * TILE + o, ty * TILE + o);
        let (x, y) = at(1, 2, 3);
        change(x, y, 1, 5);
        let (x, y) = at(1, 2, 40);
        change(x, y, 0, -(a[y * n + x] as i64));
        let (x, y) = at(0, 0, 9);
        change(x, y, 0, 12);
        let (x, y) = at(3, 3, 1);
        change(x, y, 0, 3);
        change(x, y, 0, -3);
        let delta = pack_delta_from(&diff, &touched, &bm, &base.pack, None).unwrap();
        let full = pack_full(pyramid(b, leaf, ch), ch, None);
        assert_eq!(delta.level_max, full.level_max);
        assert_eq!(tiles_of(&delta), tiles_of(&full));
        // Two leaf tiles and their ancestors: (1,2) and (0,0) at level 2, their parents (0,1) and (0,0) at 1, the root.
        assert_eq!(delta.written, 2 + 2 + 1);
        // The first picture with the whole change seen (scale 1): the full pyramid's levels, as estimates.
        let (est, levels, level_max) = delta_estimate_from(&diff, 1.0, &bm, &base.pack, None).unwrap();
        assert_eq!(levels, leaf + 1);
        assert_eq!(level_max, full.level_max);
        let want = tiles_of(&full);
        let mut got: Vec<HashMap<u32, Vec<u32>>> = vec![HashMap::new(); levels as usize];
        for (id, b) in &est {
            let t = decode_tile(b).unwrap();
            assert!(t.estimate);
            let (l, y, x) = tile_of(*id);
            got[l as usize].insert(y * (1 << l) + x, t.cells);
        }
        assert_eq!(got, want);
        // Half the change seen, scaled by 2: a removal can't take a cell under zero.
        let mut half = Grid::new(n, ch);
        for (h, d) in half.cells.iter_mut().zip(&diff.cells) {
            *h = ((*d as i32) / 2) as u32;
        }
        let (est, _, _) = delta_estimate_from(&half, 2.0, &bm, &base.pack, None).unwrap();
        assert!(est.values().all(|b| decode_tile(b).is_ok()));
    }
}
