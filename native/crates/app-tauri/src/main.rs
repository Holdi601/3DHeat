//! 3DHeat as a native app: the unchanged viewer in a window of its own, with the
//! native core (`heat3d-core`) behind it.
//!
//! The viewer reaches the core through the embedded server on a loopback port
//! with a key only this window knows (`core_endpoint`): a POST of one protocol
//! frame, answered with one frame, raw bytes both ways, from the page and from
//! its workers alike. Measured against the `heat3d` URI scheme (`protocol.rs`),
//! which stays as the fallback: WebView2 hands a custom scheme's answer over in
//! pieces, at about 0.1 GB/s, the loopback port at many times that.
//!
//! Files the viewer picks or drops stay `File`s in the page, so every feature
//! works as in the browser; on Windows the page also hands them to the core
//! (`files.rs`), which then reads them in place.
//!
//! The app embeds the 3DHeat server (`heat3d-server`), the same one that runs
//! headless as `3dheat serve`: the multiplayer session server with the core's
//! data API.
//!   3dheat-app serve [OPTIONS]    headless, no window: the server alone
//!   3dheat-app --host [OPTIONS]   the window, and a session hosted beside it, on the
//!                             same core (what the window loaded, the session serves)
//!   3dheat-app --library          the Library's own window (its own start-menu entry);
//!                             items open from it in viewer windows of their own
//!   3dheat-app --library-intake   no window: new replays converted by each game's rule (the Watcher starts it);
//!   3dheat-app problem-report     no window: the ZIP for a report, when 3DHeat does not
//!                             start (`report_kit.rs`)
//! The options are `3dheat serve`'s (`3dheat --help`).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[path = "../../say.rs"]
#[macro_use]
mod say;

mod ai;
mod applog;
mod close_guard;
mod crash;
mod files;
mod frame_channel;
mod hosting;
mod ipc_stats;
mod levels;
mod memory;
mod protocol;
mod report_kit;
mod wincrash;
mod requirements;
mod shared;
mod ui_watch;
mod update;
mod video;
mod viewport;
mod web_cache;
mod window_layer;
mod window_rights;
mod workspace;

use std::sync::Arc;

use heat3d_core::service::Core;
use tauri::Manager;

/// Where the window's own requests go, and the key that makes them the owner's.
#[derive(Clone, serde::Serialize)]
struct Endpoint {
    url: String,
    key: String,
    /// The number of the page load that asked (`Pages`), for its requests to the core.
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<u64>,
}

/// A folder picker (the Library's, the levels folder's: `title` in the page's language): a folder's path, or none when cancelled.
#[tauri::command]
async fn pick_folder(title: Option<String>) -> Option<String> {
    let title = title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Add a folder to the 3DHeat Library".into());
    tauri::async_runtime::spawn_blocking(move || rfd::FileDialog::new().set_title(title).pick_folder())
        .await
        .ok()
        .flatten()
        .map(|p| p.to_string_lossy().into_owned())
}

/// Where a viewer window loads from, and the core it hands its files to.
struct ViewerBase {
    url: Option<String>,
    /// The window's origin: its loopback server's, or the app's own scheme's when the viewer is not
    /// beside the app (a build run from its folder, which embeds the viewer).
    page: String,
    core: Arc<Core>,
}

/// The origin of a window that loads the viewer the app embeds (`WebviewUrl::App`).
fn embedded_origin() -> String {
    if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.to_string()
}

/// The window's origin, from the address its loopback server serves it on (none: the embedded viewer).
fn page_origin(served: Option<&str>) -> String {
    served.map(|u| u.trim_end_matches('/').to_string()).unwrap_or_else(embedded_origin)
}

