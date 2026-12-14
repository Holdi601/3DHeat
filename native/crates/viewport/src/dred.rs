//! Why the GPU device was lost, on DX12: the device's removed reason (its own commands hung the card,
//! or another program's did and every device was reset), and with `HEAT3D_DRED=1` the D3D12 breadcrumbs
//! of the command lists the card had not finished: their names (the encoders' labels: "frame",
//! "heat sums build", ...) and the operation each stopped at. For a hang (Windows resets the card past
//! about 2 s, 2026-12-14) this says which pass it was without a debugger.

/// Turns the breadcrumbs on (`HEAT3D_DRED=1`), before the device is made; a little slower, so asked for.
pub fn enable() {
    #[cfg(windows)]
    if std::env::var("HEAT3D_DRED").as_deref() == Ok("1") {
        win::enable();
    }
}

/// The removed reason and the unfinished breadcrumbs, for the log; None off DX12.
pub fn report(device: &wgpu::Device) -> Option<String> {
    #[cfg(windows)]
    {
        win::report(device)
    }
    #[cfg(not(windows))]
    {
        let _ = device;
        None
    }
}

/// The card's memory for this process as the OS keeps it: local (on the card) use and budget, and
/// non-local (system memory the card reaches over the bus) use, in MB; None off DX12. Past the
/// budget the OS may move the app's buffers to system memory, where the card's atomics are slow.
pub fn vram_mb(device: &wgpu::Device) -> Option<[u64; 3]> {
    #[cfg(windows)]
    {
        win::vram(device).map(|v| v.map(|b| b >> 20))
    }
    #[cfg(not(windows))]
    {
        let _ = device;
        None
    }
}

/// A removed reason's name: whose commands hung the card.
pub fn reason_name(hr: i32) -> &'static str {
    match hr as u32 {
        0x887A_0006 => "DXGI_ERROR_DEVICE_HUNG (this program's commands took too long)",
        0x887A_0005 => "DXGI_ERROR_DEVICE_REMOVED (the card was removed or its driver reset)",
        0x887A_0007 => "DXGI_ERROR_DEVICE_RESET (another program's commands hung the card; every device was reset)",
        0x887A_0020 => "DXGI_ERROR_DRIVER_INTERNAL_ERROR",
        0x887A_0001 => "DXGI_ERROR_INVALID_CALL",
        0 => "none (the device is not removed)",
        _ => "another reason",
    }
}

/// A D3D12 breadcrumb operation's name (`D3D12_AUTO_BREADCRUMB_OP`), the ones wgpu records.
pub fn op_name(op: i32) -> String {
    let n = match op {
        0 => "marker",
        1 => "begin event",
        2 => "end event",
        3 => "draw",
        4 => "draw indexed",
        5 => "execute indirect",
        6 => "dispatch",
        7 => "copy buffer",
        8 => "copy texture",
        9 => "copy resource",
        11 => "resolve",
        12 => "clear target",
        13 => "clear UAV",
        14 => "clear depth",
        15 => "barrier",
        17 => "present",
        18 => "resolve query",
        19 => "begin submission",
        20 => "end submission",
        26 => "write immediate",
        45 => "barrier",
        46 => "begin list",
        _ => return format!("op {op}"),
    };
    n.into()
}

#[cfg(windows)]
mod win {
    use windows::core::Interface;
    use windows::Win32::Graphics::Direct3D12::*;

