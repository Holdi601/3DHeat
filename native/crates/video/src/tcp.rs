//! Video over the session's own TCP port (ICE-TCP, RFC 6544 / RFC 4571), for
//! members outside the local network: their browser opens a TCP connection to
//! the port they reached the session on (the forwarded port or the DynDNS
//! name), the session server sees a STUN message where TLS or HTTP would
//! start (`is_stun`) and hands the connection here. Its first message names
//! the stream's ICE user fragment, which only the member who got the answer
//! (through the gateway, with its token) knows; any other connection is
//! closed. From then on each frame goes to that member's WebRTC session
//! (str0m checks the STUN message's integrity with the ICE password, and
//! DTLS-SRTP encrypts the rest) and the stream's packets come back framed.
//!
//! The stream's thread never blocks on a slow link: each connection has a
//! writer thread with a short queue, and a packet that finds the queue full is
//! dropped (the member asks again for what it misses, and the link's estimate
//! lowers the bitrate), so the picture never falls seconds behind in a buffer.

use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use str0m::net::Protocol;

use crate::host::VideoHost;

/// STUN's magic cookie (RFC 5389).
const COOKIE: [u8; 4] = [0x21, 0x12, 0xa4, 0x42];
/// A frame at most (a STUN, DTLS or SRTP packet; WebRTC keeps them under the MTU).
pub const MAX_FRAME: usize = 1600;
/// Packets waiting for a slow link per connection at most (about 300 ms at 4 Mbit/s).
const QUEUE: usize = 128;
/// TCP connections per member at most (a browser opens one per candidate pair).
const PER_MEMBER: usize = 4;

/// Whether `b` (the first bytes on a fresh connection) begins an RFC 4571 frame holding a
/// STUN binding request; TLS (0x16) and HTTP (a letter) never do. `None`: too few bytes yet.
pub fn is_stun(b: &[u8]) -> Option<bool> {
    if b.first().is_some_and(|x| *x != 0) {
        return Some(false);
    }
    if b.len() < 10 {
        return None;
    }
    Some(b[2] == 0x00 && b[3] == 0x01 && b[6..10] == COOKIE)
}

/// The receiver's ICE user fragment from a STUN binding request (its USERNAME is
/// `receiver:sender`), or None when it is not one.
pub fn username_ufrag(msg: &[u8]) -> Option<&str> {
    if msg.len() < 20 || msg[0..2] != [0x00, 0x01] || msg[4..8] != COOKIE {
        return None;
    }
    let len = u16::from_be_bytes([msg[2], msg[3]]) as usize;
    let body = msg.get(20..20 + len)?;
    let mut i = 0;
    while i + 4 <= body.len() {
        let kind = u16::from_be_bytes([body[i], body[i + 1]]);
        let n = u16::from_be_bytes([body[i + 2], body[i + 3]]) as usize;
        let v = body.get(i + 4..i + 4 + n)?;
        if kind == 0x0006 {
            let s = std::str::from_utf8(v).ok()?;
            return s.split(':').next().filter(|u| !u.is_empty());
        }
        i += 4 + n.div_ceil(4) * 4;
    }
    None
}

/// What a connection's threads tell the stream's thread.
pub(crate) enum TcpIn {
    /// A member's connection, checked: packets for `remote` go into `out`.
    Conn {
        member: u64,
        remote: SocketAddr,
        out: mpsc::SyncSender<Vec<u8>>,
    },
    /// A member's address on the public UDP port (`udp.rs`): packets for `remote` go out of `socket`.
    Udp {
        member: u64,
        remote: SocketAddr,
        socket: Arc<UdpSocket>,
    },
    /// A packet from `remote` (to the stream's advertised address `local`, over `proto`).
    Data {
        remote: SocketAddr,
        local: SocketAddr,
        data: Vec<u8>,
        proto: Protocol,
    },
    Closed(SocketAddr),
}

/// Where a member's connection goes, by the user fragment of its stream's answer.
#[derive(Clone)]
pub(crate) struct TcpRoute {
    pub member: u64,
    pub to: mpsc::Sender<TcpIn>,
    pub wake: Arc<UdpSocket>,
    pub wake_to: SocketAddr,
    /// The TCP address the answer named (what the browser connects to, as the stream sees it).
    pub local: SocketAddr,
    /// The public UDP address the answer named, when the host has that port open (`udp.rs`).
    pub udp_local: Option<SocketAddr>,
    pub stop: Arc<AtomicBool>,
}

/// Reads one RFC 4571 frame; None at the end of the stream or on a frame too big.
fn read_frame(s: &mut impl Read) -> std::io::Result<Option<Vec<u8>>> {
    let mut len = [0u8; 2];
    match s.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let n = u16::from_be_bytes(len) as usize;
    if n == 0 || n > MAX_FRAME {
        return Ok(None);
    }
    let mut b = vec![0u8; n];
    s.read_exact(&mut b)?;
    Ok(Some(b))
}

/// A frame with its length in front.
pub(crate) fn framed(data: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(data.len() + 2);
    b.extend_from_slice(&(data.len() as u16).to_be_bytes());
    b.extend_from_slice(data);
    b
}

