use std::fs;
use std::path::PathBuf;

use tauri::Manager;

#[tauri::command]
pub fn drawing_archive_cleanup(app: tauri::AppHandle, extraction_id: String) -> Result<(), String> {
    if extraction_id.is_empty()
        || extraction_id.len() > 100
        || !extraction_id
            .chars()
            .all(|character| character.is_ascii_digit() || character == '-')
    {
        return Err("Invalid drawing archive extraction identifier.".to_string());
    }
    let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?;
    let root: PathBuf = cache.join("drawing-archives").join(extraction_id);
    if root.exists() {
        fs::remove_dir_all(root).map_err(|error| error.to_string())?;
    }
    Ok(())
}
