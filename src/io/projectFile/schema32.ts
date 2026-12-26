/** Schema 31 → 32: user-defined QS element definitions and item parameter overrides. */
export interface Schema32MigrationResult { droppedElementDefinitions: number; }

export function migrateToSchema32(
  raw: Record<string, unknown>,
  schemaVersion: number,
): Schema32MigrationResult {
  if (schemaVersion >= 32) return { droppedElementDefinitions: 0 };
  const droppedElementDefinitions = Array.isArray(raw.elementDefinitions)
    ? raw.elementDefinitions.length
    : raw.elementDefinitions === undefined ? 0 : 1;
  delete raw.elementDefinitions;
  delete raw.boqItems;
  if (Array.isArray(raw.layers)) {
    for (const layer of raw.layers) {
      if (typeof layer !== "object" || layer === null) continue;
      const items = (layer as { items?: unknown }).items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        delete (item as Record<string, unknown>).boqLinks;
        delete (item as Record<string, unknown>).elementDefinitionId;
        delete (item as Record<string, unknown>).elementParameters;
      }
    }
  }
  return { droppedElementDefinitions };
}
