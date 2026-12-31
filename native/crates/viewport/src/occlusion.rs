//! A model level's structures and water, and what they do to the heat (Stage 5), as the web
//! engine has them (`drawLevel`, `sealStructures`, `renderStructureDepth`, `peelDepthLayers`):
//!
//! - the water after the ground: a surface with its own tint, writing depth;
//! - the structures as see-through shells (faces, then edges) after everything solid in the
//!   scene, and their depth sealed into the scene's at the end of the pass, colour untouched,
//!   so the heat behind a wall is dimmed;
//! - the nearest structure surface in a target of its own when points behind the terrain are
//!   cut (`hideBehindGround`), so the heat tells a wall from a hillside;
//! - `HEAT_DEPTH_LAYERS` peeled layers behind the nearest surface, so the heat counts the walls
//!   in front of a row and dims per wall.
//!
//! The shaders are the engine's (`mesh.wgsl`, `wire.wgsl`, `peel.wgsl`, `map.wgsl`). The level is a
//! `GpuMesh` (`uploadMesh`): one vertex buffer, colours, UVs and tile numbers always backed, up to
//! five index sets (ground, structures, their edges, water, the ground's own edges once asked for),
//! its tile table and its texture (the level's atlas with its mip levels, `loadAtlas`) once sent.
//! The page's messages are `src/render/native/levelMessages.ts`.

use crate::generated::*;
use crate::renderer::{module, tex2d, DEPTH_FORMAT, SCENE_FORMAT};
use crate::LevelMesh;

const W_MESH: &str = include_str!("../wgsl/mesh.wgsl");
const W_WIRE: &str = include_str!("../wgsl/wire.wgsl");
const W_PEEL: &str = include_str!("../wgsl/peel.wgsl");
const W_MAP: &str = include_str!("../wgsl/map.wgsl");

impl LevelMesh {
    /// `LEVEL_MESH`'s body after its kind and id: a 10-word head (vertex floats, ground indices,
    /// has colours, structure indices, edge indices, water indices, has UVs (bit 1: and layer
    /// weights), tile numbers (0 none, 1 u32, 2 u16 padded to a whole word), tile-table floats, the
    /// structure indices' glass at their end (its top bit: the same level again, texture kept)), the
    /// bounds (6 floats), then positions+normals, colours, UVs, tile numbers, the tile table, the
    /// layer weights (a word a vertex, only with tiles) and the four index sets; the glass is taken
    /// off the structures into a set of its own. None for a short body.
    pub fn parse(b: &[u8]) -> Option<Self> {
        const HEAD: usize = 16 * 4;
        if b.len() < HEAD {
            return None;
        }
        let w = |k: usize| u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]]) as usize;
        let (nv, ng, has_colours, ns, ne, nw, has_uvs, has_tiles, nr, nglass) = (w(0), w(1), w(2) != 0, w(3), w(4), w(5), w(6) != 0, w(7) != 0, w(8), w(9) & 0x7fff_ffff);
        let has_blend = has_uvs && has_tiles && w(6) & 2 != 0;
        let n = nv / 6;
        let nc = if has_colours { n * 3 } else { 0 };
        let nu = if has_uvs { n * 2 } else { 0 };
        // The page sends 16-bit tile numbers as they are (widening them there held its frame).
        let narrow = w(7) == 2;
        let nt = match (has_tiles, narrow) {
            (false, _) => 0,
            (true, false) => n,
            (true, true) => n.checked_add(1)? / 2,
        };
        let nb = if has_blend { n } else { 0 };
        let words = nv.checked_add(nc)?.checked_add(nu)?.checked_add(nt)?.checked_add(nr)?.checked_add(nb)?.checked_add(ng)?.checked_add(ns)?.checked_add(ne)?.checked_add(nw)?;
        if b.len() < HEAD + words.checked_mul(4)? {
            return None;
        }
        let mut at = HEAD;
        let mut take = |n: usize| {
            let s = &b[at..at + n * 4];
            at += n * 4;
            s
        };
        let floats = |s: &[u8]| s.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<f32>>();
        let words = |s: &[u8]| s.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<u32>>();
        let bounds = floats(&b[40..64]);
        let vertices = floats(take(nv));
        let colours = has_colours.then(|| floats(take(nc)));
        let uvs = has_uvs.then(|| floats(take(nu)));
        let uv_tiles = has_tiles.then(|| {
            let s = take(nt);
            if narrow {
                s.chunks_exact(2).take(n).map(|c| u16::from_le_bytes([c[0], c[1]]) as u32).collect::<Vec<u32>>()
            } else {
                words(s)
            }
        });
        let tile_rects = has_tiles.then(|| floats(take(nr)));
        let uv_blend = has_blend.then(|| words(take(nb)));
        let indices = words(take(ng));
        let (structure, glass) = split_glass(words(take(ns)), nglass);
        Some(Self {
            vertices,
            colours,
            uvs,
            uv_tiles,
            tile_rects,
            uv_blend,
            indices,
            structure,
            glass,
            edges: words(take(ne)),
            water: words(take(nw)),
            bounds: [bounds[0], bounds[1], bounds[2], bounds[3], bounds[4], bounds[5]],
        })
    }
}

/// A structure set split into its solid triangles and the `glass` indices at its end (`ModelLevel.structureGlass`).
pub fn split_glass(mut structure: Vec<u32>, glass: usize) -> (Vec<u32>, Vec<u32>) {
    let at = structure.len() - (glass - glass % 3).min(structure.len());
    let glass = structure.split_off(at);
    (structure, glass)
}

/// The largest buffer a level slab is given (`SLAB_BYTES` in src/render/levelSlabs.ts): making and
/// filling a near-gigabyte buffer in one piece held the card for a frame and more.
pub const SLAB_BYTES: usize = 128 << 20;

/// `SLAB_BYTES`, or the MB in `HEAT3D_LEVEL_SLAB_MB`: the level gate (tools/check-level-drawn.mjs) has a level of a
/// few MB come in slabs, as only the largest maps do.
pub fn slab_bytes() -> usize {
    std::env::var("HEAT3D_LEVEL_SLAB_MB").ok().and_then(|v| v.parse::<usize>().ok()).filter(|&mb| mb > 0).map_or(SLAB_BYTES, |mb| (mb << 20).min(SLAB_BYTES))
}

/// One index set (primitives of `per` indices) cut into `count` slabs of `n` vertices: each slab's
/// primitives numbered from its first vertex, and the ones across slabs (or past the last vertex) as
/// they were (`splitSet`).
fn cut_set(set: &[u32], per: usize, n: usize, count: usize) -> (Vec<Vec<u32>>, Vec<u32>) {
    let mut slabs: Vec<Vec<u32>> = vec![Vec::new(); count];
    let mut spill = Vec::new();
    for p in set.chunks_exact(per) {
        let k = p[0] as usize / n;
        let lo = (k * n) as u32;
        let hi = lo.saturating_add(n as u32);
        if k < count && p.iter().all(|&v| v >= lo && v < hi) {
            slabs[k].extend(p.iter().map(|&v| v - lo));
        } else {
            spill.extend_from_slice(p);
        }
    }
    (slabs, spill)
}

impl LevelMesh {
    /// A level past `SLAB_BYTES` a buffer cut into slabs (`slabPlan`, `splitLevel`): slab k holds
    /// the vertices [k n, (k + 1) n) and the primitives whose corners all lie there; the few across
    /// slabs go into one more mesh with copies of their vertices (the spill), last. None when it fits.
    /// Taken apart from the end, so the vertices are copied once, a slab at a time.
    pub fn into_slabs(self) -> Result<Vec<LevelMesh>, LevelMesh> {
        self.into_slabs_of(SLAB_BYTES)
    }

    /// `into_slabs` with slabs of at most `slab_bytes` a buffer.
    pub fn into_slabs_of(mut self, slab_bytes: usize) -> Result<Vec<LevelMesh>, LevelMesh> {
        let nv = self.vertices.len() / 6;
        let biggest = [self.indices.len(), self.structure.len(), self.glass.len(), self.edges.len(), self.water.len()].into_iter().max().unwrap_or(0);
        let count = (nv * 24).div_ceil(slab_bytes).max((biggest * 4).div_ceil(slab_bytes));
        if count <= 1 || nv == 0 {
            return Err(self);
        }
        let n = nv.div_ceil(count);
        let (mut ground, g_spill) = cut_set(&std::mem::take(&mut self.indices), 3, n, count);
        let (mut structure, s_spill) = cut_set(&std::mem::take(&mut self.structure), 3, n, count);
        let (mut glass, gl_spill) = cut_set(&std::mem::take(&mut self.glass), 3, n, count);
        let (mut edges, e_spill) = cut_set(&std::mem::take(&mut self.edges), 2, n, count);
        let (mut water, w_spill) = cut_set(&std::mem::take(&mut self.water), 3, n, count);
        let has = |a: &Option<Vec<f32>>, per: usize| a.as_ref().is_some_and(|a| a.len() >= nv * per);
        let (has_c, has_u, has_t) = (has(&self.colours, 3), has(&self.uvs, 2), self.uv_tiles.as_ref().is_some_and(|t| t.len() >= nv));
        let has_b = has_t && self.uv_blend.as_ref().is_some_and(|b| b.len() >= nv);
        // The spill, from the vertices before they are taken apart.
        let spill = {
            let mut ids: Vec<u32> = g_spill.iter().chain(&s_spill).chain(&gl_spill).chain(&e_spill).chain(&w_spill).copied().collect();
            ids.sort_unstable();
            ids.dedup();
            let local = |set: &[u32]| set.iter().map(|v| ids.binary_search(v).unwrap_or(0) as u32).collect::<Vec<u32>>();
            let gather = |a: &[f32], per: usize| {
                let mut out = vec![0f32; ids.len() * per];
                for (l, &v) in ids.iter().enumerate() {
                    if let Some(src) = a.get(v as usize * per..v as usize * per + per) {
                        out[l * per..l * per + per].copy_from_slice(src);
                    }
                }
                out
            };
            (!ids.is_empty()).then(|| LevelMesh {
                vertices: gather(&self.vertices, 6),
                colours: has_c.then(|| gather(self.colours.as_ref().unwrap(), 3)),
                uvs: has_u.then(|| gather(self.uvs.as_ref().unwrap(), 2)),
                uv_tiles: has_t.then(|| {
                    let t = self.uv_tiles.as_ref().unwrap();
                    ids.iter().map(|&v| t.get(v as usize).copied().unwrap_or(0)).collect()
                }),
                tile_rects: self.tile_rects.clone(),
                uv_blend: has_b.then(|| {
                    let b = self.uv_blend.as_ref().unwrap();
                    ids.iter().map(|&v| b.get(v as usize).copied().unwrap_or(0)).collect()
                }),
                indices: local(&g_spill),
                structure: local(&s_spill),
                glass: local(&gl_spill),
                edges: local(&e_spill),
                water: local(&w_spill),
                bounds: self.bounds,
            })
        };
        let mut out = Vec::with_capacity(count + 1);
        for k in (0..count).rev() {
            let lo = (k * n).min(nv);
            let take = |a: &mut Option<Vec<f32>>, per: usize, has: bool| if has { a.as_mut().map(|a| a.split_off(lo * per)) } else { None };
            let colours = take(&mut self.colours, 3, has_c);
            let uvs = take(&mut self.uvs, 2, has_u);
            out.push(LevelMesh {
                vertices: self.vertices.split_off(lo * 6),
                colours,
                uvs,
                uv_tiles: if has_t { self.uv_tiles.as_mut().map(|t| t.split_off(lo)) } else { None },
                tile_rects: self.tile_rects.clone(),
                uv_blend: if has_b { self.uv_blend.as_mut().map(|b| b.split_off(lo)) } else { None },
                indices: std::mem::take(&mut ground[k]),
                structure: std::mem::take(&mut structure[k]),
                glass: std::mem::take(&mut glass[k]),
                edges: std::mem::take(&mut edges[k]),
                water: std::mem::take(&mut water[k]),
                bounds: self.bounds,
            });
        }
        out.reverse();
        out.extend(spill);
        Ok(out)
    }
}

