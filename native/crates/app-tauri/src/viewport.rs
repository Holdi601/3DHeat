//! The native viewport (Stage 5, preview) in a viewer window: `heat3d-viewport`
//! draws into the window itself, below its page, which turns transparent while
//! the viewport runs (`window_layer.rs` has the layering per platform).
//!
//! The page asks for it (Settings > Native viewport (preview)), and then sends
//! each frame to `viewport_frame`; the camera, the plan, the filters and the
//! time window ride in that packet (`src/render/native/framePacket.ts`). Input
//! stays with the page: it sees every click, keeps its panels' hit areas and
//! moves the camera that the packets carry.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;

use heat3d_viewport::{packet, Msg, Viewport};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Manager, WebviewWindow};

/// The running viewports, by window label; and the page load each was started for.
#[derive(Default)]
pub struct Viewports(pub(crate) Mutex<HashMap<String, Viewport>>, pub(crate) Mutex<HashMap<String, String>>);

/// Whether a running viewport may serve a start: not when it is lost, nor when another page load
/// (a reload, a page restored after its renderer died) asks - the old load's state (hidden, a
/// surface gone bad) would stay with it, frozen until the app was restarted (FB12-R1).
pub(crate) fn reusable(lost: bool, started_for: Option<&str>, page: Option<&str>) -> bool {
    !lost && (page.is_none() || started_for == page)
}

fn with<R>(window: &WebviewWindow, f: impl FnOnce(&Viewport) -> R) -> Option<R> {
    let all = window.state::<Viewports>();
    let map = all.0.lock().unwrap();
    map.get(window.label()).map(f)
}

/// A command's raw body. After one failed request (a page being left ends those under way) Tauri's own script in
/// the page sends every later command as a text message, and there a raw body is a JSON list of its bytes: read
/// as no bytes at all, every level, mesh and frame after it would be lost for as long as that page lives.
pub(crate) fn raw_body(body: &InvokeBody) -> Cow<'_, [u8]> {
    match body {
        InvokeBody::Raw(b) => Cow::Borrowed(b),
        InvokeBody::Json(serde_json::Value::Array(a)) => {
            let bytes: Option<Vec<u8>> = a.iter().map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok())).collect();
            Cow::Owned(bytes.unwrap_or_default())
        }
        InvokeBody::Json(_) => Cow::Borrowed(&[]),
    }
}

fn raw<'a>(request: &'a Request<'_>) -> Cow<'a, [u8]> {
    raw_body(request.body())
}

/// One frame's bytes to the viewport, and what the page is answered. A frame that came without its packet (a page
/// being left: its requests are cut off) is not handed on; a page still there is asked for all of it again.
pub(crate) fn frame(v: &Viewport, bytes: Vec<u8>, took: f64, via: u8) -> String {
    if !packet::is_packet(&bytes) {
        heat3d_viewport::note(&format!("viewport: a frame came without its packet ({} bytes), as when a page is left; asked for again", bytes.len()));
        return packet::AGAIN.to_owned();
    }
    v.send(Msg::Packet { bytes, took, via });
    frame_answer(v)
}

/// Starts the viewport in this window; the adapter and backend it got, or why it could not.
#[tauri::command]
pub async fn viewport_start(window: WebviewWindow, page: Option<String>) -> Result<String, String> {
    match take_stale(&window, page.as_deref()) {
        Ok(info) => return Ok(info),
        Err(Some(old)) => {
            heat3d_viewport::note("viewport: started again for a new page load or after a loss");
            // Its end waits on the thread (bounded): off this task's thread.
            let _ = tauri::async_runtime::spawn_blocking(move || drop(old)).await;
        }
        Err(None) => {}
    }
    #[cfg(not(target_os = "linux"))]
    let (make, size) = {
        let size = window.inner_size().map_err(|e| e.to_string())?;
        let target = window.as_ref().window();
        let make: heat3d_viewport::viewport::MakeSurface =
            Box::new(move |instance: &heat3d_viewport::wgpu::Instance| instance.create_surface(target.clone()).map_err(|e| anyhow::anyhow!("{e}")));
        (make, (size.width, size.height))
    };
    // Wayland: wgpu draws into a subsurface of its own below the page's surface
    // (`window_layer::linux`); drawn into the window's own surface it would cover the page.
    #[cfg(target_os = "linux")]
    let (make, size) = linux_surface(&window).await?;
    let started = tauri::async_runtime::spawn_blocking(move || Viewport::start(make, size)).await.map_err(|e| e.to_string()).and_then(|r| r.map_err(|e| format!("{e:#}")));
    #[cfg(target_os = "linux")]
    if started.is_err() {
        let w = window.as_ref().window();
        let _ = window.run_on_main_thread(move || crate::window_layer::linux::stop(&w));
    }
    let vp = started?;
    let info = vp.info.clone();
    // The page shows the viewport through itself from here on.
    window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0))).map_err(|e| e.to_string())?;
    window.state::<Viewports>().0.lock().unwrap().insert(window.label().to_owned(), vp);
    if let Some(p) = page {
        window.state::<Viewports>().1.lock().unwrap().insert(window.label().to_owned(), p);
    }
    Ok(info)
}

