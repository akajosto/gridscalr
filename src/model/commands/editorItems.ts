import { findItem } from "../layers";
import { areaContoursOf, areaShapeOf, pointInAreaItem } from "../area";
import { pointInPolygon, polygonArea } from "../geometry";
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

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsProperlyIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);
  return abC * abD < -1e-9 && cdA * cdB < -1e-9;
}

function contoursProperlyIntersect(first: Point[], second: Point[]): boolean {
  for (let i = 0; i < first.length; i += 1) {
    const a = first[i];
    const b = first[(i + 1) % first.length];
    for (let j = 0; j < second.length; j += 1) {
      if (segmentsProperlyIntersect(a, b, second[j], second[(j + 1) % second.length])) {
        return true;
      }
    }
  }
  return false;
}

function contourSelfIntersects(points: Point[]): boolean {
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    for (let j = i + 1; j < points.length; j += 1) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;
      if (segmentsProperlyIntersect(a, b, points[j], points[(j + 1) % points.length])) {
        return true;
      }
    }
  }
  return false;
}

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
  )
    return false;
  if (polygonArea(points) <= 1e-7 || contourSelfIntersects(points)) return false;
  const existing = areaContoursOf(item);
  if (existing.some((contour) => contoursProperlyIntersect(contour.points, points))) return false;
  if (role === "hole") {
    if (!points.every((point) => pointInAreaItem(point, item))) return false;
    if (
      existing.some(
        (contour) =>
          contour.points.some(
            (point) =>
              pointInPolygon(point, points) &&
              (contour.role === "hole" || pointInAreaItem(point, item)),
          ),
      )
    )
      return false;
  } else {
    if (points.some((point) => pointInAreaItem(point, item))) return false;
    if (
      existing.some(
        (contour) =>
          contour.role === "add" &&
          contour.points.some(
            (point) => pointInPolygon(point, points) && pointInAreaItem(point, item),
          ),
      )
    )
      return false;
  }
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
