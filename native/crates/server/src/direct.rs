//! Direct (router): making a session public without a third party. The
//! host's router is asked for its public address and to forward the
//! server's port to this machine for a while (UPnP-IGD, else NAT-PMP or
//! PCP), the router's IPv6 firewall for a pinhole where it has one, and the
//! forward is renewed while the session is public and removed when it stops.
//!
//! Nothing here happens without the host asking for it (the session panel's
//! "Direct (router)", or `3dheat serve --direct`). The router is on the local
//! network; no service on the internet is contacted, except the "what is my
//! address" lookup the host may agree to when the router says nothing
//! ([`LOOKUP_PROVIDER`]).
//!
//! Every forward made is written down in the state folder
//! (`direct-open.json`) before it is used, so one left by a crash or a power
//! cut is removed when the server starts next (`cleanup`): only forwards that
//! name this machine and "3DHeat session", and only while their lease runs.

use igd_next::aio::tokio::Tokio;
use igd_next::aio::{Gateway, Ipv6FirewallGateway};
use igd_next::{PortMappingProtocol, SearchOptions};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4, SocketAddrV6};
use std::num::NonZeroU16;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// What the router's list of forwards says next to ours.
pub const DESCRIPTION: &str = "3DHeat session";
/// How long a forward is asked for (renewed at half of it while public).
pub const LEASE: Duration = Duration::from_secs(2 * 3600);
/// The "what is my address" service asked only when the host agrees to it.
pub const LOOKUP_PROVIDER: &str = "api.ipify.org";
const STATE_FILE: &str = "direct-open.json";

/// The host's settings for Direct (`direct` in the local configuration).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectLocal {
    /// The port asked for on the router (default: the server's own).
    pub external_port: Option<u16>,
    /// How long the router keeps a forward, minutes (default 120), renewed while public.
    pub lease_minutes: Option<u32>,
    /// Where the router search is sent (default: the UPnP multicast address on each
    /// local network). For tests: a stand-in router on this machine.
    pub upnp_search: Option<SocketAddr>,
    /// Ask NAT-PMP / PCP when UPnP finds no router (default: yes).
    pub nat_pmp: Option<bool>,
    /// Use this machine's global IPv6 addresses too (default: yes).
    pub ipv6: Option<bool>,
    /// The self-test connects to this address (with the public port) instead of the public
    /// address: for tests, or a router known not to loop back.
    pub check_via: Option<IpAddr>,
    /// Which certificate guests are shown (`acme.rs`).
    pub certificate: Option<crate::acme::CertKind>,
    pub acme: Option<crate::acme::AcmeLocal>,
}

impl DirectLocal {
    fn lease(&self) -> Duration {
        self.lease_minutes
            .map(|m| Duration::from_secs(m.clamp(5, 24 * 60) as u64 * 60))
            .unwrap_or(LEASE)
    }
}

/// The router that answered.
#[derive(Clone)]
pub enum Router {
    Upnp { gw: Gateway<Tokio>, local: Ipv4Addr },
    Pmp { gateway: Ipv4Addr, local: Ipv4Addr },
}

impl Router {
    /// This machine's address as the router sees it.
    pub fn local(&self) -> Ipv4Addr {
        match self {
            Router::Upnp { local, .. } | Router::Pmp { local, .. } => *local,
        }
    }
}

/// One forward on the router.
pub struct Forward {
    /// "UPnP", "NAT-PMP" or "PCP".
    pub how: &'static str,
    pub external_port: u16,
    pub internal: SocketAddrV4,
    /// When the router drops it unless renewed; None: kept until removed (routers that know no leases).
    pub until: Option<SystemTime>,
    nat: Option<crab_nat::PortMapping>,
}

/// An IPv6 pinhole in the router's firewall.
pub struct Pinhole {
    fw: Ipv6FirewallGateway<Tokio>,
    pub id: u16,
    pub addr: Ipv6Addr,
    pub until: SystemTime,
}

/// What reaches this machine over IPv6.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum V6 {
    /// No global IPv6 address here.
    None,
    /// A pinhole was opened in the router's firewall.
    Pinhole,
    /// The router says its IPv6 firewall is off: inbound already reaches this machine.
    Open,
    /// The router cannot be asked: the host opens the port for the address in the router's settings.
    Manual,
}

/// The way in, while Direct is on.
pub struct Opened {
    pub router: Option<Router>,
    pub forward: Option<Forward>,
    /// The router's public IPv4 address (or the lookup's).
    pub external_v4: Option<Ipv4Addr>,
    /// That address is itself behind another network (carrier-grade NAT, a second router):
    /// a forward here does not make it reachable from the internet.
    pub v4_shared: bool,
    pub v6_addrs: Vec<Ipv6Addr>,
    pub v6: V6,
    pub pinhole: Option<Pinhole>,
    /// The address came from the lookup service (no router answered).
    pub looked_up: bool,
    pub port: u16,
    /// Why the router forwards nothing (it did not answer, or refused): the host forwards by hand.
    pub router_error: Option<String>,
    /// The same port forwarded for UDP too (members' video, `heat3d_video::udp`): its external
    /// port, where it points, and until when (None: until removed). UPnP routers only; best effort.
    pub udp: Option<(u16, SocketAddrV4, Option<SystemTime>)>,
    state_file: PathBuf,
}

