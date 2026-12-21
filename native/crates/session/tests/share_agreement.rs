//! Game assets of the catalogue folder in a session, through the gateway of a running server on loopback: nothing of
//! them reaches a member without the host's agreement, given for each item in this session; taken back, it ends at
//! once, also for a file on its way; a linked folder is followed to the place agreed to and no other; no member can
//! agree. Synthetic packs of two games and a level, the packs linked in from elsewhere.

use futures_util::{SinkExt, StreamExt};
use heat3d_session::auth::{self, Cost};
use heat3d_session::proto::{client_msg, server_msg, ClientMsg, Hello, Role, ServerMsg};
use heat3d_session::server::{start, Running, ServeConfig, ShareConfig};
use heat3d_session::share::Blocklist;
use heat3d_session::tls::TlsMode;
use prost::Message as _;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;

const PW: &str = "a sharing test password";
const SEA: &str = "model-packs/sea/model-pack.json";
const AIR: &str = "model-packs/air/model-pack.json";
const LEVEL: &str = "sea/harbour/harbour.glb";
/// Bigger than every buffer on the way: a member still fetches it when the host changes its mind.
const BIG: usize = 48 << 20;

fn link_dir(to: &Path, at: &Path) {
    #[cfg(windows)]
    {
        let w = |p: &Path| p.to_string_lossy().replace('/', "\\");
        assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J", &w(at), &w(to)]).output().unwrap().status.success());
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, at).unwrap();
}

fn unlink_dir(at: &Path) {
    #[cfg(windows)]
    std::fs::remove_dir(at).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(at).unwrap();
}

struct Folders {
    base: PathBuf,
}

impl Folders {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("heat3d-agreement-{}", auth::token()));
        let put = |p: &str, b: &[u8]| {
            let f = base.join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, b).unwrap();
        };
        for (game, fill) in [("sea", 1u8), ("air", 2), ("other", 3)] {
            let index = json!({ "format": "3dheat-model-pack", "version": 1, "game": game, "units": { "one": { "file": "one.glb" }, "big": { "file": "big.glb" } } });
            put(&format!("away/{game}/model-pack.json"), index.to_string().as_bytes());
            put(&format!("away/{game}/one.glb"), &[fill; 3000]);
            put(&format!("away/{game}/big.glb"), &vec![fill; if game == "sea" { BIG } else { 5000 }]);
        }
        put("away/private.glb", b"not an item");
        put(&format!("levels/{LEVEL}"), b"a level");
        std::fs::create_dir_all(base.join("levels/model-packs")).unwrap();
        for game in ["sea", "air"] {
            link_dir(&base.join("away").join(game), &base.join("levels/model-packs").join(game));
        }
        Self { base }
    }

    async fn serve(&self, agreed: &[&str]) -> Running {
        let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), self.base.join("state"));
        cfg.tls = TlsMode::Off;
        cfg.host_token = Some("ab".repeat(32));
        cfg.password = Some(PW.into());
        cfg.session.cost = Cost::TEST;
        cfg.session.max_per_addr = 64;
        cfg.session.waiting_room = false;
        cfg.share = Some(ShareConfig { root: self.base.join("levels"), blocklist: Blocklist::default(), agreed: agreed.iter().map(|s| s.to_string()).collect() });
        start(cfg).await.expect("server")
    }
}

