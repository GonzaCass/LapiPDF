use crate::engine::{NormalizedRect, PdfError, RenderedPage};

#[derive(Debug, Clone)]
pub struct OcrWord {
    pub text: String,
    pub rect: NormalizedRect,
}

#[derive(Debug, Clone)]
pub struct OcrLine {
    pub text: String,
    pub rect: NormalizedRect,
    pub words: Vec<OcrWord>,
}

#[derive(Debug, Clone, Default)]
pub struct OcrPageResult {
    pub full_text: String,
    pub lines: Vec<OcrLine>,
    pub language: String,
}

/// Runs offline OCR on a rendered RGBA8 PDF page image.
/// Uses the built-in Windows.Media.Ocr engine on Windows.
pub fn recognize_rendered_page(page: &RenderedPage) -> Result<OcrPageResult, PdfError> {
    #[cfg(windows)]
    {
        let page_owned = page.clone();
        std::thread::spawn(move || windows_ocr::recognize_rgba(&page_owned))
            .join()
            .map_err(|_| PdfError::OcrFailed("Error interno en el hilo OCR.".to_string()))?
    }

    #[cfg(not(windows))]
    {
        let _ = page;
        Err(PdfError::OcrFailed(
            "El OCR nativo integrado está disponible en Windows 10/11.".to_string(),
        ))
    }
}

#[cfg(windows)]
mod windows_ocr {
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    use super::{OcrLine, OcrPageResult, OcrWord};
    use crate::engine::{NormalizedRect, PdfError, RenderedPage};

    pub fn recognize_rgba(page: &RenderedPage) -> Result<OcrPageResult, PdfError> {
        if page.width == 0 || page.height == 0 || page.rgba.is_empty() {
            return Err(PdfError::OcrFailed("Imagen de página vacía.".to_string()));
        }

        let engine = OcrEngine::TryCreateFromUserProfileLanguages()
            .or_else(|_| {
                let langs = OcrEngine::AvailableRecognizerLanguages()?;
                let first = langs.GetAt(0)?;
                OcrEngine::TryCreateFromLanguage(&first)
            })
            .map_err(|e| {
                PdfError::OcrFailed(format!(
                    "No se pudo inicializar el motor OCR de Windows (verifica que haya un paquete de idioma instalado): {e}"
                ))
            })?;

        let language = engine
            .RecognizerLanguage()
            .and_then(|l| l.DisplayName())
            .map(|s| s.to_string())
            .unwrap_or_else(|_| "Sistema".to_string());

        let writer = DataWriter::new()
            .map_err(|e| PdfError::OcrFailed(format!("Error creando buffer OCR: {e}")))?;
        writer
            .WriteBytes(&page.rgba)
            .map_err(|e| PdfError::OcrFailed(format!("Error escribiendo píxeles OCR: {e}")))?;
        let buffer = writer
            .DetachBuffer()
            .map_err(|e| PdfError::OcrFailed(format!("Error obteniendo IBuffer OCR: {e}")))?;

        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &buffer,
            BitmapPixelFormat::Rgba8,
            page.width as i32,
            page.height as i32,
        )
        .map_err(|e| PdfError::OcrFailed(format!("Error creando SoftwareBitmap: {e}")))?;

        let async_op = engine
            .RecognizeAsync(&bitmap)
            .map_err(|e| PdfError::OcrFailed(format!("Error iniciando OCR: {e}")))?;
        let ocr_result = async_op
            .get()
            .map_err(|e| PdfError::OcrFailed(format!("Error ejecutando OCR: {e}")))?;

        let w = page.width as f32;
        let h = page.height as f32;

        let mut lines_out = Vec::new();
        let mut full_lines_text = Vec::new();

        if let Ok(lines) = ocr_result.Lines() {
            for line in lines {
                let line_text = line.Text().map(|s| s.to_string()).unwrap_or_default();
                let mut words_out = Vec::new();
                let mut min_l = 1.0_f32;
                let mut min_t = 1.0_f32;
                let mut max_r = 0.0_f32;
                let mut max_b = 0.0_f32;

                if let Ok(words) = line.Words() {
                    for word in words {
                        let text = word.Text().map(|s| s.to_string()).unwrap_or_default();
                        if let Ok(br) = word.BoundingRect() {
                            let left = (br.X / w).clamp(0.0, 1.0);
                            let top = (br.Y / h).clamp(0.0, 1.0);
                            let right = ((br.X + br.Width) / w).clamp(0.0, 1.0);
                            let bottom = ((br.Y + br.Height) / h).clamp(0.0, 1.0);
                            if right > left && bottom > top {
                                min_l = min_l.min(left);
                                min_t = min_t.min(top);
                                max_r = max_r.max(right);
                                max_b = max_b.max(bottom);
                                words_out.push(OcrWord {
                                    text,
                                    rect: NormalizedRect {
                                        left,
                                        top,
                                        right,
                                        bottom,
                                    },
                                });
                            }
                        }
                    }
                }

                let line_rect = if max_r > min_l && max_b > min_t {
                    NormalizedRect {
                        left: min_l,
                        top: min_t,
                        right: max_r,
                        bottom: max_b,
                    }
                } else {
                    NormalizedRect {
                        left: 0.0,
                        top: 0.0,
                        right: 0.0,
                        bottom: 0.0,
                    }
                };

                if !line_text.is_empty() {
                    full_lines_text.push(line_text.clone());
                }
                lines_out.push(OcrLine {
                    text: line_text,
                    rect: line_rect,
                    words: words_out,
                });
            }
        }

        let full_text = if !full_lines_text.is_empty() {
            full_lines_text.join("\n")
        } else {
            ocr_result.Text().map(|s| s.to_string()).unwrap_or_default()
        };

        Ok(OcrPageResult {
            full_text,
            lines: lines_out,
            language,
        })
    }
}
