import { projectBoqQuantityContributions } from "../../model/elementQuantities";
import type { Project } from "../../model/types";
import { store } from "../../state/store";
import { showModal } from "../../ui/dialogs";
import { clear, el, option } from "../../ui/dom";

function cell(row: HTMLElement, value: string, header = false): void {
  const entry = el(header ? "th" : "td");
  if (header) entry.scope = "col";
  entry.textContent = value;
  row.append(entry);
}

function number(value: number): string {
  return value.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

function pageLabel(project: Project, pageId?: string): string {
  if (!pageId) return "—";
  const index = project.pages.findIndex((page) => page.id === pageId);
  if (index < 0) return "Unknown page";
  const name = project.pages[index].state?.name;
  return name ? `Page ${index + 1} · ${name}` : `Page ${index + 1}`;
}

/**
 * Read-only BOQ schedule: totals are calculated from explicit markup links and
 * element rules. The detailed register keeps each signed source auditable.
 */
export function openBoqScheduleDialog(): void {
  const initial = store.project;
  if (!initial) return;
  const body = el("div", "form-stack");
  const filterField = el("label", "field");
  filterField.append(el("span", "field-label", "Drawing page"));
  const pageFilter = el("select", "select");
  pageFilter.append(option("all", "All pages", true));
  initial.pages.forEach((page, index) => {
    const name = page.state?.name ? ` · ${page.state.name}` : "";
    pageFilter.append(option(page.id, `Page ${index + 1}${name}`));
  });
  filterField.append(pageFilter);
  body.append(filterField);
  const summaryTitle = el("h3", "", "BOQ item totals");
  const summaryWrap = el("div", "takeoff-object-table-wrap");
  const summaryTable = el("table", "takeoff-object-table");
  const summaryHead = el("thead");
  const summaryHeadRow = el("tr");
  ["Item", "Description", "Trade", "Unit", "Additions", "Deductions", "Net", "Sources"].forEach(
    (label) => cell(summaryHeadRow, label, true),
  );
  summaryHead.append(summaryHeadRow);
  const summaryBody = el("tbody");
  summaryTable.append(summaryHead, summaryBody);
  summaryWrap.append(summaryTable);

  const detailTitle = el("h3", "", "Quantity source audit");
  const detailWrap = el("div", "takeoff-object-table-wrap");
  const detailTable = el("table", "takeoff-object-table");
  const detailHead = el("thead");
  const detailHeadRow = el("tr");
  ["Page", "BOQ item", "Source", "Output", "Formula", "Parameters", "Sign", "Quantity"].forEach(
    (label) => cell(detailHeadRow, label, true),
  );
  detailHead.append(detailHeadRow);
  const detailBody = el("tbody");
  detailTable.append(detailHead, detailBody);
  detailWrap.append(detailTable);

  const status = el("p", "settings-note");
  body.append(summaryTitle, summaryWrap, detailTitle, detailWrap, status);

  const render = (): void => {
    const project = store.project;
    if (!project) return;
    clear(summaryBody);
    clear(detailBody);
    try {
      const contributions = projectBoqQuantityContributions(project, {
        page: pageFilter.value === "all" ? "all" : pageFilter.value,
      });
      for (const boq of project.boqItems) {
        const rows = contributions.filter((entry) => entry.boqItemId === boq.id);
        const additions = rows.reduce(
          (total, entry) => total + (entry.quantity > 0 ? entry.quantity : 0),
          0,
        );
        const deductions = rows.reduce(
          (total, entry) => total + (entry.quantity < 0 ? Math.abs(entry.quantity) : 0),
          0,
        );
        const row = el("tr");
        cell(row, boq.code);
        cell(row, boq.description);
        cell(row, boq.trade ?? "");
        cell(row, boq.unit);
        cell(row, number(additions));
        cell(row, number(deductions));
        cell(row, number(additions - deductions));
        cell(row, String(rows.length));
        summaryBody.append(row);
      }
      for (const contribution of contributions) {
        const boq = project.boqItems.find((entry) => entry.id === contribution.boqItemId);
        const parameters = Object.entries(contribution.parameters)
          .map(([key, value]) => `${key}=${value}${contribution.inputUnits[key] ? ` ${contribution.inputUnits[key]}` : ""}`)
          .join("; ");
        const row = el("tr");
        cell(row, pageLabel(project, contribution.pageId));
        cell(row, boq?.code ?? `Missing: ${contribution.boqItemId}`);
        cell(row, contribution.sourceKind === "element" ? "Element marker" : "Measured markup");
        cell(row, contribution.outputLabel);
        cell(row, contribution.formula);
        cell(row, parameters);
        cell(row, contribution.sign === "deduct" ? "−" : "+");
        cell(row, `${number(Math.abs(contribution.quantity))} ${contribution.unit}`);
        detailBody.append(row);
      }
      status.textContent = `${contributions.length} explicit quantity contributions · ${project.boqItems.length} BOQ items. Unlinked measurements and disabled rules are not included.`;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Unable to calculate the BOQ schedule.";
    }
  };
  pageFilter.addEventListener("change", render);
  render();
  void showModal({
    title: "BOQ quantity schedule",
    subtitle: "User-linked measured quantities and element-generated outputs, with source formulas and signed contributions.",
    body,
    extraWide: true,
    actions: [{ label: "Close", value: "close" }],
  });
}

export function boqScheduleButton(): HTMLButtonElement {
  const button = el("button", "btn btn-small", "BOQ schedule");
  button.type = "button";
  button.addEventListener("click", openBoqScheduleDialog);
  return button;
}
