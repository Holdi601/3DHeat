//! The window's web cache across builds of the app.
//!
//! Every build opens its window on the same loopback origin (the port is kept, and with it the page's
//! settings) and in the same web engine data folder, so the engine's HTTP cache is shared by all of
//! them. The servers now hand the viewer out per build (`heat3d_session::web`: asked again on every
//! load, tags keyed by the build), but files a build before that kept in the cache may still count as
//! fresh there, and the engine would show them without asking. So when the window opens under another
//! build than last time (`window-build.txt` in the app's data folder), it starts on a blank page, the
//! engine's disk cache is emptied (only that: settings, saved workspaces, stored data and sign-ins stay),
//! and then the viewer is loaded.

use std::path::{Path, PathBuf};

/// Where the last build that opened a window is noted.
pub fn marker() -> PathBuf {
    heat3d_library::data_dir().join("window-build.txt")
}

/// Whether the window last opened under another build (or never did).
pub fn changed(marker: &Path, build: &str) -> bool {
    std::fs::read_to_string(marker).map(|s| s.trim() != build).unwrap_or(true)
}

/// Notes `build` as the one the window opened under.
pub fn note(marker: &Path, build: &str) {
    if let Some(d) = marker.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let _ = std::fs::write(marker, build);
}

/// The window, opened on a blank page: its disk cache emptied, then `url` loaded and `build` noted.
/// Loads `url` anyway when emptying fails or takes over 10 s (the first time, with a new engine folder, it took up to 7 s).
#[cfg(windows)]
pub fn clear_then_open(window: &tauri::WebviewWindow, url: tauri::Url, marker: PathBuf, build: String) {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    let opened = Arc::new(AtomicBool::new(false));
    let open = {
        let (window, opened) = (window.clone(), opened.clone());
        let asked_at = std::time::Instant::now();
        move |cleared: bool| {
            if !opened.swap(true, Ordering::SeqCst) {
                let ms = asked_at.elapsed().as_millis();
                if cleared {
                    note(&marker, &build);
                    heat3d_viewport::note(&format!("webview: another build opened the window last; its web cache emptied in {ms} ms"));
                } else {
                    heat3d_viewport::note(&format!("webview: the web cache was not emptied ({ms} ms); the viewer loads anyway"));
                }
                let _ = window.navigate(url.clone());
            }
        }
    };
    let (on_done, on_fail, late) = (open.clone(), open.clone(), open.clone());
    let asked = window.with_webview(move |wv| {
        // SAFETY: WebView2 COM calls on the thread that owns the controller (`with_webview`).
        let r = unsafe { clear_disk_cache(wv.controller(), Box::new(move |ok| on_done(ok))) };
        if let Err(e) = r {
            crate::crash::native_error("warning", "app: the window's web cache was not emptied", &e.to_string());
            on_fail(false);
            return;
        }
        // Counted from the ask (the engine itself may take longer to start the first time).
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(10));
            late(false);
        });
    });
    if asked.is_err() {
        open(false);
    }
}

#[cfg(windows)]
unsafe fn clear_disk_cache(controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller, done: Box<dyn FnOnce(bool) + Send>) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE};
    use webview2_com::ClearBrowsingDataCompletedHandler;
    use windows_core::Interface;
    let profile = controller.CoreWebView2()?.cast::<ICoreWebView2_13>()?.Profile()?.cast::<ICoreWebView2Profile2>()?;
    let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |r| {
        done(r.is_ok());
        Ok(())
    }));
    profile.ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, &handler)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cache_is_emptied_once_per_build() {
        let dir = std::env::temp_dir().join(format!("heat3d-window-build-{}", crate::random_key()));
        let m = dir.join("window-build.txt");
        assert!(changed(&m, "aaaa"), "never opened: empty it");
        note(&m, "aaaa");
        assert!(!changed(&m, "aaaa"), "the same build again: keep it");
        assert!(changed(&m, "bbbb"), "another build: empty it");
        note(&m, "bbbb");
        assert!(changed(&m, "aaaa"), "back to the first build: empty it again");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
