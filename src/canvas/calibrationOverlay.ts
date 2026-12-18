import {
  activePageCalibration,
  isReferenceCalibration,
  pageCalibrations,
} from "../model/calibration";
import type { PageId, Point, Project } from "../model/types";
import { CALIBRATION_LABEL_ID, type LabelLayout } from "../model/labelLayout";
import { CALIBRATION_COLOR } from "./draftRenderer";

export function drawCalibrationOverlays(
  ctx: CanvasRenderingContext2D,
  project: Project,
  pageId: PageId | null,
  toScreen: (point: Point) => Point,
  labels: Map<string, LabelLayout>,
  drawLabelLayout: (context: CanvasRenderingContext2D, layout: LabelLayout) => void,
): void {
  if (!project.settings.showCalibration) return;
  const calibrations = pageCalibrations(project, pageId);
  const active = activePageCalibration(project, pageId);
  ctx.save();
  for (const entry of calibrations) {
    const isActive = entry.id === active?.id;
    const color = isActive ? CALIBRATION_COLOR : "rgba(45, 105, 125, 0.72)";
    if (entry.region?.length) {
      const region = entry.region.map(toScreen);
      ctx.beginPath();
      ctx.moveTo(region[0].x, region[0].y);
      for (const point of region.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.closePath();
      ctx.strokeStyle = color;
      ctx.lineWidth = isActive ? 1.8 : 1;
      ctx.setLineDash(isActive ? [6, 3] : [3, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = "11px sans-serif";
      ctx.fillStyle = color;
      ctx.fillText(entry.name, region[0].x + 5, region[0].y - 5);
    }
    if (!isReferenceCalibration(entry.calibration)) continue;
    const p1 = toScreen(entry.calibration.p1);
    const p2 = toScreen(entry.calibration.p2);
    ctx.strokeStyle = color;
    ctx.lineWidth = isActive ? 1.5 : 1;
    ctx.setLineDash(isActive ? [6, 4] : [3, 4]);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const point of [p1, p2]) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, isActive ? 4.5 : 3, 0, Math.PI * 2);
      ctx.fillStyle = "#1a2024";
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    if (!isActive) {
      ctx.font = "11px sans-serif";
      ctx.fillStyle = color;
      ctx.fillText(entry.name, (p1.x + p2.x) / 2 + 5, (p1.y + p2.y) / 2 - 5);
    }
  }
  const calibrationLabel = labels.get(CALIBRATION_LABEL_ID);
  if (calibrationLabel && active && isReferenceCalibration(active.calibration)) {
    drawLabelLayout(ctx, calibrationLabel);
  }
  ctx.restore();
}
