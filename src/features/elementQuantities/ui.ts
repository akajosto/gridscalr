import { makeId } from "../../model/calibration";
import {
  setElementInstanceParameters,
  upsertElementDefinition,
} from "../../model/commands/elementQuantities";
import {
  evaluateQuantityFormula,
  type BoqItemDefinition,
  type ElementDefinition,
  type ElementParameterDefinition,
  type ElementQuantityRule,
} from "../../model/elementQuantities";
import { countTypeLabel } from "../../model/countTypes";
import { store } from "../../state/store";
import { showModal } from "../../ui/dialogs";
import { el, option } from "../../ui/dom";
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

interface RuleGridRow {
  element: HTMLTableRowElement;
  label: HTMLInputElement;
  code: HTMLSelectElement;
  unit: HTMLInputElement;
  sign: HTMLSelectElement;
  formula: HTMLInputElement;
  trade: HTMLInputElement;
  note: HTMLInputElement;
  enabled: HTMLInputElement;
}

function ruleInput(value: string, placeholder: string, ariaLabel: string): HTMLInputElement {
  const input = el("input", "input");
  input.type = "text";
  input.value = value;
  input.placeholder = placeholder;
  input.setAttribute("aria-label", ariaLabel);
  return input;
}

function createRuleGridRow(
  project: NonNullable<typeof store.project>,
  initial?: ElementQuantityRule,
  onChange: () => void = () => undefined,
  onRemove: () => void = () => undefined,
): RuleGridRow {
  const element = el("tr");
  const label = ruleInput(initial?.label ?? "", "Output label", "Output label");
  const code = el("select", "select");
  code.append(option("", "Unlinked", !initial?.boqItemId));
  for (const item of project.boqItems) {
    code.append(option(item.code, item.code, item.id === initial?.boqItemId));
  }
  const unit = ruleInput(initial?.unit ?? "", "m²", "Output unit");
  const sign = el("select", "select");
  sign.append(
    option("+", "+ Add", initial?.sign !== "deduct"),
    option("-", "− Deduct", initial?.sign === "deduct"),
  );
  const formula = ruleInput(initial?.formula ?? "", "=width*height", "Quantity formula");
  formula.classList.add("qs-formula-input");
  const trade = ruleInput(initial?.trade ?? "", "Trade", "Trade");
  const note = ruleInput(initial?.measurementRule ?? "", "Measurement rule", "Measurement rule");
  const enabled = el("input");
  enabled.type = "checkbox";
  enabled.checked = initial?.enabled ?? true;
  enabled.setAttribute("aria-label", "Enable output");
  const remove = el("button", "btn btn-small btn-ghost", "×");
  remove.type = "button";
  remove.title = "Remove output row";
  remove.addEventListener("click", onRemove);
  const controls: HTMLElement[] = [label, code, unit, sign, formula, trade, note, enabled, remove];
  for (const control of controls) {
    const cell = el("td");
    cell.append(control);
    element.append(cell);
    control.addEventListener("input", onChange);
    control.addEventListener("change", onChange);
  }
  return { element, label, code, unit, sign, formula, trade, note, enabled };
}

function ruleGridLine(row: RuleGridRow): string {
  return [
    row.label.value,
    row.code.value,
    row.unit.value,
    row.sign.value,
    row.formula.value,
    row.trade.value,
    row.note.value,
    row.enabled.checked ? "yes" : "no",
  ].join(" | ");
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

export function parseQuantityOutputs(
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
  const gridWrap = el("div", "takeoff-object-table-wrap");
  const grid = el("table", "takeoff-object-table qs-rule-grid");
  const gridHead = el("thead");
  const gridHeadRow = el("tr");
  [
    "Output",
    "BOQ code",
    "Unit",
    "Sign",
    "Formula",
    "Trade",
    "Measurement note",
    "On",
    "",
  ].forEach((heading) => {
    const th = el("th");
    th.scope = "col";
    th.textContent = heading;
    gridHeadRow.append(th);
  });
  gridHead.append(gridHeadRow);
  const gridBody = el("tbody");
  grid.append(gridHead, gridBody);
  gridWrap.append(grid);
  const preview = el("div", "settings-note qs-formula-preview");
  const ruleRows: RuleGridRow[] = [];
  const readOutputs = () => ruleRows.map(ruleGridLine).filter((line) => line.split("|").some((part) => part.trim()));
  const renderPreview = () => {
    try {
      const parsedParameters = parseParameters(parameters.value);
      const parsed = parseQuantityOutputs(
        readOutputs().join("\\n"),
        parsedParameters,
        project.boqItems,
        existing?.outputs ?? [],
      );
      const values = {
        Count: 1,
        ...Object.fromEntries(parsedParameters.map((entry) => [entry.id, entry.defaultValue])),
      };
      const lines = parsed.map((rule) => {
        const result = evaluateQuantityFormula(rule.formula, values);
        const destination = project.boqItems.find((entry) => entry.id === rule.boqItemId);
        const sign = rule.sign === "deduct" ? "−" : "+";
        return `${rule.label}: ${sign}${Math.abs(result).toFixed(3)} ${rule.unit} · ${rule.formula}${destination ? ` → ${destination.code}` : " · unlinked"}`;
      });
      preview.textContent = lines.length
        ? `Live preview using typology defaults and Count = 1:\\n${lines.join("\\n")}`
        : "Add an output row to preview its calculated quantity.";
    } catch (error) {
      preview.textContent = `Formula preview: ${error instanceof Error ? error.message : "Invalid rule"}`;
    }
  };
  const addRuleRow = (initial?: ElementQuantityRule) => {
    let row!: RuleGridRow;
    row = createRuleGridRow(
      project,
      initial,
      renderPreview,
      () => {
        const index = ruleRows.indexOf(row);
        if (index >= 0) ruleRows.splice(index, 1);
        row.element.remove();
        renderPreview();
      },
    );
    ruleRows.push(row);
    gridBody.append(row.element);
  };
  (existing?.outputs ?? []).forEach((rule) => addRuleRow(rule));
  if (!ruleRows.length) {
    addRuleRow({
      id: "new-output",
      label: "Element installation",
      unit: "No.",
      formula: "=Count",
      sign: "add",
      enabled: true,
    });
  }
  const addOutput = el("button", "btn btn-small", "Add output row");
  addOutput.type = "button";
  addOutput.addEventListener("click", () => {
    addRuleRow({
      id: makeId("rule"),
      label: "",
      unit: "",
      formula: "",
      sign: "add",
      enabled: true,
    });
    renderPreview();
  });
  body.append(
    field("QS outputs — edit each output as a spreadsheet-style row", gridWrap),
    addOutput,
    preview,
  );
  parameters.addEventListener("input", renderPreview);
  renderPreview();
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
        parseQuantityOutputs(
          readOutputs().join("\\n"),
          parsedParameters,
          project.boqItems,
          existing?.outputs ?? [],
        );
      } catch (error) {
        return error instanceof Error ? error.message : "Invalid QS rule.";
      }
      return null;
    },
  }).then((value) => {
    if (value !== "save") return;
    try {
      const parsedParameters = parseParameters(parameters.value);
      const parsedOutputs = parseQuantityOutputs(
        readOutputs().join("\\n"),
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
