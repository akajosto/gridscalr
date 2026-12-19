import { t } from "../i18n";
import {
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  StandardFonts,
  closePath,
  concatTransformationMatrix,
  degrees,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingRgbColor,
} from "pdf-lib";

export const MAX_DXF_DRAWING_BYTES = 100 * 1024 * 1024;
export const MAX_DXF_ENTITIES = 100_000;
const MAX_PAGE_POINTS = 14_000;
const MAX_PDF_USER_UNIT = 75_000;
const PAGE_MARGIN = 18;
const MAX_COORDINATE = 1_000_000_000_000;
const FULL_TURN = Math.PI * 2;

interface DxfPair {
  code: number;
  value: string;
}

interface DxfEntity {
  type: string;
  pairs: DxfPair[];
}

interface Point {
  x: number;
  y: number;
}

type DxfRgb = readonly [number, number, number];

type DrawCommand =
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

interface DxfUnit {
  code: number | null;
  name: string;
  pointsPerUnit: number | null;
}

const DXF_UNITS: Readonly<Record<number, { name: string; pointsPerUnit: number }>> = {
  1: { name: "inches", pointsPerUnit: 72 },
  2: { name: "feet", pointsPerUnit: 864 },
  3: { name: "miles", pointsPerUnit: 4_561_920 },
  4: { name: "millimetres", pointsPerUnit: 72 / 25.4 },
  5: { name: "centimetres", pointsPerUnit: 72 / 2.54 },
  6: { name: "metres", pointsPerUnit: 72 / 0.0254 },
  7: { name: "kilometres", pointsPerUnit: 72_000 / 0.0254 },
  8: { name: "microinches", pointsPerUnit: 72e-6 },
  9: { name: "mils", pointsPerUnit: 0.072 },
  10: { name: "yards", pointsPerUnit: 2_592 },
  12: { name: "nanometres", pointsPerUnit: (72 / 0.0254) * 1e-9 },
  13: { name: "microns", pointsPerUnit: (72 / 0.0254) * 1e-6 },
  14: { name: "decimetres", pointsPerUnit: (72 / 0.0254) * 0.1 },
  15: { name: "decametres", pointsPerUnit: (72 / 0.0254) * 10 },
  16: { name: "hectometres", pointsPerUnit: (72 / 0.0254) * 100 },
  17: { name: "gigametres", pointsPerUnit: (72 / 0.0254) * 1e9 },
};

/** Reads $INSUNITS from the DXF HEADER. A unitless file cannot define a physical paper scale. */
function dxfDrawingUnit(pairs: readonly DxfPair[]): DxfUnit {
  for (let index = 0; index + 1 < pairs.length; index += 1) {
    if (pairs[index].code !== 9 || pairs[index].value !== "$INSUNITS") continue;
    const value = pairs[index + 1]?.code === 70 ? pairs[index + 1].value : undefined;
    const code = value === undefined ? null : Number(value);
    if (code === 0) return { code: 0, name: "unitless", pointsPerUnit: null };
    const unit = Number.isInteger(code) ? DXF_UNITS[code as number] : undefined;
    return unit
      ? { code: code as number, name: unit.name, pointsPerUnit: unit.pointsPerUnit }
      : {
          code: Number.isInteger(code) ? (code as number) : null,
          name: "unknown",
          pointsPerUnit: null,
        };
  }
  return { code: null, name: "unitless", pointsPerUnit: null };
}

