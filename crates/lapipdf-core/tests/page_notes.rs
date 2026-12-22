//! Un archivo por prueba: PDFium queda tomado por el primer hilo que lo usa y dos pruebas en el mismo proceso se cuelgan.
use lapipdf_core::{sample_pdf::generate_sample_pdf, PageNote, PdfDocument, PdfEngine, PdfiumEngine};

#[test]
fn notes_are_saved_in_the_pdf_and_follow_their_page() {
    let engine = PdfiumEngine::new().expect("pdfium.dll should load from libs/");
    let notes = |doc: &dyn PdfDocument, page: usize| -> Vec<PageNote> { doc.page_summary(page).unwrap().1 };
    let near = |n: &PageNote, x: f32, y: f32| (n.norm_x - x).abs() < 0.002 && (n.norm_y - y).abs() < 0.002;
    let mut doc = engine.open_bytes(generate_sample_pdf(), None).expect("open");
    assert!(notes(doc.as_ref(), 0).is_empty());

    doc.add_note(0, 0.8, 0.3, "Revisar: ñandú, año € 😀\nsegunda línea").expect("add");
    doc.add_note(0, 0.2, 0.6, "Otra").expect("add");
    // En una página girada la nota queda donde se hizo clic.
    for turn in 1..=3 {
        doc.rotate_single_page(1, 1).expect("rotate");
        doc.add_note(1, 0.1, 0.25, &format!("giro {turn}")).expect("add");
        let last = notes(doc.as_ref(), 1).pop().unwrap();
        assert!(near(&last, 0.1, 0.25), "{last:?}");
    }

    let mut doc = engine.open_bytes(doc.save_to_bytes().unwrap(), None).expect("reopen");
    let saved = notes(doc.as_ref(), 0);
    assert_eq!(saved.len(), 2);
    assert_eq!(saved[0].text, "Revisar: ñandú, año € 😀\nsegunda línea");
    assert!(near(&saved[0], 0.8, 0.3) && near(&saved[1], 0.2, 0.6), "{saved:?}");

    doc.reorder_page(0, 2).expect("reorder");
    assert_eq!(notes(doc.as_ref(), 2).len(), 2);
    assert_eq!(notes(doc.as_ref(), 0).len(), 3);
    doc.delete_note(2, saved[0].index).expect("delete");
    let left = notes(doc.as_ref(), 2);
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].text, "Otra");
    assert!(doc.delete_note(2, 99).is_err());
}
