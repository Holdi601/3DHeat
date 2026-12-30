//! The World map's earth, held against the page's own reckoning (`native/vectors/globe`, written by
//! `src/globe/native/globePacket.test.ts`): made-up ground with coloured marks whose places on the
//! screen the page's camera worked out in double.
//!
//! - Every mark comes out within a hundredth of a pixel of the page's, and nothing trembles when the
//!   eye moves a millimetre at a time a few metres over the ground.
//! - Every message and frame goes through wgpu's own checks on a device that draws nothing (no card,
//!   no driver).
//! - With `HEAT3D_GPU_SMOKE=1` (lavapipe in CI) the picture is drawn and the marks' colours are looked
//!   for where they belong; `HEAT3D_GLOBE_DUMP=<dir>` keeps the pictures.

use std::time::{Duration, Instant};

use heat3d_viewport::generated::*;
use heat3d_viewport::globe::{pack_tile, read_message, GlobeFrame, Message, TileMsg, VERTEX_BYTES};
use heat3d_viewport::packet::{self, Packet};
use heat3d_viewport::wgpu;

fn dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/globe")
}

fn messages() -> Vec<Vec<u8>> {
    let b = std::fs::read(dir().join("messages.bin")).unwrap();
    let mut out = Vec::new();
    let mut at = 0;
    while at < b.len() {
        let n = u32::from_le_bytes(b[at..at + 4].try_into().unwrap()) as usize;
        out.push(b[at + 4..at + 4 + n].to_vec());
        at += 4 + n;
    }
    out
}

fn scene(name: &str) -> Packet {
    packet::decode(&std::fs::read(dir().join(format!("{name}.packet"))).unwrap()).unwrap()
}

struct Mark {
    name: String,
    offset: [f64; 3],
    x: f64,
    y: f64,
}

fn marks(name: &str) -> (Vec<Mark>, [f64; 3]) {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir().join("expected.json")).unwrap()).unwrap();
    let s = &v[name];
    let three = |v: &serde_json::Value| std::array::from_fn(|k| v[k].as_f64().unwrap());
    let list = s["marks"].as_array().unwrap().iter().map(|m| Mark { name: m["name"].as_str().unwrap().into(), offset: three(&m["offset"]), x: m["x"].as_f64().unwrap(), y: m["y"].as_f64().unwrap() }).collect();
    (list, three(&s["centre"]))
}

/// What the tile shader does with a vertex, in the card's own floats: its pixel and its depth.
fn shade(f: &GlobeFrame, mv: &[f32; 16], p: [f32; 3]) -> (f32, f32, f32) {
    let v: [f32; 3] = std::array::from_fn(|r| mv[r] * p[0] + mv[4 + r] * p[1] + mv[8 + r] * p[2] + mv[12 + r]);
    let w = -v[2];
    let (cx, cy) = (v[0] * f.proj[0] / w, v[1] * f.proj[1] / w);
    ((cx * 0.5 + 0.5) * f.rect[2], (0.5 - cy * 0.5) * f.rect[3], f.proj[2] / w)
}

#[test]
fn marks_are_where_the_page_puts_them() {
    for name in ["street", "down"] {
        let f = scene(name).globe.expect("a globe frame");
        let (list, centre) = marks(name);
        let mv = f.model_view(centre);
        for m in &list {
            let (x, y, depth) = shade(&f, &mv, m.offset.map(|v| v as f32));
            let off = ((x as f64 - m.x).powi(2) + (y as f64 - m.y).powi(2)).sqrt();
            assert!(off < 0.01, "{name}, {}: {x} {y}, the page says {} {} ({off} px)", m.name, m.x, m.y);
            assert!(depth > 0.0 && depth < 1.0, "{name}: depth {depth}");
        }
    }
}

