//! The addresses people on this network join the session by, best first: the one on the real
//! network (an adapter whose default route has a real gateway, hardware Ethernet or Wi-Fi, a home
//! network's 192.168.x.x) before a VPN's, a virtual switch's (Hyper-V, WSL, Docker) or a tunnel's,
//! which nobody else on the network reaches. Those are still listed, below.
//!
//! The adapter whose route "wins" is not good enough: a VPN client often sets a default route
//! with the best metric and no next hop (on-link, `0.0.0.0`), so traffic to the internet leaves
//! by it, while the people in the room reach this PC only on its LAN adapter.

use std::net::IpAddr;

/// One network adapter, as far as the join list needs it.
#[derive(Clone, Debug, Default)]
pub struct Adapter {
    /// The name people see ("Ethernet", "WLAN", "vEthernet (Default Switch)", "wg0").
    pub name: String,
    /// What the driver says it is ("Intel(R) Ethernet Controller", "... Virtual Ethernet Adapter").
    pub description: String,
    pub ips: Vec<IpAddr>,
    /// The default route's next hop through it: none, or `0.0.0.0` (on-link), is no real gateway.
    pub gateway: Option<IpAddr>,
    /// The system says it is hardware (not a tunnel, not a virtual switch).
    pub hardware: bool,
}

/// Names and descriptions of adapters that are no real network (VPNs, virtual switches, tunnels).
const VIRTUAL_WORDS: &[&str] = &[
    "virtual", "vethernet", "hyper-v", "wsl", "docker", "vmware", "virtualbox", "vbox", "wireguard", "tap-windows", "wintun", "tailscale", "zerotier",
    "openvpn", "vpn", "pangp", "globalprotect", "anyconnect", "fortinet", "forticlient", "nordlynx", "mullvad", "hamachi", "radmin", "tunnel", "loopback",
    "bluetooth", "npcap",
];

/// Start of a Unix interface name that is a tunnel or a virtual switch.
const VIRTUAL_PREFIXES: &[&str] = &["tun", "tap", "wg", "zt", "utun", "veth", "virbr", "br-", "docker", "vmnet", "vboxnet", "tailscale", "ppp", "ipsec"];

/// Whether an adapter is a VPN, a virtual switch or a tunnel rather than the network around this PC.
pub fn is_virtual(a: &Adapter) -> bool {
    let name = a.name.to_ascii_lowercase();
    let desc = a.description.to_ascii_lowercase();
    !a.hardware || VIRTUAL_WORDS.iter().any(|w| name.contains(w) || desc.contains(w)) || VIRTUAL_PREFIXES.iter().any(|p| name.starts_with(p))
}

/// Whether the adapter's default route goes through a real router (not on-link, as a VPN's).
pub fn has_gateway(a: &Adapter) -> bool {
    a.gateway.is_some_and(|g| !g.is_unspecified() && !g.is_loopback())
}

/// How typical a LAN address is: a home network's first, then the other private ranges, then the rest.
fn range_rank(ip: IpAddr) -> u8 {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            if o[0] == 192 && o[1] == 168 {
                0
            } else if v.is_private() {
                1
            } else if v.is_link_local() {
                3
            } else {
                2
            }
        }
        IpAddr::V6(v) => {
            if (v.segments()[0] & 0xFFC0) == 0xFE80 {
                3
            } else {
                1
            }
        }
    }
}

/// `ips` (the addresses the server may give out) in the order people should use them, by the
/// adapter each is on: a real gateway first, then hardware before virtual, IPv4 before IPv6 (the
/// address people type and read out), a typical LAN range first; `outward` (the address the
/// default route leaves by) only breaks ties. An address on no adapter known goes last.
pub fn rank(ips: Vec<IpAddr>, adapters: &[Adapter], outward: Option<IpAddr>) -> Vec<IpAddr> {
    let mut v: Vec<(IpAddr, (bool, bool, bool, u8, bool))> = ips
        .into_iter()
        .map(|ip| {
            let a = adapters.iter().find(|a| a.ips.contains(&ip));
            let key = (
                !a.is_some_and(has_gateway),
                a.is_none_or(is_virtual),
                ip.is_ipv6(),
                range_rank(ip),
                Some(ip) != outward,
            );
            (ip, key)
        })
        .collect();
    // Stable: equal addresses keep the order they came in.
    v.sort_by_key(|(_, k)| *k);
    let mut out: Vec<IpAddr> = Vec::with_capacity(v.len());
    for (ip, _) in v {
        if !out.contains(&ip) {
            out.push(ip);
        }
    }
    out
}

