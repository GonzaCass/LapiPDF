use std::cell::OnceCell;
use std::path::{Path, PathBuf};

use pdfium_render::prelude::*;

use crate::engine::{
    AttachmentInfo, CharBox, DocumentMetadata, EditableTextBlock, NormalizedRect, OutlineItem,
    PageNote, PageRotation, PageSize, PdfDocument, PdfEngine, PdfError, RenderOptions, RenderedPage,
    SearchMatch, SearchOptions, TextStyle,
};
use crate::fonts;

/// Une en líneas los objetos de texto sueltos (una letra o palabra por objeto, como exportan
/// Chrome y Edge) que comparten fuente, tamaño, color y renglón, para editarlos como una sola línea.
fn group_native_lines(blocks: Vec<EditableTextBlock>, page_w: f32) -> Vec<EditableTextBlock> {
    use std::cmp::Ordering;
    // 1) Renglones: objetos con la misma fuente, tamaño y color que se superponen en vertical
    //    (las letras altas y bajas de una palabra tienen cajas distintas pero comparten renglón).
    let mut rows: Vec<Vec<usize>> = Vec::new();
    let mut idxs: Vec<usize> = (0..blocks.len()).collect();
    idxs.sort_by(|&a, &b| blocks[a].rect.bottom.partial_cmp(&blocks[b].rect.bottom).unwrap_or(Ordering::Equal));
    for i in idxs {
        let b = &blocks[i];
        let row = rows.iter_mut().find(|row| {
            let r = &blocks[row[0]];
            let overlap = b.rect.bottom.min(r.rect.bottom) - b.rect.top.max(r.rect.top);
            let min_h = (b.rect.bottom - b.rect.top).min(r.rect.bottom - r.rect.top).max(1e-6);
            overlap / min_h > 0.5
                && r.font_name == b.font_name
                && (r.font_size_pt - b.font_size_pt).abs() < 0.6
                && r.color_rgba == b.color_rgba
        });
        match row {
            Some(row) => row.push(i),
            None => rows.push(vec![i]),
        }
    }
    // 2) Dentro de cada renglón, de izquierda a derecha, cortando donde hay un hueco grande.
    let mut lines: Vec<Vec<usize>> = Vec::new();
    for mut row in rows {
        row.sort_by(|&a, &b| blocks[a].rect.left.partial_cmp(&blocks[b].rect.left).unwrap_or(Ordering::Equal));
        let mut current: Vec<usize> = Vec::new();
        for i in row {
            if let Some(&last) = current.last() {
                let (l, b) = (&blocks[last], &blocks[i]);
                let em = b.font_size_pt.max(l.font_size_pt) / page_w.max(1.0);
                if b.rect.left - l.rect.right > em * 1.5 {
                    lines.push(std::mem::take(&mut current));
                }
            }
            current.push(i);
        }
        if !current.is_empty() {
            lines.push(current);
        }
    }
    let mut out = Vec::with_capacity(lines.len());
    for line in lines {
        if line.len() == 1 {
            out.push(blocks[line[0]].clone());
            continue;
        }
        let first = &blocks[line[0]];
        let mut text = String::new();
        let mut rect = first.rect;
        let mut indices = Vec::with_capacity(line.len());
        for (k, &i) in line.iter().enumerate() {
            let b = &blocks[i];
            if k > 0 {
                let prev = &blocks[line[k - 1]];
                let em = b.font_size_pt / page_w.max(1.0);
                let gap = b.rect.left - prev.rect.right;
                if gap > em * 0.2 && !text.ends_with(char::is_whitespace) && !b.text.starts_with(char::is_whitespace) {
                    text.push(' ');
                }
            }
            text.push_str(&b.text);
            rect.left = rect.left.min(b.rect.left);
            rect.top = rect.top.min(b.rect.top);
            rect.right = rect.right.max(b.rect.right);
            rect.bottom = rect.bottom.max(b.rect.bottom);
            if let Some(o) = b.object_index {
                indices.push(o);
            }
        }
        out.push(EditableTextBlock {
            id: format!("{}_g{}", first.id, line.len()),
            object_index: first.object_index,
            text: text.trim_end().to_string(),
            rect,
            group_indices: indices,
            ..first.clone()
        });
    }
    out
}

/// Nombre de la fuente. La DLL de PDFium incluida puede no tener FPDFFont_GetBaseFontName
/// (devuelve vacío); en ese caso se usa el nombre de familia.
fn font_name_of(font: &PdfFont) -> String {
    let name = font.name();
    if name.trim().is_empty() {
        font.family()
    } else {
        name
    }
}

/// Caja visible de la página sin girar: izquierda, abajo, ancho y alto en puntos.
fn page_box(page: &PdfPage) -> (f32, f32, f32, f32) {
    match page.boundaries().bounding() {
        Ok(b) => (
            b.bounds.left().value,
            b.bounds.bottom().value,
            b.bounds.width().value.max(1.0),
            b.bounds.height().value.max(1.0),
        ),
        Err(_) => (0.0, 0.0, page.width().value.max(1.0), page.height().value.max(1.0)),
    }
}

/// Punto del PDF -> posición en la página como se ve (0 a 1), contando su giro.
fn point_to_view(page: &PdfPage, x: f32, y: f32) -> (f32, f32) {
    let (left, bottom, w, h) = page_box(page);
    let (u, v) = ((x - left) / w, 1.0 - (y - bottom) / h);
    match page.rotation().unwrap_or(PdfPageRenderRotation::None) {
        PdfPageRenderRotation::None => (u, v),
        PdfPageRenderRotation::Degrees90 => (1.0 - v, u),
        PdfPageRenderRotation::Degrees180 => (1.0 - u, 1.0 - v),
        PdfPageRenderRotation::Degrees270 => (v, 1.0 - u),
    }
}

/// Inversa de [`point_to_view`].
fn point_from_view(page: &PdfPage, vx: f32, vy: f32) -> (f32, f32) {
    let (left, bottom, w, h) = page_box(page);
    let (u, v) = match page.rotation().unwrap_or(PdfPageRenderRotation::None) {
        PdfPageRenderRotation::None => (vx, vy),
        PdfPageRenderRotation::Degrees90 => (vy, 1.0 - vx),
        PdfPageRenderRotation::Degrees180 => (1.0 - vx, 1.0 - vy),
        PdfPageRenderRotation::Degrees270 => (1.0 - vy, vx),
    };
    (left + u * w, bottom + (1.0 - v) * h)
}

thread_local! {
    static PDFIUM_INSTANCE: OnceCell<Result<&'static Pdfium, String>> = const { OnceCell::new() };
}

