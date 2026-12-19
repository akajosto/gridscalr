const MAX_COORDINATE = 1_000_000_000_000;
const FULL_TURN = Math.PI * 2;

export interface DxfPair {
  code: number;
  value: string;
}

export interface DxfEntity {
  type: string;
  pairs: DxfPair[];
}

export interface Point {
  x: number;
  y: number;
}

export type DxfRgb = readonly [number, number, number];

export type DrawCommand =
  | {
      kind: "polyline";
      points: Point[];
      closed: boolean;
      color: DxfRgb;
      lineWeightMm: number;
    }
  | { kind: "fill"; loops: Point[][]; color: DxfRgb }
  | {
      kind: "text";
      point: Point;
      text: string;
      height: number;
      rotation: number;
      widthFactor: number;
      fitWidth?: number;
      color: DxfRgb;
    }
  | { kind: "point"; point: Point; color: DxfRgb };

export interface DxfConversion {
  bytes: Uint8Array;
  entityCount: number;
  skippedEntityTypes: string[];
  unitCode: number | null;
  unitName: string;
  pointsPerDrawingUnit: number | null;
  pageUserUnit: number;
  pageWidthPoints: number;
  pageHeightPoints: number;
  renderedHatchCount: number;
}

function parsePairs(bytes: Uint8Array): DxfPair[] {
  if (bytes.byteLength > MAX_DXF_DRAWING_BYTES) {
    throw new Error(t("dxf.tooLarge"));
  }
  const signature = new TextDecoder().decode(bytes.subarray(0, 18));
  if (signature.startsWith("AutoCAD Binary DXF")) {
    throw new Error(t("dxf.binaryUnsupported"));
  }
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length < 4) throw new Error(t("dxf.invalid"));
  const pairs: DxfPair[] = [];
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const code = Number(lines[index].trim());
    if (!Number.isInteger(code)) {
      throw new Error(t("dxf.invalidGroupCode", { line: index + 1 }));
    }
    pairs.push({ code, value: lines[index + 1].trimEnd() });
    if (pairs.length > MAX_DXF_ENTITIES * 20) {
      throw new Error(t("dxf.tooMuchEntityData"));
    }
  }
  return pairs;
}

function first(entity: DxfEntity, code: number): string | undefined {
  return entity.pairs.find((pair) => pair.code === code)?.value;
}

function numeric(entity: DxfEntity, code: number, fallback = 0): number {
  const value = Number(first(entity, code));
  return Number.isFinite(value) ? value : fallback;
}

function point(entity: DxfEntity, xCode: number, yCode: number): Point | null {
  const x = first(entity, xCode);
  const y = first(entity, yCode);
  if (x === undefined || y === undefined) return null;
  const result = { x: Number(x), y: Number(y) };
  return Number.isFinite(result.x) &&
    Number.isFinite(result.y) &&
    Math.abs(result.x) <= MAX_COORDINATE &&
    Math.abs(result.y) <= MAX_COORDINATE
    ? result
    : null;
}

function repeatedPoints(entity: DxfEntity, xCode: number, yCode: number): Point[] {
  const points: Point[] = [];
  let x: number | undefined;
  for (const pair of entity.pairs) {
    if (pair.code === xCode) {
      const value = Number(pair.value);
      x = Number.isFinite(value) ? value : undefined;
    } else if (pair.code === yCode && x !== undefined) {
      const y = Number(pair.value);
      if (Number.isFinite(y) && Math.abs(x) <= MAX_COORDINATE && Math.abs(y) <= MAX_COORDINATE) {
        points.push({ x, y });
      }
      x = undefined;
    }
  }
  return points;
}

interface BulgedVertex {
  point: Point;
  bulge: number;
}