/// The running viewport's info when it may serve this start (`reusable`); else the one to let go, if any.
fn take_stale(window: &WebviewWindow, page: Option<&str>) -> Result<String, Option<Viewport>> {
    let all = window.state::<Viewports>();
    let mut map = all.0.lock().unwrap();
    let mut pages = all.1.lock().unwrap();
    let label = window.label();
    let Some(v) = map.get(label) else { return Err(None) };
    if reusable(v.is_lost(), pages.get(label).map(String::as_str), page) {
        return Ok(v.info.clone());
    }
    pages.remove(label);
    Err(map.remove(label))
}

/// Stops it: the page draws again (and turns opaque).
#[tauri::command]
pub fn viewport_stop(window: WebviewWindow) {
    let vp = window.state::<Viewports>().0.lock().unwrap().remove(window.label());
    window.state::<Viewports>().1.lock().unwrap().remove(window.label());
    // Bounded (`Viewport`'s drop): a thread stuck in the driver never holds this thread for good.
    drop(vp);
    // The subsurface goes once its wgpu surface has.
    #[cfg(target_os = "linux")]
    {
        let w = window.as_ref().window();
        let _ = window.run_on_main_thread(move || crate::window_layer::linux::stop(&w));
    }
    let _ = window.set_background_color(None);
}

/// The viewport's subsurface below the page (made on the main thread, where GTK lives), and the
/// wgpu surface on it from the raw Wayland handles; the size in pixels.
#[cfg(target_os = "linux")]
async fn linux_surface(window: &WebviewWindow) -> Result<(heat3d_viewport::viewport::MakeSurface, (u32, u32)), String> {
    use heat3d_viewport::wgpu::rwh::{RawDisplayHandle, RawWindowHandle, WaylandDisplayHandle, WaylandWindowHandle};
    let (tx, rx) = std::sync::mpsc::channel();
    let w = window.as_ref().window();
    window.run_on_main_thread(move || drop(tx.send(crate::window_layer::linux::start(&w)))).map_err(|e| e.to_string())?;
    let got = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(10))).await.map_err(|e| e.to_string())?;
    let (display, surface, size) = got.map_err(|_| "the window did not answer".to_owned())??;
    let make: heat3d_viewport::viewport::MakeSurface = Box::new(move |instance: &heat3d_viewport::wgpu::Instance| {
        let display = std::ptr::NonNull::new(display as *mut std::ffi::c_void).ok_or_else(|| anyhow::anyhow!("no wl_display"))?;
        let surface = std::ptr::NonNull::new(surface as *mut std::ffi::c_void).ok_or_else(|| anyhow::anyhow!("no wl_surface"))?;
        let target = heat3d_viewport::wgpu::SurfaceTargetUnsafe::RawHandle {
            raw_display_handle: Some(RawDisplayHandle::Wayland(WaylandDisplayHandle::new(display))),
            raw_window_handle: RawWindowHandle::Wayland(WaylandWindowHandle::new(surface)),
        };
        // SAFETY: GTK's display and the subsurface `window_layer::linux` keeps until `viewport_stop`,
        // after the viewport (and this surface) is gone.
        unsafe { instance.create_surface_unsafe(target) }.map_err(|e| anyhow::anyhow!("{e}"))
    });
    Ok((make, size))
}