/// A wrong way of doing it, single floats from the earth's centre, would jump by half a metre here.
#[test]
fn nothing_trembles_close_to_the_ground() {
    let f = scene("street").globe.unwrap();
    let (list, centre) = marks("street");
    let axes = f.axes;
    let place = |f: &GlobeFrame, o: [f64; 3]| -> (f64, f64) {
        // The same in double throughout.
        let d: [f64; 3] = std::array::from_fn(|k| centre[k] + o[k] - f.eye[k]);
        let v: [f64; 3] = std::array::from_fn(|r| axes[r][0] * d[0] + axes[r][1] * d[1] + axes[r][2] * d[2]);
        ((v[0] * f.proj[0] as f64 / -v[2] * 0.5 + 0.5) * f.rect[2] as f64, (0.5 - v[1] * f.proj[1] as f64 / -v[2] * 0.5) * f.rect[3] as f64)
    };
    let mut worst = 0f64;
    for step in 0..400 {
        // A camera going down to three metres and along, a millimetre and a bit at a time, on a 4K screen.
        let mut g = f.clone();
        g.rect = [0.0, 0.0, 3840.0, 2160.0];
        for k in 0..3 {
            g.eye[k] -= axes[2][k] * (55.0 + step as f64 * 0.0013);
            g.eye[k] += axes[0][k] * step as f64 * 0.0011;
        }
        let mv = g.model_view(centre);
        for m in &list {
            let (x, y, _) = shade(&g, &mv, m.offset.map(|v| v as f32));
            let (tx, ty) = place(&g, m.offset);
            if (0.0..3840.0).contains(&tx) && (0.0..2160.0).contains(&ty) {
                worst = worst.max(((x as f64 - tx).powi(2) + (y as f64 - ty).powi(2)).sqrt());
            }
        }
    }
    assert!(worst > 0.0 && worst < 0.05, "{worst} px off at most");
}

#[test]
fn depth_tells_five_centimetres_apart_near_and_a_metre_far_off() {
    let f = scene("street").globe.unwrap();
    // 1 / distance in a float reversed: steps near nothing are the finest.
    let depth = |d: f64| (f.proj[2] as f64 / d) as f32;
    assert!(depth(80.0) > depth(80.001));
    assert!(depth(5_000.0) > depth(5_000.1));
    assert!(depth(300_000.0) > depth(300_001.0));
}

#[test]
fn a_tile_is_squeezed_without_moving_it() {
    let list = messages();
    let Message::Tile(t) = read_message(&list[1]).unwrap() else { panic!("a tile") };
    let (v, i, short) = pack_tile(&t);
    assert!(short);
    assert_eq!((v.len(), i.len()), (t.verts * VERTEX_BYTES, t.indices.len() * 2));
    for k in 0..t.verts {
        let at = |o: usize| f32::from_le_bytes(v[k * VERTEX_BYTES + o..k * VERTEX_BYTES + o + 4].try_into().unwrap());
        assert_eq!([at(0), at(4), at(8)], t.vertices[k * 6..k * 6 + 3]);
        // No picture: the shader is told so by a place under 0.
        assert_eq!(at(24), -1.0);
        let n = i16::from_le_bytes(v[k * VERTEX_BYTES + 12..k * VERTEX_BYTES + 14].try_into().unwrap()) as f32 / 32767.0;
        assert!((n - t.vertices[k * 6 + 3]).abs() < 1e-4);
    }
    // Past 65,536 vertices the triangles need their 32 bits.
    let big = TileMsg { verts: 65537, vertices: vec![0.0; 65537 * 6], colours: vec![0.0; 65537 * 3], indices: vec![0, 1, 65536], ..Default::default() };
    let (_, i, short) = pack_tile(&big);
    assert!(!short && i[8..12] == 65536u32.to_le_bytes());
}

