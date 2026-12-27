import { describe, expect, it } from "vitest";
import { PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { unzlibSync } from "fflate";
import { dxfDrawingToPdf } from "../src/io/dxfDrawing";

const SIMPLE_DXF = [
  "0",
  "SECTION",
  "2",
  "ENTITIES",
  "0",
  "LINE",
  "10",
  "0",
  "20",
  "0",
  "11",
  "100",
  "21",
  "0",
  "0",
  "CIRCLE",
  "10",
  "50",
  "20",
  "50",
  "40",
  "10",
  "0",
  "LWPOLYLINE",
  "90",
  "4",
  "70",
  "1",
  "10",
  "0",
  "20",
  "0",
  "10",
  "100",
  "20",
  "0",
  "10",
  "100",
  "20",
  "100",
  "10",
  "0",
  "20",
  "100",
  "0",
  "TEXT",
  "10",
  "10",
  "20",
  "10",
  "40",
  "2.5",
  "1",
  "PLAN",
  "0",
  "ENDSEC",
  "0",
  "EOF",
].join("\n");

const SOLID_HATCH_DXF = [
  "0",
  "SECTION",
  "2",
  "HEADER",
  "9",
  "$INSUNITS",
  "70",
  "4",
  "0",
  "ENDSEC",
  "0",
  "SECTION",
  "2",
  "ENTITIES",
  "0",
  "HATCH",
  "8",
  "PDF_Solid Fills",
  "62",
  "7",
  "2",
  "SOLID",
  "70",
  "1",
  "71",
  "0",
  "91",
  "2",
  "92",
  "3",
  "72",
  "0",
  "73",
  "1",
  "93",
  "4",
  "10",
  "0",
  "20",
  "0",
  "10",
  "100",
  "20",
  "0",
  "10",
  "100",
  "20",
  "100",
  "10",
  "0",
  "20",
  "100",
  "97",
  "0",
  "92",
  "3",
  "72",
  "0",
  "73",
  "1",
  "93",
  "4",
  "10",
  "25",
  "20",
  "25",
  "10",
  "75",
  "20",
  "25",
  "10",
  "75",
  "20",
  "75",
  "10",
  "25",
  "20",
  "75",
  "97",
  "0",
  "75",
  "0",
  "76",
  "1",
  "98",
  "0",
  "0",
  "LINE",
  "62",
  "252",
  "370",
  "0",
  "10",
  "0",
  "20",
  "0",
  "11",
  "100",
  "21",
  "100",
  "0",
  "ENDSEC",
  "0",
  "EOF",
].join("\n");

function decodedPdfStreams(bytes: Uint8Array): string {
  const encoder = new TextEncoder();
  const streamMarker = encoder.encode("stream\n");
  const endMarker = encoder.encode("endstream");
  const find = (source: Uint8Array, target: Uint8Array, from: number): number => {
    outer: for (let index = from; index <= source.length - target.length; index += 1) {
      for (let offset = 0; offset < target.length; offset += 1) {
        if (source[index + offset] !== target[offset]) continue outer;
      }
      return index;
    }
    return -1;
  };
  const decoded: string[] = [];
  let cursor = 0;
  while (true) {
    const marker = find(bytes, streamMarker, cursor);
    if (marker < 0) break;
    const start = marker + streamMarker.length;
    const end = find(bytes, endMarker, start);
    if (end < 0) break;
    let dataEnd = end;
    if (bytes[dataEnd - 1] === 10) dataEnd -= 1;
    if (bytes[dataEnd - 1] === 13) dataEnd -= 1;
    try {
      decoded.push(new TextDecoder().decode(unzlibSync(bytes.subarray(start, dataEnd))));
    } catch {
      // Ignore non-Flate streams; this fixture's page content uses FlateDecode.
    }
    cursor = end + endMarker.length;
  }
  return decoded.join("\n");
}

describe("DXF drawing conversion", () => {
  it("converts common ASCII DXF entities into a vector PDF", async () => {
    const result = await dxfDrawingToPdf(new TextEncoder().encode(SIMPLE_DXF));
    expect(new TextDecoder().decode(result.bytes.subarray(0, 5))).toBe("%PDF-");
    expect(result.entityCount).toBe(4);
    expect(result.skippedEntityTypes).toEqual([]);
  });

  it(
    "preserves physical millimetre dimensions when fitting large DXF sheets to PDF limits",
    async () => {
      const dxf = [
        "0",
        "SECTION",
        "2",
        "HEADER",
        "9",
        "$INSUNITS",
        "70",
        "4",
        "0",
        "ENDSEC",
        "0",
        "SECTION",
        "2",
        "ENTITIES",
        "0",
        "LINE",
        "10",
        "0",
        "20",
        "0",
        "11",
        "10000",
        "21",
        "0",
        "0",
        "ENDSEC",
        "0",
        "EOF",
      ].join("\n");
      const result = await dxfDrawingToPdf(new TextEncoder().encode(dxf));
      const expectedDrawingWidth = 10_000 * (72 / 25.4);
      expect(result.unitCode).toBe(4);
      expect(result.unitName).toBe("millimetres");
      expect(result.pointsPerDrawingUnit).toBeCloseTo(72 / 25.4, 10);
      expect(result.pageUserUnit).toBeGreaterThan(1);
      expect(result.pageWidthPoints).toBeCloseTo(expectedDrawingWidth + 36, 5);
      const pdf = await PDFDocument.load(result.bytes);
      const page = pdf.getPages()[0];
      const userUnit = page.node.lookup(PDFName.of("UserUnit"), PDFNumber).asNumber();
      expect(page.getWidth() * userUnit).toBeCloseTo(expectedDrawingWidth + 36, 5);
    },
  );

  it("normalizes ordinary millimetre drawings into physical PDF points", async () => {
    const dxf = [
      "0",
      "SECTION",
      "2",
      "HEADER",
      "9",
      "$INSUNITS",
      "70",
      "4",
      "0",
      "ENDSEC",
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "LINE",
      "10",
      "0",
      "20",
      "0",
      "11",
      "100",
      "21",
      "0",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    const result = await dxfDrawingToPdf(new TextEncoder().encode(dxf));
    const expectedDrawingWidth = 100 * (72 / 25.4);
    expect(result.pageUserUnit).toBe(1);
    expect(result.pageWidthPoints).toBeCloseTo(expectedDrawingWidth + 36, 5);
  });

  it(
    "renders SOLID HATCH loops with even-odd holes and preserves ACI grey line colour",
    async () => {
      const result = await dxfDrawingToPdf(new TextEncoder().encode(SOLID_HATCH_DXF));
      const pdfText = decodedPdfStreams(result.bytes);
      expect(result.renderedHatchCount).toBe(1);
      expect(result.skippedEntityTypes).toEqual([]);
      expect(pdfText).toContain("f*");
      expect(pdfText).toContain("0.4 0.4 0.4 RG");
    },
  );

  it("reports unitless DXF files so physical manual scale is not silently assumed", async () => {
    const result = await dxfDrawingToPdf(new TextEncoder().encode(SIMPLE_DXF));
    expect(result.unitCode).toBeNull();
    expect(result.pointsPerDrawingUnit).toBeNull();
    expect(result.unitName).toBe("unitless");
  });

  it("renders LWPOLYLINE bulges as smooth vector arcs rather than straight chords", async () => {
    const dxf = [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "LWPOLYLINE",
      "90",
      "2",
      "70",
      "0",
      "10",
      "0",
      "20",
      "0",
      "42",
      "1",
      "10",
      "100",
      "20",
      "0",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    const straight = [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "LWPOLYLINE",
      "90",
      "2",
      "70",
      "0",
      "10",
      "0",
      "20",
      "0",
      "10",
      "100",
      "20",
      "0",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");

    const curvedPdf = await dxfDrawingToPdf(new TextEncoder().encode(dxf));
    const straightPdf = await dxfDrawingToPdf(new TextEncoder().encode(straight));
    expect(curvedPdf.entityCount).toBe(1);
    expect(curvedPdf.bytes.byteLength).toBeGreaterThan(straightPdf.bytes.byteLength);
  });

  it(
    "reports unsupported entity types when no supported geometry is present",
    async () => {
      const unsupported = [
        "0",
        "SECTION",
        "2",
        "ENTITIES",
        "0",
        "INSERT",
        "2",
        "DOOR_BLOCK",
        "10",
        "0",
        "20",
        "0",
        "0",
        "ENDSEC",
        "0",
        "EOF",
      ].join("\n");
      await expect(
        dxfDrawingToPdf(new TextEncoder().encode(unsupported)),
      ).rejects.toThrow(/INSERT/);
    },
  );

  it(
    "rejects binary DXF files with a clear conversion requirement",
    async () => {
      const binary = new TextEncoder().encode("AutoCAD Binary DXF");
      await expect(dxfDrawingToPdf(binary)).rejects.toThrow(/ASCII DXF/);
    },
  );
});
