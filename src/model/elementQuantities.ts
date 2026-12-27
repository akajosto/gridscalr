import type { Project } from "./types";
import type { QuantityFilters } from "./quantity";
import { itemIsVisible } from "./layers";
import { buildLayerHierarchy } from "./layerHierarchy";
import { measuredMarkupQuantities } from "./quantity";

/**
 * User-defined element-to-BOQ quantity rules.
 *
 * A single drawing element can emit several independently linked quantities
 * (for example a door count, paint area, wall deductions and lintel length).
 * Expressions are parsed here rather than evaluated with eval/Function.
 */
export type QuantitySign = "add" | "deduct";

export interface BoqItemDefinition {
  id: string;
  code: string;
  description: string;
  unit: string;
  trade?: string;
}

/** Explicit user-authored link from an ordinary measured markup to a BOQ item. */
export interface MarkupQuantityLink {
  id: string;
  label: string;
  boqItemId: string;
  unit: string;
  formula: string;
  sign: QuantitySign;
  enabled: boolean;
  trade?: string;
  measurementRule?: string;
  parameters?: Record<string, number>;
  parameterUnits?: Record<string, string>;
}

export interface ElementParameterDefinition {
  id: string;
  label: string;
  unit: string;
  defaultValue: number;
}

export interface ElementQuantityRule {
  id: string;
  label: string;
  unit: string;
  /** User-selected BOQ destination. Empty means deliberately unlinked. */
  boqItemId?: string;
  /** Optional QS trade/work-section label for audit and reporting. */
  trade?: string;
  /** Optional measurement-rule note (e.g. project-selected deduction convention). */
  measurementRule?: string;
  formula: string;
  sign: QuantitySign;
  enabled: boolean;
}

export interface ElementDefinition {
  id: string;
  label: string;
  parameters: ElementParameterDefinition[];
  outputs: ElementQuantityRule[];
}

export interface ElementInstance {
  id: string;
  definitionId: string;
  pageId?: string;
  /** Number represented by this count marker (including existing timesing). */
  count?: number;
  /** Per-instance values override definition defaults. */
  parameters: Record<string, number>;
  /** Excluded instances remain editable and can be restored. */
  included: boolean;
}

export interface QuantityContribution {
  sourceId: string;
  definitionId?: string;
  sourceKind: "element" | "markup";
  outputLabel: string;
  trade?: string;
  measurementRule?: string;
  pageId?: string;
  itemId?: string;
  categoryId?: string;
  room?: string;
  sourceLabel: string;
  boqItemId: string;
  unit: string;
  sourceUnit?: string;
  quantity: number;
  sign: QuantitySign;
  formula: string;
  parameters: Record<string, number>;
  inputUnits: Record<string, string>;
  ruleId: string;
}

export interface BoqQuantitySource {
  id: string;
  boqItemId: string;
  unit: string;
  quantity: number;
  /** Manual measurements and other unlinked sources use this same contract. */
  sourceLabel: string;
}

export interface BoqQuantityTotal {
  boqItemId: string;
  unit: string;
  quantity: number;
  contributions: Array<{ sourceId: string; sourceLabel: string; quantity: number }>;
}

type Token =
  | { kind: "number"; value: number }
  | { kind: "identifier"; value: string }
  | { kind: "operator"; value: string };

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < expression.length) {
    const rest = expression.slice(index);
    const whitespace = /^\s+/.exec(rest);
    if (whitespace) {
      index += whitespace[0].length;
      continue;
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(rest);
    if (number) {
      const value = Number(number[0]);
      if (!Number.isFinite(value)) throw new Error("Formula contains a non-finite number");
      tokens.push({ kind: "number", value });
      index += number[0].length;
      continue;
    }
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (identifier) {
      tokens.push({ kind: "identifier", value: identifier[0] });
      index += identifier[0].length;
      continue;
    }
    const operator = /^(?:<=|>=|<>|[()+*/^,\-<>=])/.exec(rest);
    if (operator) {
      tokens.push({ kind: "operator", value: operator[0] });
      index += operator[0].length;
      continue;
    }
    throw new Error(`Invalid formula character at position ${index + 1}`);
  }
  return tokens;
}

