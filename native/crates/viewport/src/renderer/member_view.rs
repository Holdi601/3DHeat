//! A session member's view, drawn by the host for the video fallback (Stage 8):
//! the host page's last packet as seen from the member's camera, at the
//! member's size, into targets of its own. The renderer's per-view state
//! (scene, depth, heat targets, the binning grid, the accumulation, the last
//! packet, the counters, the read-backs the page waits on) is swapped out for
//! the member's while it draws and put back after, so the host's view and its
//! accumulation stay exactly as they were.
//!
//! The heat: the page builds the host's heat over several frames (a sampled
//! base, then running-mean samples, or the tail rows of a growing window, or a
//! moving average while a window slides), each packet carrying only that
//! frame's part. A member's camera sees none of the host's buffer, so the
//! host's parts are kept (`HeatLog`: the base since the last start-over, the
//! mean samples after it, the tails) and each member's view rebuilds the same
//! heat for its own camera: the base and the tails at once when it starts or
//! its camera moved, then the samples it has not taken yet, one a frame.

use super::*;
use crate::packet::PlanEntry;

/// A member's camera as the video stream hands it over.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MemberCamera {
    /// World to camera, column-major, as the member's engine has it (its mirror included).
    pub view: [f32; 16],
    /// Vertical field of view, degrees.
    pub fov: f32,
    pub ortho: bool,
    pub ortho_height: f32,
    pub width: u32,
    pub height: u32,
    /// The host's own camera (a stream shared by members who follow the host): `view` and the
    /// projection are the host's, the picture keeps the host's shape within `width` x `height`.
    pub follow_host: bool,
    /// The member's own "Figure detail distance" (0: the host's): its figures keep their detailed
    /// builds this much further away than the thresholds say (`figures/detail.ts`).
    pub detail: f32,
}

/// The host's heat as the page built it since its last start-over (`accum`: 0 reset, 1 mean,
/// 2 moving average, 3 extend): what a member's view needs to build the same for its camera.
#[derive(Default)]
pub(crate) struct HeatLog {
    /// Counts the start-overs (a reset, or a moving-average sample).
    pub gen: u64,
    /// The start-over's plan and sample weight; a moving average's latest sample and its alpha.
    pub base: Option<(Vec<PlanEntry>, f32)>,
    pub ema_alpha: Option<f32>,
    /// Moving-average samples since its start.
    pub ema_seq: u64,
    /// Running-mean samples after the base.
    pub means: Vec<(Vec<PlanEntry>, f32)>,
    /// A growing window's tails after the base, and their weight.
    pub tails: Vec<PlanEntry>,
    pub tail_weight: f32,
}

/// Mean samples kept at most (the page converges in fewer).
const MAX_MEANS: usize = 64;
/// Tail blocks a member's frame takes at least.
const MIN_TAIL_BLOCKS: usize = 256;

impl HeatLog {
    /// The host's packet `p` drawn: its part of the heat noted.
    pub fn note(&mut self, p: &Packet) {
        let accum = p.f(F_ACCUM) as u32;
        let weight = p.f(F_SAMPLE_WEIGHT);
        match accum {
            0 => {
                self.gen += 1;
                self.base = Some((p.plan.clone(), weight));
                self.ema_alpha = None;
                self.means.clear();
                self.tails.clear();
            }
            1 => {
                if !p.plan.is_empty() && p.f(F_BLEND_ALPHA) > 0.0 && self.means.len() < MAX_MEANS {
                    self.means.push((p.plan.clone(), weight));
                }
            }
            2 => {
                // A sliding window's samples: one start, then each blended in.
                if self.ema_alpha.is_none() {
                    self.gen += 1;
                    self.ema_seq = 0;
                    self.means.clear();
                    self.tails.clear();
                } else {
                    self.ema_seq += 1;
                }
                self.base = Some((p.plan.clone(), weight));
                self.ema_alpha = Some(p.f(F_BLEND_ALPHA));
            }
            3 => {
                self.tails.extend(p.plan.iter().cloned());
                self.tail_weight = weight;
            }
            _ => {}
        }
    }
}

