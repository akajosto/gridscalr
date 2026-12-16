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
  maxTotalUncompressedBytes: 2 * 1024 * 1024 * 1024,
  maxEntries: 2_000,
};

export type DrawingArchiveErrorCode =
  | "archiveTooLarge"
  | "tooManyEntries"
  | "entryTooLarge"
  | "archiveExpansionTooLarge"
  | "unsafePath"
  | "encryptedEntry"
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

        if ((entry.flag & 1) !== 0) {
          throw new DrawingArchiveError("encryptedEntry", path);
        }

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
