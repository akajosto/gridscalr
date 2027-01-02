const KEY = "gridscalr.navigation.cadWheelZoom.v1";

/** CAD mode makes every wheel gesture zoom around the pointer. */
export function isCadWheelZoomEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
}

export function toggleCadWheelZoom(): boolean {
  const next = !isCadWheelZoomEnabled();
  try {
    localStorage.setItem(KEY, String(next));
  } catch {
    // Keep the current session usable when persistent storage is unavailable.
  }
  return next;
}
