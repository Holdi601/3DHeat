//! The World map's earth in the native viewport (docs/globe.md, stage 5): the ball under
//! everything, the streamed tiles (ground, water, buildings, a draped picture), the rim of air and
//! the heat, as the page's WebGL renderer draws them (`src/globe/gl.ts`, `skyGl.ts`).
//!
//! The page keeps the camera, the choice of tiles and the tiles' lives; this module holds the
//! meshes by the page's ids and draws the list each frame names (`src/globe/native/globePacket.ts`:
//! the messages and `SECTION_GLOBE`).
//!
//! - **Places are worked out in double.** A tile's vertices are small float offsets from its centre,
//!   and the centre minus the eye is a subtraction of doubles (`Frame::model_view`); the heat's
//!   points carry a high and a low float. Nothing near the camera is ever rounded to more than a
//!   fraction of a millimetre, wherever on the earth.
//! - **Depth is reversed with no far plane** in the 32-bit float buffer: as fine at arm's length as
//!   at the horizon, and hidden pixels are left out before they are shaded.
//! - **The drawing thread never prepares a mesh.** A message is unpacked, squeezed (`pack_tile`) and
//!   made into buffers on a thread of its own; a tile asked for before it is ready is left out, and
//!   `Globe::waiting` says so.

use std::collections::HashMap;
use std::sync::mpsc;

use anyhow::{bail, Context, Result};

use crate::generated::*;
use crate::renderer::{module, DEPTH_FORMAT};

const W_TILE: &str = include_str!("../wgsl/globe_tile.wgsl");
const W_HEAT: &str = include_str!("../wgsl/globe_heat.wgsl");
const W_SHOW: &str = include_str!("../wgsl/globe_show.wgsl");
const W_SKY: &str = include_str!("../wgsl/globe_sky.wgsl");

/// What the picture is cleared to: space (`GlobeGl.draw`).
const SPACE: wgpu::Color = wgpu::Color { r: 0.02, g: 0.03, b: 0.06, a: 1.0 };
const SUMS_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::R16Float;

/// Bytes of a squeezed vertex: the place (three floats), the normal (four 16-bit), the colour (four
/// 8-bit), the picture's place (two floats).
pub const VERTEX_BYTES: usize = 32;

// ---- the frame

/// `SECTION_GLOBE`: what the page wants drawn.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GlobeFrame {
    pub flags: u32,
    /// The eye, metres from the earth's centre.
    pub eye: [f64; 3],
    /// The view's axes in the earth's: right, up, back.
    pub axes: [[f64; 3]; 3],
    /// Where the view sits in the window and its size, device pixels.
    pub rect: [f32; 4],
    /// The projection's x and y scale, the near plane, pixels a metre at one metre.
    pub proj: [f32; 4],
    pub light: [f32; 3],
    pub haze: [f32; 3],
    pub haze_range: f32,
    pub dark: f32,
    /// The heat's radius, scale, gain, opacity, smallest radius in pixels.
    pub heat: [f32; 5],
    /// The eye in earth radii, how strong the sky is, how directions stretch.
    pub sky_eye: [f32; 3],
    pub sky: f32,
    pub press: [f32; 3],
    pub tiles: Vec<u32>,
    pub gone: Vec<u32>,
}

struct Words<'a> {
    w: &'a [u32],
    at: usize,
}

impl<'a> Words<'a> {
    fn slice(&mut self, n: usize) -> Result<&'a [u32]> {
        let end = self.at.checked_add(n).filter(|e| *e <= self.w.len()).context("globe: the bytes end early")?;
        let s = &self.w[self.at..end];
        self.at = end;
        Ok(s)
    }
    fn f64s<const N: usize>(&mut self) -> Result<[f64; N]> {
        let s = self.slice(N * 2)?;
        Ok(std::array::from_fn(|i| f64::from_bits(s[i * 2] as u64 | (s[i * 2 + 1] as u64) << 32)))
    }
    fn f32s<const N: usize>(&mut self) -> Result<[f32; N]> {
        let s = self.slice(N)?;
        Ok(std::array::from_fn(|i| f32::from_bits(s[i])))
    }
    fn list(&mut self) -> Result<Vec<u32>> {
        let n = self.slice(1)?[0] as usize;
        Ok(self.slice(n)?.to_vec())
    }
}

