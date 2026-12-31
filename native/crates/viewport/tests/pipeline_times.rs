//! How long the viewport takes to make its pipelines, on DirectX 12's software adapter (WARP): the shader compiler is
//! the same as for a card's, and no card is used. One shader the compiler unrolls holds every start of the app and
//! every restart after a lost device (41 s until 2026-12-05, 28 s again until 2026-12-21: docs/native-app.md, "Start").
//!
//! What it weighs is CPU time, not the clock: each part's thread's (`Renderer::pipeline_parts`) and the process's,
//! against a reference shader compiled in the same run on the same machine. The clock's total depended on the
//! runner (12.9 s on a 4-core CI runner, 3 s here, with no change in the shaders) and failed CI by chance; a part's
//! CPU time in references does not depend on the machine's speed or on what runs beside it (32 cores or 4: within
//! 10 %). A shader that suddenly takes many times longer, or a heavy new pipeline in the start, still fails it.
#![cfg(windows)]

use heat3d_viewport::renderer::Renderer;
use heat3d_viewport::wgpu;
use std::io::Write;
use std::time::Duration;

/// Each part's most CPU time, in references: about twice what it took on a 4-core CI runner on 2026-12-31 (run
/// 52893107745, the first green run that printed them: figures 68.7, tracks 29.9, heat bin list 20.7, terrain 16.1,
/// heat bin 13.4, plants 8.4, occ 8.0, scene 4.9, overlays 3.1, ranges 2.8, heat 2.7, post 1.1, modes 1.0; on 32 cores
/// fewer), at least 4 (the thread clock ticks in 15.6 ms). A part that doubles fails, not only one many times
/// longer: the volumes' 48 KiB uniform block (heat and overlays four times as long, 2026-12-30) went by under the
/// old budgets of four times on 32 cores until CI's slower runner showed it. A part not named here fails: give it
/// its budget. Green runs print the numbers (`say!`): set a budget from those.
/// "figures" stood at 68.7 because the people's pose code was in the vertex shader twice (place, normal) and in three
/// of them; since 2026-12-31 once each: 20-28 on 32 cores (before: 48-65), so about 30 on the runner.
/// "ability_fx", the heroes' abilities, since 2026-12-31: 3.5 on the runner (734b0d6f8).
const BUDGET: &[(&str, f64)] = &[
    ("figures", 55.0),
    ("tracks", 60.0),
    ("heat bin list", 42.0),
    ("heat bin", 27.0),
    ("terrain", 33.0),
    ("plants", 17.0),
    ("occ", 16.0),
    ("scene", 10.0),
    ("heat", 6.0),
    ("ranges", 6.0),
    ("overlays", 7.0),
    ("ability_fx", 7.0),
    ("post", 4.0),
    ("modes", 4.0),
    ("world heat", 4.0),
];

/// All of the process's CPU time while the renderer is made (its device and everything besides the parts too),
/// in references: about twice the 211 of the CI run above less the 40 the figures no longer take.
const TOTAL: f64 = 340.0;

/// The reference: a compute shader whose 128 words of workgroup memory wgpu zero-fills, a loop DX12's shader
/// compiler unrolls as it did in the two shaders that held the start (75 ms here). `seed` makes each one new to
/// the compiler. Timed by the clock, which is finer than the thread's (one thread, nothing else running yet).
fn reference(device: &wgpu::Device, seed: u32) -> Duration {
    let src = format!(
        "var<workgroup> w: array<u32, 128>;
@group(0) @binding(0) var<storage, read_write> o: array<u32>;
@compute @workgroup_size(64) fn cs(@builtin(local_invocation_index) i: u32) {{
    workgroupBarrier();
    o[i] = w[(i * 7u) % 128u] + {seed}u;
}}"
    );
    let at = std::time::Instant::now();
    let m = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("reference"), source: wgpu::ShaderSource::Wgsl(src.into()) });
    let _p = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: Some("reference"), layout: None, module: &m, entry_point: Some("cs"), compilation_options: Default::default(), cache: None });
    at.elapsed()
}

fn process_cpu() -> Duration {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: the current process's pseudo handle, four out-parameters of ours.
    unsafe { GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut k, &mut u) }.expect("process times");
    let t = |f: FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
    Duration::from_nanos((t(k) + t(u)) * 100)
}

/// A line in the log also when the test passes: the test harness keeps back only what `eprintln!` writes, not the
/// process's own stderr. A green run's numbers are what a budget is set by (red runs only showed them until 2026-12-31).
macro_rules! say {
    ($($t:tt)*) => {{
        let line = format!($($t)*);
        let _ = writeln!(std::io::stderr(), "{line}");
        if let Some(path) = std::env::var_os("GITHUB_STEP_SUMMARY") {
            if let Ok(mut f) = std::fs::OpenOptions::new().append(true).open(path) {
                let _ = writeln!(f, "    {line}");
            }
        }
    }};
}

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
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default())).expect("device");
    // The first compile loads the compiler; the least of three after it.
    reference(&device, 0);
    let one = (1..4).map(|seed| reference(&device, seed)).min().unwrap().max(Duration::from_millis(1));
    drop((device, queue));
    // The heat bin's too, which a software adapter is spared otherwise.
    // SAFETY: the only test of this program, and no other thread runs yet.
    unsafe { std::env::set_var("HEAT3D_GPU_SMOKE", "1") };
    let (cpu, at) = (process_cpu(), std::time::Instant::now());
    let r = Renderer::new(&adapter, wgpu::TextureFormat::Rgba8Unorm).expect("renderer");
    let (took, cpu) = (at.elapsed(), process_cpu() - cpu);
    let refs = |d: Duration| d.as_secs_f64() / one.as_secs_f64();
    say!("pipeline_times: reference {one:?}; made in {took:?} by the clock, {cpu:?} of CPU ({:.0} references)", refs(cpu));
    let mut over = Vec::new();
    for p in &r.pipeline_parts {
        let part = p.cpu.expect("a thread's CPU time on Windows");
        let budget = BUDGET.iter().find(|b| b.0 == p.what).map(|b| b.1);
        say!("  {}: {part:?} of CPU, {:.1} references (budget {budget:?}), {:?} by the clock", p.what, refs(part), p.wall);
        match budget {
            None => over.push(format!("{} has no budget here", p.what)),
            Some(b) if refs(part) > b => over.push(format!("{} took {part:?}, {:.0} references (budget {b})", p.what, refs(part))),
            _ => {}
        }
    }
    assert!(over.is_empty(), "pipelines over their budget (reference {one:?}): {}", over.join("; "));
    assert!(refs(cpu) <= TOTAL, "making the renderer took {cpu:?} of CPU, {:.0} references (budget {TOTAL})", refs(cpu));
}