function bulgedVertices(
  entity: DxfEntity,
  xCode: number,
  yCode: number,
  bulgeCode: number,
): BulgedVertex[] {
  const vertices: BulgedVertex[] = [];
  let current: { x?: number; y?: number; bulge: number } | null = null;
  const commit = () => {
    if (
      current &&
      current.x !== undefined &&
      current.y !== undefined &&
      Math.abs(current.x) <= MAX_COORDINATE &&
      Math.abs(current.y) <= MAX_COORDINATE
    ) {
      vertices.push({ point: { x: current.x, y: current.y }, bulge: current.bulge });
    }
  };
  for (const pair of entity.pairs) {
    if (pair.code === xCode) {
      commit();
      const x = Number(pair.value);
      current = { x: Number.isFinite(x) ? x : undefined, bulge: 0 };
    } else if (current && pair.code === yCode) {
      const y = Number(pair.value);
      current.y = Number.isFinite(y) ? y : undefined;
    } else if (current && pair.code === bulgeCode) {
      const bulge = Number(pair.value);
      current.bulge = Number.isFinite(bulge) ? bulge : 0;
    }
  }
  commit();
  return vertices;
}

/** Expands DXF polyline bulges into finely sampled circular arcs. */
function pointsFromBulges(vertices: readonly BulgedVertex[], closed: boolean): Point[] {
  if (vertices.length < 2) return vertices.map((vertex) => vertex.point);
  const result: Point[] = [{ ...vertices[0].point }];
  const segmentCount = closed ? vertices.length : vertices.length - 1;
  for (let index = 0; index < segmentCount; index += 1) {
    const start = vertices[index].point;
    const end = vertices[(index + 1) % vertices.length].point;
    const bulge = vertices[index].bulge;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-9 || Math.abs(bulge) < 1e-8) {
      result.push({ ...end });
      continue;
    }
    const sweep = 4 * Math.atan(bulge);
    const offset = (chord * (1 - bulge * bulge)) / (4 * bulge);
    const center = {
      x: (start.x + end.x) / 2 - (dy / chord) * offset,
      y: (start.y + end.y) / 2 + (dx / chord) * offset,
    };
    const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
    const steps = Math.max(2, Math.ceil((Math.abs(sweep) / FULL_TURN) * 512));
    for (let step = 1; step <= steps; step += 1) {
      const angle = startAngle + (sweep * step) / steps;
      result.push({
        x: center.x + Math.cos(angle) * Math.hypot(start.x - center.x, start.y - center.y),
        y: center.y + Math.sin(angle) * Math.hypot(start.x - center.x, start.y - center.y),
      });
    }
  }
  return result;
}

function normalizeAngle(value: number): number {
  return ((value % FULL_TURN) + FULL_TURN) % FULL_TURN;
}

function sampleArc(center: Point, radius: number, start: number, end: number): Point[] {
  const first = normalizeAngle(start);
  let finish = normalizeAngle(end);
  if (finish <= first) finish += FULL_TURN;
  const segments = Math.max(16, Math.ceil(((finish - first) / FULL_TURN) * 512));
  return Array.from({ length: segments + 1 }, (_, index) => {
    const angle = first + ((finish - first) * index) / segments;
    return {
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    };
  });
}

function ellipsePoints(entity: DxfEntity): Point[] {
  const center = point(entity, 10, 20);
  const majorX = numeric(entity, 11);
  const majorY = numeric(entity, 21);
  const ratio = numeric(entity, 40, 1);
  if (
    !center ||
    ratio <= 0 ||
    ratio > 1_000_000 ||
    Math.abs(majorX) > MAX_COORDINATE ||
    Math.abs(majorY) > MAX_COORDINATE
  ) {
    return [];
  }
  const start = normalizeAngle(numeric(entity, 41, 0));
  let end = normalizeAngle(numeric(entity, 42, FULL_TURN));
  if (end <= start) end += FULL_TURN;
  const count = 512;
  return Array.from({ length: count + 1 }, (_, index) => {
    const angle = start + ((end - start) * index) / count;
    const minorX = -majorY * ratio;
    const minorY = majorX * ratio;
    return {
      x: center.x + majorX * Math.cos(angle) + minorX * Math.sin(angle),
      y: center.y + majorY * Math.cos(angle) + minorY * Math.sin(angle),
    };
  });
}

function cleanText(value: string): string {
  return value
    .replace(/\\P/g, "\n")
    .replace(/\\[A-Za-z][^;]*;/g, "")
    .replace(/[^\x20-\x7e\n\t]/g, "?")
    .trim();
}


