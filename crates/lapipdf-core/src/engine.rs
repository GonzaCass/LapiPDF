use std::path::Path;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PdfError {
    #[error("No se pudo inicializar el motor PDF: {0}")]
    EngineInit(String),

    #[error("El documento está protegido con contraseña")]
    PasswordRequired,

    #[error("Contraseña incorrecta")]
    InvalidPassword,

    #[error("No se pudo abrir el archivo PDF: {0}")]
    OpenFailed(String),

    #[error("Índice de página fuera de rango: {0}")]
    InvalidPage(usize),

    #[error("Error al renderizar la página {page}: {reason}")]
    RenderFailed { page: usize, reason: String },

    #[error("Error de extracción de texto: {0}")]
    TextError(String),

    #[error("Error de reconocimiento OCR: {0}")]
    OcrFailed(String),

    #[error("Error al modificar el PDF: {0}")]
    EditFailed(String),

    #[error("Error al guardar el PDF: {0}")]
    SaveFailed(String),
}

/// Page dimensions in PDF points (1/72 inch).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PageSize {
    pub width_pt: f32,
    pub height_pt: f32,
}

impl PageSize {
    pub fn aspect_ratio(&self) -> f32 {
        if self.height_pt > 0.0 {
            self.width_pt / self.height_pt
        } else {
            1.0
        }
    }