/// Presents in step with the page (`heat3d_viewport::sync`): a few words of shared memory the page
/// reads every frame, posted to it as `id`. False where this window has no shared memory (not Windows).
/// `id` 0: presents as drawn again (the page draws its labels in the viewport).
#[tauri::command]
pub async fn viewport_sync(window: WebviewWindow, id: u64) -> Result<bool, String> {
    if id == 0 {
        with(&window, |v| v.send(Msg::Sync(None))).ok_or_else(|| "no viewport in this window".to_owned())?;
        return Ok(false);
    }
    #[cfg(windows)]
    {
        use heat3d_core::dataset::SharedSink;
        // Made and posted on the window's thread (`shared::sink`): not from a command that runs there.
        let sink = crate::shared::sink::WebviewSink { window: window.clone() };
        let mem = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let mem = sink.create(64).map_err(|e| format!("{e:#}"))?;
            sink.post(&mem, id).map_err(|e| format!("{e:#}"))?;
            Ok(mem)
        })
        .await
        .map_err(|e| e.to_string())??;
        with(&window, |v| v.send(Msg::Sync(Some(mem)))).ok_or_else(|| "no viewport in this window".to_owned())?;
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, id);
        Ok(false)
    }
}

/// The address of the viewport's own channel for this window's page (`frame_channel.rs`), or none:
/// the page then sends its frames as commands.
#[tauri::command]
pub fn viewport_channel(window: WebviewWindow, base: tauri::State<'_, crate::ViewerBase>) -> Option<String> {
    crate::frame_channel::address(window.app_handle(), window.label(), &base.page)
}

/// The page names the held picture `seq` with no packet to carry it (`heat3d_viewport::sync`).
#[tauri::command]
pub fn viewport_show(window: WebviewWindow, seq: u32) {
    with(&window, |v| v.send(Msg::Show(seq)));
}

/// What a frame is answered with: the viewport's counters, or `{}` while it has drawn none yet (its first frame makes
/// the shaders, seconds on a busy machine). Nothing at all says there is no viewport: the page then gives it up.
pub(crate) fn frame_answer(v: &Viewport) -> String {
    let s = v.snapshot.lock();
    answer(&s.json)
}

fn answer(json: &str) -> String {
    if json.is_empty() { "{}".to_owned() } else { json.to_owned() }
}

/// One frame (raw packet); answers the viewport's counters as JSON. The page sends its frames over
/// the viewport's own channel where it can (`frame_channel.rs`), off the UI thread this runs on.
#[tauri::command]
pub fn viewport_frame(window: WebviewWindow, request: Request<'_>) -> String {
    let took = heat3d_viewport::wall_ms();
    let bytes = raw(&request).into_owned();
    with(&window, |v| frame(v, bytes, took, heat3d_viewport::viewport::VIA_IPC)).unwrap_or_default()
}

/// The dataset to draw: a core-built one by handle (rows straight from the core), or a load
/// the page built (`rows`, its chunks following through `viewport_chunk`), or none. `team_map`: the
/// core packs the groups by that map (`Dataset::use_team_map`).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn viewport_dataset(window: WebviewWindow, base: tauri::State<'_, crate::ViewerBase>, handle: Option<u64>, rows: u64, has_time: bool, budget: u64, gen: Option<u32>, team_map: Option<u32>) -> Result<(), String> {
    let gen = gen.unwrap_or(0);
    let msg = match handle {
        Some(h) => {
            let ds = base.core.built_dataset(h).ok_or_else(|| format!("no dataset {h} in the core"))?;
            // The groups the page shows (its sides lined up, `SetTeamMap`), or the data's own (0).
            ds.use_team_map(team_map.unwrap_or(0));
            Msg::CoreDataset { ds: Some(ds), budget, gen }
        }
        None if rows > 0 => Msg::PageDataset { rows, has_time, budget, gen },
        None => Msg::CoreDataset { ds: None, budget, gen },
    };
    with(&window, |v| v.send(msg)).ok_or_else(|| "no viewport".to_owned())
}

/// One chunk the page packed (raw: a 16-word header, positions, times).
#[tauri::command]
pub fn viewport_chunk(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::PageChunk(bytes)));
}

/// One chunk's rows of a filter column the page holds (raw; `loader::page_column`).
#[tauri::command]
pub fn viewport_column(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::PageColumn(bytes)));
}

/// One chunk's per-row data for the heat modes (raw; `heatmodes::RowData::parse`): bearings or
/// line heat's segment starts.
#[tauri::command]
pub fn viewport_rows(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::Rows(bytes)));
}

/// A slice of a figure mesh (raw: id, vertices, total bytes, offset, then the bytes; a total of 0
/// lets the mesh go, and id `u32::MAX` with it every mesh).
#[tauri::command]
pub fn viewport_mesh(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::Mesh(bytes)));
}

/// The GPU tracks' store, a message at a time (raw: `nativeTracks.ts`, `Tracks::message`).
#[tauri::command]
pub fn viewport_tracks(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::Tracks(bytes)));
}

