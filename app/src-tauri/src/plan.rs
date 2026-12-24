//! Ask through a plan the user already pays for, by running that vendor's own signed-in
//! command-line tool. Topu never reads or handles the login itself.
use crate::net::{Msg, CHAT};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

/// Windows caps a command line at 32k characters.
const MAX_PROMPT: usize = 24_000;

fn newest(dir: PathBuf, exe: &str) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path().join(exe))
        .filter(|p| p.is_file())
        .max_by_key(|p| p.metadata().and_then(|m| m.modified()).ok())
}

/// Only real .exe files: arguments to a .cmd shim would be re-parsed by the shell.
fn find(provider: &str) -> Option<PathBuf> {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from).unwrap_or_default();
    let (home, local) = (env("USERPROFILE"), env("LOCALAPPDATA"));
    let exe = match provider {
        "claude" => "claude.exe",
        "chatgpt" => "codex.exe",
        "google" => "agy.exe",
        _ => return None,
    };
    let on_path = std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).filter(|d| d.is_absolute()).map(|d| d.join(exe)).find(|f| f.is_file()));
    on_path.or_else(|| match provider {
        "claude" => [home.join(".local/bin").join(exe), local.join("Microsoft/WinGet/Links").join(exe)].into_iter().find(|p| p.is_file()),
        "chatgpt" => newest(local.join("OpenAI/Codex/bin"), exe),
        _ => Some(home.join(".gemini/bin").join(exe)).filter(|p| p.is_file()),
    })
}

#[derive(Serialize)]
pub struct Plans {
    claude: bool,
    chatgpt: bool,
    google: bool,
}

#[tauri::command(async)]
pub fn plan_tools() -> Plans {
    Plans { claude: find("claude").is_some(), chatgpt: find("chatgpt").is_some(), google: find("google").is_some() }
}

fn command(exe: &Path, dir: &Path) -> Command {
    let mut c = Command::new(exe);
    c.current_dir(dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true).creation_flags(0x0800_0000); // no console window
    // An API key in the environment would be billed instead of the plan.
    for k in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] {
        c.env_remove(k);
    }
    c
}

#[tauri::command]
pub async fn plan_models(app: AppHandle) -> Result<Vec<String>, String> {
    let exe = find("google").ok_or("Google's Antigravity CLI is not installed.")?;
    let out = tokio::time::timeout(Duration::from_secs(30), command(&exe, &work_dir(&app)?).arg("models").stdin(Stdio::null()).output())
        .await
        .map_err(|_| "Google did not answer. Run `agy login` once, then try again.")?
        .map_err(|e| e.to_string())?;
    Ok(models(&String::from_utf8_lossy(&out.stdout)))
}

fn models(text: &str) -> Vec<String> {
    text.lines().filter_map(|l| l.split_once('\t')).map(|(id, _)| id.trim().to_string()).filter(|id| model_ok(id)).collect()
}

fn model_ok(m: &str) -> bool {
    !m.is_empty() && !m.starts_with('-') && m.chars().all(|c| c.is_ascii_alphanumeric() || "-._:/[]".contains(c))
}

/// An empty folder, so a tool has no project files or instructions to pick up.
fn work_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("ask");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn transcript(messages: &[Msg]) -> String {
    if let [only] = messages {
        return only.content.clone();
    }
    let all: String = messages.iter().map(|m| format!("{}: {}\n\n", if m.role == "user" { "User" } else { "Assistant" }, m.content)).collect();
    format!("The conversation so far. Reply to the last user message only.\n\n{all}")
}

/// Keeps the end: the latest question matters most.
fn clip(s: &str, max: usize) -> &str {
    let mut at = s.len().saturating_sub(max);
    while !s.is_char_boundary(at) {
        at += 1;
    }
    &s[at..]
}

