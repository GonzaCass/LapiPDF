use std::io::Write;
use std::path::Path;

/// Minimal, dependency-free ZIP archive writer (STORE method with standard CRC-32)
/// used to generate 100% valid OpenXML `.docx` and `.xlsx` files.
struct SimpleZip {
    entries: Vec<(String, Vec<u8>)>,
}

impl SimpleZip {
    fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    fn add_file(&mut self, name: impl Into<String>, content: impl Into<Vec<u8>>) {
        self.entries.push((name.into(), content.into()));
    }

    fn write_to_file(&self, path: &Path) -> Result<(), String> {
        let mut out = Vec::new();
        let mut central_dir = Vec::new();

        for (name, data) in &self.entries {
            let name_bytes = name.as_bytes();
            let crc = crc32(data);
            let size = data.len() as u32;
            let local_offset = out.len() as u32;

            // Local file header
            out.extend_from_slice(&0x04034b50u32.to_le_bytes());
            out.extend_from_slice(&20u16.to_le_bytes()); // version needed
            out.extend_from_slice(&0u16.to_le_bytes()); // flags
            out.extend_from_slice(&0u16.to_le_bytes()); // compression = STORE
            out.extend_from_slice(&0u16.to_le_bytes()); // mod time
            out.extend_from_slice(&0u16.to_le_bytes()); // mod date
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra len
            out.extend_from_slice(name_bytes);
            out.extend_from_slice(data);

            // Central directory entry
            central_dir.extend_from_slice(&0x02014b50u32.to_le_bytes());
            central_dir.extend_from_slice(&20u16.to_le_bytes()); // version made by
            central_dir.extend_from_slice(&20u16.to_le_bytes()); // version needed
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // flags
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // compression = STORE
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // mod time
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // mod date
            central_dir.extend_from_slice(&crc.to_le_bytes());
            central_dir.extend_from_slice(&size.to_le_bytes());
            central_dir.extend_from_slice(&size.to_le_bytes());
            central_dir.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // extra len
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // comment len
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // disk start
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // internal attr
            central_dir.extend_from_slice(&0u32.to_le_bytes()); // external attr
            central_dir.extend_from_slice(&local_offset.to_le_bytes());
            central_dir.extend_from_slice(name_bytes);
        }

        let cd_offset = out.len() as u32;
        let cd_size = central_dir.len() as u32;
        out.extend_from_slice(&central_dir);

        // End of central directory
        let count = self.entries.len() as u16;
        out.extend_from_slice(&0x06054b50u32.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // disk num
        out.extend_from_slice(&0u16.to_le_bytes()); // disk start
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // comment len

        let mut file = std::fs::File::create(path).map_err(|e| e.to_string())?;
        file.write_all(&out).map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFFFFFF;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB88320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Strip illegal XML 1.0 control characters
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => {}
            c => out.push(c),
        }
    }
    out
}

/// Exports extracted per-page lines into a valid Microsoft Word `.docx` document.
pub fn write_docx(path: &Path, pages_lines: &[Vec<String>]) -> Result<(), String> {
    let mut zip = SimpleZip::new();

    zip.add_file(
        "[Content_Types].xml",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#
            .to_vec(),
    );

    zip.add_file(
        "_rels/.rels",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#
            .to_vec(),
    );

    let mut body = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
"#,
    );

    for (page_idx, lines) in pages_lines.iter().enumerate() {
        if page_idx > 0 {
            body.push_str(r#"    <w:p><w:r><w:br w:type="page"/></w:r></w:p>"#);
            body.push('\n');
        }
        if lines.is_empty() {
            body.push_str("    <w:p/>\n");
        } else {
            for line in lines {
                let escaped = xml_escape(line);
                body.push_str(&format!(
                    "    <w:p><w:r><w:t xml:space=\"preserve\">{escaped}</w:t></w:r></w:p>\n"
                ));
            }
        }
    }

    body.push_str("    <w:sectPr/>\n  </w:body>\n</w:document>\n");
    zip.add_file("word/document.xml", body.into_bytes());
    zip.write_to_file(path)
}

