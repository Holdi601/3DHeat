//! This machine's own firewall, for Direct (router): on Windows a rule that
//! lets the server's port in, for this program only, added and removed with
//! the host's OK (Windows asks for an administrator's permission each time);
//! on Linux the command to run, when a firewall tool is there.

use std::path::Path;

/// The rule's name: one per port, so removing it removes only ours.
pub fn rule_name(port: u16) -> String {
    format!("3DHeat session TCP {port}")
}

/// What this platform does: "windows" (a rule can be added here), "linux" (a command to run), "other".
pub fn platform() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "other"
    }
}

/// The command a Linux host runs to let the port in, when a firewall tool is installed.
pub fn hint(port: u16) -> Option<String> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let on_path = |exe: &str| {
        std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).any(|d| d.join(exe).is_file()))
            .unwrap_or(false)
            || Path::new("/usr/sbin").join(exe).is_file()
    };
    if on_path("ufw") {
        Some(format!("sudo ufw allow {port}/tcp"))
    } else if on_path("firewall-cmd") {
        Some(format!("sudo firewall-cmd --add-port={port}/tcp"))
    } else {
        None
    }
}

/// Whether our rule for `port` is there (Windows; reading needs no permission).
pub async fn present(port: u16) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let out = tokio::process::Command::new("netsh")
        .args(["advfirewall", "firewall", "show", "rule"])
        .arg(format!("name={}", rule_name(port)))
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .await;
    matches!(out, Ok(o) if o.status.success())
}

/// Windows: adds the rule (TCP `port`, inbound, this program only). Windows
/// shows its permission prompt; declining it is an error.
pub async fn add(port: u16, program: &Path) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("only on Windows".into());
    }
    // Quotes cannot be in a Windows path; `elevated` escapes single ones for PowerShell.
    let exe = program.to_string_lossy().replace('"', "");
    let args = format!(
        "advfirewall firewall add rule name=\"{}\" dir=in action=allow protocol=TCP localport={port} program=\"{exe}\" enable=yes",
        rule_name(port)
    );
    elevated(&args).await
}

/// Windows: removes our rule for `port` (Windows asks again).
pub async fn remove(port: u16) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("only on Windows".into());
    }
    let args = format!(
        "advfirewall firewall delete rule name=\"{}\" protocol=TCP localport={port}",
        rule_name(port)
    );
    elevated(&args).await
}

/// Runs `netsh <args>` as administrator: Windows asks the person at the screen.
async fn elevated(args: &str) -> Result<(), String> {
    let script = format!(
        "try {{ $p = Start-Process -FilePath netsh -ArgumentList '{}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop; exit $p.ExitCode }} catch {{ exit 1223 }}",
        args.replace('\'', "''")
    );
    let status = tokio::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .map_err(|e| format!("powershell: {e}"))?;
    match status.code() {
        Some(0) => Ok(()),
        Some(1223) => Err("Windows' permission prompt was declined".into()),
        c => Err(format!("netsh ended with {}", c.unwrap_or(-1))),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn one_rule_per_port() {
        assert_eq!(super::rule_name(7878), "3DHeat session TCP 7878");
        assert_ne!(super::rule_name(7878), super::rule_name(7879));
    }
}
