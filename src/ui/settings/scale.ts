import { t } from "../../i18n";
import {
  activePageCalibration,
  isManualCalibration,
  pageCalibration,
  pageCalibrations,
  scaleRatio,
  pageScale,
  pageScaleLocked,
  setActivePageCalibration,
  setPageCalibrationRegion,
} from "../../model/calibration";
import { formatNumber, formatScale } from "../../model/units";
import { store } from "../../state/store";
import { pageIdAt } from "../../model/pages";
import { el } from "../dom";
import { section } from "../settingsControls";
import { startCalibration } from "../../app/scaleFlows";
import { findItem } from "../../model/layers";

export function scaleSection(): HTMLElement {
  const project = store.project!;
  const page = store.ui.page;
  const pageId = pageIdAt(project, page) ?? "";
  const calibration = pageCalibration(project, pageId);
  const calibrations = pageCalibrations(project, pageId);
  const active = activePageCalibration(project, pageId);
  const locked = pageScaleLocked(project, pageId);
  const wrap = section(t("settings.scaleTitle"), t("settings.scaleNote"));
  const value = el("p", "settings-scale-value");
  if (!calibration) {
    value.textContent = t("settings.scaleNone", { page });
  } else {
    const detail = isManualCalibration(calibration)
      ? t("settings.scaleManual", { ratio: formatNumber(calibration.ratio, 6) })
      : t("settings.scaleReference", {
          length: formatNumber(calibration.knownLength, 2),
          unit: calibration.unit,
        });
    value.textContent = t("settings.scaleValue", {
      page,
      detail,
      scale: formatScale(pageScale(project, pageId), calibration),
      locked: locked ? t("settings.scaleLockedSuffix") : "",
    });
  }
  const picker = el("select", "settings-scale-picker");
  picker.setAttribute("aria-label", t("settings.activePageScale"));
  for (const entry of calibrations) {
    const choice = document.createElement("option");
    const ratio = scaleRatio({
      pointsPerMeter: entry.calibration.pointsPerMeter,
      sourceUnit: entry.calibration.source === "manual" ? "m" : entry.calibration.unit,
    });
    choice.value = entry.id;
    choice.textContent = ratio ? `${entry.name} · 1:${formatNumber(ratio, 4)}` : entry.name;
    choice.selected = entry.id === active?.id;
    picker.append(choice);
  }
  picker.disabled = locked || calibrations.length < 2 || store.readOnly;
  picker.addEventListener("change", () => {
    store.mutate((current) => {
      setActivePageCalibration(current, pageId, picker.value);
    }, "change");
    const selected = pageCalibration(store.project, pageId);
    if (!selected) return;
    const detail = isManualCalibration(selected)
      ? t("settings.scaleManual", { ratio: formatNumber(selected.ratio, 6) })
      : t("settings.scaleReference", {
          length: formatNumber(selected.knownLength, 2),
          unit: selected.unit,
        });
    value.textContent = t("settings.scaleValue", {
      page,
      detail,
      scale: formatScale(pageScale(store.project, pageId), selected),
      locked: locked ? t("settings.scaleLockedSuffix") : "",
    });
    refreshRegionControls();
  });
  const hint = el("p", "settings-note", t("settings.scaleHint"));
  if (calibrations.length > 0) wrap.append(picker);

  const regionStatus = el(
    "p",
    "settings-note",
    active?.region ? t("settings.scaleRegionAssigned") : t("settings.scaleRegionPageWide"),
  );
  const selected = store.primarySelection
    ? findItem(project, store.primarySelection.itemId)?.item
    : undefined;
  const selectedAreaId =
    selected?.pageId === pageId &&
    selected.kind === "area" &&
    selected.areaShape === "polygon" &&
    selected.points.length >= 3 &&
    !selected.areaContours?.length
      ? selected.id
      : null;
  const selectedRegion = selectedAreaId && selected
    ? selected.points.map((point) => ({ ...point }))
    : null;

  const hasFallbackScale = (scaleId: string) =>
    pageCalibrations(store.project, pageId).some(
      (entry) => entry.id !== scaleId && !entry.region,
    );
  const refreshRegionControls = () => {
    const selectedScale = activePageCalibration(store.project, pageId);
    regionStatus.textContent = selectedScale?.region
      ? t("settings.scaleRegionAssigned")
      : selectedScale && hasFallbackScale(selectedScale.id)
        ? t("settings.scaleRegionPageWide")
        : t("settings.scaleRegionNeedsBase");
    assignRegion.disabled =
      locked || store.readOnly || !selectedScale || !selectedRegion ||
      !hasFallbackScale(selectedScale.id);
    clearRegion.disabled = locked || store.readOnly || !selectedScale?.region;
  };

  const assignRegion = el("button", "btn btn-secondary", t("settings.scaleUseSelectedArea"));
  assignRegion.type = "button";
  assignRegion.addEventListener("click", () => {
    const selectedScale = activePageCalibration(store.project, pageId);
    if (!selectedScale || !selectedRegion || !selectedAreaId) return;
    let assigned = false;
    store.mutate((current) => {
      assigned = setPageCalibrationRegion(current, pageId, selectedScale.id, selectedRegion);
      if (assigned) {
        const source = findItem(current, selectedAreaId);
        if (source?.item.kind === "area") source.item.excludedFromTakeoff = true;
      }
    }, "change");
    if (assigned) refreshRegionControls();
  });

  const clearRegion = el("button", "btn btn-secondary", t("settings.scaleClearRegion"));
  clearRegion.type = "button";
  clearRegion.addEventListener("click", () => {
    const selectedScale = activePageCalibration(store.project, pageId);
    if (!selectedScale) return;
    let cleared = false;
    store.mutate((current) => {
      cleared = setPageCalibrationRegion(current, pageId, selectedScale.id, null);
    }, "change");
    if (cleared) refreshRegionControls();
  });
  refreshRegionControls();

  const addScale = el(
    "button",
    "btn btn-secondary",
    t(calibrations.length ? "settings.scaleAddAnother" : "settings.scaleSetFirst"),
  );
  addScale.type = "button";
  addScale.disabled = locked || store.readOnly;
  addScale.addEventListener("click", () => startCalibration());
  wrap.append(value, hint, regionStatus, assignRegion, clearRegion, addScale);
  return wrap;
}
