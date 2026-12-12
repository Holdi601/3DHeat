//! The tactical display's screen pass (`src/render/post/tacticalPost.ts`, `webgpu/post.ts`): the
//! composite draws into `src` instead of the window, then the glow (down, blur across, blur
//! down) and the final pass into the window - the same exported WGSL (`wgsl/post.wgsl`) and the
//! uniform block the page packs (`SECTION_POST`), so the picture is the web engine's.

use crate::generated::*;
use crate::packet::PostFrame;
use crate::renderer::{module, tex2d};

const POST_SRC: &str = include_str!("../wgsl/post.wgsl");
const GLOW_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
/// Uniform blocks: down, blur across, blur down, the final pass into the window, the final pass
/// into a capture (its picture's corner at 0, 0).
const BLOCKS: u64 = 5;
const FINAL_WINDOW: u64 = 3;
const FINAL_CAPTURE: u64 = 4;

/// Where the final pass draws in its target: the canvas's place and size, and the part of it inside the target.
pub struct Place {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub scissor: (u32, u32, u32, u32),
}

/// The textures the screen pass draws through, at one picture's size: a member's view keeps its own
/// (`member_view.rs`), so the host's and a member's of another size are not made again each frame.
#[derive(Default)]
pub struct PostTargets {
    src: Option<(wgpu::Texture, wgpu::TextureView)>,
    glow_a: Option<(wgpu::Texture, wgpu::TextureView)>,
    glow_b: Option<(wgpu::Texture, wgpu::TextureView)>,
    size: (u32, u32),
    glow_size: (u32, u32),
}

pub struct Post {
    layout: wgpu::BindGroupLayout,
    down: wgpu::RenderPipeline,
    blur: wgpu::RenderPipeline,
    fin: wgpu::RenderPipeline,
    uniforms: wgpu::Buffer,
    sampler: wgpu::Sampler,
    src: Option<(wgpu::Texture, wgpu::TextureView)>,
    glow_a: Option<(wgpu::Texture, wgpu::TextureView)>,
    glow_b: Option<(wgpu::Texture, wgpu::TextureView)>,
    size: (u32, u32),
    glow_size: (u32, u32),
    format: wgpu::TextureFormat,
}

/// The glow target's size as a divisor of the picture (`glowDivisor`).
fn glow_divisor(quality: u32) -> u32 {
    if quality >= 2 {
        2
    } else {
        4
    }
}

