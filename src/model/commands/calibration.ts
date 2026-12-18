import {
  addNamedPageCalibration,
  calibrationScaleSnapshot,
  createCalibration,
} from "../calibration";
import { findItem } from "../layers";
import type { PageId, Project, Point } from "../types";

export interface AddNamedCalibrationOptions {
  pageId: PageId;
  pageIds: readonly PageId[];
  calibration: ReturnType<typeof createCalibration>;
  name: string;
  region?: readonly Point[];
  regionItemId?: string | null;
  updateMeasurements: boolean;
}

/** Adds a named scale and applies any associated region and measurement rebinding atomically. */
export function addNamedCalibration(
  project: Project,
  options: AddNamedCalibrationOptions,
): PageId[] {
  const changed: PageId[] = [];
  for (const targetId of options.pageIds) {
    if (
      addNamedPageCalibration(
        project,
        targetId,
        options.calibration,
        options.name,
        targetId === options.pageId ? options.region : undefined,
      )
    ) {
      changed.push(targetId);
    }
  }

  if (options.region && options.regionItemId && changed.includes(options.pageId)) {
    const sourceArea = findItem(project, options.regionItemId);
    if (sourceArea?.item.kind === "area") sourceArea.item.excludedFromTakeoff = true;
  }

  if (options.updateMeasurements) {
    const snapshot = calibrationScaleSnapshot(options.calibration);
    for (const layer of project.layers) {
      if (layer.kind !== "measure") continue;
      for (const item of layer.items) {
        if (!changed.includes(item.pageId)) continue;
        item.scale = { ...snapshot };
        item.calibrationId = options.calibration.id;
      }
    }
  }
  return changed;
}
