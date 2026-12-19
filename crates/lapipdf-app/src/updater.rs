use std::process::Command;
use serde::Serialize;

const REPO_API_LATEST: &str = "https://api.github.com/repos/GonzaCass/LapiPDF/releases/latest";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub notes: String,
    pub installer_url: Option<String>,
    pub portable_url: Option<String>,
}

fn parse_semver(tag: &str) -> (u32, u32, u32) {
    let clean = tag.trim().trim_start_matches('v').trim_start_matches('V');
    let mut parts = clean.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

/// Lee el JSON crudo de GitHub. Primero con curl.exe (viene con Windows 10/11);
/// si falla, con Invoke-WebRequest forzando UTF-8. No se usa ConvertTo-Json porque
/// en Windows PowerShell 5.1 rompe caracteres como «→» y deja el JSON inválido.
#[cfg(target_os = "windows")]
fn fetch_release_json_windows() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let ua = format!("User-Agent: LapiPDF/{}", env!("CARGO_PKG_VERSION"));
    if let Ok(out) = Command::new("curl.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-fsSL", "--max-time", "10", "-H", "Accept: application/vnd.github+json", "-H", &ua, REPO_API_LATEST])
        .output()
    {
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        if out.status.success() && text.trim_start().starts_with('{') {
            return Ok(text);
        }
    }
    let script = format!(
        "$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
         [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
         (Invoke-WebRequest -Uri '{REPO_API_LATEST}' -Headers @{{'User-Agent'='LapiPDF-Updater'; 'Accept'='application/vnd.github+json'}} -UseBasicParsing -TimeoutSec 10).Content"
    );
    let out = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .map_err(|e| format!("No se pudo consultar actualizaciones: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if !out.status.success() || !text.trim_start().starts_with('{') {
        return Err("No se pudo conectar con GitHub Releases.".to_string());
    }
    Ok(text)
}

pub fn check_for_updates() -> Result<UpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();

    #[cfg(target_os = "windows")]
    let raw_json = fetch_release_json_windows()?;

    #[cfg(not(target_os = "windows"))]
    let raw_json = {
        let output = Command::new("curl")
            .args(["-fsSL", "--max-time", "8", "-H", "User-Agent: LapiPDF-Updater", REPO_API_LATEST])
            .output()
            .map_err(|e| format!("No se pudo consultar actualizaciones: {e}"))?;
        if !output.status.success() {
            return Err("No se pudo conectar con GitHub Releases.".to_string());
        }
        String::from_utf8_lossy(&output.stdout).to_string()
    };

    let val: serde_json::Value =
        serde_json::from_str(&raw_json).map_err(|e| format!("Respuesta inválida: {e}"))?;

    let latest_tag = val["tag_name"].as_str().unwrap_or(&current).to_string();
    let release_url = val["html_url"]
        .as_str()
        .unwrap_or("https://github.com/GonzaCass/LapiPDF/releases/latest")
        .to_string();
    let notes = val["body"].as_str().unwrap_or("").to_string();

    let mut installer_url = None;
    let mut portable_url = None;
    // GitHub devuelve una lista; algunas versiones de PowerShell la envuelven en {"value": [...]}.
    let assets = val["assets"].as_array().or_else(|| val["assets"]["value"].as_array());
    if let Some(assets) = assets {
        for asset in assets {
            let name = asset["name"].as_str().unwrap_or("").to_lowercase();
            let dl = asset["browser_download_url"].as_str().map(|s| s.to_string());
            if name.ends_with(".exe") {
                installer_url = dl;
            } else if name.ends_with(".zip") {
                portable_url = dl;
            }
        }
    }

    let has_update = parse_semver(&latest_tag) > parse_semver(&current);

    Ok(UpdateInfo {
        current_version: format!("v{current}"),
        latest_version: latest_tag,
        has_update,
        release_url,
        notes,
        installer_url,
        portable_url,
    })
}

pub fn download_and_launch_update(download_url: &str) -> Result<String, String> {
    if !download_url.starts_with("https://github.com/GonzaCass/LapiPDF/") {
        return Err("URL de actualización no permitida.".to_string());
    }

    let file_name = download_url
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("LapiPDF-Update.exe");
    let dest = std::env::temp_dir().join(file_name);
    let dest_str = dest.to_string_lossy().replace('\'', "''");
    let url_safe = download_url.replace('\'', "''");

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let dl_status = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!(
                    "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri '{url_safe}' -OutFile '{dest_str}' -UseBasicParsing"
                ),
            ])
            .status()
            .map_err(|e| format!("Error descargando actualización: {e}"))?;

        if !dl_status.success() {
            return Err("Falló la descarga del instalador de actualización.".to_string());
        }

        if file_name.to_lowercase().ends_with(".exe") {
            let _ = Command::new("explorer.exe").arg(&dest).spawn();
        } else {
            let _ = Command::new("explorer.exe")
                .arg(format!("/select,{}", dest.display()))
                .spawn();
        }
    }

    Ok(dest.display().to_string())
}
