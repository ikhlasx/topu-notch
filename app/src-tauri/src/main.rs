#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agents;
mod approve;
mod media;
mod net;
mod plan;
mod sys;
mod voice;

use base64::Engine;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, ShortcutState};

struct Tray {
    minimal: CheckMenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
}

fn state_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("topu.json"))
}

#[tauri::command]
fn load_state(app: AppHandle) -> Result<Option<String>, String> {
    match fs::read_to_string(state_file(&app)?) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn save_state(app: AppHandle, json: String) -> Result<(), String> {
    // Write beside, then swap, so a crash can't leave half a file.
    let path = state_file(&app)?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, json).and_then(|_| fs::rename(&tmp, &path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_hit(x: f64, y: f64, w: f64, h: f64) {
    *sys::HIT.lock().unwrap() = [x, y, w, h];
}

#[tauri::command]
fn sync_settings(app: AppHandle, win: WebviewWindow, minimal: bool, offset: f64) {
    *sys::OFFSET.lock().unwrap() = offset;
    sys::place(&win);
    let _ = app.state::<Tray>().minimal.set_checked(minimal);
}

#[tauri::command]
fn autostart_get(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn autostart_set(app: AppHandle, on: bool) -> Result<bool, String> {
    let a = app.autolaunch();
    let r = if on { a.enable() } else { a.disable() };
    let now = a.is_enabled().unwrap_or(false);
    let _ = app.state::<Tray>().autostart.set_checked(now);
    if now == on { Ok(now) } else { Err(r.err().map(|e| e.to_string()).unwrap_or("Windows refused the change.".into())) }
}

#[derive(Serialize)]
struct ShelfItem {
    path: String,
    name: String,
    exists: bool,
    dir: bool,
    size: u64,
    thumb: Option<String>,
}

#[tauri::command(async)]
fn shelf_info(paths: Vec<String>) -> Vec<ShelfItem> {
    paths
        .into_iter()
        .map(|path| {
            let p = Path::new(&path);
            let meta = fs::metadata(p).ok();
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let mime = match p.extension().unwrap_or_default().to_string_lossy().to_lowercase().as_str() {
                "png" => Some("png"),
                "jpg" | "jpeg" => Some("jpeg"),
                "gif" => Some("gif"),
                "webp" => Some("webp"),
                _ => None,
            };
            let thumb = mime
                .filter(|_| size > 0 && size < 4_000_000)
                .and_then(|m| Some(format!("data:image/{m};base64,{}", base64::engine::general_purpose::STANDARD.encode(fs::read(p).ok()?))));
            ShelfItem {
                name: p.file_name().unwrap_or(p.as_os_str()).to_string_lossy().into_owned(),
                exists: meta.is_some(),
                dir: meta.is_some_and(|m| m.is_dir()),
                size,
                thumb,
                path,
            }
        })
        .collect()
}

fn explorer(arg: &std::ffi::OsStr) -> Result<(), String> {
    std::process::Command::new("explorer.exe").arg(arg).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn shelf_open(path: String) -> Result<(), String> {
    // Must be a real file: explorer.exe also accepts URLs and shell: verbs.
    let p = Path::new(&path);
    if !p.is_absolute() || !p.exists() {
        return Err("That file has moved or been deleted.".into());
    }
    explorer(p.as_os_str())
}

/// Must run on the main thread: it blocks in the OLE drag loop until the drop.
#[tauri::command]
fn shelf_drag(app: AppHandle, win: WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let files: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).filter(|p| p.exists()).collect();
    if files.is_empty() {
        return Err("That file has moved or been deleted.".into());
    }
    app.run_on_main_thread(move || {
        let icon = drag::Image::Raw(include_bytes!("../icons/32x32.png").to_vec());
        let _ = drag::start_drag(&win, drag::DragItem::Files(files), icon, |_, _| {}, Default::default());
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_tool(tool: String) -> Result<(), String> {
    let id = match tool.as_str() {
        "claude" => "Claude_pzs8sxrjxfjjc!Claude",
        "chatgpt" => "OpenAI.Codex_2p2nqsd0c76g0!App",
        "antigravity" => "Google.AntigravityIDE",
        _ => return Err("Unknown tool".into()),
    };
    explorer(format!("shell:AppsFolder\\{id}").as_ref())
}

/// The page calls this once its listeners are attached, so no first event is lost.
#[tauri::command]
fn ready(app: AppHandle) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        sys::track_pointer(app.clone());
        media::watch(app.clone());
        approve::serve(app.clone());
        if let Ok(home) = app.path().home_dir() {
            agents::watch(app, home);
        }
    });
}

fn show(app: &AppHandle, page: &str) {
    sys::HIDDEN.store(false, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
    let _ = app.emit("open", page);
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some(approve::FLAG) {
        return approve::hook();
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app, "home")))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, key, e| {
                    if e.state() == ShortcutState::Pressed {
                        show(app, if key.key == Code::KeyV { "talk" } else { "ask" });
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            ready, load_state, save_state, set_hit, sync_settings, autostart_get, autostart_set,
            shelf_info, shelf_open, shelf_drag, open_tool,
            sys::battery, media::media_cmd,
            net::ai_key_set, net::ai_key_present, net::ai_models, net::ai_chat, net::ai_stop, net::lyrics, net::find_city,
            approve::approval_answer, approve::approvals_on, approve::approvals_set,
            plan::plan_tools, plan::plan_models, plan::plan_chat, voice::voice_ready, voice::voice_download, voice::voice_listen, voice::voice_stop
        ])
        .setup(|app| {
            let h = app.handle();
            // Another app may own the shortcut; the notch still works without it.
            for key in ["Alt+Shift+Space", "Alt+Shift+V"] {
                if let Err(e) = app.global_shortcut().register(key) {
                    eprintln!("{key} unavailable: {e}");
                }
            }
            let auto = CheckMenuItem::with_id(h, "auto", "Start with Windows", true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
            let minimal = CheckMenuItem::with_id(h, "minimal", "Minimal notch", true, false, None::<&str>)?;
            let menu = Menu::with_items(
                h,
                &[
                    &MenuItem::with_id(h, "toggle", "Show / hide notch", true, None::<&str>)?,
                    &MenuItem::with_id(h, "ask", "Ask AI\tAlt+Shift+Space", true, None::<&str>)?,
                    &MenuItem::with_id(h, "talk", "Talk to AI\tAlt+Shift+V", true, None::<&str>)?,
                    &MenuItem::with_id(h, "settings", "Settings", true, None::<&str>)?,
                    &PredefinedMenuItem::separator(h)?,
                    &auto,
                    &minimal,
                    &PredefinedMenuItem::separator(h)?,
                    &MenuItem::with_id(h, "quit", "Exit", true, None::<&str>)?,
                ],
            )?;
            app.manage(Tray { minimal, autostart: auto });
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().expect("bundled icon").clone())
                .tooltip("Topu")
                .menu(&menu)
                .on_menu_event(|app, e| match e.id().as_ref() {
                    "toggle" => {
                        sys::HIDDEN.fetch_xor(true, Ordering::Relaxed);
                    }
                    "ask" => show(app, "ask"),
                    "talk" => show(app, "talk"),
                    "settings" => show(app, "settings"),
                    "auto" => {
                        let on = app.autolaunch().is_enabled().unwrap_or(false);
                        let _ = autostart_set(app.clone(), !on);
                        let _ = app.emit("autostart", ());
                    }
                    "minimal" => {
                        let on = app.state::<Tray>().minimal.is_checked().unwrap_or(false);
                        let _ = app.emit("minimal", on);
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Topu failed to start");
}
