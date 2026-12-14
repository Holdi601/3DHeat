//! 3DHeat's native viewport (Stage 5): the engine's WGSL drawn with wgpu, Vulkan
//! first and DX12 as the fallback on Windows, under the app's transparent page.
//!
//! The page keeps the engine (camera, sampling plan, accumulation, exposure) and
//! sends each frame as one packet (`src/render/native/framePacket.ts`); this
//! crate draws it with the same shaders the page's WebGPU renderer runs
//! (`wgsl/`, exported by `src/render/native/shaderExport.ts`), taking the rows
//! straight from the core's built dataset. See docs/native-app.md.

pub mod capture;
pub mod clock;
pub mod failures;
pub mod pace;
pub mod figures;
pub mod generated;
pub mod gputime;
pub mod heatmodes;
pub mod heattiles;
pub mod labels;
pub mod occlusion;
pub mod loader;
pub mod memreport;
pub mod overlays;
pub mod ranges;
pub mod packet;
pub mod post;
pub mod presum;
pub mod prof;
pub mod renderer;
pub mod shown;
pub mod stage;
pub mod sync;
pub mod terrain;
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
