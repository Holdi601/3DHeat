//! A certificate browsers trust, for Direct (router): ACME (Let's Encrypt
//! unless the host names another CA), for
//!
//! - the router's **public IP address** (Let's Encrypt's six-day IP
//!   certificates, the `shortlived` profile, proved by `http-01`: port 80 on
//!   the router is forwarded to a small answerer for the minute it takes,
//!   then removed);
//! - the host's **own domain** pointing at the router (`http-01` the same way);
//! - a **DuckDNS** name (`dns-01` through DuckDNS's own API with the host's
//!   token: no port needed; the name is pointed at the router's address too).
//!
//! The address or name goes only to the CA (and to DuckDNS for a DuckDNS
//! name), which the host picked. The account key, the certificate and its key
//! are kept in the state folder (`acme/`, readable by this user only) and
//! renewed while the session is public. Anything that fails leaves the
//! server's own self-signed certificate in place, with the reason said.

use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use instant_acme::{
    Account, AuthorizationStatus, ChallengeType, Identifier, NewAccount, NewOrder, OrderStatus,
    RetryPolicy,
};

/// Let's Encrypt's production directory, the default CA.
pub const LETS_ENCRYPT: &str = "https://acme-v02.api.letsencrypt.org/directory";
const DUCKDNS: &str = "https://www.duckdns.org/update";

/// Which certificate guests of a Direct session are shown.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CertKind {
    /// The server's own (browsers warn; the invite link carries its fingerprint).
    #[default]
    SelfSigned,
    /// Let's Encrypt for the public IP address (six days, renewed).
    Ip,
    /// For the host's own domain, pointing at the router.
    Domain,
    /// For a DuckDNS name (the host's token).
    Duckdns,
}

impl CertKind {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "self-signed" => Self::SelfSigned,
            "ip" => Self::Ip,
            "domain" => Self::Domain,
            "duckdns" => Self::Duckdns,
            _ => return None,
        })
    }
}

/// The host's ACME settings (`direct.acme` in the local configuration).
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcmeLocal {
    /// A contact address for the CA (optional).
    pub email: Option<String>,
    /// The CA's ACME directory (default: Let's Encrypt).
    pub directory: Option<String>,
    /// A root certificate (PEM) to trust for that directory: a test CA.
    pub directory_root: Option<PathBuf>,
    /// The host's own domain (its address points at the router).
    pub domain: Option<String>,
    pub duckdns: Option<DuckDns>,
    /// http-01 answered here, with no router port opened for it: a test CA, or
    /// port 80 forwarded by hand to this address.
    pub challenge_listen: Option<SocketAddr>,
}

impl std::fmt::Debug for AcmeLocal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AcmeLocal")
            .field("directory", &self.directory)
            .field("domain", &self.domain)
            .field("duckdns", &self.duckdns.as_ref().map(|d| &d.domain))
            .finish_non_exhaustive()
    }
}

/// A DuckDNS name: `name` or `name.duckdns.org`, and the account's token
/// (here, from `tokenFile`, or from `HEAT3D_DUCKDNS_TOKEN`). Never logged.
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuckDns {
    pub domain: String,
    pub token: Option<String>,
    pub token_file: Option<PathBuf>,
}

impl std::fmt::Debug for DuckDns {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DuckDns")
            .field("domain", &self.domain)
            .finish_non_exhaustive()
    }
}

impl DuckDns {
    /// The label DuckDNS's API takes (`name`), and the full name.
    pub fn names(&self) -> (String, String) {
        let d = self
            .domain
            .trim()
            .trim_end_matches('.')
            .to_ascii_lowercase();
        let label = d.strip_suffix(".duckdns.org").unwrap_or(&d).to_string();
        (label.clone(), format!("{label}.duckdns.org"))
    }

    fn token(&self) -> Result<String, String> {
        let t = match (&self.token, &self.token_file) {
            (Some(t), _) => t.clone(),
            (None, Some(f)) => std::fs::read_to_string(f)
                .map_err(|_| "the DuckDNS token file cannot be read".to_string())?,
            (None, None) => std::env::var("HEAT3D_DUCKDNS_TOKEN").map_err(|_| {
                "no DuckDNS token (local configuration or HEAT3D_DUCKDNS_TOKEN)".to_string()
            })?,
        };
        let t = t.trim().to_string();
        if t.is_empty() || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return Err("the DuckDNS token looks wrong".into());
        }
        Ok(t)
    }
}