/// `buildEdgeList`: every edge of a triangle list once, as line-list index pairs, in the order of
/// the sorted (low, high) keys - the web's order, so the lines blend alike.
pub fn edge_list(indices: &[u32]) -> Vec<u32> {
    let tris = indices.len() / 3;
    let mut keys = Vec::with_capacity(tris * 3);
    let mut add = |a: u32, b: u32| keys.push(((a.min(b) as u64) << 32) | a.max(b) as u64);
    for t in indices.chunks_exact(3) {
        add(t[0], t[1]);
        add(t[1], t[2]);
        add(t[2], t[0]);
    }
    keys.sort_unstable();
    keys.dedup();
    let mut out = Vec::with_capacity(keys.len() * 2);
    for k in keys {
        out.push((k >> 32) as u32);
        out.push(k as u32);
    }
    out
}

/// `frustumPlanes`: left, right, bottom, top and near (OpenGL's, which holds WebGPU's) of a
/// column-major view-projection, no far plane.
pub fn frustum_planes(m: &[f32]) -> [f32; 20] {
    let r = |i: usize, j: usize| m[j * 4 + i];
    let mut out = [0f32; 20];
    for (p, (sign, row)) in [(1.0, 0), (-1.0, 0), (1.0, 1), (-1.0, 1), (1.0, 2)].into_iter().enumerate() {
        for k in 0..4 {
            out[p * 4 + k] = r(3, k) + sign * r(row, k);
        }
    }
    out
}

/// `boxOutsideFrustum`: whether a box (min x, y, z, max x, y, z) lies wholly outside a plane.
pub fn box_outside_frustum(planes: &[f32; 20], b: &[f32; 6]) -> bool {
    planes.chunks_exact(4).any(|p| {
        let x = if p[0] >= 0.0 { b[3] } else { b[0] };
        let y = if p[1] >= 0.0 { b[4] } else { b[1] };
        let z = if p[2] >= 0.0 { b[5] } else { b[2] };
        p[0] * x + p[1] * y + p[2] * z + p[3] < 0.0
    })
}

/// Whether a buffer of `bytes` may be made on `device` (its limit, and wgpu's 4-byte rule).
pub fn buffer_fits(device: &wgpu::Device, bytes: u64) -> bool {
    bytes <= device.limits().max_buffer_size
}

/// An index set of the level on the GPU.
pub struct Indices {
    pub buf: wgpu::Buffer,
    pub count: u32,
    /// A big set's triangles by where they lie (`cells_of`), each cell's run in the buffer and its
    /// box, so a frame draws the runs in view (`draw_runs`); empty: drawn whole.
    pub cells: Vec<Cell>,
}

/// One cell of a big index set: its run of indices, the box of its triangles, and its coarser
/// copies (`add_lods`), finest first.
#[derive(Clone, Copy, Debug)]
pub struct Cell {
    pub start: u32,
    pub count: u32,
    pub bounds: [f32; 6],
    pub lods: [Lod; LOD_LEVELS],
    pub n_lods: u8,
}

/// A cell's coarser copy: its run in the set's buffer, and how far a vertex of it lies at most
/// from where the full mesh has it, world units.
#[derive(Clone, Copy, Debug, Default)]
pub struct Lod {
    pub start: u32,
    pub count: u32,
    pub err: f32,
}

/// Coarser copies a cell keeps at most, each on a grid twice the one before.
pub const LOD_LEVELS: usize = 6;
/// How far on screen a coarser copy may move the surface, pixels: under one, so the picture and
/// the depths the heat reads are the full mesh's to the pixel.
pub const LOD_PIXELS: f32 = 0.75;

impl Cell {
    /// The run to draw where a vertex may move `allowed` world units: the coarsest copy within it.
    fn pick(&self, allowed: f32) -> (u32, u32) {
        let mut r = (self.start, self.count);
        for l in &self.lods[..self.n_lods as usize] {
            if l.err > allowed {
                break;
            }
            r = (l.start, l.count);
        }
        r
    }
}

/// What a frame's view decides about a big set's cells: which are in view (`planes`) and how
/// fine each is drawn - the coarsest copy that moves no vertex more than `LOD_PIXELS` on
/// screen, nor more than `max_err` in the world (half a heat sprite: the cut behind the ground
/// lets a row lie one sprite radius under the surface).
#[derive(Clone, Copy, Debug)]
pub struct View {
    pub planes: [f32; 20],
    /// The view-projection's last row: clip w (the view depth under perspective, 1 parallel).
    depth: [f32; 4],
    /// Pixels a world unit spans at w = 1.
    px: f32,
    max_err: f32,
    lod: bool,
}

impl View {
    /// From a column-major view-projection and the target's size in pixels.
    pub fn new(m: &[f32], width: f32, height: f32, max_err: f32) -> Self {
        let r = |i: usize, j: usize| m[j * 4 + i];
        let len = |i: usize| (r(i, 0).powi(2) + r(i, 1).powi(2) + r(i, 2).powi(2)).sqrt();
        // `HEAT3D_VIEWPORT_LOD=off`: every cell drawn whole (to measure what the copies save).
        let lod = std::env::var("HEAT3D_VIEWPORT_LOD").as_deref() != Ok("off");
        Self { planes: frustum_planes(m), depth: [r(3, 0), r(3, 1), r(3, 2), r(3, 3)], px: (len(0) * width * 0.5).max(len(1) * height * 0.5), max_err, lod }
    }

    /// Triangles drawn of `cells` in this view, and of them at full detail: for probes and tests.
    pub fn triangles(&self, cells: &[Cell]) -> (usize, usize) {
        let mut all = (0, 0);
        for c in cells.iter().filter(|c| !box_outside_frustum(&self.planes, &c.bounds)) {
            let (start, count) = c.pick(self.allowed(&c.bounds));
            all.0 += count as usize / 3;
            if start == c.start {
                all.1 += count as usize / 3;
            }
        }
        all
    }

    /// How far a vertex of a cell in box `b` may move, world units: 0 where the box reaches the
    /// camera's plane. At the box's nearest depth, with half again for a point off the axis (its
    /// move in depth shifts it on screen too).
    fn allowed(&self, b: &[f32; 6]) -> f32 {
        if !self.lod || !(self.px > 0.0) {
            return 0.0;
        }
        let d = &self.depth;
        let x = if d[0] >= 0.0 { b[0] } else { b[3] };
        let y = if d[1] >= 0.0 { b[1] } else { b[4] };
        let z = if d[2] >= 0.0 { b[2] } else { b[5] };
        let w = d[0] * x + d[1] * y + d[2] * z + d[3];
        if !(w > 0.0) {
            return 0.0;
        }
        (LOD_PIXELS * w / (1.5 * self.px)).min(self.max_err)
    }
}

/// A small fast hash for the simplifier's maps (FxHash's mix).
#[derive(Default)]
struct Fx(u64);

impl std::hash::Hasher for Fx {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(b as u64);
        }
    }
    fn write_u32(&mut self, i: u32) {
        self.write_u64(i as u64);
    }
    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

type FxBuild = std::hash::BuildHasherDefault<Fx>;

/// A textured mesh's texture coordinates per vertex (`uvs`, two floats; -1 on a vertex with no
/// tile: no texture) and repeating-image tile numbers (`tiles`, 0: the atlas's own coordinates),
/// for `simplify`'s clusters.
#[derive(Clone, Copy)]
pub struct Texturing<'a> {
    pub uvs: &'a [f32],
    pub tiles: Option<&'a [u32]>,
}

