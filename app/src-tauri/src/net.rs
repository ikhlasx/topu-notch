//! Everything that leaves the PC: the AI provider you configure, lyrics lookup, city search.
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::ipc::Channel;

/// Bumped to stop whichever answer is streaming.
pub static CHAT: AtomicU64 = AtomicU64::new(0);

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("Topu/0.6")
        .connect_timeout(Duration::from_secs(8))
        .build()
        .unwrap_or_default()
}

fn key_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("Topu", "ai-provider-key").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ai_key_set(key: String) -> Result<(), String> {
    let e = key_entry()?;
    if key.trim().is_empty() {
        return match e.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(x) => Err(x.to_string()),
        };
    }
    e.set_password(key.trim()).map_err(|x| x.to_string())
}

#[tauri::command]
pub fn ai_key_present() -> bool {
    key_entry().and_then(|e| e.get_password().map_err(|x| x.to_string())).is_ok()
}

fn authed(req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    match key_entry().and_then(|e| e.get_password().map_err(|x| x.to_string())) {
        Ok(k) => req.bearer_auth(k),
        Err(_) => req,
    }
}

/// Keys must not cross the network in clear text; plain http is only fine on this machine.
fn endpoint(base: &str, path: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(&format!("{}/{}", base.trim().trim_end_matches('/'), path)).map_err(|_| "That provider address is not a valid URL.".to_string())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() == "https" || (url.scheme() == "http" && local) {
        Ok(url)
    } else {
        Err("Use https:// for a provider that is not on this PC.".into())
    }
}

fn explain(e: reqwest::Error) -> String {
    if e.is_connect() {
        "Can't reach the AI provider. Is FreeLLMAPI running at this address?".into()
    } else if e.is_timeout() {
        "The AI provider took too long to answer.".into()
    } else {
        e.without_url().to_string()
    }
}

async fn check(r: reqwest::Response) -> Result<reqwest::Response, String> {
    let s = r.status();
    if s.is_success() {
        return Ok(r);
    }
    let body: Value = r.json().await.unwrap_or_default();
    let msg = body["error"]["message"].as_str().or(body["error"].as_str()).unwrap_or("").chars().take(200).collect::<String>();
    Err(match s.as_u16() {
        401 | 403 => "The provider rejected the key. Check it in Settings.".into(),
        429 => "The provider's free limit is used up for now. Try again later or pick another model.".into(),
        c if msg.is_empty() => format!("The provider answered with error {c}."),
        c => format!("{msg} (error {c})"),
    })
}

#[tauri::command]
pub async fn ai_models(base: String) -> Result<Vec<String>, String> {
    let r = authed(client().get(endpoint(&base, "models")?)).timeout(Duration::from_secs(20)).send().await.map_err(explain)?;
    let v: Value = check(r).await?.json().await.map_err(explain)?;
    Ok(v["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().map(str::to_string)).collect())
}

#[derive(Deserialize, Serialize)]
pub struct Msg {
    pub role: String,
    pub content: String,
}

#[tauri::command]
pub fn ai_stop() {
    CHAT.fetch_add(1, Ordering::SeqCst);
}

/// Streams the reply through `on_text`; resolves with the model that answered.
#[tauri::command]
pub async fn ai_chat(base: String, model: String, messages: Vec<Msg>, on_text: Channel<String>) -> Result<String, String> {
    let me = CHAT.fetch_add(1, Ordering::SeqCst) + 1;
    let body = json!({ "model": model, "messages": messages, "stream": true });
    let r = authed(client().post(endpoint(&base, "chat/completions")?)).json(&body).send().await.map_err(explain)?;
    let mut stream = check(r).await?.bytes_stream();
    let (mut buf, mut used) = (Vec::<u8>::new(), model);
    loop {
        let chunk = match tokio::time::timeout(Duration::from_secs(90), stream.next()).await {
            Err(_) => return Err("The AI provider stopped answering.".into()),
            Ok(None) => return Ok(used),
            Ok(Some(c)) => c.map_err(explain)?,
        };
        if CHAT.load(Ordering::SeqCst) != me {
            return Ok(used);
        }
        buf.extend_from_slice(&chunk);
        // Only whole lines are decoded, so a character split across chunks stays intact.
        while let Some(n) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=n).collect();
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim().strip_prefix("data:") else { continue };
            if data.trim() == "[DONE]" {
                return Ok(used);
            }
            let Ok(v) = serde_json::from_str::<Value>(data.trim()) else { continue };
            if let Some(m) = v["error"]["message"].as_str() {
                return Err(m.chars().take(200).collect());
            }
            if let Some(m) = v["model"].as_str().filter(|m| !m.is_empty()) {
                used = m.to_string();
            }
            if let Some(t) = v["choices"][0]["delta"]["content"].as_str().filter(|t| !t.is_empty()) {
                let _ = on_text.send(t.to_string());
            }
        }
    }
}

#[tauri::command]
pub async fn lyrics(title: String, artist: String, album: String, duration: i64) -> Result<Option<Value>, String> {
    let c = client();
    let secs = (duration / 1000).to_string();
    let t = Duration::from_secs(20);
    let exact = c
        .get("https://lrclib.net/api/get")
        .query(&[("track_name", &title), ("artist_name", &artist), ("album_name", &album), ("duration", &secs)])
        .timeout(t)
        .send()
        .await
        .map_err(|_| "offline")?;
    if exact.status().is_success() {
        let v: Value = exact.json().await.map_err(|_| "offline")?;
        if v["syncedLyrics"].is_string() {
            return Ok(Some(v));
        }
    }
    let found = c
        .get("https://lrclib.net/api/search")
        .query(&[("track_name", &title), ("artist_name", &artist)])
        .timeout(t)
        .send()
        .await
        .map_err(|_| "offline")?;
    if !found.status().is_success() {
        return Err("offline".into());
    }
    let all: Vec<Value> = found.json().await.map_err(|_| "offline")?;
    // A different edit of the song would scroll out of time, so stay within a few seconds.
    let near = |v: &&Value| duration == 0 || (v["duration"].as_f64().unwrap_or(0.0) - duration as f64 / 1000.0).abs() < 4.0;
    Ok(all.iter().filter(near).find(|v| v["syncedLyrics"].is_string()).or(all.iter().find(near)).cloned())
}

#[tauri::command]
pub async fn find_city(name: String) -> Result<Value, String> {
    let r = client()
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[("name", name.as_str()), ("count", "6")])
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Can't look up cities while offline.")?;
    let v: Value = r.json().await.map_err(|_| "City search gave no usable answer.")?;
    Ok(v["results"].clone())
}

#[cfg(test)]
mod tests {
    use super::endpoint;

    #[test]
    fn endpoints() {
        assert_eq!(endpoint("http://localhost:3001/v1/", "models").unwrap().as_str(), "http://localhost:3001/v1/models");
        assert!(endpoint("https://example.com/v1", "models").is_ok());
        assert!(endpoint("http://example.com/v1", "models").is_err());
        assert!(endpoint("http://localhost.evil.com/v1", "models").is_err());
        assert!(endpoint("nonsense", "models").is_err());
    }
}