fn col_letter(mut col_idx: usize) -> String {
    let mut chars = Vec::new();
    loop {
        chars.push((b'A' + (col_idx % 26) as u8) as char);
        if col_idx < 26 {
            break;
        }
        col_idx = col_idx / 26 - 1;
    }
    chars.into_iter().rev().collect()
}

/// Splits a line into columns when tabs or runs of 2+ spaces separate tabular values.
fn split_tabular_cells(line: &str) -> Vec<String> {
    if line.contains('\t') {
        return line.split('\t').map(|s| s.trim().to_string()).collect();
    }
    let mut cells = Vec::new();
    let mut current = String::new();
    let mut spaces = 0usize;

    for ch in line.chars() {
        if ch == ' ' {
            spaces += 1;
        } else {
            if spaces >= 2 && !current.is_empty() {
                cells.push(current.trim().to_string());
                current.clear();
            } else if spaces == 1 && !current.is_empty() {
                current.push(' ');
            }
            spaces = 0;
            current.push(ch);
        }
    }
    if !current.trim().is_empty() {
        cells.push(current.trim().to_string());
    }
    if cells.is_empty() {
        vec![line.trim().to_string()]
    } else {
        cells
    }
}

/// Exports extracted per-page lines into a valid Microsoft Excel `.xlsx` workbook
/// (one worksheet per PDF page, automatically splitting tabular columns).
pub fn write_xlsx(path: &Path, pages_lines: &[Vec<String>]) -> Result<(), String> {
    let mut zip = SimpleZip::new();
    let page_count = pages_lines.len().max(1);

    let mut content_types = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
"#,
    );
    let mut workbook_sheets = String::new();
    let mut workbook_rels = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
"#,
    );

    for i in 0..page_count {
        let sheet_num = i + 1;
        content_types.push_str(&format!(
            "  <Override PartName=\"/xl/worksheets/sheet{sheet_num}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>\n"
        ));
        workbook_sheets.push_str(&format!(
            "    <sheet name=\"Pagina {sheet_num}\" sheetId=\"{sheet_num}\" r:id=\"rId{sheet_num}\"/>\n"
        ));
        workbook_rels.push_str(&format!(
            "  <Relationship Id=\"rId{sheet_num}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{sheet_num}.xml\"/>\n"
        ));

        let mut sheet_xml = String::from(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
"#,
        );

        let lines = pages_lines.get(i).map(|v| v.as_slice()).unwrap_or(&[]);
        for (row_idx, line) in lines.iter().enumerate() {
            let r_num = row_idx + 1;
            let cells = split_tabular_cells(line);
            sheet_xml.push_str(&format!("    <row r=\"{r_num}\">"));
            for (col_idx, cell) in cells.iter().enumerate() {
                if cell.is_empty() {
                    continue;
                }
                let cell_ref = format!("{}{}", col_letter(col_idx), r_num);
                // Store numeric values as numbers when clean, otherwise inline strings
                let cleaned_num = cell.replace(',', ".");
                if let Ok(num) = cleaned_num.parse::<f64>() {
                    if num.is_finite() && !cell.starts_with('0') || cell == "0" {
                        sheet_xml.push_str(&format!("<c r=\"{cell_ref}\"><v>{num}</v></c>"));
                        continue;
                    }
                }
                let esc = xml_escape(cell);
                sheet_xml.push_str(&format!(
                    "<c r=\"{cell_ref}\" t=\"inlineStr\"><is><t>{esc}</t></is></c>"
                ));
            }
            sheet_xml.push_str("</row>\n");
        }

        sheet_xml.push_str("  </sheetData>\n</worksheet>\n");
        zip.add_file(format!("xl/worksheets/sheet{sheet_num}.xml"), sheet_xml.into_bytes());
    }

    content_types.push_str("</Types>\n");
    workbook_rels.push_str("</Relationships>\n");

    let workbook_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
{workbook_sheets}  </sheets>
</workbook>
"#
    );

    zip.add_file("[Content_Types].xml", content_types.into_bytes());
    zip.add_file(
        "_rels/.rels",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#
            .to_vec(),
    );
    zip.add_file("xl/workbook.xml", workbook_xml.into_bytes());
    zip.add_file("xl/_rels/workbook.xml.rels", workbook_rels.into_bytes());

    zip.write_to_file(path)
}
