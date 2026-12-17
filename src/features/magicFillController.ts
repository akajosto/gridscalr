import type { Point } from "../model/types";
import type { MagicFillOptions, MagicFillResult } from "./magicFill";
import type { PdfRenderer } from "../pdf/pdfRenderer";
import { detectMagicFill, type MagicFillOutcome } from "./magicFill";

/** Renders the active PDF page at a bounded density and detects the clicked region. */
export async function detectPageMagicFill(
  renderer: PdfRenderer | null,
  pageNumber: number,
  page: Point,
  options: MagicFillOptions,
): Promise<MagicFillOutcome> {
  if (!renderer) return { ok: false, reason: "invalid-image" };
  const size = await renderer.getPageSize(pageNumber);
  const requestedScale = Math.min(
    1,
    4096 / Math.max(size.width, size.height),
    Math.sqrt(8_000_000 / (size.width * size.height)),
  );
  const raster = await renderer.renderPageLevel(pageNumber, requestedScale);
  const rasterContext = raster.canvas.getContext("2d", { willReadFrequently: true });
  if (!rasterContext) return { ok: false, reason: "invalid-image" };
  const pixels = rasterContext.getImageData(0, 0, raster.canvas.width, raster.canvas.height);
  return detectMagicFill(
    pixels.data,
    raster.canvas.width,
    raster.canvas.height,
    { x: page.x * raster.scale, y: page.y * raster.scale },
    raster.scale,
    options,
  );
}

export type MagicFillMessageKey =
  | "magicFill.failed"
  | "magicFill.openBoundary"
  | "magicFill.seedBoundary"
  | "magicFill.previewHint";

export class MagicFillController {
  private pending = false;

  async run(
    renderer: PdfRenderer | null,
    pageNumber: number,
    page: Point,
    options: MagicFillOptions,
    onPreview: (contours: MagicFillResult["contours"]) => void,
    onMessage: (key: MagicFillMessageKey, level: "info" | "warning") => void,
  ): Promise<void> {
    if (this.pending) return;
    this.pending = true;
    try {
      const outcome = await detectPageMagicFill(renderer, pageNumber, page, options);
      if (!outcome.ok) {
        const key =
          outcome.reason === "open-boundary"
            ? "magicFill.openBoundary"
            : outcome.reason === "seed-on-boundary"
              ? "magicFill.seedBoundary"
              : "magicFill.failed";
        onMessage(key, "warning");
        return;
      }
      if (!outcome.result.contours.some((contour) => contour.role === "add")) {
        onMessage("magicFill.failed", "warning");
        return;
      }
      onPreview(outcome.result.contours);
      onMessage("magicFill.previewHint", "info");
    } catch {
      onMessage("magicFill.failed", "warning");
    } finally {
      this.pending = false;
    }
  }
}
