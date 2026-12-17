//! Bounded, safe inspection and staged extraction for drawing ZIP archives.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Write};
use std::path::Path;
use std::time::SystemTime;

use serde::Serialize;
use tauri::Manager;
use zip::ZipArchive;

const MAX_ARCHIVE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 4096;
const MAX_COMPRESSION_RATIO: u64 = 200;
const RATIO_CHECK_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingArchiveEntry {
    pub archive_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub compressed_size_bytes: u64,
    pub format: String,
    pub supported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingArchiveInspection {
    pub entries: Vec<DrawingArchiveEntry>,
    pub skipped: Vec<String>,
    pub total_uncompressed_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedDrawingArchive {
    pub extraction_id: String,
    pub entries: Vec<ExtractedDrawingEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedDrawingEntry {
    pub archive_path: String,
    pub file_name: String,
    pub format: String,
    pub size_bytes: u64,
    pub path: String,
}

fn invalid(message: impl Into<String>) -> String {
    message.into()
}

fn validate_archive_name(name: &str, directory: bool) -> Result<(), String> {
    let candidate = if directory {
        name.strip_suffix('/').unwrap_or(name)
    } else {
        name
    };
    if candidate.is_empty()
        || candidate.len() > 1024
        || candidate.starts_with('/')
        || candidate.starts_with('\\')
        || candidate.contains('\\')
        || candidate.contains(':')
        || candidate.chars().any(char::is_control)
    {
        return Err(invalid(format!("Unsafe ZIP entry name: {name}")));
    }
    let reserved = ["con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9"];
    for part in candidate.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with('.')
            || part.ends_with(' ')
            || part.chars().any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
            || reserved.contains(&stem.as_str())
        {
            return Err(invalid(format!("Unsafe ZIP entry name: {name}")));
        }
    }
    Ok(())
}

fn drawing_format(name: &str) -> Option<&'static str> {
    match Path::new(name).extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "pdf" => Some("pdf"),
        "tif" | "tiff" => Some("tiff"),
        "png" => Some("png"),
        "jpg" | "jpeg" => Some("jpeg"),
        "dxf" => Some("dxf"),
        _ => None,
    }
}

fn inspect_path(path: &Path) -> Result<DrawingArchiveInspection, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_ARCHIVE_BYTES {
        return Err(invalid("The ZIP archive is missing, not a file, or exceeds the 2 GiB limit."));
    }
    let file = File::open(path).map_err(|error| error.to_string())?;
    let mut archive = ZipArchive::new(BufReader::new(file)).map_err(|error| error.to_string())?;
    if archive.len() > MAX_ENTRIES {
        return Err(invalid(format!("The ZIP archive contains more than {MAX_ENTRIES} entries.")));
    }

    let mut entries = Vec::new();
    let mut skipped = Vec::new();
    let mut seen = HashSet::new();
    let mut kinds: HashMap<String, bool> = HashMap::new();
    let mut total = 0_u64;

    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(|error| error.to_string())?;
        let name = entry.name().to_string();
        let directory = entry.is_dir();
        validate_archive_name(&name, directory)?;
        if entry.is_symlink() {
            return Err(invalid(format!("Symbolic links are not supported: {name}")));
        }
        let normalized = name.trim_end_matches('/').to_lowercase();
        if !seen.insert(normalized.clone()) {
            return Err(invalid(format!("The ZIP archive contains “{name}” more than once.")));
        }
        kinds.insert(normalized, directory);
        if !directory {
            if entry.encrypted() {
                return Err(invalid("Encrypted ZIP archives are not supported."));
            }
            if entry.size() > MAX_ENTRY_BYTES {
                return Err(invalid(format!("“{name}” exceeds the 1 GiB per-file limit.")));
            }
            if entry.size() == 0 && drawing_format(&name).is_some() {
                return Err(invalid(format!("“{name}” is an empty drawing file.")));
            }
            total = total.checked_add(entry.size()).ok_or_else(|| invalid("ZIP size overflow."))?;
            if total > MAX_TOTAL_BYTES {
                return Err(invalid("The ZIP archive exceeds the 2 GiB uncompressed limit."));
            }
            if entry.size() > RATIO_CHECK_BYTES
                && entry.compressed_size() > 0
                && entry.size() > entry.compressed_size().saturating_mul(MAX_COMPRESSION_RATIO)
            {
                return Err(invalid(format!("“{name}” has a suspicious compression ratio.")));
            }
            let file_name = name.rsplit('/').next().unwrap_or(&name).to_string();
            if let Some(format) = drawing_format(&name) {
                entries.push(DrawingArchiveEntry {
                    archive_path: name,
                    file_name,
                    size_bytes: entry.size(),
                    compressed_size_bytes: entry.compressed_size(),
                    format: format.to_string(),
                    supported: true,
                });
            } else {
                skipped.push(name);
            }
        }
    }

    // Reject file/directory prefix collisions before any filesystem writes.
    for (name, is_directory) in &kinds {
        let segments: Vec<&str> = name.split('/').collect();
        for index in 1..segments.len() {
            let parent = segments[..index].join("/");
            if kinds.get(&parent) == Some(&false) {
                return Err(invalid(format!("ZIP path conflicts with a file: {parent}")));
            }
        }
        if !is_directory && kinds.keys().any(|candidate| candidate.starts_with(&format!("{name}/"))) {
            return Err(invalid(format!("ZIP path conflicts with a directory: {name}")));
        }
    }
    if entries.is_empty() {
        return Err(invalid("The ZIP archive contains no supported drawing files."));
    }
    Ok(DrawingArchiveInspection { entries, skipped, total_uncompressed_bytes: total })
}

