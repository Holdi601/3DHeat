//! Direct (router) against a stand-in router on this machine (UPnP-IGD:
//! search answered on UDP, description and control over HTTP, a forward
//! table and an IPv6 firewall): the forward is made with a lease and our
//! description, listed, renewed and removed; a crash's leftover is removed at
//! the next start (ours only); nothing is asked of the router without the
//! host's OK; and a start that fails leaves nothing behind.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::{get, post};
use heat3d_server::direct::{self, DirectLocal, Saved};
use std::collections::BTreeMap;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
struct Entry {
    internal: String,
    internal_port: u16,
    desc: String,
    lease: u32,
}

#[derive(Default)]
struct Igd {
    /// External port -> forward.
    table: Mutex<BTreeMap<u16, Entry>>,
    pinholes: Mutex<BTreeMap<u16, (String, u16, u32)>>,
    next_pin: AtomicUsize,
    /// Every question asked (search and control).
    asked: AtomicUsize,
    external: Mutex<String>,
}

const SCPD: &str = r#"<?xml version="1.0"?><scpd xmlns="urn:schemas-upnp-org:service-1-0"><actionList>
<action><name>AddPortMapping</name><argumentList>
<argument><name>NewRemoteHost</name><direction>in</direction></argument><argument><name>NewExternalPort</name><direction>in</direction></argument><argument><name>NewProtocol</name><direction>in</direction></argument>
<argument><name>NewInternalPort</name><direction>in</direction></argument><argument><name>NewInternalClient</name><direction>in</direction></argument><argument><name>NewEnabled</name><direction>in</direction></argument>
<argument><name>NewPortMappingDescription</name><direction>in</direction></argument><argument><name>NewLeaseDuration</name><direction>in</direction></argument></argumentList></action>
<action><name>DeletePortMapping</name><argumentList>
<argument><name>NewRemoteHost</name><direction>in</direction></argument><argument><name>NewExternalPort</name><direction>in</direction></argument><argument><name>NewProtocol</name><direction>in</direction></argument></argumentList></action>
<action><name>GetExternalIPAddress</name><argumentList><argument><name>NewExternalIPAddress</name><direction>out</direction></argument></argumentList></action>
<action><name>GetGenericPortMappingEntry</name><argumentList><argument><name>NewPortMappingIndex</name><direction>in</direction></argument></argumentList></action>
</actionList></scpd>"#;

fn desc() -> String {
    r#"<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType><deviceList><device>
<deviceType>urn:schemas-upnp-org:device:WANDevice:1</deviceType><deviceList><device>
<deviceType>urn:schemas-upnp-org:device:WANConnectionDevice:1</deviceType><serviceList>
<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><serviceId>urn:upnp-org:serviceId:WANIPConn1</serviceId>
<controlURL>/ctl</controlURL><eventSubURL>/evt</eventSubURL><SCPDURL>/scpd.xml</SCPDURL></service>
<service><serviceType>urn:schemas-upnp-org:service:WANIPv6FirewallControl:1</serviceType><serviceId>urn:upnp-org:serviceId:WANIPv6Firewall1</serviceId>
<controlURL>/fw</controlURL><eventSubURL>/evt6</eventSubURL><SCPDURL>/fw.xml</SCPDURL></service>
</serviceList></device></deviceList></device></deviceList></device></root>"#
        .to_string()
}

fn tag<'a>(body: &'a str, name: &str) -> &'a str {
    let open = format!("<{name}>");
    let Some(i) = body.find(&open) else { return "" };
    let rest = &body[i + open.len()..];
    &rest[..rest.find('<').unwrap_or(rest.len())]
}

fn soap(action: &str, service: &str, inner: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:{action}Response xmlns:u="{service}">{inner}</u:{action}Response></s:Body></s:Envelope>"#
    )
}

fn fault(code: u16, d: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>{code}</errorCode><errorDescription>{d}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>"#
    )
}

