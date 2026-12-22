//! A big untextured level seen from far off and low down draws its far cells from their coarser
//! copies (`occlusion::add_lods`), and the picture is the full mesh's to within a pixel's worth:
//! the same frame with the copies off (`HEAT3D_VIEWPORT_LOD=off`) differs only where a moved
//! vertex shifts an edge by less than a pixel. Its own test binary: it switches the variable.

use std::sync::{Arc, Mutex};

use heat3d_viewport::generated::*;
use heat3d_viewport::packet::{Packet, NO_CUT};
use heat3d_viewport::wgpu;
use heat3d_viewport::{LevelMesh, Renderer};

const W: u32 = 512;
const H: u32 = 384;

/// Column-major `a * b`.
fn mul(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut o = [0f32; 16];
    for c in 0..4 {
        for r in 0..4 {
            o[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    o
}

/// A reverse-Z perspective (depth 1 at `near`, 0 far off) looking from `eye` at `at`, column-major.
fn view_proj(eye: [f32; 3], at: [f32; 3], fovy: f32, aspect: f32, near: f32) -> [f32; 16] {
    let sub = |a: [f32; 3], b: [f32; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let norm = |a: [f32; 3]| {
        let l = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
        [a[0] / l, a[1] / l, a[2] / l]
    };
    let cross = |a: [f32; 3], b: [f32; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let f = norm(sub(at, eye));
    let s = norm(cross(f, [0.0, 1.0, 0.0]));
    let u = cross(s, f);
    let view = [s[0], u[0], -f[0], 0.0, s[1], u[1], -f[1], 0.0, s[2], u[2], -f[2], 0.0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1.0];
    let t = 1.0 / (fovy * 0.5).tan();
    let proj = [t / aspect, 0.0, 0.0, 0.0, 0.0, t, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, near, 0.0];
    mul(&proj, &view)
}

fn packet(vp: &[f32; 16], eye: [f32; 3], seq: u32) -> Packet {
    let mut f = vec![0f32; FRAME_WORDS];
    f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(vp);
    f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(vp);
    f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&eye);
    f[F_PROJ5] = vp[5];
    f[F_NEAR] = 1.0;
    f[F_FAR] = 1e5;
    f[F_WIDTH] = W as f32;
    f[F_HEIGHT] = H as f32;
    f[F_HEAT_SCALE] = 1.0;
    f[F_CUT_LEVEL..F_CUT_LEVEL + 12].copy_from_slice(&NO_CUT);
    f[F_CUT_DATA..F_CUT_DATA + 12].copy_from_slice(&NO_CUT);
    f[F_LEVEL_ON] = 1.0;
    f[F_LEVEL_OPACITY] = 1.0;
    f[F_LEVEL_BRIGHTNESS] = 1.0;
    f[F_RELIEF_SLOPE] = 0.6;
    Packet { seq, frame: Some(f), color_lut: Some(vec![0; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]), ..Default::default() }
}

#[test]
fn far_cells_coarser_same_picture() {
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            eprintln!("skipped: no GPU adapter ({e:#})");
            return;
        }
    };
    if matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        eprintln!("skipped: a software adapter");
        return;
    }
    // SAFETY: the only test in this binary; nothing else reads the environment meanwhile.
    unsafe { std::env::remove_var("HEAT3D_VIEWPORT_LOD") };
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    // Rolling ground, 1000 x 1000 quads of 10 units: 2M triangles, in cells with coarser copies.
    let n = 1001usize;
    let mut vertices = Vec::with_capacity(n * n * 6);
    let h = |x: f32, z: f32| 40.0 * (x * 0.004).sin() * (z * 0.003).cos() + 8.0 * (x * 0.031 + z * 0.017).sin();
    for j in 0..n {
        for i in 0..n {
            let (x, z) = (i as f32 * 10.0, j as f32 * 10.0);
            let (dx, dz) = (h(x + 1.0, z) - h(x - 1.0, z), h(x, z + 1.0) - h(x, z - 1.0));
            let l = (dx * dx + 4.0 + dz * dz).sqrt();
            vertices.extend_from_slice(&[x, h(x, z), z, -dx / l, 2.0 / l, -dz / l]);
        }
    }
    let mut indices = Vec::with_capacity((n - 1) * (n - 1) * 6);
    for j in 0..n - 1 {
        for i in 0..n - 1 {
            let a = (j * n + i) as u32;
            indices.extend_from_slice(&[a, a + n as u32 + 1, a + 1, a, a + n as u32, a + n as u32 + 1]);
        }
    }
    // The cells and copies the renderer makes of it, to count what each view draws.
    let (mut sorted, mut cells) = heat3d_viewport::occlusion::cells_of(&vertices, &indices);
    heat3d_viewport::occlusion::add_lods(&vertices, None, &mut sorted, &mut cells);
    r.set_level(Some(&LevelMesh { uv_blend: None, vertices, colours: None, indices, structure: Vec::new(), glass: Vec::new(), edges: Vec::new(), water: Vec::new(), uvs: None, uv_tiles: None, tile_rects: None, bounds: [0.0; 6] }));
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
    let mut seq = 1;
    let mut shoot = |r: &mut Renderer, eye: [f32; 3], at: [f32; 3], lod: bool| -> Vec<u8> {
        // SAFETY: as above.
        unsafe {
            if lod {
                std::env::remove_var("HEAT3D_VIEWPORT_LOD");
            } else {
                std::env::set_var("HEAT3D_VIEWPORT_LOD", "off");
            }
        }
        let vp = view_proj(eye, at, 0.8, W as f32 / H as f32, 1.0);
        let picture: Arc<Mutex<Option<Vec<u8>>>> = Arc::default();
        let pc = picture.clone();
        r.request_capture(Box::new(move |c| *pc.lock().unwrap() = c.map(|c| c.rgba())));
        seq += 1;
        r.draw(&[packet(&vp, eye, seq)], &view, (W, H), false);
        for _ in 0..100 {
            let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
            r.poll();
            if picture.lock().unwrap().is_some() {
                break;
            }
        }
        let p = picture.lock().unwrap().take().expect("the picture read back");
        p
    };
    let mut coarser = 0;
    // Far off over it, far off and low down (its far side at a grazing angle), and high above.
    for (eye, at) in [([-25000.0, 12000.0, -25000.0], [5000.0, 0.0, 5000.0]), ([-30000.0, 900.0, 4000.0], [5000.0, 0.0, 5000.0]), ([5000.0, 90000.0, -1000.0], [5000.0, 0.0, 5000.0])] {
        let v = heat3d_viewport::occlusion::View::new(&view_proj(eye, at, 0.8, W as f32 / H as f32, 1.0), W as f32, H as f32, f32::INFINITY);
        let (drawn, whole) = v.triangles(&cells);
        eprintln!("eye {eye:?}: {drawn} triangles drawn, {whole} of them in cells at full detail");
        coarser += drawn - whole;
        let full = shoot(&mut r, eye, at, false);
        let coarse = shoot(&mut r, eye, at, true);
        if let Ok(dir) = std::env::var("LOD_PICTURE_DUMP") {
            std::fs::write(format!("{dir}/full-{}.rgba", eye[0] as i32), &full).unwrap();
            std::fs::write(format!("{dir}/coarse-{}.rgba", eye[0] as i32), &coarse).unwrap();
        }
        let px = (W * H) as usize;
        let off = |t: i32| full.chunks_exact(4).zip(coarse.chunks_exact(4)).filter(|(a, b)| (0..3).any(|k| (a[k] as i32 - b[k] as i32).abs() > t)).count() as f64 / px as f64;
        let mean = full.iter().zip(&coarse).map(|(a, b)| (*a as f64 - *b as f64).abs()).sum::<f64>() / full.len() as f64;
        eprintln!("eye {eye:?}: mean {mean:.3}/255, off by > 8 {:.3} %, > 32 {:.3} %", off(8) * 100.0, off(32) * 100.0);
        assert!(full.chunks_exact(4).any(|p| p[..3] != full[..3]), "an empty picture");
        assert!(mean < 0.5 && off(8) < 0.01 && off(32) < 0.002, "the coarser copies change the picture: mean {mean}, {} % off by > 8", off(8) * 100.0);
    }
    assert!(coarser > 0, "no cell drawn coarser in any view");
}