/// Forwards UDP `external` to `internal` on a UPnP router (the video's faster way in; the
/// session works without it). Written down first, as the TCP forward.
async fn forward_udp(gw: &Gateway<Tokio>, external: u16, internal: SocketAddrV4, lease: Duration, file: &Path) -> Result<Option<SystemTime>, String> {
    let secs = lease.as_secs().clamp(60, 86400) as u32;
    let until = SystemTime::now() + lease;
    let saved = |until_ms| Saved::UpnpUdp { local: *internal.ip(), external_port: external, internal_port: internal.port(), until_ms };
    remember(file, saved(ms(until)));
    match gw.add_port(PortMappingProtocol::UDP, external, SocketAddr::V4(internal), secs, DESCRIPTION).await {
        Ok(()) => Ok(Some(until)),
        Err(igd_next::AddPortError::OnlyPermanentLeasesSupported) => {
            remember(file, saved(0));
            gw.add_port(PortMappingProtocol::UDP, external, SocketAddr::V4(internal), 0, DESCRIPTION).await.map(|_| None).map_err(|e| {
                forget(file, |s| matches!(s, Saved::UpnpUdp { external_port, .. } if *external_port == external));
                format!("UDP: {e}")
            })
        }
        Err(e) => {
            forget(file, |s| matches!(s, Saved::UpnpUdp { external_port, .. } if *external_port == external));
            Err(format!("UDP: {e}"))
        }
    }
}

/// What is written down for the cleanup after a crash.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Saved {
    Upnp {
        local: Ipv4Addr,
        external_port: u16,
        internal_port: u16,
        until_ms: u64,
    },
    NatPmp {
        gateway: Ipv4Addr,
        internal_port: u16,
        until_ms: u64,
    },
    Pcp {
        gateway: Ipv4Addr,
        client: Ipv4Addr,
        nonce: [u32; 3],
        internal_port: u16,
        until_ms: u64,
    },
    Pinhole {
        id: u16,
        until_ms: u64,
    },
    /// The same port forwarded for UDP too, for members' video (UPnP routers only).
    UpnpUdp {
        local: Ipv4Addr,
        external_port: u16,
        internal_port: u16,
        until_ms: u64,
    },
    /// A Windows firewall rule (`firewall.rs`): removed only with the host's OK.
    Firewall {
        rule: String,
        port: u16,
    },
}

impl Saved {
    /// Whether the router may still hold it (0: no lease, held until removed).
    fn live(&self, now: u64) -> bool {
        match self {
            Saved::Upnp { until_ms, .. }
            | Saved::NatPmp { until_ms, .. }
            | Saved::Pcp { until_ms, .. }
            | Saved::Pinhole { until_ms, .. }
            | Saved::UpnpUdp { until_ms, .. } => *until_ms == 0 || *until_ms > now,
            Saved::Firewall { .. } => true,
        }
    }
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn now_ms() -> u64 {
    ms(SystemTime::now())
}

/// The record of what is open, in the state folder.
pub fn state_file(state_dir: &Path) -> PathBuf {
    state_dir.join(STATE_FILE)
}

pub fn read_saved(file: &Path) -> Vec<Saved> {
    std::fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn write_saved(file: &Path, v: &[Saved]) {
    if v.is_empty() {
        let _ = std::fs::remove_file(file);
        return;
    }
    if let Some(d) = file.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let tmp = file.with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(v).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, file);
    }
}

/// Adds (or replaces, by kind and port) one record.
pub fn remember(file: &Path, s: Saved) {
    let mut v = read_saved(file);
    v.retain(|o| !same(o, &s));
    v.push(s);
    write_saved(file, &v);
}

pub fn forget(file: &Path, pred: impl Fn(&Saved) -> bool) {
    let mut v = read_saved(file);
    v.retain(|o| !pred(o));
    write_saved(file, &v);
}

fn same(a: &Saved, b: &Saved) -> bool {
    use Saved::*;
    match (a, b) {
        (
            Upnp {
                external_port: x, ..
            },
            Upnp {
                external_port: y, ..
            },
        ) => x == y,
        (
            NatPmp {
                internal_port: x, ..
            },
            NatPmp {
                internal_port: y, ..
            },
        ) => x == y,
        (
            Pcp {
                internal_port: x, ..
            },
            Pcp {
                internal_port: y, ..
            },
        ) => x == y,
        (Pinhole { id: x, .. }, Pinhole { id: y, .. }) => x == y,
        (UpnpUdp { external_port: x, .. }, UpnpUdp { external_port: y, .. }) => x == y,
        (Firewall { rule: x, .. }, Firewall { rule: y, .. }) => x == y,
        _ => false,
    }
}

