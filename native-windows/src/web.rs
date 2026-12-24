use super::*;
use std::{cell::Cell, rc::Rc};
use wry::{
    WebContext, WebView, WebViewBuilder,
    dpi::{PhysicalPosition, PhysicalSize},
};

#[derive(Default)]
pub struct Host {
    view: Option<WebView>,
    context: Option<WebContext>,
    last: Option<[i32; 4]>,
    ready: Rc<Cell<bool>>,
    pub area: Option<egui::Rect>,
    pub failure: Option<String>,
}
impl Host {
    pub fn ready(&self) -> bool {
        self.ready.get()
    }
    pub fn sync(&mut self, frame: &eframe::Frame, ctx: &egui::Context) {
        let Some(r) = self.area.take() else {
            if self.view.is_some() || self.failure.is_some() {
                *self = Self::default()
            }
            return;
        };
        if self.failure.is_some() {
            return;
        }
        let scale = ctx.pixels_per_point();
        let b = [r.left(), r.top(), r.width(), r.height()].map(|v| (v * scale).round() as i32);
        if Some(b) == self.last {
            return;
        }
        self.last = Some(b);
        let bounds = wry::Rect {
            position: PhysicalPosition::new(b[0], b[1]).into(),
            size: PhysicalSize::new(b[2] as u32, b[3] as u32).into(),
        };
        if let Some(v) = &self.view {
            if let Err(e) = v.set_bounds(bounds) {
                self.failure = Some(e.to_string());
                self.view = None
            }
            return;
        }
        let Ok(data) = crate::state::root() else {
            self.failure = Some("Local app data unavailable".into());
            return;
        };
        let context = self
            .context
            .insert(WebContext::new(Some(data.join("WebView2"))));
        let ready = self.ready.clone();
        let repaint = ctx.clone();
        let local_page = diagnostic_url();
        let result = WebViewBuilder::new_with_web_context(context)
            .with_bounds(bounds)
            .with_devtools(false)
            .with_navigation_handler(move |url| url == local_page || url == "about:blank")
            .with_ipc_handler(move |request| {
                if request.body() == "cyanide-ready" {
                    ready.set(true);
                    repaint.request_repaint()
                }
            })
            .with_html(include_str!("diagnostic.html"))
            .build_as_child(frame);
        match result {
            Ok(v) => self.view = Some(v),
            Err(e) => self.failure = Some(e.to_string()),
        }
        ctx.request_repaint();
    }
}

// WebView2 reports NavigateToString as a data URL. Only accept our bundled page.
fn diagnostic_url() -> String {
    use base64::{Engine, engine::general_purpose::STANDARD};
    format!(
        "data:text/html;charset=utf-8;base64,{}",
        STANDARD.encode(include_bytes!("diagnostic.html"))
    )
}
