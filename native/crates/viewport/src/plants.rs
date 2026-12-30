//! A level's plants and placed models natively, as the web engines draw them (`src/render/plants.ts`,
//! `webgpu/plants.ts`): every kind's shapes in one vertex, colour, UV, tile and index buffer, the trees in one
//! instance buffer filled a slice a message, and each frame's draws from the page (`SECTION_PLANTS`: the page
//! plans them with the web engines' `PlantPlan`, so every engine draws the same shapes of the same trees).
//!
//! The kinds drawn as plants are solid with the level mesh's fragment stage (`plants.wgsl`), after the water, as
//! on the web; the kinds drawn as structures (`extras.drawAs = "structure"`, the draws from the section's split
//! on) go through every structure pass the level's own structures go through: see-through `shell` faces or
//! `solid` ones, their glass, the `depth` seal and structure-depth target, the `peel`ed layers
//! (`peel_plant.wgsl`). The shapes draw from the level's atlas (their images are packed into it by the page's
//! model worker) through their own tile table and `backed` flags. The page's messages are
//! `src/render/native/nativePlants.ts`.

use crate::generated::*;
use crate::renderer::{module, DEPTH_FORMAT, SCENE_FORMAT};

const W_PLANTS: &str = include_str!("../wgsl/plants.wgsl");
const W_PEEL_PLANT: &str = include_str!("../wgsl/peel_plant.wgsl");
const W_WIRE_PLANT: &str = include_str!("../wgsl/wire_plant.wgsl");

/// This frame's draws (`SECTION_PLANTS`): their own colours or the level's grey, from their texture or not, how
/// many draws are of kinds drawn as plants (the rest are structures'), then (kind, shape, first tree, trees) a draw.
#[derive(Clone, Debug, Default)]
pub struct PlantsFrame {
    pub colour: bool,
    pub texture: bool,
    pub split: usize,
    pub draws: Vec<[u32; 4]>,
}

impl PlantsFrame {
    /// The section's words after its head: colour, texture, split, count, four words a draw.
    pub fn read(words: &[u32]) -> Option<Self> {
        let (&colour, rest) = words.split_first()?;
        let (&texture, rest) = rest.split_first()?;
        let (&split, rest) = rest.split_first()?;
        let (&n, rest) = rest.split_first()?;
        let n = n as usize;
        if rest.len() < n * 4 {
            return None;
        }
        let draws: Vec<[u32; 4]> = rest[..n * 4].chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
        Some(Self { colour: colour == 1, texture: texture == 1, split: (split as usize).min(draws.len()), draws })
    }

    /// Whether some draw is of a kind drawn as a plant.
    pub fn plants(&self) -> bool {
        self.split > 0
    }

    /// Whether some draw is of a kind drawn as a structure.
    pub fn structures(&self) -> bool {
        self.split < self.draws.len()
    }
}

/// The structures' edge lines (`LEVEL_PLANT_EDGES`, `src/render/plantEdges.ts`): line ends in the shared vertices,
/// `EDGE_SPAN` words a (kind, shape).
pub struct BuiltEdges {
    indices: wgpu::Buffer,
    spans: Vec<u32>,
}

/// The two parts of a `LEVEL_PLANT_EDGES` message, bytes: its spans, its indices. None when it holds no line.
fn edge_parts(b: &[u8]) -> anyhow::Result<Option<(&[u8], &[u8])>> {
    anyhow::ensure!(b.len() >= 12, "plant edges short");
    let w = |k: usize| u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]]) as usize;
    let (spans, n) = (w(1) * EDGE_SPAN as usize * 4, w(2) * 4);
    anyhow::ensure!(b.len() - 12 >= spans.saturating_add(n), "plant edges short");
    Ok((n > 0).then(|| (&b[12..12 + spans], &b[12 + spans..12 + spans + n])))
}

/// `LEVEL_PLANT_INDICES`: whether the edges' indices (else the shapes'), and per run its first index and its bytes.
type IndexRuns<'b> = (bool, Vec<(u64, &'b [u8])>);