/// How far a member's view has taken the host's heat.
#[derive(Default, Clone, Copy, PartialEq)]
struct HeatSeen {
    gen: u64,
    means: usize,
    tails: usize,
    ema: u64,
    /// Samples merged into the running mean.
    n: u32,
}

/// What a member's view keeps between its frames.
pub struct ViewState {
    width: u32,
    height: u32,
    heat_w: u32,
    heat_h: u32,
    heat_format: wgpu::TextureFormat,
    scene: Option<(wgpu::Texture, wgpu::TextureView)>,
    depth: Option<(wgpu::Texture, wgpu::TextureView)>,
    struct_depth: Option<(wgpu::Texture, wgpu::TextureView)>,
    heat_sets: Vec<((u32, u32, wgpu::TextureFormat), HeatSet)>,
    grid: Option<BinGrid>,
    bins: Option<wgpu::Buffer>,
    last_frame: Option<Packet>,
    binned: bool,
    /// The occlusion's peeled layers and the direction field: sized to the view, and the
    /// field is smoothed from frame to frame, so a member's never mixes into the host's.
    occ_layers: Vec<(wgpu::Texture, wgpu::TextureView)>,
    occ_size: (u32, u32),
    dir_field: Option<crate::heatmodes::Field>,
    /// The host's heat taken so far, and the camera it was drawn for.
    seen: HeatSeen,
    seen_vp: [f32; 16],
    seen_size: (u32, u32),
    /// The size its targets were made for (`prepare_member`).
    prepared: (u32, u32),
    /// The tactical display's textures at this view's size (`Post::swap_targets`).
    post: crate::post::PostTargets,
    /// The cloud's and the bars' pictures (`WorldViewTargets`): a member's are never the host's.
    world: super::world_heat::WorldViewTargets,
}

impl Default for ViewState {
    fn default() -> Self {
        Self {
            width: 0,
            height: 0,
            heat_w: 0,
            heat_h: 0,
            heat_format: wgpu::TextureFormat::R16Float,
            scene: None,
            depth: None,
            struct_depth: None,
            heat_sets: Vec::new(),
            grid: None,
            bins: None,
            last_frame: None,
            binned: false,
            occ_layers: Vec::new(),
            occ_size: (0, 0),
            dir_field: None,
            seen: HeatSeen::default(),
            seen_vp: [0.0; 16],
            seen_size: (0, 0),
            prepared: (0, 0),
            post: Default::default(),
            world: Default::default(),
        }
    }
}

