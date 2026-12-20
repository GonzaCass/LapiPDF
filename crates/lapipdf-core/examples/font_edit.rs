//! Prueba manual de edición conservando la fuente:
//! cargo run --release -p lapipdf-core --example font_edit -- entrada.pdf carpeta_salida
use lapipdf_core::{PageRotation, PdfEngine, PdfiumEngine, RenderOptions, TextStyle};
use std::path::Path;

fn save_png(doc: &dyn lapipdf_core::PdfDocument, out: &Path) {
    let size = doc.page_size(0).unwrap();
    let w = 1100u32;
    let h = (w as f32 * size.height_pt / size.width_pt) as u32;
    let r = doc.render_page(0, RenderOptions::for_size(w, h, PageRotation::Deg0)).unwrap();
    image::save_buffer(out, &r.rgba, r.width, r.height, image::ColorType::Rgba8).unwrap();
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = Path::new(&args[1]);
    let out = Path::new(&args[2]);
    let engine = PdfiumEngine::new().unwrap();
    let mut doc = engine.open_file(input, None).unwrap();
    save_png(doc.as_ref(), &out.join("antes.png"));

    let blocks: Vec<_> = doc.editable_text_blocks(0).unwrap().into_iter().filter(|b| b.is_native).collect();
    for b in blocks.iter().take(12) {
        println!("#{:?} {:<28} familia={:<22} {:>5.1}pt b={} i={} serif={} {:?}",
            b.object_index, b.font_name, b.font_family, b.font_size_pt, b.is_bold, b.is_italic, b.is_serif,
            b.text.chars().take(40).collect::<String>());
    }

    // 1) Edición nativa con letras que seguramente no están en el subconjunto de la fuente.
    let target = blocks.iter().max_by_key(|b| b.text.trim().chars().count()).expect("bloque");
    let new_text = format!("{} ÑQZ wxyz 789", target.text.trim());
    println!("\nEditando objeto {:?}: {:?}", target.object_index, new_text);
    doc.edit_native_text_object(0, target.object_index.unwrap(), &new_text).unwrap();

    // 2) Ruta de reemplazo por región (la que se usa cuando no hay objeto nativo) con el estilo detectado.
    if let Some(b) = blocks.iter().filter(|b| b.is_bold && b.object_index != target.object_index).next() {
        let style = TextStyle { font_name: b.font_name.clone(), is_bold: b.is_bold, is_italic: b.is_italic,
            is_serif: b.is_serif, is_mono: b.is_mono };
        println!("Reemplazando región de {:?} con estilo {:?}", b.text, style);
        doc.replace_region_with_text(0, b.rect, "Título reemplazado Ñandú", b.font_size_pt, b.color_rgba,
            [255, 255, 255, 255], &style).unwrap();
    }

    save_png(doc.as_ref(), &out.join("despues.png"));
    doc.save_to_file(&out.join("editado.pdf")).unwrap();
    let again = engine.open_file(&out.join("editado.pdf"), None).unwrap();
    let text = again.page_text(0).unwrap();
    println!("\nTexto releído contiene la edición: {} -> {:?}", text.contains("ÑQZ wxyz 789"), text.lines().filter(|l| l.contains("digo")).collect::<Vec<_>>());
    println!("Texto releído contiene el reemplazo: {}", text.contains("Ñandú"));
}
