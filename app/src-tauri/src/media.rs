//! Now playing, through the Windows system media session (Spotify, browsers, players).
use base64::Engine;
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows::Foundation::TimeSpan;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Storage::Streams::DataReader;

#[derive(Serialize, Clone, PartialEq, Default)]
pub struct Media {
    title: String,
    artist: String,
    album: String,
    app: String,
    playing: bool,
    /// Milliseconds.
    duration: i64,
    position: i64,
    /// Unix ms at which `position` was true.
    at: i64,
}

fn session() -> windows::core::Result<Session> {
    Manager::RequestAsync()?.get()?.GetCurrentSession()
}

fn read(s: &Session) -> windows::core::Result<Media> {
    let p = s.TryGetMediaPropertiesAsync()?.get()?;
    let t = s.GetTimelineProperties()?;
    // WinRT DateTime counts 100 ns ticks from 1601.
    let at = t.LastUpdatedTime()?.UniversalTime / 10_000 - 11_644_473_600_000;
    Ok(Media {
        title: p.Title()?.to_string(),
        artist: p.Artist()?.to_string(),
        album: p.AlbumTitle()?.to_string(),
        app: s.SourceAppUserModelId()?.to_string(),
        playing: s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing,
        duration: (t.EndTime()?.Duration - t.StartTime()?.Duration) / 10_000,
        position: t.Position()?.Duration / 10_000,
        at,
    })
}

fn art(s: &Session) -> Option<String> {
    let stream = s.TryGetMediaPropertiesAsync().ok()?.get().ok()?.Thumbnail().ok()?.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()? as u32;
    if size == 0 || size > 8_000_000 {
        return None;
    }
    let reader = DataReader::CreateDataReader(&stream).ok()?;
    reader.LoadAsync(size).ok()?.get().ok()?;
    let mut buf = vec![0u8; size as usize];
    reader.ReadBytes(&mut buf).ok()?;
    let mime = if buf.starts_with(&[0x89, b'P']) { "image/png" } else { "image/jpeg" };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(buf)))
}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last: Option<Media> = None;
        let mut last_art: Option<String> = None;
        let mut recheck_art = 0;
        loop {
            let s = session().ok();
            let now = s.as_ref().and_then(|s| read(s).ok()).filter(|m| !m.title.is_empty());
            let new_track = now.as_ref().map(|m| (&m.title, &m.artist)) != last.as_ref().map(|m| (&m.title, &m.artist));
            if now != last {
                let _ = app.emit("media", &now);
                last = now;
            }
            if new_track {
                recheck_art = 6; // players often publish the cover a moment after the title
            }
            if recheck_art > 0 {
                recheck_art -= 1;
                let a = s.as_ref().and_then(art);
                if a != last_art || new_track {
                    let _ = app.emit("art", &a);
                    last_art = a;
                }
            }
            std::thread::sleep(Duration::from_millis(700));
        }
    });
}

#[tauri::command(async)]
pub fn media_cmd(action: String, position: Option<i64>) -> Result<(), String> {
    let run = || -> windows::core::Result<()> {
        let s = session()?;
        match action.as_str() {
            "toggle" => s.TryTogglePlayPauseAsync()?.get()?,
            "next" => s.TrySkipNextAsync()?.get()?,
            "prev" => s.TrySkipPreviousAsync()?.get()?,
            "seek" => s.TryChangePlaybackPositionAsync(TimeSpan { Duration: position.unwrap_or(0) * 10_000 }.Duration)?.get()?,
            _ => false,
        };
        Ok(())
    };
    run().map_err(|e| e.message())
}
