//! A big level made on the level thread (`build_level_meshes`, as the app's `viewport level` thread
//! makes it) while the render thread draws a frame every 16.7 ms: no frame may wait on it. Each
//! frame's time is its draw (encode and submit) and the wait for its own work on the card, as the
//! app's frame waits before it presents. A timing test: it runs only on a hardware adapter with
//! `HEAT3D_GPU_TIMING=1` (a quiet card, under the shared GPU lock), `HEAT3D_BESIDE_MAX_MS` the
//! longest frame allowed (50 ms), `HEAT3D_BESIDE_SIDE` the level's grid side (3000: 9M vertices
//! with colours and texture coordinates, 18M triangles, about 610 MB as the app gets it).

use std::sync::mpsc;
use std::time::{Duration, Instant};

use heat3d_viewport::generated::*;
use heat3d_viewport::packet::{Packet, NO_CUT};
use heat3d_viewport::wgpu;
use heat3d_viewport::{LevelMesh, Renderer};

const W: u32 = 1280;
const H: u32 = 720;

fn packet(seq: u32) -> Packet {
    let mut f = vec![0f32; FRAME_WORDS];
    // Straight down on the unit square: clip.x = 2x - 1, clip.y = 2z - 1.
    let vp: [f32; 16] = [2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, -1.0, -1.0, 0.5, 1.0];
    f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&vp);
    f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&vp);
    f[F_PROJ5] = 2.0;
    f[F_NEAR] = 0.1;
    f[F_FAR] = 10.0;
    f[F_WIDTH] = W as f32;
    f[F_HEIGHT] = H as f32;
    f[F_HEAT_SCALE] = 1.0;
    f[F_CUT_LEVEL..F_CUT_LEVEL + 12].copy_from_slice(&NO_CUT);
    f[F_CUT_DATA..F_CUT_DATA + 12].copy_from_slice(&NO_CUT);
    f[F_LEVEL_ON] = 1.0;
    f[F_LEVEL_OPACITY] = 1.0;
    f[F_LEVEL_BRIGHTNESS] = 1.0;
    Packet { seq, frame: Some(f), color_lut: Some(vec![0; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]), ..Default::default() }
}

/// An `n` x `n` grid on the unit square, coloured and textured, two triangles a cell.
fn grid(n: usize) -> LevelMesh {
    let mut vertices = Vec::with_capacity(n * n * 6);
    let mut colours = Vec::with_capacity(n * n * 3);
    let mut uvs = Vec::with_capacity(n * n * 2);
    let s = 1.0 / (n - 1) as f32;
    for j in 0..n {
        for i in 0..n {
            let (x, z) = (i as f32 * s, j as f32 * s);
            vertices.extend_from_slice(&[x, 0.01 * (x * 40.0).sin() * (z * 30.0).cos(), z, 0.0, 1.0, 0.0]);
            colours.extend_from_slice(&[0.5 + 0.5 * x, 0.6, 0.5 + 0.5 * z]);
            uvs.extend_from_slice(&[x, z]);
        }
    }
    let mut indices = Vec::with_capacity((n - 1) * (n - 1) * 6);
    for j in 0..n - 1 {
        for i in 0..n - 1 {
            let a = (j * n + i) as u32;
            let n = n as u32;
            indices.extend_from_slice(&[a, a + n + 1, a + 1, a, a + n, a + n + 1]);
        }
    }
    LevelMesh { uv_blend: None, vertices, colours: Some(colours), indices, structure: vec![], glass: vec![], edges: vec![], water: vec![], uvs: Some(uvs), uv_tiles: None, tile_rects: None, bounds: [0.0; 6] }
}

/// Waits for the queue's work so far without `poll(Wait)` (as the app's frame does before it presents).
fn wait_frame(r: &Renderer) {
    let (tx, rx) = mpsc::channel();
    r.queue.on_submitted_work_done(move || {
        let _ = tx.send(());
    });
    let until = Instant::now() + Duration::from_secs(10);
    while Instant::now() < until {
        let _ = r.device.poll(wgpu::PollType::Poll);
        if rx.recv_timeout(Duration::from_millis(1)).is_ok() {
            return;
        }
    }
}

