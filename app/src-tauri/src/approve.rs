//! Answer Claude Code's permission requests from the notch.
//!
//! Claude Code runs `topu.exe --claude-hook` when it is about to ask for permission. That short-lived
//! process hands the request to the running Topu over a named pipe and prints the person's decision.
//! Every failure, timeout or doubt prints nothing, and then Claude Code asks in its own window as usual.
//! Nothing is ever allowed without a click.
use crate::sys;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::oneshot;

pub const FLAG: &str = "--claude-hook";
const MAX: u64 = 2_000_000;
/// Claude Code gives up a little later (`timeout` in the hook entry), so Topu always lets go first.
const WAIT: Duration = Duration::from_secs(570);
const HOOK_TIMEOUT: u64 = 600;

static NEXT: AtomicU64 = AtomicU64::new(1);
static WAITING: Mutex<Option<HashMap<u64, oneshot::Sender<bool>>>> = Mutex::new(None);

/// Tied to this very program file, so a second copy of Topu never answers for the first.
fn pipe_name() -> String {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (exe, std::env::var("USERNAME").unwrap_or_default()).hash(&mut h);
    format!(r"\\.\pipe\topu-approve-{:016x}", h.finish())
}

/// These need an answer or a review, not a yes or no: leave them to Claude's own window.
fn answerable(tool: &str) -> bool {
    !tool.is_empty() && !matches!(tool, "AskUserQuestion" | "ExitPlanMode")
}

/// The `--claude-hook` process. Prints a decision, or nothing.
pub fn hook() {
    let mut raw = String::new();
    if std::io::stdin().take(MAX).read_to_string(&mut raw).is_err() {
        return;
    }
    let Ok(v) = serde_json::from_str::<Value>(&raw) else { return };
    if v["hook_event_name"] != "PermissionRequest" || !answerable(v["tool_name"].as_str().unwrap_or("")) {
        return;
    }
    let ask = json!({ "session": v["session_id"], "cwd": v["cwd"], "tool": v["tool_name"], "input": v["tool_input"] });
    let mut pipe = None;
    for _ in 0..10 {
        match std::fs::OpenOptions::new().read(true).write(true).open(pipe_name()) {
            Ok(p) => {
                pipe = Some(p);
                break;
            }
            // 231: every pipe instance is busy for a moment. Anything else means Topu is not running.
            Err(e) if e.raw_os_error() == Some(231) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => return,
        }
    }
    let Some(mut pipe) = pipe else { return };
    if writeln!(pipe, "{ask}").is_err() {
        return;
    }
    let mut answer = String::new();
    if BufReader::new(pipe).take(64).read_line(&mut answer).is_err() {
        return;
    }
    if let Some(d) = decision(answer.trim()) {
        println!("{d}");
    }
}

fn decision(answer: &str) -> Option<Value> {
    let d = match answer {
        "allow" => json!({ "behavior": "allow" }),
        "deny" => json!({ "behavior": "deny", "message": "The user denied this from Topu." }),
        _ => return None,
    };
    Some(json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": d } }))
}

pub fn serve(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let name = pipe_name();
        let mut first = true;
        loop {
            // Refuses to start if another program already holds the name.
            let server = match ServerOptions::new().first_pipe_instance(first).create(&name) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("approvals unavailable: {e}");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    continue;
                }
            };
            first = false;
            if server.connect().await.is_ok() {
                tauri::async_runtime::spawn(handle(app.clone(), server));
            }
        }
    });
}

async fn handle(app: AppHandle, pipe: NamedPipeServer) {
    let mut pipe = tokio::io::BufReader::new(pipe);
    let mut line = String::new();
    let mut limited = (&mut pipe).take(MAX);
    if !matches!(tokio::time::timeout(Duration::from_secs(5), limited.read_line(&mut line)).await, Ok(Ok(n)) if n > 0) {
        return;
    }
    let Ok(mut ask) = serde_json::from_str::<Value>(&line) else { return };
    // Hidden from the tray menu: don't keep Claude waiting for a card nobody can see.
    if sys::HIDDEN.load(Ordering::Relaxed) {
        return;
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    WAITING.lock().unwrap().get_or_insert_default().insert(id, tx);
    ask["id"] = id.into();
    let _ = app.emit("approval", &ask);
    let mut gone = [0u8; 1];
    let answer = tokio::select! {
        a = rx => a.ok(),
        // The hook ended: Claude stopped, or gave up waiting.
        _ = pipe.read(&mut gone) => None,
        _ = tokio::time::sleep(WAIT) => None,
    };
    WAITING.lock().unwrap().get_or_insert_default().remove(&id);
    if let Some(yes) = answer {
        let _ = pipe.write_all(if yes { b"allow\n" } else { b"deny\n" }).await;
        let _ = pipe.flush().await;
        // Closing at once could drop the unread answer; wait for the hook to finish reading.
        let _ = tokio::time::timeout(Duration::from_secs(2), pipe.read(&mut gone)).await;
    }
    let _ = app.emit("approval-over", id);
}

/// `yes`: allow once. `null` hands the question back to Claude's own window.
#[tauri::command]
pub fn approval_answer(id: u64, yes: Option<bool>) {
    if let Some(tx) = WAITING.lock().unwrap().get_or_insert_default().remove(&id) {
        if let Some(y) = yes {
            let _ = tx.send(y);
        } // dropping the sender ends the wait with no decision
    }
}

fn settings_file() -> Result<PathBuf, String> {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).or_else(|| std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join(".claude")));
    let f = dir.ok_or("No home folder.")?.join("settings.json");
    // Write to the real file when settings.json is a link.
    Ok(f.canonicalize().unwrap_or(f))
}