/// A cell's coarser copies: its vertices snapped together on grids of twice, four times... its
/// typical edge (vertex clustering: each grid box keeps one of its own vertices, the triangles
/// that collapse go, repeats go), each with the farthest a vertex can have moved (the box's
/// diagonal). The vertex buffer stays as it is; a copy is indices into it. Copies that save
/// little are not kept; the last is under 16 triangles or `LOD_LEVELS` grids on.
///
/// Textured (`tex`): a box's vertices join only where they also share an atlas tile and lie in
/// one box of a texture-coordinate grid scaled to the cell's texture density (its typical
/// coordinate change per world unit, times twice the box's size). Along a surface the coordinates
/// change smoothly, so its vertices still join and the image moves with the surface; across a
/// seam (the same corner with another place in the atlas) they jump: there the corners stay put on
/// both sides, so no triangle stretches over the atlas and no crack opens along the seam.
fn simplify(vertices: &[f32], tex: Option<Texturing>, idx: &[u32], b: &[f32; 6]) -> Vec<(f32, Vec<u32>)> {
    use std::collections::{HashMap, HashSet};
    let tris = idx.len() / 3;
    if tris < 64 {
        return Vec::new();
    }
    let at = |i: u32| &vertices[i as usize * 6..i as usize * 6 + 3];
    let step = (tris / 256).max(1);
    let mut edges: Vec<f32> = (0..tris)
        .step_by(step)
        .map(|t| {
            let (p, q, r) = (at(idx[t * 3]), at(idx[t * 3 + 1]), at(idx[t * 3 + 2]));
            let e = |a: &[f32], c: &[f32]| ((a[0] - c[0]).powi(2) + (a[1] - c[1]).powi(2) + (a[2] - c[2]).powi(2)).sqrt();
            e(p, q).max(e(q, r)).max(e(r, p))
        })
        .collect();
    edges.sort_by(|a, c| a.total_cmp(c));
    let e0 = edges[edges.len() / 2];
    if !(e0 > 0.0) || !e0.is_finite() {
        return Vec::new();
    }
    let uv_at = |i: u32| tex.map(|t| (t.uvs[i as usize * 2], t.uvs[i as usize * 2 + 1]));
    let tile_at = |i: u32| tex.and_then(|t| t.tiles).map_or(0, |t| t[i as usize]);
    // As the mesh shader has it: a tiled coordinate may be negative, an atlas one is -1 for none.
    let textured = |i: u32, u: (f32, f32)| tile_at(i) != 0 || u.0 >= 0.0;
    // Texture coordinates per world unit along the cell's edges (their median), per tile (a
    // repeating image runs at its own rate), for the coordinate grid; none where nothing is textured.
    let mut density: HashMap<u32, f32, FxBuild> = HashMap::default();
    if tex.is_some() {
        let mut by_tile: HashMap<u32, Vec<f32>, FxBuild> = HashMap::default();
        for t in (0..tris).step_by(step) {
            for (i, j) in [(idx[t * 3], idx[t * 3 + 1]), (idx[t * 3 + 1], idx[t * 3 + 2]), (idx[t * 3 + 2], idx[t * 3])] {
                let (Some(u), Some(v)) = (uv_at(i), uv_at(j)) else { continue };
                if !textured(i, u) || !textured(j, v) || tile_at(i) != tile_at(j) {
                    continue;
                }
                let (p, q) = (at(i), at(j));
                let world = ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt();
                let uv = ((u.0 - v.0).powi(2) + (u.1 - v.1).powi(2)).sqrt();
                if world > 0.0 && uv.is_finite() {
                    by_tile.entry(tile_at(i)).or_default().push(uv / world);
                }
            }
        }
        for (tile, mut d) in by_tile {
            let m = d.len() / 2;
            density.insert(tile, *d.select_nth_unstable_by(m, |a, c| a.total_cmp(c)).1);
        }
    }
    // Seam corners: a vertex whose exact place another vertex shares with another tile or other
    // coordinates (beyond a quarter of a typical edge's change). They stay where they are in every
    // copy, so both sides of a seam keep the same border: no crack opens along it, and no triangle
    // reaches over the atlas.
    let mut seam: HashSet<u32, FxBuild> = HashSet::default();
    if tex.is_some() {
        let mut first: HashMap<[u32; 3], u32, FxBuild> = HashMap::default();
        for &i in idx {
            let p = at(i);
            let f = *first.entry([p[0].to_bits(), p[1].to_bits(), p[2].to_bits()]).or_insert(i);
            if f == i || seam.contains(&i) {
                continue;
            }
            let (u, v) = (uv_at(i).unwrap_or_default(), uv_at(f).unwrap_or_default());
            let (ti, tf) = (textured(i, u).then(|| tile_at(i)), textured(f, v).then(|| tile_at(f)));
            let eps = ti.and_then(|t| density.get(&t)).map_or(0.0, |d| 0.25 * d * e0);
            if ti != tf || ((u.0 - v.0).powi(2) + (u.1 - v.1).powi(2)).sqrt() > eps {
                seam.insert(i);
                seam.insert(f);
            }
        }
    }
    let mut out = Vec::new();
    let mut prev = tris;
    // Each grid from the one before: its boxes nest in the next one's, so a vertex snapped twice
    // is still inside its box of the coarser grid (the error stays that box's diagonal), and each
    // grid works on the fewer triangles the one before left.
    let mut cur = idx.to_vec();
    let mut reps: HashMap<(u64, u32, i64), u32, FxBuild> = HashMap::default();
    let mut seen: HashSet<(u32, u32, u32), FxBuild> = HashSet::default();
    for k in 1..=LOD_LEVELS {
        let s = e0 * (1u32 << k) as f32;
        let inv = 1.0 / s;
        let q = |v: f32, lo: f32| (((v - lo) * inv).max(0.0) as u64).min((1 << 21) - 1);
        // The texture-coordinate grid: twice the change across a box (no change measured: one box per tile).
        let uv_inv = |tile: u32| density.get(&tile).filter(|&&d| d > 0.0).map_or(0.0, |d| 1.0 / (2.0 * d * s));
        reps.clear();
        seen.clear();
        let mut rep = |i: u32| {
            if seam.contains(&i) {
                return i;
            }
            let p = at(i);
            let key = q(p[0], b[0]) | q(p[1], b[1]) << 21 | q(p[2], b[2]) << 42;
            let (tile, uv) = match uv_at(i) {
                // No texture here: its own class, the colours join as on an untextured mesh.
                None => (0, 0),
                Some(u) if !textured(i, u) => (u32::MAX, 0),
                Some(u) => {
                    let tile = tile_at(i);
                    let inv = uv_inv(tile);
                    let g = |x: f32| ((x * inv).floor() as i64).clamp(-(1 << 30), 1 << 30);
                    (tile, g(u.0) << 32 ^ g(u.1) & 0xffff_ffff)
                }
            };
            *reps.entry((key, tile, uv)).or_insert(i)
        };
        let mut next = Vec::new();
        for t in cur.chunks_exact(3) {
            let (a, c, d) = (rep(t[0]), rep(t[1]), rep(t[2]));
            if a == c || c == d || a == d {
                continue;
            }
            // The same triangle once, whichever corner it starts from (winding kept).
            let key = if a < c && a < d { (a, c, d) } else if c < d { (c, d, a) } else { (d, a, c) };
            if seen.insert(key) {
                next.extend_from_slice(&[a, c, d]);
            }
        }
        let n = next.len() / 3;
        if n as f32 <= 0.8 * prev as f32 {
            prev = n;
            out.push((s * 3f32.sqrt(), next.clone()));
            if n < 16 {
                break;
            }
        }
        cur = next;
    }
    out
}

/// The threads a level is made on: half the cores, so the render thread and the page keep
/// theirs (all of them made a 1.45 GB level's copies a 126 ms frame of the viewport).
fn level_pool() -> &'static rayon::ThreadPool {
    static POOL: std::sync::OnceLock<rayon::ThreadPool> = std::sync::OnceLock::new();
    POOL.get_or_init(|| {
        let n = std::thread::available_parallelism().map_or(4, |n| n.get());
        // Below the render thread and the page's: half the cores busy at normal priority made the frames
        // wait for a core while a big level's cells were made (`HEAT3D_LEVEL_POOL=normal`: as before).
        let low = std::env::var("HEAT3D_LEVEL_POOL").as_deref() != Ok("normal");
        rayon::ThreadPoolBuilder::new()
            .num_threads((n / 2).max(1))
            .thread_name(|i| format!("level {i}"))
            .start_handler(move |_| {
                if low {
                    lower_this_thread();
                }
            })
            .build()
            .expect("level threads")
    })
}

/// The calling thread's priority one step below normal (Windows; elsewhere as it is).
pub fn lower_this_thread() {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCurrentThread() -> isize;
            fn SetThreadPriority(thread: isize, priority: i32) -> i32;
        }
        /// THREAD_PRIORITY_BELOW_NORMAL.
        const BELOW_NORMAL: i32 = -1;
        // SAFETY: the pseudo handle of the calling thread, always valid for it.
        unsafe {
            SetThreadPriority(GetCurrentThread(), BELOW_NORMAL);
        }
    }
}

/// Coarser copies of each cell of a big set (`simplify`) after its full indices in `sorted`: each
/// copy's cells together in the cells' order, so a frame's cells at one level still join into
/// one draw. `tex`: the mesh's texture coordinates, where it has any.
pub fn add_lods(vertices: &[f32], tex: Option<Texturing>, sorted: &mut Vec<u32>, cells: &mut [Cell]) {
    use rayon::prelude::*;
    if cells.is_empty() || std::env::var("HEAT3D_VIEWPORT_LOD").as_deref() == Ok("off") {
        return;
    }
    let copies: Vec<Vec<(f32, Vec<u32>)>> =
        level_pool().install(|| cells.par_iter().map(|c| simplify(vertices, tex, &sorted[c.start as usize..(c.start + c.count) as usize], &c.bounds)).collect());
    for k in 0..LOD_LEVELS {
        for (c, l) in cells.iter_mut().zip(&copies) {
            if let Some((err, idx)) = l.get(k) {
                if sorted.len() + idx.len() > u32::MAX as usize {
                    return;
                }
                c.lods[k] = Lod { start: sorted.len() as u32, count: idx.len() as u32, err: *err };
                c.n_lods = k as u8 + 1;
                sorted.extend_from_slice(idx);
            }
        }
    }
}

/// Triangles past which a set is put in cells (`cells_of`).
pub const CELL_MIN_TRIANGLES: usize = 1 << 18;