/// "Host a session" in the session panel, and the main window's own join at start: the
/// session the app hosts (`hosting.rs`), started when it is not running, once it runs. Answers
/// the address and the host's token as JSON (`{"url","token","note"}`); says why when it cannot
/// start (every port taken, say) instead of ending the app.
#[tauri::command]
async fn host_session(hosting: tauri::State<'_, Arc<hosting::Hosting>>) -> Result<String, String> {
    let h = hosting.inner().clone();
    h.start();
    let st = h.ready().await?;
    Ok(serde_json::json!({ "url": st.url, "token": st.token, "note": st.note }).to_string())
}

/// The session the app hosts: phase, address, the host's token once it runs, notes and settings.
#[tauri::command]
fn host_status(window: tauri::Window, hosting: tauri::State<'_, Arc<hosting::Hosting>>) -> hosting::Status {
    hosting.status(window.label() == "main")
}

/// `host_status`, once something changed after `gen` (at most 25 s later): the page waits here, never polls.
#[tauri::command]
async fn host_wait(window: tauri::Window, hosting: tauri::State<'_, Arc<hosting::Hosting>>, gen: u64) -> Result<hosting::Status, String> {
    let h = hosting.inner().clone();
    h.wait(gen, std::time::Duration::from_secs(25)).await;
    Ok(h.status(window.label() == "main"))
}

/// Stop hosting: the session server ends.
#[tauri::command]
fn host_stop(hosting: tauri::State<'_, Arc<hosting::Hosting>>) {
    // Stopped by the host: the session ends for good, nothing is taken up again at the next start.
    hosting.end();
}

/// "Host a session when the app starts", and that the network was opened once (Windows asked then).
#[tauri::command]
fn host_settings(window: tauri::Window, hosting: tauri::State<'_, Arc<hosting::Hosting>>, autostart: Option<bool>, network_asked: Option<bool>, resume: Option<bool>) -> Result<hosting::Status, String> {
    hosting.set_settings(autostart, network_asked, resume)?;
    Ok(hosting.status(window.label() == "main"))
}

/// The bridges into other people's sessions, by the address joined (`session_bridge`).
static BRIDGES: std::sync::Mutex<Vec<(String, heat3d_session::bridge::Bridge)>> = std::sync::Mutex::new(Vec::new());

/// Joining a session someone else hosts, from the session panel: the window cannot talk to that
/// server itself (another origin; a self-signed certificate its WebView refuses), so a bridge on
/// this machine's loopback speaks for it (`heat3d_session::bridge`). `fingerprint`: the one the
/// invite link carries (`&fp=`); only that certificate is let through, and nobody is asked.
/// Answers the address the window joins, the server certificate's fingerprint and whether it was
/// the link's, as JSON (`{"url","fingerprint","pinned"}`).
#[tauri::command]
async fn session_bridge(base: tauri::State<'_, ViewerBase>, url: String, fingerprint: Option<String>) -> Result<String, String> {
    let page = base.page.clone();
    let key = heat3d_session::bridge::Remote::parse(&url)?.origin();
    let want = fingerprint.as_deref().and_then(heat3d_session::bridge::normal_fingerprint);
    let known = BRIDGES.lock().unwrap().iter().find(|(k, b)| *k == key && (want.is_none() || b.fingerprint == want)).map(|(_, b)| b.clone());
    let b = match known {
        Some(b) => b,
        None => {
            let b = heat3d_session::bridge::start(&url, &page, fingerprint.as_deref()).await?;
            let mut all = BRIDGES.lock().unwrap();
            all.retain(|(k, _)| *k != key);
            all.push((key, b.clone()));
            b
        }
    };
    Ok(serde_json::json!({ "url": format!("http://{}", b.local), "fingerprint": b.fingerprint, "pinned": want.is_some() && b.fingerprint == want }).to_string())
}

/// `--allow-origin` for this app's window (`page_origin`): the window joins the session the app
/// hosts - as its host, to share what it draws (heat from tiles: the pyramid's key) - which a
/// session lets in only from its own origin otherwise.
fn window_origin(page: &str) -> Vec<String> {
    vec!["--allow-origin".to_string(), page.to_string()]
}

