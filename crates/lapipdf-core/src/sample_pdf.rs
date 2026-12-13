/// Generates a valid, self-contained 3-page PDF document in pure Rust with
/// bookmarks/outline and searchable text so users can test LapiPDF immediately.
pub fn generate_sample_pdf() -> Vec<u8> {
    let mut out = Vec::new();
    let mut offsets: Vec<usize> = Vec::new();

    out.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let mut push_obj = |id: usize, body: &[u8]| {
        while offsets.len() <= id {
            offsets.push(0);
        }
        offsets[id] = out.len();
        out.extend_from_slice(format!("{id} 0 obj\n").as_bytes());
        out.extend_from_slice(body);
        out.extend_from_slice(b"\nendobj\n");
    };

    // 1: Catalog
    push_obj(
        1,
        b"<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>",
    );

    // 2: Pages
    push_obj(
        2,
        b"<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>",
    );

    // 9: Standard Helvetica & Helvetica-Bold fonts
    let font_res = b"<< /Font << /F1 9 0 R /F2 14 0 R >> >>";

    // Page 1
    let p1_stream = concat!(
        "BT\n",
        "/F2 26 Tf 54 750 Td (LapiPDF - Lector PDF Open Source en Rust) Tj\n",
        "/F1 12 Tf 0 -32 Td (Bienvenido a LapiPDF, una alternativa rapida, nativa y open source a Adobe Reader.) Tj\n",
        "0 -24 Td (Prueba las funciones incluidas en esta Fase 1:) Tj\n",
        "0 -22 Td (- Navegacion multi-pestana y desplazamiento continuo o por pagina) Tj\n",
        "0 -18 Td (- Zoom interactivo con Ctrl+Rueda, Ajustar al ancho y Ajustar a la pagina) Tj\n",
        "0 -18 Td (- Panel lateral con miniaturas y marcadores navegables) Tj\n",
        "0 -18 Td (- Busqueda de texto con Ctrl+F: prueba buscar la palabra 'Rust' o 'PDF') Tj\n",
        "0 -18 Td (- Seleccion y copia de texto con Ctrl+C y herramienta Mano) Tj\n",
        "0 -18 Td (- Modos de lectura: Claro, Oscuro, Sepia y Modo Noche) Tj\n",
        "0 -18 Td (- Propiedades del documento con Ctrl+D e impresion con Ctrl+P) Tj\n",
        "0 -36 Td (Pagina 1 de 3) Tj\n",
        "ET\n",
        "0.15 0.45 0.85 RG 2 w 54 735 m 540 735 l S\n"
    );
    push_obj(
        3,
        &format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources {} /Contents 4 0 R >>",
            std::str::from_utf8(font_res).unwrap()
        )
        .into_bytes(),
    );
    push_obj(
        4,
        &format!(
            "<< /Length {} >>\nstream\n{}endstream",
            p1_stream.len(),
            p1_stream
        )
        .into_bytes(),
    );

    // Page 2
    let p2_stream = concat!(
        "BT\n",
        "/F2 22 Tf 54 750 Td (Arquitectura Modular de LapiPDF) Tj\n",
        "/F1 12 Tf 0 -30 Td (1. lapipdf-core: Traits agnosticos PdfEngine y PdfDocument.) Tj\n",
        "0 -20 Td (   Implementado sobre PDFium para fidelidad profesional desde el dia 1.) Tj\n",
        "0 -24 Td (2. lapipdf-app: Interfaz nativa en Rust con egui / eframe.) Tj\n",
        "0 -20 Td (   Cache LRU de texturas, renderizado HiDPI y atajos estilo Adobe Reader.) Tj\n",
        "0 -30 Td (3. Hoja de ruta open source hacia paridad completa:) Tj\n",
        "0 -20 Td (   - Fase 2: Anotaciones, resaltado, notas adhesivas y dibujo libre.) Tj\n",
        "0 -18 Td (   - Fase 3: Formularios interactivos AcroForm / XFA.) Tj\n",
        "0 -18 Td (   - Fase 4: Firmas digitales PKCS#7 / PAdES y cifrado AES-256.) Tj\n",
        "0 -36 Td (Pagina 2 de 3) Tj\n",
        "ET\n",
        "0.15 0.65 0.45 RG 2 w 54 735 m 540 735 l S\n"
    );
    push_obj(
        5,
        &format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources {} /Contents 6 0 R >>",
            std::str::from_utf8(font_res).unwrap()
        )
        .into_bytes(),
    );
    push_obj(
        6,
        &format!(
            "<< /Length {} >>\nstream\n{}endstream",
            p2_stream.len(),
            p2_stream
        )
        .into_bytes(),
    );

    // Page 3
    let p3_stream = concat!(
        "BT\n",
        "/F2 22 Tf 54 750 Td (Atajos de Teclado Esenciales) Tj\n",
        "/F1 12 Tf 0 -30 Td (Ctrl+O : Abrir archivo PDF) Tj\n",
        "0 -20 Td (Ctrl+W : Cerrar pestana actual) Tj\n",
        "0 -20 Td (Ctrl+F : Buscar texto en el documento) Tj\n",
        "0 -20 Td (Ctrl+C : Copiar texto seleccionado) Tj\n",
        "0 -20 Td (Ctrl+D : Ver propiedades y metadatos del PDF) Tj\n",
        "0 -20 Td (Ctrl+P : Imprimir documento) Tj\n",
        "0 -20 Td (Ctrl++ / Ctrl+- / Ctrl+0 : Control de zoom) Tj\n",
        "0 -36 Td (Gracias por usar LapiPDF en Rust! Pagina 3 de 3) Tj\n",
        "ET\n",
        "0.80 0.30 0.25 RG 2 w 54 735 m 540 735 l S\n"
    );
    push_obj(
        7,
        &format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources {} /Contents 8 0 R >>",
            std::str::from_utf8(font_res).unwrap()
        )
        .into_bytes(),
    );
    push_obj(
        8,
        &format!(
            "<< /Length {} >>\nstream\n{}endstream",
            p3_stream.len(),
            p3_stream
        )
        .into_bytes(),
    );

    // 9 & 14: Fonts
    push_obj(
        9,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    );
    push_obj(
        14,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    );

    // 10..13: Outlines (Bookmarks)
    push_obj(
        10,
        b"<< /Type /Outlines /First 11 0 R /Last 13 0 R /Count 3 >>",
    );
    push_obj(
        11,
        b"<< /Title (1. Bienvenida a LapiPDF) /Parent 10 0 R /Next 12 0 R /Dest [3 0 R /Fit] >>",
    );
    push_obj(
        12,
        b"<< /Title (2. Arquitectura Modular) /Parent 10 0 R /Prev 11 0 R /Next 13 0 R /Dest [5 0 R /Fit] >>",
    );
    push_obj(
        13,
        b"<< /Title (3. Atajos de Teclado) /Parent 10 0 R /Prev 12 0 R /Dest [7 0 R /Fit] >>",
    );

    // 15: Info dictionary (Metadata)
    push_obj(
        15,
        b"<< /Title (Guia de Bienvenida de LapiPDF) /Author (LapiPDF Contributors) /Subject (Documento de ejemplo integrado) /Keywords (Rust, PDF, Open Source, LapiPDF) /Creator (LapiPDF Core) /Producer (LapiPDF Sample Generator) >>",
    );

    // Xref table
    let xref_offset = out.len();
    let count = offsets.len();
    out.extend_from_slice(format!("xref\n0 {count}\n").as_bytes());
    out.extend_from_slice(b"0000000000 65535 f \n");
    for offset in offsets.iter().skip(1) {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }

    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {count} /Root 1 0 R /Info 15 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n"
        )
        .as_bytes(),
    );

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_pdf_has_valid_header_and_eof() {
        let bytes = generate_sample_pdf();
        assert!(bytes.starts_with(b"%PDF-1.4\n"));
        assert!(bytes.ends_with(b"%%EOF\n"));
    }
}
