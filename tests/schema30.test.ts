import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProjectWithReport, serializeProject } from "../src/io/projectFile";

const SCHEMA_29 = readFileSync(
  new URL("../fixtures/legacy/schema-29.gridscalr", import.meta.url),
  "utf8",
);
const SCHEMA_30 = readFileSync(
  new URL("../fixtures/legacy/schema-30.gridscalr", import.meta.url),
  "utf8",
);

function rawFixture(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}

describe("schema 29 → 30 migration", () => {
  it("preserves existing page calibrations and upgrades the project version", () => {
    const { project, report } = parseProjectWithReport(SCHEMA_29);
    expect(report.migratedFrom).toBe(29);
    expect(project.schemaVersion).toBe(31);
    expect(project.pages[0].state.calibration?.id).toBe("cal_fixture");
    expect(project.pages[0].state.calibrations).toBeUndefined();
  });

  it("drops named calibration fields injected into a pre-30 project and reports each loss", () => {
    const raw = rawFixture(SCHEMA_29);
    const pages = raw.pages as Array<Record<string, unknown>>;
    const state = pages[0].state as Record<string, unknown>;
    state.calibrations = [
      { id: "cal_future_a", name: "Future A" },
      { id: "cal_future_b", name: "Future B" },
    ];
    state.activeCalibrationId = "cal_future_b";
    const layers = raw.layers as Array<Record<string, unknown>>;
    const measureLayer = layers.find(
      (layer) => layer.kind === "measure" && Array.isArray(layer.items) && layer.items.length > 0,
    )!;
    const items = measureLayer.items as Array<Record<string, unknown>>;
    items[0].calibrationId = "cal_future_a";

    const { project, report } = parseProjectWithReport(JSON.stringify(raw));
    expect(project.pages[0].state.calibrations).toBeUndefined();
    expect(project.pages[0].state.activeCalibrationId).toBeUndefined();
    expect(
      project.layers.find((layer) => layer.kind === "measure" && layer.items.length > 0)!.items[0]
        .calibrationId,
    ).toBeUndefined();
    expect(report.dropped).toContainEqual({ code: "droppedPageCalibration", count: 2 });
    expect(report.dropped).toContainEqual({
      code: "droppedActivePageCalibration",
      count: 1,
    });
    expect(report.dropped).toContainEqual({ code: "droppedItemCalibrationId", count: 1 });
  });
});

describe("schema 30 round trip", () => {
  it("round-trips named page calibrations, active selection and measurement references", () => {
    const first = parseProjectWithReport(SCHEMA_30).project;
    const roundTrip = parseProjectWithReport(serializeProject(first)).project;
    expect(roundTrip.schemaVersion).toBe(31);
    expect(roundTrip.pages[0].state.calibrations).toEqual(first.pages[0].state.calibrations);
    expect(roundTrip.pages[0].state.activeCalibrationId).toBe("cal_schema30_overall");
    expect(
      roundTrip.layers.find((layer) => layer.kind === "measure" && layer.items.length > 0)!.items[0]
        .calibrationId,
    ).toBe("cal_schema30_overall");
  });
});
