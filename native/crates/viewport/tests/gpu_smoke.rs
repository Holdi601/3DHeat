//! The renderer on a real adapter - or lavapipe, Mesa's software Vulkan, in CI: every pipeline made
//! (heat, binning, composite, level with its structures and water, the structure depth and
//! the peeled layers, lines, figures, cubes, zones, spawn marks, volume contours,
//! engagement ranges with a view taken from the level, line heat, wedges with the direction
//! field over them, the rate map, the GPU tracks' place and finish passes and their
//! indirect draws, surface and volume heat: the world grid binned three ways, folded, painted
//! and ray-marched, the page's labels over the picture), one frame of heat drawn offscreen with
//! no validation error, and the heat read back. Skipped where no adapter is found, unless
//! `HEAT3D_GPU_SMOKE=1` asks for one (the Linux CI job, with lavapipe installed).

use std::sync::{Arc, Mutex};

use heat3d_viewport::generated::*;
use heat3d_viewport::heatmodes::{RowData, ROW_DIRS, ROW_LINES};
use heat3d_viewport::loader::PageChunk;
use heat3d_viewport::packet::{AbilityFx, Contours, Glyphs, KeyedArray, Overlays, Packet, PlanEntry, PointPart, Ranges, SceneStatic, Spawns, Top, TracksFrame, WorldBars, WorldFold, WorldFrame, Zones, NO_CUT};
use heat3d_viewport::samples::SampleMsg;
use heat3d_viewport::LevelMesh;
use heat3d_viewport::wgpu;
use heat3d_viewport::Renderer;

const SIDE: u32 = 64;

/// A 64 x 64 grid of rows on the ground of a unit box, one block.
fn chunk() -> PageChunk {
    let rows = (SIDE * SIDE) as usize;
    let mut positions = Vec::with_capacity(rows * 8);
    for i in 0..rows {
        let x = ((i % SIDE as usize) as f32 / (SIDE - 1) as f32 * 65535.0) as u32;
        let z = ((i / SIDE as usize) as f32 / (SIDE - 1) as f32 * 65535.0) as u32;
        positions.extend_from_slice(&(x | (32768 << 16)).to_le_bytes());
        positions.extend_from_slice(&z.to_le_bytes());
    }
    PageChunk {
        index: 0,
        start: 0,
        rows,
        aabb_min: [0.0; 3],
        aabb_size: [1.0; 3],
        time_min: 0.0,
        time_scale: 1.0,
        life_scale: 1.0,
        positions,
        times: None,
    }
}

/// Looking straight down the box: x across, z up the picture, an orthographic view.
fn packet() -> Packet {
    let mut f = vec![0f32; FRAME_WORDS];
    // Column-major: clip.x = 2x - 1, clip.y = 2z - 1, depth 0.5.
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
    f[F_RADIUS] = 0.05;
    f[F_CENTRE] = 1.0;
    f[F_FALLOFF] = 1.0;
    f[F_SATURATION] = 1.0;
    f[F_MIN_PX] = 1.0;
    f[F_MAX_PX] = 32.0;
    f[F_CUT_LEVEL..F_CUT_LEVEL + 12].copy_from_slice(&NO_CUT);
    f[F_CUT_DATA..F_CUT_DATA + 12].copy_from_slice(&NO_CUT);
    f[F_SHOW_GRID] = 1.0;
    f[F_GRID_SPACING] = 0.1;
    f[F_GRID_EXTENT] = 1.0;
    // The level, its structures (faces, edges) and water, occluding the heat behind the wall.
    f[F_LEVEL_ON] = 1.0;
    f[F_LEVEL_OPACITY] = 1.0;
    f[F_LEVEL_BRIGHTNESS] = 1.0;
    f[F_STRUCT_FACE_OPACITY] = 0.3;
    f[F_STRUCT_WIRE_OPACITY] = 0.6;
    f[F_STRUCT_TINT..F_STRUCT_TINT + 3].copy_from_slice(&[0.8, 0.9, 1.0]);
    f[F_STRUCT_FACES] = 1.0;
    f[F_STRUCT_WIRE] = 1.0;
    f[F_WATER_OPACITY] = 0.8;
    f[F_WATER_SHOW] = 1.0;
    f[F_OCCLUSION] = 0.8;
    f[F_OCCLUSION_FLOOR] = 0.1;
    f[F_OCCLUDED_EXTRA] = 0.5;
    Packet {
        seq: 1,
        frame: Some(f),
        plan: vec![PlanEntry { chunk: 0, min_row: 0, max_row: SIDE * SIDE, starts: vec![0] }],
        color_lut: Some(vec![255; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]),
        // A cube, a figure, a glyph, a triangle, a trail, the objectives' marks and the lines over
        // the picture, so every scene pipeline draws too.
        cubes: vec![0.5, 0.5, 0.5, 1.0, 0.0, 0.0, 0.0, 0.0],
        figures: vec![(7, 1, 0, 0, heat3d_viewport::packet::WHOLE)],
        instances: instance(),
        tris: tri(),
        trails: tri()[..14].to_vec(),
        overlay: tri()[..14].to_vec(),
        glyphs: Some(Glyphs { style: 0.0, mode: 0.0, ticks: 0.0, sides: vec![1.0; 64], instances: instance() }),
        top: Some(Top {
            lines: tri()[..14].to_vec(),
            static_version: 1,
            static_count: 2,
            static_data: Some(tri()[..14].to_vec()),
            tris_count: 3,
            tris_data: Some(tri()),
            ground_count: 3,
            ground_data: Some(tri()),
            under: false,
            under_lines: Vec::new(),
            under_keep: false,
            ..Default::default()
        }),
        overlays: Some(overlays()),
        ability_fx: AbilityFx { ground: 1, instances: [[0.7, 0.5, 0.3, 0.0, 1.0, 1.0, 0.0, 0.2, 0.0, 0.0, 9.0, 0.5, 0.2, 1.0, 0.2, 1.0, 1.0, 0.0, 2.0, 0.0], [0.7, 0.9, 0.3, 0.0, 0.0, 0.0, 0.0, 0.1, 0.0, 0.0, 0.0, 0.0, 0.2, 1.0, 0.2, 1.0, 1.0, 0.0, 0.0, 0.0]].concat() },
        ranges: Some(ranges(&vp)),
        ..Default::default()
    }
}

/// Two shells (a sphere, then a cone), the ground shaded, one face of a view taken from the level.
fn ranges(vp: &[f32; 16]) -> Ranges {
    let mut shell_uniform = vec![0f32; SHELL_UNIFORM_BYTES as usize / 4];
    shell_uniform[..16].copy_from_slice(vp);
    shell_uniform[19] = 0.5;
    shell_uniform[20] = 1.0;
    let mut ground = vec![0f32; GROUND_UNIFORM_BYTES as usize / 4];
    ground[..16].copy_from_slice(vp);
    let mut instance = vec![0f32; SHELL_FLOATS as usize];
    instance[..4].copy_from_slice(&[0.5, 0.5, 0.5, 0.3]);
    Ranges {
        count: 2,
        cone_start: 1,
        sphere: 3,
        cone: 3,
        mesh: Some(vec![0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0]),
        shell_uniform,
        instances: [instance.clone(), instance].concat(),
        ground: Some(ground),
        // The first view's face and the last's: the views grow to their most.
        captures: [0, VIEW_LAYERS - 1].map(|l| (l, vec![0.5, 0.6, 0.5, 2.0, 1.0, 0.0, 0.0, 0.001, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0])).to_vec(),
    }
}