/// This machine's IPv4 addresses on its local networks, the real LAN's first (not a VPN's or a
/// virtual switch's: `joins::rank`): where the router search goes out, and the address a forward
/// points at when the router does not say.
pub fn lan_v4() -> Vec<Ipv4Addr> {
    crate::joins::rank(heat3d_session::tls::local_ips(), &crate::joins::adapters(), None)
        .into_iter()
        .filter_map(|ip| match ip {
            IpAddr::V4(v4)
                if !v4.is_loopback()
                    && !v4.is_link_local()
                    && heat3d_session::lan::is_local(ip) =>
            {
                Some(v4)
            }
            _ => None,
        })
        .collect()
}

/// This machine's global IPv6 addresses (not unique-local, not link-local).
pub fn global_v6() -> Vec<Ipv6Addr> {
    let mut v: Vec<Ipv6Addr> = heat3d_session::tls::local_ips()
        .into_iter()
        .filter_map(|ip| match ip {
            IpAddr::V6(a) if is_global_v6(a) => Some(a),
            _ => None,
        })
        .collect();
    v.sort();
    v.dedup();
    v
}

pub fn is_global_v6(a: Ipv6Addr) -> bool {
    // 2000::/3 is the global unicast space; documentation (2001:db8::/32) and 6to4/Teredo relays are not a way in.
    let s = a.segments();
    (s[0] & 0xe000) == 0x2000
        && !(s[0] == 0x2001 && s[1] == 0x0db8)
        && !(s[0] == 0x2001 && s[1] == 0)
}

/// Whether an IPv4 address is one the internet can reach (not private, shared or reserved).
pub fn is_public_v4(a: Ipv4Addr) -> bool {
    let o = a.octets();
    !(a.is_private()
        || a.is_loopback()
        || a.is_link_local()
        || a.is_unspecified()
        || a.is_broadcast()
        || a.is_documentation()
        || a.is_multicast()
        // 100.64.0.0/10: carrier-grade NAT.
        || (o[0] == 100 && (o[1] & 0xc0) == 64)
        // 192.0.0.0/24, 198.18.0.0/15, 240.0.0.0/4.
        || (o[0] == 192 && o[1] == 0 && o[2] == 0)
        || (o[0] == 198 && (o[1] & 0xfe) == 18)
        || o[0] >= 240)
}

/// Asks the local network for its router: UPnP from every local address at
/// once (the first to answer wins), then NAT-PMP / PCP at the default gateway.
pub async fn find_router(cfg: &DirectLocal) -> Result<Router, String> {
    let search = |bind: Ipv4Addr, to: Option<SocketAddr>| {
        let mut o = SearchOptions::default();
        o.bind_addr = SocketAddr::new(IpAddr::V4(bind), 0);
        o.timeout = Some(Duration::from_secs(4));
        o.single_search_timeout = Some(Duration::from_secs(3));
        if let Some(t) = to {
            // The address the host named is believed for the router's description, also on this machine.
            o.broadcast_address = t;
            o.allowed_gateway_ips = vec![t.ip()];
        }
        async move {
            igd_next::aio::tokio::search_gateway(o)
                .await
                .map(|gw| Router::Upnp { gw, local: bind })
        }
    };
    let mut set = tokio::task::JoinSet::new();
    match cfg.upnp_search {
        Some(to) => {
            let bind = match to.ip() {
                IpAddr::V4(v4) if v4.is_loopback() => Ipv4Addr::LOCALHOST,
                _ => lan_v4().into_iter().next().unwrap_or(Ipv4Addr::UNSPECIFIED),
            };
            set.spawn(search(bind, Some(to)));
        }
        None => {
            for ip in lan_v4() {
                set.spawn(search(ip, None));
            }
        }
    }
    let mut last = "no router answered (UPnP)".to_string();
    while let Some(r) = set.join_next().await {
        match r {
            Ok(Ok(router)) => {
                set.abort_all();
                return Ok(router);
            }
            Ok(Err(e)) => last = format!("UPnP: {e}"),
            Err(_) => {}
        }
    }
    if cfg.nat_pmp == Some(false) || cfg.upnp_search.is_some() {
        return Err(last);
    }
    find_pmp(&last).await
}