impl Drop for Folders {
    fn drop(&mut self) {
        for game in ["sea", "air"] {
            unlink_dir(&self.base.join("levels/model-packs").join(game));
        }
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

type Ws = tokio_tungstenite::WebSocketStream<TcpStream>;

/// A joined member's token (the role `Welcome` names), and its connection (kept: a member is in while connected).
async fn join(r: &Running) -> (String, i32, Ws) {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let tcp = TcpStream::connect(r.addr).await.unwrap();
    let (mut ws, _) = tokio_tungstenite::client_async(format!("ws://{}/ws", r.addr).into_client_request().unwrap(), tcp).await.unwrap();
    let h = Hello { proto: 1, name: "mia".into(), password: PW.into(), client_key: auth::token(), ..Default::default() };
    ws.send(Message::Binary(ClientMsg { rid: 1, body: Some(client_msg::Body::Hello(h)) }.encode_to_vec().into())).await.unwrap();
    loop {
        let m = tokio::time::timeout(Duration::from_secs(10), ws.next()).await.expect("no welcome").unwrap().unwrap();
        if let Message::Binary(b) = m {
            if let Some(server_msg::Body::Welcome(w)) = ServerMsg::decode(b.as_ref()).ok().and_then(|m| m.body) {
                return (w.resume, w.role, ws);
            }
        }
    }
}

async fn open(r: &Running, method: &str, path: &str, token: &str, body: &str) -> TcpStream {
    let mut s = TcpStream::connect(r.addr).await.unwrap();
    let auth = if token.is_empty() { String::new() } else { format!("Authorization: Bearer {token}\r\n") };
    let req = format!("{method} {path} HTTP/1.1\r\nHost: {}\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", r.addr, body.len());
    s.write_all(req.as_bytes()).await.unwrap();
    s
}

/// The answer's status and body.
async fn ask(r: &Running, method: &str, path: &str, token: &str, body: Value) -> (u16, Vec<u8>) {
    let mut s = open(r, method, path, token, &if body.is_null() { String::new() } else { body.to_string() }).await;
    let mut b = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(30), s.read_to_end(&mut b)).await.expect("no answer in time");
    let head = b.windows(4).position(|w| w == b"\r\n\r\n").unwrap_or(b.len());
    let code = String::from_utf8_lossy(&b[..head]).split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    (code, b.get(head + 4..).unwrap_or_default().to_vec())
}

const SHARE: &str = "/__heat3d/share";

async fn host(r: &Running, path: &str, body: Value) -> (u16, Value) {
    let (code, b) = ask(r, if body.is_null() { "GET" } else { "POST" }, &format!("{SHARE}{path}"), &"ab".repeat(32), body).await;
    (code, serde_json::from_slice(&b).unwrap_or_default())
}

/// What the host's Share does with one item: the agreement, then the item on offer; its files as (path, hash).
async fn share(r: &Running, member: &str, path: &str, units: &[&str]) -> (String, Vec<(String, String)>) {
    let (code, a) = host(r, "/agree", json!({ "paths": [path], "rights": true })).await;
    assert_eq!((code, &a["agreed"]), (200, &json!([path])), "{a}");
    let mut req = json!({ "path": path });
    if !units.is_empty() {
        req["units"] = json!(units);
    }
    let (code, i) = host(r, "", req).await;
    assert_eq!(code, 200, "{i}");
    let manifest = i["item"]["manifest"].as_str().unwrap().to_string();
    let (code, m) = ask(r, "GET", &format!("/a/{manifest}"), member, Value::Null).await;
    assert_eq!(code, 200);
    let m: Value = serde_json::from_slice(&m).unwrap();
    let files = m["files"].as_array().unwrap().iter().map(|f| (f["path"].as_str().unwrap().to_string(), f["hash"].as_str().unwrap().to_string())).collect();
    (manifest, files)
}

async fn served(r: &Running, token: &str, hash: &str) -> u16 {
    ask(r, "GET", &format!("/a/{hash}"), token, Value::Null).await.0
}

async fn offered(r: &Running, token: &str) -> usize {
    let (code, b) = ask(r, "GET", "/api/shared", token, Value::Null).await;
    assert_eq!(code, 200);
    serde_json::from_slice::<Value>(&b).unwrap()["items"].as_array().unwrap().len()
}

fn sha(b: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

#[tokio::test]
async fn nothing_is_served_before_the_hosts_yes_and_no_member_can_give_it() {
    let f = Folders::new();
    let r = f.serve(&[]).await;
    let (member, role, _ws) = join(&r).await;
    assert_ne!(role, Role::Host as i32);
    let unit = sha(&[1u8; 3000]);
    // The host sees what there is (linked packs too); nothing is agreed to, shared or served.
    let (_, index) = host(&r, "", Value::Null).await;
    let items = index["items"].as_array().unwrap();
    assert!([SEA, AIR].iter().all(|p| items.iter().any(|i| i["path"] == *p && i["linked"] == true)), "{index}");
    assert_eq!((&index["agreed"], &index["shared"]), (&json!([]), &json!([])));
    for path in [SEA, AIR, LEVEL] {
        // Also when a page claims the confirmations of earlier versions.
        let (code, e) = host(&r, "", json!({ "path": path, "rights": true, "allow_extracted": true })).await;
        assert_eq!((code, &e["error"]), (403, &json!("not-agreed")), "{path}");
    }
    assert_eq!((offered(&r, &member).await, served(&r, &member, &unit).await), (0, 404));
    // Not ticked: no agreement.
    assert_eq!(host(&r, "/agree", json!({ "paths": [SEA] })).await.0, 403);
    // A member, someone who is in no session, and forged marks: refused, whatever they ask of it.
    for token in [member.as_str(), "", &"cd".repeat(32)] {
        for (path, body) in [("/agree", json!({ "paths": [SEA], "rights": true })), ("", json!({ "path": SEA })), ("/withdraw", json!({})), ("/pack", json!({ "path": SEA }))] {
            let (code, _) = ask(&r, "POST", &format!("{SHARE}{path}"), token, body).await;
            assert!(code == 401 || code == 403, "{path}: {code}");
        }
    }
    assert_eq!(host(&r, "", Value::Null).await.1["agreed"], json!([]));
    // Never outside the catalogue folder's items, whatever the host's page sends.
    let bad = ["model-packs/sea/../../../away/private.glb", "../away/private.glb", "model-packs/sea/one.glb", "model-packs\\sea\\model-pack.json", "/etc/passwd", "C:/Windows/win.ini"];
    let (_, a) = host(&r, "/agree", json!({ "paths": bad, "rights": true })).await;
    assert_eq!((&a["agreed"], a["refused"].as_array().unwrap().len()), (&json!([]), bad.len()));

    // Yes to one pack: its unit is served to the member, the other pack and the level still are not.
    let (_, files) = share(&r, &member, SEA, &["one"]).await;
    assert_eq!(files.iter().map(|f| f.0.as_str()).collect::<Vec<_>>(), ["model-pack.json", "one.glb"]);
    assert!(files.iter().any(|f| f.1 == unit));
    assert_eq!((offered(&r, &member).await, served(&r, &member, &unit).await, served(&r, "", &unit).await), (1, 200, 401));
    for p in ["/a/../../away/private.glb", "/a/..%2f..%2faway%2fprivate.glb", "/a/model-packs/sea/one.glb"] {
        assert_ne!(ask(&r, "GET", p, &member, Value::Null).await.1, b"not an item", "{p}");
    }
    // Another game's pack, another level: asked about again.
    for path in [AIR, LEVEL] {
        assert_eq!(host(&r, "", json!({ "path": path })).await.1["error"], "not-agreed");
    }
    // More of the same pack: the agreement is for the pack.
    assert_eq!(host(&r, "", json!({ "path": SEA, "units": ["one", "big"] })).await.0, 200);
    share(&r, &member, LEVEL, &[]).await;
    assert_eq!(offered(&r, &member).await, 2);
    r.stop().await;
    // The next session of the same server: nothing is agreed to.
    let r = f.serve(&[]).await;
    let (member, _, _ws) = join(&r).await;
    assert_eq!(host(&r, "", Value::Null).await.1["agreed"], json!([]));
    assert_eq!((offered(&r, &member).await, served(&r, &member, &unit).await), (0, 404));
    r.stop().await;
}

#[tokio::test]
async fn withdrawn_it_ends_at_once_also_for_a_file_on_its_way() {
    let f = Folders::new();
    let r = f.serve(&[]).await;
    let (member, _, _ws) = join(&r).await;
    let (manifest, files) = share(&r, &member, SEA, &[]).await;
    let (_, air) = share(&r, &member, AIR, &[]).await;
    let big = &files.iter().find(|f| f.0 == "big.glb").unwrap().1;
    // The member has read the beginning of the big model when the host takes the agreement back.
    let mut s = open(&r, "GET", &format!("/a/{big}"), &member, "").await;
    let mut got = vec![0u8; 1 << 20];
    s.read_exact(&mut got).await.unwrap();
    assert!(got.starts_with(b"HTTP/1.1 200"));
    // Nor does the member's browser keep it.
    let head = String::from_utf8_lossy(&got[..2000]).to_lowercase();
    assert!(head.contains("cache-control: no-store"), "{}", &head[..400]);
    // And its page may read what it holds in its own memory (a held file's `blob:` address).
    assert!(head.contains("connect-src 'self' blob:"), "{}", &head[..1200]);
    assert_eq!(host(&r, "/withdraw", json!({})).await.0, 204);
    let mut rest = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(20), s.read_to_end(&mut rest)).await.expect("the file is cut off");
    assert!(got.len() + rest.len() < BIG, "the rest was sent after all: {}", rest.len());
    for h in [&manifest, big, &files[0].1, &air[0].1] {
        assert_eq!(served(&r, &member, h).await, 404);
    }
    assert_eq!(offered(&r, &member).await, 0);
    assert_eq!(host(&r, "", json!({ "path": SEA })).await.1["error"], "not-agreed");
    // Yes again: served again. One item stopped: that one only.
    share(&r, &member, SEA, &["one"]).await;
    let (_, air) = share(&r, &member, AIR, &[]).await;
    let id = host(&r, "", Value::Null).await.1["shared"].as_array().unwrap().iter().find(|s| s["path"] == SEA).unwrap()["id"].clone();
    assert_eq!(host(&r, "/stop", json!({ "id": id })).await.0, 204);
    assert_eq!((served(&r, &member, &sha(&[1u8; 3000])).await, served(&r, &member, &air[0].1).await), (404, 200));
    r.stop().await;
}

#[tokio::test]
async fn a_link_led_elsewhere_afterwards_is_refused() {
    let f = Folders::new();
    let r = f.serve(&[]).await;
    let (member, _, _ws) = join(&r).await;
    let (manifest, files) = share(&r, &member, AIR, &[]).await;
    share(&r, &member, LEVEL, &[]).await;
    assert_eq!(served(&r, &member, &files[0].1).await, 200);
    let link = f.base.join("levels/model-packs/air");
    unlink_dir(&link);
    link_dir(&f.base.join("away/other"), &link);
    // At once, for the files known by hash as for the new folder's.
    for h in files.iter().map(|x| &x.1).chain([&manifest]) {
        assert_eq!(served(&r, &member, h).await, 404);
    }
    assert_eq!(served(&r, &member, &sha(&[3u8; 3000])).await, 404);
    assert_eq!(host(&r, "", json!({ "path": AIR })).await.0, 403);
    // The host's list knows it, the level stays shared; the new place needs a yes of its own.
    let (_, index) = host(&r, "", Value::Null).await;
    assert_eq!((&index["agreed"], index["shared"].as_array().unwrap().len()), (&json!([LEVEL]), 1));
    assert_eq!(offered(&r, &member).await, 1);
    share(&r, &member, AIR, &[]).await;
    assert_eq!(served(&r, &member, &sha(&[3u8; 3000])).await, 200);
    r.stop().await;
}

/// `share.rightsConfirmed` with `share.items` in the local configuration, on a server nobody hosts from a page.
#[tokio::test]
async fn a_server_on_its_own_shares_what_its_configuration_agrees_to_and_nothing_else() {
    let f = Folders::new();
    let r = f.serve(&["model-packs/air", "model-packs/none", LEVEL]).await;
    let (member, _, _ws) = join(&r).await;
    let mut n = 0;
    for _ in 0..100 {
        n = offered(&r, &member).await;
        if n == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(n, 2);
    assert_eq!((served(&r, &member, &sha(&[2u8; 3000])).await, served(&r, &member, &sha(&[1u8; 3000])).await), (200, 404));
    r.stop().await;
}
