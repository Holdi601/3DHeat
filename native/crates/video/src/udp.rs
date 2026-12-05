//! The optional faster way in for members on the internet: UDP on the same
//! port number as the session (forwarded by the router's UPnP with the TCP
//! one, or by hand). One socket for every stream: a member's first packet must
//! be a STUN binding request naming a live stream's ICE user fragment (only the
//! member who got that answer through the gateway knows it); from then on its
//! address's packets go to that stream, whose WebRTC session checks the STUN
//! message's integrity and decrypts the rest. Anything else is dropped.
//!
//! The answer names this port as well as the session's TCP port (`tcp.rs`);
//! the browser tries both and keeps the one that works, UDP first: where the
//! router does not forward UDP the video simply comes over TCP. UDP is better
//! on a link that loses packets: a lost one is sent again without holding
//! back everything after it, and the link's rate is not halved for it.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use str0m::net::Protocol;

use crate::host::VideoHost;
use crate::tcp::{username_ufrag, TcpIn, TcpRoute};

/// Members' addresses kept at most, and how long one is kept without a packet.
const MAX_REMOTES: usize = 512;
const IDLE: Duration = Duration::from_secs(60);

/// The public UDP port while it is open.
pub struct PublicUdp {
    pub socket: Arc<UdpSocket>,
    pub port: u16,
    stop: Arc<AtomicBool>,
}

impl Drop for PublicUdp {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

impl PublicUdp {
    /// Opens `port` (all IPv4 addresses) and starts handing its packets to the streams.
    pub fn open(host: Weak<VideoHost>, port: u16) -> std::io::Result<Self> {
        let socket = Arc::new(UdpSocket::bind(("0.0.0.0", port))?);
        socket.set_read_timeout(Some(Duration::from_millis(500)))?;
        let stop = Arc::new(AtomicBool::new(false));
        let (s, st) = (socket.clone(), stop.clone());
        std::thread::Builder::new().name("video udp".into()).spawn(move || demux(&s, &st, &host))?;
        Ok(Self { socket, port, stop })
    }
}

fn demux(socket: &Arc<UdpSocket>, stop: &AtomicBool, host: &Weak<VideoHost>) {
    let mut known: HashMap<SocketAddr, (TcpRoute, Instant)> = HashMap::new();
    let mut buf = vec![0u8; 2048];
    let mut swept = Instant::now();
    while !stop.load(Ordering::Acquire) {
        let (n, from) = match socket.recv_from(&mut buf) {
            Ok(x) => x,
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::ConnectionReset) => continue,
            Err(_) => return,
        };
        let now = Instant::now();
        if now.duration_since(swept) > Duration::from_secs(10) {
            known.retain(|_, (r, at)| !r.stop.load(Ordering::Acquire) && now.duration_since(*at) < IDLE);
            swept = now;
        }
        let data = buf[..n].to_vec();
        let route = match known.get_mut(&from) {
            Some((r, at)) if !r.stop.load(Ordering::Acquire) => {
                *at = now;
                r.clone()
            }
            _ => {
                // A new address: only with a binding request naming a live stream's user fragment.
                let Some(h) = host.upgrade() else { return };
                let Some(r) = username_ufrag(&data).and_then(|u| h.tcp_route(u)).filter(|r| r.udp_local.is_some()) else { continue };
                if known.len() >= MAX_REMOTES {
                    continue;
                }
                if r.to.send(TcpIn::Udp { member: r.member, remote: from, socket: socket.clone() }).is_err() {
                    continue;
                }
                known.insert(from, (r.clone(), now));
                r
            }
        };
        let Some(local) = route.udp_local else { continue };
        if route.to.send(TcpIn::Data { remote: from, local, data, proto: Protocol::Udp }).is_err() {
            known.remove(&from);
            continue;
        }
        let _ = route.wake.send_to(&[0], route.wake_to);
    }
}
