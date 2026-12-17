import type { Point } from "./types";

export type AreaMode = "add" | "subtract";
export type AreaShape = "polygon" | "rectangle" | "ellipse";
export type HighlightShape = "stroke" | "rectangle" | "polygon";
export type AreaContourRole = "add" | "hole";

/** An additional closed boundary attached to one area takeoff item. */
export interface AreaContour {
  id: string;
  role: AreaContourRole;
  points: Point[];
}