async fn control(
    State(igd): State<Arc<Igd>>,
    h: HeaderMap,
    body: Bytes,
) -> (axum::http::StatusCode, String) {
    igd.asked.fetch_add(1, Ordering::Relaxed);
    let action = h
        .get("SOAPAction")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_matches('"')
        .rsplit('#')
        .next()
        .unwrap_or("")
        .to_string();
    let b = String::from_utf8_lossy(&body).to_string();
    let svc = "urn:schemas-upnp-org:service:WANIPConnection:1";
    let ok = |inner: &str| (axum::http::StatusCode::OK, soap(&action, svc, inner));
    let err = |c: u16, d: &str| (axum::http::StatusCode::INTERNAL_SERVER_ERROR, fault(c, d));
    match action.as_str() {
        "GetExternalIPAddress" => ok(&format!(
            "<NewExternalIPAddress>{}</NewExternalIPAddress>",
            igd.external.lock().unwrap()
        )),
        "AddPortMapping" => {
            let port: u16 = tag(&b, "NewExternalPort").parse().unwrap_or(0);
            let e = Entry {
                internal: tag(&b, "NewInternalClient").into(),
                internal_port: tag(&b, "NewInternalPort").parse().unwrap_or(0),
                desc: tag(&b, "NewPortMappingDescription").into(),
                lease: tag(&b, "NewLeaseDuration").parse().unwrap_or(0),
            };
            let mut t = igd.table.lock().unwrap();
            if let Some(old) = t.get(&port) {
                if old.internal != e.internal {
                    return err(718, "ConflictInMappingEntry");
                }
            }
            t.insert(port, e);
            ok("")
        }
        "DeletePortMapping" => {
            let port: u16 = tag(&b, "NewExternalPort").parse().unwrap_or(0);
            match igd.table.lock().unwrap().remove(&port) {
                Some(_) => ok(""),
                None => err(714, "NoSuchEntryInArray"),
            }
        }
        "GetGenericPortMappingEntry" => {
            let i: usize = tag(&b, "NewPortMappingIndex").parse().unwrap_or(usize::MAX);
            let t = igd.table.lock().unwrap();
            match t.iter().nth(i) {
                Some((port, e)) => ok(&format!("<NewRemoteHost></NewRemoteHost><NewExternalPort>{port}</NewExternalPort><NewProtocol>TCP</NewProtocol><NewInternalPort>{}</NewInternalPort><NewInternalClient>{}</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>{}</NewPortMappingDescription><NewLeaseDuration>{}</NewLeaseDuration>", e.internal_port, e.internal, e.desc, e.lease)),
                None => err(713, "SpecifiedArrayIndexInvalid"),
            }
        }
        _ => err(401, "Invalid Action"),
    }
}

async fn firewall(
    State(igd): State<Arc<Igd>>,
    h: HeaderMap,
    body: Bytes,
) -> (axum::http::StatusCode, String) {
    igd.asked.fetch_add(1, Ordering::Relaxed);
    let action = h
        .get("SOAPAction")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_matches('"')
        .rsplit('#')
        .next()
        .unwrap_or("")
        .to_string();
    let b = String::from_utf8_lossy(&body).to_string();
    let svc = "urn:schemas-upnp-org:service:WANIPv6FirewallControl:1";
    let ok = |inner: &str| (axum::http::StatusCode::OK, soap(&action, svc, inner));
    match action.as_str() {
        "GetFirewallStatus" => ok(
            "<FirewallEnabled>1</FirewallEnabled><InboundPinholeAllowed>1</InboundPinholeAllowed>",
        ),
        "AddPinhole" => {
            let id = igd.next_pin.fetch_add(1, Ordering::Relaxed) as u16 + 7;
            igd.pinholes.lock().unwrap().insert(
                id,
                (
                    tag(&b, "InternalClient").into(),
                    tag(&b, "InternalPort").parse().unwrap_or(0),
                    tag(&b, "LeaseTime").parse().unwrap_or(0),
                ),
            );
            ok(&format!("<UniqueID>{id}</UniqueID>"))
        }
        "UpdatePinhole" => ok(""),
        "DeletePinhole" => {
            let id: u16 = tag(&b, "UniqueID").parse().unwrap_or(0);
            igd.pinholes.lock().unwrap().remove(&id);
            ok("")
        }
        _ => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            fault(401, "Invalid Action"),
        ),
    }
}

