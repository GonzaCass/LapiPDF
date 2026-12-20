//! Reconoce la fuente de un texto del PDF y busca la misma fuente instalada en el sistema,
//! para que al editar se escriba con la tipografía, el peso y el estilo originales.

use std::path::PathBuf;

/// Quita el prefijo de subconjunto que agregan los PDF a las fuentes recortadas
/// (por ejemplo `ABCDEF+Calibri-Bold` → `Calibri-Bold`).
pub fn strip_subset_prefix(name: &str) -> &str {
    let b = name.as_bytes();
    if b.len() > 7 && b[6] == b'+' && b[..6].iter().all(|c| c.is_ascii_uppercase()) {
        &name[7..]
    } else {
        name
    }
}

/// `true` si el nombre indica una fuente embebida solo con las letras que usa el documento.
pub fn is_subset_name(name: &str) -> bool {
    strip_subset_prefix(name).len() != name.len()
}

/// Normaliza un nombre de fuente (del PDF o del registro de Windows) a una clave de familia
/// comparable, más negrita y cursiva. `TimesNewRomanPS-BoldItalicMT` y
/// `Times New Roman Bold Italic (TrueType)` dan la misma familia `timesnewroman`.
pub fn font_key(name: &str) -> (String, bool, bool) {
    let lower = strip_subset_prefix(name)
        .to_lowercase()
        .replace("(truetype)", "")
        .replace("(opentype)", "");
    let bold = lower.contains("bold");
    let italic = lower.contains("italic") || lower.contains("oblique");
    let mut key: String = lower.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    for word in ["bold", "italic", "oblique", "regular"] {
        key = key.replace(word, "");
    }
    loop {
        let before = key.len();
        for suffix in ["psmt", "mt", "ps"] {
            if key.len() > suffix.len() + 2 && key.ends_with(suffix) {
                key.truncate(key.len() - suffix.len());
            }
        }
        if key.len() == before {
            break;
        }
    }
    (key, bold, italic)
}

/// Nombre de familia legible para CSS: `TimesNewRomanPS-BoldMT` → `Times New Roman`,
/// `Calibri,Bold` → `Calibri`, `SegoeUI-Semibold` → `Segoe UI Semibold`.
pub fn css_family(name: &str) -> String {
    let base = strip_subset_prefix(name);
    let mut parts = base.splitn(2, |c| c == '-' || c == ',');
    let family = parts.next().unwrap_or("").trim();
    let style = parts.next().unwrap_or("").trim();
    let mut family = family.to_string();
    for suffix in ["PSMT", "MT", "PS"] {
        if family.len() > suffix.len() + 2 && family.ends_with(suffix) {
            family.truncate(family.len() - suffix.len());
        }
    }
    let mut out = spaced(&family);
    // Pesos que en Windows son familias propias (Segoe UI Semibold, Calibri Light...).
    let style_l = style.to_lowercase();
    for weight in ["semibold", "light", "semilight", "black", "medium", "condensed"] {
        if style_l.starts_with(weight) {
            out.push(' ');
            out.push_str(&spaced(&style[..weight.len()]));
            break;
        }
    }
    out
}

fn spaced(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len() + 4);
    for (i, &c) in chars.iter().enumerate() {
        if i > 0 && c.is_ascii_uppercase() {
            let prev = chars[i - 1];
            let next_lower = chars.get(i + 1).is_some_and(|n| n.is_ascii_lowercase());
            if prev.is_ascii_lowercase() || (prev.is_ascii_uppercase() && next_lower) {
                out.push(' ');
            }
        }
        out.push(c);
    }
    out
}

/// Busca en las fuentes instaladas de Windows el archivo .ttf/.otf de la misma familia,
/// prefiriendo la variante con el mismo peso y estilo.
#[cfg(windows)]
pub fn find_system_font(pdf_font_name: &str, bold: bool, italic: bool) -> Option<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let (family, name_bold, name_italic) = font_key(pdf_font_name);
    if family.is_empty() {
        return None;
    }
    let (want_bold, want_italic) = (bold || name_bold, italic || name_italic);
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
    let fonts_dir = PathBuf::from(windir).join("Fonts");

    let mut best: Option<(u8, PathBuf)> = None;
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let Ok(key) = RegKey::predef(hive)
            .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts")
        else {
            continue;
        };
        for (value_name, _) in key.enum_values().flatten() {
            let Ok(file) = key.get_value::<String, _>(&value_name) else {
                continue;
            };
            let lower_file = file.to_lowercase();
            if !(lower_file.ends_with(".ttf") || lower_file.ends_with(".otf")) {
                continue;
            }
            let (fam, b, i) = font_key(&value_name);
            if fam != family {
                continue;
            }
            let score = match (b == want_bold, i == want_italic) {
                (true, true) => 3,
                (true, false) => 2,
                _ if !b && !i => 1,
                _ => 0,
            };
            let path = if file.contains('\\') || file.contains('/') {
                PathBuf::from(&file)
            } else {
                fonts_dir.join(&file)
            };
            if !path.exists() {
                continue;
            }
            if best.as_ref().is_none_or(|(s, _)| score > *s) {
                best = Some((score, path));
            }
        }
    }
    best.map(|(_, p)| p)
}

#[cfg(not(windows))]
pub fn find_system_font(_pdf_font_name: &str, _bold: bool, _italic: bool) -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pdf_and_registry_names_share_family_key() {
        assert_eq!(font_key("ABCDEF+TimesNewRomanPS-BoldItalicMT"), ("timesnewroman".into(), true, true));
        assert_eq!(font_key("Times New Roman Bold Italic (TrueType)"), ("timesnewroman".into(), true, true));
        assert_eq!(font_key("ArialMT"), ("arial".into(), false, false));
        assert_eq!(font_key("Arial-BoldMT"), ("arial".into(), true, false));
        assert_eq!(font_key("Calibri,Bold"), ("calibri".into(), true, false));
        assert_eq!(font_key("Calibri Light (TrueType)").0, font_key("Calibri-Light").0);
    }

    #[test]
    fn subset_prefix_detection() {
        assert!(is_subset_name("QWERTY+Calibri"));
        assert!(!is_subset_name("Calibri"));
        assert!(!is_subset_name("Abcdef+Calibri"));
    }

    #[test]
    fn css_family_is_readable() {
        assert_eq!(css_family("BCDFEE+TimesNewRomanPS-BoldMT"), "Times New Roman");
        assert_eq!(css_family("Calibri,Bold"), "Calibri");
        assert_eq!(css_family("SegoeUI-Semibold"), "Segoe UI Semibold");
        assert_eq!(css_family("ArialMT"), "Arial");
    }
}
