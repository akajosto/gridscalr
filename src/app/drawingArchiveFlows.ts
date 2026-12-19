import { t } from "../i18n";
import { planDrawingArchive } from "../features/drawingArchive";
import type { SourceStorageController } from "../features/sourceStorage";
import {
  cleanupDrawingArchive,
  extractDrawingArchive,
  inspectDrawingArchive,
  pickDrawingArchive,
  readFileBytes,
  writeBinaryFile,
} from "../io/platform";
import { dxfDrawingToPdf, MAX_DXF_DRAWING_BYTES } from "../io/dxfDrawing";
import { rasterDrawingToPdf, MAX_RASTER_DRAWING_BYTES } from "../io/rasterDrawing";
import { store } from "../state/store";
import { drawingArchiveDialog } from "../ui/drawingArchiveDialog";
import { messageDialog } from "../ui/dialogs";
import { toast } from "../ui/toast";
import { importDroppedDrawing, type DroppedDrawingHost } from "./droppedDrawingFlows";

/** Forces staged ZIP sources into managed project storage before cleanup. */
export function managedDrawingArchiveHost(
  host: DroppedDrawingHost,
  sourceStorage: Pick<SourceStorageController, "prepareImportCopy">,
): DroppedDrawingHost {
  return {
    ...host,
    recommendSourceStorage: async () => true,
    prepareSourceStorage: async (sourcePath, name, sha256) => {
      const storageName = sourcePath.endsWith(".gridscalr.pdf")
        ? name.replace(/\.(png|jpe?g|dxf)$/i, ".pdf")
        : name;
      const copy = await sourceStorage.prepareImportCopy(sourcePath, storageName, sha256);
      if (!copy) throw new Error(`Could not store “${name}” inside the project.`);
      return copy;
    },
  };
}

/**
 * Imports reviewed ZIP sheets in their chosen order. Raster and ASCII DXF
 * drawings are converted to vector/raster-backed PDFs before using the same
 * page-selection, preflight, managed-copy and renderer-registration flow.
 */
export async function importDrawingArchiveFlow(host: DroppedDrawingHost): Promise<void> {
  if (!store.project || store.readOnly) return;
  const picked = await pickDrawingArchive();
  if (!picked) return;

  let extractionId: string | null = null;
  try {
    const inspected = await inspectDrawingArchive(picked.path);
    const plan = planDrawingArchive(
      inspected.entries.map((entry) => ({
        name: entry.archivePath,
        sizeBytes: entry.sizeBytes,
        compressedSizeBytes: entry.compressedSizeBytes,
      })),
    );
    const skippedCount = inspected.skipped.length + plan.skipped.length;
    const selection = await drawingArchiveDialog(picked.name, plan.entries, skippedCount);
    if (!selection) {
      if (!plan.entries.some((entry) => entry.status === "ready")) {
        await messageDialog(
          t("drawingArchive.noImportableSheets"),
          t("drawingArchive.noSupportedSheets"),
          "warning",
        );
      }
      return;
    }

    const extracted = await extractDrawingArchive(
      picked.path,
      selection.entries.map((entry) => entry.archivePath),
    );
    extractionId = extracted.extractionId;
    const extractedByName = new Map(extracted.entries.map((entry) => [entry.archivePath, entry]));
    let imported = 0;
    const dxfWarnings: string[] = [];
    const dxfUnitWarnings: string[] = [];

    for (const entry of selection.entries) {
      const source = extractedByName.get(entry.archivePath);
      if (!source) {
        throw new Error(`The extracted archive is missing “${entry.archivePath}”.`);
      }
      let sourcePath = source.path;
      let initialScale: { ratio: number; name: string } | undefined;
      const importName = entry.fileName;

      if (entry.format === "png" || entry.format === "jpeg") {
        if (entry.sizeBytes > MAX_RASTER_DRAWING_BYTES) {
          throw new Error(
            t("drawingArchive.rasterEntryTooLarge", {
              fileName: entry.fileName,
              limitMiB: MAX_RASTER_DRAWING_BYTES / (1024 * 1024),
            }),
          );
        }
        const rasterBytes = await readFileBytes(source.path);
        const pdfBytes = await rasterDrawingToPdf(rasterBytes, entry.format);
        sourcePath = `${source.path}.gridscalr.pdf`;
        await writeBinaryFile(sourcePath, pdfBytes);
      } else if (entry.format === "dxf") {
        if (entry.sizeBytes > MAX_DXF_DRAWING_BYTES) {
          throw new Error(
            t("drawingArchive.dxfEntryTooLarge", {
              fileName: entry.fileName,
              limitMiB: MAX_DXF_DRAWING_BYTES / (1024 * 1024),
            }),
          );
        }
        const dxfBytes = await readFileBytes(source.path);
        const conversion = await dxfDrawingToPdf(dxfBytes);
        sourcePath = `${source.path}.gridscalr.pdf`;
        await writeBinaryFile(sourcePath, conversion.bytes);
        if (conversion.skippedEntityTypes.length) {
          dxfWarnings.push(`${entry.fileName}: ${conversion.skippedEntityTypes.join(", ")}`);
        }
        if (conversion.pointsPerDrawingUnit === null) {
          dxfUnitWarnings.push(
            `${entry.fileName}: DXF $INSUNITS is unset or unsupported; calibrate from a known dimension.`,
          );
        } else {
          initialScale = {
            // The PDF coordinate system is normally normalized to points.
            // When a huge sheet needs PDF /UserUnit, include that factor so
            // the automatic DXF model scale remains physically exact.
            ratio: conversion.pageUserUnit,
            name: t("dxf.modelScaleName", { unit: conversion.unitName }),
          };
        }
      }

      const before = store.project?.pages.length ?? 0;
      await importDroppedDrawing(
        host,
        { name: importName, path: sourcePath },
        before,
        initialScale,
      );
      if ((store.project?.pages.length ?? before) > before) imported += 1;
    }

    if (skippedCount || dxfWarnings.length || dxfUnitWarnings.length) {
      const details = [
        skippedCount ? `${skippedCount} non-drawing archive entry/entries skipped` : "",
        dxfWarnings.length ? `DXF entities not rendered: ${dxfWarnings.join("; ")}` : "",
        dxfUnitWarnings.length ? `DXF units unavailable: ${dxfUnitWarnings.join("; ")}` : "",
      ]
        .filter(Boolean)
        .join(". ");
      toast(t("drawingArchive.importedWithWarnings", { imported, details }), "warning");
    } else if (imported) {
      toast(t("drawingArchive.imported", { imported, fileName: picked.name }), "success");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await messageDialog(t("drawingArchive.importFailed"), message, "warning");
  } finally {
    if (extractionId) {
      await cleanupDrawingArchive(extractionId).catch(() => undefined);
    }
  }
}
