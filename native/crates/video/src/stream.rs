//! A stream: a thread with its encoder (made on this thread: Media Foundation's
//! objects stay where they were made), the newest picture the viewport drew
//! for it, and the WebRTC sessions (str0m, ICE-lite: the host answers, the
//! browser checks the one host candidate) of the members it goes to, on one
//! UDP socket. A member's own view goes to that member only; the host's view
//! (members who follow the host) is encoded once and sent to all of them, so a
//! large team watching the host costs one picture and one encoder.
//!
//! The browser's offer names its codecs; the first one this machine encodes is
//! taken (hardware first; H.264 always, in software if need be). The link's
//! estimate (`rate.rs`, from receiver reports; the slowest member's on a shared stream) sets the bitrate
//! and, when it is low, the frame rate; a lost picture, and a member joining,
//! ask for a key frame (PLI/FIR). Each frame sent is announced on the
//! data channel with the camera it was drawn from, so the page can tell its
//! input-to-picture time.

use std::io::ErrorKind;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use str0m::change::{SdpAnswer, SdpOffer};
use str0m::channel::ChannelId;
use str0m::format::Codec as RtcCodec;
use str0m::media::{MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive, TcpType};
use str0m::rtp::Extension;
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};

use crate::encode::{self, Codec, Encoder, EncoderInfo, Settings};
use crate::fec::{FecControl, FecPts};
use crate::host::{Frame, Refusal, StreamHandle, VideoHost, LEASE};
use crate::rate::RateControl;
use crate::tcp::TcpIn;
use crate::view::{RoleLimit, ViewParams};

/// What a stream did, for the host's measurements and the member's panel.
#[derive(Default)]
pub struct Stats {
    pub started: Option<Instant>,
    pub encoder: String,
    pub hardware: bool,
    pub codec: Option<Codec>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub kbps: u32,
    pub estimate_kbps: u32,
    pub frames: u64,
    pub keyframes: u64,
    pub bytes: u64,
    /// Pictures the viewport drew that a newer one replaced before the encoder took them.
    pub replaced: u64,
    pub encode_ms: Vec<f32>,
    pub render_ms: Vec<f32>,
    pub frame_bytes: Vec<u32>,
    /// A member reaches it over the session's TCP port, and packets a slow TCP link had no room for.
    pub tcp: bool,
    pub tcp_dropped: u64,
    /// A member reaches it over the public UDP port.
    pub public_udp: bool,
    /// The member's round trip, its last receiver report's (the slowest's on a shared stream: the last).
    pub rtt_ms: f32,
    /// Key frames the members asked for (a picture lost), and the bitrate's changes (kbit/s, ms since start).
    pub key_asks: u64,
    pub kbps_log: Vec<(u32, u32)>,
    /// FEC (`fec.rs`): the highest rate a member's link has now, and the bytes of FEC sent to all members.
    pub fec_rate: f32,
    pub fec_bytes: u64,
    /// A member reaches it over TCP though UDP was offered and none of its UDP packets came:
    /// UDP is blocked on the way (this PC's firewall, or the router).
    pub udp_blocked: bool,
    /// The loss the member's receiver reports say and the loss its transport feedback (TWCC)
    /// shows, at the last report (FEC and the bitrate go by the second when there is one):
    /// (receiver report, TWCC or -1, ms since start) a report.
    pub loss_log: Vec<(f32, f32, u32)>,
    /// Key frames: asked for and made (ms since start; asked = 1, sent = 2, an ask left as one is
    /// on its way = 3), and asks left so.
    pub key_log: Vec<(u32, u8)>,
    pub key_asks_held: u64,
    /// Resends (str0m): dropped by its RTX ratio cap, asked for but no longer kept, asked again
    /// within the round trip; the slowest member's.
    pub resends: (u64, u64, u64),
}

fn pct(v: &[f32], p: f32) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    s[((s.len() - 1) as f32 * p).round() as usize]
}

/// The share of resent bytes (RTX and the FEC resent with it) above which a member's queued
/// resends are dropped: str0m's 0.15 drops them on a link losing 5 %, and a frame then waits for a
/// key frame instead.
const RTX_RATIO_CAP: f32 = 0.35;

/// A member page's ask for a key frame on the camera channel: its picture stood still while frames
/// were announced (H.264 in Chrome: a frame its FEC left behind holds every later one, and the
/// browser asks again only after 3 s).
pub const KEY_ASK: &[u8] = b"H3VK";

/// `HEAT3D_VIDEO_OFF=keyfec,keyhold,twcc,fecresend,rtxcap` (for measuring against): no stronger FEC on
/// key frames, every key frame asked for made, the receiver reports' loss instead of the transport
/// feedback's, a media packet's resend without its frame's FEC packets, str0m's resend cap.
fn off(what: &str) -> bool {
    static OFF: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    OFF.get_or_init(|| std::env::var("HEAT3D_VIDEO_OFF").unwrap_or_default()).split(',').any(|x| x.trim() == what)
}

/// A key frame asked for less than a round trip after the last one left was asked before the
/// member could have had it: that one answers it. (Held for at most half a second; with no round
/// trip known yet, never.)
pub fn key_ask_held(last_key: Option<Instant>, now: Instant, rtt: Option<Duration>) -> bool {
    let (Some(k), Some(rtt)) = (last_key, rtt) else { return false };
    now.saturating_duration_since(k) < rtt.mul_f32(0.9).min(Duration::from_millis(500))
}

/// The member's loss from its transport feedback (TWCC): the packets of the second before the
/// last round trip and a fifth of a second, so one that came out of order or late, and was
/// reported again, counts as arrived. None while too few were reported (or no feedback comes).
fn twcc_loss(rtc: &mut Rtc, rtt: Option<Duration>, now: Instant) -> Option<f32> {
    let settle = (rtt.unwrap_or(Duration::from_millis(100)) + Duration::from_millis(200)).min(Duration::from_secs(1));
    let (loss, n) = rtc.direct_api().twcc_egress_loss(Duration::from_secs(1), settle, now)?;
    (n >= 20).then_some(loss)
}