/// A zone's triangle (on the ground too), a spawn mark with its line, a volume's contours.
fn overlays() -> Overlays {
    let mut verts = Vec::new();
    for (x, z) in [(0.2f32, 0.2f32), (0.8, 0.2), (0.5, 0.8)] {
        // xyz, middle, part (fill), angle, zone 0, radius.
        verts.extend_from_slice(&[x, 0.5, z, 0.5, 0.5, 0.5, 3.0, 0.25, 0.0, 0.3]);
    }
    let state = vec![1.0, 0.2, 0.2, 1.0, 0.2, 0.2, 1.0, 0.5];
    let mut block = vec![0f32; VOLUME_BLOCK_FLOATS as usize];
    block[..4].copy_from_slice(&[1.0, 1.0, 0.0, 1.5]);
    let identity = vec![1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    Overlays {
        zones: Some(Zones { ground: true, xray: 0.5, min_px: 28.0, count: 3, state, verts: Some(verts) }),
        spawns: Some(Spawns { count: 1, lines: true, dpr: 1.0, data: Some(vec![0.5, 0.5, 0.5, 0.3, 1.0, 0.5, 0.2, 1.0, 0.3, 0.5, 0.3, 1.0]) }),
        contours: Some(Contours { block, colors: vec![1.0; (MAX_GPU_VOLUMES * 4) as usize], inv: identity }),
    }
}

/// The same frame with the objectives under the units (`objectivesUnder`).
fn packet_under() -> Packet {
    let mut p = packet();
    p.seq = 2;
    p.top.as_mut().unwrap().under = true;
    p.top.as_mut().unwrap().under_lines = tri()[..14].to_vec();
    p
}

/// Three vertices, seven floats each (xyz, rgba).
fn tri() -> Vec<f32> {
    vec![0.1, 0.5, 0.1, 1.0, 1.0, 1.0, 1.0, 0.9, 0.5, 0.1, 1.0, 1.0, 1.0, 1.0, 0.5, 0.5, 0.9, 1.0, 1.0, 1.0, 1.0]
}

/// One figure instance in the middle of the box (`INSTANCE_STRIDE` floats).
fn instance() -> Vec<f32> {
    vec![0.5, 0.5, 0.5, 0.1, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, -100.0]
}

/// A one-triangle figure mesh (`MESH_STRIDE` floats a vertex), sent as the page sends it; each
/// vertex with a place in an atlas (the last float, the atlas's corner), read when one is bound.
fn mesh_slice() -> Vec<u8> {
    let mut v = Vec::new();
    for p in [[0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]] {
        v.extend_from_slice(&p);
        v.extend_from_slice(&[0.8, 0.8, 0.8, 1.0, 0.0, 1.0, 0.0, 0.5, 1.0]);
        v.extend_from_slice(&[0.0; 11]);
        v.push(-1.0);
    }
    let bytes: &[u8] = bytemuck::cast_slice(&v);
    let mut out = Vec::new();
    for w in [7u32, 3, bytes.len() as u32, 0] {
        out.extend_from_slice(&w.to_le_bytes());
    }
    out.extend_from_slice(bytes);
    out
}

/// A GPU tracks store of one track drawn with the mesh above (`nativeTracks.ts` messages): the
/// begin message, then each array in one slice. The track has no keys, so nothing is placed; the
/// passes (place, marks, finish), bindings and indirect draws (meshes, trails, glyphs) are what is checked.
fn tracks_messages() -> Vec<Vec<u8>> {
    let le = |w: &[u32]| w.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>();
    // Tracks, keys, keys (2), attitudes, one death's mark and its colour, the turrets' rows (none
    // for the track), one event.
    let want = [64u32, 16, 16, 16, 16, 4, 8, 48];
    let mut begin = vec![0u32, 5, 1, 1, 4];
    begin.extend_from_slice(&want);
    // The mesh, then its flags: its turrets name their guns (`tracks.rs` `MESH_GUNS`).
    begin.extend_from_slice(&[7, 1]);
    begin.extend_from_slice(&[0, 1, 1, 1]);
    begin.extend_from_slice(&[3, 0, 0, 0, 6, 0, 0, 0]);
    let mut out = vec![le(&begin)];
    for (i, n) in want.iter().enumerate() {
        let mut m = le(&[1, 5, i as u32, 0]);
        m.extend(std::iter::repeat_n(0u8, *n as usize));
        out.push(m);
    }
    out
}

/// A store of one track drawn from the core's keys (`BEGIN_CORE`, `Tracks::core_keys`): a unit's
/// keys built by the core, the page's table (first key, count, chunk spans after the table, span)
/// and its mark arrays the only arrays sent.
fn core_tracks(r: &mut Renderer) {
    use heat3d_core::tracks::{build_keys, TrackInput, TrackOptions};
    let n = 200;
    let px: Vec<f32> = (0..n).map(|k| 0.5 + 0.3 * (k as f32 * 0.05).sin()).collect();
    let pz: Vec<f32> = (0..n).map(|k| 0.5 - 0.3 * (k as f32 * 0.05).cos()).collect();
    let py = vec![0.5f32; n];
    let time: Vec<f32> = (0..n).map(|k| k as f32 * 0.5).collect();
    let yaw: Vec<f32> = (0..n).map(|k| k as f32 * 0.05).collect();
    let person = vec![0u32; n];
    let inp = TrackInput { px: &px, py: &py, pz: &pz, time: &time, person: &person, yaw: Some(&yaw), pitch: None, roll: None, events: None, shared: None, persons: 1 };
    let k = build_keys(&inp, &TrackOptions { units: 1.0, max_keys: 1 << 20 }).expect("core keys");
    let e = k.persons[0];
    assert_eq!(e.count as usize, n);
    r.tracks.core_keys(6, std::sync::Arc::new(k));
    let le = |w: &[u32]| w.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>();
    let mut table = vec![0u32; 16];
    table[0] = e.first;
    table[1] = e.count;
    table[2] = 0xff0000ff;
    table[4] = 2.0f32.to_bits();
    table[5] = 2;
    table[7] = 16 + e.chunk;
    for j in 0..6 {
        table[8 + j] = e.span[j].to_bits();
    }
    let want = [64u32, 0, 0, 0, 16, 4, 0, 0];
    let mut begin = vec![3u32, 6, 1, 1, 4];
    begin.extend_from_slice(&want);
    // The mesh, then its flags (none).
    begin.extend_from_slice(&[7, 0]);
    begin.extend_from_slice(&[0, 1, 1, 1]);
    begin.extend_from_slice(&[3, 0, 0, 0, 6, 0, 0, 0]);
    r.tracks.message(&r.device, &r.queue, &le(&begin), None).expect("core begin");
    let mut m = le(&[1, 6, 0, 0]);
    m.extend(le(&table));
    r.tracks.message(&r.device, &r.queue, &m, None).expect("table");
    for (i, len) in [(4u32, 16usize), (5, 4)] {
        let mut m = le(&[1, 6, i, 0]);
        m.extend(std::iter::repeat_n(0u8, len));
        r.tracks.message(&r.device, &r.queue, &m, None).expect("marks");
    }
    assert_eq!(r.tracks.ready_id(), 6, "the core-keyed store whole");
}

fn tracks_frame() -> TracksFrame {
    let mut uniform = vec![0u32; TRACKS_UNIFORM_BYTES as usize / 4];
    let f = |v: f32| v.to_bits();
    for k in [0, 5, 10, 15] {
        uniform[k] = f(1.0);
    }
    uniform[24] = f(1.0);
    uniform[25] = f(1.0);
    uniform[26] = f(120.0);
    uniform[27] = f(2.0);
    uniform[28] = 1;
    uniform[29] = 1;
    uniform[37] = 1;
    // Trails and the marks' pass (one mark); room for both is the viewport's own to say.
    uniform[32] = f(5.0);
    uniform[34] = f(5.0);
    uniform[35] = f(9.0);
    uniform[36] = 1;
    // One event under way.
    uniform[49] = 1;
    TracksFrame { id: 5, uniform, vis: Some(vec![1, 0, 0, 0]), glyphs: Some(Glyphs { style: 0.0, mode: 2.0, ticks: 0.0, sides: vec![1.0; 64], instances: Vec::new() }) }
}

#[test]
fn draws_heat_offscreen() {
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
    eprintln!("adapter: {} ({:?}, {:?})", info.name, info.backend, info.device_type);
    // A software adapter only when asked for (lavapipe in the Linux job; a Windows runner's WARP is not this test's).
    if !required && matches!(info.device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        eprintln!("skipped: a software adapter, and HEAT3D_GPU_SMOKE is not set");
        return;
    }
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let c = chunk().upload(&r.device).expect("fits the card");
    r.add_chunk(c);
    r.figures.mesh_slice(&r.device, &r.queue, &mesh_slice()).expect("mesh");
    // The mesh's atlas (`figureSkins.ts`, `nativeRenderer.ts`): 4 x 4 and its two smaller levels, a
    // level a slice, then the mesh told to draw with it.
    let le = |w: &[u32]| w.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>();
    for (level, side) in [(0u32, 4u32), (1, 2), (2, 1)] {
        let mut m = le(&[0xFFFF_FFFE, 1, 4, 4, 3, level, 0, side]);
        m.extend(std::iter::repeat_n([90u8, 160, 40, 255], (side * side) as usize).flatten());
        r.figures.mesh_slice(&r.device, &r.queue, &m).expect("atlas slice");
    }
    assert_eq!(r.figures.skin_bytes, (16 + 4 + 1) * 4);
    // Its surface atlas (normal x and y, roughness, metal) at half the size, atlas 1's (`base` in the
    // levels word): the mesh draws with the surface pipelines.
    for (level, side) in [(0u32, 2u32), (1, 1)] {
        let mut m = le(&[0xFFFF_FFFE, 2, 2, 2, 2 | (1 << 8), level, 0, side]);
        m.extend(std::iter::repeat_n([150u8, 110, 90, 200], (side * side) as usize).flatten());
        r.figures.mesh_slice(&r.device, &r.queue, &m).expect("surface atlas slice");
    }
    assert_eq!(r.figures.skin_bytes, (16 + 4 + 1) * 4 + (4 + 1) * 4);
    r.figures.mesh_slice(&r.device, &r.queue, &le(&[0xFFFF_FFFD, 7, 1, 0])).expect("mesh's atlas");
    for m in tracks_messages() {
        r.tracks.message(&r.device, &r.queue, &m, None).expect("tracks message");
    }
    assert_eq!(r.tracks.ready_id(), 5, "the tracks store whole");
    // A flat level the views are taken from: four corners (position, normal), two triangles.
    let mut vertices = Vec::new();
    for (x, z) in [(0.0f32, 0.0f32), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
        vertices.extend_from_slice(&[x, 0.4, z, 0.0, 1.0, 0.0]);
    }
    // A wall standing across the middle (structures: faces, edges) and a pool (water), so the
    // structures' shells, their seal, the structure depth and the peeled layers draw too.
    for (x, y, z) in [(0.0f32, 0.4f32, 0.5f32), (1.0, 0.4, 0.5), (1.0, 0.9, 0.5), (0.0, 0.9, 0.5)] {
        vertices.extend_from_slice(&[x, y, z, 0.0, 0.0, 1.0]);
    }
    r.set_level(Some(&LevelMesh { uv_blend: None,
        vertices,
        colours: None,
        indices: vec![0, 1, 2, 0, 2, 3],
        structure: vec![4, 5, 6, 4, 6, 7],
        glass: vec![],
        edges: vec![4, 5, 5, 6, 6, 7, 7, 4],
        water: vec![0, 1, 2],
        // Textured (the atlas below, its cut-out texels), the wall's corners through a repeating tile.
        uvs: Some(vec![0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 0.0, 2.0, 0.0, 2.0, 2.0, 0.0, 2.0]),
        uv_tiles: Some(vec![0, 0, 0, 0, 1, 1, 1, 1]),
        tile_rects: Some(vec![0.0, 0.0, 0.5, 0.5]),
        bounds: [0.0; 6],
    }));
    // The level's atlas (`LEVEL_IMAGE`): 4 x 4 and its two smaller levels, half of it cut out.
    let mut atlas = Vec::new();
    for w in [LEVEL_IMAGE, 0, 4, 4, 3] {
        atlas.extend_from_slice(&w.to_le_bytes());
    }
    for (i, n) in [16usize, 4, 1].into_iter().enumerate() {
        for k in 0..n {
            atlas.extend_from_slice(&[200, 120, 60, if (k + i) % 2 == 0 { 255 } else { 0 }]);
        }
    }
    r.level_message(&atlas).expect("atlas");
    // Its surface atlas (`LEVEL_SURFACE`: normal, roughness, metal), 2 x 2 and one smaller level: the
    // textured draws below read it.
    let mut surface = Vec::new();
    for w in [LEVEL_SURFACE, 0, 2, 2, 2] {
        surface.extend_from_slice(&w.to_le_bytes());
    }
    for _ in 0..5 {
        surface.extend_from_slice(&[160, 100, 80, 255]);
    }
    r.level_message(&surface).expect("surface atlas");
    assert_eq!(r.level_textures(), (true, true, 16));
    // Other textures for the same level (`LEVEL_TILES`, a surface maps file read): the tiles' new places held until
    // the atlas they belong to, then put with it; no surface atlas follows, so the old one goes with the old atlas.
    let mut tiles = Vec::new();
    for w in [LEVEL_TILES, 8, 0] {
        tiles.extend_from_slice(&w.to_le_bytes());
    }
    for f in [0.0f32, 0.0, 0.25, 0.25, 0.5, 0.5, 0.25, 0.25] {
        tiles.extend_from_slice(&f.to_le_bytes());
    }
    r.level_message(&tiles).expect("tile places");
    assert_eq!(r.level_textures(), (true, true, 16), "nothing changed before the atlas");
    r.level_message(&atlas).expect("new atlas");
    assert_eq!(r.level_textures(), (true, false, 32), "places with the atlas, the old surface atlas gone");
    r.level_message(&surface).expect("surface atlas again");
    assert_eq!(r.level_textures(), (true, true, 32));
    r.figures.set_atlas(&r.device, &r.queue, &vec![255u8; (ATLAS_WIDTH * ATLAS_HEIGHT * 4) as usize]).expect("atlas");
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
    let heat: Arc<Mutex<Option<Option<Vec<f32>>>>> = Arc::default();
    let h = heat.clone();
    r.request_heat(0, Box::new(move |v| *h.lock().unwrap() = Some(v)));
    let picture: Arc<Mutex<Option<bool>>> = Arc::default();
    let pc = picture.clone();
    r.request_capture(Box::new(move |c| *pc.lock().unwrap() = Some(c.is_some_and(|c| c.rgba().len() == (SIDE * SIDE * 4) as usize))));
    r.draw(&[packet(), packet_under()], &view, (SIDE, SIDE), false);
    r.draw(&[packet()], &view, (SIDE, SIDE), false);
    heat_modes(&mut r, &view);
    let mut with_tracks = packet();
    with_tracks.tracks = Some(tracks_frame());
    r.draw(&[with_tracks.clone(), with_tracks.clone()], &view, (SIDE, SIDE), false);
    // The figures' pipelines with turrets' rows, made on a thread of their own, then drawn with.
    for _ in 0..600 {
        if r.figures.guns_ready() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert!(r.figures.guns_ready(), "the gun pipelines made");
    r.draw(&[with_tracks], &view, (SIDE, SIDE), false);
    // The same drawn from the core's keys.
    core_tracks(&mut r);
    let mut with_core = packet();
    with_core.tracks = Some(TracksFrame { id: 6, ..tracks_frame() });
    r.draw(&[with_core], &view, (SIDE, SIDE), false);
    // The atlas on the ground and the structures (textured, opaque: drawn solid), the ground's own
    // edges (built as the viewport does off its thread), then the ground as lines.
    let mut textured = packet();
    {
        let f = textured.frame.as_mut().unwrap();
        f[F_LEVEL_TEXTURE] = 1.0;
        f[F_STRUCT_TEXTURED] = 1.0;
        f[F_STRUCT_FACE_OPACITY] = 1.0;
        f[F_GROUND_WIRE_OPACITY] = 0.5;
        f[F_GROUND_WIRE_FADE..F_GROUND_WIRE_FADE + 2].copy_from_slice(&[10.0, 20.0]);
    }
    r.draw(&[textured.clone()], &view, (SIDE, SIDE), false);
    let wanted = r.take_wire_wanted();
    assert_eq!(wanted.len(), 1, "the ground's edges asked for once");
    for (id, token, idx) in wanted {
        r.set_ground_wire(id, token, &heat3d_viewport::occlusion::edge_list(&idx));
    }
    textured.frame.as_mut().unwrap()[F_LEVEL_WIREFRAME] = 1.0;
    r.draw(&[textured.clone()], &view, (SIDE, SIDE), false);
    assert!(r.take_wire_wanted().is_empty(), "the ground's edges asked for once only");
    // A world tile (`LEVEL_MESH` with an id), its image (`LEVEL_IMAGE`), drawn with the level's
    // look (every tile switch on), then dropped.
    let mut tile = Vec::new();
    let words = |v: &mut Vec<u8>, w: &[u32]| w.iter().for_each(|x| v.extend_from_slice(&x.to_le_bytes()));
    let floats = |v: &mut Vec<u8>, w: &[f32]| w.iter().for_each(|x| v.extend_from_slice(&x.to_le_bytes()));
    words(&mut tile, &[LEVEL_MESH, 7, 24, 3, 1, 3, 2, 0, 1, 0, 0, 0]);
    floats(&mut tile, &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
    for (x, z) in [(0.0f32, 0.0f32), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
        floats(&mut tile, &[x, 0.3, z, 0.0, 1.0, 0.0]);
    }
    floats(&mut tile, &[0.5; 12]);
    floats(&mut tile, &[0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0]);
    words(&mut tile, &[0, 1, 2, 0, 2, 3, 0, 1]);
    r.level_message(&tile).expect("tile mesh");
    let mut img = Vec::new();
    words(&mut img, &[LEVEL_IMAGE, 7, 2, 2, 2]);
    img.extend_from_slice(&[180u8; 20]);
    r.level_message(&img).expect("tile image");
    {
        let f = textured.frame.as_mut().unwrap();
        f[F_LEVEL_WIREFRAME] = 0.0;
        for k in [F_TILES_COLOURS, F_TILES_TEXTURE, F_TILES_WATER, F_TILES_FACES, F_TILES_WIRE] {
            f[k] = 1.0;
        }
    }
    // Made a few milliseconds a frame: the mesh and its image within a few frames.
    for _ in 0..10 {
        r.draw(&[textured.clone()], &view, (SIDE, SIDE), false);
        if !r.world_pending() {
            break;
        }
    }
    assert!(!r.world_pending(), "the tile made");
    for (id, token, idx) in r.take_wire_wanted() {
        r.set_ground_wire(id, token, &heat3d_viewport::occlusion::edge_list(&idx));
    }
    r.draw(&[textured.clone()], &view, (SIDE, SIDE), false);
    r.level_message(&[LEVEL_DROP.to_le_bytes(), 7u32.to_le_bytes()].concat()).expect("tile dropped");
    // A new simplification of the level (`LEVEL_INDICES`): one ground triangle, the wall, its edges;
    // the ground's edges asked for again and built from the new set.
    let mut idx = Vec::new();
    words(&mut idx, &[LEVEL_INDICES, 3, 6, 8, 0, 1, 2, 4, 5, 6, 4, 6, 7, 4, 5, 5, 6, 6, 7, 7, 4]);
    r.level_message(&idx).expect("level indices");
    r.draw(&[textured.clone()], &view, (SIDE, SIDE), false);
    let wanted = r.take_wire_wanted();
    // The level's first slab asks as `LEVEL_WIRE_ID | 0` (a world tile by its key).
    assert!(wanted.iter().any(|(id, _, i)| *id == 0x8000_0000 && i.len() == 3), "the new ground's edges asked for");
    for (id, token, idx) in wanted {
        r.set_ground_wire(id, token, &heat3d_viewport::occlusion::edge_list(&idx));
    }
    r.draw(&[textured.clone()], &view, (SIDE, SIDE), false);
    // A tiled terrain (`LEVEL_TERRAIN`: 4 x 4 tiles, 2 layers, a one-quad node grid, a one-triangle
    // "cube"), a tile's heights and classes, a cell of one box; drawn by a frame's nodes and cells
    // with occlusion on (the boxes in the seal, the structure depth and the peeled layers).
    let mut ter = Vec::new();
    words(&mut ter, &[LEVEL_TERRAIN, 4, 2, 12, 6, 18, 3]);
    floats(&mut ter, &[0.5; 64]);
    floats(&mut ter, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0]);
    words(&mut ter, &[0, 1, 2, 0, 2, 3]);
    floats(&mut ter, &[0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 1.0, 0.0, 1.0, 0.0]);
    words(&mut ter, &[0, 1, 2]);
    r.level_message(&ter).expect("terrain");
    let mut up = Vec::new();
    words(&mut up, &[LEVEL_TERRAIN_TILE, 1]);
    up.extend_from_slice(&[7u8; 32]);
    up.extend_from_slice(&[2u8; 16]);
    r.level_message(&up).expect("terrain tile");
    let mut cell = Vec::new();
    words(&mut cell, &[LEVEL_BOXES, 3, 1]);
    floats(&mut cell, &[0.2, 0.0, 0.0, 0.4, 0.0, 0.2, 0.0, 0.4, 0.0, 0.0, 0.2, 0.4]);
    r.level_message(&cell).expect("boxes");
    let mut on_terrain = textured.clone();
    on_terrain.terrain = Some(heat3d_viewport::terrain::TerrainFrame {
        nodes: vec![0.0, 0.0, 0.25, 0.1, 1.0, 0.0, 0.0, 0.0, 0.3, 0.001, 100.0, 200.0],
        count: 1,
        colours: true,
        cells: vec![3, 99],
    });
    {
        let f = on_terrain.frame.as_mut().unwrap();
        f[F_HIDE_BEHIND_GROUND] = 1.0;
        f[F_STRUCT_FACE_OPACITY] = 0.3;
    }
    r.draw(&[on_terrain.clone()], &view, (SIDE, SIDE), false);
    on_terrain.frame.as_mut().unwrap()[F_STRUCT_FACE_OPACITY] = 1.0;
    r.draw(&[on_terrain.clone()], &view, (SIDE, SIDE), false);
    // And with a cut on: the terrain's and the boxes' pipelines that cut, made with the plain ones.
    {
        let f = on_terrain.frame.as_mut().unwrap();
        f[F_CUT_LEVEL_ON] = 1.0;
        f[F_CUT_LEVEL + 4] = 0.5;
    }
    r.draw(&[on_terrain], &view, (SIDE, SIDE), false);
    r.level_message(&[LEVEL_TERRAIN, 0, 0, 0, 0, 0, 0].iter().flat_map(|w| w.to_le_bytes()).collect::<Vec<u8>>()).expect("no terrain");
    // An image level (`LEVEL_NONE`, then `LEVEL_MAP`): the map quad, 2 x 2.
    r.level_message(&LEVEL_NONE.to_le_bytes()).expect("no level");
    let mut map = Vec::new();
    for w in [LEVEL_MAP, 2, 2] {
        map.extend_from_slice(&w.to_le_bytes());
    }
    map.extend_from_slice(&[90u8; 16]);
    r.level_message(&map).expect("map");
    let mut on_map = packet();
    {
        let f = on_map.frame.as_mut().unwrap();
        f[F_LEVEL_ON] = 0.0;
        f[F_MAP_ON] = 1.0;
        f[F_MAP_RECT..F_MAP_RECT + 4].copy_from_slice(&[0.0, 0.0, 1.0, 1.0]);
        f[F_MAP_Y] = 0.4;
        f[F_MAP_OPACITY] = 1.0;
        f[F_MAP_DESATURATE] = 0.5;
        f[F_MAP_BRIGHTNESS] = 1.0;
    }
    r.draw(&[on_map], &view, (SIDE, SIDE), false);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
    for _ in 0..500 {
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if heat.lock().unwrap().is_some() && picture.lock().unwrap().is_some() {
            break;
        }
    }
    assert_eq!(*picture.lock().unwrap(), Some(true), "the picture read back");
    let field = heat.lock().unwrap().take().flatten().expect("the heat read back");
    let lit = field.iter().filter(|v| **v > 0.0).count();
    let total: f32 = field.iter().sum();
    eprintln!("heat: {} values, {lit} lit, total {total}", field.len());
    assert!(lit > 100 && total.is_finite() && total > 0.0, "no heat drawn: {lit} lit, total {total}");
}

/// Heat from tiles (`heattiles.rs`): a one-tile pyramid in a tile store, read by key, decoded off the
/// render thread, drawn with no rows loaded - bilinear, then as the rows' sprites with a hole and
/// team colours - and the heat read back.
#[test]
fn draws_heat_tiles_offscreen() {
    use heat3d_core::tiles::{encode_tile, tile_id, Meta, TileStore, TILE};
    use heat3d_viewport::heattiles::{TilesFrame, TILES_NUMBERS};
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            return;
        }
    };
    if !required && matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        return;
    }
    // A pyramid of one level-0 tile, two channels: every cell 1 in the first, 2 in the second.
    let root = std::env::temp_dir().join(format!("heat3d-viewport-tiles-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let key = "smoke";
    let mut cells = vec![1u32; TILE * TILE * 2];
    cells[TILE * TILE..].fill(2);
    let bytes = encode_tile(0, 0, 0, 2, &cells, false);
    std::fs::create_dir_all(root.join(key)).unwrap();
    std::fs::write(root.join(key).join("tiles.bin"), &bytes).unwrap();
    let meta = Meta { key: key.into(), size: 1.0, channels: 2, index: vec![[(0u32, [0u64, bytes.len() as u64])].into_iter().collect()], bytes: bytes.len() as u64, ..Default::default() };
    std::fs::write(root.join(key).join("meta.json"), serde_json::to_vec(&meta).unwrap()).unwrap();
    let store = Arc::new(TileStore::open(root.clone(), 1 << 30).unwrap());

    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    r.tiles.set_store(store);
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
    // The unit square, its texture whole; a count a unit of density (bilinear, no kernel).
    let mut inst = [0f32; TILE_INST_FLOATS as usize];
    inst[..8].copy_from_slice(&[0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0]);
    inst[8] = 1.0;
    inst[10] = 1.0 / TILE as f32;
    inst[12..16].copy_from_slice(&[1e9, 1e9, -1e9, -1e9]);
    let mut uniform = [0f32; TILES_NUMBERS];
    uniform[16..].copy_from_slice(&NO_CUT);
    uniform[1] = 1.0;
    let tiles = TilesFrame { key: key.into(), uniform, curve: None, components: 1, wkey: 0, weights: Vec::new(), tiles: vec![(tile_id(0, 0, 0), inst)] };
    let mut p = packet();
    p.plan.clear();
    p.ranges = None;
    p.heat_tiles = Some(tiles.clone());
    // Until the tile is read, decoded and uploaded: by the clock, a busy PC's threads come late.
    let asked = std::time::Instant::now();
    for seq in 0.. {
        p.seq = seq + 1;
        r.draw(&[p.clone()], &view, (SIDE, SIDE), false);
        if !r.tiles.pending || asked.elapsed().as_secs() > 60 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(!r.tiles.pending, "the tile never arrived");
    // As the rows' sprites, a hole over the left half weighing nothing, the ramp's curve; then team colours.
    let mut k = tiles.clone();
    k.uniform[2..13].copy_from_slice(&[1.0, 0.0, 0.01, 1.0, 32.0, 32.0, 1.0, 0.0, 1.0, 0.0, 1.0]);
    k.uniform[14] = 1.0;
    k.uniform[15] = 0.0;
    k.curve = Some((0..CURVE_LUT_SIZE).map(|i| 1.0 - i as f32 / (CURVE_LUT_SIZE - 1) as f32).collect());
    k.tiles[0].1[11] = 0.01;
    k.tiles[0].1[12..16].copy_from_slice(&[0.0, 0.0, 128.0, 256.0]);
    let mut team = k.clone();
    team.components = 4;
    team.wkey = 9;
    team.weights = vec![1.0, 0.5, 0.0, 0.7, 1.0, -0.5, 0.0, 0.7];
    for t in [k, team] {
        p.heat_tiles = Some(t);
        for _ in 0..200 {
            p.seq += 1;
            r.draw(&[p.clone()], &view, (SIDE, SIDE), false);
            if !r.tiles.pending {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(!r.tiles.pending, "the tile never arrived");
    }
    // The plain heat again, read back: every cell 3 rows a unit of density over the square.
    p.heat_tiles = Some(tiles);
    let heat: Arc<Mutex<Option<Option<Vec<f32>>>>> = Arc::default();
    let h = heat.clone();
    r.request_heat(0, Box::new(move |v| *h.lock().unwrap() = Some(v)));
    p.seq += 1;
    r.draw(&[p], &view, (SIDE, SIDE), false);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
    for _ in 0..500 {
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if heat.lock().unwrap().is_some() {
            break;
        }
    }
    let field = heat.lock().unwrap().take().flatten().expect("the heat read back");
    let lit = field.iter().filter(|v| **v > 0.0).count();
    eprintln!("tile heat: {} values, {lit} lit, max {}", field.len(), field.iter().cloned().fold(0f32, f32::max));
    assert!(lit > field.len() / 2, "the tile drew {lit} of {}", field.len());
    let _ = std::fs::remove_dir_all(&root);
}

/// The heat modes (`heatmodes.rs`): the chunk's bearings and segment starts, then line heat with
/// playback, the wedges with the direction field's arrows and streams, and the rate map.
fn heat_modes(r: &mut Renderer, view: &wgpu::TextureView) {
    let rows = (SIDE * SIDE) as usize;
    let line_box = [0.0, 0.0, 0.0, 1.0, 1.0, 1.0];
    r.modes.put(&r.device, &r.queue, RowData::whole(ROW_DIRS, 0, line_box, (0..rows).map(|i| (i % 255) as u8).collect()));
    // Each row's segment from the row before it on its line of the grid (flag 1), routes starting
    // at the first column (flag 2).
    let mut starts = Vec::with_capacity(rows * 12);
    for i in 0..rows {
        let col = i % SIDE as usize;
        let prev = if col == 0 { i } else { i - 1 };
        let x = ((prev % SIDE as usize) as f32 / (SIDE - 1) as f32 * 65535.0) as u32;
        let z = ((prev / SIDE as usize) as f32 / (SIDE - 1) as f32 * 65535.0) as u32;
        let flags = if col == 0 { 3u32 } else { 1 };
        starts.extend_from_slice(&(x | (32768 << 16)).to_le_bytes());
        starts.extend_from_slice(&(z | (flags << 16)).to_le_bytes());
        starts.extend_from_slice(&1f32.to_le_bytes());
    }
    // In two slices, as the page sends a chunk.
    let half = starts.len() / 2 / 4 * 4;
    let mut second = RowData::whole(ROW_LINES, 0, line_box, starts[half..].to_vec());
    second.total = starts.len() as u32;
    second.offset = half as u32;
    let mut first = RowData::whole(ROW_LINES, 0, line_box, starts[..half].to_vec());
    first.total = starts.len() as u32;
    r.modes.put(&r.device, &r.queue, first);
    assert!(r.modes.lines.is_empty(), "a chunk half in is not drawn with");
    r.modes.put(&r.device, &r.queue, second);
    assert_eq!(r.modes.lines.len(), 1);
    let mut lines = packet();
    lines.seq = 3;
    let f = lines.frame.as_mut().unwrap();
    f[F_MODE] = 3.0;
    f[F_LINE_HEAT] = 1.0;
    f[F_LINE_TRAIL_NOW] = 0.5;
    f[F_LINE_TRAIL_TAIL] = 2.0;
    let mut wedges = packet();
    wedges.seq = 4;
    let f = wedges.frame.as_mut().unwrap();
    f[F_DIRECTION_ON] = 1.0;
    f[F_DIR_HALF] = 0.6;
    f[F_DIR_SOFT] = 0.1;
    f[F_DIR_NORM] = 2.0;
    f[F_DIR_CENTROID] = 0.3;
    f[F_DIR_FIELD] = 3.0;
    f[F_DIR_CELL] = 8.0;
    f[F_DIR_TIME] = 1.5;
    // And the structure depth, for the cut behind the terrain.
    f[F_HIDE_BEHIND_GROUND] = 1.0;
    let mut rate = packet();
    rate.seq = 5;
    let f = rate.frame.as_mut().unwrap();
    f[F_MODE] = 1.0;
    f[F_USE_TEAM_SIGN] = 1.0;
    f[F_RATE_ON] = 1.0;
    f[F_RATE_OVERALL] = 0.5;
    f[F_RATE_MIN] = 1.0;
    f[F_RATE_SPAN] = 0.2;
    for p in [lines, wedges, rate] {
        r.draw(&[p], view, (SIDE, SIDE), false);
    }
}

/// Pictures read back through the capture ring (`capture.rs`, a video render's frames): a capture
/// asked for a packet still to come waits for it; with every slot held by its asker the next one
/// waits for a slot (the frames go on drawing) and is served once one is given back; the rows are
/// read on another thread; a BGRA surface gives the same RGBA picture as an RGBA one.
#[test]
fn captures_through_the_ring() {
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
    type Got = Arc<Mutex<Vec<(char, Option<heat3d_viewport::Captured>)>>>;
    let mut pictures = Vec::new();
    for format in [wgpu::TextureFormat::Rgba8Unorm, wgpu::TextureFormat::Bgra8Unorm] {
        let mut r = Renderer::new(&adapter, format).expect("renderer");
        // lavapipe's first frames can take longer than a capture's usual wait: the order is tested, not the timeout.
        r.set_capture_wait(std::time::Duration::from_secs(120));
        let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
        r.clear_dataset(false);
        let c = chunk().upload(&r.device).expect("fits the card");
        r.add_chunk(c);
        let out = r.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("out"),
            size: wgpu::Extent3d { width: SIDE, height: SIDE, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let view = out.create_view(&Default::default());
        let got: Got = Arc::default();
        let ask = |r: &mut Renderer, name: char, after: u32| {
            let g = got.clone();
            r.request_capture_after(after, Box::new(move |c| g.lock().unwrap().push((name, c))));
        };
        let settle = |r: &mut Renderer| {
            for _ in 0..20 {
                let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
                r.poll();
            }
        };
        // Served in any order (the read-backs land as the driver maps them).
        let names = |g: &Got| {
            let mut v: Vec<char> = g.lock().unwrap().iter().map(|(n, _)| *n).collect();
            v.sort();
            v.into_iter().collect::<String>()
        };
        let mut p = packet();
        p.ranges = None;
        ask(&mut r, 'a', 3);
        p.seq = 1;
        r.draw(&[p.clone()], &view, (SIDE, SIDE), false);
        settle(&mut r);
        assert_eq!(names(&got), "", "a capture of packet 3 served at packet 1");
        for n in ['b', 'c', 'd'] {
            ask(&mut r, n, 0);
        }
        p.seq = 2;
        r.draw(&[p.clone()], &view, (SIDE, SIDE), false);
        settle(&mut r);
        assert_eq!(names(&got), "bcd");
        // Packet 3 drawn, but all three slots held: 'a' waits.
        p.seq = 3;
        r.draw(&[p.clone()], &view, (SIDE, SIDE), false);
        settle(&mut r);
        assert_eq!(names(&got), "bcd", "a capture served with every slot held");
        assert!(r.capture_overdue(), "a capture waiting for a slot must keep the frames coming");
        // 'b' read on another thread and given back: 'a' is served at the next frame.
        let at = got.lock().unwrap().iter().position(|(n, _)| *n == 'b').unwrap();
        let b = got.lock().unwrap().remove(at).1.expect("b");
        let b_rgba = std::thread::spawn(move || b.rgba()).join().unwrap();
        r.draw(&[], &view, (SIDE, SIDE), false);
        settle(&mut r);
        assert_eq!(names(&got), "acd");
        let at = got.lock().unwrap().iter().position(|(n, _)| *n == 'a').unwrap();
        let a = got.lock().unwrap().remove(at).1.expect("a");
        let a_rgba = a.rgba();
        assert_eq!((a.width, a.height), (SIDE, SIDE));
        assert_eq!(a_rgba.len(), (SIDE * SIDE * 4) as usize);
        assert!(a_rgba.chunks_exact(4).any(|px| px[..3] != [0, 0, 0]), "a black picture");
        assert_eq!(a_rgba, b_rgba, "the same packet, another picture");
        got.lock().unwrap().clear();
        let error = pollster::block_on(scope.pop());
        assert!(error.is_none(), "validation error: {error:?}");
        pictures.push(a_rgba);
    }
    assert_eq!(pictures[0], pictures[1], "a BGRA surface's picture is not the RGBA one");
}

/// The tactical display's screen pass (`post.rs`: glow down, blur across and down, the final pass
/// at the canvas's place in a larger target) and depth of field in the composite, then a capture
/// through the post's final pass: no validation error, a picture that is not black.
#[test]
fn draws_post_and_depth_of_field() {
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
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Bgra8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let c = chunk().upload(&r.device).expect("fits the card");
    r.add_chunk(c);
    // The window larger than the canvas, the canvas at (8, 4) in it.
    let out = r.device.create_texture(&wgpu::TextureDescriptor {
        label: Some("out"),
        size: wgpu::Extent3d { width: SIDE + 16, height: SIDE + 8, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Bgra8Unorm,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    });
    let view = out.create_view(&Default::default());
    // `packPostUniforms`: camera at (0.5, 3, 0.5) looking down, every effect on, high quality.
    let mut block = vec![0f32; POST_FLOATS as usize];
    block[..4].copy_from_slice(&[0.5, 3.0, 0.5, 12.5]);
    block[4..8].copy_from_slice(&[0.4, 0.0, 0.0, 0.1]);
    block[8..12].copy_from_slice(&[0.0, 0.0, -0.4, 0.2]);
    block[12..16].copy_from_slice(&[0.0, -1.0, 0.0, 1.0]);
    block[16..20].copy_from_slice(&[1.0 / SIDE as f32, 1.0 / SIDE as f32, 0.01, 100.0]);
    block[20..24].copy_from_slice(&[1.0, 1.0, 1.0, 1.0]);
    block[24..28].copy_from_slice(&[1.0, 1.0, 1.0, 1.0]);
    block[28..32].copy_from_slice(&[0.3, 1.0, 0.6, 1.0]);
    block[32..36].copy_from_slice(&[1.0, 50.0, 0.5, 2.0]);
    block[36..40].copy_from_slice(&[0.086, 0.09, 0.102, 1.0]);
    let mut p = packet();
    p.ranges = None;
    p.post = Some(Some(heat3d_viewport::packet::PostFrame { quality: 2, block }));
    let f = p.frame.as_mut().unwrap();
    f[F_VIEW_X] = 8.0;
    f[F_VIEW_Y] = 4.0;
    f[F_DOF_BLUR] = 6.0;
    f[F_DOF_FOCUS] = 2.5;
    f[F_DOF_APERTURE] = 0.2;
    let picture: Arc<Mutex<Option<Vec<u8>>>> = Arc::default();
    let pc = picture.clone();
    r.request_capture(Box::new(move |c| *pc.lock().unwrap() = c.map(|c| c.rgba())));
    r.draw(&[p.clone()], &view, (SIDE + 16, SIDE + 8), false);
    // Medium quality (quarter-size glow), then low (no glow), then off again.
    for q in [1u32, 0] {
        let mut next = p.clone();
        next.seq += 1;
        if let Some(Some(pf)) = next.post.as_mut() {
            pf.quality = q;
            pf.block[35] = q as f32;
            pf.block[39] = if q > 0 { 1.0 } else { 0.0 };
        }
        r.draw(&[next], &view, (SIDE + 16, SIDE + 8), false);
    }
    let mut off = p.clone();
    off.post = Some(None);
    r.draw(&[off], &view, (SIDE + 16, SIDE + 8), false);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
    for _ in 0..50 {
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if picture.lock().unwrap().is_some() {
            break;
        }
    }
    let rgba = picture.lock().unwrap().take().expect("the picture read back");
    assert_eq!(rgba.len(), (SIDE * SIDE * 4) as usize);
    assert!(rgba.chunks_exact(4).any(|px| px[..3] != [0, 0, 0]), "a black picture");
}

/// The page's labels (`labels.rs`) drawn over the picture by the camera it is drawn with: a box
/// and an atlas sprite placed by one world point, at the canvas's place in a larger target. The box's
/// pixels sit centred on where the camera puts the point, the sprite where its offset says.
#[test]
fn draws_labels_on_their_anchor() {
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
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let out = r.device.create_texture(&wgpu::TextureDescriptor {
        label: Some("out"),
        size: wgpu::Extent3d { width: SIDE + 16, height: SIDE + 8, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = out.create_view(&Default::default());
    // The section: a 2 x 2 white patch, the anchor (0.25, 0, 0.75) - (16, 16) on the canvas with
    // `packet`'s camera - one group on it, a cyan 6 x 6 box centred on it and the patch as a magenta
    // sprite, texel for pixel (as glyphs are drawn), 10 pixels right of it.
    let bits = |v: f32| v.to_bits();
    let mut w: Vec<u32> = vec![LABEL_ATLAS_RESET, 64, 1, 0, 0, 2, 2];
    w.extend([0xffff_ffffu32; 4]);
    w.extend([0u32; 6]);
    w.extend([1, bits(0.25), bits(0.0), bits(0.75)]);
    w.extend([1, 0, bits(0.0), bits(0.0), 0]);
    w.push(2);
    let item = |kind: u32, o: [f32; 2], size: [f32; 2], uv: [f32; 4], color: u32| {
        let mut it = vec![0u32; LABEL_ITEM_WORDS as usize];
        it[0] = kind;
        it[4] = bits(o[0]);
        it[5] = bits(o[1]);
        it[6] = bits(size[0]);
        it[7] = bits(size[1]);
        for k in 0..4 {
            it[10 + k] = bits(uv[k]);
        }
        it[18] = bits(-1e9);
        it[19] = bits(-1e9);
        it[20] = bits(1e9);
        it[21] = bits(1e9);
        it[22] = color;
        it[27] = bits(1.0);
        it
    };
    w.extend(item(LABEL_BOX, [-3.0, -3.0], [6.0, 6.0], [0.0; 4], 0xffff_ff00));
    w.extend(item(LABEL_SPRITE, [10.0, -2.0], [2.0, 2.0], [0.0, 0.0, 2.0, 2.0], 0xffff_00ff));
    let mut p = packet();
    p.labels = Some(Arc::new(heat3d_viewport::labels::read(&w).expect("the section reads")));
    let f = p.frame.as_mut().unwrap();
    f[F_VIEW_X] = 8.0;
    f[F_VIEW_Y] = 4.0;
    r.draw(&[p], &view, (SIDE + 16, SIDE + 8), false);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
    let rgba = read_back(&r, &out);
    let centre = |want: fn(&[u8]) -> bool| {
        let (mut x, mut y, mut n) = (0f64, 0f64, 0f64);
        for (i, px) in rgba.chunks_exact(4).enumerate() {
            if want(px) {
                x += (i as u32 % SIDE) as f64 + 0.5;
                y += (i as u32 / SIDE) as f64 + 0.5;
                n += 1.0;
            }
        }
        (x / n.max(1.0), y / n.max(1.0), n)
    };
    let (bx, by, bn) = centre(|px| px[0] < 30 && px[1] > 225 && px[2] > 225);
    assert!(bn >= 30.0, "the box drawn ({bn} pixels)");
    assert!((bx - 24.0).abs() < 0.1 && (by - 20.0).abs() < 0.1, "the box centred on its anchor: {bx}, {by}");
    let (sx, sy, sn) = centre(|px| px[0] > 225 && px[1] < 30 && px[2] > 225);
    assert!(sn >= 4.0, "the sprite drawn ({sn} pixels)");
    assert!((sx - 35.0).abs() < 0.1 && (sy - 19.0).abs() < 0.1, "the sprite by its offset: {sx}, {sy}");
}

/// The viewport's own clock (`clock.rs`): with the page's frame late, the last scene drawn again with
/// the camera carried on is the picture the page would have sent for that camera - the heat, figures
/// and marks moved with it - and another picture than the last one sent.
#[test]
fn carries_the_camera_on_when_the_page_is_late() {
    use heat3d_viewport::clock::Clock;
    use std::time::{Duration, Instant};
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
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let c = chunk().upload(&r.device).expect("fits the card");
    r.add_chunk(c);
    r.figures.mesh_slice(&r.device, &r.queue, &mesh_slice()).expect("mesh");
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
    // `packet`'s view as a camera looking straight down from (x, 5, 0): an orthographic projection
    // (clip x = 2 cx - 1, clip y = -2 cy - 1, a little depth) after the plain view.
    let proj: [f32; 16] = [2.0, 0.0, 0.0, 0.0, 0.0, -2.0, 0.0, 0.0, 0.0, 0.0, 0.01, 0.0, -1.0, -1.0, 0.55, 1.0];
    let frame_at = |x: f32, t: f32, seq: u32| {
        let mut p = packet();
        p.seq = seq;
        let f = p.frame.as_mut().unwrap();
        // view: rows (1,0,0), (0,0,-1), (0,1,0), moved by -(x, 0, 5) in camera terms.
        let v: [f32; 16] = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -x, 0.0, -5.0, 1.0];
        let mut vp = [0f32; 16];
        for c in 0..4 {
            for row in 0..4 {
                vp[c * 4 + row] = (0..4).map(|k| proj[k * 4 + row] * v[c * 4 + k]).sum();
            }
        }
        f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&vp);
        f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&vp);
        f[F_CLOCK_PROJ..F_CLOCK_PROJ + 16].copy_from_slice(&proj);
        f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&[x, 5.0, 0.0]);
        f[F_CAMERA_FORWARD..F_CAMERA_FORWARD + 3].copy_from_slice(&[0.0, -1.0, 0.0]);
        f[F_FRAME_TIME] = t;
        p
    };
    // The page's frames 16 ms apart, the camera moving 1/40 of the box each, 4 ms on the way.
    let mut clock = Clock::new();
    let t0 = Instant::now();
    let at = |ms: f64| t0 + Duration::from_secs_f64(ms / 1e3);
    let mut x = 0.0;
    for i in 0..12u32 {
        x = -0.3 + 0.025 * i as f32;
        let p = frame_at(x, 1000.0 + 16.0 * i as f32, i + 1);
        clock.seen(&p, at(16.0 * i as f64 + 4.0));
        r.draw(std::slice::from_ref(&p), &view, (SIDE, SIDE), false);
        clock.keep(p);
    }
    let last = read_back(&r, &out);
    // 20 ms past the last frame's arrival (it came 4 ms after its time): the camera 20 ms on.
    let carried = clock.picture(at(16.0 * 11.0 + 4.0 + 20.0), Some(at(16.0 * 11.0 + 4.0)), Some(1.0)).expect("a picture is due");
    let seq = r.stats.last_seq;
    r.draw_carried(std::slice::from_ref(&carried), &view, (SIDE, SIDE));
    clock.give_back(carried);
    let ours = read_back(&r, &out);
    assert_eq!(r.stats.last_seq, seq, "not counted as one of the page's packets");
    assert_eq!(r.stats.carried, 1);
    let want_x = x + 0.025 * 20.0 / 16.0;
    r.draw(&[frame_at(want_x, 1020.0 + 16.0 * 11.0, 99)], &view, (SIDE, SIDE), false);
    let page = read_back(&r, &out);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
    let (to_page, to_last) = (mean_diff(&ours, &page), mean_diff(&ours, &last));
    eprintln!("carried picture: {to_page:.3} from the page's for that camera, {to_last:.3} from the last one");
    assert!(to_page < 0.5, "the page's picture for that camera ({to_page})");
    assert!(to_last > 4.0 * to_page.max(0.1), "the camera moved on ({to_last})");
}

/// The race tab's lines and coloured track (`FrameParams.sceneStatic`): sent once and drawn by their version
/// after that, they make the picture the same lists make sent with the frame - solid, see-through and lines.
/// A packet that was not drawn still brings them; a packet without the section draws none.
#[test]
fn draws_the_kept_scene_as_the_same_lists_sent_each_frame() {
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
    let picture = |packets: Vec<Packet>| {
        let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
        let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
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
        for p in packets {
            r.draw(&[p], &view, (SIDE, SIDE), false);
        }
        let error = pollster::block_on(scope.pop());
        assert!(error.is_none(), "validation error: {error:?}");
        read_back(&r, &out)
    };
    // Red triangles, one solid and one half seen through, and a green line across.
    let mut tris = Vec::new();
    for (alpha, y, shift) in [(1.0f32, 0.5f32, 0.0f32), (0.5, 0.6, 0.1)] {
        for (x, z) in [(0.1f32, 0.1f32), (0.6, 0.1), (0.3, 0.7)] {
            tris.extend_from_slice(&[x + shift, y, z + shift, 1.0, 0.1, 0.1, alpha]);
        }
    }
    let lines = vec![0.1f32, 0.7, 0.9, 0.1, 1.0, 0.1, 0.9, 0.9, 0.7, 0.5, 0.1, 1.0, 0.1, 0.9];
    let bare = |seq: u32| {
        let mut p = packet();
        p.seq = seq;
        p.plan.clear();
        p.tris.clear();
        p.trails.clear();
        // Nothing over them: the marks cover most of the picture, and `packet`'s heat colours are all white.
        p.color_lut = Some(vec![0; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]);
        p.top = None;
        p.overlays = None;
        p.ranges = None;
        p
    };
    let kept = |seq: u32, version: u32, whole: bool| {
        let mut p = bare(seq);
        p.scene_static = Some(SceneStatic { version, tris: 6, lines: 2, data: whole.then(|| (tris.clone(), lines.clone())) });
        p
    };
    let mut sent = bare(1);
    sent.tris = tris.clone();
    sent.trails = lines.clone();
    let want = picture(vec![sent]);
    let none = picture(vec![bare(1)]);
    assert!(mean_diff(&want, &none) > 0.5, "the lists show: {}", mean_diff(&want, &none));
    for (what, packets) in [
        ("sent now", vec![kept(1, 4, true)]),
        ("kept", vec![kept(1, 4, true), kept(2, 4, false), kept(3, 4, false)]),
        ("kept over a picture without them", vec![kept(1, 4, true), bare(2), kept(3, 4, false)]),
    ] {
        let d = mean_diff(&picture(packets), &want);
        assert!(d < 0.01, "{what}: {d}");
    }
    let gone = mean_diff(&picture(vec![kept(1, 4, true), bare(2)]), &none);
    assert!(gone < 0.01, "a frame without the section draws none: {gone}");
}

/// The objectives' big arrays by their points' key (`keptArrays.ts`): the points in two slices over
/// two frames, then the colours as runs, draw the same picture as the arrays sent whole; other runs
/// recolour them with no points sent again.
#[test]
fn draws_kept_arrays_by_key() {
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
    let picture = |packets: Vec<Packet>| {
        let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
        let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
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
        for p in packets {
            r.draw(&[p], &view, (SIDE, SIDE), false);
        }
        let error = pollster::block_on(scope.pop());
        assert!(error.is_none(), "validation error: {error:?}");
        read_back(&r, &out)
    };
    // Only the marks over the picture and on the ground, so they are what the pictures differ by.
    let bare = || {
        let mut p = packet();
        p.plan.clear();
        p.top.as_mut().unwrap().lines.clear();
        p
    };
    let whole = picture(vec![bare()]);
    let xyz: Vec<f32> = tri().chunks_exact(7).flat_map(|v| v[..3].to_vec()).collect();
    let keyed = |runs: Vec<f32>, parts: Vec<PointPart>, seq: u32| {
        let mut p = bare();
        p.seq = seq;
        let t = p.top.as_mut().unwrap();
        t.tris_data = None;
        t.ground_data = None;
        t.tris_keyed = Some(KeyedArray { key: 42, runs: runs.clone() });
        t.ground_keyed = Some(KeyedArray { key: 42, runs });
        t.points = Arc::new(parts);
        p
    };
    let white = vec![3.0, 1.0, 1.0, 1.0, 1.0];
    let first = PointPart { key: 42, total: 3, first: 0, xyz: xyz[..6].to_vec() };
    let rest = PointPart { key: 42, total: 3, first: 2, xyz: xyz[6..].to_vec() };
    let by_key = picture(vec![keyed(white.clone(), vec![first.clone()], 1), keyed(white.clone(), vec![rest.clone()], 2)]);
    assert!(mean_diff(&whole, &by_key) < 0.01, "by key as whole: {}", mean_diff(&whole, &by_key));
    let red = vec![1.0, 1.0, 0.0, 0.0, 1.0, 2.0, 1.0, 0.0, 0.0, 1.0];
    let recoloured = picture(vec![keyed(white.clone(), vec![first, rest], 1), keyed(red, Vec::new(), 2)]);
    assert!(mean_diff(&by_key, &recoloured) > 0.05, "recoloured: {}", mean_diff(&by_key, &recoloured));
}

/// The raw samples' boxes (`samples.rs`): a kept block's box looks as the frame's own cube does, drawn again by its
/// name alone; a block let go, or one never sent, is left out.
#[test]
fn draws_kept_sample_boxes() {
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
    // Two cameras above the ground that look straight down, column-major: without perspective, and with it. The
    // packet's own has no depth, so no side of a box is the one towards it.
    let flat = [2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.1, 0.0, 0.0, 2.0, 0.0, 0.0, -1.0, -1.0, 0.5, 1.0];
    let wide = [5.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 5.0, 0.0, 0.0, -2.5, -2.5, 0.1, 3.0];
    let picture = |camera: &[f32; 16], cubes: Vec<f32>, kept: Vec<SampleMsg>| {
        let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
        let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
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
        // The boxes alone, under a heat layer that shows nothing: the packet's own is opaque white over everything.
        let clear = vec![0; packet().color_lut.unwrap().len()];
        let mut p = Packet { frame: packet().frame, color_lut: Some(clear), cubes, ..Default::default() };
        let f = p.frame.as_mut().unwrap();
        f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(camera);
        f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(camera);
        f[F_CUBE_SIZE] = 0.2;
        f[F_SHOW_LOOK] = 1.0;
        f[F_LOOK_LENGTH] = 0.2;
        for m in kept {
            p.samples = r.keep_samples(m);
        }
        for seq in 1..3 {
            p.seq = seq;
            r.draw(&[p.clone()], &view, (SIDE, SIDE), false);
        }
        let error = pollster::block_on(scope.pop());
        assert!(error.is_none(), "validation error: {error:?}");
        read_back(&r, &out)
    };
    // Turned every way: a kept box is drawn by the three sides towards the eye.
    let one = packet().cubes;
    let cube: Vec<f32> = (0..9)
        .flat_map(|k| {
            let (i, j) = ((k % 3) as f32 - 1.0, (k / 3) as f32 - 1.0);
            [0.5 + i * 0.32, 0.5 + j * 0.1, 0.5 + j * 0.32, one[3], one[4], one[5], one[6] + k as f32 * 0.9, one[7] + j * 1.1]
        })
        .collect();
    let own = |far: f32| -> Vec<u32> {
        let byte = |v: f32| (v * 255.0).round() as u32;
        let words = |c: &[f32]| [(c[0] + far).to_bits(), c[1].to_bits(), c[2].to_bits(), byte(c[3]) | byte(c[4]) << 8 | byte(c[5]) << 16 | 255 << 24, c[6].to_bits(), c[7].to_bits()];
        cube.chunks_exact(8).flat_map(words).collect()
    };
    // The later boxes of a block are the ones drawn, in a later packet than the block's.
    let boxes = [own(900.0), own(0.0)].concat();
    let bring = SampleMsg { new: vec![(5, boxes)], ..Default::default() };
    for (name, camera) in [("flat", &flat), ("wide", &wide)] {
        let none = picture(camera, Vec::new(), Vec::new());
        let live = picture(camera, cube.clone(), Vec::new());
        assert!(mean_diff(&none, &live) > 0.05, "{name}: the cubes show");
        let kept = picture(camera, Vec::new(), vec![bring.clone(), SampleMsg { draws: vec![[5, 9, 9], [6, 0, 4]], ..Default::default() }]);
        assert!(mean_diff(&live, &kept) < 0.01, "{name}: kept boxes as cubes: {}", mean_diff(&live, &kept));
        let gone = picture(camera, Vec::new(), vec![bring.clone(), SampleMsg { gone: vec![5], draws: vec![[5, 9, 9]], ..Default::default() }]);
        assert!(mean_diff(&none, &gone) < 0.01, "{name}: let go: {}", mean_diff(&none, &gone));
    }
}

/// The heroes' abilities (`ability_fx.rs`): the ground they cover shows beside a unit and leaves the unit as it is; an
/// effect over a unit lights it, one below it does not. Every kind is drawn once.
#[test]
fn draws_abilities_under_the_units_and_effects_over() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            eprintln!("skipped: no GPU adapter ({e:#})");
            return;
        }
    };
    if !required && matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        eprintln!("skipped: a software adapter, and HEAT3D_GPU_SMOKE is not set");
        return;
    }
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let mut seq = 0;
    // Straight down on a cube in the middle: x to the right, z up the picture, higher is nearer.
    let mut seen = |r: &mut Renderer, fx: AbilityFx, eye: f32| {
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
        seq += 1;
        let mut p = Packet { seq, frame: packet().frame, color_lut: Some(vec![0; packet().color_lut.unwrap().len()]), cubes: vec![0.5, 0.5, 0.5, 0.2, 0.2, 0.2, 0.0, 0.0], ability_fx: fx, ..Default::default() };
        let f = p.frame.as_mut().unwrap();
        let camera = [2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.1, 0.0, 0.0, 2.0, 0.0, 0.0, -1.0, -1.0, 0.5, 1.0];
        f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&camera);
        f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&camera);
        f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&[0.5, eye, 0.5]);
        f[F_CAMERA_FORWARD..F_CAMERA_FORWARD + 3].copy_from_slice(&[0.0, -1.0, 0.0]);
        f[F_CUBE_SIZE] = 0.2;
        r.draw(&[p], &view, (SIDE, SIDE), false);
        read_back(r, &out)
    };
    let mut picture = |r: &mut Renderer, fx: AbilityFx| seen(r, fx, 4.0);
    // Place and kind; direction and size; two sizes, age, fill; colour; what moves, seed, pixels, dash.
    let one = |kind: f32, y: f32, dir: [f32; 3], a: f32, size: [f32; 4], fx: [f32; 4]| {
        let mut v = vec![0.5, y, 0.5, kind, dir[0], dir[1], dir[2], a];
        v.extend_from_slice(&size);
        v.extend_from_slice(&[1.0, 0.1, 0.1, 1.0]);
        v.extend_from_slice(&fx);
        assert_eq!(v.len(), FX_FLOATS as usize);
        v
    };
    let red = |px: &[u8], x: f32| px[((SIDE / 2 * SIDE + (x * SIDE as f32) as u32) * 4) as usize] as i32;
    let bare = picture(&mut r, AbilityFx::default());
    let circle = one(0.0, 0.5, [1.0, 1.0, 0.0], 0.4, [0.0, 0.0, 9.0, 0.8], [1.0, 0.0, 2.0, 0.0]);
    let ground = picture(&mut r, AbilityFx { ground: 1, instances: circle.clone() });
    assert!(red(&ground, 0.75) > red(&bare, 0.75) + 40, "the ground beside the unit: {} from {}", red(&ground, 0.75), red(&bare, 0.75));
    assert_eq!(red(&ground, 0.5), red(&bare, 0.5), "the unit keeps its colours");
    assert_eq!(red(&ground, 0.98), red(&bare, 0.98), "nothing past the edge");
    // An eye that stands in it: its edge, hardly any fill.
    let inside = seen(&mut r, AbilityFx { ground: 1, instances: circle.clone() }, 0.7);
    assert!(red(&inside, 0.75) < red(&bare, 0.75) + 25, "hardly filled from inside: {}", red(&inside, 0.75));
    let mut picture = |r: &mut Renderer, fx: AbilityFx| seen(r, fx, 4.0);
    let glow = |y: f32| AbilityFx { ground: 0, instances: one(0.0, y, [0.0; 3], 0.4, [0.0; 4], [1.0, 0.0, 0.0, 0.0]) };
    let over = picture(&mut r, glow(1.0));
    assert!(red(&over, 0.5) > red(&bare, 0.5) + 40, "a glow over the unit lights it");
    let below = picture(&mut r, glow(0.1));
    assert_eq!(red(&below, 0.5), red(&bare, 0.5), "one behind it does not");
    // The rest of the kinds, each to be seen.
    for (kind, dir, size) in [(1.0, [1.0, 1.0, 0.0], [0.2, 0.0, 9.0, 0.8]), (2.0, [1.0, 1.0, 0.0], [0.6, 0.0, 9.0, 0.8]), (3.0, [1.0, 1.0, 0.0], [0.2, 0.3, 9.0, 0.8])] {
        let got = picture(&mut r, AbilityFx { ground: 1, instances: one(kind, 0.5, dir, 0.4, size, [1.0, 0.0, 2.0, 0.0]) });
        assert!(red(&got, 0.8) > red(&bare, 0.8) + 40, "ground kind {kind}");
    }
    for (kind, dir, size) in [(1.0, [0.0; 3], [0.0, 0.5, 0.1, 0.0]), (2.0, [0.0; 3], [0.0; 4]), (3.0, [0.0; 3], [0.4, 0.0, 0.0, 0.0]), (4.0, [0.9, 1.0, 0.5], [2.0, 0.0, 0.0, 0.5])] {
        let got = picture(&mut r, AbilityFx { ground: 0, instances: one(kind, 1.0, dir, if kind == 4.0 { 0.1 } else { 0.4 }, size, [1.0, 0.3, 0.5, 0.0]) });
        assert!(mean_diff(&got, &bare) > 0.05, "air kind {kind}: {}", mean_diff(&got, &bare));
    }
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
}