/// The stand-in router: its search address (UDP) for `upnpSearch`.
async fn igd(external: &str) -> (Arc<Igd>, SocketAddr) {
    let igd = Arc::new(Igd::default());
    *igd.external.lock().unwrap() = external.into();
    let http = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hp = http.local_addr().unwrap().port();
    let app = axum::Router::new()
        .route("/desc.xml", get(|| async { desc() }))
        .route("/scpd.xml", get(|| async { SCPD }))
        .route("/ctl", post(control))
        .route("/fw", post(firewall))
        .with_state(igd.clone());
    tokio::spawn(async move { axum::serve(http, app).await.unwrap() });
    let udp = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let ua = udp.local_addr().unwrap();
    let i2 = igd.clone();
    tokio::spawn(async move {
        let mut b = [0u8; 2048];
        while let Ok((n, from)) = udp.recv_from(&mut b).await {
            if !String::from_utf8_lossy(&b[..n]).starts_with("M-SEARCH") {
                continue;
            }
            i2.asked.fetch_add(1, Ordering::Relaxed);
            let r = format!("HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: http://127.0.0.1:{hp}/desc.xml\r\nSERVER: test UPnP/1.0\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\nUSN: uuid:test::urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n");
            let _ = udp.send_to(r.as_bytes(), from).await;
        }
    });
    (igd, ua)
}

fn dir(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "heat3d-direct-{tag}-{}",
        heat3d_session::auth::token()
    ))
}

#[tokio::test]
async fn the_stand_in_router_is_found() {
    let (_igd, search) = igd("81.2.3.4").await;
    let cfg = DirectLocal {
        upnp_search: Some(search),
        ..Default::default()
    };
    let r = direct::find_router(&cfg).await;
    assert!(r.is_ok(), "{:?}", r.err());
}

#[tokio::test]
async fn a_forward_is_made_with_a_lease_listed_renewed_and_removed() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("forward");
    let cfg = DirectLocal {
        upnp_search: Some(search),
        ipv6: Some(false),
        ..Default::default()
    };
    let mut o = direct::open(&cfg, 47878, &state)
        .await
        .expect("open");
    assert_eq!(o.external_v4, Some("81.2.3.4".parse().unwrap()));
    assert!(!o.v4_shared);
    assert_eq!(o.address(), Some("81.2.3.4".parse().unwrap()));
    let e = igd
        .table
        .lock()
        .unwrap()
        .get(&47878)
        .cloned()
        .expect("forwarded");
    assert_eq!(
        e,
        Entry {
            internal: "127.0.0.1".into(),
            internal_port: 47878,
            desc: direct::DESCRIPTION.into(),
            lease: 7200
        }
    );
    assert!(o.until().is_some());
    // Written down before it is used.
    assert!(direct::read_saved(&direct::state_file(&state))
        .iter()
        .any(|s| matches!(
            s,
            Saved::Upnp {
                external_port: 47878,
                ..
            }
        )));
    let r = o.router.clone().unwrap();
    assert_eq!(
        direct::listed(&r, 47878, SocketAddrV4::new(Ipv4Addr::LOCALHOST, 47878)).await,
        Some(true)
    );
    o.renew(&cfg).await.expect("renew");
    assert_eq!(igd.table.lock().unwrap().len(), 1);
    o.close().await.expect("close");
    assert!(
        igd.table.lock().unwrap().is_empty(),
        "nothing left on the router"
    );
    assert!(igd.pinholes.lock().unwrap().is_empty(), "no pinhole left");
    assert_eq!(
        direct::listed(&r, 47878, SocketAddrV4::new(Ipv4Addr::LOCALHOST, 47878)).await,
        Some(false)
    );
    assert!(
        !direct::state_file(&state).exists(),
        "the record goes with it"
    );
    let _ = std::fs::remove_dir_all(state);
}

