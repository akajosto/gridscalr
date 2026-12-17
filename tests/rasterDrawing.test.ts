import { describe, expect, it } from "vitest";
import {
  jpegDimensions,
  pngDimensions,
  rasterDrawingToPdf,
} from "../src/io/rasterDrawing";

const ONE_PIXEL_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ5sAAAAASUVORK5CYII=",
  ),
  (character) => character.charCodeAt(0),
);

describe("raster drawing conversion", () => {
  it("reads PNG dimensions and converts a raster sheet into a PDF", async () => {
    expect(pngDimensions(ONE_PIXEL_PNG)).toEqual({ width: 1, height: 1 });
    const pdf = await rasterDrawingToPdf(ONE_PIXEL_PNG, "png");
    expect(new TextDecoder().decode(pdf.subarray(0, 5))).toBe("%PDF-");
  });

  it("reads JPEG frame dimensions before decoding", () => {
    const jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x02, 0x03,
      0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00, 0xff, 0xd9,
    ]);
    expect(jpegDimensions(jpeg)).toEqual({ width: 2, height: 1 });
  });

  it("rejects oversized raster dimensions before PDF embedding", async () => {
    const oversized = new Uint8Array(24);
    oversized.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
    oversized.set([73, 72, 68, 82], 12);
    const view = new DataView(oversized.buffer);
    view.setUint32(16, 30_000);
    view.setUint32(20, 30_000);
    await expect(rasterDrawingToPdf(oversized, "png")).rejects.toThrow(/400 megapixels/);
  });
});