fn index_runs(b: &[u8]) -> anyhow::Result<IndexRuns<'_>> {
    anyhow::ensure!(b.len() >= 12, "plant indices short");
    let w = |k: usize| u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]]);
    let n = w(2) as usize;
    let mut at = 12 + n * 8;
    anyhow::ensure!(b.len() >= at, "plant indices short");
    let mut runs = Vec::with_capacity(n);
    for k in 0..n {
        let len = w(4 + k * 2) as usize * 4;
        anyhow::ensure!(b.len() - at >= len, "plant indices short");
        runs.push((w(3 + k * 2) as u64, &b[at..at + len]));
        at += len;
    }
    Ok((w(1) == 1, runs))
}

/// Reads a `LEVEL_PLANT_EDGES` message and makes its buffer; None for one without lines, or past the buffer size.
pub fn build_edges(device: &wgpu::Device, b: &[u8]) -> anyhow::Result<Option<BuiltEdges>> {
    let Some((spans, indices)) = edge_parts(b)? else { return Ok(None) };
    if !crate::occlusion::buffer_fits(device, indices.len() as u64) {
        crate::note("viewport: placed structures' edges past the device's buffer size, not drawn");
        return Ok(None);
    }
    let buf = crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some("plant edges"), contents: indices, usage: wgpu::BufferUsages::INDEX | wgpu::BufferUsages::COPY_DST });
    let spans = spans.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    Ok(Some(BuiltEdges { indices: buf, spans }))
}

/// Which of a draw's indices: a plant's all, a structure's solid ones (faces, seal, peel), or its glass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which {
    All,
    Solid,
    Glass,
}

/// The shapes and the (empty) tree buffer of a `LEVEL_PLANTS` message, made off the render thread.
pub struct BuiltPlants {
    shapes: wgpu::Buffer,
    colours: wgpu::Buffer,
    uvs: wgpu::Buffer,
    tiles: wgpu::Buffer,
    indices: wgpu::Buffer,
    trees: wgpu::Buffer,
    tile_table: wgpu::Buffer,
    backed: wgpu::Buffer,
    spans: Vec<u32>,
    kind_at: Vec<u32>,
    tree_count: u32,
    /// Whether a shape has UVs (the level's atlas then means something to them).
    textured: bool,
    /// Whether a shape draws by tiles (its table then follows a new atlas).
    tiled: bool,
    pub bytes: u64,
}

/// The sizes of a `LEVEL_PLANTS` message's arrays, in words.
#[derive(Debug, PartialEq, Eq)]
struct Layout {
    pairs: usize,
    kinds: usize,
    nv: usize,
    nc: usize,
    ni: usize,
    nt: usize,
    nuv: usize,
    ntile: usize,
    nrect: usize,
}

impl Layout {
    fn words(&self) -> usize {
        PLANTS_HEAD as usize + self.pairs * PLANT_SPAN as usize + self.kinds + self.nv + self.nc + self.nuv + self.ntile + self.nrect + self.ni
    }
}

fn layout(b: &[u8]) -> anyhow::Result<Option<Layout>> {
    let w = |k: usize| -> anyhow::Result<usize> {
        anyhow::ensure!(b.len() >= k * 4 + 4, "plants message short");
        Ok(u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]]) as usize)
    };
    let l = Layout { pairs: w(1)?, kinds: w(2)?, nv: w(3)?, nc: w(4)?, ni: w(5)?, nt: w(6)?, nuv: w(7)?, ntile: w(8)?, nrect: w(9)? };
    if l.pairs == 0 || l.kinds == 0 || l.ni == 0 || l.nt == 0 {
        return Ok(None);
    }
    anyhow::ensure!(b.len() >= l.words() * 4, "plants message short");
    Ok(Some(l))
}