#[tokio::test]
async fn an_ipv6_pinhole_is_opened_recorded_and_removed_after_a_crash() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("pinhole");
    let cfg = DirectLocal {
        upnp_search: Some(search),
        ..Default::default()
    };
    let router = direct::find_router(&cfg).await.expect("router");
    let file = direct::state_file(&state);
    let (v6, ph) = direct::open_v6(
        Some(&router),
        "2a02:1:2::5".parse().unwrap(),
        47883,
        Duration::from_secs(600),
        &file,
    )
    .await;
    assert_eq!(v6, direct::V6::Pinhole);
    let ph = ph.unwrap();
    assert_eq!(
        igd.pinholes.lock().unwrap().get(&ph.id).cloned(),
        Some(("2a02:1:2::5".into(), 47883, 600))
    );
    assert!(direct::read_saved(&file)
        .iter()
        .any(|s| matches!(s, Saved::Pinhole { .. })));
    // Without a router to ask, the host is told to open it by hand.
    let (v6, ph2) = direct::open_v6(
        None,
        "2a02:1:2::5".parse().unwrap(),
        47883,
        Duration::from_secs(600),
        &file,
    )
    .await;
    assert_eq!(v6, direct::V6::Manual);
    assert!(ph2.is_none());
    std::mem::forget(ph);
    direct::cleanup(&cfg, &state).await;
    assert!(
        igd.pinholes.lock().unwrap().is_empty(),
        "the pinhole was left"
    );
    assert!(!file.exists());
    let _ = std::fs::remove_dir_all(state);
}

#[tokio::test]
async fn a_shared_address_is_told_and_not_used() {
    let (igd, search) = igd("100.64.3.4").await;
    let state = dir("shared");
    let cfg = DirectLocal {
        upnp_search: Some(search),
        ipv6: Some(false),
        ..Default::default()
    };
    let o = direct::open(&cfg, 47879, &state)
        .await
        .expect("open");
    assert!(o.v4_shared);
    assert!(o.address().is_none(), "never the shared IPv4 address");
    o.close().await.unwrap();
    assert!(igd.table.lock().unwrap().is_empty());
    let _ = std::fs::remove_dir_all(state);
}

#[tokio::test]
async fn a_crashs_leftover_is_removed_at_the_next_start_and_only_ours() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("crash");
    let cfg = DirectLocal {
        upnp_search: Some(search),
        ipv6: Some(false),
        ..Default::default()
    };
    // Someone else's forward on the same router.
    igd.table.lock().unwrap().insert(
        8080,
        Entry {
            internal: "127.0.0.1".into(),
            internal_port: 8080,
            desc: "Game console".into(),
            lease: 0,
        },
    );
    let o = direct::open(&cfg, 47880, &state)
        .await
        .expect("open");
    // The program ends without closing (a crash).
    std::mem::forget(o);
    assert_eq!(igd.table.lock().unwrap().len(), 2);
    let removed = direct::cleanup(&cfg, &state).await;
    assert!(!removed.is_empty());
    let t = igd.table.lock().unwrap().clone();
    assert_eq!(t.len(), 1, "only ours removed: {t:?}");
    assert!(t.contains_key(&8080));
    assert!(!direct::state_file(&state).exists());
    // An empty record asks the router nothing.
    let before = igd.asked.load(Ordering::Relaxed);
    assert!(direct::cleanup(&cfg, &state).await.is_empty());
    assert_eq!(igd.asked.load(Ordering::Relaxed), before);
    let _ = std::fs::remove_dir_all(state);
}

/// A second 3DHeat started while a session is public: the first one's way in stays.
#[tokio::test]
async fn a_second_server_leaves_what_the_first_opened() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("second");
    let cfg = DirectLocal { upnp_search: Some(search), ipv6: Some(false), ..Default::default() };
    let first = public(search, &state, 47888, "0.0.0.0");
    first.cleanup().await;
    let o = direct::open(&cfg, 47888, &state).await.expect("open");
    assert!(!igd.table.lock().unwrap().is_empty());
    let second = public(search, &state, 47889, "0.0.0.0");
    second.cleanup().await;
    assert!(!igd.table.lock().unwrap().is_empty(), "the first one's forward was removed");
    // Both gone without closing (a crash): the next start removes it.
    std::mem::forget(o);
    drop((first, second));
    public(search, &state, 47890, "0.0.0.0").cleanup().await;
    assert!(igd.table.lock().unwrap().is_empty());
    let _ = std::fs::remove_dir_all(state);
}

