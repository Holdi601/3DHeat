//! The raw samples as boxes, kept between frames (`SECTION_SAMPLES`, the page's `render/sampleBoxes.ts`).
//!
//! A box never changes, so its block of them comes once and a frame only names which boxes of which block it draws.

use anyhow::{ensure, Result};
use std::collections::HashMap;

use crate::figures::alpha_blend;
use crate::renderer::SCENE_FORMAT;

/// Words a box: x, y, z, its colour (RGBA8), yaw, pitch.
pub const BOX_WORDS: usize = 6;
/// Boxes a block at most (`BLOCK_ROWS`).
const BLOCK_BOXES: usize = 16_384;
/// Indices of a box drawn by its three sides towards the eye (`SIDE_INDICES`).
const SIDE_INDICES: u32 = 18;
const W_SAMPLE_BOX: &str = include_str!("../wgsl/sample_box.wgsl");

/// A frame's section (`writeSampleBoxes`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SampleMsg {
    /// Blocks no picture draws any more.
    pub gone: Vec<u32>,
    pub new: Vec<(u32, Vec<u32>)>,
    /// Block, first box, how many.
    pub draws: Vec<[u32; 3]>,
}

pub fn read(body: &[u32]) -> Result<SampleMsg> {
    let mut at = 0usize;
    let mut take = |n: usize| -> Result<&[u32]> {
        ensure!(n <= body.len() - at, "samples: section ends early");
        at += n;
        Ok(&body[at - n..at])
    };
    let head = take(3)?;
    let (gone, new, draws) = (head[0] as usize, head[1] as usize, head[2] as usize);
    let mut m = SampleMsg { gone: take(gone)?.to_vec(), ..Default::default() };
    for _ in 0..new {
        let h = take(2)?;
        let (id, n) = (h[0], h[1] as usize);
        ensure!(n <= BLOCK_BOXES, "samples: a block of {n} boxes");
        m.new.push((id, take(n.saturating_mul(BOX_WORDS))?.to_vec()));
    }
    m.draws = take(draws.saturating_mul(3))?.chunks_exact(3).map(|d| [d[0], d[1], d[2]]).collect();
    Ok(m)
}

/// The indices of `boxes` boxes, 8 numbers a box: a side's two triangles start with the corner only that side has.
fn box_indices(boxes: u32) -> Vec<u32> {
    const ONE: [u32; SIDE_INDICES as usize] = [1, 0, 6, 1, 4, 0, 2, 0, 4, 2, 5, 0, 3, 0, 5, 3, 6, 0];
    (0..boxes).flat_map(|b| ONE.map(|k| b * 8 + k)).collect()
}

/// The blocks on the card, read by the vertex shader itself.
pub struct Samples {
    boxes: wgpu::RenderPipeline,
    look: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
    indices: wgpu::Buffer,
    blocks: HashMap<u32, (wgpu::BindGroup, u32)>,
}

impl Samples {
    /// `scene`: the layout of the scene's uniforms; `depth` the pass's depth, written or not.
    pub fn new(device: &wgpu::Device, scene: &wgpu::BindGroupLayout, depth: impl Fn(bool) -> Option<wgpu::DepthStencilState>) -> Self {
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("sample boxes"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX,
                ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None },
                count: None,
            }],
        });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("sample boxes"), bind_group_layouts: &[Some(scene), Some(&layout)], immediate_size: 0 });
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("sample boxes"), source: wgpu::ShaderSource::Wgsl(W_SAMPLE_BOX.into()) });
        let made = |vs: &str, fs: &str, topology, blend, written| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(vs),
                layout: Some(&pl),
                vertex: wgpu::VertexState { module: &module, entry_point: Some(vs), buffers: &[], compilation_options: Default::default() },
                fragment: Some(wgpu::FragmentState {
                    module: &module,
                    entry_point: Some(fs),
                    targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend, write_mask: wgpu::ColorWrites::ALL })],
                    compilation_options: Default::default(),
                }),
                primitive: wgpu::PrimitiveState { topology, ..Default::default() },
                depth_stencil: depth(written),
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let boxes = made("vsBox", "fsBox", wgpu::PrimitiveTopology::TriangleList, None, true);
        let look = made("vsBoxLook", "fsBoxLook", wgpu::PrimitiveTopology::LineList, Some(alpha_blend()), false);
        let indices = crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some("sample box indices"), contents: bytemuck::cast_slice(&box_indices(BLOCK_BOXES as u32)), usage: wgpu::BufferUsages::INDEX });
        Self { boxes, look, layout, indices, blocks: HashMap::new() }
    }

    /// A packet's blocks, as it arrives: also of one no picture is made of. What the frame draws of them stays in it.
    pub fn apply(&mut self, device: &wgpu::Device, m: SampleMsg) -> Vec<[u32; 3]> {
        for id in &m.gone {
            self.blocks.remove(id);
        }
        for (id, words) in m.new {
            if words.is_empty() {
                continue;
            }
            let n = (words.len() / BOX_WORDS) as u32;
            let buf = crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some("sample boxes"), contents: bytemuck::cast_slice(&words), usage: wgpu::BufferUsages::STORAGE });
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("sample boxes"), layout: &self.layout, entries: &[wgpu::BindGroupEntry { binding: 0, resource: buf.as_entire_binding() }] });
            self.blocks.insert(id, (group, n));
        }
        m.draws
    }

    /// The boxes `draws` names, and with `look` their look lines; the groups hold the scene's uniforms of each.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, draws: &[[u32; 3]], cube: &wgpu::BindGroup, look: Option<&wgpu::BindGroup>) {
        if draws.is_empty() {
            return;
        }
        let ranges = || {
            draws.iter().filter_map(|&[id, first, count]| {
                let (group, n) = self.blocks.get(&id)?;
                let last = first.saturating_add(count).min(*n);
                (first < last).then_some((group, first, last))
            })
        };
        pass.set_pipeline(&self.boxes);
        pass.set_bind_group(0, cube, &[]);
        pass.set_index_buffer(self.indices.slice(..), wgpu::IndexFormat::Uint32);
        for (group, first, last) in ranges() {
            pass.set_bind_group(1, group, &[]);
            pass.draw_indexed(first * SIDE_INDICES..last * SIDE_INDICES, 0, 0..1);
        }
        let Some(look) = look else { return };
        pass.set_pipeline(&self.look);
        pass.set_bind_group(0, look, &[]);
        for (group, first, last) in ranges() {
            pass.set_bind_group(1, group, &[]);
            pass.draw(first * 2..last * 2, 0..1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_section_reads_back() {
        let mut w = vec![1, 1, 2, 7, 9, 2];
        w.extend(0..12);
        w.extend([9, 0, 2, 8, 100, 5]);
        let m = read(&w).unwrap();
        assert_eq!(m, SampleMsg { gone: vec![7], new: vec![(9, (0..12).collect())], draws: vec![[9, 0, 2], [8, 100, 5]] });
        assert_eq!(read(&[0, 0, 0]).unwrap(), SampleMsg::default());
        assert!(read(&w[..w.len() - 1]).is_err());
        assert!(read(&[0, 1, 0, 9, u32::MAX]).is_err());
        let mut long = vec![0, 1, 0, 9, BLOCK_BOXES as u32 + 1];
        long.resize(5 + (BLOCK_BOXES + 1) * BOX_WORDS, 0);
        assert!(read(&long).is_err(), "more boxes than there are indices for");
    }
}
