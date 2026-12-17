import { describe, expect, it } from "vitest";
import { pageIdFor } from "./helpers/pages";
import { addAreaContour } from "../src/model/commands/editorItems";
import {
  areaCentroid,
  areaItemOutlines,
  areaSnapOutline,
  areaItemPerimeter,
  areaItemValue,
  areaOutline,
  areaPerimeter,
  areaShapeOf,
  areaValue,
  distanceToAreaShape,
  pointInAreaItem,
  pointInAreaShape,
  distanceToAreaItem,
  rectangleCorners,
} from "../src/model/area";
import type { MarkupItem, Point, Project } from "../src/model/types";

const RECT: Point[] = [
  { x: 10, y: 20 },
  { x: 110, y: 70 },
];

function areaItem(overrides: Partial<MarkupItem> = {}): MarkupItem {
  return {
    id: "area",
    pageId: pageIdFor(1),
    kind: "area",
    points: RECT,
    color: "#4cc9f0",
    strokeWidth: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("quick area geometry", () => {
  it("uses two opposite points for a rectangle", () => {
    expect(rectangleCorners(RECT)).toEqual([
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ]);
    expect(areaValue(RECT, "rectangle")).toBe(5000);
    expect(areaPerimeter(RECT, "rectangle")).toBe(300);
    expect(areaCentroid(RECT, "rectangle")).toEqual({ x: 60, y: 45 });
    expect(pointInAreaShape({ x: 60, y: 45 }, RECT, "rectangle")).toBe(true);
    expect(pointInAreaShape({ x: 0, y: 45 }, RECT, "rectangle")).toBe(false);
    expect(distanceToAreaShape({ x: 5, y: 45 }, RECT, "rectangle")).toBe(5);
    expect(areaOutline(RECT, "rectangle")).toHaveLength(4);
  });

  it("measures an ellipse from its bounding rectangle", () => {
    expect(areaValue(RECT, "ellipse")).toBeCloseTo((Math.PI * 100 * 50) / 4, 9);
    expect(areaPerimeter(RECT, "ellipse")).toBeGreaterThan(200);
    expect(areaCentroid(RECT, "ellipse")).toEqual({ x: 60, y: 45 });
    expect(pointInAreaShape({ x: 60, y: 45 }, RECT, "ellipse")).toBe(true);
    expect(pointInAreaShape({ x: 10, y: 20 }, RECT, "ellipse")).toBe(false);
    expect(distanceToAreaShape({ x: 60, y: 10 }, RECT, "ellipse")).toBeCloseTo(10, 0);
    expect(areaOutline(RECT, "ellipse").length).toBe(64);
  });

  it("keeps polygon behaviour when areaShape is missing", () => {
    const item = areaItem({
      areaShape: undefined,
      points: [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 70 },
        { x: 10, y: 70 },
      ],
    });
    expect(areaShapeOf(item)).toBe("polygon");
    expect(areaValue(item.points, areaShapeOf(item))).toBe(5000);
    expect(areaCentroid(item.points, "polygon")).toEqual({ x: 60, y: 45 });
  });

  it("reads rectangle and ellipse shapes from area items only", () => {
    expect(areaShapeOf(areaItem({ areaShape: "rectangle" }))).toBe("rectangle");
    expect(areaShapeOf(areaItem({ areaShape: "ellipse" }))).toBe("ellipse");
    expect(areaShapeOf(areaItem({ kind: "rect", points: RECT, areaShape: "ellipse" }))).toBe(
      "polygon",
    );
  });
  it("calculates net area and all boundary lengths for additive contours and holes", () => {
    const item = areaItem({
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
      areaContours: [
        {
          id: "hole-1",
          role: "hole",
          points: [
            { x: 40, y: 40 },
            { x: 60, y: 40 },
            { x: 60, y: 60 },
            { x: 40, y: 60 },
          ],
        },
        {
          id: "add-1",
          role: "add",
          points: [
            { x: 120, y: 120 },
            { x: 130, y: 120 },
            { x: 130, y: 130 },
            { x: 120, y: 130 },
          ],
        },
      ],
    });
    expect(areaItemValue(item)).toBe(9700);
    expect(areaItemPerimeter(item)).toBe(520);
    expect(areaItemOutlines(item)).toHaveLength(3);
    expect(areaSnapOutline(item)).toHaveLength(12);
    expect(pointInAreaItem({ x: 20, y: 20 }, item)).toBe(true);
    expect(pointInAreaItem({ x: 50, y: 50 }, item)).toBe(false);
    expect(pointInAreaItem({ x: 125, y: 125 }, item)).toBe(true);
    expect(distanceToAreaItem({ x: 50, y: 50 }, item)).toBe(10);
  });

  it("keeps legacy area geometry unchanged when no extra contours exist", () => {
    const item = areaItem({
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    });
    expect(areaItemValue(item)).toBe(10000);
    expect(areaItemPerimeter(item)).toBe(400);
  });
  it("supports additive islands inside holes", () => {
    const item = areaItem({
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
      areaContours: [
        {
          id: "hole",
          role: "hole",
          points: [
            { x: 40, y: 40 },
            { x: 60, y: 40 },
            { x: 60, y: 60 },
            { x: 40, y: 60 },
          ],
        },
        {
          id: "island",
          role: "add",
          points: [
            { x: 45, y: 45 },
            { x: 55, y: 45 },
            { x: 55, y: 55 },
            { x: 45, y: 55 },
          ],
        },
      ],
    });
    expect(areaItemValue(item)).toBe(9700);
    expect(pointInAreaItem({ x: 50, y: 50 }, item)).toBe(true);
    expect(pointInAreaItem({ x: 42, y: 42 }, item)).toBe(false);
  });

  it("does not count a shared edge twice in compound perimeter", () => {
    const item = areaItem({
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
      areaContours: [
        {
          id: "adjacent",
          role: "add",
          points: [
            { x: 100, y: 0 },
            { x: 150, y: 0 },
            { x: 150, y: 100 },
            { x: 100, y: 100 },
          ],
        },
      ],
    });
    expect(areaItemValue(item)).toBe(15000);
    expect(areaItemPerimeter(item)).toBe(500);
    expect(pointInAreaItem({ x: 125, y: 50 }, item)).toBe(true);
  });

  it("adds holes and disjoint regions to the existing measurement only", () => {
    const item = areaItem({
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    });
    const project = { layers: [{ id: "layer", items: [item] }] } as unknown as Project;
    expect(
      addAreaContour(project, item.id, "hole", [
        { x: 40, y: 40 },
        { x: 60, y: 40 },
        { x: 60, y: 60 },
        { x: 40, y: 60 },
      ]),
    ).toBe(true);
    expect(
      addAreaContour(project, item.id, "add", [
        { x: 120, y: 120 },
        { x: 130, y: 120 },
        { x: 130, y: 130 },
        { x: 120, y: 130 },
      ]),
    ).toBe(true);
    expect(
      addAreaContour(project, item.id, "add", [
        { x: 10, y: 10 },
        { x: 20, y: 10 },
        { x: 20, y: 20 },
        { x: 10, y: 20 },
      ]),
    ).toBe(false);
    expect(item.areaContours).toHaveLength(2);
    expect(areaItemValue(item)).toBe(9700);
  });
  it("rejects self-intersecting additional contours", () => {
    const item = areaItem({
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    });
    const project = { layers: [{ id: "layer", items: [item] }] } as unknown as Project;
    expect(
      addAreaContour(project, item.id, "add", [
        { x: 20, y: 20 },
        { x: 80, y: 80 },
        { x: 20, y: 80 },
        { x: 80, y: 20 },
        { x: 50, y: 100 },
      ]),
    ).toBe(false);
    expect(item.areaContours).toBeUndefined();
  });

  it("rejects contours that cross the existing measured boundary", () => {
    const item = areaItem({
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    });
    const project = { layers: [{ id: "layer", items: [item] }] } as unknown as Project;
    expect(
      addAreaContour(project, item.id, "add", [
        { x: 40, y: -10 },
        { x: 60, y: -10 },
        { x: 60, y: 110 },
        { x: 40, y: 110 },
      ]),
    ).toBe(false);
    expect(
      addAreaContour(project, item.id, "hole", [
        { x: -10, y: 40 },
        { x: 20, y: 40 },
        { x: 20, y: 60 },
        { x: -10, y: 60 },
      ]),
    ).toBe(false);
    expect(item.areaContours).toBeUndefined();
  });
});