impl GlobeFrame {
    pub fn read(body: &[u32]) -> Result<GlobeFrame> {
        let mut s = Words { w: body, at: 0 };
        let flags = s.slice(1)?[0];
        let eye = s.f64s::<3>()?;
        let axes = [s.f64s::<3>()?, s.f64s::<3>()?, s.f64s::<3>()?];
        let f = GlobeFrame {
            flags,
            eye,
            axes,
            rect: s.f32s()?,
            proj: s.f32s()?,
            light: s.f32s()?,
            haze: s.f32s()?,
            haze_range: s.f32s::<1>()?[0],
            dark: s.f32s::<1>()?[0],
            heat: s.f32s()?,
            sky_eye: s.f32s()?,
            sky: s.f32s::<1>()?[0],
            press: s.f32s()?,
            tiles: s.list()?,
            gone: s.list()?,
        };
        if s.at != body.len() {
            bail!("globe: {} words left over", body.len() - s.at);
        }
        if eye.iter().chain(axes.iter().flatten()).any(|v| !v.is_finite()) || f.rect.iter().chain(&f.proj).any(|v| !v.is_finite()) || f.rect[2] < 1.0 || f.rect[3] < 1.0 {
            bail!("globe: a camera that is no camera");
        }
        Ok(f)
    }

    /// The model-view matrix (column-major) of a mesh whose vertices are offsets from `centre`:
    /// the centre relative to the eye worked out in double, rounded only at the end.
    pub fn model_view(&self, centre: [f64; 3]) -> [f32; 16] {
        let d: [f64; 3] = std::array::from_fn(|k| centre[k] - self.eye[k]);
        let mut m = [0f32; 16];
        for (r, axis) in self.axes.iter().enumerate() {
            for c in 0..3 {
                m[c * 4 + r] = axis[c] as f32;
            }
            m[12 + r] = (axis[0] * d[0] + axis[1] * d[1] + axis[2] * d[2]) as f32;
        }
        m[15] = 1.0;
        m
    }

    /// The shaders' `Frame` block.
    pub fn block(&self) -> [f32; GLOBE_FRAME_BYTES as usize / 4] {
        let hi = self.eye.map(|v| v as f32);
        let lo: [f32; 3] = std::array::from_fn(|k| (self.eye[k] - hi[k] as f64) as f32);
        let a = self.axes.map(|v| v.map(|x| x as f32));
        let [radius, scale, gain, opacity, min_px] = self.heat;
        let quiet = if self.flags & GLOBE_QUIET != 0 { 1.0 } else { 0.0 };
        let rows: [([f32; 3], f32); 11] = [
            ([self.proj[0], self.proj[1], self.proj[2]], self.proj[3]),
            (a[0], self.haze_range),
            (a[1], self.dark),
            (a[2], quiet),
            (self.light, 0.0),
            (self.haze, 0.0),
            (hi, radius),
            (lo, scale),
            ([gain, opacity, min_px], 0.0),
            (self.sky_eye, self.sky),
            (self.press, 0.0),
        ];
        let mut out = [0f32; GLOBE_FRAME_BYTES as usize / 4];
        for (o, (v, w)) in out.chunks_exact_mut(4).zip(rows) {
            o[..3].copy_from_slice(&v);
            o[3] = w;
        }
        out
    }

    /// The viewport within a picture of `out` pixels: x, y, width, height; none when nothing of it shows.
    fn view(&self, out: (u32, u32)) -> Option<[f32; 4]> {
        let [x, y, w, h] = self.rect;
        (x < out.0 as f32 && y < out.1 as f32 && x + w > 0.0 && y + h > 0.0).then_some([x, y, w, h])
    }

    /// The part of the picture it may touch.
    fn scissor(&self, out: (u32, u32)) -> [u32; 4] {
        let [x, y, w, h] = self.rect;
        let x0 = x.max(0.0) as u32;
        let y0 = y.max(0.0) as u32;
        let x1 = ((x + w).ceil().max(0.0) as u32).min(out.0);
        let y1 = ((y + h).ceil().max(0.0) as u32).min(out.1);
        [x0.min(x1), y0.min(y1), x1.saturating_sub(x0), y1.saturating_sub(y0)]
    }
}

// ---- the messages

/// A tile as the page sends it.
#[derive(Clone, Debug, Default)]
pub struct TileMsg {
    pub id: u32,
    pub centre: [f64; 3],
    pub verts: usize,
    /// Index counts: ground, water, what stands on it.
    pub parts: [u32; 3],
    /// Six floats a vertex, three a colour, two a picture coordinate (or none).
    pub vertices: Vec<f32>,
    pub colours: Vec<f32>,
    pub uvs: Vec<f32>,
    pub indices: Vec<u32>,
    /// Width, height, RGBA.
    pub image: Option<(u32, u32, Vec<u8>)>,
}

#[derive(Clone, Debug)]
pub enum Message {
    Tile(Box<TileMsg>),
    /// Points, slices.
    Heat(u32, u32),
    /// Seven floats a point.
    HeatSlice(u32, Vec<f32>),
    Weights(u32),
    WeightSlice(u32, Vec<f32>),
    Clear,
}

