import { describe, expect, it } from "vitest";
import {
  clearPageCalibration,
  addNamedPageCalibration,
  activePageCalibration,
  createCalibration,
  createManualCalibration,
  pageCalibrations,
  pageCalibrationAtPoint,
  pageCalibrationForPoints,
  setActivePageCalibration,
  setPageCalibrationRegion,
  itemScale,
  MANUAL_SCALE_POINTS_PER_METER,
  manualPointsPerMeter,
  pageCalibration,
  pageScale,
  pageScaleLocked,
  scaleRatio,
  setPageCalibration,
  setPageScaleLocked,
} from "../src/model/calibration";
import { createProject, defaultDocument } from "../src/model/layers";
import type { MarkupItem } from "../src/model/types";
import { addNamedCalibration } from "../src/model/commands/calibration";
import { pageIdFor, withTestPageIds } from "./helpers/pages";
import { parseProject, serializeProject } from "../src/io/projectFile";

function makeProject(pageCount = 3) {
  return withTestPageIds(createProject(defaultDocument("Plan.pdf", pageCount)));
}

function makeMeasurement(page: number): MarkupItem {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id: `item_${page}`,
    pageId: pageIdFor(page),
    kind: "length",
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    color: "#4cc9f0",
    strokeWidth: 2,
    createdAt: now,
    updatedAt: now,
  };
}

