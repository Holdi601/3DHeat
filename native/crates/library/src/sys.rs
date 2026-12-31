//! What the system says about a file, a disk and the programs running: whether
//! somebody still writes a file, whether a folder is on the network, the free
//! space, whether a game runs, and the way into the recycle bin (the trash).

use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Context, Result};

/// The programs running, by their exe paths only (the extractors manager's own reader, one source).
#[path = "../../extractors/src/procs.rs"]
mod procs;

/// Where the disk of a folder stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Disk {
    /// Built into this computer.
    Fixed,
    /// A stick, a card, a disc: it may have no recycle bin.
    Removable,
    /// Another computer's, a NAS.
    Network,
    Unknown,
}

/// The nearest folder of a path that is there.
fn there(p: &Path) -> PathBuf {
    p.ancestors().find(|a| a.exists()).map(Path::to_path_buf).unwrap_or_else(|| p.to_path_buf())
}

/// Free bytes where `p` is, or would be made.
pub fn free_bytes(p: &Path) -> Option<u64> {
    if in_test("HEAT3D_TEST_FULL", p) {
        return Some(0);
    }
    fs4::available_space(there(p)).ok()
}

/// The size of the disk where `p` is, or would be made.
pub fn total_bytes(p: &Path) -> Option<u64> {
    fs4::total_space(there(p)).ok()
}

/// A test's folder that stands for a full disk, or for a network share.
fn in_test(var: &str, p: &Path) -> bool {
    std::env::var_os(var).is_some_and(|d| p.starts_with(&d) || crate::normal_path(p).starts_with(crate::normal_path(Path::new(&d))))
}

/// Where the disk of a path stands.
pub fn disk(p: &Path) -> Disk {
    if in_test("HEAT3D_TEST_NETWORK", p) {
        return Disk::Network;
    }
    disk_of(p)
}

/// A program of a game runs: one from a Steam library, from a folder the user showed, or named by a plugin.
pub fn a_game_runs(data_dir: &Path) -> bool {
    // A test says it, so it does not depend on what runs beside it.
    if let Some(v) = std::env::var_os("HEAT3D_GAME_RUNS") {
        return v == "1";
    }
    let names: Vec<String> = heat3d_plugins::effective(data_dir).iter().flat_map(|m| m.detect.processes.clone()).map(|p| p.to_lowercase()).collect();
    let given = heat3d_plugins::Env::current(Some(data_dir)).given;
    procs::exe_paths().iter().any(|e| {
        let s = e.to_string_lossy().replace('\\', "/").to_lowercase();
        let name = s.rsplit('/').next().unwrap_or_default();
        // Steam's own helpers and its tools beside the games are no game.
        let steam = s.contains("/steamapps/common/") && !["steamvr", "steamworks", "wallpaper_engine", "proton", "steamlinuxruntime"].iter().any(|t| s.contains(&format!("/common/{t}")));
        steam || names.iter().any(|n| n == name) || given.iter().any(|(_, g)| e.starts_with(g))
    })
}

#[cfg(windows)]
fn wide(p: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    p.as_os_str().encode_wide().chain([0]).collect()
}

/// The volume a path is on: `C:\`, `\\nas\share\`.
#[cfg(windows)]
fn volume(p: &Path) -> Option<Vec<u16>> {
    use windows_sys::Win32::Storage::FileSystem::GetVolumePathNameW;
    let mut b = vec![0u16; 1024];
    let w = wide(&there(p));
    // SAFETY: `w` ends in 0 and `b` holds as many units as said.
    (unsafe { GetVolumePathNameW(w.as_ptr(), b.as_mut_ptr(), b.len() as u32) } != 0).then(|| {
        let n = b.iter().position(|c| *c == 0).unwrap_or(0);
        b.truncate(n + 1);
        b
    })
}

