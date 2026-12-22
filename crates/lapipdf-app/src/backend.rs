use std::io::Cursor;
use std::path::{Path, PathBuf};

use lapipdf_core::{
    sample_pdf::generate_sample_pdf, AttachmentInfo, DocumentMetadata, EditableTextBlock,
    NormalizedRect, OutlineItem, PageRotation, PageSize, PdfDocument, PdfEngine, PdfError,
    PdfiumEngine, RenderOptions, SearchMatch, SearchOptions, TextStyle,
};
use serde::{Deserialize, Serialize};

use crate::export_office;

const MAX_UNDO_HISTORY: usize = 25;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedSignature {
    pub id: String,
    pub name: String,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageComment {
    pub id: String,
    pub page_index: usize,
    pub norm_x: f32,
    pub norm_y: f32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PersistedConfig {
    pub recent_files: Vec<PathBuf>,
    pub theme: String,
    #[serde(default)]
    pub signatures: Vec<SavedSignature>,
    #[serde(default)]
    pub favorite_tools: Vec<String>,
}

impl PersistedConfig {
    fn config_path() -> Option<PathBuf> {
        dirs::config_dir().map(|d| d.join("lapipdf").join("config.json"))
    }

    pub fn load() -> Self {
        let Some(path) = Self::config_path() else {
            return Self {
                recent_files: Vec::new(),
                theme: "system".to_string(),
                signatures: Vec::new(),
                favorite_tools: Vec::new(),
            };
        };
        let mut cfg: Self = std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if cfg.theme.is_empty() {
            cfg.theme = "system".to_string();
        }
        cfg
    }

    pub fn save(&self) {
        let Some(path) = Self::config_path() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(path, json);
        }
    }

    pub fn push_recent(&mut self, file: PathBuf) {
        self.recent_files.retain(|p| p != &file);
        self.recent_files.insert(0, file);
        self.recent_files.truncate(12);
        self.save();
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PageSizeDto {
    pub width_pt: f32,
    pub height_pt: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct TabDto {
    pub id: u64,
    pub title: String,
    pub path: Option<String>,
    pub modified: bool,
    pub revision: u64,
    pub can_undo: bool,
    pub can_redo: bool,
    pub page_count: usize,
    pub page_sizes: Vec<PageSizeDto>,
    pub outline: Vec<OutlineItem>,
    pub metadata: DocumentMetadata,
    pub attachments: Vec<AttachmentInfo>,
    pub comments: Vec<PageComment>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppStateDto {
    pub engine_name: Option<String>,
    pub engine_error: Option<String>,
    pub theme: String,
    pub tabs: Vec<TabDto>,
    pub active_tab_id: Option<u64>,
    pub recent_files: Vec<String>,
    pub signatures: Vec<SavedSignature>,
    pub favorite_tools: Vec<String>,
}

/// Un paso de deshacer: el PDF y las notas, que viven fuera del archivo.
pub struct Snapshot {
    bytes: Vec<u8>,
    comments: Vec<PageComment>,
}

pub struct OpenTab {
    pub id: u64,
    pub title: String,
    pub path: Option<PathBuf>,
    pub modified: bool,
    pub revision: u64,
    pub doc: Box<dyn PdfDocument>,
    pub page_sizes: Vec<PageSize>,
    pub outline: Vec<OutlineItem>,
    pub metadata: DocumentMetadata,
    pub attachments: Vec<AttachmentInfo>,
    pub comments: Vec<PageComment>,
    pub undo_stack: Vec<Snapshot>,
    pub redo_stack: Vec<Snapshot>,
}

impl OpenTab {
    pub fn refresh_structure(&mut self) {
        let count = self.doc.page_count();
        let mut sizes = Vec::with_capacity(count);
        for i in 0..count {
            sizes.push(self.doc.page_size(i).unwrap_or(PageSize {
                width_pt: 595.0,
                height_pt: 842.0,
            }));
        }
        self.page_sizes = sizes;
        self.outline = self.doc.outline();
        self.metadata = self.doc.metadata();
        self.attachments = self.doc.attachments();
    }

    /// Vuelve las notas a sus páginas de ese momento; las agregadas después se conservan.
    fn restore_comments(&mut self, mut saved: Vec<PageComment>) {
        for c in self.comments.drain(..) {
            if !saved.iter().any(|s| s.id == c.id) {
                saved.push(c);
            }
        }
        let last = self.doc.page_count().saturating_sub(1);
        saved.iter_mut().for_each(|c| c.page_index = c.page_index.min(last));
        self.comments = saved;
    }

    /// Las notas siguen a su página: `new_index` da el lugar nuevo, o `None` si se eliminó.
    fn move_comments(&mut self, new_index: impl Fn(usize) -> Option<usize>) {
        self.comments.retain_mut(|c| match new_index(c.page_index) {
            Some(i) => {
                c.page_index = i;
                true
            }
            None => false,
        });
    }

    pub fn push_undo_snapshot(&mut self) {
        if let Ok(bytes) = self.doc.save_to_bytes() {
            self.undo_stack.push(Snapshot { bytes, comments: self.comments.clone() });
            if self.undo_stack.len() > MAX_UNDO_HISTORY {
                self.undo_stack.remove(0);
            }
            self.redo_stack.clear();
        }
    }

    pub fn to_dto(&self) -> TabDto {
        TabDto {
            id: self.id,
            title: self.title.clone(),
            path: self.path.as_ref().map(|p| p.display().to_string()),
            modified: self.modified,
            revision: self.revision,
            can_undo: !self.undo_stack.is_empty(),
            can_redo: !self.redo_stack.is_empty(),
            page_count: self.page_sizes.len(),
            page_sizes: self
                .page_sizes
                .iter()
                .map(|s| PageSizeDto {
                    width_pt: s.width_pt,
                    height_pt: s.height_pt,
                })
                .collect(),
            outline: self.outline.clone(),
            metadata: self.metadata.clone(),
            attachments: self.attachments.clone(),
            comments: self.comments.clone(),
        }
    }
}

type RenderCacheKey = (u64, u64, usize, u32, u16, bool);
const MAX_RENDER_CACHE: usize = 64;

pub struct BackendState {
    pub engine: Option<Box<dyn PdfEngine>>,
    pub engine_error: Option<String>,
    pub tabs: Vec<OpenTab>,
    pub active_tab_id: Option<u64>,
    pub next_id: u64,
    pub config: PersistedConfig,
    render_cache: std::cell::RefCell<Vec<(RenderCacheKey, Vec<u8>)>>,
}

impl BackendState {
    pub fn new(initial_files: Vec<PathBuf>) -> Self {
        let config = PersistedConfig::load();
        let (engine, engine_error): (Option<Box<dyn PdfEngine>>, Option<String>) =
            match PdfiumEngine::new() {
                Ok(e) => (Some(Box::new(e)), None),
                Err(err) => (None, Some(err.to_string())),
            };

        let mut state = Self {
            engine,
            engine_error,
            tabs: Vec::new(),
            active_tab_id: None,
            next_id: 1,
            config,
            render_cache: std::cell::RefCell::new(Vec::new()),
        };

        for path in initial_files {
            let _ = state.open_path(&path, None);
        }

        state
    }

    pub fn snapshot(&self) -> AppStateDto {
        AppStateDto {
            engine_name: self.engine.as_ref().map(|e| e.engine_name().to_string()),
            engine_error: self.engine_error.clone(),
            theme: self.config.theme.clone(),
            tabs: self.tabs.iter().map(OpenTab::to_dto).collect(),
            active_tab_id: self.active_tab_id,
            recent_files: self
                .config
                .recent_files
                .iter()
                .map(|p| p.display().to_string())
                .collect(),
            signatures: self.config.signatures.clone(),
            favorite_tools: self.config.favorite_tools.clone(),
        }
    }

    pub fn tab_by_id(&self, id: u64) -> Option<&OpenTab> {
        self.tabs.iter().find(|t| t.id == id)
    }

    pub fn tab_by_id_mut(&mut self, id: u64) -> Option<&mut OpenTab> {
        self.tabs.iter_mut().find(|t| t.id == id)
    }

    pub fn open_path(&mut self, path: &Path, password: Option<&str>) -> Result<u64, PdfError> {
        if let Some(existing) = self.tabs.iter().find(|t| t.path.as_deref() == Some(path)) {
            let id = existing.id;
            self.active_tab_id = Some(id);
            return Ok(id);
        }
        let engine = self
            .engine
            .as_ref()
            .ok_or_else(|| PdfError::EngineInit("Motor PDF no inicializado.".to_string()))?;
        let doc = engine.open_file(path, password)?;
        let title = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Documento.pdf".to_string());
        let id = self.push_doc(title, Some(path.to_path_buf()), doc);
        self.config.push_recent(path.to_path_buf());
        Ok(id)
    }

    pub fn open_sample(&mut self) -> Result<u64, PdfError> {
        let engine = self
            .engine
            .as_ref()
            .ok_or_else(|| PdfError::EngineInit("Motor PDF no inicializado.".to_string()))?;
        let doc = engine.open_bytes(generate_sample_pdf(), None)?;
        Ok(self.push_doc("Guia_LapiPDF.pdf".to_string(), None, doc))
    }

    fn push_doc(&mut self, title: String, path: Option<PathBuf>, doc: Box<dyn PdfDocument>) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let mut tab = OpenTab {
            id,
            title,
            path,
            modified: false,
            revision: 0,
            doc,
            page_sizes: Vec::new(),
            outline: Vec::new(),
            metadata: DocumentMetadata::default(),
            attachments: Vec::new(),
            comments: Vec::new(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        };
        tab.refresh_structure();
        self.tabs.push(tab);
        self.active_tab_id = Some(id);
        id
    }

    pub fn close_tab(&mut self, id: u64) {
        self.render_cache
            .borrow_mut()
            .retain(|(k, _)| k.0 != id);
        if let Some(pos) = self.tabs.iter().position(|t| t.id == id) {
            self.tabs.remove(pos);
            if self.active_tab_id == Some(id) {
                self.active_tab_id = self
                    .tabs
                    .get(pos.saturating_sub(1))
                    .or_else(|| self.tabs.first())
                    .map(|t| t.id);
            }
        }
    }

    pub fn undo(&mut self, tab_id: u64) -> Result<bool, String> {
        let engine = self
            .engine
            .as_ref()
            .ok_or_else(|| "Motor PDF no disponible".to_string())?;
        let tab = self
            .tabs
            .iter_mut()
            .find(|t| t.id == tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;

        let Some(prev) = tab.undo_stack.pop() else {
            return Ok(false);
        };
        if let Ok(cur_bytes) = tab.doc.save_to_bytes() {
            tab.redo_stack.push(Snapshot { bytes: cur_bytes, comments: tab.comments.clone() });
        }
        let restored = engine
            .open_bytes(prev.bytes, None)
            .map_err(|e| e.to_string())?;
        tab.doc = restored;
        tab.restore_comments(prev.comments);
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(true)
    }

    pub fn redo(&mut self, tab_id: u64) -> Result<bool, String> {
        let engine = self
            .engine
            .as_ref()
            .ok_or_else(|| "Motor PDF no disponible".to_string())?;
        let tab = self
            .tabs
            .iter_mut()
            .find(|t| t.id == tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;

        let Some(next) = tab.redo_stack.pop() else {
            return Ok(false);
        };
        if let Ok(cur_bytes) = tab.doc.save_to_bytes() {
            tab.undo_stack.push(Snapshot { bytes: cur_bytes, comments: tab.comments.clone() });
        }
        let restored = engine
            .open_bytes(next.bytes, None)
            .map_err(|e| e.to_string())?;
        tab.doc = restored;
        tab.restore_comments(next.comments);
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(true)
    }

    pub fn render_page_png(
        &self,
        tab_id: u64,
        page_idx: usize,
        width_px: u32,
        rotation_deg: u16,
        invert: bool,
    ) -> Result<Vec<u8>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let w = width_px.clamp(80, 3200);
        let rot_norm = rotation_deg % 360;
        let cache_key: RenderCacheKey = (tab_id, tab.revision, page_idx, w, rot_norm, invert);
        if let Some((_, cached)) = self
            .render_cache
            .borrow()
            .iter()
            .find(|(k, _)| *k == cache_key)
        {
            return Ok(cached.clone());
        }
        let rotation = match rot_norm {
            90 => PageRotation::Deg90,
            180 => PageRotation::Deg180,
            270 => PageRotation::Deg270,
            _ => PageRotation::Deg0,
        };
        let sz = tab
            .page_sizes
            .get(page_idx)
            .copied()
            .ok_or_else(|| "Página inválida".to_string())?
            .rotated(rotation);
        let h = ((w as f32 / sz.aspect_ratio()).round() as u32).clamp(80, 4400);
        let mut opts = RenderOptions::for_size(w, h, rotation);
        opts.invert_colors = invert;

        let rendered = tab
            .doc
            .render_page(page_idx, opts)
            .map_err(|e| e.to_string())?;
        let png = encode_rgba_to_png(rendered.width, rendered.height, &rendered.rgba)?;
        let mut cache = self.render_cache.borrow_mut();
        if cache.len() >= MAX_RENDER_CACHE {
            cache.remove(0);
        }
        cache.push((cache_key, png.clone()));
        Ok(png)
    }

    pub fn get_editable_blocks(
        &self,
        tab_id: u64,
        page_idx: usize,
    ) -> Result<Vec<EditableTextBlock>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.doc
            .editable_text_blocks(page_idx)
            .map_err(|e| e.to_string())
    }

    pub fn edit_text_block(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        object_index: Option<usize>,
        rect: NormalizedRect,
        new_text: &str,
        font_size_pt: f32,
        color_rgba: [u8; 4],
        style: &TextStyle,
        group_indices: &[usize],
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();

        let native_ok = if group_indices.len() > 1 {
            tab.doc
                .edit_native_text_group(page_idx, group_indices, new_text)
                .is_ok()
        } else if let Some(obj_idx) = object_index {
            tab.doc
                .edit_native_text_object(page_idx, obj_idx, new_text)
                .is_ok()
        } else {
            false
        };

        if !native_ok {
            tab.doc
                .replace_region_with_text(
                    page_idx,
                    rect,
                    new_text,
                    font_size_pt,
                    color_rgba,
                    [255, 255, 255, 255],
                    style,
                )
                .map_err(|e| e.to_string())?;
        }

        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn move_text_block(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        object_index: Option<usize>,
        old_rect: NormalizedRect,
        dx_norm: f32,
        dy_norm: f32,
        text: &str,
        font_size_pt: f32,
        color_rgba: [u8; 4],
        style: &TextStyle,
        group_indices: &[usize],
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();

        if group_indices.len() > 1 {
            tab.doc
                .move_native_text_group(page_idx, group_indices, dx_norm, dy_norm)
                .map_err(|e| e.to_string())?;
        } else if let Some(obj_idx) = object_index {
            tab.doc
                .move_native_text_object(page_idx, obj_idx, dx_norm, dy_norm)
                .map_err(|e| e.to_string())?;
        } else {
            tab.doc
                .replace_region_with_text(
                    page_idx,
                    old_rect,
                    "",
                    font_size_pt,
                    color_rgba,
                    [255, 255, 255, 255],
                    style,
                )
                .map_err(|e| e.to_string())?;
            let new_x = (old_rect.left + dx_norm).clamp(0.0, 0.96);
            let new_y = (old_rect.top + dy_norm).clamp(0.0, 0.96);
            if !text.trim().is_empty() {
                tab.doc
                    .add_text(page_idx, new_x, new_y, text, font_size_pt, color_rgba, style)
                    .map_err(|e| e.to_string())?;
            }
        }

        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn add_text(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        norm_x: f32,
        norm_y: f32,
        text: &str,
        font_size_pt: f32,
        color_rgba: [u8; 4],
        style: &TextStyle,
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_text(page_idx, norm_x, norm_y, text, font_size_pt, color_rgba, style)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn add_highlight(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        rect: NormalizedRect,
        color_rgba: [u8; 4],
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_highlight(page_idx, rect, color_rgba)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn draw_freehand(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        points: &[(f32, f32)],
        stroke_width_pt: f32,
        color_rgba: [u8; 4],
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_freehand_path(page_idx, points, stroke_width_pt, color_rgba)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn draw_line(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        start: (f32, f32),
        end: (f32, f32),
        stroke_width_pt: f32,
        color_rgba: [u8; 4],
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_line(page_idx, start, end, stroke_width_pt, color_rgba)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn draw_rect(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        rect: NormalizedRect,
        stroke_width_pt: f32,
        stroke_rgba: [u8; 4],
        fill_rgba: Option<[u8; 4]>,
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_rect_shape(page_idx, rect, stroke_width_pt, stroke_rgba, fill_rgba)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn add_stamp(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        norm_x: f32,
        norm_y: f32,
        label: &str,
        color_rgba: [u8; 4],
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        let w = (0.04 + (label.len() as f32) * 0.014).clamp(0.14, 0.34);
        let h = 0.042;
        let rect = NormalizedRect {
            left: norm_x.clamp(0.02, 1.0 - w - 0.02),
            top: norm_y.clamp(0.02, 1.0 - h - 0.02),
            right: (norm_x + w).min(0.98),
            bottom: (norm_y + h).min(0.98),
        };
        let fill = [color_rgba[0], color_rgba[1], color_rgba[2], 32];
        tab.doc
            .add_rect_shape(page_idx, rect, 2.0, color_rgba, Some(fill))
            .map_err(|e| e.to_string())?;
        tab.doc
            .add_text(
                page_idx,
                rect.left + 0.015,
                rect.top + 0.008,
                label,
                14.0,
                color_rgba,
                &TextStyle::default(),
            )
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn save_signature(&mut self, name: String, data_url: String) -> SavedSignature {
        let id = format!(
            "sig_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
        let sig = SavedSignature { id, name, data_url };
        self.config.signatures.insert(0, sig.clone());
        self.config.signatures.truncate(12);
        self.config.save();
        sig
    }

    pub fn delete_signature(&mut self, id: &str) {
        self.config.signatures.retain(|s| s.id != id);
        self.config.save();
    }

    pub fn place_signature(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        rect: NormalizedRect,
        data_url: &str,
    ) -> Result<u64, String> {
        let b64 = data_url
            .split_once(',')
            .map(|(_, rest)| rest)
            .unwrap_or(data_url);
        let bytes = decode_base64(b64).map_err(|e| format!("Firma inválida: {e}"))?;

        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_image_bytes(page_idx, rect, &bytes)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn add_blank_page(&mut self, tab_id: u64, insert_at: usize) -> Result<usize, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        let ref_sz = tab
            .page_sizes
            .get(insert_at.saturating_sub(1))
            .or_else(|| tab.page_sizes.first())
            .copied()
            .unwrap_or(PageSize {
                width_pt: 595.0,
                height_pt: 842.0,
            });
        tab.doc
            .insert_blank_page(insert_at, ref_sz.width_pt, ref_sz.height_pt)
            .map_err(|e| e.to_string())?;
        tab.move_comments(|i| Some(if i >= insert_at { i + 1 } else { i }));
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.page_sizes.len())
    }

    pub fn delete_page(&mut self, tab_id: u64, page_idx: usize) -> Result<usize, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc.delete_page(page_idx).map_err(|e| e.to_string())?;
        tab.move_comments(|i| match i.cmp(&page_idx) {
            std::cmp::Ordering::Less => Some(i),
            std::cmp::Ordering::Equal => None,
            std::cmp::Ordering::Greater => Some(i - 1),
        });
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.page_sizes.len())
    }

    pub fn merge_pdf_dialog(&mut self, tab_id: Option<u64>) -> Result<Option<usize>, String> {
        let Some(paths) = rfd::FileDialog::new()
            .set_title("Seleccionar uno o más archivos PDF para unir")
            .add_filter("Documentos PDF", &["pdf"])
            .pick_files()
        else {
            return Ok(None);
        };
        if paths.is_empty() {
            return Ok(None);
        }

        // If no document is open yet, open the first selected PDF and append the rest!
        let target_id = if let Some(id) = tab_id {
            id
        } else {
            let first = &paths[0];
            let id = self.open_path(first, None).map_err(|e| e.to_string())?;
            if paths.len() == 1 {
                let count = self.tab_by_id(id).map(|t| t.page_sizes.len()).unwrap_or(0);
                return Ok(Some(count));
            }
            let tab = self
                .tab_by_id_mut(id)
                .ok_or_else(|| "Pestaña no encontrada".to_string())?;
            let mut total_added = tab.page_sizes.len();
            for p in &paths[1..] {
                let added = tab
                    .doc
                    .append_pdf_from_file(p)
                    .map_err(|e| e.to_string())?;
                total_added += added;
            }
            tab.refresh_structure();
            tab.modified = true;
            tab.revision += 1;
            return Ok(Some(total_added));
        };

        let tab = self
            .tab_by_id_mut(target_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        let mut total_added = 0usize;
        for p in &paths {
            let added = tab
                .doc
                .append_pdf_from_file(p)
                .map_err(|e| e.to_string())?;
            total_added += added;
        }
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(Some(total_added))
    }

    pub fn reorder_page(
        &mut self,
        tab_id: u64,
        from_index: usize,
        to_index: usize,
    ) -> Result<(), String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .reorder_page(from_index, to_index)
            .map_err(|e| e.to_string())?;
        tab.move_comments(|i| {
            Some(if i == from_index {
                to_index
            } else if from_index < i && i <= to_index {
                i - 1
            } else if to_index <= i && i < from_index {
                i + 1
            } else {
                i
            })
        });
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(())
    }

    pub fn rotate_single_page(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        delta_cw_90: i32,
    ) -> Result<(), String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .rotate_single_page(page_idx, delta_cw_90)
            .map_err(|e| e.to_string())?;
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(())
    }

    pub fn duplicate_page(&mut self, tab_id: u64, page_idx: usize) -> Result<usize, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .duplicate_page(page_idx)
            .map_err(|e| e.to_string())?;
        tab.move_comments(|i| Some(if i > page_idx { i + 1 } else { i }));
        tab.refresh_structure();
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.page_sizes.len())
    }

    pub fn extract_pages_dialog(
        &self,
        tab_id: u64,
        page_indices: &[usize],
    ) -> Result<Option<String>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let stem = tab.title.trim_end_matches(".pdf");
        let Some(dest) = rfd::FileDialog::new()
            .set_file_name(&format!("{stem}_extraido.pdf"))
            .add_filter("Documento PDF", &["pdf"])
            .save_file()
        else {
            return Ok(None);
        };
        tab.doc
            .extract_pages_to_file(page_indices, &dest)
            .map_err(|e| e.to_string())?;
        Ok(Some(dest.display().to_string()))
    }

    pub fn add_page_numbers(&mut self, tab_id: u64, prefix: &str) -> Result<(), String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_page_numbers(prefix)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(())
    }

    pub fn create_blank_tab(&mut self, width_pt: f32, height_pt: f32) -> Result<u64, String> {
        let engine = self
            .engine
            .as_ref()
            .ok_or_else(|| "Motor PDF no inicializado.".to_string())?;
        let doc = engine
            .create_blank(width_pt, height_pt)
            .map_err(|e| e.to_string())?;
        let id = self.push_doc("Nuevo_documento.pdf".to_string(), None, doc);
        if let Some(t) = self.tab_by_id_mut(id) {
            t.modified = true;
        }
        Ok(id)
    }

    pub fn create_from_images_dialog(&mut self) -> Result<Option<u64>, String> {
        let Some(files) = rfd::FileDialog::new()
            .add_filter("Imágenes (PNG, JPG)", &["png", "jpg", "jpeg"])
            .pick_files()
        else {
            return Ok(None);
        };
        if files.is_empty() {
            return Ok(None);
        }
        let engine = self
            .engine
            .as_ref()
            .ok_or_else(|| "Motor PDF no inicializado.".to_string())?;
        let doc = engine
            .create_from_images(&files)
            .map_err(|e| e.to_string())?;
        let id = self.push_doc("Imagenes_convertidas.pdf".to_string(), None, doc);
        if let Some(t) = self.tab_by_id_mut(id) {
            t.modified = true;
        }
        Ok(Some(id))
    }

    pub fn pick_image_data_url(&self) -> Result<Option<String>, String> {
        let Some(path) = rfd::FileDialog::new()
            .add_filter("Imágenes (PNG, JPG)", &["png", "jpg", "jpeg"])
            .pick_file()
        else {
            return Ok(None);
        };
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        let mime = if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.eq_ignore_ascii_case("png"))
            .unwrap_or(false)
        {
            "image/png"
        } else {
            "image/jpeg"
        };
        Ok(Some(format!("data:{mime};base64,{}", encode_base64(&bytes))))
    }

    pub fn redact_region(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        rect: NormalizedRect,
    ) -> Result<u64, String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .redact_region(page_idx, rect)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(tab.revision)
    }

    pub fn add_watermark(
        &mut self,
        tab_id: u64,
        text: &str,
        color_rgba: [u8; 4],
    ) -> Result<(), String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        tab.push_undo_snapshot();
        tab.doc
            .add_watermark(text, color_rgba)
            .map_err(|e| e.to_string())?;
        tab.modified = true;
        tab.revision += 1;
        Ok(())
    }

    pub fn add_comment(
        &mut self,
        tab_id: u64,
        page_idx: usize,
        norm_x: f32,
        norm_y: f32,
        text: String,
    ) -> Result<(), String> {
        let tab = self
            .tab_by_id_mut(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let id = format!(
            "c_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
        tab.comments.push(PageComment {
            id,
            page_index: page_idx,
            norm_x,
            norm_y,
            text,
        });
        Ok(())
    }

    pub fn delete_comment(&mut self, tab_id: u64, comment_id: &str) {
        if let Some(tab) = self.tab_by_id_mut(tab_id) {
            for step in tab.undo_stack.iter_mut().chain(tab.redo_stack.iter_mut()) {
                step.comments.retain(|c| c.id != comment_id);
            }
            tab.comments.retain(|c| c.id != comment_id);
        }
    }

    pub fn extract_attachment_dialog(
        &self,
        tab_id: u64,
        att_index: usize,
    ) -> Result<Option<String>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let name = tab
            .attachments
            .get(att_index)
            .map(|a| a.name.clone())
            .unwrap_or_else(|| "adjunto.bin".to_string());
        let Some(dest) = rfd::FileDialog::new().set_file_name(&name).save_file() else {
            return Ok(None);
        };
        tab.doc
            .extract_attachment(att_index, &dest)
            .map_err(|e| e.to_string())?;
        Ok(Some(dest.display().to_string()))
    }

    pub fn toggle_favorite_tool(&mut self, tool_id: String) {
        if let Some(pos) = self.config.favorite_tools.iter().position(|t| t == &tool_id) {
            self.config.favorite_tools.remove(pos);
        } else {
            self.config.favorite_tools.push(tool_id);
        }
        self.config.save();
    }

    pub fn export_page_png(&self, tab_id: u64, page_idx: usize) -> Result<Option<String>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let stem = tab.title.trim_end_matches(".pdf");
        let Some(dest) = rfd::FileDialog::new()
            .set_file_name(&format!("{stem}_pagina_{}.png", page_idx + 1))
            .add_filter("Imagen PNG", &["png"])
            .save_file()
        else {
            return Ok(None);
        };
        let png = self.render_page_png(tab_id, page_idx, 2400, 0, false)?;
        std::fs::write(&dest, png).map_err(|e| e.to_string())?;
        Ok(Some(dest.display().to_string()))
    }

    pub fn export_all_pages_png(&self, tab_id: u64) -> Result<Option<(String, usize)>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let Some(folder) = rfd::FileDialog::new().pick_folder() else {
            return Ok(None);
        };
        let stem = tab.title.trim_end_matches(".pdf");
        let count = tab.page_sizes.len();
        for i in 0..count {
            let png = self.render_page_png(tab_id, i, 2000, 0, false)?;
            let file = folder.join(format!("{stem}_pagina_{:03}.png", i + 1));
            std::fs::write(&file, png).map_err(|e| e.to_string())?;
        }
        Ok(Some((folder.display().to_string(), count)))
    }

    pub fn export_text_txt(&self, tab_id: u64) -> Result<Option<String>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let stem = tab.title.trim_end_matches(".pdf");
        let Some(dest) = rfd::FileDialog::new()
            .set_file_name(&format!("{stem}.txt"))
            .add_filter("Texto plano", &["txt"])
            .save_file()
        else {
            return Ok(None);
        };

        let mut full = String::new();
        for i in 0..tab.page_sizes.len() {
            full.push_str(&format!("===== Página {} =====\r\n", i + 1));
            let mut text = tab.doc.page_text(i).unwrap_or_default();
            if text.trim().is_empty() {
                if let Ok(ocr) = tab.doc.ocr_page(i) {
                    text = ocr.full_text;
                }
            }
            full.push_str(&text);
            full.push_str("\r\n\r\n");
        }
        std::fs::write(&dest, full).map_err(|e| e.to_string())?;
        Ok(Some(dest.display().to_string()))
    }

    fn extract_all_pages_lines(&self, tab_id: u64) -> Result<Vec<Vec<String>>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let mut pages = Vec::with_capacity(tab.page_sizes.len());
        for i in 0..tab.page_sizes.len() {
            let mut text = tab.doc.page_text(i).unwrap_or_default();
            if text.trim().is_empty() {
                if let Ok(ocr) = tab.doc.ocr_page(i) {
                    text = ocr.full_text;
                }
            }
            let lines: Vec<String> = text
                .lines()
                .map(|l| l.trim_end().to_string())
                .filter(|l| !l.trim().is_empty())
                .collect();
            pages.push(lines);
        }
        Ok(pages)
    }

    pub fn export_docx(&self, tab_id: u64) -> Result<Option<String>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;

        // Try opening the PDF directly in Microsoft Word (Word's native PDF converter keeps full layout, tables & images)
        #[cfg(target_os = "windows")]
        {
            let pdf_for_word: PathBuf = if let (Some(p), false) = (&tab.path, tab.modified) {
                p.clone()
            } else {
                let dir = std::env::temp_dir().join("LapiPDF-Word");
                let _ = std::fs::create_dir_all(&dir);
                let safe_name: String = tab
                    .title
                    .chars()
                    .map(|c| match c {
                        '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
                        _ => c,
                    })
                    .collect();
                let fname = if safe_name.to_lowercase().ends_with(".pdf") {
                    safe_name
                } else {
                    format!("{safe_name}.pdf")
                };
                let temp_pdf = dir.join(fname);
                tab.doc
                    .save_to_file(&temp_pdf)
                    .map_err(|e| e.to_string())?;
                temp_pdf
            };

            if launch_microsoft_word_with_pdf(&pdf_for_word) {
                return Ok(Some(format!(
                    "Abierto en Microsoft Word ({})",
                    pdf_for_word
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| "PDF".to_string())
                )));
            }
        }

        // Fallback if Microsoft Word is not installed: generate local .docx
        let stem = tab.title.trim_end_matches(".pdf");
        let Some(dest) = rfd::FileDialog::new()
            .set_file_name(&format!("{stem}.docx"))
            .add_filter("Documento de Word", &["docx"])
            .save_file()
        else {
            return Ok(None);
        };
        let pages = self.extract_all_pages_lines(tab_id)?;
        export_office::write_docx(&dest, &pages)?;
        Ok(Some(dest.display().to_string()))
    }

    pub fn export_xlsx(&self, tab_id: u64) -> Result<Option<String>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        let stem = tab.title.trim_end_matches(".pdf");
        let Some(dest) = rfd::FileDialog::new()
            .set_file_name(&format!("{stem}.xlsx"))
            .add_filter("Libro de Excel", &["xlsx"])
            .save_file()
        else {
            return Ok(None);
        };
        let pages = self.extract_all_pages_lines(tab_id)?;
        export_office::write_xlsx(&dest, &pages)?;
        Ok(Some(dest.display().to_string()))
    }

    pub fn search(
        &self,
        tab_id: u64,
        query: &str,
        match_case: bool,
    ) -> Result<Vec<SearchMatch>, String> {
        let tab = self
            .tab_by_id(tab_id)
            .ok_or_else(|| "Pestaña no encontrada".to_string())?;
        Ok(tab.doc.search(
            query,
            SearchOptions {
                match_case,
                match_whole_word: false,
            },
        ))
    }

    pub fn save_tab(&mut self, tab_id: u64, force_dialog: bool) -> Result<Option<String>, String> {
        let (existing_path, default_name) = {
            let tab = self
                .tab_by_id(tab_id)
                .ok_or_else(|| "Pestaña no encontrada".to_string())?;
            (tab.path.clone(), tab.title.clone())
        };

        let dest = if !force_dialog {
            if let Some(p) = existing_path {
                Some(p)
            } else {
                rfd::FileDialog::new()
                    .set_file_name(&default_name)
                    .add_filter("Documento PDF", &["pdf"])
                    .save_file()
            }
        } else {
            rfd::FileDialog::new()
                .set_file_name(&default_name)
                .add_filter("Documento PDF", &["pdf"])
                .save_file()
        };

        let Some(dest_path) = dest else {
            return Ok(None);
        };

        {
            let tab = self
                .tab_by_id_mut(tab_id)
                .ok_or_else(|| "Pestaña no encontrada".to_string())?;
            tab.doc
                .save_to_file(&dest_path)
                .map_err(|e| e.to_string())?;
            tab.modified = false;
            tab.path = Some(dest_path.clone());
            if let Some(name) = dest_path.file_name() {
                tab.title = name.to_string_lossy().to_string();
            }
        }
        self.config.push_recent(dest_path.clone());
        Ok(Some(dest_path.display().to_string()))
    }
}

