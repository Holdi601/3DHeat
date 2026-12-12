//! A stand-in host for measuring the video path in a real browser, without the app: a busy
//! picture (a noisy band, so the encoder spends its bitrate, and a bar the member's camera
//! moves) drawn at the stream's rate, encoded and sent as the app sends a member's own view.
//! Driven by `native/tools/probe-video-link.mjs`.
//!
//!   cargo run -p heat3d-video --release --example video_bench -- --port 7990
//!        [--delay-ms 50] [--jitter-ms 20] [--loss 0.02] [--block-udp] [--limit 1280,720,30,4000]
//!
//! - `GET /`: a page that offers to receive (`?codec=h264|av1&transport=udp|tcp&seconds=20`),
//!   moves its camera every frame and measures; its result lands in `window.result`;
//! - `POST /offer`: the page's offer; the answer (its candidate through the impairing relay);
//! - `POST /stats`: the host's figures for the streams.
//!
//! The port also takes ICE-TCP (a STUN frame where HTTP would start) as the session server
//! does (`heat3d_video::tcp`). `--delay-ms`/`--loss` put a relay in front of the stream in both
//! directions: UDP packets each held that long and dropped at that rate; TCP chunks held that
//! long, and at that rate one held a retransmission longer (2 x delay + 200 ms) with all after
//! it (TCP's head-of-line wait). `--jitter-ms` adds 0 to that much more to each packet, never
//! passing the one ahead (a queue on the way), or with `--reorder` passing it (a route over several
//! paths: the receiver reports' loss reads high, the transport feedback's does not). `--block-udp` drops every UDP
//! packet (a firewall that blocks UDP): with `transport=both` the browser must fall back to TCP.
//! `--drop-first` drops the second packet of every frame on the way to the browser (FEC's check),
//! `--drop-fec` the packet after each frame's last (marked) one: its first FEC packet.
//! `--fec-gone-ms 3000` drops such an FEC packet with every copy of it that often (only its
//! resend repairs it: does the picture go on?).
//! FEC follows `HEAT3D_VIDEO_FEC` (off, a rate 0-1, or by the link) and the page's `fec=0|1`.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use heat3d_video::encode::{self, Codec};
use heat3d_video::stream::{self, Offer, Path};
use heat3d_video::{Frame, FrameSink, FrameSource, RoleLimit, VideoHost, ViewParams};
use parking_lot::Mutex;

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter().position(|x| x == &format!("--{name}")).and_then(|i| a.get(i + 1).cloned())
}

/// Draws the member's view: a noisy band and a bar placed by the camera, the camera's seq and send time with it.
struct Busy {
    views: Arc<Mutex<Vec<(u64, ViewParams, Arc<AtomicU64>, Arc<AtomicBool>)>>>,
}

impl FrameSource for Busy {
    fn open(&self, id: u64, view: ViewParams, fps: u32, sink: FrameSink) -> Result<(), String> {
        let stop = Arc::new(AtomicBool::new(false));
        let rate = Arc::new(AtomicU64::new(fps.max(1) as u64));
        self.views.lock().push((id, view, rate.clone(), stop.clone()));
        let views = self.views.clone();
        std::thread::spawn(move || {
            let mut seed = 0x9e37_79b9u32;
            let mut due = Instant::now();
            let mut n = 0u32;
            while !stop.load(Ordering::SeqCst) {
                let Some(v) = views.lock().iter().find(|x| x.0 == id).map(|x| x.1) else { return };
                let t0 = Instant::now();
                let (w, h) = (v.width as usize, v.height as usize);
                let mut nv12 = vec![128u8; w * h * 3 / 2];
                for (i, b) in nv12[..w * h].iter_mut().enumerate() {
                    *b = (16 + ((i % w) + (i / w) + n as usize) * 200 / (w + h)) as u8;
                }
                // Noise in the top sixth (moves every frame: the encoder's bitrate is used).
                for b in &mut nv12[..w * h / 6] {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    *b = 16 + (seed % 200) as u8;
                }
                // The camera's bar.
                let x0 = ((v.view[12].rem_euclid(1.0)) * (w as f32 - 40.0)) as usize;
                for y in h / 3..h {
                    for x in x0..(x0 + 40).min(w) {
                        nv12[y * w + x] = 235;
                    }
                }
                sink(Frame {
                    width: v.width,
                    height: v.height,
                    nv12,
                    seq: v.seq,
                    sent_ms: v.sent_ms,
                    drawn: t0,
                    render_ms: t0.elapsed().as_secs_f32() * 1e3,
                    view_proj: [0.5; 16],
                });
                n += 1;
                due += Duration::from_micros(1_000_000 / rate.load(Ordering::Relaxed).max(1));
                let now = Instant::now();
                if due < now {
                    due = now;
                }
                std::thread::sleep(due - now);
            }
        });
        Ok(())
    }
    fn update(&self, id: u64, view: ViewParams) {
        if let Some(x) = self.views.lock().iter_mut().find(|x| x.0 == id) {
            x.1 = view;
        }
    }
    fn set_fps(&self, id: u64, fps: u32) {
        if let Some(x) = self.views.lock().iter().find(|x| x.0 == id) {
            x.2.store(fps.max(1) as u64, Ordering::Relaxed);
        }
    }
    fn close(&self, id: u64) {
        for x in self.views.lock().iter().filter(|x| x.0 == id) {
            x.3.store(true, Ordering::SeqCst);
        }
    }
}

