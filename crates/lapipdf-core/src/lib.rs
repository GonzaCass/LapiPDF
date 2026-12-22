pub mod engine;
pub mod fonts;
pub mod ocr;
pub mod pdfium_backend;
pub mod sample_pdf;

pub use engine::{
    AttachmentInfo, CharBox, DocumentMetadata, EditableTextBlock, NormalizedRect, OutlineItem,
    PageNote, PageRotation, PageSize, PdfDocument, PdfEngine, PdfError, RenderOptions, RenderedPage,
    SearchMatch, SearchOptions, TextStyle,
};
pub use ocr::{recognize_rendered_page, OcrLine, OcrPageResult, OcrWord};
pub use pdfium_backend::PdfiumEngine;