/// A level's plants and placed models (`LEVEL_PLANTS`, `LEVEL_PLANT_TREES`, `SECTION_PLANTS`, `plants.rs`): one
/// kind of two shapes (a big red triangle, a small one), two trees over the level, drawn by a frame's draws as the
/// page plans them; a draw past the kinds or the trees is left out, not a validation error; gone with the level.
#[test]
fn draws_plants() {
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
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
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
    // A grey ground under the whole picture, at the trees' foot.
    let mut vertices = Vec::new();
    for (x, z) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
        vertices.extend_from_slice(&[x, 0.4, z, 0.0, 1.0, 0.0]);
    }
    r.set_level(Some(&LevelMesh { uv_blend: None, vertices, colours: None, indices: vec![0, 2, 1, 0, 3, 2], structure: vec![], glass: vec![], edges: vec![], water: vec![], uvs: None, uv_tiles: None, tile_rects: None, bounds: [0.0; 6] }));
    let scene = || {
        let mut p = packet();
        p.plan.clear();
        p.figures.clear();
        p.instances.clear();
        p.glyphs = None;
        p.ranges = None;
        p.overlays = None;
        p.top = None;
        p.cubes.clear();
        p.tris.clear();
        p.trails.clear();
        p.overlay.clear();
        p.color_lut = Some(vec![0; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]);
        p.frame.as_mut().unwrap()[F_SHOW_GRID] = 0.0;
        p
    };
    let words = |v: &mut Vec<u8>, w: &[u32]| w.iter().for_each(|x| v.extend_from_slice(&x.to_le_bytes()));
    let floats = |v: &mut Vec<u8>, w: &[f32]| w.iter().for_each(|x| v.extend_from_slice(&x.to_le_bytes()));
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let view = out.create_view(&Default::default());
    r.draw(&[scene()], &view, (SIDE, SIDE), false);
    let before = read_back(&r, &out);
    let mut pl = Vec::new();
    // Head (`PLANTS_HEAD`): pairs, kinds, vertex, colour, index, tree, UV, tile and tile-rectangle words, the first kind
    // drawn as a structure (1: none of the one kind). Then the spans (`PLANT_SPAN`: first, solid, glass indices).
    let plants_message = |first_structure: u32, glass: u32| {
        let mut pl = Vec::new();
        words(&mut pl, &[LEVEL_PLANTS, 2, 1, 36, 18, 6, 24, 0, 0, 0, first_structure]);
        words(&mut pl, &[0, 3, 0, 3, 3 - glass, glass]);
        words(&mut pl, &[0]);
        floats(&mut pl, &[-0.4, 0.0, -0.15, 0.0, 1.0, 0.0, 0.4, 0.0, -0.15, 0.0, 1.0, 0.0, 0.0, 0.5, 0.15, 0.0, 1.0, 0.0]);
        floats(&mut pl, &[-0.1, 0.0, -0.05, 0.0, 1.0, 0.0, 0.1, 0.0, -0.05, 0.0, 1.0, 0.0, 0.0, 0.1, 0.05, 0.0, 1.0, 0.0]);
        floats(&mut pl, &[0.9, 0.1, 0.1].repeat(6));
        words(&mut pl, &[0, 1, 2, 3, 4, 5]);
        pl
    };
    words(&mut pl, &[LEVEL_PLANTS, 2, 1, 36, 18, 6, 24, 0, 0, 0, 1]);
    words(&mut pl, &[0, 3, 0, 3, 3, 0]);
    words(&mut pl, &[0]);
    // Leaning shapes, so the test's top-down camera sees them as triangles, not lines.
    floats(&mut pl, &[-0.4, 0.0, -0.15, 0.0, 1.0, 0.0, 0.4, 0.0, -0.15, 0.0, 1.0, 0.0, 0.0, 0.5, 0.15, 0.0, 1.0, 0.0]);
    floats(&mut pl, &[-0.1, 0.0, -0.05, 0.0, 1.0, 0.0, 0.1, 0.0, -0.05, 0.0, 1.0, 0.0, 0.0, 0.1, 0.05, 0.0, 1.0, 0.0]);
    floats(&mut pl, &[0.9, 0.1, 0.1].repeat(6));
    words(&mut pl, &[0, 1, 2, 3, 4, 5]);
    r.level_message(&pl).expect("plants");
    assert!(!r.plants.ready(), "no trees yet");
    let mut tr = Vec::new();
    words(&mut tr, &[LEVEL_PLANT_TREES, 0]);
    // Two trees, each three rows of its placement (`PLANT_FLOATS`): unturned, at (0.5, 0.4, 0.2) and (0.5, 0.4, 0.8).
    floats(&mut tr, &[1.0, 0.0, 0.0, 0.5, 0.0, 1.0, 0.0, 0.4, 0.0, 0.0, 1.0, 0.2, 1.0, 0.0, 0.0, 0.5, 0.0, 1.0, 0.0, 0.4, 0.0, 0.0, 1.0, 0.8]);
    r.level_message(&tr).expect("plant trees");
    assert!(r.plants.ready(), "every tree written");
    assert!(r.level_bytes() > 0);
    let mut with_plants = scene();
    with_plants.plants = Some(heat3d_viewport::plants::PlantsFrame { colour: true, texture: false, split: 5, draws: vec![[0, 0, 0, 1], [0, 1, 1, 1], [5, 0, 0, 1], [0, 9, 0, 1], [0, 0, 1, 7]] });
    r.draw(&[with_plants.clone()], &view, (SIDE, SIDE), false);
    let after = read_back(&r, &out);
    // The shaders that cut (`occlusion::plain`): with a cut that takes nothing the same picture as the
    // plain ones, below the plants none of them, with the ground kept.
    let mut cut = with_plants.clone();
    cut.frame.as_mut().unwrap()[F_CUT_LEVEL_ON] = 1.0;
    r.draw(&[cut.clone()], &view, (SIDE, SIDE), false);
    let whole = read_back(&r, &out);
    cut.frame.as_mut().unwrap()[F_CUT_LEVEL + 5] = 0.4001;
    r.draw(&[cut], &view, (SIDE, SIDE), false);
    let below = read_back(&r, &out);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
    assert!(mean_diff(&before, &after) > 0.5, "the plants drawn: {}", mean_diff(&before, &after));
    assert!(mean_diff(&whole, &after) < 0.01, "the shaders that cut draw what the plain ones do: {}", mean_diff(&whole, &after));
    assert!(mean_diff(&below, &before) < 0.1 * mean_diff(&after, &before), "the cut takes the plants: {}", mean_diff(&below, &before));
    // Gone with the level.
    // The same kind drawn as a structure (`drawAs: "structure"`), its far shape all glass: through the structures'
    // passes (shells, glass, seal, structure depth, peeled layers), with rows to occlude.
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.level_message(&plants_message(0, 3)).expect("structure plants");
    r.level_message(&tr).expect("plant trees");
    assert!(r.plants.ready());
    let mut structures = packet();
    structures.color_lut = Some(vec![0; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]);
    structures.plants = Some(heat3d_viewport::plants::PlantsFrame { colour: true, texture: false, split: 0, draws: vec![[0, 0, 0, 1], [0, 1, 1, 1]] });
    let mut no_structures = structures.clone();
    no_structures.plants = None;
    r.draw(&[no_structures], &view, (SIDE, SIDE), false);
    let bare = read_back(&r, &out);
    r.draw(&[structures], &view, (SIDE, SIDE), false);
    let built = read_back(&r, &out);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error drawing placed structures: {error:?}");
    assert!(mean_diff(&bare, &built) > 0.05, "the placed structures drawn: {}", mean_diff(&bare, &built));
    r.level_message(&[LEVEL_PLANTS, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].iter().flat_map(|w| w.to_le_bytes()).collect::<Vec<u8>>()).expect("no plants");
    assert!(!r.plants.ready());
    r.draw(&[with_plants], &view, (SIDE, SIDE), false);
    assert!(mean_diff(&before, &read_back(&r, &out)) < 0.01, "no plants drawn once gone");
}