fn extract_selected_entries(
    source: &Path,
    root: &Path,
    requested: &HashSet<String>,
) -> Result<Vec<ExtractedDrawingEntry>, String> {
    let file = File::open(source).map_err(|error| error.to_string())?;
    let mut archive = ZipArchive::new(BufReader::new(file)).map_err(|error| error.to_string())?;
    if fs::metadata(source).map_err(|error| error.to_string())?.len() > MAX_ARCHIVE_BYTES
        || archive.len() > MAX_ENTRIES
    {
        return Err(invalid("The ZIP archive exceeds its compressed-size or entry-count limit."));
    }
    let mut extracted = Vec::new();
    let mut seen = HashSet::new();
    let mut total_size = 0_u64;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        if !requested.contains(&name) {
            continue;
        }
        validate_archive_name(&name, false)?;
        if !seen.insert(name.to_lowercase()) {
            return Err(invalid(format!("The ZIP archive contains “{name}” more than once.")));
        }
        if entry.is_symlink() || entry.encrypted() {
            return Err(invalid(format!("Unsafe or encrypted ZIP entry: {name}")));
        }
        if entry.size() == 0 || entry.size() > MAX_ENTRY_BYTES {
            return Err(invalid(format!("“{name}” is empty or exceeds the per-file limit.")));
        }
        total_size = total_size
            .checked_add(entry.size())
            .ok_or_else(|| invalid("ZIP size overflow."))?;
        if total_size > MAX_TOTAL_BYTES {
            return Err(invalid("The ZIP archive exceeds the uncompressed-size limit."));
        }
        if entry.size() > RATIO_CHECK_BYTES
            && entry.compressed_size() > 0
            && entry.size() > entry.compressed_size().saturating_mul(MAX_COMPRESSION_RATIO)
        {
            return Err(invalid(format!("“{name}” has a suspicious compression ratio.")));
        }
        let destination = root.join(&name);
        let parent = destination
            .parent()
            .ok_or_else(|| invalid("Invalid extraction path."))?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|error| error.to_string())?;
        let expected = entry.size();
        let copied = std::io::copy(
            &mut entry.by_ref().take(expected.saturating_add(1)),
            &mut output,
        )
        .map_err(|error| error.to_string())?;
        if copied != expected {
            return Err(invalid(format!("Extracted size mismatch for “{name}”.")));
        }
        output.flush().map_err(|error| error.to_string())?;
        output.sync_all().map_err(|error| error.to_string())?;
        let format = drawing_format(&name).ok_or_else(|| invalid("Unsupported drawing format."))?;
        extracted.push(ExtractedDrawingEntry {
            archive_path: name.clone(),
            file_name: name.rsplit('/').next().unwrap_or(&name).to_string(),
            format: format.to_string(),
            size_bytes: copied,
            path: destination.to_string_lossy().to_string(),
        });
    }
    if extracted.len() != requested.len() {
        return Err(invalid("Not all inspected drawing files were extracted."));
    }
    Ok(extracted)
}

#[tauri::command]
pub fn drawing_archive_inspect(archive_path: String) -> Result<DrawingArchiveInspection, String> {
    inspect_path(Path::new(&archive_path))
}

#[tauri::command]
pub fn drawing_archive_extract(
    app: tauri::AppHandle,
    archive_path: String,
    entry_paths: Vec<String>,
) -> Result<ExtractedDrawingArchive, String> {
    let source = Path::new(&archive_path);
    let inspection = inspect_path(source)?;
    let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?;
    let base = cache.join("drawing-archives");
    fs::create_dir_all(&base).map_err(|error| error.to_string())?;
    let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|error| error.to_string())?.as_nanos();
    let extraction_id = format!("{}-{stamp}", std::process::id());
    let root = base.join(&extraction_id);
    fs::create_dir(&root).map_err(|error| error.to_string())?;

    let requested: HashSet<String> = entry_paths.into_iter().collect();
    if requested.is_empty() || requested.len() > inspection.entries.len() {
        let _ = fs::remove_dir_all(&root);
        return Err(invalid("Choose one or more inspected drawing entries to extract."));
    }
    let inspected_names: HashSet<String> = inspection.entries.iter().map(|entry| entry.archive_path.clone()).collect();
    if requested.iter().any(|name| !inspected_names.contains(name)) {
        let _ = fs::remove_dir_all(&root);
        return Err(invalid("The extraction request contains an entry that was not inspected."));
    }
    let result = extract_selected_entries(source, &root, &requested);

    match result {
        Ok(entries) => Ok(ExtractedDrawingArchive { extraction_id, entries }),
        Err(error) => {
            let _ = fs::remove_dir_all(&root);
            Err(error)
        }
    }
}


