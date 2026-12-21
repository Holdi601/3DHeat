//! Direct (router), the session server's side: addresses outside the local
//! network are shut out until the host opens a router port, and again once it
//! is closed; never without TLS; and the public certificate is shown to the
//! internet only, the local network keeping the one its members checked.

use heat3d_session::auth;
use heat3d_session::gateway::{Gateway, GatewayConfig, HostLink, NetLimits};
use heat3d_session::proxy::TrustedProxies;
use heat3d_session::session::Config;
use heat3d_session::tls::{self, TlsMode};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use sha2::{Digest, Sha256};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn gateway(tls: bool) -> (Arc<Gateway>, String) {
    let dir = std::env::temp_dir().join(format!("heat3d-direct-open-{}", auth::token()));
    let m = tls::material(&TlsMode::SelfSigned(dir.clone()))
        .unwrap()
        .unwrap();
    let mut session = Config::default();
    session.cost = auth::Cost::TEST;
    let gcfg = GatewayConfig {
        expose: false,
        allow_origins: vec![],
        session,
        password_phc: None,
        host_token: auth::token(),
        dataset: None,
        tls_cert_pem: tls.then(|| String::from_utf8(m.cert_pem.clone()).unwrap()),
        tls_key_pem: tls.then(|| String::from_utf8(m.key_pem.clone()).unwrap()),
        hsts: false,
        mounts: vec![],
        host_mounts: vec![],
        member_mounts: vec![],
        limits: NetLimits {
            requests_burst: 1e12,
            requests_per_sec: 1e12,
            ..NetLimits::default()
        },
        proxies: TrustedProxies::default(),
        local_claim: true,
        restore: None,
    };
    let gw = Gateway::new(
        gcfg,
        HostLink::Local {
            router: axum::Router::new(),
            audit: Arc::new(|_| {}),
        },
    )
    .unwrap();
    let _ = std::fs::remove_dir_all(dir);
    (gw, m.fingerprint)
}

#[derive(Debug)]
struct AnyCert(Arc<Mutex<Option<String>>>);

impl ServerCertVerifier for AnyCert {
    fn verify_server_cert(
        &self,
        ee: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let fp = Sha256::digest(ee.as_ref())
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<Vec<_>>()
            .join(":");
        *self.0.lock().unwrap() = Some(fp);
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            m,
            c,
            d,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            m,
            c,
            d,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// `/session.json` from `peer`, over TLS: the status code and the certificate shown; None when refused.
async fn fetch(gw: &Arc<Gateway>, peer: &str) -> Option<(u16, String)> {
    let peer: SocketAddr = peer.parse().unwrap();
    let (client, server) = tokio::io::duplex(1 << 16);
    tokio::spawn(gw.clone().serve_conn(server, peer));
    let seen = Arc::new(Mutex::new(None));
    let cfg = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .dangerous()
    .with_custom_certificate_verifier(Arc::new(AnyCert(seen.clone())))
    .with_no_client_auth();
    let run = async {
        let mut tls = tokio_rustls::TlsConnector::from(Arc::new(cfg))
            .connect(ServerName::try_from("localhost").unwrap(), client)
            .await
            .ok()?;
        tls.write_all(b"GET /session.json HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
            .await
            .ok()?;
        let mut b = Vec::new();
        let _ = tls.read_to_end(&mut b).await;
        let code = String::from_utf8_lossy(&b)
            .split(' ')
            .nth(1)?
            .parse()
            .ok()?;
        Some((code, seen.lock().unwrap().clone()?))
    };
    tokio::time::timeout(Duration::from_secs(5), run)
        .await
        .ok()
        .flatten()
}

#[tokio::test]
async fn the_internet_is_shut_out_until_a_router_port_is_open_and_again_after() {
    let (gw, fp) = gateway(true);
    let lan = "192.168.1.9:50000";
    let wan = "81.2.3.4:50000";
    assert_eq!(fetch(&gw, lan).await.map(|r| r.0), Some(200));
    assert!(
        fetch(&gw, wan).await.is_none(),
        "an internet address before Direct"
    );
    assert!(!gw.is_open());
    gw.set_open(true);
    assert!(gw.is_open());
    assert_eq!(fetch(&gw, wan).await, Some((200, fp.clone())));
    // The session says it is exposed to the internet while open.
    gw.set_open(false);
    assert!(
        fetch(&gw, wan).await.is_none(),
        "an internet address after Direct"
    );
    assert_eq!(fetch(&gw, lan).await.map(|r| r.0), Some(200));
}

#[test]
fn never_open_without_tls() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let (gw, _) = gateway(false);
        gw.set_open(true);
        assert!(!gw.is_open(), "plain HTTP never answers the internet");
        assert!(gw.set_public_tls(None).is_err());
    });
}

#[tokio::test]
async fn the_public_certificate_is_for_the_internet_only() {
    let (gw, base) = gateway(true);
    // A second certificate stands in for the CA's.
    let dir = std::env::temp_dir().join(format!("heat3d-direct-pub-{}", auth::token()));
    let m = tls::material(&TlsMode::SelfSigned(dir.clone()))
        .unwrap()
        .unwrap();
    let _ = std::fs::remove_dir_all(dir);
    assert_ne!(m.fingerprint, base);
    gw.set_open(true);
    gw.set_public_tls(Some((&m.cert_pem, &m.key_pem, None)))
        .unwrap();
    assert_eq!(
        fetch(&gw, "81.2.3.4:1").await.map(|r| r.1),
        Some(m.fingerprint.clone())
    );
    assert_eq!(
        fetch(&gw, "192.168.1.9:1").await.map(|r| r.1),
        Some(base.clone())
    );
    // A key that is not the certificate's is refused, and changes nothing.
    let dir = std::env::temp_dir().join(format!("heat3d-direct-bad-{}", auth::token()));
    let n = tls::material(&TlsMode::SelfSigned(dir.clone()))
        .unwrap()
        .unwrap();
    let _ = std::fs::remove_dir_all(dir);
    assert!(gw
        .set_public_tls(Some((&m.cert_pem, &n.key_pem, None)))
        .is_err());
    assert_eq!(
        fetch(&gw, "81.2.3.4:1").await.map(|r| r.1),
        Some(m.fingerprint.clone())
    );
    gw.set_public_tls(None).unwrap();
    assert_eq!(fetch(&gw, "81.2.3.4:1").await.map(|r| r.1), Some(base));
}
