//! Pre-summed heat (`presum.rs`) on a real adapter: the overview drawn from a level's cells is the
//! rows' picture within the stated tolerance - plain heat, team colours, Difference by group, a cell
//! of more rows than a half float holds - and a time window that cuts leaves is drawn with the
//! cut leaves' rows. Skipped where no adapter is found (as `gpu_smoke.rs`), unless
//! `HEAT3D_GPU_SMOKE=1` asks for one.

use std::sync::{Arc, Mutex};

use heat3d_viewport::generated::*;
use heat3d_viewport::loader::PageChunk;
use heat3d_viewport::packet::{Packet, PlanEntry};
use heat3d_viewport::presum::Stage;
use heat3d_viewport::wgpu;
use heat3d_viewport::Renderer;

const SIDE: u32 = 256;
const CHUNK: usize = 1 << 20;
const CHUNKS: usize = 2;
/// The stated tolerance (docs/app-limits.md): the largest texel's difference against the picture's
/// peak, and all texels' against all of the heat.
const TOL_PEAK: f64 = 0.02;
const TOL_MEAN: f64 = 0.005;

/// 40 walkers on the ground of a unit box (two groups), four of them standing on one spot the
/// whole time: that spot's cell holds 200,000 rows, more than a half float (65,504) or the bin's
/// 32-bit add of a row (30,517) holds.
fn rows() -> Vec<[f32; 3]> {
    let n = CHUNK * CHUNKS;
    let walkers = 40;
    let mut at: Vec<[f32; 2]> = (0..walkers).map(|i| [0.15 + 0.7 * ((i * 7) % 40) as f32 / 40.0, 0.15 + 0.7 * ((i * 13) % 40) as f32 / 40.0]).collect();
    let mut s = 2026_12_13u32;
    let mut rnd = || {
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        (s >> 8) as f32 / 16_777_216.0
    };
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let w = i % walkers;
        if w >= 4 {
            let p = &mut at[w];
            p[0] = (p[0] + (rnd() - 0.5) * 0.004).clamp(0.05, 0.95);
            p[1] = (p[1] + (rnd() - 0.5) * 0.004).clamp(0.05, 0.95);
        } else {
            at[w] = [0.3, 0.7];
        }
        out.push([at[w][0], at[w][1], (w % 2) as f32]);
    }
    out
}