fn candidate_library_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("libs"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors().take(4) {
            dirs.push(ancestor.to_path_buf());
            dirs.push(ancestor.join("libs"));
        }
    }
    dirs
}

fn init_pdfium() -> Result<&'static Pdfium, PdfError> {
    PDFIUM_INSTANCE.with(|cell| {
        let result = cell.get_or_init(|| {
            for dir in candidate_library_dirs() {
                let lib_path = Pdfium::pdfium_platform_library_name_at_path(&dir);
                if let Ok(bindings) = Pdfium::bind_to_library(&lib_path) {
                    log::info!("PDFium cargado desde {:?}", lib_path);
                    let pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
                    return Ok(pdfium);
                }
            }

            if let Ok(bindings) = Pdfium::bind_to_system_library() {
                log::info!("PDFium cargado desde librería del sistema");
                let pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
                return Ok(pdfium);
            }

            Err(format!(
                "No se encontró la librería dinámica de PDFium ({}). Colócala en la carpeta 'libs/' o junto al ejecutable.",
                Pdfium::pdfium_platform_library_name().to_string_lossy()
            ))
        });

        match result {
            Ok(pdfium) => Ok(*pdfium),
            Err(msg) => Err(PdfError::EngineInit(msg.clone())),
        }
    })
}

pub struct PdfiumEngine {
    pdfium: &'static Pdfium,
}

impl PdfiumEngine {
    pub fn new() -> Result<Self, PdfError> {
        let pdfium = init_pdfium()?;
        Ok(Self { pdfium })
    }
}

fn map_open_error(err: PdfiumError, had_password: bool) -> PdfError {
    match err {
        PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError) => {
            if had_password {
                PdfError::InvalidPassword
            } else {
                PdfError::PasswordRequired
            }
        }
        other => PdfError::OpenFailed(other.to_string()),
    }
}

impl PdfEngine for PdfiumEngine {
    fn engine_name(&self) -> &'static str {
        "PDFium"
    }

    fn open_file(
        &self,
        path: &Path,
        password: Option<&str>,
    ) -> Result<Box<dyn PdfDocument>, PdfError> {
        let file_size_bytes = std::fs::metadata(path).ok().map(|m| m.len());
        let pw_static: Option<&'static str> =
            password.map(|p| &*Box::leak(p.to_string().into_boxed_str()));
        let doc = self
            .pdfium
            .load_pdf_from_file(path, pw_static)
            .map_err(|e| map_open_error(e, password.is_some()))?;

        Ok(Box::new(PdfiumDocument {
            font_cache: Default::default(),
            doc,
            file_size_bytes,
        }))
    }

    fn open_bytes(
        &self,
        bytes: Vec<u8>,
        password: Option<&str>,
    ) -> Result<Box<dyn PdfDocument>, PdfError> {
        let file_size_bytes = Some(bytes.len() as u64);
        let pw_static: Option<&'static str> =
            password.map(|p| &*Box::leak(p.to_string().into_boxed_str()));
        let doc = self
            .pdfium
            .load_pdf_from_byte_vec(bytes, pw_static)
            .map_err(|e| map_open_error(e, password.is_some()))?;

        Ok(Box::new(PdfiumDocument {
            font_cache: Default::default(),
            doc,
            file_size_bytes,
        }))
    }

    fn create_blank(&self, width_pt: f32, height_pt: f32) -> Result<Box<dyn PdfDocument>, PdfError> {
        let mut doc = self
            .pdfium
            .create_new_pdf()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        doc.pages_mut()
            .create_page_at_start(PdfPagePaperSize::Custom(
                PdfPoints::new(width_pt),
                PdfPoints::new(height_pt),
            ))
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(Box::new(PdfiumDocument {
            font_cache: Default::default(),
            doc,
            file_size_bytes: None,
        }))
    }

    fn create_from_images(
        &self,
        image_paths: &[PathBuf],
    ) -> Result<Box<dyn PdfDocument>, PdfError> {
        if image_paths.is_empty() {
            return Err(PdfError::EditFailed(
                "No se seleccionaron imágenes.".to_string(),
            ));
        }
        let mut doc = self
            .pdfium
            .create_new_pdf()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        for (i, path) in image_paths.iter().enumerate() {
            let dyn_img = image::open(path)
                .map_err(|e| PdfError::OpenFailed(format!("Imagen inválida ({}): {e}", path.display())))?;
            let (iw, ih) = (dyn_img.width() as f32, dyn_img.height() as f32);
            // Fit image cleanly inside A4 (595 x 842 pt) with 24pt margins, switching to landscape if wider
            let (page_w, page_h) = if iw > ih { (842.0f32, 595.0f32) } else { (595.0f32, 842.0f32) };
            let margin = 24.0f32;
            let avail_w = page_w - margin * 2.0;
            let avail_h = page_h - margin * 2.0;
            let scale = (avail_w / iw).min(avail_h / ih);
            let draw_w = iw * scale;
            let draw_h = ih * scale;
            let x = (page_w - draw_w) / 2.0;
            let y = (page_h - draw_h) / 2.0;

            let mut page = doc
                .pages_mut()
                .create_page_at_index(
                    PdfPagePaperSize::Custom(PdfPoints::new(page_w), PdfPoints::new(page_h)),
                    i as u16,
                )
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;

            let mut img_obj = PdfPageImageObject::new_with_size(
                &doc,
                &dyn_img,
                PdfPoints::new(draw_w),
                PdfPoints::new(draw_h),
            )
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            img_obj
                .translate(PdfPoints::new(x), PdfPoints::new(y))
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            page.objects_mut()
                .add_image_object(img_obj)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            page.regenerate_content()
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        }

        Ok(Box::new(PdfiumDocument {
            font_cache: Default::default(),
            doc,
            file_size_bytes: None,
        }))
    }
}

pub struct PdfiumDocument {
    doc: pdfium_render::prelude::PdfDocument<'static>,
    file_size_bytes: Option<u64>,
    /// Fuentes ya cargadas en este documento, para no embeber la misma dos veces.
    font_cache: std::collections::HashMap<String, PdfFontToken>,
}