/// A big set's triangles sorted into a grid over the ground (x, z) by their middles, about 16k a
/// cell: the indices in that order (each cell's triangles together, in the order they had), and
/// the cells. Small sets come back as they are with no cells. A 10M-triangle theatre was drawn
/// whole in every pass whatever the camera saw; the frame now draws the cells in view, and the
/// triangles of one cell lie together in memory.
pub fn cells_of(vertices: &[f32], idx: &[u32]) -> (Vec<u32>, Vec<Cell>) {
    use rayon::prelude::*;
    let tris = idx.len() / 3;
    let n = vertices.len() / 6;
    // `HEAT3D_VIEWPORT_CELLS=off`: drawn whole, as before (to measure what the cells save).
    if tris < CELL_MIN_TRIANGLES || idx.iter().any(|&i| i as usize >= n) || std::env::var("HEAT3D_VIEWPORT_CELLS").as_deref() == Ok("off") {
        return (idx.to_vec(), Vec::new());
    }
    let at = |i: u32| (vertices[i as usize * 6], vertices[i as usize * 6 + 2]);
    let mid = |t: usize| {
        let (a, b, c) = (at(idx[t * 3]), at(idx[t * 3 + 1]), at(idx[t * 3 + 2]));
        ((a.0 + b.0 + c.0) / 3.0, (a.1 + b.1 + c.1) / 3.0)
    };
    let (x0, x1, z0, z1) = level_pool().install(|| (0..tris).into_par_iter().map(|t| {
        let (x, z) = mid(t);
        (x, x, z, z)
    }).reduce(|| (f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY), |a, b| (a.0.min(b.0), a.1.max(b.1), a.2.min(b.2), a.3.max(b.3))));
    let side = ((tris as f64 / 16384.0).sqrt().ceil() as usize).clamp(2, 128);
    let (sx, sz) = ((x1 - x0).max(1e-6) / side as f32, (z1 - z0).max(1e-6) / side as f32);
    let cell_of: Vec<u32> = level_pool().install(|| {
        (0..tris)
            .into_par_iter()
            .map(|t| {
                let (x, z) = mid(t);
                let cx = (((x - x0) / sx) as usize).min(side - 1);
                let cz = (((z - z0) / sz) as usize).min(side - 1);
                // Rows of cells in a snake, so cells next to each other in the buffer are neighbours.
                let cx = if cz % 2 == 1 { side - 1 - cx } else { cx };
                (cz * side + cx) as u32
            })
            .collect()
    });
    let k = side * side;
    let mut start = vec![0u32; k + 1];
    for &c in &cell_of {
        start[c as usize + 1] += 1;
    }
    for c in 0..k {
        start[c + 1] += start[c];
    }
    let mut next = start.clone();
    let mut out = vec![0u32; tris * 3];
    let mut bounds = vec![[f32::INFINITY, f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY]; k];
    for t in 0..tris {
        let c = cell_of[t] as usize;
        let o = next[c] as usize * 3;
        next[c] += 1;
        let b = &mut bounds[c];
        for j in 0..3 {
            let v = idx[t * 3 + j];
            out[o + j] = v;
            let p = &vertices[v as usize * 6..v as usize * 6 + 3];
            for a in 0..3 {
                b[a] = b[a].min(p[a]);
                b[a + 3] = b[a + 3].max(p[a]);
            }
        }
    }
    let cells = (0..k).filter(|&c| start[c + 1] > start[c]).map(|c| Cell { start: start[c] * 3, count: (start[c + 1] - start[c]) * 3, bounds: bounds[c], lods: [Lod::default(); LOD_LEVELS], n_lods: 0 }).collect();
    (out, cells)
}

/// The runs of `set` to draw for a view (`View`): the cells in view, each as coarse as the view
/// lets it be, neighbours in the buffer joined into one draw; the whole set with no view or no cells.
pub fn runs(set: &Indices, view: Option<&View>) -> Vec<std::ops::Range<u32>> {
    let Some(v) = view.filter(|_| !set.cells.is_empty()) else { return vec![0..set.count] };
    let mut out: Vec<std::ops::Range<u32>> = Vec::new();
    for c in &set.cells {
        if box_outside_frustum(&v.planes, &c.bounds) {
            continue;
        }
        let (start, count) = c.pick(v.allowed(&c.bounds));
        if count == 0 {
            continue;
        }
        match out.last_mut() {
            Some(r) if r.end == start => r.end = start + count,
            _ => out.push(start..start + count),
        }
    }
    out
}

/// Draws `set`'s runs in view with the pass's pipeline and groups as they are set.
pub fn draw_runs(pass: &mut wgpu::RenderPass<'_>, set: &Indices, view: Option<&View>) {
    pass.set_index_buffer(set.buf.slice(..), wgpu::IndexFormat::Uint32);
    for r in runs(set, view) {
        pass.draw_indexed(r, 0, 0..1);
    }
}

/// A model level's mesh, or a world tile's, on the GPU (`GpuMesh` in the web renderer).
pub struct GpuMesh {
    pub vertices: wgpu::Buffer,
    pub colours: wgpu::Buffer,
    pub uvs: wgpu::Buffer,
    pub tiles: wgpu::Buffer,
    /// Painted ground's layer weights (`LevelMesh::uv_blend`), or the stand-in.
    pub blend: wgpu::Buffer,
    /// Which of colours, UVs, tiles and layer weights are the mesh's own (x, y, z, w: 1 or 0), the
    /// shader's `backed` uniform: one it has not is a stand-in of a few bytes, read as white, -1, 0 and 0.
    pub backed: wgpu::Buffer,
    /// The repeating images' rectangles in the atlas (`tileRects`), when any.
    pub tile_table: Option<wgpu::Buffer>,
    /// Its texture once sent: the level's atlas, a tile's image.
    pub texture: Option<(wgpu::Texture, wgpu::TextureView)>,
    /// The level's surface atlas once sent (`LEVEL_SURFACE`: normal, roughness, metal), drawn with the atlas.
    pub surface: Option<(wgpu::Texture, wgpu::TextureView)>,
    surface_bytes: u64,
    pub ground: Option<Indices>,
    pub structure: Option<Indices>,
    /// The level's glass (`LevelMesh::glass`): drawn only see-through, after everything else.
    pub glass: Option<Indices>,
    pub edges: Option<Indices>,
    pub water: Option<Indices>,
    /// The ground's own edges (`ensureGroundWire`), built off the render thread once asked for.
    pub ground_wire: Option<Indices>,
    /// The ground's indices kept for that, until it is built.
    pub ground_cpu: Option<std::sync::Arc<Vec<u32>>>,
    pub wire_asked: bool,
    /// (min x, y, z, max x, y, z); infinite for the level.
    pub bounds: [f32; 6],
    pub bytes: u64,
    texture_bytes: u64,
    pub tile: bool,
}

impl GpuMesh {
    /// `uploadMesh`: None for an empty mesh or one past the device's buffer size.
    pub fn new(device: &wgpu::Device, l: &LevelMesh, label: &str, tile: bool) -> Option<Self> {
        Self::made(device, l, label, tile, None)
    }

    /// `new` on the level thread: its buffers filled through `stager`, in the level thread's own
    /// submits (`stage.rs`), none left in the queue for the render thread's next frame to carry.
    pub fn new_staged(device: &wgpu::Device, stager: &mut crate::stage::Stager, l: &LevelMesh, label: &str) -> Option<Self> {
        Self::made(device, l, label, false, Some(stager))
    }

