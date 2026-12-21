//! A level's plants and placed models natively, as the web engines draw them (`src/render/plants.ts`,
//! `webgpu/plants.ts`): every kind's shapes in one vertex, colour and index buffer, the trees in one
//! instance buffer filled a slice a message, and each frame's draws from the page (`SECTION_PLANTS`:
//! the page plans them with the web engines' `PlantPlan`, so every engine draws the same shapes of
//! the same trees). Drawn solid with the level mesh's fragment stage (`plants.wgsl`), after the water,
//! as on the web. The page's messages are `src/render/native/nativePlants.ts`.

use crate::generated::*;
use crate::renderer::{module, DEPTH_FORMAT, SCENE_FORMAT};

const W_PLANTS: &str = include_str!("../wgsl/plants.wgsl");

/// This frame's draws (`SECTION_PLANTS`): their own colours or the level's grey, then (kind, shape,
/// first tree, trees) a draw.
#[derive(Clone, Debug, Default)]
pub struct PlantsFrame {
    pub colour: bool,
    pub draws: Vec<[u32; 4]>,
}

impl PlantsFrame {
    /// The section's words after its head: colour, count, four words a draw.
    pub fn read(words: &[u32]) -> Option<Self> {
        let (&colour, rest) = words.split_first()?;
        let (&n, rest) = rest.split_first()?;
        let n = n as usize;
        if rest.len() < n * 4 {
            return None;
        }
        let draws = rest[..n * 4].chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
        Some(Self { colour: colour == 1, draws })
    }
}

/// The shapes and the (empty) tree buffer of a `LEVEL_PLANTS` message, made off the render thread.
pub struct BuiltPlants {
    shapes: wgpu::Buffer,
    colours: wgpu::Buffer,
    indices: wgpu::Buffer,
    trees: wgpu::Buffer,
    spans: Vec<u32>,
    kind_at: Vec<u32>,
    tree_count: u32,
    pub bytes: u64,
}

