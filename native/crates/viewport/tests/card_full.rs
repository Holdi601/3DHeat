//! A graphics card without room for more (capacity benchmark 2026-12-13: 700M rows, then bars, lost
//! the device with "Out of memory"): a chunk's buffer past the instance's memory threshold
//! (`viewport::memory_thresholds`, `HEAT3D_VRAM_CREATE_PCT`) is refused as `loader::CardFull`, the
//! device is not lost, and the renderer still works. The threshold is a budget check of DX12 (and,
//! optionally, Vulkan): skipped where the refusal does not come, where no adapter is found (as
//! `gpu_smoke.rs`), or on a software adapter, unless `HEAT3D_GPU_SMOKE=1` asks for one.

use heat3d_viewport::loader::{mapped_or_full, CardFull};
use heat3d_viewport::wgpu;
use heat3d_viewport::Renderer;

#[test]
fn a_full_card_refuses_a_chunk_and_keeps_the_device() {
    let required = std::env::var("HEAT3D_GPU_SMOKE").is_ok_and(|v| v == "1");
    // The smallest threshold (percent of the card's budget) the renderer is made whole under, with
    // 64 MB to spare; a
    // chunk of 1.9 GB (the largest binding is 2 GB) is past it on any card of up to 19 GB.
    let bytes = 1900u64 << 20;
    let mut made = None;
    for pct in [4u8, 6, 8, 10] {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::DX12,
            memory_budget_thresholds: wgpu::MemoryBudgetThresholds { for_resource_creation: Some(pct), for_device_loss: None },
            ..wgpu::InstanceDescriptor::new_without_display_handle_from_env()
        });
        let adapter = match pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() })) {
            Ok(a) => a,
            Err(e) => {
                assert!(!required, "HEAT3D_GPU_SMOKE=1 but no DX12 adapter: {e}");
                eprintln!("skipped: no DX12 adapter ({e})");
                return;
            }
        };
        let info = adapter.get_info();
        if !required && matches!(info.device_type, wgpu::DeviceType::Cpu | wgpu::DeviceType::VirtualGpu | wgpu::DeviceType::Other) {
            eprintln!("skipped: a software adapter, and HEAT3D_GPU_SMOKE is not set");
            return;
        }
        // Made whole: none of its own buffers refused (each refusal is said as memory, not lost).
        let Ok(r) = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm) else { continue };
        let scope = r.device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let probe = r.device.create_buffer(&wgpu::BufferDescriptor { label: Some("room"), size: 64 << 20, usage: wgpu::BufferUsages::STORAGE, mapped_at_creation: false });
        let refused = pollster::block_on(scope.pop()).is_some();
        drop(probe);
        if !refused && r.lost.lock().is_none() {
            eprintln!("{}: renderer made under a {pct} % threshold", info.name);
            made = Some((r, info));
            break;
        }
    }
    let Some((mut r, info)) = made else {
        eprintln!("skipped: no renderer under a threshold of 10 % or less");
        return;
    };
    match mapped_or_full(&r.device, "chunk positions", bytes) {
        Ok(_) => {
            eprintln!("skipped: {} took {bytes} bytes past the threshold (no budget check on this driver)", info.name);
            return;
        }
        Err(e) => assert!(e.downcast_ref::<CardFull>().is_some(), "refused as CardFull, not {e:#}"),
    }
    // A second refusal (the chunk thread stops at the first, the heat sums and the world grid ask on their own).
    assert!(mapped_or_full(&r.device, "chunk times", bytes).is_err());
    // The card filled to its threshold with buffers of 64 MB; a buffer made with its contents then
    // is refused without a panic (wgpu's `create_buffer_init` panicked on it and ended the viewport's
    // thread: capacity benchmark 2026-12-14, "Buffer with 'grid' label is invalid").
    let mut held = Vec::new();
    for _ in 0..512 {
        let scope = r.device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let b = r.device.create_buffer(&wgpu::BufferDescriptor { label: Some("filler"), size: 64 << 20, usage: wgpu::BufferUsages::STORAGE, mapped_at_creation: false });
        if pollster::block_on(scope.pop()).is_some() {
            break;
        }
        held.push(b);
    }
    let contents = vec![7u8; 64 << 20];
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
    let refused = heat3d_viewport::buffer_init(&r.device, &wgpu::util::BufferInitDescriptor { label: Some("grid"), contents: &contents, usage: wgpu::BufferUsages::VERTEX });
    drop(refused);
    // Its own scope took the refusal: none is left for this one.
    assert!(pollster::block_on(scope.pop()).is_none());
    drop(held);
    // The device stays: a small buffer is made, a frame's work submitted and finished.
    let scope = r.device.push_error_scope(wgpu::ErrorFilter::Validation);
    r.clear_dataset(false);
    let small = mapped_or_full(&r.device, "chunk positions", 4096).expect("a small buffer still fits");
    small.unmap();
    let mut enc = r.device.create_command_encoder(&Default::default());
    enc.clear_buffer(&small, 0, None);
    r.queue.submit([enc.finish()]);
    r.device.poll(wgpu::PollType::wait_indefinitely()).expect("the queue finishes");
    assert!(pollster::block_on(scope.pop()).is_none(), "no validation error after the refusals");
    assert!(r.lost.lock().is_none(), "the device was lost: {:?}", r.lost.lock());
}
