import { makeId } from "../../model/calibration";
import type { BoqItemDefinition } from "../../model/elementQuantities";
import { setBoqItemRegister } from "../../model/commands/elementQuantities";
import { store } from "../../state/store";
import { showModal } from "../../ui/dialogs";
import { el } from "../../ui/dom";
import { toast } from "../../ui/toast";
import { openBoqScheduleDialog } from "./boqScheduleUi";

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

function boqText(items: readonly BoqItemDefinition[]): string {
  return items
    .map((item) => [item.id, item.code, item.description, item.trade ?? "", item.unit].join(" | "))
    .join("\n");
}

/** Project BOQ item register editor. IDs remain stable so existing links survive edits. */
export function openBoqItemsDialog(): void {
  const project = store.project;
  if (!project || store.readOnly) return;
  const body = el("div", "form-stack");
  body.append(
    el(
      "p",
      "modal-message",
      "One row per BOQ destination: ID | item code | description | trade | unit. Keep the ID unchanged when editing an existing item.",
    ),
  );
  const input = textarea(boqText(project.boqItems), 12);
  body.append(field("BOQ items", input));
  void showModal({
    title: "BOQ item register",
    subtitle:
      "Create the destinations used by manual measurements and element-generated quantities.",
    body,
    extraWide: true,
    actions: [
      { label: "Cancel", value: "cancel", ghost: true },
      { label: "Save BOQ items", value: "save", primary: true },
    ],
    onValidate: () => {
      const codes = new Set<string>();
      const ids = new Set<string>();
      const lines = input.value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      for (const [index, line] of lines.entries()) {
        const parts = line.split("|").map((part) => part.trim());
        if (parts.length !== 5 || !parts[1] || !parts[2] || !parts[4]) {
          return `Line ${index + 1}: enter ID | code | description | trade | unit.`;
        }
        if (parts[0] && !/^[A-Za-z0-9_-]+$/.test(parts[0])) {
          return `Line ${index + 1}: BOQ ID may contain only letters, numbers, underscores and hyphens.`;
        }
        if ((parts[0] && ids.has(parts[0])) || codes.has(parts[1].toLocaleLowerCase())) {
          return `Line ${index + 1}: BOQ IDs and item codes must be unique.`;
        }
        if (parts[0]) ids.add(parts[0]);
        codes.add(parts[1].toLocaleLowerCase());
      }
      const proposedById = new Map(
        lines.flatMap((line) => {
          const [id, code, description, trade, unit] = line.split("|").map((part) => part.trim());
          return id ? [[id, { code, description, trade, unit }] as const] : [];
        }),
      );
      const linkedDestinations = new Map<string, string>();
      for (const definition of project.elementDefinitions) {
        for (const rule of definition.outputs) {
          if (rule.boqItemId) {
            linkedDestinations.set(rule.boqItemId, `${definition.label} · ${rule.label}`);
          }
        }
      }
      for (const layer of project.layers) {
        for (const item of layer.items) {
          for (const link of item.boqLinks ?? []) {
            linkedDestinations.set(link.boqItemId, `${item.label ?? item.id} · ${link.label}`);
          }
        }
      }
      for (const [id, source] of linkedDestinations) {
        const current = project.boqItems.find((item) => item.id === id);
        const proposed = proposedById.get(id);
        if (current && !proposed) {
          return `Cannot remove BOQ item ${current.code}: it is still linked to ${source}. Reassign or unlink the QS rule first.`;
        }
        if (current && proposed && current.unit !== proposed.unit) {
          return `Cannot change unit for BOQ item ${current.code} while linked to ${source}. Update the linked rule and source quantities first.`;
        }
      }
      return null;
    },
  }).then((value) => {
    if (value !== "save") return;
    const items = input.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [id, code, description, trade, unit] = line.split("|").map((part) => part.trim());
        return { id: id || makeId("boq"), code, description, trade, unit };
      });
    store.mutate((next) => setBoqItemRegister(next, items), "change");
    toast("BOQ item register saved.", "success");
  });
}

export function boqItemsButton(): HTMLButtonElement {
  const button = el("button", "btn btn-small");
  button.type = "button";
  button.textContent = "BOQ items";
  button.addEventListener("click", openBoqItemsDialog);
  return button;
}

/** Adjacent BOQ register and live schedule actions for the Takeoff Objects workspace. */
export function boqItemsActions(): HTMLElement {
  const actions = el("div", "input-row takeoff-boq-actions");
  const register = boqItemsButton();
  const schedule = el("button", "btn btn-small", "BOQ schedule");
  schedule.type = "button";
  schedule.addEventListener("click", openBoqScheduleDialog);
  actions.append(register, schedule);
  return actions;
}
