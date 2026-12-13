//! The page's in-world labels, markers and HUD marks, drawn in the viewport's own picture
//! (`SECTION_LABELS`, src/render/native/labels/).
//!
//! The page lays them out - which labels, where beside their unit, decluttered, faded - and sends
//! each one as a group (its anchor in the world, its offset on screen) with the boxes, glyphs and
//! lines it is made of; the glyphs and pictures come once into an atlas. Here every anchor is
//! projected with the camera of the very picture drawn, over the finished picture: the words never
//! show another camera than the world under them, whatever the display's refresh or the page's.
//! The last set is kept until a packet brings a new one.
//!
//! A label's look (its boxes and glyphs) may come once as a kept visual (`LABEL_USES`): later packets
//! say only where each one goes, so the words of a thousand labels are not sent every frame.

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{ensure, Result};

use crate::generated::*;
use crate::renderer::tex2d;

const W_LABELS: &str = include_str!("../wgsl/labels.wgsl");

/// Atlas side the viewport starts with before the page says its own.
const DEFAULT_ATLAS: u32 = 2048;

/// A rectangle of atlas texels (RGBA8, red in the low byte, not premultiplied).
pub struct Patch {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
    pub texels: Vec<u32>,
}

/// One packet's labels (`writeLabels` in src/render/native/labels/layer.ts).
#[derive(Default)]
pub struct LabelFrame {
    pub atlas_reset: bool,
    pub atlas_side: u32,
    pub patches: Vec<Patch>,
    pub base: [f64; 3],
    pub anchors: Vec<f32>,
    pub groups: Vec<u32>,
    /// None: the items as the last packet that had them (`LABEL_KEEP_ITEMS`).
    pub items: Option<Arc<Vec<u32>>>,
    /// The visuals new to the viewport, by id, as whole items (`LABEL_ITEM_WORDS` each, placed from the use's place).
    pub defs: Vec<(u32, Vec<u32>)>,
    /// The visuals let go.
    pub drops: Vec<u32>,
    /// Where each kept visual goes (`LABEL_USE_WORDS` each).
    pub uses: Vec<u32>,
}

struct Cursor<'a> {
    w: &'a [u32],
    at: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u32]> {
        ensure!(self.at + n <= self.w.len(), "labels: packet ends early");
        self.at += n;
        Ok(&self.w[self.at - n..self.at])
    }
}

fn f(w: u32) -> f32 {
    f32::from_bits(w)
}