const ACI_COLORS: Readonly<Record<number, DxfRgb>> = {
  1: [255, 0, 0],
  2: [255, 255, 0],
  3: [0, 255, 0],
  4: [0, 255, 255],
  5: [0, 0, 255],
  6: [255, 0, 255],
  // ACI 7 is white on a dark CAD background; the converted PDF is white.
  7: [0, 0, 0],
  8: [128, 128, 128],
  9: [192, 192, 192],
  67: [66, 76, 38],
  252: [102, 102, 102],
};

function entityColor(entity: DxfEntity): DxfRgb {
  const trueColor = first(entity, 420);
  if (trueColor !== undefined) {
    const value = Number(trueColor);
    if (Number.isInteger(value) && value >= 0 && value <= 0xffffff) {
      return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
    }
  }
  const rawIndex = Number(first(entity, 62));
  const index =
    Number.isInteger(rawIndex) && rawIndex !== 0 && rawIndex !== 256 ? Math.abs(rawIndex) : 7;
  return ACI_COLORS[index] ?? [0, 0, 0];
}

function entityLineWeightMm(entity: DxfEntity): number {
  const value = Number(first(entity, 370));
  return Number.isFinite(value) && value >= 0 ? value / 100 : 0;
}

/** Reads SOLID HATCH polyline boundary loops, retaining holes for even-odd filling. */
function hatchLoops(entity: DxfEntity): Point[][] {
  const loops: Point[][] = [];
  let index = 0;
  while (index < entity.pairs.length) {
    if (entity.pairs[index].code !== 92) {
      index += 1;
      continue;
    }
    const flags = Number(entity.pairs[index].value);
    index += 1;
    if (!Number.isInteger(flags) || (flags & 2) === 0) {
      while (index < entity.pairs.length && entity.pairs[index].code !== 92) index += 1;
      continue;
    }

    let closed = false;
    const vertices: BulgedVertex[] = [];
    while (
      index < entity.pairs.length &&
      entity.pairs[index].code !== 92 &&
      ![75, 76, 98].includes(entity.pairs[index].code)
    ) {
      const pair = entity.pairs[index];
      if (pair.code === 73) {
        closed = Number(pair.value) === 1;
        index += 1;
        continue;
      }
      if (pair.code === 10) {
        const x = Number(pair.value);
        const yPair = entity.pairs[index + 1];
        if (
          Number.isFinite(x) &&
          yPair?.code === 20 &&
          Number.isFinite(Number(yPair.value))
        ) {
          const vertex: BulgedVertex = {
            point: { x, y: Number(yPair.value) },
            bulge: 0,
          };
          index += 2;
          if (entity.pairs[index]?.code === 42) {
            const bulge = Number(entity.pairs[index].value);
            if (Number.isFinite(bulge)) vertex.bulge = bulge;
            index += 1;
          }
          vertices.push(vertex);
          continue;
        }
      }
      index += 1;
    }
    if (closed && vertices.length >= 3) {
      const points = pointsFromBulges(vertices, true);
      if (points.length >= 4) loops.push(points);
    }
  }
  return loops;
}