/// A renderer and a picture to draw into; `None` where there is no card to draw with (and none was asked for).
fn on_a_card() -> Option<(Renderer, wgpu::Texture)> {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            eprintln!("skipped: no GPU adapter ({e:#})");
            return None;
        }
    };
    if !required && matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        eprintln!("skipped: a software adapter, and HEAT3D_GPU_SMOKE is not set");
        return None;
    }
    let r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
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
    Some((r, out))
}

/// `packet()` with nothing in it but the level, if there is one.
fn bare() -> Packet {
    let mut p = packet();
    p.plan.clear();
    p.figures.clear();
    p.instances.clear();
    p.glyphs = None;
    p.ranges = None;
    p.overlays = None;
    p.top = None;
    p.cubes.clear();
    p.tris.clear();
    p.trails.clear();
    p.overlay.clear();
    p.ability_fx = Default::default();
    p.color_lut = Some(vec![0; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]);
    p.frame.as_mut().unwrap()[F_SHOW_GRID] = 0.0;
    p
}

/// How many pixels of the part of the picture from column `from` to `to` differ between two.
fn changed(a: &[u8], b: &[u8], from: u32, to: u32) -> usize {
    let far = |i: usize| (0..3).map(|k| a[i * 4 + k].abs_diff(b[i * 4 + k]) as u32).sum::<u32>() > 24;
    (0..(SIDE * SIDE) as usize).filter(|&i| (from..to).contains(&(i as u32 % SIDE)) && far(i)).count()
}