#[tokio::test]
async fn a_lease_that_ran_out_is_not_removed_again() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("expired");
    let cfg = DirectLocal {
        upnp_search: Some(search),
        ..Default::default()
    };
    // A record whose lease ended long ago (the router dropped it, the port may be someone else's now).
    direct::remember(
        &direct::state_file(&state),
        Saved::Upnp {
            local: Ipv4Addr::LOCALHOST,
            external_port: 9999,
            internal_port: 9999,
            until_ms: 1,
        },
    );
    igd.table.lock().unwrap().insert(
        9999,
        Entry {
            internal: "127.0.0.1".into(),
            internal_port: 9999,
            desc: "Game console".into(),
            lease: 0,
        },
    );
    assert!(direct::cleanup(&cfg, &state).await.is_empty());
    assert!(igd.table.lock().unwrap().contains_key(&9999));
    assert_eq!(
        igd.asked.load(Ordering::Relaxed),
        0,
        "nothing asked for an ended lease"
    );
    let _ = std::fs::remove_dir_all(state);
}

/// The public route as the host's browser calls it.
async fn call(
    p: &Arc<heat3d_server::public::Public>,
    path: &str,
    body: &str,
) -> (u16, serde_json::Value) {
    use tower::ServiceExt;
    let req = axum::http::Request::post(path)
        .header("content-type", "application/json")
        .body(axum::body::Body::from(body.to_string()))
        .unwrap();
    let res = p.router().oneshot(req).await.unwrap();
    let code = res.status().as_u16();
    let b = axum::body::to_bytes(res.into_body(), 1 << 20)
        .await
        .unwrap();
    (
        code,
        serde_json::from_slice(&b).unwrap_or(serde_json::Value::Null),
    )
}

/// The status, as the host's panel asks for it.
async fn status(p: &Arc<heat3d_server::public::Public>) -> serde_json::Value {
    use tower::ServiceExt;
    let res = p.router().oneshot(axum::http::Request::get("/").body(axum::body::Body::empty()).unwrap()).await.unwrap();
    let b = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
    serde_json::from_slice(&b).unwrap()
}

fn public(
    search: SocketAddr,
    state: &std::path::Path,
    port: u16,
    bind: &str,
) -> Arc<heat3d_server::public::Public> {
    public_with(search, state, port, bind, serde_json::json!({}))
}

/// [`public`] with more of `direct`'s local configuration.
fn public_with(
    search: SocketAddr,
    state: &std::path::Path,
    port: u16,
    bind: &str,
    more: serde_json::Value,
) -> Arc<heat3d_server::public::Public> {
    // IPv6 off: the way in is the stand-in router's alone, whatever this machine's addresses are.
    // The self-test goes to this machine, never to the stand-in public address.
    let mut direct = serde_json::json!({ "upnpSearch": search.to_string(), "ipv6": false, "checkVia": "127.0.0.1" });
    for (k, v) in more.as_object().unwrap() {
        direct[k] = v.clone();
    }
    let local: heat3d_server::public::LocalConfig = serde_json::from_value(serde_json::json!({ "direct": direct })).unwrap();
    heat3d_server::public::Public::new(
        local,
        heat3d_server::public::ServerFacts {
            port,
            bind: bind.parse().unwrap(),
            tls: true,
            expose: false,
            cert_file: None,
            base: Default::default(),
            state_dir: state.to_path_buf(),
        },
    )
}

#[tokio::test]
async fn nothing_is_asked_of_the_router_without_the_hosts_ok() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("consent");
    let p = public(search, &state, 47881, "0.0.0.0");
    let (code, _) = call(&p, "/start", r#"{"mode":"direct"}"#).await;
    assert_eq!(code, 400);
    let (code, _) = call(
        &p,
        "/start",
        r#"{"mode":"direct","consent":false,"lookup":true}"#,
    )
    .await;
    assert_eq!(code, 400);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        igd.asked.load(Ordering::Relaxed),
        0,
        "the router was asked without consent"
    );
    assert!(igd.table.lock().unwrap().is_empty());
    assert!(!direct::state_file(&state).exists());
    let _ = std::fs::remove_dir_all(state);
}