/// `a * b`, column-major 4x4.
fn mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut o = [0f64; 16];
    for c in 0..4 {
        for r in 0..4 {
            o[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    o
}

/// The projection three.js makes for the member's camera (`FlyCamera.update`), WebGL depth,
/// with the host's near and far: perspective, or parallel with the scene behind the camera too.
fn projection(cam: &MemberCamera, near: f64, far: f64) -> [f64; 16] {
    let aspect = cam.width as f64 / cam.height.max(1) as f64;
    let mut m = [0f64; 16];
    if cam.ortho {
        let half_h = (cam.ortho_height as f64 * 0.5).max(1e-3);
        let half_w = half_h * aspect;
        // `orthoBack` is the scene's far distance in a parallel view.
        let n = near - far;
        m[0] = 1.0 / half_w;
        m[5] = 1.0 / half_h;
        m[10] = -2.0 / (far - n);
        m[14] = -(far + n) / (far - n);
        m[15] = 1.0;
    } else {
        let top = near * (cam.fov as f64 * 0.5).to_radians().tan();
        let right = top * aspect;
        m[0] = near / right;
        m[5] = near / top;
        m[10] = -(far + near) / (far - near);
        m[11] = -1.0;
        m[14] = -2.0 * far * near / (far - near);
    }
    m
}

/// The inverse of a column-major 4x4, or None when it has none.
fn invert(m: &[f64; 16]) -> Option<[f64; 16]> {
    let mut inv = [0f64; 16];
    inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
    inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
    inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
    inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
    inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
    inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
    inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
    inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
    inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
    inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
    inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
    inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
    inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
    inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
    inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
    inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
    let det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
    if det.abs() < 1e-300 || !det.is_finite() {
        return None;
    }
    Some(inv.map(|x| x / det))
}

/// The tactical display's uniform block (`packPostUniforms`) with the camera's numbers set for the
/// member's: its place, its right and up axes over the projection's scale, its forward axis, the
/// projection's kind and the picture's pixel size. The rest (spacings, fog, colours) is the scene's.
pub(crate) fn member_post(block: &mut [f32], view: &[f64; 16], proj: &[f64; 16], pos: [f64; 3], cam: &MemberCamera) {
    if block.len() < 18 {
        return;
    }
    let sx = 1.0 / if proj[0] != 0.0 { proj[0] } else { 1.0 };
    let sy = 1.0 / if proj[5] != 0.0 { proj[5] } else { 1.0 };
    for i in 0..3 {
        block[i] = pos[i] as f32;
        // Column-major view: its rows are the camera's axes in the world.
        block[4 + i] = (view[i * 4] * sx) as f32;
        block[8 + i] = (view[i * 4 + 1] * sy) as f32;
        block[12 + i] = -view[i * 4 + 2] as f32;
    }
    block[15] = if cam.ortho { 0.0 } else { 1.0 };
    block[16] = 1.0 / cam.width.max(1) as f32;
    block[17] = 1.0 / cam.height.max(1) as f32;
}

/// The GPU tracks' place uniform (`writeTracksUniform`) with the member's camera: its view, its
/// place, and the pixels a unit takes in its picture (focal length or the parallel view's units a
/// pixel), which decide each unit's build, its least size on screen and whether it is a dart.
pub(crate) fn member_tracks(uniform: &mut [u32], vp: &[f64; 16], pos: [f64; 3], cam: &MemberCamera) {
    if uniform.len() < 22 {
        return;
    }
    // The view relative to the camera as the shader takes it off (`relView.ts`).
    let eye = pos.map(|x| x as f32);
    for (i, v) in moved(vp, eye.map(|x| x as f64)).iter().enumerate() {
        uniform[i] = (*v as f32).to_bits();
    }
    for i in 0..3 {
        uniform[16 + i] = eye[i].to_bits();
    }
    let h = cam.height.max(1) as f64;
    let (focal, ortho) = if cam.ortho { (0.0, cam.ortho_height as f64 / h) } else { (h / (2.0 * ((cam.fov as f64).clamp(1.0, 179.0).to_radians() * 0.5).tan()), 0.0) };
    uniform[20] = (focal as f32).to_bits();
    uniform[21] = (ortho as f32).to_bits();
    // The full builds' threshold (lod.z, the host's governed one) scaled by the member's own detail
    // distance against the host's (slot 43, `gpuLayout.ts`): each member's detail is its own.
    if uniform.len() > 43 {
        let host = f32::from_bits(uniform[43]);
        if cam.detail > 0.0 && host > 0.0 && host.is_finite() {
            let full = f32::from_bits(uniform[26]) * host / cam.detail;
            if full.is_finite() {
                uniform[26] = full.to_bits();
            }
        }
    }
}

/// `m` times a translation by `o`: the same view for places given relative to `o`.
fn moved(m: &[f64; 16], o: [f64; 3]) -> [f64; 16] {
    let mut out = *m;
    for r in 0..4 {
        out[12 + r] += (0..3).map(|k| m[k * 4 + r] * o[k]).sum::<f64>();
    }
    out
}

/// WebGL depth to reverse-Z (`REVERSE_Z_REMAP`): z' = (w - z) / 2.
const REMAP: [f64; 16] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, -0.5, 0.0, 0.0, 0.0, 0.5, 1.0];

impl Renderer {
    /// The host page's last packet seen from `cam`, or None before the page sent one: everything
    /// the host's view draws - the heat, the figures and glyphs, trails, the objectives' marks and
    /// lines, capture zones, spawn marks, volume contours, engagement ranges - with the camera's
    /// numbers in each part set for the member's. The tables and meshes the host's packets brought
    /// are the renderer's already: not taken again.
    pub fn member_packet(&self, cam: &MemberCamera, member: u64) -> Option<Packet> {
        let mut p = self.last_frame.clone()?;
        // The members' own figures (`memberFigures.ts`): this member's in place of the host's below.
        let own = p.members.iter().find(|m| m.id == member).cloned();
        p.members = Default::default();
        // Its scene triangles (`memberEffects.ts`): the fires and hit marks from its own camera, in place of the
        // host's - from the host's camera a mark grew in the member's picture as the host flew away (2026-12-20).
        if let Some((_, t)) = p.member_tris.iter().find(|(id, _)| *id == member) {
            p.tris = t.clone();
        }
        p.member_tris = Default::default();
        p.color_lut = None;
        p.curve_lut = None;
        p.signs = None;
        p.filters = None;
        p.volumes = None;
        if let Some(t) = p.top.as_mut() {
            t.static_data = None;
            t.tris_data = None;
            t.ground_data = None;
        }
        if let Some(k) = p.scene_static.as_mut() {
            k.data = None;
        }
        if let Some(o) = p.overlays.as_mut() {
            if let Some(z) = o.zones.as_mut() {
                z.verts = None;
            }
            if let Some(s) = o.spawns.as_mut() {
                s.data = None;
            }
        }
        if let Some(r) = p.ranges.as_mut() {
            r.mesh = None;
            // The units' views are the host's to take; the member's view draws what they hold.
            r.captures.clear();
        }
        // The tactical display's screen pass: the host's, its camera's numbers set for the member's below
        // (`member_post`); `draw_member` puts it in place of the host's while the member's view draws.
        p.post = self.post_frame.clone().map(Some);
        // The host's world heat is shown, not taken again: its rows are in the grid already.
        if let Some(w) = p.world.as_mut() {
            w.plan.clear();
            w.flags &= !(WORLD_RESET | WORLD_PUBLISH);
            w.edges = None;
            w.fold = None;
        }
        if p.world.as_ref().is_some_and(|w| w.release) {
            p.world = None;
        }
        let f = p.frame.as_mut()?;
        let (near, far) = (f[F_NEAR] as f64, f[F_FAR] as f64);
        if !(near.is_finite() && far.is_finite() && far > near && near > 0.0) {
            return None;
        }
        if cam.follow_host {
            f[F_WIDTH] = cam.width as f32;
            f[F_HEIGHT] = cam.height as f32;
            f[F_VIEW_X] = 0.0;
            f[F_VIEW_Y] = 0.0;
            f[F_COMPOSITE_ONLY] = 0.0;
            // The host's camera: the camera's numbers in the overlays and ranges stay as they are; the
            // screen pass's pixel size is the picture's.
            if let Some(Some(post)) = p.post.as_mut() {
                if post.block.len() >= 18 {
                    post.block[16] = 1.0 / cam.width.max(1) as f32;
                    post.block[17] = 1.0 / cam.height.max(1) as f32;
                }
            }
            return Some(p);
        }
        let v: [f64; 16] = cam.view.map(|x| x as f64);
        let proj = projection(cam, near, far);
        let vp = mul(&REMAP, &mul(&proj, &v));
        // The camera's position: the view's inverse translation (-R^T t); its axis: the view's third row, negated.
        let pos = [0, 1, 2].map(|i| -(v[i * 4] * v[12] + v[i * 4 + 1] * v[13] + v[i * 4 + 2] * v[14]));
        let fwd = [-v[2], -v[6], -v[10]];
        for i in 0..16 {
            f[F_VIEW_PROJ + i] = vp[i] as f32;
        }
        for i in 0..3 {
            f[F_CAMERA_POS + i] = pos[i] as f32;
            f[F_CAMERA_FORWARD + i] = fwd[i] as f32;
        }
        f[F_PROJ5] = proj[5] as f32;
        f[F_PERSPECTIVE] = if cam.ortho { 0.0 } else { 1.0 };
        f[F_WIDTH] = cam.width as f32;
        f[F_HEIGHT] = cam.height as f32;
        f[F_VIEW_X] = 0.0;
        f[F_VIEW_Y] = 0.0;
        f[F_COMPOSITE_ONLY] = 0.0;
        // The screen pass from the member's camera (`packPostUniforms`).
        if let Some(Some(post)) = p.post.as_mut() {
            member_post(&mut post.block, &v, &proj, pos, cam);
        }
        // The GPU tracks place, size and pick each unit's build from the member's camera, not the host's.
        if let Some(t) = p.tracks.as_mut() {
            member_tracks(&mut t.uniform, &vp, pos, cam);
        }
        // The figures the page built from this member's camera (`memberFigures.ts`), when it did.
        if let Some(m) = own {
            p.figures = m.figures;
            p.instances = m.instances;
            p.cubes = m.cubes;
            match (m.glyphs, p.glyphs.as_mut()) {
                (Some(g), _) => p.glyphs = Some(g),
                (None, Some(g)) => g.instances.clear(),
                (None, None) => {}
            }
        }
        // The figures' view relative to the host's origin (their instances are relative to it).
        let o = [f[F_ORIGIN] as f64, f[F_ORIGIN + 1] as f64, f[F_ORIGIN + 2] as f64];
        let rel64 = moved(&vp, o);
        let rel = rel64.map(|x| x as f32);
        f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&rel);
        // The ranges' shells: the view relative to the origin and the camera there
        // (`writeRanges`); their ground: the same view, the origin in its own lanes.
        if let Some(r) = p.ranges.as_mut() {
            if r.shell_uniform.len() >= 19 {
                r.shell_uniform[..16].copy_from_slice(&rel);
                for i in 0..3 {
                    r.shell_uniform[16 + i] = (pos[i] - o[i]) as f32;
                }
            }
            if let Some(g) = r.ground.as_mut().filter(|g| g.len() >= 16) {
                g[..16].copy_from_slice(&rel);
            }
        }
        // The volumes' contours: the inverse of the view relative to the origin (`writeOverlays`).
        if let Some(c) = p.overlays.as_mut().and_then(|o| o.contours.as_mut()) {
            if let (Some(inv), true) = (invert(&rel64), c.inv.len() >= 16) {
                for i in 0..16 {
                    c.inv[i] = inv[i] as f32;
                }
            }
        }
        Some(p)
    }

    fn swap_view(&mut self, s: &mut ViewState) {
        std::mem::swap(&mut self.width, &mut s.width);
        std::mem::swap(&mut self.height, &mut s.height);
        std::mem::swap(&mut self.heat_w, &mut s.heat_w);
        std::mem::swap(&mut self.heat_h, &mut s.heat_h);
        std::mem::swap(&mut self.heat_format, &mut s.heat_format);
        std::mem::swap(&mut self.scene, &mut s.scene);
        std::mem::swap(&mut self.depth, &mut s.depth);
        std::mem::swap(&mut self.struct_depth, &mut s.struct_depth);
        std::mem::swap(&mut self.heat_sets, &mut s.heat_sets);
        std::mem::swap(&mut self.last_frame, &mut s.last_frame);
        std::mem::swap(&mut self.binned, &mut s.binned);
        std::mem::swap(&mut self.occ.layers, &mut s.occ_layers);
        std::mem::swap(&mut self.occ.layers_size, &mut s.occ_size);
        std::mem::swap(&mut self.modes.field, &mut s.dir_field);
        self.world_heat.swap_view(&mut s.world);
        if let Some(b) = self.bin.as_mut() {
            std::mem::swap(&mut b.grid, &mut s.grid);
            std::mem::swap(&mut b.bins, &mut s.bins);
        }
        // The tactical display's textures are the picture's size: each view keeps its own.
        if let Some(post) = self.post.as_mut() {
            post.swap_targets(&mut s.post);
        }
    }

    /// The size of the host's view in its page (the canvas, not the window): a shared stream keeps its shape.
    pub fn host_view_size(&self) -> (u32, u32) {
        self.last_frame.as_ref().map(|p| (p.f(F_WIDTH) as u32, p.f(F_HEIGHT) as u32)).unwrap_or((0, 0))
    }

    /// Makes the member's targets for `p` (from `member_packet`) without drawing; false when they
    /// are made already. Its first frame then costs the host one gap for the making and the next
    /// for the drawing, never both in one.
    pub fn prepare_member(&mut self, state: &mut ViewState, p: &Packet) -> bool {
        let size = ((p.f(F_WIDTH) as u32).max(1), (p.f(F_HEIGHT) as u32).max(1));
        if state.prepared == size {
            return false;
        }
        self.swap_view(state);
        let channels = if p.flag(F_TEAM_COLORS) || p.flag(F_RATE_ON) { 4 } else { 1 };
        self.ensure_targets(size.0, size.1, p.f(F_HEAT_SCALE).max(1e-3), channels);
        self.swap_view(state);
        state.prepared = size;
        true
    }

    /// The packets that build the host's heat for this member's camera: the base and the tails
    /// at once when the view starts, its camera or size changed, or the host started over; else
    /// the next mean sample it has not taken, the new tails, or a moving average's latest sample.
    fn member_heat(&self, state: &mut ViewState, p: &Packet, size: (u32, u32)) -> Vec<Packet> {
        let log = &self.heat_log;
        let Some(f) = p.frame.as_ref() else { return vec![p.clone()] };
        if p.f(F_MODE) as u32 == 4 || p.flag(F_COMPOSITE_ONLY) {
            return vec![p.clone()];
        }
        let Some((base, base_w)) = log.base.as_ref() else { return vec![p.clone()] };
        let vp: [f32; 16] = f[F_VIEW_PROJ..F_VIEW_PROJ + 16].try_into().unwrap();
        let with = |plan: &[PlanEntry], accum: f32, weight: f32, alpha: f32| {
            let mut q = p.clone();
            q.plan = plan.to_vec();
            let fr = q.frame.as_mut().unwrap();
            fr[F_ACCUM] = accum;
            fr[F_SAMPLE_WEIGHT] = weight;
            fr[F_BLEND_ALPHA] = alpha;
            q
        };
        let moved = vp != state.seen_vp || size != state.seen_size;
        let mut out = Vec::new();
        // At most a base's worth of tail blocks a frame (the host's own budget for a frame), so a
        // long-grown window is caught up over a few of the member's frames, not in one.
        let budget = base.iter().map(|e| e.starts.len()).sum::<usize>().max(MIN_TAIL_BLOCKS);
        let tails_from = |from: usize| {
            let mut n = 0;
            let mut to = from;
            while to < log.tails.len() && (n == 0 || n + log.tails[to].starts.len() <= budget) {
                n += log.tails[to].starts.len();
                to += 1;
            }
            to
        };
        if moved || state.seen.gen != log.gen || state.seen.n == 0 {
            // Start over: the base; the tails follow over the next frames.
            out.push(with(base, 0.0, *base_w, 1.0));
            state.seen = HeatSeen { gen: log.gen, means: 0, tails: 0, ema: log.ema_seq, n: 1 };
        } else if let Some(alpha) = log.ema_alpha {
            // The window slid: its latest sample blended in as strongly as the host's missed ones together.
            let k = log.ema_seq.saturating_sub(state.seen.ema);
            if k > 0 {
                let a = 1.0 - (1.0 - alpha.clamp(0.0, 1.0)).powi(k.min(64) as i32);
                out.push(with(base, 2.0, *base_w, a));
                state.seen.ema = log.ema_seq;
            } else {
                out.push(with(&[], 1.0, *base_w, 0.0));
            }
        } else {
            if state.seen.means < log.means.len() {
                let (plan, w) = &log.means[state.seen.means];
                state.seen.means += 1;
                state.seen.n += 1;
                out.push(with(plan, 1.0, *w, 1.0 / state.seen.n as f32));
            }
            if state.seen.tails < log.tails.len() {
                let to = tails_from(state.seen.tails);
                out.push(with(&log.tails[state.seen.tails..to], 3.0, log.tail_weight, 1.0));
                state.seen.tails = to;
            }
            if out.is_empty() {
                // Nothing new: the scene again (figures move with the playhead), the heat kept.
                out.push(with(&[], 1.0, *base_w, 0.0));
            }
        }
        state.seen_vp = vp;
        state.seen_size = size;
        out
    }

    /// Draws `p` (from `member_packet`) into `out` with the member's own targets; the host's
    /// state, counters and waiting read-backs are untouched.
    pub fn draw_member(&mut self, state: &mut ViewState, p: &Packet, out: &wgpu::TextureView, size: (u32, u32)) {
        let packets = self.member_heat(state, p, size);
        self.swap_view(state);
        self.member_drawing = true;
        // The host's pictures asked for (`capture.rs`) wait for the host's own frame.
        let capture = std::mem::take(&mut self.captures.asks);
        let heat = std::mem::take(&mut self.pending_heat);
        let probe = self.pending_probe.take();
        let stats = std::mem::take(&mut self.stats);
        // The member's screen pass (its packets carry it, `member_packet`), the host's put back after.
        let post = std::mem::replace(&mut self.post_frame, p.post.clone().flatten());
        self.draw(&packets, out, size, false);
        self.post_frame = post;
        self.member_drawing = false;
        self.stats = stats;
        self.captures.asks = capture;
        self.pending_heat = heat;
        self.pending_probe = probe;
        self.swap_view(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// FB12-S3: a member's tactical display is drawn from its own camera, not the host's.
    #[test]
    fn member_post_takes_the_members_camera() {
        // Looking down -z from (3, 2, 40), as the page's view matrix has it.
        let cam = MemberCamera { view: [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -3.0, -2.0, -40.0, 1.0], fov: 60.0, ortho: false, ortho_height: 0.0, width: 1280, height: 720, follow_host: false, detail: 0.0 };
        let v = cam.view.map(|x| x as f64);
        let proj = projection(&cam, 1.0, 1000.0);
        let mut block = vec![9.0f32; 44];
        block[20] = 0.7; // the scene's numbers stay
        member_post(&mut block, &v, &proj, [3.0, 2.0, 40.0], &cam);
        assert_eq!(&block[0..3], &[3.0, 2.0, 40.0]);
        assert_eq!(&block[12..15], &[0.0, 0.0, -1.0]);
        let half_tan = (30f64.to_radians()).tan();
        assert!((block[9] as f64 - half_tan).abs() < 1e-6, "up over the projection's scale: {}", block[9]);
        assert!((block[4] as f64 - half_tan * 1280.0 / 720.0).abs() < 1e-5);
        assert_eq!(block[15], 1.0);
        assert_eq!(block[16], 1.0 / 1280.0);
        assert_eq!(block[20], 0.7);
    }

    /// FB12-S1/S2: the GPU tracks pick each unit's build and its least size from the member's camera.
    #[test]
    fn member_tracks_take_the_members_camera() {
        let cam = MemberCamera { view: [0.0; 16], fov: 90.0, ortho: false, ortho_height: 0.0, width: 800, height: 600, follow_host: false, detail: 0.0 };
        let mut u = vec![0u32; 48];
        u[22] = 36f32.to_bits(); // the least pixels: the host's setting, kept
        let vp: [f64; 16] = std::array::from_fn(|i| i as f64);
        member_tracks(&mut u, &vp, [1.0, 2.0, 3.0], &cam);
        assert_eq!(f32::from_bits(u[5]), 5.0);
        assert_eq!(f32::from_bits(u[18]), 3.0);
        // Relative to it: the last column holds the camera's own place seen by the plain view.
        assert_eq!(f32::from_bits(u[13]), 1.0 + 5.0 * 2.0 + 9.0 * 3.0 + 13.0);
        assert!((f32::from_bits(u[20]) - 300.0).abs() < 1e-3, "focal {}", f32::from_bits(u[20]));
        assert_eq!(f32::from_bits(u[21]), 0.0);
        assert_eq!(f32::from_bits(u[22]), 36.0);
        let ortho = MemberCamera { ortho: true, ortho_height: 120.0, ..cam };
        member_tracks(&mut u, &vp, [0.0; 3], &ortho);
        assert_eq!((f32::from_bits(u[20]), f32::from_bits(u[21])), (0.0, 0.2));
    }

    /// The full builds' threshold from the member's own detail distance, not the host's (user test 2026-12-12).
    #[test]
    fn member_tracks_take_the_members_detail_distance() {
        let cam = MemberCamera { view: [0.0; 16], fov: 90.0, ortho: false, ortho_height: 0.0, width: 800, height: 600, follow_host: false, detail: 4.0 };
        let vp: [f64; 16] = std::array::from_fn(|i| i as f64);
        let host = |full: f32, dist: f32| {
            let mut u = vec![0u32; 48];
            u[26] = full.to_bits();
            u[43] = dist.to_bits();
            u
        };
        // The host at 2 with its governor at 30 px: the member at 4 gets 15 px (twice as far).
        let mut u = host(30.0, 2.0);
        member_tracks(&mut u, &vp, [0.0; 3], &cam);
        assert_eq!(f32::from_bits(u[26]), 15.0);
        // No distance from the member (an older page), or none from the host: the host's threshold.
        for (c, h) in [(0.0, 2.0), (4.0, 0.0)] {
            let mut u = host(30.0, h);
            member_tracks(&mut u, &vp, [0.0; 3], &MemberCamera { detail: c, ..cam });
            assert_eq!(f32::from_bits(u[26]), 30.0);
        }
    }

    #[test]
    fn invert_gives_identity() {
        let cam = MemberCamera { view: [1.0, 0.0, 0.0, 0.0, 0.0, 0.8, 0.6, 0.0, 0.0, -0.6, 0.8, 0.0, 3.0, -2.0, -40.0, 1.0], fov: 50.0, ortho: false, ortho_height: 0.0, width: 1600, height: 900, follow_host: false, detail: 0.0 };
        let v = cam.view.map(|x| x as f64);
        let m = mul(&REMAP, &mul(&projection(&cam, 1.0, 1000.0), &v));
        let i = mul(&m, &invert(&m).unwrap());
        for r in 0..4 {
            for c in 0..4 {
                assert!((i[c * 4 + r] - if r == c { 1.0 } else { 0.0 }).abs() < 1e-9);
            }
        }
    }

    #[test]
    fn projection_matches_three() {
        // three.js PerspectiveCamera(50, 16/9, 1, 1000).projectionMatrix
        let cam = MemberCamera { view: [0.0; 16], fov: 50.0, ortho: false, ortho_height: 0.0, width: 1600, height: 900, follow_host: false, detail: 0.0 };
        let m = projection(&cam, 1.0, 1000.0);
        let f = 1.0 / (25f64.to_radians().tan());
        assert!((m[5] - f).abs() < 1e-9 && (m[0] - f / (16.0 / 9.0)).abs() < 1e-9);
        assert!((m[10] + 1001.0 / 999.0).abs() < 1e-9 && (m[14] + 2000.0 / 999.0).abs() < 1e-9 && m[11] == -1.0);
        // Reverse-Z: the near plane at depth 1, the far plane at 0.
        let vp = mul(&REMAP, &m);
        let depth = |z: f64| (vp[10] * z + vp[14]) / (vp[11] * z + vp[15]);
        assert!((depth(-1.0) - 1.0).abs() < 1e-9 && depth(-1000.0).abs() < 1e-9);
    }
}