/// The circle in which the level before the followed unit is not drawn is as big as the page asks (followCut.ts: the
/// viewer sets its size), here in a parallel view straight down on a plate.
#[test]
fn opens_the_level_before_the_followed_unit_as_wide_as_asked() {
    let Some((mut r, out)) = on_a_card() else { return };
    let mut vertices = Vec::new();
    for (x, z) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
        vertices.extend_from_slice(&[x, 0.8, z, 0.0, 1.0, 0.0]);
    }
    r.set_level(Some(&LevelMesh { uv_blend: None, vertices, colours: None, indices: vec![0, 2, 1, 0, 3, 2], structure: vec![], glass: vec![], edges: vec![], water: vec![], uvs: None, uv_tiles: None, tile_rects: None, bounds: [0.0; 6] }));
    let view = out.create_view(&Default::default());
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let mut draw = |radius: f32| {
        let mut p = bare();
        let f = p.frame.as_mut().unwrap();
        f[F_CAMERA_POS..F_CAMERA_POS + 3].copy_from_slice(&[0.5, 1.0, 0.5]);
        // Below 0: as wide all the way, a parallel view's.
        f[F_FOLLOW_CUT..F_FOLLOW_CUT + 4].copy_from_slice(&[0.5, 0.5, 0.5, -radius]);
        r.draw(&[p], &view, (SIDE, SIDE), false);
        read_back(&r, &out)
    };
    let whole = draw(0.0);
    for radius in [0.06f32, 0.2, 0.4] {
        let open = changed(&whole, &draw(radius), 0, SIDE) as f32;
        // The dark rim is a pixel and a half outside the circle.
        let least = std::f32::consts::PI * (radius * SIDE as f32 - 0.8).powi(2);
        let most = std::f32::consts::PI * (radius * SIDE as f32 + 2.5).powi(2);
        assert!((least..most).contains(&open), "a radius of {radius}: {open} pixels open, {least} to {most} expected");
    }
    assert_eq!(changed(&whole, &draw(0.0), 0, SIDE), 0, "none asked for, none open");
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
}