fn chunks(rows: &[[f32; 3]]) -> Vec<PageChunk> {
    (0..CHUNKS)
        .map(|c| {
            let mut positions = Vec::with_capacity(CHUNK * 8);
            for r in &rows[c * CHUNK..(c + 1) * CHUNK] {
                let x = (r[0] * 65535.0).round() as u32;
                let z = (r[1] * 65535.0).round() as u32;
                positions.extend_from_slice(&(x | (32768 << 16)).to_le_bytes());
                positions.extend_from_slice(&(z | ((r[2] as u32) << 16)).to_le_bytes());
            }
            PageChunk {
                index: c,
                start: c * CHUNK,
                rows: CHUNK,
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

/// The plan of rows [lo, hi) as the page's `planFrame` makes it: blocks from `lo`, split at chunks.
fn plan(lo: usize, hi: usize) -> Vec<PlanEntry> {
    let mut out: Vec<PlanEntry> = Vec::new();
    let mut b = lo;
    while b < hi {
        let c = b / CHUNK;
        let start = (b - c * CHUNK) as u32;
        match out.last_mut().filter(|e| e.chunk == c as u32) {
            Some(e) => e.starts.push(start),
            None => out.push(PlanEntry {
                chunk: c as u32,
                min_row: lo.saturating_sub(c * CHUNK) as u32,
                max_row: (hi - c * CHUNK).min(CHUNK) as u32,
                starts: vec![start],
            }),
        }
        let next = b + SAMPLE_BLOCK as usize;
        b = if next / CHUNK != c { (c + 1) * CHUNK } else { next };
    }
    out
}

/// Looking straight down the box (x across, z up the picture), a parallel view.
fn packet(plan: Vec<PlanEntry>, team: bool, difference: bool) -> Packet {
    let mut f = vec![0f32; FRAME_WORDS];
    let vp: [f32; 16] = [2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, -1.0, -1.0, 0.5, 1.0];
    f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&vp);
    f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&vp);
    f[F_PROJ5] = 2.0;
    f[F_NEAR] = 0.1;
    f[F_FAR] = 10.0;
    f[F_WIDTH] = SIDE as f32;
    f[F_HEIGHT] = SIDE as f32;
    f[F_HEAT_SCALE] = 1.0;
    f[F_BLEND_ALPHA] = 1.0;
    f[F_HEAT_GAIN] = 1.0;
    f[F_SAMPLE_WEIGHT] = 1.0;
    f[F_RADIUS] = 0.03;
    f[F_CENTRE] = 1.0;
    f[F_FALLOFF] = 1.0;
    f[F_SATURATION] = 1.0;
    f[F_MIN_PX] = 1.0;
    f[F_MAX_PX] = 32.0;
    f[F_SPRITE_TEXELS] = 8.0;
    f[F_SLICE_AXIS] = -1.0;
    f[F_TEAM_COUNT] = 2.0;
    f[F_TEAM_NEUTRAL] = -1.0;
    f[F_TEAM_SLICES] = 2.0;
    f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&[0.5, 5.0, 0.5]);
    if team {
        f[F_TEAM_COLORS] = 1.0;
        f[F_MODE] = 2.0;
    }
    let mut signs = None;
    if difference {
        f[F_MODE] = 1.0;
        f[F_USE_TEAM_SIGN] = 1.0;
        f[F_SIGNED] = 1.0;
        f[F_SPLIT_SCALE] = 1.0;
        f[F_SPLIT_SCALE + 1] = 1.0;
        let mut s = vec![0f32; FILTER_MASK_WIDTH as usize * 2];
        s[0] = 1.0;
        s[1] = -1.0;
        signs = Some(s);
    }
    Packet { seq: 1, frame: Some(f), plan, color_lut: Some(vec![255; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]), signs, ..Default::default() }
}

/// Column-major `a * b`.
fn mul(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut m = [0f32; 16];
    for c in 0..4 {
        for r in 0..4 {
            m[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    m
}

/// A perspective view from `eye` at `at` (y up, depth 0..1), and its projection's y scale.
fn look(eye: [f32; 3], at: [f32; 3]) -> ([f32; 16], f32) {
    let sub = |a: [f32; 3], b: [f32; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let norm = |v: [f32; 3]| {
        let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        [v[0] / l, v[1] / l, v[2] / l]
    };
    let cross = |a: [f32; 3], b: [f32; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let f = norm(sub(at, eye));
    let s = norm(cross(f, [0.0, 1.0, 0.0]));
    let u = cross(s, f);
    let view = [s[0], u[0], -f[0], 0.0, s[1], u[1], -f[1], 0.0, s[2], u[2], -f[2], 0.0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1.0];
    let (near, far) = (0.01f32, 20.0f32);
    let fy = 1.0 / (65f32.to_radians() / 2.0).tan();
    let proj = [fy, 0.0, 0.0, 0.0, 0.0, fy, 0.0, 0.0, 0.0, 0.0, far / (near - far), -1.0, 0.0, 0.0, near * far / (near - far), 0.0];
    (mul(&proj, &view), fy)
}

fn heat(r: &mut Renderer, view: &wgpu::TextureView, p: &Packet) -> Vec<f32> {
    let out: Arc<Mutex<Option<Option<Vec<f32>>>>> = Arc::default();
    let o = out.clone();
    r.request_heat(0, Box::new(move |v| *o.lock().unwrap() = Some(v)));
    r.draw(std::slice::from_ref(p), view, (SIDE, SIDE), false);
    for _ in 0..500 {
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if out.lock().unwrap().is_some() {
            break;
        }
    }
    let v = out.lock().unwrap().take().flatten();
    v.expect("heat read back")
}

/// The largest texel difference against the peak, and the summed difference against all of the heat.
fn compare(rows: &[f32], sums: &[f32]) -> (f64, f64) {
    let peak = rows.iter().fold(0f64, |m, v| m.max(v.abs() as f64));
    let all: f64 = rows.iter().map(|v| v.abs() as f64).sum();
    let mut worst = 0f64;
    let mut total = 0f64;
    for (a, b) in rows.iter().zip(sums) {
        let d = (*a as f64 - *b as f64).abs();
        worst = worst.max(d);
        total += d;
    }
    (worst / peak.max(1e-30), total / all.max(1e-30))
}

/// Heat from the rows (sums off), then from the sums, the same packet.
fn both(r: &mut Renderer, view: &wgpu::TextureView, p: &Packet, what: &str) -> (Vec<f32>, Vec<f32>) {
    std::env::set_var("HEAT3D_PRESUM", "off");
    let a = heat(r, view, p);
    assert!(!r.presum.drew, "{what}: the rows drawn with the sums off");
    std::env::remove_var("HEAT3D_PRESUM");
    let b = heat(r, view, p);
    assert!(r.presum.drew, "{what}: drawn from the sums ({})", r.presum.why);
    (a, b)
}

#[test]
fn summed_heat_is_the_rows_heat() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            eprintln!("skipped: no GPU adapter ({e:#})");
            return;
        }
    };
    let info = adapter.get_info();
    if !required && matches!(info.device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        eprintln!("skipped: a software adapter, and HEAT3D_GPU_SMOKE is not set");
        return;
    }
    std::env::set_var("HEAT3D_PRESUM_MIN_ROWS", "0");
    std::env::set_var("HEAT3D_PRESUM_QUIET", "1");
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let data = rows();
    for c in chunks(&data) {
        r.add_chunk(c.upload(&r.device).expect("fits the card"));
    }
    let out = r.device.create_texture(&wgpu::TextureDescriptor {
        label: Some("out"),
        size: wgpu::Extent3d { width: SIDE, height: SIDE, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = out.create_view(&Default::default());
    let total = CHUNK * CHUNKS;
    let all = packet(plan(0, total), false, false);
    // Built a step a frame once the load is in.
    for _ in 0..400 {
        r.draw(std::slice::from_ref(&all), &view, (SIDE, SIDE), false);
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if matches!(r.presum.stage, Stage::Ready | Stage::Off) {
            break;
        }
    }
    assert_eq!(r.presum.stage, Stage::Ready, "built ({})", r.presum.why);
    let cells: Vec<u32> = r.presum.levels.iter().map(|l| l.cells).collect();
    eprintln!("levels {cells:?}, {} leaves, {} B a cell, {} bytes", r.presum.leaves, heat3d_viewport::presum::cell_bytes(r.presum.leaves), r.presum.bytes());
    assert!(cells.windows(2).all(|w| w[1] <= w[0]), "coarser levels hold fewer cells: {cells:?}");
    assert!((cells[0] as usize) < total / 4, "the finest level sums rows: {cells:?}");
    // Memory by the cells: each level's cells times the bytes a cell, nothing a row.
    let per_cell = heat3d_viewport::presum::cell_bytes(r.presum.leaves);
    assert_eq!(r.presum.bytes(), cells.iter().map(|&c| c as u64 * per_cell).sum::<u64>());

    for (what, p) in [("heat", all.clone()), ("team heat", packet(plan(0, total), true, false)), ("difference", packet(plan(0, total), false, true))] {
        let (a, b) = both(&mut r, &view, &p, what);
        let (peak, mean) = compare(&a, &b);
        eprintln!("{what}: level {:?}, largest difference {:.4} of the peak, all {:.4} of the heat", r.presum.active, peak, mean);
        assert!(peak <= TOL_PEAK && mean <= TOL_MEAN, "{what}: {peak:.4} / {mean:.4}");
    }

    // Wider sprites draw from coarser levels; the error as the cells grow against the sprite (the
    // default an eighth of its radius, asserted; a quarter and a half shown for the docs).
    for radius in [0.06f32, 0.15] {
        for frac in ["0.125", "0.25", "0.5"] {
            std::env::set_var("HEAT3D_PRESUM_CELL", frac);
            let mut p = all.clone();
            p.frame.as_mut().unwrap()[F_RADIUS] = radius;
            let (a, b) = both(&mut r, &view, &p, "wider");
            let (peak, mean) = compare(&a, &b);
            eprintln!("radius {radius}, cells up to {frac} of it: level {:?}, largest difference {peak:.4} of the peak, all {mean:.4}", r.presum.active);
            if frac == "0.125" {
                assert!(peak <= TOL_PEAK && mean <= TOL_MEAN, "radius {radius}: {peak:.4} / {mean:.4}");
            }
        }
    }
    std::env::remove_var("HEAT3D_PRESUM_CELL");

    // Zooming in, flat from above and at a slant: every step within the tolerance whether it draws from
    // a level, switches level or falls back to the rows close in (the pops of a switch stay as small).
    let mut from_sums = 0;
    let mut steps = 0;
    for k in 0..24 {
        let t = k as f32 / 23.0;
        let mut flat = all.clone();
        flat.frame.as_mut().unwrap()[F_PROJ5] = 2.0 * (1.0 + 6.0 * t);
        let d = 1.6 - 1.35 * t;
        let (vp, fy) = look([0.5, d * 0.8, 0.5 - d * 0.6], [0.5, 0.0, 0.5]);
        let mut slant = all.clone();
        let f = slant.frame.as_mut().unwrap();
        f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&vp);
        f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&vp);
        f[F_PROJ5] = fy;
        f[F_PERSPECTIVE] = 1.0;
        f[F_NEAR] = 0.01;
        f[F_FAR] = 20.0;
        f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&[0.5, d * 0.8, 0.5 - d * 0.6]);
        for (what, p) in [("zoom flat", flat), ("zoom slant", slant)] {
            std::env::set_var("HEAT3D_PRESUM", "off");
            let a = heat(&mut r, &view, &p);
            std::env::remove_var("HEAT3D_PRESUM");
            let b = heat(&mut r, &view, &p);
            let (peak, mean) = compare(&a, &b);
            steps += 1;
            from_sums += r.presum.drew as u32;
            assert!(peak <= TOL_PEAK && mean <= TOL_MEAN, "{what} step {k}: level {:?} ({}): {peak:.4} / {mean:.4}", r.presum.active, r.presum.why);
        }
    }
    eprintln!("zoom: {from_sums} of {steps} steps from the sums, every one within the tolerance");
    assert!(from_sums > steps / 3 && from_sums < steps, "both paths met: {from_sums} of {steps}");

    // A window cutting time leaves at both ends: whole leaves from the sums, the cut ones' rows.
    let lr = r.presum.leaf_rows as usize;
    let (lo, hi) = (lr * 3 + 12_345, total - lr * 2 - 777);
    let win = packet(plan(lo, hi), false, false);
    let (a, b) = both(&mut r, &view, &win, "window");
    let (peak, mean) = compare(&a, &b);
    eprintln!("window: largest difference {peak:.4} of the peak, all {mean:.4}");
    assert!(peak <= TOL_PEAK && mean <= TOL_MEAN, "window: {peak:.4} / {mean:.4}");

    // The heat in all equals the rows' however they are summed (the window's rows counted once).
    let s_rows: f64 = a.iter().map(|v| *v as f64).sum();
    let s_sums: f64 = b.iter().map(|v| *v as f64).sum();
    assert!((s_rows - s_sums).abs() <= s_rows * 1e-3, "{s_rows} vs {s_sums}");

    // A window inside one leaf, close in, a column split: the rows (and why).
    let inside = packet(plan(lr * 5 + 10, lr * 5 + 4000), false, false);
    let _ = heat(&mut r, &view, &inside);
    assert!(!r.presum.drew);
    let mut near = all.clone();
    near.frame.as_mut().unwrap()[F_RADIUS] = 0.0002;
    let _ = heat(&mut r, &view, &near);
    assert!(!r.presum.drew && r.presum.why == "cells too coarse for the sprite", "{}", r.presum.why);
    let mut split = all.clone();
    split.frame.as_mut().unwrap()[F_SPLIT_MODE] = 1.0;
    let _ = heat(&mut r, &view, &split);
    assert!(!r.presum.drew && r.presum.why == "split by a column", "{}", r.presum.why);

    // A budget that holds the finest level and part of the rest (the leaves held at 32): the levels
    // stop within it, and the whole map in view still draws from the sums (the coarsest level kept).
    let full = r.presum.bytes();
    let all_levels = r.presum.levels.len();
    let budget = full * 3 / 4;
    r.presum.invalidate();
    std::env::set_var("HEAT3D_PRESUM_BYTES", budget.to_string());
    std::env::set_var("HEAT3D_PRESUM_LEAVES", "32");
    for _ in 0..400 {
        r.draw(std::slice::from_ref(&all), &view, (SIDE, SIDE), false);
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if matches!(r.presum.stage, Stage::Ready | Stage::Off) {
            break;
        }
    }
    std::env::remove_var("HEAT3D_PRESUM_BYTES");
    std::env::remove_var("HEAT3D_PRESUM_LEAVES");
    eprintln!("budget {budget}: {} of {all_levels} levels, {} bytes (all levels {full})", r.presum.levels.len(), r.presum.bytes());
    assert_eq!(r.presum.stage, Stage::Ready, "{}", r.presum.why);
    assert!(r.presum.bytes() <= budget, "{} of {budget}", r.presum.bytes());
    assert!(r.presum.levels.len() < all_levels && !r.presum.levels.is_empty());
    let (a, b) = both(&mut r, &view, &all, "within a budget");
    let (peak, mean) = compare(&a, &b);
    eprintln!("within a budget: largest difference {peak:.4} of the peak, all {mean:.4}");
    assert!(peak <= TOL_PEAK && mean <= TOL_MEAN, "within a budget: {peak:.4} / {mean:.4}");

    // A new chunk: the sums dropped and built again.
    r.clear_dataset(false);
    assert_eq!(r.presum.stage, Stage::Idle);
    assert!(r.presum.levels.is_empty());
    let err = pollster::block_on(scope.pop());
    assert!(err.is_none(), "validation: {err:?}");
}
