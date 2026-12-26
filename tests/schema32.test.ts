import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProjectWithReport, serializeProject } from "../src/io/projectFile";

const SCHEMA_31 = readFileSync(
  new URL("../fixtures/legacy/schema-31.gridscalr", import.meta.url),
  "utf8",
);

describe("schema 31 → 32 QS element migration", () => {
  it("adds an empty typology library without changing existing markups", () => {
    const before = parseProjectWithReport(SCHEMA_31).project;
    const { project, report } = parseProjectWithReport(SCHEMA_31);
    expect(project.schemaVersion).toBe(32);
    expect(project.elementDefinitions).toEqual([]);
    expect(project.layers).toEqual(before.layers);
    expect(report.dropped).toEqual([]);
  });

  it("drops schema-32 element fields injected into schema-31 files", () => {
    const raw = JSON.parse(SCHEMA_31) as Record<string, unknown>;
    raw.boqItems = [{ id: "future-boq", code: "P-01", description: "Future BOQ item", unit: "m2" }];
    raw.elementDefinitions = [
      {
        id: "future-door",
        label: "Future door",
        parameters: [],
        outputs: [],
      },
    ];
    const layers = raw.layers as Array<Record<string, unknown>>;
    const firstItems = layers.find((layer) => Array.isArray(layer.items))!.items as Array<
      Record<string, unknown>
    >;
    firstItems[0].boqLinks = [
      {
        id: "future-link",
        label: "Future link",
        boqItemId: "future-boq",
        unit: "m2",
        formula: "=Measured",
        sign: "add",
        enabled: true,
      },
    ];
    firstItems[0].elementDefinitionId = "future-door";
    firstItems[0].elementParameters = { width: 1 };
    const { project, report } = parseProjectWithReport(JSON.stringify(raw));
    const item = project.layers
      .flatMap((layer) => layer.items)
      .find((entry) => entry.id === firstItems[0].id);
    expect(project.elementDefinitions).toEqual([]);
    expect(item?.elementDefinitionId).toBeUndefined();
    expect(item?.elementParameters).toBeUndefined();
    expect(report.dropped).toContainEqual({ code: "droppedElementDefinition", count: 1 });
    expect(report.dropped).toContainEqual({ code: "droppedBoqItem", count: 1 });
    expect(report.dropped).toContainEqual({ code: "droppedMarkupBoqLink", count: 1 });
  });

  it("round-trips the schema-32 fixture deterministically", () => {
    const project = parseProjectWithReport(
      readFileSync(new URL("../fixtures/legacy/schema-32.gridscalr", import.meta.url), "utf8"),
    ).project;
    const serialized = serializeProject(project);
    const roundTrip = parseProjectWithReport(serialized).project;
    expect(roundTrip.schemaVersion).toBe(32);
    expect(roundTrip.elementDefinitions).toEqual([]);
    expect(serializeProject(roundTrip)).toContain('"elementDefinitions": []');
  });
});