/// NAT-PMP / PCP at the default gateway (UDP 5351); `last` says what UPnP said.
async fn find_pmp(last: &str) -> Result<Router, String> {
    let gw = tokio::task::spawn_blocking(netdev::get_default_gateway)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{last}; no default gateway: {e}"))?;
    let gateway = *gw
        .ipv4
        .first()
        .ok_or_else(|| format!("{last}; the default gateway has no IPv4 address"))?;
    let local = lan_v4()
        .into_iter()
        .find(|l| l.octets()[..3] == gateway.octets()[..3])
        .or_else(|| lan_v4().into_iter().next())
        .ok_or("no local network address")?;
    let quick = crab_nat::TimeoutConfig {
        initial_timeout: Duration::from_millis(250),
        max_retries: 2,
        max_retry_timeout: Some(Duration::from_secs(1)),
    };
    match crab_nat::natpmp::external_address(crab_nat::GatewayAddress::IpV4(gateway), Some(quick))
        .await
    {
        Ok(_) => Ok(Router::Pmp { gateway, local }),
        // A PCP-only router answers NAT-PMP with "unsupported version": still worth a mapping request.
        Err(crab_nat::natpmp::Failure::UnsupportedVersion(_)) => Ok(Router::Pmp { gateway, local }),
        Err(e) => Err(format!("{last}; NAT-PMP / PCP: {e}")),
    }
}

/// The router's public IPv4 address.
pub async fn external_v4(router: &Router) -> Result<Ipv4Addr, String> {
    match router {
        Router::Upnp { gw, .. } => match gw
            .get_external_ip()
            .await
            .map_err(|e| format!("UPnP: {e}"))?
        {
            IpAddr::V4(v4) => Ok(v4),
            IpAddr::V6(v6) => v6
                .to_ipv4_mapped()
                .ok_or_else(|| "the router gave an IPv6 address".into()),
        },
        Router::Pmp { gateway, .. } => {
            crab_nat::natpmp::external_address(crab_nat::GatewayAddress::IpV4(*gateway), None)
                .await
                .map_err(|e| format!("NAT-PMP: {e}"))
        }
    }
}

/// Forwards TCP `external` on the router to `internal` for `lease` (renewed by
/// calling it again). Written down first, so a crash cannot leave it unknown.
pub async fn forward(
    router: &Router,
    external: u16,
    internal: SocketAddrV4,
    lease: Duration,
    file: &Path,
) -> Result<Forward, String> {
    let secs = lease.as_secs().clamp(60, 86400) as u32;
    match router {
        Router::Upnp { gw, .. } => {
            let until = SystemTime::now() + lease;
            remember(
                file,
                Saved::Upnp {
                    local: *internal.ip(),
                    external_port: external,
                    internal_port: internal.port(),
                    until_ms: ms(until),
                },
            );
            match gw
                .add_port(
                    PortMappingProtocol::TCP,
                    external,
                    SocketAddr::V4(internal),
                    secs,
                    DESCRIPTION,
                )
                .await
            {
                Ok(()) => Ok(Forward {
                    how: "UPnP",
                    external_port: external,
                    internal,
                    until: Some(until),
                    nat: None,
                }),
                // Some routers keep forwards only until they are removed: then the record is all that ends it.
                Err(igd_next::AddPortError::OnlyPermanentLeasesSupported) => {
                    remember(
                        file,
                        Saved::Upnp {
                            local: *internal.ip(),
                            external_port: external,
                            internal_port: internal.port(),
                            until_ms: 0,
                        },
                    );
                    match gw
                        .add_port(
                            PortMappingProtocol::TCP,
                            external,
                            SocketAddr::V4(internal),
                            0,
                            DESCRIPTION,
                        )
                        .await
                    {
                        Ok(()) => Ok(Forward {
                            how: "UPnP",
                            external_port: external,
                            internal,
                            until: None,
                            nat: None,
                        }),
                        Err(e) => {
                            forget(
                                file,
                                |s| matches!(s, Saved::Upnp { external_port, .. } if *external_port == external),
                            );
                            Err(format!("the router refused the forward: {e} (check that UPnP is switched on in the router's settings)"))
                        }
                    }
                }
                Err(e) => {
                    forget(
                        file,
                        |s| matches!(s, Saved::Upnp { external_port, .. } if *external_port == external),
                    );
                    Err(match e {
                        igd_next::AddPortError::PortInUse => {
                            format!("port {external} on the router is taken by another forward")
                        }
                        e => format!("the router refused the forward: {e} (check that UPnP is switched on in the router's settings)"),
                    })
                }
            }
        }
        Router::Pmp { gateway, local } => {
            let until = SystemTime::now() + lease;
            remember(
                file,
                Saved::NatPmp {
                    gateway: *gateway,
                    internal_port: internal.port(),
                    until_ms: ms(until),
                },
            );
            let opts = crab_nat::PortMappingOptions {
                external_port: NonZeroU16::new(external),
                lifetime_seconds: Some(secs),
                timeout_config: None,
            };
            let port = NonZeroU16::new(internal.port()).ok_or("no port")?;
            let m = crab_nat::PortMapping::new(crab_nat::GatewayAddress::IpV4(*gateway), IpAddr::V4(*local), crab_nat::InternetProtocol::Tcp, port, opts)
                .await
                .map_err(|e| {
                    forget(file, |s| matches!(s, Saved::NatPmp { internal_port, .. } if *internal_port == internal.port()));
                    format!("NAT-PMP / PCP: {e:?}")
                })?;
            let how = match m.mapping_type() {
                crab_nat::PortMappingType::NatPmp => "NAT-PMP",
                crab_nat::PortMappingType::Pcp { client, nonce, .. } => {
                    forget(
                        file,
                        |s| matches!(s, Saved::NatPmp { internal_port, .. } if *internal_port == internal.port()),
                    );
                    if let IpAddr::V4(client) = client {
                        remember(
                            file,
                            Saved::Pcp {
                                gateway: *gateway,
                                client,
                                nonce,
                                internal_port: internal.port(),
                                until_ms: ms(until),
                            },
                        );
                    }
                    "PCP"
                }
            };
            Ok(Forward {
                how,
                external_port: m.external_port().get(),
                internal,
                until: Some(SystemTime::now() + Duration::from_secs(m.lifetime() as u64)),
                nat: Some(m),
            })
        }
    }
}

