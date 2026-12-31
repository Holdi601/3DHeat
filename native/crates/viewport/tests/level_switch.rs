//! Maps switched in a running app: made-up textured levels one after the other, as the page's messages bring them,
//! must hold no more of the card than the first of them did, and nothing once the level is unloaded.

use heat3d_viewport::generated::*;
use heat3d_viewport::renderer::build_level;
use heat3d_viewport::wgpu;
use heat3d_viewport::Renderer;

/// Grid points a side: 40,000 vertices, some 2.5 MB of buffers.
const SIDE: u32 = 200;
/// The atlas's edge: 4 MB.
const ATLAS: u32 = 1024;

fn words(w: &[u32]) -> Vec<u8> {
    w.iter().flat_map(|w| w.to_le_bytes()).collect()
}

/// `LEVEL_MESH` (`meshMessage`): ground, structures with their edges, colours and texture coordinates.
fn mesh(turn: u32) -> Vec<u8> {
    let n = SIDE * SIDE;
    let cells = (SIDE - 1) * (SIDE - 1);
    let mut b = words(&[LEVEL_MESH, 0, n * 6, cells * 3, 1, cells * 3, cells * 2, 0, 1, 0, 0, 0]);
    for v in [f32::NEG_INFINITY; 3].into_iter().chain([f32::INFINITY; 3]) {
        b.extend(v.to_le_bytes());
    }
    let mut floats = |f: &mut dyn FnMut(u32, u32) -> Vec<f32>| {
        for j in 0..SIDE {
            for i in 0..SIDE {
                f(i, j).iter().for_each(|v| b.extend(v.to_le_bytes()));
            }
        }
    };
    let s = 1.0 / (SIDE - 1) as f32;
    floats(&mut |i, j| vec![i as f32 * s, 0.01 * turn as f32, j as f32 * s, 0.0, 1.0, 0.0]);
    floats(&mut |i, _| vec![i as f32 * s, 0.5, 0.5]);
    floats(&mut |i, j| vec![i as f32 * s, j as f32 * s]);
    let at = |i: u32, j: u32| j * SIDE + i;
    let each = |b: &mut Vec<u8>, f: &dyn Fn(u32, u32) -> Vec<u32>| {
        for j in 0..SIDE - 1 {
            for i in 0..SIDE - 1 {
                b.extend(words(&f(i, j)));
            }
        }
    };
    each(&mut b, &|i, j| vec![at(i, j), at(i, j + 1), at(i + 1, j)]);
    each(&mut b, &|i, j| vec![at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)]);
    each(&mut b, &|i, j| vec![at(i, j), at(i + 1, j)]);
    b
}

fn image(kind: u32, turn: u32) -> Vec<u8> {
    let mut b = words(&[kind, 0, ATLAS, ATLAS, 1]);
    b.resize(20 + (ATLAS * ATLAS * 4) as usize, 40 * turn as u8);
    b
}

#[test]
fn a_level_switched_away_from_leaves_the_card() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    let adapter = match heat3d_viewport::viewport::adapter(None) {
        Ok((_, a, _)) => a,
        Err(e) => {
            assert!(!required, "HEAT3D_GPU_SMOKE=1 but no adapter: {e:#}");
            eprintln!("skipped: no GPU adapter ({e:#})");
            return;
        }
    };
    let mut r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let (device, queue) = r.level_maker();
    // What the card holds by the allocator; by the renderer's own count where the backend keeps none.
    let held = |r: &mut Renderer| {
        for _ in 0..3 {
            heat3d_viewport::stage::wait_for_queue(&r.device, &r.queue);
            r.poll();
        }
        r.device.generate_allocator_report().map_or(r.level_bytes(), |a| a.total_allocated_bytes)
    };
    let empty = held(&mut r);
    let mut first = 0;
    for turn in 1..=5 {
        for m in [words(&[LEVEL_NONE]), mesh(turn), image(LEVEL_IMAGE, turn), image(LEVEL_SURFACE, turn)] {
            let made = build_level(&device, &queue, m).expect("made");
            r.level_ready(made).expect("taken");
        }
        assert!(r.level_bytes() > 8 << 20, "the level and its textures are there");
        let now = held(&mut r) - empty;
        if turn == 1 {
            first = now;
        }
        assert!(now <= first + first / 20, "switch {turn}: {now} bytes held, the first level took {first}");
    }
    // Unloaded.
    r.level_message(&words(&[LEVEL_NONE])).expect("none");
    assert_eq!(r.level_bytes(), 0);
    let left = held(&mut r).saturating_sub(empty);
    assert!(left <= first / 20, "{left} bytes still held with no level");
    eprintln!("one level {first} bytes, {left} left");
}