/// The World map's tiles and heat, a message at a time (raw: `src/globe/native/globePacket.ts`, `globe.rs`).
#[tauri::command]
pub fn viewport_globe(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::Globe(bytes)));
}

/// The GPU tracks' keys for a core-built dataset, built by the core over every row it holds
/// (`heat3d_core::tracks`) and handed to the viewport for the page's store `id` (no IPC for the
/// keys). Answers what the page's track table needs: the keys' count, the chunk spans' words,
/// the persons, the tolerance and samples, the build's milliseconds and whether there are aim keys
/// (after the chunk spans in the table's buffer), then each person's entry
/// (`TrackKeys::person_words`); an empty answer when the keys do not fit `maxKeys`.
#[tauri::command]
pub async fn viewport_core_tracks(window: WebviewWindow, base: tauri::State<'_, crate::ViewerBase>, handle: u64, id: u32, req: heat3d_core::tracks::TrackRequest) -> Result<Response, String> {
    let ds = base.core.built_dataset(handle).ok_or_else(|| format!("no dataset {handle} in the core"))?;
    let built = tauri::async_runtime::spawn_blocking(move || heat3d_core::tracks::build_for(&ds, &req)).await.map_err(|e| e.to_string())?.map_err(|e| format!("{e:#}"))?;
    let Some(k) = built else { return Ok(Response::new(Vec::new())) };
    let head = [k.keys as u32, k.chunks.len() as u32, k.persons.len() as u32, (k.tolerance as f32).to_bits(), k.samples as u32, (k.build_ms as f32).to_bits(), k.keys_aim.is_some() as u32];
    let mut out: Vec<u32> = head.to_vec();
    out.extend(k.person_words());
    with(&window, |v| v.send(Msg::CoreTracks(id, std::sync::Arc::new(k)))).ok_or("no viewport")?;
    Ok(Response::new(bytemuck_bytes(&out)))
}

/// The heat modes' per-row data for a core-built dataset the page keeps every k-th row of: line
/// heat's segment starts (`kind` 1, `lines`) or the bearings (`kind` 0, `dirs`), built by the core
/// over every row it holds (`heat3d_core::rowmodes`) and handed to the viewport inside the app
/// (no IPC for the rows), for the page's dataset count `gen`. The viewport counts it as one
/// `viewport_rows` message once all its chunks are in. Answers the build's counts.
#[tauri::command]
pub async fn viewport_core_rows(
    window: WebviewWindow,
    base: tauri::State<'_, crate::ViewerBase>,
    handle: u64,
    gen: u32,
    kind: u32,
    lines: Option<heat3d_core::rowmodes::LineRequest>,
    dirs: Option<heat3d_core::rowmodes::DirRequest>,
) -> Result<serde_json::Value, String> {
    use heat3d_core::rowmodes::{self, CoreRows};
    let ds = base.core.built_dataset(handle).ok_or_else(|| format!("no dataset {handle} in the core"))?;
    let d = ds.clone();
    let t0 = std::time::Instant::now();
    let built = tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<CoreRows> {
        Ok(match (kind, lines, dirs) {
            (1, Some(req), _) => CoreRows::Lines(rowmodes::lines_for(&d, &req)?),
            (0, _, Some(req)) => CoreRows::Dirs(rowmodes::directions_for(&d, &req)?),
            _ => anyhow::bail!("rows kind {kind} without its request"),
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))?;
    let build_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let (answer, line_box) = match &built {
        CoreRows::Lines(l) => (
            serde_json::json!({ "segments": l.segments, "routes": l.routes, "ended": l.ended, "jumps": l.jumps, "maxSeconds": l.max_seconds, "buildMs": build_ms }),
            l.line_box(),
        ),
        CoreRows::Dirs(d) => (
            serde_json::json!({ "view": d.counts[0], "aim": d.counts[1], "movement": d.counts[2], "other": d.counts[3], "buildMs": build_ms }),
            [0.0, 0.0, 0.0, 1.0, 1.0, 1.0],
        ),
    };
    with(&window, |v| v.send(Msg::CoreRows { kind, gen, ds, rows: std::sync::Arc::new(built), line_box })).ok_or("no viewport")?;
    Ok(answer)
}

fn bytemuck_bytes(w: &[u32]) -> Vec<u8> {
    w.iter().flat_map(|x| x.to_le_bytes()).collect()
}

/// The core's heat-tile store, where the viewport reads the tiles a frame draws by the pyramid's key,
/// and its heat-brick store, where it lays the cloud from an octree's bricks.
///
/// Async, its stores opened off the window's thread: the first open reads every entry of the 8 GB caches
/// (and clears unfinished builds), and waits for a core thread opening them meanwhile - seconds of a window
/// that did not answer (FB12-R1).
#[tauri::command]
pub async fn viewport_heat_tiles(window: WebviewWindow, base: tauri::State<'_, crate::ViewerBase>) -> Result<(), String> {
    let core = base.core.clone();
    let (store, bricks) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let store = core.tile_store().map_err(|e| format!("{e:#}"))?;
        let bricks = core.brick_store().map_err(|e| format!("{e:#}"))?;
        Ok((store, bricks))
    })
    .await
    .map_err(|e| e.to_string())??;
    with(&window, |v| {
        v.send(Msg::TileStore(store));
        v.send(Msg::BrickStore(bricks))
    })
    .ok_or_else(|| "no viewport".to_owned())
}