/// A certificate issued for Direct.
#[derive(Clone)]
pub struct Issued {
    pub kind: CertKind,
    /// The address or name it is for.
    pub subject: String,
    pub cert_pem: String,
    pub key_pem: String,
    pub not_after: SystemTime,
    pub issued_at: SystemTime,
    pub fingerprint: String,
}

impl Issued {
    /// The name a browser asks for (SNI), for a name; None for an address.
    pub fn name(&self) -> Option<String> {
        self.subject
            .parse::<IpAddr>()
            .is_err()
            .then(|| self.subject.clone())
    }

    /// Time to renew: a third of its life left (or less).
    pub fn due(&self) -> bool {
        let life = self
            .not_after
            .duration_since(self.issued_at)
            .unwrap_or_default();
        let left = self
            .not_after
            .duration_since(SystemTime::now())
            .unwrap_or_default();
        left < life / 3
    }
}

/// What the certificate is for, from the host's choice and the address found.
pub fn subject(kind: CertKind, cfg: &AcmeLocal, public: Option<IpAddr>) -> Result<String, String> {
    match kind {
        CertKind::SelfSigned => Err("no certificate to issue".into()),
        CertKind::Ip => public
            .map(|a| a.to_string())
            .ok_or_else(|| "no public address for a certificate".into()),
        CertKind::Domain => cfg
            .domain
            .clone()
            .map(|d| d.trim().trim_end_matches('.').to_ascii_lowercase())
            .filter(|d| valid_name(d))
            .ok_or_else(|| {
                "no valid own domain in the local configuration (direct.acme.domain)".into()
            }),
        CertKind::Duckdns => cfg
            .duckdns
            .as_ref()
            .map(|d| d.names().1)
            .filter(|d| valid_name(d))
            .ok_or_else(|| {
                "no DuckDNS name in the local configuration (direct.acme.duckdns)".into()
            }),
    }
}

pub fn valid_name(d: &str) -> bool {
    d.len() <= 253
        && d.contains('.')
        && d.parse::<IpAddr>().is_err()
        && d.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && !l.starts_with('-')
                && !l.ends_with('-')
        })
}

fn dir(state_dir: &Path) -> PathBuf {
    state_dir.join("acme")
}

fn file_stem(subject: &str) -> String {
    subject
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Writes a file only this user may read (keys, the account).
pub fn write_private(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
    }
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    {
        let mut o = std::fs::OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            o.mode(0o600);
        }
        let mut f = o
            .open(&tmp)
            .map_err(|e| format!("{}: {e}", tmp.display()))?;
        std::io::Write::write_all(&mut f, data).map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    {
        // This user only: the inherited permissions dropped, full control for the user.
        if let Ok(user) = std::env::var("USERNAME") {
            let _ = std::process::Command::new("icacls")
                .arg(&tmp)
                .args(["/inheritance:r", "/grant:r"])
                .arg(format!("{user}:F"))
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))
}

#[derive(Serialize, Deserialize)]
struct Meta {
    kind: CertKind,
    subject: String,
    issued_at_ms: u64,
}

/// The certificate kept for `subject`, if it is still good for a while.
pub fn stored(state_dir: &Path, kind: CertKind, subject: &str) -> Option<Issued> {
    let d = dir(state_dir);
    let stem = file_stem(subject);
    let cert_pem = std::fs::read_to_string(d.join(format!("{stem}.crt"))).ok()?;
    let key_pem = std::fs::read_to_string(d.join(format!("{stem}.key"))).ok()?;
    let meta: Meta =
        serde_json::from_slice(&std::fs::read(d.join(format!("{stem}.json"))).ok()?).ok()?;
    if meta.kind != kind || meta.subject != subject {
        return None;
    }
    heat3d_session::gateway::check_tls(cert_pem.as_bytes(), key_pem.as_bytes()).ok()?;
    let not_after = heat3d_session::tls::not_after_of_pem(cert_pem.as_bytes())?;
    let i = Issued {
        kind,
        subject: subject.to_string(),
        fingerprint: heat3d_session::tls::fingerprint_of_pem(cert_pem.as_bytes()),
        cert_pem,
        key_pem,
        not_after,
        issued_at: SystemTime::UNIX_EPOCH + Duration::from_millis(meta.issued_at_ms),
    };
    (!i.due()).then_some(i)
}

