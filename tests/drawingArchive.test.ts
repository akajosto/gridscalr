import { describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import {
  DrawingArchiveError,
  inspectDrawingArchive,
  type DrawingArchiveLimits,
} from "../src/features/drawingArchive";

function archive(entries: Record<string, Uint8Array | string>): Uint8Array {
  return zipSync(
    Object.fromEntries(
      Object.entries(entries).map(([name, value]) => [
        name,
        typeof value === "string" ? new TextEncoder().encode(value) : value,
      ]),
    ),
  );
}

function patchZipHeader(
  source: Uint8Array,
  signature: number,
  fieldOffset: number,
  update: (value: number) => number,
  width: 16 | 32 = 16,
): Uint8Array {
  const bytes = new Uint8Array(source);
  const view = new DataView(bytes.buffer);
  for (let offset = 0; offset <= bytes.length - 4; offset += 1) {
    if (view.getUint32(offset, true) !== signature) continue;
    const field = offset + fieldOffset;
    if (width === 32) {
      view.setUint32(field, update(view.getUint32(field, true)), true);
    } else {
      view.setUint16(field, update(view.getUint16(field, true)), true);
    }
  }
  return bytes;
}

const smallLimits: DrawingArchiveLimits = {
  maxArchiveBytes: 1024 * 1024,
  maxEntryBytes: 1024,
  maxTotalUncompressedBytes: 2048,
  maxEntries: 20,
};

describe("mixed drawing archive inspection", () => {
  it("preserves archive order, nested paths, original names and sheet identities", () => {
    const result = inspectDrawingArchive(
      archive({
        "Block A/Ground Floor.PDF": "pdf bytes",
        "Block A/Structural.dxf": "dxf bytes",
        "Block B/Level 01.PNG": "png bytes",
        "Block B/Level 02.jpeg": "jpeg bytes",
        "Block B/Scan.tif": "tiff bytes",
      }),
    );

    expect(result.drawings.map((drawing) => drawing.archivePath)).toEqual([
      "Block A/Ground Floor.PDF",
      "Block A/Structural.dxf",
      "Block B/Level 01.PNG",
      "Block B/Level 02.jpeg",
      "Block B/Scan.tif",
    ]);
    expect(result.drawings.map((drawing) => drawing.format)).toEqual([
      "pdf",
      "dxf",
      "png",
      "jpeg",
      "tiff",
    ]);
    expect(result.drawings[0]).toMatchObject({
      fileName: "Ground Floor.PDF",
      sheetIdentity: "Block A/Ground Floor",
    });
    expect(new TextDecoder().decode(result.drawings[1].bytes)).toBe("dxf bytes");
    expect(result.totalUncompressedBytes).toBeGreaterThan(0);
  });

  it("reports unsupported files without treating them as drawings", () => {
    const result = inspectDrawingArchive(
      archive({
        "Drawings/Plan.pdf": "pdf",
        "Drawings/Readme.txt": "notes",
        "Thumbs.db": "metadata",
      }),
    );

    expect(result.drawings).toHaveLength(1);
    expect(result.skipped).toEqual([
      { archivePath: "Drawings/Readme.txt", reason: "unsupportedFormat" },
      { archivePath: "Thumbs.db", reason: "unsupportedFormat" },
    ]);
  });

  it.each([
    "../outside.pdf",
    "/absolute.pdf",
    "C:/drive.pdf",
    "folder\\escape.pdf",
    "folder/\u0000plan.pdf",
  ])(
    "rejects unsafe archive path %s",
    (path) => {
      expect(() => inspectDrawingArchive(archive({ [path]: "data" }))).toThrowError(
        DrawingArchiveError,
      );
      try {
        inspectDrawingArchive(archive({ [path]: "data" }));
      } catch (error) {
        expect(error).toMatchObject({ code: "unsafePath" });
      }
    },
  );

  it("rejects case-insensitive duplicate paths", () => {
    expect(() =>
      inspectDrawingArchive(
        archive({
          "Sheets/Plan.pdf": "one",
          "sheets/plan.PDF": "two",
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "duplicatePath" }));
  });

  it("checks archive size before attempting to unzip", () => {
    expect(() =>
      inspectDrawingArchive(new Uint8Array(20), { ...smallLimits, maxArchiveBytes: 10 }),
    ).toThrowError(expect.objectContaining({ code: "archiveTooLarge" }));
  });

  it("checks per-entry and aggregate expansion limits before inflating drawing data", () => {
    const source = archive({ "large.pdf": new Uint8Array(100) });
    expect(() => inspectDrawingArchive(source, { ...smallLimits, maxEntryBytes: 50 })).toThrowError(
      expect.objectContaining({ code: "entryTooLarge" }),
    );
    expect(() =>
      inspectDrawingArchive(source, { ...smallLimits, maxTotalUncompressedBytes: 50 }),
    ).toThrowError(expect.objectContaining({ code: "archiveExpansionTooLarge" }));
  });

  it("limits the number of entries and requires at least one supported drawing", () => {
    const many = archive({
      "one.pdf": "1",
      "two.pdf": "2",
      "three.pdf": "3",
    });
    expect(() => inspectDrawingArchive(many, { ...smallLimits, maxEntries: 2 })).toThrowError(
      expect.objectContaining({ code: "tooManyEntries" }),
    );
    expect(() => inspectDrawingArchive(archive({ "readme.txt": "notes" }))).toThrowError(
      expect.objectContaining({ code: "noDrawings" }),
    );
  });

  it("rejects encrypted ZIP entries before decompression", () => {
    const plain = archive({ "encrypted.pdf": "data" });
    const encrypted = patchZipHeader(
      patchZipHeader(plain, 0x04034b50, 6, (flags) => flags | 1),
      0x02014b50,
      8,
      (flags) => flags | 1,
    );
    expect(() => inspectDrawingArchive(encrypted)).toThrowError(
      expect.objectContaining({ code: "encryptedEntry" }),
    );
  });

  it("rejects ZIP64 size sentinels rather than passing them to the inflater", () => {
    const plain = archive({ "large.pdf": "data" });
    const zip64 = patchZipHeader(plain, 0x02014b50, 24, () => 0xffffffff, 32);
    expect(() => inspectDrawingArchive(zip64)).toThrowError(
      expect.objectContaining({ code: "unsupportedZip64" }),
    );
  });

  it("rejects corrupt ZIP input with a stable error code", () => {
    expect(() => inspectDrawingArchive(new Uint8Array([1, 2, 3, 4]))).toThrowError(
      expect.objectContaining({ code: "invalidArchive" }),
    );
  });
});
