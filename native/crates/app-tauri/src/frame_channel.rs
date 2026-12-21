//! The viewport's own channel: the page's frame packets over a WebSocket on this machine's
//! loopback, read on a thread of its own.
//!
//! A Tauri command is a request the WebView hands to the app on the window's UI thread (WebView2's
//! `WebResourceRequested`, WebKitGTK's URI scheme), and a sync command also runs there. While that
//! thread is busy - another command's large body read in, a window message, a resize - every
//! packet behind it waits: the page's frames were on time, the viewport got them up to 100 ms
//! later and its view stood meanwhile (`viewport_times` "transit" shows where a packet waited).
//! Over this channel a packet goes from the page's network process straight to the socket and
//! from it to the viewport's queue, the UI thread never in its way, in the order sent.
//!
//! The page asks for the channel's address (`viewport_channel`: `ws://127.0.0.1:<port>/viewport/<key>`,
//! a key per window, only this window's page told it, its origin checked) and falls back to the
//! commands when it cannot open it. Page to app: a binary message is a frame packet (as
//! `viewport_frame`'s body), a text message `viewport_show <seq>` names a held picture. App to page:
//! one text message per frame, in order, the viewport's counters (as `viewport_frame` answers).
//! The large messages (meshes, the tracks' store, levels) stay on the commands: behind them on one
//! ordered channel a frame waited for seconds (`src/render/native/frameChannel.ts`).
//! `HEAT3D_VIEWPORT_CHANNEL=off` keeps every packet on the commands.

use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::sync::{Mutex, OnceLock};

use heat3d_viewport::Msg;
use tauri::{AppHandle, Manager};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::protocol::WebSocketConfig;
use tungstenite::Message;

use crate::viewport::Viewports;

/// The window each key opens the channel for, and the origin its page must come from.
static KEYS: Mutex<Option<HashMap<String, (String, String)>>> = Mutex::new(None);
/// The listener's port, once started (None: it could not start).
static PORT: OnceLock<Option<u16>> = OnceLock::new();

/// Whether the channel is switched off (`HEAT3D_VIEWPORT_CHANNEL=off`).
pub fn off() -> bool {
    std::env::var("HEAT3D_VIEWPORT_CHANNEL").is_ok_and(|v| v.eq_ignore_ascii_case("off"))
}

/// The channel's address for `label`'s page (a fresh key; the window's older one goes), or none
/// when it is off or the listener could not start.
pub fn address(app: &AppHandle, label: &str, origin: &str) -> Option<String> {
    if off() {
        return None;
    }
    let port = (*PORT.get_or_init(|| start(app.clone())))?;
    let key = crate::random_key();
    let mut keys = KEYS.lock().unwrap();
    let keys = keys.get_or_insert_with(HashMap::new);
    keys.retain(|_, (l, _)| l != label);
    keys.insert(key.clone(), (label.to_owned(), origin.to_owned()));
    Some(format!("ws://127.0.0.1:{port}/viewport/{key}"))
}

/// A closed window's key goes.
pub fn closed(label: &str) {
    if let Some(keys) = KEYS.lock().unwrap().as_mut() {
        keys.retain(|_, (l, _)| l != label);
    }
}

fn start(app: AppHandle) -> Option<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| crate::crash::native_error("error", "app: the viewport channel has no listener", &e.to_string())).ok()?;
    let port = listener.local_addr().ok()?.port();
    std::thread::Builder::new()
        .name("viewport channel".into())
        .spawn(move || {
            for stream in listener.incoming().flatten() {
                let app = app.clone();
                let _ = std::thread::Builder::new().name("viewport channel conn".into()).spawn(move || serve(app, stream));
            }
        })
        .ok()?;
    Some(port)
}

/// Whether a handshake's path and origin open the channel: the window's label when they do.
pub(crate) fn admit(path: &str, origin: Option<&str>) -> Option<String> {
    let key = path.strip_prefix("/viewport/")?;
    let keys = KEYS.lock().unwrap();
    let (label, want) = keys.as_ref()?.get(key)?;
    (origin == Some(want.as_str())).then(|| label.clone())
}

fn serve(app: AppHandle, stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let mut label = None;
    let check = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        let origin = req.headers().get("origin").and_then(|o| o.to_str().ok());
        match admit(req.uri().path(), origin) {
            Some(l) => {
                label = Some(l);
                Ok(resp)
            }
            None => Err(tungstenite::http::Response::builder().status(403).body(Some("not this window's channel".into())).expect("a response")),
        }
    };
    // A frame with new objective marks carries a few megabytes.
    let config = WebSocketConfig::default().max_message_size(Some(1 << 30)).max_frame_size(Some(1 << 30));
    let Ok(mut ws) = tungstenite::accept_hdr_with_config(stream, check, Some(config)) else { return };
    let Some(label) = label else { return };
    heat3d_viewport::note(&format!("viewport channel: window {label} connected"));
    loop {
        let msg = match ws.read() {
            Ok(m) => m,
            Err(_) => break,
        };
        let took = heat3d_viewport::wall_ms();
        let answer = match msg {
            Message::Text(t) => {
                match t.as_str().strip_prefix("viewport_show ").and_then(|seq| seq.trim().parse().ok()) {
                    Some(seq) => show(&app, &label, seq),
                    None => crate::crash::native_error("error", "app: the viewport channel got an unknown command", &format!("{:?}", t.as_str().chars().take(40).collect::<String>())),
                }
                None
            }
            Message::Binary(b) => Some(frame(&app, &label, b.to_vec(), took)),
            Message::Close(_) => break,
            _ => None,
        };
        if let Some(a) = answer {
            if ws.send(Message::text(a)).is_err() {
                break;
            }
        }
    }
    heat3d_viewport::note(&format!("viewport channel: window {label} closed its channel"));
}

/// A held picture named, to the window's viewport if it runs.
fn show(app: &AppHandle, label: &str, seq: u32) {
    let all = app.state::<Viewports>();
    let map = all.0.lock().unwrap();
    if let Some(v) = map.get(label) {
        v.send(Msg::Show(seq));
    }
}

/// A frame packet into the viewport's queue; its counters as `viewport_frame` answers them.
fn frame(app: &AppHandle, label: &str, bytes: Vec<u8>, took: f64) -> String {
    let all = app.state::<Viewports>();
    let map = all.0.lock().unwrap();
    match map.get(label) {
        Some(v) => {
            v.send(Msg::Packet { bytes, took, via: heat3d_viewport::viewport::VIA_CHANNEL });
            crate::viewport::frame_answer(v)
        }
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_opens_its_window_only_from_its_origin() {
        {
            let mut keys = KEYS.lock().unwrap();
            let keys = keys.get_or_insert_with(HashMap::new);
            keys.insert("k1".into(), ("main".into(), "http://127.0.0.1:5000".into()));
        }
        assert_eq!(admit("/viewport/k1", Some("http://127.0.0.1:5000")).as_deref(), Some("main"));
        assert_eq!(admit("/viewport/k1", Some("http://evil.example")), None);
        assert_eq!(admit("/viewport/k1", None), None);
        assert_eq!(admit("/viewport/k2", Some("http://127.0.0.1:5000")), None);
        assert_eq!(admit("/other/k1", Some("http://127.0.0.1:5000")), None);
        closed("main");
        assert_eq!(admit("/viewport/k1", Some("http://127.0.0.1:5000")), None);
    }
}