fn keep(state_dir: &Path, i: &Issued) -> Result<(), String> {
    let d = dir(state_dir);
    let stem = file_stem(&i.subject);
    write_private(&d.join(format!("{stem}.key")), i.key_pem.as_bytes())?;
    std::fs::write(d.join(format!("{stem}.crt")), &i.cert_pem).map_err(|e| e.to_string())?;
    let meta = Meta {
        kind: i.kind,
        subject: i.subject.clone(),
        issued_at_ms: crate::direct::now_ms(),
    };
    std::fs::write(
        d.join(format!("{stem}.json")),
        serde_json::to_vec(&meta).unwrap_or_default(),
    )
    .map_err(|e| e.to_string())
}

/// How the CA reaches the http-01 answer.
pub enum Reach<'a> {
    /// Port 80 on this router forwarded to the answer for the minute it takes.
    Router {
        router: &'a crate::direct::Router,
        record: &'a Path,
    },
    /// The answer listens here (no router port).
    Listen(SocketAddr),
}

async fn account(cfg: &AcmeLocal, state_dir: &Path) -> Result<Account, String> {
    let directory = cfg
        .directory
        .clone()
        .unwrap_or_else(|| LETS_ENCRYPT.to_string());
    let _ = rustls::crypto::ring::default_provider().install_default();
    let builder = || match &cfg.directory_root {
        Some(root) => Account::builder_with_root(root),
        None => Account::builder(),
    };
    let tag = {
        use sha2::Digest;
        let d = sha2::Sha256::digest(directory.as_bytes());
        d.iter()
            .take(6)
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    let file = dir(state_dir).join(format!("account-{tag}.json"));
    if let Ok(b) = std::fs::read(&file) {
        if let Ok(creds) = serde_json::from_slice::<instant_acme::AccountCredentials>(&b) {
            if let Ok(a) = builder()
                .map_err(|e| e.to_string())?
                .from_credentials(creds)
                .await
            {
                return Ok(a);
            }
        }
    }
    let contact: Vec<String> = cfg
        .email
        .iter()
        .map(|e| format!("mailto:{}", e.trim()))
        .collect();
    let contact: Vec<&str> = contact.iter().map(String::as_str).collect();
    let (a, creds) = builder()
        .map_err(|e| e.to_string())?
        .create(
            &NewAccount {
                contact: &contact,
                terms_of_service_agreed: true,
                only_return_existing: false,
            },
            directory,
            None,
        )
        .await
        .map_err(|e| format!("the CA: {e}"))?;
    write_private(
        &file,
        &serde_json::to_vec(&creds).map_err(|e| e.to_string())?,
    )?;
    Ok(a)
}

/// Issues a certificate for `subject` (an address or a name) and keeps it.
pub async fn issue(
    kind: CertKind,
    cfg: &AcmeLocal,
    state_dir: &Path,
    subject: &str,
    public_v4: Option<std::net::Ipv4Addr>,
    reach: Reach<'_>,
) -> Result<Issued, String> {
    let account = account(cfg, state_dir).await?;
    let ids = [match subject.parse::<IpAddr>() {
        Ok(ip) => Identifier::Ip(ip),
        Err(_) => Identifier::Dns(subject.to_string()),
    }];
    let mut new = NewOrder::new(&ids);
    let profiles: Vec<String> = account.profiles().map(|p| p.name.to_string()).collect();
    if kind == CertKind::Ip {
        // Address certificates are short-lived ones.
        if profiles.iter().any(|p| p == "shortlived") {
            new = new.profile("shortlived");
        } else if !profiles.is_empty() {
            return Err("this CA gives no short-lived certificates, which an address needs".into());
        }
    }
    let duck = if kind == CertKind::Duckdns {
        cfg.duckdns.clone()
    } else {
        None
    };
    if let (Some(d), Some(ip)) = (&duck, public_v4) {
        // The name points at the router's address (the host chose DuckDNS for it).
        duckdns(d, &[("ip", ip.to_string())]).await?;
    }
    let mut order = account
        .new_order(&new)
        .await
        .map_err(|e| format!("the CA: {e}"))?;
    let answers: Arc<Mutex<std::collections::HashMap<String, String>>> = Default::default();
    {
        let mut auths = order.authorizations();
        while let Some(a) = auths.next().await {
            let mut a = a.map_err(|e| format!("the CA: {e}"))?;
            match a.status {
                AuthorizationStatus::Pending => {}
                AuthorizationStatus::Valid => continue,
                s => return Err(format!("the CA: authorization {s:?}")),
            }
            let ty = if duck.is_some() {
                ChallengeType::Dns01
            } else {
                ChallengeType::Http01
            };
            let mut ch = a
                .challenge(ty.clone())
                .ok_or_else(|| format!("the CA offers no {ty:?} challenge"))?;
            let ka = ch.key_authorization();
            if let Some(d) = &duck {
                duckdns(d, &[("txt", ka.dns_value())]).await?;
                // DuckDNS answers at once; a little time for its servers to agree.
                tokio::time::sleep(Duration::from_secs(30)).await;
            } else {
                answers
                    .lock()
                    .unwrap()
                    .insert(ch.token.clone(), ka.as_str().to_string());
            }
            // http-01 is told to the CA once its answerer runs (below); dns-01 now.
            if duck.is_some() {
                ch.set_ready().await.map_err(|e| format!("the CA: {e}"))?;
            }
        }
    }
    let result = if duck.is_some() {
        finish(&mut order).await
    } else {
        answer_http01(&mut order, answers, reach).await
    };
    if let Some(d) = &duck {
        let _ = duckdns(d, &[("txt", String::new()), ("clear", "true".into())]).await;
    }
    let (cert_pem, key_pem) = result?;
    let not_after = heat3d_session::tls::not_after_of_pem(cert_pem.as_bytes())
        .ok_or("the CA's certificate cannot be read")?;
    heat3d_session::gateway::check_tls(cert_pem.as_bytes(), key_pem.as_bytes())?;
    let i = Issued {
        kind,
        subject: subject.to_string(),
        fingerprint: heat3d_session::tls::fingerprint_of_pem(cert_pem.as_bytes()),
        cert_pem,
        key_pem,
        not_after,
        issued_at: SystemTime::now(),
    };
    keep(state_dir, &i)?;
    Ok(i)
}

async fn finish(order: &mut instant_acme::Order) -> Result<(String, String), String> {
    let wait = RetryPolicy::new()
        .initial_delay(Duration::from_secs(1))
        .timeout(Duration::from_secs(120));
    match order
        .poll_ready(&wait)
        .await
        .map_err(|e| format!("the CA: {e}"))?
    {
        OrderStatus::Ready => {}
        s => return Err(format!("the CA did not accept the proof ({s:?})")),
    }
    let key_pem = order.finalize().await.map_err(|e| format!("the CA: {e}"))?;
    let cert_pem = order
        .poll_certificate(&wait)
        .await
        .map_err(|e| format!("the CA: {e}"))?;
    Ok((cert_pem, key_pem))
}

/// Answers http-01: a small server for the CA's question, reached through a
/// router forward of port 80 (made for it and removed right after) or where
/// the host said.
async fn answer_http01(
    order: &mut instant_acme::Order,
    answers: Arc<Mutex<std::collections::HashMap<String, String>>>,
    reach: Reach<'_>,
) -> Result<(String, String), String> {
    use axum::extract::Path as P;
    let bind = match &reach {
        Reach::Listen(a) => *a,
        Reach::Router { router, .. } => SocketAddr::new(IpAddr::V4(router.local()), 0),
    };
    let listener = tokio::net::TcpListener::bind(bind)
        .await
        .map_err(|e| format!("the certificate check's port: {e}"))?;
    let local = listener.local_addr().map_err(|e| e.to_string())?;
    let a2 = answers.clone();
    let app = axum::Router::new().route(
        "/.well-known/acme-challenge/{token}",
        axum::routing::get(move |P(token): P<String>| {
            let a = a2.clone();
            async move {
                match a.lock().unwrap().get(&token) {
                    Some(v) => (axum::http::StatusCode::OK, v.clone()),
                    None => (axum::http::StatusCode::NOT_FOUND, String::new()),
                }
            }
        }),
    );
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stop_rx.await;
            })
            .await;
    });
    // Port 80 on the router, for the CA only, for a few minutes at most.
    let fwd = match &reach {
        Reach::Router { router, record } => {
            let SocketAddr::V4(l) = local else {
                return Err("no IPv4 address for the check".into());
            };
            match crate::direct::forward(
                router,
                80,
                SocketAddrV4::new(*l.ip(), l.port()),
                Duration::from_secs(600),
                record,
            )
            .await
            {
                Ok(f) => Some((*router, f, *record)),
                Err(e) => {
                    let _ = stop_tx.send(());
                    let _ = server.await;
                    return Err(format!("port 80 for the certificate check: {e}"));
                }
            }
        }
        Reach::Listen(_) => None,
    };
    let r = async {
        // Now the CA may look.
        let mut auths = order.authorizations();
        while let Some(a) = auths.next().await {
            let mut a = a.map_err(|e| format!("the CA: {e}"))?;
            if a.status != AuthorizationStatus::Pending {
                continue;
            }
            let mut ch = a
                .challenge(ChallengeType::Http01)
                .ok_or("the CA offers no http-01 challenge")?;
            ch.set_ready().await.map_err(|e| format!("the CA: {e}"))?;
        }
        finish(order).await
    }
    .await;
    if let Some((router, f, record)) = fwd {
        let _ = crate::direct::unforward(router, f, record).await;
    }
    let _ = stop_tx.send(());
    let _ = server.await;
    r
}

