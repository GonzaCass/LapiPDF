#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod export_office;
mod updater;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc;

use backend::BackendState;
use lapipdf_core::{NormalizedRect, PdfError};
use serde::Deserialize;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Icon, ResizeDirection, WindowBuilder},
};
use wry::{
    http::{Response, StatusCode},
    DragDropEvent, WebContext, WebViewBuilder,
};
#[cfg(target_os = "windows")]
use wry::WebViewBuilderExtWindows;

const APP_ICON_PNG: &[u8] = include_bytes!("../assets/icon.png");
const INDEX_HTML: &str = include_str!("../assets/ui/index.html");
const STYLE_CSS: &str = include_str!("../assets/ui/style.css");
const APP_JS: &str = include_str!("../assets/ui/app.js");
const KIT_CSS: &str = include_str!("../assets/ui/lapi-kit.css");
const CHROME_JS: &str = include_str!("../assets/ui/window-chrome.js");

enum UserEvent {
    FilesDropped(Vec<PathBuf>),
    SetTitle(String),
    Window(String),
}

struct WorkerReq {
    method: String,
    path: String,
    query: HashMap<String, String>,
    body: Vec<u8>,
    responder: wry::RequestAsyncResponder,
}

struct WorkerResp {
    status: u16,
    content_type: &'static str,
    body: Vec<u8>,
}

impl WorkerResp {
    fn json<T: serde::Serialize>(val: &T) -> Self {
        Self {
            status: 200,
            content_type: "application/json",
            body: serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec()),
        }
    }

    fn ok_json(val: serde_json::Value) -> Self {
        Self {
            status: 200,
            content_type: "application/json",
            body: serde_json::to_vec(&val).unwrap_or_else(|_| b"{}".to_vec()),
        }
    }

    fn err(status: u16, msg: impl Into<String>) -> Self {
        Self {
            status,
            content_type: "application/json",
            body: serde_json::to_vec(&serde_json::json!({ "error": msg.into() }))
                .unwrap_or_else(|_| b"{\"error\":\"internal\"}".to_vec()),
        }
    }

    fn png(bytes: Vec<u8>) -> Self {
        Self {
            status: 200,
            content_type: "image/png",
            body: bytes,
        }
    }
}

fn load_window_icon() -> Option<Icon> {
    let img = image::load_from_memory(APP_ICON_PNG).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    Icon::from_rgba(img.into_raw(), w, h).ok()
}

fn parse_query(query_str: Option<&str>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(q) = query_str else {
        return map;
    };
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(percent_decode(k), percent_decode(v));
        }
    }
    map
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[derive(Deserialize)]
struct OpenPathReq {
    path: String,
    password: Option<String>,
}

#[derive(Deserialize)]
struct OptionalTabIdReq {
    tab_id: Option<u64>,
}

#[derive(Deserialize)]
struct TabIdReq {
    tab_id: u64,
}

#[derive(Deserialize)]
struct SaveReq {
    tab_id: u64,
    save_as: Option<bool>,
}

#[derive(Deserialize)]
struct ThemeReq {
    theme: String,
}

#[derive(Deserialize)]
struct EditTextReq {
    tab_id: u64,
    page_index: usize,
    object_index: Option<usize>,
    rect: NormalizedRect,
    text: String,
    font_size_pt: f32,
    color_rgba: [u8; 4],
    #[serde(default)]
    style: lapipdf_core::TextStyle,
    #[serde(default)]
    group_indices: Vec<usize>,
}

#[derive(Deserialize)]
struct MoveTextReq {
    tab_id: u64,
    page_index: usize,
    object_index: Option<usize>,
    old_rect: NormalizedRect,
    dx_norm: f32,
    dy_norm: f32,
    text: String,
    font_size_pt: f32,
    color_rgba: [u8; 4],
    #[serde(default)]
    style: lapipdf_core::TextStyle,
    #[serde(default)]
    group_indices: Vec<usize>,
}

#[derive(Deserialize)]
struct AddTextReq {
    tab_id: u64,
    page_index: usize,
    norm_x: f32,
    norm_y: f32,
    text: String,
    font_size_pt: f32,
    color_rgba: [u8; 4],
    #[serde(default)]
    style: lapipdf_core::TextStyle,
}