/// A viewer window of its own, for items the Library's window opens
/// (`?libraryOpen=<ids>[&how=mass|session]`; nothing else is let through).
#[tauri::command]
async fn open_viewer(app: tauri::AppHandle, base: tauri::State<'_, ViewerBase>, query: String) -> Result<(), String> {
    let ok = query.strip_prefix("?libraryOpen=").is_some_and(|rest| {
        let (ids, how) = rest.split_once("&how=").unwrap_or((rest, "view"));
        !ids.is_empty() && ids.chars().all(|c| c.is_ascii_digit() || c == ',') && matches!(how, "view" | "mass" | "session")
    });
    if !ok {
        return Err("not a Library address".into());
    }
    let url = match &base.url {
        Some(u) => tauri::WebviewUrl::External(format!("{u}{query}").parse().map_err(|e| format!("{e}"))?),
        None => tauri::WebviewUrl::App(format!("index.html{query}").into()),
    };
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    let label = format!("viewer-{}", NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let window = window_layer::options(tauri::WebviewWindowBuilder::new(&app, label, url))
        .title("3DHeat")
        .inner_size(1600.0, 1000.0)
        .min_inner_size(900.0, 600.0)
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| e.to_string())?;
    files::attach(&window, base.core.clone());
    crash::attach(&window);
    #[cfg(windows)]
    shared::sink::attach(&window, &base.core);
    window_layer::attach(&window);
    Ok(())
}

/// Each window's page load now: the name it gave itself, and its number in the core (`Core::page_opened`).
#[derive(Default)]
pub(crate) struct Pages(std::sync::Mutex<std::collections::HashMap<String, (String, u64)>>);

impl Pages {
    /// The number of the window's page load `load`: a new load ends the one before it, whose data nobody can ask for.
    fn of(&self, core: &Core, label: &str, load: String) -> u64 {
        let mut all = self.0.lock().unwrap();
        if let Some((l, page)) = all.get(label) {
            if *l == load {
                return *page;
            }
        }
        let page = core.page_opened();
        let before = all.insert(label.to_owned(), (load, page));
        drop(all);
        if let Some((_, before)) = before {
            core.page_gone(before);
        }
        page
    }

    fn closed(&self, core: &Core, label: &str) {
        let page = self.0.lock().unwrap().remove(label);
        if let Some((_, page)) = page {
            core.page_gone(page);
        }
    }
}

/// The window was closed: what its page held in the core goes with it.
pub(crate) fn window_gone(window: &tauri::Window) {
    if let (Some(pages), Some(base)) = (window.try_state::<Pages>(), window.try_state::<ViewerBase>()) {
        pages.closed(&base.core, window.label());
    }
}

/// `page`: this page load's own name (`pageLoad.ts`).
#[tauri::command]
fn core_endpoint(window: tauri::WebviewWindow, endpoint: tauri::State<'_, Option<Endpoint>>, pages: tauri::State<'_, Pages>, base: tauri::State<'_, ViewerBase>, page: Option<String>) -> Option<Endpoint> {
    let mut e = endpoint.inner().clone()?;
    e.page = page.map(|load| pages.of(&base.core, window.label(), load));
    Some(e)
}