#[cfg(windows)]
fn disk_of(p: &Path) -> Disk {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let s = p.to_string_lossy().replace('/', "\\");
    if (s.starts_with(r"\\") && !s.starts_with(r"\\?\") && !s.starts_with(r"\\.\")) || s.starts_with(r"\\?\UNC\") {
        return Disk::Network;
    }
    let Some(v) = volume(p) else { return Disk::Unknown };
    if v.starts_with(&[92, 92]) && !v.starts_with(&[92, 92, 63, 92]) {
        return Disk::Network;
    }
    // SAFETY: a string ending in 0.
    match unsafe { GetDriveTypeW(v.as_ptr()) } {
        2 | 5 => Disk::Removable,
        3 | 6 => Disk::Fixed,
        4 => Disk::Network,
        _ => Disk::Unknown,
    }
}

/// The mount a path is on: its folder and its file system.
#[cfg(not(windows))]
fn mount(p: &Path) -> Option<(PathBuf, String)> {
    let p = std::fs::canonicalize(there(p)).ok()?;
    let text = std::fs::read_to_string("/proc/self/mounts").ok()?;
    text.lines()
        .filter_map(|l| {
            let mut f = l.split(' ');
            let (_, at, kind) = (f.next()?, f.next()?, f.next()?);
            let at = PathBuf::from(at.replace("\\040", " "));
            p.starts_with(&at).then(|| (at, kind.to_owned()))
        })
        .max_by_key(|(at, _)| at.as_os_str().len())
}

#[cfg(not(windows))]
fn disk_of(p: &Path) -> Disk {
    match mount(p) {
        Some((_, k)) if ["nfs", "cifs", "smb", "sshfs", "fuse.rclone", "davfs", "9p", "ceph", "gluster", "afs"].iter().any(|n| k.contains(n)) => Disk::Network,
        Some((at, _)) if at.starts_with("/media") || at.starts_with("/run/media") => Disk::Removable,
        Some(_) => Disk::Fixed,
        None => Disk::Unknown,
    }
}

/// Whether two paths are on one disk, so a move between them is a renaming.
pub fn same_disk(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        volume(a).is_some_and(|v| Some(v) == volume(b))
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        let dev = |p: &Path| std::fs::metadata(there(p)).ok().map(|m| m.dev());
        dev(a).is_some_and(|d| Some(d) == dev(b))
    }
}

/// The disk the system itself is on.
pub fn system_disk(p: &Path) -> bool {
    #[cfg(windows)]
    {
        let sys = std::env::var_os("SystemDrive").map(|d| d.to_string_lossy().to_lowercase()).unwrap_or_else(|| "c:".into());
        volume(p).is_some_and(|v| String::from_utf16_lossy(&v).to_lowercase().starts_with(&sys))
    }
    #[cfg(not(windows))]
    {
        mount(p).is_some_and(|(at, _)| at == Path::new("/"))
    }
}

/// Whether some program has the file open for writing.
#[cfg(windows)]
pub fn being_written(p: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    // Opened for reading with others allowed to read only: refused while anyone holds it for writing.
    match std::fs::OpenOptions::new().read(true).share_mode(1).open(p) {
        Ok(_) => false,
        Err(e) => e.raw_os_error() == Some(32) || e.raw_os_error() == Some(33),
    }
}

#[cfg(not(windows))]
pub fn being_written(p: &Path) -> bool {
    let Ok(p) = std::fs::canonicalize(p) else { return false };
    let Ok(dir) = std::fs::read_dir("/proc") else { return false };
    for d in dir.flatten() {
        let Ok(fds) = std::fs::read_dir(d.path().join("fd")) else { continue };
        for f in fds.flatten() {
            if std::fs::read_link(f.path()).is_ok_and(|t| t == p) {
                let info = std::fs::read_to_string(d.path().join("fdinfo").join(f.file_name())).unwrap_or_default();
                let flags = info.lines().find_map(|l| l.strip_prefix("flags:")).and_then(|v| u32::from_str_radix(v.trim(), 8).ok()).unwrap_or(0);
                if flags & 3 != 0 {
                    return true;
                }
            }
        }
    }
    false
}

/// Why a file cannot go to the recycle bin (and so is not deleted at all); None when it can.
pub fn no_bin(p: &Path) -> Option<&'static str> {
    match disk(p) {
        Disk::Network => return Some("network"),
        Disk::Fixed => {}
        _ => return Some("noBin"),
    }
    #[cfg(windows)]
    {
        let size = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        if !bin_takes(p, size) {
            return Some("binSmall");
        }
    }
    #[cfg(not(windows))]
    if trash_dir(p).is_none() {
        return Some("noBin");
    }
    None
}

