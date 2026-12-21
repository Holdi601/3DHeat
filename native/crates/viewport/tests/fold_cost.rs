//! What the heat's fold costs as sprites grow on screen (close zoom), on a real adapter: a synthetic
//! load folded at 2560 x 1440 with sprites of 4 to 32 texels, sparse (a row or two a texel) and
//! dense (ten rows a texel), each pass's GPU time from the viewport profile. A measurement, not a
//! gate (timings are the card's): `cargo test --release -p heat3d-viewport --test fold_cost --
//! --ignored --nocapture`. docs/app-limits.md quotes it.

use heat3d_viewport::generated::*;
use heat3d_viewport::loader::PageChunk;
use heat3d_viewport::packet::{NO_CUT, Packet, PlanEntry};
use heat3d_viewport::wgpu;
use heat3d_viewport::Renderer;

const W: u32 = 2560;
const H: u32 = 1440;
const CHUNK: usize = 1 << 20;

fn rows(n: usize, copies: usize) -> Vec<[f32; 2]> {
    let mut s = 7u32;
    let mut rnd = || {
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        (s >> 8) as f32 / 16_777_216.0
    };
    let distinct = n / copies;
    let mut out = Vec::with_capacity(n);
    for _ in 0..distinct {
        // Hot spots and a spread over the whole view.
        let p = if rnd() < 0.5 { [rnd(), rnd()] } else { [0.3 + 0.1 * rnd() + 0.3 * (rnd() < 0.5) as u32 as f32, 0.4 + 0.15 * rnd()] };
        for _ in 0..copies {
            out.push(p);
        }
    }
    out
}

fn chunks(rows: &[[f32; 2]]) -> Vec<PageChunk> {
    rows.chunks(CHUNK)
        .enumerate()
        .map(|(c, part)| {
            let mut positions = Vec::with_capacity(part.len() * 8);
            for r in part {
                let x = (r[0] * 65535.0).round() as u32;
                let z = (r[1] * 65535.0).round() as u32;
                positions.extend_from_slice(&(x | (32768 << 16)).to_le_bytes());
                positions.extend_from_slice(&z.to_le_bytes());
            }
            PageChunk {
                index: c,
                start: c * CHUNK,
                rows: part.len(),
                aabb_min: [0.0; 3],
                aabb_size: [1.0, 0.01, 1.0],
                time_min: 0.0,
                time_scale: 1.0,
                life_scale: 1.0,
                positions,
                times: None,
            }
        })
        .collect()
}

fn packet(total: usize, radius_texels: f32, team: bool) -> Packet {
    let mut f = vec![0f32; FRAME_WORDS];
    let vp: [f32; 16] = [2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, -1.0, -1.0, 0.5, 1.0];
    f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&vp);
    f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&vp);
    f[F_PROJ5] = 2.0;
    f[F_NEAR] = 0.1;
    f[F_FAR] = 10.0;
    f[F_WIDTH] = W as f32;
    f[F_HEIGHT] = H as f32;
    f[F_HEAT_SCALE] = 1.0;
    f[F_BLEND_ALPHA] = 1.0;
    f[F_HEAT_GAIN] = 1.0;
    f[F_SAMPLE_WEIGHT] = 1.0;
    f[F_RADIUS] = radius_texels / (2.0 * H as f32 * 0.5);
    f[F_CENTRE] = 1.0;
    f[F_FALLOFF] = 1.0;
    f[F_SATURATION] = 1.0;
    f[F_MIN_PX] = 1.0;
    f[F_MAX_PX] = 64.0;
    f[F_SPRITE_TEXELS] = radius_texels.min(24.0);
    f[F_CUT_LEVEL..F_CUT_LEVEL + 12].copy_from_slice(&NO_CUT);
    f[F_CUT_DATA..F_CUT_DATA + 12].copy_from_slice(&NO_CUT);
    f[F_TEAM_COUNT] = 2.0;
    f[F_TEAM_NEUTRAL] = -1.0;
    f[F_TEAM_SLICES] = 2.0;
    f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&[0.5, 5.0, 0.5]);
    if team {
        f[F_TEAM_COLORS] = 1.0;
        f[F_MODE] = 2.0;
    }
    let mut plan = Vec::new();
    for c in 0..total.div_ceil(CHUNK) {
        let n = (total - c * CHUNK).min(CHUNK);
        plan.push(PlanEntry { chunk: c as u32, min_row: 0, max_row: n as u32, starts: (0..n as u32).step_by(SAMPLE_BLOCK as usize).collect() });
    }
    Packet { seq: 1, frame: Some(f), plan, color_lut: Some(vec![255; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]), ..Default::default() }
}

/// `"fold":[p50,p99,max,n]` of a profile's JSON: p50.
fn pass_ms(json: &str, pass: &str) -> f32 {
    let key = format!("\"{pass}\":[");
    json.find(&key).map_or(0.0, |i| json[i + key.len()..].split(',').next().unwrap().parse().unwrap_or(0.0))
}

#[test]
#[ignore]
fn fold_cost_as_sprites_grow() {
    std::env::set_var("HEAT3D_VIEWPORT_PROFILE", "1");
    std::env::set_var("HEAT3D_PRESUM", "off");
    let (_, adapter, _) = heat3d_viewport::viewport::adapter(None).expect("adapter");
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let out = r.device.create_texture(&wgpu::TextureDescriptor {
        label: Some("out"),
        size: wgpu::Extent3d { width: W, height: H, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = out.create_view(&Default::default());
    let total = 4 * CHUNK;
    for (what, copies) in [("sparse", 1usize), ("dense", 10)] {
        r.clear_dataset(false);
        for c in chunks(&rows(total, copies)) {
            r.add_chunk(c.upload(&r.device).expect("fits the card"));
        }
        for team in [false, true] {
            for radius in [4.0f32, 8.0, 12.0, 16.0, 24.0, 32.0] {
                let p = packet(total, radius, team);
                for _ in 0..40 {
                    r.draw(std::slice::from_ref(&p), &view, (W, H), false);
                    let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
                    r.poll();
                    r.prof.collect("");
                }
                let j = r.prof.take_json();
                eprintln!(
                    "{what:6} {} radius {radius:4} texels: fold {:6.2} ms, bin {:5.2}, resolve {:5.2}, list {:5.2} | {}",
                    if team { "team" } else { "heat" },
                    pass_ms(&j, "fold"),
                    pass_ms(&j, "bin"),
                    pass_ms(&j, "resolve"),
                    pass_ms(&j, "list"),
                    r.prof.info
                );
            }
        }
    }
}
