import type {
  BoqItemDefinition,
  ElementDefinition,
  MarkupQuantityLink,
} from "../elementQuantities";
import { touch } from "./shared";
import type { Project } from "../types";

/** Replaces the project BOQ register as one undoable command. */
export function setBoqItemRegister(
  project: Project,
  items: BoqItemDefinition[],
): void {
  project.boqItems = items;
}

/** Inserts or replaces one count-typology QS definition by its stable ID. */
export function upsertElementDefinition(
  project: Project,
  definition: ElementDefinition,
): void {
  const index = project.elementDefinitions.findIndex((entry) => entry.id === definition.id);
  if (index < 0) project.elementDefinitions.push(definition);
  else project.elementDefinitions[index] = definition;
}

/** Sets the per-instance parameter overrides on one count marker. */
export function setElementInstanceParameters(
  project: Project,
  itemId: string,
  parameters: Record<string, number>,
): boolean {
  for (const layer of project.layers) {
    const item = layer.items.find((entry) => entry.id === itemId);
    if (!item || item.kind !== "count") continue;
    item.elementParameters = parameters;
    touch(item);
    return true;
  }
  return false;
}

/** Replaces the explicit BOQ destinations on one ordinary measurement. */
export function setMarkupBoqLinks(
  project: Project,
  itemId: string,
  links: MarkupQuantityLink[],
): boolean {
  for (const layer of project.layers) {
    const item = layer.items.find((entry) => entry.id === itemId);
    if (!item) continue;
    item.boqLinks = links.length ? links : undefined;
    touch(item);
    return true;
  }
  return false;
}
