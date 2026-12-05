//! TLS for the session server: a self-signed certificate for the local
//! network, made once and kept (so its fingerprint stays the same for the
//! people who checked it), or a real certificate and key the host names.

use rcgen::{CertificateParams, DnType, KeyPair, SanType};
use sha2::{Digest, Sha256};
use std::net::IpAddr;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub enum TlsMode {
    /// No TLS: only for a server bound to this machine (browsers treat localhost as secure).
    Off,
    /// A self-signed certificate kept in this folder.
    SelfSigned(PathBuf),
    /// A certificate chain and its private key, PEM files (e.g. from Let's Encrypt).
    Files { cert: PathBuf, key: PathBuf },
}

/// The PEM of a certificate chain and key, and the first certificate's SHA-256 fingerprint.
pub struct Material {
    pub cert_pem: Vec<u8>,
    pub key_pem: Vec<u8>,
    pub fingerprint: String,
}

/// This machine's addresses on its networks, for the certificate's names.
pub fn local_ips() -> Vec<IpAddr> {
    let mut ips: Vec<IpAddr> = if_addrs::get_if_addrs()
        .map(|v| v.into_iter().map(|i| i.ip()).collect())
        .unwrap_or_default();
    ips.push("127.0.0.1".parse().unwrap());
    ips.push("::1".parse().unwrap());
    ips.sort();
    ips.dedup();
    ips
}

/// The SHA-256 fingerprint of the first certificate in `pem` (`AB:CD:...`).
pub fn fingerprint_of_pem(pem: &[u8]) -> String {
    // The first certificate's DER, from between its PEM lines.
    let text = String::from_utf8_lossy(pem);
    let body: String = text
        .lines()
        .skip_while(|l| !l.starts_with("-----BEGIN CERTIFICATE"))
        .skip(1)
        .take_while(|l| !l.starts_with("-----END"))
        .collect();
    let der = base64_decode(&body);
    let d = Sha256::digest(&der);
    d.iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

/// When the first certificate in `pem` ends (its validity's notAfter).
pub fn not_after_of_pem(pem: &[u8]) -> Option<std::time::SystemTime> {
    let text = String::from_utf8_lossy(pem);
    let body: String = text
        .lines()
        .skip_while(|l| !l.starts_with("-----BEGIN CERTIFICATE"))
        .skip(1)
        .take_while(|l| !l.starts_with("-----END"))
        .collect();
    not_after_of_der(&base64_decode(&body))
}

/// One DER element at the start of `d`: its tag, its contents, what follows.
fn der(d: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, rest) = d.split_first()?;
    let (&l0, mut rest) = rest.split_first()?;
    let len = if l0 < 0x80 {
        l0 as usize
    } else {
        let n = (l0 & 0x7f) as usize;
        if n == 0 || n > 4 || rest.len() < n {
            return None;
        }
        let v = rest[..n].iter().fold(0usize, |a, &b| (a << 8) | b as usize);
        rest = &rest[n..];
        v
    };
    (rest.len() >= len).then(|| (tag, &rest[..len], &rest[len..]))
}

fn not_after_of_der(cert: &[u8]) -> Option<std::time::SystemTime> {
    let (_, c, _) = der(cert)?; // Certificate
    let (_, mut tbs, _) = der(c)?; // TBSCertificate
    if tbs.first() == Some(&0xa0) {
        tbs = der(tbs)?.2; // [0] version
    }
    let rest = der(tbs)?.2; // serialNumber
    let rest = der(rest)?.2; // signature
    let rest = der(rest)?.2; // issuer
    let (_, validity, _) = der(rest)?;
    let (_, after) = {
        let (_, _, r) = der(validity)?; // notBefore
        let (t, v, _) = der(r)?;
        (t, (t, v))
    };
    let (tag, v) = after;
    let s = std::str::from_utf8(v).ok()?;
    let (year, s) = match tag {
        0x17 => {
            let y: i64 = s.get(..2)?.parse().ok()?;
            (if y >= 50 { 1900 + y } else { 2000 + y }, s.get(2..)?)
        }
        0x18 => (s.get(..4)?.parse().ok()?, s.get(4..)?),
        _ => return None,
    };
    let n = |i: usize| -> Option<i64> { s.get(i..i + 2)?.parse().ok() };
    let (mo, d, h, mi, se) = (n(0)?, n(2)?, n(4)?, n(6)?, n(8)?);
    // Days from 1970-01-01 to the date (proleptic Gregorian).
    let (y, m) = if mo <= 2 { (year - 1, mo + 9) } else { (year, mo - 3) };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * m + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let secs = days * 86400 + h * 3600 + mi * 60 + se;
    u64::try_from(secs).ok().map(|s| std::time::UNIX_EPOCH + std::time::Duration::from_secs(s))
}