#[test]
fn broken_bytes_are_refused_not_drawn() {
    let list = messages();
    let tile = &list[1];
    for cut in [0, 3, 4, 40, tile.len() - 4] {
        assert!(read_message(&tile[..cut]).is_err(), "cut at {cut}");
    }
    // A triangle naming a vertex the tile has not.
    let mut bad = tile.clone();
    let n = bad.len();
    bad[n - 4..].copy_from_slice(&999u32.to_le_bytes());
    assert!(read_message(&bad).is_err());
    // Counts that would overflow.
    let mut bad = tile.clone();
    bad[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(read_message(&bad).is_err());
    assert!(read_message(&99u32.to_le_bytes()).is_err());
    let mut p = std::fs::read(dir().join("street.packet")).unwrap();
    p.truncate(p.len() - 4);
    assert!(packet::decode(&p).is_err());
    let mut p = std::fs::read(dir().join("street.packet")).unwrap();
    p[28..36].copy_from_slice(&f64::NAN.to_le_bytes());
    assert!(packet::decode(&p).is_err(), "an eye that is nowhere");
}

// ---- on a device

const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

fn globe_with_all(device: &wgpu::Device, queue: &wgpu::Queue) -> heat3d_viewport::globe::Globe {
    let mut g = heat3d_viewport::globe::Globe::new(device, queue, FORMAT);
    for m in messages() {
        g.message(device, queue, m, || {});
    }
    ready(&mut g);
    g
}

fn ready(g: &mut heat3d_viewport::globe::Globe) {
    let t = Instant::now();
    while g.waiting() > 0 {
        g.take_ready();
        std::thread::sleep(Duration::from_millis(1));
        assert!(t.elapsed() < Duration::from_secs(60), "the globe's thread does not answer");
    }
}

fn target(device: &wgpu::Device, w: u32, h: u32) -> (wgpu::Texture, wgpu::TextureView) {
    let t = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("out"),
        size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let v = t.create_view(&Default::default());
    (t, v)
}

/// wgpu checks every pipeline, group, buffer and pass here as it would with a card, and draws nothing.
#[test]
fn everything_passes_the_checks_with_no_card() {
    let mut d = wgpu::InstanceDescriptor::new_without_display_handle();
    d.backends = wgpu::Backends::NOOP;
    d.backend_options.noop = wgpu::NoopBackendOptions { enable: true, ..Default::default() };
    let instance = wgpu::Instance::new(d);
    let adapter = pollster::block_on(instance.request_adapter(&Default::default())).expect("the adapter that draws nothing");
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default())).expect("device");
    let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let mut g = globe_with_all(&device, &queue);
    assert_eq!((g.tiles(), g.points()), (4, 2));
    let held = g.bytes;
    let (_, view) = target(&device, 800, 500);
    let draw = |g: &mut heat3d_viewport::globe::Globe, f: &GlobeFrame| {
        let mut e = device.create_command_encoder(&Default::default());
        g.draw(&device, &queue, &mut e, &view, (800, 500), f);
        queue.submit(Some(e.finish()));
    };
    for name in ["street", "down", "space"] {
        let f = scene(name).globe.unwrap();
        draw(&mut g, &f);
        assert_eq!(g.missing, 0, "{name}");
        // Partly and wholly off the window, and a tile that has not come yet.
        for rect in [[-100.0, -50.0, 640.0, 360.0], [700.0, 400.0, 640.0, 360.0], [900.0, 0.0, 640.0, 360.0], [0.0, 0.0, 800.0, 500.0]] {
            let mut f = GlobeFrame { rect, ..f.clone() };
            f.tiles.push(77);
            draw(&mut g, &f);
        }
    }
    // More tiles than the draws' block had room for.
    let street = scene("street").globe.unwrap();
    let many = GlobeFrame { tiles: (0..600).map(|i| 1 + i % 4).collect(), ..street.clone() };
    draw(&mut g, &many);
    // Other weights for the points, then their own again.
    let words = |w: &[u32]| w.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>();
    let send = |g: &mut heat3d_viewport::globe::Globe, w: &[u32]| {
        g.message(&device, &queue, words(w), || {});
        ready(g);
    };
    send(&mut g, &[GLOBE_MSG_WEIGHTS, 1]);
    send(&mut g, &[GLOBE_MSG_WEIGHT_SLICE, 0, 0f32.to_bits(), 1f32.to_bits()]);
    draw(&mut g, &scene("space").globe.unwrap());
    send(&mut g, &[GLOBE_MSG_WEIGHTS, 0]);
    draw(&mut g, &scene("space").globe.unwrap());
    // Tiles let go: one that is there, one whose message is still on its way (it must not stay for good).
    g.absorb(&GlobeFrame { gone: vec![4, 50], ..Default::default() });
    assert_eq!(g.tiles(), 3);
    assert!(g.bytes < held);
    let mut late = messages()[1].clone();
    late[4..8].copy_from_slice(&50u32.to_le_bytes());
    g.message(&device, &queue, late, || {});
    ready(&mut g);
    assert_eq!(g.tiles(), 3);
    send(&mut g, &[GLOBE_MSG_HEAT, 0, 0]);
    assert_eq!(g.points(), 0);
    send(&mut g, &[GLOBE_MSG_CLEAR]);
    assert_eq!((g.tiles(), g.bytes), (0, 0));
    if let Some(e) = pollster::block_on(scope.pop()) {
        panic!("{e}");
    }
}

