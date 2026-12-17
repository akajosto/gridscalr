import { detectMagicFill, type MagicFillOptions } from "./magicFill";
import type { Point } from "../model/types";

interface MagicFillRequest {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  seed: Point;
  pageScale: number;
  options: MagicFillOptions;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<MagicFillRequest>) => void) | null;
  postMessage: (value: unknown) => void;
};

workerScope.onmessage = (event) => {
  const request = event.data;
  const result = detectMagicFill(
    request.rgba,
    request.width,
    request.height,
    request.seed,
    request.pageScale,
    request.options,
  );
  workerScope.postMessage(result);
};