    fn made(device: &wgpu::Device, l: &LevelMesh, label: &str, tile: bool, stager: Option<&mut crate::stage::Stager>) -> Option<Self> {
        let n = l.vertices.len() / 6;
        if n == 0 || l.indices.is_empty() && l.structure.is_empty() && l.water.is_empty() {
            return None;
        }
        let biggest = [l.vertices.len(), n * 3, l.indices.len(), l.structure.len(), l.edges.len(), l.water.len()].into_iter().max().unwrap_or(0) as u64 * 4;
        if !buffer_fits(device, biggest) {
            crate::note(&format!("viewport: {label}: {biggest} bytes past the device's buffer size, not drawn"));
            return None;
        }
        // COPY_SRC: the level thread touches each one once (`GpuMesh::touch`).
        let stager = std::cell::RefCell::new(stager);
        let prof = std::env::var("HEAT3D_VIEWPORT_PROFILE").is_ok_and(|v| v == "1");
        let step = |what: &str, t0: f64| {
            if prof {
                let now = crate::wall_ms();
                crate::note(&format!("viewport: {label} {what}: {:.1} ms, {:.0}-{:.0}", now - t0, t0 % 1e6, now % 1e6));
            }
        };
        let vb = |what: &str, data: &[u8], usage: wgpu::BufferUsages| {
            let t0 = crate::wall_ms();
            let b = match stager.borrow_mut().as_deref_mut() {
                Some(s) => s.buffer(&format!("{label} {what}"), data, usage | wgpu::BufferUsages::COPY_SRC),
                None => crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some(&format!("{label} {what}")), contents: data, usage: usage | wgpu::BufferUsages::COPY_SRC }),
            };
            step(&format!("{what} {} MB", data.len() >> 20), t0);
            b
        };
        // Colours, UVs and tile numbers only when the mesh has them: one it has not binds a stand-in
        // of a few bytes and the shader reads white, -1 ("no texture here") and 0 (`backed`, as the
        // page's). White and -1 buffers were 740 MB on a 37M-vertex theatre, the zero tiles 150 MB more.
        let stand_in = |what: &str| crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some(&format!("{label} {what} (none)")), contents: &[0u8; 16], usage: wgpu::BufferUsages::VERTEX });
        let vertices = vb("verts", bytemuck::cast_slice(&l.vertices[..n * 6]), wgpu::BufferUsages::VERTEX);
        let has_colours = l.colours.as_ref().is_some_and(|c| c.len() >= n * 3);
        let colours = match &l.colours {
            Some(c) if has_colours => vb("colours", bytemuck::cast_slice(&c[..n * 3]), wgpu::BufferUsages::VERTEX),
            _ => stand_in("colours"),
        };
        let has_uvs = l.uvs.as_ref().is_some_and(|u| u.len() >= n * 2);
        let uvs = match &l.uvs {
            Some(u) if has_uvs => vb("uvs", bytemuck::cast_slice(&u[..n * 2]), wgpu::BufferUsages::VERTEX),
            _ => stand_in("uvs"),
        };
        let (tiles, tile_table) = match (&l.uv_tiles, &l.tile_rects) {
            (Some(t), Some(r)) if t.len() >= n && !r.is_empty() => {
                let mut rects = r.clone();
                rects.resize(rects.len().div_ceil(4).max(1) * 4, 0.0);
                (vb("tiles", bytemuck::cast_slice(&t[..n]), wgpu::BufferUsages::VERTEX), Some(vb("tile table", bytemuck::cast_slice(&rects), wgpu::BufferUsages::STORAGE)))
            }
            _ => (stand_in("tiles"), None),
        };
        let has_blend = tile_table.is_some() && l.uv_blend.as_ref().is_some_and(|b| b.len() >= n);
        let blend = match &l.uv_blend {
            Some(b) if has_blend => vb("layer weights", bytemuck::cast_slice(&b[..n]), wgpu::BufferUsages::VERTEX),
            _ => stand_in("layer weights"),
        };
        let flags: [u32; 4] = [has_colours as u32, has_uvs as u32, tile_table.is_some() as u32, has_blend as u32];
        let backed = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some(&format!("{label} backed")), contents: bytemuck::cast_slice(&flags), usage: wgpu::BufferUsages::UNIFORM });
        let set = |what: &str, idx: &[u32]| (!idx.is_empty()).then(|| Indices { buf: vb(what, bytemuck::cast_slice(idx), wgpu::BufferUsages::INDEX), count: idx.len() as u32, cells: Vec::new() });
        // Big triangle sets in cells over the ground, drawn as far as the frame sees (`cells_of`),
        // far cells from coarser copies (`add_lods`); a textured mesh's vertices join only where
        // their places in the atlas run on smoothly (`simplify`).
        let tile_numbers = l.uv_tiles.as_deref().filter(|t| t.len() >= n);
        let tex = l
            .uvs
            .as_deref()
            .filter(|u| u.len() >= n * 2 && (u.iter().any(|&x| x >= 0.0) || tile_numbers.is_some_and(|t| t.iter().any(|&k| k != 0))))
            .map(|uvs| Texturing { uvs, tiles: tile_numbers });
        let celled = |what: &str, idx: &[u32]| {
            (!idx.is_empty()).then(|| {
                let t0 = crate::wall_ms();
                let (mut sorted, mut cells) = cells_of(&l.vertices[..n * 6], idx);
                add_lods(&l.vertices[..n * 6], tex, &mut sorted, &mut cells);
                step(&format!("{what} cells"), t0);
                Indices { buf: vb(what, bytemuck::cast_slice(&sorted), wgpu::BufferUsages::INDEX), count: sorted.len() as u32, cells }
            })
        };
        let ground = celled("ground indices", &l.indices);
        let structure = celled("structure indices", &l.structure);
        let glass = set("glass indices", &l.glass);
        let edges = set("structure edges", &l.edges);
        let water = celled("water indices", &l.water);
        let bytes = vertices.size()
            + colours.size()
            + uvs.size()
            + tiles.size()
            + blend.size()
            + tile_table.as_ref().map_or(0, |b| b.size())
            + [&ground, &structure, &glass, &edges, &water].iter().filter_map(|s| s.as_ref()).map(|s| s.buf.size()).sum::<u64>();
        Some(Self {
            vertices,
            colours,
            uvs,
            tiles,
            blend,
            backed,
            tile_table,
            texture: None,
            surface: None,
            surface_bytes: 0,
            ground,
            structure,
            glass,
            edges,
            water,
            ground_wire: None,
            ground_cpu: (!l.indices.is_empty()).then(|| std::sync::Arc::new(l.indices.clone())),
            wire_asked: false,
            bounds: l.bounds,
            bytes,
            texture_bytes: 0,
            tile,
        })
    }

    /// A command that reads a word of each of its buffers, submitted where the mesh is made: the
    /// card takes the new buffers in there, not in the render thread's first frame with them
    /// (a 1.45 GB level's first frame was a 66-190 ms submit).
    pub fn touch(&self, device: &wgpu::Device, encoder: &mut wgpu::CommandEncoder) -> wgpu::Buffer {
        let sets = [&self.ground, &self.structure, &self.glass, &self.edges, &self.water];
        let bufs: Vec<&wgpu::Buffer> = [&self.vertices, &self.colours, &self.uvs].into_iter().chain(sets.iter().filter_map(|s| s.as_ref().map(|s| &s.buf))).collect();
        let scratch = device.create_buffer(&wgpu::BufferDescriptor { label: Some("level touch"), size: 4 * bufs.len() as u64, usage: wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        for (k, b) in bufs.iter().enumerate() {
            if b.usage().contains(wgpu::BufferUsages::COPY_SRC) && b.size() >= 4 {
                encoder.copy_buffer_to_buffer(b, 0, &scratch, 4 * k as u64, 4);
            }
        }
        scratch
    }

    /// Its texture from `mips` levels of RGBA, each half the one before (`LEVEL_IMAGE`). Refused
    /// past the device's texture size or when the bytes are short.
    pub fn set_image(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, width: u32, height: u32, mips: u32, pixels: &[u8]) -> anyhow::Result<()> {
        let img = build_image(device, queue, self.tile, width, height, mips, pixels)?;
        self.put_image(img);
        Ok(())
    }

    /// `other`'s texture and surface atlas as its own too (the same level again with other index sets); their bytes
    /// counted when `count`.
    pub fn share_texture(&mut self, other: &GpuMesh, count: bool) {
        if let Some((t, v)) = &other.texture {
            self.put_image(BuiltImage { texture: t.clone(), view: v.clone(), bytes: if count { other.texture_bytes } else { 0 } });
        }
        if let Some((t, v)) = &other.surface {
            self.put_surface(BuiltImage { texture: t.clone(), view: v.clone(), bytes: if count { other.surface_bytes } else { 0 } });
        }
    }

    /// An image made by `build_image` as its texture, shared with the level's other slabs; its bytes
    /// counted on one of them (`count`).
    pub fn put_image_shared(&mut self, img: &BuiltImage, count: bool) {
        self.put_image(BuiltImage { texture: img.texture.clone(), view: img.view.clone(), bytes: if count { img.bytes } else { 0 } });
    }

    /// An image made by `build_image` (off the render thread) as its texture.
    pub fn put_image(&mut self, img: BuiltImage) {
        if let Some((_, old)) = self.texture.replace((img.texture, img.view)).map(|(t, _)| ((), t)) {
            self.bytes -= self.texture_bytes.min(self.bytes);
            old.destroy();
        }
        self.texture_bytes = img.bytes;
        self.bytes += img.bytes;
    }

    /// A surface atlas made by `build_image`, shared with the level's other slabs; its bytes counted
    /// on one of them (`count`).
    pub fn put_surface_shared(&mut self, img: &BuiltImage, count: bool) {
        self.put_surface(BuiltImage { texture: img.texture.clone(), view: img.view.clone(), bytes: if count { img.bytes } else { 0 } });
    }

    /// The level's surface atlas (`LEVEL_SURFACE`), made by `build_image`, in place of any before.
    pub fn put_surface(&mut self, img: BuiltImage) {
        if let Some((old, _)) = self.surface.replace((img.texture, img.view)) {
            self.bytes -= self.surface_bytes.min(self.bytes);
            old.destroy();
        }
        self.surface_bytes = img.bytes;
        self.bytes += img.bytes;
    }

    /// The tiles' places in a new atlas (`LEVEL_TILES`), in a new tile table in place of the old (a few kilobytes). A
    /// mesh with no tile table keeps none.
    pub fn put_tile_rects(&mut self, device: &wgpu::Device, rects: &[f32]) {
        let Some(old) = &self.tile_table else { return };
        let mut padded = rects.to_vec();
        padded.resize(padded.len().div_ceil(4).max(1) * 4, 0.0);
        let bytes: &[u8] = bytemuck::cast_slice(&padded);
        let old_size = old.size();
        let new = crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some("level tile table"), contents: bytes, usage: wgpu::BufferUsages::STORAGE });
        self.bytes = self.bytes.saturating_sub(old_size) + new.size();
        if let Some(old) = self.tile_table.replace(new) {
            old.destroy();
        }
    }

    /// Its surface atlas let go (the level's new textures have none).
    pub fn drop_surface(&mut self) {
        if let Some((old, _)) = self.surface.take() {
            self.bytes -= self.surface_bytes.min(self.bytes);
            self.surface_bytes = 0;
            old.destroy();
        }
    }

    /// Index sets made by `build_indices` (off the render thread) in place of the old (`set_indices`).
    pub fn put_indices(&mut self, sets: BuiltIndices) {
        let size = |s: &Option<Indices>| s.as_ref().map_or(0, |s| s.buf.size());
        let was = size(&self.ground) + size(&self.structure) + size(&self.glass) + size(&self.edges) + size(&self.ground_wire);
        self.ground = sets.ground;
        self.structure = sets.structure;
        self.glass = sets.glass;
        self.edges = sets.edges;
        self.ground_wire = None;
        self.wire_asked = false;
        self.ground_cpu = sets.ground_cpu;
        let now = size(&self.ground) + size(&self.structure) + size(&self.glass) + size(&self.edges);
        self.bytes = self.bytes.saturating_sub(was) + now;
    }
}

/// A texture made from `mips` levels of RGBA (`LEVEL_IMAGE`), apart from the mesh it goes on.
pub struct BuiltImage {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
    bytes: u64,
}

impl BuiltImage {
    /// Its view, to draw from.
    pub fn view(&self) -> &wgpu::TextureView {
        &self.view
    }

    /// Its bytes on the card.
    pub fn bytes(&self) -> u64 {
        self.bytes
    }

    /// Its texture let go at once.
    pub fn destroy(&self) {
        self.texture.destroy();
    }
}

/// A level's new index sets (`LEVEL_INDICES`), apart from the mesh they go on.
pub struct BuiltIndices {
    ground: Option<Indices>,
    structure: Option<Indices>,
    glass: Option<Indices>,
    edges: Option<Indices>,
    ground_cpu: Option<std::sync::Arc<Vec<u32>>>,
}

/// `build_indices`: None past the device's buffer size (the old sets are kept). `glass`: the
/// structure indices' glass at their end, given a set of its own.
pub fn build_indices(device: &wgpu::Device, ground: &[u32], structure: &[u32], edges: &[u32], glass: usize) -> Option<BuiltIndices> {
    build_indices_with(device, None, ground, structure, edges, glass)
}