/// Removes a forward; the record goes once the router agreed (or it ended anyway).
pub async fn unforward(router: &Router, f: Forward, file: &Path) -> Result<(), String> {
    let r = match (router, f.nat) {
        (Router::Upnp { gw, .. }, _) => match gw
            .remove_port(PortMappingProtocol::TCP, f.external_port)
            .await
        {
            Ok(()) | Err(igd_next::RemovePortError::NoSuchPortMapping) => Ok(()),
            Err(e) => Err(format!("the router did not remove the forward: {e}")),
        },
        (Router::Pmp { .. }, Some(m)) => m
            .try_drop()
            .await
            .map_err(|(e, _)| format!("NAT-PMP / PCP: {e:?}")),
        (Router::Pmp { .. }, None) => Ok(()),
    };
    if r.is_ok() {
        let (ext, int) = (f.external_port, f.internal.port());
        forget(file, |s| match s {
            Saved::Upnp { external_port, .. } => *external_port == ext,
            Saved::NatPmp { internal_port, .. } | Saved::Pcp { internal_port, .. } => {
                *internal_port == int
            }
            _ => false,
        });
    }
    r
}

/// Whether the router lists the forward (UPnP only; None: it cannot be asked).
pub async fn listed(router: &Router, external: u16, internal: SocketAddrV4) -> Option<bool> {
    let Router::Upnp { gw, .. } = router else {
        return None;
    };
    Some(
        ours(gw, internal.ip())
            .await
            .iter()
            .any(|e| e.0 == external && e.1 == internal.port()),
    )
}

/// Our forwards in the router's list: (external port, internal port).
async fn ours(gw: &Gateway<Tokio>, local: &Ipv4Addr) -> Vec<(u16, u16)> {
    ours_of(gw, local, PortMappingProtocol::TCP).await
}

/// [`ours`] for `protocol`.
async fn ours_of(gw: &Gateway<Tokio>, local: &Ipv4Addr, protocol: PortMappingProtocol) -> Vec<(u16, u16)> {
    let mut v = Vec::new();
    for i in 0..128 {
        match gw.get_generic_port_mapping_entry(i).await {
            Ok(e) => {
                if e.protocol == protocol
                    && e.port_mapping_description == DESCRIPTION
                    && e.internal_client.parse::<Ipv4Addr>().ok() == Some(*local)
                {
                    v.push((e.external_port, e.internal_port));
                }
            }
            Err(_) => break,
        }
    }
    v
}

/// The router's IPv6 firewall service, when it has one.
fn firewall_of(router: &Router) -> Option<Ipv6FirewallGateway<Tokio>> {
    match router {
        Router::Upnp { gw, .. } => gw.ipv6_firewall(),
        Router::Pmp { .. } => None,
    }
}

/// Opens (or reports) the way in over IPv6 for `port` on `addr`.
pub async fn open_v6(
    router: Option<&Router>,
    addr: Ipv6Addr,
    port: u16,
    lease: Duration,
    file: &Path,
) -> (V6, Option<Pinhole>) {
    let Some(fw) = router.and_then(firewall_of) else {
        return (V6::Manual, None);
    };
    match fw.get_firewall_status().await {
        Ok(st) if !st.firewall_enabled => return (V6::Open, None),
        Ok(st) if !st.inbound_pinhole_allowed => return (V6::Manual, None),
        Ok(_) => {}
        Err(_) => return (V6::Manual, None),
    }
    let secs = lease.as_secs().clamp(60, 86400) as u32;
    match fw
        .add_pinhole(
            PortMappingProtocol::TCP,
            SocketAddrV6::new(addr, port, 0, 0),
            secs,
        )
        .await
    {
        Ok(id) => {
            let until = SystemTime::now() + lease;
            remember(
                file,
                Saved::Pinhole {
                    id,
                    until_ms: ms(until),
                },
            );
            (
                V6::Pinhole,
                Some(Pinhole {
                    fw,
                    id,
                    addr,
                    until,
                }),
            )
        }
        Err(_) => (V6::Manual, None),
    }
}