/// Where the card places the units, a hit is drawn on the unit struck, and not when that unit is hidden (its side
/// switched off, a filter): `tracks_events.wgsl` reads the shown units' bits.
#[test]
fn draws_a_hit_with_the_unit_it_struck() {
    let Some((mut r, out)) = on_a_card() else { return };
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    // `tracks_messages()` with two events: a hit on track 0 in the left half, one on track 1 in the right half.
    let mut messages = tracks_messages();
    let events = 7;
    messages[0][(5 + events) * 4..(6 + events) * 4].copy_from_slice(&96u32.to_le_bytes());
    let hit = |x: f32, struck: f32| [x, 0.5, 0.5, 0.0, x, 0.5, 0.5, 1.0, 14.0, 0.1, 0.0, struck + 1.0];
    let last = messages.last_mut().unwrap();
    last.truncate(16);
    last.extend([hit(0.25, 0.0), hit(0.75, 1.0)].concat().iter().flat_map(|v| v.to_le_bytes()));
    for m in &messages {
        r.tracks.message(&r.device, &r.queue, m, None).expect("tracks");
    }
    let view = out.create_view(&Default::default());
    let mut draw = |shown: Option<u32>, count: u32| {
        let mut t = tracks_frame();
        t.uniform[..16].copy_from_slice(&packet().frame.unwrap()[F_VIEW_PROJ..F_VIEW_PROJ + 16].iter().map(|v| v.to_bits()).collect::<Vec<_>>());
        // Half a second in; a pixel's size in the picture; every match; no cut.
        t.uniform[19] = 0.5f32.to_bits();
        t.uniform[21] = (1.0 / SIDE as f32).to_bits();
        t.uniform[36] = 0;
        t.uniform[37] = u32::from(shown.is_none());
        t.uniform[48] = 0;
        t.uniform[49] = count;
        t.uniform[50] = (-1.0f32).to_bits();
        for k in 0..3 {
            t.uniform[52 + k] = (-10.0f32).to_bits();
            t.uniform[56 + k] = 10.0f32.to_bits();
        }
        t.glyphs = None;
        t.vis = Some(vec![shown.unwrap_or(0), 0, 0, 0]);
        let mut p = bare();
        p.tracks = Some(t);
        r.draw(&[p], &view, (SIDE, SIDE), false);
        read_back(&r, &out)
    };
    let none = draw(None, 0);
    let half = SIDE / 2;
    for (shown, left, right) in [(None, true, true), (Some(0b11), true, true), (Some(0b01), true, false), (Some(0b10), false, true), (Some(0), false, false)] {
        let now = draw(shown, 2);
        let seen = (changed(&none, &now, 0, half) > 20, changed(&none, &now, half, SIDE) > 20);
        assert_eq!(seen, (left, right), "shown units {shown:?}");
    }
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
}

/// A big level's slabs come into the picture one a frame, each touched (drawn into one pixel) the
/// frame before (`touch_slab`, the web's `touchSlab`): none on the frame it arrives, all of them a
/// frame after the last touch, and then the same picture as the level in one piece.
#[test]
fn shows_a_big_level_a_slab_a_frame() {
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
    // An 8 x 16 grid of vertices on the ground under the whole picture, a quad of two triangles each cell.
    let level = || {
        let mut vertices = Vec::new();
        for k in 0..128 {
            let (x, z) = ((k % 8) as f32 / 7.0, (k / 8) as f32 / 15.0);
            vertices.extend_from_slice(&[x, 0.4, z, 0.0, 1.0, 0.0]);
        }
        let mut indices = Vec::new();
        for cz in 0..15u32 {
            for cx in 0..7u32 {
                let a = cz * 8 + cx;
                indices.extend_from_slice(&[a, a + 1, a + 9, a, a + 9, a + 8]);
            }
        }
        LevelMesh { uv_blend: None, vertices, colours: None, indices, structure: vec![], glass: vec![], edges: vec![], water: vec![], uvs: None, uv_tiles: None, tile_rects: None, bounds: [0.0; 6] }
    };
    let make = |slabbed: bool| {
        let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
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
        if slabbed {
            // Slabs of 800 bytes: 128 vertices of 24 bytes in four of four rows, the rows between them in the spill.
            let meshes = heat3d_viewport::renderer::build_level_meshes(&r.device, &r.queue, level(), 800);
            assert!(meshes.len() >= 4, "cut into slabs: {}", meshes.len());
            r.level_ready(heat3d_viewport::renderer::LevelReady::Mesh(meshes, false)).expect("level");
        } else {
            r.set_level(Some(&level()));
        }
        (r, out)
    };
    let scene = || {
        // The level alone: no rows, figures, glyphs or ranges (none of them loaded here).
        let mut p = packet();
        p.plan.clear();
        p.figures.clear();
        p.instances.clear();
        p.glyphs = None;
        p.ranges = None;
        p.overlays = None;
        p.top = None;
        p.cubes.clear();
        p.tris.clear();
        p.trails.clear();
        p.overlay.clear();
        // No heat colour over the picture, no grid: the level is what it shows.
        p.color_lut = Some(vec![0; (LUT_WIDTH * LUT_HEIGHT * 4) as usize]);
        let f = p.frame.as_mut().unwrap();
        f[F_SHOW_GRID] = 0.0;
        p
    };
    let (mut whole, out_w) = make(false);
    let view_w = out_w.create_view(&Default::default());
    whole.draw(&[scene()], &view_w, (SIDE, SIDE), false);
    let want = read_back(&whole, &out_w);
    let (mut r, out) = make(true);
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let view = out.create_view(&Default::default());
    let (shown, n) = r.level_shown();
    assert_eq!(shown, 0, "nothing shown before its first touch");
    assert!(r.level_revealing() && !whole.level_revealing(), "the page draws scenes until every slab is shown");
    r.draw(&[scene()], &view, (SIDE, SIDE), false);
    let first = read_back(&r, &out);
    assert_eq!(r.level_shown(), (0, n), "the first slab touched, not shown");
    assert!(mean_diff(&first, &want) > 1.0, "the level not drawn on its first frame: {}", mean_diff(&first, &want));
    for k in 1..=n {
        r.draw(&[scene()], &view, (SIDE, SIDE), false);
        assert_eq!(r.level_shown(), (k, n), "one more slab a frame");
        assert_eq!(r.level_revealing(), k < n);
    }
    r.draw(&[scene()], &view, (SIDE, SIDE), false);
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
    let got = read_back(&r, &out);
    assert!(mean_diff(&got, &want) < 0.5, "all slabs shown as the whole level: {}", mean_diff(&got, &want));
}