#[tokio::test]
async fn a_start_that_fails_leaves_nothing_on_the_router() {
    // The router's own address is shared (carrier-grade NAT) and IPv6 is off: no way in, after the forward was made.
    let (igd, search) = igd("100.64.0.5").await;
    let state = dir("fails");
    let mut cfg =
        heat3d_session::server::ServeConfig::new("0.0.0.0:0".parse().unwrap(), state.clone());
    cfg.tls = heat3d_session::tls::TlsMode::SelfSigned(state.join("tls"));
    let running = heat3d_session::server::start(cfg).await.expect("server");
    let p = public(search, &state, running.addr.port(), "0.0.0.0");
    p.attach(running.control(), running.fingerprint.clone());
    let s = p
        .start_now(heat3d_server::public::StartReq {
            mode: heat3d_server::public::Mode::Direct,
            consent: true,
            address: None,
            cert: None,
            name: None,
            public_port: None,
            duckdns_token: None,
        })
        .await;
    assert_eq!(s["phase"], "failed", "{s}");
    assert!(
        s["error"].as_str().unwrap().contains("carrier-grade NAT"),
        "{s}"
    );
    assert!(
        igd.asked.load(Ordering::Relaxed) > 0,
        "the router was asked"
    );
    assert!(!running.control().is_open());
    running.stop().await;
    assert!(
        igd.table.lock().unwrap().is_empty(),
        "a failed start left a forward"
    );
    assert!(igd.pinholes.lock().unwrap().is_empty());
    assert!(!direct::state_file(&state).exists());
    let _ = std::fs::remove_dir_all(state);
}

#[tokio::test]
async fn direct_on_a_running_server_then_stop_removes_it_all() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("running");
    let mut cfg =
        heat3d_session::server::ServeConfig::new("0.0.0.0:0".parse().unwrap(), state.clone());
    cfg.tls = heat3d_session::tls::TlsMode::SelfSigned(state.join("tls"));
    cfg.session.cost = heat3d_session::auth::Cost::TEST;
    let running = heat3d_session::server::start(cfg).await.expect("server");
    let port = running.addr.port();
    let p = public(search, &state, port, "0.0.0.0");
    p.attach(running.control(), running.fingerprint.clone());
    let s = p
        .start_now(heat3d_server::public::StartReq {
            mode: heat3d_server::public::Mode::Direct,
            consent: true,
            address: None,
            cert: None,
            name: None,
            public_port: None,
            duckdns_token: None,
        })
        .await;
    assert_eq!(s["phase"], "on", "{s}");
    assert_eq!(s["url"], format!("https://81.2.3.4:{port}"));
    assert!(running.control().is_open());
    let d = &s["direct"];
    assert_eq!(d["how"], "UPnP");
    assert_eq!(d["port"], port);
    assert_eq!(d["cert"]["kind"], "self-signed");
    assert_eq!(
        d["cert"]["fingerprint"].as_str(),
        running.fingerprint.as_deref()
    );
    assert!(d["until"].as_u64().unwrap() > direct::now_ms() + 3600_000);
    let router_check = s["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["what"] == "router")
        .cloned()
        .unwrap();
    assert_eq!(router_check["ok"], true);
    // The way in answers as this server, over TLS 1.3, with its own certificate (pinned by fingerprint).
    let public_check = s["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["what"] == "public")
        .cloned()
        .unwrap();
    assert_eq!(public_check["ok"], true, "{public_check}");
    assert_eq!(public_check["detail"], "TLS 1.3");
    assert_eq!(igd.table.lock().unwrap().len(), 1);
    let (code, s) = call(&p, "/stop", "{}").await;
    assert_eq!(code, 200);
    assert_eq!(s["phase"], "off");
    assert!(!running.control().is_open(), "the internet shut out again");
    assert!(
        igd.table.lock().unwrap().is_empty(),
        "nothing left on the router"
    );
    assert!(igd.pinholes.lock().unwrap().is_empty(), "no pinhole left");
    assert!(!direct::state_file(&state).exists());
    running.stop().await;
    let _ = std::fs::remove_dir_all(state);
}

async fn tls_server(state: &std::path::Path) -> heat3d_session::server::Running {
    let mut cfg = heat3d_session::server::ServeConfig::new("0.0.0.0:0".parse().unwrap(), state.to_path_buf());
    cfg.tls = heat3d_session::tls::TlsMode::SelfSigned(state.join("tls"));
    cfg.session.cost = heat3d_session::auth::Cost::TEST;
    heat3d_session::server::start(cfg).await.expect("server")
}

fn direct_req(address: Option<&str>) -> heat3d_server::public::StartReq {
    heat3d_server::public::StartReq {
        mode: heat3d_server::public::Mode::Direct,
        consent: true,
        address: address.map(str::to_string),
        cert: None,
        name: None,
        public_port: None,
        duckdns_token: None,
    }
}

/// No DynDNS name, no token, no website: the router's own answer is the address, the link
/// carries the server's own certificate's fingerprint, and a new router address shows (with the
/// old one) within the check's interval.
#[tokio::test]
async fn without_a_name_the_routers_address_is_used_and_followed_when_it_changes() {
    let (igd, search) = igd("81.2.3.4").await;
    let state = dir("follow");
    let running = tls_server(&state).await;
    let port = running.addr.port();
    let p = public_with(search, &state, port, "0.0.0.0", serde_json::json!({ "addressCheckSecs": 1 }));
    p.attach(running.control(), running.fingerprint.clone());
    let s = p.start_now(direct_req(None)).await;
    assert_eq!(s["phase"], "on", "{s}");
    assert_eq!(s["url"], format!("https://81.2.3.4:{port}"));
    assert_eq!(s["direct"]["cert"]["kind"], "self-signed");
    assert_eq!(s["direct"]["cert"]["fingerprint"].as_str(), running.fingerprint.as_deref());
    assert_eq!(s["direct"]["typed"], false);
    assert!(s["direct"]["previousAddress"].is_null());
    *igd.external.lock().unwrap() = "81.2.3.99".into();
    let mut seen = serde_json::Value::Null;
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let st = status(&p).await;
        if st["url"] == format!("https://81.2.3.99:{port}") {
            seen = st;
            break;
        }
    }
    assert_eq!(seen["direct"]["address"], "81.2.3.99", "the new address was not taken: {seen}");
    assert_eq!(seen["direct"]["previousAddress"], "81.2.3.4");
    assert!(seen["direct"]["addressChanged"].as_u64().is_some());
    let (_, s) = call(&p, "/stop", "{}").await;
    assert_eq!(s["phase"], "off");
    assert!(igd.table.lock().unwrap().is_empty());
    running.stop().await;
    let _ = std::fs::remove_dir_all(state);
}