    pub fn enable() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(enable_now);
    }

    fn enable_now() {
        let mut s: Option<ID3D12DeviceRemovedExtendedDataSettings> = None;
        // SAFETY: a plain COM call; the settings apply to devices made after it in this process.
        if unsafe { D3D12GetDebugInterface(&mut s) }.is_ok() {
            if let Some(s) = s {
                unsafe {
                    s.SetAutoBreadcrumbsEnablement(D3D12_DRED_ENABLEMENT_FORCED_ON);
                    s.SetPageFaultEnablement(D3D12_DRED_ENABLEMENT_FORCED_ON);
                }
                crate::note("viewport: D3D12 breadcrumbs on (HEAT3D_DRED=1)");
            }
        }
    }

    pub fn vram(device: &wgpu::Device) -> Option<[u64; 3]> {
        use windows::Win32::Graphics::Dxgi::*;
        // SAFETY: COM calls that only read the adapter's memory figures; wgpu keeps the device alive.
        let hal = unsafe { device.as_hal::<wgpu::hal::api::Dx12>() }?;
        let luid = unsafe { hal.raw_device().GetAdapterLuid() };
        let factory: IDXGIFactory4 = unsafe { CreateDXGIFactory1() }.ok()?;
        let adapter: IDXGIAdapter3 = unsafe { factory.EnumAdapterByLuid(luid) }.ok()?;
        let mut local = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
        let mut other = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
        unsafe { adapter.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut local) }.ok()?;
        unsafe { adapter.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL, &mut other) }.ok()?;
        Some([local.CurrentUsage, local.Budget, other.CurrentUsage])
    }

    pub fn report(device: &wgpu::Device) -> Option<String> {
        // SAFETY: the raw device is only read (COM calls that query its state), wgpu keeps it alive.
        let hal = unsafe { device.as_hal::<wgpu::hal::api::Dx12>() }?;
        let raw = hal.raw_device();
        let hr = match unsafe { raw.GetDeviceRemovedReason() } {
            Ok(()) => 0,
            Err(e) => e.code().0,
        };
        let mut out = format!("removed reason {:#010x}: {}", hr as u32, super::reason_name(hr));
        if let Some([used, budget, other]) = vram(device) {
            out.push_str(&format!("; card memory {} of {} MB budget, {} MB in system memory", used >> 20, budget >> 20, other >> 20));
        }
        match raw.cast::<ID3D12DeviceRemovedExtendedData>().and_then(|d| unsafe { d.GetAutoBreadcrumbsOutput() }) {
            Ok(bc) => out.push_str(&breadcrumbs(&bc)),
            Err(e) => out.push_str(&format!("; no breadcrumbs ({e}; HEAT3D_DRED=1 turns them on)")),
        }
        // A page fault: the address, and the buffers there or freed lately (a pass that read a freed buffer).
        if let Ok(pf) = raw.cast::<ID3D12DeviceRemovedExtendedData>().and_then(|d| unsafe { d.GetPageFaultAllocationOutput() }) {
            if pf.PageFaultVA != 0 {
                let names = |mut n: *const D3D12_DRED_ALLOCATION_NODE| {
                    let mut v = Vec::new();
                    while !n.is_null() && v.len() < 16 {
                        // SAFETY: DRED's list, valid while the device lives.
                        let a = unsafe { &*n };
                        v.push(name(a.ObjectNameA, a.ObjectNameW));
                        n = a.pNext;
                    }
                    v.join(", ")
                };
                out.push_str(&format!(
                    "; page fault at {:#x}: there [{}], freed lately [{}]",
                    pf.PageFaultVA,
                    names(pf.pHeadExistingAllocationNode),
                    names(pf.pHeadRecentFreedAllocationNode)
                ));
            } else {
                out.push_str("; no page fault");
            }
        }
        Some(out)
    }

    fn name(a: *const u8, w: windows::core::PCWSTR) -> String {
        // SAFETY: DRED's names are null-terminated strings it owns for the device's life.
        unsafe {
            if !w.is_null() {
                return w.to_string().unwrap_or_default();
            }
            if !a.is_null() {
                return std::ffi::CStr::from_ptr(a as *const std::ffi::c_char).to_string_lossy().into_owned();
            }
        }
        "?".into()
    }

    /// The command lists the card had begun and not finished: name, queue, operations done of all, the ones around where it stopped.
    fn breadcrumbs(bc: &D3D12_DRED_AUTO_BREADCRUMBS_OUTPUT) -> String {
        let mut out = String::new();
        let mut node = bc.pHeadAutoBreadcrumbNode;
        let mut lists = 0;
        while !node.is_null() && lists < 64 {
            lists += 1;
            // SAFETY: DRED's list of nodes, valid while the device lives.
            let n = unsafe { &*node };
            let done = if n.pLastBreadcrumbValue.is_null() { 0 } else { unsafe { *n.pLastBreadcrumbValue } };
            if done < n.BreadcrumbCount {
                let ops: Vec<String> = (done.saturating_sub(2)..(done + 3).min(n.BreadcrumbCount))
                    .map(|k| {
                        let op = unsafe { *n.pCommandHistory.add(k as usize) };
                        format!("{}{}", if k == done { ">" } else { "" }, super::op_name(op.0))
                    })
                    .collect();
                out.push_str(&format!(
                    "; unfinished: list \"{}\" on queue \"{}\", {done} of {} operations done, around it [{}] (> where it stopped)",
                    name(n.pCommandListDebugNameA, n.pCommandListDebugNameW),
                    name(n.pCommandQueueDebugNameA, n.pCommandQueueDebugNameW),
                    n.BreadcrumbCount,
                    ops.join(" ")
                ));
            }
            node = n.pNext;
        }
        if lists == 0 {
            out.push_str("; no breadcrumbs (HEAT3D_DRED=1 turns them on)");
        } else if out.is_empty() {
            out.push_str(&format!("; {lists} command lists in the breadcrumbs, every one finished"));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn reasons_say_whose_commands_hung() {
        assert!(super::reason_name(0x887A_0006u32 as i32).contains("this program"));
        assert!(super::reason_name(0x887A_0007u32 as i32).contains("another program"));
        assert!(super::reason_name(0).contains("not removed"));
        assert_eq!(super::op_name(6), "dispatch");
        assert_eq!(super::op_name(99), "op 99");
    }
}