/// `build_indices`, on the level thread through `stager` (`stage.rs`) when given.
pub fn build_indices_with(device: &wgpu::Device, stager: Option<&mut crate::stage::Stager>, ground: &[u32], structure: &[u32], edges: &[u32], glass: usize) -> Option<BuiltIndices> {
    if [ground.len(), structure.len(), edges.len()].into_iter().any(|n| !buffer_fits(device, n as u64 * 4)) {
        crate::note("viewport: level indices past the device's buffer size, kept the old ones");
        return None;
    }
    let stager = std::cell::RefCell::new(stager);
    let set = |what: &str, idx: &[u32]| {
        (!idx.is_empty()).then(|| Indices {
            buf: match stager.borrow_mut().as_deref_mut() {
                Some(s) => s.buffer(what, bytemuck::cast_slice(idx), wgpu::BufferUsages::INDEX),
                None => crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some(what), contents: bytemuck::cast_slice(idx), usage: wgpu::BufferUsages::INDEX }),
            },
            count: idx.len() as u32,
            cells: Vec::new(),
        })
    };
    let at = structure.len() - (glass - glass % 3).min(structure.len());
    Some(BuiltIndices {
        ground: set("level ground indices", ground),
        structure: set("level structure indices", &structure[..at]),
        glass: set("level glass indices", &structure[at..]),
        edges: set("level structure edges", edges),
        ground_cpu: (!ground.is_empty()).then(|| std::sync::Arc::new(ground.to_vec())),
    })
}

/// A texture from `mips` levels of RGBA, each half the one before. Refused past the device's
/// texture size or when the bytes are short.
pub fn build_image(device: &wgpu::Device, queue: &wgpu::Queue, tile: bool, width: u32, height: u32, mips: u32, pixels: &[u8]) -> anyhow::Result<BuiltImage> {
    build_image_with(device, queue, None, tile, width, height, mips, pixels)
}

/// `build_image`, on the level thread through `stager` (`stage.rs`) when given.
#[allow(clippy::too_many_arguments)]
pub fn build_image_with(device: &wgpu::Device, queue: &wgpu::Queue, mut stager: Option<&mut crate::stage::Stager>, tile: bool, width: u32, height: u32, mips: u32, pixels: &[u8]) -> anyhow::Result<BuiltImage> {
    {
        let limit = device.limits().max_texture_dimension_2d;
        anyhow::ensure!(width >= 1 && height >= 1 && width <= limit && height <= limit, "image {width} x {height} past the device's {limit}");
        let full = 32 - width.max(height).leading_zeros();
        let mips = mips.clamp(1, full);
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some(if tile { "tile image" } else { "level atlas" }),
            size: wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
            mip_level_count: mips,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            // rgba8unorm, not sRGB: the file's colours reach the frame as they are (`loadAtlas`).
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        let (mut w, mut h, mut at) = (width, height, 0usize);
        for mip in 0..mips {
            let n = (w * h * 4) as usize;
            anyhow::ensure!(pixels.len() >= at + n, "image level {mip} short");
            if let Some(s) = stager.as_deref_mut() {
                s.texture_level(&tex, mip, w, h, &pixels[at..at + n]);
                at += n;
                w = (w / 2).max(1);
                h = (h / 2).max(1);
                continue;
            }
            queue.write_texture(
                wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: mip, origin: Default::default(), aspect: Default::default() },
                &pixels[at..at + n],
                wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(w * 4), rows_per_image: Some(h) },
                wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            );
            at += n;
            w = (w / 2).max(1);
            h = (h / 2).max(1);
        }
        let view = tex.create_view(&Default::default());
        Ok(BuiltImage { texture: tex, view, bytes: at as u64 })
    }
}

impl GpuMesh {

    /// A new simplification's index sets in place of the old (`settleLevelIndices`): ground,
    /// structures, edges; the vertices, water and texture kept, the ground's own edges built again
    /// when next asked for.
    pub fn set_indices(&mut self, device: &wgpu::Device, ground: &[u32], structure: &[u32], edges: &[u32], glass: usize) {
        if let Some(sets) = build_indices(device, ground, structure, edges, glass) {
            self.put_indices(sets);
        }
    }

    /// The ground's edges, built (`edge_list`) off the render thread.
    pub fn set_ground_wire(&mut self, device: &wgpu::Device, edges: &[u32]) {
        self.ground_cpu = None;
        if edges.is_empty() || !buffer_fits(device, edges.len() as u64 * 4) {
            return;
        }
        let buf = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some("ground edges"), contents: bytemuck::cast_slice(edges), usage: wgpu::BufferUsages::INDEX });
        self.bytes += buf.size();
        self.ground_wire = Some(Indices { buf, count: edges.len() as u32, cells: Vec::new() });
    }

    pub fn buffers(&self) -> LevelBuffers<'_> {
        LevelBuffers { vertices: &self.vertices, colours: &self.colours, uvs: &self.uvs, tiles: &self.tiles, blend: &self.blend }
    }
}

pub struct Occlusion {
    /// The ground as lines (`meshWirePipeline`, the level's wireframe look).
    pub ground_lines: wgpu::RenderPipeline,
    /// An image level's quad (`mapPipeline`).
    pub map: wgpu::RenderPipeline,
    /// The atlas's sampler: anisotropic, the ground seen at grazing angles (`atlasSampler`).
    pub atlas_sampler: wgpu::Sampler,
    /// The structures' faces: see-through, depth tested, writing none (`structPipeline`).
    pub faces: wgpu::RenderPipeline,
    /// Their depth, colour masked (`structDepthPipeline`): the seal and the structure depth.
    pub seal: wgpu::RenderPipeline,
    /// The same with no fragment work and nothing that discards, for an untextured level with no
    /// slice and no distance cut (`plain`): the card tests and writes depth before shading.
    pub seal_plain: wgpu::RenderPipeline,
    /// The ground, water and solid faces' pipeline without the discards, for the same frames (the
    /// terrain, its boxes and the plants have theirs: `Terrain`, `Plants`).
    pub mesh_plain: wgpu::RenderPipeline,
    pub wire: wgpu::RenderPipeline,
    pub peel: wgpu::RenderPipeline,
    /// The peeled layers' targets, at the canvas's size (a member's video view swaps in its own).
    pub(crate) layers: Vec<(wgpu::Texture, wgpu::TextureView)>,
    pub(crate) layers_size: (u32, u32),
}

fn alpha_blend() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::SrcAlpha, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
        alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
    }
}

fn depth_state(write: bool) -> wgpu::DepthStencilState {
    // Reverse-Z: nearer is larger, an equal depth passes (`GPU_DEPTH_TEST`).
    wgpu::DepthStencilState {
        format: DEPTH_FORMAT,
        depth_write_enabled: Some(write),
        depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
        stencil: Default::default(),
        bias: Default::default(),
    }
}

/// `buildMeshPipeline` with the level's four vertex buffers.
pub fn mesh_pipe(device: &wgpu::Device, m: &wgpu::ShaderModule, label: &str, depth_write: bool, colour_write: bool) -> wgpu::RenderPipeline {
    mesh_pipe_with(device, m, label, depth_write, colour_write, wgpu::PrimitiveTopology::TriangleList, "fsMesh")
}

/// `plain_wgsl` of the level's meshes.
pub fn plain_mesh_wgsl() -> String {
    plain_wgsl(W_MESH)
}

/// One of the level's shaders (`mesh.wgsl`, `terrain.wgsl`, `box.wgsl`, `plants.wgsl`: they share
/// `fsMesh`) with nothing that discards, and `fsDepth`, a fragment stage that only keeps the
/// bindings (its colour is masked): for frames where the shader would discard nothing - no cut (a
/// storey, a side, a box), no distance cut, no texture with cut-outs - which a shader that may
/// discard keeps the card from testing depth early. Whatever cuts belongs in the shader as
/// written: both are compiled at start, so the first press of a cut waits for nothing.
pub fn plain_wgsl(src: &str) -> String {
    // As checked out: a Windows checkout may have CRLF line ends.
    let mut s = src.replace("\r\n", "\n");
    for (line, instead) in [
        ("  if (cullsAway(in.world)) { discard; }\n", ""),
        ("    if (sampled.a < 0.5) { discard; }\n", ""),
        ("  let fade = cutFade(in.world);\n", "  let fade = 1.0;\n"),
        ("  if (fade <= 0.0 || (u.cfg.z >= 0.999 && fade < 1.0)) { discard; }\n", ""),
        // The follow cut (followCut.ts): nobody followed.
        ("  if (followAway(in.world)) { discard; }\n", ""),
        ("  shadeOut = shadeOut * (1.0 - 0.45 * followEdge(in.world, max(length(dp1), length(dp2))));\n", ""),
        ("  let edge = 0.65 * cutLine(in.world, abs(dp1) + abs(dp2));\n", "  let edge = 0.0;\n"),
        // The inside of what a cut goes through: nothing is cut.
        ("  if (behind && u.cfg.z >= 0.999 && !(u.cullCfg.w > 0.5 && textured) && cutAway(u.camera.xyz) && !cutAway(in.world)) { return vec4<f32>(vec3<f32>(0.048, 0.049, 0.05), 1.0); }\n", ""),
    ] {
        assert_eq!(s.matches(line).count(), 1, "the level's fsMesh: {line}");
        s = s.replacen(line, instead, 1);
    }
    s.push_str(
        "\n@fragment\nfn fsDepth(in : MeshOut) -> @location(0) vec4<f32> {\n  // Depth only: the atlas reads keep their bindings (one group for every mesh pipeline: atlas, tile table, surface), the colour is masked.\n  return (textureSampleLevel(atlas, atlasSampler, vec2<f32>(0.5), 0.0) + textureSampleLevel(surfaceTex, atlasSampler, vec2<f32>(0.5), 0.0)) * 0.0 + vec4<f32>(f32(arrayLength(&tiles)) * 0.0);\n}\n",
    );
    s
}

