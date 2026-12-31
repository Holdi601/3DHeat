//! The signalling, mounted in the session server at `/__heat3d/video` as a
//! member service: the gateway forwards a request only with a joined member's
//! token, and names who it is (`x-heat3d-member`, `x-heat3d-role`), what the
//! role may have (`x-heat3d-video-limit`) and where it is (`x-heat3d-peer`,
//! `x-heat3d-lan`). A request without those never came through the gateway:
//! refused.
//!
//! - `POST /info`: whether the host sends video, and the codecs it encodes;
//! - `POST /offer`: the page's SDP offer, codecs and first camera; the answer;
//! - `POST /renew`: keeps the member's stream (every few seconds; it ends 15 s after the last);
//! - `POST /stop`: ends it;
//! - `POST /stats`: the streams' numbers, for the host only.

use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, OnceLock};

use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;

use crate::encode::{self, Codec};
use crate::host::VideoHost;
use crate::stream::{self, Offer};
use crate::view::{RoleLimit, ViewParams};

/// The gateway's headers (it strips any a client sends; `to_core` copies none of these).
pub const MEMBER: &str = "x-heat3d-member";
pub const ROLE: &str = "x-heat3d-role";
pub const LIMIT: &str = "x-heat3d-video-limit";
pub const PEER: &str = "x-heat3d-peer";
pub const LAN: &str = "x-heat3d-lan";
/// The member's connection came straight to this server (no proxy or tunnel in between), and the
/// address it named (its Host header: the DynDNS name or address and the forwarded port).
pub const DIRECT: &str = "x-heat3d-direct";
pub const REACHED: &str = "x-heat3d-reached";

/// Who asks, as the gateway named them.
#[derive(Clone, Debug)]
pub struct Who {
    pub member: u64,
    pub role: String,
    pub limit: RoleLimit,
    pub peer: IpAddr,
    pub lan: bool,
    pub direct: bool,
    pub reached: Option<String>,
}

pub fn who(h: &HeaderMap) -> Option<Who> {
    let s = |k: &str| h.get(k).and_then(|v| v.to_str().ok());
    Some(Who {
        member: s(MEMBER)?.parse().ok()?,
        role: s(ROLE)?.to_owned(),
        limit: RoleLimit::parse(s(LIMIT)?)?,
        peer: s(PEER)?.parse().ok()?,
        lan: s(LAN)? == "1",
        direct: s(DIRECT) == Some("1"),
        reached: s(REACHED).map(str::to_owned),
    })
}

/// A refusal: the host's words, and a short code the page turns into its own (`kind`:
/// session, lan, bad, off, full, asked, viewport, start, none, host).
fn refuse_as(code: StatusCode, kind: &str, why: &str) -> Response {
    (code, Json(serde_json::json!({ "error": why, "code": kind }))).into_response()
}

fn refuse(code: StatusCode, why: &str) -> Response {
    let kind = match code {
        StatusCode::FORBIDDEN => "session",
        StatusCode::BAD_REQUEST => "bad",
        StatusCode::NOT_FOUND => "none",
        _ => "start",
    };
    refuse_as(code, kind, why)
}

pub fn router(host: Arc<VideoHost>) -> Router {
    Router::new()
        .route("/info", post(info))
        .route("/offer", post(offer))
        .route("/renew", post(renew))
        .route("/stop", post(stop))
        .route("/stats", post(stats))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(host)
}

fn codecs() -> &'static Vec<(Codec, bool)> {
    static C: OnceLock<Vec<(Codec, bool)>> = OnceLock::new();
    C.get_or_init(encode::codecs)
}

