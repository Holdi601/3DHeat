//! Failures worth a report, not only a log line (FB12-R stability), and helper threads that
//! never leave anything waiting.
//!
//! - `report_error` / `report_gpu`: an error that is not a panic (a chunk that did not upload, a
//!   level that did not build, a GPU validation error) said in the log (`note`) AND handed to the
//!   hook the app installs (`set_error_hook`: `app-tauri/src/crash.rs` writes it as a report,
//!   scrubbed, the same problem once a run). Until the hook is set, the first `QUEUE_MAX` wait.
//! - `guard_panic`: a piece of a helper thread's work run so that a panic in it ends only that
//!   piece (the app's panic hook has written the crash report by then; said in the log here).
//! - `Finally`: what a helper thread must do however it ends (a flag cleared, a "done" sent):
//!   run on drop, which also happens while a panic unwinds.

use std::sync::Arc;

/// `(kind, context, message)`: kind is `error`, `gpu` or `memory`.
pub type ErrorHook = Arc<dyn Fn(&str, &str, &str) + Send + Sync>;

static HOOK: parking_lot::Mutex<Option<ErrorHook>> = parking_lot::Mutex::new(None);
static QUEUE: parking_lot::Mutex<Vec<(String, String, String)>> = parking_lot::Mutex::new(Vec::new());
/// Reports kept until the app's hook is set; the rest are only in the log.
pub const QUEUE_MAX: usize = 16;

/// The app's hook for errors worth a report; those said before it was set are handed over now.
pub fn set_error_hook(hook: ErrorHook) {
    *HOOK.lock() = Some(hook.clone());
    let waiting = std::mem::take(&mut *QUEUE.lock());
    for (k, c, m) in waiting {
        hook(&k, &c, &m);
    }
}

/// No hook any more (tests).
pub fn clear_error_hook() {
    *HOOK.lock() = None;
    QUEUE.lock().clear();
}

fn hand(kind: &str, context: &str, message: &str) {
    // Out of the lock: a hook that says something itself must not wait on it.
    let hook = HOOK.lock().clone();
    match hook {
        Some(h) => h(kind, context, message),
        None => {
            let mut q = QUEUE.lock();
            if q.len() < QUEUE_MAX {
                q.push((kind.to_owned(), context.to_owned(), message.to_owned()));
            }
        }
    }
}

/// An error worth a report: `context` says what was being done ("viewport: a chunk did not
/// upload"), the same words each time (the report's fingerprint); `message` is the error itself.
pub fn report_error(context: &str, message: &str) {
    crate::note(&format!("{context}: {message}"));
    hand("error", context, message);
}

/// A GPU error worth a report (a validation error, a pipeline that failed).
pub fn report_gpu(context: &str, message: &str) {
    crate::note(&format!("{context}: {message}"));
    hand("gpu", context, message);
}

/// Memory the card or the system refused (a buffer that could not be made).
pub fn report_memory(context: &str, message: &str) {
    crate::note(&format!("{context}: {message}"));
    hand("memory", context, message);
}

/// The text of a panic's payload.
pub fn panic_text(p: &(dyn std::any::Any + Send)) -> String {
    p.downcast_ref::<&str>().map(|s| (*s).to_owned()).or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_else(|| "unknown".to_owned())
}

/// Runs `f`; a panic in it is said and ends only it (None). The panic hook has made its report.
pub fn guard_panic<T>(what: &str, f: impl FnOnce() -> T) -> Option<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(v) => Some(v),
        Err(p) => {
            crate::note(&format!("{what}: panicked ({}); the thread goes on", panic_text(p.as_ref())));
            None
        }
    }
}

/// Runs its closure when dropped: at the end of a scope, and while a panic unwinds through it.
pub struct Finally<F: FnOnce()>(Option<F>);

impl<F: FnOnce()> Finally<F> {
    pub fn new(f: F) -> Self {
        Self(Some(f))
    }
}

impl<F: FnOnce()> Drop for Finally<F> {
    fn drop(&mut self) {
        if let Some(f) = self.0.take() {
            f();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    fn quiet<T>(f: impl FnOnce() -> T) -> T {
        // The default hook prints every panic; these are on purpose.
        let prev = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let out = f();
        std::panic::set_hook(prev);
        out
    }

    // A helper thread's flag (the column fetch's `fetching`) is cleared however the thread ends.
    #[test]
    fn finally_runs_when_a_thread_panics() {
        let flag = Arc::new(AtomicBool::new(true));
        let f2 = flag.clone();
        let joined = quiet(|| {
            std::thread::spawn(move || {
                let _clear = Finally::new(move || f2.store(false, Ordering::SeqCst));
                panic!("a column that does not upload");
            })
            .join()
        });
        assert!(joined.is_err());
        assert!(!flag.load(Ordering::SeqCst), "the flag stayed set after the panic");
    }

    // The core rows thread's "done" goes out even when its work panics: the page counts it (`rowsTaken`).
    #[test]
    fn done_is_sent_when_the_work_panics() {
        let (tx, rx) = std::sync::mpsc::channel::<&'static str>();
        quiet(|| {
            let _ = std::thread::spawn(move || {
                let _done = Finally::new(move || {
                    let _ = tx.send("done");
                });
                panic!("core rows");
            })
            .join();
        });
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(2)), Ok("done"));
    }

    // The level thread lives on past a part whose build panics; the next part still builds.
    #[test]
    fn guard_panic_ends_only_the_piece() {
        let built = AtomicUsize::new(0);
        quiet(|| {
            for i in 0..3 {
                let r = guard_panic("test: level", || {
                    if i == 1 {
                        panic!("a level that does not build");
                    }
                    built.fetch_add(1, Ordering::SeqCst);
                    i
                });
                assert_eq!(r.is_some(), i != 1);
            }
        });
        assert_eq!(built.load(Ordering::SeqCst), 2);
    }

    // Errors said before the app set its hook are handed over then; later ones go straight to it.
    #[test]
    fn errors_wait_for_the_hook() {
        clear_error_hook();
        for i in 0..(QUEUE_MAX + 4) {
            report_error("test: a chunk did not upload", &format!("chunk {i}"));
        }
        report_gpu("test: a GPU error", "validation");
        let got: Arc<parking_lot::Mutex<Vec<(String, String, String)>>> = Arc::default();
        let g2 = got.clone();
        set_error_hook(Arc::new(move |k, c, m| g2.lock().push((k.to_owned(), c.to_owned(), m.to_owned()))));
        assert_eq!(got.lock().len(), QUEUE_MAX, "the queue holds QUEUE_MAX");
        assert_eq!(got.lock()[0], ("error".to_owned(), "test: a chunk did not upload".to_owned(), "chunk 0".to_owned()));
        report_gpu("test: a GPU error", "validation");
        assert_eq!(got.lock().last().unwrap().0, "gpu");
        assert_eq!(got.lock().len(), QUEUE_MAX + 1);
        clear_error_hook();
    }
}
