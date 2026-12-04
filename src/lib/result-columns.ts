import type { ColumnSchema } from "../types/ipc";
import { classifyDataType, formatTemporalDisplay } from "./cell-formatting";

export interface ProjectedLeafColumn {
  kind: "leaf";
  key: string;
  rootColIdx: number;
  fieldPath: string[];
  leafIndex: number;
  displayName: string;
  fullPathName: string;
  schema: ColumnSchema;
  expandable: boolean;
  repeatedRecord: boolean;
  parentGroupKey: string | null;
  parentGroupName: string | null;
}

export interface ProjectedGroupColumn {
  kind: "group";
  key: string;
  rootColIdx: number;
  fieldPath: string[];
  name: string;
  fullPathName: string;
  fieldCount: number;
  schema: ColumnSchema;
  children: ProjectedColumnNode[];
}

export type ProjectedColumnNode = ProjectedGroupColumn | ProjectedLeafColumn;

export interface RepeatedRecordTable {
  columns: ColumnSchema[];
  rows: Array<Record<string, unknown> | null>;
}

function isRecordType(fieldType: string): boolean {
  const upper = fieldType.toUpperCase();
  return upper === "RECORD" || upper === "STRUCT";
}

export function isExpandableRecord(col: ColumnSchema): boolean {
  return (
    isRecordType(col.fieldType) &&
    col.mode.toUpperCase() !== "REPEATED" &&
    (col.fields?.length ?? 0) > 0
  );
}

export function isRepeatedRecord(col: ColumnSchema): boolean {
  return isRecordType(col.fieldType) && col.mode.toUpperCase() === "REPEATED";
}

export function makeColumnNodeKey(
  rootColIdx: number,
  fieldPath: string[]
): string {
  return fieldPath.length === 0
    ? String(rootColIdx)
    : `${rootColIdx}:${fieldPath.join(".")}`;
}

export function isDescendantColumnKey(
  candidateKey: string,
  ancestorKey: string
): boolean {
  if (candidateKey === ancestorKey) return true;
  if (!ancestorKey.includes(":")) {
    return candidateKey.startsWith(`${ancestorKey}:`);
  }
  return candidateKey.startsWith(`${ancestorKey}.`);
}

export function collapseRecordKeyAndDescendants(
  expandedKeys: ReadonlySet<string>,
  targetKey: string
): Set<string> {
  const next = new Set<string>();
  for (const key of expandedKeys) {
    if (!isDescendantColumnKey(key, targetKey)) {
      next.add(key);
    }
  }
  return next;
}

export function collectAllExpandableKeys(schema: ColumnSchema[]): string[] {
  const keys: string[] = [];
  const visit = (col: ColumnSchema, rootColIdx: number, path: string[]) => {
    if (!isExpandableRecord(col)) return;
    keys.push(makeColumnNodeKey(rootColIdx, path));
    for (const child of col.fields) {
      visit(child, rootColIdx, [...path, child.name]);
    }
  };
  schema.forEach((col, idx) => visit(col, idx, []));
  return keys;
}

export function hasAnyExpandableRecord(schema: ColumnSchema[]): boolean {
  return schema.some((col) => isExpandableRecord(col));
}

export function buildProjectedColumnTree(
  schema: ColumnSchema[],
  expandedKeys: ReadonlySet<string>
): { tree: ProjectedColumnNode[]; leaves: ProjectedLeafColumn[] } {
  const leaves: ProjectedLeafColumn[] = [];

  const buildNode = (
    col: ColumnSchema,
    rootColIdx: number,
    rootName: string,
    fieldPath: string[],
    fullPathName: string
  ): ProjectedColumnNode => {
    const key = makeColumnNodeKey(rootColIdx, fieldPath);
    const expandable = isExpandableRecord(col);

    if (expandable && expandedKeys.has(key)) {
      const children = col.fields.map((sub) =>
        buildNode(
          sub,
          rootColIdx,
          rootName,
          [...fieldPath, sub.name],
          `${fullPathName}.${sub.name}`
        )
      );
      return {
        kind: "group",
        key,
        rootColIdx,
        fieldPath,
        name: col.name,
        fullPathName,
        fieldCount: col.fields.length,
        schema: col,
        children,
      };
    }

    const parentPath = fieldPath.slice(0, -1);
    const parentGroupKey =
      fieldPath.length > 0 ? makeColumnNodeKey(rootColIdx, parentPath) : null;
    const parentGroupName =
      fieldPath.length > 0
        ? fieldPath.length === 1
          ? rootName
          : fieldPath[fieldPath.length - 2]
        : null;

    const leaf: ProjectedLeafColumn = {
      kind: "leaf",
      key,
      rootColIdx,
      fieldPath,
      leafIndex: leaves.length,
      displayName: col.name,
      fullPathName,
      schema: col,
      expandable,
      repeatedRecord: isRepeatedRecord(col),
      parentGroupKey,
      parentGroupName,
    };
    leaves.push(leaf);
    return leaf;
  };

  const tree = schema.map((col, idx) =>
    buildNode(col, idx, col.name, [], col.name)
  );
  return { tree, leaves };
}