/// This machine's adapters that are up (the system's view: names, gateways, hardware or not).
pub fn adapters() -> Vec<Adapter> {
    netdev::get_interfaces()
        .into_iter()
        .filter(|i| i.is_up() && !i.is_loopback())
        .map(|i| {
            let gateway = i.gateway.as_ref().and_then(|g| {
                g.ipv4.iter().map(|a| IpAddr::V4(*a)).chain(g.ipv6.iter().map(|a| IpAddr::V6(*a))).find(|a| !a.is_unspecified())
            });
            let tunnel = matches!(i.if_type, netdev::interface::types::InterfaceType::Tunnel | netdev::interface::types::InterfaceType::Ppp);
            Adapter {
                name: i.friendly_name.clone().unwrap_or_else(|| i.name.clone()),
                description: format!("{} {}", i.description.clone().unwrap_or_default(), i.name),
                ips: i.ip_addrs(),
                gateway,
                hardware: !tunnel && i.is_physical(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    fn adapter(name: &str, description: &str, ips: &[&str], gateway: Option<&str>, hardware: bool) -> Adapter {
        Adapter { name: name.into(), description: description.into(), ips: ips.iter().map(|s| ip(s)).collect(), gateway: gateway.map(ip), hardware }
    }

    /// A PC on a home network with a VPN client on (its own adapter with a default route of metric 1
    /// and no next hop, which the system's own choice of address follows), Hyper-V's switches beside.
    fn vpn_pc() -> Vec<Adapter> {
        vec![
            adapter("vEthernet (FSE HostVnic)", "Hyper-V Virtual Ethernet Container Adapter", &["172.24.0.1"], None, false),
            adapter("vEthernet (Default Switch)", "Hyper-V Virtual Ethernet Adapter", &["172.30.0.1"], None, false),
            // Reported as an Ethernet card by its type: only its name says what it is.
            adapter("Ethernet 2", "VPN Client Virtual Ethernet Adapter", &["10.77.8.9"], Some("0.0.0.0"), true),
            adapter("Ethernet", "Intel(R) Ethernet Controller", &["192.168.178.40", "fe80::1234:5678:9abc:def0"], Some("192.168.178.1"), true),
        ]
    }

    #[test]
    fn the_lan_adapter_comes_before_a_vpn_with_the_default_route() {
        let a = vpn_pc();
        let ips = vec![ip("10.77.8.9"), ip("172.24.0.1"), ip("172.30.0.1"), ip("192.168.178.40"), ip("fe80::1234:5678:9abc:def0")];
        // The system's own choice (the address the default route leaves by) is the VPN's.
        let got = rank(ips, &a, Some(ip("10.77.8.9")));
        assert_eq!(got[0], ip("192.168.178.40"));
        // The LAN's IPv6 after its IPv4; the VPN and the virtual switches still listed, below.
        assert_eq!(got[1], ip("fe80::1234:5678:9abc:def0"));
        assert_eq!(got.len(), 5);
        assert!(got.contains(&ip("10.77.8.9")));
    }

    #[test]
    fn what_counts_as_virtual_and_as_a_gateway() {
        let a = vpn_pc();
        assert!(is_virtual(&a[0]) && is_virtual(&a[1]) && is_virtual(&a[2]));
        assert!(!is_virtual(&a[3]));
        assert!(!has_gateway(&a[2]), "on-link (0.0.0.0) is no router");
        assert!(has_gateway(&a[3]));
        for (name, desc) in [("wg0", ""), ("tailscale0", ""), ("ZeroTier One [abc]", "ZeroTier Virtual Port"), ("OpenVPN TAP-Windows6", "TAP-Windows Adapter V9"), ("docker0", ""), ("utun3", "")] {
            assert!(is_virtual(&adapter(name, desc, &[], None, true)), "{name}");
        }
        for (name, desc) in [("Ethernet", "Intel(R) Ethernet Connection"), ("WLAN", "Wi-Fi 7 adapter"), ("eth0", ""), ("wlp3s0", "")] {
            assert!(!is_virtual(&adapter(name, desc, &[], None, true)), "{name}");
        }
    }

    #[test]
    fn wifi_with_a_router_before_a_cable_without_one_and_home_ranges_first() {
        let a = vec![
            adapter("Ethernet", "Intel Ethernet", &["10.0.0.5"], None, true),
            adapter("WLAN", "Wi-Fi 6 adapter", &["192.168.1.20"], Some("192.168.1.1"), true),
            adapter("Tailscale", "Tailscale Tunnel", &["100.101.102.103"], None, false),
        ];
        let got = rank(vec![ip("100.101.102.103"), ip("10.0.0.5"), ip("192.168.1.20")], &a, None);
        assert_eq!(got, vec![ip("192.168.1.20"), ip("10.0.0.5"), ip("100.101.102.103")]);
        // Two plain LAN adapters with routers: 192.168.x.x before 10.x.
        let b = vec![adapter("Ethernet", "", &["10.1.2.3"], Some("10.1.2.1"), true), adapter("WLAN", "", &["192.168.0.9"], Some("192.168.0.1"), true)];
        assert_eq!(rank(vec![ip("10.1.2.3"), ip("192.168.0.9")], &b, None), vec![ip("192.168.0.9"), ip("10.1.2.3")]);
    }

    #[test]
    fn without_adapter_details_ipv4_and_home_ranges_lead_then_the_outward_address() {
        let v = vec![ip("fd00::5"), ip("172.17.0.1"), ip("192.168.1.20")];
        assert_eq!(rank(v, &[], Some(ip("172.17.0.1"))), vec![ip("192.168.1.20"), ip("172.17.0.1"), ip("fd00::5")]);
        let w = vec![ip("10.0.0.7"), ip("10.0.0.5")];
        assert_eq!(rank(w, &[], Some(ip("10.0.0.5"))), vec![ip("10.0.0.5"), ip("10.0.0.7")]);
    }
}
