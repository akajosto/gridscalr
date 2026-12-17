import { areaShapeOf } from "../../model/area";
import { constrainAngle, distance } from "../../model/geometry";
import { findItem, itemIsLocked } from "../../model/layers";
import { currentPageId } from "../../model/pages";
import { store } from "../../state/store";
import { t } from "../../i18n";
import { toast } from "../../ui/toast";
import type { CreationContext } from "./creation";
import type { Point } from "../../model/types";

/** Draws an additive region or hole into the selected polygon area. */
export function handleAreaContourCreation(
  page: Point,
  event: PointerEvent,
  context: CreationContext,
): boolean {
  const mode = store.ui.areaContourMode;
  if (!mode) return false;
  const project = store.project;
  const found = project ? findItem(project, mode.itemId) : undefined;
  if (
    !project ||
    !found ||
    found.item.kind !== "area" ||
    areaShapeOf(found.item) !== "polygon" ||
    found.item.pageId !== currentPageId(project, store.ui.page) ||
    itemIsLocked(found.item, found.layer)
  ) {
    toast(t("selection.areaContourTargetInvalid"), "warning");
    store.session.clearAreaContourMode();
    store.setTool("select");
    return true;
  }
  if (event.detail > 1) {
    context.finishDraft();
    return true;
  }
  let snapped = event.altKey ? page : context.snapPoint(page, mode.itemId);
  const draft = context.getDraft();
  if (draft && draft.kind === "area-contour" && draft.itemId === mode.itemId) {
    const last = draft.points[draft.points.length - 1];
    if (event.altKey) snapped = context.constrainAxis(last, page);
    else if (event.shiftKey) snapped = constrainAngle(last, snapped);
    if (draft.points.length >= 3 && distance(snapped, draft.points[0]) < 10 / context.viewZoom()) {
      context.finishDraft();
      return true;
    }
    if (distance(last, snapped) > 0.001) draft.points.push(snapped);
    draft.cursor = snapped;
  } else {
    context.setDraft({
      kind: "area-contour",
      itemId: mode.itemId,
      role: mode.role,
      points: [snapped],
      cursor: snapped,
    });
  }
  context.drawInteraction();
  return true;
}
