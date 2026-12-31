//! The assistant's line to a language model, in the app (docs/assistant.md).
//!
//! - The user's key is kept by the system (Windows: Credential Manager; Linux: the desktop's keyring through
//!   `secret-tool`), one for each service address. The page can put one there, ask whether there is one and take it
//!   away; it never gets one back. A key goes only to the address it was given for.
//! - The request is made here: a model server on this computer or in the home network rarely allows a page to call
//!   it. Only the three addresses the page needs, no redirects, and no key in the clear beyond the home network.
//! - A server set up for the whole computer (`local_llm_url`, `local_llm_model`, `local_llm_auth_token` in the
//!   environment) is offered by its address and model; its token stays here.
//!
//! Nothing is sent unless the page asks, and it asks only after the user switched the assistant on.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

/// Longest key taken.
const KEY_MOST: usize = 2000;
/// Longest request, and most of an error's text, bytes.
const BODY_MOST: usize = 8 << 20;
const ERROR_MOST: usize = 4000;

/// A service address in the one form keys are kept under: no trailing slash, no user, query or fragment.
fn service(address: &str) -> Result<Url, String> {
    let mut u = Url::parse(address.trim()).map_err(|_| "address".to_string())?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() || !u.username().is_empty() || u.password().is_some() {
        return Err("address".into());
    }
    u.set_query(None);
    u.set_fragment(None);
    let path = u.path().trim_end_matches('/').to_string();
    u.set_path(&path);
    Ok(u)
}

fn name_of(u: &Url) -> String {
    format!("3DHeat AI key: {}", u.as_str().trim_end_matches('/'))
}

/// On this computer or in the home network.
fn near(u: &Url) -> bool {
    match u.host() {
        Some(url::Host::Ipv4(a)) => a.is_loopback() || a.is_private() || a.is_link_local(),
        Some(url::Host::Ipv6(a)) => IpAddr::V6(a).is_loopback() || (a.segments()[0] & 0xfe00) == 0xfc00 || (a.segments()[0] & 0xffc0) == 0xfe80,
        Some(url::Host::Domain(d)) => d == "localhost" || d.ends_with(".local") || d.ends_with(".lan") || !d.contains('.'),
        None => false,
    }
}

/// Encrypted, or near. The model server set up for this computer goes as it is written there: whoever
/// set it up knows its network, which may be a private one over the internet with addresses of its own.
fn may_go(u: &Url, own: Option<&Url>) -> bool {
    u.scheme() != "http" || near(u) || own == Some(u)
}

// ------------------------------------------------------------------ the system's key store

#[cfg(windows)]
mod store {
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC};

    pub fn there() -> bool {
        true
    }

    pub fn set(name: &str, key: &str) -> Result<(), String> {
        let target = HSTRING::from(name);
        let user = HSTRING::from("3DHeat");
        let mut blob = key.as_bytes().to_vec();
        let c = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_ptr() as *mut u16),
            UserName: PWSTR(user.as_ptr() as *mut u16),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // Safety: every pointer in `c` outlives the call, which copies what it needs.
        let r = unsafe { CredWriteW(&c, 0) };
        blob.fill(0);
        r.map_err(|e| e.message())
    }

    pub fn get(name: &str) -> Option<String> {
        let target = HSTRING::from(name);
        let mut p: *mut CREDENTIALW = std::ptr::null_mut();
        // Safety: on success `p` is a credential to be freed with CredFree; its blob is read before that.
        unsafe {
            CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None, &mut p).ok()?;
            let c = &*p;
            let key = if c.CredentialBlob.is_null() { None } else { String::from_utf8(std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec()).ok() };
            CredFree(p as *const _);
            key
        }
    }

    pub fn forget(name: &str) -> Result<(), String> {
        let target = HSTRING::from(name);
        // Safety: a plain call with a string that outlives it.
        match unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) } {
            Err(e) if e.code() != ERROR_NOT_FOUND.to_hresult() => Err(e.message()),
            _ => Ok(()),
        }
    }
}

#[cfg(not(windows))]
mod store {
    //! The desktop's keyring by libsecret's own program: the key goes in on its standard input, never on a command line.
    use std::io::Write;
    use std::process::{Command, Stdio};

    pub fn there() -> bool {
        Command::new("secret-tool").arg("search").args(["app", "3dheat-none"]).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok()
    }

    pub fn set(name: &str, key: &str) -> Result<(), String> {
        let mut c = Command::new("secret-tool")
            .args(["store", "--label", name, "app", "3dheat", "service", name])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "no keyring".to_string())?;
        c.stdin.take().ok_or("no keyring")?.write_all(key.as_bytes()).map_err(|e| e.to_string())?;
        if c.wait().is_ok_and(|s| s.success()) {
            Ok(())
        } else {
            Err("the keyring did not take it".into())
        }
    }

    pub fn get(name: &str) -> Option<String> {
        let o = Command::new("secret-tool").args(["lookup", "app", "3dheat", "service", name]).stderr(Stdio::null()).output().ok()?;
        if !o.status.success() || o.stdout.is_empty() {
            return None;
        }
        String::from_utf8(o.stdout).ok()
    }

    pub fn forget(name: &str) -> Result<(), String> {
        let _ = Command::new("secret-tool").args(["clear", "app", "3dheat", "service", name]).stderr(Stdio::null()).status();
        Ok(())
    }
}

