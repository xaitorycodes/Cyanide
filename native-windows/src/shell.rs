use super::*;
use egui::{
    Align2, FontFamily, FontId, Rect, Response, Sense, Ui, ViewportCommand as Cmd, pos2, vec2,
};
const WHITE: Color32 = Color32::WHITE;
const DIM: Color32 = Color32::from_gray(152);
const DARK: Color32 = Color32::from_rgb(8, 10, 16);
const TILE: Color32 = Color32::from_rgb(25, 29, 39);
const NAV: [(&str, &str); 9] = [
    ("Home", "Home"),
    ("Search", "Search"),
    ("Library", "Library"),
    ("Sliders", "Audio Lab"),
    ("Radio", "Listen Together"),
    ("Mic", "Identify"),
    ("User", "Profile"),
    ("ChartColumn", "Stats"),
    ("Settings", "Settings"),
];
#[derive(Default)]
pub struct Shell {
    tab: usize,
    pub(super) collapsed: bool,
    pub(super) black: bool,
    web_open: bool,
    aod: bool,
    icons: Option<egui::TextureHandle>,
    logo: Option<egui::TextureHandle>,
    pub(super) liked: std::collections::HashSet<usize>,
    pub(super) playlist: Vec<playlist::Entry>,
    matches: Vec<Option<usize>>,
    indexed: Option<usize>,
    glow: Option<egui::TextureHandle>,
    last_volume: f64,
}
fn rect(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect::from_min_size(pos2(x, y), vec2(w, h))
}
fn fill(ui: &Ui, r: Rect, radius: u8, c: Color32) {
    if c == CYAN {
        let mut mesh = egui::Mesh::default();
        let radius = (radius as f32).min(r.height() / 2.).min(r.width() / 2.);
        let mut vertex = |p: egui::Pos2| {
            let f = ((p.x - r.left()) + (p.y - r.top())) / (r.width() + r.height());
            let a = [56., 232., 255.];
            let b = [91., 140., 255.];
            let d = [129., 140., 248.];
            let blend = |i: usize| {
                if f < 0.52 {
                    (a[i] + (b[i] - a[i]) * f / 0.52) as u8
                } else {
                    (b[i] + (d[i] - b[i]) * (f - 0.52) / 0.48) as u8
                }
            };
            mesh.colored_vertex(p, Color32::from_rgb(blend(0), blend(1), blend(2)));
        };
        vertex(r.center());
        for (j, corner) in [
            r.right_bottom(),
            r.left_bottom(),
            r.left_top(),
            r.right_top(),
        ]
        .iter()
        .enumerate()
        {
            let center = *corner
                + vec2(
                    if j == 1 || j == 2 { radius } else { -radius },
                    if j < 2 { -radius } else { radius },
                );
            for n in 0..=10 {
                let angle = (j as f32 + n as f32 / 10.) * std::f32::consts::FRAC_PI_2;
                vertex(center + vec2(angle.cos(), angle.sin()) * radius);
            }
        }
        for i in 1..=44 {
            mesh.add_triangle(0, i, 1 + i % 44)
        }
        ui.painter().add(mesh);
        return;
    }
    ui.painter().rect_filled(r, radius, c);
}
fn text(ui: &Ui, r: Rect, s: &str, size: f32, bold: bool, color: Color32, center: bool) {
    let font = FontId::new(
        size,
        if bold {
            FontFamily::Name("bold".into())
        } else {
            FontFamily::Proportional
        },
    );
    let (p, a) = if center {
        (r.center(), Align2::CENTER_CENTER)
    } else {
        (r.left_center(), Align2::LEFT_CENTER)
    };
    ui.painter()
        .with_clip_rect(r.intersect(ui.clip_rect()))
        .text(p, a, s, font, color);
}
fn hit(ui: &mut Ui, r: Rect, name: &str) -> Response {
    let h = ui.allocate_rect(r, Sense::click()).on_hover_text(name);
    if h.hovered() {
        fill(ui, r, 8, Color32::from_black_alpha(38))
    }
    h.on_hover_cursor(egui::CursorIcon::PointingHand)
}
fn texture(ctx: &egui::Context, name: &str, b: &[u8]) -> egui::TextureHandle {
    let img = image::load_from_memory(b).unwrap().into_rgba8();
    ctx.load_texture(
        name,
        egui::ColorImage::from_rgba_unmultiplied([img.width() as _, img.height() as _], &img),
        Default::default(),
    )
}
pub fn fonts(ctx: &egui::Context) {
    let mut f = egui::FontDefinitions::default();
    for (name, file) in [("regular", "segoeui.ttf"), ("bold", "segoeuib.ttf")] {
        let family = FontFamily::Name(name.into());
        let mut list = f.families[&FontFamily::Proportional].clone();
        if let Ok(data) = std::fs::read(
            std::path::PathBuf::from(std::env::var_os("WINDIR").unwrap_or_default())
                .join("Fonts")
                .join(file),
        ) {
            f.font_data
                .insert(name.into(), egui::FontData::from_owned(data).into());
            list.insert(0, name.into());
        }
        f.families.insert(family, list.clone());
        if name == "regular" {
            f.families.insert(FontFamily::Proportional, list);
        }
    }
    ctx.set_fonts(f);
}
fn icon(ui: &Ui, id: egui::TextureId, r: Rect, key: &str, size: f32, c: Color32) {
    let names = include_str!("../assets/icons.txt");
    let n = names.split_whitespace().count() as f32;
    let i = names.split_whitespace().position(|x| x == key).unwrap() as f32;
    ui.painter().image(
        id,
        Rect::from_center_size(r.center(), vec2(size, size)),
        rect(i / n, 0., 1. / n, 1.),
        c,
    );
}
fn greeting() -> &'static str {
    let hour = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() }.wHour;
    match hour {
        0..5 => "Good night",
        5..12 => "Good morning",
        12..18 => "Good afternoon",
        _ => "Good evening",
    }
}
fn pill(ui: &mut Ui, r: Rect, label: &str, active: bool) -> bool {
    fill(
        ui,
        r,
        20,
        if active { CYAN } else { Color32::from_gray(43) },
    );
    text(
        ui,
        r,
        label,
        13.,
        true,
        if active { DARK } else { WHITE },
        true,
    );
    hit(ui, r, label).clicked()
}
fn slider(ui: &mut Ui, r: Rect, value: f32) -> Option<f32> {
    let response = ui.allocate_rect(r, Sense::click_and_drag());
    let bar = rect(r.left(), r.center().y - 2., r.width(), 4.);
    fill(ui, bar, 2, Color32::from_gray(58));
    let end = bar.width() * value.clamp(0., 1.);
    fill(ui, rect(bar.left(), bar.top(), end, 4.), 2, CYAN);
    if response.hovered() || response.dragged() {
        ui.painter()
            .circle_filled(pos2(bar.left() + end, bar.center().y), 5., WHITE);
    }
    response
        .interact_pointer_pos()
        .map(|p| ((p.x - r.left()) / r.width()).clamp(0., 1.))
}
impl App {
    pub fn render(
        &mut self,
        ui: &mut Ui,
        current: usize,
        playing: bool,
        position: i64,
        duration: i64,
        volume: &mut f64,
        toggle: &mut bool,
        seek: &mut Option<i64>,
        selected: &mut Option<usize>,
    ) {
        let ctx = ui.ctx().clone();
        let id = self
            .shell
            .icons
            .get_or_insert_with(|| texture(&ctx, "icons", include_bytes!("../assets/icons.png")))
            .id();
        let logo = self
            .shell
            .logo
            .get_or_insert_with(|| {
                texture(
                    &ctx,
                    "logo",
                    include_bytes!("../../public/cyanide-icon.png"),
                )
            })
            .id();
        let draw = |ui: &Ui, r, key, size, color| icon(ui, id, r, key, size, color);
        let w = ui.max_rect().width();
        let h = ui.max_rect().height();
        let sidebar = if self.shell.collapsed { 68. } else { 238. };
        let footer = h - 82.;
        fill(ui, rect(0., 0., w, h), 0, DARK);
        if !ctx.wants_keyboard_input() {
            if ctx.input_mut(|i| i.consume_key(egui::Modifiers::CTRL, egui::Key::ArrowRight)) {
                let _ = self.queue.MoveNext();
            }
            if ctx.input_mut(|i| i.consume_key(egui::Modifiers::CTRL, egui::Key::ArrowLeft)) {
                let _ = self.queue.MovePrevious();
            }
        }
        if self.shell.aod {
            ctx.request_repaint_after(Duration::from_secs(1));
            fill(ui, ui.max_rect(), 0, Color32::BLACK);
            let time = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
            let day = [
                "Sunday",
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
            ][time.wDayOfWeek as usize];
            let month = [
                "",
                "January",
                "February",
                "March",
                "April",
                "May",
                "June",
                "July",
                "August",
                "September",
                "October",
                "November",
                "December",
            ][time.wMonth as usize];
            let mid = w / 2.;
            let track = self.tracks.get(current);
            let y = h / 2. - if track.is_some() { 205. } else { 90. };
            text(
                ui,
                rect(mid - 230., y, 460., 152.),
                &format!("{:02}:{:02}", time.wHour, time.wMinute),
                128.,
                true,
                Color32::from_gray(232),
                true,
            );
            text(
                ui,
                rect(mid - 200., y + 155., 400., 28.),
                &format!("{day}, {month} {}", time.wDay),
                16.,
                true,
                DIM,
                true,
            );
            if let Some(track) = track {
                let top = y + 216.;
                fill(ui, rect(mid - 224., top, 448., 206.), 24, PANEL);
                let art = rect(mid - 204., top + 20., 56., 56.);
                fill(ui, art, 14, TILE);
                draw(ui, art, "Music", 28., CYAN);
                text(
                    ui,
                    rect(mid - 130., top + 20., 320., 56.),
                    &track.file_stem().unwrap_or_default().to_string_lossy(),
                    20.,
                    true,
                    WHITE,
                    false,
                );
                if let Some(v) = slider(
                    ui,
                    rect(mid - 204., top + 82., 408., 18.),
                    position as f32 / duration.max(1) as f32,
                ) && duration > 0
                {
                    *seek = Some((v as f64 * duration as f64) as i64)
                }
                text(
                    ui,
                    rect(mid - 204., top + 100., 65., 20.),
                    &clock(position),
                    12.,
                    false,
                    DIM,
                    false,
                );
                text(
                    ui,
                    rect(mid + 162., top + 100., 52., 20.),
                    &clock(duration),
                    12.,
                    false,
                    DIM,
                    true,
                );
                for (i, key) in [
                    "SkipBack",
                    if playing { "Pause" } else { "Play" },
                    "SkipForward",
                ]
                .iter()
                .enumerate()
                {
                    let r = rect(mid - 96. + 68. * i as f32, top + 130., 56., 56.);
                    if i == 1 {
                        fill(ui, r, 28, WHITE)
                    }
                    draw(ui, r, key, 24., if i == 1 { DARK } else { WHITE });
                    if hit(ui, r, key).clicked() {
                        match i {
                            0 => {
                                let _ = self.queue.MovePrevious();
                            }
                            1 => *toggle = true,
                            _ => {
                                let _ = self.queue.MoveNext();
                            }
                        }
                    }
                }
            }
            text(
                ui,
                rect(0., h - 55., w, 24.),
                "Space to play/pause · Ctrl+← / Ctrl+→ to skip · Esc to exit",
                12.,
                false,
                DIM,
                true,
            );
            if pill(ui, rect(w - 126., 36., 82., 36.), "×   Exit", false)
                || ctx.input(|i| i.key_pressed(egui::Key::Escape))
            {
                self.shell.aod = false;
            }
            return;
        }
        let drag = ui.allocate_rect(rect(0., 0., w, 56.), Sense::click_and_drag());
        let max = ctx.input(|i| i.viewport().maximized.unwrap_or(false));
        if drag.drag_started() {
            ctx.send_viewport_cmd(Cmd::StartDrag)
        }
        if drag.double_clicked() {
            ctx.send_viewport_cmd(Cmd::Maximized(!max))
        }
        let r = rect(10., 10., 36., 36.);
        draw(
            ui,
            r,
            if self.shell.collapsed {
                "PanelLeftOpen"
            } else {
                "PanelLeftClose"
            },
            19.,
            DIM,
        );
        if hit(ui, r, "Toggle sidebar").clicked() {
            self.shell.collapsed = !self.shell.collapsed
        }
        ui.painter()
            .image(logo, rect(54., 14., 28., 28.), rect(0., 0., 1., 1.), WHITE);
        text(
            ui,
            rect(90., 0., 95., 56.),
            "Cyanide",
            16.,
            true,
            WHITE,
            false,
        );
        if hit(ui, rect(50., 8., 125., 40.), "Cyanide Home").clicked() {
            self.shell.tab = 0;
        }
        let width = (w - 460.).min(540.);
        let search = rect((w - width) / 2., 8., width, 40.);
        fill(ui, search, 20, TILE);
        draw(
            ui,
            rect(search.left() + 8., 8., 32., 40.),
            "Search",
            20.,
            DIM,
        );
        let field = ui.put(
            search.shrink2(vec2(44., 9.)),
            egui::TextEdit::singleline(&mut self.filter)
                .frame(false)
                .desired_width(width)
                .hint_text("Search songs, artists, albums…"),
        );
        if field.changed() {
            self.shell.tab = 1;
        }
        let moon = rect(w - 216., 10., 36., 36.);
        draw(ui, moon, "MoonStar", 19., DIM);
        if hit(ui, moon, "Always-On Display").clicked() {
            self.shell.aod = true;
        }
        let profile = rect(w - 174., 12., 32., 32.);
        fill(ui, profile, 16, TILE);
        draw(ui, profile, "UserRound", 18., WHITE);
        if hit(ui, profile, "Profile").clicked() {
            self.shell.tab = 6;
        }
        for (i, (key, cmd)) in [
            ("Minus", Cmd::Minimized(true)),
            ("Square", Cmd::Maximized(!max)),
            ("X", Cmd::Close),
        ]
        .into_iter()
        .enumerate()
        {
            let r = rect(w - 138. + i as f32 * 46., 0., 46., 56.);
            draw(ui, r, key, 16., DIM);
            if hit(ui, r, key).clicked() {
                ctx.send_viewport_cmd(cmd)
            }
        }
        let mut import = false;
        let mut pick = false;
        for (i, (key, label)) in NAV.iter().enumerate() {
            let y = 66.
                + 38. * i as f32
                + if i >= 3 {
                    if sidebar > 100. { 39. } else { 16. }
                } else {
                    0.
                };
            let r = rect(10., y, sidebar - 20., 36.);
            let active = i == self.shell.tab;
            if active {
                fill(ui, r, 8, Color32::from_gray(34))
            }
            draw(
                ui,
                rect(if sidebar > 100. { 20. } else { 23. }, y, 22., 36.),
                key,
                20.,
                if active { CYAN } else { DIM },
            );
            if sidebar > 100. {
                text(
                    ui,
                    rect(52., y, 165., 36.),
                    label,
                    14.,
                    active,
                    if active { WHITE } else { DIM },
                    false,
                )
            }
            if hit(ui, r, label).clicked() {
                self.shell.tab = i;
                if i == 1 {
                    field.request_focus()
                }
            }
        }
        for y in [186., 458.] {
            fill(ui, rect(0., y, sidebar, 1.), 0, Color32::from_gray(26))
        }
        if sidebar > 100. {
            text(
                ui,
                rect(22., 190., 160., 25.),
                "CYANIDE",
                11.,
                true,
                DIM,
                false,
            );
            text(
                ui,
                rect(16., 463., 150., 26.),
                "PLAYLISTS",
                11.,
                true,
                DIM,
                false,
            );
            let r = rect(193., 462., 30., 28.);
            draw(ui, r, "Plus", 18., DIM);
            if hit(ui, r, "Import playlists").clicked() {
                import = true;
            }
        }
        for (i, key, label) in [
            (9, "Heart", "Liked Songs"),
            (10, "ListMusic", "Imported playlist"),
        ] {
            if i == 10 && self.shell.playlist.is_empty() {
                continue;
            }
            let y = 496. + (i - 9) as f32 * 48.;
            if y + 42. > footer {
                continue;
            }
            let tile = rect(16., y, 36., 36.);
            fill(ui, tile, 6, CYAN);
            draw(ui, tile, key, 19., DARK);
            if sidebar > 100. {
                text(ui, rect(62., y, 164., 36.), label, 14., true, WHITE, false)
            }
            if hit(ui, rect(10., y - 3., sidebar - 20., 42.), label).clicked() {
                self.shell.tab = i
            }
        }
        fill(
            ui,
            rect(sidebar, 56., w - sidebar, footer - 56.),
            0,
            if self.shell.black {
                Color32::BLACK
            } else {
                Color32::from_rgb(10, 12, 18)
            },
        );
        let x = sidebar + 36.;
        let cw = w - x - 36.;
        if self.shell.indexed != Some(self.tracks.len()) {
            self.shell.matches = playlist::match_files(&self.shell.playlist, &self.tracks);
            self.shell.indexed = Some(self.tracks.len());
        }
        if self.shell.tab == 0 && !self.shell.black {
            let glow = self.shell.glow.get_or_insert_with(|| {
                let mut img = egui::ColorImage::new([96, 48], DARK);
                for (i, c) in img.pixels.iter_mut().enumerate() {
                    let dx = ((i % 96) as f32 / 96. - 0.20) / 0.68;
                    let dy = (i / 96) as f32 / 42.;
                    let factor = (1. - (dx * dx + dy * dy).sqrt()).max(0.).powi(2);
                    *c = Color32::from_rgb(
                        10 + (factor * 10.) as u8,
                        12 + (factor * 39.) as u8,
                        18 + (factor * 47.) as u8,
                    );
                }
                ctx.load_texture("atmosphere", img, Default::default())
            });
            ui.painter().image(
                glow.id(),
                rect(sidebar, 56., w - sidebar, 280.),
                rect(0., 0., 1., 1.),
                WHITE,
            );
        }
        let content = rect(x, 80., cw, footer - 92.);
        let tab = self.shell.tab;
        if tab != 8 {
            self.shell.web_open = false;
        }
        let mut next_tab = None;
        ui.scope_builder(egui::UiBuilder::new().max_rect(content), |ui| {
            ui.set_clip_rect(content);
            egui::ScrollArea::vertical()
                .id_salt(tab)
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    let y = ui.cursor().top();
                    let title = match tab {
                        0 => greeting(),
                        9 => "Liked Songs",
                        10 => "Imported playlist",
                        _ => NAV[tab].1,
                    };
                    text(ui, rect(x, y, cw, 52.), title, 35., true, WHITE, false);
                    let mut top = y + 74.;
                    if tab == 0 {
                        if cw > 630. {
                            for (j, (key, name)) in [
                                ("Shuffle", "Shuffle"),
                                ("Sparkles", "Recap"),
                                ("UserPlus", "Connect"),
                            ]
                            .iter()
                            .enumerate()
                            {
                                let r = rect(x + cw - 326. + j as f32 * 111., y + 6., 104., 40.);
                                fill(ui, r, 20, if j == 0 { CYAN } else { TILE });
                                let color = if j == 0 { DARK } else { WHITE };
                                draw(ui, rect(r.left() + 10., r.top(), 22., 40.), key, 18., color);
                                text(
                                    ui,
                                    rect(r.left() + 36., r.top(), 68., 40.),
                                    name,
                                    14.,
                                    true,
                                    color,
                                    false,
                                );
                                if hit(ui, r, name).clicked() {
                                    match j {
                                        0 if !self.tracks.is_empty() => {
                                            let enabled =
                                                !self.queue.ShuffleEnabled().unwrap_or(false);
                                            if self.queue.SetShuffleEnabled(enabled).is_ok() {
                                                *selected = Some(0);
                                            }
                                        }
                                        0 => pick = true,
                                        1 => next_tab = Some(7),
                                        _ => next_tab = Some(6),
                                    }
                                }
                            }
                        }
                        let mut left = x;
                        for label in [
                            "All", "Relax", "Focus", "Energize", "Workout", "Commute", "Charts",
                            "Spotify",
                        ] {
                            let width = label.len() as f32 * 7. + 28.;
                            if left + width > x + cw {
                                break;
                            }
                            let r = rect(left, y + 66., width, 32.);
                            if label == "All" {
                                fill(ui, r, 16, WHITE);
                                text(ui, r, label, 13., true, DARK, true)
                            } else {
                                fill(ui, r, 16, TILE);
                                text(ui, r, label, 13., false, DIM, true);
                                ui.allocate_rect(r, Sense::hover())
                                    .on_hover_text("Online feed unavailable in this preview");
                            }
                            left += width + 8.;
                        }
                        top = y + 130.;
                        if self.tracks.is_empty() {
                            fill(
                                ui,
                                rect(x, top, cw, 204.),
                                18,
                                Color32::from_rgb(18, 22, 32),
                            );
                            text(
                                ui,
                                rect(x, top + 34., cw, 38.),
                                "Let's find you some music",
                                25.,
                                true,
                                WHITE,
                                true,
                            );
                            text(
                                ui,
                                rect(x, top + 82., cw, 24.),
                                "Search for a song or bring in your playlists.",
                                14.,
                                false,
                                DIM,
                                true,
                            );
                            if pill(
                                ui,
                                rect(x + cw / 2. - 128., top + 126., 98., 40.),
                                "Search",
                                true,
                            ) {
                                next_tab = Some(1);
                                field.request_focus()
                            }
                            if pill(
                                ui,
                                rect(x + cw / 2. - 20., top + 126., 148., 40.),
                                "Import playlists",
                                false,
                            ) {
                                import = true;
                            }
                            top += 236.;
                        } else {
                            let cols = if w >= 1280. { 3 } else { 2 };
                            let tw = (cw + 12.) / cols as f32 - 12.;
                            for (i, path) in self.tracks.iter().take(6).enumerate() {
                                let r = rect(
                                    x + (i % cols) as f32 * (tw + 12.),
                                    top + (i / cols) as f32 * 76.,
                                    tw,
                                    64.,
                                );
                                fill(ui, r, 8, TILE);
                                draw(ui, rect(r.left(), r.top(), 64., 64.), "Music", 28., CYAN);
                                let name = path.file_stem().unwrap_or_default().to_string_lossy();
                                text(
                                    ui,
                                    rect(r.left() + 68., r.top(), tw - 78., 64.),
                                    &name,
                                    15.,
                                    true,
                                    if current == i { CYAN } else { WHITE },
                                    false,
                                );
                                if hit(ui, r, &name).clicked() {
                                    if current == i {
                                        *toggle = true
                                    } else {
                                        *selected = Some(i)
                                    }
                                }
                            }
                            top += self.tracks.len().min(6).div_ceil(cols) as f32 * 76. + 20.;
                        }
                        let tw = (cw - 28.) / 3.;
                        for (i, (note, c)) in [
                            ("EQ, spatial effects & crossfade", CYAN),
                            (
                                "Sync playback with friends",
                                Color32::from_rgb(52, 211, 153),
                            ),
                            (
                                "Find what's playing nearby",
                                Color32::from_rgb(167, 139, 250),
                            ),
                        ]
                        .iter()
                        .enumerate()
                        {
                            let r = rect(x + i as f32 * (tw + 14.), top, tw, 112.);
                            fill(ui, r, 16, c.gamma_multiply(0.11));
                            let (key, name) = NAV[i + 3];
                            let badge = rect(r.left() + 16., top + 12., 32., 32.);
                            fill(ui, badge, 8, Color32::from_gray(43));
                            draw(ui, badge, key, 18., *c);
                            text(
                                ui,
                                rect(r.left() + 16., top + 50., tw - 20., 28.),
                                name,
                                18.,
                                true,
                                WHITE,
                                false,
                            );
                            text(
                                ui,
                                rect(r.left() + 16., top + 78., tw - 20., 22.),
                                note,
                                12.,
                                false,
                                DIM,
                                false,
                            );
                            if hit(ui, r, name).clicked() {
                                next_tab = Some(i + 3)
                            }
                        }
                        top += 134.;
                    }
                    if matches!(tab, 1 | 2 | 9 | 10) {
                        if pill(ui, rect(x, top, 130., 36.), "Add local files", true) {
                            pick = true
                        }
                        if pill(
                            ui,
                            rect(x + 142., top, 143., 36.),
                            "Import playlists",
                            false,
                        ) {
                            import = true
                        }
                        top += 54.;
                        if tab == 10 {
                            let matched = self.shell.matches.iter().flatten().count();
                            text(
                                ui,
                                rect(x, top, cw, 32.),
                                &format!(
                                    "{matched} of {} tracks matched to local files",
                                    self.shell.playlist.len()
                                ),
                                14.,
                                false,
                                DIM,
                                false,
                            );
                            top += 40.;
                        }
                        let count = if tab == 10 {
                            self.shell.playlist.len()
                        } else {
                            self.tracks.len()
                        };
                        for j in 0..count {
                            let (name, index) = if tab == 10 {
                                let entry = &self.shell.playlist[j];
                                (entry.label.clone(), self.shell.matches[j])
                            } else {
                                (
                                    self.tracks[j]
                                        .file_stem()
                                        .unwrap_or_default()
                                        .to_string_lossy()
                                        .into_owned(),
                                    Some(j),
                                )
                            };
                            if tab == 1
                                && !name.to_lowercase().contains(&self.filter.to_lowercase())
                                || tab == 9 && !self.shell.liked.contains(&j)
                            {
                                continue;
                            }
                            let r = rect(x, top, cw, 42.);
                            top += 44.;
                            if !ui.is_rect_visible(r) {
                                continue;
                            }
                            let active = index == Some(current);
                            if active {
                                fill(ui, r, 8, TILE)
                            }
                            text(
                                ui,
                                rect(x + 12., r.top(), cw - 115., 42.),
                                &name,
                                15.,
                                active,
                                if active { CYAN } else { WHITE },
                                false,
                            );
                            if let Some(index) = index {
                                if hit(ui, r, &name).clicked() {
                                    if active {
                                        *toggle = true
                                    } else {
                                        *selected = Some(index)
                                    }
                                }
                            } else {
                                text(
                                    ui,
                                    rect(x + cw - 98., r.top(), 98., 42.),
                                    "Missing file",
                                    13.,
                                    false,
                                    DIM,
                                    false,
                                );
                            }
                        }
                        if count == 0 {
                            text(
                                ui,
                                rect(x, top, cw, 38.),
                                "Drop local audio files here to get started.",
                                15.,
                                false,
                                DIM,
                                false,
                            );
                        }
                    } else if tab == 8 {
                        text(
                            ui,
                            rect(x, top, cw, 20.),
                            "Appearance",
                            13.,
                            true,
                            DIM,
                            false,
                        );
                        top += 30.;
                        for (label, note, val) in [
                            ("Hide sidebar", "Ctrl+B", &mut self.shell.collapsed),
                            (
                                "Pure black",
                                "Darker background for OLED screens.",
                                &mut self.shell.black,
                            ),
                        ] {
                            let row = rect(x, top, cw, 60.);
                            fill(ui, row, 12, TILE);
                            text(
                                ui,
                                rect(x + 16., top + 7., cw - 100., 23.),
                                label,
                                15.,
                                true,
                                WHITE,
                                false,
                            );
                            text(
                                ui,
                                rect(x + 16., top + 30., cw - 100., 20.),
                                note,
                                13.,
                                false,
                                DIM,
                                false,
                            );
                            let switch = rect(x + cw - 62., top + 18., 44., 24.);
                            fill(
                                ui,
                                switch,
                                12,
                                if *val { CYAN } else { Color32::from_gray(63) },
                            );
                            ui.painter().circle_filled(
                                pos2(
                                    switch.left() + if *val { 32. } else { 12. },
                                    switch.center().y,
                                ),
                                9.,
                                WHITE,
                            );
                            if hit(ui, row, label).clicked() {
                                *val = !*val
                            }
                            top += 64.;
                        }
                        top += 10.;
                        let title = if self.host.ready() {
                            "WebView2 connected"
                        } else {
                            "WebView2 diagnostic"
                        };
                        text(
                            ui,
                            rect(x, top, cw - 145., 38.),
                            title,
                            15.,
                            true,
                            WHITE,
                            false,
                        );
                        if pill(
                            ui,
                            rect(x + cw - 130., top, 130., 36.),
                            if self.shell.web_open {
                                "Close panel"
                            } else {
                                "Open panel"
                            },
                            false,
                        ) {
                            self.shell.web_open = !self.shell.web_open
                        }
                        top += 46.;
                        if self.shell.web_open {
                            let area = rect(x, top, cw, 84.).intersect(content);
                            if let Some(err) = &self.host.failure {
                                text(ui, area, err, 13., false, DIM, false);
                            }
                            if area.height() >= 54. && self.error.is_empty() {
                                self.host.area = Some(area);
                            } else {
                                text(
                                    ui,
                                    area,
                                    "Scroll to show the full panel.",
                                    14.,
                                    false,
                                    DIM,
                                    false,
                                );
                            }
                            top += 88.;
                        }
                    } else if tab == 3 {
                        let speed = self
                            .player
                            .PlaybackSession()
                            .and_then(|s| s.PlaybackRate())
                            .unwrap_or(1.);
                        fill(ui, rect(x, top, cw, 152.), 16, TILE);
                        text(
                            ui,
                            rect(x + 20., top + 14., cw - 40., 28.),
                            "Tempo",
                            18.,
                            true,
                            WHITE,
                            false,
                        );
                        text(
                            ui,
                            rect(x + cw - 92., top + 14., 80., 28.),
                            &format!("{speed:.2}x"),
                            16.,
                            true,
                            CYAN,
                            true,
                        );
                        let mut next = slider(
                            ui,
                            rect(x + 20., top + 52., cw - 40., 24.),
                            ((speed - 0.5) / 1.5) as f32,
                        )
                        .map(|v| (10. + v as f64 * 30.).round() / 20.);
                        for (i, (name, rate)) in [
                            ("0.85x", 0.85),
                            ("1.00x", 1.),
                            ("1.20x", 1.2),
                            ("1.50x", 1.5),
                        ]
                        .iter()
                        .enumerate()
                        {
                            if pill(
                                ui,
                                rect(x + 20. + 94. * i as f32, top + 92., 84., 36.),
                                name,
                                (speed - rate).abs() < 0.001,
                            ) {
                                next = Some(*rate)
                            }
                        }
                        if let Some(value) = next {
                            if let Err(e) = self
                                .player
                                .PlaybackSession()
                                .and_then(|s| s.SetPlaybackRate(value))
                            {
                                self.error = e.to_string()
                            }
                        }
                        top += 170.;
                    } else if tab == 7 {
                        text(
                            ui,
                            rect(x, top, cw, 38.),
                            &format!(
                                "{} tracks    •    Startup {}    •    {} buffer events",
                                self.tracks.len(),
                                self.latency.map_or("—".into(), |v| format!("{v} ms")),
                                self.stalls
                            ),
                            16.,
                            false,
                            DIM,
                            false,
                        );
                    } else if tab != 0 {
                        text(
                            ui,
                            rect(x, top, cw, 38.),
                            "This feature is unavailable in the Windows preview.",
                            15.,
                            false,
                            DIM,
                            false,
                        );
                    }
                    ui.allocate_rect(rect(x, top + 42., 1., 1.), Sense::hover());
                });
        });
        if let Some(t) = next_tab {
            self.shell.tab = t
        }
        fill(ui, rect(0., footer, w, 82.), 0, PANEL);
        let mid = w / 2.;
        let art = rect(16., footer + 13., 56., 56.);
        fill(ui, art, 8, TILE);
        draw(ui, art, "Music", 24., CYAN);
        let name = self
            .tracks
            .get(current)
            .and_then(|p| p.file_stem())
            .map(|s| s.to_string_lossy())
            .unwrap_or("Choose a track".into());
        text(
            ui,
            rect(84., footer, mid - 324., 82.),
            &name,
            14.,
            true,
            WHITE,
            false,
        );
        if hit(
            ui,
            rect(16., footer + 10., mid - 265., 62.),
            "Add local files",
        )
        .clicked()
        {
            pick = true;
        }
        let like = rect(mid - 248., footer + 22., 34., 36.);
        draw(
            ui,
            like,
            "Heart",
            19.,
            if self.shell.liked.contains(&current) {
                CYAN
            } else {
                DIM
            },
        );
        if hit(ui, like, "Liked Songs").clicked()
            && current < self.tracks.len()
            && !self.shell.liked.remove(&current)
        {
            self.shell.liked.insert(current);
        }
        for (j, key) in [
            "Shuffle",
            "SkipBack",
            if playing { "Pause" } else { "Play" },
            "SkipForward",
            "Repeat",
        ]
        .iter()
        .enumerate()
        {
            let r = rect(mid - 108. + j as f32 * 45., footer + 7., 36., 36.);
            if j == 2 {
                fill(ui, r, 18, WHITE);
            }
            let on = j == 0 && self.queue.ShuffleEnabled().unwrap_or(false)
                || j == 4 && self.queue.AutoRepeatEnabled().unwrap_or(false);
            draw(
                ui,
                r,
                key,
                20.,
                if j == 2 {
                    DARK
                } else if on {
                    CYAN
                } else {
                    DIM
                },
            );
            if hit(ui, r, key).clicked() && !self.tracks.is_empty() {
                match j {
                    0 => {
                        let _ = self.queue.SetShuffleEnabled(!on);
                    }
                    1 => {
                        if position > 30000000 || current == 0 {
                            *seek = Some(0)
                        } else {
                            let _ = self.queue.MovePrevious();
                        }
                    }
                    2 => *toggle = true,
                    3 => {
                        let _ = self.queue.MoveNext();
                    }
                    _ => {
                        let _ = self.queue.SetAutoRepeatEnabled(!on);
                    }
                }
            }
        }
        let span = (w * 0.15).min(225.);
        text(
            ui,
            rect(mid - span - 47., footer + 48., 44., 22.),
            &clock(position),
            12.,
            false,
            DIM,
            true,
        );
        text(
            ui,
            rect(mid + span + 3., footer + 48., 44., 22.),
            &clock(duration),
            12.,
            false,
            DIM,
            true,
        );
        if let Some(v) = slider(
            ui,
            rect(mid - span, footer + 48., 2. * span, 22.),
            position as f32 / duration.max(1) as f32,
        ) && duration > 0
        {
            *seek = Some((duration as f64 * v as f64) as i64)
        }
        let q = rect(w - 196., footer + 24., 32., 34.);
        draw(ui, q, "ListMusic", 20., DIM);
        if hit(ui, q, "Queue").clicked() {
            self.shell.tab = 2;
        }
        let v = rect(w - 158., footer + 24., 32., 34.);
        draw(
            ui,
            v,
            if *volume > 0. { "Volume2" } else { "VolumeX" },
            20.,
            DIM,
        );
        if hit(ui, v, "Mute").clicked() {
            if *volume > 0. {
                self.shell.last_volume = *volume;
                *volume = 0.
            } else {
                *volume = self.shell.last_volume.max(0.05)
            }
        }
        if let Some(value) = slider(ui, rect(w - 116., footer + 30., 96., 22.), *volume as f32) {
            *volume = value as f64
        }
        if pick
            && let Some(paths) = rfd::FileDialog::new()
                .add_filter(
                    "Audio",
                    &["mp3", "wav", "flac", "aac", "m4a", "wma", "ogg", "opus"],
                )
                .pick_files()
        {
            for p in paths {
                if let Err(e) = self.add(p) {
                    self.error = e.to_string()
                }
            }
        }
        if import
            && let Some(path) = rfd::FileDialog::new()
                .add_filter("YouTube Music playlist CSV", &["csv"])
                .pick_file()
        {
            match std::fs::File::open(path)
                .map_err(|e| e.to_string())
                .and_then(playlist::read)
            {
                Ok(rows) => {
                    self.shell.playlist = rows;
                    self.shell.indexed = None;
                    self.shell.tab = 10;
                }
                Err(e) => self.error = e,
            }
        }
        if !self.error.is_empty() {
            egui::Window::new("Cyanide").show(&ctx, |ui| {
                ui.label(&self.error);
                if ui.button("Dismiss").clicked() {
                    self.error.clear()
                }
            });
        }
    }
}
