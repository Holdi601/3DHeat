//! The main window's X (and Alt+F4) asks the page first (docs/native-app.md, "Closing"):
//! with the Library over the viewer, the X only closes the Library; with people in the
//! hosted session or data loaded, the page asks "Quit 3DHeat?"; otherwise the app quits.
//! A page that does not answer (it hangs, or never loaded) is not waited on: after
//! `ANSWER_WITHIN` the window closes as it always did.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{Manager, Runtime, WebviewWindow};

/// How long the page has to say it heard the X.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(3);

/// The script that tells the page (`src/ui/shell/closeAsk.ts` listens).
pub const ASK_SCRIPT: &str = "window.dispatchEvent(new Event('heat3d:close-asked'))";

/// The guard of one window: whether its next close goes ahead, and the last ask the page answered.
#[derive(Default)]
pub struct Guard {
    allowed: AtomicBool,
    asked: AtomicU64,
    seen: AtomicU64,
}

/// What a close request of the guarded window does.
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// Closes (quit was confirmed, or the page did not answer in time).
    Close,
    /// Held: the page is asked (this ask's number).
    Ask(u64),
}

impl Guard {
    /// A close request: let through once allowed, else held and the page asked.
    pub fn request(&self) -> Decision {
        if self.allowed.load(Ordering::SeqCst) {
            return Decision::Close;
        }
        Decision::Ask(self.asked.fetch_add(1, Ordering::SeqCst) + 1)
    }

    /// The page heard ask `n` (or a later one).
    pub fn seen(&self) {
        self.seen.store(self.asked.load(Ordering::SeqCst), Ordering::SeqCst);
    }

    /// Whether ask `n` went unanswered: the page is not there to ask.
    pub fn unanswered(&self, n: u64) -> bool {
        self.seen.load(Ordering::SeqCst) < n
    }

    /// From now on the window closes.
    pub fn allow(&self) {
        self.allowed.store(true, Ordering::SeqCst);
    }

    /// Whether the window closes at its next request (the viewport goes with it then).
    pub fn closing(&self) -> bool {
        self.allowed.load(Ordering::SeqCst)
    }
}

/// Guards `window`'s close requests (the app's main window, not the Library's own window).
pub fn attach<R: Runtime>(window: &WebviewWindow<R>) {
    let w = window.clone();
    window.on_window_event(move |e| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            let guard = w.state::<Guard>();
            if let Decision::Ask(n) = guard.request() {
                api.prevent_close();
                let _ = w.eval(ASK_SCRIPT);
                let w2 = w.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(ANSWER_WITHIN).await;
                    let guard = w2.state::<Guard>();
                    if guard.unanswered(n) {
                        guard.allow();
                        let _ = w2.close();
                    }
                });
            }
        }
    });
}

/// Whether a close request of the window labelled `label` really closes it (the viewport
/// stays while the page is asked).
pub fn closes<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) -> bool {
    label != "main" || app.try_state::<Guard>().is_none_or(|g| g.closing())
}

/// The window that comes to the front when the one labelled `closing` goes: the first one ("main": the viewer,
/// or the Library with the viewers it opened), else the viewer opened last.
fn next_front(closing: &str, labels: &[String]) -> Option<String> {
    let left = || labels.iter().filter(|l| *l != closing);
    let number = |l: &str| l.strip_prefix("viewer-").and_then(|n| n.parse::<u32>().ok());
    left().find(|l| *l == "main").or_else(|| left().max_by_key(|l| number(l))).cloned()
}

/// `window` closes for good: the app's other window comes to the front, not whatever lay under it. Only when this
/// one had the focus: a window that closes in the background takes nobody's keyboard.
pub fn hand_over<R: Runtime>(window: &tauri::Window<R>) {
    if !window.is_focused().unwrap_or(false) {
        return;
    }
    let windows = window.app_handle().webview_windows();
    let labels: Vec<String> = windows.keys().cloned().collect();
    if let Some(w) = next_front(window.label(), &labels).and_then(|l| windows.get(&l)) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// The page heard the X.
#[tauri::command]
pub fn close_seen(guard: tauri::State<'_, Guard>) {
    guard.seen();
}

/// The page says quit: the main window closes now.
#[tauri::command]
pub fn close_quit<R: Runtime>(window: WebviewWindow<R>, guard: tauri::State<'_, Guard>) {
    guard.allow();
    let _ = window.close();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_x_asks_the_page_first_and_closes_once_allowed() {
        let g = Guard::default();
        assert_eq!(g.request(), Decision::Ask(1));
        assert!(!g.closing());
        g.seen();
        assert!(!g.unanswered(1), "the page heard it: the window stays");
        assert_eq!(g.request(), Decision::Ask(2));
        g.allow();
        assert!(g.closing());
        assert_eq!(g.request(), Decision::Close);
    }

    #[test]
    fn a_closed_window_hands_over_to_the_apps_other_one() {
        let l = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(next_front("viewer-2", &l(&["viewer-2", "viewer-10", "main"])).as_deref(), Some("main"));
        assert_eq!(next_front("main", &l(&["viewer-2", "main", "viewer-10"])).as_deref(), Some("viewer-10"));
        assert_eq!(next_front("main", &l(&["main"])), None);
    }

    #[test]
    fn a_page_that_does_not_answer_is_not_waited_on() {
        let g = Guard::default();
        let Decision::Ask(n) = g.request() else { panic!("asked") };
        assert!(g.unanswered(n), "no answer: the watchdog closes the window");
    }
}
