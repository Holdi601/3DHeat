//! The box replay's figures and cubes, as the WebGPU renderer draws them in its scene pass
//! (src/render/webgpu/figures.ts, `drawScene`): each figure mesh sent once by the page a slice
//! at a time (`viewport_mesh`) and kept by its id, each frame's instances in the packet, one
//! instanced draw a mesh - the solid parts writing depth, the see-through parts (propeller
//! discs, canopies) after everything solid without it. The cubes and their look lines are the
//! plain box replay's (`CUBE_WGSL`, `LOOK_WGSL`). Same WGSL as the page (`wgsl/figure.wgsl`,
//! `cube.wgsl`, `look.wgsl`), same blending, same reverse-Z depth test. A pack model's mesh
//! drawn big on screen comes with its atlas (`figure_skin.wgsl`, `render/figureSkins.ts`): the
//! page writes it a slice a frame, and the mesh draws with it once it is whole here.

use std::collections::HashMap;

use wgpu::util::DeviceExt;

use crate::generated::*;
use crate::packet::{KeyedArray, Packet, PointPart, Top};
use crate::renderer::{DEPTH_FORMAT, SCENE_FORMAT};

const W_FIGURE: &str = include_str!("../wgsl/figure.wgsl");
/// The figures drawn with a pack model's atlas (`figureWgsl(true)`), the atlas in group 1.
const W_FIGURE_SKIN: &str = include_str!("../wgsl/figure_skin.wgsl");
/// The same with surface maps (`figureWgsl(true, true)`): the surface atlas at binding 2 of group 1.
const W_FIGURE_SKIN_SURFACE: &str = include_str!("../wgsl/figure_skin_surface.wgsl");
/// The same three for the GPU tracks' figures whose turrets each turn by their own rows (`tracks.rs`).
const W_FIGURE_GUNS: [&str; 3] = [include_str!("../wgsl/figure_guns.wgsl"), include_str!("../wgsl/figure_skin_guns.wgsl"), include_str!("../wgsl/figure_skin_surface_guns.wgsl")];
/// `viewport_mesh` headers that are not a mesh's slice: a slice of an atlas (`[SKIN_SLICE, skin,
/// w, h, levels | base << 8, level, y, rows]`, then the rows; `w` 0 lets the atlas go; `base` not
/// 0: it is the surface atlas of atlas `base`), and which atlas a mesh draws with (`[MESH_SKIN,
/// mesh, skin, 0]`, skin 0 none). See `nativeRenderer.ts`.
const SKIN_SLICE: u32 = 0xFFFF_FFFE;
const MESH_SKIN: u32 = 0xFFFF_FFFD;
/// And rows of the poses of figures moved by their own clips (`[POSE_SLICE, y, rows, 0]`, then half
/// floats, four a texel; `figures/poseStore.ts`).
const POSE_SLICE: u32 = 0xFFFF_FFFC;
/// The pose texture's size (`POSE_TEXELS`, `POSE_ROWS`), made when the first rows come. It grows as the page's store
/// does (`PoseStore`, by the card's room), to the card's longest texture side: a slice past its rows makes a taller one
/// beside it, copies the rows over on the card and takes its place (`pose_slice`).
const POSE_TEXELS: u32 = 512 * 3;
const POSE_ROWS: u32 = 1024;

/// The pose texture's rows for a slice ending at `end`: the next power of two (as the store doubles), at least
/// `POSE_ROWS`, at most `max` (the card's longest side).
fn pose_height(end: u32, max: u32) -> u32 {
    end.checked_next_power_of_two().unwrap_or(max).max(POSE_ROWS).min(max)
}

fn pose_texture(device: &wgpu::Device, width: u32, height: u32) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("figure poses"),
        size: wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba16Float,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    })
}

/// The rows a slice of poses names, if it holds them all within `max` rows (the card's longest texture side).
fn pose_rows(y: u32, rows: u32, bytes: usize, max: u32) -> Option<std::ops::Range<u32>> {
    let end = y.checked_add(rows)?;
    (rows > 0 && end <= max && bytes as u64 == rows as u64 * POSE_TEXELS as u64 * 8).then_some(y..end)
}
const W_CUBE: &str = include_str!("../wgsl/cube.wgsl");
const W_LOOK: &str = include_str!("../wgsl/look.wgsl");
const W_LINE: &str = include_str!("../wgsl/line.wgsl");
const W_PEOPLE: &str = include_str!("../wgsl/people.wgsl");
const W_SYMBOL: &str = include_str!("../wgsl/symbol.wgsl");

/// Bytes of the scene uniforms each draw reads (`SCENE_UNIFORM_BYTES`).
pub const SCENE_UNIFORM_BYTES: u64 = 64 + 16 * 11;

struct FigureMesh {
    buf: wgpu::Buffer,
    count: u32,
    total: u64,
    received: u64,
    /// Whether any vertex is see-through (alpha under `SEE_THROUGH_BELOW`).
    see: bool,
}

/// A pack model's atlas (`figures/skinLayout.ts`), RGBA8 or BC7 with its mip levels, written a slice at a
/// time by the page; drawn with once every byte has come.
struct SkinTex {
    tex: wgpu::Texture,
    view: wgpu::TextureView,
    group: wgpu::BindGroup,
    /// A surface atlas: the atlas it belongs to. An atlas: its surface atlas and the bind group of both.
    base: u32,
    surface: Option<(u32, wgpu::BindGroup)>,
    w: u32,
    h: u32,
    levels: u32,
    packed: bool,
    total: u64,
    received: u64,
}

/// The bit of an atlas header's levels word that says its bytes are BC7 blocks (`figures/bc7.ts`); levels need four.
const SKIN_PACKED: u32 = 0x80;

/// Bytes of `rows` rows of one level `w` wide: RGBA8, or BC7 blocks of 4 x 4 pixels, 16 bytes each.
fn level_bytes(w: u32, rows: u32, packed: bool) -> u64 {
    if packed {
        w.div_ceil(4) as u64 * rows.div_ceil(4) as u64 * 16
    } else {
        w as u64 * rows as u64 * 4
    }
}

/// Bytes of an atlas `w` x `h` with `levels` mip levels.
fn skin_bytes(w: u32, h: u32, levels: u32, packed: bool) -> u64 {
    (0..levels).map(|l| level_bytes((w >> l).max(1), (h >> l).max(1), packed)).sum()
}

/// Per-frame vertex data (instances, cubes), written in one go before the submit.
struct VertexRing {
    buf: wgpu::Buffer,
    data: Vec<u8>,
}

/// What one packet draws: the offsets its instances and cubes landed at.
/// The vertices a batch draws of a mesh of `count`: its part (`first`, `verts`), or all of it (`packet::WHOLE`).
pub fn part_range(count: u32, first: u32, verts: u32) -> std::ops::Range<u32> {
    if verts == crate::packet::WHOLE {
        return 0..count;
    }
    let a = first.min(count);
    a..a.saturating_add(verts).min(count)
}

#[derive(Default)]
pub struct FigureFrame {
    /// Per drawn batch: mesh id, instance count, byte offset of its instances, the atlas it draws
    /// with in place of the mesh's (one of its model's looks; 0 the mesh's own), and the part of the mesh drawn
    /// (first vertex, vertex count; `packet::WHOLE`: all of it).
    batches: Vec<(u32, u32, u64, u32, u32, u32)>,
    cubes: Option<(u32, u64)>,
    /// Vertex count and byte offset of the scene's triangles, the trails and the overlay lines.
    tris: Option<(u32, u64)>,
    trails: Option<(u32, u64)>,
    overlay: Option<(u32, u64)>,
    /// Instance count and byte offset of the far-off glyphs.
    glyphs: Option<(u32, u64)>,
    /// The objectives under the units' lines (`objectivesUnder`), and whether any objective mark is drawn.
    under_lines: Option<(u32, u64)>,
    /// The scene's kept triangles and lines are drawn this frame (`take_scene_static`).
    scene_static: bool,
    /// The people behind walls: how many and where.
    people: Option<(u32, u64)>,
    objectives: bool,
}

impl FigureFrame {
    pub fn is_empty(&self) -> bool {
        self.batches.is_empty() && self.cubes.is_none() && self.tris.is_none() && self.trails.is_none() && self.overlay.is_none() && self.glyphs.is_none() && self.people.is_none() && !self.objectives && !self.scene_static
    }
}