/// `tex` (RGBA8 or BGRA8, `SIDE` square, COPY_SRC) read back, tightly packed.
fn read_back(r: &Renderer, tex: &wgpu::Texture) -> Vec<u8> {
    let stride = (SIDE * 4).div_ceil(256) * 256;
    let buf = r.device.create_buffer(&wgpu::BufferDescriptor { label: Some("read"), size: (stride * SIDE) as u64, usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
    let mut enc = r.device.create_command_encoder(&Default::default());
    enc.copy_texture_to_buffer(
        tex.as_image_copy(),
        wgpu::TexelCopyBufferInfo { buffer: &buf, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(stride), rows_per_image: Some(SIDE) } },
        wgpu::Extent3d { width: SIDE, height: SIDE, depth_or_array_layers: 1 },
    );
    r.queue.submit(Some(enc.finish()));
    buf.slice(..).map_async(wgpu::MapMode::Read, |_| {});
    let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
    let m = buf.slice(..).get_mapped_range().unwrap();
    let mut out = Vec::with_capacity((SIDE * SIDE * 4) as usize);
    for row in 0..SIDE {
        let at = (row * stride) as usize;
        out.extend_from_slice(&m[at..at + (SIDE * 4) as usize]);
    }
    out
}

fn mean_diff(a: &[u8], b: &[u8]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (*x as f64 - *y as f64).abs()).sum::<f64>() / a.len() as f64
}

/// A member's view of the host's camera (a shared stream) draws what the host's view draws: the
/// heat, figures, glyphs, trails, the objectives' marks and lines, zones, spawn marks, contours and
/// ranges - the same picture. And the parts matter: the host's frame without the overlays, marks and
/// ranges is another picture.
#[test]
fn a_member_sees_what_the_host_sees() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            eprintln!("skipped: no GPU adapter ({e:#})");
            return;
        }
    };
    if !required && matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        eprintln!("skipped: a software adapter, and HEAT3D_GPU_SMOKE is not set");
        return;
    }
    let format = wgpu::TextureFormat::Rgba8Unorm;
    let mut r = Renderer::new(&adapter, format).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let c = chunk().upload(&r.device).expect("fits the card");
    r.add_chunk(c);
    let target = |r: &Renderer| {
        let t = r.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("out"),
            size: wgpu::Extent3d { width: SIDE, height: SIDE, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let v = t.create_view(&Default::default());
        (t, v)
    };
    let (host_tex, host_view) = target(&r);
    let mut p = packet();
    p.ranges.as_mut().unwrap().captures.clear();
    r.draw(&[p.clone()], &host_view, (SIDE, SIDE), false);
    let host = read_back(&r, &host_tex);

    let cam = heat3d_viewport::MemberCamera { view: [0.0; 16], fov: 50.0, ortho: false, ortho_height: 0.0, width: SIDE, height: SIDE, follow_host: true, detail: 0.0 };
    let mp = r.member_packet(&cam, 0).expect("a member's packet");
    let mut state = heat3d_viewport::renderer::member_view::ViewState::default();
    let (member_tex, member_view) = target(&r);
    r.draw_member(&mut state, &mp, &member_view, (SIDE, SIDE));
    let member = read_back(&r, &member_tex);
    let lit = host.chunks_exact(4).filter(|px| px[..3] != host[..3]).count();
    assert!(lit > 50, "the host's picture is all one colour: {lit} pixels differ from the corner");
    let d = mean_diff(&host, &member);
    eprintln!("host vs member: mean difference {d:.3} a channel, {lit} pixels drawn");
    assert!(d < 1.0, "the member's view of the host's camera is another picture: {d:.3}");

    // A view of its own: the camera's numbers in the ranges and contours are the member's.
    let own = heat3d_viewport::MemberCamera { view: [1.0, 0.0, 0.0, 0.0, 0.0, 0.8, 0.6, 0.0, 0.0, -0.6, 0.8, 0.0, -0.5, -0.2, -3.0, 1.0], fov: 50.0, ortho: false, ortho_height: 0.0, width: SIDE, height: SIDE, follow_host: false, detail: 0.0 };
    let op = r.member_packet(&own, 0).expect("an own view's packet");
    let f = op.frame.as_ref().unwrap();
    let rg = op.ranges.as_ref().unwrap();
    assert_eq!(&rg.shell_uniform[..16], &f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16], "the shells' view");
    assert_eq!(&rg.ground.as_ref().unwrap()[..16], &f[F_VIEW_PROJ..F_VIEW_PROJ + 16], "the ground's view");
    let inv = &op.overlays.as_ref().unwrap().contours.as_ref().unwrap().inv;
    for row in 0..4 {
        for col in 0..4 {
            let v: f32 = (0..4).map(|k| f[F_VIEW_PROJ + k * 4 + row] * inv[col * 4 + k]).sum();
            assert!((v - if row == col { 1.0 } else { 0.0 }).abs() < 1e-3, "the contours' inverse view");
        }
    }
    let (own_tex, own_view) = target(&r);
    let mut own_state = heat3d_viewport::renderer::member_view::ViewState::default();
    r.draw_member(&mut own_state, &op, &own_view, (SIDE, SIDE));
    let mine = read_back(&r, &own_tex);
    assert!(mine.chunks_exact(4).any(|px| px[..3] != mine[..3]), "an own view draws something");

    // Without the objectives' marks, overlays and ranges the host's own picture differs: they are drawn.
    let mut bare = p.clone();
    bare.seq = 2;
    bare.top = None;
    bare.overlays = None;
    bare.ranges = None;
    bare.overlay.clear();
    let (bare_tex, bare_view) = target(&r);
    r.draw(&[bare], &bare_view, (SIDE, SIDE), false);
    let without = read_back(&r, &bare_tex);
    assert!(mean_diff(&host, &without) > 0.05, "the marks, overlays and ranges draw nothing here: the comparison would not see them");
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
}

/// A world grid over the unit box (`WorldFrame`): 60 x `ny` x 60 cells of 0.02 from -0.1, layers
/// from 0.3 to 0.7, a fold of the given reach with weights falling off from its centre.
fn world(volume: bool, flags: u32, grid_id: u32, ny: u32, channels: u32, t: u32, ty: u32) -> WorldFrame {
    let fall = |d: i32, r: u32| if r == 0 { 1.0 } else { (1.0 - d.unsigned_abs() as f32 / (r as f32 + 1.0)).max(0.0) };
    let mut taps = Vec::new();
    let ti = t as i32;
    for dz in -ti..=ti {
        for dx in -ti..=ti {
            taps.push(fall(dx, t) * fall(dz, t));
        }
    }
    let across = taps.len();
    let tyi = ty as i32;
    for _ in 0..ny {
        for o in -tyi..=tyi {
            taps.push(fall(o, ty));
        }
    }
    WorldFrame {
        volume,
        channels,
        flags,
        grid_id,
        min_x: -0.1,
        min_z: -0.1,
        cell: 0.02,
        nx: 60,
        ny,
        nz: 60,
        radius: 0.05,
        weight: 1.0,
        centre: 1.0,
        edge: 0.0,
        falloff: 1.0,
        edges: Some((0..=ny).map(|i| 0.3 + 0.4 * i as f32 / ny as f32).collect()),
        fold: Some(WorldFold { t, ty, across, taps }),
        opacity: 0.8,
        band: None,
        cut: None,
        plan: vec![PlanEntry { chunk: 0, min_row: 0, max_row: SIDE * SIDE, starts: vec![0] }],
        ..Default::default()
    }
}

/// The heat (or with `max` > 0 and a cloud shown, the cloud's meter) read back after one more frame.
fn read_heat_back(r: &mut Renderer, view: &wgpu::TextureView, max: usize) -> Vec<f32> {
    let heat: Arc<Mutex<Option<Option<Vec<f32>>>>> = Arc::default();
    let h = heat.clone();
    r.request_heat(max, Box::new(move |v| *h.lock().unwrap() = Some(v)));
    r.draw(&[], view, (SIDE, SIDE), false);
    for _ in 0..500 {
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if heat.lock().unwrap().is_some() {
            break;
        }
    }
    let v = heat.lock().unwrap().take().flatten();
    v.expect("read back")
}

/// Looking down the box as `packet`, the height into the depth (an invertible view, clip.z = 0.25
/// + y / 2), the level's ground alone.
fn world_packet() -> Packet {
    let vp: [f32; 16] = [2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.0, 2.0, 0.0, 0.0, -1.0, -1.0, 0.25, 1.0];
    let mut p = packet();
    p.overlays = None;
    p.ranges = None;
    let f = p.frame.as_mut().unwrap();
    f[F_VIEW_PROJ..F_VIEW_PROJ + 16].copy_from_slice(&vp);
    f[F_VIEW_PROJ_REL..F_VIEW_PROJ_REL + 16].copy_from_slice(&vp);
    f[F_STRUCT_FACES] = 0.0;
    f[F_STRUCT_WIRE] = 0.0;
    f[F_WATER_SHOW] = 0.0;
    f[F_OCCLUSION] = 0.0;
    f[F_SHOW_GRID] = 0.0;
    p
}

/// Surface and volume heat (`renderer/world_heat.rs`): its pipelines made off the frame, the rows
/// binned a cell a row, stamped (wedges) and as line heat, folded, painted onto the level (one
/// channel and team colours), ray-marched as a cloud over the picture; the paint and the cloud's
/// meter read back, the grid let go.
#[test]
fn draws_world_heat_offscreen() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            return;
        }
    };
    if !required && matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        return;
    }
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let c = chunk().upload(&r.device).expect("fits the card");
    r.add_chunk(c);
    // A flat ground at 0.4 under the rows (at 0.5).
    let mut vertices = Vec::new();
    for (x, z) in [(0.0f32, 0.0f32), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
        vertices.extend_from_slice(&[x, 0.4, z, 0.0, 1.0, 0.0]);
    }
    r.set_level(Some(&LevelMesh { uv_blend: None,
        vertices,
        colours: None,
        uvs: None,
        uv_tiles: None,
        tile_rects: None,
        indices: vec![0, 1, 2, 0, 2, 3],
        structure: vec![],
        glass: vec![],
        edges: vec![],
        water: vec![],
        bounds: [0.0; 6],
    }));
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
    for _ in 0..600 {
        if r.world_heat_ready().is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert_eq!(r.world_heat_ready(), Some(true), "the world heat's pipelines made");
    // The routes and bearings line heat and the wedges read (drawing a few packets of their own).
    heat_modes(&mut r, &view);
    let all = WORLD_RESET | WORLD_PUBLISH;
    // Surface, a cell a row and the folds: published and painted onto the ground.
    let mut surface = world_packet();
    surface.world = Some(world(false, all, 1, 6, 1, 3, 2));
    r.draw(&[surface], &view, (SIDE, SIDE), false);
    for _ in 0..10 {
        if !r.world_heat_folding() {
            break;
        }
        r.draw(&[], &view, (SIDE, SIDE), false);
    }
    assert!(!r.world_heat_folding() && r.world_heat.swaps >= 1, "the field folded and shown");
    let paint = read_heat_back(&mut r, &view, 0);
    let lit = paint.iter().filter(|v| **v > 0.0).count();
    eprintln!("surface heat: {} values, {lit} lit", paint.len());
    assert!(lit > 100, "no surface heat painted: {lit} lit");
    // The same shown again (no rows: the camera moved), then team colours (four channels: a new grid).
    let mut again = world_packet();
    let mut w = world(false, 0, 1, 6, 1, 3, 2);
    w.plan.clear();
    w.edges = None;
    w.fold = None;
    again.world = Some(w.clone());
    r.draw(&[again.clone()], &view, (SIDE, SIDE), false);
    // Fading in over the sprites (drawn under it, the paint mixed over them).
    let mut w = w;
    w.flags = WORLD_SPRITES;
    w.fade = 0.5;
    again.world = Some(w);
    r.draw(&[again], &view, (SIDE, SIDE), false);
    let mut team = world_packet();
    team.frame.as_mut().unwrap()[F_TEAM_COLORS] = 1.0;
    team.world = Some(world(false, all, 2, 6, 4, 3, 2));
    r.draw(&[team], &view, (SIDE, SIDE), false);
    // Wedges (stamped) and line heat, a field each.
    let mut wedges = world_packet();
    {
        let f = wedges.frame.as_mut().unwrap();
        f[F_DIRECTION_ON] = 1.0;
        f[F_DIR_HALF] = 0.6;
        f[F_DIR_SOFT] = 0.1;
        f[F_DIR_NORM] = 2.0;
    }
    wedges.world = Some(world(false, all | WORLD_FLAG_STAMP, 3, 6, 1, 0, 0));
    r.draw(&[wedges], &view, (SIDE, SIDE), false);
    let mut lines = world_packet();
    {
        let f = lines.frame.as_mut().unwrap();
        f[F_MODE] = 3.0;
        f[F_LINE_HEAT] = 1.0;
    }
    lines.world = Some(world(false, all | WORLD_FLAG_STAMP, 3, 6, 1, 0, 0));
    r.draw(&[lines], &view, (SIDE, SIDE), false);
    let stamped = read_heat_back(&mut r, &view, 0);
    assert!(stamped.iter().any(|v| *v > 0.0), "no line heat painted");
    // Volume: even layers, cut by a band and a slab, the cloud over the picture and its meter.
    let mut cloud = world_packet();
    let mut w = world(true, all | WORLD_UNIFORM_Y, 4, 20, 1, 3, 3);
    w.band = Some((0.2, 0.9));
    let mut cut = NO_CUT;
    (cut[0], cut[4]) = (0.1, 0.9);
    w.cut = Some(cut);
    if let Some(f) = cloud.frame.as_mut() {
        f[F_CUT_DATA_ON] = 1.0;
        f[F_CUT_DATA..F_CUT_DATA + 12].copy_from_slice(&cut);
    }
    cloud.world = Some(w);
    r.draw(&[cloud.clone()], &view, (SIDE, SIDE), false);
    for _ in 0..10 {
        if !r.world_heat_folding() {
            break;
        }
        r.draw(&[], &view, (SIDE, SIDE), false);
    }
    let meter = read_heat_back(&mut r, &view, 4096);
    let dense = meter.iter().filter(|v| **v > 0.0).count();
    eprintln!("cloud meter: {} values, {dense} dense", meter.len());
    assert!(dense > 100, "no cloud marched: {dense} dense");
    // The sprites fading out under it.
    let mut fading = cloud.clone();
    {
        let w = fading.world.as_mut().unwrap();
        w.flags = WORLD_UNIFORM_Y | WORLD_SPRITES;
        w.fade = 0.5;
        w.plan.clear();
    }
    r.draw(&[fading], &view, (SIDE, SIDE), false);
    let picture: Arc<Mutex<Option<bool>>> = Arc::default();
    let pc = picture.clone();
    r.request_capture(Box::new(move |c| *pc.lock().unwrap() = Some(c.is_some_and(|c| c.rgba().len() == (SIDE * SIDE * 4) as usize))));
    r.draw(&[cloud], &view, (SIDE, SIDE), false);
    for _ in 0..500 {
        let _ = r.device.poll(wgpu::PollType::wait_indefinitely());
        r.poll();
        if picture.lock().unwrap().is_some() {
            break;
        }
    }
    assert_eq!(*picture.lock().unwrap(), Some(true), "the cloud's picture read back");
    // Bars (`world_bars`): the paint's grid folded into a list of bars on the GPU, drawn indirect over
    // the picture; their meter read back. Hexagons, then square columns (the list kept), then laid on the ground.
    let mut bars = world_packet();
    let mut w = world(false, all, 5, 6, 1, 3, 2);
    w.bars = Some(WorldBars { hex: true, height: 1.0, sharpness: 2.5, ground: None, log: false, glow_from: 0.9, glow: 1.0, one_row: 0.0, span: 0.0, max: BARS_MAX });
    bars.world = Some(w);
    r.draw(&[bars.clone()], &view, (SIDE, SIDE), false);
    for _ in 0..10 {
        if !r.world_heat_folding() {
            break;
        }
        r.draw(&[], &view, (SIDE, SIDE), false);
    }
    let mut shown = bars.clone();
    {
        let w = shown.world.as_mut().unwrap();
        w.flags = 0;
        w.plan.clear();
        w.edges = None;
        w.fold = None;
    }
    r.draw(&[shown.clone()], &view, (SIDE, SIDE), false);
    assert!(r.world_heat.bars_shown, "the bars drawn");
    let peaks = read_back(&r, &out);
    let meter = read_heat_back(&mut r, &view, 4096);
    let tall = meter.iter().filter(|v| **v > 0.0).count();
    eprintln!("bars meter: {} values, {tall} with heat", meter.len());
    assert!(tall > 10, "no bars folded: {tall} with heat");
    for look in [WorldBars { hex: false, height: 2.0, sharpness: 1.0, ground: None, log: true, glow_from: 0.6, glow: 2.0, one_row: 0.0, span: 0.0, max: BARS_MAX }, WorldBars { hex: false, height: 1.0, sharpness: 1.0, ground: Some(0.4), log: false, glow_from: 1.0, glow: 0.0, one_row: 0.0, span: 0.0, max: BARS_MAX }] {
        shown.world.as_mut().unwrap().bars = Some(look);
        r.draw(&[shown.clone()], &view, (SIDE, SIDE), false);
    }
    let columns = read_back(&r, &out);
    eprintln!("bars: hexagons against columns differ by {:.3}", mean_diff(&peaks, &columns));
    // Let go.
    let mut gone = world_packet();
    gone.world = Some(WorldFrame { release: true, ..Default::default() });
    r.draw(&[gone], &view, (SIDE, SIDE), false);
    assert_eq!(r.world_heat.bytes(), 0, "the grid let go");
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
}