#[test]
fn a_level_made_beside_holds_no_frame() {
    if std::env::var("HEAT3D_GPU_TIMING").ok().as_deref() != Some("1") {
        eprintln!("skipped: a timing test, HEAT3D_GPU_TIMING=1 runs it (quiet card, GPU lock)");
        return;
    }
    let adapter = heat3d_viewport::viewport::adapter(None).expect("adapter").1;
    assert!(!matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other), "a software adapter: timing means nothing there");
    let side: usize = std::env::var("HEAT3D_BESIDE_SIDE").ok().and_then(|v| v.parse().ok()).unwrap_or(3000);
    let max_ms: f32 = std::env::var("HEAT3D_BESIDE_MAX_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(50.0);
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    // Something drawn meanwhile: a small level.
    r.set_level(Some(&grid(200)));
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
    let mut seq = 1u32;
    let mut frame = |r: &mut Renderer| -> f32 {
        let (t, wall) = (Instant::now(), heat3d_viewport::wall_ms());
        seq += 1;
        r.draw(&[packet(seq)], &view, (W, H), false);
        let drawn = t.elapsed().as_secs_f32() * 1e3;
        wait_frame(r);
        r.poll();
        let ms = t.elapsed().as_secs_f32() * 1e3;
        if ms > 25.0 {
            eprintln!("long frame at {:.0}: {ms:.1} ms (draw {drawn:.1}, then the card)", wall % 1e6);
        }
        ms
    };
    for _ in 0..30 {
        frame(&mut r);
    }
    let level = grid(side);
    let (device, queue) = r.level_maker();
    let (tx, rx) = mpsc::channel();
    let t_build = Instant::now();
    std::thread::Builder::new()
        .name("viewport level".into())
        .spawn(move || {
            // As the app's level thread (`viewport.rs` `spawn_level_thread`).
            if std::env::var("HEAT3D_LEVEL_POOL").as_deref() != Ok("normal") {
                heat3d_viewport::occlusion::lower_this_thread();
            }
            // `HEAT3D_BESIDE_SLAB_MB`: slabs of another size than the app's, to compare.
            let slab = std::env::var("HEAT3D_BESIDE_SLAB_MB").ok().and_then(|v| v.parse::<usize>().ok()).map_or(heat3d_viewport::occlusion::SLAB_BYTES, |mb| mb << 20);
            let made = heat3d_viewport::renderer::build_level_meshes(&device, &queue, level, slab);
            let _ = tx.send(made);
        })
        .expect("level thread");
    let mut times = Vec::new();
    let mut next = Instant::now();
    let meshes = loop {
        times.push(frame(&mut r));
        if let Ok(m) = rx.try_recv() {
            break m;
        }
        next += Duration::from_micros(16_667);
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        } else {
            next = now;
        }
    };
    let build_s = t_build.elapsed().as_secs_f32();
    let n = meshes.len();
    r.level_ready(heat3d_viewport::renderer::LevelReady::Mesh(meshes, false)).expect("level");
    // Every slab touched and shown, a slab a frame.
    for _ in 0..n + 30 {
        times.push(frame(&mut r));
        std::thread::sleep(Duration::from_millis(8));
    }
    let mut s = times.clone();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let q = |p: f32| s[((s.len() as f32 * p) as usize).min(s.len() - 1)];
    let max = *s.last().unwrap();
    eprintln!("level of {side}^2 vertices in {n} meshes, made in {build_s:.1} s; {} frames: p50 {:.1} p99 {:.1} max {max:.1} ms, over 33 ms {}", times.len(), q(0.5), q(0.99), times.iter().filter(|&&t| t > 33.0).count());
    assert_eq!(r.level_shown(), (n, n), "every slab shown");
    assert!(max <= max_ms, "a frame waited {max:.1} ms on the level made beside it (allowed {max_ms} ms)");
}