/// The figures' pipelines with every turret's rows in group 2, solid and see-through: plain, with
/// an atlas, with its surface atlas too.
struct GunPipes {
    pipes: [[wgpu::RenderPipeline; 2]; 3],
    /// The plain ones' group 1, where the others have their atlas.
    no_atlas: wgpu::BindGroup,
}

/// Group 2 of `GunPipes`: the tracks' uniform (its playhead) and every turret's rows (`guns.ts`).
pub fn gun_layout(device: &wgpu::Device) -> wgpu::BindGroupLayout {
    let entry = |binding: u32, ty: wgpu::BufferBindingType| wgpu::BindGroupLayoutEntry {
        binding,
        visibility: wgpu::ShaderStages::VERTEX,
        ty: wgpu::BindingType::Buffer { ty, has_dynamic_offset: false, min_binding_size: None },
        count: None,
    };
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("figure guns"), entries: &[entry(0, wgpu::BufferBindingType::Uniform), entry(1, wgpu::BufferBindingType::Storage { read_only: true })] })
}

const MESH_ATTRS: [wgpu::VertexAttribute; 7] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x4, 2 => Float32x4, 3 => Float32, 8 => Float32x4, 9 => Float32x4, 10 => Float32x4];
const INST_ATTRS: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4];

/// A figure pipeline: the solid parts writing depth (`see` false), or the see-through ones.
/// `vertex`: the module with the vertex shader. Both atlas variants take the one of the plain atlas:
/// the driver layer then finds it compiled, and it is the longest shader here by far.
fn figure_pipeline(device: &wgpu::Device, layout: &wgpu::PipelineLayout, vertex: &wgpu::ShaderModule, module: &wgpu::ShaderModule, see: bool) -> wgpu::RenderPipeline {
    let constants = [("alphaPass", if see { 2.0 } else { 1.0 })];
    let options = wgpu::PipelineCompilationOptions { constants: &constants, ..Default::default() };
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(if see { "figures see-through" } else { "figures" }),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module: vertex,
            entry_point: Some("vsFigure"),
            buffers: &[
                Some(wgpu::VertexBufferLayout { array_stride: MESH_STRIDE as u64 * 4, step_mode: wgpu::VertexStepMode::Vertex, attributes: &MESH_ATTRS }),
                Some(wgpu::VertexBufferLayout { array_stride: INSTANCE_STRIDE as u64 * 4, step_mode: wgpu::VertexStepMode::Instance, attributes: &INST_ATTRS }),
            ],
            compilation_options: options.clone(),
        },
        fragment: Some(wgpu::FragmentState {
            module,
            entry_point: Some("fsFigure"),
            targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
            compilation_options: options,
        }),
        primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
        depth_stencil: depth(!see),
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

pub struct Figures {
    /// Made on a thread of their own once a store has turrets' rows (`want_guns`): compiled on the
    /// render thread they would hold a frame. Until then such turrets are drawn as built.
    guns: std::sync::Arc<std::sync::OnceLock<GunPipes>>,
    guns_wanted: bool,
    layout: wgpu::BindGroupLayout,
    /// The poses of figures moved by their own clips; one texel until the page sends any.
    poses: wgpu::Texture,
    solid: wgpu::RenderPipeline,
    see: wgpu::RenderPipeline,
    /// The same two for a mesh drawn with its atlas, and the atlas's layout and sampler.
    solid_skin: wgpu::RenderPipeline,
    see_skin: wgpu::RenderPipeline,
    /// And with its surface atlas too (normal and metal/roughness maps).
    solid_surface: wgpu::RenderPipeline,
    see_surface: wgpu::RenderPipeline,
    skin_layout: wgpu::BindGroupLayout,
    surface_layout: wgpu::BindGroupLayout,
    skin_sampler: wgpu::Sampler,
    /// The atlases by the page's id, and which one each mesh draws with.
    skins: HashMap<u32, SkinTex>,
    mesh_skin: HashMap<u32, u32>,
    /// Bytes the atlases hold on the GPU.
    pub skin_bytes: u64,
    cube: wgpu::RenderPipeline,
    look: wgpu::RenderPipeline,
    /// The raw samples' boxes and look lines (`samples.rs`).
    sample_cube: wgpu::RenderPipeline,
    sample_look: wgpu::RenderPipeline,
    pub samples: crate::samples::Samples,
    /// `LINE_WGSL` four ways (`buildLinePipeline`): the solid triangles, the see-through ones,
    /// the trails, and the overlay drawn over everything.
    tri: wgpu::RenderPipeline,
    tri_see: wgpu::RenderPipeline,
    trail: wgpu::RenderPipeline,
    overlay: wgpu::RenderPipeline,
    /// The far-off glyphs (`symbols/shaders.ts`): one quad an instance, from the atlas the page made.
    glyph: wgpu::RenderPipeline,
    glyph_layout: wgpu::BindGroupLayout,
    atlas: Option<wgpu::TextureView>,
    sampler: wgpu::Sampler,
    /// Over the finished picture, into the output (`topLines`, `topTriangles`), and the objectives'
    /// triangles under the units (no depth test, none written).
    top_line: wgpu::RenderPipeline,
    top_tri: wgpu::RenderPipeline,
    under_tri: wgpu::RenderPipeline,
    /// The people behind walls: from the page's list, and from the placed units' instances.
    people: wgpu::RenderPipeline,
    people_placed: wgpu::RenderPipeline,
    /// The kept arrays: `topStatic` (its version), `topTris`, `groundTris`.
    top_static: Option<(u32, wgpu::Buffer)>,
    /// The scene's kept triangles and lines (`Packet::scene_static`), each with its vertex count, and their version.
    scene_static: Option<(u32, [Option<(wgpu::Buffer, u32)>; 2])>,
    /// With their vertex counts: a keyed array's new points still on their way, the last one drawn.
    top_tris: Option<(wgpu::Buffer, u32)>,
    ground_tris: Option<(wgpu::Buffer, u32)>,
    /// The big kept arrays' points by key (`keptArrays.ts`): the set's vertex count and xyz so far.
    /// Let go only when the page says so (`Top::points_drop`, `points_clear`).
    positions: HashMap<u64, (u32, Vec<f32>)>,
    /// `topTris` and `groundTris` by key, waiting for their points; and what each was last made of.
    tris_want: Option<(u32, KeyedArray)>,
    ground_want: Option<(u32, KeyedArray)>,
    tris_made: Option<KeyedArray>,
    ground_made: Option<KeyedArray>,
    cube_vb: wgpu::Buffer,
    cube_ib: wgpu::Buffer,
    look_vb: wgpu::Buffer,
    meshes: HashMap<u32, FigureMesh>,
    ring: VertexRing,
    /// The objectives' lines under the units the page sent last (`Top::under_keep` draws them again).
    under_kept: Vec<f32>,
    /// Bytes the meshes hold on the GPU.
    pub bytes: u64,
}

pub(crate) fn alpha_blend() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::SrcAlpha, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
        alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
    }
}

/// Reverse-Z: nearer is larger, an equal depth passes (`GPU_DEPTH_TEST`).
pub(crate) fn depth(write: bool) -> Option<wgpu::DepthStencilState> {
    Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(write), depth_compare: Some(wgpu::CompareFunction::GreaterEqual), stencil: Default::default(), bias: Default::default() })
}

/// The cube's 24 corners (position, normal) and 36 indices (`buildCubeGeometry`).
fn cube_geometry() -> (Vec<f32>, Vec<u16>) {
    let faces: [([f32; 3], [[f32; 3]; 4]); 6] = [
        ([0.0, 0.0, 1.0], [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]]),
        ([0.0, 0.0, -1.0], [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]]),
        ([1.0, 0.0, 0.0], [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]]),
        ([-1.0, 0.0, 0.0], [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]]),
        ([0.0, 1.0, 0.0], [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]]),
        ([0.0, -1.0, 0.0], [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]]),
    ];
    let mut v = Vec::with_capacity(6 * 4 * 6);
    let mut idx = Vec::with_capacity(36);
    for (fi, (n, corners)) in faces.iter().enumerate() {
        for c in corners {
            v.extend_from_slice(c);
            v.extend_from_slice(n);
        }
        let b = (fi * 4) as u16;
        idx.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
    }
    (v, idx)
}