/// Whether the recycle bin of the file's disk is on and has room for a file of this size: Windows deletes
/// for good, without a word, what its bin does not take.
#[cfg(windows)]
fn bin_takes(p: &Path, size: u64) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetVolumeNameForVolumeMountPointW;
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD};
    let word = |hive, key: &str, name: &str| -> Option<u32> {
        let (k, n) = (wide(Path::new(key)), wide(Path::new(name)));
        let (mut v, mut len) = (0u32, 4u32);
        // SAFETY: strings end in 0; `v` holds the 4 bytes `len` says.
        (unsafe { RegGetValueW(hive, k.as_ptr(), n.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), (&mut v as *mut u32).cast(), &mut len) } == 0).then_some(v)
    };
    let policy = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer";
    if word(HKEY_CURRENT_USER, policy, "NoRecycleFiles") == Some(1) || word(HKEY_LOCAL_MACHINE, policy, "NoRecycleFiles") == Some(1) {
        return false;
    }
    let Some(v) = volume(p) else { return false };
    let mut b = [0u16; 64];
    // SAFETY: `v` ends in 0 and `b` holds as many units as said.
    if unsafe { GetVolumeNameForVolumeMountPointW(v.as_ptr(), b.as_mut_ptr(), b.len() as u32) } == 0 {
        return false;
    }
    let name = String::from_utf16_lossy(&b);
    let Some(guid) = name.find('{').and_then(|a| name.find('}').map(|z| name[a..=z].to_owned())) else { return false };
    let key = format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{guid}");
    if word(HKEY_CURRENT_USER, &key, "NukeOnDelete") == Some(1) {
        return false;
    }
    // Megabytes; a disk whose bin was never set up has the default, a twentieth of the disk or more.
    match word(HKEY_CURRENT_USER, &key, "MaxCapacity") {
        Some(mb) => size < (mb as u64) << 20,
        None => fs4::total_space(there(p)).is_ok_and(|t| size < t / 25),
    }
}

/// Puts a file into the recycle bin (the trash). It fails, and the file stays, where there is none for it.
pub fn trash(p: &Path) -> Result<()> {
    if let Some(why) = no_bin(p) {
        bail!("not deleted: {why}");
    }
    // A test on a machine whose bin must stay as it is.
    if let Some(d) = std::env::var_os("HEAT3D_TEST_TRASH") {
        std::fs::create_dir_all(&d)?;
        return Ok(std::fs::rename(p, PathBuf::from(d).join(p.file_name().unwrap_or_default()))?);
    }
    bin(p).with_context(|| format!("moving {} to the recycle bin", p.display()))?;
    if p.exists() {
        bail!("the recycle bin did not take {}", p.display());
    }
    Ok(())
}

#[cfg(windows)]
fn bin(p: &Path) -> Result<()> {
    use windows_sys::Win32::UI::Shell::{SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE, SHFILEOPSTRUCTW};
    // Absolute, and a list that ends in two zeros.
    let mut from = wide(&crate::normal_path(p));
    from.push(0);
    // SAFETY: all fields zero is this structure's "nothing given".
    let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
    op.wFunc = FO_DELETE;
    op.pFrom = from.as_ptr();
    op.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16;
    // SAFETY: `op` and the list it points at live through the call.
    let r = unsafe { SHFileOperationW(&mut op) };
    if r != 0 || op.fAnyOperationsAborted != 0 {
        return Err(anyhow!("the system refused it (code {r})"));
    }
    Ok(())
}

/// The trash of the file's own disk (the freedesktop.org rule): the user's, else the disk's `.Trash-<uid>`.
#[cfg(not(windows))]
fn trash_dir(p: &Path) -> Option<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    let md = std::fs::metadata(there(p)).ok()?;
    let home = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))?;
    if std::fs::metadata(there(&home)).ok()?.dev() == md.dev() {
        return Some(home.join("Trash"));
    }
    let uid = std::fs::metadata(std::env::var_os("HOME")?).ok()?.uid();
    Some(mount(p)?.0.join(format!(".Trash-{uid}")))
}

#[cfg(not(windows))]
fn bin(p: &Path) -> Result<()> {
    let dir = trash_dir(p).ok_or_else(|| anyhow!("no trash for this disk"))?;
    let (files, info) = (dir.join("files"), dir.join("info"));
    std::fs::create_dir_all(&files)?;
    std::fs::create_dir_all(&info)?;
    let p = std::fs::canonicalize(p)?;
    let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let enc: String = p.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    for k in 1..10_000 {
        let n = if k == 1 { name.clone() } else { format!("{name}.{k}") };
        // The info file first: its making claims the name.
        let i = info.join(format!("{n}.trashinfo"));
        let Ok(mut f) = std::fs::OpenOptions::new().write(true).create_new(true).open(&i) else { continue };
        use std::io::Write;
        write!(f, "[Trash Info]\nPath={enc}\nDeletionDate={}\n", crate::intake::iso(crate::db::now_ms()).trim_end_matches('Z'))?;
        if let Err(e) = std::fs::rename(&p, files.join(&n)) {
            let _ = std::fs::remove_file(&i);
            return Err(e.into());
        }
        return Ok(());
    }
    Err(anyhow!("the trash is full of files of this name"))
}

/// Whether `b` is a second file with the bytes of `a`: only then may one of them go. Two spellings of one path, or a link
/// and what it points at, are one file. (Hard links are two names; the bytes stay until the last one goes.)
pub fn second_file(a: &Path, b: &Path) -> Result<bool> {
    let (x, y) = (std::fs::canonicalize(a)?, std::fs::canonicalize(b)?);
    Ok(x != y && x.is_file() && y.is_file() && x.metadata()?.len() == y.metadata()?.len() && crate::meta::full_hash(&x)? == crate::meta::full_hash(&y)?)
}

