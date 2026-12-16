import { unzipSync } from "fflate";

/** Drawing formats accepted by the mixed-source archive importer. */
export type DrawingArchiveFormat = "pdf" | "dxf" | "png" | "jpeg" | "tiff";

export interface DrawingArchiveDrawing {
  /** Original path inside the ZIP, retained as sheet provenance. */
  archivePath: string;
  /** Original leaf filename, including its extension. */
  fileName: string;
  /** Relative path without the extension; useful as a default sheet identity. */
  sheetIdentity: string;
  format: DrawingArchiveFormat;
  bytes: Uint8Array;
  sizeBytes: number;
}

export interface DrawingArchiveSkippedEntry {
  archivePath: string;
  reason: "unsupportedFormat";
}

export interface DrawingArchiveInspection {
  drawings: DrawingArchiveDrawing[];
  skipped: DrawingArchiveSkippedEntry[];
  /** Sum of declared uncompressed sizes for all non-directory entries. */
  totalUncompressedBytes: number;
}

export interface DrawingArchiveLimits {
  maxArchiveBytes: number;
  maxEntryBytes: number;
  maxTotalUncompressedBytes: number;
  maxEntries: number;
}

export const DEFAULT_DRAWING_ARCHIVE_LIMITS: Readonly<DrawingArchiveLimits> = {
  maxArchiveBytes: 512 * 1024 * 1024,
  maxEntryBytes: 512 * 1024 * 1024,
  maxTotalUncompressedBytes: 1024 * 1024 * 1024,
  maxEntries: 2_000,
};

export type DrawingArchiveErrorCode =
  | "archiveTooLarge"
  | "tooManyEntries"
  | "entryTooLarge"
  | "archiveExpansionTooLarge"
  | "unsafePath"
  | "encryptedEntry"
  | "unsupportedZip64"
  | "duplicatePath"
  | "invalidArchive"
  | "noDrawings";

export class DrawingArchiveError extends Error {
  constructor(
    readonly code: DrawingArchiveErrorCode,
    readonly archivePath?: string,
  ) {
    super(code);
    this.name = "DrawingArchiveError";
  }
}

/**
 * fflate's unzip filter receives sizes and names, but not general-purpose ZIP
 * flags. Inspect the central directory first so encrypted and split/ZIP64
 * archives are rejected before the decompressor sees their payloads.
 */
function assertSupportedZipContainer(bytes: Uint8Array): void {
  if (bytes.byteLength < 22) throw new DrawingArchiveError("invalidArchive");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimum = Math.max(0, bytes.byteLength - 65_557);
  let endRecord = -1;
  for (let offset = bytes.byteLength - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength === bytes.byteLength) {
      endRecord = offset;
      break;
    }
  }
  if (endRecord < 0) throw new DrawingArchiveError("invalidArchive");

  const disk = view.getUint16(endRecord + 4, true);
  const centralDirectoryDisk = view.getUint16(endRecord + 6, true);
  const entriesOnDisk = view.getUint16(endRecord + 8, true);
  const entryCount = view.getUint16(endRecord + 10, true);
  const centralDirectorySize = view.getUint32(endRecord + 12, true);
  const centralDirectoryOffset = view.getUint32(endRecord + 16, true);

  if (disk !== 0 || centralDirectoryDisk !== 0 || entriesOnDisk !== entryCount) {
    throw new DrawingArchiveError("invalidArchive");
  }
  if (
    entryCount === 0xffff ||
    centralDirectorySize === 0xffffffff ||
    centralDirectoryOffset === 0xffffffff
  ) {
    throw new DrawingArchiveError("unsupportedZip64");
  }

  const centralDirectoryEnd = centralDirectoryOffset + centralDirectorySize;
  if (
    centralDirectoryOffset > endRecord ||
    centralDirectoryEnd > endRecord ||
    centralDirectoryEnd < centralDirectoryOffset
  ) {
    throw new DrawingArchiveError("invalidArchive");
  }

  let cursor = centralDirectoryOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > centralDirectoryEnd || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new DrawingArchiveError("invalidArchive");
    }
    const flags = view.getUint16(cursor + 8, true);
    if ((flags & (0x0001 | 0x0040 | 0x2000)) !== 0) {
      throw new DrawingArchiveError("encryptedEntry");
    }
    const compressedSize = view.getUint32(cursor + 20, true);
    const originalSize = view.getUint32(cursor + 24, true);
    if (compressedSize === 0xffffffff || originalSize === 0xffffffff) {
      throw new DrawingArchiveError("unsupportedZip64");
    }
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > centralDirectoryEnd || next <= cursor) {
      throw new DrawingArchiveError("invalidArchive");
    }
    cursor = next;
  }
  if (cursor !== centralDirectoryEnd) throw new DrawingArchiveError("invalidArchive");
}

