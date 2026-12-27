import type { Project } from "../../model/types";
import type { ElementQuantityRule } from "../../model/elementQuantities";
import { el, option } from "../../ui/dom";

export interface RuleGridRow {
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

export function createRuleGridRow(
  project: Project,
  initial?: ElementQuantityRule,
  onChange: () => void = () => undefined,
  onRemove: (element: HTMLTableRowElement) => void = () => undefined,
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
  const note = ruleInput(
    initial?.measurementRule ?? "",
    "Measurement rule",
    "Measurement rule",
  );
  const enabled = el("input");
  enabled.type = "checkbox";
  enabled.checked = initial?.enabled ?? true;
  enabled.setAttribute("aria-label", "Enable output");
  const remove = el("button", "btn btn-small btn-ghost", "×");
  remove.type = "button";
  remove.title = "Remove output row";
  remove.addEventListener("click", () => onRemove(element));
  const controls: HTMLElement[] = [
    label,
    code,
    unit,
    sign,
    formula,
    trade,
    note,
    enabled,
    remove,
  ];
  for (const control of controls) {
    const cell = el("td");
    cell.append(control);
    element.append(cell);
    control.addEventListener("input", onChange);
    control.addEventListener("change", onChange);
  }
  return { element, label, code, unit, sign, formula, trade, note, enabled };
}

export function ruleGridLine(row: RuleGridRow): string {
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