/// Opens the way in: the router found, its public address asked, the port
/// forwarded and (over IPv6) a pinhole opened. `lookup`: the host agreed to
/// ask [`LOOKUP_PROVIDER`] for the address should no router answer (the port
/// is then forwarded by hand, by the host).
pub async fn open(
    cfg: &DirectLocal,
    server_port: u16,
    state_dir: &Path,
    lookup: bool,
) -> Result<Opened, String> {
    open_with(cfg, server_port, state_dir, lookup, false).await
}

/// [`open`]; `manual_ok`: the host's own internet name (DynDNS) says where guests go, so a router
/// that does not answer or refuses is no failure: the host forwards the port by hand (or did so
/// already), and [`Opened::router_error`] says why it had to.
pub async fn open_with(
    cfg: &DirectLocal,
    server_port: u16,
    state_dir: &Path,
    lookup: bool,
    manual_ok: bool,
) -> Result<Opened, String> {
    let file = state_file(state_dir);
    let lease = cfg.lease();
    let external = cfg.external_port.unwrap_or(server_port);
    let v6_addrs = if cfg.ipv6 == Some(false) {
        Vec::new()
    } else {
        global_v6()
    };
    let mut o = Opened {
        router: None,
        forward: None,
        external_v4: None,
        v4_shared: false,
        v6_addrs,
        v6: V6::None,
        pinhole: None,
        looked_up: false,
        port: external,
        router_error: None,
        udp: None,
        state_file: file.clone(),
    };
    match find_router(cfg).await {
        Ok(router) => {
            let internal = SocketAddrV4::new(router.local(), server_port);
            let mut router = router;
            let mut ext = external_v4(&router).await.ok();
            let mut f = forward(&router, external, internal, lease, &file).await;
            if let (Err(e), Router::Upnp { .. }) = (&f, &router) {
                // Some routers answer UPnP but let nothing be changed: NAT-PMP / PCP may still work.
                let said = if e.contains("501") || e.contains("606") {
                    format!("your router answers but does not let programs forward ports: check that UPnP (or \"allow apps to open ports\") is switched on in the router's settings [{e}]")
                } else {
                    e.clone()
                };
                let pmp = if cfg.nat_pmp == Some(false) || cfg.upnp_search.is_some() { Err(said.clone()) } else { find_pmp(&said).await };
                match pmp {
                    Ok(r) => {
                        ext = external_v4(&r).await.ok();
                        f = forward(&r, external, internal, lease, &file).await;
                        if f.is_ok() {
                            router = r;
                        }
                    }
                    Err(e) => f = Err(e),
                }
            }
            match f {
                Ok(f) => {
                    o.port = f.external_port;
                    // UDP on the same port too, for members' video: best effort (TCP carries it otherwise).
                    if let Router::Upnp { gw, .. } = &router {
                        match forward_udp(gw, f.external_port, internal, lease, &file).await {
                            Ok(until) => o.udp = Some((f.external_port, internal, until)),
                            Err(e) => eprintln!("3dheat: the router did not forward UDP for video ({e}); video goes over TCP"),
                        }
                    }
                    o.forward = Some(f);
                }
                Err(e) if o.v6_addrs.is_empty() && !manual_ok => return Err(e),
                Err(e) => o.router_error = Some(e),
            }
            o.external_v4 = ext;
            o.v4_shared = ext.is_some_and(|a| !is_public_v4(a));
            o.router = Some(router);
        }
        Err(e) if o.v6_addrs.is_empty() && !lookup && !manual_ok => return Err(format!("{e}. Your router did not answer: check that UPnP is switched on in its settings, or forward port {external} by hand and allow the address lookup")),
        Err(e) => o.router_error = Some(format!("{e}. Your router did not answer: check that UPnP is switched on in its settings")),
    }
    if let Some(a) = o.v6_addrs.first().copied() {
        let (v6, ph) = open_v6(o.router.as_ref(), a, server_port, lease, &file).await;
        o.v6 = v6;
        o.pinhole = ph;
    }
    if o.router.is_none() && lookup {
        o.external_v4 = Some(lookup_v4().await?);
        o.looked_up = true;
        o.v4_shared = false;
    }
    Ok(o)
}

/// The public IPv4 address from [`LOOKUP_PROVIDER`]: only with the host's OK.
pub async fn lookup_v4() -> Result<Ipv4Addr, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let http = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let t = http
        .get(format!("https://{LOOKUP_PROVIDER}/"))
        .send()
        .await
        .map_err(|e| format!("{LOOKUP_PROVIDER}: {}", e.without_url()))?
        .text()
        .await
        .map_err(|e| format!("{LOOKUP_PROVIDER}: {}", e.without_url()))?;
    t.trim()
        .parse()
        .map_err(|_| format!("{LOOKUP_PROVIDER} gave no address"))
}

