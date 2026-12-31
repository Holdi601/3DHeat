//! The desktop app's way into someone else's session (`session_bridge` in the app): a listener
//! on this machine's loopback that passes the app window's requests and its WebSocket on to the
//! session server, as that server's own page would make them.
//!
//! A browser joins a session from the page the session server serves; the app's window is its
//! own page (its loopback server's), which a session server refuses (its WebSocket and HTTP
//! answer their own origin only), and whose WebView cannot accept the server's self-signed
//! certificate. The bridge speaks for the window: the server's origin on each request, the
//! server's certificate checked against the fingerprint the invite link carries (`&fp=`: a match
//! is the host's machine, no question asked; another certificate is refused) or, with no
//! fingerprint given, taken once and its SHA-256 fingerprint shown to the person to compare with
//! the host's (as a browser's certificate warning asks), and CORS for the window's origin only. It holds no token of its own: the window's requests carry theirs.

use axum::body::Body;
use hyper::body::Incoming;
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use sha2::{Digest, Sha256};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpStream;

/// Where a session server is: its scheme, host and port, from what a person types or an invite.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Remote {
    pub tls: bool,
    /// The host as in a URL (an IPv6 address in brackets).
    pub host: String,
    pub port: u16,
}

impl Remote {
    /// `https://192.168.1.20:7878/#join`, `192.168.1.20:7878`, `wss://host`, `http://127.0.0.1:7801`.
    /// No scheme: HTTPS (the session server's default).
    pub fn parse(text: &str) -> Result<Remote, String> {
        let t = text.trim();
        let (tls, rest) = match t.split_once("://") {
            Some((s, r)) => match s.to_ascii_lowercase().as_str() {
                "https" | "wss" => (true, r),
                "http" | "ws" => (false, r),
                _ => return Err(format!("not a session address: {t}")),
            },
            None => (true, t),
        };
        let auth = rest.split(['/', '?', '#']).next().unwrap_or("");
        if auth.is_empty() || auth.contains('@') {
            return Err(format!("not a session address: {t}"));
        }
        let (host, port) = if let Some(v6) = auth.strip_prefix('[') {
            let (h, after) = v6.split_once(']').ok_or_else(|| format!("not a session address: {t}"))?;
            (format!("[{h}]"), after.strip_prefix(':'))
        } else {
            match auth.rsplit_once(':') {
                Some((h, p)) => (h.to_string(), Some(p)),
                None => (auth.to_string(), None),
            }
        };
        let port = match port {
            Some(p) => p.parse::<u16>().map_err(|_| format!("not a port: {p}"))?,
            None if tls => 443,
            None => 80,
        };
        if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || ".-:[]".contains(c)) {
            return Err(format!("not a session address: {t}"));
        }
        Ok(Remote { tls, host, port })
    }

    /// `host:port`, as a `Host` header.
    pub fn authority(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }

    /// The server's own origin: what its pages send as `Origin`.
    pub fn origin(&self) -> String {
        let scheme = if self.tls { "https" } else { "http" };
        let default = if self.tls { 443 } else { 80 };
        if self.port == default {
            format!("{scheme}://{}", self.host)
        } else {
            format!("{scheme}://{}", self.authority())
        }
    }

    fn dial_host(&self) -> String {
        self.host.trim_start_matches('[').trim_end_matches(']').to_string()
    }
}

/// A running bridge: the address the window joins, and the server's certificate's fingerprint.
#[derive(Clone, Debug)]
pub struct Bridge {
    pub local: SocketAddr,
    pub remote: Remote,
    /// The SHA-256 of the server's certificate (`AA:BB:...`, as `3dheat serve` prints it); none over plain HTTP.
    pub fingerprint: Option<String>,
    /// The certificate was the one the invite link named.
    pub pinned: bool,
}

/// A fingerprint as an invite link carries it (`&fp=` 64 hex digits) or as printed (`AA:BB:...`),
/// in the printed form; None when it is not a SHA-256 fingerprint.
pub fn normal_fingerprint(text: &str) -> Option<String> {
    let hex: String = text.chars().filter(|c| *c != ':').collect::<String>().to_ascii_uppercase();
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| hex.as_bytes().chunks(2).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join(":"))
}

/// Takes the server's certificate whatever it is, keeping its fingerprint: the person compares it
/// with the host's, as with a browser's warning for a self-signed certificate. Pinned once seen:
/// a later connection with another certificate is refused.
#[derive(Debug)]
struct Pin {
    seen: Mutex<Option<String>>,
    schemes: Vec<SignatureScheme>,
}

fn fingerprint(der: &[u8]) -> String {
    Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
}

impl ServerCertVerifier for Pin {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let fp = fingerprint(end_entity.as_ref());
        let mut seen = self.seen.lock().unwrap();
        match seen.as_ref() {
            Some(s) if *s != fp => Err(rustls::Error::General("this is not the host's computer: its certificate does not match the invite link".into())),
            _ => {
                *seen = Some(fp);
                Ok(ServerCertVerified::assertion())
            }
        }
    }

    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &rustls::crypto::ring::default_provider().signature_verification_algorithms)
    }

    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &rustls::crypto::ring::default_provider().signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.schemes.clone()
    }
}

