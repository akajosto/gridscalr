import { PDFDocument } from "pdf-lib";

export const MAX_RASTER_DRAWING_BYTES = 200 * 1024 * 1024;
export const MAX_RASTER_DRAWING_PIXELS = 400_000_000;

export interface RasterDimensions {
  width: number;
  height: number;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export function pngDimensions(bytes: Uint8Array): RasterDimensions {
  if (
    bytes.length < 24 ||
    !PNG_SIGNATURE.every((value, index) => bytes[index] === value) ||
    String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR"
  ) {
    throw new Error("The PNG drawing is invalid or has no IHDR header.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function jpegDimensions(bytes: Uint8Array): RasterDimensions {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("The JPEG drawing has an invalid signature.");
  }
  const startOfFrame = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);
  let offset = 2;
  while (offset + 3 < bytes.length) {
    while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= bytes.length) break;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) break;
    if (startOfFrame.has(marker)) {
      if (length < 7) break;
      return {
        height: (bytes[offset + 3] << 8) | bytes[offset + 4],
        width: (bytes[offset + 5] << 8) | bytes[offset + 6],
      };
    }
    offset += length;
  }
  throw new Error("The JPEG drawing does not contain a supported frame header.");
}

function validateRaster(bytes: Uint8Array, dimensions: RasterDimensions): void {
  if (bytes.byteLength > MAX_RASTER_DRAWING_BYTES) {
    throw new Error("The raster drawing exceeds the 200 MiB import limit.");
  }
  if (
    !Number.isSafeInteger(dimensions.width) ||
    !Number.isSafeInteger(dimensions.height) ||
    dimensions.width <= 0 ||
    dimensions.height <= 0 ||
    dimensions.width * dimensions.height > MAX_RASTER_DRAWING_PIXELS
  ) {
    throw new Error("The raster drawing dimensions are invalid or exceed 400 megapixels.");
  }
}

/** Wraps a PNG/JPEG drawing in a single-page PDF so the existing vector PDF viewer can open it. */
export async function rasterDrawingToPdf(
  bytes: Uint8Array,
  format: "png" | "jpeg",
): Promise<Uint8Array> {
  const dimensions = format === "png" ? pngDimensions(bytes) : jpegDimensions(bytes);
  validateRaster(bytes, dimensions);

  const pdf = await PDFDocument.create();
  pdf.setProducer("GridScalr");
  pdf.setCreator("GridScalr");
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  const image = format === "png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  const scale = Math.min(72 / 96, 14_000 / Math.max(dimensions.width, dimensions.height));
  const width = Math.max(1, dimensions.width * scale);
  const height = Math.max(1, dimensions.height * scale);
  const page = pdf.addPage([width, height]);
  page.drawImage(image, { x: 0, y: 0, width, height });
  const saved = await pdf.save({ useObjectStreams: false });
  return saved instanceof Uint8Array ? saved : new Uint8Array(saved);
}
