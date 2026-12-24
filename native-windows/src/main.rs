#![windows_subsystem = "windows"]
use eframe::egui::{self, Color32, RichText};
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
    player: MediaPlayer,
    queue: MediaPlaybackList,
    tracks: Vec<PathBuf>,
    filter: String,
    library: bool,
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
            player,
            queue,
            tracks: vec![],
            filter: String::new(),
            library: false,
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
        if self.tracks.len() == 1 {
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
        let mut position = session.Position()?.Duration;
        let frame = egui::Frame::new().fill(PANEL).inner_margin(20);
        egui::TopBottomPanel::bottom("transport")
            .frame(frame)
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new(
                            self.tracks
                                .get(current)
                                .and_then(|p| p.file_stem())
                                .unwrap_or_default()
                                .to_string_lossy(),
                        )
                        .strong(),
                    )
                    .on_hover_text("Current track");
                    if ui.button("Previous").clicked() && current > 0 && current < self.tracks.len()
                    {
                        selected = Some(current - 1)
                    }
                    toggle |= ui
                        .add(
                            egui::Button::new(
                                RichText::new(if playing { "Pause" } else { "Play" })
                                    .color(Color32::BLACK),
                            )
                            .fill(CYAN),
                        )
                        .clicked();
                    if ui.button("Next").clicked() && current + 1 < self.tracks.len() {
                        selected = Some(current + 1)
                    }
                    ui.add(
                        egui::Slider::new(&mut volume, 0.0..=1.0)
                            .show_value(false)
                            .text("Volume"),
                    );
                });
                ui.horizontal(|ui| {
                    ui.label(clock(position));
                    ui.spacing_mut().slider_width = (ui.available_width() - 65.).max(60.);
                    if ui
                        .add(
                            egui::Slider::new(&mut position, 0..=duration.max(1)).show_value(false),
                        )
                        .changed()
                        && duration > 0
                    {
                        seek = Some(position)
                    }
                    ui.label(clock(duration));
                });
            });
        egui::SidePanel::left("navigation")
            .exact_width(192.)
            .frame(frame)
            .show(ctx, |ui| {
                ui.label(RichText::new("Cyanide").size(26.).strong().color(CYAN));
                ui.add_space(28.);
                for label in ["Home", "Search", "Library"] {
                    if ui
                        .selectable_label(
                            self.library && label == "Library" || !self.library && label == "Home",
                            label,
                        )
                        .clicked()
                    {
                        self.library = label != "Home";
                        self.filter.clear();
                        if label == "Search" {
                            ui.memory_mut(|m| m.request_focus("filter".into()));
                        }
                    }
                }
                ui.add_space(28.);
                ui.weak("PLAYBACK");
                if let Some(ms) = self.latency {
                    ui.label(format!("Playing after {ms} ms"));
                }
                if self.buffering {
                    ui.label("Buffering…");
                }
                ui.label(format!("Buffer events   {}", self.stalls));
            });
        egui::CentralPanel::default()
            .frame(
                egui::Frame::new()
                    .fill(Color32::from_rgb(6, 7, 10))
                    .inner_margin(28),
            )
            .show(ctx, |ui| {
                ui.heading(if self.library { "Library" } else { "Home" });
                ui.add_space(14.);
                ui.label("Drop audio files here to add them to the queue.");
                if !self.error.is_empty() {
                    ui.colored_label(Color32::LIGHT_RED, &self.error);
                }
                if self.library {
                    ui.add(
                        egui::TextEdit::singleline(&mut self.filter)
                            .id("filter".into())
                            .hint_text("Search local tracks"),
                    );
                }
                ui.add_space(20.);
                ui.strong("Up next");
                ui.separator();
                let query = self.filter.to_lowercase();
                egui::ScrollArea::vertical().show(ui, |ui| {
                    for (i, path) in self.tracks.iter().enumerate() {
                        let title = path.file_stem().unwrap_or_default().to_string_lossy();
                        if !query.is_empty() && !title.to_lowercase().contains(&query) {
                            continue;
                        }
                        if ui
                            .selectable_label(current == i, format!("{:02}      {}", i + 1, title))
                            .clicked()
                        {
                            selected = Some(i)
                        }
                    }
                });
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
    fn update(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        if let Err(e) = self.show(ctx) {
            self.error = e.to_string();
            egui::Window::new("Playback error").show(ctx, |ui| {
                ui.label(&self.error);
            });
        }
    }
}
fn main() -> eframe::Result {
    unsafe { RoInitialize(RO_INIT_SINGLETHREADED).expect("Windows Runtime initialization") };
    eframe::run_native(
        "Cyanide • Windows preview",
        eframe::NativeOptions {
            viewport: egui::ViewportBuilder::default()
                .with_inner_size([1080., 700.])
                .with_min_inner_size([740., 420.]),
            ..Default::default()
        },
        Box::new(|cc| {
            let mut style = (*cc.egui_ctx.style()).clone();
            style.visuals.selection.bg_fill = Color32::from_rgb(30, 65, 84);
            style.spacing.item_spacing = egui::vec2(10., 12.);
            cc.egui_ctx.set_style(style);
            Ok(Box::new(App::new()?))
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
