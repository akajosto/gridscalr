import { createCalibration, pageCalibrations, pageScaleLocked } from "../model/calibration";
import { addNamedCalibration } from "../model/commands/calibration";
import { findItem } from "../model/layers";
import type { PageId, Point } from "../model/types";
import { store } from "../state/store";
import { calibrationDialog } from "../ui/dialogs";
import { toast } from "../ui/toast";
import { t } from "../i18n";
import { formatNumber } from "../model/units";

export interface CalibrationFlowHost {
  editingDisabled(): boolean;
  page(): number;
  pageId(): PageId | null;
  resetDraft(): void;
  drawInteraction(): void;
  drawAll(): void;
  scheduleRaster(): void;
}

/** Creates a named reference scale, optionally scoped to a selected polygon area. */
export async function runCalibrationFlow(
  p1: Point,
  p2: Point,
  host: CalibrationFlowHost,
): Promise<void> {
  if (host.editingDisabled()) return;
  const project = store.project;
  if (!project) return;
  const page = host.page();
  const pageId = host.pageId();
  if (!pageId) return;
  if (pageScaleLocked(project, pageId)) {
    host.resetDraft();
    toast(t("canvas.scaleLockedCalibrate"), "warning");
    host.drawInteraction();
    return;
  }

  const existingScales = pageCalibrations(project, pageId);
  const selectedItem = store.primarySelection
    ? findItem(project, store.primarySelection.itemId)?.item
    : undefined;
  const selectedRegionItemId =
    selectedItem?.pageId === pageId &&
    selectedItem.kind === "area" &&
    selectedItem.areaShape === "polygon" &&
    selectedItem.points.length >= 3 &&
    !selectedItem.areaContours?.length
      ? selectedItem.id
      : null;
  const selectedRegion =
    selectedRegionItemId && selectedItem
      ? selectedItem.points.map((point) => ({ ...point }))
      : undefined;
  const assignSelectedRegion =
    Boolean(selectedRegion) && existingScales.some((entry) => !entry.region);
  const allowApplyToAll =
    !assignSelectedRegion &&
    project.pages.every((record) => pageCalibrations(project, record.id).length === 0);
  const targetPageIds = allowApplyToAll ? project.pages.map((record) => record.id) : [pageId];
  const pagesAffected = project.layers.some(
    (layer) =>
      layer.kind === "measure" && layer.items.some((item) => targetPageIds.includes(item.pageId)),
  );
  const result = await calibrationDialog({
    defaultUnit: project.settings.lengthUnit,
    hasMeasurements: pagesAffected,
    pageCount: project.pages.length,
    currentPage: page,
    initialName:
      existingScales.length === 0
        ? t("calibration.defaultScale")
        : `Scale ${existingScales.length + 1}`,
    existingNames: existingScales.map((entry) => entry.name),
    allowApplyToAll,
    allowUpdateMeasurements: !assignSelectedRegion,
  });
  if (!result) {
    host.drawInteraction();
    return;
  }

  const calibration = createCalibration(p1, p2, result.knownLength, result.unit);
  let changed: PageId[] = [];
  store.mutate((project) => {
    const targets = result.applyToAll ? project.pages.map((record) => record.id) : [pageId];
    changed = addNamedCalibration(project, {
      pageId,
      pageIds: targets,
      calibration,
      name: result.name,
      region: assignSelectedRegion ? selectedRegion : undefined,
      regionItemId: assignSelectedRegion ? selectedRegionItemId : undefined,
      updateMeasurements: result.updateMeasurements,
    });
  }, "change");

  if (!changed.length) {
    toast(t("canvas.noUnlockedCalibration"), "warning");
    host.drawInteraction();
    return;
  }
  store.setTool("select");
  const lockedSkipped = result.applyToAll ? project.pages.length - changed.length : 0;
  toast(
    result.applyToAll
      ? t("canvas.scaleSetMany", {
          length: formatNumber(result.knownLength, 2),
          unit: result.unit,
          count: changed.length,
          locked: lockedSkipped > 0 ? t("canvas.lockedSkipped", { count: lockedSkipped }) : "",
        })
      : t("canvas.scaleSetSingle", {
          length: formatNumber(result.knownLength, 2),
          unit: result.unit,
        }),
    "success",
  );
  host.drawAll();
  host.scheduleRaster();
}
