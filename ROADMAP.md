# Hoja de Ruta — LapiPDF (Paridad con Adobe Acrobat Reader)

Este documento define las fases para llevar **LapiPDF** desde un visor sólido en Rust hasta paridad funcional con Adobe Acrobat Reader.

## Fase 1 — Visor Completo (Implementada)
- [x] Arquitectura modular (`lapipdf-core` con traits `PdfEngine` / `PdfDocument` + backend `PDFium`).
- [x] Interfaz multi-pestaña en `egui/eframe`.
- [x] Modos de vista: Continuo, Página única, Dos páginas.
- [x] Zoom (`Ctrl+Rueda`, ajustar ancho/página, 100%, presets) y rotación por documento/página.
- [x] Panel lateral: Miniaturas con caché LRU y Marcadores/Índice jerárquico.
- [x] Búsqueda de texto completo (`Ctrl+F`) con resaltado en el lienzo.
- [x] Selección y copia de texto (`Ctrl+C`) + modo Mano (panning).
- [x] Modos de lectura: Claro, Oscuro, Sepia, Noche (inversión de página).
- [x] Metadatos y propiedades del documento (`Ctrl+D`), soporte de PDFs con contraseña, Drag & Drop, archivos recientes e impresión (`Ctrl+P`).

## Fase 2 — Anotaciones y Comentarios
- [ ] Resaltado de texto, subrayado y tachado con colores configurables.
- [ ] Notas adhesivas (Sticky Notes) y panel lateral de comentarios filtrable.
- [ ] Dibujo a mano alzada (tinta/lápiz), líneas, flechas, rectángulos y texto libre (Typewriter).
- [ ] Sellos (Aprobado, Confidencial, Borrador, personalizados).
- [ ] Guardado incremental de PDF manteniendo estructura original.

## Fase 3 — Formularios Interactivos (AcroForm / XFA)
- [ ] Campos de texto editables, casillas de verificación, botones de radio y listas desplegables directamente en el lienzo.
- [ ] Validación de campos y cálculos básicos.
- [ ] Exportación/importación de datos FDF/XFDF.
- [ ] Rellenar y firmar (Fill & Sign) con firma manuscrita o imagen.

## Fase 4 — Firmas Digitales y Seguridad
- [ ] Verificación de firmas digitales PKCS#7 / CMS / PAdES (cadena de certificados, sello de tiempo TSA, integridad del documento).
- [ ] Panel de firmas con estado visual (válida, desconocida, alterada).
- [ ] Firmado digital con certificados `.pfx` / `.p12` y almacén del sistema (Windows CryptoAPI / PKCS#11).
- [ ] Gestión de permisos y cifrado AES-256.

## Fase 5 — Productividad y Gestión de Páginas
- [ ] Hipervínculos internos/externos clicables en páginas.
- [ ] Adjuntos embebidos (ver y extraer archivos dentro del PDF).
- [ ] Reordenar, rotar individualmente, extraer, eliminar y combinar páginas.
- [ ] Modo presentación (pantalla completa).
- [ ] Comparación lado a lado de dos PDFs.

## Fase 6 — Accesibilidad, OCR y Ecosistema
- [ ] Lectura en voz alta (TTS) y soporte para PDF etiquetado (PDF/UA) y lectores de pantalla (`accesskit`).
- [ ] Integración opcional con OCR (Tesseract / motor nativo) para PDFs escaneados.
- [ ] Motor secundario 100% Pure Rust (`hayro`) seleccionable en tiempo de compilación.
- [ ] Empaquetado nativo: instalador MSI/MSIX (Windows), `.deb`/Flatpak/AppImage (Linux), `.dmg` (macOS) con asociación `.pdf`.
