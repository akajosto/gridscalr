import { distance } from "./geometry";
import type {
  Calibration,
  LengthUnit,
  ManualCalibration,
  MarkupItem,
  PageId,
  Point,
  Project,
  PageCalibration,
  ReferenceCalibration,
  ScaleSnapshot,
} from "./types";
import { ensurePageState, pageStateOf } from "./pages";
import { makeId } from "./ids";
import { unitToMeters } from "./units";
import { t } from "../i18n";

/** One metre in PDF points at physical paper size (72 pt/in / 0.0254 m/in). */
export const MANUAL_SCALE_POINTS_PER_METER = 2834.645669;

// Kept as a re-export so existing callers keep one import path. New code uses
// `model/ids` directly.
export { makeId };

export function createCalibration(
  p1: Point,
  p2: Point,
  knownLength: number,
  unit: LengthUnit,
): ReferenceCalibration {
  const points = Math.max(distance(p1, p2), 1e-6);
  const meters = knownLength * unitToMeters(unit);
  const pointsPerMeter = points / Math.max(meters, 1e-9);
  return {
    id: makeId("cal"),
    source: "reference",
    p1: { ...p1 },
    p2: { ...p2 },
    knownLength,
    unit,
    pointsPerMeter,
    createdAt: new Date().toISOString(),
  };
}