/// Moves a file to `dest` (never over another file): renamed on the same disk, else copied, compared byte for
/// byte by hash and only then taken away.
pub fn move_file(src: &Path, dest: &Path) -> Result<()> {
    if dest.exists() {
        bail!("{} is there already", dest.display());
    }
    if let Some(d) = dest.parent() {
        std::fs::create_dir_all(d)?;
    }
    if std::fs::rename(src, dest).is_ok() {
        return Ok(());
    }
    copy_checked(src, dest)?;
    std::fs::remove_file(src).with_context(|| format!("copied to {}, but the original cannot be taken away", dest.display()))
}

/// Copies under a name no scan takes up, on the disk before it gets its own, and compared with the source.
pub fn copy_checked(src: &Path, dest: &Path) -> Result<()> {
    let part = dest.with_file_name(format!("{}.part", dest.file_name().unwrap_or_default().to_string_lossy()));
    let done = (|| -> Result<()> {
        let mtime = std::fs::metadata(src)?.modified()?;
        std::fs::copy(src, &part)?;
        let f = std::fs::OpenOptions::new().read(true).write(true).open(&part)?;
        f.set_modified(mtime)?;
        f.sync_all()?;
        drop(f);
        if crate::meta::full_hash(src)? != crate::meta::full_hash(&part)? {
            bail!("the copy is not the same as the file");
        }
        Ok(std::fs::rename(&part, dest)?)
    })();
    if done.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    done.with_context(|| format!("writing {}", dest.display()))
}

/// Does `f` again for up to two seconds while Windows says "Access is denied" or that the folder is gone: a virus
/// scanner, an indexer or another program with the same library holds a fresh file or folder for a moment, and a
/// folder being deleted refuses everything until the last one lets it go.
pub fn patiently<T>(mut f: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    use std::io::ErrorKind;
    let until = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let mut wait = 5;
    loop {
        match f() {
            // 32: another program has it open.
            Err(e) if (matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::NotFound) || (cfg!(windows) && e.raw_os_error() == Some(32))) && std::time::Instant::now() < until => {
                std::thread::sleep(std::time::Duration::from_millis(wait));
                wait = (wait * 2).min(100);
            }
            r => return r,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_held_for_a_moment_is_tried_again() {
        let denied = || std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let mut n = 0;
        let r = patiently(|| {
            n += 1;
            if n < 4 { Err(denied()) } else { Ok(n) }
        });
        assert_eq!(r.unwrap(), 4);
        // Anything else at once, and a real refusal in the end.
        let mut n = 0;
        assert!(patiently(|| -> std::io::Result<()> { n += 1; Err(std::io::ErrorKind::AlreadyExists.into()) }).is_err());
        assert_eq!(n, 1);
        assert_eq!(patiently(|| -> std::io::Result<()> { Err(denied()) }).unwrap_err().kind(), std::io::ErrorKind::PermissionDenied);
    }

    #[test]
    fn a_file_held_for_writing_is_seen() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("a.dem");
        let f = std::fs::File::create(&p).unwrap();
        assert!(being_written(&p));
        drop(f);
        assert!(!being_written(&p));
        // Reading it is no writing.
        let _r = std::fs::File::open(&p).unwrap();
        assert!(!being_written(&p));
    }

    #[test]
    fn shares_are_no_place_to_delete() {
        if cfg!(windows) {
            assert_eq!(disk(Path::new(r"\\nas\replays\x.dem")), Disk::Network);
            assert_eq!(no_bin(Path::new(r"\\nas\replays\x.dem")), Some("network"));
        }
        let t = tempfile::tempdir().unwrap();
        assert_ne!(disk(t.path()), Disk::Network);
        assert!(free_bytes(&t.path().join("not").join("there")).unwrap() > 0);
    }

    #[test]
    fn a_move_never_writes_over() {
        let t = tempfile::tempdir().unwrap();
        let (a, b) = (t.path().join("a"), t.path().join("sub").join("b"));
        std::fs::write(&a, b"one").unwrap();
        move_file(&a, &b).unwrap();
        std::fs::write(&a, b"two").unwrap();
        assert!(move_file(&a, &b).is_err());
        assert_eq!((std::fs::read(&a).unwrap(), std::fs::read(&b).unwrap()), (b"two".to_vec(), b"one".to_vec()));
        copy_checked(&a, &t.path().join("c")).unwrap();
        assert!(!t.path().join("c.part").exists());
    }
}
