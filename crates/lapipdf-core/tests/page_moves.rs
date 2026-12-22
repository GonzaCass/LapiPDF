//! Un archivo por prueba: PDFium queda tomado por el primer hilo que lo usa y dos pruebas en el mismo proceso se cuelgan.
use lapipdf_core::{sample_pdf::generate_sample_pdf, PdfEngine, PdfDocument, PdfiumEngine};

#[test]
fn moving_and_duplicating_pages_keeps_outline_and_metadata() {
    let engine = PdfiumEngine::new().expect("pdfium.dll should load from libs/");
    let open = || engine.open_bytes(generate_sample_pdf(), None).expect("sample PDF should open");
    let texts = |doc: &dyn PdfDocument| -> Vec<String> {
        (0..doc.page_count()).map(|i| doc.page_text(i).unwrap()).collect()
    };
    let original = texts(open().as_ref());

    for (from, to, order) in [(0, 2, [1, 2, 0]), (2, 0, [2, 0, 1]), (0, 1, [1, 0, 2])] {
        let mut doc = open();
        doc.reorder_page(from, to).expect("reorder");
        let expected: Vec<_> = order.iter().map(|&i: &usize| original[i].clone()).collect();
        assert_eq!(texts(doc.as_ref()), expected, "{from} -> {to}");
        assert_eq!(doc.outline().len(), 3);
        assert_eq!(doc.metadata().title.as_deref(), Some("Guia de Bienvenida de LapiPDF"));
    }

    let mut doc = open();
    doc.duplicate_page(1).expect("duplicate");
    let t = texts(doc.as_ref());
    assert_eq!(t.len(), 4);
    assert_eq!((&t[1], &t[2], &t[3]), (&original[1], &original[1], &original[2]));
    assert_eq!(doc.outline()[2].page_index, Some(3));
}
