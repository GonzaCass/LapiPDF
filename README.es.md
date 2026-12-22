# LapiPDF

<p align="center">
  <img src="crates/lapipdf-app/assets/icon.png" alt="Logo de LapiPDF" width="88" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Español</strong>
</p>

**LapiPDF** es un lector y editor de PDF open source escrito en **Rust**, diseñado como alternativa rápida, ligera y nativa a Adobe Acrobat Reader.

![Captura de LapiPDF](docs/screenshot.png)

## Funcionalidades principales

- **Interfaz de 3 paneles y Catálogo buscable de herramientas**: Panel izquierdo **Herramientas ▾** con búsqueda en vivo, 6 categorías y **Favoritos** persistentes; lienzo central con barra contextual; e inspector derecho unificado de 4 pestañas (**Páginas**, **Índice**, **Notas** y **Adjuntos**).
- **Crear y convertir**: Crea PDFs en blanco (A4), convierte imágenes (`PNG`/`JPG`/`BMP`/`WEBP`) a PDF multipágina e inserta imágenes redimensionables sobre cualquier página.
- **Censura permanente y Marcas de agua**: Censura texto o áreas de forma permanente (elimina el texto nativo subyacente y coloca una barra negra opaca) y aplica marcas de agua en todo el documento.
- **Notas adhesivas y Medición calibrada**: Coloca notas numeradas, que se guardan dentro del PDF como anotaciones estándar y se listan en el panel **Notas**, y mide distancias reales (`mm`, `cm`, `in`, `pt`) y ángulos sobre la página.
- **Adjuntos incrustados**: Lista y extrae archivos adjuntos incluidos dentro del PDF desde la pestaña **Adjuntos**.
- **Edición directa de texto conservando la fuente original**: Pulsa **Editar texto** para editar y mover texto directamente sobre la página (in-place con PDFium) manteniendo tipografía, tamaño, peso y color originales.
- **Reconocimiento de texto (OCR offline)**: Integrado con el motor nativo de Windows (`Windows.Media.Ocr`) para reconocer y editar texto incluso en PDFs escaneados.
- **Firmas interactivas**: Crea firmas dibujadas a mano alzada, escritas en cursiva o desde imagen; colócalas sobre el documento, muévelas y ajusta su tamaño desde las esquinas con el mouse.
- **Regla física interactiva**: Estilo *Recortes de Windows* — arrástrala, gírala con la rueda del mouse y acopla trazos de lápiz o resaltador en línea recta perfecta.
- **Dibujo y anotaciones**: Lápiz vectorial, líneas, rectángulos, resaltador multicolor y sellos (`APROBADO`, `CONFIDENCIAL`, `BORRADOR`, `REVISADO`).
- **Deshacer y Rehacer (`Ctrl+Z` / `Ctrl+Y`)**: Historial multi-paso sin pérdida para ediciones, dibujos, firmas y cambios de páginas.
- **Mesa de trabajo «Organizar páginas»**: Vista dedicada para arrastrar y soltar hojas, rotar páginas individuales, duplicar, eliminar, insertar páginas en blanco, unir otros PDFs, extraer páginas seleccionadas y numerar páginas.
- **Actualizaciones automáticas**: Comprueba nuevas versiones en GitHub Releases y descarga/instala la actualización en un clic.
- **Gestión de páginas**: Añade páginas en blanco, elimina páginas y combina otros documentos PDF.
- **Exportación completa**: Exporta a **Microsoft Word (`.docx`)**, **Microsoft Excel (`.xlsx`)**, **PNG** (página actual o todas en alta resolución), **texto plano (`.txt`)** o copia **PDF**.
- **Impresión propia (`Ctrl+P`)**: Diálogo nativo de vista previa e impresión integrado sin depender de Adobe Reader.
- **Interfaz moderna**: Multi-pestaña, miniaturas, marcadores, búsqueda (`Ctrl+F`), Drag & Drop, PDFs protegidos con contraseña y temas sincronizados con el sistema (**Sistema**, **Oscuro**, **Claro**, **Sepia**, **Noche**).

## Descarga

Descarga la última versión estable desde [GitHub Releases](https://github.com/GonzaCass/LapiPDF/releases/latest):

- **Instalador Windows**: `LapiPDF-Setup-0.9.1.exe`
- **Versión Portable (ZIP)**: `LapiPDF-0.9.1-Portable.zip`

## Arquitectura

- `crates/lapipdf-core`: Abstracción agnóstica del motor PDF (`PdfEngine` / `PdfDocument`) con backend oficial sobre **PDFium** (`pdfium-render`) y OCR nativo de Windows.
- `crates/lapipdf-app`: Aplicación de escritorio nativa en Rust (`tao` + `wry` WebView2) con protocolos en memoria y exportadores OpenXML en Rust puro (`.docx` / `.xlsx`).

## Compilar desde el código fuente

1. Instala Rust (`rustup`).
2. Descarga `pdfium.dll` (Windows x64) desde [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries/releases) y colócalo en `libs/pdfium.dll`.
3. Ejecuta:

```bash
cargo build --release
```

La interfaz está hecha con React y Tailwind en `web/`. El resultado ya viene en `crates/lapipdf-app/assets/ui`, así que Node solo hace falta para cambiarla: `npm install` y `npm run build` dentro de `web/`, y después `cargo build`.

## Atajos de teclado

| Atajo | Acción |
|---|---|
| `Ctrl+O` | Abrir PDF |
| `Ctrl+S` / `Ctrl+G` | Guardar cambios en el PDF |
| `Ctrl+Shift+S` / `G` | Guardar como... |
| `Ctrl+Z` / `Ctrl+Y` | Deshacer / Rehacer |
| `Ctrl+F` | Buscar texto |
| `Ctrl+P` | Imprimir (vista previa propia) |
| `Ctrl+D` | Propiedades del documento |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Acercar / Alejar / 100% |
| `Ctrl+Rueda` | Zoom interactivo |
| `Esc` | Cerrar búsqueda / diálogos |

## Licencia

Doble licencia bajo **MIT** o **Apache-2.0**, a tu elección.
