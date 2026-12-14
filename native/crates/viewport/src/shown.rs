//! What the screen showed: DXGI's frame statistics of the DX12 swap chain.
//!
//! The present intervals (`Renderer::presented`) are the times the render thread handed a picture
//! over, not when the screen showed it. With a mailbox swap chain the compositor shows the newest
//! picture at each refresh, so a picture handed over a few milliseconds late still shows at its
//! refresh, and the present intervals' spread says little about what was seen. DXGI counts, for the
//! last picture shown, its present number and the refresh it was shown at: read after each present,
//! a refresh with no new picture (a repeat) and a picture never shown (replaced by a newer one in the
//! same refresh) can be told apart. Windows with DX12 only; elsewhere nothing is recorded.

/// Samples kept between two `Msg::Times`.
const MAX: usize = 100_000;

#[derive(Default)]
pub struct Shown {
    /// [present number, refresh it was shown at, the refresh at the time of reading].
    samples: Vec<[u32; 3]>,
    last: Option<u32>,
}

impl Shown {
    /// After a present: the last picture shown, if it is a newer one than the last read.
    pub fn sample(&mut self, surface: &wgpu::Surface<'_>) {
        if self.samples.len() >= MAX {
            return;
        }
        if let Some(s) = read(surface) {
            if self.last != Some(s[0]) {
                self.last = Some(s[0]);
                self.samples.push(s);
            }
        }
    }

    /// The samples since the last call, as a JSON list of [present, shown at, now].
    pub fn take_json(&mut self) -> String {
        let s = std::mem::take(&mut self.samples);
        format!("[{}]", s.iter().map(|x| format!("[{},{},{}]", x[0], x[1], x[2])).collect::<Vec<_>>().join(","))
    }
}

#[cfg(windows)]
fn read(surface: &wgpu::Surface<'_>) -> Option<[u32; 3]> {
    use windows::Win32::Graphics::Dxgi::DXGI_FRAME_STATISTICS;
    // SAFETY: the swap chain is only read (a COM reference held for the call); wgpu keeps it alive.
    let hal = unsafe { surface.as_hal::<wgpu::hal::api::Dx12>() }?;
    let sc = hal.swap_chain()?;
    let mut st = DXGI_FRAME_STATISTICS::default();
    // Fails until the first picture was shown, and after a mode change (DISJOINT): nothing then.
    unsafe { sc.GetFrameStatistics(&mut st) }.ok()?;
    Some([st.PresentCount, st.PresentRefreshCount, st.SyncRefreshCount])
}

#[cfg(not(windows))]
fn read(_surface: &wgpu::Surface<'_>) -> Option<[u32; 3]> {
    None
}

#[cfg(test)]
mod tests {
    /// Each present is followed by a read of what the screen showed, and `Msg::Times` hands the samples to the
    /// page: the capacity probe judges the app by them (2026-12-14: the hand-over times' spread had been taken for
    /// late pictures at 120M+ rows while the screen showed one at every refresh).
    #[test]
    fn every_present_is_read_back_and_reported() {
        let src = include_str!("viewport.rs").replace("\r\n", "\n");
        let p = src.find("r.queue.present(f);\n").expect("the present");
        assert!(src[p..p + 80].contains("shown.sample(&surface);"));
        assert!(src.contains("\\\"shown\\\":{}") && src.contains("shown.take_json()"));
    }
}
