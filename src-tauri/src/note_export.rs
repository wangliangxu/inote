use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::{io::Write, path::Path};
use tauri_plugin_dialog::DialogExt;

#[tauri::command(async)]
pub fn save_note_export(
    app: tauri::AppHandle,
    filename: String,
    encoded: String,
) -> Result<bool, String> {
    const MAX_BYTES: usize = 64 * 1024 * 1024;
    if encoded.is_empty() || encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err("Export must be between 1 byte and 64 MiB".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid export data")?;
    if bytes.len() > MAX_BYTES {
        return Err("Export must be between 1 byte and 64 MiB".into());
    }
    let filename = Path::new(&filename)
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid export filename")?;
    let extension = Path::new(filename).extension().and_then(|ext| ext.to_str());
    let (label, extension) = match extension {
        Some("pdf") if bytes.starts_with(b"%PDF-") => ("PDF", "pdf"),
        Some("png") if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => ("PNG", "png"),
        Some("docx") if bytes.starts_with(b"PK\x03\x04") => ("Word", "docx"),
        _ => return Err("Invalid export format".into()),
    };
    let Some(path) = app
        .dialog()
        .file()
        .add_filter(label, &[extension])
        .set_file_name(filename)
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let mut path = path.into_path().map_err(|error| error.to_string())?;
    if path.extension().is_none() {
        path.set_extension(extension);
    }
    let parent = path.parent().ok_or("Invalid export directory")?;
    let mut temporary =
        tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    temporary
        .write_all(&bytes)
        .map_err(|error| error.to_string())?;
    temporary.persist(path).map_err(|error| error.to_string())?;
    Ok(true)
}
