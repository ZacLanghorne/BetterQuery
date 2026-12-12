import type { InspectedColumn } from "../types/ipc";

export type InspectorColumnFilterMode = "all" | "keys" | "restricted";

export interface InspectorVisibleColumnRow {
  column: InspectedColumn;
  hasChildren: boolean;
  childCount: number;
  expanded: boolean;
  isDirectMatch: boolean;
  isAncestorOnly: boolean;
}

export interface BuildInspectorColumnRowsOptions {
  search: string;
  modeFilter: InspectorColumnFilterMode;
  expandedPaths: Record<string, boolean>;
  filterCollapsedPaths: Record<string, boolean>;
}

function parentPathOf(columnPath: string): string {
  const lastDot = columnPath.lastIndexOf(".");
  return lastDot >= 0 ? columnPath.slice(0, lastDot) : "";
}

function matchesFilter(
  col: InspectedColumn,
  query: string,
  modeFilter: InspectorColumnFilterMode
): boolean {
  if (
    modeFilter === "keys" &&
    !col.isPartitionColumn &&
    col.clusterOrder === null &&
    !col.isPrimaryKey &&
    !col.isForeignKey
  ) {
    return false;
  }
  if (modeFilter === "restricted" && !col.isRestricted) {
    return false;
  }
  if (!query) return true;
  const hay =
    `${col.columnPath} ${col.formattedType} ${col.description ?? ""} ${col.policyTags.join(" ")}`.toLowerCase();
  return hay.includes(query);
}

/**
 * Returns all column paths that have at least one nested child field.
 */
export function collectExpandableColumnPaths(
  columns: InspectedColumn[]
): string[] {
  if (columns.length === 0) return [];
  const existingPaths = new Set(columns.map((c) => c.columnPath));
  const hasChildSet = new Set<string>();
  for (const col of columns) {
    const parent = parentPathOf(col.columnPath);
    if (parent && existingPaths.has(parent)) {
      hasChildSet.add(parent);
    }
  }
  return columns
    .filter((c) => hasChildSet.has(c.columnPath))
    .map((c) => c.columnPath);
}

/**
 * Builds visible column rows for Object Inspector with expandable/collapsible
 * STRUCT/RECORD hierarchies and parent-preserving search/mode filtering.
 */
export function buildInspectorColumnRows(
  columns: InspectedColumn[],
  opts: BuildInspectorColumnRowsOptions
): InspectorVisibleColumnRow[] {
  if (columns.length === 0) return [];

  const existingPaths = new Set(columns.map((c) => c.columnPath));
  const childrenByParent = new Map<string, InspectedColumn[]>();

  for (const col of columns) {
    const rawParent = parentPathOf(col.columnPath);
    const parentKey = rawParent && existingPaths.has(rawParent) ? rawParent : "";
    let bucket = childrenByParent.get(parentKey);
    if (!bucket) {
      bucket = [];
      childrenByParent.set(parentKey, bucket);
    }
    bucket.push(col);
  }

  const query = opts.search.trim().toLowerCase();
  const hasFilter = query.length > 0 || opts.modeFilter !== "all";

  const directMatches = new Set<string>();
  const includedPaths = new Set<string>();
  const ancestorsWithMatchedDescendant = new Set<string>();

  if (hasFilter) {
    for (const col of columns) {
      if (matchesFilter(col, query, opts.modeFilter)) {
        directMatches.add(col.columnPath);
        includedPaths.add(col.columnPath);
        let cur = parentPathOf(col.columnPath);
        while (cur) {
          if (existingPaths.has(cur)) {
            includedPaths.add(cur);
            ancestorsWithMatchedDescendant.add(cur);
          }
          cur = parentPathOf(cur);
        }
      }
    }
    if (includedPaths.size === 0) {
      return [];
    }
  }

  const rows: InspectorVisibleColumnRow[] = [];

  const visit = (parentKey: string) => {
    const children = childrenByParent.get(parentKey);
    if (!children) return;

    for (const col of children) {
      if (hasFilter && !includedPaths.has(col.columnPath)) {
        continue;
      }

      const subCols = childrenByParent.get(col.columnPath) ?? [];
      const hasChildren = subCols.length > 0;
      const expanded = hasChildren
        ? hasFilter
          ? (ancestorsWithMatchedDescendant.has(col.columnPath) ||
              Boolean(opts.expandedPaths[col.columnPath])) &&
            !opts.filterCollapsedPaths[col.columnPath]
          : Boolean(opts.expandedPaths[col.columnPath])
        : false;

      const isDirectMatch = !hasFilter || directMatches.has(col.columnPath);
      const isAncestorOnly = hasFilter && !isDirectMatch;

      rows.push({
        column: col,
        hasChildren,
        childCount: subCols.length,
        expanded,
        isDirectMatch,
        isAncestorOnly,
      });

      if (expanded) {
        visit(col.columnPath);
      }
    }
  };

  visit("");
  return rows;
}
