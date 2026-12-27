import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { pageIdFor, withTestPageIds } from "./helpers/pages";
import { createManualCalibration } from "../src/model/calibration";
import { addItem, createProject, defaultDocument, layersForKind } from "../src/model/layers";
import { calculateProjectBoqTotals } from "../src/model/elementQuantities";
import { parseProject, serializeProject } from "../src/io/projectFile";
import type { MarkupItem, Project } from "../src/model/types";
import { buildQuantityReport } from "../src/report/reportModel";
import { exportQuantityWorkbook } from "../src/report/xlsx";
import { setLanguagePreference } from "../src/i18n";

const NOW = "2026-01-01T00:00:00.000Z";
const GENERATED = "2026-10-22T12:00:00.000Z";

function makeProject(): Project {
  const project = withTestPageIds(createProject(defaultDocument("Plan.pdf", 2)));
  project.name = "Example project";
  project.documents[0].sha256 = "abc123";
  project.settings.lengthUnit = "m";
  project.settings.areaUnit = "m2";
  project.pages[0].state = {
    name: "Ground floor",
    building: "House A",
    floor: "Level 1",
    calibration: createManualCalibration(100),
  };
  return project;
}

function add(project: Project, kind: "length" | "area" | "count", extra: Partial<MarkupItem> = {}) {
  const item: MarkupItem = {
    id: `item_${Math.random().toString(36).slice(2)}`,
    pageId: pageIdFor(1),
    kind,
    points:
      kind === "count"
        ? [{ x: 40, y: 40 }]
        : [
            { x: 10, y: 10 },
            { x: 110, y: 10 },
            { x: 110, y: 110 },
            { x: 10, y: 110 },
          ],
    color: "#4cc9f0",
    strokeWidth: 2,
    label: `${kind} label`,
    scale: kind === "count" ? null : { pointsPerMeter: 100, sourceUnit: "m" },
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  };
  addItem(project, layersForKind(project, "measure")[0].id, item);
}

function workbook(project: Project) {
  const report = buildQuantityReport(project, { generatedAt: GENERATED });
  return unzipSync(exportQuantityWorkbook(project, report));
}

function sheet(files: Record<string, Uint8Array>, index: number): string {
  return strFromU8(files[`xl/worksheets/sheet${index}.xml`]);
}