function entityRecords(pairs: readonly DxfPair[]): DxfEntity[] {
  const entities: DxfEntity[] = [];
  let inEntities = false;
  let foundEntities = false;
  let index = 0;
  while (index < pairs.length) {
    const pair = pairs[index];
    if (pair.code === 0 && pair.value === "SECTION") {
      const section = pairs[index + 1];
      inEntities = section?.code === 2 && section.value === "ENTITIES";
      if (inEntities) foundEntities = true;
      index += 2;
      continue;
    }
    if (inEntities && pair.code === 0 && pair.value === "ENDSEC") {
      inEntities = false;
      index += 1;
      continue;
    }
    if (!inEntities || pair.code !== 0) {
      index += 1;
      continue;
    }
    const type = pair.value.toUpperCase();
    index += 1;
    const values: DxfPair[] = [];
    while (index < pairs.length && pairs[index].code !== 0) {
      values.push(pairs[index]);
      index += 1;
    }
    entities.push({ type, pairs: values });
    if (entities.length > MAX_DXF_ENTITIES) {
      throw new Error(t("dxf.entityLimitExceeded", { count: MAX_DXF_ENTITIES.toLocaleString() }));
    }
  }
  if (!foundEntities) throw new Error(t("dxf.noEntitiesSection"));
  return entities;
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

function toCommands(entities: readonly DxfEntity[]): {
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

/** Converts common ASCII DXF model-space entities into a vector PDF sheet. */
export async function dxfDrawingToPdf(bytes: Uint8Array): Promise<DxfConversion> {
  const pairs = parsePairs(bytes);
  const unit = dxfDrawingUnit(pairs);
  const entities = entityRecords(pairs);
  const { commands, skippedEntityTypes } = toCommands(entities);
  if (!commands.length) {
    throw new Error(
      skippedEntityTypes.length
        ? t("dxf.noSupportedGeometryWithTypes", { entities: skippedEntityTypes.join(", ") })
        : t("dxf.noSupportedGeometry"),
    );
  }
  const bounds = commands.reduce(
    (current, command) => {
      const points = command.kind === "polyline" ? command.points : [command.point];
      for (const value of points) {
        current.minX = Math.min(current.minX, value.x);
        current.maxX = Math.max(current.maxX, value.x);
        current.minY = Math.min(current.minY, value.y);
        current.maxY = Math.max(current.maxY, value.y);
      }
      return current;
    },
    { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
  );
  const { minX, maxX, minY, maxY } = bounds;
  const drawingWidth = Math.max(1, maxX - minX);
  const drawingHeight = Math.max(1, maxY - minY);
  // Preserve physical drawing dimensions even when the PDF coordinate box must be reduced.
  const pointsPerDrawingUnit = unit.pointsPerUnit;
  const physicalUnit = pointsPerDrawingUnit ?? 1;
  const physicalWidth = drawingWidth * physicalUnit;
  const physicalHeight = drawingHeight * physicalUnit;
  // Keep ordinary drawings in physical PDF points. A non-unit PDF UserUnit
  // is only needed when the physical sheet would exceed the PDF page limit.
  const scale = Math.min(
    physicalUnit,
    MAX_PAGE_POINTS / Math.max(physicalWidth, physicalHeight),
  );
  const pageUserUnit = physicalUnit / scale;
  if (!Number.isFinite(pageUserUnit) || pageUserUnit > MAX_PDF_USER_UNIT) {
    throw new Error(t("dxf.extentTooLargeForPhysicalScale"));
  }
  const margin = PAGE_MARGIN / pageUserUnit;
  const width = drawingWidth * scale + margin * 2;
  const height = drawingHeight * scale + margin * 2;

  const pdf = await PDFDocument.create();
  pdf.setProducer("GridScalr");
  pdf.setCreator("GridScalr");
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  const page = pdf.addPage([width, height]);
  if (Math.abs(pageUserUnit - 1) > 1e-10) {
    page.node.set(PDFName.of("UserUnit"), PDFNumber.of(pageUserUnit));
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const map = (value: Point): Point => ({
    x: margin + (value.x - minX) * scale,
    y: margin + (value.y - minY) * scale,
  });

  const pdfColor = (color: DxfRgb) => rgb(color[0] / 255, color[1] / 255, color[2] / 255);
  for (const command of commands) {
    if (command.kind === "text") {
      const location = map(command.point);
      const size = command.height * scale;
      const naturalWidth = font.widthOfTextAtSize(command.text, size);
      const widthFactor = command.fitWidth
        ? (command.fitWidth * scale) / Math.max(naturalWidth, 1e-9)
        : command.widthFactor;
      const angle = (command.rotation * Math.PI) / 180;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const delta = widthFactor - 1;
      const a = 1 + delta * cosine * cosine;
      const b = delta * sine * cosine;
      const c = b;
      const d = 1 + delta * sine * sine;
      const e = location.x - a * location.x - c * location.y;
      const f = location.y - b * location.x - d * location.y;
      if (Math.abs(widthFactor - 1) > 1e-6) {
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e, f));
      }
      page.drawText(command.text, {
        x: location.x,
        y: location.y,
        size,
        font,
        color: pdfColor(command.color),
        rotate: degrees(command.rotation),
      });
      if (Math.abs(widthFactor - 1) > 1e-6) page.pushOperators(popGraphicsState());
      continue;
    }
    if (command.kind === "point") {
      const location = map(command.point);
      page.drawCircle({
        x: location.x,
        y: location.y,
        size: 0.5 / pageUserUnit,
        color: pdfColor(command.color),
      });
      continue;
    }
    if (command.kind === "fill") {
      page.pushOperators(
        pushGraphicsState(),
        setFillingRgbColor(
          command.color[0] / 255,
          command.color[1] / 255,
          command.color[2] / 255,
        ),
      );
      for (const loop of command.loops) {
        const points = loop.map(map);
        page.pushOperators(moveTo(points[0].x, points[0].y));
        for (let index = 1; index < points.length; index += 1) {
          page.pushOperators(lineTo(points[index].x, points[index].y));
        }
        page.pushOperators(closePath());
      }
      page.pushOperators(PDFOperator.of(PDFOperatorNames.FillEvenOdd), popGraphicsState());
      continue;
    }
    const points = command.points.map(map);
    const thickness = (command.lineWeightMm * 72) / 25.4 / pageUserUnit;
    for (let index = 1; index < points.length; index += 1) {
      page.drawLine({
        start: points[index - 1],
        end: points[index],
        thickness,
        color: pdfColor(command.color),
      });
    }
    if (command.closed && points.length > 2) {
      page.drawLine({
        start: points[points.length - 1],
        end: points[0],
        thickness,
        color: pdfColor(command.color),
      });
    }
  }

  const saved = await pdf.save({ useObjectStreams: false });
  return {
    bytes: saved instanceof Uint8Array ? saved : new Uint8Array(saved),
    entityCount: commands.length,
    skippedEntityTypes,
    renderedHatchCount: commands.filter((command) => command.kind === "fill").length,
    unitCode: unit.code,
    unitName: unit.name,
    pointsPerDrawingUnit,
    pageUserUnit,
    pageWidthPoints: width * pageUserUnit,
    pageHeightPoints: height * pageUserUnit,
  };
}
