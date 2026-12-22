# LapiPDF

<p align="center">
  <img src="crates/lapipdf-app/assets/icon.png" alt="LapiPDF Icon" width="88" />
</p>

<p align="center">
  <strong>English</strong> · <a href="README.es.md">Español</a>
</p>

**LapiPDF** is an open-source PDF reader and editor built in **Rust**, designed as a fast, lightweight, native alternative to Adobe Acrobat Reader.

![LapiPDF Screenshot](docs/screenshot.png)

## Key Features

- **3-Pane Workspace & Searchable Tool Catalog**: Left searchable **Tools** panel (`Herramientas ▾`) organized into 6 categories with persistent **Favorites**, center document canvas + contextual bar, and right 4-tab **Document Inspector** (**Pages**, **Bookmarks**, **Comments**, **Attachments**).
- **Create & Convert**: Create new blank A4 PDFs, convert images (`PNG`/`JPG`/`BMP`/`WEBP`) into multi-page PDFs, and insert movable/resizable images onto any page.
- **Permanent Redaction & Watermarks**: Redact sensitive text/areas permanently (removes intersecting native text + opaque black bar) and apply watermarks across all pages.
- **Sticky-note Comments & Calibrated Measure**: Place numbered sticky notes, saved inside the PDF as standard annotations and listed in the right **Comments** panel, and measure real distances (`mm`, `cm`, `in`, `pt`) and angles directly on the page.
- **Embedded Attachments**: Inspect and extract files attached inside PDF documents from the **Attachments** tab.
- **In-place text editing preserving original fonts**: Click **Editar texto** to edit and move text directly on the page (via PDFium in-place text objects) while keeping the original font, size, weight, and color.
- **Built-in offline OCR**: Powered by Windows' native `Windows.Media.Ocr` engine to recognize and edit text even in scanned PDFs.
- **Interactive signatures**: Create signatures by drawing on a pad, typing in cursive, or importing an image; place them on any page, move them, and resize them interactively from the corners.
- **Physical virtual ruler**: Inspired by Windows Snipping Tool — drag anywhere, rotate with the mouse wheel, and snap pen or highlighter strokes dead-straight along its edges.
- **Drawing & annotations**: Freehand vector pen, straight lines, rectangles, multicolor highlighter, and stamps (`APROBADO`, `CONFIDENCIAL`, `BORRADOR`, `REVISADO`).
- **Lossless Undo & Redo (`Ctrl+Z` / `Ctrl+Y`)**: Multi-step history across text edits, drawings, shapes, signatures, and page changes.
- **Organize Pages workbench**: Dedicated visual light-table view to drag-and-drop reorder pages, rotate individual pages, duplicate, delete, insert blank pages, merge other PDFs, extract selected pages, and add page numbers.
- **Automatic updates**: Built-in GitHub Releases updater notifies you of new versions and downloads/launches updates in one click.
- **Page management**: Insert blank pages, delete pages, and merge other PDF documents.
- **Rich export options**: Export to **Microsoft Word (`.docx`)**, **Microsoft Excel (`.xlsx`)**, high-DPI **PNG** (current page or all pages), **plain text (`.txt`)**, or a new **PDF** copy.
- **Built-in native printing (`Ctrl+P`)**: Native print preview and printer dialog directly inside LapiPDF without opening Adobe Reader.
- **Modern interface**: Multi-tab viewing, thumbnails & bookmarks sidebar, full-text search (`Ctrl+F`), Drag & Drop, password-protected PDFs, and automatic OS theme sync (**System**, **Dark**, **Light**, **Sepia**, **Night**).

## Download

Get the latest stable build from [GitHub Releases](https://github.com/GonzaCass/LapiPDF/releases/latest):

- **Windows Installer**: `LapiPDF-Setup-0.9.1.exe`
- **Portable Windows ZIP**: `LapiPDF-0.9.1-Portable.zip`

## Architecture

- `crates/lapipdf-core`: Engine-agnostic PDF abstraction (`PdfEngine` / `PdfDocument`) with an official **PDFium** (`pdfium-render`) backend and native Windows offline OCR.
- `crates/lapipdf-app`: Native Rust desktop app (`tao` + `wry` WebView2) with in-memory custom protocol serving and pure-Rust OpenXML exporters (`.docx` / `.xlsx`).

## Build from Source

1. Install Rust (`rustup`).
2. Download `pdfium.dll` (Windows x64) from [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries/releases) and place it at `libs/pdfium.dll`.
3. Build:

```bash
cargo build --release
```

The interface is built with React and Tailwind in `web/`. Its output is committed in `crates/lapipdf-app/assets/ui`, so you only need Node to change it: run `npm install` and `npm run build` inside `web/`, then `cargo build`.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+O` | Open PDF |
| `Ctrl+S` / `Ctrl+G` | Save changes to PDF |
| `Ctrl+Shift+S` / `G` | Save As... |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `Ctrl+F` | Search text |
| `Ctrl+P` | Print (built-in preview) |
| `Ctrl+D` | Document properties |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Zoom in / Zoom out / 100% |
| `Ctrl+Scroll` | Interactive zoom |
| `Esc` | Close search / dialogs |

## License

Dual-licensed under **MIT** or **Apache-2.0**, at your option.