pub fn read_message(b: &[u8]) -> Result<Message> {
    if b.len() < 4 || b.len() % 4 != 0 {
        bail!("globe: a message of {} bytes", b.len());
    }
    let w: Vec<u32> = b.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let floats = |s: &[u32]| s.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
    let at = |i: usize| w.get(i).copied().context("globe: a message that ends early");
    Ok(match w[0] {
        GLOBE_MSG_TILE => {
            let mut s = Words { w: &w, at: 0 };
            let head = s.slice(10)?;
            let (id, flags, verts) = (head[1], head[2], head[3] as usize);
            let parts = [head[4], head[5], head[6]];
            let (iw, ih) = (head[7], head[8]);
            let centre = s.f64s::<3>()?;
            s.at = GLOBE_TILE_HEAD as usize;
            let vertices = floats(s.slice(verts.saturating_mul(6))?);
            let colours = floats(s.slice(verts.saturating_mul(3))?);
            let uvs = if flags & GLOBE_TILE_UVS != 0 { floats(s.slice(verts.saturating_mul(2))?) } else { Vec::new() };
            let indices = s.slice(parts.iter().map(|n| *n as usize).sum())?.to_vec();
            if let Some(i) = indices.iter().find(|i| **i as usize >= verts) {
                bail!("globe: tile {id} names vertex {i} of {verts}");
            }
            let image = if flags & GLOBE_TILE_IMAGE != 0 && iw > 0 && ih > 0 {
                let px = s.slice((iw as usize).saturating_mul(ih as usize))?;
                Some((iw, ih, px.iter().flat_map(|p| p.to_le_bytes()).collect()))
            } else {
                None
            };
            Message::Tile(Box::new(TileMsg { id, centre, verts, parts, vertices, colours, uvs, indices, image }))
        }
        GLOBE_MSG_HEAT => Message::Heat(at(1)?, at(2)?),
        GLOBE_MSG_HEAT_SLICE => Message::HeatSlice(at(1)?, floats(&w[2..])),
        GLOBE_MSG_WEIGHTS => Message::Weights(at(1)?),
        GLOBE_MSG_WEIGHT_SLICE => Message::WeightSlice(at(1)?, floats(&w[2..])),
        GLOBE_MSG_CLEAR => Message::Clear,
        k => bail!("globe: message {k}"),
    })
}

/// A tile's vertices squeezed to `VERTEX_BYTES` each, and its indices in 16 bits where they fit
/// (then `true`): less than half of what the page holds.
pub fn pack_tile(t: &TileMsg) -> (Vec<u8>, Vec<u8>, bool) {
    let snorm = |v: f32| (v.clamp(-1.0, 1.0) * 32767.0).round() as i16;
    let unorm = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    let mut v = Vec::with_capacity(t.verts * VERTEX_BYTES);
    for i in 0..t.verts {
        for k in 0..3 {
            v.extend_from_slice(&t.vertices[i * 6 + k].to_le_bytes());
        }
        for k in 0..3 {
            v.extend_from_slice(&snorm(t.vertices[i * 6 + 3 + k]).to_le_bytes());
        }
        v.extend_from_slice(&0i16.to_le_bytes());
        for k in 0..3 {
            v.push(unorm(t.colours[i * 3 + k]));
        }
        v.push(255);
        for k in 0..2 {
            v.extend_from_slice(&t.uvs.get(i * 2 + k).copied().unwrap_or(-1.0).to_le_bytes());
        }
    }
    let short = t.verts <= 1 << 16;
    let mut i = Vec::with_capacity(t.indices.len() * if short { 2 } else { 4 } + 2);
    for x in &t.indices {
        if short {
            i.extend_from_slice(&(*x as u16).to_le_bytes());
        } else {
            i.extend_from_slice(&x.to_le_bytes());
        }
    }
    (v, i, short)
}

// ---- on the card

struct Tile {
    centre: [f64; 3],
    vertices: wgpu::Buffer,
    indices: wgpu::Buffer,
    short: bool,
    parts: [u32; 3],
    /// The picture's bind group; none: the blank one.
    picture: Option<wgpu::BindGroup>,
    bytes: u64,
}

struct Slice {
    points: wgpu::Buffer,
    count: u32,
}

/// The heat being sent and the heat shown: a new one is shown once all of it is there.
#[derive(Default)]
struct Heat {
    slices: Vec<Option<Slice>>,
    weights: Vec<Option<wgpu::Buffer>>,
}

enum Ready {
    Tile(u32, Tile),
    Heat(usize),
    HeatSlice(usize, Slice),
    Weights(usize),
    WeightSlice(usize, wgpu::Buffer),
    Clear,
    /// A message that did not read.
    Bad,
}

