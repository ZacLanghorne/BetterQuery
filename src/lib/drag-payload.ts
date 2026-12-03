export const BQ_DRAG_MIME = "application/x-betterquery-drag";

export type BetterQueryDragPayload =
  | {
      type: "favourite";
      favId: string;
      insertText: string;
      label: string;
    }
  | {
      type: "favourite-folder";
      folderId: string;
      label: string;
    }
  | {
      type: "explorer-object";
      insertText: string;
      label: string;
    }
  | {
      type: "workspace-entry";
      path: string;
      name: string;
      isDir: boolean;
    }
  | {
      type: "editor-tab";
      tabId: string;
      fromPane: "left" | "right";
      title: string;
    };

let activeDragPayload: BetterQueryDragPayload | null = null;

export function setActiveDragPayload(
  payload: BetterQueryDragPayload | null
): void {
  activeDragPayload = payload;
}

export function getActiveDragPayload(): BetterQueryDragPayload | null {
  return activeDragPayload;
}

export function clearActiveDragPayload(): void {
  activeDragPayload = null;
}

export function serializeDragPayload(payload: BetterQueryDragPayload): string {
  return JSON.stringify(payload);
}

export function parseDragPayload(raw: string): BetterQueryDragPayload | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BetterQueryDragPayload>;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      parsed.type === "favourite" &&
      typeof parsed.favId === "string" &&
      typeof parsed.insertText === "string" &&
      typeof parsed.label === "string"
    ) {
      return {
        type: "favourite",
        favId: parsed.favId,
        insertText: parsed.insertText,
        label: parsed.label,
      };
    }
    if (
      parsed.type === "favourite-folder" &&
      typeof parsed.folderId === "string" &&
      typeof parsed.label === "string"
    ) {
      return {
        type: "favourite-folder",
        folderId: parsed.folderId,
        label: parsed.label,
      };
    }
    if (
      parsed.type === "explorer-object" &&
      typeof parsed.insertText === "string" &&
      typeof parsed.label === "string"
    ) {
      return {
        type: "explorer-object",
        insertText: parsed.insertText,
        label: parsed.label,
      };
    }
    if (
      parsed.type === "workspace-entry" &&
      typeof parsed.path === "string" &&
      typeof parsed.name === "string" &&
      typeof parsed.isDir === "boolean"
    ) {
      return {
        type: "workspace-entry",
        path: parsed.path,
        name: parsed.name,
        isDir: parsed.isDir,
      };
    }
    if (
      parsed.type === "editor-tab" &&
      typeof parsed.tabId === "string" &&
      (parsed.fromPane === "left" || parsed.fromPane === "right") &&
      typeof parsed.title === "string"
    ) {
      return {
        type: "editor-tab",
        tabId: parsed.tabId,
        fromPane: parsed.fromPane,
        title: parsed.title,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function isSqlInsertableDragPayload(
  payload: BetterQueryDragPayload | null
): payload is Extract<
  BetterQueryDragPayload,
  { type: "favourite" | "explorer-object" }
> {
  return (
    payload !== null &&
    (payload.type === "favourite" || payload.type === "explorer-object")
  );
}

export interface MinimalDataTransfer {
  effectAllowed: string;
  types?: readonly string[];
  setData(format: string, data: string): void;
  getData(format: string): string;
}

function getPlainTextForDrag(payload: BetterQueryDragPayload): string {
  switch (payload.type) {
    case "favourite":
    case "explorer-object":
      return payload.insertText;
    case "favourite-folder":
      return payload.label;
    case "workspace-entry":
      return payload.name;
    case "editor-tab":
      return payload.title;
  }
}

/**
 * Initiates an in-app HTML5 drag from Explorer, Favourites, or Workspace Files, storing
 * the payload in both DataTransfer and an in-memory fallback (needed because WebView2
 * restricts DataTransfer.getData() during dragenter/dragover events).
 */
export function startBetterQueryDrag(
  dataTransfer: MinimalDataTransfer,
  payload: BetterQueryDragPayload
): void {
  setActiveDragPayload(payload);
  dataTransfer.effectAllowed =
    payload.type === "favourite-folder" ||
    payload.type === "workspace-entry" ||
    payload.type === "editor-tab"
      ? "move"
      : "copyMove";
  try {
    dataTransfer.setData(BQ_DRAG_MIME, serializeDragPayload(payload));
  } catch {
    // Ignore custom MIME restrictions on synthetic/test DataTransfer objects
  }
  try {
    dataTransfer.setData("text/plain", getPlainTextForDrag(payload));
  } catch {
    // Ignore
  }
}

export function readBetterQueryDrag(
  dataTransfer: Pick<MinimalDataTransfer, "getData" | "types"> | null | undefined
): BetterQueryDragPayload | null {
  if (activeDragPayload) {
    return activeDragPayload;
  }
  if (!dataTransfer) return null;
  try {
    const raw = dataTransfer.getData(BQ_DRAG_MIME);
    return parseDragPayload(raw);
  } catch {
    return null;
  }
}