/// Reads `SECTION_LABELS`.
pub fn read(body: &[u32]) -> Result<LabelFrame> {
    let mut c = Cursor { w: body, at: 0 };
    let mut take = |n: usize| c.take(n);
    let head = take(3)?;
    let mut l = LabelFrame { atlas_reset: head[0] & LABEL_ATLAS_RESET != 0, atlas_side: head[1], ..Default::default() };
    ensure!(l.atlas_side >= 64 && l.atlas_side <= 8192, "labels: atlas side {}", l.atlas_side);
    for _ in 0..head[2] {
        let r = take(4)?;
        let (x, y, w, h) = (r[0], r[1], r[2], r[3]);
        ensure!(x + w <= l.atlas_side && y + h <= l.atlas_side, "labels: patch outside the atlas");
        let texels = take((w * h) as usize)?.to_vec();
        l.patches.push(Patch { x, y, w, h, texels });
    }
    let b = take(6)?;
    for k in 0..3 {
        l.base[k] = f64::from_bits(b[k * 2] as u64 | (b[k * 2 + 1] as u64) << 32);
    }
    let n = take(1)?[0] as usize;
    l.anchors = take(n * 3)?.iter().map(|w| f(*w)).collect();
    let n = take(1)?[0] as usize;
    l.groups = take(n * LABEL_GROUP_WORDS as usize)?.to_vec();
    let n = take(1)?[0] as usize;
    if head[0] & LABEL_KEEP_ITEMS == 0 {
        l.items = Some(Arc::new(take(n * LABEL_ITEM_WORDS as usize)?.to_vec()));
    }
    if head[0] & LABEL_USES != 0 {
        let defs = take(1)?[0];
        for _ in 0..defs {
            let id = take(1)?[0];
            let runs = take(1)?[0];
            let mut items = Vec::new();
            for _ in 0..runs {
                let r = take(2)?;
                let (kind, count) = (r[0], r[1] as usize);
                if kind == LABEL_RUN_SPRITES {
                    for s in take(count * LABEL_SPRITE_WORDS as usize)?.chunks_exact(LABEL_SPRITE_WORDS as usize) {
                        items.extend_from_slice(&sprite_item(s));
                    }
                } else if kind == LABEL_RUN_GLYPHS {
                    let tint = take(1)?[0];
                    for g in take(count * LABEL_GLYPH_WORDS as usize)?.chunks_exact(LABEL_GLYPH_WORDS as usize) {
                        let (x, y) = (g[0] as u16 as i16 as f32, (g[0] >> 16) as u16 as i16 as f32);
                        items.extend_from_slice(&sprite_item(&[x.to_bits(), y.to_bits(), g[1], g[2], tint]));
                    }
                } else {
                    ensure!(kind == LABEL_RUN_ITEMS, "labels: run kind {kind}");
                    items.extend_from_slice(take(count * LABEL_ITEM_WORDS as usize)?);
                }
            }
            l.defs.push((id, items));
        }
        let n = take(1)?[0] as usize;
        l.drops = take(n)?.to_vec();
        let n = take(1)?[0] as usize;
        l.uses = take(n * LABEL_USE_WORDS as usize)?.to_vec();
    }
    Ok(l)
}

/// A packet's kept visuals: all forgotten where the atlas starts over, those let go, the new ones.
pub fn keep_visuals(visuals: &mut HashMap<u32, Vec<u32>>, l: &LabelFrame) {
    if l.atlas_reset {
        visuals.clear();
    }
    for id in &l.drops {
        visuals.remove(id);
    }
    for (id, items) in &l.defs {
        visuals.insert(*id, items.clone());
    }
}

/// A visual's sprite (`LABEL_SPRITE_WORDS`) as a whole item: unturned, unclipped, opacity 1.
fn sprite_item(s: &[u32]) -> [u32; LABEL_ITEM_WORDS as usize] {
    let mut it = [0u32; LABEL_ITEM_WORDS as usize];
    let (x, y, w, h) = ((s[2] & 0xffff) as f32, (s[2] >> 16) as f32, (s[3] & 0xffff) as f32, (s[3] >> 16) as f32);
    it[0] = LABEL_SPRITE;
    it[2] = LABEL_NONE;
    it[3] = LABEL_NONE;
    it[4] = s[0];
    it[5] = s[1];
    it[6] = w.to_bits();
    it[7] = h.to_bits();
    for (k, v) in [x, y, w, h].into_iter().enumerate() {
        it[10 + k] = v.to_bits();
    }
    for (k, v) in [-1e7f32, -1e7, 1e7, 1e7].into_iter().enumerate() {
        it[18 + k] = v.to_bits();
    }
    it[22] = s[4];
    it[27] = 1f32.to_bits();
    it
}

/// Where each anchor lands on screen for one camera: the canvas's device pixels, none behind it.
fn place_anchors(l: &LabelFrame, view_proj: &[f32], size: (f32, f32)) -> Vec<Option<[f64; 2]>> {
    let m: Vec<f64> = view_proj.iter().map(|v| *v as f64).collect();
    l.anchors
        .chunks_exact(3)
        .map(|a| {
            let (x, y, z) = (l.base[0] + a[0] as f64, l.base[1] + a[1] as f64, l.base[2] + a[2] as f64);
            let cx = m[0] * x + m[4] * y + m[8] * z + m[12];
            let cy = m[1] * x + m[5] * y + m[9] * z + m[13];
            let w = m[3] * x + m[7] * y + m[11] * z + m[15];
            if w <= 1e-6 {
                return None;
            }
            Some([(cx / w * 0.5 + 0.5) * size.0 as f64, (1.0 - (cy / w * 0.5 + 0.5)) * size.1 as f64])
        })
        .collect()
}

