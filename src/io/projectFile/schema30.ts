/**
 * Schema 29 → 30 migration.
 *
 * Named page calibrations and measurement calibration references are additive.
 * They are not meaningful in older files, so any such fields found in a
 * pre-30 project are removed and counted rather than silently reinterpreted.
 */

export interface Schema30MigrationResult {
  droppedPageCalibrations: number;
  droppedActivePageCalibrations: number;
  droppedItemCalibrationIds: number;
}

function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter(
      (entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null,
    );
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).filter(
      (entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null,
    );
  }
  return [];
}

export function migrateToSchema30(
  raw: Record<string, unknown>,
  schemaVersion: number,
): Schema30MigrationResult {
  if (schemaVersion >= 30) {
    return {
      droppedPageCalibrations: 0,
      droppedActivePageCalibrations: 0,
      droppedItemCalibrationIds: 0,
    };
  }

  let droppedPageCalibrations = 0;
  let droppedActivePageCalibrations = 0;
  for (const page of records(raw.pages)) {
    const state =
      typeof page.state === "object" && page.state !== null
        ? (page.state as Record<string, unknown>)
        : page;
    if (state.calibrations !== undefined) {
      droppedPageCalibrations += Array.isArray(state.calibrations)
        ? state.calibrations.length
        : 1;
      delete state.calibrations;
    }
    if (state.activeCalibrationId !== undefined) {
      droppedActivePageCalibrations += 1;
      delete state.activeCalibrationId;
    }
  }

  let droppedItemCalibrationIds = 0;
  for (const layer of records(raw.layers)) {
    for (const item of records(layer.items)) {
      if (item.calibrationId !== undefined) {
        droppedItemCalibrationIds += 1;
        delete item.calibrationId;
      }
    }
  }

  return {
    droppedPageCalibrations,
    droppedActivePageCalibrations,
    droppedItemCalibrationIds,
  };
}