struct Maker {
    send: mpsc::Sender<Vec<u8>>,
    ready: mpsc::Receiver<Ready>,
    /// Messages sent and not yet taken in.
    out: usize,
}

pub struct Globe {
    tile_pipe: [wgpu::RenderPipeline; 2],
    heat_pipe: wgpu::RenderPipeline,
    show_pipe: wgpu::RenderPipeline,
    sky_pipe: wgpu::RenderPipeline,
    picture_layout: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
    blank: wgpu::BindGroup,
    frame_buf: wgpu::Buffer,
    draw_buf: wgpu::Buffer,
    draw_room: u64,
    draw_step: u64,
    sky_group: wgpu::BindGroup,
    heat_group: wgpu::BindGroup,
    show_group: wgpu::BindGroup,
    tile_group: wgpu::BindGroup,
    depth: Option<(wgpu::TextureView, (u32, u32))>,
    sums: Option<(wgpu::TextureView, wgpu::BindGroup, (u32, u32))>,
    tiles: HashMap<u32, Tile>,
    heat: Heat,
    next_heat: Option<Heat>,
    next_weights: Option<Vec<Option<wgpu::Buffer>>>,
    maker: Option<Maker>,
    /// Tiles let go before they were ready: dropped as they come in.
    unwanted: std::collections::HashSet<u32>,
    /// The last frame asked for, drawn again when only the window changed.
    pub last: Option<GlobeFrame>,
    /// The globe is what the window shows (a frame of it came after the last of the level's scene).
    pub showing: bool,
    /// Tiles the last frame named that were not there yet.
    pub missing: usize,
    pub bytes: u64,
}

fn blend(src: wgpu::BlendFactor, dst: wgpu::BlendFactor) -> wgpu::BlendState {
    let c = wgpu::BlendComponent { src_factor: src, dst_factor: dst, operation: wgpu::BlendOperation::Add };
    // The window's own alpha stays whole.
    wgpu::BlendState { color: c, alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Zero, dst_factor: wgpu::BlendFactor::One, operation: wgpu::BlendOperation::Add } }
}

struct Pipe<'a> {
    label: &'a str,
    shader: &'a str,
    entries: [&'a str; 2],
    layout: &'a wgpu::PipelineLayout,
    buffers: &'a [Option<wgpu::VertexBufferLayout<'a>>],
    format: wgpu::TextureFormat,
    blend: Option<wgpu::BlendState>,
    depth: Option<wgpu::DepthStencilState>,
    primitive: wgpu::PrimitiveState,
}

fn pipe(device: &wgpu::Device, p: Pipe<'_>) -> wgpu::RenderPipeline {
    let m = module(device, p.label, p.shader);
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(p.label),
        layout: Some(p.layout),
        vertex: wgpu::VertexState { module: &m, entry_point: Some(p.entries[0]), buffers: p.buffers, compilation_options: Default::default() },
        fragment: Some(wgpu::FragmentState {
            module: &m,
            entry_point: Some(p.entries[1]),
            targets: &[Some(wgpu::ColorTargetState { format: p.format, blend: p.blend, write_mask: wgpu::ColorWrites::ALL })],
            compilation_options: Default::default(),
        }),
        primitive: p.primitive,
        depth_stencil: p.depth,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

fn picture(device: &wgpu::Device, queue: &wgpu::Queue, layout: &wgpu::BindGroupLayout, sampler: &wgpu::Sampler, w: u32, h: u32, rgba: &[u8]) -> wgpu::BindGroup {
    let size = wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 };
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("globe picture"),
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(tex.as_image_copy(), rgba, wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(w * 4), rows_per_image: Some(h) }, size);
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("globe picture"),
        layout,
        entries: &[
            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&tex.create_view(&Default::default())) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(sampler) },
        ],
    })
}

fn uniform(device: &wgpu::Device, label: &str, size: u64) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false })
}