fn push<T>(v: &mut Vec<T>, x: T) {
    if v.len() >= 3000 {
        v.drain(..1000);
    }
    v.push(x);
}

impl Stats {
    pub fn json(&self) -> serde_json::Value {
        let secs = self.started.map(|s| s.elapsed().as_secs_f64()).unwrap_or(0.0).max(1e-3);
        let sizes: Vec<f32> = self.frame_bytes.iter().map(|b| *b as f32).collect();
        serde_json::json!({
            "encoder": self.encoder, "hardware": self.hardware, "codec": self.codec,
            "width": self.width, "height": self.height, "fps": self.fps, "kbps": self.kbps, "estimateKbps": self.estimate_kbps,
            "frames": self.frames, "keyframes": self.keyframes, "replaced": self.replaced,
            "sentKbps": (self.bytes as f64 * 8.0 / 1000.0 / secs).round(),
            "encodeMs": { "p50": pct(&self.encode_ms, 0.5), "p99": pct(&self.encode_ms, 0.99), "max": pct(&self.encode_ms, 1.0) },
            "renderMs": { "p50": pct(&self.render_ms, 0.5), "p99": pct(&self.render_ms, 0.99), "max": pct(&self.render_ms, 1.0) },
            "frameBytes": { "p50": pct(&sizes, 0.5), "p99": pct(&sizes, 0.99), "max": pct(&sizes, 1.0) },
            "tcp": self.tcp, "publicUdp": self.public_udp, "tcpDropped": self.tcp_dropped, "rttMs": self.rtt_ms, "keyAsks": self.key_asks, "kbpsLog": self.kbps_log,
            "fecRate": self.fec_rate, "fecKbps": (self.fec_bytes as f64 * 8.0 / 1000.0 / secs).round(), "udpBlocked": self.udp_blocked,
            "lossLog": self.loss_log.iter().rev().take(60).rev().map(|(r, t, at)| [(r * 1000.0).round() / 1000.0, (t * 1000.0).round() / 1000.0, *at as f32]).collect::<Vec<_>>(),
            "keyLog": self.key_log.iter().rev().take(200).rev().collect::<Vec<_>>(), "keyAsksHeld": self.key_asks_held,
            "resends": { "capped": self.resends.0, "uncached": self.resends.1, "withinRtt": self.resends.2 },
        })
    }
}

/// What the member's page asked for.
pub struct Offer {
    pub sdp: SdpOffer,
    /// The codecs its browser decodes, its preference first.
    pub codecs: Vec<Codec>,
    pub view: ViewParams,
    /// It follows the host's camera: the shared stream of the host's view.
    pub follow: bool,
    /// Where it reaches this machine: its LAN (UDP straight to the stream's socket), and/or the
    /// session's TCP port as the member sees it (a member outside the LAN: `tcp.rs`).
    pub path: Path,
    /// The payload types its browser offered for FEC (`fec::from_offer` on the offer's text).
    pub fec: Option<FecPts>,
}

/// How a member's media reaches it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Path {
    /// The stream's UDP socket on the LAN address nearest the member.
    pub udp: bool,
    /// The session's TCP port at this address (as the member reaches it; the router's
    /// public address and forwarded port for a member on the internet).
    pub tcp: Option<SocketAddr>,
    /// The public UDP port at this address (`udp.rs`), when open: tried first by the browser.
    pub udp_public: Option<SocketAddr>,
}

impl Path {
    pub const LAN: Path = Path { udp: true, tcp: None, udp_public: None };
}

/// Where a member's packets go when not out of the stream's own UDP socket.
enum Out {
    /// Its TCP connection's writer (`tcp.rs`).
    Tcp(mpsc::SyncSender<Vec<u8>>),
    /// The public UDP port (`udp.rs`).
    Udp(Arc<UdpSocket>),
}

/// The answer as the page takes it (`{type, sdp}`): str0m's, with FEC's payload types added.
#[derive(Serialize, Clone, Debug)]
pub struct AnswerSdp {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub sdp: String,
}

impl AnswerSdp {
    /// For a str0m peer (tests): str0m's own reading of it.
    pub fn str0m(&self) -> SdpAnswer {
        SdpAnswer::from_sdp_string(&self.sdp).expect("an answer str0m wrote")
    }
}

#[derive(Serialize)]
pub struct Answer {
    pub answer: AnswerSdp,
    pub codec: Codec,
    pub encoder: String,
    pub hardware: bool,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub kbps: u32,
}

/// The address of this machine the member reaches best: loopback for this machine, else the
/// LAN address sharing the longest prefix with the member's (an IPv4 member seen through a
/// dual-stack socket as `::ffff:a.b.c.d` counts as IPv4; an IPv6 member gets this machine's
/// IPv6 address nearest to it, never a link-local one, which would need its interface named).
pub fn local_ip_for(peer: IpAddr) -> Option<IpAddr> {
    let peer = peer.to_canonical();
    if peer.is_loopback() {
        return Some(IpAddr::V4(Ipv4Addr::LOCALHOST));
    }
    let addrs = if_addrs::get_if_addrs().ok()?;
    match peer {
        IpAddr::V4(p) => {
            let p = u32::from(p);
            addrs
                .into_iter()
                .filter_map(|i| match i.ip() {
                    IpAddr::V4(a) if !a.is_loopback() && !a.is_link_local() && !a.is_unspecified() => Some(a),
                    _ => None,
                })
                .max_by_key(|a| (u32::from(*a) ^ p).leading_zeros())
                .map(IpAddr::V4)
        }
        IpAddr::V6(p) => {
            let p = u128::from(p);
            addrs
                .into_iter()
                .filter_map(|i| match i.ip() {
                    IpAddr::V6(a) if !a.is_loopback() && !a.is_unspecified() && (a.segments()[0] & 0xffc0) != 0xfe80 && a.to_ipv4_mapped().is_none() => Some(a),
                    _ => None,
                })
                .max_by_key(|a| (u128::from(*a) ^ p).leading_zeros())
                .map(IpAddr::V6)
        }
    }
}

