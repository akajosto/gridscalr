import {
  distance,
  distanceToPolyline,
  expandRect,
  midpoint,
  pointInPolygon,
  polygonArea,
  polygonCentroid,
  polygonPerimeter,
} from "./geometry";
import type { AreaShape, MarkupItem, Point } from "./types";

const ELLIPSE_EDGE_SEGMENTS = 128;
const ELLIPSE_DRAW_SEGMENTS = 64;

export function areaShapeOf(item: MarkupItem): AreaShape {
  if (item.kind !== "area") return "polygon";
  return item.areaShape === "rectangle" || item.areaShape === "ellipse"
    ? item.areaShape
    : "polygon";
}

/** Clockwise corners for a rectangle described by two opposite points. */
export function rectangleCorners(points: Point[]): Point[] {
  if (points.length < 2) return points.map((point) => ({ ...point }));
  const rect = expandRect(points[0], points[1]);
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ];
}

export function ellipseOutline(points: Point[], segments = ELLIPSE_DRAW_SEGMENTS): Point[] {
  if (points.length < 2) return points.map((point) => ({ ...point }));
  const rect = expandRect(points[0], points[1]);
  const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const rx = rect.width / 2;
  const ry = rect.height / 2;
  const count = Math.max(16, Math.round(segments));
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return {
      x: center.x + Math.cos(angle) * rx,
      y: center.y + Math.sin(angle) * ry,
    };
  });
}

/** A closed outline suitable for rendering, hit testing and label containment. */
export function areaOutline(points: Point[], shape: AreaShape): Point[] {
  if (shape === "rectangle") return rectangleCorners(points);
  if (shape === "ellipse") return ellipseOutline(points);
  return points.map((point) => ({ ...point }));
}

export function areaValue(points: Point[], shape: AreaShape): number {
  if (shape === "rectangle") {
    if (points.length < 2) return 0;
    const rect = expandRect(points[0], points[1]);
    return rect.width * rect.height;
  }
  if (shape === "ellipse") {
    if (points.length < 2) return 0;
    const rect = expandRect(points[0], points[1]);
    return (Math.PI * rect.width * rect.height) / 4;
  }
  return polygonArea(points);
}

export function areaPerimeter(points: Point[], shape: AreaShape): number {
  if (shape === "rectangle") {
    if (points.length < 2) return 0;
    const rect = expandRect(points[0], points[1]);
    return 2 * (rect.width + rect.height);
  }
  if (shape === "ellipse") {
    if (points.length < 2) return 0;
    const rect = expandRect(points[0], points[1]);
    const a = rect.width / 2;
    const b = rect.height / 2;
    // Ramanujan's second approximation, accurate for the eccentricity range
    // found on architectural drawings.
    return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
  }
  return polygonPerimeter(points);
}

export function areaCentroid(points: Point[], shape: AreaShape): Point {
  if (shape === "rectangle" || shape === "ellipse") {
    if (points.length < 2) return points[0] ? { ...points[0] } : { x: 0, y: 0 };
    const rect = expandRect(points[0], points[1]);
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }
  return polygonCentroid(points);
}

export function pointInAreaShape(point: Point, points: Point[], shape: AreaShape): boolean {
  if (shape === "rectangle") {
    if (points.length < 2) return false;
    const rect = expandRect(points[0], points[1]);
    return (
      point.x >= rect.x &&
      point.x <= rect.x + rect.width &&
      point.y >= rect.y &&
      point.y <= rect.y + rect.height
    );
  }
  if (shape === "ellipse") {
    if (points.length < 2) return false;
    const rect = expandRect(points[0], points[1]);
    const rx = rect.width / 2;
    const ry = rect.height / 2;
    const center = midpoint(points[0], points[1]);
    if (rx <= 1e-9 || ry <= 1e-9) return distance(point, center) <= 1e-9;
    const nx = (point.x - center.x) / rx;
    const ny = (point.y - center.y) / ry;
    return nx * nx + ny * ny <= 1;
  }
  return pointInPolygon(point, points);
}

export function distanceToAreaShape(point: Point, points: Point[], shape: AreaShape): number {
  if (shape === "rectangle") {
    return points.length < 2
      ? points[0]
        ? distance(point, points[0])
        : Infinity
      : distanceToPolyline(point, rectangleCorners(points), true);
  }
  if (shape === "ellipse") {
    return points.length < 2
      ? points[0]
        ? distance(point, points[0])
        : Infinity
      : distanceToPolyline(point, ellipseOutline(points, ELLIPSE_EDGE_SEGMENTS), true);
  }
  return distanceToPolyline(point, points, true);
}

