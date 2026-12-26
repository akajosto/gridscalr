/** Schema 31 → 32: user-defined QS element definitions and item parameter overrides. */
export interface Schema32MigrationResult {
  droppedElementDefinitions: number;
  droppedBoqItems: number;
  droppedMarkupBoqLinks: number;
}

export function migrateToSchema32(
  raw: Record<string, unknown>,
  schemaVersion: number,
): Schema32MigrationResult {
  if (schemaVersion >= 32)
    return { droppedElementDefinitions: 0, droppedBoqItems: 0, droppedMarkupBoqLinks: 0 };
  const droppedElementDefinitions = Array.isArray(raw.elementDefinitions)
    ? raw.elementDefinitions.length
    : raw.elementDefinitions === undefined
      ? 0
      : 1;
  const droppedBoqItems = Array.isArray(raw.boqItems)
    ? raw.boqItems.length
    : raw.boqItems === undefined
      ? 0
      : 1;
  delete raw.elementDefinitions;
  delete raw.boqItems;
  let droppedMarkupBoqLinks = 0;
  if (Array.isArray(raw.layers)) {
    for (const layer of raw.layers) {
      if (typeof layer !== "object" || layer === null) continue;
      const items = (layer as { items?: unknown }).items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const links = (item as Record<string, unknown>).boqLinks;
        droppedMarkupBoqLinks += Array.isArray(links) ? links.length : links === undefined ? 0 : 1;
        delete (item as Record<string, unknown>).boqLinks;
        delete (item as Record<string, unknown>).elementDefinitionId;
        delete (item as Record<string, unknown>).elementParameters;
      }
    }
  }
  return { droppedElementDefinitions, droppedBoqItems, droppedMarkupBoqLinks };
}
