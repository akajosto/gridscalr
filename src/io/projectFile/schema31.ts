/**
 * Schema 30 → 31 migration.
 *
 * Compound polygon contours are introduced in schema 31. Older builds did
 * not understand holes or additive regions, so such fields in pre-31 files
 * are dropped rather than silently changing measured quantities.
 */

export interface Schema31MigrationResult {
  droppedItemAreaContours: number;
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null,
  );
}

export function migrateToSchema31(
  raw: Record<string, unknown>,
  schemaVersion: number,
): Schema31MigrationResult {
  if (schemaVersion >= 31) return { droppedItemAreaContours: 0 };
  let droppedItemAreaContours = 0;
  for (const layer of records(raw.layers)) {
    for (const item of records(layer.items)) {
      if (item.areaContours === undefined) continue;
      droppedItemAreaContours += Array.isArray(item.areaContours) ? item.areaContours.length : 1;
      delete item.areaContours;
    }
  }
  return { droppedItemAreaContours };
}