/// The glyph atlas the page made (raw RGBA8, `ATLAS_WIDTH` x `ATLAS_HEIGHT`).
#[tauri::command]
pub fn viewport_glyphs(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::Glyphs(bytes)));
}

/// A part of one of the level's messages (raw, `loader::Parts`; `src/render/native/levelMessages.ts`:
/// none, a mesh, its atlas, an image level's picture).
#[tauri::command]
pub fn viewport_level(window: WebviewWindow, request: Request<'_>) {
    let bytes = raw(&request).to_vec();
    with(&window, |v| v.send(Msg::Level(bytes)));
}

/// Large messages to the viewport (a level's mesh and atlas, a page chunk, a filter column) go
/// over in WebView2 shared memory on Windows, not as IPC bodies: WebView2 moves a request body at
/// about 30 MB/s and holds up its own browser process meanwhile (the page's input, DevTools, every
/// other request), so a 200 MB level froze the page for tens of seconds and a bigger one did not
/// come back. The page asks for a buffer (`viewport_upload`), writes the raw body it would have
/// sent into it, lets its view go and names the command it is for (`viewport_upload_done`).
/// Buffers here are the window's thread's (`shared::sink`); ids start at 2^50, clear of the
/// core's and the captures' (2^48 up).
#[cfg(windows)]
mod uploads {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, LazyLock, Mutex};

    use heat3d_core::dataset::SharedMemory;

    const FIRST_ID: u64 = 1 << 50;
    static NEXT: AtomicU64 = AtomicU64::new(FIRST_ID);
    /// Buffers made and posted, not yet named: by id, with the window they are for.
    pub static OPEN: LazyLock<Mutex<HashMap<u64, (String, Arc<dyn SharedMemory>)>>> = LazyLock::new(Default::default);

    pub fn next() -> u64 {
        NEXT.fetch_add(1, Ordering::Relaxed)
    }

    /// One buffer of the window's, never to be named.
    pub fn drop_one(label: &str, id: u64) {
        let mut open = OPEN.lock().unwrap();
        let mem = if open.get(&id).is_some_and(|(w, _)| w == label) { open.remove(&id) } else { None };
        drop(open);
        drop(mem);
    }

    /// A closed window's buffers that were never named.
    pub fn drop_window(label: &str) {
        OPEN.lock().unwrap().retain(|_, (w, _)| w != label);
    }
}

/// The largest buffer a page may ask for (the page sends larger messages in parts of 256 MB).
const UPLOAD_MAX: u64 = 1 << 30;

