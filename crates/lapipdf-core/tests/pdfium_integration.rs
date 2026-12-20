use lapipdf_core::{
    sample_pdf::generate_sample_pdf, PageRotation, PdfEngine, PdfiumEngine, RenderOptions,
    SearchOptions,
};

#[test]
fn pdfium_renders_and_searches_sample_pdf() {
    let engine = PdfiumEngine::new().expect("pdfium.dll should load from libs/");
    let doc = engine
        .open_bytes(generate_sample_pdf(), None)
        .expect("sample PDF should open");

    assert_eq!(doc.page_count(), 3);

    let size = doc.page_size(0).expect("page 0 size");
    assert!((size.width_pt - 595.0).abs() < 1.0);
    assert!((size.height_pt - 842.0).abs() < 1.0);

    let rendered = doc
        .render_page(0, RenderOptions::for_size(300, 424, PageRotation::Deg0))
        .expect("page 0 should render");
    assert_eq!(rendered.width, 300);
    assert!(rendered.height > 400);
    assert_eq!(rendered.rgba.len(), (rendered.width * rendered.height * 4) as usize);

    let text = doc.page_text(0).expect("page 0 text");
    assert!(text.contains("LapiPDF"));

    let outline = doc.outline();
    assert_eq!(outline.len(), 3);
    assert_eq!(outline[0].page_index, Some(0));
    assert_eq!(outline[1].page_index, Some(1));
    assert_eq!(outline[2].page_index, Some(2));

    let meta = doc.metadata();
    assert_eq!(meta.page_count, 3);
    assert_eq!(meta.title.as_deref(), Some("Guia de Bienvenida de LapiPDF"));
    assert!(!meta.is_encrypted);

    let matches = doc.search("Rust", SearchOptions::default());
    assert!(!matches.is_empty(), "expected matches for 'Rust'");
}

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