/// Reads a `LEVEL_PLANTS` message and makes its buffers; None for the empty one (no plants).
pub fn build(device: &wgpu::Device, b: &[u8]) -> anyhow::Result<Option<BuiltPlants>> {
    let Some(l) = layout(b)? else { return Ok(None) };
    let slice = |at: usize, n: usize| &b[at * 4..(at + n) * 4];
    let u32s = |s: &[u8]| s.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<u32>>();
    let mut at = PLANTS_HEAD as usize;
    let spans = u32s(slice(at, l.pairs * PLANT_SPAN as usize));
    at += l.pairs * PLANT_SPAN as usize;
    let kind_at = u32s(slice(at, l.kinds));
    at += l.kinds;
    let mut take = |n: usize| {
        let s = slice(at, n);
        at += n;
        s
    };
    let (v, c, uv, tile, rect, i) = (take(l.nv), take(l.nc), take(l.nuv), take(l.ntile), take(l.nrect), take(l.ni));
    let tree_bytes = l.nt as u64 * 4;
    for n in [v.len() as u64, c.len() as u64, uv.len() as u64, tile.len() as u64, i.len() as u64, tree_bytes] {
        anyhow::ensure!(crate::occlusion::buffer_fits(device, n), "plants of {n} bytes past the device's buffer size");
    }
    let init = |label: &str, data: &[u8], usage| crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some(label), contents: data, usage });
    let shapes = init("plant shapes", v, wgpu::BufferUsages::VERTEX);
    let colours = init("plant colours", c, wgpu::BufferUsages::VERTEX);
    // Without a texture a few bytes each, read as -1 and 0 (the `backed` flags): no 12 bytes a vertex for nothing.
    let has_uv = !uv.is_empty();
    let has_tile = !tile.is_empty() && !rect.is_empty();
    let none_uv: [f32; 4] = [-1.0; 4];
    let uvs = init("plant uvs", if has_uv { uv } else { bytemuck::cast_slice(&none_uv) }, wgpu::BufferUsages::VERTEX);
    let tiles = init("plant tiles", if has_tile { tile } else { &[0u8; 16] }, wgpu::BufferUsages::VERTEX);
    let tile_table = init("plant tile table", if has_tile { rect } else { &[0u8; 16] }, wgpu::BufferUsages::STORAGE);
    let backed = init("plant attributes", bytemuck::cast_slice(&[1u32, has_uv as u32, has_tile as u32, 0]), wgpu::BufferUsages::UNIFORM);
    let indices = init("plant indices", i, wgpu::BufferUsages::INDEX | wgpu::BufferUsages::COPY_DST);
    let trees = device.create_buffer(&wgpu::BufferDescriptor { label: Some("plants"), size: tree_bytes.max(16).div_ceil(4) * 4, usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
    let bytes = [&shapes, &colours, &uvs, &tiles, &indices, &trees, &tile_table].iter().map(|b| b.size()).sum();
    Ok(Some(BuiltPlants { shapes, colours, uvs, tiles, indices, trees, tile_table, backed, spans, kind_at, tree_count: (l.nt / PLANT_FLOATS as usize) as u32, textured: has_uv, tiled: has_tile, bytes }))
}

/// `plants.wgsl` with nothing that discards (`occlusion::plain_wgsl`), for the frames with no cut and no texture.
pub fn plain_plants_wgsl() -> String {
    crate::occlusion::plain_wgsl(W_PLANTS)
}

pub struct Plants {
    /// The kinds drawn as plants: solid, depth-writing. Cuts (a storey, a side, a box, the distance).
    pub pipeline: wgpu::RenderPipeline,
    /// The same without the discards, for the frames with no cut (`occlusion::plain`).
    pub plain: wgpu::RenderPipeline,
    /// The kinds drawn as structures: see-through faces (no depth write).
    pub shell: wgpu::RenderPipeline,
    /// Solid faces, writing depth (textured opaque structures), and the same without the discards.
    pub solid: wgpu::RenderPipeline,
    pub solid_plain: wgpu::RenderPipeline,
    /// Depth only, colour masked: the seal and the structure-depth target, and without the discards.
    pub depth: wgpu::RenderPipeline,
    pub depth_plain: wgpu::RenderPipeline,
    /// The peeled layers (`peel_plant.wgsl`).
    pub peel: wgpu::RenderPipeline,
    /// The structures' edge lines (`wire_plant.wgsl`): the wire's uniforms in group 0.
    pub wire: wgpu::RenderPipeline,
    edges: Option<BuiltEdges>,
    held: Option<BuiltPlants>,
    /// Tree bytes written so far; drawn once all are.
    written: u64,
}

fn blend() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::SrcAlpha, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
        alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
    }
}

