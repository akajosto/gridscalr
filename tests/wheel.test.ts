import { describe, expect, it } from "vitest";
import {
  wheelDeltaPixels,
  wheelNavigationAction,
  wheelZoomFactor,
} from "../src/canvas/pointer/wheel";

describe("wheel zoom", () => {
  it("normalizes line and page deltas to pixels", () => {
    expect(wheelDeltaPixels(3, 0)).toBe(3);
    expect(wheelDeltaPixels(3, 1)).toBe(48);
    expect(wheelDeltaPixels(3, 2)).toBe(300);
  });

  it("uses the same smooth sensitivity for high-resolution and conventional deltas", () => {
    const onePixel = wheelZoomFactor({ deltaY: 1, deltaMode: 0 });
    expect(onePixel).toBeLessThan(1);
    expect(onePixel).toBeGreaterThan(0.99);
    expect(wheelZoomFactor({ deltaY: 16, deltaMode: 0 })).toBeCloseTo(
      wheelZoomFactor({ deltaY: 1, deltaMode: 1 }),
    );
  });

  it("keeps wheel directions symmetric and caps each event to a predictable step", () => {
    const factor = wheelZoomFactor({ deltaY: 100, deltaMode: 0 });
    expect(factor).toBeCloseTo(0.8);
    expect(wheelZoomFactor({ deltaY: -100, deltaMode: 0 })).toBeCloseTo(1.25);
    expect(wheelZoomFactor({ deltaY: 1000, deltaMode: 0 })).toBeCloseTo(0.8);
    expect(wheelZoomFactor({ deltaY: -1000, deltaMode: 0 })).toBeCloseTo(1.25);
  });

  it("ignores empty wheel events", () => {
    expect(wheelZoomFactor({ deltaY: 0, deltaMode: 0 })).toBe(1);
  });
});

describe("wheel navigation gestures", () => {
  it("uses an unmodified vertical wheel for zoom", () => {
    expect(
      wheelNavigationAction({
        deltaX: 0,
        deltaY: -120,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      }),
    ).toBe("zoom");
  });

  it("uses Ctrl/Cmd plus vertical wheel for vertical scrolling without zooming", () => {
    expect(
      wheelNavigationAction({
        deltaX: 0,
        deltaY: 120,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
      }),
    ).toBe("pan-vertical");
    expect(
      wheelNavigationAction({
        deltaX: 0,
        deltaY: -120,
        ctrlKey: false,
        metaKey: true,
        shiftKey: false,
      }),
    ).toBe("pan-vertical");
  });

  it("keeps Shift plus wheel for horizontal scrolling", () => {
    expect(
      wheelNavigationAction({
        deltaX: 0,
        deltaY: 120,
        ctrlKey: false,
        metaKey: false,
        shiftKey: true,
      }),
    ).toBe("pan-horizontal");
  });

  it("does nothing for an empty wheel event", () => {
    expect(
      wheelNavigationAction({
        deltaX: 0,
        deltaY: 0,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      }),
    ).toBe("none");
  });
});
