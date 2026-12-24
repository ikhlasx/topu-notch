//! What Claude Code, ChatGPT/Codex and Antigravity are doing right now.
//!
//! Each tool already records its own state on this PC. We only read it (SQLite files are opened
//! read-only), only take status, title and folder, and send none of it anywhere.
use crate::sys;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Job {
    pub tool: &'static str,
    pub id: String,
    pub title: String,
    pub folder: String,
    /// working | waiting | done | failed
    pub status: &'static str,
    /// Unix ms of the last status change.
    pub since: i64,
}

#[derive(Serialize, Clone, PartialEq)]
pub struct Tool {
    id: &'static str,
    installed: bool,
    running: bool,
}

#[derive(Serialize, Clone, PartialEq)]
pub struct Snapshot {
    tools: Vec<Tool>,
    jobs: Vec<Job>,
}

const HOUR: i64 = 3_600_000;

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn mtime(p: &Path) -> i64 {
    fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// A WAL database is written through its `-wal` file first.
fn db_mtime(p: &Path) -> i64 {
    let mut wal = p.as_os_str().to_owned();
    wal.push("-wal");
    mtime(p).max(mtime(Path::new(&wal)))
}

fn open(p: &Path) -> Option<Connection> {
    if !p.exists() {
        return None;
    }
    let c = Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    c.busy_timeout(Duration::from_millis(200)).ok()?;
    Some(c)
}

fn leaf(path: &str) -> String {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or("").to_string()
}

fn short(s: &str) -> String {
    let line = s.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    if line.chars().count() > 90 { line.chars().take(89).collect::<String>() + "…" } else { line.to_string() }
}

/// Claude Code (terminal, IDE and desktop app) keeps one status file per live session.
fn claude(home: &Path, pids: &HashMap<u32, String>, out: &mut Vec<Job>) {
    let Ok(dir) = fs::read_dir(home.join(".claude/sessions")) else { return };
    for f in dir.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")) {
        let Some(v) = fs::read_to_string(&f).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()) else { continue };
        let pid = v["pid"].as_u64().unwrap_or(0) as u32;
        // Left-over files outlive a crashed session, and Windows reuses pids.
        if !pids.get(&pid).is_some_and(|n| n.contains("claude") || n.contains("node") || n.contains("bun")) {
            continue;
        }
        let Some(raw) = v["status"].as_str() else { continue };
        let folder = leaf(v["cwd"].as_str().unwrap_or(""));
        out.push(Job {
            tool: "claude",
            id: v["sessionId"].as_str().unwrap_or("").to_string(),
            title: short(v["name"].as_str().unwrap_or(&folder)),
            folder,
            status: claude_status(raw),
            since: v["statusUpdatedAt"].as_i64().or(v["updatedAt"].as_i64()).unwrap_or(0),
        });
    }
}

fn claude_status(raw: &str) -> &'static str {
    match raw {
        "idle" => "done",
        "waiting" => "waiting",
        _ => "working",
    }
}

fn turn_status(raw: &str) -> &'static str {
    match raw {
        "completed" | "interrupted" => "done",
        "failed" => "failed",
        _ => "working",
    }
}

