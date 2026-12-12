//! This machine's own firewall, for Direct (router): on Windows a rule that
//! lets the server's port in, for this program only, added and removed with
//! the host's OK (Windows asks for an administrator's permission each time);
//! on Linux the command to run, when a firewall tool is there.
//!
//! And the video's faster way (UDP, `heat3d_video`): members' video comes over
//! UDP when it gets through, else over the session's TCP port. Its UDP ports
//! change with each stream, so that rule is for this program only, any UDP port
//! (as Windows' own "Allow" prompt makes it), added with the host's OK.

use std::path::Path;

/// The rule's name: one per port, so removing it removes only ours.
pub fn rule_name(port: u16) -> String {
    format!("3DHeat session TCP {port}")
}

/// The video's UDP rule (this program, inbound UDP, any port).
pub const VIDEO_UDP_RULE: &str = "3DHeat video UDP";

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

/// Whether the video's UDP rule is there (Windows).
pub async fn video_udp_present() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let out = tokio::process::Command::new("netsh")
        .args(["advfirewall", "firewall", "show", "rule"])
        .arg(format!("name={VIDEO_UDP_RULE}"))
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .await;
    matches!(out, Ok(o) if o.status.success())
}

/// Windows: adds the video's UDP rule (inbound UDP, this program only). Windows shows its
/// permission prompt; declining it is an error.
pub async fn add_video_udp(program: &Path) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("only on Windows".into());
    }
    let exe = program.to_string_lossy().replace('"', "");
    elevated(&video_udp_args(&exe)).await
}

fn video_udp_args(exe: &str) -> String {
    format!("advfirewall firewall add rule name=\"{VIDEO_UDP_RULE}\" dir=in action=allow protocol=UDP program=\"{exe}\" enable=yes")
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

    #[test]
    fn the_video_rule_is_udp_for_this_program_only() {
        let a = super::video_udp_args(r"C:\Program Files\3DHeat\3dheat.exe");
        assert!(a.contains("protocol=UDP") && a.contains("dir=in") && a.contains("action=allow"), "{a}");
        assert!(a.contains(r#"program="C:\Program Files\3DHeat\3dheat.exe""#), "{a}");
        assert!(!a.contains("localport"), "any UDP port: the streams' ports change");
    }

    /// The installers add the very rule the button adds (same name, same netsh
    /// words, the installed program) and remove only that program's rule.
    #[test]
    fn the_installers_add_the_buttons_video_rule() {
        let nsis = include_str!("../../app-tauri/installer/hooks.nsh");
        let add = super::video_udp_args(r"$INSTDIR\3dheat-app.exe");
        let del = r#"advfirewall firewall delete rule name="3DHeat video UDP" program="$INSTDIR\3dheat-app.exe""#;
        assert!(nsis.contains(&format!("ExecShellWait \"runas\" \"$SYSDIR\\netsh.exe\" '{add}' SW_HIDE")), "NSIS add");
        assert!(nsis.contains(&format!("ExecShellWait \"runas\" \"$SYSDIR\\netsh.exe\" '{del}' SW_HIDE")), "NSIS remove");
        assert!(nsis.contains(&format!("show rule name=\"{}\"", super::VIDEO_UDP_RULE)), "NSIS checks the rule first");
        // Added after install, removed at uninstall, and an update neither prompts nor removes it.
        let post = &nsis[nsis.find("!macro NSIS_HOOK_POSTINSTALL").unwrap()..];
        let post = &post[..post.find("!macroend").unwrap()];
        assert!(post.contains("add rule") && post.contains("${IfNot} ${Silent}") && post.contains("$UpdateMode <> 1"), "{post}");
        let un = &nsis[nsis.find("!macro NSIS_HOOK_POSTUNINSTALL").unwrap()..];
        let un = &un[..un.find("!macroend").unwrap()];
        assert!(un.contains("delete rule") && un.contains("$UpdateMode <> 1"), "{un}");

        let wix = include_str!("../../app-tauri/installer/requirements.wxs").replace("&quot;", "\"");
        let add = super::video_udp_args("[INSTALLDIR]3dheat-app.exe");
        assert!(wix.contains(&format!("Value=\"\"[System64Folder]netsh.exe\" {add}\"")), "WiX add");
        let del = r#"advfirewall firewall delete rule name="3DHeat video UDP" program="[INSTALLDIR]3dheat-app.exe""#;
        assert_eq!(wix.matches(&format!("Value=\"\"[System64Folder]netsh.exe\" {del}\"")).count(), 2, "WiX clean + remove");
        assert!(wix.contains(r#"<Custom Action="HeatVideoUdpRemove" Before="RemoveFiles"><![CDATA[REMOVE~="ALL" AND NOT UPGRADINGPRODUCTCODE]]>"#));
        assert!(wix.contains(r#"<Custom Action="HeatVideoUdpAdd" After="HeatVideoUdpClean"><![CDATA[NOT (REMOVE~="ALL")]]>"#));

        // The installed program is the app (the server runs inside it).
        let conf = include_str!("../../app-tauri/tauri.conf.json");
        assert!(conf.contains(r#""mainBinaryName": "3dheat-app""#));
        assert!(conf.contains(r#""installerHooks": "installer/hooks.nsh""#) && conf.contains("installer/requirements.wxs"));
    }
}