/// A shared buffer of `bytes` for the page to write a message into, posted to it as
/// `{"heat3d":"shared","id":N}`; the id comes back.
#[tauri::command]
pub async fn viewport_upload(window: WebviewWindow, bytes: u64) -> Result<u64, String> {
    if bytes == 0 || bytes > UPLOAD_MAX {
        return Err(format!("upload of {bytes} bytes"));
    }
    #[cfg(windows)]
    {
        use heat3d_core::dataset::SharedSink;
        let label = window.label().to_owned();
        tauri::async_runtime::spawn_blocking(move || -> Result<u64, String> {
            let sink = crate::shared::sink::WebviewSink { window };
            let mem = sink.create(bytes as usize).map_err(|e| format!("{e:#}"))?;
            prefault(mem.ptr(), mem.len());
            let id = uploads::next();
            uploads::OPEN.lock().unwrap().insert(id, (label, mem.clone()));
            if let Err(e) = sink.post(&mem, id) {
                uploads::OPEN.lock().unwrap().remove(&id);
                return Err(format!("{e:#}"));
            }
            Ok(id)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("shared buffers are a WebView2 feature".into())
    }
}

/// Each page of a fresh shared buffer written once, here on a blocking thread, before the page has
/// it: the page's copy into it (`messageParts.ts`) then finds its memory there instead of faulting
/// every page in on its main thread, where single 1 MB slices of a level took 20-46 ms (long frames).
#[cfg(windows)]
fn prefault(ptr: *mut u8, len: usize) {
    for o in (0..len).step_by(4096) {
        // SAFETY: inside the buffer just made, which nothing else has yet.
        unsafe { std::ptr::write_volatile(ptr.add(o), 0) };
    }
}

/// The viewport message a command's raw body makes, for the commands whose bodies may come in a
/// shared buffer: a level part, a page chunk, a filter column, a figure mesh's or atlas's slice and
/// a slice of the GPU tracks' store (`rawBodies.ts`: a megabyte through the IPC held the page's
/// thread 30-70 ms).
fn upload_message(cmd: &str) -> Option<fn(Vec<u8>) -> Msg> {
    Some(match cmd {
        "viewport_level" => Msg::Level,
        "viewport_chunk" => Msg::PageChunk,
        "viewport_column" => Msg::PageColumn,
        "viewport_mesh" => Msg::Mesh,
        "viewport_tracks" => Msg::Tracks,
        "viewport_globe" => Msg::Globe,
        _ => return None,
    })
}

/// The page wrote buffer `id` (`viewport_upload`) and let it go: its bytes go to the viewport as
/// `cmd`'s raw body would have (`upload_message`), and the buffer is let go here too. `drop`: it will not write it
/// (it did not come in time, or its viewport is gone); before, such a buffer stayed until the window closed.
#[tauri::command]
pub async fn viewport_upload_done(window: WebviewWindow, id: u64, cmd: String) -> Result<(), String> {
    #[cfg(windows)]
    if cmd == "drop" {
        uploads::drop_one(window.label(), id);
        return Ok(());
    }
    let wrap = upload_message(&cmd).ok_or_else(|| format!("no upload for {cmd}"))?;
    #[cfg(windows)]
    {
        let label = window.label().to_owned();
        let mem = {
            let mut open = uploads::OPEN.lock().unwrap();
            match open.get(&id) {
                Some((w, _)) if *w == label => open.remove(&id).map(|(_, m)| m),
                Some(_) => return Err(format!("upload {id} is another window's")),
                None => None,
            }
        };
        let mem = mem.ok_or_else(|| format!("no upload {id}"))?;
        // Copied off the window's thread; the buffer goes back on it when `mem` drops.
        let bytes = tauri::async_runtime::spawn_blocking(move || {
            // SAFETY: the sink's memory, `len` bytes, alive while `mem` is; the page let its view go.
            let b = unsafe { std::slice::from_raw_parts(mem.ptr(), mem.len()) }.to_vec();
            drop(mem);
            b
        })
        .await
        .map_err(|e| e.to_string())?;
        with(&window, |v| v.send(wrap(bytes))).ok_or_else(|| "no viewport".to_owned())
    }
    #[cfg(not(windows))]
    {
        let _ = (window, id, wrap);
        Err("shared buffers are a WebView2 feature".into())
    }
}

/// The page's GPU budget for rows changed (`shrinkToBudget`): the viewport gives back what is past it.
#[tauri::command]
pub fn viewport_budget(window: WebviewWindow, bytes: u64) {
    with(&window, |v| v.send(Msg::Budget(bytes)));
}

/// Shown or not (the page hides it while a view the viewport cannot draw yet is up).
#[tauri::command]
pub fn viewport_hide(window: WebviewWindow, hidden: bool) {
    with(&window, |v| v.send(Msg::Hide(hidden)));
}

/// The window closes: its viewport goes (the thread ends, the GPU device and surface are let go),
/// before the window's handle does. Taken out of the map first, so the other windows' commands do
/// not wait on the thread's end.
pub fn closed(window: &tauri::Window) {
    crate::frame_channel::closed(window.label());
    #[cfg(windows)]
    uploads::drop_window(window.label());
    let vp = window.state::<Viewports>().0.lock().unwrap().remove(window.label());
    window.state::<Viewports>().1.lock().unwrap().remove(window.label());
    if let Some(vp) = vp {
        drop(vp);
        heat3d_viewport::note(&format!("viewport: window {} closed, its viewport let go", window.label()));
    }
}

/// The window resized: the surface follows.
pub fn resized(window: &tauri::Window, w: u32, h: u32) {
    let all = window.state::<Viewports>();
    let map = all.0.lock().unwrap();
    if let Some(v) = map.get(window.label()) {
        v.send(Msg::Resize(w, h));
    }
}

/// The picture of the page's packet `after` (its sequence number) or the next frame's: width,
/// height (u32 each), then RGBA. The rows are read from the viewport's mapped read-back here, off
/// its thread (`capture.rs`), and the slot goes back to its ring when the picture drops.
///
/// With `shared` (Windows), the rows go straight into WebView2 shared memory posted to the page
/// under that id (`src/data/native/shared.ts`) and only the size comes back: a 1080p picture is
/// 8 MB, and through the IPC it cost a video render about 35 ms a frame.
#[tauri::command]
pub async fn viewport_capture(window: WebviewWindow, after: Option<u32>, shared: Option<u64>) -> Result<Response, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    with(&window, |v| v.send(Msg::Capture(after.unwrap_or(0), Box::new(move |c| drop(tx.send(c)))))).ok_or("no viewport")?;
    let out = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let c = rx.recv_timeout(std::time::Duration::from_secs(10)).ok().flatten().ok_or("no frame")?;
        let mut out = Vec::with_capacity(8 + if shared.is_some() { 0 } else { (c.width * c.height * 4) as usize });
        out.extend_from_slice(&c.width.to_le_bytes());
        out.extend_from_slice(&c.height.to_le_bytes());
        match shared {
            #[cfg(windows)]
            Some(id) => {
                use heat3d_core::dataset::SharedSink;
                let sink = crate::shared::sink::WebviewSink { window };
                let len = (c.width * c.height * 4) as usize;
                let mem = sink.create(len).map_err(|e| e.to_string())?;
                // SAFETY: the sink's memory, `len` bytes, not yet posted: only this thread sees it.
                let rows = unsafe { std::slice::from_raw_parts_mut(mem.ptr(), len) };
                c.write_rgba_into(rows);
                drop(c);
                sink.post(&mem, id).map_err(|e| e.to_string())?;
            }
            _ => c.write_rgba(&mut out),
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(out))
}

/// The heat field, subsampled to at most `max` values (f32), for the exposure; read once the
/// page's packet `after` is drawn (0: at the next frame), as the web engine reads the frame it
/// has just submitted - the packets and this command may reach the viewport in either order.
#[tauri::command]
pub async fn viewport_read_heat(window: WebviewWindow, max: usize, after: Option<u32>) -> Result<Response, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    with(&window, |v| v.send(Msg::ReadHeat(max, after.unwrap_or(0), Box::new(move |c| drop(tx.send(c)))))).ok_or("no viewport")?;
    let got = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(10)).ok().flatten()).await.map_err(|e| e.to_string())?;
    let v = got.ok_or("no heat")?;
    Ok(Response::new(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>()))
}

