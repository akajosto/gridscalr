import { polygonArea } from "../model/geometry";
import type { Point } from "../model/types";

export interface MagicFillOptions {
  /** Grayscale cutoff: pixels darker than this are treated as boundary ink. */
  threshold?: number;
  /** Closes one-pixel breaks in linework when set to 1. */
  gapTolerance?: 0 | 1;
  /** Hard pixel limit to keep the fill bounded in memory. */
  maxPixels?: number;
}

export interface MagicFillContour {
  role: "add" | "hole";
  points: Point[];
}

export interface MagicFillResult {
  contours: MagicFillContour[];
  filledPixels: number;
}

export type MagicFillError =
  "invalid-image" | "seed-on-boundary" | "open-boundary" | "too-large" | "no-contour";

export type MagicFillOutcome =
  { ok: true; result: MagicFillResult } | { ok: false; reason: MagicFillError };

interface Edge {
  end: number;
  direction: number;
}

function luminance(r: number, g: number, b: number): number {
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

function closeOnePixelGaps(mask: Uint8Array, width: number, height: number): Uint8Array {
  const horizontalDilated = new Uint8Array(mask.length);
  const dilated = new Uint8Array(mask.length);
  const horizontalEroded = new Uint8Array(mask.length);
  const closed = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const index = row + x;
      horizontalDilated[index] = mask[index - 1] | mask[index] | mask[index + 1];
    }
  }
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const index = row + x;
      dilated[index] =
        horizontalDilated[index - width] |
        horizontalDilated[index] |
        horizontalDilated[index + width];
    }
  }
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const index = row + x;
      horizontalEroded[index] = dilated[index - 1] & dilated[index] & dilated[index + 1];
    }
  }
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const index = row + x;
      closed[index] =
        horizontalEroded[index - width] & horizontalEroded[index] & horizontalEroded[index + width];
    }
  }
  for (let x = 0; x < width; x += 1) {
    closed[x] = 1;
    closed[(height - 1) * width + x] = 1;
  }
  for (let y = 0; y < height; y += 1) {
    closed[y * width] = 1;
    closed[y * width + width - 1] = 1;
  }
  return closed;
}

function encodeVertex(x: number, y: number, width: number): number {
  return y * (width + 1) + x;
}

function signedPixelArea(points: Point[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function simplifyClosed(points: Point[], epsilon = 0.5): Point[] {
  if (points.length <= 3) return points;
  const kept: Point[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const previous = points[(i + points.length - 1) % points.length];
    const current = points[i];
    const next = points[(i + 1) % points.length];
    const cross =
      (current.x - previous.x) * (next.y - current.y) -
      (current.y - previous.y) * (next.x - current.x);
    const lengthA = Math.hypot(current.x - previous.x, current.y - previous.y);
    const lengthB = Math.hypot(next.x - current.x, next.y - current.y);
    if (Math.abs(cross) > epsilon * Math.max(1, lengthA * lengthB)) kept.push(current);
  }
  if (kept.length < 3) return points;
  if (kept.length <= 500) return kept;
  const stride = kept.length / 500;
  return Array.from({ length: 500 }, (_, index) => kept[Math.floor(index * stride)]);
}

function traceContours(
  filled: Uint8Array,
  width: number,
  height: number,
  pageScale: number,
): MagicFillContour[] {
  const edges = new Map<number, Edge[]>();
  const addEdge = (start: number, end: number, direction: number): void => {
    const list = edges.get(start);
    const edge = { end, direction };
    if (list) list.push(edge);
    else edges.set(start, [edge]);
  };
  const isFilled = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && filled[y * width + x] === 1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isFilled(x, y)) continue;
      if (!isFilled(x, y - 1)) addEdge(encodeVertex(x, y, width), encodeVertex(x + 1, y, width), 0);
      if (!isFilled(x + 1, y))
        addEdge(encodeVertex(x + 1, y, width), encodeVertex(x + 1, y + 1, width), 1);
      if (!isFilled(x, y + 1))
        addEdge(encodeVertex(x + 1, y + 1, width), encodeVertex(x, y + 1, width), 2);
      if (!isFilled(x - 1, y)) addEdge(encodeVertex(x, y + 1, width), encodeVertex(x, y, width), 3);
    }
  }

  const loops: Point[][] = [];
  while (edges.size) {
    const start = edges.keys().next().value as number;
    let current = start;
    let previousDirection = -1;
    const loop: Point[] = [];
    let closed = false;
    for (let step = 0; step < 4 * filled.length + 4; step += 1) {
      loop.push({ x: current % (width + 1), y: Math.floor(current / (width + 1)) });
      const choices = edges.get(current);
      if (!choices?.length) break;
      let choiceIndex = 0;
      if (previousDirection >= 0 && choices.length > 1) {
        const preference = [
          (previousDirection + 1) % 4,
          previousDirection,
          (previousDirection + 3) % 4,
          (previousDirection + 2) % 4,
        ];
        const found = preference.find((direction) =>
          choices.some((edge) => edge.direction === direction),
        );
        if (found !== undefined)
          choiceIndex = choices.findIndex((edge) => edge.direction === found);
      }
      const [edge] = choices.splice(choiceIndex, 1);
      if (!choices.length) edges.delete(current);
      current = edge.end;
      previousDirection = edge.direction;
      if (current === start) {
        closed = true;
        break;
      }
    }
    if (closed && loop.length >= 4) {
      const simplified = simplifyClosed(loop);
      loops.push(
        simplified.map((point) => ({
          x: point.x / pageScale,
          y: point.y / pageScale,
        })),
      );
    }
  }

  if (!loops.length) return [];
  const outerCandidates = loops.filter((loop) => signedPixelArea(loop) > 0);
  const outer = (outerCandidates.length ? outerCandidates : loops).sort(
    (a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)),
  )[0];
  const contours: MagicFillContour[] = [{ role: "add", points: outer }];
  for (const loop of loops) {
    if (loop === outer) continue;
    if (signedPixelArea(loop) < 0) contours.push({ role: "hole", points: loop });
  }
  return contours;
}

