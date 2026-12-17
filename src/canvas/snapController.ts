import {
  collectSnapCandidates,
  excludeOwnSnapTargets,
  findSnap,
  orthoPoint,
  snapAlongAxis,
  type SnapCandidate,
  type SnapResult,
} from "../model/snap";
import type { PageId, Point, Project } from "../model/types";

/** Owns the page/revision cache and geometric constraints for canvas input. */
export class CanvasSnapController {
  private cache: {
    project: Project;
    revision: number;
    pageId: PageId;
    candidates: SnapCandidate[];
  } | null = null;

  private candidates(
    project: Project | null,
    pageId: PageId | null,
    revision: number,
  ): readonly SnapCandidate[] {
    if (!project || !pageId) return [];
    if (
      !this.cache ||
      this.cache.project !== project ||
      this.cache.revision !== revision ||
      this.cache.pageId !== pageId
    ) {
      this.cache = {
        project,
        revision,
        pageId,
        candidates: collectSnapCandidates(project, pageId),
      };
    }
    return this.cache.candidates;
  }

  snapPoint(
    point: Point,
    project: Project | null,
    pageId: PageId | null,
    revision: number,
    zoom: number,
    excludeItemId?: string,
  ): { point: Point; snap: SnapResult | null } {
    if (!project || !project.settings.snapToGeometry) return { point, snap: null };
    const all = this.candidates(project, pageId, revision);
    const candidates = excludeItemId ? excludeOwnSnapTargets(all, excludeItemId) : all;
    const snap = findSnap(point, candidates, project.settings.snapTolerancePx ?? 8, zoom);
    return { point: snap ? { ...snap.point } : point, snap };
  }

  constrainPolyline(
    last: Point,
    point: Point,
    free: boolean,
    project: Project | null,
    pageId: PageId | null,
    revision: number,
    zoom: number,
  ): { point: Point; snap: SnapResult | null } {
    if (free) return { point, snap: null };
    const candidates = this.candidates(project, pageId, revision);
    if (project?.settings.snapToGeometry) {
      const tolerance = project.settings.snapTolerancePx ?? 8;
      const along = snapAlongAxis(last, point, candidates, tolerance, zoom);
      if (along) return { point: { ...along.point }, snap: along };
      const anyAngle = findSnap(point, candidates, tolerance, zoom);
      if (anyAngle) return { point: { ...anyAngle.point }, snap: anyAngle };
    }
    return { point: orthoPoint(last, point), snap: null };
  }

  constrainAxis(
    last: Point,
    point: Point,
    project: Project | null,
    pageId: PageId | null,
    revision: number,
    zoom: number,
  ): { point: Point; snap: SnapResult | null } {
    if (project?.settings.snapToGeometry) {
      const result = snapAlongAxis(
        last,
        point,
        this.candidates(project, pageId, revision),
        project.settings.snapTolerancePx ?? 8,
        zoom,
      );
      if (result) return { point: { ...result.point }, snap: result };
    }
    return { point: orthoPoint(last, point), snap: null };
  }
}