/// A connection the session server diverted (its first bytes looked like STUN): checked and
/// handed to its member's stream, or closed. Blocks up to a few seconds; call it off the
/// server's async threads.
pub fn accept(host: &Arc<VideoHost>, mut s: TcpStream, remote: SocketAddr) {
    let _ = s.set_nodelay(true);
    let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
    let Ok(Some(first)) = read_frame(&mut s) else { return };
    let Some(ufrag) = username_ufrag(&first) else { return };
    let Some(route) = host.tcp_route(ufrag) else { return };
    if route.stop.load(Ordering::Acquire) || !host.tcp_conn_admit(route.member, PER_MEMBER) {
        return;
    }
    let (Ok(mut rd), Ok(mut wr)) = (s.try_clone(), s.try_clone()) else {
        host.tcp_conn_done(route.member);
        return;
    };
    let _ = rd.set_read_timeout(Some(Duration::from_secs(30)));
    // A member that stops reading: its writer gives up instead of hanging on a full socket.
    let _ = wr.set_write_timeout(Some(Duration::from_secs(5)));
    let (out_tx, out_rx) = mpsc::sync_channel::<Vec<u8>>(QUEUE);
    let wake = |r: &TcpRoute| {
        let _ = r.wake.send_to(&[0], r.wake_to);
    };
    if route
        .to
        .send(TcpIn::Conn {
            member: route.member,
            remote,
            out: out_tx,
        })
        .is_err()
        || route
            .to
            .send(TcpIn::Data {
                remote,
                local: route.local,
                data: first,
                proto: Protocol::Tcp,
            })
            .is_err()
    {
        host.tcp_conn_done(route.member);
        return;
    }
    wake(&route);
    // Writer: what the stream sends, until it lets go of the queue (the member left).
    let _ = std::thread::Builder::new().name("video tcp out".into()).spawn(move || {
        while let Ok(b) = out_rx.recv() {
            if wr.write_all(&b).is_err() {
                break;
            }
        }
        let _ = wr.shutdown(Shutdown::Both);
    });
    // Reader: frames to the stream until the connection ends.
    let r2 = route.clone();
    let weak = Arc::downgrade(host);
    let _ = std::thread::Builder::new().name("video tcp in".into()).spawn(move || {
        while let Ok(Some(data)) = read_frame(&mut rd) {
            if r2.to.send(TcpIn::Data { remote, local: r2.local, data, proto: Protocol::Tcp }).is_err() {
                break;
            }
            wake(&r2);
        }
        let _ = r2.to.send(TcpIn::Closed(remote));
        wake(&r2);
        let _ = rd.shutdown(Shutdown::Both);
        if let Some(h) = weak.upgrade() {
            h.tcp_conn_done(r2.member);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A STUN binding request with USERNAME `user` (and a dummy attribute before it).
    fn binding(user: &str) -> Vec<u8> {
        let mut attrs = Vec::new();
        attrs.extend_from_slice(&[0x80, 0x2a, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 7, 8]);
        attrs.extend_from_slice(&[0x00, 0x06]);
        attrs.extend_from_slice(&(user.len() as u16).to_be_bytes());
        attrs.extend_from_slice(user.as_bytes());
        while attrs.len() % 4 != 0 {
            attrs.push(0);
        }
        let mut m = vec![0x00, 0x01];
        m.extend_from_slice(&(attrs.len() as u16).to_be_bytes());
        m.extend_from_slice(&COOKIE);
        m.extend_from_slice(&[9; 12]);
        m.extend_from_slice(&attrs);
        m
    }

    #[test]
    fn stun_is_told_from_tls_and_http() {
        let f = framed(&binding("abcd:wxyz"));
        assert_eq!(is_stun(&f), Some(true));
        assert_eq!(is_stun(&f[..5]), None, "too few bytes to tell");
        assert_eq!(is_stun(&[0x16, 0x03, 0x01]), Some(false), "TLS");
        assert_eq!(is_stun(b"GET / HTTP/1.1"), Some(false), "HTTP");
        let mut not = f.clone();
        not[6] = 0;
        assert_eq!(is_stun(&not), Some(false), "no magic cookie");
    }

    #[test]
    fn the_receivers_user_fragment() {
        assert_eq!(username_ufrag(&binding("host1:member9")), Some("host1"));
        assert_eq!(username_ufrag(&binding(":x")), None);
        let mut short = binding("host1:member9");
        short.truncate(30);
        assert_eq!(username_ufrag(&short), None, "cut short");
        let mut resp = binding("host1:member9");
        resp[1] = 0x01;
        resp[0] = 0x01;
        assert_eq!(username_ufrag(&resp), None, "not a request");
    }

    #[test]
    fn frames_round_trip_and_big_ones_end_the_stream() {
        let mut b = framed(b"hello");
        b.extend(framed(b"x"));
        let mut r = &b[..];
        assert_eq!(read_frame(&mut r).unwrap().as_deref(), Some(&b"hello"[..]));
        assert_eq!(read_frame(&mut r).unwrap().as_deref(), Some(&b"x"[..]));
        assert_eq!(read_frame(&mut r).unwrap(), None);
        let big = [0xff, 0xff, 0, 0];
        assert_eq!(read_frame(&mut &big[..]).unwrap(), None);
    }
}