/// One DuckDNS update (`ip`, `txt`, `clear`); the token never appears in an error.
async fn duckdns(d: &DuckDns, params: &[(&str, String)]) -> Result<(), String> {
    let token = d.token()?;
    let (label, _) = d.names();
    if label.is_empty()
        || !label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("the DuckDNS name looks wrong".into());
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let http = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    // Every value is URL-safe as it is: the name and token are checked, the TXT value is base64url.
    let mut url = format!("{DUCKDNS}?domains={label}&token={token}");
    for (k, v) in params {
        if !v
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
        {
            return Err("DuckDNS: a value that does not belong in the update".into());
        }
        url.push_str(&format!("&{k}={v}"));
    }
    let body = http
        .get(url)
        .send()
        .await
        .map_err(|e| format!("DuckDNS: {}", e.without_url()))?
        .text()
        .await
        .map_err(|e| format!("DuckDNS: {}", e.without_url()))?;
    if body.trim().starts_with("OK") {
        Ok(())
    } else {
        Err("DuckDNS refused the update (check the name and the token)".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_subjects() {
        let d = DuckDns {
            domain: "My-Team.duckdns.org.".into(),
            token: Some("abc".into()),
            token_file: None,
        };
        assert_eq!(
            d.names(),
            ("my-team".to_string(), "my-team.duckdns.org".to_string())
        );
        // The token never shows in a debug print.
        assert!(!format!("{d:?}").contains("abc"));
        let cfg = AcmeLocal {
            duckdns: Some(d),
            domain: Some("Sessions.Example.org".into()),
            ..Default::default()
        };
        assert!(!format!("{cfg:?}").contains("abc"));
        assert_eq!(
            subject(CertKind::Duckdns, &cfg, None).unwrap(),
            "my-team.duckdns.org"
        );
        assert_eq!(
            subject(CertKind::Domain, &cfg, None).unwrap(),
            "sessions.example.org"
        );
        assert_eq!(
            subject(CertKind::Ip, &cfg, Some("81.2.3.4".parse().unwrap())).unwrap(),
            "81.2.3.4"
        );
        assert!(subject(CertKind::Ip, &cfg, None).is_err());
        let bad = AcmeLocal {
            domain: Some("-x.example.org".into()),
            ..Default::default()
        };
        assert!(subject(CertKind::Domain, &bad, None).is_err());
        let bad = AcmeLocal {
            domain: Some("10.0.0.1".into()),
            ..Default::default()
        };
        assert!(subject(CertKind::Domain, &bad, None).is_err());
    }

    #[test]
    fn a_token_that_is_not_one_is_refused() {
        let d = DuckDns {
            domain: "x".into(),
            token: Some("a&b=c".into()),
            token_file: None,
        };
        assert!(d.token().is_err());
    }

    #[test]
    fn keys_are_written_for_this_user_only() {
        let dir =
            std::env::temp_dir().join(format!("heat3d-acme-{}", heat3d_session::auth::token()));
        let f = dir.join("k.key");
        write_private(&f, b"secret").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"secret");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&f).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