#[derive(Clone, Copy)]
struct Impair {
    delay: Duration,
    jitter: Duration,
    loss: f64,
    /// Drop the second RTP packet of every new frame on its way to the browser (`--drop-first`):
    /// a loss FEC can always repair, so a working FEC shows as pictures not waiting a round trip.
    drop_first: bool,
    /// Drop the first packet after each frame's last media packet (its first FEC packet, `--drop-fec`).
    drop_fec: bool,
    /// Jitter lets packets pass each other (`--reorder`): a route over several paths.
    reorder: bool,
    /// Every this often an FEC packet lost with all its copies (`--fec-gone-ms`): only a resend repairs it.
    fec_gone: Option<Duration>,
}

fn rand01(seed: &mut u64) -> f64 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    (*seed >> 11) as f64 / (1u64 << 53) as f64
}

/// A UDP relay: the browser sends to it, it sends on to `to` from its own socket and back; each
/// packet held `delay`, dropped at `loss`. Returns the port the browser should use.
fn udp_relay(to: SocketAddr, im: Impair) -> u16 {
    let front = UdpSocket::bind("127.0.0.1:0").unwrap();
    let back = UdpSocket::bind("127.0.0.1:0").unwrap();
    let port = front.local_addr().unwrap().port();
    let browser: Arc<Mutex<Option<SocketAddr>>> = Arc::default();
    let queue: Arc<Mutex<VecDeque<(Instant, bool, Vec<u8>)>>> = Arc::default();
    let (f2, b2, q2, br2) = (front.try_clone().unwrap(), back.try_clone().unwrap(), queue.clone(), browser.clone());
    // Out of the queue when due.
    std::thread::spawn(move || loop {
        let next = q2.lock().front().map(|x| x.0);
        match next {
            Some(t) if t <= Instant::now() => {
                let (_, up, data) = q2.lock().pop_front().unwrap();
                if up {
                    let _ = b2.send_to(&data, to);
                } else if let Some(b) = *br2.lock() {
                    let _ = f2.send_to(&data, b);
                }
            }
            _ => std::thread::sleep(Duration::from_micros(300)),
        }
    });
    for (sock, up) in [(front, true), (back, false)] {
        let (q, br) = (queue.clone(), browser.clone());
        std::thread::spawn(move || {
            let mut seed = if up { 0x1234_5678_9abc } else { 0xfeed_beef_cafe };
            let mut buf = vec![0u8; 2000];
            let mut newest_ts: Option<u32> = None;
            let mut in_frame = 0u32;
            let mut marked = false;
            let mut last = Instant::now();
            // `--fec-gone-ms`: the FEC packet (every copy of it) to drop, and when the next is due.
            let mut gone: Option<[u8; 6]> = None;
            let mut gone_due = Instant::now() + Duration::from_secs(6);
            let mut after_mark = false;
            while let Ok((n, from)) = sock.recv_from(&mut buf) {
                if up {
                    *br.lock() = Some(from);
                }
                // SRTP (version 2, not RTCP's 192-223 second byte): the frame's time is clear text;
                // resends carry an older one and are never dropped.
                let rtp = !up && n >= 12 && buf[0] >> 6 == 2 && !(192..=223).contains(&buf[1]);
                if let (true, Some(every)) = (rtp, im.fec_gone) {
                    // Sequence number and SSRC: the same in every copy, not in a resend (RTX).
                    let id = [buf[2], buf[3], buf[8], buf[9], buf[10], buf[11]];
                    if gone == Some(id) {
                        continue;
                    }
                    // The packet after a frame's last (marked) one, of that frame: its first FEC packet.
                    let ts = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
                    let fec = after_mark && Some(ts) == newest_ts;
                    after_mark = buf[1] & 0x80 != 0;
                    if newest_ts.is_none_or(|t| ts > t) {
                        newest_ts = Some(ts);
                    }
                    if fec && Instant::now() >= gone_due {
                        gone = Some(id);
                        gone_due = Instant::now() + every;
                        continue;
                    }
                }
                if (im.drop_first || im.drop_fec) && rtp {
                    let ts = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
                    if newest_ts.is_none_or(|t| ts > t) {
                        newest_ts = Some(ts);
                        in_frame = 0;
                        marked = false;
                    }
                    if im.drop_fec && Some(ts) == newest_ts {
                        if marked {
                            marked = false;
                            in_frame = u32::MAX;
                            continue;
                        }
                        marked = in_frame != u32::MAX && buf[1] & 0x80 != 0;
                    }
                    if im.drop_first && Some(ts) == newest_ts {
                        in_frame += 1;
                        // The second (the first may carry a key frame's parameter sets, which the
                        // browser needs before the rest; a key frame without them is asked again).
                        if in_frame == 2 {
                            continue;
                        }
                    }
                }
                if rand01(&mut seed) < im.loss {
                    continue;
                }
                // Jitter as a queue on the way that grows and shrinks: the delay varies, the order
                // stays (packets passing each other at random make Chrome report 15-40 % loss).
                let mut at = Instant::now() + im.delay + im.jitter.mul_f64(rand01(&mut seed));
                if !im.reorder {
                    at = at.max(last);
                }
                last = at;
                let mut q = q.lock();
                let i = q.iter().rposition(|x| x.0 <= at).map_or(0, |i| i + 1);
                q.insert(i, (at, up, buf[..n].to_vec()));
            }
        });
    }
    port
}