#[cfg(target_os = "windows")]
fn launch_microsoft_word_with_pdf(pdf_path: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let candidates = [
        r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE",
        r"C:\Program Files (x86)\Microsoft Office\root\Office16\WINWORD.EXE",
        r"C:\Program Files\Microsoft Office\Office16\WINWORD.EXE",
        r"C:\Program Files (x86)\Microsoft Office\Office16\WINWORD.EXE",
        r"C:\Program Files\Microsoft Office\root\Office15\WINWORD.EXE",
        r"C:\Program Files (x86)\Microsoft Office\Office15\WINWORD.EXE",
    ];

    for exe in candidates {
        if Path::new(exe).exists() && Command::new(exe).arg(pdf_path).spawn().is_ok() {
            return true;
        }
    }

    // Fallback via Windows App Paths resolution (HKLM\...\App Paths\Winword.exe)
    let path_escaped = pdf_path.display().to_string().replace('\'', "''");
    Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &format!("Start-Process -FilePath 'winword.exe' -ArgumentList ('\"' + '{path_escaped}' + '\"')"),
        ])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn encode_rgba_to_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity((width * height) as usize);
    {
        let mut encoder = png::Encoder::new(Cursor::new(&mut buf), width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        encoder.set_filter(png::FilterType::NoFilter);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(rgba).map_err(|e| e.to_string())?;
    }
    Ok(buf)
}

fn decode_base64(input: &str) -> Result<Vec<u8>, &'static str> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' | b'\t' => continue,
            _ => return Err("Carácter base64 inválido"),
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}
