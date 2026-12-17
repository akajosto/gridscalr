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
import { dxfDrawingToPdf } from "../io/dxfDrawing";
import { rasterDrawingToPdf } from "../io/rasterDrawing";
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
      const copy = await sourceStorage.prepareImportCopy(sourcePath, name, sha256);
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
          "No importable drawing sheets",
          "This archive contains no supported drawing sheets. PDF, TIFF, PNG, JPEG and ASCII DXF are supported; other file types are skipped.",
          "warning",
        );
      }
      return;
    }

    const archiveHost = managedDrawingArchiveHost(host, sourceStorageFromHost(host));
    const extracted = await extractDrawingArchive(
      picked.path,
      selection.entries.map((entry) => entry.archivePath),
    );
    extractionId = extracted.extractionId;
    const extractedByName = new Map(extracted.entries.map((entry) => [entry.archivePath, entry]));
    let imported = 0;
    const dxfWarnings: string[] = [];

    for (const entry of selection.entries) {
      const source = extractedByName.get(entry.archivePath);
      if (!source) {
        throw new Error(`The extracted archive is missing “${entry.archivePath}”.`);
      }
      let sourcePath = source.path;
      let importName = entry.archivePath.replace(/\\//g, " — ");

      if (entry.format === "png" || entry.format === "jpeg") {
        const rasterBytes = await readFileBytes(source.path);
        const pdfBytes = await rasterDrawingToPdf(rasterBytes, entry.format);
        sourcePath = `${source.path}.gridscalr.pdf`;
        await writeBinaryFile(sourcePath, pdfBytes);
        importName = `${importName} (converted).pdf`;
      } else if (entry.format === "dxf") {
        const dxfBytes = await readFileBytes(source.path);
        const conversion = await dxfDrawingToPdf(dxfBytes);
        sourcePath = `${source.path}.gridscalr.pdf`;
        await writeBinaryFile(sourcePath, conversion.bytes);
        importName = `${importName} (converted).pdf`;
        if (conversion.skippedEntityTypes.length) {
          dxfWarnings.push(`${entry.fileName}: ${conversion.skippedEntityTypes.join(", ")}`);
        }
      }

      const before = store.project?.pages.length ?? 0;
      await importDroppedDrawing(
        archiveHost,
        { name: importName, path: sourcePath },
        before,
      );
      if ((store.project?.pages.length ?? before) > before) imported += 1;
    }

    if (skippedCount || dxfWarnings.length) {
      const details = [
        skippedCount ? `${skippedCount} non-drawing archive entry/entries skipped` : "",
        dxfWarnings.length ? `DXF entities not rendered: ${dxfWarnings.join("; ")}` : "",
      ]
        .filter(Boolean)
        .join(". ");
      toast(`Imported ${imported} drawing file(s). ${details}`, "warning");
    } else if (imported) {
      toast(`Imported ${imported} drawing file(s) from ${picked.name}.`, "success");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await messageDialog("Drawing archive import failed", message, "warning");
  } finally {
    if (extractionId) {
      await cleanupDrawingArchive(extractionId).catch(() => undefined);
    }
  }
}