#[derive(Deserialize)]
struct HighlightReq {
    tab_id: u64,
    page_index: usize,
    rect: NormalizedRect,
    color_rgba: [u8; 4],
}

#[derive(Deserialize)]
struct DrawFreehandReq {
    tab_id: u64,
    page_index: usize,
    points: Vec<(f32, f32)>,
    stroke_width_pt: f32,
    color_rgba: [u8; 4],
}

#[derive(Deserialize)]
struct DrawLineReq {
    tab_id: u64,
    page_index: usize,
    start: (f32, f32),
    end: (f32, f32),
    stroke_width_pt: f32,
    color_rgba: [u8; 4],
}

#[derive(Deserialize)]
struct DrawRectReq {
    tab_id: u64,
    page_index: usize,
    rect: NormalizedRect,
    stroke_width_pt: f32,
    stroke_rgba: [u8; 4],
    fill_rgba: Option<[u8; 4]>,
}

#[derive(Deserialize)]
struct StampReq {
    tab_id: u64,
    page_index: usize,
    norm_x: f32,
    norm_y: f32,
    label: String,
    color_rgba: [u8; 4],
}

#[derive(Deserialize)]
struct PageIndexReq {
    tab_id: u64,
    page_index: usize,
}

#[derive(Deserialize)]
struct SaveSignatureReq {
    name: String,
    data_url: String,
}

#[derive(Deserialize)]
struct DeleteSignatureReq {
    id: String,
}

#[derive(Deserialize)]
struct PlaceSignatureReq {
    tab_id: u64,
    page_index: usize,
    rect: NormalizedRect,
    data_url: String,
}

#[derive(Deserialize)]
struct ReorderPageReq {
    tab_id: u64,
    from_index: usize,
    to_index: usize,
}

#[derive(Deserialize)]
struct RotatePageReq {
    tab_id: u64,
    page_index: usize,
    delta_cw_90: i32,
}

#[derive(Deserialize)]
struct ExtractPagesReq {
    tab_id: u64,
    page_indices: Vec<usize>,
}

#[derive(Deserialize)]
struct PageNumbersReq {
    tab_id: u64,
    prefix: String,
}

#[derive(Deserialize)]
struct InstallUpdateReq {
    download_url: String,
}

#[derive(Deserialize)]
struct CreateBlankReq {
    width_pt: f32,
    height_pt: f32,
}

#[derive(Deserialize)]
struct RedactReq {
    tab_id: u64,
    page_index: usize,
    rect: NormalizedRect,
}

#[derive(Deserialize)]
struct WatermarkReq {
    tab_id: u64,
    text: String,
    color_rgba: [u8; 4],
}

#[derive(Deserialize)]
struct AddCommentReq {
    tab_id: u64,
    page_index: usize,
    norm_x: f32,
    norm_y: f32,
    text: String,
}

#[derive(Deserialize)]
struct DeleteCommentReq {
    tab_id: u64,
    comment_id: String,
}

#[derive(Deserialize)]
struct ExtractAttachmentReq {
    tab_id: u64,
    index: usize,
}

#[derive(Deserialize)]
struct FavoriteToolReq {
    tool_id: String,
}

