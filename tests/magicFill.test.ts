import { describe, expect, it } from "vitest";
import { detectMagicFill } from "../src/features/magicFill";

function bitmap(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const offset = index * 4;
    rgba[offset] = 255;
    rgba[offset + 1] = 255;
    rgba[offset + 2] = 255;
    rgba[offset + 3] = 255;
  }
  return rgba;
}

function ink(rgba: Uint8ClampedArray, width: number, x: number, y: number): void {
  const offset = (y * width + x) * 4;
  rgba[offset] = 0;
  rgba[offset + 1] = 0;
  rgba[offset + 2] = 0;
  rgba[offset + 3] = 255;
}

function grayInk(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  shade: number,
): void {
  const offset = (y * width + x) * 4;
  rgba[offset] = shade;
  rgba[offset + 1] = shade;
  rgba[offset + 2] = shade;
  rgba[offset + 3] = 255;
}

function rectangle(
  rgba: Uint8ClampedArray,
  width: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
  gapAtTop = -1,
): void {
  for (let x = left; x <= right; x += 1) {
    if (x !== gapAtTop) {
      ink(rgba, width, x, top);
      ink(rgba, width, x, bottom);
    }
  }
  for (let y = top; y <= bottom; y += 1) {
    ink(rgba, width, left, y);
    ink(rgba, width, right, y);
  }
}

describe("magic fill raster boundary detection", () => {
  it("traces a closed room boundary into page-coordinate points", () => {
    const width = 24;
    const height = 24;
    const rgba = bitmap(width, height);
    rectangle(rgba, width, 4, 4, 18, 18);
    const outcome = detectMagicFill(rgba, width, height, { x: 10, y: 10 }, 1);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.contours).toHaveLength(1);
    expect(outcome.result.contours[0].role).toBe("add");
    expect(outcome.result.contours[0].points.length).toBe(4);
    expect(outcome.result.filledPixels).toBeGreaterThan(0);
  });

  it("detects internal obstacles as subtractive hole contours", () => {
    const width = 24;
    const height = 24;
    const rgba = bitmap(width, height);
    rectangle(rgba, width, 3, 3, 20, 20);
    rectangle(rgba, width, 9, 9, 14, 14);
    const outcome = detectMagicFill(rgba, width, height, { x: 5, y: 5 }, 1);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.contours.map((contour) => contour.role)).toEqual(["add", "hole"]);
  });

  it("rejects open boundaries and can close a one-pixel gap", () => {
    const width = 24;
    const height = 24;
    const rgba = bitmap(width, height);
    rectangle(rgba, width, 4, 4, 18, 18, 11);
    expect(detectMagicFill(rgba, width, height, { x: 10, y: 10 }, 1).ok).toBe(false);
    const closed = detectMagicFill(rgba, width, height, { x: 10, y: 10 }, 1, {
      gapTolerance: 1,
    });
    expect(closed.ok).toBe(true);
  });
  it("uses boundary sensitivity to classify lighter linework", () => {
    const width = 24;
    const height = 24;
    const rgba = bitmap(width, height);
    for (let x = 4; x <= 18; x += 1) {
      grayInk(rgba, width, x, 4, 190);
      grayInk(rgba, width, x, 18, 190);
    }
    for (let y = 4; y <= 18; y += 1) {
      grayInk(rgba, width, 4, y, 190);
      grayInk(rgba, width, 18, y, 190);
    }
    expect(
      detectMagicFill(rgba, width, height, { x: 10, y: 10 }, 1, { threshold: 205 }).ok,
    ).toBe(true);
    expect(
      detectMagicFill(rgba, width, height, { x: 10, y: 10 }, 1, { threshold: 180 }).ok,
    ).toBe(false);
  });

});
