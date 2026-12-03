export interface MenuPosition {
  left: number;
  top: number;
}

export interface ParentMenuRect {
  left: number;
  right: number;
  top: number;
}

const NUMERIC_FIELD_TYPES = new Set([
  "INT64",
  "FLOAT64",
  "NUMERIC",
  "BIGNUMERIC",
  "INTEGER",
  "FLOAT",
]);

/** Clamps a root context menu within the viewport, flipping left or up on overflow. */
export function clampMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  padding = 8
): MenuPosition {
  let left = x;
  let top = y;

  if (left + menuWidth + padding > viewportWidth) {
    left = Math.max(padding, x - menuWidth);
  }
  if (top + menuHeight + padding > viewportHeight) {
    top = Math.max(padding, y - menuHeight);
  }

  left = Math.max(padding, Math.min(left, Math.max(padding, viewportWidth - menuWidth - padding)));
  top = Math.max(padding, Math.min(top, Math.max(padding, viewportHeight - menuHeight - padding)));

  return { left, top };
}

/** Clamps a submenu beside its parent item, flipping horizontally on right-edge overflow. */
export function clampSubmenuPosition(
  parentRect: ParentMenuRect,
  submenuWidth: number,
  submenuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  padding = 8
): MenuPosition {
  let left = parentRect.right - 2;
  if (left + submenuWidth + padding > viewportWidth) {
    left = Math.max(padding, parentRect.left - submenuWidth + 2);
  }

  const maxTop = Math.max(padding, viewportHeight - submenuHeight - padding);
  const top = Math.max(padding, Math.min(parentRect.top - 4, maxTop));

  return {
    left: Math.max(padding, Math.min(left, Math.max(padding, viewportWidth - submenuWidth - padding))),
    top,
  };
}

/** Generates a starter BigQuery SQL query for a table, view, or routine. */
export function buildSelectQueryForResource(
  projectId: string,
  datasetId: string,
  resourceName: string,
  resourceType: string,
  limit = 100
): string {
  const fqn = `\`${projectId}.${datasetId}.${resourceName}\``;
  if (resourceType.toUpperCase() === "ROUTINE") {
    return `SELECT ${fqn}();\n`;
  }
  return `SELECT *\nFROM ${fqn}\nLIMIT ${limit};\n`;
}

/** Generates a BigQuery SELECT query targeting a specific column path. */
export function buildColumnSelectQuery(
  fqnBackticked: string,
  columnPath: string,
  limit = 100
): string {
  return `SELECT\n  ${columnPath}\nFROM ${fqnBackticked}\nLIMIT ${limit};\n`;
}

/** Formats a result grid cell value cleanly for clipboard copy. */
export function formatCellValueForClipboard(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}

/** Formats a result grid cell value as a BigQuery Standard SQL literal. */
export function formatCellValueAsSqlLiteral(
  value: unknown,
  fieldType: string
): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }

  const upperType = fieldType.toUpperCase();
  if (NUMERIC_FIELD_TYPES.has(upperType)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
    if (typeof value === "string" && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value.trim())) {
      return value.trim();
    }
  }

  const escapeSingleQuoted = (raw: string): string =>
    `'${raw.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

  if (typeof value === "object") {
    const serialized = JSON.stringify(value);
    return upperType === "JSON" ? `JSON ${escapeSingleQuoted(serialized)}` : escapeSingleQuoted(serialized);
  }

  return escapeSingleQuoted(String(value));
}

/**
 * Guards global capture-phase scroll dismissal so queued programmatic/focus
 * scroll events from Monaco's hidden textarea do not immediately close a menu.
 */
export function shouldDismissOnScroll(
  isInsideMenu: boolean,
  targetTagName: string | null,
  elapsedSinceOpenMs: number,
  graceMs = 150
): boolean {
  if (isInsideMenu) return false;
  if (elapsedSinceOpenMs < graceMs) return false;
  const upper = targetTagName?.toUpperCase() ?? "";
  if (upper === "TEXTAREA" || upper === "INPUT") return false;
  return true;
}
