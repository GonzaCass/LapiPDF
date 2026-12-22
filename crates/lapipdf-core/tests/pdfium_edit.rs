//! Un archivo por prueba: PDFium queda tomado por el primer hilo que lo usa y dos pruebas en el mismo proceso se cuelgan.
use lapipdf_core::{sample_pdf::generate_sample_pdf, PdfEngine, PdfiumEngine};

#[test]
fn pdfium_edits_saves_and_ocrs_sample_pdf() {
    let engine = PdfiumEngine::new().expect("pdfium.dll should load");
    let mut doc = engine
        .open_bytes(generate_sample_pdf(), None)
        .expect("sample PDF should open");

    // Test OCR on page 0
    let ocr = doc.ocr_page(0).expect("Windows OCR should recognize page 0");
    assert!(
        ocr.full_text.to_lowercase().contains("lapipdf"),
        "OCR text should contain LapiPDF, got: {}",
        ocr.full_text
    );
    assert!(!ocr.lines.is_empty());

    // Test adding text + highlight + saving to disk and reopening
    doc.add_text(0, 0.1, 0.85, "Texto editado en LapiPDF", 14.0, [20, 40, 180, 255], &Default::default())
        .expect("add_text should succeed");
    doc.add_highlight(
        0,
        lapipdf_core::NormalizedRect {
            left: 0.1,
            top: 0.1,
            right: 0.5,
            bottom: 0.15,
        },
        [255, 230, 0, 100],
    )
    .expect("add_highlight should succeed");

    let out_path = std::env::temp_dir().join("lapipdf_test_edited.pdf");
    doc.save_to_file(&out_path).expect("save_to_file should succeed");

    let reopened = engine
        .open_file(&out_path, None)
        .expect("reopened edited PDF should load");
    let text = reopened.page_text(0).expect("page 0 text");
    assert!(text.contains("Texto editado en LapiPDF"));
    let _ = std::fs::remove_file(&out_path);
}
