//! Speech to text on this PC with Whisper. Audio stays in memory and is never saved or sent.
//! The microphone is open only while `voice_listen` runs.
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

const MODEL: &str = "ggml-small.en-q5_1.bin";
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin";
const MODEL_SHA: &str = "bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30";
const MODEL_BYTES: u64 = 190_098_681;
const RATE: usize = 16_000;
/// Samples per loudness reading: 30 ms.
const FRAME: usize = RATE * 30 / 1000;

/// 0 listening, 1 finish and use what was said, 2 drop it.
static STOP: AtomicU8 = AtomicU8::new(0);
static BUSY: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub enum Heard {
    /// The microphone is delivering sound: safe to speak.
    Ready,
    /// Loudness, 0 to 1.
    Level(f32),
    /// The microphone is closed again and the words are being worked out.
    Closed,
}

fn model_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("models").join(MODEL))
}

fn installed(p: &Path) -> bool {
    p.metadata().is_ok_and(|m| m.len() == MODEL_BYTES)
}

#[tauri::command]
pub fn voice_ready(app: AppHandle) -> bool {
    model_path(&app).is_ok_and(|p| installed(&p))
}

#[tauri::command]
pub async fn voice_download(app: AppHandle, on_progress: Channel<f64>) -> Result<(), String> {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("The voice model is already downloading.".into());
    }
    let r = fetch(&model_path(&app)?, on_progress).await;
    RUNNING.store(false, Ordering::SeqCst);
    r
}

