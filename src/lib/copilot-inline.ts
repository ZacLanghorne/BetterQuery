import type { CopilotInlineTriggerMode } from "../types/ipc";

function encodeFileUriChars(input: string): string {
  return input
    .replace(/%/g, "%25")
    .replace(/ /g, "%20")
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F");
}

export function localPathToFileUri(filePath: string): string {
  const slashPath = filePath.trim().replace(/\\/g, "/");
  const encoded = encodeFileUriChars(slashPath);
  if (encoded.startsWith("//")) {
    return `file:${encoded}`;
  }
  if (encoded.startsWith("/")) {
    return `file://${encoded}`;
  }
  return `file:///${encoded}`;
}

export function buildInlineDocumentUri(
  tabId: string,
  filePath?: string | null
): string {
  if (filePath?.trim()) {
    return localPathToFileUri(filePath.trim());
  }
  const safeId = tabId.replace(/[^A-Za-z0-9._-]/g, "_");
  return `inmemory://betterquery/tab-${safeId}.sql`;
}

export function isBenignInlineError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("cancel") ||
    lower.includes("superseded") ||
    lower.includes("-32800") ||
    lower.includes("-32801") ||
    lower.includes("document version mismatch")
  );
}

export function resolveInlineDebounceMs(
  raw: number | null | undefined
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(2000, Math.round(raw)));
}

export function shouldRequestInlineCompletion(params: {
  enabled: boolean;
  inlineEnabled: boolean;
  paused: boolean;
  authenticated: boolean;
  triggerMode: CopilotInlineTriggerMode;
  explicit: boolean;
  linePrefix: string;
  lineSuffix: string;
  fullSql: string;
}): boolean {
  if (!params.enabled || !params.inlineEnabled || params.paused || !params.authenticated) {
    return false;
  }

  if (params.explicit) {
    return true;
  }

  if (params.triggerMode === "manual") {
    return false;
  }

  // Avoid firing requests on completely blank scripts with whitespace only
  if (!params.fullSql.trim()) {
    return false;
  }

  // Avoid suggesting in the middle of a word when characters immediately follow cursor
  if (/^[A-Za-z0-9_$]/.test(params.lineSuffix)) {
    return false;
  }

  // Require either non-whitespace content on the current line OR prior lines of SQL
  if (!params.linePrefix.trim() && !params.fullSql.trim()) {
    return false;
  }

  return true;
}

/**
 * Strips trailing text from a completion suggestion if it redundantly duplicates
 * the text already present immediately to the right of the cursor on the same line.
 */
export function normalizeInlineSuggestionText(
  insertText: string,
  lineSuffix: string
): string {
  if (!insertText || !lineSuffix) return insertText;
  const cleanSuffix = lineSuffix.replace(/\r?\n.*$/, "");
  if (!cleanSuffix) return insertText;

  const firstNewline = insertText.indexOf("\n");
  const singleLineTail =
    firstNewline === -1 ? insertText : insertText.slice(0, firstNewline);

  if (
    firstNewline === -1 &&
    singleLineTail.endsWith(cleanSuffix) &&
    singleLineTail.length > cleanSuffix.length
  ) {
    return singleLineTail.slice(0, singleLineTail.length - cleanSuffix.length);
  }

  return insertText;
}
