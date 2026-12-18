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
  return [
    {
      id: state.calibration.id,
      name: t("calibration.defaultScale"),
      calibration: cloneCalibration(state.calibration),
    },
  ];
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
  return (
    activePageCalibration(project, pageId)?.calibration ?? pageStateOf(project, pageId)?.calibration
  );
}

function pointInCalibrationRegion(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const current = polygon[index];
    const prior = polygon[previous];
    const cross =
      (point.x - prior.x) * (current.y - prior.y) - (point.y - prior.y) * (current.x - prior.x);
    const onSegment =
      Math.abs(cross) < 1e-7 &&
      point.x >= Math.min(prior.x, current.x) - 1e-7 &&
      point.x <= Math.max(prior.x, current.x) + 1e-7 &&
      point.y >= Math.min(prior.y, current.y) - 1e-7 &&
      point.y <= Math.max(prior.y, current.y) + 1e-7;
    if (onSegment) return true;
    const intersects =
      current.y > point.y !== prior.y > point.y &&
      point.x < ((prior.x - current.x) * (point.y - current.y)) / (prior.y - current.y) + current.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function calibrationRegionArea(polygon: readonly Point[]): number {
  let twiceArea = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    twiceArea += current.x * next.y - next.x * current.y;
  }
  return Math.abs(twiceArea) / 2;
}

function crossProduct(a: Point, b: Point): number {
  return a.x * b.y - a.y * b.x;
}

/** Returns true only when the complete segment stays inside the polygon. */
function segmentInsideCalibrationRegion(
  start: Point,
  end: Point,
  polygon: readonly Point[],
): boolean {
  if (!pointInCalibrationRegion(start, polygon) || !pointInCalibrationRegion(end, polygon)) {
    return false;
  }
  const direction = { x: end.x - start.x, y: end.y - start.y };
  const cuts = [0, 1];
  for (let index = 0; index < polygon.length; index += 1) {
    const edgeStart = polygon[index];
    const edgeEnd = polygon[(index + 1) % polygon.length];
    const edge = { x: edgeEnd.x - edgeStart.x, y: edgeEnd.y - edgeStart.y };
    const offset = { x: edgeStart.x - start.x, y: edgeStart.y - start.y };
    const denominator = crossProduct(direction, edge);
    if (Math.abs(denominator) < 1e-9) continue;
    const along = crossProduct(offset, edge) / denominator;
    const across = crossProduct(offset, direction) / denominator;
    if (along > 1e-9 && along < 1 - 1e-9 && across >= -1e-9 && across <= 1 + 1e-9) {
      cuts.push(along);
    }
  }
  cuts.sort((left, right) => left - right);
  for (let index = 1; index < cuts.length; index += 1) {
    const middle = (cuts[index - 1] + cuts[index]) / 2;
    if (
      !pointInCalibrationRegion(
        { x: start.x + direction.x * middle, y: start.y + direction.y * middle },
        polygon,
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Chooses a regional scale only when the complete measurement geometry lies
 * inside that region. Geometry crossing a boundary falls back to the page scale.
 */
export function pageCalibrationForPoints(
  project: Project | null,
  pageId: PageId | null | undefined,
  points: readonly Point[],
  closed = false,
): PageCalibration | undefined {
  if (!points.length) return activePageCalibration(project, pageId);
  const entries = pageCalibrations(project, pageId);
  const regional = entries
    .filter((entry) => {
      const region = entry.region;
      if (!region || !points.every((point) => pointInCalibrationRegion(point, region))) {
        return false;
      }
      for (let index = 1; index < points.length; index += 1) {
        if (!segmentInsideCalibrationRegion(points[index - 1], points[index], region)) {
          return false;
        }
      }
      return (
        !closed ||
        points.length < 3 ||
        segmentInsideCalibrationRegion(points[points.length - 1], points[0], region)
      );
    })
    .sort(
      (left, right) => calibrationRegionArea(left.region!) - calibrationRegionArea(right.region!),
    );
  if (regional.length) return regional[0];
  const active = activePageCalibration(project, pageId);
  if (active && !active.region) return active;
  return entries.find((entry) => !entry.region);
}

/** Selects the smallest matching calibration region, otherwise the active page-wide scale. */
export function pageCalibrationAtPoint(
  project: Project | null,
  pageId: PageId | null | undefined,
  point: Point,
): PageCalibration | undefined {
  const entries = pageCalibrations(project, pageId);
  const regional = entries
    .filter((entry) => entry.region && pointInCalibrationRegion(point, entry.region))
    .sort(
      (left, right) => calibrationRegionArea(left.region!) - calibrationRegionArea(right.region!),
    );
  if (regional.length) return regional[0];
  const active = activePageCalibration(project, pageId);
  if (active && !active.region) return active;
  return entries.find((entry) => !entry.region);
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
    const selected = pageCalibrations(project, item.pageId).find(
      (entry) => entry.id === item.calibrationId,
    );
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
    const existing =
      state.calibrations ??
      (state.calibration
        ? [
            {
              id: state.calibration.id,
              name: t("calibration.defaultScale"),
              calibration: cloneCalibration(state.calibration),
            },
          ]
        : []);
    const match = existing.find((entry) => entry.id === cloned.id);
    const entry: PageCalibration = {
      id: cloned.id,
      name: match?.name ?? `Scale ${existing.length + 1}`,
      calibration: cloned,
      ...(match?.region ? { region: match.region.map((point) => ({ ...point })) } : {}),
    };
    state.calibrations = match
      ? existing.map((candidate) => (candidate.id === entry.id ? entry : candidate))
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
  if (!cleanName) throw new Error(t("calibration.nameRequired"));
  const current =
    state.calibrations ??
    (state.calibration
      ? [
          {
            id: state.calibration.id,
            name: t("calibration.defaultScale"),
            calibration: cloneCalibration(state.calibration),
          },
        ]
      : []);
  if (
    current.some(
      (entry) =>
        entry.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase() &&
        entry.id !== calibration.id,
    )
  ) {
    throw new Error(t("calibration.duplicateName"));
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

/** Assigns a named calibration to a closed page-space polygon. Null removes its region. */
export function setPageCalibrationRegion(
  project: Project,
  pageId: PageId,
  calibrationId: string,
  region: readonly Point[] | null,
): boolean {
  const state = ensurePageState(project, pageId);
  if (!state || state.scaleLocked) return false;
  const entries =
    state.calibrations ??
    (state.calibration
      ? [
          {
            id: state.calibration.id,
            name: t("calibration.defaultScale"),
            calibration: cloneCalibration(state.calibration),
          },
        ]
      : []);
  const target = entries.find((entry) => entry.id === calibrationId);
  if (!target) return false;
  if (region) {
    if (
      region.length < 3 ||
      region.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y)) ||
      calibrationRegionArea(region) <= 1e-6
    ) {
      return false;
    }
    target.region = region.map((point) => ({ ...point }));
  } else {
    delete target.region;
  }
  state.calibrations = entries.map(clonePageCalibration);
  return true;
}

export function setActivePageCalibration(
  project: Project,
  pageId: PageId,
  calibrationId: string,
): boolean {
  const state = ensurePageState(project, pageId);
  if (!state || state.scaleLocked) return false;
  const entry = state.calibrations?.find((candidate) => candidate.id === calibrationId);
  if (!entry) return false;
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