/// Whether the mesh shader discards nothing for a set drawn this frame: no slice, no distance
/// cut, and no texture (whose cut-out texels discard).
pub fn plain(slice: bool, cull: bool, textured: bool) -> bool {
    !slice && !cull && !textured && std::env::var("HEAT3D_VIEWPORT_PLAIN").as_deref() != Ok("off")
}

/// The level mesh's five vertex buffers (`LevelBuffers::set`'s slots), for every pipeline with `vsMesh`:
/// position + normal, colour, UV, tile and the painted ground's layer weights. One list, so a
/// pipeline cannot miss one the shader reads (the renderer's own mesh pipeline once did).
pub fn mesh_buffers() -> [Option<wgpu::VertexBufferLayout<'static>>; 5] {
    const POS_NORMAL: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3];
    const COLOUR: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![2 => Float32x3];
    const UV: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![3 => Float32x2];
    const TILE: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![4 => Uint32];
    const BLEND: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![5 => Unorm8x4];
    let vbuf = |stride: u64, attrs: &'static [wgpu::VertexAttribute]| Some(wgpu::VertexBufferLayout { array_stride: stride, step_mode: wgpu::VertexStepMode::Vertex, attributes: attrs });
    [vbuf(24, &POS_NORMAL), vbuf(12, &COLOUR), vbuf(8, &UV), vbuf(4, &TILE), vbuf(4, &BLEND)]
}