/// How long a connection to the server may take to open.
const DIAL: Duration = Duration::from_secs(10);

struct Link {
    remote: Remote,
    tls: Option<tokio_rustls::TlsConnector>,
    pin: Arc<Pin>,
    /// The window's origin: the only page whose requests are passed on.
    page: String,
}

trait Io: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Io for T {}

impl Link {
    async fn dial(&self) -> Result<Box<dyn Io>, String> {
        let tcp = tokio::time::timeout(DIAL, TcpStream::connect((self.remote.dial_host(), self.remote.port)))
            .await
            .map_err(|_| "the session server did not answer".to_string())?
            .map_err(|e| format!("the session server could not be reached ({e})"))?;
        let _ = tcp.set_nodelay(true);
        match &self.tls {
            None => Ok(Box::new(tcp)),
            Some(c) => {
                let name = ServerName::try_from(self.remote.dial_host()).map_err(|e| e.to_string())?;
                let s = tokio::time::timeout(DIAL, c.connect(name, tcp))
                    .await
                    .map_err(|_| "the session server did not answer".to_string())?
                    .map_err(|e| format!("no secure connection to the session server ({e})"))?;
                Ok(Box::new(s))
            }
        }
    }
}

/// Starts a bridge to `remote` for the window at `page_origin` (`http://127.0.0.1:PORT`): it
/// reaches the server once (the certificate's fingerprint), then listens on loopback. `expect`:
/// the fingerprint the invite link carries; only that certificate is let through.
pub async fn start(remote: &str, page_origin: &str, expect: Option<&str>) -> Result<Bridge, String> {
    let remote = Remote::parse(remote)?;
    let expect = match expect.map(str::trim).filter(|e| !e.is_empty()) {
        Some(e) => Some(normal_fingerprint(e).ok_or("the invite link's certificate fingerprint is damaged: copy the whole link again")?),
        None => None,
    };
    let pinned = expect.is_some();
    let _ = rustls::crypto::ring::default_provider().install_default();
    let pin = Arc::new(Pin {
        seen: Mutex::new(expect),
        schemes: rustls::crypto::ring::default_provider().signature_verification_algorithms.supported_schemes(),
    });
    let tls = remote.tls.then(|| {
        let cfg = rustls::ClientConfig::builder().dangerous().with_custom_certificate_verifier(pin.clone()).with_no_client_auth();
        tokio_rustls::TlsConnector::from(Arc::new(cfg))
    });
    let link_tls = tls.is_some();
    let link = Arc::new(Link { remote: remote.clone(), tls, pin, page: page_origin.trim_end_matches('/').to_string() });
    // Once now: unreachable or not TLS is said before anyone joins, and the certificate is seen.
    drop(link.dial().await?);
    let fingerprint = link.pin.seen.lock().unwrap().clone();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
    let local = listener.local_addr().map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        loop {
            let Ok((io, peer)) = listener.accept().await else { continue };
            if !peer.ip().is_loopback() {
                continue;
            }
            let link = link.clone();
            tokio::spawn(async move {
                let svc = hyper::service::service_fn(move |req| {
                    let link = link.clone();
                    async move { Ok::<_, std::convert::Infallible>(pass(&link, req).await) }
                });
                let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(io), svc).with_upgrades().await;
            });
        }
    });
    Ok(Bridge { local, remote, fingerprint, pinned: pinned && link_tls })
}

fn text(status: StatusCode, what: &str) -> Response<Body> {
    let mut r = Response::new(Body::from(what.to_string()));
    *r.status_mut() = status;
    r
}

/// The window's CORS: its origin only, its headers.
fn cors(h: &mut HeaderMap, page: &str) {
    if let Ok(v) = HeaderValue::from_str(page) {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, v);
    }
    h.insert(header::VARY, HeaderValue::from_static("origin"));
    h.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static("*"));
    // The window reads what it loads (pictures, video, files) from another of its own loopback ports.
    h.insert(HeaderName::from_static("cross-origin-resource-policy"), HeaderValue::from_static("cross-origin"));
}

