// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { openTakeoffSettingsDialog } from "../src/features/takeoffSettings";
import { closeActiveModal } from "../src/ui/dialogs";
import { store } from "../src/state/store";
import { createProject, defaultDocument } from "../src/model/layers";
import type { Project } from "../src/model/types";
import { withTestPageIds } from "./helpers/pages";

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

function project(): Project {
  const value = withTestPageIds(createProject(defaultDocument("QS plan.pdf", 1)));
  value.boqItems = [
    { id: "boq-door", code: "DR-01", description: "Door installation", unit: "No." },
  ];
  return value;
}

function modalWith(text: string): HTMLElement {
  const result = [...document.querySelectorAll<HTMLElement>(".modal")].find((entry) =>
    entry.textContent?.includes(text),
  );
  if (!result) throw new Error(`Missing modal containing: ${text}`);
  return result;
}

function button(label: string, root: ParentNode): HTMLButtonElement {
  const result = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (entry) => entry.textContent?.trim() === label || entry.getAttribute("aria-label") === label,
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

afterEach(() => {
  closeActiveModal();
  document.querySelectorAll(".dialog-layer").forEach((node) => node.remove());
  for (const child of [...document.body.children]) child.remove();
  store.closeProject();
});

describe("QS quantity UI", () => {
  it("edits formulas in a rule grid, previews them and saves disabled outputs", async () => {
    const current = project();
    store.setProject(current, null);
    void openTakeoffSettingsDialog({ tab: "objects" });
    await nextFrame();

    const objects = modalWith("BOQ items");
    button("Edit QS quantity rules for Door", objects).click();
    await nextFrame();

    const editor = modalWith("QS element rules");
    const formula = editor.querySelector<HTMLInputElement>(".qs-formula-input");
    expect(formula).toBeTruthy();
    expect(formula?.value).toBe("=Count");
    formula!.value = "=width*height";
    formula!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(editor.querySelector(".qs-formula-preview")?.textContent).toContain("1.890 No.");

    const enabled = editor.querySelector<HTMLInputElement>('.qs-rule-grid input[type="checkbox"]');
    expect(enabled?.checked).toBe(true);
    enabled!.checked = false;
    enabled!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(editor.querySelector(".qs-formula-preview")?.textContent).toContain(
      "Element installation: disabled",
    );

    button("Save QS rules", editor).click();
    await nextFrame();
    expect(store.project?.elementDefinitions).toHaveLength(1);
    expect(store.project?.elementDefinitions[0].outputs[0]).toMatchObject({
      formula: "=width*height",
      enabled: false,
    });
  });

  it("opens the page-filtered BOQ schedule from the BOQ register", async () => {
    store.setProject(project(), null);
    void openTakeoffSettingsDialog({ tab: "objects" });
    await nextFrame();

    const objects = modalWith("BOQ items");
    button("BOQ items", objects).click();
    await nextFrame();
    const register = modalWith("BOQ item register");
    button("BOQ schedule", register).click();
    await nextFrame();

    const schedule = modalWith("BOQ quantity schedule");
    expect(schedule.textContent).toContain("BOQ item totals");
    expect(schedule.textContent).toContain("DR-01");
    expect(schedule.querySelector("select")?.value).toBe("all");
  });
});
