import { describe, expect, it } from "vitest";
import {
  aggregateBoqQuantities,
  elementQuantityContributions,
  evaluateQuantityFormula,
  quantityFormulaForAudit,
  quantityFormulaToExcel,
  type ElementDefinition,
  type ElementInstance,
} from "../src/model/elementQuantities";

const door: ElementDefinition = {
  id: "door-single",
  label: "D01 Single-leaf door",
  parameters: [
    { id: "width", label: "Opening width", unit: "m", defaultValue: 0.9 },
    { id: "height", label: "Opening height", unit: "m", defaultValue: 2.1 },
    { id: "leaves", label: "Leaves", unit: "No.", defaultValue: 1 },
    { id: "hinges", label: "Hinges per leaf", unit: "No.", defaultValue: 3 },
    { id: "bearing", label: "Lintel bearing each side", unit: "m", defaultValue: 0.15 },
  ],
  outputs: [
    {
      id: "door-count",
      label: "Door installation",
      unit: "No.",
      boqItemId: "boq-door",
      formula: "=Count",
      sign: "add",
      enabled: true,
    },
    {
      id: "door-paint",
      label: "Door leaf painting",
      unit: "m2",
      boqItemId: "boq-door-paint",
      formula: "=2 * width * height * leaves * Count",
      sign: "add",
      enabled: true,
    },
    {
      id: "plaster-deduction",
      label: "Wall plaster deduction",
      unit: "m2",
      boqItemId: "boq-plaster",
      formula: "=width * height * Count",
      sign: "deduct",
      enabled: true,
    },
    {
      id: "paint-deduction",
      label: "Wall paint deduction",
      unit: "m2",
      boqItemId: "boq-wall-paint",
      formula: "=width * height * Count",
      sign: "deduct",
      enabled: true,
    },
    {
      id: "ironmongery-hinges",
      label: "Hinges",
      unit: "No.",
      boqItemId: "boq-hinges",
      formula: "=hinges * leaves * Count",
      sign: "add",
      enabled: true,
    },
    {
      id: "lintel",
      label: "Lintel length",
      unit: "m",
      boqItemId: "boq-lintel",
      formula: "=(width + 2 * bearing) * Count",
      sign: "add",
      enabled: true,
    },
  ],
};

const instance: ElementInstance = {
  id: "door-001",
  definitionId: "door-single",
  parameters: {},
  included: true,
};

