/** Project-level count-type and reusable preset types. */
export type CountType = string;
export type CountGlyph = "door" | "window" | "radiator" | "fixture" | "other";
export type CountSummaryRole = "door" | "window" | "fixture" | "other";

/** One count type available in the project. Order is display order. */
export interface CountTypeDef {
  /** Stable id stored on count items. Never reused. */
  id: CountType;
  /** Editable display name, unique per project, case-insensitive. */
  label: string;
  /** One of the built-in count glyphs. */
  glyph: CountGlyph;
  /** Schema 28: optional role used by the summary cards. Never inferred. */
  summaryRole?: CountSummaryRole;
  /** Next per-type object number; persists the high-water mark so deleted numbers are never reused. */
  nextSequence?: number;
}

/** Reusable count settings: type, category, room and default pieces. */
export interface CountPreset {
  id: string;
  countType: CountType;
  categoryId: string;
  room: string;
  quantity: number;
}