const FORMULA_FUNCTIONS: Record<string, (args: number[]) => number> = {
  IF: (args) => {
    if (args.length !== 3) throw new Error("IF expects three arguments");
    return args[0] !== 0 ? args[1] : args[2];
  },
  AND: (args) => (args.every((value) => value !== 0) ? 1 : 0),
  OR: (args) => (args.some((value) => value !== 0) ? 1 : 0),
  NOT: (args) => {
    if (args.length !== 1) throw new Error("NOT expects one argument");
    return args[0] === 0 ? 1 : 0;
  },
  SUM: (args) => args.reduce((total, value) => total + value, 0),
  PRODUCT: (args) => args.reduce((total, value) => total * value, 1),
  ROUNDUP: (args) => {
    if (args.length < 1 || args.length > 2) {
      throw new Error("ROUNDUP expects one or two arguments");
    }
    const factor = 10 ** (args[1] ?? 0);
    return (Math.sign(args[0]) * Math.ceil(Math.abs(args[0]) * factor)) / factor;
  },
  ROUNDDOWN: (args) => {
    if (args.length < 1 || args.length > 2) {
      throw new Error("ROUNDDOWN expects one or two arguments");
    }
    const factor = 10 ** (args[1] ?? 0);
    return (Math.sign(args[0]) * Math.floor(Math.abs(args[0]) * factor)) / factor;
  },
  ABS: (args) => {
    if (args.length !== 1) throw new Error("ABS expects one argument");
    return Math.abs(args[0]);
  },
  MIN: (args) => {
    if (!args.length) throw new Error("MIN expects at least one argument");
    return Math.min(...args);
  },
  MAX: (args) => {
    if (!args.length) throw new Error("MAX expects at least one argument");
    return Math.max(...args);
  },
  ROUND: (args) => {
    if (args.length < 1 || args.length > 2) {
      throw new Error("ROUND expects one or two arguments");
    }
    const factor = 10 ** (args[1] ?? 0);
    return Math.round((args[0] + Number.EPSILON) * factor) / factor;
  },
  CEILING: (args) => {
    if (args.length < 1 || args.length > 2) {
      throw new Error("CEILING expects one or two arguments");
    }
    const step = Math.abs(args[1] ?? 1);
    if (!step) throw new Error("CEILING step cannot be zero");
    return Math.ceil(args[0] / step) * step;
  },
  FLOOR: (args) => {
    if (args.length < 1 || args.length > 2) {
      throw new Error("FLOOR expects one or two arguments");
    }
    const step = Math.abs(args[1] ?? 1);
    if (!step) throw new Error("FLOOR step cannot be zero");
    return Math.floor(args[0] / step) * step;
  },
  SQRT: (args) => {
    if (args.length !== 1 || args[0] < 0) {
      throw new Error("SQRT expects one non-negative argument");
    }
    return Math.sqrt(args[0]);
  },
};