/// A TCP relay to `to`: chunks held `delay`; at `loss` one is held a retransmission longer, and all after it.
fn tcp_relay(to: SocketAddr, im: Impair) -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for c in l.incoming().flatten() {
            let Ok(s) = TcpStream::connect(to) else { continue };
            let _ = (c.set_nodelay(true), s.set_nodelay(true));
            for (mut a, mut b, seed) in [(c.try_clone().unwrap(), s.try_clone().unwrap(), 7u64), (s, c, 99u64)] {
                let q: Arc<Mutex<VecDeque<(Instant, Vec<u8>)>>> = Arc::default();
                let q2 = q.clone();
                let done = Arc::new(AtomicBool::new(false));
                let d2 = done.clone();
                std::thread::spawn(move || loop {
                    let next = q2.lock().front().map(|x| x.0);
                    match next {
                        Some(t) if t <= Instant::now() => {
                            let (_, data) = q2.lock().pop_front().unwrap();
                            if b.write_all(&data).is_err() {
                                return;
                            }
                        }
                        None if d2.load(Ordering::SeqCst) => {
                            let _ = b.shutdown(std::net::Shutdown::Both);
                            return;
                        }
                        _ => std::thread::sleep(Duration::from_micros(300)),
                    }
                });
                std::thread::spawn(move || {
                    let mut seed = seed;
                    let mut buf = vec![0u8; 1500];
                    let mut last = Instant::now();
                    while let Ok(n) = a.read(&mut buf) {
                        if n == 0 {
                            break;
                        }
                        let mut at = Instant::now() + im.delay + im.jitter.mul_f64(rand01(&mut seed));
                        if rand01(&mut seed) < im.loss {
                            at += im.delay * 2 + Duration::from_millis(200);
                        }
                        // In order: never before the chunk ahead of it.
                        at = at.max(last);
                        last = at;
                        q.lock().push_back((at, buf[..n].to_vec()));
                    }
                    done.store(true, Ordering::SeqCst);
                });
            }
        }
    });
    port
}