/// Where each group lands on screen for one camera: the canvas's device pixels, none behind it.
pub fn place_groups(l: &LabelFrame, view_proj: &[f32], size: (f32, f32)) -> Vec<Option<[f32; 2]>> {
    let anchors = place_anchors(l, view_proj, size);
    l.groups
        .chunks_exact(LABEL_GROUP_WORDS as usize)
        .map(|g| {
            let at = if g[0] == LABEL_NONE { Some([0.0, 0.0]) } else { anchors.get(g[0] as usize).copied().flatten() }?;
            let mut p = [at[0] + f(g[1]) as f64, at[1] + f(g[2]) as f64];
            if g[3] & LABEL_SNAP != 0 {
                p = [p[0].round(), p[1].round()];
            }
            Some([p[0] as f32, p[1] as f32])
        })
        .collect()
}

/// The items for the GPU (`LABEL_GPU_WORDS` each), placed by `groups`, `origin` the canvas's place
/// in the surface; items whose group is behind the camera are left out.
pub fn place_items(items: &[u32], groups: &[Option<[f32; 2]>], origin: (f32, f32)) -> Vec<u32> {
    let mut out = Vec::with_capacity(items.len());
    place_items_into(items, groups, origin, &mut out);
    out
}

/// The kept visuals where the uses put them (`LABEL_GPU_WORDS` each), onto `out`: each use's place
/// its anchor's on screen plus its offset, rounded to a whole pixel; its opacity on each item's.
pub fn place_uses(uses: &[u32], visuals: &HashMap<u32, Vec<u32>>, anchors: &[Option<[f64; 2]>], origin: (f32, f32), out: &mut Vec<u32>) {
    for u in uses.chunks_exact(LABEL_USE_WORDS as usize) {
        let Some(items) = visuals.get(&u[0]) else { continue };
        let Some(at) = anchors.get(u[1] as usize).copied().flatten() else { continue };
        let p = [(at[0] + f(u[2]) as f64).round() as f32, (at[1] + f(u[3]) as f64).round() as f32];
        let opacity = f(u[4]);
        let from = out.len();
        place_items_into(items, &[Some(p)], origin, out);
        if opacity != 1.0 {
            for it in out[from..].chunks_exact_mut(LABEL_GPU_WORDS as usize) {
                it[25] = (f(it[25]) * opacity).to_bits();
            }
        }
    }
}

fn place_items_into(items: &[u32], groups: &[Option<[f32; 2]>], origin: (f32, f32), out: &mut Vec<u32>) {
    let iw = LABEL_ITEM_WORDS as usize;
    'items: for it in items.chunks_exact(iw) {
        let kind = it[0];
        let mut pts = [[0f32; 2]; 3];
        for k in 0..3 {
            let g = it[1 + k];
            let o = [f(it[4 + k * 2]), f(it[5 + k * 2])];
            // A box's and a sprite's second point is a size, not a place.
            if (kind == LABEL_BOX || kind == LABEL_SPRITE) && k > 0 {
                pts[k] = o;
                continue;
            }
            if kind != LABEL_TRI && k == 2 {
                continue;
            }
            let at = if g == LABEL_NONE {
                [0.0, 0.0]
            } else {
                match groups.get(g as usize).copied().flatten() {
                    Some(p) => p,
                    None => continue 'items,
                }
            };
            pts[k] = [at[0] + o[0] + origin.0, at[1] + o[1] + origin.1];
        }
        let mut w = [0u32; LABEL_GPU_WORDS as usize];
        for k in 0..3 {
            w[k * 2] = pts[k][0].to_bits();
            w[k * 2 + 1] = pts[k][1].to_bits();
        }
        w[6] = kind;
        w[8..12].copy_from_slice(&it[10..14]);
        w[12..16].copy_from_slice(&it[14..18]);
        let clip = [f(it[18]) + origin.0, f(it[19]) + origin.1, f(it[20]) + origin.0, f(it[21]) + origin.1];
        for k in 0..4 {
            w[16 + k] = clip[k].to_bits();
        }
        w[20..26].copy_from_slice(&it[22..28]);
        out.extend_from_slice(&w);
    }
}

