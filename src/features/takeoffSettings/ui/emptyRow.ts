import { el } from "../../../ui/dom";

export function emptyRow(message: string): HTMLTableRowElement {
  const row = el("tr", "takeoff-object-empty");
  const cell = el("td");
  cell.colSpan = 4;
  cell.textContent = message;
  row.append(cell);
  return row;
}