describe("element-to-BOQ quantity rules", () => {
  it("accepts spreadsheet-style leading equals and produces auditable Excel formulas", () => {
    expect(evaluateQuantityFormula("=Width * Height * 2", { Width: 0.9, Height: 2.1 })).toBeCloseTo(
      3.78,
    );
    expect(
      evaluateQuantityFormula("=IF((WIDTH>0.5),width*HEIGHT,0)", { width: 0.9, Height: 2.1 }),
    ).toBeCloseTo(1.89);
    expect(quantityFormulaToExcel("=Width*HEIGHT", { width: "B2", height: "C2" })).toBe("=B2*C2");
    expect(quantityFormulaForAudit("Width*Height")).toBe("=Width*Height");
    expect(quantityFormulaToExcel("=Width*Height*2", { Width: "B2", Height: "C2" })).toBe(
      "=B2*C2*2",
    );
    expect(() => quantityFormulaToExcel("Width*Depth", { Width: "B2" })).toThrow(
      /Missing or invalid/,
    );
  });

  it("supports common QS spreadsheet functions and powers", () => {
    expect(evaluateQuantityFormula("=ROUND(Width*Height,2)", { Width: 0.9, Height: 2.1 })).toBe(
      1.89,
    );
    expect(evaluateQuantityFormula("=MAX(Width,0.75)^2", { Width: 0.9 })).toBeCloseTo(0.81);
    expect(evaluateQuantityFormula("=CEILING(2.11,0.1)", {})).toBeCloseTo(2.2);
    expect(evaluateQuantityFormula("=AND(Width>0.5,Height>2)", { Width: 0.9, Height: 2.1 })).toBe(
      1,
    );
    expect(evaluateQuantityFormula("=OR(Width>1,Height>2)", { Width: 0.9, Height: 2.1 })).toBe(1);
    expect(evaluateQuantityFormula("=NOT(Width>1)", { Width: 0.9 })).toBe(1);
    expect(evaluateQuantityFormula("=SUM(1,2,3)*PRODUCT(2,3)", {})).toBe(36);
    expect(evaluateQuantityFormula("=ROUNDUP(1.231,2)+ROUNDDOWN(1.239,2)", {})).toBeCloseTo(2.47);
    expect(
      evaluateQuantityFormula("=IF(Width>0.9,Width*Height,0)", { Width: 1, Height: 2.1 }),
    ).toBeCloseTo(2.1);
    expect(
      evaluateQuantityFormula("=IF(Width>0.9,Width*Height,0)", { Width: 0.9, Height: 2.1 }),
    ).toBe(0);
    expect(evaluateQuantityFormula("=IF(Width>0,Height/Width,0)", { Width: 0, Height: 2.1 })).toBe(
      0,
    );
    expect(
      evaluateQuantityFormula("=IF(Width=0,0,Height/Width)", { Width: 2, Height: 2.1 }),
    ).toBeCloseTo(1.05);
    expect(
      evaluateQuantityFormula("=IF(Width>0,Height/Width,1/0)", { Width: 2, Height: 2.1 }),
    ).toBeCloseTo(1.05);
    expect(
      evaluateQuantityFormula("=IF(Width>0,IF(Height>0,1/0,0),1/0)", {
        Width: 1,
        Height: 0,
      }),
    ).toBe(0);
    expect(quantityFormulaToExcel("=ROUND(Width*Height,2)", { Width: "B2", Height: "C2" })).toBe(
      "=ROUND(B2*C2,2)",
    );
  });

  it("evaluates arithmetic safely with precedence, unary signs and parentheses", () => {
    expect(evaluateQuantityFormula("2 * (width + 0.1) - 1", { width: 0.9 })).toBeCloseTo(1);
  });

  it("generates several trade quantities from one element marker", () => {
    const rows = elementQuantityContributions(door, instance);
    const quantity = (id: string) => rows.find((row) => row.boqItemId === id)?.quantity;
    expect(quantity("boq-door")).toBe(1);
    expect(quantity("boq-door-paint")).toBeCloseTo(3.78);
    expect(quantity("boq-plaster")).toBeCloseTo(-1.89);
    expect(quantity("boq-wall-paint")).toBeCloseTo(-1.89);
    expect(quantity("boq-hinges")).toBe(3);
    expect(quantity("boq-lintel")).toBeCloseTo(1.2);
  });

  it("applies marker timesing to all generated outputs", () => {
    const tripled = elementQuantityContributions(door, { ...instance, count: 3 });
    expect(tripled.find((row) => row.boqItemId === "boq-door")?.quantity).toBe(3);
    expect(tripled.find((row) => row.boqItemId === "boq-door-paint")?.quantity).toBeCloseTo(11.34);
    expect(tripled.find((row) => row.boqItemId === "boq-plaster")?.quantity).toBeCloseTo(-5.67);
  });

  it("uses per-instance overrides and recalculates all linked outputs", () => {
    const wider = { ...instance, parameters: { width: 1.2, height: 2.4, hinges: 4 } };
    const rows = elementQuantityContributions(door, wider);
    expect(rows.find((row) => row.boqItemId === "boq-door-paint")?.quantity).toBeCloseTo(5.76);
    expect(rows.find((row) => row.boqItemId === "boq-hinges")?.quantity).toBe(4);
    expect(rows.find((row) => row.boqItemId === "boq-plaster")?.quantity).toBeCloseTo(-2.88);
  });

  it("combines manual measurements and element deductions into one BOQ item", () => {
    const generated = elementQuantityContributions(door, instance);
    const totals = aggregateBoqQuantities(
      [
        {
          id: "wall-area-1",
          boqItemId: "boq-plaster",
          unit: "m2",
          quantity: 240,
          sourceLabel: "Manually measured wall areas",
        },
      ],
      generated,
    );
    const plaster = totals.find((row) => row.boqItemId === "boq-plaster");
    expect(plaster?.quantity).toBeCloseTo(238.11);
    expect(plaster?.contributions).toHaveLength(2);
  });

  it("excludes omitted instances and rejects unlike units linked to one BOQ item", () => {
    expect(elementQuantityContributions(door, { ...instance, included: false })).toHaveLength(0);
    expect(() =>
      aggregateBoqQuantities(
        [{ id: "manual", boqItemId: "same-item", unit: "m2", quantity: 10, sourceLabel: "Manual" }],
        [
          {
            sourceId: "generated",
            definitionId: "door-single",
            sourceKind: "element",
            outputLabel: "Generated",
            ruleId: "bad-unit",
            formula: "=width",
            parameters: { width: 2 },
            inputUnits: { width: "m" },
            sourceLabel: "Generated",
            boqItemId: "same-item",
            unit: "m",
            quantity: 2,
            sign: "add",
          },
        ],
      ),
    ).toThrow(/Unit mismatch/);
  });

  it("rejects unknown parameters and division by zero", () => {
    expect(() => evaluateQuantityFormula("missing * 2", {})).toThrow(
      /Unknown or invalid parameter/,
    );
    expect(() => evaluateQuantityFormula("width / 0", { width: 1 })).toThrow(/Division by zero/);
  });
});