struct App {
    host: Arc<VideoHost>,
    im: Impair,
    block_udp: bool,
    limit: RoleLimit,
    port: u16,
    next: AtomicU64,
}

async fn offer(State(app): State<Arc<App>>, body: axum::body::Bytes) -> Response {
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    let Ok(sdp) = serde_json::from_value::<str0m::change::SdpOffer>(v["offer"].clone()) else {
        return (axum::http::StatusCode::BAD_REQUEST, "offer").into_response();
    };
    let codec = Codec::parse(v["codec"].as_str().unwrap_or("h264")).unwrap_or(Codec::H264);
    let fec = v["offer"]["sdp"].as_str().and_then(heat3d_video::fec::from_offer);
    // tcp: over the port's TCP only; pubudp: the public UDP port too (the browser picks).
    let pubudp = v["transport"] == "pubudp";
    // both: the LAN's UDP and the port's TCP (as a LAN member gets them; UDP first).
    let both = v["transport"] == "both";
    let tcp = v["transport"] == "tcp" || pubudp || both;
    let mut view = [0f32; 16];
    (view[0], view[5], view[10], view[15]) = (1.0, 1.0, 1.0, 1.0);
    let (w, h) = (v["width"].as_u64().unwrap_or(1280) as u32, v["height"].as_u64().unwrap_or(720) as u32);
    let cam = ViewParams {
        view,
        fov: 50.0,
        ortho: false,
        ortho_height: 0.0,
        width: w,
        height: h,
        seq: 0,
        sent_ms: 0.0,
        follow_host: false,
        detail: 0.0,
    };
    let lossy = app.im.delay > Duration::ZERO || app.im.jitter > Duration::ZERO || app.im.loss > 0.0 || app.im.drop_first || app.im.drop_fec || app.im.fec_gone.is_some();
    let udp_im = if app.block_udp { Impair { loss: 1.0, ..app.im } } else { app.im };
    // TCP: the relay's port stands for the forwarded port (it passes on to this server's).
    let tcp_at = tcp.then(|| {
        SocketAddr::new(
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            if lossy { tcp_relay(SocketAddr::from(([127, 0, 0, 1], app.port)), app.im) } else { app.port },
        )
    });
    let udp_public = pubudp.then(|| {
        let p = app.host.public_udp_port().unwrap_or(0);
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), if lossy || app.block_udp { udp_relay(SocketAddr::from(([127, 0, 0, 1], p)), udp_im) } else { p })
    });
    let path = Path { udp: !tcp || both, tcp: tcp_at, udp_public };
    let member = app.next.fetch_add(1, Ordering::SeqCst);
    let (host, limit, im) = (app.host.clone(), app.limit, udp_im);
    let relay_udp = (!tcp || both) && (lossy || app.block_udp);
    let r = tokio::task::spawn_blocking(move || {
        stream::start(
            &host,
            member,
            limit,
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            Offer {
                sdp,
                codecs: vec![codec],
                view: cam,
                follow: false,
                path,
                fec,
            },
        )
    })
    .await
    .unwrap();
    match r {
        Ok(a) => {
            let mut j = serde_json::to_value(&a).unwrap();
            j["member"] = member.into();
            if relay_udp {
                // The candidate through the relay.
                let sdp = j["answer"]["sdp"].as_str().unwrap_or("").to_owned();
                let mut out = String::new();
                for line in sdp.split("\r\n") {
                    if let Some(c) = line.strip_prefix("a=candidate:") {
                        let f: Vec<&str> = c.split(' ').collect();
                        if f.len() > 5 && f[2].eq_ignore_ascii_case("udp") {
                            let to: SocketAddr = format!("{}:{}", f[4], f[5]).parse().unwrap();
                            let p = udp_relay(to, im);
                            let mut g = f.clone();
                            let ps = p.to_string();
                            g[5] = &ps;
                            out.push_str(&format!("a=candidate:{}\r\n", g.join(" ")));
                            continue;
                        }
                    }
                    if !line.is_empty() {
                        out.push_str(line);
                        out.push_str("\r\n");
                    }
                }
                j["answer"]["sdp"] = out.into();
            }
            Json(j).into_response()
        }
        Err(e) => (axum::http::StatusCode::SERVICE_UNAVAILABLE, e.why).into_response(),
    }
}

