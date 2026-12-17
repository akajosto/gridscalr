import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export const MAX_DXF_DRAWING_BYTES = 100 * 1024 * 1024;
export const MAX_DXF_ENTITIES = 100_000;
const MAX_PAGE_POINTS = 14_000;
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

type DrawCommand =
  | { kind: "polyline"; points: Point[]; closed: boolean }
  | { kind: "text"; point: Point; text: string; height: number }
  | { kind: "point"; point: Point };

export interface DxfConversion {
  bytes: Uint8Array;
  entityCount: number;
  skippedEntityTypes: string[];
}

function parsePairs(bytes: Uint8Array): DxfPair[] {
  if (bytes.byteLength > MAX_DXF_DRAWING_BYTES) {
    throw new Error("The DXF drawing exceeds the 100 MiB import limit.");
  }
  const signature = new TextDecoder().decode(bytes.subarray(0, 18));
  if (signature.startsWith("AutoCAD Binary DXF")) {
    throw new Error("Binary DXF files are not supported; save the drawing as ASCII DXF.");
  }
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length < 4) throw new Error("The DXF drawing is empty or invalid.");
  const pairs: DxfPair[] = [];
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const code = Number(lines[index].trim());
    if (!Number.isInteger(code)) {
      throw new Error(`Invalid DXF group code near line ${index + 1}.`);
    }
    pairs.push({ code, value: lines[index + 1].trimEnd() });
    if (pairs.length > MAX_DXF_ENTITIES * 20) {
      throw new Error("The DXF drawing contains too much entity data.");
    }
  }
  return pairs;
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
      throw new Error(
        `The DXF drawing exceeds the ${MAX_DXF_ENTITIES.toLocaleString()} entity limit.`,
      );
    }
  }
  if (!foundEntities) throw new Error("The DXF drawing has no ENTITIES section.");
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

function normalizeAngle(value: number): number {
  return ((value % FULL_TURN) + FULL_TURN) % FULL_TURN;
}

function sampleArc(center: Point, radius: number, start: number, end: number): Point[] {
  const first = normalizeAngle(start);
  let finish = normalizeAngle(end);
  if (finish <= first) finish += FULL_TURN;
  const segments = Math.max(16, Math.ceil(((finish - first) / FULL_TURN) * 64));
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
  const count = 64;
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
      case "LWPOLYLINE":
        points = repeatedPoints(entity, 10, 20);
        closed = (numeric(entity, 70) & 1) === 1;
        break;
      case "POLYLINE": {
        closed = (numeric(entity, 70) & 1) === 1;
        let next = index + 1;
        while (next < entities.length && entities[next].type === "VERTEX") {
          const vertex = point(entities[next], 10, 20);
          if (vertex) points.push(vertex);
          next += 1;
        }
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
      case "POINT": {
        const location = point(entity, 10, 20);
        if (location) commands.push({ kind: "point", point: location });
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
          commands.push({
            kind: "text",
            point: location,
            text,
            height: Math.max(0.1, numeric(entity, 40, 2.5)),
          });
        }
        continue;
      }
      default:
        skipped.add(entity.type);
        continue;
    }
    if (points.length >= 2) commands.push({ kind: "polyline", points, closed });
  }
  return { commands, skippedEntityTypes: [...skipped].sort() };
}

/** Converts common ASCII DXF model-space entities into a vector PDF sheet. */
export async function dxfDrawingToPdf(bytes: Uint8Array): Promise<DxfConversion> {
  const entities = entityRecords(parsePairs(bytes));
  const { commands, skippedEntityTypes } = toCommands(entities);
  if (!commands.length) {
    throw new Error(
      skippedEntityTypes.length
        ? `No supported DXF geometry was found. Unsupported entities: ${skippedEntityTypes.join(", ")}.`
        : "The DXF drawing contains no supported geometry.",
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
  const scale = Math.min(1, MAX_PAGE_POINTS / Math.max(drawingWidth, drawingHeight));
  const width = drawingWidth * scale + PAGE_MARGIN * 2;
  const height = drawingHeight * scale + PAGE_MARGIN * 2;

  const pdf = await PDFDocument.create();
  pdf.setProducer("GridScalr");
  pdf.setCreator("GridScalr");
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  const page = pdf.addPage([width, height]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const map = (value: Point): Point => ({
    x: PAGE_MARGIN + (value.x - minX) * scale,
    y: PAGE_MARGIN + (value.y - minY) * scale,
  });

  for (const command of commands) {
    if (command.kind === "text") {
      page.drawText(command.text, {
        x: map(command.point).x,
        y: map(command.point).y,
        size: Math.max(1.5, Math.min(48, command.height * scale)),
        font,
        color: rgb(0, 0, 0),
      });
      continue;
    }
    if (command.kind === "point") {
      const location = map(command.point);
      page.drawCircle({ x: location.x, y: location.y, size: 0.8, color: rgb(0, 0, 0) });
      continue;
    }
    const points = command.points.map(map);
    for (let index = 1; index < points.length; index += 1) {
      page.drawLine({
        start: points[index - 1],
        end: points[index],
        thickness: 0.5,
        color: rgb(0, 0, 0),
      });
    }
    if (command.closed && points.length > 2) {
      page.drawLine({
        start: points[points.length - 1],
        end: points[0],
        thickness: 0.5,
        color: rgb(0, 0, 0),
      });
    }
  }

  const saved = await pdf.save({ useObjectStreams: false });
  return {
    bytes: saved instanceof Uint8Array ? saved : new Uint8Array(saved),
    entityCount: commands.length,
    skippedEntityTypes,
  };
}
