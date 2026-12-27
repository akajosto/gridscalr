import { makeId } from "../../model/calibration";
import {
  setElementInstanceParameters,
  setMarkupBoqLinks,
  upsertElementDefinition,
} from "../../model/commands/elementQuantities";
import {
  evaluateQuantityFormula,
  type BoqItemDefinition,
  type ElementDefinition,
  type ElementParameterDefinition,
  type ElementQuantityRule,
  type MarkupQuantityLink,
} from "../../model/elementQuantities";
import { measuredMarkupQuantity } from "../../model/quantity";
import { countTypeLabel } from "../../model/countTypes";
import { store } from "../../state/store";
import { showModal } from "../../ui/dialogs";
import { el } from "../../ui/dom";
import { toast } from "../../ui/toast";

function field(label: string, control: HTMLElement): HTMLElement {
  const wrapper = el("label", "field");
  wrapper.append(el("span", "field-label", label), control);
  return wrapper;
}

function textarea(value: string, rows: number): HTMLTextAreaElement {
  const input = el("textarea", "input");
  input.rows = rows;
  input.spellcheck = false;
  input.value = value;
  return input;
}

function parseParameters(source: string): ElementParameterDefinition[] {
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [id, label, unit, rawValue] = line.split("|").map((part) => part.trim());
      const defaultValue = Number(rawValue);
      if (
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(id ?? "") ||
        ["count", "measured"].includes((id ?? "").toLocaleLowerCase()) ||
        !label ||
        !unit ||
        rawValue === "" ||
        !Number.isFinite(defaultValue)
      ) {
        throw new Error(`Parameter line ${index + 1}: use id | label | unit | default value.`);
      }
      return { id, label, unit, defaultValue };
    });
}

function parseOutputs(
  source: string,
  parameters: readonly ElementParameterDefinition[],
  boqItems: readonly BoqItemDefinition[],
  existing: readonly ElementQuantityRule[],
): ElementQuantityRule[] {
  const values = {
    Count: 1,
    ...Object.fromEntries(parameters.map((parameter) => [parameter.id, parameter.defaultValue])),
  };
  const byCode = new Map(boqItems.map((item) => [item.code.toLocaleLowerCase(), item]));
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [label, rawCode, unit, rawSign, formula, trade, measurementRule, rawEnabled] = line
        .split("|")
        .map((part) => part.trim());
      if (
        !label ||
        !unit ||
        !formula ||
        !["+", "-"].includes(rawSign ?? "") ||
        (rawEnabled !== undefined && !["yes", "no"].includes(rawEnabled.toLocaleLowerCase()))
      ) {
        throw new Error(
          `Output line ${index + 1}: use label | BOQ code (or blank) | unit | + or - | formula | trade | measurement note | yes/no.`,
        );
      }
      const destination = rawCode ? byCode.get(rawCode.toLocaleLowerCase()) : undefined;
      if (rawCode && !destination)
        throw new Error(`Output line ${index + 1}: BOQ code ${rawCode} was not found.`);
      if (destination && destination.unit !== unit) {
        throw new Error(
          `Output line ${index + 1}: unit ${unit} does not match BOQ item unit ${destination.unit}.`,
        );
      }
      try {
        evaluateQuantityFormula(formula, values);
      } catch (error) {
        throw new Error(
          `Output line ${index + 1}: ${error instanceof Error ? error.message : "invalid formula"}`,
          { cause: error },
        );
      }
      const previous = existing.find(
        (rule) => rule.label.toLocaleLowerCase() === label.toLocaleLowerCase(),
      );
      return {
        id: previous?.id ?? makeId("rule"),
        label,
        unit,
        ...(destination ? { boqItemId: destination.id } : {}),
        ...(trade ? { trade } : {}),
        ...(measurementRule ? { measurementRule } : {}),
        formula,
        sign: rawSign === "-" ? "deduct" : "add",
        enabled:
          rawEnabled === undefined
            ? (previous?.enabled ?? true)
            : rawEnabled.toLocaleLowerCase() === "yes",
      };
    });
}

