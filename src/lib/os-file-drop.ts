import { pathsEqual } from "./path-utils";
import type { EditorPane } from "./split-tabs";

export const OS_FILE_DROP_EVENT = "betterquery://os-file-drop";
export const OS_FILE_DROP_MESSAGE_TYPE = "betterquery:os-file-drop";
export const OS_FILE_DROP_PANE_ATTR = "data-os-file-drop-pane";

export interface OsFileDropEventPayload {
  paths: string[];
  pane: EditorPane;
}

interface WebView2ChromeWindow {
  chrome?: {
    webview?: {
      postMessageWithAdditionalObjects?: (
        message: unknown,
        additionalObjects: ArrayLike<unknown>
      ) => void;
    };
  };
}

export function parseOsFileDropPane(
  value: string | null | undefined
): EditorPane | null {
  if (value === "left" || value === "right") {
    return value;
  }
  return null;
}

export function isExternalOsFileDrag(
  dataTransfer: Pick<DataTransfer, "types"> | null | undefined,
  hasInternalPayload: boolean
): boolean {
  if (hasInternalPayload || !dataTransfer?.types) {
    return false;
  }
  return Array.from(dataTransfer.types).includes("Files");
}

export function normalizeDroppedPaths(paths: readonly string[]): string[] {
  const result: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (result.some((existing) => pathsEqual(existing, trimmed))) continue;
    result.push(trimmed);
  }
  return result;
}

export function serializeOsFileDropMessage(pane: EditorPane): string {
  return JSON.stringify({ type: OS_FILE_DROP_MESSAGE_TYPE, pane });
}

export function postOsFileDropToHost(
  files: FileList | readonly File[],
  pane: EditorPane
): boolean {
  if (files.length === 0 || typeof window === "undefined") {
    return false;
  }
  const webview = (window as unknown as WebView2ChromeWindow).chrome?.webview;
  if (typeof webview?.postMessageWithAdditionalObjects !== "function") {
    return false;
  }
  try {
    const fileArray = Array.from(files);
    webview.postMessageWithAdditionalObjects(
      serializeOsFileDropMessage(pane),
      fileArray
    );
    return true;
  } catch {
    return false;
  }
}