fn read(device: &wgpu::Device, queue: &wgpu::Queue, g: &mut heat3d_viewport::globe::Globe, f: &GlobeFrame, w: u32, h: u32) -> Vec<[u8; 4]> {
    let (tex, view) = target(device, w, h);
    let stride = (w * 4).next_multiple_of(256);
    let buf = device.create_buffer(&wgpu::BufferDescriptor { label: Some("read"), size: (stride * h) as u64, usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
    let mut e = device.create_command_encoder(&Default::default());
    g.draw(device, queue, &mut e, &view, (w, h), f);
    e.copy_texture_to_buffer(
        tex.as_image_copy(),
        wgpu::TexelCopyBufferInfo { buffer: &buf, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(stride), rows_per_image: None } },
        wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
    );
    queue.submit(Some(e.finish()));
    buf.slice(..).map_async(wgpu::MapMode::Read, |r| r.expect("mapped"));
    device.poll(wgpu::PollType::wait_indefinitely()).expect("poll");
    let data = buf.slice(..).get_mapped_range().expect("mapped");
    data.chunks_exact(stride as usize).flat_map(|row| row[..w as usize * 4].chunks_exact(4).map(|p| [p[0], p[1], p[2], p[3]]).collect::<Vec<_>>()).collect()
}

#[test]
fn the_picture_shows_the_marks_where_they_belong() {
    // Only where a card (or lavapipe, or WARP with HEAT3D_SOFTWARE_ADAPTER=1) is asked for: somebody may be playing on it.
    if !std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1") {
        eprintln!("skipped: HEAT3D_GPU_SMOKE is not set");
        return;
    }
    let (_, adapter, _) = heat3d_viewport::viewport::adapter(None).expect("HEAT3D_GPU_SMOKE=1 but no adapter");
    let info = adapter.get_info();
    eprintln!("adapter: {} ({:?}, {:?})", info.name, info.backend, info.device_type);
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default())).expect("device");
    let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let mut g = globe_with_all(&device, &queue);
    let (w, h) = (720u32, 400u32);
    let dump = std::env::var_os("HEAT3D_GLOBE_DUMP").map(std::path::PathBuf::from);
    let mut shoot = |name: &str| {
        let f = scene(name).globe.unwrap();
        let p = read(&device, &queue, &mut g, &f, w, h);
        if let Some(d) = &dump {
            // A picture any viewer opens: plain PPM.
            let mut b = format!("P6 {w} {h} 255\n").into_bytes();
            b.extend(p.iter().flat_map(|c| [c[0], c[1], c[2]]));
            std::fs::write(d.join(format!("{name}.ppm")), b).unwrap();
        }
        (f, p)
    };
    let red = |c: [u8; 4]| c[0] > 90 && c[0] as u32 > 2 * c[1].max(c[2]) as u32;
    let green = |c: [u8; 4]| c[1] > 90 && c[1] as u32 > 2 * c[0].max(c[2]) as u32;
    let blue = |c: [u8; 4]| c[2] > 90 && c[2] as u32 > 2 * c[0].max(c[1]) as u32;
    let grey = |c: [u8; 4]| c[0] > 40 && c[0].abs_diff(c[1]) < 25 && c[1].abs_diff(c[2]) < 25;
    for name in ["street", "down"] {
        let (f, p) = shoot(name);
        let at = |x: f64, y: f64| p[(y + f.rect[1] as f64) as usize * w as usize + (x + f.rect[0] as f64) as usize];
        for m in marks(name).0 {
            let c = at(m.x, m.y);
            let ok = match m.name.as_str() {
                "red" => red(c),
                "green" => green(c),
                "blue" => blue(c),
                // Five centimetres under the ground: the ground hides it.
                _ => grey(c),
            };
            assert!(ok, "{name}: {} at {:.1} {:.1} is {c:?}", m.name, m.x, m.y);
        }
        // Outside the view nothing but space.
        if name == "down" {
            assert_eq!(p[0], p[(w * h - 1) as usize]);
            assert!(p[0][2] < 40);
        }
        // The draped picture's yellow quarter (out of view from straight above).
        assert!(name == "down" || p.iter().any(|c| c[0] > 120 && c[1] > 120 && c[2] < 60), "{name}: no yellow of the picture");
    }
    let (_, p) = shoot("space");
    let at = |x: u32, y: u32| p[(y * w + x) as usize];
    // The heat in the middle, sea beside it, space in the corner.
    let mid = at(320, 180);
    assert!(mid[0] > 150 && mid[0] > mid[2], "the heat's middle is {mid:?}");
    let sea = at(320, 90);
    assert!(sea[2] > sea[0], "the sea is {sea:?}");
    // The heat's other point is on the far side: one bump only.
    let hot = p.iter().filter(|c| c[0] > 150).count();
    assert!((50..4000).contains(&hot), "{hot} hot pixels");
    assert!(at(2, 2)[0] < 30, "space is {:?}", at(2, 2));
    if let Some(e) = pollster::block_on(scope.pop()) {
        panic!("{e}");
    }
}