export function toDxfDrawCommands(entities: readonly DxfEntity[]): {
  commands: DrawCommand[];
  skippedEntityTypes: string[];
} {
  const commands: DrawCommand[] = [];
  const skipped = new Set<string>();
  for (let index = 0; index < entities.length; index += 1) {
    const entity = entities[index];
    let points: Point[] = [];
    let closed = false;
    switch (entity.type) {
      case "LINE": {
        const start = point(entity, 10, 20);
        const end = point(entity, 11, 21);
        if (start && end) points = [start, end];
        break;
      }
      case "LWPOLYLINE": {
        closed = (numeric(entity, 70) & 1) === 1;
        points = pointsFromBulges(bulgedVertices(entity, 10, 20, 42), closed);
        // The final endpoint is explicitly included, including the closing
        // segment, so do not add a second straight closing chord below.
        closed = false;
        break;
      }
      case "POLYLINE": {
        closed = (numeric(entity, 70) & 1) === 1;
        let next = index + 1;
        const vertices: BulgedVertex[] = [];
        while (next < entities.length && entities[next].type === "VERTEX") {
          const vertex = point(entities[next], 10, 20);
          if (vertex) vertices.push({ point: vertex, bulge: numeric(entities[next], 42) });
          next += 1;
        }
        points = pointsFromBulges(vertices, closed);
        // Curved closing segments are already represented by the final point.
        closed = false;
        if (entities[next]?.type === "SEQEND") index = next;
        break;
      }
      case "VERTEX":
      case "SEQEND":
        continue;
      case "CIRCLE": {
        const center = point(entity, 10, 20);
        const radius = numeric(entity, 40);
        if (center && radius > 0 && radius <= MAX_COORDINATE) {
          points = sampleArc(center, radius, 0, Math.PI * 2);
          closed = true;
        }
        break;
      }
      case "ARC": {
        const center = point(entity, 10, 20);
        const radius = numeric(entity, 40);
        if (center && radius > 0 && radius <= MAX_COORDINATE) {
          points = sampleArc(
            center,
            radius,
            (numeric(entity, 50) * Math.PI) / 180,
            (numeric(entity, 51) * Math.PI) / 180,
          );
        }
        break;
      }
      case "ELLIPSE": {
        points = ellipsePoints(entity);
        const delta = numeric(entity, 42, Math.PI * 2) - numeric(entity, 41, 0);
        closed = Math.abs(delta) < 1e-5 || Math.abs(delta) >= Math.PI * 2 - 1e-5;
        break;
      }
      case "SPLINE": {
        const fit = repeatedPoints(entity, 11, 21);
        points = fit.length >= 2 ? fit : repeatedPoints(entity, 10, 20);
        closed = (numeric(entity, 70) & 1) === 1;
        break;
      }
      case "SOLID":
      case "TRACE":
      case "3DFACE":
        points = [10, 11, 12, 13]
          .map((code) => point(entity, code, code + 10))
          .filter((value): value is Point => value !== null);
        if (
          points.length > 1 &&
          points[points.length - 1].x === points[points.length - 2].x &&
          points[points.length - 1].y === points[points.length - 2].y
        ) {
          points.pop();
        }
        closed = true;
        break;
      case "HATCH": {
        if (first(entity, 2) === "SOLID" && (numeric(entity, 70) & 1) === 1) {
          const loops = hatchLoops(entity);
          if (loops.length) {
            commands.push({ kind: "fill", loops, color: entityColor(entity) });
          } else {
            skipped.add(entity.type);
          }
        } else {
          skipped.add(entity.type);
        }
        continue;
      }
      case "POINT": {
        const location = point(entity, 10, 20);
        if (location) {
          commands.push({ kind: "point", point: location, color: entityColor(entity) });
        }
        continue;
      }
      case "TEXT":
      case "MTEXT": {
        const location = point(entity, 10, 20);
        const text = cleanText(
          entity.pairs
            .filter((pair) => pair.code === 1 || (entity.type === "MTEXT" && pair.code === 3))
            .map((pair) => pair.value)
            .join(""),
        );
        if (location && text) {
          const alignment = entity.type === "TEXT" ? point(entity, 11, 21) : null;
          const justification = numeric(entity, 72);
          commands.push({
            kind: "text",
            point: location,
            text,
            height: Math.max(0.1, numeric(entity, 40, 2.5)),
            rotation: numeric(entity, 50),
            widthFactor: entity.type === "TEXT" ? Math.max(0.01, numeric(entity, 41, 1)) : 1,
            ...(justification === 5 && alignment
              ? { fitWidth: Math.hypot(alignment.x - location.x, alignment.y - location.y) }
              : {}),
            color: entityColor(entity),
          });
        }
        continue;
      }
      default:
        skipped.add(entity.type);
        continue;
    }
    if (points.length >= 2) {
      commands.push({
        kind: "polyline",
        points,
        closed,
        color: entityColor(entity),
        lineWeightMm: entityLineWeightMm(entity),
      });
    }
  }
  return { commands, skippedEntityTypes: [...skipped].sort() };
}