/// User 2026-12-20: in a session, a video member looking round changed the host's own bars and
/// cloud (the host's camera stood still). The bars' and the cloud's pictures were the renderer's,
/// not each view's: a member's view drew its bars and cloud into them, and the host's next frame
/// laid the member's over its own picture. Each view keeps its own now, and a member's view never
/// bins, publishes or folds the host's grid.
#[test]
fn a_member_camera_leaves_the_hosts_bars_and_cloud_alone() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            return;
        }
    };
    if !required && matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        return;
    }
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let c = chunk().upload(&r.device).expect("fits the card");
    r.add_chunk(c);
    let mut vertices = Vec::new();
    for (x, z) in [(0.0f32, 0.0f32), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
        vertices.extend_from_slice(&[x, 0.4, z, 0.0, 1.0, 0.0]);
    }
    r.set_level(Some(&LevelMesh { uv_blend: None, vertices, colours: None, uvs: None, uv_tiles: None, tile_rects: None, indices: vec![0, 1, 2, 0, 2, 3], structure: vec![], glass: vec![], edges: vec![], water: vec![], bounds: [0.0; 6] }));
    let target = |r: &Renderer, w: u32, h: u32| {
        let t = r.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("out"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let v = t.create_view(&Default::default());
        (t, v)
    };
    let (out, view) = target(&r, SIDE, SIDE);
    for _ in 0..600 {
        if r.world_heat_ready().is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert_eq!(r.world_heat_ready(), Some(true), "the world heat's pipelines made");
    let all = WORLD_RESET | WORLD_PUBLISH;
    let bars_look = WorldBars { hex: true, height: 1.0, sharpness: 2.5, ground: None, log: false, glow_from: 0.9, glow: 1.0, one_row: 0.0, span: 0.0, max: BARS_MAX };
    for (kind, volume, grid) in [("bars", false, 11u32), ("cloud", true, 12u32)] {
        let mut first = world_packet();
        // A ramp from blue to red (all white is the level's colour too: nothing to tell apart).
        let mut lut = Vec::with_capacity((LUT_WIDTH * LUT_HEIGHT * 4) as usize);
        for _ in 0..LUT_HEIGHT {
            for i in 0..LUT_WIDTH {
                let t = (i * 255 / (LUT_WIDTH - 1).max(1)) as u8;
                lut.extend_from_slice(&[t, 40, 255 - t, 255]);
            }
        }
        first.color_lut = Some(lut);
        let mut w = world(volume, all | if volume { WORLD_UNIFORM_Y } else { 0 }, grid, if volume { 20 } else { 6 }, 1, 3, if volume { 3 } else { 2 });
        if !volume {
            w.bars = Some(bars_look);
        }
        first.world = Some(w);
        r.draw(&[first.clone()], &view, (SIDE, SIDE), false);
        for _ in 0..20 {
            if !r.world_heat_folding() {
                break;
            }
            r.draw(&[], &view, (SIDE, SIDE), false);
        }
        // The host's view again, nothing new to take: its picture.
        let mut shown = first.clone();
        shown.seq += 1;
        {
            let w = shown.world.as_mut().unwrap();
            w.flags &= WORLD_UNIFORM_Y;
            w.plan.clear();
            w.edges = None;
            w.fold = None;
        }
        r.draw(&[shown.clone()], &view, (SIDE, SIDE), false);
        let before = read_back(&r, &out);
        let lit = before.chunks_exact(4).filter(|px| px[..3] != before[..3]).count();
        eprintln!("{kind}: {lit} pixels differ from the corner; shown {} bars {} swaps {}", r.world_heat.cloud_shown, r.world_heat.bars_shown, r.world_heat.swaps);
        assert!(before.chunks_exact(4).any(|px| px[..3] != before[..3]), "{kind}: the host's picture shows something");
        let (swaps, publishes) = (r.world_heat.swaps, r.world_heat.publishes);
        // A member looks round from cameras of its own, at a size of its own.
        let mut state = heat3d_viewport::renderer::member_view::ViewState::default();
        let (_mt, member_view) = target(&r, SIDE / 2, SIDE * 3 / 4);
        for k in 0..4 {
            let a = k as f32 * 0.7;
            let (s, c) = (a.sin(), a.cos());
            let cam = heat3d_viewport::MemberCamera {
                view: [c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0, -0.4, -0.6, -2.0 - 0.3 * k as f32, 1.0],
                fov: 50.0,
                ortho: false,
                ortho_height: 0.0,
                width: SIDE / 2,
                height: SIDE * 3 / 4,
                follow_host: false,
                detail: 0.0,
            };
            let mp = r.member_packet(&cam, 0).expect("a member's packet");
            r.draw_member(&mut state, &mp, &member_view, (SIDE / 2, SIDE * 3 / 4));
        }
        assert_eq!((r.world_heat.swaps, r.world_heat.publishes), (swaps, publishes), "{kind}: a member's view folded or published the host's grid");
        // The host's next frame lays its picture together again without drawing its heat
        // (composite only: a hover, a label): the host's own bars and cloud, not the member's.
        let mut again = shown.clone();
        again.seq += 1;
        again.frame.as_mut().unwrap()[F_COMPOSITE_ONLY] = 1.0;
        r.draw(&[again], &view, (SIDE, SIDE), false);
        let after = read_back(&r, &out);
        let d = mean_diff(&before, &after);
        eprintln!("{kind}: host picture before vs after the member looked round: {d:.4}");
        assert!(d < 0.01, "{kind}: the member's camera changed the host's picture by {d:.4} a channel");
        // And drawn whole again (the host's camera unchanged): the same picture still.
        let mut redraw = shown.clone();
        redraw.seq += 3;
        r.draw(&[redraw], &view, (SIDE, SIDE), false);
        let whole = read_back(&r, &out);
        let d = mean_diff(&before, &whole);
        assert!(d < 0.01, "{kind}: the host's picture drawn again differs by {d:.4} a channel");
    }
    // The spots too: the host's heat drawn, a member looks round, the host lays its picture together again.
    let mut spots = world_packet();
    spots.seq = 100;
    spots.color_lut = None;
    r.draw(&[spots.clone()], &view, (SIDE, SIDE), false);
    let before = read_back(&r, &out);
    let mut state = heat3d_viewport::renderer::member_view::ViewState::default();
    let (_mt, member_view) = target(&r, SIDE / 2, SIDE * 3 / 4);
    let cam = heat3d_viewport::MemberCamera { view: [0.8, 0.0, 0.6, 0.0, 0.0, 1.0, 0.0, 0.0, -0.6, 0.0, 0.8, 0.0, -0.4, -0.6, -2.5, 1.0], fov: 50.0, ortho: false, ortho_height: 0.0, width: SIDE / 2, height: SIDE * 3 / 4, follow_host: false, detail: 0.0 };
    let mp = r.member_packet(&cam, 0).expect("a member's packet");
    r.draw_member(&mut state, &mp, &member_view, (SIDE / 2, SIDE * 3 / 4));
    if let Some(redo) = r.take_heat_redo() {
        r.draw(&[redo], &view, (SIDE, SIDE), false);
    }
    let mut again = spots.clone();
    again.seq += 1;
    again.plan.clear();
    again.frame.as_mut().unwrap()[F_COMPOSITE_ONLY] = 1.0;
    r.draw(&[again], &view, (SIDE, SIDE), false);
    let d = mean_diff(&before, &read_back(&r, &out));
    eprintln!("spots: host picture before vs after the member looked round: {d:.4}");
    assert!(d < 0.01, "spots: the member's camera changed the host's picture by {d:.4} a channel");
    let error = pollster::block_on(scope.pop());
    assert!(error.is_none(), "validation error: {error:?}");
}

/// The runtime safety net: a lost device is said in `Renderer::lost` (the viewport then stops
/// drawing and the page's web engine takes over), and a snapshot marked lost stays so.
#[test]
fn says_when_the_device_is_lost() {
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
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    assert!(r.lost.lock().is_none());
    r.device.destroy();
    for _ in 0..100 {
        r.poll();
        if r.lost.lock().is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let why = r.lost.lock().clone().expect("the device's loss said");
    assert!(why.contains("GPU device lost"), "{why}");
    let snap = parking_lot::Mutex::new(heat3d_viewport::viewport::Snapshot::default());
    heat3d_viewport::viewport::mark_lost(&snap, &why);
    heat3d_viewport::viewport::mark_lost(&snap, "later");
    assert_eq!(snap.lock().json, format!("{{\"lost\":{why:?}}}"));
}

/// A level whose shapes are all placed kinds (`plants.rs`) has no mesh of its own: its atlas is held apart and the
/// placed kinds drawn from it, not dropped for want of a mesh (the app drew such a level grey); let go with the level.
#[test]
fn keeps_the_atlas_of_a_level_without_a_mesh() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            eprintln!("skipped: no GPU adapter ({e:#})");
            return;
        }
    };
    if !required && matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
        eprintln!("skipped: a software adapter, and HEAT3D_GPU_SMOKE is not set");
        return;
    }
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let words = |w: &[u32]| w.iter().flat_map(|w| w.to_le_bytes()).collect::<Vec<u8>>();
    // A 2 x 2 atlas, one mip level: mesh id 0, width, height, levels, then its RGBA.
    let image = |kind: u32| {
        let mut b = words(&[kind, 0, 2, 2, 1]);
        b.extend_from_slice(&[200u8; 16]);
        b
    };
    r.level_message(&words(&[LEVEL_NONE])).expect("none");
    let before = r.level_bytes();
    r.level_message(&image(LEVEL_IMAGE)).expect("atlas");
    assert!(r.level_atlas_loose(), "the atlas kept with no mesh to put it on");
    r.level_message(&image(LEVEL_SURFACE)).expect("surface atlas");
    assert!(r.level_bytes() > before, "its bytes counted");
    // Placed kinds of one tile, then a surface maps file read (`LEVEL_TILES`): their new places come with the new atlas,
    // behind the level's (none here), and the old surface atlas goes when none follows.
    let mut plants = words(&[LEVEL_PLANTS, 1, 1, 18, 9, 3, 12, 6, 3, 4, 0]);
    plants.extend(words(&[0, 3, 0, 0]));
    plants.extend(std::iter::repeat_n(0u8, (18 + 9 + 6 + 3 + 4) * 4));
    plants.extend(words(&[0, 1, 2]));
    r.level_message(&plants).expect("placed kinds");
    assert_eq!(r.placed_textures(), (true, 16));
    // Their edge lines, then a struck part's lines and triangles written over (`LEVEL_PLANT_INDICES`).
    r.level_message(&words(&[LEVEL_PLANT_EDGES, 1, 4, 0, 4, 0, 1, 1, 2])).expect("edges");
    r.level_message(&words(&[LEVEL_PLANT_INDICES, 1, 1, 2, 2, 0, 0])).expect("a line hidden");
    r.level_message(&words(&[LEVEL_PLANT_INDICES, 0, 1, 0, 3, 0, 0, 0])).expect("a triangle hidden");
    assert!(r.level_message(&words(&[LEVEL_PLANT_INDICES, 0, 1, 3, 1, 0])).is_err(), "past the buffer");
    let mut tiles = words(&[LEVEL_TILES, 0, 0]);
    tiles.extend([0.0f32, 0.0, 0.25, 0.25, 0.5, 0.5, 0.25, 0.25].iter().flat_map(|f| f.to_le_bytes()));
    r.level_message(&tiles).expect("tile places");
    assert_eq!(r.placed_textures(), (true, 16), "nothing changed before the atlas");
    r.level_message(&image(LEVEL_IMAGE)).expect("new atlas");
    assert_eq!(r.placed_textures(), (false, 32), "places with the atlas, the old surface atlas gone");
    r.level_message(&words(&[LEVEL_NONE])).expect("none again");
    assert!(!r.level_atlas_loose(), "let go with the level");
    assert_eq!(r.level_bytes(), before);
}
