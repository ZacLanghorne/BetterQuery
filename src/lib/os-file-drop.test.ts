import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isExternalOsFileDrag,
  isUploadableDataFilePath,
  normalizeDroppedPaths,
  OS_FILE_DROP_MESSAGE_TYPE,
  parseOsFileDropPane,
  partitionDroppedPaths,
  postOsFileDropToHost,
  serializeOsFileDropMessage,
} from "./os-file-drop";

describe("os-file-drop helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parses valid editor pane drop target attributes", () => {
    expect(parseOsFileDropPane("left")).toBe("left");
    expect(parseOsFileDropPane("right")).toBe("right");
    expect(parseOsFileDropPane("other")).toBeNull();
    expect(parseOsFileDropPane(null)).toBeNull();
    expect(parseOsFileDropPane(undefined)).toBeNull();
  });

  it("serializes a JSON string message and forwards a plain File array to WebView2", () => {
    const serialized = serializeOsFileDropMessage("right");
    expect(typeof serialized).toBe("string");
    expect(JSON.parse(serialized)).toEqual({
      type: OS_FILE_DROP_MESSAGE_TYPE,
      pane: "right",
    });

    const postMock = vi.fn();
    vi.stubGlobal("window", {
      chrome: {
        webview: {
          postMessageWithAdditionalObjects: postMock,
        },
      },
    });

    const fakeFile = { name: "query.sql" } as File;
    const fakeFileList = {
      0: fakeFile,
      length: 1,
      item: (index: number) => (index === 0 ? fakeFile : null),
      *[Symbol.iterator]() {
        yield fakeFile;
      },
    } as unknown as FileList;

    expect(postOsFileDropToHost(fakeFileList, "right")).toBe(true);
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith(serialized, [fakeFile]);
    expect(typeof postMock.mock.calls[0][0]).toBe("string");
    expect(Array.isArray(postMock.mock.calls[0][1])).toBe(true);
  });

  it("identifies external OS file drags without colliding with internal drags", () => {
    expect(isExternalOsFileDrag({ types: ["Files"] }, false)).toBe(true);
    expect(isExternalOsFileDrag({ types: ["Files", "text/plain"] }, false)).toBe(
      true
    );
    expect(isExternalOsFileDrag({ types: ["Files"] }, true)).toBe(false);
    expect(isExternalOsFileDrag({ types: ["text/plain"] }, false)).toBe(false);
    expect(isExternalOsFileDrag(null, false)).toBe(false);
    expect(isExternalOsFileDrag(undefined, false)).toBe(false);
  });

  it("trims, skips empties, and deduplicates dropped Windows paths case-insensitively", () => {
    expect(
      normalizeDroppedPaths([
        "  C:\\sql\\models\\daily.sql  ",
        "",
        "   ",
        "c:/sql/models/daily.sql",
        "C:\\sql\\models\\weekly.sql",
        "C:\\SQL\\Models\\Weekly.sql",
      ])
    ).toEqual([
      "C:\\sql\\models\\daily.sql",
      "C:\\sql\\models\\weekly.sql",
    ]);
  });

  it("identifies uploadable data files and partitions dropped paths", () => {
    expect(isUploadableDataFilePath("C:\\data\\sales.CSV")).toBe(true);
    expect(isUploadableDataFilePath("C:\\data\\metrics.tsv")).toBe(true);
    expect(isUploadableDataFilePath("C:\\data\\workbook.xlsx")).toBe(true);
    expect(isUploadableDataFilePath("C:\\data\\legacy.xls")).toBe(true);
    expect(isUploadableDataFilePath("C:\\data\\binary.xlsb")).toBe(true);
    expect(isUploadableDataFilePath("C:\\data\\events.parquet")).toBe(true);
    expect(isUploadableDataFilePath("C:\\sql\\query.sql")).toBe(false);
    expect(isUploadableDataFilePath(".csv")).toBe(false);

    expect(
      partitionDroppedPaths([
        "C:\\sql\\query.sql",
        "C:\\data\\sales.csv",
        "C:\\data\\report.xlsx",
        "C:\\notes\\readme.txt",
      ])
    ).toEqual({
      dataFiles: ["C:\\data\\sales.csv", "C:\\data\\report.xlsx"],
      editorFiles: ["C:\\sql\\query.sql", "C:\\notes\\readme.txt"],
    });
  });
});