describe("calibration", () => {
  it("does not switch the active calibration while the page scale is locked", () => {
    const project = makeProject(1);
    const pageId = pageIdFor(1);
    const first = createManualCalibration(100);
    const second = createManualCalibration(50);
    addNamedPageCalibration(project, pageId, first, "Overall");
    addNamedPageCalibration(project, pageId, second, "Detail");
    setPageScaleLocked(project, pageId, true);

    expect(setActivePageCalibration(project, pageId, first.id)).toBe(false);
    expect(activePageCalibration(project, pageId)?.id).toBe(second.id);
  });

  it("selects a local calibration region for measurements and falls back to the page scale", () => {
    const project = makeProject(1);
    const pageId = pageIdFor(1);
    const pageWide = createManualCalibration(100);
    const local = createManualCalibration(50);
    addNamedPageCalibration(project, pageId, pageWide, "Overall");
    addNamedPageCalibration(project, pageId, local, "Detail", [
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      { x: 300, y: 300 },
      { x: 100, y: 300 },
    ]);
    expect(pageCalibrationAtPoint(project, pageId, { x: 200, y: 200 })?.id).toBe(local.id);
    expect(pageCalibrationAtPoint(project, pageId, { x: 500, y: 500 })?.id).toBe(pageWide.id);
  });

  it("appends a second reference calibration and preserves both after save and reopen", () => {
    const project = makeProject(1);
    const pageId = pageIdFor(1);
    const first = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, "m");
    const second = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m");

    setPageCalibration(project, pageId, first, {});
    setPageCalibration(project, pageId, second, {});

    const entries = pageCalibrations(project, pageId);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.calibration.id)).toEqual([first.id, second.id]);
    expect(activePageCalibration(project, pageId)?.id).toBe(second.id);

    const reopened = parseProject(serializeProject(project));
    expect(pageCalibrations(reopened, pageId).map((entry) => entry.calibration.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(activePageCalibration(reopened, pageId)?.id).toBe(second.id);
  });

  it("keeps multiple named calibrations on one page and switches the active scale", () => {
    const project = makeProject(1);
    const first = createManualCalibration(100);
    const second = createManualCalibration(50);
    addNamedPageCalibration(project, pageIdFor(1), first, "Architectural");
    addNamedPageCalibration(project, pageIdFor(1), second, "Structural");
    expect(pageCalibrations(project, pageIdFor(1)).map((entry) => entry.name)).toEqual([
      "Architectural",
      "Structural",
    ]);
    expect(activePageCalibration(project, pageIdFor(1))?.id).toBe(second.id);
    expect(setActivePageCalibration(project, pageIdFor(1), first.id)).toBe(true);
    expect(pageCalibration(project, pageIdFor(1))?.id).toBe(first.id);
  });

  it("keeps a measurement bound to its named calibration when the active scale changes", () => {
    const project = makeProject(1);
    const measureLayer = project.layers.find((layer) => layer.kind === "measure")!;
    const first = createManualCalibration(100);
    const second = createManualCalibration(50);
    addNamedPageCalibration(project, pageIdFor(1), first, "Architectural");
    addNamedPageCalibration(project, pageIdFor(1), second, "Structural");
    const item = makeMeasurement(1);
    item.calibrationId = first.id;
    measureLayer.items.push(item);
    setActivePageCalibration(project, pageIdFor(1), second.id);
    expect(itemScale(item, project)?.pointsPerMeter).toBe(first.pointsPerMeter);
    expect(pageScale(project, pageIdFor(1))?.pointsPerMeter).toBe(second.pointsPerMeter);
  });

  it("rejects duplicate calibration names on the same page", () => {
    const project = makeProject(1);
    addNamedPageCalibration(project, pageIdFor(1), createManualCalibration(100), "Main");
    expect(() =>
      addNamedPageCalibration(project, pageIdFor(1), createManualCalibration(50), "main"),
    ).toThrow(/already exists/);
    expect(pageCalibrations(project, pageIdFor(1))).toHaveLength(1);
  });

  it("selects a regional scale inside its polygon and falls back to the page-wide scale", () => {
    const project = makeProject(1);
    const pageId = pageIdFor(1);
    const overall = createManualCalibration(100);
    const detail = createManualCalibration(20);
    addNamedPageCalibration(project, pageId, overall, "Overall");
    addNamedPageCalibration(project, pageId, detail, "Detail");
    const region = [
      { x: 10, y: 10 },
      { x: 90, y: 10 },
      { x: 90, y: 90 },
      { x: 10, y: 90 },
    ];

    expect(setPageCalibrationRegion(project, pageId, detail.id, region)).toBe(true);
    expect(pageCalibrationAtPoint(project, pageId, { x: 50, y: 50 })?.id).toBe(detail.id);
    expect(pageCalibrationAtPoint(project, pageId, { x: 5, y: 5 })?.id).toBe(overall.id);

    const reopened = parseProject(serializeProject(project));
    expect(pageCalibrationAtPoint(reopened, pageId, { x: 50, y: 50 })?.id).toBe(detail.id);
    expect(pageCalibrationAtPoint(reopened, pageId, { x: 5, y: 5 })?.id).toBe(overall.id);
  });

  it("uses a regional scale only when the complete measured path stays inside it", () => {
    const project = makeProject(1);
    const pageId = pageIdFor(1);
    const overall = createManualCalibration(100);
    const detail = createManualCalibration(20);
    addNamedPageCalibration(project, pageId, overall, "Overall");
    addNamedPageCalibration(project, pageId, detail, "Detail");
    setPageCalibrationRegion(project, pageId, detail.id, [
      { x: 10, y: 10 },
      { x: 90, y: 10 },
      { x: 90, y: 90 },
      { x: 10, y: 90 },
    ]);

    expect(
      pageCalibrationForPoints(project, pageId, [
        { x: 20, y: 20 },
        { x: 80, y: 80 },
      ])?.id,
    ).toBe(detail.id);
    expect(
      pageCalibrationForPoints(project, pageId, [
        { x: 20, y: 20 },
        { x: 110, y: 20 },
      ])?.id,
    ).toBe(overall.id);
  });

  it(
    "adds a regional scale without changing prior quantities and excludes its helper polygon",
    () => {
      const project = makeProject(1);
      const pageId = pageIdFor(1);
      const measureLayer = project.layers.find((layer) => layer.kind === "measure")!;
      const existing = makeMeasurement(1);
      existing.scale = { pointsPerMeter: 28.34645669, sourceUnit: "m" };
      const helper: MarkupItem = {
        ...makeMeasurement(1),
        id: "scale_region_helper",
        kind: "area",
        areaShape: "polygon",
        points: [
          { x: 10, y: 10 },
          { x: 90, y: 10 },
          { x: 90, y: 90 },
          { x: 10, y: 90 },
        ],
      };
      measureLayer.items.push(existing, helper);
      const detail = createCalibration({ x: 20, y: 20 }, { x: 80, y: 20 }, 2, "m");
      const changed = addNamedCalibration(project, {
        pageId,
        pageIds: [pageId],
        calibration: detail,
        name: "Detail",
        region: helper.points,
        regionItemId: helper.id,
        updateMeasurements: false,
      });

      expect(changed).toEqual([pageId]);
      expect(helper.excludedFromTakeoff).toBe(true);
      expect(existing.scale).toEqual({ pointsPerMeter: 28.34645669, sourceUnit: "m" });
      expect(existing.calibrationId).toBeUndefined();
    },
  );

  it("creates a scale from a known length", () => {
    const calibration = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, "m");
    expect(calibration.pointsPerMeter).toBe(10);
    expect(calibration.knownLength).toBe(10);
    expect(calibration.unit).toBe("m");
    expect(calibration.id).toMatch(/^cal_/);
  });

  it("returns null scales for uncalibrated pages", () => {
    const project = makeProject();
    expect(pageCalibration(project, pageIdFor(1))).toBeUndefined();
    expect(pageScale(project, pageIdFor(1))).toBeNull();
  });

  it("applies a calibration to all pages and can update measurements", () => {
    const project = makeProject(3);
    const measureLayer = project.layers.find((layer) => layer.kind === "measure")!;
    const item = makeMeasurement(2);
    measureLayer.items.push(item);
    const calibration = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m");

    setPageCalibration(project, pageIdFor(2), calibration, {
      applyToAll: true,
      updateMeasurements: true,
    });

    expect(pageCalibration(project, pageIdFor(1))?.pointsPerMeter).toBe(20);
    expect(pageCalibration(project, pageIdFor(2))?.pointsPerMeter).toBe(20);
    expect(pageCalibration(project, pageIdFor(3))?.pointsPerMeter).toBe(20);
    expect(item.scale).toEqual({ pointsPerMeter: 20, sourceUnit: "m" });
    expect(pageScale(project, pageIdFor(3))).toEqual({ pointsPerMeter: 20, sourceUnit: "m" });
  });

  it("keeps existing measurement snapshots unless updating is requested", () => {
    const project = makeProject(1);
    const measureLayer = project.layers.find((layer) => layer.kind === "measure")!;
    const item = makeMeasurement(1);
    item.scale = { pointsPerMeter: 4, sourceUnit: "m" };
    measureLayer.items.push(item);
    const calibration = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m");

    setPageCalibration(project, pageIdFor(1), calibration, {
      updateMeasurements: false,
    });

    expect(item.scale).toEqual({ pointsPerMeter: 4, sourceUnit: "m" });
    expect(itemScale(item, project)).toEqual({ pointsPerMeter: 4, sourceUnit: "m" });
  });

  it("falls back to the page scale when an item predates scale snapshots", () => {
    const project = makeProject(1);
    const item = makeMeasurement(1);
    const calibration = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m");
    setPageCalibration(project, pageIdFor(1), calibration, {});

    expect(item.scale).toBeUndefined();
    expect(itemScale(item, project)).toEqual({ pointsPerMeter: 20, sourceUnit: "m" });
  });

  it("keeps an explicitly uncalibrated measurement uncalibrated until updating", () => {
    const project = makeProject(1);
    const measureLayer = project.layers.find((layer) => layer.kind === "measure")!;
    const item = makeMeasurement(1);
    item.scale = null;
    measureLayer.items.push(item);
    setPageCalibration(
      project,
      pageIdFor(1),
      createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m"),
      {
        updateMeasurements: false,
      },
    );
    expect(itemScale(item, project)).toBeNull();

    setPageCalibration(
      project,
      pageIdFor(1),
      createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, "m"),
      {
        updateMeasurements: true,
      },
    );
    expect(item.scale).toEqual({ pointsPerMeter: 10, sourceUnit: "m" });
  });

  it("clears calibration without deleting measurements", () => {
    const project = makeProject(1);
    const measureLayer = project.layers.find((layer) => layer.kind === "measure")!;
    const item = makeMeasurement(1);
    measureLayer.items.push(item);
    setPageCalibration(
      project,
      pageIdFor(1),
      createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m"),
      {},
    );

    clearPageCalibration(project, pageIdFor(1));

    expect(pageCalibration(project, pageIdFor(1))).toBeUndefined();
    expect(measureLayer.items).toHaveLength(1);
    expect(itemScale(item, project)).toBeNull();
  });

  it("creates a manual 1:N scale from the physical page size", () => {
    const calibration = createManualCalibration(100);
    expect(calibration.source).toBe("manual");
    expect(calibration.ratio).toBe(100);
    expect(calibration.pointsPerMeter).toBeCloseTo(MANUAL_SCALE_POINTS_PER_METER / 100, 9);
    expect(manualPointsPerMeter(200)).toBeCloseTo(MANUAL_SCALE_POINTS_PER_METER / 200, 9);

    const project = makeProject(1);
    setPageCalibration(project, pageIdFor(1), calibration, {});
    expect(pageScale(project, pageIdFor(1))).toEqual({
      pointsPerMeter: calibration.pointsPerMeter,
      sourceUnit: "m",
    });
  });

  it("locks a page scale and prevents calibration changes until unlocked", () => {
    const project = makeProject(1);
    const reference = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m");
    setPageCalibration(project, pageIdFor(1), reference, {});
    expect(setPageScaleLocked(project, pageIdFor(1), true)).toBe(true);
    expect(pageScaleLocked(project, pageIdFor(1))).toBe(true);

    const changed = setPageCalibration(project, pageIdFor(1), createManualCalibration(50), {});
    expect(changed).toEqual([]);
    expect(pageCalibration(project, pageIdFor(1))?.pointsPerMeter).toBe(20);
    expect(clearPageCalibration(project, pageIdFor(1))).toBe(false);
    expect(pageCalibration(project, pageIdFor(1))?.pointsPerMeter).toBe(20);

    expect(setPageScaleLocked(project, pageIdFor(1), false)).toBe(true);
    expect(pageScaleLocked(project, pageIdFor(1))).toBe(false);
    expect(clearPageCalibration(project, pageIdFor(1))).toBe(true);
    expect(pageCalibration(project, pageIdFor(1))).toBeUndefined();
  });

  it("skips locked pages when applying a scale to all pages", () => {
    const project = makeProject(3);
    const measureLayer = project.layers.find((layer) => layer.kind === "measure")!;
    const first = makeMeasurement(1);
    const third = makeMeasurement(3);
    measureLayer.items.push(first, third);
    const reference = createCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, "m");
    setPageCalibration(project, pageIdFor(1), reference, { applyToAll: true });
    setPageScaleLocked(project, pageIdFor(3), true);

    const manual = createManualCalibration(100);
    const changed = setPageCalibration(project, pageIdFor(1), manual, {
      applyToAll: true,
      updateMeasurements: true,
    });

    expect(changed).toEqual([pageIdFor(1), pageIdFor(2)]);
    expect(pageCalibration(project, pageIdFor(1))?.pointsPerMeter).toBeCloseTo(
      manualPointsPerMeter(100),
      9,
    );
    expect(pageCalibration(project, pageIdFor(2))?.pointsPerMeter).toBeCloseTo(
      manualPointsPerMeter(100),
      9,
    );
    expect(pageCalibration(project, pageIdFor(3))?.pointsPerMeter).toBe(20);
    expect(pageScaleLocked(project, pageIdFor(3))).toBe(true);
    expect(first.scale).toEqual({
      pointsPerMeter: manualPointsPerMeter(100),
      sourceUnit: "m",
    });
    expect(third.scale).toBeUndefined();
    expect(itemScale(third, project)?.pointsPerMeter).toBe(20);
  });

  it("derives the 1:N ratio from a scale snapshot", () => {
    expect(
      scaleRatio({
        pointsPerMeter: manualPointsPerMeter(100),
        sourceUnit: "mm",
      }),
    ).toBeCloseTo(100, 6);
    expect(scaleRatio(null)).toBeNull();
    expect(scaleRatio({ pointsPerMeter: 0, sourceUnit: "mm" })).toBeNull();
  });
});