/// Turns ChatGPT's structured reply into the text form the page reads for every provider.
fn unpack(raw: &str) -> String {
    let Ok(v) = serde_json::from_str::<Value>(raw) else { return raw.to_string() };
    let Some(reply) = v["reply"].as_str() else { return raw.to_string() };
    let clean = |x: &Value| x.as_str().unwrap_or("").replace([']', '\n', '\r'], " ");
    let mut out = reply.to_string();
    for t in v["add_tasks"].as_array().into_iter().flatten() {
        out += &format!("\n[[task|{}|{}|{}]]", clean(&t["date"]), clean(&t["time"]), clean(&t["text"]));
    }
    for id in v["finish_task_ids"].as_array().into_iter().flatten().filter_map(Value::as_i64) {
        out += &format!("\n[[done|{id}]]");
    }
    out
}

#[derive(Debug, PartialEq)]
enum Out {
    Text(String),
    Model(String),
    Done,
    Fail(String),
}

fn parse(provider: &str, line: &str) -> Option<Out> {
    let v: Value = serde_json::from_str(line).ok()?;
    let s = |x: &Value| x.as_str().filter(|t| !t.is_empty()).map(str::to_string);
    match provider {
        "claude" => match v["type"].as_str()? {
            "system" => s(&v["model"]).map(Out::Model),
            "stream_event" => s(&v["event"]["delta"]["text"]).map(Out::Text),
            "result" if v["is_error"] == true => Some(Out::Fail(s(&v["result"]).unwrap_or("Claude could not answer.".into()))),
            "result" => Some(Out::Done),
            _ => None,
        },
        "chatgpt" => match v["type"].as_str()? {
            "item.completed" if v["item"]["type"] == "agent_message" => s(&v["item"]["text"]).map(|t| Out::Text(unpack(&t) + "\n")),
            "turn.completed" => Some(Out::Done),
            "turn.failed" => Some(Out::Fail(s(&v["error"]["message"]).unwrap_or("ChatGPT could not answer.".into()))),
            _ => None,
        },
        _ => match v["event"].as_str()? {
            "init" => s(&v["init"]["model"]).map(Out::Model),
            "step_update" if v["step_update"]["step_type"] == "agent_response" => s(&v["step_update"]["text_delta"]).map(Out::Text),
            "result" if v["result"]["status"] == "SUCCESS" => Some(Out::Done),
            "result" => Some(Out::Fail(s(&v["result"]["error"]).unwrap_or("Google could not answer.".into()))),
            _ => None,
        },
    }
}