/// Reads a `LEVEL_PLANTS` message and makes its buffers; None for the empty one (no plants).
pub fn build(device: &wgpu::Device, b: &[u8]) -> anyhow::Result<Option<BuiltPlants>> {
    let w = |k: usize| -> anyhow::Result<u32> {
        anyhow::ensure!(b.len() >= k * 4 + 4, "plants message short");
        Ok(u32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]]))
    };
    let (pairs, kinds, nv, nc, ni, nt) = (w(1)? as usize, w(2)? as usize, w(3)? as usize, w(4)? as usize, w(5)? as usize, w(6)? as usize);
    if pairs == 0 || kinds == 0 || ni == 0 || nt == 0 {
        return Ok(None);
    }
    let words = 7 + pairs * 2 + kinds + nv + nc + ni;
    anyhow::ensure!(b.len() >= words * 4, "plants message short");
    let slice = |at: usize, n: usize| &b[at * 4..(at + n) * 4];
    let u32s = |s: &[u8]| s.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<u32>>();
    let mut at = 7;
    let spans = u32s(slice(at, pairs * 2));
    at += pairs * 2;
    let kind_at = u32s(slice(at, kinds));
    at += kinds;
    let v = slice(at, nv);
    at += nv;
    let c = slice(at, nc);
    at += nc;
    let i = slice(at, ni);
    let tree_bytes = nt as u64 * 4;
    for n in [v.len() as u64, c.len() as u64, i.len() as u64, tree_bytes] {
        anyhow::ensure!(crate::occlusion::buffer_fits(device, n), "plants of {n} bytes past the device's buffer size");
    }
    let init = |label: &str, data: &[u8], usage| crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some(label), contents: data, usage });
    let shapes = init("plant shapes", v, wgpu::BufferUsages::VERTEX);
    let colours = init("plant colours", c, wgpu::BufferUsages::VERTEX);
    let indices = init("plant indices", i, wgpu::BufferUsages::INDEX);
    let trees = device.create_buffer(&wgpu::BufferDescriptor { label: Some("plants"), size: tree_bytes.max(16).div_ceil(4) * 4, usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
    let bytes = shapes.size() + colours.size() + indices.size() + trees.size();
    Ok(Some(BuiltPlants { shapes, colours, indices, trees, spans, kind_at, tree_count: (nt / PLANT_FLOATS as usize) as u32, bytes }))
}

/// `plants.wgsl` with nothing that discards (`occlusion::plain_wgsl`): no plant has a texture with cut-outs.
pub fn plain_plants_wgsl() -> String {
    crate::occlusion::plain_wgsl(W_PLANTS)
}

pub struct Plants {
    /// Cuts (a storey, a side, a box, the distance).
    pub pipeline: wgpu::RenderPipeline,
    /// The same without the discards, for the frames with no cut (`occlusion::plain`).
    pub plain: wgpu::RenderPipeline,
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
        const COLOUR: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![2 => Float32x3];
        const TREE: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![5 => Float32x4, 6 => Float32x4, 7 => Float32x4];
        let m = module(device, "plants", W_PLANTS);
        let m_plain = module(device, "plants, no discard", &plain_plants_wgsl());
        let made = |label: &str, m: &wgpu::ShaderModule| device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some(label),
            layout: None,
            vertex: wgpu::VertexState {
                module: m,
                entry_point: Some("vsPlant"),
                buffers: &[
                    Some(wgpu::VertexBufferLayout { array_stride: 24, step_mode: wgpu::VertexStepMode::Vertex, attributes: &SHAPE }),
                    Some(wgpu::VertexBufferLayout { array_stride: 12, step_mode: wgpu::VertexStepMode::Vertex, attributes: &COLOUR }),
                    Some(wgpu::VertexBufferLayout { array_stride: PLANT_FLOATS as u64 * 4, step_mode: wgpu::VertexStepMode::Instance, attributes: &TREE }),
                ],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: m,
                entry_point: Some("fsMesh"),
                targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(blend()), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(true), depth_compare: Some(wgpu::CompareFunction::GreaterEqual), stencil: Default::default(), bias: Default::default() }),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        Self { pipeline: made("plants", &m), plain: made("plants (plain)", &m_plain), held: None, written: 0 }
    }

    /// The level's new plants (or none), made by `build`.
    pub fn set(&mut self, built: Option<BuiltPlants>) {
        self.held = built;
        self.written = 0;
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

    /// Whether there is something to draw: plants held, all their trees written.
    pub fn ready(&self) -> bool {
        self.held.as_ref().is_some_and(|h| self.written >= h.tree_count as u64 * PLANT_FLOATS as u64 * 4)
    }

    pub fn bytes(&self) -> u64 {
        self.held.as_ref().map_or(0, |h| h.bytes)
    }

    /// The frame's draws, with the pipeline and both groups already set by the caller.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, f: &PlantsFrame) {
        let Some(h) = self.held.as_ref().filter(|_| self.ready()) else { return };
        pass.set_vertex_buffer(0, h.shapes.slice(..));
        pass.set_vertex_buffer(1, h.colours.slice(..));
        pass.set_vertex_buffer(2, h.trees.slice(..));
        pass.set_index_buffer(h.indices.slice(..), wgpu::IndexFormat::Uint32);
        for &[kind, shape, first, n] in &f.draws {
            let Some(&k) = h.kind_at.get(kind as usize) else { continue };
            let pair = (k + shape) as usize * 2;
            let (Some(&start), Some(&count)) = (h.spans.get(pair), h.spans.get(pair + 1)) else { continue };
            if n == 0 || first.saturating_add(n) > h.tree_count {
                continue;
            }
            pass.draw_indexed(start..start + count, 0, first..first + n);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_frame_section() {
        let f = PlantsFrame::read(&[1, 2, 0, 1, 5, 10, 3, 0, 0, 7]).unwrap();
        assert!(f.colour);
        assert_eq!(f.draws, vec![[0, 1, 5, 10], [3, 0, 0, 7]]);
        assert!(PlantsFrame::read(&[0, 3, 1, 2]).is_none());
        assert!(PlantsFrame::read(&[]).is_none());
    }
}