impl Figures {
    /// `out_format`: the window's, for what is drawn over the finished picture.
    pub fn new(device: &wgpu::Device, out_format: wgpu::TextureFormat) -> Self {
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("scene uniforms"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::VERTEX,
                    ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
                    count: None,
                },
            ],
        });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("scene uniforms"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
        let module = |label: &str, src: &str| device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(src.into()) });
        let m_fig = module("figures", W_FIGURE);
        let m_cube = module("cube", W_CUBE);
        let m_look = module("look", W_LOOK);

        let skin_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("figure atlas"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None },
            ],
        });
        let pl_skin = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("figures with atlas"), bind_group_layouts: &[Some(&layout), Some(&skin_layout)], immediate_size: 0 });
        let tex_entry = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
            count: None,
        };
        let surface_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("figure atlas with surface"),
            entries: &[tex_entry(0), wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None }, tex_entry(2)],
        });
        let pl_surface = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("figures with surface maps"), bind_group_layouts: &[Some(&layout), Some(&surface_layout)], immediate_size: 0 });
        let m_fig_skin = module("figures with atlas", W_FIGURE_SKIN);
        let m_fig_surface = module("figures with surface maps", W_FIGURE_SKIN_SURFACE);
        let solid = figure_pipeline(device, &pl, &m_fig, &m_fig, false);
        let see = figure_pipeline(device, &pl, &m_fig, &m_fig, true);
        let solid_skin = figure_pipeline(device, &pl_skin, &m_fig_skin, &m_fig_skin, false);
        let see_skin = figure_pipeline(device, &pl_skin, &m_fig_skin, &m_fig_skin, true);
        let solid_surface = figure_pipeline(device, &pl_surface, &m_fig_skin, &m_fig_surface, false);
        let see_surface = figure_pipeline(device, &pl_surface, &m_fig_skin, &m_fig_surface, true);
        // As the page's (`webgpu/figures.ts`): mip levels blended, the cells' gutters keep neighbours apart.
        let skin_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("figure atlas"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Linear,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            anisotropy_clamp: 4,
            ..Default::default()
        });

        const CUBE_VERT: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3];
        const CUBE_INST: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![2 => Float32x3, 3 => Float32x3, 4 => Float32x2];
        let cube_of = |stride: u64, attributes: &[wgpu::VertexAttribute]| device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("cube"),
            layout: Some(&pl),
            vertex: wgpu::VertexState {
                module: &m_cube,
                entry_point: Some("vsCube"),
                buffers: &[
                    Some(wgpu::VertexBufferLayout { array_stride: 24, step_mode: wgpu::VertexStepMode::Vertex, attributes: &CUBE_VERT }),
                    Some(wgpu::VertexBufferLayout { array_stride: stride, step_mode: wgpu::VertexStepMode::Instance, attributes }),
                ],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &m_cube,
                entry_point: Some("fsCube"),
                targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: depth(true),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let cube = cube_of(32, &CUBE_INST);
        // The same of the raw samples' boxes as they are kept (`samples.rs`).
        let sample_cube = cube_of(crate::samples::BOX_WORDS as u64 * 4, &wgpu::vertex_attr_array![2 => Float32x3, 3 => Unorm8x4, 4 => Float32x2]);
        const LOOK_VERT: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32];
        const LOOK_INST: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![1 => Float32x3, 2 => Float32x3, 3 => Float32x2];
        let look_of = |stride: u64, attributes: &[wgpu::VertexAttribute]| device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("look"),
            layout: Some(&pl),
            vertex: wgpu::VertexState {
                module: &m_look,
                entry_point: Some("vsLook"),
                buffers: &[
                    Some(wgpu::VertexBufferLayout { array_stride: 4, step_mode: wgpu::VertexStepMode::Vertex, attributes: &LOOK_VERT }),
                    Some(wgpu::VertexBufferLayout { array_stride: stride, step_mode: wgpu::VertexStepMode::Instance, attributes }),
                ],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &m_look,
                entry_point: Some("fsLook"),
                targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::LineList, ..Default::default() },
            depth_stencil: depth(false),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let look = look_of(32, &LOOK_INST);
        let sample_look = look_of(crate::samples::BOX_WORDS as u64 * 4, &wgpu::vertex_attr_array![1 => Float32x3, 2 => Unorm8x4, 3 => Float32x2]);
        let (cv, ci) = cube_geometry();
        let cube_vb = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some("cube verts"), contents: bytemuck::cast_slice(&cv), usage: wgpu::BufferUsages::VERTEX });
        let cube_ib = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some("cube indices"), contents: bytemuck::cast_slice(&ci), usage: wgpu::BufferUsages::INDEX });
        let look_vb = crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some("look verts"), contents: bytemuck::cast_slice(&[0f32, 1.0]), usage: wgpu::BufferUsages::VERTEX });
        let ring = VertexRing { buf: Self::ring_buffer(device, 1 << 20), data: Vec::with_capacity(1 << 20) };
        let m_line = module("line", W_LINE);
        const LINE_ATTRS: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x4];
        let line = |topology: wgpu::PrimitiveTopology, always: bool, alpha_pass: f64, format: wgpu::TextureFormat, depth: bool| {
            let tris = topology == wgpu::PrimitiveTopology::TriangleList;
            let constants = [("alphaPass", alpha_pass)];
            let options = wgpu::PipelineCompilationOptions { constants: &constants, ..Default::default() };
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("line"),
                layout: Some(&pl),
                vertex: wgpu::VertexState {
                    module: &m_line,
                    entry_point: Some("vsLine"),
                    buffers: &[Some(wgpu::VertexBufferLayout { array_stride: 28, step_mode: wgpu::VertexStepMode::Vertex, attributes: &LINE_ATTRS })],
                    compilation_options: options.clone(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: &m_line,
                    entry_point: Some("fsLine"),
                    targets: &[Some(wgpu::ColorTargetState { format, blend: Some(alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
                    compilation_options: options,
                }),
                primitive: wgpu::PrimitiveState { topology, ..Default::default() },
                depth_stencil: depth.then(|| wgpu::DepthStencilState {
                    format: DEPTH_FORMAT,
                    depth_write_enabled: Some(tris && alpha_pass > 0.5 && alpha_pass < 1.5),
                    depth_compare: Some(if always { wgpu::CompareFunction::Always } else { wgpu::CompareFunction::GreaterEqual }),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let (tl, ll, sf) = (wgpu::PrimitiveTopology::TriangleList, wgpu::PrimitiveTopology::LineList, SCENE_FORMAT);
        let tri = line(tl, false, 1.0, sf, true);
        let tri_see = line(tl, false, 2.0, sf, true);
        let trail = line(ll, false, 0.0, sf, true);
        let overlay = line(ll, true, 0.0, sf, true);
        let under_tri = line(tl, true, 0.0, sf, true);
        let m_people = module("people", W_PEOPLE);
        const PEOPLE_ATTRS: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4, 3 => Float32x4];
        let blobs = |entry: &str, stride: u32, attributes: &[wgpu::VertexAttribute]| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("people"),
                layout: Some(&pl),
                vertex: wgpu::VertexState {
                    module: &m_people,
                    entry_point: Some(entry),
                    buffers: &[Some(wgpu::VertexBufferLayout { array_stride: stride as u64 * 4, step_mode: wgpu::VertexStepMode::Instance, attributes })],
                    compilation_options: Default::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: &m_people,
                    entry_point: Some("fsPeople"),
                    targets: &[Some(wgpu::ColorTargetState { format: sf, blend: Some(alpha_blend()), write_mask: wgpu::ColorWrites::ALL })],
                    compilation_options: Default::default(),
                }),
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(false), depth_compare: Some(wgpu::CompareFunction::Always), stencil: Default::default(), bias: Default::default() }),
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let people = blobs("vsPeople", PERSON_STRIDE, &PEOPLE_ATTRS[..2]);
        let people_placed = blobs("vsPlaced", INSTANCE_STRIDE, &PEOPLE_ATTRS);
        let top_line = line(ll, false, 0.0, out_format, false);
        let top_tri = line(tl, false, 0.0, out_format, false);
        let glyph_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("glyphs"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None },
            ],
        });
        let gl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("glyphs"), bind_group_layouts: &[Some(&glyph_layout)], immediate_size: 0 });
        let m_sym = module("glyphs", W_SYMBOL);
        // SYMBOL_BLEND: premultiplied.
        let premul = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add };
        let glyph = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("glyphs"),
            layout: Some(&gl),
            vertex: wgpu::VertexState {
                module: &m_sym,
                entry_point: Some("vsGlyph"),
                buffers: &[Some(wgpu::VertexBufferLayout { array_stride: INSTANCE_STRIDE as u64 * 4, step_mode: wgpu::VertexStepMode::Instance, attributes: &INST_ATTRS })],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &m_sym,
                entry_point: Some("fsGlyph"),
                targets: &[Some(wgpu::ColorTargetState { format: SCENE_FORMAT, blend: Some(wgpu::BlendState { color: premul, alpha: premul }), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: Some(wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(false), depth_compare: Some(wgpu::CompareFunction::Always), stencil: Default::default(), bias: Default::default() }),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor { mag_filter: wgpu::FilterMode::Linear, min_filter: wgpu::FilterMode::Linear, ..Default::default() });
        Self { guns: Default::default(), guns_wanted: false, layout, poses: pose_texture(device, 1, 1), solid, see, solid_skin, see_skin, solid_surface, see_surface, skin_layout, surface_layout, skin_sampler, skins: HashMap::new(), mesh_skin: HashMap::new(), skin_bytes: 0, cube, look, sample_cube, sample_look, samples: Default::default(), tri, tri_see, trail, overlay, glyph, glyph_layout, atlas: None, sampler, top_line, top_tri, under_tri, people, people_placed, top_static: None, scene_static: None, top_tris: None, ground_tris: None, positions: HashMap::new(), tris_want: None, ground_want: None, tris_made: None, ground_made: None, cube_vb, cube_ib, look_vb, meshes: HashMap::new(), ring, under_kept: Vec::new(), bytes: 0 }
    }

    fn ring_buffer(device: &wgpu::Device, size: u64) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor { label: Some("figure instances"), size, usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false })
    }

    /// The bind group of one scene-uniform slot, for every pipeline here.
    pub fn group(&self, device: &wgpu::Device, uniforms: &wgpu::Buffer, offset: u64) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("figures"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: uniforms, offset, size: wgpu::BufferSize::new(SCENE_UNIFORM_BYTES) }),
                },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&self.poses.create_view(&Default::default())) },
            ],
        })
    }

    /// Rows of the poses, the texture made for the first of them (`POSE_SLICE`).
    fn pose_slice(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, y: u32, rows: u32, data: &[u8]) -> anyhow::Result<()> {
        let max = device.limits().max_texture_dimension_2d;
        let Some(range) = pose_rows(y, rows, data.len(), max) else { anyhow::bail!("poses: {rows} rows from {y}, {} bytes", data.len()) };
        let had = if self.poses.width() == 1 { 0 } else { self.poses.height() };
        if range.end > had {
            // Beside the old one, its rows copied over on the card (writes queued for it go first), then in its place.
            let grown = pose_texture(device, POSE_TEXELS, pose_height(range.end, max));
            if had > 0 {
                let mut enc = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("figure poses grown") });
                enc.copy_texture_to_texture(self.poses.as_image_copy(), grown.as_image_copy(), wgpu::Extent3d { width: POSE_TEXELS, height: had, depth_or_array_layers: 1 });
                queue.submit(Some(enc.finish()));
            }
            self.poses = grown;
        }
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &self.poses, mip_level: 0, origin: wgpu::Origin3d { x: 0, y, z: 0 }, aspect: wgpu::TextureAspect::All },
            data,
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(POSE_TEXELS * 8), rows_per_image: Some(rows) },
            wgpu::Extent3d { width: POSE_TEXELS, height: rows, depth_or_array_layers: 1 },
        );
        Ok(())
    }

    /// One slice of a mesh from the page: id, vertices, total bytes, offset, then the bytes. A
    /// total of 0 lets the mesh go. The mesh is drawn once all of it has come.
    pub fn mesh_slice(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, bytes: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(bytes.len() >= 16, "mesh header");
        let w = |k: usize| u32::from_le_bytes([bytes[k * 4], bytes[k * 4 + 1], bytes[k * 4 + 2], bytes[k * 4 + 3]]);
        let (id, count, total, at) = (w(0), w(1), w(2) as u64, w(3) as u64);
        if id == SKIN_SLICE {
            return self.skin_slice(device, queue, bytes);
        }
        if id == POSE_SLICE {
            return self.pose_slice(device, queue, w(1), w(2), &bytes[16..]);
        }
        if id == MESH_SKIN {
            if total == 0 {
                self.mesh_skin.remove(&count);
            } else {
                self.mesh_skin.insert(count, total as u32);
            }
            return Ok(());
        }
        let data = &bytes[16..];
        // Every mesh let go: a page starting over (its ids start over too).
        if total == 0 && id == u32::MAX {
            self.clear_meshes();
            return Ok(());
        }
        if total == 0 {
            if let Some(m) = self.meshes.remove(&id) {
                self.bytes = self.bytes.saturating_sub(m.total);
            }
            self.mesh_skin.remove(&id);
            return Ok(());
        }
        anyhow::ensure!(at + data.len() as u64 <= total && data.len() % 4 == 0, "mesh slice out of bounds");
        let m = self.meshes.entry(id).or_insert_with(|| {
            self.bytes += total;
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("figure mesh"),
                size: total.max(16).next_multiple_of(4),
                usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            FigureMesh { buf, count, total, received: 0, see: false }
        });
        queue.write_buffer(&m.buf, at, data);
        m.received += data.len() as u64;
        // Alpha is each vertex's seventh float (`seeThrough`): slices hold whole vertices.
        let floats: &[f32] = bytemuck::cast_slice(data);
        m.see |= floats.iter().skip(6).step_by(MESH_STRIDE as usize).any(|a| *a < SEE_THROUGH_BELOW);
        Ok(())
    }

    /// Rows of one mip level of an atlas (`SKIN_SLICE`); the atlas made by its first slice to
    /// come, let go by a slice of width 0.
    fn skin_slice(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, bytes: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(bytes.len() >= 32, "atlas header");
        let w = |k: usize| u32::from_le_bytes([bytes[k * 4], bytes[k * 4 + 1], bytes[k * 4 + 2], bytes[k * 4 + 3]]);
        let (id, sw, sh, levels, level, y, rows) = (w(1), w(2), w(3), w(4) & 0x7f, w(5), w(6), w(7));
        let packed = w(4) & SKIN_PACKED != 0;
        let base = w(4) >> 8;
        if sw == 0 || sh == 0 {
            if let Some(s) = self.skins.remove(&id) {
                self.skin_bytes = self.skin_bytes.saturating_sub(s.total);
                if let Some(b) = self.skins.get_mut(&s.base) {
                    b.surface = None;
                }
            }
            return Ok(());
        }
        anyhow::ensure!(sw <= 8192 && sh <= 8192 && (1..=14).contains(&levels) && level < levels, "atlas of {sw} x {sh}, {levels} levels");
        let (lw, lh) = ((sw >> level).max(1), (sh >> level).max(1));
        let data = &bytes[32..];
        anyhow::ensure!(y as u64 + rows as u64 <= lh as u64 && data.len() as u64 == level_bytes(lw, rows, packed), "atlas slice out of bounds");
        if packed {
            anyhow::ensure!(device.features().contains(wgpu::Features::TEXTURE_COMPRESSION_BC), "a compressed atlas on a card without BC7");
            anyhow::ensure!(sw % 4 == 0 && sh % 4 == 0 && y % 4 == 0 && (rows % 4 == 0 || y + rows == lh), "a compressed atlas in broken blocks");
        }
        if !self.skins.contains_key(&id) {
            let tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("figure atlas"),
                size: wgpu::Extent3d { width: sw, height: sh, depth_or_array_layers: 1 },
                mip_level_count: levels,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: if packed { wgpu::TextureFormat::Bc7RgbaUnorm } else { wgpu::TextureFormat::Rgba8Unorm },
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            let view = tex.create_view(&Default::default());
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("figure atlas"),
                layout: &self.skin_layout,
                entries: &[wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view) }, wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.skin_sampler) }],
            });
            // A surface atlas: bound with its atlas for the surface pipelines.
            if base != 0 {
                if let Some(b) = self.skins.get_mut(&base) {
                    let both = device.create_bind_group(&wgpu::BindGroupDescriptor {
                        label: Some("figure atlas with surface"),
                        layout: &self.surface_layout,
                        entries: &[
                            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&b.view) },
                            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.skin_sampler) },
                            wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&view) },
                        ],
                    });
                    b.surface = Some((id, both));
                }
            }
            let total = skin_bytes(sw, sh, levels, packed);
            self.skin_bytes += total;
            self.skins.insert(id, SkinTex { tex, view, group, base, surface: None, w: sw, h: sh, levels, packed, total, received: 0 });
        }
        let s = self.skins.get_mut(&id).expect("made above");
        anyhow::ensure!(s.w == sw && s.h == sh && s.levels == levels && s.packed == packed, "atlas {id} changed its size");
        if rows > 0 {
            // Blocks are written whole, also where a small level ends inside one.
            let whole = |n: u32| if packed { n.next_multiple_of(4) } else { n };
            let line = level_bytes(lw, 1, packed) as u32;
            queue.write_texture(
                wgpu::TexelCopyTextureInfo { texture: &s.tex, mip_level: level, origin: wgpu::Origin3d { x: 0, y, z: 0 }, aspect: wgpu::TextureAspect::All },
                data,
                wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(line), rows_per_image: Some(if packed { rows.div_ceil(4) } else { rows }) },
                wgpu::Extent3d { width: whole(lw), height: whole(rows), depth_or_array_layers: 1 },
            );
            s.received += data.len() as u64;
        }
        Ok(())
    }

    /// The atlas a mesh draws with (`skin` in its place where not 0: one of its model's looks),
    /// once all of it has come.
    fn skin_of(&self, mesh: u32, skin: u32) -> Option<&SkinTex> {
        let id = if skin != 0 { Some(&skin) } else { self.mesh_skin.get(&mesh) };
        id.and_then(|s| self.skins.get(s)).filter(|s| s.received >= s.total)
    }

    /// An atlas's surface atlas and the bind group of both, once all of it has come.
    fn surface_of<'a>(&self, s: &'a SkinTex) -> Option<&'a wgpu::BindGroup> {
        let (id, group) = s.surface.as_ref()?;
        self.skins.get(id).filter(|t| t.received >= t.total).map(|_| group)
    }

    /// Sets what a whole mesh draws with: the figures' pipeline (solid or see-through), with its
    /// atlas when it has one here (`skin`: a look's in place of the mesh's own; 0 none), and its
    /// surface atlas with it when that has come too. `cur` is what was set last (0 nothing, 1
    /// plain, 2 with an atlas, 3 with an atlas and its surface atlas).
    pub fn bind_mesh(&self, pass: &mut wgpu::RenderPass<'_>, mesh: u32, see: bool, group: &wgpu::BindGroup, cur: &mut u8, skin: u32) {
        self.bind_mesh_guns(pass, mesh, see, group, cur, skin, None);
    }

    /// Makes the pipelines for figures whose turrets each turn by their own rows, off the render
    /// thread, the first time it is called.
    pub fn want_guns(&mut self, device: &wgpu::Device) {
        if std::mem::replace(&mut self.guns_wanted, true) {
            return;
        }
        let (device, out) = (device.clone(), self.guns.clone());
        let (scene, skin, surface) = (self.layout.clone(), self.skin_layout.clone(), self.surface_layout.clone());
        let made = std::thread::Builder::new().name("gun pipelines".into()).spawn(move || {
            let none = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("no atlas"), entries: &[] });
            let guns = gun_layout(&device);
            let modules = W_FIGURE_GUNS.map(|src| device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("figures with guns"), source: wgpu::ShaderSource::Wgsl(src.into()) }));
            let of = |k: usize, one: &wgpu::BindGroupLayout| {
                let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("figures with guns"), bind_group_layouts: &[Some(&scene), Some(one), Some(&guns)], immediate_size: 0 });
                [false, true].map(|see| figure_pipeline(&device, &layout, &modules[k.min(1)], &modules[k], see))
            };
            let pipes = [of(0, &none), of(1, &skin), of(2, &surface)];
            let no_atlas = device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("no atlas"), layout: &none, entries: &[] });
            let _ = out.set(GunPipes { pipes, no_atlas });
        });
        if let Err(e) = made {
            eprintln!("viewport: gun pipelines: {e}");
        }
    }

    /// Whether the pipelines `want_guns` asked for are made.
    pub fn guns_ready(&self) -> bool {
        self.guns.get().is_some()
    }

    /// `bind_mesh`, with every turret's rows (`gun_layout`) for a figure drawn with them.
    #[allow(clippy::too_many_arguments)]
    pub fn bind_mesh_guns(&self, pass: &mut wgpu::RenderPass<'_>, mesh: u32, see: bool, group: &wgpu::BindGroup, cur: &mut u8, skin: u32, guns: Option<&wgpu::BindGroup>) {
        if let (Some(rows), Some(g)) = (guns, self.guns.get()) {
            let (k, bind) = match self.skin_of(mesh, skin) {
                Some(s) => self.surface_of(s).map_or((1, &s.group), |both| (2, both)),
                None => (0, &g.no_atlas),
            };
            let want = 4 + k as u8;
            if *cur != want {
                pass.set_pipeline(&g.pipes[k][see as usize]);
                pass.set_bind_group(0, group, &[]);
                pass.set_bind_group(2, rows, &[]);
                *cur = want;
            }
            pass.set_bind_group(1, bind, &[]);
            return;
        }
        match self.skin_of(mesh, skin) {
            Some(s) => {
                let (want, bind) = match self.surface_of(s) {
                    Some(both) => (3, both),
                    None => (2, &s.group),
                };
                if *cur != want {
                    pass.set_pipeline(match (want, see) {
                        (3, true) => &self.see_surface,
                        (3, false) => &self.solid_surface,
                        (_, true) => &self.see_skin,
                        _ => &self.solid_skin,
                    });
                    pass.set_bind_group(0, group, &[]);
                    *cur = want;
                }
                pass.set_bind_group(1, bind, &[]);
            }
            None => {
                if *cur != 1 {
                    pass.set_pipeline(if see { &self.see } else { &self.solid });
                    pass.set_bind_group(0, group, &[]);
                    *cur = 1;
                }
            }
        }
    }

    /// Lets every mesh go (the viewport stops, or the page starts over), and every atlas with them.
    pub fn clear_meshes(&mut self) {
        self.meshes.clear();
        self.bytes = 0;
        self.skins.clear();
        self.mesh_skin.clear();
        self.skin_bytes = 0;
    }

    /// A frame's start: the instance data written afresh.
    pub fn begin(&mut self) {
        self.ring.data.clear();
    }

    /// Room for `extra` more bytes in the instance buffer. When it must grow, what earlier packets of
    /// this frame wrote goes into the old buffer (their draws read it), and the new one starts empty.
    fn reserve(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, extra: u64) {
        let need = self.ring.data.len() as u64 + extra;
        if need <= self.ring.buf.size() {
            return;
        }
        if !self.ring.data.is_empty() {
            queue.write_buffer(&self.ring.buf, 0, &self.ring.data);
            self.ring.data.clear();
        }
        let size = extra.max(self.ring.buf.size() * 2).next_multiple_of(1 << 16);
        self.ring.buf = Self::ring_buffer(device, size);
    }

    fn push(&mut self, bytes: &[u8]) -> u64 {
        let at = self.ring.data.len() as u64;
        self.ring.data.extend_from_slice(bytes);
        at
    }

    /// A packet's figures and cubes into the instance buffer; what its scene pass will draw.
    pub fn prepare(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, p: &Packet) -> FigureFrame {
        let mut f = FigureFrame::default();
        let inst_bytes = (p.instances.len() * 4) as u64;
        let cube_bytes = (p.cubes.len() * 4) as u64;
        let glyph_bytes = p.glyphs.as_ref().map_or(0, |g| g.instances.len() * 4) as u64;
        // The objectives' lines under the units: as the packet had them, or the ones kept from an earlier one (`take_top`).
        let under_bytes = p.top.as_ref().filter(|t| t.under).map_or(0, |_| self.under_kept.len() * 4) as u64;
        let geo_bytes = ((p.tris.len() + p.trails.len() + p.overlay.len() + p.people.len()) * 4) as u64 + glyph_bytes + under_bytes;
        let objectives = p.top.as_ref().is_some_and(|t| t.ground_count > 0 || t.under);
        f.scene_static = p.scene_static.as_ref().is_some_and(|k| self.scene_static.as_ref().is_some_and(|(v, _)| *v == k.version));
        if inst_bytes + cube_bytes + geo_bytes == 0 && !objectives {
            return f;
        }
        self.reserve(device, queue, inst_bytes + cube_bytes + geo_bytes);
        let stride = INSTANCE_STRIDE as usize;
        let mut first = 0usize;
        let mut runs = Vec::new();
        for &(mesh, count, skin, v0, verts) in &p.figures {
            let n = count as usize * stride;
            // A mesh not whole here yet is left out, as the web leaves out one still on its way.
            if self.meshes.get(&mesh).is_some_and(|m| m.received >= m.total) {
                runs.push((mesh, count, first, skin, v0, verts));
            }
            first += n;
        }
        let base = self.push(bytemuck::cast_slice(&p.instances));
        f.batches = runs.into_iter().map(|(mesh, count, at, skin, v0, verts)| (mesh, count, base + at as u64 * 4, skin, v0, verts)).collect();
        if !p.cubes.is_empty() {
            let at = self.push(bytemuck::cast_slice(&p.cubes));
            f.cubes = Some(((p.cubes.len() / 8) as u32, at));
        }
        if !p.people.is_empty() {
            f.people = Some(((p.people.len() / PERSON_STRIDE as usize) as u32, self.push(bytemuck::cast_slice(&p.people))));
        }
        let mut geo = |v: &[f32]| (!v.is_empty()).then(|| ((v.len() / 7) as u32, self.push(bytemuck::cast_slice(v))));
        f.tris = geo(&p.tris);
        f.trails = geo(&p.trails);
        f.overlay = geo(&p.overlay);
        if let Some(top) = &p.top {
            f.objectives = top.ground_count > 0 || top.under;
            if top.under && !self.under_kept.is_empty() {
                let lines = std::mem::take(&mut self.under_kept);
                f.under_lines = Some(((lines.len() / 7) as u32, self.push(bytemuck::cast_slice(&lines))));
                self.under_kept = lines;
            }
        }
        // Glyphs only once the atlas is here.
        if let (Some(g), true) = (&p.glyphs, self.atlas.is_some()) {
            if !g.instances.is_empty() {
                f.glyphs = Some(((g.instances.len() / INSTANCE_STRIDE as usize) as u32, self.push(bytemuck::cast_slice(&g.instances))));
            }
        }
        f
    }

    /// The instance data of the frame's packets, before the submit.
    pub fn flush(&mut self, queue: &wgpu::Queue) {
        if !self.ring.data.is_empty() {
            queue.write_buffer(&self.ring.buf, 0, &self.ring.data);
        }
    }

    /// The cubes (with `cube` the uniforms at the cube size) and their look lines (`look`, at the
    /// look length), as `drawScene` draws them before the figures.
    pub fn draw_cubes(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, cube: &wgpu::BindGroup, look: Option<&wgpu::BindGroup>) {
        let Some((n, at)) = f.cubes else { return };
        pass.set_pipeline(&self.cube);
        pass.set_bind_group(0, cube, &[]);
        pass.set_vertex_buffer(0, self.cube_vb.slice(..));
        pass.set_vertex_buffer(1, self.ring.buf.slice(at..));
        pass.set_index_buffer(self.cube_ib.slice(..), wgpu::IndexFormat::Uint16);
        pass.draw_indexed(0..36, 0, 0..n);
        if let Some(g) = look {
            pass.set_pipeline(&self.look);
            pass.set_bind_group(0, g, &[]);
            pass.set_vertex_buffer(0, self.look_vb.slice(..));
            pass.set_vertex_buffer(1, self.ring.buf.slice(at..));
            pass.draw(0..2, 0..n);
        }
    }

    /// The raw samples' boxes and their look lines, as `draw_cubes`.
    pub fn draw_samples(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, cube: &wgpu::BindGroup, look: Option<&wgpu::BindGroup>) {
        if p.samples.is_empty() {
            return;
        }
        pass.set_pipeline(&self.sample_cube);
        pass.set_bind_group(0, cube, &[]);
        pass.set_vertex_buffer(0, self.cube_vb.slice(..));
        pass.set_index_buffer(self.cube_ib.slice(..), wgpu::IndexFormat::Uint16);
        self.samples.draw(pass, &p.samples, 36, true);
        if let Some(g) = look {
            pass.set_pipeline(&self.sample_look);
            pass.set_bind_group(0, g, &[]);
            pass.set_vertex_buffer(0, self.look_vb.slice(..));
            self.samples.draw(pass, &p.samples, 2, false);
        }
    }

    /// A mesh whole here, by id: its vertices and whether any of them is see-through.
    pub fn mesh_whole(&self, id: u32) -> Option<(&wgpu::Buffer, bool)> {
        self.meshes.get(&id).filter(|m| m.received >= m.total).map(|m| (&m.buf, m.see))
    }

    /// The figures' solid parts (`see` false) or, after everything solid, their see-through ones.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, group: &wgpu::BindGroup, see: bool) {
        let mut cur = 0u8;
        for &(mesh, count, at, skin, v0, verts) in &f.batches {
            let Some(m) = self.meshes.get(&mesh) else { continue };
            if see && !m.see {
                continue;
            }
            self.bind_mesh(pass, mesh, see, group, &mut cur, skin);
            pass.set_vertex_buffer(0, m.buf.slice(..));
            pass.set_vertex_buffer(1, self.ring.buf.slice(at..));
            pass.draw(part_range(m.count, v0, verts), 0..count);
        }
    }

    fn lines(&self, pass: &mut wgpu::RenderPass<'_>, pipeline: &wgpu::RenderPipeline, at: Option<(u32, u64)>, group: &wgpu::BindGroup) {
        let Some((n, at)) = at else { return };
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, group, &[]);
        pass.set_vertex_buffer(0, self.ring.buf.slice(at..));
        pass.draw(0..n, 0..1);
    }

    /// The kept triangles (0) or lines (1), from their own buffer, before the frame's own.
    fn kept_lines(&self, pass: &mut wgpu::RenderPass<'_>, pipeline: &wgpu::RenderPipeline, f: &FigureFrame, which: usize, group: &wgpu::BindGroup) {
        let Some((buf, n)) = self.scene_static.as_ref().filter(|_| f.scene_static).and_then(|(_, k)| k[which].as_ref()) else { return };
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, group, &[]);
        pass.set_vertex_buffer(0, buf.slice(..));
        pass.draw(0..*n, 0..1);
    }

    /// The scene's kept triangles and lines: their lists when the packet brings them; the ones held
    /// otherwise stay. Taken twice they are as taken once.
    pub fn take_scene_static(&mut self, device: &wgpu::Device, k: &crate::packet::SceneStatic) {
        let Some((tris, lines)) = &k.data else { return };
        let mk = |label: &str, v: &[f32]| {
            (!v.is_empty()).then(|| {
                let buf = crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some(label), contents: bytemuck::cast_slice(v), usage: wgpu::BufferUsages::VERTEX });
                (buf, (v.len() / 7) as u32)
            })
        };
        self.scene_static = Some((k.version, [mk("kept scene triangles", tris), mk("kept scene lines", lines)]));
    }

    /// The scene's triangles: solid (writing depth), or after everything solid the see-through ones.
    pub fn draw_tris(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, group: &wgpu::BindGroup, see: bool) {
        let pipeline = if see { &self.tri_see } else { &self.tri };
        self.kept_lines(pass, pipeline, f, 0, group);
        self.lines(pass, pipeline, f.tris, group);
    }

    pub fn draw_trails(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, group: &wgpu::BindGroup) {
        self.kept_lines(pass, &self.trail, f, 1, group);
        self.lines(pass, &self.trail, f.trails, group);
    }

    /// The ruler and probe lines, last and without depth testing.
    pub fn draw_overlay(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, group: &wgpu::BindGroup) {
        self.lines(pass, &self.overlay, f.overlay, group);
    }

    /// The glyph atlas the page made (`symbolAtlas`), RGBA8 `ATLAS_WIDTH` x `ATLAS_HEIGHT`.
    pub fn set_atlas(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, pixels: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(pixels.len() >= (ATLAS_WIDTH * ATLAS_HEIGHT * 4) as usize, "glyph atlas of {} bytes", pixels.len());
        let tex = device.create_texture_with_data(
            queue,
            &wgpu::TextureDescriptor {
                label: Some("glyph atlas"),
                size: wgpu::Extent3d { width: ATLAS_WIDTH, height: ATLAS_HEIGHT, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            },
            wgpu::util::TextureDataOrder::LayerMajor,
            &pixels[..(ATLAS_WIDTH * ATLAS_HEIGHT * 4) as usize],
        );
        self.atlas = Some(tex.create_view(&Default::default()));
        Ok(())
    }

    /// The glyphs' bind group at one uniform slot (`SYMBOL_UNIFORM_FLOATS`), once the atlas is here.
    pub fn glyph_group(&self, device: &wgpu::Device, uniforms: &wgpu::Buffer, offset: u64) -> Option<wgpu::BindGroup> {
        let atlas = self.atlas.as_ref()?;
        Some(device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("glyphs"),
            layout: &self.glyph_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: uniforms, offset, size: wgpu::BufferSize::new(SYMBOL_UNIFORM_FLOATS as u64 * 4) }),
                },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(atlas) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&self.sampler) },
            ],
        }))
    }

    /// Whether this frame has glyphs to draw.
    pub fn has_glyphs(f: &FigureFrame) -> bool {
        f.glyphs.is_some()
    }

    /// The far-off glyphs, over everything in the scene (`drawScene`), six vertices an instance.
    pub fn draw_glyphs(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, group: &wgpu::BindGroup) {
        let Some((n, at)) = f.glyphs else { return };
        pass.set_pipeline(&self.glyph);
        pass.set_bind_group(0, group, &[]);
        pass.set_vertex_buffer(0, self.ring.buf.slice(at..));
        pass.draw(0..6, 0..n);
    }

    /// The GPU tracks' glyph run (`GpuSymbols.drawIndirect`): instances from `at` bytes in
    /// `instances`, the count in `args` at `args_at`, six vertices an instance.
    pub fn draw_glyphs_indirect(&self, pass: &mut wgpu::RenderPass<'_>, group: &wgpu::BindGroup, instances: &wgpu::Buffer, at: u64, args: &wgpu::Buffer, args_at: u64) {
        pass.set_pipeline(&self.glyph);
        pass.set_bind_group(0, group, &[]);
        pass.set_vertex_buffer(0, instances.slice(at..));
        pass.draw_indirect(args, args_at);
    }

    /// A packet's kept arrays over the picture and on the ground, when new; the kept points it
    /// brings or lets go, and the lines under the units. Taking a packet twice leaves them as once.
    pub fn take_top(&mut self, device: &wgpu::Device, top: &Top) {
        let mk = |label: &str, v: &[f32]| crate::buffer_init(&device, &wgpu::util::BufferInitDescriptor { label: Some(label), contents: bytemuck::cast_slice(v), usage: wgpu::BufferUsages::VERTEX });
        if let Some(d) = top.static_data.as_ref().filter(|d| !d.is_empty()) {
            self.top_static = Some((top.static_version, mk("static top lines", d)));
        }
        if top.points_clear {
            self.positions.clear();
        }
        for k in &top.points_drop {
            self.positions.remove(k);
        }
        for part in top.points.iter() {
            take_part(&mut self.positions, part);
        }
        if let Some(d) = top.tris_data.as_ref().filter(|d| !d.is_empty()) {
            self.top_tris = Some((mk("top triangles", d), (d.len() / 7) as u32));
            self.tris_want = None;
            self.tris_made = None;
        }
        if let Some(d) = top.ground_data.as_ref().filter(|d| !d.is_empty()) {
            self.ground_tris = Some((mk("ground triangles", d), (d.len() / 7) as u32));
            self.ground_want = None;
            self.ground_made = None;
        }
        if let Some(k) = &top.tris_keyed {
            if self.tris_made.as_ref() != Some(k) {
                self.tris_want = Some((top.tris_count, k.clone()));
            }
        }
        if let Some(k) = &top.ground_keyed {
            if self.ground_made.as_ref() != Some(k) {
                self.ground_want = Some((top.ground_count, k.clone()));
            }
        }
        // Made once all their points are in; until then the last ones stay drawn.
        for (want, made, slot, label) in [(&mut self.tris_want, &mut self.tris_made, &mut self.top_tris, "top triangles"), (&mut self.ground_want, &mut self.ground_made, &mut self.ground_tris, "ground triangles")] {
            let Some((count, k)) = want.as_ref() else { continue };
            if let Some(v) = self.positions.get(&k.key).and_then(|(total, xyz)| build_keyed(*count, *total, xyz, &k.runs)) {
                *slot = (!v.is_empty()).then(|| (mk(label, &v), *count));
                *made = want.take().map(|(_, k)| k);
            }
        }
        if top.under && !top.under_keep {
            self.under_kept.clear();
            self.under_kept.extend_from_slice(&top.under_lines);
        } else if let Some((n, runs)) = top.under_runs.as_ref().filter(|_| top.under) {
            recolour(&mut self.under_kept, *n, runs);
        }
    }

    /// The objectives' see-through triangles laid on the ground: depth tested, not written
    /// (`drawObjectivesOnGround`).
    pub fn draw_ground(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, group: &wgpu::BindGroup) {
        let Some(top) = &p.top else { return };
        if let (true, Some((b, n))) = (top.ground_count > 0, &self.ground_tris) {
            pass.set_pipeline(&self.tri_see);
            pass.set_bind_group(0, group, &[]);
            pass.set_vertex_buffer(0, b.slice(..));
            pass.draw(0..*n, 0..1);
        }
    }

    /// The objectives under the units (`drawObjectivesUnder`), before anything stands on them: after
    /// the ground marks (`draw_ground`), the edges that show through the ground, without depth.
    pub fn draw_under_tris(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, group: &wgpu::BindGroup) {
        let Some(top) = p.top.as_ref().filter(|t| t.under) else { return };
        if let (true, Some((b, n))) = (top.tris_count > 0, &self.top_tris) {
            pass.set_pipeline(&self.under_tri);
            pass.set_bind_group(0, group, &[]);
            pass.set_vertex_buffer(0, b.slice(..));
            pass.draw(0..*n, 0..1);
        }
    }

    /// The people walls and floors hide, before every figure (`peopleThrough.ts`): the page's list, and those among the
    /// units placed here (`tracks`).
    pub fn draw_people(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, tracks: &crate::tracks::Tracks, group: &wgpu::BindGroup) {
        if let Some((n, at)) = f.people {
            pass.set_pipeline(&self.people);
            pass.set_bind_group(0, group, &[]);
            pass.set_vertex_buffer(0, self.ring.buf.slice(at..));
            pass.draw(0..VERTS_A_PERSON, 0..n);
        }
        if tracks.has_people() {
            pass.set_pipeline(&self.people_placed);
            pass.set_bind_group(0, group, &[]);
            tracks.draw_people(pass);
        }
    }

    /// The objectives' lines under the units, last of them (after the zones' bands).
    pub fn draw_under_lines(&self, pass: &mut wgpu::RenderPass<'_>, f: &FigureFrame, group: &wgpu::BindGroup) {
        self.lines(pass, &self.overlay, f.under_lines, group);
    }

    /// The lines over the picture into the per-frame buffer (`topVerts`), for `draw_top`.
    pub fn push_top(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, p: &Packet) -> Option<(u32, u64)> {
        let lines = &p.top.as_ref()?.lines;
        if lines.is_empty() {
            return None;
        }
        self.reserve(device, queue, (lines.len() * 4) as u64);
        Some(((lines.len() / 7) as u32, self.push(bytemuck::cast_slice(lines))))
    }

    /// Over the finished picture, in the composite pass (`composite`): the objectives' triangles,
    /// unless they went under the units.
    pub fn draw_top_tris(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, group: &wgpu::BindGroup) {
        let Some(top) = &p.top else { return };
        if let (true, false, Some((b, n))) = (top.tris_count > 0, top.under, &self.top_tris) {
            pass.set_pipeline(&self.top_tri);
            pass.set_bind_group(0, group, &[]);
            pass.set_vertex_buffer(0, b.slice(..));
            pass.draw(0..*n, 0..1);
        }
    }

    /// Over the finished picture, after the zones and spawn marks: the lines, the kept lines.
    pub fn draw_top_lines(&self, pass: &mut wgpu::RenderPass<'_>, p: &Packet, lines: Option<(u32, u64)>, group: &wgpu::BindGroup) {
        let Some(top) = &p.top else { return };
        self.lines(pass, &self.top_line, lines, group);
        if let (true, Some((v, b))) = (top.static_count > 0, &self.top_static) {
            if *v == top.static_version {
                pass.set_pipeline(&self.top_line);
                pass.set_bind_group(0, group, &[]);
                pass.set_vertex_buffer(0, b.slice(..));
                pass.draw(0..top.static_count, 0..1);
            }
        }
    }
}

