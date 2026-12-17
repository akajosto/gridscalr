import { planDrawingArchive } from "../features/drawingArchive";
import {
  cleanupDrawingArchive,
  extractDrawingArchive,
  inspectDrawingArchive,
  pickDrawingArchive,
} from "../io/platform";
import { store } from "../state/store";
import { messageDialog } from "../ui/dialogs";
import { toast } from "../ui/toast";
import { drawingArchiveDialog } from "../ui/drawingArchiveDialog";
import type { SourceStorageController } from "../features/sourceStorage";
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
 * Imports the PDF/TIFF portion of a reviewed drawing ZIP in archive order.
 * Each source still passes through the established page-selection, preflight,
 * managed-copy and renderer-registration flow.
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
    const adapterRequired = plan.entries.filter((entry) => entry.status === "adapter-required");
    const selection = await drawingArchiveDialog(
      picked.name,
      plan.entries,
      plan.skipped.length + adapterRequired.length,
    );
    if (!selection) {
      if (!plan.entries.some((entry) => entry.status === "ready")) {
        await messageDialog(
          "No importable drawing sheets",
          "This archive contains PNG, JPEG or DXF files, but those drawing adapters are not ready yet. PDF and TIFF are currently supported for drawing-sheet import.",
          "warning",
        );
      }
      return;
    }

    const archiveHost: DroppedDrawingHost = {
      ...host,
      // Extraction paths are temporary; every imported sheet must be copied
      // into the project before the staging folder is removed.
      recommendSourceStorage: async () => true,
      prepareSourceStorage: async (sourcePath, name, sha256) => {
        const copy = await host.prepareSourceStorage(sourcePath, name, sha256);
        if (!copy) throw new Error(`Could not store “${name}” inside the project.`);
        return copy;
      },
    };
    const extracted = await extractDrawingArchive(
      picked.path,
      selection.entries.map((entry) => entry.archivePath),
    );
    extractionId = extracted.extractionId;
    const extractedByName = new Map(extracted.entries.map((entry) => [entry.archivePath, entry]));
    let imported = 0;
    for (const entry of selection.entries) {
      const source = extractedByName.get(entry.archivePath);
      if (!source) {
        throw new Error(`The extracted archive is missing “${entry.archivePath}”.`);
      }
      const before = store.project?.pages.length ?? 0;
      await importDroppedDrawing(
        archiveHost,
        { name: entry.archivePath.replace(/\\/ / g, " — "), path: source.path },
        before,
      );
      const after = store.project?.pages.length ?? before;
      if (after > before) imported += 1;
    }

    if (adapterRequired.length || plan.skipped.length) {
      toast(
        `Imported ${imported} PDF/TIFF drawing file(s). ${adapterRequired.length + plan.skipped.length} other archive entry/entries were skipped because their format is not yet supported for drawing import.`,
        "warning",
      );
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