/// The heat under one canvas pixel (`probeHeat`; the page divides it).
#[tauri::command]
pub async fn viewport_probe(window: WebviewWindow, x: f32, y: f32) -> Result<Option<f32>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    with(&window, |v| {
        v.send(Msg::Probe(
            x,
            y,
            Box::new(move |c| {
                let _ = tx.send(c);
            }),
        ))
    })
    .ok_or("no viewport")?;
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(5)).ok().flatten()).await.map_err(|e| e.to_string())
}

/// The viewport's counters as `viewport_frame` answers them, without a frame: the page asks
/// while columns or rows are on their way and it draws nothing itself.
#[tauri::command]
pub fn viewport_snapshot(window: WebviewWindow) -> String {
    with(&window, |v| v.snapshot.lock().json.clone()).unwrap_or_default()
}

/// Test hook for the runtime safety net (`native/tools/probe-native-fallback.mjs`): "device" destroys
/// the viewport's GPU device as a driver reset would lose it, "panic" panics its thread. Refused
/// unless the app was started with `HEAT3D_VIEWPORT_TEST=1`, so nobody reaches it by accident.
#[tauri::command]
pub fn viewport_test_lose(window: WebviewWindow, kind: String) -> Result<(), String> {
    if std::env::var("HEAT3D_VIEWPORT_TEST").as_deref() != Ok("1") {
        return Err("test hooks are off (HEAT3D_VIEWPORT_TEST=1)".to_owned());
    }
    with(&window, |v| v.send(Msg::TestLose(kind))).ok_or_else(|| "no viewport".to_owned())
}

