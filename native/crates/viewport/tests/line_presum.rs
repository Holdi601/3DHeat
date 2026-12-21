//! Line heat from its sums (`presum.rs`, `Kind::Lines`) on a real adapter: the overview drawn from a
//! level's cells is the segments' picture within the stated tolerance - plain heat, team colours,
//! Difference by group, routes with caps, standing still, long jumps, lines of several widths, a zoom
//! flat and at a slant, paths that turn within a line's width - the cells binned and folded and drawn as
//! sprites, and a time window that cuts leaves drawn with the cut leaves' segments. Skipped where no
//! adapter is found (as `gpu_smoke.rs`), unless `HEAT3D_GPU_SMOKE=1` asks for one.
//! `HEAT3D_LINE_PRESUM_SOFT=1` prints every number and where the largest difference lies, failing none.

use std::sync::{Arc, Mutex};

use heat3d_viewport::generated::*;
use heat3d_viewport::heatmodes::{RowData, ROW_LINES};
use heat3d_viewport::loader::PageChunk;
use heat3d_viewport::packet::{NO_CUT, Packet, PlanEntry};
use heat3d_viewport::presum::Stage;
use heat3d_viewport::wgpu;
use heat3d_viewport::Renderer;

/// `HEAT3D_LINE_PRESUM_SOFT=1` prints a failed limit and goes on (all the numbers in one run, for the docs).
macro_rules! limit {
    ($ok:expr, $($msg:tt)+) => {
        if !$ok {
            if std::env::var("HEAT3D_LINE_PRESUM_SOFT").is_ok_and(|v| v == "1") {
                eprintln!("OVER THE LIMIT: {}", format!($($msg)+));
            } else {
                panic!($($msg)+);
            }
        }
    };
}

const SIDE: u32 = 256;
const CHUNK: usize = 1 << 20;
const CHUNKS: usize = 2;
const WALKERS: usize = 40;
/// Samples a route (then a new one starts: caps at both ends).
const ROUTE: usize = 3000;
/// The stated tolerance (docs/heat-binning.md): the largest texel's difference against the picture's
/// peak, and all texels' against all of the heat. A cell is drawn as the sprite of a straight line, so
/// the error is where a path bends within a line width or ends (not the cells' size): wider lines (the
/// zoom in, up to the 32-pixel clamp) bend more within their width.
const TOL_PEAK: f64 = 0.10;
const TOL_MEAN: f64 = 0.03;
const TOL_ZOOM_PEAK: f64 = 0.13;
const TOL_ZOOM_MEAN: f64 = 0.04;
/// Paths turning at random every sample, within a line's width.
const TOL_JITTER_PEAK: f64 = 0.22;
const TOL_JITTER_MEAN: f64 = 0.14;