async fn renew(State(app): State<Arc<App>>, body: axum::body::Bytes) -> Response {
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    app.host.renew(v["member"].as_u64().unwrap_or(0));
    "ok".into_response()
}

/// The port: ICE-TCP diverted to the video host, everything else to the page's HTTP.
struct Divert {
    l: tokio::net::TcpListener,
    host: Arc<VideoHost>,
}

impl axum::serve::Listener for Divert {
    type Io = tokio::net::TcpStream;
    type Addr = SocketAddr;
    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        loop {
            let Ok((s, peer)) = self.l.accept().await else { continue };
            let mut b = [0u8; 10];
            let stun = loop {
                let n = match tokio::time::timeout(Duration::from_secs(2), s.peek(&mut b)).await {
                    Ok(Ok(n)) if n > 0 => n,
                    _ => break None,
                };
                match heat3d_video::tcp::is_stun(&b[..n]) {
                    Some(x) => break Some(x),
                    None => tokio::time::sleep(Duration::from_millis(5)).await,
                }
            };
            match stun {
                Some(true) => {
                    let host = self.host.clone();
                    if let Ok(std) = s.into_std() {
                        let _ = std.set_nonblocking(false);
                        std::thread::spawn(move || heat3d_video::tcp::accept(&host, std, peer));
                    }
                }
                Some(false) => return (s, peer),
                None => {}
            }
        }
    }
    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        self.l.local_addr()
    }
}

fn main() {
    let port: u16 = arg("port").and_then(|p| p.parse().ok()).unwrap_or(7990);
    let im = Impair {
        delay: Duration::from_millis(arg("delay-ms").and_then(|p| p.parse().ok()).unwrap_or(0)),
        jitter: Duration::from_millis(arg("jitter-ms").and_then(|p| p.parse().ok()).unwrap_or(0)),
        loss: arg("loss").and_then(|p| p.parse().ok()).unwrap_or(0.0),
        drop_first: std::env::args().any(|a| a == "--drop-first"),
        drop_fec: std::env::args().any(|a| a == "--drop-fec"),
        reorder: std::env::args().any(|a| a == "--reorder"),
        fec_gone: arg("fec-gone-ms").and_then(|p| p.parse().ok()).map(Duration::from_millis),
    };
    let limit = arg("limit").and_then(|l| RoleLimit::parse(&l)).unwrap_or(RoleLimit {
        width: 1280,
        height: 720,
        fps: 30,
        kbps: 4000,
    });
    eprintln!("encoders: {:?}", encode::codecs());
    let host = Arc::new(VideoHost::adaptive());
    host.set_source(Some(Arc::new(Busy { views: Default::default() })));
    // The public UDP port (as the session opens it to the internet): the next port up here.
    host.set_public_udp(Some(port + 1)).unwrap();
    let h2 = host.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        h2.reap(heat3d_video::host::LEASE);
    });
    let app = Arc::new(App {
        host: host.clone(),
        im,
        block_udp: std::env::args().any(|a| a == "--block-udp"),
        limit,
        port,
        next: AtomicU64::new(1),
    });
    let page = include_str!("video_bench.html");
    let router = Router::new()
        .route("/", get(move || async move { Html(page) }))
        .route("/offer", post(offer))
        .route("/renew", post(renew))
        .route("/stats", post(|State(app): State<Arc<App>>| async move { Json(app.host.stats_json()) }))
        .with_state(app);
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    rt.block_on(async move {
        let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        eprintln!("listening on http://127.0.0.1:{port}/");
        axum::serve(Divert { l, host }, router).await.unwrap();
    });
}