impl Globe {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, out_format: wgpu::TextureFormat) -> Globe {
        let block = |binding: u32, bytes: u32, moves: bool| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
            ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: moves, min_binding_size: std::num::NonZeroU64::new(bytes as u64) },
            count: None,
        };
        let texture = |filterable: bool| wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
            count: None,
        };
        let layout = |label: &str, entries: &[wgpu::BindGroupLayoutEntry]| device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some(label), entries });
        let frame_layout = layout("globe frame", &[block(0, GLOBE_FRAME_BYTES, false)]);
        let tile_layout = layout("globe tile", &[block(0, GLOBE_FRAME_BYTES, false), block(1, GLOBE_DRAW_BYTES, true)]);
        let sampling = wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None };
        let picture_layout = layout("globe picture", &[texture(true), sampling]);
        let sums_layout = layout("globe sums", &[texture(false)]);
        let joined = |label: &str, groups: &[Option<&wgpu::BindGroupLayout>]| device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some(label), bind_group_layouts: groups, immediate_size: 0 });
        let tile_joined = joined("globe tile", &[Some(&tile_layout), Some(&picture_layout)]);
        let frame_joined = joined("globe frame", &[Some(&frame_layout)]);
        let show_joined = joined("globe show", &[Some(&frame_layout), Some(&sums_layout)]);

        const VERTEX: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Snorm16x4, 2 => Unorm8x4, 3 => Float32x2];
        const POINT: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3];
        const WEIGHT: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![2 => Float32];
        let vertex = [Some(wgpu::VertexBufferLayout { array_stride: VERTEX_BYTES as u64, step_mode: wgpu::VertexStepMode::Vertex, attributes: &VERTEX })];
        let point = [
            Some(wgpu::VertexBufferLayout { array_stride: 24, step_mode: wgpu::VertexStepMode::Instance, attributes: &POINT }),
            Some(wgpu::VertexBufferLayout { array_stride: 4, step_mode: wgpu::VertexStepMode::Instance, attributes: &WEIGHT }),
        ];
        let depth = |write: bool, compare: wgpu::CompareFunction| Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(write), depth_compare: Some(compare), stencil: Default::default(), bias: Default::default() });
        // Ground and water face up; buildings' walls are wound by their outline and drawn both sides.
        let tile = |label: &str, cull: Option<wgpu::Face>| {
            pipe(device, Pipe {
                label,
                shader: W_TILE,
                entries: ["vsTile", "fsTile"],
                layout: &tile_joined,
                buffers: &vertex,
                format: out_format,
                blend: None,
                depth: depth(true, wgpu::CompareFunction::GreaterEqual),
                primitive: wgpu::PrimitiveState { cull_mode: cull, ..Default::default() },
            })
        };
        let tile_pipe = [tile("globe ground", Some(wgpu::Face::Back)), tile("globe buildings", None)];
        let sky_pipe = pipe(device, Pipe {
            label: "globe sky",
            shader: W_SKY,
            entries: ["vsSky", "fsSky"],
            layout: &frame_joined,
            buffers: &[],
            format: out_format,
            blend: Some(blend(wgpu::BlendFactor::One, wgpu::BlendFactor::One)),
            depth: depth(false, wgpu::CompareFunction::Always),
            primitive: Default::default(),
        });
        let heat_pipe = pipe(device, Pipe {
            label: "globe heat",
            shader: W_HEAT,
            entries: ["vsHeat", "fsHeat"],
            layout: &frame_joined,
            buffers: &point,
            format: SUMS_FORMAT,
            blend: Some(crate::renderer::ADD),
            depth: None,
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleStrip, ..Default::default() },
        });
        let show_pipe = pipe(device, Pipe {
            label: "globe heat over the earth",
            shader: W_SHOW,
            entries: ["vsShow", "fsShow"],
            layout: &show_joined,
            buffers: &[],
            format: out_format,
            blend: Some(blend(wgpu::BlendFactor::SrcAlpha, wgpu::BlendFactor::OneMinusSrcAlpha)),
            depth: None,
            primitive: Default::default(),
        });

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor { label: Some("globe picture"), mag_filter: wgpu::FilterMode::Linear, min_filter: wgpu::FilterMode::Linear, ..Default::default() });
        let blank = picture(device, queue, &picture_layout, &sampler, 1, 1, &[255; 4]);
        let frame_buf = uniform(device, "globe frame", GLOBE_FRAME_BYTES as u64);
        let draw_step = (GLOBE_DRAW_BYTES as u64).next_multiple_of(device.limits().min_uniform_buffer_offset_alignment as u64);
        let draw_room = 256;
        let draw_buf = uniform(device, "globe draws", draw_room * draw_step);
        let frame_group = |label: &str| {
            device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some(label), layout: &frame_layout, entries: &[wgpu::BindGroupEntry { binding: 0, resource: frame_buf.as_entire_binding() }] })
        };
        let tile_group = tile_group(device, &tile_pipe[0], &frame_buf, &draw_buf);
        Globe {
            sky_group: frame_group("globe sky"),
            heat_group: frame_group("globe heat"),
            show_group: frame_group("globe show"),
            tile_group,
            tile_pipe,
            heat_pipe,
            show_pipe,
            sky_pipe,
            picture_layout,
            sampler,
            blank,
            frame_buf,
            draw_buf,
            draw_room,
            draw_step,
            depth: None,
            sums: None,
            tiles: HashMap::new(),
            heat: Heat::default(),
            next_heat: None,
            next_weights: None,
            maker: None,
            unwanted: Default::default(),
            last: None,
            showing: false,
            missing: 0,
            bytes: 0,
        }
    }

    /// A message from the page: made ready on the globe's own thread, taken in by a later `take_ready`.
    pub fn message(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, bytes: Vec<u8>, wake: impl Fn() + Send + 'static) {
        let maker = self.maker.get_or_insert_with(|| {
            let (send, take) = mpsc::channel::<Vec<u8>>();
            let (done, ready) = mpsc::channel();
            let (device, queue, layout, sampler) = (device.clone(), queue.clone(), self.picture_layout.clone(), self.sampler.clone());
            let _ = std::thread::Builder::new().name("viewport globe".into()).spawn(move || {
                for b in take {
                    let r = read_message(&b).and_then(|m| make(&device, &queue, &layout, &sampler, m)).unwrap_or_else(|e| {
                        crate::report_error("viewport: a globe message did not read", &format!("{e:#}"));
                        Ready::Bad
                    });
                    drop(b);
                    if done.send(r).is_err() {
                        return;
                    }
                    wake();
                }
            });
            Maker { send, ready, out: 0 }
        });
        if maker.send.send(bytes).is_ok() {
            maker.out += 1;
        }
    }

    /// Messages on their way through the globe's thread.
    pub fn waiting(&self) -> usize {
        self.maker.as_ref().map_or(0, |m| m.out)
    }

    /// Takes in what the globe's thread made; true when the picture changes by it.
    pub fn take_ready(&mut self) -> bool {
        let Some(m) = self.maker.as_mut() else { return false };
        let list: Vec<Ready> = m.ready.try_iter().collect();
        m.out = m.out.saturating_sub(list.len());
        let any = !list.is_empty();
        for r in list {
            self.take(r);
        }
        any
    }

    fn take(&mut self, r: Ready) {
        match r {
            Ready::Tile(id, t) => {
                if self.unwanted.remove(&id) {
                    return;
                }
                self.bytes += t.bytes;
                if let Some(old) = self.tiles.insert(id, t) {
                    self.bytes -= old.bytes;
                }
            }
            Ready::Heat(n) => {
                self.next_weights = None;
                self.next_heat = Some(Heat { slices: (0..n).map(|_| None).collect(), weights: Vec::new() });
            }
            Ready::HeatSlice(i, s) => {
                if let Some(slot) = self.next_heat.as_mut().and_then(|h| h.slices.get_mut(i)) {
                    *slot = Some(s);
                }
            }
            Ready::Weights(n) => self.next_weights = Some((0..n).map(|_| None).collect()),
            Ready::WeightSlice(i, b) => {
                if let Some(slot) = self.next_weights.as_mut().and_then(|w| w.get_mut(i)) {
                    *slot = Some(b);
                }
            }
            Ready::Clear => {
                self.tiles.clear();
                self.unwanted.clear();
                self.heat = Heat::default();
                self.next_heat = None;
                self.next_weights = None;
                self.last = None;
                self.showing = false;
                self.bytes = 0;
                self.depth = None;
                self.sums = None;
            }
            Ready::Bad => {}
        }
        if self.next_heat.as_ref().is_some_and(|h| h.slices.iter().all(Option::is_some)) {
            self.heat = self.next_heat.take().unwrap();
        }
        // Weights for as many slices as there are points in, whole; none: the points' own.
        if self.next_heat.is_none() && self.next_weights.as_ref().is_some_and(|w| w.iter().all(Option::is_some) && (w.is_empty() || w.len() == self.heat.slices.len())) {
            self.heat.weights = self.next_weights.take().unwrap();
        }
    }

    /// The tiles it holds.
    pub fn tiles(&self) -> usize {
        self.tiles.len()
    }

    /// The heat's points shown.
    pub fn points(&self) -> u64 {
        self.heat.slices.iter().flatten().map(|s| s.count as u64).sum()
    }

    /// What the page's counters show (`viewport_status`).
    pub fn json(&self) -> String {
        format!("{{\"showing\":{},\"tiles\":{},\"missing\":{},\"points\":{},\"waiting\":{},\"bytes\":{}}}", self.showing, self.tiles(), self.missing, self.points(), self.waiting(), self.bytes)
    }

    /// Lets go what the page let go. A packet not drawn (one behind it is) has it done all the same.
    pub fn absorb(&mut self, f: &GlobeFrame) {
        for id in &f.gone {
            match self.tiles.remove(id) {
                Some(t) => self.bytes -= t.bytes,
                // Its message is still on its way (it goes another way than the frames).
                None => {
                    self.unwanted.insert(*id);
                }
            }
        }
    }

    /// The page's frame into `out` (a picture of `size` pixels).
    pub fn draw(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, encoder: &mut wgpu::CommandEncoder, out: &wgpu::TextureView, size: (u32, u32), f: &GlobeFrame) {
        let clear = |label: &str, encoder: &mut wgpu::CommandEncoder| {
            let _ = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some(label),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment { view: out, resolve_target: None, depth_slice: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(SPACE), store: wgpu::StoreOp::Store } })],
                ..Default::default()
            });
        };
        let Some(view) = f.view(size) else { return clear("globe off the window", encoder) };
        let cut = f.scissor(size);
        if cut[2] == 0 || cut[3] == 0 {
            return clear("globe off the window", encoder);
        }
        if self.depth.as_ref().is_none_or(|d| d.1 != size) {
            let (_, v) = crate::renderer::tex2d(device, "globe depth", size.0, size.1, DEPTH_FORMAT, wgpu::TextureUsages::RENDER_ATTACHMENT);
            self.depth = Some((v, size));
        }
        queue.write_buffer(&self.frame_buf, 0, bytemuck::cast_slice(&f.block()));

        // Each draw's block: a tile's matrix once a kind of ground.
        struct Draw {
            tile: u32,
            first: u32,
            count: u32,
            both: bool,
        }
        let mut draws = Vec::with_capacity(f.tiles.len() * 2);
        let mut blocks: Vec<u8> = Vec::with_capacity(f.tiles.len() * 2 * self.draw_step as usize);
        self.missing = 0;
        for (nth, id) in f.tiles.iter().enumerate() {
            let Some(t) = self.tiles.get(id) else {
                self.missing += 1;
                continue;
            };
            let mv = f.model_view(t.centre);
            let mut first = 0;
            for (part, count) in t.parts.iter().enumerate() {
                if *count > 0 {
                    // The ball under the tiles comes first and is a kind of its own.
                    let kind = if nth == 0 { GLOBE_KIND_BASE } else { [GLOBE_KIND_GROUND, GLOBE_KIND_WATER, GLOBE_KIND_STRUCTURE][part] };
                    let at = blocks.len();
                    blocks.extend_from_slice(bytemuck::cast_slice(&mv));
                    blocks.extend_from_slice(bytemuck::cast_slice(&[kind, if t.picture.is_some() { 1.0 } else { 0.0 }, 0.0, 0.0f32]));
                    blocks.resize(at + self.draw_step as usize, 0);
                    draws.push(Draw { tile: *id, first, count: *count, both: part == 2 });
                }
                first += count;
            }
        }
        if draws.len() as u64 > self.draw_room {
            self.draw_room = (draws.len() as u64).next_power_of_two();
            self.draw_buf = uniform(device, "globe draws", self.draw_room * self.draw_step);
            self.tile_group = tile_group(device, &self.tile_pipe[0], &self.frame_buf, &self.draw_buf);
        }
        if !blocks.is_empty() {
            queue.write_buffer(&self.draw_buf, 0, &blocks);
        }
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("globe"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment { view: out, resolve_target: None, depth_slice: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(SPACE), store: wgpu::StoreOp::Store } })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &self.depth.as_ref().unwrap().0,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });
            pass.set_viewport(view[0], view[1], view[2], view[3], 0.0, 1.0);
            pass.set_scissor_rect(cut[0], cut[1], cut[2], cut[3]);
            if f.flags & GLOBE_SKY != 0 {
                pass.set_pipeline(&self.sky_pipe);
                pass.set_bind_group(0, &self.sky_group, &[]);
                pass.draw(0..3, 0..1);
            }
            let mut both = None;
            for (i, d) in draws.iter().enumerate() {
                let t = &self.tiles[&d.tile];
                if both != Some(d.both) {
                    both = Some(d.both);
                    pass.set_pipeline(&self.tile_pipe[d.both as usize]);
                }
                pass.set_bind_group(0, &self.tile_group, &[(i as u64 * self.draw_step) as u32]);
                pass.set_bind_group(1, t.picture.as_ref().unwrap_or(&self.blank), &[]);
                pass.set_vertex_buffer(0, t.vertices.slice(..));
                pass.set_index_buffer(t.indices.slice(..), if t.short { wgpu::IndexFormat::Uint16 } else { wgpu::IndexFormat::Uint32 });
                pass.draw_indexed(d.first..d.first + d.count, 0, 0..1);
            }
        }
        if f.flags & GLOBE_HEAT != 0 && self.points() > 0 {
            self.draw_heat(device, encoder, out, size, view, cut);
        }
    }

    fn draw_heat(&mut self, device: &wgpu::Device, encoder: &mut wgpu::CommandEncoder, out: &wgpu::TextureView, size: (u32, u32), view: [f32; 4], cut: [u32; 4]) {
        if self.sums.as_ref().is_none_or(|s| s.2 != size) {
            let (_, v) = crate::renderer::tex2d(device, "globe heat sums", size.0, size.1, SUMS_FORMAT, wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING);
            let g = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("globe sums"),
                layout: &self.show_pipe.get_bind_group_layout(1),
                entries: &[wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&v) }],
            });
            self.sums = Some((v, g, size));
        }
        let (sums, group, _) = self.sums.as_ref().unwrap();
        let target = |view, load| wgpu::RenderPassColorAttachment { view, resolve_target: None, depth_slice: None, ops: wgpu::Operations { load, store: wgpu::StoreOp::Store } };
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor { label: Some("globe heat"), color_attachments: &[Some(target(sums, wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT)))], ..Default::default() });
            pass.set_viewport(view[0], view[1], view[2], view[3], 0.0, 1.0);
            pass.set_scissor_rect(cut[0], cut[1], cut[2], cut[3]);
            pass.set_pipeline(&self.heat_pipe);
            pass.set_bind_group(0, &self.heat_group, &[]);
            for (i, s) in self.heat.slices.iter().enumerate() {
                let Some(s) = s else { continue };
                let own = s.count as u64 * 24;
                pass.set_vertex_buffer(0, s.points.slice(..own));
                match self.heat.weights.get(i) {
                    Some(Some(w)) => pass.set_vertex_buffer(1, w.slice(..)),
                    _ => pass.set_vertex_buffer(1, s.points.slice(own..)),
                }
                pass.draw(0..4, 0..s.count);
            }
        }
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor { label: Some("globe heat over the earth"), color_attachments: &[Some(target(out, wgpu::LoadOp::Load))], ..Default::default() });
        pass.set_viewport(view[0], view[1], view[2], view[3], 0.0, 1.0);
        pass.set_scissor_rect(cut[0], cut[1], cut[2], cut[3]);
        pass.set_pipeline(&self.show_pipe);
        pass.set_bind_group(0, &self.show_group, &[]);
        pass.set_bind_group(1, group, &[]);
        pass.draw(0..3, 0..1);
    }
}