/** Evaluate arithmetic and common QS spreadsheet functions without eval/Function. */
export function evaluateQuantityFormula(
  expression: string,
  parameters: Readonly<Record<string, number>>,
): number {
  const normalized = expression.trim().startsWith("=")
    ? expression.trim().slice(1)
    : expression.trim();
  const tokens = tokenize(normalized);
  let cursor = 0;
  const peek = () => tokens[cursor];
  const take = () => tokens[cursor++];

  const additive = (evaluate: boolean): number => {
    let value = multiplicative(evaluate);
    while (peek()?.kind === "operator" && (peek()!.value === "+" || peek()!.value === "-")) {
      const operator = (take() as Extract<Token, { kind: "operator" }>).value;
      const right = multiplicative(evaluate);
      if (evaluate) value = operator === "+" ? value + right : value - right;
    }
    return evaluate ? value : 0;
  };

  const primary = (evaluate: boolean): number => {
    const token = take();
    if (!token) throw new Error("Formula ended unexpectedly");
    if (token.kind === "number") return evaluate ? token.value : 0;
    if (token.kind === "identifier") {
      if (peek()?.kind === "operator" && peek()!.value === "(") {
        take();
        const functionName = token.value.toUpperCase();
        if (functionName === "IF") {
          const condition = comparison(evaluate);
          const commaAfterCondition = take();
          if (
            !commaAfterCondition ||
            commaAfterCondition.kind !== "operator" ||
            commaAfterCondition.value !== ","
          ) {
            throw new Error("IF expects three arguments");
          }
          const chooseTrue = evaluate && condition !== 0;
          const whenTrue = comparison(chooseTrue);
          const commaAfterTrue = take();
          if (
            !commaAfterTrue ||
            commaAfterTrue.kind !== "operator" ||
            commaAfterTrue.value !== ","
          ) {
            throw new Error("IF expects three arguments");
          }
          const whenFalse = comparison(evaluate && !chooseTrue);
          const close = take();
          if (!close || close.kind !== "operator" || close.value !== ")") {
            throw new Error("Missing closing parenthesis in IF function");
          }
          return evaluate ? (chooseTrue ? whenTrue : whenFalse) : 0;
        }
        const args: number[] = [];
        if (!(peek()?.kind === "operator" && peek()!.value === ")")) {
          args.push(comparison(evaluate));
          while (peek()?.kind === "operator" && peek()!.value === ",") {
            take();
            args.push(comparison(evaluate));
          }
        }
        const close = take();
        if (!close || close.kind !== "operator" || close.value !== ")") {
          throw new Error("Missing closing parenthesis in function call");
        }
        const fn = FORMULA_FUNCTIONS[functionName];
        if (!fn) throw new Error(`Unsupported formula function: ${token.value}`);
        if (!evaluate) return 0;
        const result = fn(args);
        if (!Number.isFinite(result)) {
          throw new Error(`Formula function ${token.value} returned a non-finite value`);
        }
        return result;
      }
      const parameterName = Object.keys(parameters).find(
        (name) => name.toLocaleLowerCase() === token.value.toLocaleLowerCase(),
      );
      const value = parameterName ? parameters[parameterName] : undefined;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Unknown or invalid parameter: ${token.value}`);
      }
      return evaluate ? value : 0;
    }
    if (token.kind === "operator" && token.value === "(") {
      const value = comparison(evaluate);
      const close = take();
      if (!close || close.kind !== "operator" || close.value !== ")") {
        throw new Error("Missing closing parenthesis");
      }
      return evaluate ? value : 0;
    }
    if (token.kind === "operator" && (token.value === "+" || token.value === "-")) {
      const value = primary(evaluate);
      return evaluate ? (token.value === "-" ? -value : value) : 0;
    }
    throw new Error("Expected a number, parameter or parenthesized expression");
  };

  const power = (evaluate: boolean): number => {
    const left = primary(evaluate);
    if (peek()?.kind === "operator" && peek()!.value === "^") {
      take();
      const right = power(evaluate);
      return evaluate ? left ** right : 0;
    }
    return evaluate ? left : 0;
  };

  const multiplicative = (evaluate: boolean): number => {
    let value = power(evaluate);
    while (peek()?.kind === "operator" && (peek()!.value === "*" || peek()!.value === "/")) {
      const operator = (take() as Extract<Token, { kind: "operator" }>).value;
      const right = power(evaluate);
      if (evaluate && operator === "/" && right === 0) throw new Error("Division by zero");
      if (evaluate) value = operator === "*" ? value * right : value / right;
    }
    return evaluate ? value : 0;
  };

  const comparison = (evaluate: boolean): number => {
    const left = additive(evaluate);
    const token = peek();
    if (
      !token ||
      token.kind !== "operator" ||
      !["<", ">", "<=", ">=", "=", "<>"].includes(token.value)
    ) {
      return evaluate ? left : 0;
    }
    const operator = (take() as Extract<Token, { kind: "operator" }>).value;
    const right = additive(evaluate);
    if (!evaluate) return 0;
    const matches =
      operator === "<"
        ? left < right
        : operator === ">"
          ? left > right
          : operator === "<="
            ? left <= right
            : operator === ">="
              ? left >= right
              : operator === "="
                ? left === right
                : left !== right;
    return matches ? 1 : 0;
  };

  if (!tokens.length) throw new Error("Formula is empty");
  const result = comparison(true);
  if (cursor !== tokens.length) throw new Error("Formula contains an unexpected token");
  if (!Number.isFinite(result)) throw new Error("Formula result is not finite");
  return result;
}

/** Merge definition defaults with instance overrides without mutating either. */
export function elementInstanceParameters(
  definition: ElementDefinition,
  instance: ElementInstance,
): Record<string, number> {
  const values: Record<string, number> = {};
  for (const parameter of definition.parameters) {
    const override = instance.parameters[parameter.id];
    values[parameter.id] =
      typeof override === "number" && Number.isFinite(override) ? override : parameter.defaultValue;
  }
  // Count is a built-in formula input sourced from the existing count/timesing
  // field, not another user-maintained dimension.
  values.Count =
    typeof instance.count === "number" && Number.isFinite(instance.count) ? instance.count : 1;
  return values;
}

/** Calculate every enabled, explicitly linked output for one included instance. */
export function elementQuantityContributions(
  definition: ElementDefinition,
  instance: ElementInstance,
): QuantityContribution[] {
  if (!instance.included || instance.definitionId !== definition.id) return [];
  const parameters = elementInstanceParameters(definition, instance);
  return definition.outputs.flatMap((rule) => {
    if (!rule.enabled || !rule.boqItemId?.trim()) return [];
    const raw = evaluateQuantityFormula(rule.formula, parameters);
    return [
      {
        sourceId: `${instance.id}:${rule.id}`,
        definitionId: definition.id,
        sourceKind: "element",
        outputLabel: rule.label,
        trade: rule.trade,
        measurementRule: rule.measurementRule,
        sourceLabel: `${definition.label} · ${instance.id} · ${rule.label}`,
        boqItemId: rule.boqItemId,
        unit: rule.unit,
        quantity: rule.sign === "deduct" ? -Math.abs(raw) : raw,
        sign: rule.sign,
        formula: quantityFormulaForAudit(rule.formula),
        parameters: { ...parameters },
        inputUnits: {
          Count: "No.",
          ...Object.fromEntries(
            definition.parameters.map((parameter) => [parameter.id, parameter.unit]),
          ),
        },
        ruleId: rule.id,
      },
    ];
  });
}

/**
 * Aggregate generated and ordinary measured quantities into the same BOQ item.
 * A unit mismatch is rejected instead of silently combining unlike quantities.
 */
export function aggregateBoqQuantities(
  sources: readonly BoqQuantitySource[],
  generated: readonly QuantityContribution[],
): BoqQuantityTotal[] {
  const totals = new Map<string, BoqQuantityTotal>();
  const add = (source: BoqQuantitySource | QuantityContribution) => {
    const key = source.boqItemId;
    const existing = totals.get(key);
    if (existing && existing.unit !== source.unit) {
      throw new Error(`Unit mismatch for BOQ item ${key}: ${existing.unit} and ${source.unit}`);
    }
    const total = existing ?? { boqItemId: key, unit: source.unit, quantity: 0, contributions: [] };
    total.quantity += source.quantity;
    total.contributions.push({
      sourceId: "id" in source ? source.id : source.sourceId,
      sourceLabel: source.sourceLabel,
      quantity: source.quantity,
    });
    totals.set(key, total);
  };
  sources.forEach(add);
  generated.forEach(add);
  return [...totals.values()].sort((a, b) => a.boqItemId.localeCompare(b.boqItemId));
}

/** Convert a parameter formula to an auditable Excel formula using explicit cell references. */
export function quantityFormulaToExcel(
  expression: string,
  parameterCells: Readonly<Record<string, string>>,
): string {
  const normalized = expression.trim().startsWith("=")
    ? expression.trim().slice(1)
    : expression.trim();
  const tokens = tokenize(normalized);
  return (
    "=" +
    tokens
      .map((token, index) => {
        if (token.kind !== "identifier") return token.value;
        if (tokens[index + 1]?.kind === "operator" && tokens[index + 1].value === "(")
          return token.value.toUpperCase();
        const cell =
          parameterCells[token.value] ??
          Object.entries(parameterCells).find(
            ([name]) => name.toLocaleLowerCase() === token.value.toLocaleLowerCase(),
          )?.[1];
        if (!cell || !/^\$?[A-Z]{1,3}\$?[1-9][0-9]*$/i.test(cell)) {
          throw new Error(`Missing or invalid Excel cell mapping for parameter: ${token.value}`);
        }
        return cell;
      })
      .join("")
  );
}

/** Human-readable formula for audit schedules; always retains the entered expression. */
export function quantityFormulaForAudit(expression: string): string {
  const trimmed = expression.trim();
  return trimmed.startsWith("=") ? trimmed : `=${trimmed}`;
}

function matchesBoqQuantityFilters(
  project: Project,
  layer: Project["layers"][number],
  item: Project["layers"][number]["items"][number],
  filters: QuantityFilters | undefined,
  hierarchy: ReturnType<typeof buildLayerHierarchy>,
): boolean {
  if (!filters) return !item.excludedFromTakeoff && itemIsVisible(item, layer, hierarchy);
  if (item.excludedFromTakeoff) return false;
  if (filters.page !== "all" && item.pageId !== filters.page) return false;
  if (filters.layerIds && !filters.layerIds.includes(layer.id)) return false;
  const categoryId = item.categoryId ?? project.settings.quantity.defaultCategoryId;
  if (filters.categoryId && categoryId !== filters.categoryId) return false;
  const roomFilter = (filters.room ?? "").trim().toLocaleLowerCase();
  if (roomFilter && !(item.room ?? "").toLocaleLowerCase().includes(roomFilter)) return false;
  if (!filters.includeHidden && !itemIsVisible(item, layer, hierarchy)) return false;
  return true;
}

/** Build generated contributions from persisted count markup instances. */
export function projectElementQuantityContributions(
  project: Project,
  filters?: QuantityFilters,
): QuantityContribution[] {
  const definitions = new Map(
    project.elementDefinitions.map((definition) => [definition.id, definition]),
  );
  const contributions: QuantityContribution[] = [];
  const hierarchy = buildLayerHierarchy(project.layers);
  for (const layer of project.layers) {
    for (const item of layer.items) {
      if (item.kind !== "count" || item.excludedFromTakeoff) continue;
      if (!matchesBoqQuantityFilters(project, layer, item, filters, hierarchy)) continue;
      // Count types are the existing typology selector. A matching element
      // definition activates QS outputs for both existing and future markers;
      // the optional explicit reference supports deliberate per-marker overrides.
      const definitionId = item.elementDefinitionId ?? item.countType ?? "other";
      const definition = definitions.get(definitionId);
      if (!definition) continue;
      const instance: ElementInstance = {
        id: item.id,
        definitionId: definition.id,
        pageId: item.pageId,
        count: item.countQuantity ?? 1,
        parameters: item.elementParameters ?? {},
        included: true,
      };
      const categoryId = item.categoryId ?? project.settings.quantity.defaultCategoryId;
      for (const contribution of elementQuantityContributions(definition, instance)) {
        contributions.push({
          ...contribution,
          pageId: item.pageId,
          itemId: item.id,
          categoryId,
          room: item.room ?? "",
        });
      }
    }
  }
  return contributions;
}

/** User-linked ordinary measurements join the same BOQ contribution stream. */
export function projectMarkupQuantityContributions(
  project: Project,
  filters?: QuantityFilters,
): QuantityContribution[] {
  const contributions: QuantityContribution[] = [];
  const hierarchy = buildLayerHierarchy(project.layers);
  const measuredByItem = measuredMarkupQuantities(project);
  for (const layer of project.layers) {
    for (const item of layer.items) {
      if (
        !item.boqLinks?.length ||
        !matchesBoqQuantityFilters(project, layer, item, filters, hierarchy)
      )
        continue;
      const measured = measuredByItem.get(item.id);
      if (!measured) continue;
      for (const link of item.boqLinks) {
        if (!link.enabled) continue;
        const parameters = {
          Count: item.countQuantity ?? 1,
          ...(link.parameters ?? {}),
          Measured: measured.value,
        };
        const raw = evaluateQuantityFormula(link.formula, parameters);
        contributions.push({
          sourceId: `${item.id}:${link.id}`,
          sourceKind: "markup",
          outputLabel: link.label,
          trade: link.trade,
          measurementRule: link.measurementRule,
          sourceLabel: `${item.label ?? item.id} · ${link.label}`,
          pageId: item.pageId,
          itemId: item.id,
          categoryId: item.categoryId,
          room: item.room ?? "",
          boqItemId: link.boqItemId,
          unit: link.unit,
          sourceUnit: measured.unit,
          quantity: link.sign === "deduct" ? -Math.abs(raw) : raw,
          sign: link.sign,
          formula: quantityFormulaForAudit(link.formula),
          parameters,
          inputUnits: {
            Count: "No.",
            Measured: measured.unit,
            ...(link.parameterUnits ?? {}),
          },
          ruleId: link.id,
        });
      }
    }
  }
  return contributions;
}

/** Combined, user-authorized quantity sources for a BOQ schedule. */
export function projectBoqQuantityContributions(
  project: Project,
  filters?: QuantityFilters,
): QuantityContribution[] {
  const contributions = [
    ...projectElementQuantityContributions(project, filters),
    ...projectMarkupQuantityContributions(project, filters),
  ];
  const boqById = new Map(project.boqItems.map((item) => [item.id, item]));
  for (const contribution of contributions) {
    const destination = boqById.get(contribution.boqItemId);
    if (!destination) continue; // Keep orphan links visible in the audit sheet.
    if (destination.unit !== contribution.unit) {
      throw new Error(
        `Unit mismatch for BOQ item ${destination.code}: expected ${destination.unit}, got ${contribution.unit}`,
      );
    }
  }
  return contributions;
}

/** Net BOQ totals combine manually measured and element-generated sources. */
export function calculateProjectBoqTotals(
  project: Project,
  filters?: QuantityFilters,
): BoqQuantityTotal[] {
  return aggregateBoqQuantities([], projectBoqQuantityContributions(project, filters));
}
