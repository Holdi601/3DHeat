//! `network_later`: a server that listens on this machine only until the host opens it to
//! the network (the app's own session, docs/multiplayer.md), on the same port then.

use heat3d_session::auth::{self, Cost};
use heat3d_session::server::{start, Running, ServeConfig};
use heat3d_session::tls::TlsMode;

async fn server(later: bool) -> Running {
    let dir = std::env::temp_dir().join(format!("heat3d-later-test-{}", auth::token()));
    let mut cfg = ServeConfig::new("0.0.0.0:0".parse().unwrap(), dir.clone());
    cfg.tls = TlsMode::SelfSigned(dir.join("tls"));
    cfg.session.cost = Cost::TEST;
    cfg.network_later = later;
    start(cfg).await.expect("server")
}

#[tokio::test]
async fn listens_on_loopback_only_until_opened() {
    let r = server(true).await;
    assert!(r.addr.ip().is_loopback(), "{}", r.addr);
    assert_eq!(r.control().network(), "local");
    assert!(tokio::net::TcpStream::connect(r.addr).await.is_ok());
    // A router port cannot be opened for a server nobody on the network reaches.
    assert!(r.control().set_open(true).is_err());
    r.stop().await;
}

#[tokio::test]
async fn without_it_the_network_is_there_from_the_start() {
    // Never opened here: only the state is asked (listening on all addresses is what the other test avoids).
    let dir = std::env::temp_dir().join(format!("heat3d-later-test-{}", auth::token()));
    let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), dir);
    cfg.tls = TlsMode::Off;
    cfg.session.cost = Cost::TEST;
    cfg.network_later = true;
    let r = start(cfg).await.expect("server");
    // A server bound to one address is not held back: it listens where it was told.
    assert_eq!(r.control().network(), "network");
    assert!(r.control().open_lan().await.is_ok());
    r.stop().await;
}

#[tokio::test]
#[cfg_attr(windows, ignore = "listening on all addresses makes Windows' firewall ask the person at the screen")]
async fn opening_keeps_the_port_and_this_machine() {
    let r = server(true).await;
    let port = r.addr.port();
    r.control().open_lan().await.expect("opened");
    assert_eq!(r.control().network(), "network");
    // The same port, on loopback and on all addresses now; asking again changes nothing.
    assert!(tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok());
    assert!(std::net::TcpListener::bind(("0.0.0.0", port)).is_err());
    r.control().open_lan().await.expect("still open");
    r.stop().await;
}
