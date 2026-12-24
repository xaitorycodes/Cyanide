#![windows_subsystem = "windows"]
mod playlist;
mod shell;
mod state;
mod web;
use eframe::egui::{self, Color32};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use windows::{
    Foundation::{TimeSpan, Uri},
    Media::{
        Core::MediaSource,
        Playback::{
            MediaPlaybackItem, MediaPlaybackList, MediaPlaybackState as State, MediaPlayer,
        },
    },
    Win32::System::WinRT::{RO_INIT_SINGLETHREADED, RoInitialize},
    core::{HSTRING, Result},
};
const CYAN: Color32 = Color32::from_rgb(56, 232, 255);
const PANEL: Color32 = Color32::from_rgb(12, 14, 20);
struct App {
    host: web::Host,
    save_on_close: bool,
    player: MediaPlayer,
    queue: MediaPlaybackList,
    tracks: Vec<PathBuf>,
    filter: String,
    shell: shell::Shell,
    error: String,
    started: Option<Instant>,
    latency: Option<u128>,
    buffering: bool,
    stalls: u32,
}
fn clock(t: i64) -> String {
    let s = t.max(0) / 10000000;
    format!("{}:{:02}", s / 60, s % 60)
}
fn audio(path: &std::path::Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        matches!(
            e.to_ascii_lowercase().as_str(),
            "mp3" | "m4a" | "wav" | "flac" | "aac" | "wma" | "ogg" | "opus"
        )
    })
}
impl App {
    fn new() -> Result<Self> {
        let player = MediaPlayer::new()?;
        let queue = MediaPlaybackList::new()?;
        player.SetSource(&queue)?;
        Ok(Self {
            host: Default::default(),
            save_on_close: false,
            player,
            queue,
            tracks: vec![],
            filter: String::new(),
            shell: Default::default(),
            error: String::new(),
            started: None,
            latency: None,
            buffering: false,
            stalls: 0,
        })
    }
    fn play(&mut self, index: usize) -> Result<()> {
        let start = Instant::now();
        self.queue.MoveTo(index as u32)?;
        self.player.Play()?;
        self.started = Some(start);
        self.latency = None;
        self.stalls = 0;
        self.error.clear();
        Ok(())
    }
    fn add(&mut self, path: PathBuf) -> Result<()> {
        self.enqueue(path, true)
    }
    fn enqueue(&mut self, path: PathBuf, autoplay: bool) -> Result<()> {
        if !audio(&path) {
            self.error = "Choose a supported audio file".into();
            return Ok(());
        }
        let Ok(url) = url::Url::from_file_path(&path) else {
            return Ok(());
        };
        let uri = Uri::CreateUri(&HSTRING::from(url.as_str()))?;
        let item = MediaPlaybackItem::Create(&MediaSource::CreateFromUri(&uri)?)?;
        self.queue.Items()?.Append(&item)?;
        self.tracks.push(path);
        if autoplay && self.tracks.len() == 1 {
            self.play(0)?;
        }
        Ok(())
    }
    fn show(&mut self, ctx: &egui::Context) -> Result<()> {
        for file in ctx.input(|i| i.raw.dropped_files.clone()) {
            if let Some(p) = file.path {
                self.add(p)?
            }
        }
        let session = self.player.PlaybackSession()?;
        let state = session.PlaybackState()?;
        let playing = state == State::Playing;
        if playing && let Some(t) = self.started.take() {
            self.latency = Some(t.elapsed().as_millis())
        }
        if state == State::Buffering && !self.buffering && self.latency.is_some() {
            self.stalls += 1
        }
        self.buffering = state == State::Buffering;
        if self
            .started
            .is_some_and(|t| t.elapsed() > Duration::from_secs(10))
        {
            self.started = None;
            self.error = "Playback delayed. Check file access and codec support.".into()
        }
        if !self.tracks.is_empty() {
            ctx.request_repaint_after(Duration::from_millis(if self.started.is_some() {
                16
            } else if playing {
                200
            } else {
                750
            }));
        }
        let current = self.queue.CurrentItemIndex()? as usize;
        let mut selected = None;
        let mut toggle =
            ctx.input(|i| i.key_pressed(egui::Key::Space)) && !ctx.wants_keyboard_input();
        let mut volume = self.player.Volume()?;
        let mut seek = None;
        let duration = session.NaturalDuration()?.Duration;
        let position = session.Position()?.Duration;
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE)
            .show(ctx, |ui| {
                self.render(
                    ui,
                    current,
                    playing,
                    position,
                    duration,
                    &mut volume,
                    &mut toggle,
                    &mut seek,
                    &mut selected,
                );
            });
        if let Some(index) = selected {
            self.play(index)?
        } else if toggle && !self.tracks.is_empty() {
            if playing {
                self.player.Pause()?
            } else {
                self.player.Play()?
            }
        }
        if let Some(t) = seek {
            session.SetPosition(TimeSpan { Duration: t })?
        }
        if volume != self.player.Volume()? {
            self.player.SetVolume(volume)?
        }
        Ok(())
    }
}
impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        let size = ctx.screen_rect().size() * ctx.zoom_factor();
        let fit = (size.x / 880.).min(size.y / 620.).clamp(0.55, 1.);
        if (ctx.zoom_factor() - fit).abs() > 0.005 {
            ctx.set_zoom_factor(fit);
        }
        if ctx.input_mut(|i| i.consume_key(egui::Modifiers::CTRL, egui::Key::B)) {
            self.shell.collapsed = !self.shell.collapsed;
        }
        if let Err(e) = self.show(ctx) {
            self.error = e.to_string();
            egui::Window::new("Playback error").show(ctx, |ui| {
                ui.label(&self.error);
            });
        }
        self.host.sync(frame, ctx);
    }
    fn on_exit(&mut self) {
        if self.save_on_close {
            if let Err(e) = self.save_library() {
                eprintln!("Cannot save library: {e}")
            }
        }
    }
}
fn main() -> eframe::Result {
    unsafe { RoInitialize(RO_INIT_SINGLETHREADED).expect("Windows Runtime initialization") };
    eframe::run_native(
        "Cyanide • Windows preview",
        eframe::NativeOptions {
            viewport: egui::ViewportBuilder::default()
                .with_icon(
                    eframe::icon_data::from_png_bytes(include_bytes!(
                        "../../public/cyanide-icon.png"
                    ))
                    .expect("bundled logo"),
                )
                .with_decorations(false)
                .with_inner_size([1080., 700.])
                .with_min_inner_size([880., 600.]),
            ..Default::default()
        },
        Box::new(|cc| {
            shell::fonts(&cc.egui_ctx);
            let mut style = (*cc.egui_ctx.style()).clone();
            style.visuals.selection.bg_fill = Color32::from_rgb(30, 65, 84);
            style.spacing.item_spacing = egui::vec2(10., 12.);
            cc.egui_ctx.set_style(style);
            let mut app = App::new()?;
            match app.restore() {
                Ok(()) => app.save_on_close = true,
                Err(e) => {
                    app.error = format!(
                        "Could not restore library. Saving disabled to protect your data. {e}"
                    )
                }
            }
            Ok(Box::new(app))
        }),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timestamp() {
        assert_eq!(clock(-1), "0:00");
        assert_eq!(clock(615000000), "1:01")
    }
    #[test]
    fn file_types() {
        assert!(audio("track.FLAC".as_ref()));
        assert!(!audio("song.mp3.exe".as_ref()))
    }
    #[test]
    fn empty_player() {
        unsafe { RoInitialize(RO_INIT_SINGLETHREADED).unwrap() };
        let app = App::new().unwrap();
        let s = app.player.PlaybackSession().unwrap();
        s.Position().unwrap();
        s.NaturalDuration().unwrap();
        app.queue.CurrentItemIndex().unwrap();
    }
}
#[cfg(test)]
#[test]
fn silent_queue_transition() -> Result<()> {
    unsafe { RoInitialize(RO_INIT_SINGLETHREADED)? };
    let mut app = App::new()?;
    app.player.CommandManager()?.SetIsEnabled(false)?;
    app.player.SetIsMuted(true)?;
    let path = std::env::temp_dir().join(format!("cyanide-test-{} #1.wav", std::process::id()));
    let mut bytes = b"RIFF".to_vec();
    bytes.extend(32036u32.to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    for n in [16u32, 65537, 16000, 32000, 1048578] {
        bytes.extend(n.to_le_bytes());
    }
    bytes.extend(b"data");
    bytes.extend(32000u32.to_le_bytes());
    bytes.resize(32044, 0);
    std::fs::write(&path, bytes).unwrap();
    let start = Instant::now();
    app.add(path.clone())?;
    app.add(path.clone())?;
    let session = app.player.PlaybackSession()?;
    let mut observed = [false; 2];
    while start.elapsed() < Duration::from_secs(6) {
        // The application runs the STA message pump through winit.
        unsafe {
            use windows::Win32::UI::WindowsAndMessaging::*;
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&msg);
            }
        }
        if session.PlaybackState()? == State::Playing && session.Position()?.Duration > 0 {
            let i = app.queue.CurrentItemIndex()? as usize;
            if i < 2 && !observed[i] {
                println!("item {i} position advancing at {:?}", start.elapsed());
                observed[i] = true;
            }
            if observed[1] {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    app.player.Close()?;
    drop(app);
    let _ = std::fs::remove_file(path);
    assert_eq!(observed, [true, true]);
    Ok(())
}
