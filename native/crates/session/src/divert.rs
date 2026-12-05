//! Connections on the session's port that are not for the gateway: a member's
//! browser opening the video's ICE-TCP connection (RFC 4571 framed STUN where
//! TLS or HTTP would start) to the same port it reached the session on, so
//! video works from the internet through the one forwarded port. The core
//! looks at a fresh connection's first bytes without taking them and hands such
//! a connection to the hook the video host set (`heat3d_video::tcp::accept`,
//! which closes it unless it names a live stream's ICE user fragment); every
//! other connection goes to the gateway as before, untouched.

use std::net::SocketAddr;
use std::sync::{Arc, RwLock};
use std::time::Duration;

/// Takes a diverted connection (blocking: run on a thread of its own).
pub type Hook = Arc<dyn Fn(std::net::TcpStream, SocketAddr) + Send + Sync>;

static HOOK: RwLock<Option<Hook>> = RwLock::new(None);

/// Sets (or clears) where ICE-TCP connections go.
pub fn set(h: Option<Hook>) {
    *HOOK.write().unwrap() = h;
}

/// Whether the first bytes begin an RFC 4571 frame with a STUN binding request (TLS starts
/// 0x16, HTTP a letter); None while there are too few to tell.
pub fn is_stun(b: &[u8]) -> Option<bool> {
    if b.first().is_some_and(|x| *x != 0) {
        return Some(false);
    }
    if b.len() < 10 {
        return None;
    }
    Some(b[2] == 0x00 && b[3] == 0x01 && b[6..10] == [0x21, 0x12, 0xa4, 0x42])
}

/// A fresh connection to serve as usual, or None when it went to the hook. Waits for the first
/// bytes only while they could be STUN (a connection that says nothing goes on after a while).
pub async fn sniff(tcp: tokio::net::TcpStream, peer: SocketAddr) -> Option<tokio::net::TcpStream> {
    let Some(hook) = HOOK.read().unwrap().clone() else { return Some(tcp) };
    let mut b = [0u8; 10];
    let until = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let n = match tokio::time::timeout_at(until, tcp.peek(&mut b)).await {
            Ok(Ok(n)) if n > 0 => n,
            _ => return Some(tcp),
        };
        match is_stun(&b[..n]) {
            Some(false) => return Some(tcp),
            Some(true) => break,
            // A STUN frame's first bytes, the rest on the way.
            None => tokio::time::sleep(Duration::from_millis(5)).await,
        }
    }
    let s = tcp.into_std().ok()?;
    s.set_nonblocking(false).ok()?;
    std::thread::Builder::new().name("ice-tcp".into()).spawn(move || hook(s, peer)).ok()?;
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn stun_goes_to_the_hook_and_tls_stays() {
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let tx = std::sync::Mutex::new(tx);
        set(Some(Arc::new(move |mut s: std::net::TcpStream, _| {
            use std::io::Read;
            let mut b = vec![0u8; 10];
            let _ = s.read_exact(&mut b);
            let _ = tx.lock().unwrap().send(b);
        })));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = l.local_addr().unwrap();
        // STUN in two pieces: diverted, nothing taken from it.
        let stun = [0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x21, 0x12, 0xa4, 0x42];
        let mut c = tokio::net::TcpStream::connect(at).await.unwrap();
        c.write_all(&stun[..3]).await.unwrap();
        let (s, peer) = l.accept().await.unwrap();
        let w = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(30)).await;
            c.write_all(&stun[3..]).await.unwrap();
            c
        });
        assert!(sniff(s, peer).await.is_none(), "STUN diverted");
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), stun.to_vec());
        drop(w.await);
        // TLS: served as usual, its bytes still there.
        let mut c = tokio::net::TcpStream::connect(at).await.unwrap();
        c.write_all(&[0x16, 0x03, 0x01, 0x00]).await.unwrap();
        let (s, peer) = l.accept().await.unwrap();
        let mut s = sniff(s, peer).await.expect("TLS stays");
        let mut b = [0u8; 4];
        s.read_exact(&mut b).await.unwrap();
        assert_eq!(b, [0x16, 0x03, 0x01, 0x00]);
        set(None);
        assert_eq!(is_stun(b"GET /"), Some(false));
        assert_eq!(is_stun(&[0, 1]), None);
    }
}