pub struct Labels {
    layout: wgpu::BindGroupLayout,
    pipe: wgpu::RenderPipeline,
    sampler: wgpu::Sampler,
    atlas: (wgpu::Texture, wgpu::TextureView),
    side: u32,
    items: Option<wgpu::Buffer>,
    view: wgpu::Buffer,
    /// The last labels the page sent, drawn over every picture until new ones come, and their items.
    current: Option<Arc<LabelFrame>>,
    items_now: Arc<Vec<u32>>,
    /// The kept visuals by id (`LABEL_USES`), as whole items.
    visuals: HashMap<u32, Vec<u32>>,
}

impl Labels {
    pub fn new(device: &wgpu::Device, out_format: wgpu::TextureFormat) -> Self {
        let module = crate::renderer::module(device, "labels", W_LABELS);
        let entry = |binding: u32, ty: wgpu::BindingType| wgpu::BindGroupLayoutEntry { binding, visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT, ty, count: None };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("labels"),
            entries: &[
                entry(0, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }),
                entry(1, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None }),
                entry(2, wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }),
                entry(3, wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering)),
            ],
        });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("labels"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
        let blend = wgpu::BlendState {
            color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
            alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
        };
        let pipe = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("labels"),
            layout: Some(&pl),
            vertex: wgpu::VertexState { module: &module, entry_point: Some("vsLabel"), buffers: &[], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some("fsLabel"),
                targets: &[Some(wgpu::ColorTargetState { format: out_format, blend: Some(blend), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleList, ..Default::default() },
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("labels"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let view = device.create_buffer(&wgpu::BufferDescriptor { label: Some("labels view"), size: 16, usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        let atlas = Self::make_atlas(device, DEFAULT_ATLAS);
        Self { layout, pipe, sampler, atlas, side: DEFAULT_ATLAS, items: None, view, current: None, items_now: Arc::new(Vec::new()), visuals: HashMap::new() }
    }

    fn make_atlas(device: &wgpu::Device, side: u32) -> (wgpu::Texture, wgpu::TextureView) {
        tex2d(device, "label atlas", side, side, wgpu::TextureFormat::Rgba8Unorm, wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST)
    }

    /// A packet's labels: its atlas texels written, its set kept.
    pub fn take(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, l: &Arc<LabelFrame>) {
        if l.atlas_side != self.side {
            self.atlas = Self::make_atlas(device, l.atlas_side);
            self.side = l.atlas_side;
        }
        for p in &l.patches {
            if p.w == 0 || p.h == 0 {
                continue;
            }
            queue.write_texture(
                wgpu::TexelCopyTextureInfo { texture: &self.atlas.0, mip_level: 0, origin: wgpu::Origin3d { x: p.x, y: p.y, z: 0 }, aspect: wgpu::TextureAspect::All },
                bytemuck::cast_slice(&p.texels),
                wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(p.w * 4), rows_per_image: Some(p.h) },
                wgpu::Extent3d { width: p.w, height: p.h, depth_or_array_layers: 1 },
            );
        }
        if let Some(items) = &l.items {
            self.items_now = items.clone();
        }
        keep_visuals(&mut self.visuals, l);
        self.current = Some(l.clone());
    }

    /// Whether there is anything to draw.
    pub fn any(&self) -> bool {
        self.current.as_ref().is_some_and(|l| !self.items_now.is_empty() || !l.uses.is_empty())
    }

    /// Lets the labels go (a new page, the viewport hidden).
    pub fn clear(&mut self) {
        self.current = None;
        self.items_now = Arc::new(Vec::new());
        // The kept visuals stay, as the atlas does: the page refers to them until it starts the atlas over.
    }

    /// Over the finished picture in `out`: every item placed by `view_proj` (the camera that
    /// picture was drawn with), the canvas at `origin` and `size` in the surface (`out_size`).
    #[allow(clippy::too_many_arguments)]
    pub fn draw(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, encoder: &mut wgpu::CommandEncoder, out: &wgpu::TextureView, out_size: (u32, u32), view_proj: &[f32], origin: (f32, f32), size: (f32, f32)) {
        let Some(l) = self.current.clone() else { return };
        if self.items_now.is_empty() && l.uses.is_empty() {
            return;
        }
        let groups = place_groups(&l, view_proj, size);
        let mut gpu = place_items(&self.items_now, &groups, origin);
        if !l.uses.is_empty() {
            let anchors = place_anchors(&l, view_proj, size);
            place_uses(&l.uses, &self.visuals, &anchors, origin, &mut gpu);
        }
        let n = gpu.len() / LABEL_GPU_WORDS as usize;
        if n == 0 {
            return;
        }
        let bytes = (gpu.len() * 4) as u64;
        if self.items.as_ref().is_none_or(|b| b.size() < bytes) {
            self.items = Some(device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("label items"),
                size: bytes.next_power_of_two().max(4096),
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }));
        }
        let buf = self.items.as_ref().unwrap();
        queue.write_buffer(buf, 0, bytemuck::cast_slice(&gpu));
        queue.write_buffer(&self.view, 0, bytemuck::cast_slice(&[out_size.0 as f32, out_size.1 as f32, 0.0, 0.0]));
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("labels"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: self.view.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: buf, offset: 0, size: wgpu::BufferSize::new(bytes) }) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&self.atlas.1) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&self.sampler) },
            ],
        });
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("labels"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment { view: out, resolve_target: None, depth_slice: None, ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store } })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        // Only the canvas's part of the surface, as the page's layers are cut to it.
        let x0 = origin.0.max(0.0) as u32;
        let y0 = origin.1.max(0.0) as u32;
        let x1 = ((origin.0 + size.0) as u32).min(out_size.0);
        let y1 = ((origin.1 + size.1) as u32).min(out_size.1);
        if x1 <= x0 || y1 <= y0 {
            return;
        }
        pass.set_scissor_rect(x0, y0, x1 - x0, y1 - y0);
        pass.set_pipeline(&self.pipe);
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..6, 0..n as u32);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(l: &[f32]) -> Vec<u32> {
        l.iter().map(|v| v.to_bits()).collect()
    }

    /// A section with one anchor, one snapped group and one box.
    fn section(anchor: [f32; 3], offset: [f32; 2]) -> Vec<u32> {
        let mut w = vec![0, 256, 0];
        for v in [10.0f64, 20.0, 30.0] {
            let b = v.to_bits();
            w.push(b as u32);
            w.push((b >> 32) as u32);
        }
        w.push(1);
        w.extend(words(&anchor));
        w.push(1);
        w.extend([0, offset[0].to_bits(), offset[1].to_bits(), LABEL_SNAP]);
        w.push(1);
        let mut it = vec![0u32; LABEL_ITEM_WORDS as usize];
        it[0] = LABEL_BOX;
        it[1] = 0;
        it[2] = LABEL_NONE;
        it[3] = LABEL_NONE;
        it[6] = 40f32.to_bits();
        it[7] = 12f32.to_bits();
        it[20] = 1e6f32.to_bits();
        it[21] = 1e6f32.to_bits();
        it[27] = 1f32.to_bits();
        w.extend(it);
        w
    }

    #[test]
    fn anchors_project_with_the_camera_drawn() {
        // Identity view-projection: clip = world; the anchor at base + (0.5 - 10, ...) lands at x 0.5.
        let id: Vec<f32> = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
        let l = read(&section([-9.5, -20.0, -29.5], [2.3, -4.6])).unwrap();
        let g = place_groups(&l, &id, (200.0, 100.0));
        // x: (0.5 * 0.5 + 0.5) * 200 = 150, + 2.3 rounded; y: (1 - 0.5) * 100 = 50, - 4.6 rounded.
        assert_eq!(g[0], Some([152.0, 45.0]));
        let items = place_items(l.items.as_deref().unwrap(), &g, (7.0, 3.0));
        assert_eq!(items.len(), LABEL_GPU_WORDS as usize);
        assert_eq!(f32::from_bits(items[0]), 159.0);
        assert_eq!(f32::from_bits(items[1]), 48.0);
        assert_eq!(f32::from_bits(items[2]), 40.0);
        assert_eq!(f32::from_bits(items[3]), 12.0);
    }

    #[test]
    fn a_label_behind_the_camera_is_left_out() {
        let mut m = vec![0.0f32; 16];
        m[0] = 1.0;
        m[5] = 1.0;
        // w = -z: the anchor at z > 0 is behind.
        m[11] = -1.0;
        let l = read(&section([0.0, 0.0, 10.0], [0.0, 0.0])).unwrap();
        let g = place_groups(&l, &m, (100.0, 100.0));
        assert_eq!(g[0], None);
        assert!(place_items(l.items.as_deref().unwrap(), &g, (0.0, 0.0)).is_empty());
    }

    /// A section with no groups or items: one kept visual (a box, then a sprite) and two uses of it.
    fn visual_section(flags: u32) -> Vec<u32> {
        let mut w = vec![flags | LABEL_USES, 256, 0];
        for v in [0.0f64, 0.0, 0.0] {
            let b = v.to_bits();
            w.push(b as u32);
            w.push((b >> 32) as u32);
        }
        // Two anchors; no groups, no items.
        w.push(2);
        w.extend(words(&[0.0, 0.0, 0.0, 0.5, 0.0, 0.0]));
        w.push(0);
        w.push(0);
        // One visual, id 7: a run of one box, a run of one sprite, a run of one glyph.
        w.push(1);
        w.push(7);
        w.push(3);
        w.extend([LABEL_RUN_ITEMS, 1]);
        let mut it = vec![0u32; LABEL_ITEM_WORDS as usize];
        it[0] = LABEL_BOX;
        it[2] = LABEL_NONE;
        it[3] = LABEL_NONE;
        it[6] = 40f32.to_bits();
        it[7] = 12f32.to_bits();
        it[18] = (-1e7f32).to_bits();
        it[19] = (-1e7f32).to_bits();
        it[20] = 1e7f32.to_bits();
        it[21] = 1e7f32.to_bits();
        it[27] = 1f32.to_bits();
        w.extend(it);
        w.extend([LABEL_RUN_SPRITES, 1]);
        w.extend([3.0f32.to_bits(), (-9.0f32).to_bits(), 10 | (20 << 16), 6 | (8 << 16), 0xff00ffff]);
        // The glyph: at (-4, 5) from the visual's top left, tinted as the run says.
        w.extend([LABEL_RUN_GLYPHS, 1, 0x80ffffff]);
        w.extend([(-4i16 as u16 as u32) | (5 << 16), 30 | (40 << 16), 7 | (9 << 16)]);
        // Nothing let go; two uses: anchor 0 at (2.4, 1.6), anchor 1 at half opacity.
        w.push(0);
        w.push(2);
        w.extend([7, 0, 2.4f32.to_bits(), 1.6f32.to_bits(), 1f32.to_bits()]);
        w.extend([7, 1, 0f32.to_bits(), 0f32.to_bits(), 0.5f32.to_bits()]);
        w
    }

    #[test]
    fn kept_visuals_are_placed_by_each_use() {
        let id: Vec<f32> = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
        let l = read(&visual_section(0)).unwrap();
        assert_eq!(l.defs.len(), 1);
        assert_eq!(l.defs[0].1.len(), 3 * LABEL_ITEM_WORDS as usize);
        let mut visuals = HashMap::new();
        keep_visuals(&mut visuals, &l);
        let anchors = place_anchors(&l, &id, (200.0, 100.0));
        let mut out = Vec::new();
        place_uses(&l.uses, &visuals, &anchors, (0.0, 0.0), &mut out);
        let g = LABEL_GPU_WORDS as usize;
        assert_eq!(out.len(), 6 * g);
        // Anchor 0 lands at (100, 50); the use's offset rounded with it: (102, 52).
        assert_eq!((f32::from_bits(out[0]), f32::from_bits(out[1])), (102.0, 52.0));
        // The sprite: its offset from the use, its texels and size from the packed words, its tint.
        let s = &out[g..2 * g];
        assert_eq!((f32::from_bits(s[0]), f32::from_bits(s[1])), (105.0, 43.0));
        assert_eq!((f32::from_bits(s[2]), f32::from_bits(s[3])), (6.0, 8.0));
        assert_eq!(s[6], LABEL_SPRITE);
        assert_eq!((f32::from_bits(s[8]), f32::from_bits(s[9]), f32::from_bits(s[10]), f32::from_bits(s[11])), (10.0, 20.0, 6.0, 8.0));
        assert_eq!(s[20], 0xff00ffff);
        assert_eq!(f32::from_bits(s[25]), 1.0);
        // The glyph: its whole-pixel offset (signed), texels and size, the run's tint.
        let gl = &out[2 * g..3 * g];
        assert_eq!((f32::from_bits(gl[0]), f32::from_bits(gl[1])), (98.0, 57.0));
        assert_eq!((f32::from_bits(gl[2]), f32::from_bits(gl[3])), (7.0, 9.0));
        assert_eq!(gl[6], LABEL_SPRITE);
        assert_eq!((f32::from_bits(gl[8]), f32::from_bits(gl[9]), f32::from_bits(gl[10]), f32::from_bits(gl[11])), (30.0, 40.0, 7.0, 9.0));
        assert_eq!(gl[20], 0x80ffffff);
        // The second use: anchor 1 at x (0.75) * 200 = 150, at half opacity.
        assert_eq!(f32::from_bits(out[3 * g]), 150.0);
        assert_eq!(f32::from_bits(out[3 * g + 25]), 0.5);
        assert_eq!(f32::from_bits(out[5 * g + 25]), 0.5);
    }

    #[test]
    fn kept_visuals_go_with_the_atlas_and_when_let_go() {
        let mut visuals = HashMap::new();
        keep_visuals(&mut visuals, &read(&visual_section(0)).unwrap());
        assert!(visuals.contains_key(&7));
        // A use of a visual the viewport does not have is left out, not an error.
        let l = read(&visual_section(0)).unwrap();
        let mut out = Vec::new();
        place_uses(&l.uses, &HashMap::new(), &[Some([0.0, 0.0]), Some([0.0, 0.0])], (0.0, 0.0), &mut out);
        assert!(out.is_empty());
        // Let go by id.
        keep_visuals(&mut visuals, &LabelFrame { drops: vec![7], ..Default::default() });
        assert!(visuals.is_empty());
        // A start over of the atlas forgets them before the section's own are kept.
        visuals.insert(3, vec![]);
        keep_visuals(&mut visuals, &read(&visual_section(LABEL_ATLAS_RESET)).unwrap());
        assert!(!visuals.contains_key(&3) && visuals.contains_key(&7));
    }

    #[test]
    fn a_short_section_is_an_error() {
        let w = section([0.0; 3], [0.0; 2]);
        assert!(read(&w[..w.len() - 3]).is_err());
    }
}
