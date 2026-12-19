import { t } from "../i18n";
import { toDxfDrawCommands, type DxfEntity, type DxfPair, type Point, type DrawCommand, type DxfRgb } from "./dxfEntities";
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

/** Converts common ASCII DXF model-space entities into a vector PDF sheet. */
export async function dxfDrawingToPdf(bytes: Uint8Array): Promise<DxfConversion> {
  const pairs = parsePairs(bytes);
  const unit = dxfDrawingUnit(pairs);
  const entities = entityRecords(pairs);
  const { commands, skippedEntityTypes } = toDxfDrawCommands(entities);
  if (!commands.length) {
    throw new Error(
      skippedEntityTypes.length
        ? t("dxf.noSupportedGeometryWithTypes", { entities: skippedEntityTypes.join(", ") })
        : t("dxf.noSupportedGeometry"),
    );
  }
  const bounds = commands.reduce(
    (current, command) => {
      const points =
        command.kind === "polyline"
          ? command.points
          : command.kind === "fill"
            ? command.loops.flat()
            : [command.point];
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