impl Plants {
    pub fn new(device: &wgpu::Device) -> Self {
        const SHAPE: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3];
        const POSITION: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x3];
        const COLOUR: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![2 => Float32x3];
        const UV: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![3 => Float32x2];
        const TILE: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![4 => Uint32];
        const TREE: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![5 => Float32x4, 6 => Float32x4, 7 => Float32x4];
        let m = module(device, "plants", W_PLANTS);
        let m_plain = module(device, "plants, no discard", &plain_plants_wgsl());
        let m_peel = module(device, "plants peel", W_PEEL_PLANT);
        let vb = |stride: u64, step: wgpu::VertexStepMode, attributes: &'static [wgpu::VertexAttribute]| Some(wgpu::VertexBufferLayout { array_stride: stride, step_mode: step, attributes });
        // The same five buffers for every pipeline: shape, colour, UV, tile, tree.
        let buffers = |peel: bool| {
            [
                vb(24, wgpu::VertexStepMode::Vertex, if peel { &POSITION } else { &SHAPE }),
                vb(12, wgpu::VertexStepMode::Vertex, if peel { &[] } else { &COLOUR }),
                vb(8, wgpu::VertexStepMode::Vertex, &UV),
                vb(4, wgpu::VertexStepMode::Vertex, &TILE),
                vb(PLANT_FLOATS as u64 * 4, wgpu::VertexStepMode::Instance, &TREE),
            ]
        };
        // `colour`: None for the peel (no colour target), else whether colour is written.
        let made = |label: &str, m: &wgpu::ShaderModule, fs: &str, colour: Option<bool>, depth_write: bool| {
            let peel = colour.is_none();
            let bufs = buffers(peel);
            let targets = [colour.map(|all| wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(blend()), write_mask: if all { wgpu::ColorWrites::ALL } else { wgpu::ColorWrites::empty() } })];
            let targets = &targets[..if peel { 0 } else { 1 }];
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: None,
                vertex: wgpu::VertexState { module: m, entry_point: Some(if peel { "vsPeelPlant" } else { "vsPlant" }), buffers: &bufs, compilation_options: Default::default() },
                fragment: Some(wgpu::FragmentState { module: m, entry_point: Some(fs), targets, compilation_options: Default::default() }),
                primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
                depth_stencil: Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(depth_write), depth_compare: Some(wgpu::CompareFunction::GreaterEqual), stencil: Default::default(), bias: Default::default() }),
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let m_wire = module(device, "plants wire", W_WIRE_PLANT);
        let wire = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("plants wire"),
            layout: None,
            vertex: wgpu::VertexState { module: &m_wire, entry_point: Some("vsWirePlant"), buffers: &[vb(24, wgpu::VertexStepMode::Vertex, &POSITION), vb(PLANT_FLOATS as u64 * 4, wgpu::VertexStepMode::Instance, &TREE)], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState { module: &m_wire, entry_point: Some("fsWire"), targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(blend()), write_mask: wgpu::ColorWrites::ALL })], compilation_options: Default::default() }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::LineList, ..Default::default() },
            depth_stencil: Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(false), depth_compare: Some(wgpu::CompareFunction::GreaterEqual), stencil: Default::default(), bias: Default::default() }),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        Self {
            wire,
            edges: None,
            pipeline: made("plants", &m, "fsMesh", Some(true), true),
            plain: made("plants (plain)", &m_plain, "fsMesh", Some(true), true),
            shell: made("plants shell", &m, "fsMesh", Some(true), false),
            solid: made("plants solid", &m, "fsMesh", Some(true), true),
            solid_plain: made("plants solid (plain)", &m_plain, "fsMesh", Some(true), true),
            depth: made("plants depth", &m, "fsMesh", Some(false), true),
            depth_plain: made("plants depth (plain)", &m_plain, "fsDepth", Some(false), true),
            peel: made("plants peel", &m_peel, "fsPeel", None, true),
            held: None,
            written: 0,
        }
    }

    /// The level's new plants (or none), made by `build`.
    pub fn set(&mut self, built: Option<BuiltPlants>) {
        self.held = built;
        self.written = 0;
        self.edges = None;
    }

    /// The edge lines of the plants held (`LEVEL_PLANT_EDGES`, after them).
    pub fn set_edges(&mut self, built: Option<BuiltEdges>) {
        self.edges = built.filter(|_| self.held.is_some());
    }

    /// Whether the edge lines are here.
    pub fn has_edges(&self) -> bool {
        self.edges.is_some()
    }

    /// `LEVEL_PLANT_INDICES`: runs of the shapes' indices or the edges' written over (a struck part hidden or put back).
    pub fn put_indices(&mut self, queue: &wgpu::Queue, b: &[u8]) -> anyhow::Result<()> {
        let (edges, runs) = index_runs(b)?;
        let buf = if edges { self.edges.as_ref().map(|e| &e.indices) } else { self.held.as_ref().map(|h| &h.indices) };
        let Some(buf) = buf else { return Ok(()) };
        for (first, data) in runs {
            anyhow::ensure!(first * 4 + data.len() as u64 <= buf.size(), "plant indices past their buffer");
            queue.write_buffer(buf, first * 4, data);
        }
        Ok(())
    }

    /// `LEVEL_PLANT_TREES`: a byte offset, then that slice of the trees.
    pub fn trees(&mut self, queue: &wgpu::Queue, b: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(b.len() >= 8, "plant trees short");
        let Some(h) = &self.held else { return Ok(()) };
        let at = u32::from_le_bytes([b[4], b[5], b[6], b[7]]) as u64;
        let data = &b[8..];
        let n = (data.len() as u64 / 4) * 4;
        anyhow::ensure!(at % 4 == 0 && at + n <= h.trees.size(), "plant trees past their buffer");
        if n > 0 {
            queue.write_buffer(&h.trees, at, &data[..n as usize]);
        }
        self.written = self.written.max(at + n);
        Ok(())
    }

    /// The tiles' places in a new atlas (`LEVEL_TILES`), in place of the old ones; nothing for shapes without tiles.
    pub fn put_tile_rects(&mut self, device: &wgpu::Device, rects: &[f32]) {
        let Some(h) = self.held.as_mut().filter(|h| h.tiled) else { return };
        if rects.is_empty() || rects.len() % 4 != 0 {
            return;
        }
        let new = crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some("plant tile table"), contents: bytemuck::cast_slice(rects), usage: wgpu::BufferUsages::STORAGE });
        h.bytes = h.bytes.saturating_sub(h.tile_table.size()) + new.size();
        std::mem::replace(&mut h.tile_table, new).destroy();
    }

    /// The tile table's bytes (0 without plants), for tests.
    pub fn tile_table_bytes(&self) -> u64 {
        self.held.as_ref().map_or(0, |h| h.tile_table.size())
    }

    /// Whether there is something to draw: plants held, all their trees written.
    pub fn ready(&self) -> bool {
        self.held.as_ref().is_some_and(|h| self.written >= h.tree_count as u64 * PLANT_FLOATS as u64 * 4)
    }

    /// Whether a shape of the plants held has UVs.
    pub fn textured(&self) -> bool {
        self.held.as_ref().is_some_and(|h| h.textured)
    }

    pub fn bytes(&self) -> u64 {
        self.held.as_ref().map_or(0, |h| h.bytes) + self.edges.as_ref().map_or(0, |e| e.indices.size())
    }

    /// Group 1 of one of the plants' pipelines: the level's atlas (or the placeholder) and surface atlas, the
    /// plants' own tile table and `backed` flags. The peel reads no surface atlas.
    pub fn atlas_group(&self, device: &wgpu::Device, pipe: &wgpu::RenderPipeline, atlas: &wgpu::TextureView, sampler: &wgpu::Sampler, surface: &wgpu::TextureView) -> Option<wgpu::BindGroup> {
        let h = self.held.as_ref()?;
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(atlas) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(sampler) },
            wgpu::BindGroupEntry { binding: 2, resource: h.tile_table.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 3, resource: h.backed.as_entire_binding() },
        ];
        if !std::ptr::eq(pipe, &self.peel) {
            entries.push(wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(surface) });
        }
        Some(device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("plants atlas"), layout: &pipe.get_bind_group_layout(1), entries: &entries }))
    }

    /// Whether any of the frame's structure draws has glass.
    pub fn any_glass(&self, f: &PlantsFrame) -> bool {
        let Some(h) = self.held.as_ref() else { return false };
        f.draws[f.split..].iter().any(|&[kind, shape, ..]| h.kind_at.get(kind as usize).and_then(|&k| h.spans.get((k + shape) as usize * PLANT_SPAN as usize + 2)).is_some_and(|&g| g > 0))
    }

    /// The edges of the frame's structure draws, each of the shape drawn; `wire` and its group 0 already set.
    pub fn draw_edges(&self, pass: &mut wgpu::RenderPass<'_>, f: &PlantsFrame) {
        let (Some(h), Some(e)) = (self.held.as_ref().filter(|_| self.ready()), self.edges.as_ref()) else { return };
        pass.set_vertex_buffer(0, h.shapes.slice(..));
        pass.set_vertex_buffer(1, h.trees.slice(..));
        pass.set_index_buffer(e.indices.slice(..), wgpu::IndexFormat::Uint32);
        for &[kind, shape, first, n] in &f.draws[f.split..] {
            let Some((from, count)) = edge_span(&h.kind_at, &e.spans, kind, shape) else { continue };
            if n == 0 || first.saturating_add(n) > h.tree_count || count == 0 {
                continue;
            }
            pass.draw_indexed(from..from + count, 0, first..first + n);
        }
    }

    /// The frame's draws `range` (`PlantsFrame::split` parts plants from structures), `which` of their indices,
    /// with the pipeline and both groups already set by the caller.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, f: &PlantsFrame, range: std::ops::Range<usize>, which: Which) {
        let Some(h) = self.held.as_ref().filter(|_| self.ready()) else { return };
        let draws = f.draws.get(range).unwrap_or(&[]);
        if draws.is_empty() {
            return;
        }
        pass.set_vertex_buffer(0, h.shapes.slice(..));
        pass.set_vertex_buffer(1, h.colours.slice(..));
        pass.set_vertex_buffer(2, h.uvs.slice(..));
        pass.set_vertex_buffer(3, h.tiles.slice(..));
        pass.set_vertex_buffer(4, h.trees.slice(..));
        pass.set_index_buffer(h.indices.slice(..), wgpu::IndexFormat::Uint32);
        for &[kind, shape, first, n] in draws {
            let Some((from, count)) = span(&h.kind_at, &h.spans, kind, shape, which) else { continue };
            if n == 0 || first.saturating_add(n) > h.tree_count || count == 0 {
                continue;
            }
            pass.draw_indexed(from..from + count, 0, first..first + n);
        }
    }
}

