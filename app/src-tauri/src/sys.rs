//! Window placement, pointer tracking, battery and process helpers.
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};
use windows::Win32::Foundation::{CloseHandle, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowRect,
};

/// The visible notch, in CSS pixels relative to the window. Everything outside it is click-through.
pub static HIT: Mutex<[f64; 4]> = Mutex::new([0.0; 4]);
/// Horizontal placement, -1 (left) .. 0 (centre) .. 1 (right).
pub static OFFSET: Mutex<f64> = Mutex::new(0.0);
/// Hidden from the tray menu.
pub static HIDDEN: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone)]
struct Hover {
    inside: bool,
    /// The left button was already down on entry: a drag is passing over, not a hover.
    dragging: bool,
}

pub fn place(win: &WebviewWindow) {
    let (Ok(Some(mon)), Ok(size)) = (win.primary_monitor(), win.outer_size()) else { return };
    let off = OFFSET.lock().unwrap().clamp(-1.0, 1.0);
    let free = (mon.size().width as f64 - size.width as f64).max(0.0) / 2.0;
    let x = mon.position().x + (free + free * off).round() as i32;
    let target = PhysicalPosition::new(x, mon.position().y);
    if win.outer_position().ok() != Some(target) {
        let _ = win.set_position(target);
    }
}

/// True when another app covers the whole primary monitor (video, game, slideshow).
fn fullscreen_app(own: isize) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_invalid() || fg.0 as isize == own {
            return false;
        }
        let mut name = [0u16; 64];
        let n = GetClassNameW(fg, &mut name) as usize;
        let class = String::from_utf16_lossy(&name[..n]);
        // The desktop itself is a full-screen window.
        if matches!(class.as_str(), "Progman" | "WorkerW" | "XamlExplorerHostIslandWindow") {
            return false;
        }
        let mut r = RECT::default();
        let mut mi = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        if GetWindowRect(fg, &mut r).is_err() || !GetMonitorInfoW(mon, &mut mi).as_bool() {
            return false;
        }
        let m = mi.rcMonitor;
        // dwFlags & 1 = primary monitor. A maximised window overshoots by its border, so require
        // an exact match; auto-hidden taskbars still leave maximised windows overshooting.
        mi.dwFlags & 1 == 1 && r == m
    }
}

pub fn track_pointer(app: AppHandle) {
    std::thread::spawn(move || {
        let Some(win) = app.get_webview_window("main") else { return };
        let own = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let mut was = Hover { inside: true, dragging: true }; // forces a first update
        let mut shown = false;
        let mut slow = Instant::now() - Duration::from_secs(5);
        loop {
            std::thread::sleep(Duration::from_millis(40));
            if slow.elapsed() > Duration::from_millis(1000) {
                slow = Instant::now();
                let want = !HIDDEN.load(Ordering::Relaxed) && !fullscreen_app(own);
                if want != shown {
                    let _ = if want { win.show() } else { win.hide() };
                    shown = want;
                }
                if want {
                    place(&win);
                    let _ = win.set_always_on_top(true);
                }
            }
            if !shown {
                continue;
            }
            let mut p = POINT::default();
            let (Ok(pos), Ok(scale)) = (win.inner_position(), win.scale_factor()) else { continue };
            if unsafe { GetCursorPos(&mut p) }.is_err() {
                continue;
            }
            let (x, y) = ((p.x - pos.x) as f64 / scale, (p.y - pos.y) as f64 / scale);
            let [hx, hy, hw, hh] = *HIT.lock().unwrap();
            let inside = x >= hx && x < hx + hw && y >= hy && y < hy + hh;
            let down = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16 & 0x8000 != 0;
            let dragging = inside && down && (was.dragging || !was.inside);
            if inside != was.inside || dragging != was.dragging {
                let _ = win.set_ignore_cursor_events(!inside);
                was = Hover { inside, dragging };
                let _ = app.emit("hover", was.clone());
            }
        }
    });
}

#[derive(Serialize)]
pub struct Battery {
    present: bool,
    percent: u8,
    charging: bool,
}

#[tauri::command]
pub fn battery() -> Battery {
    let mut s = SYSTEM_POWER_STATUS::default();
    let ok = unsafe { GetSystemPowerStatus(&mut s) }.is_ok();
    Battery {
        present: ok && s.BatteryFlag & 128 == 0 && s.BatteryLifePercent <= 100,
        percent: s.BatteryLifePercent.min(100),
        charging: s.ACLineStatus == 1,
    }
}

/// Running processes, pid -> lower-case exe name, without the ones Topu itself started for Ask.
pub fn processes() -> HashMap<u32, String> {
    let mut out = HashMap::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snap, &mut e).is_ok();
        while more {
            let end = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
            if e.th32ParentProcessID != std::process::id() {
                out.insert(e.th32ProcessID, String::from_utf16_lossy(&e.szExeFile[..end]).to_lowercase());
            }
            more = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    out
}
