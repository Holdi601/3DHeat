//! 3DHeat's native viewport (Stage 5): the engine's WGSL drawn with wgpu, Vulkan
//! first and DX12 as the fallback on Windows, under the app's transparent page.
//!
//! The page keeps the engine (camera, sampling plan, accumulation, exposure) and
//! sends each frame as one packet (`src/render/native/framePacket.ts`); this
//! crate draws it with the same shaders the page's WebGPU renderer runs
//! (`wgsl/`, exported by `src/render/native/shaderExport.ts`), taking the rows
//! straight from the core's built dataset. See docs/native-app.md.

#[path = "../../say.rs"]
#[macro_use]
mod say;

pub mod capture;
pub mod clock;
pub mod dred;
pub mod failures;
pub mod pace;
pub mod figures;
pub mod generated;
pub mod globe;
pub mod gputime;
pub mod heatmodes;
pub mod heattiles;
pub mod labels;
pub mod occlusion;
pub mod loader;
pub mod memreport;
pub mod ability_fx;
pub mod overlays;
pub mod ranges;
pub mod packet;
pub mod plants;
pub mod post;
pub mod presum;
pub mod prof;
pub mod renderer;
pub mod samples;
pub mod shown;
pub mod stage;
pub mod sync;
pub mod terrain;
pub mod tile_swap;
pub mod tracks;
pub mod trailkeep;
pub mod video;
pub mod viewport;

pub use renderer::{Captured, LevelMesh, Renderer};
pub use renderer::member_view::MemberCamera;
pub use video::{VideoFrame, VideoSink};
pub use failures::{guard_panic, report_error, report_gpu, report_memory, set_error_hook, Finally};

/// A line about something that went wrong, on stderr and, with `HEAT3D_VIEWPORT_LOG` set to a file,
/// appended there too: the released app has no console, so its stderr goes nowhere.
/// Wall-clock milliseconds (the page's `performance.timeOrigin + performance.now()` reads the same
/// clock): a packet's way from the page to the viewport is timed by it (`viewport_times` "transit").
pub fn wall_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1e3)
}

/// The last lines `note` said, for crash reports (the app's `crash.rs`): a window app has no console.
static RECENT: parking_lot::Mutex<std::collections::VecDeque<String>> = parking_lot::Mutex::new(std::collections::VecDeque::new());
const RECENT_LINES: usize = 200;

/// The last lines said (`note`), oldest first.
pub fn recent_notes() -> Vec<String> {
    RECENT.lock().iter().cloned().collect()
}

pub fn note(line: &str) {
    eprintln!("{line}");
    {
        let mut r = RECENT.lock();
        if r.len() >= RECENT_LINES {
            r.pop_front();
        }
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        r.push_back(format!("{t} {}", line.chars().take(400).collect::<String>()));
    }
    if let Some(path) = std::env::var_os("HEAT3D_VIEWPORT_LOG") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            // Wall-clock seconds, so a line can be set beside the probe's (or a person's) steps.
            let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64());
            let _ = writeln!(f, "{t:.3} {line}");
        }
    }
}
/// Whether a buffer of `bytes` fits the device (and one storage binding, when `storage`): a buffer
/// past the limits is invalid, and every later use of it an error. Said when it does not; the
/// caller leaves the data out (a chunk dropped, a column failed) rather than make it.
pub fn buffer_fits(device: &wgpu::Device, label: &str, bytes: u64, storage: bool) -> bool {
    let l = device.limits();
    let cap = if storage { l.max_buffer_size.min(l.max_storage_buffer_binding_size as u64) } else { l.max_buffer_size };
    let ok = bytes <= cap;
    if !ok {
        note(&format!("viewport: {label} of {bytes} bytes is past the card's limit ({cap} bytes): left out"));
    }
    ok
}

/// `DeviceExt::create_buffer_init` that survives a full card: the buffer is made in an out-of-memory
/// scope of its own and filled only when the card took it. wgpu's own panics on a refused buffer
/// (it maps it to fill it), which ended the viewport's thread (capacity benchmark 2026-12-14, a
/// load past the card's memory: "Buffer with 'grid' label is invalid"). A refused buffer is said as
/// memory and handed back as it is: the pass that binds it fails that frame, the device stays.
pub fn buffer_init(device: &wgpu::Device, desc: &wgpu::util::BufferInitDescriptor) -> wgpu::Buffer {
    let unpadded = desc.contents.len() as u64;
    if unpadded == 0 {
        return device.create_buffer(&wgpu::BufferDescriptor { label: desc.label, size: 0, usage: desc.usage, mapped_at_creation: false });
    }
    let mask = wgpu::COPY_BUFFER_ALIGNMENT - 1;
    let size = ((unpadded + mask) & !mask).max(wgpu::COPY_BUFFER_ALIGNMENT);
    let scope = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
    let buf = device.create_buffer(&wgpu::BufferDescriptor { label: desc.label, size, usage: desc.usage, mapped_at_creation: true });
    if let Some(e) = pollster::block_on(scope.pop()) {
        report_memory("viewport: the graphics card's memory is full", &format!("{} ({size} bytes): {e}", desc.label.unwrap_or("a buffer")));
        return buf;
    }
    if let Ok(mut view) = buf.get_mapped_range_mut(..) {
        view.slice(..unpadded as usize).copy_from_slice(desc.contents);
    }
    buf.unmap();
    buf
}

/// Whether a dispatch of `groups` workgroups along one dimension fits the device; said when not.
pub fn groups_fit(device: &wgpu::Device, label: &str, groups: u32) -> bool {
    let max = device.limits().max_compute_workgroups_per_dimension;
    let ok = groups <= max;
    if !ok {
        note(&format!("viewport: {label}: {groups} workgroups past the card's {max} a dimension: skipped"));
    }
    ok
}

pub use viewport::{Msg, Viewport};
/// The wgpu this viewport is built with, for the app's surface.
pub use wgpu;

/// A line in the log for following a GPU hang (`HEAT3D_PRESUM_TRACE=1`): what the viewport was doing
/// in the frames before the device was lost.
pub fn trace(what: impl FnOnce() -> String) {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *ON.get_or_init(|| std::env::var("HEAT3D_PRESUM_TRACE").as_deref() == Ok("1")) {
        note(&format!("viewport trace: {}", what()));
    }
}