/// A slice of a kept point set into `positions`, in order: a slice already taken, or one past a gap, is left.
fn take_part(positions: &mut HashMap<u64, (u32, Vec<f32>)>, part: &PointPart) {
    let e = positions.entry(part.key).or_insert_with(|| (part.total, Vec::new()));
    if e.0 != part.total || part.first == 0 {
        // A set starting again (sent anew after the page forgot it) begins at its first vertex.
        *e = (part.total, Vec::with_capacity(part.total as usize * 3));
    }
    if e.1.len() == part.first as usize * 3 && e.1.len() + part.xyz.len() <= part.total as usize * 3 {
        e.1.extend_from_slice(&part.xyz);
    }
}

/// A keyed array, seven floats a vertex: its points in its colour runs; none while points are missing
/// or when the runs do not cover them (also a frame's geometry sent as points and runs, `packet.rs`).
pub(crate) fn build_keyed(count: u32, total: u32, xyz: &[f32], runs: &[f32]) -> Option<Vec<f32>> {
    if total != count || xyz.len() != count as usize * 3 {
        return None;
    }
    let mut out = Vec::with_capacity(count as usize * 7);
    let mut v = 0usize;
    for r in runs.chunks_exact(5) {
        let n = r[0] as usize;
        if v + n > count as usize {
            return None;
        }
        for i in v..v + n {
            out.extend_from_slice(&xyz[i * 3..i * 3 + 3]);
            out.extend_from_slice(&r[1..5]);
        }
        v += n;
    }
    (v == count as usize).then_some(out)
}