#[cfg(test)]
mod tests {
    use std::fs::{self, File};
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::collections::HashSet;

    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    use super::{
        drawing_format, extract_selected_entries, inspect_path, validate_archive_name,
    };

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_file(name: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "gridscalr-drawing-archive-{}-{id}-{name}",
            std::process::id()
        ))
    }

    fn write_archive(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).expect("create archive");
        let mut zip = ZipWriter::new(file);
        for (name, bytes) in entries {
            zip.start_file(
                *name,
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .expect("start ZIP entry");
            zip.write_all(bytes).expect("write ZIP entry");
        }
        zip.finish().expect("finish archive");
    }

    #[test]
    fn accepts_nested_drawing_names_and_recognises_formats() {
        validate_archive_name("Structural/Level 01.PDF", false).unwrap();
        assert_eq!(drawing_format("Scans/site plan.jpeg"), Some("jpeg"));
        assert_eq!(drawing_format("CAD/site.dxf"), Some("dxf"));
    }

    #[test]
    fn rejects_traversal_and_windows_aliases() {
        for name in [
            "../plan.pdf",
            "A/../../plan.pdf",
            "C:/plan.pdf",
            "A\\plan.pdf",
            "Plans/CON.pdf",
        ] {
            assert!(validate_archive_name(name, false).is_err(), "{name}");
        }
    }

    #[test]
    fn inspects_mixed_nested_drawing_files_and_skips_other_formats() {
        let path = temp_file("mixed.zip");
        write_archive(
            &path,
            &[
                ("Architectural/Plan.pdf", b"%PDF-1.7"),
                ("Scans/site.png", b"PNGDATA"),
                ("Notes/readme.txt", b"notes"),
            ],
        );
        let inspection = inspect_path(&path).expect("inspect mixed archive");
        assert_eq!(inspection.entries.len(), 2);
        assert_eq!(
            inspection.entries[0].archive_path,
            "Architectural/Plan.pdf"
        );
        assert_eq!(inspection.entries[1].format, "png");
        assert!(inspection.entries[1].supported);
        assert_eq!(inspection.skipped, vec!["Notes/readme.txt"]);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn extracts_only_selected_nested_entries_and_verifies_the_written_bytes() {
        let archive_path = temp_file("extract.zip");
        let output_path = temp_file("extract-output");
        write_archive(
            &archive_path,
            &[
                ("Plans/Plan.pdf", b"%PDF-1.7"),
                ("Plans/Other.pdf", b"%PDF-1.6"),
            ],
        );
        fs::create_dir(&output_path).expect("create extraction directory");
        let requested = HashSet::from(["Plans/Plan.pdf".to_string()]);
        let extracted = extract_selected_entries(&archive_path, &output_path, &requested)
            .expect("extract selected entry");
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].archive_path, "Plans/Plan.pdf");
        assert_eq!(
            fs::read(&extracted[0].path).expect("read extracted drawing"),
            b"%PDF-1.7"
        );
        assert!(!output_path.join("Plans/Other.pdf").exists());
        let _ = fs::remove_file(archive_path);
        let _ = fs::remove_dir_all(output_path);
    }

    #[test]
    fn rejects_traversal_entries_before_extraction() {
        let path = temp_file("unsafe.zip");
        write_archive(&path, &[("../outside.pdf", b"%PDF-1.7")]);
        assert!(inspect_path(&path).is_err());
        let _ = fs::remove_file(path);
    }

    #[test]
    fn rejects_file_directory_prefix_collisions() {
        let path = temp_file("prefix-conflict.zip");
        write_archive(
            &path,
            &[
                ("Plans", b"not a folder"),
                ("Plans/Plan.pdf", b"%PDF-1.7"),
            ],
        );
        assert!(inspect_path(&path).is_err());
        let _ = fs::remove_file(path);
    }

    #[test]
    fn rejects_duplicate_case_insensitive_archive_paths() {
        let path = temp_file("duplicate.zip");
        write_archive(
            &path,
            &[
                ("Plans/Plan.pdf", b"%PDF-1.7"),
                ("plans/plan.PDF", b"%PDF-1.7"),
            ],
        );
        assert!(inspect_path(&path).is_err());
        let _ = fs::remove_file(path);
    }
}