/**
 * Detects the connected drawing region around a seed pixel and returns editable
 * page-coordinate contours. The source bitmap is supplied by the PDF renderer.
 */
export function detectMagicFill(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  seed: Point,
  pageScale: number,
  options: MagicFillOptions = {},
): MagicFillOutcome {
  const total = width * height;
  const maxPixels = options.maxPixels ?? 8_000_000;
  if (
    width < 3 ||
    height < 3 ||
    total > maxPixels ||
    rgba.length < total * 4 ||
    !Number.isFinite(pageScale) ||
    pageScale <= 0
  ) {
    return { ok: false, reason: total > maxPixels ? "too-large" : "invalid-image" };
  }
  const threshold = Math.max(80, Math.min(250, options.threshold ?? 205));
  const mask = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const offset = i * 4;
    mask[i] =
      rgba[offset + 3] < 64 ||
      luminance(rgba[offset], rgba[offset + 1], rgba[offset + 2]) < threshold
        ? 1
        : 0;
  }
  mask[0] = 1;
  for (let x = 0; x < width; x += 1) {
    mask[x] = 1;
    mask[(height - 1) * width + x] = 1;
  }
  for (let y = 0; y < height; y += 1) {
    mask[y * width] = 1;
    mask[y * width + width - 1] = 1;
  }
  const boundary = options.gapTolerance === 1 ? closeOnePixelGaps(mask, width, height) : mask;
  let seedX = Math.round(seed.x);
  let seedY = Math.round(seed.y);
  const isOpen = (x: number, y: number): boolean =>
    x > 0 && y > 0 && x < width - 1 && y < height - 1 && boundary[y * width + x] === 0;
  if (!isOpen(seedX, seedY)) {
    let found = false;
    for (let radius = 1; radius <= 5 && !found; radius += 1) {
      for (let dy = -radius; dy <= radius && !found; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (isOpen(seedX + dx, seedY + dy)) {
            seedX += dx;
            seedY += dy;
            found = true;
            break;
          }
        }
      }
    }
    if (!found) return { ok: false, reason: "seed-on-boundary" };
  }

  const filled = new Uint8Array(total);
  const queue = new Int32Array(total);
  let read = 0;
  let write = 0;
  let touchesEdge = false;
  queue[write++] = seedY * width + seedX;
  filled[seedY * width + seedX] = 1;
  while (read < write) {
    const index = queue[read++];
    const x = index % width;
    const y = Math.floor(index / width);
    if (x <= 1 || y <= 1 || x >= width - 2 || y >= height - 2) touchesEdge = true;
    const left = index - 1;
    const right = index + 1;
    const above = index - width;
    const below = index + width;
    if (!filled[left] && !boundary[left]) {
      filled[left] = 1;
      queue[write++] = left;
    }
    if (!filled[right] && !boundary[right]) {
      filled[right] = 1;
      queue[write++] = right;
    }
    if (!filled[above] && !boundary[above]) {
      filled[above] = 1;
      queue[write++] = above;
    }
    if (!filled[below] && !boundary[below]) {
      filled[below] = 1;
      queue[write++] = below;
    }
    if (write > total * 0.7) return { ok: false, reason: "open-boundary" };
  }
  if (touchesEdge) return { ok: false, reason: "open-boundary" };
  const contours = traceContours(filled, width, height, pageScale);
  if (!contours.length || contours[0].points.length < 3) {
    return { ok: false, reason: "no-contour" };
  }
  return { ok: true, result: { contours, filledPixels: write } };
}