/// ChatGPT's Windows app and the Codex CLI share `~/.codex`.
fn codex(home: &Path, running: bool, out: &mut Vec<Job>) {
    let root = home.join(".codex");
    let t = now();
    let mut titles: HashMap<String, (String, String)> = HashMap::new();
    if let Some(c) = open(&root.join("state_5.sqlite")) {
        if let Ok(mut q) = c.prepare("select id, coalesce(nullif(name,''), title), cwd from threads order by updated_at desc limit 40") {
            if let Ok(rows) = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))) {
                titles.extend(rows.flatten().map(|(id, title, cwd)| (id, (short(&title), leaf(&cwd)))));
            }
        }
    }
    let mut found: HashMap<String, (&'static str, i64)> = HashMap::new();
    if let Some(c) = open(&root.join("thread_history_1.sqlite")) {
        let sql = "select thread_id, status, coalesce(completed_at, started_at, 0), started_at from thread_turns \
                   where coalesce(started_at,0) > ?1 order by started_at";
        if let Ok(mut q) = c.prepare(sql) {
            let rows = q.query_map([(t - 12 * HOUR) / 1000], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)));
            if let Ok(rows) = rows {
                for (id, raw, at) in rows.flatten() {
                    found.insert(id, (turn_status(&raw), at * 1000)); // ordered: the latest turn wins
                }
            }
        }
    }
    // The CLI's own transcript is fresher than the history database.
    for f in recent_rollouts(&root.join("sessions"), t) {
        let name = f.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        if name.len() < 36 || !name.is_char_boundary(name.len() - 36) {
            continue;
        }
        let id = name[name.len() - 36..].to_string();
        if let Some(status) = tail(&f, 262_144).and_then(|s| rollout_status(&s)) {
            let at = mtime(&f);
            if found.get(&id).is_none_or(|(_, seen)| at >= *seen) {
                found.insert(id, (status, at));
            }
        }
    }
    for (id, (status, since)) in found {
        // Nobody is left to finish a turn once the program is gone.
        if status == "working" && !running {
            continue;
        }
        let (title, folder) = titles.get(&id).cloned().unwrap_or(("Codex task".into(), String::new()));
        out.push(Job { tool: "chatgpt", id, title, folder, status, since });
    }
    // Ordinary ChatGPT conversations: a row exists only while an answer is being written.
    if let (true, Some(c)) = (running, open(&root.join("sqlite/codex.db"))) {
        let sql = "select a.thread_id, coalesce((select display_title from local_thread_catalog l where l.thread_id = a.thread_id limit 1), 'Chat'), \
                   a.observed_at_ms from active_chat_turns a where a.observed_at_ms > ?1";
        if let Ok(mut q) = c.prepare(sql) {
            if let Ok(rows) = q.query_map([t - 2 * HOUR], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))) {
                for (id, title, since) in rows.flatten() {
                    out.push(Job { tool: "chatgpt", id, title: short(&title), folder: String::new(), status: "working", since });
                }
            }
        }
    }
}

fn recent_rollouts(root: &Path, t: i64) -> Vec<PathBuf> {
    // sessions/YYYY/MM/DD/rollout-*.jsonl: only the newest three day folders can hold live work.
    fn newest(dir: PathBuf, n: usize) -> Vec<PathBuf> {
        let mut v: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        v.sort();
        v.into_iter().rev().take(n).collect()
    }
    newest(root.to_path_buf(), 1)
        .into_iter()
        .flat_map(|y| newest(y, 2))
        .flat_map(|m| newest(m, 3))
        .take(3)
        .flat_map(|d| fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl") && t - mtime(p) < 12 * HOUR)
        .collect()
}

fn tail(p: &Path, max: u64) -> Option<String> {
    let mut f = fs::File::open(p).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(max))).ok()?;
    let mut b = Vec::new();
    f.read_to_end(&mut b).ok()?;
    Some(String::from_utf8_lossy(&b).into_owned())
}

fn rollout_status(text: &str) -> Option<&'static str> {
    for line in text.lines().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v["payload"]["type"].as_str().unwrap_or("") {
            "task_complete" | "turn_aborted" => return Some("done"),
            "exec_approval_request" | "apply_patch_approval_request" | "request_user_input" => return Some("waiting"),
            _ => {}
        }
        return Some("working");
    }
    None
}

/// Antigravity keeps one database per conversation, with a status on every step.
fn antigravity(home: &Path, running: bool, out: &mut Vec<Job>) {
    if !running {
        return;
    }
    let t = now();
    for app in ["antigravity", "antigravity-ide"] {
        let root = home.join(".gemini").join(app);
        let Ok(dir) = fs::read_dir(root.join("conversations")) else { continue };
        let recent: Vec<_> = dir
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "db"))
            .map(|p| (db_mtime(&p), p))
            .filter(|(m, _)| t - m < 12 * HOUR)
            .collect();
        if recent.is_empty() {
            continue;
        }
        let index = open(&root.join("conversation_summaries.db"));
        for (at, p) in recent {
            let id = p.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let step = open(&p).and_then(|c| {
                c.query_row("select status from steps order by idx desc limit 1", [], |r| r.get::<_, i64>(0)).ok()
            });
            let Some(step) = step else { continue };
            let row = index.as_ref().and_then(|c| {
                c.query_row(
                    "select coalesce(nullif(title,''), preview), status, workspace_uris from conversation_summaries where conversation_id = ?1",
                    [&id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
                )
                .ok()
            });
            let (title, run, uris) = row.unwrap_or_default();
            let folder = uris.split(['"', ',', '\n']).find(|s| s.contains("://")).map(leaf).unwrap_or_default();
            out.push(Job {
                tool: "antigravity",
                id,
                title: if title.is_empty() { "Conversation".into() } else { short(&title) },
                folder,
                status: step_status(step, run.ends_with("_RUNNING"), t - at),
                since: at,
            });
        }
    }
}