fn tile_group(device: &wgpu::Device, pipe: &wgpu::RenderPipeline, frame: &wgpu::Buffer, draws: &wgpu::Buffer) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("globe tile"),
        layout: &pipe.get_bind_group_layout(0),
        entries: &[
            wgpu::BindGroupEntry { binding: 0, resource: frame.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: draws, offset: 0, size: std::num::NonZeroU64::new(GLOBE_DRAW_BYTES as u64) }) },
        ],
    })
}

/// A message made into what the card draws, on the globe's own thread.
fn make(device: &wgpu::Device, queue: &wgpu::Queue, layout: &wgpu::BindGroupLayout, sampler: &wgpu::Sampler, m: Message) -> Result<Ready> {
    let buffer = |label: &str, bytes: &[u8], usage: wgpu::BufferUsages| -> Result<wgpu::Buffer> {
        if !crate::buffer_fits(device, label, bytes.len() as u64, false) {
            bail!("{label}: {} bytes are past the card's limit", bytes.len());
        }
        Ok(crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some(label), contents: bytes, usage }))
    };
    Ok(match m {
        Message::Tile(t) => {
            let (v, i, short) = pack_tile(&t);
            let max = device.limits().max_texture_dimension_2d;
            let image = t.image.as_ref().filter(|p| p.0 <= max && p.1 <= max);
            let bytes = (v.len() + i.len() + image.map_or(0, |p| p.2.len())) as u64;
            Ready::Tile(
                t.id,
                Tile {
                    centre: t.centre,
                    vertices: buffer("globe tile", &v, wgpu::BufferUsages::VERTEX)?,
                    indices: buffer("globe tile's triangles", &i, wgpu::BufferUsages::INDEX)?,
                    short,
                    parts: t.parts,
                    picture: image.map(|(w, h, px)| picture(device, queue, layout, sampler, *w, *h, px)),
                    bytes,
                },
            )
        }
        Message::Heat(_, n) => Ready::Heat(n as usize),
        Message::HeatSlice(i, p) => {
            // The places first, then the weights: other weights can take their place alone.
            let n = p.len() / 7;
            let mut b = Vec::with_capacity(n * 28);
            for v in p.chunks_exact(7) {
                b.extend_from_slice(bytemuck::cast_slice(&v[..6]));
            }
            for v in p.chunks_exact(7) {
                b.extend_from_slice(&v[6].to_le_bytes());
            }
            Ready::HeatSlice(i as usize, Slice { points: buffer("globe heat points", &b, wgpu::BufferUsages::VERTEX)?, count: n as u32 })
        }
        Message::Weights(n) => Ready::Weights(n as usize),
        Message::WeightSlice(i, w) => Ready::WeightSlice(i as usize, buffer("globe heat weights", bytemuck::cast_slice(&w), wgpu::BufferUsages::VERTEX)?),
        Message::Clear => Ready::Clear,
    })
}