pub(crate) fn random_key() -> String {
    let mut b = [0u8; 24];
    getrandom::fill(&mut b).expect("the system's random source");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let web_beside_exe = || {
        let d = std::env::current_exe().ok()?.parent()?.join("web");
        d.join("index.html").is_file().then_some(d)
    };
    if args.first().map(String::as_str) == Some("gateway") {
        // The session server's gateway, started locked down by `serve` or `--host`.
        tokio_runtime().block_on(heat3d_server::cli::gateway());
    }
    if args.first().map(String::as_str) == Some("serve") {
        let rt = tokio_runtime();
        rt.block_on(heat3d_server::cli::serve(args[1..].to_vec(), Arc::new(Core::new()), web_beside_exe()));
        return;
    }
    if args.first().map(String::as_str) == Some("--check-requirements") {
        // The installer's check, before any window (installer/hooks.nsh).
        std::process::exit(requirements::cli(&args));
    }
    if args.first().map(String::as_str) == Some("--library-intake") {
        // The Watcher's companion: it ends when the Watcher does (its input closes).
        if let Err(e) = heat3d_library::intake::companion(&heat3d_library::data_dir(), args.iter().any(|a| a == "--once")) {
            eprintln!("3dheat-app --library-intake: {e:#}");
            std::process::exit(1);
        }
        return;
    }
    if args.first().map(String::as_str) == Some("problem-report") {
        std::process::exit(report_kit::cli(&args));
    }
    let host_args: Option<Vec<String>> = args.iter().position(|a| a == "--host").map(|i| args[i + 1..].to_vec());
    let library_window = args.iter().any(|a| a == "--library");

    // What the app says, into a file (applog.rs): first, so nothing is missed.
    applog::start();
    // Crash reports (crash.rs): panics written down, and a run that ended without closing found.
    crash::install_panic_hook();
    crash::install_error_hook();
    crash::start_run();
    report_kit::offer_after_failed_starts();
    window_layer::prepare();
    let core = Arc::new(Core::new());
    // A search of a whole load gives way to a game.
    core.searches.wait_while(|| heat3d_library::sys::a_game_runs(&heat3d_library::data_dir()));
    let scheme_core = core.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::State::default())
        .manage(viewport::Viewports::default())
        .manage(Pages::default())
        .invoke_handler(ipc_stats::counted(tauri::generate_handler![
            core_endpoint,
            ai::ai_here,
            ai::ai_key_keep,
            ai::ai_key_forget,
            ai::ai_send,
            ai::ai_stop,
            close_guard::close_seen,
            close_guard::close_quit,
            memory::host_memory,
            shared::shared_echo,
            requirements::requirements,
            requirements::open_fix,
            update::update_status,
            update::update_check,
            update::update_now,
            update::update_settings,
            pick_folder,
            levels::levels_status,
            levels::levels_choose,
            open_viewer,
            host_session,
            host_status,
            host_wait,
            host_stop,
            host_settings,
            session_bridge,
            viewport::viewport_start,
            viewport::viewport_stop,
            viewport::viewport_frame,
            viewport::viewport_channel,
            viewport::viewport_sync,
            viewport::viewport_show,
            viewport::viewport_dataset,
            viewport::viewport_chunk,
            viewport::viewport_column,
            viewport::viewport_rows,
            viewport::viewport_level,
            viewport::viewport_upload,
            viewport::viewport_upload_done,
            viewport::viewport_hide,
            viewport::viewport_budget,
            viewport::viewport_capture,
            video::video_labels,
            video::video_shown,
            viewport::viewport_read_heat,
            viewport::viewport_probe,
            viewport::viewport_snapshot,
            viewport::viewport_test_lose,
            viewport::viewport_mesh,
            viewport::viewport_glyphs,
            viewport::viewport_tracks,
            viewport::viewport_globe,
            viewport::viewport_core_tracks,
            viewport::viewport_core_rows,
            viewport::viewport_heat_tiles,
            viewport::viewport_times,
            crash::crash_list,
            crash::crash_save,
            crash::crash_update,
            crash::crash_folder,
            report_kit::report_parts,
            report_kit::report_dumps,
            report_kit::report_dump,
            report_kit::reports_read,
            report_kit::reports_write,
            report_kit::reports_zip_add,
            report_kit::reports_zip_read,
            report_kit::reports_zip_keep,
            workspace::workspace_files_keep
        ]))
        .register_asynchronous_uri_scheme_protocol("heat3d", move |_ctx, request, responder| {
            let core = scheme_core.clone();
            // Off the event loop: a load takes seconds, and the window keeps drawing meanwhile.
            std::thread::spawn(move || responder.respond(protocol::answer(&core, request)));
        })
        .setup(move |app| {
            // The viewer as the app bundles it, which the servers hand out; else the `dist` folder beside the
            // program (a copy of the app with the session server's layout: 3dheat-app.exe, 3dheat.exe, dist).
            let beside_dist = || std::env::current_exe().ok()?.parent().map(|d| d.join("dist")).filter(|d| d.join("index.html").is_file());
            let web = app.path().resource_dir().ok().map(|d| d.join("web")).filter(|d| d.join("index.html").is_file()).or_else(beside_dist);
            // The window's own server: loopback only, the owner by a key only this
            // window is told. The window loads the viewer from it too (`spawn_local`).
            let key = random_key();
            // The Library's catalogue, on this machine only (docs/library.md): scanning,
            // thumbnails and conversions run in its own threads, off the window's.
            let library = heat3d_library::Library::start(&heat3d_library::data_dir()).map_err(|e| crash::native_error("error", "app: the Library did not start", &format!("{e:#}"))).ok();
            // What converters write (the library's and the extractors' own `converted` folders) is listed by itself.
            if let Some(l) = &library {
                l.start_listing_converted();
                // New replays, by each game's rule; and where the Watcher finds this app.
                heat3d_library::intake::start(l);
                let _ = heat3d_library::intake::announce(&l.data_dir, env!("CARGO_PKG_VERSION"));
            }
            // The levels folder the window's maps and unit models come from (`levels.rs`): the user's pick.
            let levels = heat3d_server::levels::Levels::for_window(library.clone());
            app.manage(levels.clone());
            // The same port as last time where it is free: the page's origin, and the settings it saved, stay.
            let keep_port = heat3d_library::data_dir().join(if library_window { "window-port-library.txt" } else { "window-port.txt" });
            let addr = tauri::async_runtime::block_on(heat3d_server::spawn_local_levels(core.clone(), web.clone(), key.clone(), library, levels, Some(keep_port)))
                .map_err(|e| crash::native_error("error", "app: the window's core server did not start (the heat3d scheme is used)", &format!("{e:#}")))
                .ok();
            app.manage(addr.map(|a| Endpoint { url: format!("http://{a}/v1"), key, page: None }));
            let served = match (addr, &web) {
                (Some(a), Some(_)) => Some(format!("http://{a}/")),
                _ => None,
            };
            // The window's origin in every layout: the session it hosts (and every bridge) lets it in.
            let page = page_origin(served.as_deref());
            // The app's commands answer that page only, no other of this computer's (window_rights.rs).
            if served.is_some() {
                app.add_capability(window_rights::for_page(&page))?;
            }
            app.manage(ViewerBase { url: served.clone(), page: page.clone(), core: core.clone() });
            // The session this app hosts (hosting.rs): started by itself a moment after the
            // window, unless switched off, or this is the Library's window, or `--host` hosts one.
            let hosting = hosting::Hosting::new(core.clone(), web.clone(), page.clone(), app.path().app_config_dir().ok());
            if !library_window && host_args.is_none() && hosting.settings().autostart {
                let h = hosting.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(hosting::START_DELAY).await;
                    h.start();
                });
            }
            app.manage(hosting);
            let query = if library_window { "?library" } else { "" };
            let url = match &served {
                Some(u) => tauri::WebviewUrl::External(format!("{u}{query}").parse().expect("a loopback URL")),
                None => tauri::WebviewUrl::App(format!("index.html{query}").into()),
            };
            // Another build opened the window last: its viewer may still sit in the web engine's cache
            // (`web_cache.rs`), so the window starts blank, the cache is emptied, then the viewer loads.
            let (marker, build) = (web_cache::marker(), web.as_deref().map(heat3d_session::web::build_id).unwrap_or_default());
            let reopen = match &url {
                tauri::WebviewUrl::External(u) if cfg!(windows) && web_cache::changed(&marker, &build) => Some(u.clone()),
                _ => None,
            };
            let first = match reopen {
                Some(_) => tauri::WebviewUrl::External("about:blank".parse().expect("a URL")),
                None => url,
            };
            let build_window = || window_layer::options(tauri::WebviewWindowBuilder::new(app, "main", first.clone()))
                .title(if library_window { "3DHeat Library" } else { "3DHeat" })
                .inner_size(1600.0, 1000.0)
                .min_inner_size(900.0, 600.0)
                // HTML drag and drop, as in a browser: the viewer takes the dropped files itself.
                .disable_drag_drop_handler()
                // Automated checks while a game runs: no window shown, no focus taken (HEAT3D_HIDDEN_WINDOW=1).
                .visible(std::env::var_os("HEAT3D_HIDDEN_WINDOW").is_none())
                .focused(std::env::var_os("HEAT3D_HIDDEN_WINDOW").is_none())
                .build();
            // Started again after a crash, the last run's web engine may still be going: up to 15 s.
            let window = crash::while_busy(build_window, 30, std::time::Duration::from_millis(500))?;
            #[cfg(windows)]
            if let Some(u) = reopen {
                web_cache::clear_then_open(&window, u, marker, build);
            }
            #[cfg(not(windows))]
            let _ = (reopen, marker, build);
            // The X asks the page first: the Library over the viewer closes, a session with people or data asks (close_guard.rs).
            if !library_window {
                app.manage(close_guard::Guard::default());
                close_guard::attach(&window);
            }
            files::attach(&window, core.clone());
            // A page whose renderer ended or that stopped answering is reported and loaded again (crash.rs).
            crash::attach(&window);
            // Session members whose device cannot draw the data get their view as video, drawn by
            // this window's native viewport (Stage 8; offers are refused while it is off).
            heat3d_video::host().set_source(Some(Arc::new(video::AppVideo { app: app.handle().clone() })));
            // Columns and chunks into the page with no copy on the way (Windows).
            #[cfg(windows)]
            shared::sink::attach(&window, &core);
            window_layer::attach(&window);
            if let Some(mut rest) = host_args.clone() {
                // A session hosted beside the window, on the same core; the window may join it.
                rest.extend(window_origin(&page));
                let (core, web) = (core.clone(), web.clone());
                tauri::async_runtime::spawn(heat3d_server::cli::serve(rest, core, web));
            }
            // Asks GitHub for a newer release; updates only when asked to (update.rs).
            update::start(app.handle().clone());
            // What holds the window's UI thread, for probes (HEAT3D_UI_WATCH=1).
            ui_watch::start(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| report_kit::start_failed(&e.to_string()))
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // The session ends with the app: the router's forward and the way in from the internet are closed first.
                if let Some(h) = app.try_state::<Arc<hosting::Hosting>>() {
                    let h = h.inner().clone();
                    tauri::async_runtime::block_on(h.stop_and_wait(std::time::Duration::from_secs(4)));
                }
                update::on_exit(app);
                crash::end_run();
            }
        });
}

fn tokio_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("a Tokio runtime")
}

#[cfg(test)]
mod page_tests {
    use super::{Core, Pages};

    // A reload (or a page whose renderer died) and a closed window left their whole load in the core until the app ended.
    #[test]
    fn a_new_page_load_ends_the_one_before_it_in_its_window_only() {
        let (core, pages) = (Core::new(), Pages::default());
        let first = pages.of(&core, "main", "a".into());
        assert_eq!(pages.of(&core, "main", "a".into()), first, "the same page asking twice");
        let other = pages.of(&core, "viewer-1", "b".into());
        let second = pages.of(&core, "main", "c".into());
        assert!(first != second && other != first && other != second);
        assert!(!core.page_known(first));
        assert!(core.page_known(second) && core.page_known(other));
        pages.closed(&core, "viewer-1");
        assert!(!core.page_known(other) && core.page_known(second));
    }
}