async fn info(State(host): State<Arc<VideoHost>>, headers: HeaderMap) -> Response {
    let Some(w) = who(&headers) else { return refuse(StatusCode::FORBIDDEN, "not through the session") };
    let list = tokio::task::spawn_blocking(codecs).await.map(|c| c.clone()).unwrap_or_default();
    let ready = host.source().is_some_and(|s| s.ready());
    let path = media_path(&w, &host).await;
    Json(serde_json::json!({
        "available": ready && host.enabled() && !list.is_empty(),
        "viewport": ready,
        "max": host.max_streams(), "running": host.running(), "encoded": host.encoded(),
        // Whether the pictures reach this member (`lan`: kept as the page's name for it), and how.
        "lan": path.is_some(),
        "path": path.map(|p| if p.udp { "lan" } else { "tcp" }),
        "codecs": list.iter().map(|(c, hw)| serde_json::json!({ "codec": c, "hardware": hw })).collect::<Vec<_>>(),
        "limit": { "width": w.limit.width, "height": w.limit.height, "fps": w.limit.fps, "kbps": w.limit.kbps },
    }))
    .into_response()
}

#[derive(Deserialize)]
struct Camera {
    view: Vec<f32>,
    fov: f32,
    #[serde(default)]
    ortho: bool,
    #[serde(default, rename = "orthoHeight")]
    ortho_height: f32,
    width: u32,
    height: u32,
    /// The member's own "Figure detail distance" (0: the host's).
    #[serde(default)]
    detail: f32,
}

#[derive(Deserialize)]
struct OfferBody {
    offer: str0m::change::SdpOffer,
    #[serde(default)]
    codecs: Vec<String>,
    camera: Camera,
    /// It follows the host's camera: the shared stream.
    #[serde(default)]
    follow: bool,
}

async fn offer(State(host): State<Arc<VideoHost>>, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    let Some(w) = who(&headers) else { return refuse(StatusCode::FORBIDDEN, "not through the session") };
    let Some(path) = media_path(&w, &host).await else {
        return refuse_as(StatusCode::FORBIDDEN, "lan", "video needs the local network or a direct connection to the host's port (not through a tunnel or proxy)");
    };
    let Ok(b) = serde_json::from_slice::<OfferBody>(&body) else { return refuse(StatusCode::BAD_REQUEST, "not an offer") };
    // FEC's payload types from the offer's own text (str0m's reading drops them for video).
    let fec = serde_json::from_slice::<serde_json::Value>(&body).ok().and_then(|v| v["offer"]["sdp"].as_str().and_then(crate::fec::from_offer));
    let Ok(view) = <[f32; 16]>::try_from(b.camera.view.as_slice()) else { return refuse(StatusCode::BAD_REQUEST, "the camera's view") };
    let c = ViewParams { view, fov: b.camera.fov, ortho: b.camera.ortho, ortho_height: b.camera.ortho_height, width: b.camera.width, height: b.camera.height, seq: 0, sent_ms: 0.0, follow_host: false, detail: b.camera.detail };
    // The same checks as every camera message (finite, in range, within the role's size).
    let Some(view) = ViewParams::decode(&c.encode(), &w.limit) else { return refuse(StatusCode::BAD_REQUEST, "the camera") };
    let mut list: Vec<Codec> = b.codecs.iter().take(8).filter_map(|s| Codec::parse(s)).collect();
    if list.is_empty() {
        list.push(Codec::H264);
    }
    if !host.enabled() {
        return refuse_as(StatusCode::SERVICE_UNAVAILABLE, "off", "the host has video streams off");
    }
    if host.source().is_none() {
        return refuse_as(StatusCode::SERVICE_UNAVAILABLE, "viewport", "the host's native viewport is not running (Settings > Native viewport)");
    }
    let h = host.clone();
    let follow = b.follow;
    let r = tokio::task::spawn_blocking(move || stream::start(&h, w.member, w.limit, w.peer, Offer { sdp: b.offer, codecs: list, view, follow, path, fec })).await;
    match r {
        Ok(Ok(a)) => Json(a).into_response(),
        Ok(Err(e)) => refuse_as(if e.code == "bad" { StatusCode::BAD_REQUEST } else { StatusCode::SERVICE_UNAVAILABLE }, e.code, &e.why),
        Err(_) => refuse(StatusCode::INTERNAL_SERVER_ERROR, "the stream did not start"),
    }
}