/// Kept lines, seven floats a vertex, in new colour runs; left as they are when the runs do not fit them.
fn recolour(lines: &mut [f32], n: u32, runs: &[f32]) {
    if lines.len() != n as usize * 7 || runs.chunks_exact(5).map(|r| r[0] as usize).sum::<usize>() != n as usize {
        return;
    }
    let mut v = 0usize;
    for r in runs.chunks_exact(5) {
        for i in v..v + r[0] as usize {
            lines[i * 7 + 3..i * 7 + 7].copy_from_slice(&r[1..5]);
        }
        v += r[0] as usize;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kept_points_arrive_in_slices_and_take_their_colours() {
        let mut pos = HashMap::new();
        let part = |first: u32, xyz: &[f32]| PointPart { key: 7, total: 3, first, xyz: xyz.to_vec() };
        take_part(&mut pos, &part(0, &[1.0, 2.0, 3.0]));
        // A slice past a gap is left; the next in order is taken, and taken twice counts once.
        take_part(&mut pos, &part(2, &[7.0, 8.0, 9.0]));
        assert_eq!(pos[&7].1.len(), 3);
        take_part(&mut pos, &part(1, &[4.0, 5.0, 6.0]));
        take_part(&mut pos, &part(1, &[4.0, 5.0, 6.0]));
        let runs = [1.0, 0.1, 0.2, 0.3, 1.0];
        assert!(build_keyed(3, pos[&7].0, &pos[&7].1, &runs).is_none(), "points missing");
        take_part(&mut pos, &part(2, &[7.0, 8.0, 9.0]));
        assert!(build_keyed(3, pos[&7].0, &pos[&7].1, &runs).is_none(), "runs short of the points");
        let runs = [1.0, 0.1, 0.2, 0.3, 1.0, 2.0, 0.5, 0.5, 0.5, 0.25];
        let v = build_keyed(3, pos[&7].0, &pos[&7].1, &runs).unwrap();
        assert_eq!(v, vec![1.0, 2.0, 3.0, 0.1, 0.2, 0.3, 1.0, 4.0, 5.0, 6.0, 0.5, 0.5, 0.5, 0.25, 7.0, 8.0, 9.0, 0.5, 0.5, 0.5, 0.25]);
        // Sent anew from its first slice: the set starts over.
        take_part(&mut pos, &part(0, &[1.0, 2.0, 3.0]));
        assert_eq!(pos[&7].1.len(), 3);
    }

    /// An atlas's bytes as the page counts them (`figureSkins.ts` `packedBytes`), down to levels smaller than a block.
    #[test]
    fn a_compressed_atlas_counts_whole_blocks() {
        assert_eq!(skin_bytes(8, 8, 4, false), (64 + 16 + 4 + 1) * 4);
        assert_eq!(skin_bytes(8, 8, 4, true), (4 + 1 + 1 + 1) * 16);
        assert_eq!(level_bytes(6, 3, true), 32);
        // A quarter of the size, as good as.
        assert!(skin_bytes(2048, 2048, 8, true) * 4 <= skin_bytes(2048, 2048, 8, false) + 64);
    }

    /// Every figure shader read and checked as the graphics card's driver would get it, without one.
    #[test]
    fn figure_shaders_are_valid() {
        use wgpu::naga::{
            front::wgsl,
            valid::{Capabilities, ValidationFlags, Validator},
        };
        for (name, src) in [("plain", super::W_FIGURE), ("atlas", super::W_FIGURE_SKIN), ("surface", super::W_FIGURE_SKIN_SURFACE), ("guns", super::W_FIGURE_GUNS[0]), ("atlas, guns", super::W_FIGURE_GUNS[1]), ("surface, guns", super::W_FIGURE_GUNS[2])] {
            let module = wgsl::parse_str(src).unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(src)));
            Validator::new(ValidationFlags::all(), Capabilities::all()).validate(&module).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        }
    }

    #[test]
    fn poses_stay_inside_their_texture() {
        let row = super::POSE_TEXELS as usize * 8;
        let max = 16384;
        assert_eq!(super::pose_rows(3, 2, 2 * row, max), Some(3..5));
        // Past the first texture's rows: taken (the texture grows), never past the card's longest side.
        assert_eq!(super::pose_rows(super::POSE_ROWS - 1, 2, 2 * row, max), Some(super::POSE_ROWS - 1..super::POSE_ROWS + 1));
        assert_eq!(super::pose_rows(max - 1, 2, 2 * row, max), None);
        assert_eq!(super::pose_rows(u32::MAX, 2, 2 * row, max), None);
        assert_eq!(super::pose_rows(0, 2, row, max), None);
        assert_eq!(super::pose_rows(0, 0, 0, max), None);
        // Grown to the next power of two the store doubles to, at least the first size, at most the card's side.
        assert_eq!(super::pose_height(5, max), super::POSE_ROWS);
        assert_eq!(super::pose_height(super::POSE_ROWS + 1, max), 2 * super::POSE_ROWS);
        assert_eq!(super::pose_height(3000, max), 4096);
        assert_eq!(super::pose_height(max, max), max);
        assert_eq!(super::pose_height(u32::MAX, max), max);
    }

    #[test]
    fn kept_lines_recoloured() {
        let mut lines = vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0];
        recolour(&mut lines, 2, &[2.0, 0.5, 0.0, 0.0, 0.8]);
        assert_eq!(&lines[3..7], &[0.5, 0.0, 0.0, 0.8]);
        assert_eq!(&lines[7..14], &[1.0, 1.0, 1.0, 0.5, 0.0, 0.0, 0.8]);
        // Runs for another line count: left as they are.
        recolour(&mut lines, 3, &[3.0, 0.0, 0.0, 0.0, 0.0]);
        assert_eq!(&lines[3..7], &[0.5, 0.0, 0.0, 0.8]);
    }
}
