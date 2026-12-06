//! What holds the window's UI thread, for probes (`HEAT3D_UI_WATCH=1`): a task posted to it every
//! few milliseconds, its wait until it ran kept when long (the thread busy), and the commands that
//! ran on it long or carried large bodies. `viewport_times` hands both over ("ui") beside the
//! packets' way to the viewport, so a packet held on the way can be set beside what held it.
//! Off unless asked for.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use heat3d_viewport::wall_ms;
use tauri::{AppHandle, Runtime};

static ON: AtomicBool = AtomicBool::new(false);
/// Waits of the posted task over `LAG_MS`: when posted (wall ms), how long until it ran.
static LAGS: Mutex<Vec<(f64, f64)>> = Mutex::new(Vec::new());
/// Commands that ran on the UI thread `CMD_MS` or longer or carried `CMD_BYTES` or more: when, which, ms, bytes.
static CMDS: Mutex<Vec<(f64, String, f64, u64)>> = Mutex::new(Vec::new());
const LAG_MS: f64 = 4.0;
const CMD_MS: f64 = 1.0;
const CMD_BYTES: u64 = 64 * 1024;
const KEEP: usize = 20_000;

pub fn on() -> bool {
    ON.load(Ordering::Relaxed)
}

/// Starts the watch when `HEAT3D_UI_WATCH` is set.
pub fn start<R: Runtime>(app: AppHandle<R>) {
    if std::env::var_os("HEAT3D_UI_WATCH").is_none() {
        return;
    }
    ON.store(true, Ordering::Relaxed);
    std::thread::Builder::new()
        .name("ui watch".into())
        .spawn(move || loop {
            let (tx, rx) = std::sync::mpsc::channel();
            let posted = wall_ms();
            if app.run_on_main_thread(move || {
                let _ = tx.send(wall_ms());
            }).is_err() {
                return;
            }
            let ran = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_else(|_| wall_ms());
            let lag = ran - posted;
            if lag > LAG_MS {
                let mut l = LAGS.lock().unwrap();
                if l.len() < KEEP {
                    l.push((posted, lag));
                }
            }
            std::thread::sleep(Duration::from_millis(2));
        })
        .expect("the UI watch's thread");
}

/// A command the UI thread ran: kept when long or large.
pub fn command(name: &str, started: f64, bytes: u64) {
    let ms = wall_ms() - started;
    if ms >= CMD_MS || bytes >= CMD_BYTES {
        let mut c = CMDS.lock().unwrap();
        if c.len() < KEEP {
            c.push((started, name.to_owned(), ms, bytes));
        }
    }
}

/// Both lists since the last call, as JSON (`{"lags":[[t,ms]],"cmds":[[t,"name",ms,bytes]]}`).
pub fn take_json() -> String {
    let lags = std::mem::take(&mut *LAGS.lock().unwrap());
    let cmds = std::mem::take(&mut *CMDS.lock().unwrap());
    let lags: Vec<String> = lags.iter().map(|(t, ms)| format!("[{t:.3},{ms:.3}]")).collect();
    let cmds: Vec<String> = cmds.iter().map(|(t, n, ms, b)| format!("[{t:.3},{n:?},{ms:.3},{b}]")).collect();
    format!("{{\"on\":{},\"lags\":[{}],\"cmds\":[{}]}}", on(), lags.join(","), cmds.join(","))
}