/// How the pictures reach the member: on the LAN, UDP straight to the stream's socket (and the
/// session's TCP port as the fallback the browser takes by itself when UDP is blocked); from the
/// internet straight to this server's port (DynDNS / forwarded port), over that same TCP port
/// (`tcp.rs`); through a tunnel or proxy (Cloudflare, an own reverse proxy) only HTTP gets
/// through: none. With the public UDP port open (`udp.rs`) the answer names it too, at the same
/// address and port number, and the browser takes it where the router forwards it.
async fn media_path(w: &Who, host: &VideoHost) -> Option<stream::Path> {
    let (reached, peer) = (w.reached.clone(), w.peer);
    let reached_tcp = async move { tokio::task::spawn_blocking(move || reached_addr(&reached?, peer)).await.ok().flatten() };
    if w.lan {
        // UDP first; the session's own TCP port (which the member reached already) where UDP does
        // not get through, as when this PC's firewall lets the session in but not the video's UDP.
        let tcp = if w.direct { reached_tcp.await } else { None };
        return Some(stream::Path { tcp, ..stream::Path::LAN });
    }
    if !w.direct {
        return None;
    }
    let tcp = reached_tcp.await?;
    Some(stream::Path { udp: false, tcp: Some(tcp), udp_public: host.public_udp_port().map(|_| tcp) })
}

/// The address a member outside the LAN reached this server at (`host[:port]` as its Host header
/// named it; 443 when it names none), resolved: of the member's own family where it has one.
pub fn reached_addr(reached: &str, peer: IpAddr) -> Option<SocketAddr> {
    use std::net::ToSocketAddrs;
    let r = reached.trim();
    if r.is_empty() || r.len() > 255 || !r.bytes().all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b)) {
        return None;
    }
    let named_port = r.parse::<SocketAddr>().is_ok() || r.rsplit_once(':').is_some_and(|(h, p)| !h.contains(':') && !h.is_empty() && p.parse::<u16>().is_ok());
    let with_port = if named_port {
        r.to_owned()
    } else if r.starts_with('[') || !r.contains(':') {
        format!("{r}:443")
    } else {
        format!("[{r}]:443")
    };
    let all: Vec<SocketAddr> = with_port.to_socket_addrs().ok()?.filter(|a| !a.ip().is_unspecified() && a.port() != 0).collect();
    let v4 = peer.to_canonical().is_ipv4();
    all.iter().find(|a| a.is_ipv4() == v4).or(all.first()).copied()
}

async fn renew(State(host): State<Arc<VideoHost>>, headers: HeaderMap) -> Response {
    let Some(w) = who(&headers) else { return refuse(StatusCode::FORBIDDEN, "not through the session") };
    if host.renew(w.member) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        refuse(StatusCode::NOT_FOUND, "no stream")
    }
}

async fn stop(State(host): State<Arc<VideoHost>>, headers: HeaderMap) -> Response {
    let Some(w) = who(&headers) else { return refuse(StatusCode::FORBIDDEN, "not through the session") };
    host.stop(w.member);
    StatusCode::NO_CONTENT.into_response()
}

