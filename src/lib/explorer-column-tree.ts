import type { CachedColumnInfo } from "../types/ipc";

export interface VisibleColumnRow {
  column: CachedColumnInfo;
  displayName: string;
  depth: number;
  isRecord: boolean;
  hasChildren: boolean;
  expanded: boolean;
  childCount: number;
  typeLabel: string;
}

export function makeResourceKey(
  projectId: string,
  datasetId: string,
  resourceName: string
): string {
  return `${projectId}.${datasetId}.${resourceName}`;
}

export function makeColumnExpandKey(
  resourceKey: string,
  columnPath: string
): string {
  return `${resourceKey}::${columnPath}`;
}

/**
 * Builds the flat list of currently visible columns for an expanded table/view,
 * revealing nested RECORD/STRUCT sub-columns only when their parent path is expanded.
 */
export function buildVisibleColumnRows(
  columns: CachedColumnInfo[],
  resourceKey: string,
  expandedColumnPaths: Record<string, boolean>
): VisibleColumnRow[] {
  if (columns.length === 0) return [];

  const sorted = [...columns].sort((a, b) => a.ordinalPos - b.ordinalPos);
  const byPath = new Set(sorted.map((c) => c.columnPath));
  const childrenByParent = new Map<string, CachedColumnInfo[]>();

  for (const col of sorted) {
    const lastDot = col.columnPath.lastIndexOf(".");
    const rawParent = lastDot >= 0 ? col.columnPath.slice(0, lastDot) : "";
    const parentKey = rawParent && byPath.has(rawParent) ? rawParent : "";

    let bucket = childrenByParent.get(parentKey);
    if (!bucket) {
      bucket = [];
      childrenByParent.set(parentKey, bucket);
    }
    bucket.push(col);
  }

  const rows: VisibleColumnRow[] = [];

  const visit = (parentKey: string, depth: number) => {
    const children = childrenByParent.get(parentKey);
    if (!children) return;

    for (const col of children) {
      const subCols = childrenByParent.get(col.columnPath) ?? [];
      const upperType = col.dataType.toUpperCase();
      const hasChildren = subCols.length > 0;
      const isRecord =
        upperType === "RECORD" || upperType === "STRUCT" || hasChildren;
      const expanded =
        hasChildren &&
        Boolean(expandedColumnPaths[makeColumnExpandKey(resourceKey, col.columnPath)]);

      const lastDot = col.columnPath.lastIndexOf(".");
      const displayName =
        lastDot >= 0 ? col.columnPath.slice(lastDot + 1) : col.columnPath;
      const typeLabel =
        col.mode.toUpperCase() === "REPEATED"
          ? `ARRAY<${col.dataType}>`
          : col.dataType;

      rows.push({
        column: col,
        displayName,
        depth,
        isRecord,
        hasChildren,
        expanded,
        childCount: subCols.length,
        typeLabel,
      });

      if (expanded) {
        visit(col.columnPath, depth + 1);
      }
    }
  };

  visit("", 0);
  return rows;
}