/// A router that does not answer: the start says the address is needed (no website asked); with
/// the address typed it opens, the forward by hand is asked for, and an address of the local
/// network is refused.
#[tokio::test]
async fn no_router_the_host_types_the_address() {
    // Nobody answers the search here.
    let quiet = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let search = quiet.local_addr().unwrap();
    let state = dir("typed");
    let running = tls_server(&state).await;
    let port = running.addr.port();
    let p = public_with(search, &state, port, "0.0.0.0", serde_json::json!({ "natPmp": false }));
    p.attach(running.control(), running.fingerprint.clone());
    let s = p.start_now(direct_req(None)).await;
    assert_eq!(s["phase"], "failed", "{s}");
    assert_eq!(s["needsAddress"], true, "{s}");
    assert!(!running.control().is_open());
    let s = p.start_now(direct_req(Some("192.168.1.1"))).await;
    assert_eq!(s["phase"], "failed", "{s}");
    assert!(s["error"].as_str().unwrap().contains("inside your network"), "{s}");
    let s = p.start_now(direct_req(Some(" 81.2.3.7 "))).await;
    assert_eq!(s["phase"], "on", "{s}");
    assert_eq!(s["needsAddress"], false);
    assert_eq!(s["url"], format!("https://81.2.3.7:{port}"));
    assert_eq!(s["direct"]["typed"], true);
    assert!(s["direct"]["routerError"].is_string(), "the forward by hand is asked for: {s}");
    assert!(running.control().is_open());
    let (_, s) = call(&p, "/stop", "{}").await;
    assert_eq!(s["phase"], "off");
    running.stop().await;
    drop(quiet);
    let _ = std::fs::remove_dir_all(state);
}