impl Opened {
    /// The address guests use: the public IPv4 address when the internet reaches it, else IPv6 when open.
    pub fn address(&self) -> Option<IpAddr> {
        let v4 = self
            .external_v4
            .filter(|_| !self.v4_shared && (self.forward.is_some() || self.looked_up));
        v4.map(IpAddr::V4).or_else(|| match self.v6 {
            V6::Pinhole | V6::Open | V6::Manual => self.v6_addrs.first().copied().map(IpAddr::V6),
            V6::None => None,
        })
    }

    /// The port guests use at [`Opened::address`].
    pub fn port_for(&self, server_port: u16) -> u16 {
        match self.address() {
            Some(IpAddr::V4(_)) => self.port,
            _ => server_port,
        }
    }

    /// When the forward ends unless renewed (the earliest of forward and pinhole).
    pub fn until(&self) -> Option<SystemTime> {
        [
            self.forward.as_ref().and_then(|f| f.until),
            self.pinhole.as_ref().map(|p| p.until),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    /// Asks the router again before the lease ends.
    pub async fn renew(&mut self, cfg: &DirectLocal) -> Result<(), String> {
        let lease = cfg.lease();
        let mut err = None;
        if let (Some(router), Some(f)) = (&self.router, &mut self.forward) {
            if let Some(m) = &mut f.nat {
                match m.renew().await {
                    Ok(()) => {
                        f.until = Some(SystemTime::now() + Duration::from_secs(m.lifetime() as u64))
                    }
                    Err(e) => err = Some(format!("NAT-PMP / PCP: {e:?}")),
                }
            } else if f.until.is_some() {
                match forward(router, f.external_port, f.internal, lease, &self.state_file).await {
                    Ok(n) => f.until = n.until,
                    Err(e) => err = Some(e),
                }
            }
        }
        if let (Some(Router::Upnp { gw, .. }), Some((ext, internal, until))) = (&self.router, &mut self.udp) {
            if until.is_some() {
                match forward_udp(gw, *ext, *internal, lease, &self.state_file).await {
                    Ok(u) => *until = u,
                    Err(e) => eprintln!("3dheat: renewing the UDP forward for video: {e}"),
                }
            }
        }
        if let Some(p) = &mut self.pinhole {
            let secs = lease.as_secs().clamp(60, 86400) as u32;
            match p.fw.update_pinhole(p.id, secs).await {
                Ok(()) => {
                    p.until = SystemTime::now() + lease;
                    remember(
                        &self.state_file,
                        Saved::Pinhole {
                            id: p.id,
                            until_ms: ms(p.until),
                        },
                    );
                }
                Err(e) => err = Some(format!("IPv6 pinhole: {e}")),
            }
        }
        err.map_or(Ok(()), Err)
    }

    /// Removes everything opened on the router.
    pub async fn close(mut self) -> Result<(), String> {
        let mut err = None;
        if let (Some(Router::Upnp { gw, .. }), Some((ext, _, _))) = (&self.router, self.udp.take()) {
            match gw.remove_port(PortMappingProtocol::UDP, ext).await {
                Ok(()) | Err(igd_next::RemovePortError::NoSuchPortMapping) => forget(&self.state_file, |s| matches!(s, Saved::UpnpUdp { external_port, .. } if *external_port == ext)),
                Err(e) => err = Some(format!("the router did not remove the UDP forward: {e}")),
            }
        }
        if let (Some(router), Some(f)) = (&self.router, self.forward.take()) {
            if let Err(e) = unforward(router, f, &self.state_file).await {
                err = Some(e);
            }
        }
        if let Some(p) = self.pinhole.take() {
            match p.fw.remove_pinhole(p.id).await {
                Ok(()) => forget(
                    &self.state_file,
                    |s| matches!(s, Saved::Pinhole { id, .. } if *id == p.id),
                ),
                Err(e) => err = Some(format!("IPv6 pinhole: {e}")),
            }
        }
        err.map_or(Ok(()), Err)
    }
}

/// After a crash: what the record says is still open on the router is
/// removed (only forwards naming this machine and "3DHeat session", only
/// while their lease runs). Firewall rules stay recorded for the host to remove.
pub async fn cleanup(cfg: &DirectLocal, state_dir: &Path) -> Vec<String> {
    let file = state_file(state_dir);
    let saved = read_saved(&file);
    let now = now_ms();
    let live: Vec<Saved> = saved.into_iter().filter(|s| s.live(now)).collect();
    write_saved(&file, &live);
    let router_items: Vec<&Saved> = live
        .iter()
        .filter(|s| !matches!(s, Saved::Firewall { .. }))
        .collect();
    if router_items.is_empty() {
        return Vec::new();
    }
    let mut done = Vec::new();
    let router = find_router(cfg).await.ok();
    for s in router_items {
        let ok = match (s, &router) {
            (
                Saved::Upnp {
                    local,
                    external_port,
                    internal_port,
                    ..
                },
                Some(Router::Upnp { gw, .. }),
            ) => {
                // Only when the router still lists it as ours (port, this machine, our description).
                if ours(gw, local)
                    .await
                    .contains(&(*external_port, *internal_port))
                {
                    gw.remove_port(PortMappingProtocol::TCP, *external_port)
                        .await
                        .is_ok()
                } else {
                    true
                }
            }
            (Saved::UpnpUdp { local, external_port, internal_port, .. }, Some(Router::Upnp { gw, .. })) => {
                if ours_of(gw, local, PortMappingProtocol::UDP).await.contains(&(*external_port, *internal_port)) {
                    gw.remove_port(PortMappingProtocol::UDP, *external_port).await.is_ok()
                } else {
                    true
                }
            }
            (Saved::Pinhole { id, .. }, Some(r)) => match firewall_of(r) {
                Some(fw) => fw.remove_pinhole(*id).await.is_ok(),
                None => true,
            },
            (
                Saved::NatPmp {
                    gateway,
                    internal_port,
                    ..
                },
                _,
            ) => {
                let port = NonZeroU16::new(*internal_port);
                crab_nat::natpmp::try_drop_mapping(
                    crab_nat::GatewayAddress::IpV4(*gateway),
                    crab_nat::InternetProtocol::Tcp,
                    port,
                    None,
                )
                .await
                .is_ok()
            }
            (
                Saved::Pcp {
                    gateway,
                    client,
                    nonce,
                    internal_port,
                    ..
                },
                _,
            ) => match NonZeroU16::new(*internal_port) {
                Some(p) => crab_nat::pcp::try_drop_mapping(
                    crab_nat::GatewayAddress::IpV4(*gateway),
                    IpAddr::V4(*client),
                    *nonce,
                    crab_nat::pcp::DropMappingRange::Single {
                        protocol: crab_nat::InternetProtocol::Tcp,
                        internal_port: p,
                    },
                    None,
                )
                .await
                .is_ok(),
                None => true,
            },
            _ => false,
        };
        if ok {
            let s2 = s.clone();
            forget(&file, |o| same(o, &s2));
            done.push(match s {
                Saved::Upnp { external_port, .. } => {
                    format!("router forward of port {external_port}")
                }
                Saved::Pinhole { .. } => "IPv6 pinhole".into(),
                _ => "router forward".into(),
            });
        }
    }
    done
}

/// The firewall rules the record still holds (to offer their removal).
pub fn firewall_left(state_dir: &Path) -> Vec<(String, u16)> {
    read_saved(&state_file(state_dir))
        .into_iter()
        .filter_map(|s| match s {
            Saved::Firewall { rule, port } => Some((rule, port)),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_and_shared_addresses_are_told_apart() {
        for a in ["8.8.8.8", "81.2.3.4", "100.63.255.255", "100.128.0.1"] {
            assert!(is_public_v4(a.parse().unwrap()), "{a}");
        }
        for a in [
            "10.0.0.1",
            "192.168.2.1",
            "172.16.0.1",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "169.254.1.1",
            "0.0.0.0",
            "192.0.0.8",
            "198.18.0.1",
            "240.0.0.1",
            "203.0.113.5",
        ] {
            assert!(!is_public_v4(a.parse().unwrap()), "{a}");
        }
        assert!(is_global_v6("2a02:1:2::5".parse().unwrap()));
        for a in ["fd00::1", "fe80::1", "::1", "2001:db8::1", "2001:0:1::1"] {
            assert!(!is_global_v6(a.parse().unwrap()), "{a}");
        }
    }

    #[test]
    fn the_record_keeps_each_thing_once_and_drops_what_ended() {
        let dir = std::env::temp_dir().join(format!(
            "heat3d-direct-rec-{}",
            heat3d_session::auth::token()
        ));
        let f = state_file(&dir);
        let local: Ipv4Addr = "192.168.1.5".parse().unwrap();
        remember(
            &f,
            Saved::Upnp {
                local,
                external_port: 7878,
                internal_port: 7878,
                until_ms: now_ms() + 60_000,
            },
        );
        remember(
            &f,
            Saved::Upnp {
                local,
                external_port: 7878,
                internal_port: 7878,
                until_ms: now_ms() + 120_000,
            },
        );
        remember(&f, Saved::Pinhole { id: 3, until_ms: 1 });
        assert_eq!(read_saved(&f).len(), 2);
        assert!(!read_saved(&f)[1].live(now_ms()));
        forget(&f, |s| matches!(s, Saved::Upnp { .. }));
        forget(&f, |s| matches!(s, Saved::Pinhole { .. }));
        // Nothing left: no file left.
        assert!(!f.exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}