    pub fn rotated(&self, rotation: PageRotation) -> Self {
        match rotation {
            PageRotation::Deg0 | PageRotation::Deg180 => *self,
            PageRotation::Deg90 | PageRotation::Deg270 => Self {
                width_pt: self.height_pt,
                height_pt: self.width_pt,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum PageRotation {
    #[default]
    Deg0,
    Deg90,
    Deg180,
    Deg270,
}

impl PageRotation {
    pub fn rotate_cw(self) -> Self {
        match self {
            Self::Deg0 => Self::Deg90,
            Self::Deg90 => Self::Deg180,
            Self::Deg180 => Self::Deg270,
            Self::Deg270 => Self::Deg0,
        }
    }

    pub fn rotate_ccw(self) -> Self {
        match self {
            Self::Deg0 => Self::Deg270,
            Self::Deg90 => Self::Deg0,
            Self::Deg180 => Self::Deg90,
            Self::Deg270 => Self::Deg180,
        }
    }

    pub fn degrees(self) -> u16 {
        match self {
            Self::Deg0 => 0,
            Self::Deg90 => 90,
            Self::Deg180 => 180,
            Self::Deg270 => 270,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct RenderOptions {
    pub width_px: u32,
    pub height_px: u32,
    pub rotation: PageRotation,
    pub render_annotations: bool,
    pub render_forms: bool,
    pub invert_colors: bool,
}

impl RenderOptions {
    pub fn for_size(width_px: u32, height_px: u32, rotation: PageRotation) -> Self {
        Self {
            width_px: width_px.max(1),
            height_px: height_px.max(1),
            rotation,
            render_annotations: true,
            render_forms: true,
            invert_colors: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct RenderedPage {
    pub width: u32,
    pub height: u32,
    /// Straight RGBA8 pixel buffer (width * height * 4 bytes).
    pub rgba: Vec<u8>,
}

/// Rectangle in normalized top-left page coordinates `[0.0, 1.0]`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct NormalizedRect {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

impl NormalizedRect {
    pub fn is_valid(&self) -> bool {
        self.right > self.left && self.bottom > self.top
    }

    /// Transform a normalized rectangle from unrotated page coordinates to the given rotation.
    pub fn rotated(&self, rotation: PageRotation) -> Self {
        match rotation {
            PageRotation::Deg0 => *self,
            PageRotation::Deg90 => Self {
                left: 1.0 - self.bottom,
                top: self.left,
                right: 1.0 - self.top,
                bottom: self.right,
            },
            PageRotation::Deg180 => Self {
                left: 1.0 - self.right,
                top: 1.0 - self.bottom,
                right: 1.0 - self.left,
                bottom: 1.0 - self.top,
            },
            PageRotation::Deg270 => Self {
                left: self.top,
                top: 1.0 - self.right,
                right: self.bottom,
                bottom: 1.0 - self.left,
            },
        }
    }

    pub fn intersects(&self, other: &Self) -> bool {
        self.left < other.right
            && self.right > other.left
            && self.top < other.bottom
            && self.bottom > other.top
    }
}

#[derive(Debug, Clone)]
pub struct CharBox {
    pub ch: char,
    pub rect: NormalizedRect,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SearchOptions {
    pub match_case: bool,
    pub match_whole_word: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchMatch {
    pub page_index: usize,
    pub rects: Vec<NormalizedRect>,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutlineItem {
    pub title: String,
    pub page_index: Option<usize>,
    pub children: Vec<OutlineItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DocumentMetadata {
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub creator: Option<String>,
    pub producer: Option<String>,
    pub creation_date: Option<String>,
    pub mod_date: Option<String>,
    pub pdf_version: String,
    pub page_count: usize,
    pub file_size_bytes: Option<u64>,
    pub is_encrypted: bool,
}

/// An editable text block on a PDF page — either a native PDF text object
/// (preserving original font/size/color) or an OCR-recognized line on a scanned page.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditableTextBlock {
    pub id: String,
    pub page_index: usize,
    pub object_index: Option<usize>,
    pub is_native: bool,
    pub text: String,
    pub rect: NormalizedRect,
    pub font_name: String,
    /// Familia legible para mostrar y para CSS (por ejemplo «Times New Roman»).
    #[serde(default)]
    pub font_family: String,
    pub font_size_pt: f32,
    pub is_bold: bool,
    pub is_italic: bool,
    pub is_serif: bool,
    pub is_mono: bool,
    pub color_rgba: [u8; 4],
    /// Objetos de texto nativos que forman esta línea, ordenados de izquierda a derecha.
    /// Los PDF de Chrome/Edge guardan cada letra por separado; se agrupan para editar la línea entera.
    #[serde(default)]
    pub group_indices: Vec<usize>,
}

/// Estilo tipográfico con el que escribir texto nuevo o reemplazado. Se intenta usar la misma
/// fuente instalada en el sistema; si no está, una de las 14 estándar con el mismo aspecto.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TextStyle {
    #[serde(default)]
    pub font_name: String,
    #[serde(default)]
    pub is_bold: bool,
    #[serde(default)]
    pub is_italic: bool,
    #[serde(default)]
    pub is_serif: bool,
    #[serde(default)]
    pub is_mono: bool,
}

/// Nota adhesiva (anotación `Text` del PDF). La posición es el centro del ícono en la página
/// tal como se ve, de 0 a 1 desde arriba a la izquierda.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PageNote {
    /// Lugar en la lista de anotaciones de la página: vale hasta el próximo cambio.
    pub index: usize,
    pub norm_x: f32,
    pub norm_y: f32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentInfo {
    pub index: usize,
    pub name: String,
    pub size_bytes: usize,
}

/// Engine-agnostic PDF engine trait (implemented by PDFium, and extensible to pure-Rust engines).
pub trait PdfEngine {
    fn engine_name(&self) -> &'static str;

    fn open_file(
        &self,
        path: &Path,
        password: Option<&str>,
    ) -> Result<Box<dyn PdfDocument>, PdfError>;

    fn open_bytes(
        &self,
        bytes: Vec<u8>,
        password: Option<&str>,
    ) -> Result<Box<dyn PdfDocument>, PdfError>;

    fn create_blank(&self, width_pt: f32, height_pt: f32) -> Result<Box<dyn PdfDocument>, PdfError>;

    fn create_from_images(&self, image_paths: &[std::path::PathBuf]) -> Result<Box<dyn PdfDocument>, PdfError>;
}

/// Engine-agnostic loaded PDF document trait.
pub trait PdfDocument {
    fn page_count(&self) -> usize;
    fn page_size(&self, page_index: usize) -> Result<PageSize, PdfError>;
    fn render_page(
        &self,
        page_index: usize,
        options: RenderOptions,
    ) -> Result<RenderedPage, PdfError>;
    fn outline(&self) -> Vec<OutlineItem>;
    fn metadata(&self) -> DocumentMetadata;
    fn page_text(&self, page_index: usize) -> Result<String, PdfError>;
    fn page_char_boxes(&self, page_index: usize) -> Result<Vec<CharBox>, PdfError>;
    fn search(&self, query: &str, options: SearchOptions) -> Vec<SearchMatch>;

    /// Run OCR on the given page by rendering at high resolution.
    fn ocr_page(&self, page_index: usize) -> Result<crate::ocr::OcrPageResult, PdfError>;

    /// Return all editable text blocks on the page: native PDF text objects when present
    /// (preserving exact font/typography), or automatic OCR lines for scanned pages.
    fn editable_text_blocks(&self, page_index: usize) -> Result<Vec<EditableTextBlock>, PdfError>;

    /// Edit a native PDF text object in-place, preserving its exact original font, size, and color.
    fn edit_native_text_object(
        &mut self,
        page_index: usize,
        object_index: usize,
        new_text: &str,
    ) -> Result<(), PdfError>;

    /// Reemplaza una línea formada por varios objetos de texto (ver `group_indices`): deja el primero
    /// con el texto nuevo (conservando su fuente) y quita el resto.
    fn edit_native_text_group(
        &mut self,
        page_index: usize,
        object_indices: &[usize],
        new_text: &str,
    ) -> Result<(), PdfError>;

    /// Mueve juntos todos los objetos de una línea agrupada.
    fn move_native_text_group(
        &mut self,
        page_index: usize,
        object_indices: &[usize],
        dx_norm: f32,
        dy_norm: f32,
    ) -> Result<(), PdfError>;

    /// Move a native PDF text object in-place by normalized page deltas (top-left coordinates).
    fn move_native_text_object(
        &mut self,
        page_index: usize,
        object_index: usize,
        dx_norm: f32,
        dy_norm: f32,
    ) -> Result<(), PdfError>;

    /// Insert a new text object at normalized top-left page coordinates.
    fn add_text(
        &mut self,
        page_index: usize,
        norm_x: f32,
        norm_y: f32,
        text: &str,
        font_size_pt: f32,
        color_rgba: [u8; 4],
        style: &TextStyle,
    ) -> Result<(), PdfError>;

    /// Cover a region with a background rectangle (whiteout) and place replacement text over it.
    fn replace_region_with_text(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        text: &str,
        font_size_pt: f32,
        text_color_rgba: [u8; 4],
        bg_color_rgba: [u8; 4],
        style: &TextStyle,
    ) -> Result<(), PdfError>;

    /// Add a translucent highlight rectangle to the page.
    fn add_highlight(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        color_rgba: [u8; 4],
    ) -> Result<(), PdfError>;

    /// Save the (possibly modified) PDF document to disk.
    fn save_to_file(&self, path: &Path) -> Result<(), PdfError>;

    /// Serialize the current PDF document into bytes (used for lossless Undo/Redo snapshots).
    fn save_to_bytes(&self) -> Result<Vec<u8>, PdfError>;

    /// Insert a blank page at `index` with the specified dimensions in PDF points.
    fn insert_blank_page(&mut self, index: usize, width_pt: f32, height_pt: f32) -> Result<(), PdfError>;

    /// Delete the page at `page_index`.
    fn delete_page(&mut self, page_index: usize) -> Result<(), PdfError>;

    /// Append all pages from another PDF file into this document.
    fn append_pdf_from_file(&mut self, path: &Path) -> Result<usize, PdfError>;

    /// Draw a freehand polyline path in normalized top-left page coordinates.
    fn add_freehand_path(
        &mut self,
        page_index: usize,
        points_norm: &[(f32, f32)],
        stroke_width_pt: f32,
        color_rgba: [u8; 4],
    ) -> Result<(), PdfError>;

    /// Draw a straight line segment between two normalized points.
    fn add_line(
        &mut self,
        page_index: usize,
        start_norm: (f32, f32),
        end_norm: (f32, f32),
        stroke_width_pt: f32,
        color_rgba: [u8; 4],
    ) -> Result<(), PdfError>;

    /// Draw a stroked (and optionally filled) rectangle.
    fn add_rect_shape(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        stroke_width_pt: f32,
        stroke_rgba: [u8; 4],
        fill_rgba: Option<[u8; 4]>,
    ) -> Result<(), PdfError>;

    /// Embed a PNG/JPEG image (e.g. transparent handwritten signature) at `norm_rect`.
    fn add_image_bytes(
        &mut self,
        page_index: usize,
        norm_rect: NormalizedRect,
        image_bytes: &[u8],
    ) -> Result<(), PdfError>;

    /// Move a page from `from_index` to `to_index` (drag-and-drop page reordering).
    fn reorder_page(&mut self, from_index: usize, to_index: usize) -> Result<(), PdfError>;

    /// Rotate a single page by `delta_cw_90` quarter-turns (e.g. +1 = 90° CW, -1 = 90° CCW).
    fn rotate_single_page(&mut self, page_index: usize, delta_cw_90: i32) -> Result<(), PdfError>;

    /// Duplicate the page at `page_index` right after it.
    fn duplicate_page(&mut self, page_index: usize) -> Result<(), PdfError>;

    /// Extract the specified 0-based page indices into a brand new PDF file.
    fn extract_pages_to_file(
        &self,
        page_indices: &[usize],
        dest_path: &Path,
    ) -> Result<(), PdfError>;

    /// Stamp clean page numbers at the bottom-center of every page.
    fn add_page_numbers(&mut self, prefix: &str) -> Result<(), PdfError>;

    /// Permanently redact a region: removes intersecting native text objects and paints an opaque black bar.
    fn redact_region(&mut self, page_index: usize, norm_rect: NormalizedRect) -> Result<(), PdfError>;

    /// Apply a translucent text watermark across every page of the document.
    fn add_watermark(&mut self, text: &str, color_rgba: [u8; 4]) -> Result<(), PdfError>;

    /// Tamaño y notas de una página, en una sola lectura.
    fn page_summary(&self, page_index: usize) -> Result<(PageSize, Vec<PageNote>), PdfError>;

    /// Agrega una nota adhesiva que se guarda dentro del PDF.
    fn add_note(&mut self, page_index: usize, norm_x: f32, norm_y: f32, text: &str) -> Result<(), PdfError>;

    /// Elimina la nota `note_index` (ver [`PageNote::index`]).
    fn delete_note(&mut self, page_index: usize, note_index: usize) -> Result<(), PdfError>;

    /// List embedded file attachments inside the PDF.
    fn attachments(&self) -> Vec<AttachmentInfo>;

    /// Extract an embedded attachment by index to disk.
    fn extract_attachment(&self, index: usize, dest_path: &Path) -> Result<(), PdfError>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_cycle_works() {
        let mut r = PageRotation::Deg0;
        r = r.rotate_cw();
        assert_eq!(r, PageRotation::Deg90);
        r = r.rotate_cw();
        assert_eq!(r, PageRotation::Deg180);
        r = r.rotate_cw();
        assert_eq!(r, PageRotation::Deg270);
        r = r.rotate_cw();
        assert_eq!(r, PageRotation::Deg0);
        assert_eq!(r.rotate_ccw(), PageRotation::Deg270);
    }

    #[test]
    fn normalized_rect_rotation_preserves_bounds() {
        let rect = NormalizedRect {
            left: 0.1,
            top: 0.2,
            right: 0.4,
            bottom: 0.5,
        };
        let r90 = rect.rotated(PageRotation::Deg90);
        assert!((r90.left - 0.5).abs() < 1e-5);
        assert!((r90.top - 0.1).abs() < 1e-5);
        assert!((r90.right - 0.8).abs() < 1e-5);
        assert!((r90.bottom - 0.4).abs() < 1e-5);
    }
}