/** Formula and trade-output editor for one existing Count typology. */
export function openElementDefinitionDialog(countTypeId: string): void {
  const project = store.project;
  if (!project || store.readOnly) return;
  const countType = project.countTypes.find((entry) => entry.id === countTypeId);
  if (!countType) return;
  const existing = project.elementDefinitions.find((entry) => entry.id === countTypeId);
  const label = existing?.label ?? countTypeLabel(project, countTypeId);
  const body = el("div", "form-stack");
  body.append(
    el(
      "p",
      "modal-message",
      "A count marker can generate several QS outputs. Use one parameter per line and one output rule per line. Formulas accept spreadsheet-style = expressions, named parameters and functions such as IF, ROUND, ABS, MIN and MAX. Count is a built-in input containing the marker timesing; Measured is reserved for manually linked markup sources.",
    ),
  );
  const name = el("input", "input");
  name.type = "text";
  name.value = label;
  body.append(field("Element typology", name));
  const parameters = textarea(
    (
      existing?.parameters ?? [
        { id: "width", label: "Opening width", unit: "m", defaultValue: 0.9 },
        { id: "height", label: "Opening height", unit: "m", defaultValue: 2.1 },
      ]
    )
      .map((entry) => [entry.id, entry.label, entry.unit, entry.defaultValue].join(" | "))
      .join("\n"),
    6,
  );
  body.append(field("Parameters — id | label | unit | default value", parameters));
  const outputs = textarea(
    (existing?.outputs ?? [])
      .map((entry) =>
        [
          entry.label,
          project.boqItems.find((item) => item.id === entry.boqItemId)?.code ?? "",
          entry.unit,
          entry.sign === "deduct" ? "-" : "+",
          entry.formula,
          entry.trade ?? "",
          entry.measurementRule ?? "",
          entry.enabled ? "yes" : "no",
        ].join(" | "),
      )
      .join("\n"),
    10,
  );
  body.append(
    field(
      "Outputs — label | BOQ code (blank = unlinked) | unit | + or - | formula | trade | measurement note | enabled (yes/no)",
      outputs,
    ),
  );
  body.append(
    el(
      "p",
      "settings-note",
      "Example: Wall plaster deduction | PL-01 | m² | - | =width*height | Plastering | Deduct full opening area under this project rule | yes. Set no to retain a rule without contributing it.",
    ),
  );
  void showModal({
    title: "QS element rules",
    subtitle: label,
    body,
    extraWide: true,
    actions: [
      { label: "Cancel", value: "cancel", ghost: true },
      { label: "Save QS rules", value: "save", primary: true },
    ],
    onValidate: () => {
      if (!name.value.trim()) return "Enter an element typology name.";
      try {
        const parsedParameters = parseParameters(parameters.value);
        if (
          new Set(parsedParameters.map((entry) => entry.id.toLocaleLowerCase())).size !==
          parsedParameters.length
        ) {
          return "Parameter IDs must be unique.";
        }
        parseOutputs(outputs.value, parsedParameters, project.boqItems, existing?.outputs ?? []);
      } catch (error) {
        return error instanceof Error ? error.message : "Invalid QS rule.";
      }
      return null;
    },
  }).then((value) => {
    if (value !== "save") return;
    try {
      const parsedParameters = parseParameters(parameters.value);
      const parsedOutputs = parseOutputs(
        outputs.value,
        parsedParameters,
        store.project?.boqItems ?? [],
        existing?.outputs ?? [],
      );
      const definition: ElementDefinition = {
        id: countTypeId,
        label: name.value.trim(),
        parameters: parsedParameters,
        outputs: parsedOutputs,
      };
      store.mutate((next) => upsertElementDefinition(next, definition), "change");
      toast("QS element rules saved.", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not save QS rules.", "warning");
    }
  });
}

/** Edit shared-default overrides for one placed count marker. */
export function openElementInstanceParametersDialog(itemId: string): void {
  const project = store.project;
  if (!project || store.readOnly) return;
  const found = project.layers
    .flatMap((layer) => layer.items.map((item) => ({ layer, item })))
    .find((entry) => entry.item.id === itemId);
  if (!found || found.item.kind !== "count") return;
  const definitionId = found.item.elementDefinitionId ?? found.item.countType;
  const definition = project.elementDefinitions.find((entry) => entry.id === definitionId);
  if (!definition) return;
  const body = el("div", "form-stack");
  body.append(
    el(
      "p",
      "modal-message",
      "Values entered here override the typology defaults for this marker only. Other instances keep their own values.",
    ),
  );
  const controls = new Map<string, HTMLInputElement>();
  for (const parameter of definition.parameters) {
    const input = el("input", "input");
    input.type = "number";
    input.step = "any";
    input.value = String(found.item.elementParameters?.[parameter.id] ?? parameter.defaultValue);
    controls.set(parameter.id, input);
    body.append(field(`${parameter.label} (${parameter.unit})`, input));
  }
  void showModal({
    title: "QS instance parameters",
    subtitle: `${definition.label} · ${found.item.id}`,
    body,
    actions: [
      { label: "Cancel", value: "cancel", ghost: true },
      { label: "Save instance values", value: "save", primary: true },
    ],
    onValidate: () => {
      for (const [id, input] of controls) {
        if (input.value.trim() === "" || !Number.isFinite(Number(input.value))) {
          return `Enter a valid number for ${id}.`;
        }
      }
      return null;
    },
  }).then((value) => {
    if (value !== "save") return;
    const parameters = Object.fromEntries(
      [...controls].map(([id, input]) => [id, Number(input.value)]),
    );
    store.mutate((next) => setElementInstanceParameters(next, itemId, parameters), "change");
    toast("QS instance values saved.", "success");
  });
}

/** Explicitly link an ordinary measured markup to one or more BOQ destinations. */
export function openMarkupBoqLinkDialog(itemId: string): void {
  const project = store.project;
  if (!project || store.readOnly) return;
  const found = project.layers
    .flatMap((layer) => layer.items.map((item) => ({ layer, item })))
    .find((entry) => entry.item.id === itemId);
  if (
    !found ||
    !["length", "area", "count", "radius", "diameter", "arc", "volume", "angle", "slope"].includes(
      found.item.kind,
    )
  )
    return;
  const measured = measuredMarkupQuantity(project, itemId);
  if (!measured) {
    toast("This measurement is not currently contributing a calibrated quantity.", "warning");
    return;
  }
  const item = found.item;
  const existing = item.boqLinks ?? [];
  const body = el("div", "form-stack");
  body.append(
    el(
      "p",
      "modal-message",
      `Source measurement: ${measured.value.toFixed(3)} ${measured.unit}. Use Measured for the geometry quantity and Count for any existing timesing. Each line creates a separate BOQ contribution; choose + or - explicitly.`,
    ),
  );
  const outputText = textarea(
    existing
      .map((link) =>
        [
          link.label,
          project.boqItems.find((boq) => boq.id === link.boqItemId)?.code ?? "",
          link.unit,
          link.sign === "deduct" ? "-" : "+",
          link.formula,
          link.trade ?? "",
          link.measurementRule ?? "",
          link.enabled ? "yes" : "no",
        ].join(" | "),
      )
      .join("\n"),
    10,
  );
  body.append(
    field(
      "BOQ outputs — label | BOQ code | destination unit | + or - | formula | trade | measurement note | enabled (yes/no)",
      outputText,
    ),
  );
  body.append(
    el(
      "p",
      "settings-note",
      "Example: Wall plaster | PL-01 | m² | + | =Measured | Plastering. To convert units, include the conversion in the formula.",
    ),
  );
  const parameters: ElementParameterDefinition[] = [
    {
      id: "Measured",
      label: "Measured quantity",
      unit: measured.unit,
      defaultValue: measured.value,
    },
  ];
  void showModal({
    title: "Link measurement to BOQ",
    subtitle: item.label ?? item.id,
    body,
    extraWide: true,
    actions: [
      { label: "Cancel", value: "cancel", ghost: true },
      { label: "Save BOQ links", value: "save", primary: true },
    ],
    onValidate: () => {
      try {
        parseOutputs(outputText.value, parameters, project.boqItems, existing);
      } catch (error) {
        return error instanceof Error ? error.message : "Invalid BOQ link.";
      }
      return null;
    },
  }).then((value) => {
    if (value !== "save") return;
    try {
      const outputs = parseOutputs(
        outputText.value,
        parameters,
        store.project?.boqItems ?? [],
        existing,
      );
      const links: MarkupQuantityLink[] = outputs.flatMap((output) =>
        output.boqItemId
          ? [
              {
                id: output.id,
                label: output.label,
                boqItemId: output.boqItemId,
                unit: output.unit,
                formula: output.formula,
                sign: output.sign,
                enabled: output.enabled,
                ...(output.trade ? { trade: output.trade } : {}),
                ...(output.measurementRule ? { measurementRule: output.measurementRule } : {}),
              },
            ]
          : [],
      );
      store.mutate((next) => setMarkupBoqLinks(next, itemId, links), "change");
      toast("BOQ quantity links saved.", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not save BOQ links.", "warning");
    }
  });
}