/// `step`: 1 pending, 2 running, 3 done, 6 cancelled, 7 error, 8 generating, 9 waiting for the user.
/// `quiet`: ms since the conversation was last written; between two steps the last one reads "done".
fn step_status(step: i64, index_running: bool, quiet: i64) -> &'static str {
    match step {
        9 => "waiting",
        1 | 2 | 8 if quiet < HOUR / 2 => "working",
        7 if quiet >= 12_000 => "failed",
        _ if quiet < 12_000 || (index_running && quiet < HOUR / 2) => "working",
        _ => "done",
    }
}

pub fn snapshot(home: &Path) -> Snapshot {
    let pids = sys::processes();
    let names: HashSet<&str> = pids.values().map(String::as_str).collect();
    let any = |keys: &[&str]| names.iter().any(|n| keys.iter().any(|k| n.starts_with(k)));
    let (cl, cg, ag) = (any(&["claude"]), any(&["chatgpt", "codex.", "codex-"]), any(&["antigravity"]));
    // Codex's sandbox service runs all the time; it says nothing about the app itself.
    let cg = cg && names.iter().any(|n| (n.starts_with("chatgpt") || n.starts_with("codex")) && !n.contains("sandbox"));
    let mut jobs = Vec::new();
    claude(home, &pids, &mut jobs);
    codex(home, cg, &mut jobs);
    antigravity(home, ag, &mut jobs);
    let rank = |s: &str| ["waiting", "working", "failed", "done"].iter().position(|x| *x == s);
    jobs.sort_by(|a, b| rank(a.status).cmp(&rank(b.status)).then(b.since.cmp(&a.since)));
    jobs.truncate(20);
    Snapshot {
        tools: vec![
            Tool { id: "claude", installed: home.join(".claude").exists(), running: cl },
            Tool { id: "chatgpt", installed: home.join(".codex").exists(), running: cg },
            Tool { id: "antigravity", installed: home.join(".gemini/antigravity").exists() || home.join(".gemini/antigravity-ide").exists(), running: ag },
        ],
        jobs,
    }
}

pub fn watch(app: AppHandle, home: PathBuf) {
    std::thread::spawn(move || {
        let mut last = None;
        loop {
            let s = snapshot(&home);
            if last.as_ref() != Some(&s) {
                let _ = app.emit("agents", &s);
                last = Some(s);
            }
            std::thread::sleep(Duration::from_millis(1500));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses() {
        assert_eq!(claude_status("busy"), "working");
        assert_eq!(claude_status("waiting"), "waiting");
        assert_eq!(claude_status("idle"), "done");
        assert_eq!(turn_status("inProgress"), "working");
        assert_eq!(turn_status("failed"), "failed");
        assert_eq!(step_status(2, false, 60_000), "working");
        assert_eq!(step_status(2, false, HOUR), "done"); // stale: the app died mid-step
        assert_eq!(step_status(3, false, 3_000), "working"); // between two steps
        assert_eq!(step_status(3, false, 60_000), "done");
        assert_eq!(step_status(9, false, HOUR), "waiting");
    }

    #[test]
    fn rollouts() {
        let done = "{\"payload\":{\"type\":\"task_started\"}}\n{\"payload\":{\"type\":\"task_complete\"}}\n";
        assert_eq!(rollout_status(done), Some("done"));
        assert_eq!(rollout_status("{\"payload\":{\"type\":\"task_started\"}}\n{\"payload\":{\"type\":\"token_count\"}}"), Some("working"));
        assert_eq!(rollout_status("cut-off line"), None);
    }

    /// Reads this PC's real data: `cargo test -- --ignored --nocapture live`
    #[test]
    #[ignore]
    fn live() {
        let home = PathBuf::from(std::env::var("USERPROFILE").unwrap());
        let s = snapshot(&home);
        for t in &s.tools {
            println!("{} installed={} running={}", t.id, t.installed, t.running);
        }
        for j in &s.jobs {
            println!("{} {} title_len={} folder={}", j.tool, j.status, j.title.len(), j.folder);
        }
    }
}
