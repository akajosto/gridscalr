import { strToU8, zipSync } from "fflate";
import { calculateQuantitiesByPage, type QuantityRow, type QuantityType } from "../model/quantity";
import type { Project } from "../model/types";
import type { QuantityReport } from "./reportModel";
import { markupTable, type ReportCell } from "./rows";
import { t } from "../i18n";
import {
  calculateProjectBoqTotals,
  projectBoqQuantityContributions,
  quantityFormulaForAudit,
  quantityFormulaToExcel,
} from "../model/elementQuantities";

interface Sheet {
  name: string;
  rows: ReportCell[][];
  widths?: number[];
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function text(value: string): ReportCell {
  return { text: value, value };
}

function integerNumber(value: number): ReportCell {
  return { text: String(Math.round(value)), value: Math.round(value) };
}

function decimalNumber(value: number): ReportCell {
  return { text: value.toFixed(3), value };
}

/** Quantity cells keep the three-decimal display used by CSV, except counts. */
function quantityNumber(value: number, type: QuantityType): ReportCell {
  const decimals = type === "count" ? 0 : type === "angle" || type === "slope" ? 1 : 3;
  return {
    text: type === "count" ? String(Math.round(value)) : value.toFixed(decimals),
    value: type === "count" ? Math.round(value) : value,
  };
}

function columnName(index: number): string {
  let value = index + 1;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function cellXml(cell: ReportCell, row: number, column: number): string {
  const ref = `${columnName(column)}${row}`;
  if (typeof cell.value === "number") {
    const style = cell.text.includes(".") ? 2 : 3;
    const formula = cell.formula
      ? `<f>${escapeXml(cell.formula.startsWith("=") ? cell.formula.slice(1) : cell.formula)}</f>`
      : "";
    return `<c r="${ref}" s="${style}">${formula}<v>${cell.value}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.text)}</t></is></c>`;
}

function sheetXml(sheet: Sheet): string {
  const rows = sheet.rows
    .map((cells, index) => {
      const rowNumber = index + 1;
      const style = index === 0 ? 1 : 0;
      const content = cells
        .map((cell, column) =>
          index === 0
            ? `<c r="${columnName(column)}${rowNumber}" t="inlineStr" s="${style}"><is><t>${escapeXml(
                cell.text,
              )}</t></is></c>`
            : cellXml(cell, rowNumber, column),
        )
        .join("");
      return `<row r="${rowNumber}">${content}</row>`;
    })
    .join("");
  const widths = sheet.widths?.length
    ? `<cols>${sheet.widths
        .map(
          (width, index) =>
            `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`,
        )
        .join("")}</cols>`
    : "";
  const lastColumn = columnName(Math.max(1, ...sheet.rows.map((row) => row.length)) - 1);
  const lastRow = Math.max(1, sheet.rows.length);
  return `${XML_HEADER}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${widths}<sheetData>${rows}</sheetData><autoFilter ref="A1:${lastColumn}${lastRow}"/></worksheet>`;
}

function workbookXml(sheets: Sheet[]): string {
  return `${XML_HEADER}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
    .map(
      (sheet, index) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join("")}</sheets></workbook>`;
}

function workbookRels(sheets: Sheet[]): string {
  return `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
    .map(
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join(
      "",
    )}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
}

function contentTypes(sheets: Sheet[]): string {
  return `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
    .map(
      (_, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join(
      "",
    )}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
}

function packageRels(): string {
  return `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
}

function stylesXml(): string {
  return `${XML_HEADER}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="0.000"/><numFmt numFmtId="165" formatCode="0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F2933"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

interface Aggregate {
  type: QuantityType;
  unit: string;
  gross: number;
  deduction: number;
  net: number;
  wasteQuantity: number;
  orderQuantity: number;
  items: number;
}

function aggregateRows(
  rows: QuantityRow[],
  key: (row: QuantityRow) => string,
): Map<string, Aggregate> {
  const groups = new Map<string, Aggregate>();
  for (const row of rows) {
    const groupKey = key(row);
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        type: row.type,
        unit: row.unit,
        gross: 0,
        deduction: 0,
        net: 0,
        wasteQuantity: 0,
        orderQuantity: 0,
        items: 0,
      };
      groups.set(groupKey, group);
    }
    group.gross += row.gross;
    group.deduction += row.deduction;
    group.net += row.net;
    group.wasteQuantity += row.wasteQuantity;
    group.orderQuantity += row.orderQuantity;
    group.items += row.items;
  }
  return groups;
}

function aggregateRow(label: string, group: Aggregate): ReportCell[] {
  return [
    text(label),
    text(group.type),
    text(group.unit),
    quantityNumber(group.gross, group.type),
    quantityNumber(group.deduction, group.type),
    quantityNumber(group.net, group.type),
    decimalNumber(group.wasteQuantity),
    quantityNumber(group.orderQuantity, group.type),
    integerNumber(group.items),
  ];
}

function summarySheet(report: QuantityReport): Sheet {
  const metadataRows = [
    [t("report.meta.property"), report.metadata.facility],
    [t("report.meta.client"), report.metadata.client],
    [t("report.meta.projectNumber"), report.metadata.projectNumber],
    [t("report.meta.revision"), report.metadata.revision],
    [t("report.meta.preparedBy"), report.metadata.preparedBy],
    [t("report.meta.date"), report.metadata.reportDate],
    [t("report.meta.notes"), report.metadata.notes],
  ]
    .filter(([, value]) => Boolean(value))
    .map(([label, value]) => [text(label), text(value)]);
  const rows: ReportCell[][] = [
    ...(report.metadata.reportTitle
      ? [[text(t("report.meta.reportTitle")), text(report.metadata.reportTitle)]]
      : []),
    [text(t("xlsx.field.project")), text(report.projectName)],
    ...metadataRows,
    [text(t("xlsx.field.documents")), text(report.documentName)],
    [text(t("xlsx.field.sha256")), text(report.documentSha256)],
    [text(t("xlsx.field.generatedAt")), text(report.generatedAt)],
    [text(t("xlsx.field.scale")), text(report.scaleSummary)],
    [
      text(t("xlsx.field.hiddenExcluded")),
      text(report.hiddenExcluded ? t("common.yes") : t("common.no")),
    ],
    [
      text(t("xlsx.field.uncalibratedExcluded")),
      integerNumber(report.summary.uncalibratedExcluded),
    ],
    [],
    [
      text(t("report.column.quantityType")),
      text(t("report.column.unit")),
      text(t("report.column.gross")),
      text(t("report.column.deduction")),
      text(t("report.column.net")),
      text(t("report.column.wasteQuantity")),
      text(t("report.column.orderQuantity")),
      text(t("report.column.itemCount")),
    ],
    ...report.summary.totals.map((total) => [
      text(total.type),
      text(total.unit),
      quantityNumber(total.gross, total.type),
      quantityNumber(total.deduction, total.type),
      quantityNumber(total.net, total.type),
      decimalNumber(total.wasteQuantity),
      quantityNumber(total.orderQuantity, total.type),
      integerNumber(total.items),
    ]),
  ];
  return { name: t("xlsx.sheet.summary"), rows, widths: [24, 18, 14, 14, 14, 16, 16, 10] };
}

function byCategorySheet(report: QuantityReport): Sheet {
  const rows: ReportCell[][] = [
    [
      text(t("report.column.category")),
      text(t("report.column.quantityType")),
      text(t("report.column.unit")),
      text(t("report.column.gross")),
      text(t("report.column.deduction")),
      text(t("report.column.net")),
      text(t("report.column.wasteQuantity")),
      text(t("report.column.orderQuantity")),
      text(t("report.column.itemCount")),
    ],
  ];
  for (const category of report.summary.categories) {
    for (const total of category.totals) {
      rows.push(aggregateRow(category.categoryName, total));
    }
  }
  return { name: t("xlsx.sheet.byCategory"), rows, widths: [26, 16, 10, 14, 14, 14, 16, 16, 10] };
}

function byRoomSheet(report: QuantityReport): Sheet {
  const groups = aggregateRows(
    report.summary.rows,
    (row) => `${row.room}\u0000${row.type}\u0000${row.unit}`,
  );
  const rows: ReportCell[][] = [
    [
      text(t("report.column.room")),
      text(t("report.column.quantityType")),
      text(t("report.column.unit")),
      text(t("report.column.gross")),
      text(t("report.column.deduction")),
      text(t("report.column.net")),
      text(t("report.column.wasteQuantity")),
      text(t("report.column.orderQuantity")),
      text(t("report.column.itemCount")),
    ],
  ];
  for (const [key, group] of groups) {
    const [room] = key.split("\u0000");
    rows.push(aggregateRow(room || t("xlsx.noRoom"), group));
  }
  return { name: t("xlsx.sheet.byRoom"), rows, widths: [26, 16, 10, 14, 14, 14, 16, 16, 10] };
}

function byPageSheet(project: Project): Sheet {
  const summary = calculateQuantitiesByPage(project);
  const rows: ReportCell[][] = [
    [
      text(t("report.markup.page")),
      text(t("xlsx.column.pageName")),
      text(t("xlsx.column.building")),
      text(t("xlsx.column.floor")),
      text(t("report.column.category")),
      text(t("report.column.room")),
      text(t("report.column.quantityType")),
      text(t("report.column.unit")),
      text(t("report.column.gross")),
      text(t("report.column.deduction")),
      text(t("report.column.net")),
      text(t("report.column.wasteQuantity")),
      text(t("report.column.orderQuantity")),
      text(t("report.column.itemCount")),
    ],
  ];
  for (const row of summary.rows) {
    rows.push([
      integerNumber(row.page),
      text(row.pageName),
      text(row.building),
      text(row.floor),
      text(row.categoryName),
      text(row.room),
      text(row.type),
      text(row.unit),
      quantityNumber(row.gross, row.type),
      quantityNumber(row.deduction, row.type),
      quantityNumber(row.net, row.type),
      decimalNumber(row.wasteQuantity),
      quantityNumber(row.orderQuantity, row.type),
      integerNumber(row.items),
    ]);
  }
  return {
    name: t("xlsx.sheet.byPage"),
    rows,
    widths: [8, 24, 18, 16, 24, 20, 16, 10, 14, 14, 14, 16, 16, 10],
  };
}

function markupsSheet(project: Project): Sheet {
  return {
    name: t("xlsx.sheet.markups"),
    rows: markupTable(project),
    widths: [8, 16, 22, 30, 16, 10, 30, 34, 24, 22, 18, 24, 24],
  };
}

function elementAuditSheet(project: Project): Sheet {
  const definitions = new Map(
    project.elementDefinitions.map((definition) => [definition.id, definition]),
  );
  const contributions = projectBoqQuantityContributions(project);
  const parameterIds = [
    ...new Set(contributions.flatMap((entry) => Object.keys(entry.parameters))),
  ].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const headers = [
    "Page",
    "Markup ID",
    "Source type",
    "Element / markup",
    "Trade",
    "Generated quantity",
    "BOQ item ID",
    "Source unit",
    "BOQ unit",
    "Sign",
    "Entered formula",
    ...parameterIds,
    "Calculated quantity",
    "Measurement rule note",
    "Input units",
  ];
  const rows: ReportCell[][] = [headers.map(text)];
  for (const contribution of contributions) {
    const definition = contribution.definitionId
      ? definitions.get(contribution.definitionId)
      : undefined;
    const rule = definition?.outputs.find((entry) => entry.id === contribution.ruleId);
    const rowNumber = rows.length + 1;
    const parameterStartColumn = 11;
    const parameterCells = Object.fromEntries(
      parameterIds.map((id, index) => [
        id,
        `${columnName(parameterStartColumn + index)}${rowNumber}`,
      ]),
    );
    let excelFormula: string | undefined;
    try {
      const positive = quantityFormulaToExcel(String(contribution.formula ?? ""), parameterCells);
      excelFormula = contribution.sign === "deduct" ? `=-ABS(${positive.slice(1)})` : positive;
    } catch {
      // Preserve the displayed source formula and cached result if a legacy or
      // hand-edited rule cannot be translated to Excel cell references.
      excelFormula = undefined;
    }
    const page = project.pages.findIndex((entry) => entry.id === contribution.pageId) + 1;
    const parameterValues = parameterIds.map((id) => {
      const value = contribution.parameters[id];
      return typeof value === "number" ? decimalNumber(value) : text("");
    });
    rows.push([
      integerNumber(page),
      text(contribution.itemId ?? contribution.sourceId),
      text(contribution.sourceKind),
      text(definition?.label ?? contribution.sourceLabel),
      text(contribution.trade ?? rule?.trade ?? ""),
      text(contribution.outputLabel ?? rule?.label ?? ""),
      text(contribution.boqItemId),
      text(contribution.sourceUnit ?? ""),
      text(contribution.unit),
      text(contribution.sign === "deduct" ? "−" : "+"),
      text(contribution.formula),
      ...parameterValues,
      {
        text: contribution.quantity.toFixed(3),
        value: contribution.quantity,
        ...(excelFormula ? { formula: excelFormula } : {}),
      },
      text(contribution.measurementRule ?? rule?.measurementRule ?? ""),
      text(
        parameterIds
          .filter((id) => contribution.inputUnits[id])
          .map((id) => `${id}: ${contribution.inputUnits[id]}`)
          .join("; "),
      ),
    ]);
  }
  return {
    name: "Element audit",
    rows,
    widths: [8, 24, 16, 28, 20, 28, 24, 12, 12, 8, 34, ...parameterIds.map(() => 14), 20, 42, 38],
  };
}

function elementRulesSheet(project: Project): Sheet {
  const rows: ReportCell[][] = [
    [
      text("Element typology"),
      text("Parameter defaults"),
      text("Output"),
      text("Trade"),
      text("BOQ item"),
      text("Unit"),
      text("Sign"),
      text("Formula"),
      text("Measurement rule"),
      text("Enabled"),
    ],
  ];
  for (const definition of project.elementDefinitions) {
    const parameters = definition.parameters
      .map((parameter) => `${parameter.id}=${parameter.defaultValue} ${parameter.unit}`)
      .join("; ");
    for (const rule of definition.outputs) {
      const destination = project.boqItems.find((item) => item.id === rule.boqItemId);
      rows.push([
        text(definition.label),
        text(parameters),
        text(rule.label),
        text(rule.trade ?? ""),
        text(destination?.code ?? (rule.boqItemId ? `[missing: ${rule.boqItemId}]` : "Unlinked")),
        text(rule.unit),
        text(rule.sign === "deduct" ? "−" : "+"),
        text(quantityFormulaForAudit(rule.formula)),
        text(rule.measurementRule ?? ""),
        text(rule.enabled ? "Yes" : "No"),
      ]);
    }
  }
  return {
    name: "QS rules",
    rows,
    widths: [28, 48, 28, 20, 24, 12, 8, 36, 48, 10],
  };
}

function boqTotalsSheet(project: Project): Sheet {
  const totals = new Map(
    calculateProjectBoqTotals(project).map((entry) => [entry.boqItemId, entry]),
  );
  const auditContributions = projectBoqQuantityContributions(project);
  const lastAuditRow = Math.max(2, auditContributions.length + 1);
  const auditParameterIds = [
    ...new Set(auditContributions.flatMap((entry) => Object.keys(entry.parameters))),
  ].sort();
  const quantityColumn = columnName(11 + auditParameterIds.length);
  const registered = project.boqItems.map((item) => ({
    id: item.id,
    code: item.code,
    description: item.description,
    trade: item.trade ?? "",
    unit: item.unit,
  }));
  const registeredIds = new Set(registered.map((item) => item.id));
  const orphaned = [...totals.values()]
    .filter((total) => !registeredIds.has(total.boqItemId))
    .map((total) => ({
      id: total.boqItemId,
      code: "[missing]",
      description: "Unregistered BOQ destination",
      trade: "",
      unit: total.unit,
    }));
  const items = [...registered, ...orphaned];
  const rows: ReportCell[][] = [
    [
      text("BOQ item ID"),
      text("Item code"),
      text("BOQ description"),
      text("Trade"),
      text("Unit"),
      text("Net quantity"),
      text("Source contributions"),
    ],
  ];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const total = totals.get(item.id);
    const rowNumber = index + 2;
    const formula = `=SUMIF('Element audit'!$G$2:$G$${lastAuditRow},A${rowNumber},'Element audit'!$${quantityColumn}$2:$${quantityColumn}$${lastAuditRow})`;
    rows.push([
      text(item.id),
      text(item.code),
      text(item.description),
      text(item.trade),
      text(item.unit),
      {
        text: (total?.quantity ?? 0).toFixed(3),
        value: total?.quantity ?? 0,
        formula,
      },
      integerNumber(total?.contributions.length ?? 0),
    ]);
  }
  return { name: "BOQ linked totals", rows, widths: [26, 18, 48, 24, 12, 20, 20] };
}

function sourceNotesSheet(project: Project, report: QuantityReport): Sheet {
  const rows: ReportCell[][] = [
    [text(t("xlsx.column.field")), text(t("report.markup.value"))],
    [text(t("xlsx.field.project")), text(project.name)],
    [text(t("xlsx.field.generatedAt")), text(report.generatedAt)],
    [text(t("xlsx.field.scale")), text(report.scaleSummary)],
    [
      text(t("xlsx.field.hiddenExcluded")),
      text(report.hiddenExcluded ? t("common.yes") : t("common.no")),
    ],
    [
      text(t("xlsx.field.uncalibratedExcluded")),
      integerNumber(report.summary.uncalibratedExcluded),
    ],
    [
      text(t("xlsx.field.appVersion")),
      text(typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : ""),
    ],
    [text(t("xlsx.field.projectSchema")), integerNumber(project.schemaVersion)],
    [],
    [
      text(t("xlsx.column.document")),
      text(t("xlsx.column.kind")),
      text(t("xlsx.column.pages")),
      text(t("xlsx.column.sha256")),
      text(t("xlsx.column.path")),
    ],
    ...project.documents.map((document) => [
      text(document.name),
      text(document.kind),
      integerNumber(document.pageCount),
      text(document.sha256),
      text(document.path ?? document.relativePath ?? ""),
    ]),
  ];
  return { name: t("xlsx.sheet.sourceNotes"), rows, widths: [26, 18, 10, 68, 60] };
}

/**
 * Builds a local XLSX workbook from the same derived report model as the CSV
 * and PDF exports. Nothing in the project is modified.
 */
export function exportQuantityWorkbook(project: Project, report: QuantityReport): Uint8Array {
  const sheets = [
    summarySheet(report),
    byCategorySheet(report),
    byRoomSheet(report),
    byPageSheet(project),
    markupsSheet(project),
    elementAuditSheet(project),
    elementRulesSheet(project),
    boqTotalsSheet(project),
    sourceNotesSheet(project, report),
  ];
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(contentTypes(sheets)),
    "_rels/.rels": strToU8(packageRels()),
    "xl/workbook.xml": strToU8(workbookXml(sheets)),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRels(sheets)),
    "xl/styles.xml": strToU8(stylesXml()),
  };
  sheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(sheetXml(sheet));
  });
  return zipSync(files, { level: 6 });
}
