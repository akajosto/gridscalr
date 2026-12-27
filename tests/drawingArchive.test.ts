import { describe, expect, it } from "vitest";
import {
  MAX_DRAWING_ARCHIVE_ENTRIES,
  MAX_DRAWING_SOURCE_BYTES,
  MAX_DRAWING_ARCHIVE_TOTAL_BYTES,
  planDrawingArchive,
  validateDrawingArchivePath,
  type DrawingArchiveEntry,
} from "../src/features/drawingArchive";
import { MAX_PACKAGE_TOTAL_BYTES, MAX_SOURCE_BYTES } from "../src/io/limits";

function entry(name: string, sizeBytes = 1024, compressedSizeBytes = 512): DrawingArchiveEntry {
  return { name, sizeBytes, compressedSizeBytes };
}

describe("drawing archive planning", () => {
  it("preserves archive paths, original names and mixed drawing formats", () => {
    const plan = planDrawingArchive([
      entry("Architectural/Level 01.PDF"),
      entry("Structural/Level 01.tif"),
      entry("Scans/site plan.PNG"),
      entry("Scans/site plan.jpeg"),
      entry("CAD/site plan.dxf"),
      entry("notes/readme.txt"),
    ]);

    expect(
      plan.entries.map((item) => [item.archivePath, item.fileName, item.format, item.status]),
    ).toEqual([
      ["Architectural/Level 01.PDF", "Level 01.PDF", "pdf", "ready"],
      ["Structural/Level 01.tif", "Level 01.tif", "tiff", "ready"],
      ["Scans/site plan.PNG", "site plan.PNG", "png", "ready"],
      ["Scans/site plan.jpeg", "site plan.jpeg", "jpeg", "ready"],
      ["CAD/site plan.dxf", "site plan.dxf", "dxf", "ready"],
    ]);
    expect(plan.skipped).toEqual([
      { archivePath: "notes/readme.txt", reason: "unsupportedFormat" },
    ]);
    expect(plan.totalUncompressedBytes).toBe(6 * 1024);
  });

  it("keeps same-named sheets in different folders distinct", () => {
    const plan = planDrawingArchive([
      entry("Architectural/Plan.pdf"),
      entry("Structural/Plan.pdf"),
    ]);
    expect(plan.entries.map((item) => item.archivePath)).toEqual([
      "Architectural/Plan.pdf",
      "Structural/Plan.pdf",
    ]);
  });

  it("ignores directory records without counting them as sheets", () => {
    const plan = planDrawingArchive([
      { name: "Architectural/", sizeBytes: 0, compressedSizeBytes: 0, isDirectory: true },
      entry("Architectural/Plan.pdf"),
    ]);
    expect(plan.entries).toHaveLength(1);
  });

  it("rejects traversal, absolute, drive-qualified and backslash paths", () => {
    for (const name of [
      "../Plan.pdf",
      "Plans/../../Plan.pdf",
      "/root/Plan.pdf",
      "C:/Plans/Plan.pdf",
      "Plans\\Plan.pdf",
      "Plans//Plan.pdf",
      "Plans/./Plan.pdf",
      "Plans/CON.pdf",
      "Plans/Plan.pdf ",
      "Plans/Plan?.pdf",
    ]) {
      expect(() => validateDrawingArchivePath(name)).toThrow(/unsafe archive entry name/i);
    }
  });

  it("rejects duplicate paths case-insensitively", () => {
    expect(() => planDrawingArchive([entry("Plans/Plan.pdf"), entry("plans/plan.PDF")])).toThrow(
      /more than once/i,
    );
  });

  it("rejects symbolic links and encrypted entries", () => {
    expect(() => planDrawingArchive([{ ...entry("Plan.pdf"), isSymlink: true }])).toThrow(
      /symbolic link/i,
    );
    expect(() => planDrawingArchive([{ ...entry("Plan.pdf"), encrypted: true }])).toThrow(
      /encrypted/i,
    );
  });

  it("rejects invalid, empty, oversized and excessive archives", () => {
    expect(() => planDrawingArchive([entry("Plan.pdf", 0)])).toThrow(/invalid size metadata/i);
    expect(() => planDrawingArchive([entry("Plan.pdf", MAX_DRAWING_SOURCE_BYTES + 1)])).toThrow(
      /per-drawing size limit/i,
    );
    expect(() =>
      planDrawingArchive([
        entry("A.pdf", MAX_DRAWING_SOURCE_BYTES, Math.ceil(MAX_DRAWING_SOURCE_BYTES / 200)),
        entry("B.pdf", MAX_DRAWING_SOURCE_BYTES, Math.ceil(MAX_DRAWING_SOURCE_BYTES / 200)),
        entry("C.pdf", 1),
      ]),
    ).toThrow(/total uncompressed size limit/i);
    expect(MAX_DRAWING_SOURCE_BYTES).toBe(MAX_SOURCE_BYTES);
    expect(MAX_DRAWING_ARCHIVE_TOTAL_BYTES).toBe(MAX_PACKAGE_TOTAL_BYTES);
    expect(() =>
      planDrawingArchive(
        Array.from({ length: MAX_DRAWING_ARCHIVE_ENTRIES + 1 }, (_, index) =>
          entry(`Plans/${index}.pdf`),
        ),
      ),
    ).toThrow(/more than 4096 entries/i);
  });

  it("rejects suspicious compression ratios before import", () => {
    expect(() => planDrawingArchive([entry("Plans/large.pdf", 64 * 1024 * 1024, 1024)])).toThrow(
      /compressed too aggressively/i,
    );
  });

  it("rejects an archive with no supported drawing entries", () => {
    expect(() => planDrawingArchive([entry("notes.txt")])).toThrow(/no supported drawing files/i);
  });
});