describe("XLSX quantity workbook", () => {
  it("writes the nine documented sheets and a valid package", () => {
    const files = workbook(makeProject());
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining([
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/styles.xml",
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet9.xml",
      ]),
    );
    const workbookXml = strFromU8(files["xl/workbook.xml"]);
    for (const name of [
      "Summary",
      "By category",
      "By room",
      "By page",
      "Markups",
      "Element audit",
      "QS rules",
      "BOQ linked totals",
      "Source notes",
    ]) {
      expect(workbookXml).toContain(`name="${name}"`);
    }
  });

  it("localizes sheet names and metadata for Swedish", async () => {
    const project = makeProject();
    project.metadata.facility = "Northgate";
    project.metadata.client = "Example AB";
    project.metadata.reportDate = "2026-11-04";
    await setLanguagePreference("sv");
    try {
      const files = workbook(project);
      const workbookXml = strFromU8(files["xl/workbook.xml"]);
      expect(workbookXml).toContain('name="Sammanställning"');
      expect(workbookXml).toContain('name="Per kategori"');
      const summary = sheet(files, 1);
      expect(summary).toContain("Fastighet");
      expect(summary).toContain("Northgate");
      expect(summary).toContain("Kund");
      expect(summary).toContain("Example AB");
    } finally {
      await setLanguagePreference("en");
    }
  });

  it("keeps the quantity figures and source notes derived from item data", () => {
    const project = makeProject();
    const floor = project.categories.find((category) => category.name === "Floor")!;
    add(project, "area", { categoryId: floor.id, room: "Room A" });
    add(project, "count", { categoryId: floor.id, room: "Room A", countType: "door" });
    add(project, "length", { categoryId: floor.id, room: "Room A", visible: false });

    const files = workbook(project);
    const summary = sheet(files, 1);
    expect(summary).toContain("Example project");
    expect(summary).toContain(GENERATED);
    expect(summary).toContain('<t xml:space="preserve">area</t>');
    expect(summary).toContain('<t xml:space="preserve">count</t>');
    expect(summary).toContain('<c r="H11" s="3"><v>1</v></c>');
    expect(summary).toContain("Hidden items excluded");

    const byPage = sheet(files, 4);
    expect(byPage).toContain("Ground floor");
    expect(byPage).toContain("House A");
    expect(byPage).toContain("Level 1");

    const markups = sheet(files, 5);
    expect(markups).toContain("area label");
    expect(markups).toContain("count label");
    expect(markups).not.toContain("length label");

    const notes = sheet(files, 9);
    expect(notes).toContain("Plan.pdf");
    expect(notes).toContain("abc123");
  });

  it("exports generated element formulas, parameters and live Excel formula cells", () => {
    const project = makeProject();
    project.boqItems = [
      {
        id: "boq-plaster",
        code: "PL-01",
        description: "Internal wall plaster",
        unit: "m2",
        trade: "Plastering",
      },
    ];
    project.elementDefinitions = [
      {
        id: "door-single",
        label: "D01 Single leaf door",
        parameters: [
          { id: "width", label: "Width", unit: "m", defaultValue: 0.9 },
          { id: "height", label: "Height", unit: "m", defaultValue: 2.1 },
        ],
        outputs: [
          {
            id: "plaster-deduction",
            label: "Wall plaster deduction",
            trade: "Plastering",
            boqItemId: "boq-plaster",
            unit: "m2",
            formula: "=width*height",
            sign: "deduct",
            enabled: true,
          },
        ],
      },
    ];
    add(project, "count", {
      elementDefinitionId: "door-single",
      elementParameters: { width: 1.0 },
    });
    add(project, "area", {
      countQuantity: 2,
      boqLinks: [
        {
          id: "manual-wall-area",
          label: "Measured wall plaster",
          boqItemId: "boq-plaster",
          unit: "m2",
          formula: "=Measured*Count",
          sign: "add",
          enabled: true,
        },
      ],
    });
    const files = unzipSync(
      exportQuantityWorkbook(project, buildQuantityReport(project, { generatedAt: GENERATED })),
    );
    const audit = strFromU8(files["xl/worksheets/sheet6.xml"]);
    expect(audit).toContain("D01 Single leaf door");
    expect(audit).toContain("Wall plaster deduction");
    expect(audit).toContain("=width*height");
    expect(audit).toContain("<f>-ABS(O2*M2)</f>");
    expect(audit).toContain("<v>-2.1</v>");
    expect(audit).toContain("Measured wall plaster");
    expect(audit).toContain("<f>N3*L3</f>");
    const rules = strFromU8(files["xl/worksheets/sheet7.xml"]);
    expect(rules).toContain("D01 Single leaf door");
    expect(rules).toContain("=width*height");
    const boq = strFromU8(files["xl/worksheets/sheet8.xml"]);
    expect(boq).toContain("Internal wall plaster");
    expect(boq).toContain("SUMIF('Element audit'!$G$2:$G$3,A2,'Element audit'!$P$2:$P$3)");
  });

  it("integrates door, window, empty-opening and column rules with manual quantities and project persistence", () => {
    const project = makeProject();
    project.boqItems = [
      { id: "boq-plaster", code: "PL-01", description: "Internal wall plaster", unit: "m2" },
      { id: "boq-door", code: "DR-01", description: "Door installation", unit: "No." },
      { id: "boq-window", code: "WN-01", description: "Window installation", unit: "No." },
      { id: "boq-lintel", code: "ST-01", description: "Lintel length", unit: "m" },
      { id: "boq-concrete", code: "C-01", description: "Column concrete", unit: "m3" },
      { id: "boq-formwork", code: "F-01", description: "Column formwork", unit: "m2" },
    ];
    project.elementDefinitions = [
      {
        id: "door",
        label: "Single-leaf door",
        parameters: [
          { id: "width", label: "Width", unit: "m", defaultValue: 0.9 },
          { id: "height", label: "Height", unit: "m", defaultValue: 2.1 },
        ],
        outputs: [
          {
            id: "install",
            label: "Door installation",
            unit: "No.",
            boqItemId: "boq-door",
            formula: "=Count",
            sign: "add",
            enabled: true,
          },
          {
            id: "plaster",
            label: "Door opening deduction",
            unit: "m2",
            boqItemId: "boq-plaster",
            formula: "=width*height*Count",
            sign: "deduct",
            enabled: true,
          },
          {
            id: "lintel",
            label: "Door lintel",
            unit: "m",
            boqItemId: "boq-lintel",
            formula: "=width+0.3",
            sign: "add",
            enabled: true,
          },
        ],
      },
      {
        id: "window",
        label: "Window",
        parameters: [
          { id: "width", label: "Width", unit: "m", defaultValue: 1.2 },
          { id: "height", label: "Height", unit: "m", defaultValue: 1.0 },
        ],
        outputs: [
          {
            id: "install",
            label: "Window installation",
            unit: "No.",
            boqItemId: "boq-window",
            formula: "=Count",
            sign: "add",
            enabled: true,
          },
          {
            id: "plaster",
            label: "Window opening deduction",
            unit: "m2",
            boqItemId: "boq-plaster",
            formula: "=width*height",
            sign: "deduct",
            enabled: true,
          },
          {
            id: "lintel",
            label: "Window lintel",
            unit: "m",
            boqItemId: "boq-lintel",
            formula: "=width+0.3",
            sign: "add",
            enabled: true,
          },
        ],
      },
      {
        id: "empty-opening",
        label: "Empty opening",
        parameters: [
          { id: "width", label: "Width", unit: "m", defaultValue: 0.8 },
          { id: "height", label: "Height", unit: "m", defaultValue: 2.0 },
        ],
        outputs: [
          {
            id: "plaster",
            label: "Empty opening deduction",
            unit: "m2",
            boqItemId: "boq-plaster",
            formula: "=width*height",
            sign: "deduct",
            enabled: true,
          },
          {
            id: "lintel",
            label: "Opening lintel",
            unit: "m",
            boqItemId: "boq-lintel",
            formula: "=width+0.3",
            sign: "add",
            enabled: true,
          },
        ],
      },
      {
        id: "column-rc",
        label: "RC column",
        parameters: [
          { id: "width", label: "Width", unit: "m", defaultValue: 0.3 },
          { id: "depth", label: "Depth", unit: "m", defaultValue: 0.3 },
          { id: "height", label: "Height", unit: "m", defaultValue: 3 },
        ],
        outputs: [
          {
            id: "concrete",
            label: "Column concrete",
            unit: "m3",
            boqItemId: "boq-concrete",
            formula: "=width*depth*height*Count",
            sign: "add",
            enabled: true,
          },
          {
            id: "formwork",
            label: "Column formwork",
            unit: "m2",
            boqItemId: "boq-formwork",
            formula: "=2*(width+depth)*height*Count",
            sign: "add",
            enabled: true,
          },
        ],
      },
    ];
    add(project, "count", { id: "door-001", countType: "door", elementDefinitionId: "door" });
    add(project, "count", { id: "window-001", countType: "window", elementDefinitionId: "window" });
    add(project, "count", {
      id: "opening-001",
      countType: "other",
      elementDefinitionId: "empty-opening",
    });
    add(project, "count", {
      id: "column-001",
      countType: "other",
      elementDefinitionId: "column-rc",
    });
    const side = Math.sqrt(240);
    add(project, "area", {
      id: "wall-plaster-manual",
      points: [
        { x: 0, y: 0 },
        { x: side, y: 0 },
        { x: side, y: side },
        { x: 0, y: side },
      ],
      scale: { pointsPerMeter: 1, sourceUnit: "m" },
      boqLinks: [
        {
          id: "manual-plaster",
          label: "Measured wall plaster",
          boqItemId: "boq-plaster",
          unit: "m2",
          formula: "=Measured",
          sign: "add",
          enabled: true,
        },
      ],
    });

    const totals = calculateProjectBoqTotals(project);
    const total = (id: string) => totals.find((entry) => entry.boqItemId === id)?.quantity ?? 0;
    expect(total("boq-plaster")).toBeCloseTo(235.31, 2);
    expect(total("boq-door")).toBe(1);
    expect(total("boq-window")).toBe(1);
    expect(total("boq-concrete")).toBeCloseTo(0.27, 3);
    expect(total("boq-formwork")).toBeCloseTo(3.6, 3);
    expect(totals.find((entry) => entry.boqItemId === "boq-plaster")?.contributions).toHaveLength(
      4,
    );

    const reopened = parseProject(serializeProject(project));
    expect(reopened.elementDefinitions).toHaveLength(4);
    expect(
      reopened.layers.flatMap((layer) => layer.items).find((item) => item.id === "door-001")
        ?.elementDefinitionId,
    ).toBe("door");
    expect(
      calculateProjectBoqTotals(reopened).find((entry) => entry.boqItemId === "boq-plaster")
        ?.quantity,
    ).toBeCloseTo(235.31, 2);

    const files = workbook(reopened);
    const audit = sheet(files, 6);
    expect(audit).toContain("Empty opening deduction");
    expect(audit).toContain("Column formwork");
    expect(audit).toContain("=2*(width+depth)*height*Count");
    expect(audit).toContain("<f>-ABS(");
    const boq = sheet(files, 8);
    expect(boq).toMatch(/<v>235\.31/);
    expect(boq).toContain("SUMIF('Element audit'");
  });

  it("writes numeric cells instead of formatted strings", () => {
    const project = makeProject();
    const floor = project.categories.find((category) => category.name === "Floor")!;
    add(project, "area", { categoryId: floor.id, room: "Room A" });

    const summary = sheet(workbook(project), 1);
    expect(summary).toMatch(/<c r="C10" s="2"><v>1<\/v><\/c>/);
    expect(summary).toMatch(/<c r="E10" s="2"><v>1<\/v><\/c>/);
  });

  it("does not mutate the project", () => {
    const project = makeProject();
    const floor = project.categories.find((category) => category.name === "Floor")!;
    add(project, "area", { categoryId: floor.id, room: "Room A" });
    const before = JSON.stringify(project);
    workbook(project);
    expect(JSON.stringify(project)).toBe(before);
  });
});
