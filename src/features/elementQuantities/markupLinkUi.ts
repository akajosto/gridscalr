import { setMarkupBoqLinks } from "../../model/commands/elementQuantities";
import {
  type ElementParameterDefinition,
  type MarkupQuantityLink,
} from "../../model/elementQuantities";
import { measuredMarkupQuantity } from "../../model/quantity";
import { store } from "../../state/store";
import { showModal } from "../../ui/dialogs";
import { el } from "../../ui/dom";
import { toast } from "../../ui/toast";
import { parseQuantityOutputs } from "./ui";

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
        parseQuantityOutputs(outputText.value, parameters, project.boqItems, existing);
      } catch (error) {
        return error instanceof Error ? error.message : "Invalid BOQ link.";
      }
      return null;
    },
  }).then((value) => {
    if (value !== "save") return;
    try {
      const outputs = parseQuantityOutputs(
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