export function extractCellValue(
  rowValues: readonly unknown[] | undefined,
  rootColIdx: number,
  fieldPath: readonly string[]
): unknown {
  if (!rowValues) return undefined;
  let current: unknown = rowValues[rootColIdx];
  for (const segment of fieldPath) {
    if (
      current === null ||
      current === undefined ||
      typeof current !== "object" ||
      Array.isArray(current)
    ) {
      return null;
    }
    current = (current as Record<string, unknown>)[segment];
    if (current === undefined) {
      return null;
    }
  }
  return current;
}

export function extractRepeatedRecordTable(
  value: unknown,
  schemaFields?: ColumnSchema[]
): RepeatedRecordTable | null {
  if (!Array.isArray(value)) return null;

  const hasSchemaFields = Boolean(schemaFields && schemaFields.length > 0);
  const allObjectsOrNull =
    value.length > 0 &&
    value.every(
      (item) =>
        item === null || (typeof item === "object" && !Array.isArray(item))
    );

  if (!hasSchemaFields && !allObjectsOrNull) {
    return null;
  }

  let columns: ColumnSchema[];
  if (hasSchemaFields && schemaFields) {
    columns = schemaFields;
  } else {
    const discoveredNames: string[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        for (const key of Object.keys(item as Record<string, unknown>)) {
          if (!seen.has(key)) {
            seen.add(key);
            discoveredNames.push(key);
          }
        }
      }
    }
    if (discoveredNames.length === 0) {
      return null;
    }
    columns = discoveredNames.map((name) => ({
      name,
      fieldType: "STRING",
      mode: "NULLABLE",
      fields: [],
    }));
  }

  const rows = value.map((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return item as Record<string, unknown>;
    }
    return null;
  });

  return { columns, rows };
}

export const MIN_RESULT_COLUMN_WIDTH = 90;
export const MAX_AUTO_RESULT_COLUMN_WIDTH = 360;

export function formatColumnTypeLabel(
  schema: ColumnSchema,
  expandable: boolean
): string {
  if (expandable) {
    return `STRUCT{${schema.fields.length}}`;
  }
  if (schema.mode.toUpperCase() === "REPEATED") {
    return `ARRAY<${schema.fieldType}>`;
  }
  return schema.fieldType;
}

function summarizeObjectPreviewLen(val: unknown): number {
  try {
    const raw = JSON.stringify(val);
    return Math.min(raw.length, 42);
  } catch {
    return 0;
  }
}

function estimateSingleCellWidth(val: unknown, schema: ColumnSchema): number {
  if (val === null || val === undefined) {
    return Math.ceil(4 * 7.4) + 28;
  }

  if (Array.isArray(val)) {
    const prefixLen = `ARRAY[${val.length}] `.length;
    const textLen = prefixLen + summarizeObjectPreviewLen(val);
    return Math.ceil(textLen * 7.0) + 52;
  }

  if (typeof val === "object") {
    const isJson = schema.fieldType.toUpperCase() === "JSON";
    const prefixLen = isJson
      ? "JSON ".length
      : `STRUCT{${Object.keys(val as Record<string, unknown>).length}} `.length;
    const textLen = prefixLen + summarizeObjectPreviewLen(val);
    return Math.ceil(textLen * 7.0) + 52;
  }

  const category = classifyDataType(schema.fieldType);
  if (
    category === "timestamp" ||
    category === "datetime" ||
    category === "date" ||
    category === "time"
  ) {
    const formatted = formatTemporalDisplay(val, schema.fieldType);
    const len = formatted.main.length + (formatted.suffix ? formatted.suffix.length + 1 : 0);
    return Math.ceil(len * 7.4) + 28;
  }

  const text = String(val);
  const firstLineLen = text.includes("\n") ? text.indexOf("\n") : text.length;
  return Math.ceil(Math.min(firstLineLen, 80) * 7.4) + 28;
}

export function computeMaxSampledValueWidth(
  rows: readonly unknown[][],
  rootColIdx: number,
  fieldPath: readonly string[],
  schema: ColumnSchema,
  maxSampleRows = 200
): number {
  const limit = Math.min(rows.length, maxSampleRows);
  let maxWidth = 0;
  for (let i = 0; i < limit; i++) {
    const cellValue = extractCellValue(rows[i], rootColIdx, fieldPath);
    const w = estimateSingleCellWidth(cellValue, schema);
    if (w >= MAX_AUTO_RESULT_COLUMN_WIDTH) {
      return MAX_AUTO_RESULT_COLUMN_WIDTH;
    }
    if (w > maxWidth) {
      maxWidth = w;
    }
  }
  return maxWidth;
}

export function computeDefaultColumnWidth(
  displayName: string,
  typeLabel: string,
  options?: { expandable?: boolean; valueWidth?: number }
): number {
  const nameWidth =
    Math.ceil(displayName.length * 7.6) + 28 + (options?.expandable ? 20 : 0) + 14;
  const typeWidth = Math.min(Math.ceil(typeLabel.length * 6.0) + 24, 150);
  const target = Math.max(nameWidth, typeWidth, options?.valueWidth ?? 0);
  return Math.max(
    MIN_RESULT_COLUMN_WIDTH,
    Math.min(MAX_AUTO_RESULT_COLUMN_WIDTH, target)
  );
}