function formatForPath(path: string): DrawingArchiveFormat | null {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  switch (extension) {
    case "pdf":
      return "pdf";
    case "dxf":
      return "dxf";
    case "png":
      return "png";
    case "jpg":
    case "jpeg":
      return "jpeg";
    case "tif":
    case "tiff":
      return "tiff";
    default:
      return null;
  }
}

/**
 * ZIP paths are metadata only at this stage, but are validated as if they
 * could later be materialized on disk. This prevents traversal and ambiguous
 * aliases from entering the project manifest.
 */
function hasControlCharacter(path: string): boolean {
  for (const character of path) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function assertSafeArchivePath(path: string): void {
  const parts = path.split("/");
  if (
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes(":") ||
    /[\u0000-\u001f\u007f-\u009f]/.test(path) ||
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        part === "__proto__" ||
        part === "prototype" ||
        part === "constructor",
    )
  ) {
    throw new DrawingArchiveError("unsafePath", path);
  }
}

function leafName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function sheetIdentity(path: string): string {
  const extension = path.lastIndexOf(".");
  return extension > path.lastIndexOf("/") ? path.slice(0, extension) : path;
}

/**
 * Inspects a ZIP containing PDF, DXF, PNG, JPEG or TIFF drawing sources.
 *
 * The ZIP library's metadata filter runs before inflation. Declared sizes,
 * entry count, encryption flags and paths are therefore checked before any
 * drawing payload is decompressed. Unsupported files are reported and skipped.
 * No filesystem extraction is performed by this function.
 */
export function inspectDrawingArchive(
  archiveBytes: Uint8Array,
  limits: DrawingArchiveLimits = DEFAULT_DRAWING_ARCHIVE_LIMITS,
): DrawingArchiveInspection {
  if (archiveBytes.byteLength > limits.maxArchiveBytes) {
    throw new DrawingArchiveError("archiveTooLarge");
  }

  assertSupportedZipContainer(archiveBytes);

  const seenPaths = new Set<string>();
  const skipped: DrawingArchiveSkippedEntry[] = [];
  let entryCount = 0;
  let totalUncompressedBytes = 0;

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(archiveBytes, {
      filter: (entry) => {
        const isDirectory = entry.name.endsWith("/");
        const path = isDirectory ? entry.name.slice(0, -1) : entry.name;
        assertSafeArchivePath(path);

        entryCount += 1;
        if (entryCount > limits.maxEntries) {
          throw new DrawingArchiveError("tooManyEntries", path);
        }

        const normalized = path.toLocaleLowerCase("en-US");
        if (seenPaths.has(normalized)) {
          throw new DrawingArchiveError("duplicatePath", path);
        }
        seenPaths.add(normalized);

        if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0) {
          throw new DrawingArchiveError("invalidArchive", path);
        }
        if (entry.originalSize > limits.maxEntryBytes) {
          throw new DrawingArchiveError("entryTooLarge", path);
        }
        totalUncompressedBytes += entry.originalSize;
        if (totalUncompressedBytes > limits.maxTotalUncompressedBytes) {
          throw new DrawingArchiveError("archiveExpansionTooLarge", path);
        }

        if (isDirectory) return false;
        if (!formatForPath(path)) {
          skipped.push({ archivePath: path, reason: "unsupportedFormat" });
          return false;
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof DrawingArchiveError) throw error;
    throw new DrawingArchiveError("invalidArchive");
  }

  const drawings: DrawingArchiveDrawing[] = [];
  for (const [archivePath, bytes] of Object.entries(files)) {
    const format = formatForPath(archivePath);
    if (!format) continue;
    drawings.push({
      archivePath,
      fileName: leafName(archivePath),
      sheetIdentity: sheetIdentity(archivePath),
      format,
      bytes,
      sizeBytes: bytes.byteLength,
    });
  }

  if (!drawings.length) throw new DrawingArchiveError("noDrawings");
  return { drawings, skipped, totalUncompressedBytes };
}
