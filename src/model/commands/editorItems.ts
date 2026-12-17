import { findItem } from "../layers";
import { areaShapeOf, pointInAreaItem } from "../area";
import type { AreaContourRole } from "../areaTypes";
import type { Point, Project } from "../types";

/**
 * Small item edits made by the canvas double-click and depth flows that are not
 * general selection commands.
 *
 * Every function edits the project it is given and reports whether anything
 * changed. The caller keeps the one `store.mutate(...)` wrapper, so one action
 * stays one undo step. Pure model: no DOM, store or canvas import.
 */

function touch(item: { updatedAt: string }): void {
  item.updatedAt = new Date().toISOString();
}

/**
 * Inserts one vertex after `afterIndex`, which is the double-click "add a point
 * to this segment" action for lengths, areas and pen strokes.
 */
export function insertItemPoint(
  project: Project,
  itemId: string,
  afterIndex: number,
  point: Point,
  contourIndex = 0,
): boolean {
  const item = findItem(project, itemId)?.item;
  if (!item) return false;
  const contour =
    item.kind === "area" && contourIndex > 0 ? item.areaContours?.[contourIndex - 1] : undefined;
  const points = contour?.points ?? item.points;
  if (afterIndex < 0 || afterIndex >= points.length) return false;
  points.splice(afterIndex + 1, 0, { ...point });
  touch(item);
  return true;
}

/** Adds a closed contour to an existing polygon area without creating a second takeoff row. */
export function addAreaContour(
  project: Project,
  itemId: string,
  role: AreaContourRole,
  points: Point[],
): boolean {
  const item = findItem(project, itemId)?.item;
  if (
    !item ||
    item.kind !== "area" ||
    areaShapeOf(item) !== "polygon" ||
    points.length < 3 ||
    points.length > 500 ||
    (item.areaContours?.length ?? 0) >= 32
  ) return false;
  if (role === "hole" && !points.every((point) => pointInAreaItem(point, item))) return false;
  if (role === "add" && points.some((point) => pointInAreaItem(point, item))) return false;
  const existingIds = new Set((item.areaContours ?? []).map((contour) => contour.id));
  const base = "contour-" + Date.now().toString(36);
  let id = base;
  let suffix = 1;
  while (existingIds.has(id)) id = base + "-" + suffix++;
  item.areaContours = [
    ...(item.areaContours ?? []),
    { id, role, points: points.map((point) => ({ ...point })) },
  ];
  touch(item);
  return true;
}
/** Sets the depth that turns a volume measurement into cubic metres. */
export function setMeasurementVolumeDepth(
  project: Project,
  itemId: string,
  depth: number,
): boolean {
  const item = findItem(project, itemId)?.item;
  if (!item || item.kind !== "volume") return false;
  item.depth = Math.max(0.001, Math.min(1_000_000, depth));
  touch(item);
  return true;
}