async fn fetch(path: &Path, on_progress: Channel<f64>) -> Result<(), String> {
    let offline = |_| "The download stopped. Check your internet connection and try again.".to_string();
    std::fs::create_dir_all(path.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    let part = path.with_extension("part");
    let r = reqwest::Client::new().get(MODEL_URL).send().await.and_then(|r| r.error_for_status()).map_err(offline)?;
    let (mut body, mut hash, mut got, mut shown) = (r.bytes_stream(), Sha256::new(), 0u64, 0u64);
    let mut f = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    while let Some(chunk) = tokio::time::timeout(Duration::from_secs(60), body.next()).await.map_err(|_| "The download stalled. Try again.")? {
        let chunk = chunk.map_err(offline)?;
        got += chunk.len() as u64;
        if got > MODEL_BYTES {
            break;
        }
        hash.update(&chunk);
        f.write_all(&chunk).map_err(|e| e.to_string())?;
        if got * 100 / MODEL_BYTES > shown {
            shown = got * 100 / MODEL_BYTES;
            let _ = on_progress.send(shown as f64 / 100.0);
        }
    }
    drop(f);
    if format!("{:x}", hash.finalize()) != MODEL_SHA {
        let _ = std::fs::remove_file(&part);
        return Err("The download was damaged. Try again.".into());
    }
    std::fs::rename(&part, path).map_err(|e| e.to_string())
}

/// Loads in a fraction of a second, so it is dropped after each use instead of holding 300 MB.
fn engine(path: &Path) -> Result<WhisperContext, String> {
    let p = path.to_str().ok_or("The voice model's folder has an unusual name.")?;
    WhisperContext::new_with_params(p, WhisperContextParameters::default()).map_err(|e| format!("The voice model did not load: {e}"))
}

/// `words`: names and terms the person uses, so the model can recognise them.
fn transcribe(ctx: &WhisperContext, audio: &[f32], words: &str) -> Result<String, String> {
    let fail = |e: whisper_rs::WhisperError| format!("The words could not be worked out: {e}");
    let mut p = FullParams::new(SamplingStrategy::BeamSearch { beam_size: 5, patience: -1.0 });
    let words = words.replace('\0', " ");
    if !words.trim().is_empty() {
        p.set_initial_prompt(&format!("Names: {}.", words.trim()));
    }
    p.set_n_threads(std::thread::available_parallelism().map_or(4, |n| (n.get() / 2).clamp(2, 8)) as i32);
    p.set_language(Some("en"));
    p.set_no_context(true);
    p.set_suppress_blank(true);
    p.set_suppress_nst(true);
    p.set_print_progress(false);
    p.set_print_realtime(false);
    p.set_print_timestamps(false);
    // Whisper ignores clips under a second.
    let mut audio = audio.to_vec();
    audio.resize(audio.len().max(RATE * 5 / 4), 0.0);
    // The model normally works on a 30 s window (1500 steps). A short phrase needs only its own length and some slack.
    p.set_audio_ctx((audio.len() * 50 / RATE + 256).clamp(512, 1500) as i32);
    level(&mut audio);
    let mut s = ctx.create_state().map_err(fail)?;
    s.full(p, &audio).map_err(fail)?;
    let text: String = s.as_iter().filter(|g| g.no_speech_probability() < 0.7).filter_map(|g| g.to_str_lossy().ok().map(|t| t.into_owned())).collect();
    Ok(clean(&text))
}

/// Brings a quiet or distant voice up to a normal level.
fn level(audio: &mut [f32]) {
    let peak = audio.iter().fold(0f32, |m, s| m.max(s.abs()));
    if peak > 0.0005 {
        let gain = (0.8 / peak).min(40.0);
        audio.iter_mut().for_each(|s| *s *= gain);
    }
}

/// Drops sound notes such as "[BLANK_AUDIO]" or "(keyboard clicking)".
fn clean(raw: &str) -> String {
    let (mut out, mut depth) = (String::new(), 0);
    for c in raw.chars() {
        match c {
            '[' | '(' => depth += 1,
            ']' | ')' => depth = (depth - 1).max(0),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    let t = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().any(char::is_alphanumeric) { t } else { String::new() }
}

#[derive(Debug, PartialEq, Clone, Copy)]
enum Phase {
    Waiting,
    Speaking,
    /// Finished: a pause after speech, or too long without any.
    Over,
}

/// Decides when someone starts and stops talking from loudness alone, against the room's own noise.
struct Ear {
    floor: f32,
    loud: u32,
    quiet: u32,
    frames: u32,
    /// Frame at which speech began.
    began: Option<u32>,
}

impl Ear {
    fn new() -> Self {
        Ear { floor: 0.01, loud: 0, quiet: 0, frames: 0, began: None }
    }
    fn hear(&mut self, rms: f32) -> Phase {
        self.frames += 1;
        // Follow the room: down at once, up slowly, so speech itself barely moves it.
        self.floor = if rms < self.floor { rms } else { self.floor * 1.003 }.clamp(0.0002, 0.03);
        let speech = rms > (self.floor * 3.0).max(0.0025);
        self.loud = if speech { self.loud + 1 } else { 0 };
        self.quiet = if speech { 0 } else { self.quiet + 1 };
        if self.began.is_none() && self.loud >= 4 {
            self.began = Some(self.frames - self.loud);
        }
        match self.began {
            None if self.frames > 10_000 / 30 => Phase::Over,
            None => Phase::Waiting,
            Some(_) if self.quiet > 1_300 / 30 || self.frames > 60_000 / 30 => Phase::Over,
            Some(_) => Phase::Speaking,
        }
    }
}

/// Averages down to 16 kHz mono.
struct Mono {
    step: f64,
    at: f64,
    sum: f32,
    n: u32,
}

impl Mono {
    fn new(rate: u32) -> Self {
        Mono { step: RATE as f64 / rate as f64, at: 0.0, sum: 0.0, n: 0 }
    }
    fn push(&mut self, sample: f32, out: &mut Vec<f32>) {
        self.sum += sample;
        self.n += 1;
        self.at += self.step;
        while self.at >= 1.0 {
            self.at -= 1.0;
            out.push(self.sum / self.n.max(1) as f32);
            if self.at < 1.0 {
                (self.sum, self.n) = (0.0, 0);
            }
        }
    }
}

fn explain(e: impl std::fmt::Display) -> String {
    let e = e.to_string();
    if e.contains("0x80070005") || e.to_lowercase().contains("denied") {
        "Allow microphone access for desktop apps: Windows Settings, Privacy & security, Microphone.".into()
    } else {
        format!("The microphone did not start: {e}")
    }
}

/// Records until the speaker pauses. `None` when cancelled or nobody spoke.
fn record(on_heard: &Channel<Heard>) -> Result<Option<Vec<f32>>, String> {
    let dev = cpal::default_host().default_input_device().ok_or("No microphone found.")?;
    let cfg = dev.default_input_config().map_err(explain)?;
    let (channels, rate) = (cfg.channels().max(1) as usize, cfg.sample_rate().0);
    let (tx, rx) = mpsc::channel::<Result<Vec<f32>, String>>();
    let err = tx.clone();
    let failed = move |e: cpal::StreamError| drop(err.send(Err(explain(e))));
    macro_rules! open {
        ($t:ty, $conv:expr) => {
            dev.build_input_stream(
                &cfg.config(),
                move |d: &[$t], _: &_| drop(tx.send(Ok(d.chunks(channels).map(|c| c.iter().map($conv).sum::<f32>() / c.len() as f32).collect()))),
                failed,
                None,
            )
        };
    }
    let stream = match cfg.sample_format() {
        cpal::SampleFormat::F32 => open!(f32, |s| *s),
        cpal::SampleFormat::I16 => open!(i16, |s| *s as f32 / 32768.0),
        cpal::SampleFormat::I32 => open!(i32, |s| *s as f32 / 2147483648.0),
        f => return Err(format!("This microphone's format ({f}) is not supported.")),
    }
    .map_err(explain)?;
    stream.play().map_err(explain)?;

    let (mut audio, mut ear, mut mono, mut done) = (Vec::with_capacity(RATE * 20), Ear::new(), Mono::new(rate), 0);
    let (mut ready, mut shown) = (false, Instant::now());
    loop {
        match STOP.load(Ordering::SeqCst) {
            1 => break,
            2 => return Ok(None),
            _ => {}
        }
        let block = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(b) => b?,
            Err(mpsc::RecvTimeoutError::Timeout) if shown.elapsed() < Duration::from_secs(8) => continue,
            Err(_) => return Err("The microphone sends no sound. Check it is connected and not in use by another app.".into()),
        };
        if !ready {
            ready = true;
            let _ = on_heard.send(Heard::Ready);
        }
        block.into_iter().for_each(|s| mono.push(s, &mut audio));
        let mut phase = Phase::Waiting;
        while audio.len() - done >= FRAME && phase != Phase::Over {
            let rms = (audio[done..done + FRAME].iter().map(|s| s * s).sum::<f32>() / FRAME as f32).sqrt();
            done += FRAME;
            phase = ear.hear(rms);
            if shown.elapsed() > Duration::from_millis(90) {
                shown = Instant::now();
                let _ = on_heard.send(Heard::Level((rms / (ear.floor * 14.0).max(0.03)).min(1.0)));
            }
        }
        if phase == Phase::Over {
            break;
        }
    }
    let Some(began) = ear.began else { return Ok(None) };
    // Keep a third of a second before the first sound, so its start isn't clipped.
    let from = (began as usize * FRAME).saturating_sub(RATE / 3);
    Ok(Some(audio.split_off(from)))
}

/// Resolves with what was said, or an empty string after silence or a cancel.
#[tauri::command(async)]
pub fn voice_listen(app: AppHandle, words: String, on_heard: Channel<Heard>) -> Result<String, String> {
    let path = model_path(&app)?;
    if !installed(&path) {
        return Err("no-model".into());
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("The microphone is still closing. Try again in a second.".into());
    }
    STOP.store(0, Ordering::SeqCst);
    // Load the model while the person is still speaking.
    let load = std::thread::spawn(move || engine(&path));
    let heard = record(&on_heard);
    let _ = on_heard.send(Heard::Closed);
    let out = heard.and_then(|a| match a {
        None => Ok(String::new()),
        Some(a) => {
            let ctx = load.join().map_err(|_| "The voice model did not load.".to_string())??;
            let text = transcribe(&ctx, &a, &words)?;
            Ok(if STOP.load(Ordering::SeqCst) == 2 { String::new() } else { text })
        }
    });
    BUSY.store(false, Ordering::SeqCst);
    out
}

/// `keep`: finish now and use what was said. Otherwise drop it.
#[tauri::command]
pub fn voice_stop(keep: bool) {
    STOP.store(if keep { 1 } else { 2 }, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(ear: &mut Ear, rms: f32, ms: u32) -> Phase {
        (0..ms / 30).map(|_| ear.hear(rms)).last().unwrap()
    }

    #[test]
    fn hears_start_and_end() {
        // Quiet room, noisy room, faint microphone: (room, voice).
        for (room, voice) in [(0.0005, 0.05), (0.008, 0.06), (0.0003, 0.004)] {
            let mut e = Ear::new();
            assert_eq!(run(&mut e, room, 1500), Phase::Waiting, "{room}");
            assert_eq!(run(&mut e, voice, 900), Phase::Speaking);
            assert_eq!(run(&mut e, room, 900), Phase::Speaking, "a breath is not the end");
            assert_eq!(run(&mut e, voice, 600), Phase::Speaking);
            assert_eq!(run(&mut e, room, 1500), Phase::Over);
            assert!((48..=52).contains(&e.began.unwrap()));
        }
    }

    #[test]
    fn gives_up_on_silence_and_ignores_clicks() {
        let mut e = Ear::new();
        run(&mut e, 0.001, 3000);
        run(&mut e, 0.2, 60);
        assert_eq!(run(&mut e, 0.001, 3000), Phase::Waiting);
        assert_eq!(run(&mut e, 0.001, 5000), Phase::Over);
        assert!(e.began.is_none());
    }

    #[test]
    fn resamples_to_16k() {
        for rate in [16_000, 44_100, 48_000, 8_000] {
            let (mut m, mut out) = (Mono::new(rate), vec![]);
            (0..rate).for_each(|_| m.push(0.5, &mut out));
            assert!(out.len().abs_diff(RATE) <= 1, "{rate}: {}", out.len());
            assert!(out.iter().all(|s| (s - 0.5).abs() < 1e-4), "{rate}");
        }
    }

    #[test]
    fn cleans_notes() {
        assert_eq!(clean(" [BLANK_AUDIO]"), "");
        assert_eq!(clean(" (keys) Buy  milk tomorrow."), "Buy milk tomorrow.");
        assert_eq!(clean(" ..."), "");
    }

    /// Compares settings on the WAV files in TOPU_DIR, each with its words in a .txt beside it.
    #[test]
    #[ignore]
    fn voice_compare() {
        let ctx = engine(Path::new(&std::env::var("TOPU_MODEL").unwrap())).unwrap();
        let norm = |s: &str| s.to_lowercase().replace("p.m.", "pm").replace("10.30", "10:30").replace("6pm", "6 pm").replace("4pm", "4 pm").replace("five", "5").replace("two", "2").replace(|c: char| !c.is_alphanumeric() && c != ':', " ").split_whitespace().map(String::from).collect::<Vec<_>>();
        let mut files: Vec<_> = std::fs::read_dir(std::env::var("TOPU_DIR").unwrap()).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "wav")).collect();
        files.sort();
        for (name, known) in [("without word list", ""), ("with word list", "Dina, Rahul, Amit, Priya")] {
            let (mut wrong, mut words, t) = (0, 0, Instant::now());
            for f in &files {
                let b = std::fs::read(f).unwrap();
                let a: Vec<f32> = b[44..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
                let (want, got) = (norm(&std::fs::read_to_string(f.with_extension("txt")).unwrap()), norm(&transcribe(&ctx, &a, known).unwrap()));
                let mut row: Vec<usize> = (0..=got.len()).collect();
                for (i, w) in want.iter().enumerate() {
                    let mut diag = std::mem::replace(&mut row[0], i + 1);
                    for (j, g) in got.iter().enumerate() {
                        let next = (diag + (w != g) as usize).min(row[j] + 1).min(row[j + 1] + 1);
                        diag = std::mem::replace(&mut row[j + 1], next);
                    }
                }
                if !known.is_empty() && row[got.len()] > 0 {
                    println!("  {} -> {}", want.join(" "), got.join(" "));
                }
                wrong += row[got.len()];
                words += want.len();
            }
            println!("{name}: {wrong} of {words} words wrong, {:.2}s each", t.elapsed().as_secs_f32() / files.len() as f32);
        }
    }

    /// Transcribes 16 kHz mono 16-bit WAV files: set TOPU_MODEL and TOPU_WAVS (separated by ;).
    #[test]
    #[ignore]
    fn voice_files() {
        let t = Instant::now();
        let ctx = engine(Path::new(&std::env::var("TOPU_MODEL").unwrap())).unwrap();
        println!("loaded in {:?}", t.elapsed());
        for f in std::env::var("TOPU_WAVS").unwrap().split(';') {
            let b = std::fs::read(f).unwrap();
            let at = b.windows(4).position(|w| w == b"data").unwrap() + 8;
            let a: Vec<f32> = b[at..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
            let t = Instant::now();
            let text = transcribe(&ctx, &a, "");
            println!("{:.1}s of audio took {:.2}s: {:?}", a.len() as f32 / RATE as f32, t.elapsed().as_secs_f32(), text);
        }
    }
}