/** Corners/outline points used by snap and vector export. */
export function areaSnapOutline(item: MarkupItem): Point[] {
  if (item.kind !== "area") return item.points;
  if (areaShapeOf(item) !== "polygon") return areaOutline(item.points, areaShapeOf(item));
  return areaContoursOf(item).flatMap((contour) => contour.points);
}

/** Primary legacy boundary plus the additional contours of a compound area. */
export function areaContoursOf(item: MarkupItem): Array<{
  id: string;
  role: "add" | "hole";
  points: Point[];
}> {
  if (item.kind !== "area" || areaShapeOf(item) !== "polygon") {
    return [{ id: "primary", role: "add", points: item.points }];
  }
  return [
    { id: "primary", role: "add" as const, points: item.points },
    ...(item.areaContours ?? []).map((contour) => ({
      id: contour.id,
      role: contour.role,
      points: contour.points,
    })),
  ];
}

/** Net polygon area in drawing-coordinate square points; hole areas are deducted. */
export function areaItemValue(item: MarkupItem): number {
  const shape = areaShapeOf(item);
  if (shape !== "polygon") return areaValue(item.points, shape);
  const signed = areaContoursOf(item).reduce(
    (total, contour) => total + (contour.role === "hole" ? -1 : 1) * polygonArea(contour.points),
    0,
  );
  return Math.max(0, signed);
}

/** Sum of every measured boundary, including the edges around internal holes. */
export function areaItemPerimeter(item: MarkupItem): number {
  const shape = areaShapeOf(item);
  if (shape !== "polygon") return areaPerimeter(item.points, shape);
  const contours = areaContoursOf(item);
  const total = contours.reduce((sum, contour) => sum + polygonPerimeter(contour.points), 0);
  let shared = 0;
  const additive = contours.filter((contour) => contour.role === "add");
  for (let i = 0; i < additive.length; i += 1) {
    for (let j = i + 1; j < additive.length; j += 1) {
      shared += sharedBoundaryLength(additive[i].points, additive[j].points);
    }
  }
  return Math.max(0, total - shared * 2);
}

function sharedBoundaryLength(first: Point[], second: Point[]): number {
  let total = 0;
  for (let i = 0; i < first.length; i += 1) {
    const a = first[i];
    const b = first[(i + 1) % first.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length <= 1e-9) continue;
    for (let j = 0; j < second.length; j += 1) {
      const c = second[j];
      const d = second[(j + 1) % second.length];
      const crossC = dx * (c.y - a.y) - dy * (c.x - a.x);
      const crossD = dx * (d.y - a.y) - dy * (d.x - a.x);
      if (Math.abs(crossC) > 1e-7 * length || Math.abs(crossD) > 1e-7 * length) continue;
      const projectC = ((c.x - a.x) * dx + (c.y - a.y) * dy) / length;
      const projectD = ((d.x - a.x) * dx + (d.y - a.y) * dy) / length;
      const overlap =
        Math.min(length, Math.max(projectC, projectD)) - Math.max(0, Math.min(projectC, projectD));
      if (overlap > 1e-7) total += overlap;
    }
  }
  return total;
}

/** The last containing contour determines whether a point is in the measured compound area. */
export function pointInAreaItem(point: Point, item: MarkupItem): boolean {
  const shape = areaShapeOf(item);
  if (shape !== "polygon") return pointInAreaShape(point, item.points, shape);
  let containingRole: "add" | "hole" | null = null;
  for (const contour of areaContoursOf(item)) {
    if (pointInPolygon(point, contour.points)) containingRole = contour.role;
  }
  return containingRole === "add";
}

/** Closest distance to any outer, additive or hole boundary. */
export function distanceToAreaItem(point: Point, item: MarkupItem): number {
  const shape = areaShapeOf(item);
  if (shape !== "polygon") return distanceToAreaShape(point, item.points, shape);
  return Math.min(
    ...areaContoursOf(item).map((contour) => distanceToPolyline(point, contour.points, true)),
  );
}

/** Closed contours used by drawing, export, node editing and snapping. */
export function areaItemOutlines(item: MarkupItem): Array<{
  id: string;
  role: "add" | "hole";
  points: Point[];
}> {
  return areaContoursOf(item).map((contour) => ({
    ...contour,
    points: contour.points.map((point) => ({ ...point })),
  }));
}