impl Post {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let m = module(device, "post", POST_SRC);
        let f = wgpu::ShaderStages::FRAGMENT;
        let tex = |binding, sample_type| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: f,
            ty: wgpu::BindingType::Texture { sample_type, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
            count: None,
        };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("post"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: f,
                    ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                    count: None,
                },
                tex(1, wgpu::TextureSampleType::Float { filterable: true }),
                tex(2, wgpu::TextureSampleType::Depth),
                tex(3, wgpu::TextureSampleType::Float { filterable: true }),
                wgpu::BindGroupLayoutEntry { binding: 4, visibility: f, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None },
            ],
        });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("post"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
        let pipe = |entry: &str, format: wgpu::TextureFormat| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(entry),
                layout: Some(&pl),
                vertex: wgpu::VertexState { module: &m, entry_point: Some("vsPost"), buffers: &[], compilation_options: Default::default() },
                fragment: Some(wgpu::FragmentState {
                    module: &m,
                    entry_point: Some(entry),
                    targets: &[Some(wgpu::ColorTargetState { format, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                    compilation_options: Default::default(),
                }),
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let down = pipe("fsDown", GLOW_FORMAT);
        let blur = pipe("fsBlur", GLOW_FORMAT);
        let fin = pipe("fsFinal", format);
        let uniforms = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("post uniforms"),
            size: POST_BLOCK_BYTES as u64 * BLOCKS,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("post"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        Self { layout, down, blur, fin, uniforms, sampler, src: None, glow_a: None, glow_b: None, size: (0, 0), glow_size: (0, 0), format }
    }

    /// This pass's textures for `t`'s (another view's), and the other way round.
    pub fn swap_targets(&mut self, t: &mut PostTargets) {
        std::mem::swap(&mut self.src, &mut t.src);
        std::mem::swap(&mut self.glow_a, &mut t.glow_a);
        std::mem::swap(&mut self.glow_b, &mut t.glow_b);
        std::mem::swap(&mut self.size, &mut t.size);
        std::mem::swap(&mut self.glow_size, &mut t.glow_size);
    }

    /// The texture the composite draws into this frame, at the picture's size (`begin`).
    pub fn src_view(&mut self, device: &wgpu::Device, width: u32, height: u32, quality: u32) -> wgpu::TextureView {
        let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING;
        if self.src.is_none() || self.size != (width, height) {
            self.src = Some(tex2d(device, "post src", width, height, self.format, usage));
            self.size = (width, height);
        }
        let div = glow_divisor(quality);
        let g = (width.div_ceil(div).max(1), height.div_ceil(div).max(1));
        if self.glow_a.is_none() || self.glow_size != g {
            self.glow_a = Some(tex2d(device, "post glow a", g.0, g.1, GLOW_FORMAT, usage));
            self.glow_b = Some(tex2d(device, "post glow b", g.0, g.1, GLOW_FORMAT, usage));
            self.glow_size = g;
        }
        self.src.as_ref().unwrap().1.clone()
    }

    fn group(&self, device: &wgpu::Device, block: u64, src: &wgpu::TextureView, depth: &wgpu::TextureView, glow: &wgpu::TextureView) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("post"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.uniforms,
                        offset: block * POST_BLOCK_BYTES as u64,
                        size: wgpu::BufferSize::new(POST_FLOATS as u64 * 4),
                    }),
                },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(src) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(depth) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(glow) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::Sampler(&self.sampler) },
            ],
        })
    }

    fn pass(encoder: &mut wgpu::CommandEncoder, pipe: &wgpu::RenderPipeline, group: &wgpu::BindGroup, view: &wgpu::TextureView, clear: wgpu::Color, place: Option<&Place>) {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("post"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(clear), store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        if let Some(p) = place {
            pass.set_viewport(p.x, p.y, p.width, p.height, 0.0, 1.0);
            pass.set_scissor_rect(p.scissor.0, p.scissor.1, p.scissor.2, p.scissor.3);
        }
        pass.set_pipeline(pipe);
        pass.set_bind_group(0, group, &[]);
        pass.draw(0..3, 0..1);
    }

    /// The glow, then the final pass into `target` at `place` (the rest of it `clear`). The capture's
    /// block is written too, so `final_into` can draw the same picture again this frame.
    #[allow(clippy::too_many_arguments)]
    pub fn run(&self, device: &wgpu::Device, queue: &wgpu::Queue, encoder: &mut wgpu::CommandEncoder, frame: &PostFrame, depth: &wgpu::TextureView, target: &wgpu::TextureView, place: &Place, clear: wgpu::Color) {
        let (Some(src), Some(a), Some(b)) = (&self.src, &self.glow_a, &self.glow_b) else { return };
        let mut block = [0f32; POST_FLOATS as usize];
        let n = frame.block.len().min(40);
        block[..n].copy_from_slice(&frame.block[..n]);
        let (gw, gh) = self.glow_size;
        let extras: [[f32; 4]; BLOCKS as usize] = [
            [glow_divisor(frame.quality) as f32, 0.0, 0.0, 0.0],
            [1.0 / gw as f32, 0.0, 1.0, 0.0],
            [0.0, 1.0 / gh as f32, 1.0, 0.0],
            // The canvas's corner in the window: the scan lines and grain go by the canvas's pixels.
            [place.x, place.y, 2.0, 0.0],
            [0.0, 0.0, 2.0, 0.0],
        ];
        for (i, e) in extras.iter().enumerate() {
            block[40..44].copy_from_slice(e);
            queue.write_buffer(&self.uniforms, i as u64 * POST_BLOCK_BYTES as u64, bytemuck::cast_slice(&block));
        }
        let black = wgpu::Color::BLACK;
        // Bloom on: block lane 39 (`packPostUniforms`).
        if frame.block.get(39).is_some_and(|v| *v > 0.5) {
            Self::pass(encoder, &self.down, &self.group(device, 0, &src.1, depth, &b.1), &a.1, black, None);
            Self::pass(encoder, &self.blur, &self.group(device, 1, &a.1, depth, &src.1), &b.1, black, None);
            Self::pass(encoder, &self.blur, &self.group(device, 2, &b.1, depth, &src.1), &a.1, black, None);
        }
        Self::pass(encoder, &self.fin, &self.group(device, FINAL_WINDOW, &src.1, depth, &a.1), target, clear, Some(place));
    }

    /// The final pass alone, again, into a capture's texture (the picture's own size).
    pub fn final_into(&self, device: &wgpu::Device, encoder: &mut wgpu::CommandEncoder, depth: &wgpu::TextureView, target: &wgpu::TextureView) {
        let (Some(src), Some(a)) = (&self.src, &self.glow_a) else { return };
        Self::pass(encoder, &self.fin, &self.group(device, FINAL_CAPTURE, &src.1, depth, &a.1), target, wgpu::Color::BLACK, None);
    }
}