/// 40 walkers on the ground of a unit box (two groups): most walk as people do, their heading turning a
/// little each sample (a path that runs on over many line widths), two stand still the whole time
/// (segments of no length), one jumps across the box every 64th sample (long segments, cut into many
/// pieces), two walk straight lanes. Each walker's samples are its rows, interleaved. `jitter`: instead,
/// every walker that moves turns at random every sample (a path that turns within a line's width).
fn rows(jitter: bool) -> Vec<[f32; 3]> {
    let n = CHUNK * CHUNKS;
    let mut at: Vec<[f32; 2]> = (0..WALKERS).map(|i| [0.15 + 0.7 * ((i * 7) % 40) as f32 / 40.0, 0.15 + 0.7 * ((i * 13) % 40) as f32 / 40.0]).collect();
    let mut heading: Vec<f32> = (0..WALKERS).map(|i| i as f32 * 2.399).collect();
    let mut s = 2026_12_14u32;
    let mut rnd = || {
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        (s >> 8) as f32 / 16_777_216.0
    };
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let w = i % WALKERS;
        let step = i / WALKERS;
        // Near the box's edge a walker steers back in, turning as it would (a path that runs on, not one that
        // ends and turns back: line ends are measured on their own below).
        let walk = |p: &mut [f32; 2], h: &mut f32, turn: f32| {
            *h += turn;
            let (cx, cy) = (0.5 - p[0], 0.5 - p[1]);
            if p[0] < 0.15 || p[0] > 0.85 || p[1] < 0.15 || p[1] > 0.85 {
                let inward = cy.atan2(cx);
                let mut d = inward - *h;
                d = (d + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
                *h += d.clamp(-0.01, 0.01);
            }
            *p = [(p[0] + h.cos() * 0.0015).clamp(0.02, 0.98), (p[1] + h.sin() * 0.0015).clamp(0.02, 0.98)];
        };
        match w {
            0 | 1 => at[w] = [0.3, 0.7],
            2 => {
                if step % 64 == 0 {
                    at[w] = [0.1 + 0.8 * rnd(), 0.1 + 0.8 * rnd()];
                } else {
                    let t = (rnd() - 0.5) * 0.1;
                    walk(&mut at[w], &mut heading[w], t);
                }
            }
            3 => at[w] = [0.1 + 0.8 * ((step % 4000) as f32 / 4000.0), 0.5],
            4 => at[w] = [0.6, 0.1 + 0.8 * ((step % 4000) as f32 / 4000.0)],
            _ => {
                let t = if jitter { rnd() * std::f32::consts::TAU } else { (rnd() - 0.5) * 0.1 };
                walk(&mut at[w], &mut heading[w], t);
            }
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

const LINE_BOX: [f32; 6] = [0.0, 0.0, 0.0, 1.0, 0.01, 1.0];

/// Each chunk's segment starts as the page packs them (`packLineStarts`): a row's segment from its
/// walker's previous sample, a route starting every `ROUTE` samples (start cap), the sample before a
/// route starts ending its route (end cap).
fn line_starts(rows: &[[f32; 3]]) -> Vec<Vec<u8>> {
    let q = |v: f32| (v * 65535.0).round().clamp(0.0, 65535.0) as u32;
    (0..CHUNKS)
        .map(|c| {
            let mut out = Vec::with_capacity(CHUNK * 12);
            for i in c * CHUNK..(c + 1) * CHUNK {
                let step = i / WALKERS;
                let (mut a, mut b, mut secs) = (0u32, 0u32, 0f32);
                if step % ROUTE != 0 {
                    let mut flags = 1u32;
                    if step % ROUTE == 1 {
                        flags |= 2;
                    }
                    if step % ROUTE == ROUTE - 1 || i + WALKERS >= rows.len() {
                        flags |= 4;
                    }
                    let f = rows[i - WALKERS];
                    a = q(f[0]) | (32768 << 16);
                    b = q(f[1]) | (flags << 16);
                    secs = 1.0;
                }
                out.extend_from_slice(&a.to_le_bytes());
                out.extend_from_slice(&b.to_le_bytes());
                out.extend_from_slice(&secs.to_le_bytes());
            }
            out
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

/// Line heat looking straight down the box (x across, z up the picture), a parallel view.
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
    f[F_CUT_LEVEL..F_CUT_LEVEL + 12].copy_from_slice(&NO_CUT);
    f[F_CUT_DATA..F_CUT_DATA + 12].copy_from_slice(&NO_CUT);
    f[F_TEAM_COUNT] = 2.0;
    f[F_TEAM_NEUTRAL] = -1.0;
    f[F_TEAM_SLICES] = 2.0;
    f[F_LINE_HEAT] = 1.0;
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

fn slant(all: &Packet, d: f32) -> Packet {
    let eye = [0.5, d * 0.8, 0.5 - d * 0.6];
    let (vp, fy) = look(eye, [0.5, 0.0, 0.5]);
    let mut p = all.clone();
    let f = p.frame.as_mut().unwrap();
    f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&vp);
    f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&vp);
    f[F_PROJ5] = fy;
    f[F_PERSPECTIVE] = 1.0;
    f[F_NEAR] = 0.01;
    f[F_FAR] = 20.0;
    f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&eye);
    p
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
    compare_with(rows, sums, rows)
}

/// As `compare`, against the peak and the heat of `scale` (Difference: of both groups' heat, as the
/// error each group's picture carries does not shrink where they cancel).
fn compare_with(rows: &[f32], sums: &[f32], scale: &[f32]) -> (f64, f64) {
    let peak = scale.iter().fold(0f64, |m, v| m.max(v.abs() as f64));
    let all: f64 = scale.iter().map(|v| v.abs() as f64).sum();
    let mut worst = 0f64;
    let mut at = 0;
    let mut total = 0f64;
    for (i, (a, b)) in rows.iter().zip(sums).enumerate() {
        let d = (*a as f64 - *b as f64).abs();
        if d > worst {
            worst = d;
            at = i;
        }
        total += d;
    }
    if std::env::var("HEAT3D_LINE_PRESUM_SOFT").is_ok_and(|v| v == "1") {
        let w = (rows.len() as f64).sqrt() as usize;
        eprintln!("  largest at texel ({}, {}) of {w}: {} from the segments, {} from the sums", at % w.max(1), at / w.max(1), rows[at], sums[at]);
    }
    (worst / peak.max(1e-30), total / all.max(1e-30))
}

/// Line heat from the segments (sums off), then from the sums, the same packet.
fn both(r: &mut Renderer, view: &wgpu::TextureView, p: &Packet, what: &str) -> (Vec<f32>, Vec<f32>) {
    let (a, b) = maybe(r, view, p);
    assert!(r.line_presum.drew, "{what}: drawn from the sums ({})", r.line_presum.why);
    (a, b)
}

/// As `both`, where the sums may also decline (the picture then the segments' both times).
fn maybe(r: &mut Renderer, view: &wgpu::TextureView, p: &Packet) -> (Vec<f32>, Vec<f32>) {
    std::env::set_var("HEAT3D_LINE_PRESUM", "off");
    let a = heat(r, view, p);
    assert!(!r.line_presum.drew, "the segments drawn with the sums off");
    std::env::set_var("HEAT3D_LINE_PRESUM", "auto");
    let b = heat(r, view, p);
    (a, b)
}

fn build(r: &mut Renderer, view: &wgpu::TextureView, p: &Packet) {
    for _ in 0..400 {
        r.draw(std::slice::from_ref(p), view, (SIDE, SIDE), false);
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if matches!(r.line_presum.stage, Stage::Ready | Stage::Off) {
            break;
        }
    }
    assert_eq!(r.line_presum.stage, Stage::Ready, "built ({})", r.line_presum.why);
}

#[test]
fn summed_line_heat_is_the_segments_heat() {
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
    // Line sums are built only when asked (`Presum::on`).
    std::env::set_var("HEAT3D_LINE_PRESUM", "auto");
    // The points' sums are not what is tested here.
    std::env::set_var("HEAT3D_PRESUM", "off");
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let data = rows(false);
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

    // No segment starts yet: nothing is built, and the segments are drawn as they come.
    for _ in 0..5 {
        r.draw(std::slice::from_ref(&all), &view, (SIDE, SIDE), false);
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
    }
    assert_eq!(r.line_presum.stage, Stage::Idle);
    let starts = line_starts(&data);
    for (c, bytes) in starts.into_iter().enumerate() {
        let (device, queue) = (r.device.clone(), r.queue.clone());
        r.modes.put(&device, &queue, RowData::whole(ROW_LINES, c as u32, LINE_BOX, bytes));
    }
    // Not asked for: not built, the segments drawn (their build still costs long frames on large loads).
    std::env::remove_var("HEAT3D_LINE_PRESUM");
    for _ in 0..40 {
        r.draw(std::slice::from_ref(&all), &view, (SIDE, SIDE), false);
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
    }
    assert_eq!(r.line_presum.stage, Stage::Idle);
    assert!(!r.line_presum.drew && r.line_presum.why.starts_with("off"), "{}", r.line_presum.why);
    std::env::set_var("HEAT3D_LINE_PRESUM", "auto");
    build(&mut r, &view, &all);
    let cells: Vec<u32> = r.line_presum.levels.iter().map(|l| l.cells).collect();
    eprintln!("levels {cells:?}, {} leaves, {} bytes", r.line_presum.leaves, r.line_presum.bytes());
    assert!(cells.windows(2).all(|w| w[1] <= w[0]), "coarser levels hold fewer cells: {cells:?}");
    assert!((cells[0] as usize) < total / 4, "the finest level sums segments: {cells:?}");
    let per_cell = heat3d_viewport::presum::Kind::Lines.cell_bytes(r.line_presum.leaves);
    assert_eq!(r.line_presum.bytes(), cells.iter().map(|&c| c as u64 * per_cell).sum::<u64>());

    // The cells binned and folded with the line's sprite (the default), and drawn as sprites (the bin off).
    for binned in [true, false] {
        if !binned {
            std::env::set_var("HEAT3D_LINE_PRESUM_BIN", "off");
        }
        let mut plain: Vec<f32> = Vec::new();
        for (what, p) in [("heat", all.clone()), ("team heat", packet(plan(0, total), true, false)), ("difference", packet(plan(0, total), false, true))] {
            let (a, b) = both(&mut r, &view, &p, what);
            assert_eq!(r.line_binned, binned, "{what}: binned");
            if what == "heat" {
                plain = a.clone();
            }
            let (peak, mean) = if what == "difference" { compare_with(&a, &b, &plain) } else { compare(&a, &b) };
            eprintln!("{what} (binned {binned}): level {:?}, largest difference {peak:.4} of the peak, all {mean:.4} of the heat", r.line_presum.active);
            limit!(peak <= TOL_PEAK && mean <= TOL_MEAN, "{what}: {peak:.4} / {mean:.4}");
            // The heat in all is the segments' (lengths and caps carried whole): within 0.5 % binned (the fold
            // averages the sprite over a texel), 1 % as sprites (sampled at the pixel's centre, where the
            // line's sprite is steepest).
            let (sa, sb): (f64, f64) = (a.iter().map(|v| *v as f64).sum(), b.iter().map(|v| *v as f64).sum());
            let all: f64 = a.iter().map(|v| v.abs() as f64).sum();
            eprintln!("{what}: total {sa:.1} from the segments, {sb:.1} from the sums");
            let tol = if binned { 0.005 } else { 0.01 };
            limit!((sa - sb).abs() <= all * tol, "{what}: total {sa} vs {sb}");
        }

        // Line widths: held at the 2.5-pixel floor (thin lines: no level fine enough, the segments drawn), the
        // default, wider (coarser levels); the cells up to an eighth and a quarter (the default) of the half
        // width asserted, a half shown for the docs.
        for radius in [0.004f32, 0.03, 0.08] {
            for frac in ["0.125", "0.25", "0.5"] {
                std::env::set_var("HEAT3D_LINE_PRESUM_CELL", frac);
                let mut p = all.clone();
                p.frame.as_mut().unwrap()[F_RADIUS] = radius;
                let (a, b) = maybe(&mut r, &view, &p);
                if !r.line_presum.drew {
                    // A thin line held at 2.5 pixels wants cells finer than the finest at an eighth of it.
                    eprintln!("binned {binned}, radius {radius}, cells up to {frac} of it: the segments ({})", r.line_presum.why);
                    assert!(radius < 0.01 && r.line_presum.why == "cells too coarse for the line", "radius {radius}: {}", r.line_presum.why);
                    continue;
                }
                let (peak, mean) = compare(&a, &b);
                eprintln!("binned {binned}, radius {radius}, cells up to {frac} of it: level {:?}, largest difference {peak:.4} of the peak, all {mean:.4}", r.line_presum.active);
                if frac != "0.5" {
                    limit!(peak <= TOL_PEAK && mean <= TOL_MEAN, "binned {binned}, radius {radius}: {peak:.4} / {mean:.4}");
                }
            }
        }
        std::env::remove_var("HEAT3D_LINE_PRESUM_CELL");
        std::env::remove_var("HEAT3D_LINE_PRESUM_BIN");
    }

    // Zooming in, flat from above and at a slant: every step within the tolerance whether it draws from a
    // level, switches level or falls back to the segments close in.
    let mut from_sums = 0;
    let mut steps = 0;
    let (mut worst_flat, mut worst_slant) = ((0f64, 0f64), (0f64, 0f64));
    for k in 0..24 {
        let t = k as f32 / 23.0;
        let mut flat = all.clone();
        flat.frame.as_mut().unwrap()[F_PROJ5] = 2.0 * (1.0 + 6.0 * t);
        let sl = slant(&all, 1.6 - 1.35 * t);
        for (what, p) in [("zoom flat", flat), ("zoom slant", sl)] {
            std::env::set_var("HEAT3D_LINE_PRESUM", "off");
            let a = heat(&mut r, &view, &p);
            std::env::set_var("HEAT3D_LINE_PRESUM", "auto");
            let b = heat(&mut r, &view, &p);
            let (peak, mean) = compare(&a, &b);
            steps += 1;
            from_sums += r.line_presum.drew as u32;
            let (tp, tm, w) = if what == "zoom flat" { (TOL_ZOOM_PEAK, TOL_ZOOM_MEAN, &mut worst_flat) } else { (TOL_ZOOM_PEAK, TOL_ZOOM_MEAN, &mut worst_slant) };
            if r.line_presum.drew {
                *w = (w.0.max(peak), w.1.max(mean));
            }
            limit!(peak <= tp && mean <= tm, "{what} step {k}: level {:?} ({}): {peak:.4} / {mean:.4}", r.line_presum.active, r.line_presum.why);
        }
    }
    eprintln!("zoom: {from_sums} of {steps} steps from the sums; worst flat {:.4} / {:.4}, at a slant {:.4} / {:.4}", worst_flat.0, worst_flat.1, worst_slant.0, worst_slant.1);
    assert!(from_sums > steps / 3, "the sums drew most of the zoom: {from_sums} of {steps}");

    // A window cutting time leaves at both ends: whole leaves from the sums, the cut ones' segments.
    let lr = r.line_presum.leaf_rows as usize;
    let (lo, hi) = (lr * 3 + 12_345, total - lr * 2 - 777);
    let win = packet(plan(lo, hi), false, false);
    let (a, b) = both(&mut r, &view, &win, "window");
    let (peak, mean) = compare(&a, &b);
    eprintln!("window: largest difference {peak:.4} of the peak, all {mean:.4}");
    limit!(peak <= TOL_PEAK && mean <= TOL_MEAN, "window: {peak:.4} / {mean:.4}");

    // Where the segments are drawn, and why.
    let inside = packet(plan(lr * 5 + 10, lr * 5 + 4000), false, false);
    let _ = heat(&mut r, &view, &inside);
    assert!(!r.line_presum.drew && r.line_presum.why == "window inside one time leaf", "{}", r.line_presum.why);
    let mut near = all.clone();
    near.frame.as_mut().unwrap()[F_PROJ5] = 400.0;
    let _ = heat(&mut r, &view, &near);
    assert!(!r.line_presum.drew && r.line_presum.why == "cells too coarse for the line", "{}", r.line_presum.why);
    let mut trail = all.clone();
    trail.frame.as_mut().unwrap()[F_LINE_TRAIL_TAIL] = 5.0;
    let _ = heat(&mut r, &view, &trail);
    assert!(!r.line_presum.drew && r.line_presum.why == "playback trail", "{}", r.line_presum.why);
    let mut split = all.clone();
    split.frame.as_mut().unwrap()[F_SPLIT_MODE] = 1.0;
    let _ = heat(&mut r, &view, &split);
    assert!(!r.line_presum.drew && r.line_presum.why == "split by a column", "{}", r.line_presum.why);

    // The 2D map lays the segments on the ground: the sums are built again for it, and draw it.
    let mut ground = all.clone();
    ground.frame.as_mut().unwrap()[F_GROUND_PROJECTED] = 1.0;
    let _ = heat(&mut r, &view, &ground);
    assert!(!r.line_presum.drew, "{}", r.line_presum.why);
    build(&mut r, &view, &ground);
    assert!(r.line_presum.ground);
    let (a, b) = both(&mut r, &view, &ground, "2D map");
    let (peak, mean) = compare(&a, &b);
    eprintln!("2D map: largest difference {peak:.4} of the peak, all {mean:.4}");
    limit!(peak <= TOL_PEAK && mean <= TOL_MEAN, "2D map: {peak:.4} / {mean:.4}");

    // New segment starts (another route break): built again. A new dataset: dropped.
    let (device, queue) = (r.device.clone(), r.queue.clone());
    r.modes.put(&device, &queue, RowData::whole(ROW_LINES, 0, LINE_BOX, line_starts(&data).swap_remove(0)));
    let _ = heat(&mut r, &view, &ground);
    assert_ne!(r.line_presum.stage, Stage::Ready);
    r.clear_dataset(false);
    assert_eq!(r.line_presum.stage, Stage::Idle);
    assert!(r.line_presum.levels.is_empty());

    // Paths that turn within a line's width (every walker turning at random each sample): the segments
    // there are short bars in every direction, whose sum is peaked where the sprite of a line is not.
    // The stated limit is looser (docs/heat-binning.md); the heat in all stays the segments'.
    let data = rows(true);
    for c in chunks(&data) {
        r.add_chunk(c.upload(&r.device).expect("fits the card"));
    }
    for (c, bytes) in line_starts(&data).into_iter().enumerate() {
        let (device, queue) = (r.device.clone(), r.queue.clone());
        r.modes.put(&device, &queue, RowData::whole(ROW_LINES, c as u32, LINE_BOX, bytes));
    }
    build(&mut r, &view, &all);
    let (a, b) = both(&mut r, &view, &all, "jitter");
    let (peak, mean) = compare(&a, &b);
    let (sa, sb): (f64, f64) = (a.iter().map(|v| *v as f64).sum(), b.iter().map(|v| *v as f64).sum());
    eprintln!("jitter: largest difference {peak:.4} of the peak, all {mean:.4}; total {sa:.1} from the segments, {sb:.1} from the sums");
    limit!(peak <= TOL_JITTER_PEAK && mean <= TOL_JITTER_MEAN, "jitter: {peak:.4} / {mean:.4}");
    limit!((sa - sb).abs() <= sa.abs() * 0.005, "jitter: total {sa} vs {sb}");
    std::env::remove_var("HEAT3D_PRESUM");
    let err = pollster::block_on(scope.pop());
    assert!(err.is_none(), "validation: {err:?}");
}