#[tauri::command]
pub async fn plan_chat(app: AppHandle, provider: String, model: String, system: String, messages: Vec<Msg>, on_text: Channel<String>) -> Result<String, String> {
    let me = CHAT.fetch_add(1, Ordering::SeqCst) + 1;
    let (name, login) = match provider.as_str() {
        "claude" => ("Claude Code", "Run `claude` once and sign in."),
        "chatgpt" => ("The ChatGPT app", "Open ChatGPT and sign in."),
        "google" => ("Google's Antigravity CLI", "Run `agy login` once."),
        _ => return Err("Unknown plan".into()),
    };
    let exe = find(&provider).ok_or(format!("{name} is not installed on this PC."))?;
    if !model.is_empty() && !model_ok(&model) {
        return Err("That model name is not valid.".into());
    }
    let mut c = command(&exe, &work_dir(&app)?);
    let talk = transcript(&messages);
    let joined = format!("{system}\n\n{}", clip(&talk, MAX_PROMPT));
    // Every tool runs as a plain chat: no shell, no file changes, none of the user's plugins.
    let stdin = match provider.as_str() {
        "claude" => {
            c.args(["-p", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--system-prompt", &system]);
            if !model.is_empty() {
                c.args(["--model", &model]);
            }
            clip(&talk, 200_000).to_string()
        }
        "chatgpt" => {
            c.args(["exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-s", "read-only", "--disable", "shell_tool", "-c", "model_reasoning_effort=\"low\""]);
            if !model.is_empty() {
                c.args(["-m", &model]);
            }
            // A JSON string is also a valid TOML string.
            let schema = work_dir(&app)?.with_file_name("reply.schema.json");
            std::fs::write(&schema, include_str!("reply.schema.json")).map_err(|e| e.to_string())?;
            c.arg("--output-schema").arg(schema);
            c.args(["-c", &format!("developer_instructions={}", Value::from(system.as_str()))]);
            c.arg("-");
            clip(&talk, 200_000).to_string()
        }
        _ => {
            c.args(["--no-server", "--sandbox", "--mode", "plan", "--output-format", "stream-json"]);
            if !model.is_empty() {
                c.args(["--model", &model]);
            }
            c.args(["-p", &joined]);
            String::new()
        }
    };
    let mut child = c.spawn().map_err(|e| format!("{name} did not start: {e}"))?;
    if let Some(mut i) = child.stdin.take() {
        let _ = i.write_all(stdin.as_bytes()).await; // dropped here, which closes it
    }
    let mut err = child.stderr.take().ok_or("no stderr")?;
    let errors = tokio::spawn(async move {
        let mut b = Vec::new();
        let _ = err.read_to_end(&mut b).await;
        String::from_utf8_lossy(&b).into_owned()
    });
    let mut lines = BufReader::new(child.stdout.take().ok_or("no stdout")?).lines();
    let (mut used, mut heard) = (if model.is_empty() { String::new() } else { model }, Instant::now());
    loop {
        // Returning drops `child`, which ends the process.
        let line = tokio::select! {
            l = lines.next_line() => l.map_err(|e| e.to_string())?,
            _ = tokio::time::sleep(Duration::from_millis(120)) => {
                if CHAT.load(Ordering::SeqCst) != me { return Ok(used); }
                if heard.elapsed() > Duration::from_secs(120) { return Err(format!("{name} did not answer. {login}")); }
                continue;
            }
        };
        if CHAT.load(Ordering::SeqCst) != me {
            return Ok(used);
        }
        let Some(line) = line else { break };
        heard = Instant::now();
        match parse(&provider, &line) {
            Some(Out::Text(t)) => drop(on_text.send(t)),
            Some(Out::Model(m)) => used = m,
            Some(Out::Done) => return Ok(used),
            Some(Out::Fail(m)) => return Err(m.chars().take(300).collect()),
            None => {}
        }
    }
    let e = errors.await.unwrap_or_default();
    let last = e.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").chars().take(200).collect::<String>();
    Err(if last.is_empty() { format!("{name} stopped without answering. {login}") } else { format!("{name}: {last}") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_each_format() {
        let t = |s: &str| Some(Out::Text(s.into()));
        assert_eq!(parse("claude", r#"{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"Hi"}}}"#), t("Hi"));
        assert_eq!(parse("claude", r#"{"type":"assistant","message":{"content":[{"text":"Hi"}]}}"#), None); // would repeat the stream
        assert_eq!(parse("claude", r#"{"type":"result","is_error":true,"result":"limit"}"#), Some(Out::Fail("limit".into())));
        assert_eq!(parse("claude", r#"{"type":"result","is_error":false,"result":"Hi"}"#), Some(Out::Done));
        assert_eq!(parse("chatgpt", r#"{"type":"item.completed","item":{"type":"agent_message","text":"Hi"}}"#), t("Hi\n"));
        assert_eq!(parse("chatgpt", r#"{"type":"item.completed","item":{"type":"reasoning","text":"hm"}}"#), None);
        assert_eq!(parse("google", r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"Hi"}}"#), t("Hi"));
        assert_eq!(parse("google", r#"{"event":"result","result":{"status":"SUCCESS"}}"#), Some(Out::Done));
        assert_eq!(parse("google", "warning: text"), None);
    }

    #[test]
    fn unpacks_structured_replies() {
        let r = r#"{"reply":"Added.","add_tasks":[{"date":"2026-12-25","time":"","text":"Call [Al]"}],"finish_task_ids":[7]}"#;
        assert_eq!(unpack(r), "Added.\n[[task|2026-12-25||Call [Al ]]\n[[done|7]]");
        assert_eq!(unpack("plain"), "plain");
        assert_eq!(unpack("42"), "42");
    }

    #[test]
    fn guards() {
        assert!(model_ok("gemini-helium-low") && !model_ok("--dangerously-skip-permissions") && !model_ok("a b"));
        assert_eq!(models("Fetching...\nfast-low\tFast\n"), ["fast-low"]);
        assert_eq!(clip("aé", 1), ""); // never cuts inside a character
        assert_eq!(clip("abc", 2), "bc");
        assert!(find("other").is_none());
    }
}