impl PdfiumDocument {
    /// Devuelve la fuente con la que escribir según el estilo: la misma fuente instalada en
    /// Windows si existe (se embebe completa, así no faltan letras), o la estándar más parecida.
    fn resolve_font(&mut self, style: &TextStyle) -> PdfFontToken {
        let (family, name_bold, name_italic) = fonts::font_key(&style.font_name);
        let bold = style.is_bold || name_bold;
        let italic = style.is_italic || name_italic;
        let key = format!("{family}|{bold}|{italic}|{}|{}", style.is_serif, style.is_mono);
        if let Some(token) = self.font_cache.get(&key) {
            return *token;
        }
        let system = if family.is_empty() || style.font_name == "OCR" {
            None
        } else {
            fonts::find_system_font(&style.font_name, bold, italic)
                .and_then(|path| self.doc.fonts_mut().load_true_type_from_file(&path, true).ok())
        };
        let token = system.unwrap_or_else(|| {
            let f = self.doc.fonts_mut();
            match (style.is_mono, style.is_serif, bold, italic) {
                (true, _, true, true) => f.courier_bold_oblique(),
                (true, _, true, false) => f.courier_bold(),
                (true, _, false, true) => f.courier_oblique(),
                (true, _, false, false) => f.courier(),
                (false, true, true, true) => f.times_bold_italic(),
                (false, true, true, false) => f.times_bold(),
                (false, true, false, true) => f.times_italic(),
                (false, true, false, false) => f.times_roman(),
                (false, false, true, true) => f.helvetica_bold_oblique(),
                (false, false, true, false) => f.helvetica_bold(),
                (false, false, false, true) => f.helvetica_oblique(),
                (false, false, false, false) => f.helvetica(),
            }
        });
        self.font_cache.insert(key, token);
        token
    }

    fn to_pdfium_rotation(rotation: PageRotation) -> PdfPageRenderRotation {
        match rotation {
            PageRotation::Deg0 => PdfPageRenderRotation::None,
            PageRotation::Deg90 => PdfPageRenderRotation::Degrees90,
            PageRotation::Deg180 => PdfPageRenderRotation::Degrees180,
            PageRotation::Deg270 => PdfPageRenderRotation::Degrees270,
        }
    }

    fn pdf_rect_to_normalized(rect: PdfRect, page_w: f32, page_h: f32) -> NormalizedRect {
        if page_w <= 0.0 || page_h <= 0.0 {
            return NormalizedRect {
                left: 0.0,
                top: 0.0,
                right: 0.0,
                bottom: 0.0,
            };
        }
        let left = (rect.left().value / page_w).clamp(0.0, 1.0);
        let right = (rect.right().value / page_w).clamp(0.0, 1.0);
        let top = (1.0 - (rect.top().value / page_h)).clamp(0.0, 1.0);
        let bottom = (1.0 - (rect.bottom().value / page_h)).clamp(0.0, 1.0);
        NormalizedRect {
            left: left.min(right),
            top: top.min(bottom),
            right: left.max(right),
            bottom: top.max(bottom),
        }
    }

    fn collect_bookmarks(bookmark: PdfBookmark<'_>, depth: usize) -> Vec<OutlineItem> {
        if depth > 32 {
            return Vec::new();
        }
        let mut items = Vec::new();
        let mut current = Some(bookmark);
        while let Some(bm) = current {
            let title = bm
                .title()
                .unwrap_or_else(|| "(Sin título)".to_string());
            let page_index = bm
                .destination()
                .and_then(|dest| dest.page_index().ok())
                .map(|idx| idx as usize);
            let children = bm
                .first_child()
                .map(|child| Self::collect_bookmarks(child, depth + 1))
                .unwrap_or_default();

            items.push(OutlineItem {
                title,
                page_index,
                children,
            });
            current = bm.next_sibling();
        }
        items
    }
}

impl PdfiumDocument {
    fn page_at(&self, page_index: usize) -> Result<PdfPage<'_>, PdfError> {
        u16::try_from(page_index)
            .ok()
            .and_then(|i| self.doc.pages().get(i).ok())
            .ok_or(PdfError::InvalidPage(page_index))
    }

    /// Copia una página dentro del mismo documento, pasando por uno temporal.
    fn insert_copy_of_page(&mut self, from: usize, at: usize) -> Result<(), PdfError> {
        let from = u16::try_from(from).map_err(|_| PdfError::InvalidPage(from))?;
        let at = u16::try_from(at).map_err(|_| PdfError::InvalidPage(at))?;
        let mut single = init_pdfium()?
            .create_new_pdf()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        single
            .pages_mut()
            .copy_page_from_document(&self.doc, from, 0)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        self.doc
            .pages_mut()
            .copy_page_from_document(&single, 0, at)
            .map_err(|e| PdfError::EditFailed(e.to_string()))
    }
}

impl PdfDocument for PdfiumDocument {
    fn page_count(&self) -> usize {
        self.doc.pages().len() as usize
    }

