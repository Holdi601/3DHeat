//! What the heroes' abilities look like (`src/render/abilityFx.ts`), with the browser's own shader
//! (`wgsl/ability_fx.wgsl`): the ground they cover and how far they reach under the units, without
//! depth; their effects over the units, depth tested. Neither writes depth. The page sends the
//! instances with every frame; the view is the picture's own, so a session member watching as video
//! sees them from their camera and at their picture's size.

use crate::generated::*;
use crate::packet::Packet;
use crate::renderer::{DEPTH_FORMAT, SCENE_FORMAT};

const W_FX: &str = include_str!("../wgsl/ability_fx.wgsl");

pub struct AbilityFx {
    layout: wgpu::BindGroupLayout,
    ground: wgpu::RenderPipeline,
    air: wgpu::RenderPipeline,
    /// The instances: the ground's, then those over the units.
    buf: Option<wgpu::Buffer>,
}

/// `fxUniforms` (abilityFxShaders.ts): the view of places seen from the eye, pixels a unit at one unit's depth, perspective, the eye, its forward.
pub fn uniforms(p: &Packet) -> [f32; FX_UNIFORM_FLOATS as usize] {
    let mut u = [0f32; FX_UNIFORM_FLOATS as usize];
    let Some(f) = p.frame.as_ref() else { return u };
    u[..16].copy_from_slice(&crate::clock::eye_view(f));
    u[16] = p.f(F_PROJ5) * p.f(F_HEIGHT) / 2.0;
    u[17] = if p.flag(F_PERSPECTIVE) { 1.0 } else { 0.0 };
    u[20..23].copy_from_slice(&f[F_CAMERA_POS..F_CAMERA_POS + 3]);
    u[24..27].copy_from_slice(&f[F_CAMERA_FORWARD..F_CAMERA_FORWARD + 3]);
    u
}

impl AbilityFx {
    pub fn new(device: &wgpu::Device) -> Self {
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("abilities"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                count: None,
            }],
        });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
        let m = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("abilities"), source: wgpu::ShaderSource::Wgsl(W_FX.into()) });
        const ATTRS: [wgpu::VertexAttribute; 5] = wgpu::vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4, 3 => Float32x4, 4 => Float32x4];
        // Light and cover come apart: a glow only adds, smoke covers, in one draw.
        let add = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add };
        let make = |label: &str, vs: &str, fs: &str, depth: wgpu::CompareFunction| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pl),
                vertex: wgpu::VertexState {
                    module: &m,
                    entry_point: Some(vs),
                    buffers: &[Some(wgpu::VertexBufferLayout { array_stride: FX_FLOATS as u64 * 4, step_mode: wgpu::VertexStepMode::Instance, attributes: &ATTRS })],
                    compilation_options: Default::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: &m,
                    entry_point: Some(fs),
                    targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(wgpu::BlendState { color: add, alpha: add }), write_mask: wgpu::ColorWrites::ALL })],
                    compilation_options: Default::default(),
                }),
                primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
                depth_stencil: Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(false), depth_compare: Some(depth), stencil: Default::default(), bias: Default::default() }),
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        // Reverse-Z: nearer is larger, an equal depth passes (`GPU_DEPTH_TEST`).
        let ground = make("abilities' ground", "vsGround", "fsGround", wgpu::CompareFunction::Always);
        let air = make("abilities' effects", "vsAir", "fsAir", wgpu::CompareFunction::GreaterEqual);
        Self { layout, ground, air, buf: None }
    }

    /// The packet's instances into the buffer, before the pass that draws them.
    pub fn write(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, p: &Packet) {
        let v: &[u8] = bytemuck::cast_slice(&p.ability_fx.instances);
        if v.is_empty() {
            return;
        }
        if self.buf.as_ref().is_none_or(|b| b.size() < v.len() as u64) {
            self.buf = Some(device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("abilities"),
                size: (v.len() as u64).next_power_of_two().max(4096),
                usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }));
        }
        queue.write_buffer(self.buf.as_ref().unwrap(), 0, v);
    }

    /// The uniforms' group, `off` where `uniforms` lie in the frame's ring.
    pub fn group(&self, device: &wgpu::Device, ring: &wgpu::Buffer, off: u64) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("abilities"),
            layout: &self.layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: ring, offset: off, size: wgpu::BufferSize::new(FX_UNIFORM_FLOATS as u64 * 4) }),
            }],
        })
    }

    /// `over` false: the ground, after the level and before the units; true: the effects, among what is see-through.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, group: Option<&wgpu::BindGroup>, over: bool) {
        let (Some(g), Some(buf)) = (group, &self.buf) else { return };
        let ground = p.ability_fx.ground;
        let all = p.ability_fx.instances.len() as u32 / FX_FLOATS;
        let part = if over { ground..all } else { 0..ground };
        if part.is_empty() {
            return;
        }
        pass.set_pipeline(if over { &self.air } else { &self.ground });
        pass.set_bind_group(0, g, &[]);
        pass.set_vertex_buffer(0, buf.slice(..));
        pass.draw(0..6, part);
    }
}
