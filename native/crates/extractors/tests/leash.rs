//! The extractor programs the app starts by itself: they end with the app, however it
//! ends, run at the lowest priority, keep still while the page plays a match or shares a
//! session, and look one at a time for a levels folder.

mod fake;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use heat3d_extractors::content_watch;
use heat3d_extractors::index::Index;
use heat3d_extractors::{leash, Config, Manager};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("heat3d-leash-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The ticking program's process id and count so far.
fn ticks(file: &Path) -> Option<(u32, u32)> {
    let t = std::fs::read_to_string(file).ok()?;
    let (a, b) = t.split_once(' ')?;
    Some((a.parse().ok()?, b.parse().ok()?))
}

async fn until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..200 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

/// Whether the ticking stands still for a second.
async fn stands(file: &Path) -> bool {
    tokio::time::sleep(Duration::from_millis(800)).await; // `hold` is asked twice a second
    let a = ticks(file);
    tokio::time::sleep(Duration::from_millis(1000)).await;
    a == ticks(file)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_program_ends_with_the_app_that_started_it() {
    if cfg!(target_os = "macos") {
        return;
    }
    let dir = scratch("ends");
    let file = dir.join("ticks");
    // The "app": a program that starts another on a leash, and is then ended the hard way.
    let mut app = std::process::Command::new(fake::fake_exe()).arg("leash").arg(&file).spawn().unwrap();
    until("the program to work", || ticks(&file).is_some_and(|t| t.1 > 3)).await;
    app.kill().unwrap();
    app.wait().unwrap();
    assert!(stands(&file).await, "the extractor went on without the app");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_look_given_up_ends_its_program() {
    let dir = scratch("dropped");
    let file = dir.join("ticks");
    let mut c = std::process::Command::new(fake::fake_exe());
    c.arg("tick").arg(&file);
    let r = leash::run(c, true, Duration::from_secs(2), 1024, || false).await;
    assert!(r.is_err(), "it was to take too long");
    assert!(stands(&file).await, "it went on after its time");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_look_runs_at_the_lowest_priority() {
    use windows_sys::Win32::System::Threading::{GetPriorityClass, OpenProcess, IDLE_PRIORITY_CLASS, PROCESS_QUERY_LIMITED_INFORMATION};
    let dir = scratch("low");
    let file = dir.join("ticks");
    let mut c = std::process::Command::new(fake::fake_exe());
    c.arg("tick").arg(&file);
    let run = tokio::spawn(leash::run(c, true, Duration::from_secs(60), 1024, || false));
    until("the program to work", || ticks(&file).is_some()).await;
    // SAFETY: a handle opened and checked here, for a program of this test.
    let class = unsafe {
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, ticks(&file).unwrap().0);
        assert!(!p.is_null());
        GetPriorityClass(p)
    };
    assert_eq!(class, IDLE_PRIORITY_CLASS);
    run.abort();
    let _ = run.await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// The extractors released until now ask for the background mode, which holds them to 32 MB.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_look_keeps_its_memory() {
    use windows_sys::Win32::System::Memory::GetProcessWorkingSetSizeEx;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    let dir = scratch("memory");
    let file = dir.join("ticks");
    let mut c = std::process::Command::new(fake::fake_exe());
    c.arg("tick").arg(&file).arg("background");
    let run = tokio::spawn(leash::run(c, true, Duration::from_secs(60), 1024, || false));
    until("the program to work", || ticks(&file).is_some()).await;
    tokio::time::sleep(Duration::from_millis(1200)).await; // looked at twice a second
    // SAFETY: a handle opened and checked here, for a program of this test, with room for each answer.
    let flags = unsafe {
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, ticks(&file).unwrap().0);
        assert!(!p.is_null());
        let (mut min, mut max, mut flags) = (0, 0, 0);
        assert_ne!(GetProcessWorkingSetSizeEx(p, &mut min, &mut max, &mut flags), 0);
        flags
    };
    assert_eq!(flags & 4, 0, "still held to its 32 MB");
    run.abort();
    let _ = run.await;
    let _ = std::fs::remove_dir_all(&dir);
}

fn manager(api: &str, data: PathBuf, levels: PathBuf) -> Arc<Manager> {
    Arc::new(
        Manager::new(Config {
            data,
            levels,
            index: Index::parse(&fake::index(&["heat3d-new"])).unwrap(),
            api: api.into(),
            platform: fake::PLATFORM.into(),
            cache_for: Duration::from_secs(3600),
            check_timeout: Duration::from_secs(60),
            status_timeout: Duration::from_secs(60),
            app: "1.0.0".into(),
        })
        .unwrap(),
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn the_look_keeps_still_while_a_match_plays_and_runs_once_for_a_levels_folder() {
    let dir = scratch("still");
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-new".into(), fake::release("heat3d-new", "2.0.0", &fake::fake_exe()));
    let api = format!("http://{}", fake::serve(releases.clone()).await);
    let levels = dir.join("levels");
    std::fs::create_dir_all(&levels).unwrap();
    std::fs::create_dir_all(dir.join("fake-game")).unwrap();
    std::fs::write(levels.join(".fake-install.txt"), "m1\n").unwrap();
    // Two apps, each with a data folder of its own, over the same levels.
    let (a, b) = (manager(&api, dir.join("a"), levels.clone()), manager(&api, dir.join("b"), levels.clone()));
    a.install_now("heat3d-new").await.unwrap();
    b.install_now("heat3d-new").await.unwrap();
    std::fs::write(levels.join(".fake-slow.txt"), "40").unwrap();
    let file = levels.join(".fake-ticks");

    // Playing already: nothing is started.
    content_watch::keep_still(&a, Some(content_watch::Quiet::Playing));
    assert!(content_watch::look_as_scheduled(&a, "heat3d-new").await);
    assert_eq!(ticks(&file), None, "started while a match played");
    content_watch::keep_still(&a, None);

    let look = tokio::spawn({
        let a = a.clone();
        async move { content_watch::look_as_scheduled(&a, "heat3d-new").await }
    });
    until("the look to work", || ticks(&file).is_some_and(|t| t.1 > 2)).await;
    let first = ticks(&file).unwrap().0;
    let s = content_watch::state(&a);
    assert_eq!((s["checking"].as_bool(), s["paused"].as_str()), (Some(true), None), "{s}");

    // The other app: one look at a time.
    assert!(content_watch::look_as_scheduled(&b, "heat3d-new").await);
    assert_eq!(ticks(&file).unwrap().0, first, "a second look ran beside the first");

    // Others join the session: held still, and it says so; then it goes on to its end.
    content_watch::keep_still(&a, Some(content_watch::Quiet::Session));
    assert!(stands(&file).await, "it went on while the session was shared");
    assert_eq!(content_watch::state(&a)["paused"], "session");
    assert!(!levels.join("fakegame").join("m1.glb").exists());
    content_watch::keep_still(&a, None);
    look.await.unwrap();
    assert_eq!(ticks(&file).unwrap(), (first, 40), "nothing of its work was lost");
    assert!(levels.join("fakegame").join("m1.glb").is_file());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_map_cut_off_in_the_middle_is_extracted_again() {
    let dir = scratch("cut");
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-new".into(), fake::release("heat3d-new", "2.0.0", &fake::fake_exe()));
    let api = format!("http://{}", fake::serve(releases.clone()).await);
    let levels = dir.join("levels");
    std::fs::create_dir_all(&levels).unwrap();
    std::fs::create_dir_all(dir.join("fake-game")).unwrap();
    std::fs::write(levels.join(".fake-install.txt"), "m1\nm2\n").unwrap();
    std::fs::write(levels.join(".fake-slow-extract.txt"), "600").unwrap();
    let m = manager(&api, dir.join("a"), levels.clone());
    m.install_now("heat3d-new").await.unwrap();
    let file = levels.join(".fake-ticks");
    let look = tokio::spawn({
        let m = m.clone();
        async move { content_watch::look_as_scheduled(&m, "heat3d-new").await }
    });
    until("the extract to begin", || ticks(&file).is_some()).await;
    look.abort(); // the app ends
    let _ = look.await;
    assert!(stands(&file).await, "the extract went on without the app");
    let glb = levels.join("fakegame").join("m1.glb");
    assert_eq!(std::fs::read(&glb).unwrap(), b"half");

    std::fs::remove_file(levels.join(".fake-slow-extract.txt")).unwrap();
    let m = manager(&api, dir.join("a"), levels.clone());
    assert!(content_watch::look_as_scheduled(&m, "heat3d-new").await);
    assert_eq!(std::fs::read(&glb).unwrap(), b"glTF", "the half map stayed");
    assert!(levels.join("fakegame").join("m2.glb").is_file(), "the maps after it");
    assert!(!levels.join(".heat3d-status").join("heat3d-new.adding").exists());
    let _ = std::fs::remove_dir_all(&dir);
}