    fn page_size(&self, page_index: usize) -> Result<PageSize, PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        Ok(PageSize {
            width_pt: page.width().value,
            height_pt: page.height().value,
        })
    }

    fn render_page(
        &self,
        page_index: usize,
        options: RenderOptions,
    ) -> Result<RenderedPage, PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;

        let config = PdfRenderConfig::new()
            .set_target_width(options.width_px as Pixels)
            .set_maximum_height(options.height_px as Pixels)
            .rotate(Self::to_pdfium_rotation(options.rotation), true)
            .render_annotations(options.render_annotations)
            .render_form_data(options.render_forms);

        let bitmap = page
            .render_with_config(&config)
            .map_err(|e| PdfError::RenderFailed {
                page: page_index,
                reason: e.to_string(),
            })?;

        let width = bitmap.width() as u32;
        let height = bitmap.height() as u32;
        let mut rgba = bitmap.as_rgba_bytes();

        if options.invert_colors {
            for pixel in rgba.chunks_exact_mut(4) {
                pixel[0] = 255 - pixel[0];
                pixel[1] = 255 - pixel[1];
                pixel[2] = 255 - pixel[2];
            }
        }

        Ok(RenderedPage {
            width,
            height,
            rgba,
        })
    }

    fn outline(&self) -> Vec<OutlineItem> {
        self.doc
            .bookmarks()
            .root()
            .map(|root| Self::collect_bookmarks(root, 0))
            .unwrap_or_default()
    }

    fn metadata(&self) -> DocumentMetadata {
        let meta = self.doc.metadata();
        let get = |tag| {
            meta.get(tag)
                .map(|t| t.value().trim().to_string())
                .filter(|s| !s.is_empty())
        };

        let is_encrypted = self
            .doc
            .permissions()
            .security_handler_revision()
            .map(|rev| !matches!(rev, PdfSecurityHandlerRevision::Unprotected))
            .unwrap_or(false);

        DocumentMetadata {
            title: get(PdfDocumentMetadataTagType::Title),
            author: get(PdfDocumentMetadataTagType::Author),
            subject: get(PdfDocumentMetadataTagType::Subject),
            keywords: get(PdfDocumentMetadataTagType::Keywords),
            creator: get(PdfDocumentMetadataTagType::Creator),
            producer: get(PdfDocumentMetadataTagType::Producer),
            creation_date: get(PdfDocumentMetadataTagType::CreationDate),
            mod_date: get(PdfDocumentMetadataTagType::ModificationDate),
            pdf_version: format!("{:?}", self.doc.version()),
            page_count: self.page_count(),
            file_size_bytes: self.file_size_bytes,
            is_encrypted,
        }
    }

    fn page_text(&self, page_index: usize) -> Result<String, PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let text = page
            .text()
            .map_err(|e| PdfError::TextError(e.to_string()))?;
        Ok(text.all())
    }

    fn page_char_boxes(&self, page_index: usize) -> Result<Vec<CharBox>, PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;
        let text = page
            .text()
            .map_err(|e| PdfError::TextError(e.to_string()))?;

        let mut boxes = Vec::new();
        for ch in text.chars().iter() {
            if let Some(unicode) = ch.unicode_char() {
                if let Ok(bounds) = ch.loose_bounds().or_else(|_| ch.tight_bounds()) {
                    let rect = Self::pdf_rect_to_normalized(bounds, page_w, page_h);
                    boxes.push(CharBox { ch: unicode, rect });
                }
            }
        }
        Ok(boxes)
    }

    fn search(&self, query: &str, options: SearchOptions) -> Vec<SearchMatch> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }

        let pdf_opts = PdfSearchOptions::new()
            .match_case(options.match_case)
            .match_whole_word(options.match_whole_word);

        let mut matches = Vec::new();
        for page_idx in 0..self.page_count() {
            let Ok(idx) = u16::try_from(page_idx) else {
                break;
            };
            let Ok(page) = self.doc.pages().get(idx) else {
                continue;
            };
            let page_w = page.width().value;
            let page_h = page.height().value;
            let Ok(text) = page.text() else {
                continue;
            };
            let Ok(search) = text.search(trimmed, &pdf_opts) else {
                continue;
            };

            for segments in search.iter(PdfSearchDirection::SearchForward) {
                let mut rects = Vec::new();
                let mut snippet = String::new();
                for seg in segments.iter() {
                    let rect = Self::pdf_rect_to_normalized(seg.bounds(), page_w, page_h);
                    if rect.is_valid() {
                        rects.push(rect);
                    }
                    snippet.push_str(&seg.text());
                }
                if !rects.is_empty() {
                    matches.push(SearchMatch {
                        page_index: page_idx,
                        rects,
                        snippet,
                    });
                }
            }
        }
        matches
    }

    fn ocr_page(&self, page_index: usize) -> Result<crate::ocr::OcrPageResult, PdfError> {
        let size = self.page_size(page_index)?;
        // Render at ~220 DPI for crisp OCR accuracy
        let target_w = ((size.width_pt * (220.0 / 72.0)).round() as u32).clamp(900, 2600);
        let target_h = ((size.height_pt * (220.0 / 72.0)).round() as u32).clamp(900, 3600);
        let rendered = self.render_page(
            page_index,
            RenderOptions::for_size(target_w, target_h, PageRotation::Deg0),
        )?;
        crate::ocr::recognize_rendered_page(&rendered)
    }

    fn editable_text_blocks(&self, page_index: usize) -> Result<Vec<EditableTextBlock>, PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let mut blocks = Vec::new();
        for (obj_idx, obj) in page.objects().iter().enumerate() {
            if let Some(text_obj) = obj.as_text_object() {
                let text = text_obj.text();
                if text.trim().is_empty() {
                    continue;
                }
                let Ok(bounds) = text_obj.bounds() else {
                    continue;
                };
                let rect = Self::pdf_rect_to_normalized(bounds.to_rect(), page_w, page_h);
                if !rect.is_valid() {
                    continue;
                }
                let font = text_obj.font();
                let font_name = font_name_of(&font);
                let font_size_pt = text_obj.scaled_font_size().value.clamp(6.0, 96.0);
                let is_bold = font.is_bold_reenforced()
                    || font_name.to_lowercase().contains("bold")
                    || matches!(font.weight(), Ok(PdfFontWeight::Weight700Bold));
                let is_italic = font.is_italic()
                    || font_name.to_lowercase().contains("italic")
                    || font_name.to_lowercase().contains("oblique");
                let is_serif = font.is_serif()
                    || font_name.to_lowercase().contains("times")
                    || (font_name.to_lowercase().contains("serif")
                        && !font_name.to_lowercase().contains("sans"))
                    || font_name.to_lowercase().contains("georgia")
                    || font_name.to_lowercase().contains("garamond")
                    || font_name.to_lowercase().contains("cambria");
                let is_mono = font.is_fixed_pitch()
                    || font_name.to_lowercase().contains("courier")
                    || font_name.to_lowercase().contains("mono");

                let color_rgba = text_obj
                    .fill_color()
                    .map(|c| [c.red(), c.green(), c.blue(), c.alpha()])
                    .unwrap_or([20, 22, 28, 255]);

                blocks.push(EditableTextBlock {
                    id: format!("p{page_index}_o{obj_idx}"),
                    page_index,
                    object_index: Some(obj_idx),
                    is_native: true,
                    text,
                    rect,
                    font_family: fonts::css_family(&font_name),
                    font_name: fonts::strip_subset_prefix(&font_name).to_string(),
                    font_size_pt,
                    is_bold,
                    is_italic,
                    is_serif,
                    is_mono,
                    color_rgba,
                    group_indices: Vec::new(),
                });
            }
        }

        let mut blocks = group_native_lines(blocks, page_w);

        // Also detect text inside Form XObjects or scanned regions not covered by top-level native text objects!
        if let Ok(ocr) = self.ocr_page(page_index) {
            for (line_idx, line) in ocr.lines.into_iter().enumerate() {
                if line.text.trim().is_empty() || !line.rect.is_valid() {
                    continue;
                }
                let already_covered = blocks.iter().any(|b| {
                    let inter_l = b.rect.left.max(line.rect.left);
                    let inter_t = b.rect.top.max(line.rect.top);
                    let inter_r = b.rect.right.min(line.rect.right);
                    let inter_b = b.rect.bottom.min(line.rect.bottom);
                    if inter_r <= inter_l || inter_b <= inter_t {
                        return false;
                    }
                    let inter_area = (inter_r - inter_l) * (inter_b - inter_t);
                    let line_area =
                        (line.rect.right - line.rect.left) * (line.rect.bottom - line.rect.top);
                    line_area > 0.0 && (inter_area / line_area) > 0.35
                });
                if !already_covered {
                    let est_pt =
                        ((line.rect.bottom - line.rect.top) * page_h * 0.82).clamp(8.0, 42.0);
                    blocks.push(EditableTextBlock {
                        id: format!("p{page_index}_ocr{line_idx}"),
                        page_index,
                        object_index: None,
                        is_native: false,
                        text: line.text,
                        rect: line.rect,
                        font_name: "OCR".to_string(),
                        font_family: String::new(),
                        font_size_pt: est_pt,
                        is_bold: false,
                        is_italic: false,
                        is_serif: false,
                        is_mono: false,
                        color_rgba: [20, 22, 28, 255],
                        group_indices: Vec::new(),
                    });
                }
            }
        }

        Ok(blocks)
    }

    fn edit_native_text_object(
        &mut self,
        page_index: usize,
        object_index: usize,
        new_text: &str,
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;

        if new_text.trim().is_empty() {
            let removed = page
                .objects_mut()
                .remove_object_at_index(object_index)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            // Soltar el objeto quitado hace que pdfium-render llame a FPDFPageObj_Destroy, y con la
            // DLL incluida eso cierra el programa. Se deja sin liberar (son unos pocos bytes).
            std::mem::forget(removed);
            page.regenerate_content()
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            return Ok(());
        }

        // Las fuentes embebidas como subconjunto solo traen las letras que ya usaba el documento:
        // si el texto nuevo tiene otras, se verían en blanco. En ese caso se recrea el objeto con
        // la misma fuente instalada en el sistema (o la estándar más parecida), mismo tamaño,
        // color, modo de dibujo y posición.
        let rebuild = {
            let obj = page
                .objects()
                .get(object_index)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            let text_obj = obj.as_text_object().ok_or_else(|| {
                PdfError::EditFailed("El objeto seleccionado no es texto.".to_string())
            })?;
            let font = text_obj.font();
            let font_name = font_name_of(&font);
            let subset = fonts::is_subset_name(&font_name) && font.is_embedded().unwrap_or(false);
            let missing_glyphs = subset && {
                let mut available = std::collections::HashSet::new();
                for other in page.objects().iter() {
                    if let Some(t) = other.as_text_object() {
                        if font_name_of(&t.font()) == font_name {
                            available.extend(t.text().chars());
                        }
                    }
                }
                new_text.chars().any(|c| !c.is_whitespace() && !available.contains(&c))
            };
            if missing_glyphs {
                let lower = font_name.to_lowercase();
                Some((
                    TextStyle {
                        font_name: font_name.clone(),
                        is_bold: font.is_bold_reenforced()
                            || matches!(font.weight(), Ok(PdfFontWeight::Weight700Bold)),
                        is_italic: font.is_italic(),
                        is_serif: font.is_serif() || lower.contains("times") || lower.contains("georgia"),
                        is_mono: font.is_fixed_pitch() || lower.contains("courier"),
                    },
                    text_obj.matrix().map_err(|e| PdfError::EditFailed(e.to_string()))?,
                    text_obj.unscaled_font_size(),
                    text_obj.fill_color().ok(),
                    text_obj.render_mode(),
                ))
            } else {
                None
            }
        };

        if let Some((style, matrix, size, fill, mode)) = rebuild {
            drop(page);
            let token = self.resolve_font(&style);
            let mut page = self
                .doc
                .pages()
                .get(idx)
                .map_err(|_| PdfError::InvalidPage(page_index))?;
            let mut new_obj = PdfPageTextObject::new(&self.doc, new_text, token, size)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            if let Some(color) = fill {
                new_obj
                    .set_fill_color(color)
                    .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            }
            let _ = new_obj.set_render_mode(mode);
            new_obj
                .reset_matrix(matrix)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            page.objects_mut()
                .add_text_object(new_obj)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            let removed = page
                .objects_mut()
                .remove_object_at_index(object_index)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            std::mem::forget(removed);
            page.regenerate_content()
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            return Ok(());
        }

        let mut obj = page
            .objects()
            .get(object_index)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        let text_obj = obj
            .as_text_object_mut()
            .ok_or_else(|| PdfError::EditFailed("El objeto seleccionado no es texto.".to_string()))?;

        text_obj
            .set_text(new_text)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn edit_native_text_group(
        &mut self,
        page_index: usize,
        object_indices: &[usize],
        new_text: &str,
    ) -> Result<(), PdfError> {
        let Some((&anchor, rest)) = object_indices.split_first() else {
            return Err(PdfError::EditFailed("Línea vacía.".to_string()));
        };
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut others: Vec<usize> = rest.iter().copied().filter(|&i| i != anchor).collect();
        others.sort_unstable_by(|a, b| b.cmp(a));
        others.dedup();
        {
            let mut page = self
                .doc
                .pages()
                .get(idx)
                .map_err(|_| PdfError::InvalidPage(page_index))?;
            for &i in &others {
                let removed = page
                    .objects_mut()
                    .remove_object_at_index(i)
                    .map_err(|e| PdfError::EditFailed(e.to_string()))?;
                std::mem::forget(removed);
            }
            page.regenerate_content()
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        }
        let shifted = anchor - others.iter().filter(|&&i| i < anchor).count();
        self.edit_native_text_object(page_index, shifted, new_text)
    }

    fn move_native_text_group(
        &mut self,
        page_index: usize,
        object_indices: &[usize],
        dx_norm: f32,
        dy_norm: f32,
    ) -> Result<(), PdfError> {
        for &i in object_indices {
            self.move_native_text_object(page_index, i, dx_norm, dy_norm)?;
        }
        Ok(())
    }

    fn move_native_text_object(
        &mut self,
        page_index: usize,
        object_index: usize,
        dx_norm: f32,
        dy_norm: f32,
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let dx_pt = dx_norm * page_w;
        // PDF Y-axis points upward, screen Y-axis points downward
        let dy_pt = -dy_norm * page_h;

        let mut obj = page
            .objects()
            .get(object_index)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        let text_obj = obj
            .as_text_object_mut()
            .ok_or_else(|| PdfError::EditFailed("El objeto seleccionado no es texto.".to_string()))?;

        text_obj
            .translate(PdfPoints::new(dx_pt), PdfPoints::new(dy_pt))
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn add_text(
        &mut self,
        page_index: usize,
        norm_x: f32,
        norm_y: f32,
        text: &str,
        font_size_pt: f32,
        color_rgba: [u8; 4],
        style: &TextStyle,
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let font = self.resolve_font(style);
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let x_pt = norm_x.clamp(0.0, 0.98) * page_w;
        // Convert normalized top-left Y to PDF bottom-left baseline Y
        let y_pt = ((1.0 - norm_y.clamp(0.0, 0.98)) * page_h - font_size_pt).max(4.0);

        let lines: Vec<&str> = text.lines().collect();
        let line_height = font_size_pt * 1.25;
        let color = PdfColor::new(color_rgba[0], color_rgba[1], color_rgba[2], color_rgba[3]);

        for (i, line) in lines.iter().enumerate() {
            if line.is_empty() {
                continue;
            }
            let mut text_obj = PdfPageTextObject::new(
                &self.doc,
                *line,
                font,
                PdfPoints::new(font_size_pt),
            )
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;

            text_obj
                .set_fill_color(color)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;

            let line_y = (y_pt - (i as f32 * line_height)).max(4.0);
            text_obj
                .translate(PdfPoints::new(x_pt), PdfPoints::new(line_y))
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;

            page.objects_mut()
                .add_text_object(text_obj)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        }

        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn replace_region_with_text(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        text: &str,
        font_size_pt: f32,
        text_color_rgba: [u8; 4],
        bg_color_rgba: [u8; 4],
        style: &TextStyle,
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let font = self.resolve_font(style);
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let left_pt = norm_rect.left.clamp(0.0, 1.0) * page_w;
        let right_pt = norm_rect.right.clamp(0.0, 1.0) * page_w;
        let top_pt = (1.0 - norm_rect.top.clamp(0.0, 1.0)) * page_h;
        let bottom_pt = (1.0 - norm_rect.bottom.clamp(0.0, 1.0)) * page_h;

        let pdf_rect = PdfRect::new(
            PdfPoints::new(bottom_pt.min(top_pt) - 1.5),
            PdfPoints::new(left_pt.min(right_pt) - 1.5),
            PdfPoints::new(bottom_pt.max(top_pt) + 1.5),
            PdfPoints::new(left_pt.max(right_pt) + 1.5),
        );

        let bg_color = PdfColor::new(
            bg_color_rgba[0],
            bg_color_rgba[1],
            bg_color_rgba[2],
            bg_color_rgba[3],
        );
        let cover = PdfPagePathObject::new_rect(
            &self.doc,
            pdf_rect,
            None,
            None,
            Some(bg_color),
        )
        .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.objects_mut()
            .add_path_object(cover)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        if !text.trim().is_empty() {
            let color = PdfColor::new(
                text_color_rgba[0],
                text_color_rgba[1],
                text_color_rgba[2],
                text_color_rgba[3],
            );
            let line_height = font_size_pt * 1.2;
            let start_y = (top_pt - font_size_pt).max(4.0);
            for (i, line) in text.lines().enumerate() {
                if line.is_empty() {
                    continue;
                }
                let mut text_obj = PdfPageTextObject::new(
                    &self.doc,
                    line,
                    font,
                    PdfPoints::new(font_size_pt),
                )
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
                text_obj
                    .set_fill_color(color)
                    .map_err(|e| PdfError::EditFailed(e.to_string()))?;
                text_obj
                    .translate(
                        PdfPoints::new(left_pt),
                        PdfPoints::new((start_y - i as f32 * line_height).max(4.0)),
                    )
                    .map_err(|e| PdfError::EditFailed(e.to_string()))?;
                page.objects_mut()
                    .add_text_object(text_obj)
                    .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            }
        }

        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn add_highlight(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        color_rgba: [u8; 4],
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let left_pt = norm_rect.left.clamp(0.0, 1.0) * page_w;
        let right_pt = norm_rect.right.clamp(0.0, 1.0) * page_w;
        let top_pt = (1.0 - norm_rect.top.clamp(0.0, 1.0)) * page_h;
        let bottom_pt = (1.0 - norm_rect.bottom.clamp(0.0, 1.0)) * page_h;

        let pdf_rect = PdfRect::new(
            PdfPoints::new(bottom_pt.min(top_pt)),
            PdfPoints::new(left_pt.min(right_pt)),
            PdfPoints::new(bottom_pt.max(top_pt)),
            PdfPoints::new(left_pt.max(right_pt)),
        );

        let fill = PdfColor::new(color_rgba[0], color_rgba[1], color_rgba[2], color_rgba[3]);
        let rect_obj = PdfPagePathObject::new_rect(
            &self.doc,
            pdf_rect,
            None,
            None,
            Some(fill),
        )
        .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.objects_mut()
            .add_path_object(rect_obj)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn save_to_file(&self, path: &Path) -> Result<(), PdfError> {
        self.doc
            .save_to_file(path)
            .map_err(|e| PdfError::SaveFailed(e.to_string()))
    }

    fn save_to_bytes(&self) -> Result<Vec<u8>, PdfError> {
        self.doc
            .save_to_bytes()
            .map_err(|e| PdfError::SaveFailed(e.to_string()))
    }

    fn insert_blank_page(
        &mut self,
        index: usize,
        width_pt: f32,
        height_pt: f32,
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(index.min(self.page_count()))
            .map_err(|_| PdfError::InvalidPage(index))?;
        self.doc
            .pages_mut()
            .create_page_at_index(
                PdfPagePaperSize::Custom(PdfPoints::new(width_pt), PdfPoints::new(height_pt)),
                idx,
            )
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn delete_page(&mut self, page_index: usize) -> Result<(), PdfError> {
        if self.page_count() <= 1 {
            return Err(PdfError::EditFailed(
                "No se puede eliminar la única página del documento.".to_string(),
            ));
        }
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let page = self
            .doc
            .pages_mut()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        page.delete()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn append_pdf_from_file(&mut self, path: &Path) -> Result<usize, PdfError> {
        let pdfium = init_pdfium()?;
        let other = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|e| PdfError::OpenFailed(e.to_string()))?;
        let added = other.pages().len() as usize;
        self.doc
            .pages_mut()
            .append(&other)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(added)
    }

    fn add_freehand_path(
        &mut self,
        page_index: usize,
        points_norm: &[(f32, f32)],
        stroke_width_pt: f32,
        color_rgba: [u8; 4],
    ) -> Result<(), PdfError> {
        if points_norm.len() < 2 {
            return Ok(());
        }
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let color = PdfColor::new(color_rgba[0], color_rgba[1], color_rgba[2], color_rgba[3]);
        let first = points_norm[0];
        let mut path_obj = PdfPagePathObject::new(
            &self.doc,
            PdfPoints::new(first.0.clamp(0.0, 1.0) * page_w),
            PdfPoints::new((1.0 - first.1.clamp(0.0, 1.0)) * page_h),
            Some(color),
            Some(PdfPoints::new(stroke_width_pt.max(0.5))),
            None,
        )
        .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        for pt in points_norm.iter().skip(1) {
            path_obj
                .line_to(
                    PdfPoints::new(pt.0.clamp(0.0, 1.0) * page_w),
                    PdfPoints::new((1.0 - pt.1.clamp(0.0, 1.0)) * page_h),
                )
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        }

        page.objects_mut()
            .add_path_object(path_obj)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn add_line(
        &mut self,
        page_index: usize,
        start_norm: (f32, f32),
        end_norm: (f32, f32),
        stroke_width_pt: f32,
        color_rgba: [u8; 4],
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let color = PdfColor::new(color_rgba[0], color_rgba[1], color_rgba[2], color_rgba[3]);
        let line_obj = PdfPagePathObject::new_line(
            &self.doc,
            PdfPoints::new(start_norm.0.clamp(0.0, 1.0) * page_w),
            PdfPoints::new((1.0 - start_norm.1.clamp(0.0, 1.0)) * page_h),
            PdfPoints::new(end_norm.0.clamp(0.0, 1.0) * page_w),
            PdfPoints::new((1.0 - end_norm.1.clamp(0.0, 1.0)) * page_h),
            color,
            PdfPoints::new(stroke_width_pt.max(0.5)),
        )
        .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.objects_mut()
            .add_path_object(line_obj)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn add_rect_shape(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        stroke_width_pt: f32,
        stroke_rgba: [u8; 4],
        fill_rgba: Option<[u8; 4]>,
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let left_pt = norm_rect.left.clamp(0.0, 1.0) * page_w;
        let right_pt = norm_rect.right.clamp(0.0, 1.0) * page_w;
        let top_pt = (1.0 - norm_rect.top.clamp(0.0, 1.0)) * page_h;
        let bottom_pt = (1.0 - norm_rect.bottom.clamp(0.0, 1.0)) * page_h;

        let pdf_rect = PdfRect::new(
            PdfPoints::new(bottom_pt.min(top_pt)),
            PdfPoints::new(left_pt.min(right_pt)),
            PdfPoints::new(bottom_pt.max(top_pt)),
            PdfPoints::new(left_pt.max(right_pt)),
        );

        let stroke_color = PdfColor::new(
            stroke_rgba[0],
            stroke_rgba[1],
            stroke_rgba[2],
            stroke_rgba[3],
        );
        let fill_color = fill_rgba.map(|c| PdfColor::new(c[0], c[1], c[2], c[3]));

        let rect_obj = PdfPagePathObject::new_rect(
            &self.doc,
            pdf_rect,
            Some(stroke_color),
            Some(PdfPoints::new(stroke_width_pt.max(0.5))),
            fill_color,
        )
        .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.objects_mut()
            .add_path_object(rect_obj)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn add_image_bytes(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        image_bytes: &[u8],
    ) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let dyn_img = image::load_from_memory(image_bytes)
            .map_err(|e| PdfError::EditFailed(format!("Imagen de firma inválida: {e}")))?;

        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        let left_pt = norm_rect.left.clamp(0.0, 1.0) * page_w;
        let right_pt = norm_rect.right.clamp(0.0, 1.0) * page_w;
        let top_pt = (1.0 - norm_rect.top.clamp(0.0, 1.0)) * page_h;
        let bottom_pt = (1.0 - norm_rect.bottom.clamp(0.0, 1.0)) * page_h;

        let w_pt = (right_pt - left_pt).abs().max(12.0);
        let h_pt = (top_pt - bottom_pt).abs().max(8.0);

        let mut img_obj = PdfPageImageObject::new_with_size(
            &self.doc,
            &dyn_img,
            PdfPoints::new(w_pt),
            PdfPoints::new(h_pt),
        )
        .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        img_obj
            .translate(
                PdfPoints::new(left_pt.min(right_pt)),
                PdfPoints::new(bottom_pt.min(top_pt)),
            )
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.objects_mut()
            .add_image_object(img_obj)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn reorder_page(&mut self, from_index: usize, to_index: usize) -> Result<(), PdfError> {
        let count = self.page_count();
        if from_index >= count || to_index >= count {
            return Err(PdfError::InvalidPage(from_index.max(to_index)));
        }
        if from_index == to_index {
            return Ok(());
        }
        // La página se inserta en el lugar nuevo y se saca del viejo. Rearmar el documento
        // entero perdía el índice, los adjuntos y los datos del autor.
        let forward = to_index > from_index;
        self.insert_copy_of_page(from_index, if forward { to_index + 1 } else { to_index })?;
        self.delete_page(if forward { from_index } else { from_index + 1 })
    }

    fn rotate_single_page(&mut self, page_index: usize, delta_cw_90: i32) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages_mut()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let cur = match page.rotation().unwrap_or(PdfPageRenderRotation::None) {
            PdfPageRenderRotation::None => 0i32,
            PdfPageRenderRotation::Degrees90 => 1,
            PdfPageRenderRotation::Degrees180 => 2,
            PdfPageRenderRotation::Degrees270 => 3,
        };
        let next = match (cur + delta_cw_90).rem_euclid(4) {
            1 => PdfPageRenderRotation::Degrees90,
            2 => PdfPageRenderRotation::Degrees180,
            3 => PdfPageRenderRotation::Degrees270,
            _ => PdfPageRenderRotation::None,
        };
        page.set_rotation(next);
        Ok(())
    }

    fn duplicate_page(&mut self, page_index: usize) -> Result<(), PdfError> {
        let count = self.page_count();
        if page_index >= count {
            return Err(PdfError::InvalidPage(page_index));
        }
        self.insert_copy_of_page(page_index, page_index + 1)
    }

    fn extract_pages_to_file(
        &self,
        page_indices: &[usize],
        dest_path: &Path,
    ) -> Result<(), PdfError> {
        if page_indices.is_empty() {
            return Err(PdfError::EditFailed(
                "No se seleccionó ninguna página para extraer.".to_string(),
            ));
        }
        let count = self.page_count();
        let pdfium = init_pdfium()?;
        let mut new_doc = pdfium
            .create_new_pdf()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        for (dst, &src) in page_indices.iter().enumerate() {
            if src >= count {
                return Err(PdfError::InvalidPage(src));
            }
            new_doc
                .pages_mut()
                .copy_page_from_document(&self.doc, src as u16, dst as u16)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        }
        new_doc
            .save_to_file(dest_path)
            .map_err(|e| PdfError::SaveFailed(e.to_string()))
    }

    fn add_page_numbers(&mut self, prefix: &str) -> Result<(), PdfError> {
        let count = self.page_count();
        let font = self.doc.fonts_mut().helvetica();
        let color = PdfColor::new(75, 85, 99, 255);
        for i in 0..count {
            let mut page = self
                .doc
                .pages()
                .get(i as u16)
                .map_err(|_| PdfError::InvalidPage(i))?;
            let page_w = page.width().value;
            let label = if prefix.trim().is_empty() {
                format!("{} / {}", i + 1, count)
            } else {
                format!("{} {} / {}", prefix.trim(), i + 1, count)
            };
            let mut text_obj = PdfPageTextObject::new(&self.doc, label, font, PdfPoints::new(10.0))
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            text_obj
                .set_fill_color(color)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            let est_w = text_obj.width().map(|w| w.value).unwrap_or(40.0);
            text_obj
                .translate(PdfPoints::new((page_w - est_w) / 2.0), PdfPoints::new(20.0))
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            page.objects_mut()
                .add_text_object(text_obj)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            page.regenerate_content()
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        }
        Ok(())
    }

    fn redact_region(&mut self, page_index: usize, norm_rect: NormalizedRect) -> Result<(), PdfError> {
        let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
        let mut page = self
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let page_w = page.width().value;
        let page_h = page.height().value;

        // 1. Remove any underlying native text objects intersecting the redaction box
        let mut to_remove = Vec::new();
        for (obj_idx, obj) in page.objects().iter().enumerate() {
            if let Some(t) = obj.as_text_object() {
                if let Ok(b) = t.bounds() {
                    let r = Self::pdf_rect_to_normalized(b.to_rect(), page_w, page_h);
                    if r.intersects(&norm_rect) {
                        to_remove.push(obj_idx);
                    }
                }
            }
        }
        for obj_idx in to_remove.into_iter().rev() {
            if let Ok(removed) = page.objects_mut().remove_object_at_index(obj_idx) {
                std::mem::forget(removed);
            }
        }

        // 2. Paint a solid opaque black redaction bar over the censored region
        let left_pt = norm_rect.left.clamp(0.0, 1.0) * page_w;
        let right_pt = norm_rect.right.clamp(0.0, 1.0) * page_w;
        let top_pt = (1.0 - norm_rect.top.clamp(0.0, 1.0)) * page_h;
        let bottom_pt = (1.0 - norm_rect.bottom.clamp(0.0, 1.0)) * page_h;

        let pdf_rect = PdfRect::new(
            PdfPoints::new(bottom_pt.min(top_pt)),
            PdfPoints::new(left_pt.min(right_pt)),
            PdfPoints::new(bottom_pt.max(top_pt)),
            PdfPoints::new(left_pt.max(right_pt)),
        );
        let bar = PdfPagePathObject::new_rect(
            &self.doc,
            pdf_rect,
            None,
            None,
            Some(PdfColor::new(12, 12, 14, 255)),
        )
        .map_err(|e| PdfError::EditFailed(e.to_string()))?;

        page.objects_mut()
            .add_path_object(bar)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        page.regenerate_content()
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        Ok(())
    }

    fn add_watermark(&mut self, text: &str, color_rgba: [u8; 4]) -> Result<(), PdfError> {
        let label = text.trim();
        if label.is_empty() {
            return Ok(());
        }
        let count = self.page_count();
        let font = self.doc.fonts_mut().helvetica_bold();
        let color = PdfColor::new(color_rgba[0], color_rgba[1], color_rgba[2], color_rgba[3]);

        for i in 0..count {
            let mut page = self
                .doc
                .pages()
                .get(i as u16)
                .map_err(|_| PdfError::InvalidPage(i))?;
            let page_w = page.width().value;
            let page_h = page.height().value;

            let font_size = (page_w / (label.len().max(6) as f32 * 0.95)).clamp(28.0, 72.0);
            let mut text_obj = PdfPageTextObject::new(&self.doc, label, font, PdfPoints::new(font_size))
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            text_obj
                .set_fill_color(color)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            let _ = text_obj.rotate_counter_clockwise_degrees(35.0);
            text_obj
                .translate(PdfPoints::new(page_w * 0.22), PdfPoints::new(page_h * 0.36))
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;

            page.objects_mut()
                .add_text_object(text_obj)
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
            page.regenerate_content()
                .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        }
        Ok(())
    }

    fn page_summary(&self, page_index: usize) -> Result<(PageSize, Vec<PageNote>), PdfError> {
        let page = self.page_at(page_index)?;
        let size = PageSize {
            width_pt: page.width().value,
            height_pt: page.height().value,
        };
        let mut notes = Vec::new();
        for (index, annotation) in page.annotations().iter().enumerate() {
            let Some(note) = annotation.as_text_annotation() else {
                continue;
            };
            let (Some(text), Ok(rect)) = (note.contents(), note.bounds()) else {
                continue;
            };
            if text.trim().is_empty() {
                continue;
            }
            let (norm_x, norm_y) = point_to_view(
                &page,
                (rect.left().value + rect.right().value) / 2.0,
                (rect.bottom().value + rect.top().value) / 2.0,
            );
            notes.push(PageNote { index, norm_x, norm_y, text });
        }
        Ok((size, notes))
    }

    fn add_note(&mut self, page_index: usize, norm_x: f32, norm_y: f32, text: &str) -> Result<(), PdfError> {
        const HALF: f32 = 10.0;
        let mut page = self.page_at(page_index)?;
        let (x, y) = point_from_view(&page, norm_x, norm_y);
        let mut note = page
            .annotations_mut()
            .create_text_annotation(text)
            .map_err(|e| PdfError::EditFailed(e.to_string()))?;
        note.set_bounds(PdfRect::new_from_values(y - HALF, x - HALF, y + HALF, x + HALF))
            .map_err(|e| PdfError::EditFailed(e.to_string()))
    }

    fn delete_note(&mut self, page_index: usize, note_index: usize) -> Result<(), PdfError> {
        let mut page = self.page_at(page_index)?;
        let note = u32::try_from(note_index)
            .ok()
            .and_then(|i| page.annotations().get(i as _).ok())
            .filter(|a| a.as_text_annotation().is_some())
            .ok_or_else(|| PdfError::EditFailed("Esa nota ya no existe.".to_string()))?;
        page.annotations_mut()
            .delete_annotation(note)
            .map_err(|e| PdfError::EditFailed(e.to_string()))
    }

    fn attachments(&self) -> Vec<AttachmentInfo> {
        self.doc
            .attachments()
            .iter()
            .enumerate()
            .map(|(index, att)| AttachmentInfo {
                index,
                name: att.name(),
                size_bytes: att.len(),
            })
            .collect()
    }

    fn extract_attachment(&self, index: usize, dest_path: &Path) -> Result<(), PdfError> {
        let att = self
            .doc
            .attachments()
            .get(index as u16)
            .map_err(|e| PdfError::OpenFailed(format!("Adjunto no encontrado: {e}")))?;
        att.save_to_file(dest_path)
            .map_err(|e| PdfError::SaveFailed(e.to_string()))
    }
}
