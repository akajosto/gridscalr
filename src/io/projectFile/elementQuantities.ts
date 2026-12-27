import type {
  BoqItemDefinition,
  ElementDefinition,
  ElementParameterDefinition,
  ElementQuantityRule,
} from "../../model/elementQuantities";

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cleanText(value: unknown, max = 160): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeParameter(value: unknown): ElementParameterDefinition | null {
  const raw = record(value);
  if (!raw) return null;
  const id = cleanText(raw.id, 80);
  const label = cleanText(raw.label, 120);
  const unit = cleanText(raw.unit, 24);
  const defaultValue = raw.defaultValue;
  if (
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(id) ||
    ["count", "measured"].includes(id.toLocaleLowerCase()) ||
    !label ||
    !unit ||
    typeof defaultValue !== "number" ||
    !Number.isFinite(defaultValue)
  )
    return null;
  return { id, label, unit, defaultValue };
}

function normalizeRule(value: unknown): ElementQuantityRule | null {
  const raw = record(value);
  if (!raw) return null;
  const id = cleanText(raw.id, 80);
  const label = cleanText(raw.label, 120);
  const unit = cleanText(raw.unit, 24);
  const formula = cleanText(raw.formula, 500);
  const sign = raw.sign === "deduct" ? "deduct" : raw.sign === "add" ? "add" : null;
  if (!/^[A-Za-z0-9_-]+$/.test(id) || !label || !unit || !formula || !sign) return null;
  const boqItemId = cleanText(raw.boqItemId, 120);
  const trade = cleanText(raw.trade, 100);
  const measurementRule = cleanText(raw.measurementRule, 500);
  return {
    id,
    label,
    unit,
    formula,
    sign,
    enabled: raw.enabled !== false,
    ...(boqItemId ? { boqItemId } : {}),
    ...(trade ? { trade } : {}),
    ...(measurementRule ? { measurementRule } : {}),
  };
}

/** Strict, loss-tolerant project-file normalization for user-defined QS typologies. */
export function normalizeElementDefinitions(value: unknown): ElementDefinition[] {
  if (!Array.isArray(value)) return [];
  const result: ElementDefinition[] = [];
  const ids = new Set<string>();
  for (const entry of value.slice(0, 1000)) {
    const raw = record(entry);
    if (!raw) continue;
    const id = cleanText(raw.id, 80);
    const label = cleanText(raw.label, 160);
    if (!/^[A-Za-z0-9_-]+$/.test(id) || !label || ids.has(id)) continue;
    ids.add(id);
    const parameters = (Array.isArray(raw.parameters) ? raw.parameters : [])
      .slice(0, 100)
      .flatMap((parameter) => {
        const normalized = normalizeParameter(parameter);
        return normalized ? [normalized] : [];
      });
    const parameterIds = new Set<string>();
    const uniqueParameters = parameters.filter((parameter) => {
      const key = parameter.id.toLocaleLowerCase();
      if (parameterIds.has(key)) return false;
      parameterIds.add(key);
      return true;
    });
    const outputs = (Array.isArray(raw.outputs) ? raw.outputs : [])
      .slice(0, 200)
      .flatMap((rule) => {
        const normalized = normalizeRule(rule);
        return normalized ? [normalized] : [];
      });
    const ruleIds = new Set<string>();
    const uniqueOutputs = outputs.filter((rule) => {
      if (ruleIds.has(rule.id)) return false;
      ruleIds.add(rule.id);
      return true;
    });
    result.push({ id, label, parameters: uniqueParameters, outputs: uniqueOutputs });
  }
  return result;
}

export function normalizeBoqItems(value: unknown): BoqItemDefinition[] {
  if (!Array.isArray(value)) return [];
  const result: BoqItemDefinition[] = [];
  const ids = new Set<string>();
  const codes = new Set<string>();
  for (const entry of value.slice(0, 10000)) {
    const raw = record(entry);
    if (!raw) continue;
    const id = cleanText(raw.id, 80);
    const code = cleanText(raw.code, 80);
    const description = cleanText(raw.description, 240);
    const unit = cleanText(raw.unit, 24);
    const trade = cleanText(raw.trade, 100);
    if (!/^[A-Za-z0-9_-]+$/.test(id) || !code || !description || !unit || ids.has(id)) continue;
    const codeKey = code.toLocaleLowerCase();
    if (codes.has(codeKey)) continue;
    ids.add(id);
    codes.add(codeKey);
    result.push({ id, code, description, unit, ...(trade ? { trade } : {}) });
  }
  return result;
}