/// The first index and the index count of (kind, shape)'s edges (`EDGE_SPAN` words a pair).
fn edge_span(kind_at: &[u32], spans: &[u32], kind: u32, shape: u32) -> Option<(u32, u32)> {
    let pair = (kind_at.get(kind as usize)? + shape) as usize * EDGE_SPAN as usize;
    Some((*spans.get(pair)?, *spans.get(pair + 1)?))
}

/// The first index and the index count of (kind, shape)'s `which` (`PLANT_SPAN` words a pair: first, solid, glass).
fn span(kind_at: &[u32], spans: &[u32], kind: u32, shape: u32, which: Which) -> Option<(u32, u32)> {
    let k = *kind_at.get(kind as usize)?;
    let pair = (k + shape) as usize * PLANT_SPAN as usize;
    let (start, solid, glass) = (*spans.get(pair)?, *spans.get(pair + 1)?, *spans.get(pair + 2)?);
    Some(match which {
        Which::All => (start, solid + glass),
        Which::Solid => (start, solid),
        Which::Glass => (start + solid, glass),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_frame_section() {
        let f = PlantsFrame::read(&[1, 0, 1, 2, 0, 1, 5, 10, 3, 0, 0, 7]).unwrap();
        assert!(f.colour);
        assert!(!f.texture);
        assert_eq!(f.split, 1);
        assert!(f.plants() && f.structures());
        assert_eq!(f.draws, vec![[0, 1, 5, 10], [3, 0, 0, 7]]);
        // A split past the draws is clamped: no structure draws.
        let g = PlantsFrame::read(&[0, 1, 9, 1, 2, 0, 0, 4]).unwrap();
        assert!(g.texture);
        assert_eq!(g.split, 1);
        assert!(!g.structures());
        assert!(PlantsFrame::read(&[0, 0, 0, 3, 1, 2]).is_none());
        assert!(PlantsFrame::read(&[]).is_none());
    }

    #[test]
    fn reads_the_message_layout() {
        // Head: kind, pairs, kinds, vertex floats, colour floats, indices, tree floats, UV floats, tiles, rect floats,
        // first structure; then the arrays.
        let (pairs, kinds, nv, nc, ni, nt, nuv, ntile, nrect) = (2usize, 1usize, 18, 9, 6, 24, 6, 3, 4);
        let mut words = vec![LEVEL_PLANTS, pairs as u32, kinds as u32, nv as u32, nc as u32, ni as u32, nt as u32, nuv as u32, ntile as u32, nrect as u32, 0];
        words.resize(PLANTS_HEAD as usize + pairs * PLANT_SPAN as usize + kinds + nv + nc + nuv + ntile + nrect + ni, 0);
        let b: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
        let l = layout(&b).unwrap().unwrap();
        assert_eq!(l, Layout { pairs, kinds, nv, nc, ni, nt, nuv, ntile, nrect });
        assert_eq!(l.words(), words.len());
        // One word short: refused, not read past its end.
        assert!(layout(&b[..b.len() - 4]).is_err());
        // The empty message: no plants.
        let none: Vec<u8> = [LEVEL_PLANTS, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].iter().flat_map(|w| w.to_le_bytes()).collect();
        assert!(layout(&none).unwrap().is_none());
    }

    #[test]
    fn reads_the_edges_message() {
        let msg = |w: &[u32]| w.iter().flat_map(|w| w.to_le_bytes()).collect::<Vec<u8>>();
        // Two pairs, four line ends.
        let b = msg(&[LEVEL_PLANT_EDGES, 2, 4, 0, 0, 0, 4, 7, 8, 8, 9]);
        let (spans, indices) = edge_parts(&b).unwrap().unwrap();
        assert_eq!((spans, indices), (&msg(&[0, 0, 0, 4])[..], &msg(&[7, 8, 8, 9])[..]));
        assert!(edge_parts(&b[..b.len() - 4]).is_err());
        assert!(edge_parts(&msg(&[LEVEL_PLANT_EDGES, 1, 0, 0, 0])).unwrap().is_none());
        assert_eq!(edge_span(&[0, 1], &[0, 0, 0, 4], 1, 0), Some((0, 4)));
        assert_eq!(edge_span(&[0, 1], &[0, 0, 0, 4], 1, 1), None);
    }

    #[test]
    fn reads_the_index_runs() {
        let msg = |w: &[u32]| w.iter().flat_map(|w| w.to_le_bytes()).collect::<Vec<u8>>();
        let b = msg(&[LEVEL_PLANT_INDICES, 1, 2, 6, 3, 30, 1, 7, 8, 9, 5]);
        let (edges, runs) = index_runs(&b).unwrap();
        assert!(edges);
        assert_eq!(runs, vec![(6, &msg(&[7, 8, 9])[..]), (30, &msg(&[5])[..])]);
        assert!(index_runs(&b[..b.len() - 4]).is_err());
        assert!(index_runs(&b[..20]).is_err());
    }

    #[test]
    fn a_structure_draws_its_solid_faces_and_its_glass_apart() {
        // Kind 0: shapes at pairs 0 and 1; kind 1 at pair 2. Pair 1: indices 30.., 12 solid then 6 glass.
        let kind_at = [0u32, 2];
        let spans = [0u32, 30, 0, 30, 12, 6, 48, 9, 0];
        assert_eq!(span(&kind_at, &spans, 0, 1, Which::All), Some((30, 18)));
        assert_eq!(span(&kind_at, &spans, 0, 1, Which::Solid), Some((30, 12)));
        assert_eq!(span(&kind_at, &spans, 0, 1, Which::Glass), Some((42, 6)));
        assert_eq!(span(&kind_at, &spans, 1, 0, Which::Glass), Some((57, 0)));
        assert_eq!(span(&kind_at, &spans, 2, 0, Which::All), None);
    }
}