/// On a real network, by hand only (`HEAT3D_REAL_ROUTER=1 cargo test -p heat3d-server --test
/// direct_router -- --ignored`): the router's forward added for two minutes, seen in its list,
/// removed and gone; an IPv6 pinhole the same where the router has the service. Nothing is left.
#[tokio::test]
#[ignore]
async fn real_router_round_trip() {
    if std::env::var("HEAT3D_REAL_ROUTER").as_deref() != Ok("1") {
        return;
    }
    let state = dir("real");
    let file = direct::state_file(&state);
    let cfg = DirectLocal {
        nat_pmp: Some(false),
        ..Default::default()
    };
    let router = match direct::find_router(&cfg).await {
        Ok(r) => r,
        Err(e) => {
            println!("no UPnP router: {e}");
            return;
        }
    };
    let ext = direct::external_v4(&router).await;
    println!(
        "router answered; public IPv4 {} (public: {})",
        ext.as_ref().map(|_| "given").unwrap_or("not given"),
        ext.as_ref()
            .map(|a| direct::is_public_v4(*a))
            .unwrap_or(false)
    );
    let port = 47999;
    let internal = SocketAddrV4::new(router.local(), port);
    let f = direct::forward(&router, port, internal, Duration::from_secs(120), &file)
        .await
        .expect("forward");
    let seen = direct::listed(&router, port, internal).await;
    println!("forward made ({}), listed by the router: {seen:?}", f.how);
    direct::unforward(&router, f, &file).await.expect("remove");
    let after = direct::listed(&router, port, internal).await;
    println!("removed; listed now: {after:?}");
    assert_eq!(seen, Some(true));
    assert_eq!(after, Some(false), "the forward is still there");
    if let Some(a) = direct::global_v6().first().copied() {
        let (v6, ph) =
            direct::open_v6(Some(&router), a, port, Duration::from_secs(120), &file).await;
        println!("IPv6: {v6:?}");
        if let Some(ph) = ph {
            // Removed through the record, as after a crash.
            std::mem::forget(ph);
            let done = direct::cleanup(&cfg, &state).await;
            println!("pinhole removed: {done:?}");
        }
    }
    assert!(
        !file.exists(),
        "something stayed recorded: {:?}",
        direct::read_saved(&file)
    );
    let _ = std::fs::remove_dir_all(state);
}

/// This network's real router (only with `HEAT3D_REAL_ROUTER=1`, by hand: it changes the router for a
/// moment): found from the LAN adapter, a forward named "3DHeat session" added, listed, removed.
#[tokio::test]
#[ignore = "asks this network's real router: HEAT3D_REAL_ROUTER=1 cargo test -- --ignored real_router"]
async fn real_router_forward_list_remove() {
    if std::env::var_os("HEAT3D_REAL_ROUTER").is_none() {
        return;
    }
    let cfg = DirectLocal::default();
    let router = direct::find_router(&cfg).await.expect("a router answers");
    let kind = match &router {
        direct::Router::Upnp { .. } => "UPnP",
        direct::Router::Pmp { .. } => "NAT-PMP/PCP",
    };
    println!("router found by {kind}, this PC's LAN address as it sees it: {}", router.local());
    let external: u16 = std::env::var("HEAT3D_REAL_ROUTER_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(47999);
    let state = dir("real-router");
    let file = direct::state_file(&state);
    let internal = SocketAddrV4::new(router.local(), external);
    let f = direct::forward(&router, external, internal, Duration::from_secs(600), &file)
        .await
        .expect("the router forwards");
    println!("forwarded {external} -> {internal} by {}, lease {}", f.how, if f.until.is_some() { "10 min" } else { "until removed" });
    let listed = direct::listed(&router, external, internal).await;
    println!("listed by the router: {listed:?}");
    direct::unforward(&router, f, &file).await.expect("the forward is removed");
    let gone = direct::listed(&router, external, internal).await;
    println!("listed after removing: {gone:?}");
    if matches!(router, direct::Router::Upnp { .. }) {
        assert_eq!(listed, Some(true));
        assert_eq!(gone, Some(false));
    }
    let _ = std::fs::remove_dir_all(state);
}