async fn off_the_loop<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Keeps the user's key for a service address in the system's key store.
#[tauri::command]
pub async fn ai_key_keep(address: String, key: String) -> Result<(), String> {
    let u = service(&address)?;
    let key = key.trim().to_string();
    if key.is_empty() || key.len() > KEY_MOST || key.chars().any(|c| c.is_control()) {
        return Err("key".into());
    }
    off_the_loop(move || store::set(&name_of(&u), &key)).await?
}

#[tauri::command]
pub async fn ai_key_forget(address: String) -> Result<(), String> {
    let u = service(&address)?;
    off_the_loop(move || store::forget(&name_of(&u))).await?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHere {
    /// The system has a key store this app can use.
    store: bool,
    /// A key is kept for the address asked about.
    kept: bool,
    /// The model server set up for this computer: its address and model.
    local: Option<(String, String)>,
}

/// The computer's own model server: address, model, token.
fn local() -> Option<(Url, String, Option<String>)> {
    let var = |k: &str| std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let mut u = service(&var("local_llm_url")?).ok()?;
    // As a base address with the version in it, as the page's other services are written.
    if u.path().trim_matches('/').is_empty() {
        u.set_path("/v1");
    }
    Some((u, var("local_llm_model").unwrap_or_default(), var("local_llm_auth_token")))
}

#[tauri::command]
pub async fn ai_here(address: String) -> AiHere {
    let u = service(&address).ok();
    off_the_loop(move || AiHere {
        store: store::there(),
        kept: u.is_some_and(|u| store::get(&name_of(&u)).is_some()),
        local: local().map(|(u, m, _)| (u.to_string(), m)),
    })
    .await
    .unwrap_or(AiHere { store: false, kept: false, local: None })
}

// ------------------------------------------------------------------ the request

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAsk {
    id: u32,
    address: String,
    /// `anthropic`: its headers; else a bearer token.
    anthropic: bool,
    /// The beta features asked for, for Anthropic.
    beta: Option<String>,
    /// `messages`, `chat` or `models`.
    what: String,
    body: Option<String>,
    /// A key typed for now only (the user did not want it kept, or there is no key store): used once, not kept.
    key: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AiPiece {
    /// The service answered with this status; the text follows in pieces.
    Status { status: u16 },
    Text { text: String },
    End,
}

/// The one address asked, of the three there are.
fn target(base: &Url, anthropic: bool, what: &str) -> Result<Url, String> {
    let tail = match (anthropic, what) {
        (true, "messages") => "/v1/messages",
        (true, "models") => "/v1/models",
        (false, "chat") => "/chat/completions",
        (false, "models") => "/models",
        _ => return Err("what".into()),
    };
    let mut u = base.clone();
    let path = base.path().trim_end_matches('/');
    let path = if anthropic { path.strip_suffix("/v1").unwrap_or(path) } else { path };
    u.set_path(&format!("{path}{tail}"));
    if anthropic && what == "models" {
        u.set_query(Some("limit=100"));
    }
    Ok(u)
}

fn running() -> &'static Mutex<HashMap<u32, Arc<tokio::sync::Notify>>> {
    static R: OnceLock<Mutex<HashMap<u32, Arc<tokio::sync::Notify>>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// The whole characters at the start of `buf`, taken out; the rest waits for its other bytes.
fn whole(buf: &mut Vec<u8>) -> String {
    let n = match std::str::from_utf8(buf) {
        Ok(_) => buf.len(),
        // Broken in the middle: taken as it is, with a mark in its place.
        Err(e) if e.error_len().is_some() => buf.len(),
        Err(e) => e.valid_up_to(),
    };
    let rest = buf.split_off(n);
    let out = String::from_utf8_lossy(buf).into_owned();
    *buf = rest;
    out
}

/// Sends one request and gives its answer to the page piece by piece.
#[tauri::command]
pub async fn ai_send(ask: AiAsk, on: Channel<AiPiece>) -> Result<(), String> {
    let base = service(&ask.address)?;
    let to = target(&base, ask.anthropic, &ask.what)?;
    if !may_go(&base, local().map(|(u, _, _)| u).as_ref()) {
        return Err("plain".into());
    }
    if ask.body.as_ref().is_some_and(|b| b.len() > BODY_MOST) {
        return Err("long".into());
    }
    let typed = ask.key.clone().filter(|k| !k.is_empty());
    let kept = off_the_loop(move || store::get(&name_of(&base)).or_else(|| local().filter(|(u, _, _)| *u == base).and_then(|(_, _, t)| t))).await?;
    let key = typed.or(kept);
    let stop = Arc::new(tokio::sync::Notify::new());
    running().lock().unwrap().insert(ask.id, stop.clone());
    let id = ask.id;
    let r = tokio::select! {
        r = send(ask, to, key, &on) => r,
        _ = stop.notified() => Err("stopped".into()),
    };
    running().lock().unwrap().remove(&id);
    r
}

#[tauri::command]
pub fn ai_stop(id: u32) {
    if let Some(s) = running().lock().unwrap().get(&id) {
        s.notify_one();
    }
}

async fn send(ask: AiAsk, to: Url, key: Option<String>, on: &Channel<AiPiece>) -> Result<(), String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let http = reqwest::Client::builder()
        .user_agent("3DHeat")
        // A redirect would carry the key and the question somewhere the user did not name.
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| "network".to_string())?;
    let mut r = match ask.body {
        Some(b) => http.post(to).header("content-type", "application/json").body(b),
        None => http.get(to),
    };
    if ask.anthropic {
        r = r.header("anthropic-version", "2026-10-21");
        if let Some(b) = ask.beta {
            r = r.header("anthropic-beta", b);
        }
        if let Some(k) = key {
            r = r.header("x-api-key", k);
        }
    } else if let Some(k) = key {
        r = r.bearer_auth(k);
    }
    // The error's own text can name the address, never the key; the page has words of its own for it.
    let mut res = r.send().await.map_err(|_| "network".to_string())?;
    let status = res.status().as_u16();
    let say = |p: AiPiece| on.send(p).map_err(|_| "page".to_string());
    say(AiPiece::Status { status })?;
    let ok = res.status().is_success();
    let mut buf = Vec::new();
    let mut sent = 0;
    while let Some(c) = res.chunk().await.map_err(|_| "network".to_string())? {
        buf.extend_from_slice(&c);
        let text = whole(&mut buf);
        sent += text.len();
        if !text.is_empty() {
            say(AiPiece::Text { text })?;
        }
        if !ok && sent > ERROR_MOST {
            break;
        }
    }
    say(AiPiece::End)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_one_form_and_nothing_else() {
        assert_eq!(name_of(&service(" https://api.example.com/v1/ ").unwrap()), "3DHeat AI key: https://api.example.com/v1");
        assert_eq!(service("https://api.example.com/v1?x=1#y").unwrap().as_str(), "https://api.example.com/v1");
        for bad in ["", "file:///etc/passwd", "ftp://x/", "https://user:pass@x.com/", "javascript:alert(1)", "x"] {
            assert!(service(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_the_known_addresses_are_asked() {
        let u = |s: &str| service(s).unwrap();
        assert_eq!(target(&u("https://api.anthropic.com"), true, "messages").unwrap().as_str(), "https://api.anthropic.com/v1/messages");
        assert_eq!(target(&u("https://api.anthropic.com/v1"), true, "models").unwrap().as_str(), "https://api.anthropic.com/v1/models?limit=100");
        assert_eq!(target(&u("http://localhost:11434/v1/"), false, "chat").unwrap().as_str(), "http://localhost:11434/v1/chat/completions");
        assert!(target(&u("http://localhost:1"), false, "../admin").is_err());
    }

    #[test]
    fn plain_http_stays_at_home() {
        for s in ["http://localhost:1", "http://127.0.0.1:1", "http://192.168.1.5", "http://10.0.0.1", "http://[::1]:1", "http://box.local", "http://nas"] {
            assert!(near(&service(s).unwrap()), "{s}");
        }
        for s in ["http://example.com", "http://8.8.8.8", "http://localhost.example.com", "http://[2001:db8::1]"] {
            assert!(!near(&service(s).unwrap()), "{s}");
        }
    }

    #[test]
    fn the_computers_own_server_goes_as_it_is_set_up() {
        let u = |s: &str| service(s).unwrap();
        let own = u("http://100.64.0.1:8000/v1");
        assert!(may_go(&own, Some(&own)));
        assert!(!may_go(&own, None));
        assert!(!may_go(&u("http://100.64.0.2:8000/v1"), Some(&own)));
        assert!(!may_go(&u("http://100.64.0.1:9000/v1"), Some(&own)));
        assert!(may_go(&u("https://api.example.com/v1"), None));
    }

    #[test]
    fn characters_are_not_cut() {
        let all = "aä€😀z".as_bytes();
        let (mut buf, mut out) = (Vec::new(), String::new());
        for b in all {
            buf.push(*b);
            out.push_str(&whole(&mut buf));
        }
        assert_eq!(out, "aä€😀z");
        assert!(buf.is_empty());
    }

    /// The real store, with a made-up key under a name no service has. On Windows only: a build machine has no keyring.
    #[cfg(windows)]
    #[test]
    fn a_key_is_kept_and_forgotten() {
        let n = format!("3DHeat test {}", std::process::id());
        assert_eq!(store::get(&n), None);
        store::set(&n, "made-up ä").unwrap();
        assert_eq!(store::get(&n).as_deref(), Some("made-up ä"));
        store::set(&n, "another").unwrap();
        assert_eq!(store::get(&n).as_deref(), Some("another"));
        store::forget(&n).unwrap();
        assert_eq!(store::get(&n), None);
        store::forget(&n).unwrap();
    }
}