fn rtc_codec(c: Codec) -> RtcCodec {
    match c {
        Codec::H264 => RtcCodec::H264,
        Codec::H265 => RtcCodec::H265,
        Codec::Av1 => RtcCodec::Av1,
    }
}

/// The first codec of the member's list this machine encodes, with its encoder.
fn pick_encoder(codecs: &[Codec], v: &ViewParams, limit: &RoleLimit, kbps: u32) -> anyhow::Result<Box<dyn Encoder>> {
    let mut last = anyhow::anyhow!("the member's browser named no codec");
    for c in codecs {
        let s = Settings { codec: *c, width: v.width, height: v.height, fps: limit.fps, kbps };
        match encode::open(&s, false) {
            Ok(e) => return Ok(e),
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// What a shared stream shows: the host's camera, for members on one address of this machine
/// with one codec and one role's limit.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct GroupKey {
    pub ip: IpAddr,
    pub codec: Codec,
    pub limit: RoleLimit,
}

/// A running stream (one picture drawn, one encoder) as the host finds it to add a member.
#[derive(Clone)]
pub struct GroupHandle {
    pub id: u64,
    add: mpsc::Sender<Peer>,
    tcp: mpsc::Sender<TcpIn>,
    wake: Arc<UdpSocket>,
    local: SocketAddr,
    info: EncoderInfo,
    closed: Arc<AtomicBool>,
    over: Arc<AtomicBool>,
    stats: Arc<Mutex<Stats>>,
    width: u32,
    height: u32,
    fps: u32,
    kbps: u32,
}

/// One member's WebRTC session on a stream.
pub struct Peer {
    member: u64,
    rtc: Rtc,
    stop: Arc<AtomicBool>,
    renewed: Arc<Mutex<Instant>>,
    mid: Option<Mid>,
    pt: Option<Pt>,
    chan: Option<ChannelId>,
    connected: bool,
    connect_by: Instant,
    estimate_kbps: Option<u32>,
    rate: RateControl,
    /// Packets its TCP link had no room for since the last report.
    tcp_dropped: u64,
    /// Camera messages it may send: a bucket of 120, 120 a second.
    cam_budget: f32,
    cam_at: Instant,
    dead: bool,
    /// The labels' version it was sent last, and when.
    labels_sent: u64,
    labels_at: Instant,
    /// FEC: the payload types its browser offered, whether the stream has them yet, how much FEC its link gets.
    fec_pts: Option<FecPts>,
    fec_set: bool,
    fec: FecControl,
    /// FEC bytes sent to it, at its last report, and the share of the media they add (0.2 = 20 % more).
    fec_bytes: u64,
    fec_share: f32,
    media_bytes_at: u64,
    /// UDP offered (LAN or public port), and whether packets came over UDP / TCP.
    udp_offered: bool,
    /// The UDP offered was the LAN socket's (else the public port's).
    udp_lan: bool,
    udp_seen: bool,
    tcp_seen: bool,
    connected_at: Option<Instant>,
    /// Its round trip at the last report.
    rtt: Option<Duration>,
}

const VIEWPORT_OFF: &str = "the host's native viewport is not running (Settings > Native viewport)";

/// Starts `member`'s video: the shared stream of the host's camera when it follows the host (one
/// encoder for all of them), else a view of its own; answers its offer, then sends until it
/// stops, its lease runs out or the link goes.
pub fn start(host: &Arc<VideoHost>, member: u64, limit: RoleLimit, peer: IpAddr, offer: Offer) -> Result<Answer, Refusal> {
    let source = host.source().ok_or_else(|| Refusal::new("viewport", VIEWPORT_OFF))?;
    let ip = local_ip_for(peer).ok_or_else(|| Refusal::new("start", "no local address reaches the member"))?;
    let key = offer.follow.then(|| GroupKey { ip, codec: if offer.codecs.contains(&Codec::H264) || offer.codecs.is_empty() { Codec::H264 } else { offer.codecs[0] }, limit });
    let existing = key.and_then(|k| host.groups.lock().get(&k).filter(|g| !g.closed.load(Ordering::Acquire)).cloned());
    host.admit(member, existing.is_none())?;
    let group = match existing {
        Some(g) => g,
        None => {
            let (codecs, view) = match key {
                // The host's picture at the role's size; the viewport keeps the host's shape within it.
                Some(k) => (vec![k.codec], ViewParams { width: limit.width / 8 * 8, height: limit.height / 2 * 2, follow_host: true, seq: 0, sent_ms: 0.0, ..offer.view }),
                None => (offer.codecs.clone(), offer.view),
            };
            spawn_group(host, source, key, ip, codecs, view, limit)?
        }
    };
    let start_kbps = group.kbps;
    let mut cfg = RtcConfig::new().set_ice_lite(true).clear_codecs().set_extension(12, Extension::PlayoutDelay);
    // Playout delay 0 (the browser's low-latency path: each frame shown as it is decoded, no
    // smoothing buffer) where the browser offers the extension; Chrome and Edge do.
    cfg = match group.info.codec {
        Codec::H264 => cfg.enable_h264(true),
        Codec::H265 => cfg.enable_h265(true),
        Codec::Av1 => cfg.enable_av1(true),
    };
    // No WebRTC estimator (its pacer held each picture back, `rate.rs`): the bitrate from the
    // member's receiver reports, read every second.
    let mut rtc = cfg.set_stats_interval(Some(Duration::from_secs(1))).build(Instant::now());
    let bad = |e: str0m::error::IceError| Refusal::new("start", format!("candidate: {e}"));
    if offer.path.udp {
        rtc.add_local_candidate(Candidate::host(group.local, "udp").map_err(bad)?);
    }
    if let Some(t) = offer.path.tcp {
        rtc.add_local_candidate(Candidate::builder().tcp().host(t).tcptype(TcpType::Passive).build().map_err(bad)?);
    }
    if let Some(u) = offer.path.udp_public {
        rtc.add_local_candidate(Candidate::host(u, "udp").map_err(bad)?);
    }
    let answer = rtc.sdp_api().accept_offer(offer.sdp).map_err(|e| Refusal::new("bad", format!("the offer: {e}")))?;
    // FEC's payload types into the answer (str0m does not negotiate them for video; it sends them, `fec.rs`).
    let fec_pts = offer.fec.filter(|_| !matches!(std::env::var("HEAT3D_VIDEO_FEC").as_deref(), Ok("off" | "0")));
    let answer_sdp = match &fec_pts {
        Some(f) => crate::fec::add_to_answer(&answer.to_sdp_string(), f),
        None => answer.to_sdp_string(),
    };
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(t) = offer.path.tcp.or(offer.path.udp_public) {
        // The member's TCP connections and public UDP packets name this answer's user fragment: they go to this stream.
        let sdp = &answer_sdp;
        let ufrag = sdp.lines().find_map(|l| l.trim().strip_prefix("a=ice-ufrag:")).map(str::to_owned).ok_or_else(|| Refusal::new("start", "the answer has no ICE user fragment"))?;
        let route = crate::tcp::TcpRoute { member, to: group.tcp.clone(), wake: group.wake.clone(), wake_to: group.local, local: t, udp_local: offer.path.udp_public, stop: stop.clone() };
        host.tcp_routes.lock().insert(ufrag, route);
    }
    let renewed = Arc::new(Mutex::new(Instant::now()));
    let now = Instant::now();
    // From the internet (TCP) a modest start, raised as the link shows it takes more.
    let first = if offer.path.udp { start_kbps } else { start_kbps.min(1500) };
    let p = Peer { member, rtc, stop: stop.clone(), renewed: renewed.clone(), mid: None, pt: None, chan: None, connected: false, connect_by: now + Duration::from_secs(20), estimate_kbps: Some(first), rate: RateControl::new(first, 300, limit.kbps), tcp_dropped: 0, cam_budget: 120.0, cam_at: now, dead: false, labels_sent: 0, labels_at: now,
        fec_pts, fec_set: false, fec: FecControl::from_env(), fec_bytes: 0, fec_share: 0.0, media_bytes_at: 0,
        udp_offered: offer.path.udp || offer.path.udp_public.is_some(), udp_lan: offer.path.udp, udp_seen: false, tcp_seen: false, connected_at: None, rtt: None };
    {
        // Under the groups' lock: a stream closing for want of members takes no new one.
        let _g = host.groups.lock();
        if group.closed.load(Ordering::Acquire) || group.add.send(p).is_err() {
            return Err(Refusal::new("start", "the stream ended as it started; try again"));
        }
    }
    let _ = group.wake.send_to(&[0], group.local);
    host.insert(member, StreamHandle { stop, renewed, stats: group.stats.clone(), group: group.id, shared: key.is_some(), over: group.over.clone() });
    let info = group.info.clone();
    Ok(Answer { answer: AnswerSdp { kind: "answer", sdp: answer_sdp }, codec: info.codec, encoder: info.name, hardware: info.hardware, width: group.width, height: group.height, fps: group.fps, kbps: group.kbps })
}

/// A stream's thread: its encoder (made there: Media Foundation's objects stay where they were
/// made), the picture the viewport draws for it, and its members' sessions on one UDP socket.
fn spawn_group(host: &Arc<VideoHost>, src: Arc<dyn crate::FrameSource>, key: Option<GroupKey>, ip: IpAddr, codecs: Vec<Codec>, view: ViewParams, limit: RoleLimit) -> Result<GroupHandle, Refusal> {
    let udp = |e: std::io::Error| Refusal::new("start", format!("udp: {e}"));
    let socket = UdpSocket::bind(SocketAddr::new(ip, 0)).map_err(udp)?;
    let local = socket.local_addr().map_err(udp)?;
    let wake = Arc::new(UdpSocket::bind(SocketAddr::new(ip, 0)).map_err(udp)?);
    let waker_addr = wake.local_addr().map_err(udp)?;
    let id = {
        let mut n = host.next_id.lock();
        *n += 1;
        *n
    };
    let (add_tx, add_rx) = mpsc::channel::<Peer>();
    let (tcp_tx, tcp_rx) = mpsc::channel::<TcpIn>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<EncoderInfo, Refusal>>();
    let closed = Arc::new(AtomicBool::new(false));
    let over = Arc::new(AtomicBool::new(false));
    let stats = Arc::new(Mutex::new(Stats::default()));
    let pending: Arc<Mutex<Option<Frame>>> = Arc::new(Mutex::new(None));
    let start_kbps = limit.kbps.min(4000);
    let weak = Arc::downgrade(host);
    let (cl, ov, ss, pd, wk) = (closed.clone(), over.clone(), stats.clone(), pending.clone(), wake.clone());
    std::thread::Builder::new()
        .name(format!("video {id}"))
        .spawn(move || {
            let encoder = match pick_encoder(&codecs, &view, &limit, start_kbps) {
                Ok(e) => e,
                Err(e) => {
                    let _ = ready_tx.send(Err(Refusal::new("full", format!("no encoder took another stream: {e:#}"))));
                    ov.store(true, Ordering::Release);
                    return;
                }
            };
            // A software encoder costs the processor: a share of it at most (the hardware's own
            // limit shows as the hardware encoder refusing to open).
            let software = !encoder.info().hardware;
            if software {
                let n = weak.upgrade().map(|h| h.software.fetch_add(1, Ordering::AcqRel)).unwrap_or(0);
                if n >= crate::host::software_cap() {
                    if let Some(h) = weak.upgrade() {
                        h.software.fetch_sub(1, Ordering::AcqRel);
                    }
                    let _ = ready_tx.send(Err(Refusal::new("full", "the host's video encoders are all in use")));
                    ov.store(true, Ordering::Release);
                    return;
                }
            }
            let (pd2, ss2) = (pd.clone(), ss.clone());
            let sink: crate::FrameSink = Arc::new(move |f: Frame| {
                if pd2.lock().replace(f).is_some() {
                    ss2.lock().replaced += 1;
                }
                let _ = wk.send_to(&[0], local);
            });
            if let Err(e) = src.open(id, view, limit.fps, sink) {
                let _ = ready_tx.send(Err(Refusal::new("viewport", e)));
                if software {
                    if let Some(h) = weak.upgrade() {
                        h.software.fetch_sub(1, Ordering::AcqRel);
                    }
                }
                ov.store(true, Ordering::Release);
                return;
            }
            let codec = encoder.info().codec;
            {
                let mut s = ss.lock();
                s.started = Some(Instant::now());
                s.encoder = encoder.info().name.clone();
                s.hardware = encoder.info().hardware;
                s.codec = Some(codec);
                s.width = view.width;
                s.height = view.height;
                s.fps = limit.fps;
                s.kbps = start_kbps;
            }
            let _ = ready_tx.send(Ok(encoder.info().clone()));
            let mut g = Group {
                host: weak.clone(),
                key,
                id,
                socket,
                waker_addr,
                add: add_rx,
                tcp_in: tcp_rx,
                conns: Vec::new(),
                peers: Vec::new(),
                ever: false,
                encoder,
                codec,
                limit,
                view,
                src: src.clone(),
                stats: ss,
                pending: pd,
                closed: cl,
                force_key: true,
                last_key: None,
                kbps: start_kbps,
                fps: limit.fps,
                begun: Instant::now(),
            };
            if let Err(e) = g.go() {
                eprintln!("video {id}: {e:#}");
                g.close();
            }
            src.close(id);
            if software {
                if let Some(h) = weak.upgrade() {
                    h.software.fetch_sub(1, Ordering::AcqRel);
                }
            }
            ov.store(true, Ordering::Release);
        })
        .map_err(|e| Refusal::new("start", e.to_string()))?;
    let info = ready_rx.recv_timeout(Duration::from_secs(10)).map_err(|_| Refusal::new("start", "the stream did not start"))??;
    let handle = GroupHandle { id, add: add_tx, tcp: tcp_tx, wake, local, info, closed, over, stats, width: view.width, height: view.height, fps: limit.fps, kbps: start_kbps };
    if let Some(k) = key {
        host.groups.lock().insert(k, handle.clone());
    }
    Ok(handle)
}

struct Group {
    host: std::sync::Weak<VideoHost>,
    key: Option<GroupKey>,
    id: u64,
    socket: UdpSocket,
    waker_addr: SocketAddr,
    add: mpsc::Receiver<Peer>,
    tcp_in: mpsc::Receiver<TcpIn>,
    /// Members' TCP connections (`tcp.rs`): who, where, and the queue to its writer.
    conns: Vec<(u64, SocketAddr, Out)>,
    peers: Vec<Peer>,
    /// A member was on it once: when the last goes, so does the stream.
    ever: bool,
    encoder: Box<dyn Encoder>,
    codec: Codec,
    limit: RoleLimit,
    view: ViewParams,
    src: Arc<dyn crate::FrameSource>,
    stats: Arc<Mutex<Stats>>,
    pending: Arc<Mutex<Option<Frame>>>,
    closed: Arc<AtomicBool>,
    force_key: bool,
    /// When the last key frame went out (`key_ask`).
    last_key: Option<Instant>,
    kbps: u32,
    fps: u32,
    begun: Instant,
}

impl Group {
    /// Takes no more members and leaves the shared streams' list.
    fn close(&mut self) {
        let host = self.host.upgrade();
        let mut groups = host.as_ref().map(|h| h.groups.lock());
        self.closed.store(true, Ordering::Release);
        if let (Some(g), Some(k)) = (groups.as_mut(), self.key) {
            if g.get(&k).is_some_and(|x| x.id == self.id) {
                g.remove(&k);
            }
        }
    }

    fn go(&mut self) -> anyhow::Result<()> {
        let mut buf = vec![0u8; 2000];
        loop {
            while let Ok(p) = self.add.try_recv() {
                self.peers.push(p);
                self.ever = true;
                // A member joining a running stream starts from a key frame.
                self.force_key = true;
            }
            self.tcp_input();
            let now = Instant::now();
            for p in self.peers.iter_mut() {
                let gone = p.dead || p.stop.load(Ordering::SeqCst) || p.renewed.lock().elapsed() > LEASE || (!p.connected && now > p.connect_by);
                if gone {
                    p.dead = true;
                    p.rtc.disconnect();
                }
            }
            let before = self.peers.len();
            if let Some(h) = self.host.upgrade() {
                for p in self.peers.iter().filter(|p| p.dead) {
                    h.forget_udp_blocked(p.member);
                }
            }
            self.peers.retain(|p| !p.dead);
            if self.peers.len() != before {
                // A member gone: its TCP connections close (their writers end with the queue).
                let peers = &self.peers;
                self.conns.retain(|c| peers.iter().any(|p| p.member == c.0));
                self.adapt();
            }
            if self.peers.is_empty() && (self.ever || now > self.begun + Duration::from_secs(10)) {
                let host = self.host.upgrade();
                let _groups = host.as_ref().map(|h| h.groups.lock());
                if let Ok(p) = self.add.try_recv() {
                    self.peers.push(p);
                    continue;
                }
                drop(_groups);
                self.close();
                return Ok(());
            }
            let f = self.pending.lock().take();
            if let Some(f) = f {
                self.send(f)?;
            }
            self.send_labels();
            let mut next = now + Duration::from_millis(100);
            for i in 0..self.peers.len() {
                loop {
                    match self.peers[i].rtc.poll_output() {
                        Ok(Output::Timeout(t)) => {
                            next = next.min(t);
                            break;
                        }
                        Ok(Output::Transmit(t)) if self.conns.iter().any(|c| c.0 == self.peers[i].member && c.1 == t.destination) => {
                            let member = self.peers[i].member;
                            match self.conns.iter().find(|c| c.0 == member && c.1 == t.destination).map(|c| &c.2) {
                                // To its connection's writer; a full queue (a slow link) drops the packet.
                                Some(Out::Tcp(q)) if t.proto == Protocol::Tcp => {
                                    if q.try_send(crate::tcp::framed(&t.contents)).is_err() {
                                        self.stats.lock().tcp_dropped += 1;
                                        self.peers[i].tcp_dropped += 1;
                                    }
                                }
                                Some(Out::Udp(s)) if t.proto == Protocol::Udp => {
                                    let _ = s.send_to(&t.contents, t.destination);
                                }
                                _ => {}
                            }
                        }
                        Ok(Output::Transmit(t)) => {
                            let _ = self.socket.send_to(&t.contents, t.destination);
                        }
                        Ok(Output::Event(e)) => self.event(i, e),
                        Err(e) => {
                            eprintln!("video {}: member {}: {e}", self.id, self.peers[i].member);
                            self.peers[i].dead = true;
                            break;
                        }
                    }
                }
            }
            let now = Instant::now();
            let wait = next.saturating_duration_since(now);
            if wait.is_zero() {
                self.timeouts(now);
                continue;
            }
            self.socket.set_read_timeout(Some(wait))?;
            match self.socket.recv_from(&mut buf) {
                Ok((n, from)) => {
                    if from == self.waker_addr {
                        continue;
                    }
                    let Ok(contents) = buf[..n].try_into() else { continue };
                    let input = Input::Receive(Instant::now(), Receive { proto: Protocol::Udp, source: from, destination: self.socket.local_addr()?, contents });
                    if let Some(p) = self.peers.iter_mut().find(|p| p.rtc.accepts(&input)) {
                        p.udp_seen = true;
                        if p.rtc.handle_input(input).is_err() {
                            p.dead = true;
                        }
                    }
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => self.timeouts(Instant::now()),
                // A port a member closed (Windows tells with an ICMP reset): the link may still recover.
                Err(e) if e.kind() == ErrorKind::ConnectionReset => {}
                Err(e) => return Err(e.into()),
            }
        }
    }

    /// The host page's labels to each member whose channel is open: when they changed, and again
    /// every two seconds (the channel drops what it cannot deliver at once).
    fn send_labels(&mut self) {
        let Some(host) = self.host.upgrade() else { return };
        let (version, json) = host.labels();
        if version == 0 {
            return;
        }
        for p in self.peers.iter_mut() {
            if p.labels_sent == version && p.labels_at.elapsed() < Duration::from_secs(2) {
                continue;
            }
            if let Some(mut c) = p.chan.and_then(|c| p.rtc.channel(c)) {
                if c.write(false, json.as_bytes()).is_ok() {
                    p.labels_sent = version;
                    p.labels_at = Instant::now();
                }
            }
        }
    }

    /// What the members' TCP connections brought (`tcp.rs`): new connections, frames, ends.
    fn tcp_input(&mut self) {
        while let Ok(m) = self.tcp_in.try_recv() {
            match m {
                TcpIn::Conn { member, remote, out } => {
                    if self.peers.iter().any(|p| p.member == member) {
                        self.conns.push((member, remote, Out::Tcp(out)));
                        self.stats.lock().tcp = true;
                    }
                }
                TcpIn::Udp { member, remote, socket } => {
                    if self.peers.iter().any(|p| p.member == member) && !self.conns.iter().any(|c| c.1 == remote) {
                        self.conns.push((member, remote, Out::Udp(socket)));
                        self.stats.lock().public_udp = true;
                    }
                }
                TcpIn::Data { remote, local, data, proto } => {
                    let Some(member) = self.conns.iter().find(|c| c.1 == remote).map(|c| c.0) else { continue };
                    let Ok(contents) = data.as_slice().try_into() else { continue };
                    let input = Input::Receive(Instant::now(), Receive { proto, source: remote, destination: local, contents });
                    if let Some(p) = self.peers.iter_mut().find(|p| p.member == member) {
                        if proto == Protocol::Udp {
                            p.udp_seen = true;
                        } else {
                            p.tcp_seen = true;
                        }
                        if p.rtc.accepts(&input) && p.rtc.handle_input(input).is_err() {
                            p.dead = true;
                        }
                    }
                }
                TcpIn::Closed(remote) => self.conns.retain(|c| c.1 != remote),
            }
        }
    }

    fn timeouts(&mut self, now: Instant) {
        for p in self.peers.iter_mut() {
            if p.rtc.handle_input(Input::Timeout(now)).is_err() {
                p.dead = true;
            }
        }
    }

    /// Handles member `i`'s event.
    fn event(&mut self, i: usize, e: Event) {
        match e {
            Event::IceConnectionStateChange(IceConnectionState::Disconnected) => self.peers[i].dead = true,
            Event::Connected => {
                self.peers[i].connected = true;
                self.peers[i].connected_at = Some(Instant::now());
                self.force_key = true;
            }
            Event::MediaAdded(m) => {
                let p = &mut self.peers[i];
                p.mid = Some(m.mid);
                let want = rtc_codec(self.codec);
                if let Some(w) = p.rtc.writer(m.mid) {
                    let params: Vec<_> = w.payload_params().filter(|x| x.spec().codec == want).map(|x| (x.pt(), x.spec().format)).collect();
                    // H.264: packetization mode 1, baseline (42..) first, as encoded.
                    p.pt = params
                        .iter()
                        .find(|(_, f)| want != RtcCodec::H264 || (f.packetization_mode == Some(1) && f.profile_level_id.is_some_and(|x| x >> 16 == 0x42)))
                        .or_else(|| params.iter().find(|(_, f)| f.packetization_mode != Some(0)))
                        .or(params.first())
                        .map(|(pt, _)| *pt);
                }
                self.set_fec(i);
            }
            Event::ChannelOpen(id, label) if label == "cam" => self.peers[i].chan = Some(id),
            Event::ChannelData(d) if Some(d.id) == self.peers[i].chan && d.binary && d.data.as_slice() == KEY_ASK => {
                // The member's page saw its picture stand still while frames were announced: a key
                // frame, as for a PLI (whose repeat the browser leaves 3 s, and which may be lost).
                self.key_ask(i, true);
            }
            Event::ChannelData(d) if Some(d.id) == self.peers[i].chan && d.binary => {
                // The host's picture (a shared stream) follows the host, not a member's camera.
                if self.key.is_some() {
                    return;
                }
                let now = Instant::now();
                let p = &mut self.peers[i];
                p.cam_budget = (p.cam_budget + now.duration_since(p.cam_at).as_secs_f32() * 120.0).min(120.0);
                p.cam_at = now;
                if p.cam_budget >= 1.0 {
                    p.cam_budget -= 1.0;
                    if let Some(v) = ViewParams::decode(&d.data, &self.limit) {
                        self.view = v;
                        self.src.update(self.id, v);
                    }
                }
            }
            Event::KeyframeRequest(_) => self.key_ask(i, false),
            Event::MediaEgressStats(st) => {
                self.set_fec(i);
                let media_bytes = self.stats.lock().bytes;
                let now = Instant::now();
                let p = &mut self.peers[i];
                p.rtt = st.rtt.or(p.rtt);
                // The loss from the member's transport feedback (TWCC: every packet, by its own
                // number, out-of-order arrivals counted as arrived), else its receiver report's.
                let twcc = twcc_loss(&mut p.rtc, p.rtt, now);
                let loss = if off("twcc") { st.loss } else { twcc.or(st.loss) };
                let dropped = std::mem::take(&mut p.tcp_dropped);
                p.estimate_kbps = Some(p.rate.report(now, loss, st.rtt, dropped));
                // FEC for its link, and what it added to the media since the last report.
                let rate = p.fec.report(loss, st.rtt);
                let mut fec_delta = 0;
                let mut resends = (0, 0, 0);
                if let Some(m) = p.mid {
                    let mut api = p.rtc.direct_api();
                    if let Some(s) = api.stream_tx_by_mid(m, None) {
                        s.set_fec_rate(rate);
                        s.set_fec_copies(p.fec.copies());
                        if let Some(f) = s.fec_stats() {
                            fec_delta = f.fec_bytes.saturating_sub(p.fec_bytes);
                            p.fec_bytes = f.fec_bytes;
                        }
                        resends = s.resend_counts();
                    }
                }
                {
                    let mut s = self.stats.lock();
                    if s.loss_log.len() < 4000 {
                        s.loss_log.push((st.loss.unwrap_or(0.0), twcc.unwrap_or(-1.0), now.saturating_duration_since(self.begun).as_millis() as u32));
                    }
                    s.resends = resends;
                }
                let media_delta = media_bytes.saturating_sub(p.media_bytes_at).max(1);
                p.media_bytes_at = media_bytes;
                p.fec_share = (fec_delta as f32 / media_delta as f32).min(1.0);
                // UDP offered, the link up a while over TCP, and not one UDP packet: blocked on the way.
                let blocked = p.udp_offered && !p.udp_seen && p.tcp_seen && p.connected_at.is_some_and(|t| t.elapsed() > Duration::from_secs(2));
                let member = p.member;
                {
                    let mut s = self.stats.lock();
                    if let Some(rtt) = st.rtt {
                        s.rtt_ms = rtt.as_secs_f32() * 1e3;
                    }
                    s.fec_bytes += fec_delta;
                    s.udp_blocked |= blocked;
                }
                if blocked {
                    if let Some(h) = self.host.upgrade() {
                        h.note_udp_blocked(member, self.peers[i].udp_lan);
                    }
                }
                self.adapt();
            }
            _ => {}
        }
    }

    /// Member `i` asks for a key frame: its browser (PLI/FIR) or its page (`page`, `KEY_ASK`).
    fn key_ask(&mut self, i: usize, page: bool) {
        let now = Instant::now();
        let at = now.saturating_duration_since(self.begun).as_millis() as u32;
        // Asked before the member could have seen the key frame already on its way: that one
        // answers it (a second one, a burst of many packets more, only adds loss).
        let held = !off("keyhold") && key_ask_held(self.last_key, now, self.peers[i].rtt);
        if !held {
            self.force_key = true;
        }
        let mut s = self.stats.lock();
        s.key_asks += 1;
        s.key_asks_held += held as u64;
        if s.key_log.len() < 4000 {
            s.key_log.push((at, if held { 3 } else if page { 4 } else { 1 }));
        }
    }

    /// FEC on member `i`'s stream once its media and payload type are known (`fec.rs`).
    fn set_fec(&mut self, i: usize) {
        let p = &mut self.peers[i];
        if p.fec_set {
            return;
        }
        let (Some(f), Some(mid), Some(pt)) = (p.fec_pts, p.mid, p.pt) else { return };
        let rate = p.fec.rate();
        let mut api = p.rtc.direct_api();
        if let Some(s) = api.stream_tx_by_mid(mid, None) {
            s.set_video_fec(Some(f.video_fec(pt)));
            s.set_fec_resend_frame(!off("fecresend"));
            if !off("rtxcap") {
                s.set_rtx_ratio_cap(Some(RTX_RATIO_CAP));
            }
            s.set_fec_rate(rate);
            s.set_fec_copies(p.fec.copies());
            p.fec_set = true;
        }
    }

    /// The slowest member's link sets the bitrate (`rate.rs`, within the role's limit) and, when
    /// low, the frame rate: one encoder serves them all.
    fn adapt(&mut self) {
        // What the encoder may use of each member's estimate: the FEC sent to it comes on top.
        let Some(estimate_kbps) = self.peers.iter().filter_map(|p| p.estimate_kbps.map(|k| (k as f32 / (1.0 + p.fec_share)) as u32)).min() else { return };
        self.stats.lock().fec_rate = self.peers.iter().map(|p| p.fec.rate()).fold(0.0, f32::max);
        let target = estimate_kbps.clamp(300, self.limit.kbps);
        if (target as f32 - self.kbps as f32).abs() > self.kbps as f32 * 0.1 {
            self.kbps = target;
            self.encoder.set_kbps(target);
        }
        let fps = if target < 800 { 15 } else if target < 2000 { 30 } else { 60 }.min(self.limit.fps);
        if fps != self.fps {
            self.fps = fps;
            self.src.set_fps(self.id, fps);
        }
        let mut s = self.stats.lock();
        if s.kbps != self.kbps && s.kbps_log.len() < 2000 {
            let at = self.begun.elapsed().as_millis() as u32;
            s.kbps_log.push((self.kbps, at));
        }
        s.kbps = self.kbps;
        s.fps = self.fps;
        s.estimate_kbps = estimate_kbps;
    }

    fn send(&mut self, f: Frame) -> anyhow::Result<()> {
        if !self.peers.iter().any(|p| p.connected && p.mid.is_some() && p.pt.is_some()) {
            return Ok(());
        }
        let info = self.encoder.info().clone();
        let size = {
            let st = self.stats.lock();
            (st.width, st.height)
        };
        if (f.width, f.height) != size {
            // A new size (the member resized, or the host lowered the pictures): a new encoder
            // of the same kind, a key frame first.
            let s = Settings { codec: self.codec, width: f.width, height: f.height, fps: self.limit.fps, kbps: self.kbps };
            self.encoder = encode::open(&s, !info.hardware)?;
            self.force_key = true;
            let mut st = self.stats.lock();
            st.width = f.width;
            st.height = f.height;
        }
        let since = f.drawn.saturating_duration_since(self.begun);
        let t0 = Instant::now();
        let key = std::mem::take(&mut self.force_key);
        let out = self.encoder.encode(&f.nv12, (since.as_nanos() / 100) as i64, key)?;
        let encode_ms = t0.elapsed().as_secs_f32() * 1e3;
        let rtp = MediaTime::from_90khz(since.as_micros() as u64 * 9 / 100);
        let mut bytes = 0usize;
        let mut keys = 0;
        let zero = MediaTime::from_90khz(0);
        for e in &out {
            bytes += e.data.len();
            keys += e.key as u64;
        }
        // The frame announced: the page matches it by its RTP time and measures camera-to-picture.
        // With the camera the picture was drawn with: the page places labels and marks over it by it.
        let m: Vec<String> = f.view_proj.iter().map(|x| if x.is_finite() { format!("{x:.6e}") } else { "0".into() }).collect();
        let msg = format!(
            "{{\"t\":{},\"s\":{},\"c\":{},\"r\":{:.2},\"e\":{:.2},\"b\":{},\"k\":{},\"f\":{},\"m\":[{}]}}",
            since.as_micros() as u64 * 9 / 100 % (1u64 << 32),
            f.seq,
            f.sent_ms,
            f.render_ms,
            encode_ms,
            bytes,
            self.kbps,
            self.fps,
            m.join(",")
        );
        for p in self.peers.iter_mut() {
            let (Some(mid), Some(pt)) = (p.mid, p.pt) else { continue };
            if !p.connected {
                continue;
            }
            for e in &out {
                // A unit's own picture time (an encoder may give a picture's output with the next one).
                let rtp = if e.time_100ns >= 0 { MediaTime::from_90khz(e.time_100ns as u64 * 9 / 1000) } else { rtp };
                // A key frame with stronger FEC while the link has any (`fec.rs`), then back.
                let boost = if e.key && p.fec_set && !off("keyfec") { p.fec.key_frame() } else { None };
                let fec_now = |rtc: &mut Rtc, (rate, copies): (f32, u8)| {
                    if let Some(s) = rtc.direct_api().stream_tx_by_mid(mid, None) {
                        s.set_fec_rate(rate);
                        s.set_fec_copies(copies);
                    }
                };
                if let Some(b) = boost {
                    fec_now(&mut p.rtc, b);
                }
                if let Some(w) = p.rtc.writer(mid) {
                    if w.playout_delay(zero, zero).write(pt, f.drawn, rtp, e.data.clone()).is_err() {
                        p.dead = true;
                    }
                }
                if boost.is_some() {
                    fec_now(&mut p.rtc, (p.fec.rate(), p.fec.copies()));
                }
            }
            if let Some(mut c) = p.chan.and_then(|c| p.rtc.channel(c)) {
                let _ = c.write(false, msg.as_bytes());
            }
        }
        if keys > 0 {
            self.last_key = Some(Instant::now());
        }
        let mut s = self.stats.lock();
        if keys > 0 && s.key_log.len() < 4000 {
            let at = self.begun.elapsed().as_millis() as u32;
            s.key_log.push((at, 2));
        }
        s.frames += 1;
        s.keyframes += keys;
        s.bytes += bytes as u64;
        push(&mut s.encode_ms, encode_ms);
        push(&mut s.render_ms, f.render_ms);
        push(&mut s.frame_bytes, bytes as u32);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_frame_asked_before_the_last_could_arrive_is_held() {
        let t = Instant::now();
        let ms = |v| Duration::from_millis(v);
        let rtt = Some(ms(150));
        // 150 ms round trip: an ask 60 ms after a key frame left was sent before the member had it.
        assert!(key_ask_held(Some(t), t + ms(60), rtt));
        // One a round trip later is about that key frame (lost too): a new one.
        assert!(!key_ask_held(Some(t), t + ms(150), rtt));
        // No key frame yet, or no round trip known: always made.
        assert!(!key_ask_held(None, t, rtt));
        assert!(!key_ask_held(Some(t), t + ms(1), None));
        // A very long round trip holds half a second at the most.
        assert!(!key_ask_held(Some(t), t + ms(501), Some(ms(2000))));
    }

    #[test]
    fn a_member_through_a_dual_stack_socket_is_reached_over_ipv4() {
        let v4: IpAddr = "192.168.1.20".parse().unwrap();
        let mapped: IpAddr = "::ffff:192.168.1.20".parse().unwrap();
        assert_eq!(local_ip_for(mapped), local_ip_for(v4));
        assert_eq!(local_ip_for("::ffff:127.0.0.1".parse().unwrap()), Some(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert_eq!(local_ip_for("::1".parse().unwrap()), Some(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        // An IPv6 member gets an IPv6 address of this machine (or none), never IPv4 or link-local.
        if let Some(a) = local_ip_for("fd00::1234".parse().unwrap()) {
            let IpAddr::V6(a) = a else { panic!("{a}: not IPv6") };
            assert_ne!(a.segments()[0] & 0xffc0, 0xfe80, "{a}: link-local");
        }
    }
}
