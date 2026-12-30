//! A program's window brought to the front: "Open its own window" pressed a second time shows the window that is
//! open instead of saying "already open" (a report of 2026-12-23).

/// Brings the visible window of the program `pid` to the front; false when it has none (yet), or on other systems.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn bring(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow, SW_RESTORE};
    struct Find {
        pid: u32,
        found: HWND,
    }
    unsafe extern "system" fn step(h: HWND, p: LPARAM) -> i32 {
        // SAFETY: `p` is the `Find` of the call below, which lives until EnumWindows returns.
        let f = unsafe { &mut *(p as *mut Find) };
        let mut pid = 0u32;
        // SAFETY: a window handle the system just gave, and a place for its process id.
        unsafe { GetWindowThreadProcessId(h, &mut pid) };
        if pid == f.pid && unsafe { IsWindowVisible(h) } != 0 {
            f.found = h;
            return 0;
        }
        1
    }
    let mut f = Find { pid, found: std::ptr::null_mut() };
    // SAFETY: the callback and what it points at outlive the call.
    unsafe { EnumWindows(Some(step), &mut f as *mut Find as LPARAM) };
    if f.found.is_null() {
        return false;
    }
    // SAFETY: a window handle; one closed meanwhile only makes the calls fail.
    unsafe {
        if IsIconic(f.found) != 0 {
            ShowWindow(f.found, SW_RESTORE);
        }
        SetForegroundWindow(f.found);
    }
    true
}

#[cfg(not(windows))]
pub fn bring(_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_program_without_a_window_has_none_to_show() {
        assert!(!super::bring(u32::MAX));
    }
}