/// Present intervals and CPU times since the last call (the parity probe), each packet's way to the
/// viewport (`transit`: number, taken by the app, taken by the viewport, the way it came, its frame's
/// page clock; wall ms), each present's own steps (`steps`: wake, messages, decode, acquire, encode,
/// present call, frames, own picture, wait for its beat) and, with `HEAT3D_UI_WATCH=1`, what held the UI thread meanwhile (`ui`, `ui_watch.rs`).
#[tauri::command]
pub async fn viewport_times(window: WebviewWindow) -> Result<String, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    with(&window, |v| v.send(Msg::Times(Box::new(move |s| drop(tx.send(s)))))).ok_or("no viewport")?;
    let got = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(10)).ok()).await.map_err(|e| e.to_string())?.ok_or_else(|| "no answer".to_owned())?;
    Ok(match got.strip_suffix('}') {
        Some(head) => format!("{head},\"ui\":{}}}", crate::ui_watch::take_json()),
        None => got,
    })
}

#[cfg(test)]
mod tests {
    use super::{answer, packet, raw_body, reusable, upload_message, InvokeBody, Msg};

    // Once a request had failed, Tauri's script in the page sent raw bodies as JSON lists of bytes: the app read every
    // one as empty ("not a frame packet"; a level's messages, the meshes and the tracks' store too).
    #[test]
    fn a_raw_body_sent_as_a_text_message_is_read_all_the_same() {
        let bytes = vec![0u8, 1, 127, 255];
        assert_eq!(&*raw_body(&InvokeBody::Raw(bytes.clone())), &bytes[..]);
        assert_eq!(&*raw_body(&InvokeBody::Json(serde_json::json!([0, 1, 127, 255]))), &bytes[..]);
        // Not bytes: nothing of it, never a part.
        for no in [serde_json::json!([1, 256]), serde_json::json!([1, -1]), serde_json::json!([1, "2"]), serde_json::json!({}), serde_json::Value::Null] {
            assert!(raw_body(&InvokeBody::Json(no)).is_empty());
        }
    }

    // A page being left cut its frame's request off; the viewport reported "a frame packet did not decode" as a fault.
    #[test]
    fn a_frame_without_its_packet_is_told_by_its_first_bytes() {
        use heat3d_viewport::generated::{PACKET_MAGIC, PACKET_VERSION};
        let whole: Vec<u8> = [PACKET_MAGIC, PACKET_VERSION, 7, 0].iter().flat_map(|w| w.to_le_bytes()).collect();
        assert!(packet::is_packet(&whole) && packet::decode(&whole).is_ok());
        for bad in [&[][..], &whole[..12], &whole[..15], &[0u8; 16][..]] {
            assert!(!packet::is_packet(bad) && packet::decode(bad).is_err());
        }
    }

    // An arriving model's mesh and atlas slices through the IPC held the page's thread 30-70 ms a frame: they, and
    // the tracks' store, may come in shared memory, as the same messages their commands make.
    #[test]
    fn meshes_and_tracks_may_come_in_shared_memory() {
        assert!(matches!(upload_message("viewport_mesh").map(|f| f(vec![1])), Some(Msg::Mesh(b)) if b == [1]));
        assert!(matches!(upload_message("viewport_tracks").map(|f| f(vec![2])), Some(Msg::Tracks(b)) if b == [2]));
        assert!(matches!(upload_message("viewport_globe").map(|f| f(vec![4])), Some(Msg::Globe(b)) if b == [4]));
        assert!(matches!(upload_message("viewport_level").map(|f| f(vec![3])), Some(Msg::Level(_))));
        assert!(upload_message("viewport_frame").is_none());
    }

    // A viewport busy with its first frame was taken for none: 30 empty answers, half a second, and the web engine drew.
    #[test]
    fn a_viewport_that_has_not_drawn_yet_is_no_missing_viewport() {
        assert_eq!(answer(""), "{}");
        assert_eq!(answer("{\"frames\":1}"), "{\"frames\":1}");
    }

    // FB12-R1: a reload reused the old load's viewport (hidden, or its surface gone bad): frozen for good.
    #[test]
    fn a_new_page_load_or_a_lost_viewport_starts_a_new_one() {
        assert!(reusable(false, Some("a"), Some("a")));
        assert!(reusable(false, None, None));
        assert!(!reusable(false, Some("a"), Some("b")));
        assert!(!reusable(false, None, Some("b")));
        assert!(!reusable(true, Some("a"), Some("a")));
    }
}
