import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProjectWithReport, serializeProject } from "../src/io/projectFile";

const SCHEMA_30 = readFileSync(
  new URL("../fixtures/legacy/schema-30.gridscalr", import.meta.url),
  "utf8",
);

function rawFixture(): Record<string, unknown> {
  return JSON.parse(SCHEMA_30) as Record<string, unknown>;
}

function firstArea(raw: Record<string, unknown>): Record<string, unknown> {
  for (const layer of raw.layers as Array<Record<string, unknown>>) {
    const items = layer.items as Array<Record<string, unknown>>;
    const area = items.find((item) => item.kind === "area");
    if (area) return area;
  }
  throw new Error("schema 30 fixture has no area measurement");
}

describe("schema 30 → 31 migration", () => {
  it("drops compound contours injected into pre-31 data and reports the loss", () => {
    const raw = rawFixture();
    firstArea(raw).areaContours = [
      {
        id: "future-hole",
        role: "hole",
        points: [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
          { x: 2, y: 2 },
        ],
      },
      {
        id: "future-region",
        role: "add",
        points: [
          { x: 3, y: 3 },
          { x: 4, y: 3 },
          { x: 4, y: 4 },
        ],
      },
    ];
    const { project, report } = parseProjectWithReport(JSON.stringify(raw));
    const area = project.layers
      .flatMap((layer) => layer.items)
      .find((item) => item.kind === "area");
    expect(project.schemaVersion).toBe(32);
    expect(area?.areaContours).toBeUndefined();
    expect(report.dropped).toContainEqual({ code: "droppedItemAreaContour", count: 2 });
  });

  it("round-trips compound contours in schema 31", () => {
    const project = parseProjectWithReport(SCHEMA_30).project;
    const area = project.layers
      .flatMap((layer) => layer.items)
      .find((item) => item.kind === "area");
    if (!area || area.kind !== "area") throw new Error("schema 30 fixture has no area measurement");
    area.areaShape = "polygon";
    area.areaContours = [
      {
        id: "schema31-hole",
        role: "hole",
        points: [
          { x: 10, y: 10 },
          { x: 20, y: 10 },
          { x: 20, y: 20 },
          { x: 10, y: 20 },
        ],
      },
    ];
    const roundTrip = parseProjectWithReport(serializeProject(project)).project;
    const restored = roundTrip.layers
      .flatMap((layer) => layer.items)
      .find((item) => item.id === area.id);
    expect(roundTrip.schemaVersion).toBe(32);
    expect(restored?.kind === "area" ? restored.areaContours : undefined).toEqual(
      area.areaContours,
    );
  });
});
