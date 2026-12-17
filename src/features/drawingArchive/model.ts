/**
 * Archive metadata returned by the desktop ZIP inspector. Names are archive
 * paths, not filesystem paths; they are retained verbatim for sheet identity.
 */
export interface DrawingArchiveEntry {
  name: string;
  sizeBytes: number;
  compressedSizeBytes: number;
  isDirectory?: boolean;
  isSymlink?: boolean;
  encrypted?: boolean;
}

export type DrawingArchiveFormat = "pdf" | "tiff" | "png" | "jpeg" | "dxf";

export interface PlannedDrawingEntry {
  /** Original path inside the ZIP, including any nested folder names. */
  archivePath: string;
  /** Original leaf filename, without rewriting or de-duplicating it. */
  fileName: string;
  sizeBytes: number;
  compressedSizeBytes: number;
  format: DrawingArchiveFormat;
  /** PDF/TIFF already have drawing adapters; the other formats still need one. */
  status: "ready" | "adapter-required";
}

export interface SkippedDrawingArchiveEntry {
  archivePath: string;
  reason: "unsupportedFormat";
}

export interface DrawingArchivePlan {
  entries: PlannedDrawingEntry[];
  skipped: SkippedDrawingArchiveEntry[];
  totalUncompressedBytes: number;
}

/** Keep in sync with the desktop package limits and prove it in the model tests. */
export const MAX_DRAWING_SOURCE_BYTES = 1024 * 1024 * 1024;
export const MAX_DRAWING_ARCHIVE_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_DRAWING_ARCHIVE_ENTRIES = 4096;
const MAX_COMPRESSION_RATIO = 200;
const COMPRESSION_RATIO_CHECK_BYTES = 16 * 1024 * 1024;

function formatForName(name: string): DrawingArchiveFormat | null {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  switch (extension) {
    case "pdf":
      return "pdf";
    case "tif":
    case "tiff":
      return "tiff";
    case "png":
      return "png";
    case "jpg":
    case "jpeg":
      return "jpeg";
    case "dxf":
      return "dxf";
    default:
      return null;
  }
}

/** Reject paths that could escape the extraction root or alias another file. */
export function validateDrawingArchivePath(name: string): void {
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("\\") ||
    /^[A-Za-z]:/.test(name) ||
    name.includes("\\") ||
    [...name].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 || (code >= 127 && code <= 159);
    })
  ) {
    throw new Error(`Unsafe archive entry name: ${name || "(empty)"}`);
  }

  const reservedNames = new Set([
    "con",
    "prn",
    "aux",
    "nul",
    "com1",
    "com2",
    "com3",
    "com4",
    "com5",
    "com6",
    "com7",
    "com8",
    "com9",
    "lpt1",
    "lpt2",
    "lpt3",
    "lpt4",
    "lpt5",
    "lpt6",
    "lpt7",
    "lpt8",
    "lpt9",
  ]);
  const segments = name.split("/");
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        /[<>:"|?*]/.test(segment) ||
        /[. ]$/.test(segment) ||
        reservedNames.has(segment.split(".")[0].toLowerCase()),
    )
  ) {
    throw new Error(`Unsafe archive entry name: ${name}`);
  }
}

/**
 * Validates archive metadata before any entry is extracted or decoded.
 * This deliberately does not decompress ZIP content. It consumes metadata
 * from the bounded desktop ZIP-inspection step before any file is extracted.
 */
export function planDrawingArchive(
  archiveEntries: readonly DrawingArchiveEntry[],
): DrawingArchivePlan {
  if (archiveEntries.length > MAX_DRAWING_ARCHIVE_ENTRIES) {
    throw new Error(
      `The drawing archive contains more than ${MAX_DRAWING_ARCHIVE_ENTRIES} entries.`,
    );
  }

  const seen = new Set<string>();
  const entries: PlannedDrawingEntry[] = [];
  const skipped: SkippedDrawingArchiveEntry[] = [];
  let totalUncompressedBytes = 0;

  for (const entry of archiveEntries) {
    if (entry.isDirectory) continue;
    validateDrawingArchivePath(entry.name);

    const key = entry.name.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`The drawing archive contains “${entry.name}” more than once.`);
    }
    seen.add(key);

    if (entry.isSymlink) {
      throw new Error(`The drawing archive contains a symbolic link: “${entry.name}”.`);
    }
    if (entry.encrypted) {
      throw new Error("Encrypted drawing archives are not supported.");
    }

    const { sizeBytes, compressedSizeBytes } = entry;
    if (
      !Number.isSafeInteger(sizeBytes) ||
      !Number.isSafeInteger(compressedSizeBytes) ||
      sizeBytes <= 0 ||
      compressedSizeBytes <= 0
    ) {
      throw new Error(`The drawing archive has invalid size metadata for “${entry.name}”.`);
    }
    if (sizeBytes > MAX_DRAWING_SOURCE_BYTES) {
      throw new Error(`“${entry.name}” is larger than the per-drawing size limit.`);
    }

    totalUncompressedBytes += sizeBytes;
    if (totalUncompressedBytes > MAX_DRAWING_ARCHIVE_TOTAL_BYTES) {
      throw new Error("The drawing archive exceeds the total uncompressed size limit.");
    }

    if (
      sizeBytes > COMPRESSION_RATIO_CHECK_BYTES &&
      compressedSizeBytes > 0 &&
      sizeBytes / compressedSizeBytes > MAX_COMPRESSION_RATIO
    ) {
      throw new Error(`“${entry.name}” is compressed too aggressively to import safely.`);
    }

    const format = formatForName(entry.name);
    if (!format) {
      skipped.push({ archivePath: entry.name, reason: "unsupportedFormat" });
      continue;
    }

    entries.push({
      archivePath: entry.name,
      fileName: entry.name.slice(entry.name.lastIndexOf("/") + 1),
      sizeBytes,
      compressedSizeBytes,
      format,
      status:
      format === "pdf" || format === "tiff" || format === "png" || format === "jpeg"
        ? "ready"
        : "adapter-required",
    });
  }

  if (!entries.length) {
    throw new Error("The archive contains no supported drawing files.");
  }

  return { entries, skipped, totalUncompressedBytes };
}