fn read_settings(f: &Path) -> Result<Map<String, Value>, String> {
    match std::fs::read_to_string(f) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(e) => Err(e.to_string()),
        Ok(s) if s.trim().is_empty() => Ok(Map::new()),
        Ok(s) => serde_json::from_str(s.trim_start_matches('\u{feff}')).map_err(|_| "Claude Code's settings.json has an error in it, so Topu left it alone.".into()),
    }
}

fn is_ours(hook: &Value) -> bool {
    hook["args"].as_array().is_some_and(|a| a.iter().any(|x| x == FLAG)) && hook["command"].as_str().is_some_and(|c| c.to_lowercase().contains("topu"))
}

/// Adds or removes only Topu's own entry; everything else keeps its place and value.
fn with_hook(mut s: Map<String, Value>, exe: Option<&str>) -> Result<Map<String, Value>, String> {
    let odd = || "Claude Code's hooks are written in a way Topu doesn't recognise, so it left them alone.".to_string();
    if let Some(hooks) = s.get_mut("hooks") {
        let hooks = hooks.as_object_mut().ok_or_else(odd)?;
        if let Some(list) = hooks.get_mut("PermissionRequest") {
            let list = list.as_array_mut().ok_or_else(odd)?;
            list.retain_mut(|group| {
                let Some(inner) = group["hooks"].as_array_mut() else { return true };
                let had = inner.len();
                inner.retain(|h| !is_ours(h));
                inner.len() == had || !inner.is_empty()
            });
            if list.is_empty() {
                hooks.shift_remove("PermissionRequest");
            }
        }
        if hooks.is_empty() {
            s.shift_remove("hooks");
        }
    }
    if let Some(exe) = exe {
        let entry = json!({ "matcher": "*", "hooks": [{ "type": "command", "command": exe, "args": [FLAG], "timeout": HOOK_TIMEOUT, "onFailure": "continue" }] });
        let hooks = s.entry("hooks").or_insert_with(|| json!({})).as_object_mut().ok_or_else(odd)?;
        hooks.entry("PermissionRequest").or_insert_with(|| json!([])).as_array_mut().ok_or_else(odd)?.push(entry);
    }
    Ok(s)
}

fn installed(s: &Map<String, Value>, exe: &str) -> bool {
    s.get("hooks").and_then(|h| h["PermissionRequest"].as_array()).into_iter().flatten().flat_map(|g| g["hooks"].as_array().into_iter().flatten()).any(|h| is_ours(h) && h["command"] == exe)
}

fn exe() -> Result<String, String> {
    std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn approvals_on() -> bool {
    exe().is_ok_and(|e| settings_file().and_then(|f| read_settings(&f)).is_ok_and(|s| installed(&s, &e)))
}

#[tauri::command]
pub fn approvals_set(on: bool) -> Result<bool, String> {
    let (f, exe) = (settings_file()?, exe()?);
    let before = read_settings(&f)?;
    let after = with_hook(before.clone(), on.then_some(exe.as_str()))?;
    if after != before {
        std::fs::create_dir_all(f.parent().ok_or("No Claude folder.")?).map_err(|e| e.to_string())?;
        if f.exists() {
            std::fs::copy(&f, f.with_file_name("settings.json.before-topu")).map_err(|e| e.to_string())?;
        }
        let tmp = f.with_file_name("settings.json.topu-tmp");
        let text = serde_json::to_string_pretty(&after).map_err(|e| e.to_string())? + "\n";
        std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &f)).map_err(|e| e.to_string())?;
    }
    Ok(on)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn adds_and_removes_only_its_own_entry() {
        let exe = r"C:\Topu\topu.exe";
        let other = json!({ "matcher": "Bash", "hooks": [{ "type": "command", "command": "guard.exe" }] });
        for before in [json!({}), json!({ "model": "x", "a": 1 }), json!({ "z": 1, "hooks": { "Stop": [other], "PermissionRequest": [other] }, "b": 2 })] {
            let before = map(before);
            let on = with_hook(before.clone(), Some(exe)).unwrap();
            assert!(installed(&on, exe) && !installed(&before, exe) && !installed(&on, "other.exe"));
            assert_eq!(on, with_hook(on.clone(), Some(exe)).unwrap(), "twice is the same as once");
            let off = with_hook(on, None).unwrap();
            assert_eq!(serde_json::to_string(&off).unwrap(), serde_json::to_string(&before).unwrap(), "same content, same order");
        }
        // A moved Topu replaces its old entry.
        let moved = with_hook(with_hook(Map::new(), Some(r"D:\Topu\topu.exe")).unwrap(), Some(exe)).unwrap();
        assert_eq!(moved["hooks"]["PermissionRequest"].as_array().unwrap().len(), 1);
        assert!(with_hook(map(json!({ "hooks": [] })), Some(exe)).is_err());
    }

    #[test]
    fn only_a_clear_answer_decides() {
        assert_eq!(decision("allow").unwrap()["hookSpecificOutput"]["decision"]["behavior"], "allow");
        assert_eq!(decision("deny").unwrap()["hookSpecificOutput"]["decision"]["behavior"], "deny");
        for x in ["", "ask", "Allow", "allow deny", "all"] {
            assert!(decision(x).is_none(), "{x}");
        }
        assert!(answerable("Bash") && !answerable("AskUserQuestion") && !answerable("ExitPlanMode") && !answerable(""));
    }
}
