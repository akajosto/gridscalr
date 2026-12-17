import type { PlannedDrawingEntry } from "../features/drawingArchive";
import { el } from "./dom";
import { showModal } from "./dialogs";

export interface DrawingArchiveDialogResult {
  entries: PlannedDrawingEntry[];
}

/** Review and reorder supported drawing sheets before importing them. */
export async function drawingArchiveDialog(
  fileName: string,
  entries: readonly PlannedDrawingEntry[],
  skippedCount: number,
): Promise<DrawingArchiveDialogResult | null> {
  const ordered = entries
    .filter((entry) => entry.status === "ready")
    .map((entry) => ({ ...entry }));
  if (!ordered.length) return null;

  const body = el("div", "form-stack drawing-archive-import");
  const summary = el("p", "page-import-summary");
  const list = el("ol", "drawing-archive-list");
  const note = el(
    "p",
    "export-note",
    skippedCount
      ? `${skippedCount} unsupported archive file(s) will be skipped. PDF and TIFF sheets can be imported now; PNG, JPEG and DXF require their drawing adapters.`
      : "Review the sheet order before importing.",
  );
  body.append(summary, list, note);

  const render = () => {
    summary.textContent = `${ordered.length} drawing file(s) selected`;
    list.replaceChildren();
    ordered.forEach((entry, index) => {
      const row = el("li", "drawing-archive-row");
      const details = el("div", "drawing-archive-details");
      const name = el("strong", "drawing-archive-name", entry.fileName);
      const path = el("span", "drawing-archive-path", entry.archivePath);
      const meta = el(
        "span",
        "drawing-archive-meta",
        `${entry.format.toUpperCase()} · ${formatBytes(entry.sizeBytes)}`,
      );
      details.append(name, path, meta);
      const controls = el("div", "drawing-archive-order");
      const up = el("button", "btn btn-small btn-ghost", "↑") as HTMLButtonElement;
      up.type = "button";
      up.disabled = index === 0;
      up.setAttribute("aria-label", `Move ${entry.fileName} up`);
      up.addEventListener("click", () => {
        [ordered[index - 1], ordered[index]] = [ordered[index], ordered[index - 1]];
        render();
      });
      const down = el("button", "btn btn-small btn-ghost", "↓") as HTMLButtonElement;
      down.type = "button";
      down.disabled = index === ordered.length - 1;
      down.setAttribute("aria-label", `Move ${entry.fileName} down`);
      down.addEventListener("click", () => {
        [ordered[index + 1], ordered[index]] = [ordered[index], ordered[index + 1]];
        render();
      });
      controls.append(up, down);
      row.append(details, controls);
      list.append(row);
    });
  };
  render();

  const result = await showModal({
    title: "Import drawing archive",
    subtitle: fileName,
    body,
    wide: true,
    actions: [
      { label: "Cancel", value: "__cancel__", ghost: true },
      { label: "Import drawings", value: "import", primary: true },
    ],
  });
  return result === "import" ? { entries: [...ordered] } : null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