async fn stats(State(host): State<Arc<VideoHost>>, headers: HeaderMap) -> Response {
    match who(&headers) {
        Some(w) if w.role == "host" => Json(host.stats_json()).into_response(),
        _ => refuse_as(StatusCode::FORBIDDEN, "host", "the host's only"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    fn req(path: &str, headers: &[(&str, &str)], body: &str) -> Request<Body> {
        let mut r = Request::post(path).header("content-type", "application/json");
        for (k, v) in headers {
            r = r.header(*k, *v);
        }
        r.body(Body::from(body.to_owned())).unwrap()
    }

    #[test]
    fn the_address_a_member_reached_the_server_at() {
        let v4: IpAddr = "203.0.113.5".parse().unwrap();
        assert_eq!(reached_addr("127.0.0.1:7979", v4), Some("127.0.0.1:7979".parse().unwrap()));
        assert_eq!(reached_addr("127.0.0.1", v4), Some("127.0.0.1:443".parse().unwrap()), "no port: HTTPS's");
        assert_eq!(reached_addr("[::1]:8443", v4), Some("[::1]:8443".parse().unwrap()));
        assert_eq!(reached_addr("::1", v4), Some("[::1]:443".parse().unwrap()));
        assert_eq!(reached_addr("localhost:9000", v4).map(|a| a.port()), Some(9000));
        for bad in ["", "a b:1", "x/y:1", "0.0.0.0:80", "127.0.0.1:0", &"a".repeat(300)] {
            assert_eq!(reached_addr(bad, v4), None, "{bad}");
        }
    }

    const MEMBER_OK: [(&str, &str); 5] = [(MEMBER, "7"), (ROLE, "viewer"), (LIMIT, "1280,720,30,4000"), (PEER, "192.168.1.20"), (LAN, "1")];

    #[tokio::test]
    async fn only_through_the_gateway_and_by_role() {
        let r = router(Arc::new(VideoHost::new(4)));
        for path in ["/info", "/offer", "/renew", "/stop", "/stats"] {
            let res = r.clone().oneshot(req(path, &[], "{}")).await.unwrap();
            assert_eq!(res.status(), StatusCode::FORBIDDEN, "{path} without the gateway's headers");
        }
        // A broken limit header: as if not through the gateway.
        let bad = [(MEMBER, "7"), (ROLE, "viewer"), (LIMIT, "99999,1,1,1"), (PEER, "192.168.1.20"), (LAN, "1")];
        assert_eq!(r.clone().oneshot(req("/info", &bad, "{}")).await.unwrap().status(), StatusCode::FORBIDDEN);
        // Statistics are the host's.
        assert_eq!(r.clone().oneshot(req("/stats", &MEMBER_OK, "{}")).await.unwrap().status(), StatusCode::FORBIDDEN);
        let host = [(MEMBER, "1"), (ROLE, "host"), (LIMIT, "2560,1440,60,16000"), (PEER, "127.0.0.1"), (LAN, "1")];
        assert_eq!(r.clone().oneshot(req("/stats", &host, "{}")).await.unwrap().status(), StatusCode::OK);
        // Not on the LAN: no media (no TURN).
        let away = [(MEMBER, "7"), (ROLE, "viewer"), (LIMIT, "1280,720,30,4000"), (PEER, "203.0.113.5"), (LAN, "0")];
        let res = r.clone().oneshot(req("/offer", &away, "{}")).await.unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);
        // With a code the page puts in its own words.
        let body = axum::body::to_bytes(res.into_body(), 4096).await.unwrap();
        let j: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(j["code"], "lan");
        // Garbage offers and cameras.
        assert_eq!(r.clone().oneshot(req("/offer", &MEMBER_OK, "{\"x\":1}")).await.unwrap().status(), StatusCode::BAD_REQUEST);
        let nan_cam = r#"{"offer":{"type":"offer","sdp":"v=0"},"camera":{"view":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],"fov":500,"width":800,"height":600}}"#;
        let res = r.clone().oneshot(req("/offer", &MEMBER_OK, nan_cam)).await.unwrap();
        assert!(res.status() == StatusCode::BAD_REQUEST, "{:?}", res.status());
        // A body over the limit.
        let big = "x".repeat(70 * 1024);
        assert_eq!(r.clone().oneshot(req("/offer", &MEMBER_OK, &big)).await.unwrap().status(), StatusCode::PAYLOAD_TOO_LARGE);
        // No viewport: refused (the cap and the source come before any socket).
        assert_eq!(r.clone().oneshot(req("/renew", &MEMBER_OK, "")).await.unwrap().status(), StatusCode::NOT_FOUND);
    }
}
