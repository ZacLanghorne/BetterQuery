import { describe, expect, it } from "vitest";
import {
  BQ_DRAG_MIME,
  clearActiveDragPayload,
  getActiveDragPayload,
  isSqlInsertableDragPayload,
  type MinimalDataTransfer,
  parseDragPayload,
  readBetterQueryDrag,
  serializeDragPayload,
  startBetterQueryDrag,
} from "./drag-payload";

function makeFakeDataTransfer(): MinimalDataTransfer {
  const store = new Map<string, string>();
  return {
    effectAllowed: "none",
    get types() {
      return Array.from(store.keys());
    },
    setData(format, data) {
      store.set(format, data);
    },
    getData(format) {
      return store.get(format) ?? "";
    },
  };
}

describe("drag-payload", () => {
  it("serializes and parses favourite and explorer payloads", () => {
    const fav = {
      type: "favourite" as const,
      favId: "fav-123",
      insertText: "`proj.ds.tbl`",
      label: "tbl",
    };
    expect(parseDragPayload(serializeDragPayload(fav))).toEqual(fav);

    const obj = {
      type: "explorer-object" as const,
      insertText: "column_a",
      label: "column_a",
    };
    expect(parseDragPayload(serializeDragPayload(obj))).toEqual(obj);
    expect(isSqlInsertableDragPayload(obj)).toBe(true);

    const folderPayload = {
      type: "favourite-folder" as const,
      folderId: "fld-1",
      label: "Finance",
    };
    expect(parseDragPayload(serializeDragPayload(folderPayload))).toEqual(
      folderPayload
    );
    expect(isSqlInsertableDragPayload(folderPayload)).toBe(false);

    const wsPayload = {
      type: "workspace-entry" as const,
      path: "C:\\sql\\q.sql",
      name: "q.sql",
      isDir: false,
    };
    expect(parseDragPayload(serializeDragPayload(wsPayload))).toEqual(wsPayload);
    expect(isSqlInsertableDragPayload(wsPayload)).toBe(false);

    const tabPayload = {
      type: "editor-tab" as const,
      tabId: "tab-1",
      fromPane: "left" as const,
      title: "Query 1",
    };
    expect(parseDragPayload(serializeDragPayload(tabPayload))).toEqual(tabPayload);
    expect(isSqlInsertableDragPayload(tabPayload)).toBe(false);

    expect(parseDragPayload("not json")).toBeNull();
    expect(parseDragPayload("{}")).toBeNull();
  });

  it("reads active payload during dragover and clears on drop/dragend", () => {
    clearActiveDragPayload();
    const dt = makeFakeDataTransfer();
    const payload = {
      type: "favourite" as const,
      favId: "fav-q1",
      insertText: "SELECT 1;",
      label: "Healthcheck",
    };

    startBetterQueryDrag(dt, payload);
    expect(dt.effectAllowed).toBe("copyMove");
    expect(dt.getData("text/plain")).toBe("SELECT 1;");
    expect(parseDragPayload(dt.getData(BQ_DRAG_MIME))).toEqual(payload);
    expect(getActiveDragPayload()).toEqual(payload);

    // Simulates WebView2 dragover where DataTransfer.getData() returns ""
    expect(
      readBetterQueryDrag({ getData: () => "", types: [BQ_DRAG_MIME] })
    ).toEqual(payload);

    clearActiveDragPayload();
    expect(getActiveDragPayload()).toBeNull();
    // Still parses if DataTransfer exposes MIME on drop
    expect(readBetterQueryDrag(dt)).toEqual(payload);
  });
});
