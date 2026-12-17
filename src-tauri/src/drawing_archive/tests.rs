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

fn mark_last_entry_as_unix_symlink(path: &Path) {
    let mut bytes = fs::read(path).expect("read ZIP archive");
    let signature = b"PK\x01\x02";
    let offset = bytes
        .windows(signature.len())
        .rposition(|window| window == signature)
        .expect("find central directory entry");
    // ZIP's version-made-by host byte is 3 for Unix. The upper 16 bits of
    // external attributes then carry the Unix file type and permission bits.
    bytes[offset + 5] = 3;
    bytes[offset + 38..offset + 42].copy_from_slice(&0xA1FF_0000_u32.to_le_bytes());
    fs::write(path, bytes).expect("write Unix symlink metadata");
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
fn rejects_malformed_directory_entry_names() {
    assert!(validate_archive_name("Plans//", true).is_err());
    assert!(validate_archive_name("Plans/../", true).is_err());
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
fn rejects_symlink_entries() {
    let path = temp_file("symlink.zip");
    let file = File::create(&path).expect("create archive");
    let mut zip = ZipWriter::new(file);
    zip.start_file(
        "Plans/link.pdf",
        SimpleFileOptions::default().unix_permissions(0o120777),
    )
    .expect("start symlink entry");
    zip.write_all(b"../outside.pdf").expect("write symlink target");
    zip.finish().expect("finish archive");
    mark_last_entry_as_unix_symlink(&path);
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