fn handle_worker_req(
    state: &mut BackendState,
    req: &WorkerReq,
    proxy: &tao::event_loop::EventLoopProxy<UserEvent>,
) -> WorkerResp {
    let path = req.path.as_str();
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();

    match (req.method.as_str(), segments.as_slice()) {
        ("GET", ["api", "state"]) => WorkerResp::json(&state.snapshot()),

        ("POST", ["api", "open-dialog"]) => {
            if let Some(files) = rfd::FileDialog::new()
                .add_filter("Documentos PDF", &["pdf"])
                .pick_files()
            {
                let mut password_needed: Option<String> = None;
                for file in files {
                    match state.open_path(&file, None) {
                        Ok(_) => {}
                        Err(PdfError::PasswordRequired) => {
                            password_needed = Some(file.display().to_string());
                        }
                        Err(e) => return WorkerResp::err(400, e.to_string()),
                    }
                }
                update_window_title(state, proxy);
                return WorkerResp::ok_json(serde_json::json!({
                    "state": state.snapshot(),
                    "password_required": password_needed
                }));
            }
            WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
        }

        ("POST", ["api", "open-path"]) => {
            let Ok(payload) = serde_json::from_slice::<OpenPathReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            let p = PathBuf::from(&payload.path);
            match state.open_path(&p, payload.password.as_deref()) {
                Ok(_) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
                }
                Err(PdfError::PasswordRequired) => WorkerResp::ok_json(serde_json::json!({
                    "password_required": payload.path,
                    "state": state.snapshot()
                })),
                Err(PdfError::InvalidPassword) => WorkerResp::ok_json(serde_json::json!({
                    "password_required": payload.path,
                    "password_error": "Contraseña incorrecta",
                    "state": state.snapshot()
                })),
                Err(e) => WorkerResp::err(400, e.to_string()),
            }
        }

        ("POST", ["api", "open-sample"]) => match state.open_sample() {
            Ok(_) => {
                update_window_title(state, proxy);
                WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
            }
            Err(e) => WorkerResp::err(500, e.to_string()),
        },

        ("POST", ["api", "select-tab"]) => {
            if let Ok(payload) = serde_json::from_slice::<TabIdReq>(&req.body) {
                state.active_tab_id = Some(payload.tab_id);
                update_window_title(state, proxy);
            }
            WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
        }

        ("POST", ["api", "close-tab"]) => {
            if let Ok(payload) = serde_json::from_slice::<TabIdReq>(&req.body) {
                state.close_tab(payload.tab_id);
                update_window_title(state, proxy);
            }
            WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
        }

        ("POST", ["api", "save"]) => {
            let Ok(payload) = serde_json::from_slice::<SaveReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.save_tab(payload.tab_id, payload.save_as.unwrap_or(false)) {
                Ok(saved_path) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "saved_path": saved_path,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "theme"]) => {
            if let Ok(payload) = serde_json::from_slice::<ThemeReq>(&req.body) {
                state.config.theme = payload.theme;
                state.config.save();
            }
            WorkerResp::ok_json(serde_json::json!({ "ok": true }))
        }

        ("GET", ["api", "blocks", tab_s, page_s]) => {
            let (Ok(tab_id), Ok(page_idx)) = (tab_s.parse::<u64>(), page_s.parse::<usize>()) else {
                return WorkerResp::err(400, "Parámetros inválidos");
            };
            match state.get_editable_blocks(tab_id, page_idx) {
                Ok(blocks) => WorkerResp::json(&blocks),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "edit-text"]) => {
            let Ok(p) = serde_json::from_slice::<EditTextReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.edit_text_block(
                p.tab_id,
                p.page_index,
                p.object_index,
                p.rect,
                &p.text,
                p.font_size_pt,
                p.color_rgba,
                &p.style,
                &p.group_indices,
            ) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    let blocks = state
                        .get_editable_blocks(p.tab_id, p.page_index)
                        .unwrap_or_default();
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "blocks": blocks,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "move-text"]) => {
            let Ok(p) = serde_json::from_slice::<MoveTextReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.move_text_block(
                p.tab_id,
                p.page_index,
                p.object_index,
                p.old_rect,
                p.dx_norm,
                p.dy_norm,
                &p.text,
                p.font_size_pt,
                p.color_rgba,
                &p.style,
                &p.group_indices,
            ) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    let blocks = state
                        .get_editable_blocks(p.tab_id, p.page_index)
                        .unwrap_or_default();
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "blocks": blocks,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "add-text"]) => {
            let Ok(p) = serde_json::from_slice::<AddTextReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.add_text(
                p.tab_id,
                p.page_index,
                p.norm_x,
                p.norm_y,
                &p.text,
                p.font_size_pt,
                p.color_rgba,
                &p.style,
            ) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    let blocks = state
                        .get_editable_blocks(p.tab_id, p.page_index)
                        .unwrap_or_default();
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "blocks": blocks,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "highlight"]) => {
            let Ok(p) = serde_json::from_slice::<HighlightReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.add_highlight(p.tab_id, p.page_index, p.rect, p.color_rgba) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "undo"]) => {
            let Ok(p) = serde_json::from_slice::<TabIdReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.undo(p.tab_id) {
                Ok(changed) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "changed": changed,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "redo"]) => {
            let Ok(p) = serde_json::from_slice::<TabIdReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.redo(p.tab_id) {
                Ok(changed) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "changed": changed,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "draw-freehand"]) => {
            let Ok(p) = serde_json::from_slice::<DrawFreehandReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.draw_freehand(
                p.tab_id,
                p.page_index,
                &p.points,
                p.stroke_width_pt,
                p.color_rgba,
            ) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "draw-line"]) => {
            let Ok(p) = serde_json::from_slice::<DrawLineReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.draw_line(
                p.tab_id,
                p.page_index,
                p.start,
                p.end,
                p.stroke_width_pt,
                p.color_rgba,
            ) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "draw-rect"]) => {
            let Ok(p) = serde_json::from_slice::<DrawRectReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.draw_rect(
                p.tab_id,
                p.page_index,
                p.rect,
                p.stroke_width_pt,
                p.stroke_rgba,
                p.fill_rgba,
            ) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "add-stamp"]) => {
            let Ok(p) = serde_json::from_slice::<StampReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.add_stamp(
                p.tab_id,
                p.page_index,
                p.norm_x,
                p.norm_y,
                &p.label,
                p.color_rgba,
            ) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "add-page"]) => {
            let Ok(p) = serde_json::from_slice::<PageIndexReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.add_blank_page(p.tab_id, p.page_index) {
                Ok(count) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "page_count": count,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "delete-page"]) => {
            let Ok(p) = serde_json::from_slice::<PageIndexReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.delete_page(p.tab_id, p.page_index) {
                Ok(count) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "page_count": count,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "merge-pdf"]) => {
            let p = serde_json::from_slice::<OptionalTabIdReq>(&req.body)
                .unwrap_or(OptionalTabIdReq { tab_id: None });
            match state.merge_pdf_dialog(p.tab_id) {
                Ok(added) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "added_pages": added,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "reorder-page"]) => {
            let Ok(p) = serde_json::from_slice::<ReorderPageReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.reorder_page(p.tab_id, p.from_index, p.to_index) {
                Ok(()) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "rotate-page"]) => {
            let Ok(p) = serde_json::from_slice::<RotatePageReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.rotate_single_page(p.tab_id, p.page_index, p.delta_cw_90) {
                Ok(()) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "duplicate-page"]) => {
            let Ok(p) = serde_json::from_slice::<PageIndexReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.duplicate_page(p.tab_id, p.page_index) {
                Ok(count) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "page_count": count,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "extract-pages"]) => {
            let Ok(p) = serde_json::from_slice::<ExtractPagesReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.extract_pages_dialog(p.tab_id, &p.page_indices) {
                Ok(path) => WorkerResp::ok_json(serde_json::json!({ "path": path })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "add-page-numbers"]) => {
            let Ok(p) = serde_json::from_slice::<PageNumbersReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.add_page_numbers(p.tab_id, &p.prefix) {
                Ok(()) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("GET", ["api", "check-update"]) => match updater::check_for_updates() {
            Ok(info) => WorkerResp::json(&info),
            Err(e) => WorkerResp::err(500, e),
        },

        ("POST", ["api", "install-update"]) => {
            let Ok(p) = serde_json::from_slice::<InstallUpdateReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match updater::download_and_launch_update(&p.download_url) {
                Ok(path) => WorkerResp::ok_json(serde_json::json!({ "path": path })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "create-blank"]) => {
            let Ok(p) = serde_json::from_slice::<CreateBlankReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.create_blank_tab(p.width_pt, p.height_pt) {
                Ok(_) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "images-to-pdf"]) => match state.create_from_images_dialog() {
            Ok(_) => {
                update_window_title(state, proxy);
                WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
            }
            Err(e) => WorkerResp::err(500, e),
        },

        ("POST", ["api", "pick-image"]) => match state.pick_image_data_url() {
            Ok(data_url) => WorkerResp::ok_json(serde_json::json!({ "data_url": data_url })),
            Err(e) => WorkerResp::err(500, e),
        },

        ("POST", ["api", "redact"]) => {
            let Ok(p) = serde_json::from_slice::<RedactReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.redact_region(p.tab_id, p.page_index, p.rect) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "watermark"]) => {
            let Ok(p) = serde_json::from_slice::<WatermarkReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.add_watermark(p.tab_id, &p.text, p.color_rgba) {
                Ok(()) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "add-comment"]) => {
            let Ok(p) = serde_json::from_slice::<AddCommentReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.add_comment(p.tab_id, p.page_index, p.norm_x, p.norm_y, p.text) {
                Ok(()) => WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "delete-comment"]) => {
            let Ok(p) = serde_json::from_slice::<DeleteCommentReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            state.delete_comment(p.tab_id, &p.comment_id);
            WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
        }

        ("POST", ["api", "extract-attachment"]) => {
            let Ok(p) = serde_json::from_slice::<ExtractAttachmentReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.extract_attachment_dialog(p.tab_id, p.index) {
                Ok(path) => WorkerResp::ok_json(serde_json::json!({ "path": path })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "toggle-favorite"]) => {
            let Ok(p) = serde_json::from_slice::<FavoriteToolReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            state.toggle_favorite_tool(p.tool_id);
            WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
        }

        ("POST", ["api", "export-page-png"]) => {
            let Ok(p) = serde_json::from_slice::<PageIndexReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.export_page_png(p.tab_id, p.page_index) {
                Ok(path) => WorkerResp::ok_json(serde_json::json!({ "path": path })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "export-all-png"]) => {
            let Ok(p) = serde_json::from_slice::<TabIdReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.export_all_pages_png(p.tab_id) {
                Ok(Some((folder, count))) => {
                    WorkerResp::ok_json(serde_json::json!({ "folder": folder, "count": count }))
                }
                Ok(None) => WorkerResp::ok_json(serde_json::json!({ "folder": null })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "export-txt"]) => {
            let Ok(p) = serde_json::from_slice::<TabIdReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.export_text_txt(p.tab_id) {
                Ok(path) => WorkerResp::ok_json(serde_json::json!({ "path": path })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "export-docx"]) => {
            let Ok(p) = serde_json::from_slice::<TabIdReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.export_docx(p.tab_id) {
                Ok(path) => WorkerResp::ok_json(serde_json::json!({ "path": path })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "export-xlsx"]) => {
            let Ok(p) = serde_json::from_slice::<TabIdReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.export_xlsx(p.tab_id) {
                Ok(path) => WorkerResp::ok_json(serde_json::json!({ "path": path })),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("POST", ["api", "save-signature"]) => {
            let Ok(p) = serde_json::from_slice::<SaveSignatureReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            let sig = state.save_signature(p.name, p.data_url);
            WorkerResp::ok_json(serde_json::json!({
                "signature": sig,
                "state": state.snapshot()
            }))
        }

        ("POST", ["api", "delete-signature"]) => {
            let Ok(p) = serde_json::from_slice::<DeleteSignatureReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            state.delete_signature(&p.id);
            WorkerResp::ok_json(serde_json::json!({ "state": state.snapshot() }))
        }

        ("POST", ["api", "place-signature"]) => {
            let Ok(p) = serde_json::from_slice::<PlaceSignatureReq>(&req.body) else {
                return WorkerResp::err(400, "JSON inválido");
            };
            match state.place_signature(p.tab_id, p.page_index, p.rect, &p.data_url) {
                Ok(rev) => {
                    update_window_title(state, proxy);
                    WorkerResp::ok_json(serde_json::json!({
                        "revision": rev,
                        "state": state.snapshot()
                    }))
                }
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("GET", ["api", "search", tab_s]) => {
            let Ok(tab_id) = tab_s.parse::<u64>() else {
                return WorkerResp::err(400, "tab_id inválido");
            };
            let q = req.query.get("q").cloned().unwrap_or_default();
            let match_case = req.query.get("case").map(|v| v == "1").unwrap_or(false);
            match state.search(tab_id, &q, match_case) {
                Ok(matches) => WorkerResp::json(&matches),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("GET", ["render", tab_s, page_s]) => {
            let (Ok(tab_id), Ok(page_idx)) = (tab_s.parse::<u64>(), page_s.parse::<usize>()) else {
                return WorkerResp::err(400, "Parámetros inválidos");
            };
            let w = req
                .query
                .get("w")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(1100);
            let rot = req
                .query
                .get("rot")
                .and_then(|v| v.parse::<u16>().ok())
                .unwrap_or(0);
            let inv = req.query.get("inv").map(|v| v == "1").unwrap_or(false);
            match state.render_page_png(tab_id, page_idx, w, rot, inv) {
                Ok(png) => WorkerResp::png(png),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        ("GET", ["thumb", tab_s, page_s]) => {
            let (Ok(tab_id), Ok(page_idx)) = (tab_s.parse::<u64>(), page_s.parse::<usize>()) else {
                return WorkerResp::err(400, "Parámetros inválidos");
            };
            let rot = req
                .query
                .get("rot")
                .and_then(|v| v.parse::<u16>().ok())
                .unwrap_or(0);
            let inv = req.query.get("inv").map(|v| v == "1").unwrap_or(false);
            match state.render_page_png(tab_id, page_idx, 200, rot, inv) {
                Ok(png) => WorkerResp::png(png),
                Err(e) => WorkerResp::err(500, e),
            }
        }

        _ => WorkerResp::err(404, format!("Ruta no encontrada: {path}")),
    }
}

fn update_window_title(state: &BackendState, proxy: &tao::event_loop::EventLoopProxy<UserEvent>) {
    let title = match state
        .active_tab_id
        .and_then(|id| state.tab_by_id(id))
    {
        Some(tab) => {
            let dot = if tab.modified { "● " } else { "" };
            format!("{dot}{} — LapiPDF", tab.title)
        }
        None => "LapiPDF — Lector y Editor PDF Open Source".to_string(),
    };
    let _ = proxy.send_event(UserEvent::SetTitle(title));
}

fn main() {
    env_logger::init();

    let initial_files: Vec<PathBuf> = std::env::args()
        .skip(1)
        .map(PathBuf::from)
        .filter(|p| p.exists())
        .collect();

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let mut win_builder = WindowBuilder::new()
        .with_title("LapiPDF — Lector y Editor PDF Open Source")
        .with_inner_size(LogicalSize::new(1360.0, 860.0))
        .with_min_inner_size(LogicalSize::new(860.0, 560.0))
        .with_decorations(false)
        .with_visible(false);
    #[cfg(target_os = "windows")]
    {
        use tao::platform::windows::WindowBuilderExtWindows;
        win_builder = win_builder.with_undecorated_shadow(true);
    }

    if let Some(icon) = load_window_icon() {
        win_builder = win_builder.with_window_icon(Some(icon));
    }

    let window = win_builder
        .build(&event_loop)
        .expect("No se pudo crear la ventana de LapiPDF");
    #[cfg(target_os = "windows")]
    {
        use tao::platform::windows::WindowExtWindows;
        set_round_corners(window.hwnd() as isize);
    }

    // Dedicated single-threaded PDFium worker (guarantees PDFium thread safety and never blocks UI!)
    let (tx, rx) = mpsc::channel::<WorkerReq>();
    let worker_proxy = proxy.clone();
    std::thread::spawn(move || {
        let mut state = BackendState::new(initial_files);
        update_window_title(&state, &worker_proxy);
        while let Ok(req) = rx.recv() {
            let resp = handle_worker_req(&mut state, &req, &worker_proxy);
            let http_resp = Response::builder()
                .status(StatusCode::from_u16(resp.status).unwrap_or(StatusCode::OK))
                .header("Content-Type", resp.content_type)
                .header("Cache-Control", "no-store")
                .body(resp.body)
                .unwrap();
            req.responder.respond(http_resp);
        }
    });

    let drop_proxy = proxy.clone();
    let win_proxy = proxy.clone();
    let tx_proto = tx.clone();

    let webview_data_dir = dirs::data_local_dir().map(|d| d.join("LapiPDF").join("WebView2_v2"));
    let mut web_context = WebContext::new(webview_data_dir);

    #[cfg(target_os = "windows")]
    let start_url = "http://lapipdf.localhost/";
    #[cfg(not(target_os = "windows"))]
    let start_url = "lapipdf://localhost/";

    let mut builder = WebViewBuilder::with_web_context(&mut web_context)
        .with_background_color((20, 20, 22, 255));

    #[cfg(target_os = "windows")]
    {
        builder = builder.with_additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
        );
    }

    let webview = builder
        .with_asynchronous_custom_protocol("lapipdf".into(), move |_webview_id, request, responder| {
            let uri = request.uri();
            let path = uri.path().to_string();

            // Serve embedded static UI assets instantaneously on the spot
            if request.method() == "GET" {
                let static_resp: Option<(&'static str, Vec<u8>)> = match path.as_str() {
                    "/" | "" | "/index.html" => {
                        Some(("text/html; charset=utf-8", INDEX_HTML.as_bytes().to_vec()))
                    }
                    "/style.css" => {
                        Some(("text/css; charset=utf-8", STYLE_CSS.as_bytes().to_vec()))
                    }
                    "/app.js" => {
                        Some(("application/javascript; charset=utf-8", APP_JS.as_bytes().to_vec()))
                    }
                    "/icon.png" => Some(("image/png", APP_ICON_PNG.to_vec())),
                    "/lapi-kit.css" => Some(("text/css; charset=utf-8", KIT_CSS.as_bytes().to_vec())),
                    "/window-chrome.js" => Some(("application/javascript; charset=utf-8", CHROME_JS.as_bytes().to_vec())),
                    _ => None,
                };
                if let Some((ct, bytes)) = static_resp {
                    let resp = Response::builder()
                        .status(StatusCode::OK)
                        .header("Content-Type", ct)
                        .body(bytes)
                        .unwrap();
                    responder.respond(resp);
                    return;
                }
            }

            let worker_req = WorkerReq {
                method: request.method().as_str().to_string(),
                path,
                query: parse_query(uri.query()),
                body: request.body().to_vec(),
                responder,
            };

            let _ = tx_proto.send(worker_req);
        })
        .with_ipc_handler(move |req| {
            if let Some(cmd) = req.body().strip_prefix("win:") {
                let _ = win_proxy.send_event(UserEvent::Window(cmd.to_string()));
            }
        })
        .with_drag_drop_handler(move |ev| {
            if let DragDropEvent::Drop { paths, .. } = ev {
                let pdfs: Vec<PathBuf> = paths
                    .into_iter()
                    .filter(|p| {
                        p.extension()
                            .and_then(|e| e.to_str())
                            .map(|e| e.eq_ignore_ascii_case("pdf"))
                            .unwrap_or(false)
                    })
                    .collect();
                if !pdfs.is_empty() {
                    let _ = drop_proxy.send_event(UserEvent::FilesDropped(pdfs));
                }
            }
            false
        })
        .with_url(start_url)
        .build(&window)
        .expect("No se pudo inicializar WebView2");

    // Show window ONLY after WebView2 is fully attached so it receives the initial layout & never shows a blank white frame
    window.set_visible(true);
    window.set_focus();
    let _ = webview.focus();

    event_loop.run(move |event, _, control_flow| {
        let _ = &web_context;
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
                std::process::exit(0);
            }
            Event::UserEvent(UserEvent::Window(cmd)) => {
                let dir = |d| { let _ = window.drag_resize_window(d); };
                match cmd.as_str() {
                    "drag" => { let _ = window.drag_window(); }
                    "min" => window.set_minimized(true),
                    "max" => window.set_maximized(!window.is_maximized()),
                    "close" => { *control_flow = ControlFlow::Exit; std::process::exit(0); }
                    "n" => dir(ResizeDirection::North),
                    "s" => dir(ResizeDirection::South),
                    "e" => dir(ResizeDirection::East),
                    "w" => dir(ResizeDirection::West),
                    "ne" => dir(ResizeDirection::NorthEast),
                    "nw" => dir(ResizeDirection::NorthWest),
                    "se" => dir(ResizeDirection::SouthEast),
                    "sw" => dir(ResizeDirection::SouthWest),
                    _ => {}
                }
            }
            Event::WindowEvent { event: WindowEvent::Resized(_), .. } => {
                let js = format!("window.__lapiWin && window.__lapiWin({});", window.is_maximized());
                let _ = webview.evaluate_script(&js);
            }
            Event::UserEvent(UserEvent::SetTitle(title)) => {
                window.set_title(&title);
            }
            Event::UserEvent(UserEvent::FilesDropped(paths)) => {
                for p in paths {
                    if let Ok(json_path) = serde_json::to_string(&p.display().to_string()) {
                        let _ = webview.evaluate_script(&format!(
                            "window.openDroppedPdf && window.openDroppedPdf({json_path});"
                        ));
                    }
                }
            }
            _ => {}
        }
    });
}

#[cfg(target_os = "windows")]
fn set_round_corners(hwnd: isize) {
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    // DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2 (Windows 11)
    let val: i32 = 2;
    unsafe {
        DwmSetWindowAttribute(hwnd as _, 33, &val as *const i32 as *const _, std::mem::size_of::<i32>() as u32);
    }
}
