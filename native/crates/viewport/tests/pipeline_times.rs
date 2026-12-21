//! How long the viewport takes to make its pipelines, on DirectX 12's software adapter (WARP): the shader compiler is
//! the same as for a card's, and no card is used. One shader the compiler unrolls holds every start of the app and
//! every restart after a lost device (41 s until 2026-12-05, 28 s again until 2026-12-21: docs/native-app.md, "Start").
#![cfg(windows)]

use heat3d_viewport::renderer::Renderer;
use heat3d_viewport::wgpu;

/// The most one part may take, with an unoptimised build and a busy test machine.
const MOST: std::time::Duration = std::time::Duration::from_secs(10);

#[test]
fn no_shader_holds_the_start() {
    // No debug flags, as the released app: with them the shader compiler does not optimise, and is quick.
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor { backends: wgpu::Backends::DX12, flags: wgpu::InstanceFlags::empty(), ..wgpu::InstanceDescriptor::new_without_display_handle() });
    // `HEAT3D_PIPELINE_CARD=1`: on this PC's card, whose driver compiles once more after the shader compiler.
    let card = std::env::var_os("HEAT3D_PIPELINE_CARD").is_some();
    let ask = wgpu::RequestAdapterOptions { force_fallback_adapter: !card, power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() };
    let Ok(adapter) = pollster::block_on(instance.request_adapter(&ask)) else {
        eprintln!("skipped: no software adapter");
        return;
    };
    // The heat bin's too, which a software adapter is spared otherwise.
    // SAFETY: the only test of this program, and no other thread runs yet.
    unsafe { std::env::set_var("HEAT3D_GPU_SMOKE", "1") };
    let at = std::time::Instant::now();
    Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let took = at.elapsed();
    assert!(took < MOST, "the pipelines took {took:?}: the log line above names the longest");
}