export function isValidManualRatio(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export function manualPointsPerMeter(ratio: number): number {
  if (!isValidManualRatio(ratio)) throw new Error(t("calibration.manualRatioInvalid"));
  return MANUAL_SCALE_POINTS_PER_METER / ratio;
}

export function createManualCalibration(ratio: number): ManualCalibration {
  return {
    id: makeId("cal"),
    source: "manual",
    ratio,
    pointsPerMeter: manualPointsPerMeter(ratio),
    createdAt: new Date().toISOString(),
  };
}

export function isReferenceCalibration(cal: Calibration): cal is ReferenceCalibration {
  return cal.source !== "manual";
}

export function isManualCalibration(cal: Calibration): cal is ManualCalibration {
  return cal.source === "manual";
}

export function calibrationSourceUnit(cal: Calibration): LengthUnit {
  return isManualCalibration(cal) ? "m" : cal.unit;
}

export function calibrationScaleSnapshot(cal: Calibration): ScaleSnapshot {
  return {
    pointsPerMeter: cal.pointsPerMeter,
    sourceUnit: calibrationSourceUnit(cal),
  };
}

function clonePageCalibration(entry: PageCalibration): PageCalibration {
  return {
    ...entry,
    calibration: cloneCalibration(entry.calibration),
    ...(entry.region ? { region: entry.region.map((point) => ({ ...point })) } : {}),
  };
}

/** Named calibrations on a page, including a legacy single calibration if needed. */
export function pageCalibrations(
  project: Project | null,
  pageId: PageId | null | undefined,
): PageCalibration[] {
  const state = pageStateOf(project, pageId);
  if (!state) return [];
  if (state.calibrations?.length) return state.calibrations.map(clonePageCalibration);
  if (!state.calibration) return [];
  return [{ id: state.calibration.id, name: "Default scale", calibration: cloneCalibration(state.calibration) }];
}

export function activePageCalibration(
  project: Project | null,
  pageId: PageId | null | undefined,
): PageCalibration | undefined {
  const state = pageStateOf(project, pageId);
  if (!state) return undefined;
  const entries = pageCalibrations(project, pageId);
  return entries.find((entry) => entry.id === state.activeCalibrationId) ?? entries[0];
}

export function pageCalibration(
  project: Project | null,
  pageId: PageId | null | undefined,
): Calibration | undefined {
  return activePageCalibration(project, pageId)?.calibration ?? pageStateOf(project, pageId)?.calibration;
}

export function pageScaleLocked(
  project: Project | null,
  pageId: PageId | null | undefined,
): boolean {
  return pageStateOf(project, pageId)?.scaleLocked === true;
}

export function pageScale(
  project: Project | null,
  pageId: PageId | null | undefined,
): ScaleSnapshot | null {
  const cal = pageCalibration(project, pageId);
  if (!cal) return null;
  return calibrationScaleSnapshot(cal);
}

export function itemScale(item: MarkupItem, project: Project | null): ScaleSnapshot | null {
  // undefined means the item predates scale snapshots and follows the page;
  // null means it was explicitly created uncalibrated and should stay that way.
  if (item.scale === null) return null;
  if (item.scale) return item.scale;
  if (item.calibrationId) {
    const selected = pageCalibrations(project, item.pageId).find((entry) => entry.id === item.calibrationId);
    if (selected) return calibrationScaleSnapshot(selected.calibration);
  }
  return pageScale(project, item.pageId);
}

/** The drawing ratio (the N in 1:N) implied by a scale snapshot. */
export function scaleRatio(scale: ScaleSnapshot | null | undefined): number | null {
  if (!scale || !Number.isFinite(scale.pointsPerMeter) || scale.pointsPerMeter <= 0) return null;
  return MANUAL_SCALE_POINTS_PER_METER / scale.pointsPerMeter;
}

function cloneCalibration(calibration: Calibration): Calibration {
  if (isManualCalibration(calibration)) return { ...calibration };
  return {
    ...calibration,
    p1: { ...calibration.p1 },
    p2: { ...calibration.p2 },
  };
}

/** Sets a scale and returns the stable page IDs that were actually changed. */
export function setPageCalibration(
  project: Project,
  pageId: PageId,
  calibration: Calibration,
  options: { applyToAll?: boolean; updateMeasurements?: boolean },
): PageId[] {
  const targets = options.applyToAll ? project.pages.map((record) => record.id) : [pageId];
  const changed: PageId[] = [];

  for (const targetId of targets) {
    const state = ensurePageState(project, targetId);
    if (!state) continue;
    // A locked page keeps its current scale even when another page applies a
    // calibration to all pages.
    if (state.scaleLocked) continue;
    const cloned = cloneCalibration(calibration);
    const existing = state.calibrations ?? (state.calibration ? [{ id: state.calibration.id, name: "Default scale", calibration: cloneCalibration(state.calibration) }] : []);
    const match = existing.find((entry) => entry.id === cloned.id);
    const entry: PageCalibration = {
      id: cloned.id,
      name: match?.name ?? `Scale ${existing.length + 1}`,
      calibration: cloned,
      ...(match?.region ? { region: match.region.map((point) => ({ ...point })) } : {}),
    };
    state.calibrations = match
      ? existing.map((candidate) => candidate.id === entry.id ? entry : candidate)
      : [...existing, entry];
    state.activeCalibrationId = entry.id;
    state.calibration = cloneCalibration(cloned);
    changed.push(targetId);
  }

  if (options.updateMeasurements) {
    const scale = calibrationScaleSnapshot(calibration);
    for (const layer of project.layers) {
      if (layer.kind !== "measure") continue;
      for (const item of layer.items) {
        if (changed.includes(item.pageId)) {
          item.scale = { ...scale };
          item.calibrationId = calibration.id;
        }
      }
    }
  }

  return changed;
}

export function addNamedPageCalibration(
  project: Project,
  pageId: PageId,
  calibration: Calibration,
  name: string,
  region?: readonly Point[],
): PageCalibration | null {
  const state = ensurePageState(project, pageId);
  if (!state || state.scaleLocked) return null;
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) throw new Error("A calibration name is required.");
  const current = state.calibrations ?? (state.calibration ? [{ id: state.calibration.id, name: "Default scale", calibration: cloneCalibration(state.calibration) }] : []);
  if (current.some((entry) => entry.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase() && entry.id !== calibration.id)) {
    throw new Error("A calibration with that name already exists on this page.");
  }
  const entry: PageCalibration = {
    id: calibration.id,
    name: cleanName,
    calibration: cloneCalibration(calibration),
    ...(region && region.length >= 3 ? { region: region.map((point) => ({ ...point })) } : {}),
  };
  state.calibrations = [...current.filter((candidate) => candidate.id !== entry.id), entry];
  state.activeCalibrationId = entry.id;
  state.calibration = cloneCalibration(calibration);
  return clonePageCalibration(entry);
}

export function setActivePageCalibration(project: Project, pageId: PageId, calibrationId: string): boolean {
  const state = ensurePageState(project, pageId);
  const entry = state?.calibrations?.find((candidate) => candidate.id === calibrationId);
  if (!state || !entry) return false;
  state.activeCalibrationId = entry.id;
  state.calibration = cloneCalibration(entry.calibration);
  return true;
}

export function setPageScaleLocked(project: Project, pageId: PageId, locked: boolean): boolean {
  const state = pageStateOf(project, pageId);
  if (!state || !pageCalibration(project, pageId)) return false;
  if (locked) state.scaleLocked = true;
  else delete state.scaleLocked;
  return true;
}

/** Clears a page scale. Locked pages must be unlocked first. */
export function clearPageCalibration(project: Project, pageId: PageId): boolean {
  const state = pageStateOf(project, pageId);
  if (!state || state.scaleLocked) return false;
  delete state.calibration;
  delete state.calibrations;
  delete state.activeCalibrationId;
  delete state.scaleLocked;
  return true;
}