fn mesh_pipe_with(device: &wgpu::Device, m: &wgpu::ShaderModule, label: &str, depth_write: bool, colour_write: bool, topology: wgpu::PrimitiveTopology, fs: &str) -> wgpu::RenderPipeline {
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(label),
        layout: None,
        vertex: wgpu::VertexState {
            module: m,
            entry_point: Some("vsMesh"),
            buffers: &mesh_buffers(),
            compilation_options: Default::default(),
        },
        fragment: Some(wgpu::FragmentState {
            module: m,
            entry_point: Some(fs),
            // A zero write mask keeps the attachment bound and the fragment shader running (the
            // slice's discard still applies) while touching only depth.
            targets: &[Some(wgpu::ColorTargetState {
                format: SCENE_FORMAT,
                blend: Some(alpha_blend()),
                write_mask: if colour_write { wgpu::ColorWrites::ALL } else { wgpu::ColorWrites::empty() },
            })],
            compilation_options: Default::default(),
        }),
        primitive: wgpu::PrimitiveState { topology, ..Default::default() },
        depth_stencil: Some(depth_state(depth_write)),
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

impl Occlusion {
    pub fn new(device: &wgpu::Device) -> Self {
        let m_mesh = module(device, "structures", W_MESH);
        let m_plain = module(device, "structures, no discard", &plain_mesh_wgsl());
        let m_wire = module(device, "structure wire", W_WIRE);
        let m_peel = module(device, "depth peel", W_PEEL);
        const POS: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x3];
        const UV: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![1 => Float32x2];
        const TILE: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![2 => Uint32];
        let vbuf = |stride: u64, attrs: &'static [wgpu::VertexAttribute]| Some(wgpu::VertexBufferLayout { array_stride: stride, step_mode: wgpu::VertexStepMode::Vertex, attributes: attrs });
        let wire = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("structure wire"),
            layout: None,
            vertex: wgpu::VertexState { module: &m_wire, entry_point: Some("vsWire"), buffers: &[vbuf(24, &POS)], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState {
                module: &m_wire,
                entry_point: Some("fsWire"),
                targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::LineList, ..Default::default() },
            depth_stencil: Some(depth_state(false)),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        // Depth only, no colour targets: the discard of what the last layer holds is the mechanism.
        let peel = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("depth peel"),
            layout: None,
            vertex: wgpu::VertexState { module: &m_peel, entry_point: Some("vsPeel"), buffers: &[vbuf(24, &POS), vbuf(8, &UV), vbuf(4, &TILE)], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState { module: &m_peel, entry_point: Some("fsPeel"), targets: &[], compilation_options: Default::default() }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: Some(depth_state(true)),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let m_map = module(device, "map", W_MAP);
        let map = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("map"),
            layout: None,
            vertex: wgpu::VertexState { module: &m_map, entry_point: Some("vsMap"), buffers: &[], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState {
                module: &m_map,
                entry_point: Some("fsMap"),
                targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: Some(depth_state(true)),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let atlas_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("atlas"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Linear,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            anisotropy_clamp: 8,
            ..Default::default()
        });
        Self {
            ground_lines: mesh_pipe_with(device, &m_mesh, "ground lines", true, true, wgpu::PrimitiveTopology::LineList, "fsMesh"),
            map,
            atlas_sampler,
            faces: mesh_pipe(device, &m_mesh, "structure faces", false, true),
            seal: mesh_pipe(device, &m_mesh, "structure depth", true, false),
            seal_plain: mesh_pipe_with(device, &m_plain, "structure depth (plain)", true, false, wgpu::PrimitiveTopology::TriangleList, "fsDepth"),
            mesh_plain: mesh_pipe(device, &m_plain, "level (plain)", true, true),
            wire,
            peel,
            layers: Vec::new(),
            layers_size: (0, 0),
        }
    }

    /// `activeLayers`: how many peeled layers the heat reads this frame.
    pub fn active_layers(&self, occlusion: f32, any_structure: bool) -> u32 {
        if occlusion > 0.0 && any_structure {
            HEAT_DEPTH_LAYERS
        } else {
            0
        }
    }

    /// Peeled layer `k`'s view, once made.
    pub fn layer(&self, k: usize) -> Option<&wgpu::TextureView> {
        self.layers.get(k).map(|l| &l.1)
    }

    /// The layers' targets at the canvas's size.
    pub fn ensure_layers(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        if self.layers_size == (width, height) && !self.layers.is_empty() {
            return;
        }
        let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING;
        self.layers = (0..HEAT_DEPTH_LAYERS).map(|i| tex2d(device, &format!("depth peel {i}"), width, height, DEPTH_FORMAT, usage)).collect();
        self.layers_size = (width, height);
    }
}

/// The level's vertex buffers, as the mesh shader takes them.
pub struct LevelBuffers<'a> {
    pub vertices: &'a wgpu::Buffer,
    pub colours: &'a wgpu::Buffer,
    pub uvs: &'a wgpu::Buffer,
    pub tiles: &'a wgpu::Buffer,
    pub blend: &'a wgpu::Buffer,
}

impl LevelBuffers<'_> {
    pub fn set(&self, pass: &mut wgpu::RenderPass<'_>) {
        pass.set_vertex_buffer(0, self.vertices.slice(..));
        pass.set_vertex_buffer(1, self.colours.slice(..));
        pass.set_vertex_buffer(2, self.uvs.slice(..));
        pass.set_vertex_buffer(3, self.tiles.slice(..));
        pass.set_vertex_buffer(4, self.blend.slice(..));
    }
}

/// Indexed draws of one index set with a pipeline and its two bind groups.
pub fn draw_set(pass: &mut wgpu::RenderPass<'_>, pipe: &wgpu::RenderPipeline, groups: &(wgpu::BindGroup, wgpu::BindGroup), set: &Indices, view: Option<&View>) {
    pass.set_pipeline(pipe);
    pass.set_bind_group(0, &groups.0, &[]);
    pass.set_bind_group(1, &groups.1, &[]);
    draw_runs(pass, set, view);
}

#[cfg(test)]
mod tests {
    #[test]
    fn mesh_buffers_feed_every_input_of_the_mesh_vertex_stage() {
        // vsMesh's inputs, as written in mesh.wgsl: each @location must come from a buffer of `mesh_buffers`.
        let src = super::W_MESH.replace("\r\n", "\n");
        let at = src.find("fn vsMesh(").expect("vsMesh");
        let head = &src[at..at + src[at..].find(") ->").expect("vsMesh's inputs")];
        let wanted: Vec<u32> = head.split("@location(").skip(1).map(|s| s[..s.find(')').unwrap()].parse().unwrap()).collect();
        let given: Vec<u32> = super::mesh_buffers().iter().flatten().flat_map(|b| b.attributes.iter().map(|a| a.shader_location)).collect();
        assert!(!wanted.is_empty());
        for l in &wanted {
            assert!(given.contains(l), "vsMesh reads @location({l}), no mesh buffer gives it: {given:?}");
        }
    }

    use super::*;

    #[test]
    fn parse_widens_narrow_tile_numbers() {
        // Three vertices with UVs, their tile numbers as u16 (2 in the head) and padded to a word.
        let mut b: Vec<u8> = Vec::new();
        let word = |b: &mut Vec<u8>, x: u32| b.extend_from_slice(&x.to_le_bytes());
        let float = |b: &mut Vec<u8>, x: f32| b.extend_from_slice(&x.to_le_bytes());
        for x in [18, 3, 0, 0, 0, 0, 1, 2, 4, 0] {
            word(&mut b, x);
        }
        for _ in 0..6 {
            float(&mut b, 0.0);
        }
        for k in 0..18 {
            float(&mut b, k as f32);
        }
        for k in 0..6 {
            float(&mut b, k as f32 / 10.0);
        }
        for t in [5u16, 0, 65535] {
            b.extend_from_slice(&t.to_le_bytes());
        }
        b.extend_from_slice(&[0, 0]);
        for k in 0..4 {
            float(&mut b, k as f32);
        }
        for i in [0, 1, 2] {
            word(&mut b, i);
        }
        let m = LevelMesh::parse(&b).expect("parses");
        assert_eq!(m.uv_tiles.as_deref(), Some(&[5u32, 0, 65535][..]));
        assert_eq!(m.tile_rects.as_deref(), Some(&[0.0f32, 1.0, 2.0, 3.0][..]));
        assert_eq!(m.indices, vec![0, 1, 2]);
    }

    /// A strip of `nv` vertices (x = the vertex's number), triangles among neighbours and a few
    /// reaching far back; edges every third vertex and one across the whole.
    fn strip(nv: usize) -> LevelMesh {
        let mut vertices = Vec::new();
        for v in 0..nv {
            vertices.extend_from_slice(&[v as f32, 0.0, 0.0, 0.0, 1.0, 0.0]);
        }
        let mut indices: Vec<u32> = (0..nv as u32 - 2).flat_map(|v| [v, v + 1, v + 2]).collect();
        indices.extend_from_slice(&[0, nv as u32 - 1, 1, 7, 2, nv as u32 - 3]);
        let edges: Vec<u32> = (0..nv as u32 - 1).step_by(3).flat_map(|v| [v, v + 1]).chain([0, nv as u32 - 1]).collect();
        LevelMesh {
            colours: Some(vertices.chunks(6).flat_map(|c| [c[0], 0.5, 0.5]).collect()),
            uv_tiles: Some((0..nv as u32).map(|v| v % 5).collect()),
            tile_rects: Some(vec![0.0; 4]),
            uv_blend: Some((0..nv as u32).map(|v| v * 7).collect()),
            uvs: Some(vec![0.0; nv * 2]),
            vertices,
            water: vec![1, 2, 3],
            structure: Vec::new(),
            glass: vec![4, 5, 6, 0, 1, nv as u32 - 1],
            indices,
            edges,
            bounds: [0.0; 6],
        }
    }

    /// The primitives of `set` as their corners' x (the vertex number), sorted.
    fn prims(m: &LevelMesh, set: &[u32], per: usize) -> Vec<Vec<u32>> {
        let mut out: Vec<Vec<u32>> = set.chunks_exact(per).map(|p| p.iter().map(|&i| m.vertices[i as usize * 6] as u32).collect()).collect();
        out.sort();
        out
    }

    #[test]
    fn slabs_keep_every_primitive_once() {
        let whole = strip(1000);
        let want_g = prims(&whole, &whole.indices, 3);
        let want_e = prims(&whole, &whole.edges, 2);
        let want_w = prims(&whole, &whole.water, 3);
        let mut want_glass = prims(&whole, &whole.glass, 3);
        want_glass.sort();
        assert!(strip(100).into_slabs().is_err());
        let slabs = whole.into_slabs_of(24 * 300).ok().unwrap();
        assert_eq!(slabs.len(), 5, "four slabs and the spill");
        let (mut g, mut e, mut w, mut gl) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for s in &slabs {
            let n = s.vertices.len() / 6;
            assert!(s.indices.iter().chain(&s.edges).chain(&s.water).all(|&i| (i as usize) < n));
            for v in 0..n {
                assert_eq!(s.colours.as_ref().unwrap()[v * 3], s.vertices[v * 6]);
                assert_eq!(s.uv_tiles.as_ref().unwrap()[v], s.vertices[v * 6] as u32 % 5);
                assert_eq!(s.uv_blend.as_ref().unwrap()[v], s.vertices[v * 6] as u32 * 7, "the layer weights go with their vertices");
            }
            g.extend(prims(s, &s.indices, 3));
            e.extend(prims(s, &s.edges, 2));
            w.extend(prims(s, &s.water, 3));
            gl.extend(prims(s, &s.glass, 3));
        }
        gl.sort();
        assert_eq!(gl, want_glass, "the glass kept apart, each pane once");
        g.sort();
        e.sort();
        w.sort();
        assert_eq!((g, e, w), (want_g, want_e, want_w));
        assert_eq!(slabs[1].vertices[0], 250.0);
        assert!(slabs[4].indices.len() / 3 < 10, "only what reaches across slabs spills");
    }

    #[test]
    fn level_parses() {
        let mut b = Vec::new();
        for w in [6u32, 3, 0, 3, 2, 0, 0, 0, 0, 0] {
            b.extend_from_slice(&w.to_le_bytes());
        }
        for v in [0f32; 6] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        for v in [1f32, 2.0, 3.0, 0.0, 1.0, 0.0] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        for i in [0u32, 0, 0, 0, 0, 0, 0, 0] {
            b.extend_from_slice(&i.to_le_bytes());
        }
        let l = LevelMesh::parse(&b).unwrap();
        assert_eq!((l.vertices.len(), l.indices.len(), l.structure.len(), l.edges.len(), l.water.len()), (6, 3, 3, 2, 0));
        assert!(l.colours.is_none());
        assert!(LevelMesh::parse(&b[..b.len() - 4]).is_none());
        assert!(LevelMesh::parse(&[]).is_none());
    }

    #[test]
    fn glass_comes_off_the_structures_end() {
        let (s, g) = split_glass(vec![1, 2, 3, 4, 5, 6, 7, 8, 9], 3);
        assert_eq!((s, g), (vec![1, 2, 3, 4, 5, 6], vec![7, 8, 9]));
        // Whole triangles only, never more than there is.
        assert_eq!(split_glass(vec![1, 2, 3], 4), (vec![], vec![1, 2, 3]));
        assert_eq!(split_glass(vec![1, 2, 3], 2), (vec![1, 2, 3], vec![]));
        assert_eq!(split_glass(vec![], 0), (vec![], vec![]));
    }

    #[test]
    fn big_sets_in_cells_every_triangle_kept() {
        // A 600 x 600 grid of quads: 720k triangles, past the cell threshold.
        let n = 601usize;
        let mut v = Vec::new();
        for j in 0..n {
            for i in 0..n {
                v.extend_from_slice(&[i as f32, (i * j % 7) as f32, j as f32, 0.0, 1.0, 0.0]);
            }
        }
        let mut idx = Vec::new();
        for j in 0..n - 1 {
            for i in 0..n - 1 {
                let a = (j * n + i) as u32;
                idx.extend_from_slice(&[a, a + 1, a + n as u32 + 1, a, a + n as u32 + 1, a + n as u32]);
            }
        }
        let (sorted, cells) = cells_of(&v, &idx);
        assert!(cells.len() > 16);
        assert_eq!(cells.iter().map(|c| c.count).sum::<u32>() as usize, idx.len());
        let tri = |s: &[u32], t: usize| { let mut a = [s[t * 3], s[t * 3 + 1], s[t * 3 + 2]]; a.sort(); a };
        let mut a: Vec<_> = (0..idx.len() / 3).map(|t| tri(&idx, t)).collect();
        let mut b: Vec<_> = (0..sorted.len() / 3).map(|t| tri(&sorted, t)).collect();
        a.sort();
        b.sort();
        assert_eq!(a, b);
        for c in &cells {
            for &i in &sorted[c.start as usize..(c.start + c.count) as usize] {
                let p = &v[i as usize * 6..i as usize * 6 + 3];
                assert!((0..3).all(|k| p[k] >= c.bounds[k] && p[k] <= c.bounds[k + 3]));
            }
        }
        // No planes: one run, the whole set. A small set: no cells.
        assert!(cells_of(&v, &idx[..300]).1.is_empty());
    }

    #[test]
    fn far_cells_drawn_coarser_near_ones_whole() {
        // A 600 x 600 grid of unit quads, gently rolling.
        let n = 601usize;
        let mut v = Vec::new();
        for j in 0..n {
            for i in 0..n {
                v.extend_from_slice(&[i as f32, ((i as f32) * 0.05).sin() * 3.0, j as f32, 0.0, 1.0, 0.0]);
            }
        }
        let mut idx = Vec::new();
        for j in 0..n - 1 {
            for i in 0..n - 1 {
                let a = (j * n + i) as u32;
                idx.extend_from_slice(&[a, a + 1, a + n as u32 + 1, a, a + n as u32 + 1, a + n as u32]);
            }
        }
        let (mut sorted, mut cells) = cells_of(&v, &idx);
        let full = sorted.len();
        add_lods(&v, None, &mut sorted, &mut cells);
        assert!(sorted.len() > full && sorted.len() < full * 2);
        for c in &cells {
            assert!(c.n_lods >= 3, "{c:?}");
            let mut last = c.count;
            for l in &c.lods[..c.n_lods as usize] {
                assert!(l.count < last && l.err > 0.0);
                last = l.count;
                // Every vertex of a copy is one of the cell's own, inside its box.
                for &i in &sorted[l.start as usize..(l.start + l.count) as usize] {
                    let p = &v[i as usize * 6..i as usize * 6 + 3];
                    assert!((0..3).all(|k| p[k] >= c.bounds[k] && p[k] <= c.bounds[k + 3]));
                }
            }
        }
        // Parallel, looking straight down (column-major): a pixel a world unit draws every cell
        // whole; 1/64 of a pixel draws them coarser; half a sprite of 0.01 units, whole again.
        let ortho = |s: f32| [s, 0.0, 0.0, 0.0, 0.0, 0.0, 0.001, 0.0, 0.0, s, 0.0, 0.0, -300.0 * s, -300.0 * s, 0.5, 1.0];
        let tris = |view: &View| -> usize { cells.iter().filter(|c| !box_outside_frustum(&view.planes, &c.bounds)).map(|c| c.pick(view.allowed(&c.bounds)).1 as usize / 3).sum() };
        let near = View::new(&ortho(2.0 / 600.0), 600.0, 600.0, f32::INFINITY);
        assert_eq!(tris(&near), full / 3);
        let far = View::new(&ortho(2.0 / 600.0 / 64.0), 600.0, 600.0, f32::INFINITY);
        assert!(tris(&far) < full / 3 / 8, "{} of {}", tris(&far), full / 3);
        let small_sprites = View::new(&ortho(2.0 / 600.0 / 64.0), 600.0, 600.0, 0.005);
        assert_eq!(tris(&small_sprites), full / 3);
    }

    #[test]
    fn frustum_cull_as_the_page() {
        // Identity view-projection: the clip box is -1..1 in x and y, z >= -1.
        let id = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
        let pl = frustum_planes(&id);
        assert!(!box_outside_frustum(&pl, &[-0.5, -0.5, 0.0, 0.5, 0.5, 0.5]));
        assert!(box_outside_frustum(&pl, &[2.0, -0.5, 0.0, 3.0, 0.5, 0.5]));
        assert!(box_outside_frustum(&pl, &[-0.5, -0.5, -3.0, 0.5, 0.5, -2.0]));
    }

    #[test]
    fn edges_once_each_sorted() {
        // Two triangles sharing the edge 0-2: five edges, by (low, high).
        assert_eq!(edge_list(&[0, 1, 2, 0, 2, 3]), vec![0, 1, 0, 2, 0, 3, 1, 2, 2, 3]);
        assert!(edge_list(&[]).is_empty());
    }
}