fn base64_decode(s: &str) -> Vec<u8> {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let Some(v) = T.iter().position(|&t| t == c) else {
            continue;
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

/// The certificate for `mode`: read, or made and kept.
pub fn material(mode: &TlsMode) -> Result<Option<Material>, String> {
    match mode {
        TlsMode::Off => Ok(None),
        TlsMode::Files { cert, key } => {
            let cert_pem =
                std::fs::read(cert).map_err(|e| format!("certificate {}: {e}", cert.display()))?;
            let key_pem = std::fs::read(key).map_err(|e| format!("key {}: {e}", key.display()))?;
            let fingerprint = fingerprint_of_pem(&cert_pem);
            Ok(Some(Material {
                cert_pem,
                key_pem,
                fingerprint,
            }))
        }
        TlsMode::SelfSigned(dir) => self_signed(dir).map(Some),
    }
}

/// Whether a kept self-signed certificate naming `kept` stays, on a machine with the addresses
/// `now` (see `self_signed`).
fn keep_certificate(kept: &[&str], now: &[String], ends: Option<std::time::SystemTime>) -> bool {
    let all_local = kept.iter().all(|n| n.parse::<IpAddr>().is_ok_and(crate::lan::is_local));
    let lan_v4 = |n: &str| n.parse::<IpAddr>().is_ok_and(|ip| matches!(ip, IpAddr::V4(v4) if v4.is_private()));
    let ours_now: Vec<&String> = now.iter().filter(|n| lan_v4(n)).collect();
    let still_here = ours_now.is_empty() || ours_now.iter().any(|n| kept.contains(&n.as_str()));
    let soon = std::time::SystemTime::now() + std::time::Duration::from_secs(30 * 86400);
    all_local && still_here && ends.is_some_and(|e| e > soon)
}

fn self_signed(dir: &Path) -> Result<Material, String> {
    let (cp, kp, sp) = (
        dir.join("cert.pem"),
        dir.join("key.pem"),
        dir.join("names.txt"),
    );
    // Only this machine's local-network addresses: the certificate is shown
    // to everyone who connects, so it names no public address (an IPv6
    // address of the internet would tell where the host is) and not the
    // computer's name.
    let ips: Vec<IpAddr> = local_ips()
        .into_iter()
        .filter(|ip| crate::lan::is_local(*ip))
        .collect();
    let names: Vec<String> = ips.iter().map(|i| i.to_string()).collect();
    // Kept across restarts: its fingerprint is in the invite links people
    // were sent (and the app checks it), so a VPN or a virtual adapter coming
    // and going makes no new one. Made again only when it names an address
    // that is not a local network's (an earlier version's), names none of this
    // machine's LAN addresses any more (another network), or ends within 30 days.
    if let (Ok(c), Ok(k), Ok(s)) = (
        std::fs::read(&cp),
        std::fs::read(&kp),
        std::fs::read_to_string(&sp),
    ) {
        let kept: Vec<&str> = s.lines().filter(|l| !l.trim().is_empty()).collect();
        if keep_certificate(&kept, &names, not_after_of_pem(&c)) {
            let fingerprint = fingerprint_of_pem(&c);
            return Ok(Material {
                cert_pem: c,
                key_pem: k,
                fingerprint,
            });
        }
    }
    let mut params =
        CertificateParams::new(vec!["localhost".to_string()]).map_err(|e| e.to_string())?;
    params
        .distinguished_name
        .push(DnType::CommonName, "3DHeat session (self-signed)");
    for ip in &ips {
        params.subject_alt_names.push(SanType::IpAddress(*ip));
    }
    let now = std::time::SystemTime::now();
    params.not_before = now.into();
    params.not_after = (now + std::time::Duration::from_secs(825 * 24 * 3600)).into();
    let key = KeyPair::generate().map_err(|e| e.to_string())?;
    let cert = params.self_signed(&key).map_err(|e| e.to_string())?;
    let cert_pem = cert.pem().into_bytes();
    let key_pem = key.serialize_pem().into_bytes();
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    std::fs::write(&cp, &cert_pem).map_err(|e| e.to_string())?;
    std::fs::write(&kp, &key_pem).map_err(|e| e.to_string())?;
    std::fs::write(&sp, names.join("\n")).map_err(|e| e.to_string())?;
    let fingerprint = fingerprint_of_pem(&cert_pem);
    Ok(Material {
        cert_pem,
        key_pem,
        fingerprint,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn self_signed_is_kept() {
        let dir = std::env::temp_dir().join(format!("heat3d-tls-{}", std::process::id()));
        let a = material(&TlsMode::SelfSigned(dir.clone()))
            .unwrap()
            .unwrap();
        let b = material(&TlsMode::SelfSigned(dir.clone()))
            .unwrap()
            .unwrap();
        assert_eq!(a.fingerprint, b.fingerprint);
        assert_eq!(a.fingerprint.len(), 32 * 3 - 1);
        // It names this machine's local-network addresses only.
        let names = std::fs::read_to_string(dir.join("names.txt")).unwrap();
        for n in names.lines() {
            assert!(crate::lan::is_local(n.parse().unwrap()), "{n}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_certificates_end_is_read() {
        let dir = std::env::temp_dir().join(format!("heat3d-tls-end-{}", std::process::id()));
        let m = material(&TlsMode::SelfSigned(dir.clone())).unwrap().unwrap();
        let end = not_after_of_pem(&m.cert_pem).unwrap();
        let left = end.duration_since(std::time::SystemTime::now()).unwrap().as_secs();
        // Made for 825 days.
        assert!(left > 820 * 86400 && left <= 825 * 86400 + 60, "{left}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_kept_certificate_stays_when_adapters_come_and_go() {
        let year = Some(std::time::SystemTime::now() + std::time::Duration::from_secs(365 * 86400));
        let now = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // A VPN came (or went): the LAN address is still named.
        assert!(keep_certificate(&["192.168.1.20", "fe80::1"], &now(&["192.168.1.20", "10.8.0.2", "fe80::1"]), year));
        assert!(keep_certificate(&["192.168.1.20", "10.8.0.2"], &now(&["192.168.1.20"]), year));
        // No LAN address at all right now (offline): kept.
        assert!(keep_certificate(&["192.168.1.20"], &now(&[]), year));
        // Another network: made again.
        assert!(!keep_certificate(&["192.168.1.20"], &now(&["10.0.0.5"]), year));
        // An address of the internet named (an earlier version): made again.
        assert!(!keep_certificate(&["192.168.1.20", "81.2.3.4"], &now(&["192.168.1.20"]), year));
        // Ends within 30 days, or cannot be read: made again.
        let soon = Some(std::time::SystemTime::now() + std::time::Duration::from_secs(10 * 86400));
        assert!(!keep_certificate(&["192.168.1.20"], &now(&["192.168.1.20"]), soon));
        assert!(!keep_certificate(&["192.168.1.20"], &now(&["192.168.1.20"]), None));
    }

    #[test]
    fn base64() {
        assert_eq!(base64_decode("aGVsbG8="), b"hello");
    }
}