/// Whether a request asks to become a WebSocket.
fn upgrade(h: &HeaderMap) -> bool {
    h.get(header::UPGRADE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

/// What the window takes from a session: data, pictures, video. Never a page of the server's, a frame, or a script:
/// on this address it would run as a page of this computer.
fn data_only(h: &HeaderMap) -> bool {
    let of = |name: &str| h.get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let dest = of("sec-fetch-dest");
    of("sec-fetch-mode") != "navigate" && matches!(dest.as_str(), "" | "empty" | "image" | "video" | "audio" | "track" | "websocket")
}

async fn pass(link: &Link, mut req: Request<Incoming>) -> Response<Body> {
    // Only the window's page, and what loads without an origin (a picture, a video); no other site's.
    match req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        Some(o) if o != link.page => return text(StatusCode::FORBIDDEN, "not this app's window"),
        _ => {}
    }
    if !data_only(req.headers()) {
        return text(StatusCode::FORBIDDEN, "this address is for the app's own window, not a page to open");
    }
    if req.method() == hyper::Method::OPTIONS {
        let mut r = text(StatusCode::NO_CONTENT, "");
        let h = r.headers_mut();
        cors(h, &link.page);
        h.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, HEAD, POST, PUT, DELETE, OPTIONS"));
        let asked = req.headers().get(header::ACCESS_CONTROL_REQUEST_HEADERS).cloned().unwrap_or(HeaderValue::from_static("authorization, content-type"));
        h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, asked);
        h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
        return r;
    }
    let ws = upgrade(req.headers());
    let client_up = ws.then(|| hyper::upgrade::on(&mut req));
    // As the server's own page asks it: its host, its origin; nothing of the window's.
    let (mut parts, body) = req.into_parts();
    let path = parts.uri.path_and_query().map(|p| p.as_str().to_string()).unwrap_or_else(|| "/".into());
    parts.uri = match path.parse() {
        Ok(u) => u,
        Err(_) => return text(StatusCode::BAD_REQUEST, "bad path"),
    };
    let h = &mut parts.headers;
    h.insert(header::HOST, HeaderValue::from_str(&link.remote.authority()).unwrap_or(HeaderValue::from_static("localhost")));
    if h.contains_key(header::ORIGIN) || ws {
        if let Ok(v) = HeaderValue::from_str(&link.remote.origin()) {
            h.insert(header::ORIGIN, v);
        }
    }
    h.remove(header::REFERER);
    h.insert(HeaderName::from_static("sec-fetch-site"), HeaderValue::from_static("same-origin"));
    let io = match link.dial().await {
        Ok(io) => io,
        Err(e) => return text(StatusCode::BAD_GATEWAY, &e),
    };
    let Ok((mut tx, conn)) = hyper::client::conn::http1::handshake::<_, Incoming>(TokioIo::new(io)).await else {
        return text(StatusCode::BAD_GATEWAY, "the session server broke the connection");
    };
    tokio::spawn(async move {
        let _ = conn.with_upgrades().await;
    });
    let mut resp = match tx.send_request(Request::from_parts(parts, body)).await {
        Ok(r) => r,
        Err(_) => return text(StatusCode::BAD_GATEWAY, "the session server broke the connection"),
    };
    if ws && resp.status() == StatusCode::SWITCHING_PROTOCOLS {
        let server_up = hyper::upgrade::on(&mut resp);
        let (parts, _) = resp.into_parts();
        if let Some(client_up) = client_up {
            tokio::spawn(async move {
                if let (Ok(a), Ok(b)) = (client_up.await, server_up.await) {
                    let (mut a, mut b) = (TokioIo::new(a), TokioIo::new(b));
                    let _ = tokio::io::copy_bidirectional(&mut a, &mut b).await;
                }
            });
        }
        return Response::from_parts(parts, Body::empty());
    }
    let (mut parts, body) = resp.into_parts();
    cors(&mut parts.headers, &link.page);
    Response::from_parts(parts, Body::new(body))
}

#[cfg(test)]
mod tests {
    use super::{normal_fingerprint, Remote};

    #[test]
    fn fingerprints_as_links_carry_them() {
        let hex = "ab".repeat(32);
        let printed = normal_fingerprint(&hex).unwrap();
        assert_eq!(printed.len(), 32 * 3 - 1);
        assert!(printed.starts_with("AB:AB:"));
        assert_eq!(normal_fingerprint(&printed).as_deref(), Some(printed.as_str()));
        assert!(normal_fingerprint("abc").is_none());
        assert!(normal_fingerprint(&"zz".repeat(32)).is_none());
    }

    #[test]
    fn addresses_people_type() {
        let r = |s: &str| Remote::parse(s).unwrap();
        assert_eq!(r("https://192.168.1.20:7878/#join"), Remote { tls: true, host: "192.168.1.20".into(), port: 7878 });
        assert_eq!(r("192.168.1.20:7878"), Remote { tls: true, host: "192.168.1.20".into(), port: 7878 });
        assert_eq!(r("http://127.0.0.1:7801"), Remote { tls: false, host: "127.0.0.1".into(), port: 7801 });
        assert_eq!(r("wss://[fd00::5]:7878/ws"), Remote { tls: true, host: "[fd00::5]".into(), port: 7878 });
        assert_eq!(r("https://session.example.org/#invite=ab").origin(), "https://session.example.org");
        assert_eq!(r("[fd00::5]:7878").origin(), "https://[fd00::5]:7878");
        assert!(Remote::parse("ftp://x").is_err());
        assert!(Remote::parse("https://user@host").is_err());
        assert!(Remote::parse("").is_err());
    }
}
