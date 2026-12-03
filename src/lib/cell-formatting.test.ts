import { describe, expect, it } from "vitest";
import {
  classifyDataType,
  formatTemporalDisplay,
  getCellTypeStyle,
} from "./cell-formatting";

describe("cell-formatting", () => {
  it("classifies BigQuery data types into semantic color categories", () => {
    expect(classifyDataType("INT64")).toBe("integer");
    expect(classifyDataType("INTEGER")).toBe("integer");
    expect(classifyDataType("FLOAT64")).toBe("decimal");
    expect(classifyDataType("NUMERIC")).toBe("decimal");
    expect(classifyDataType("BIGNUMERIC")).toBe("decimal");
    expect(classifyDataType("BOOL")).toBe("boolean");
    expect(classifyDataType("DATE")).toBe("date");
    expect(classifyDataType("TIME")).toBe("time");
    expect(classifyDataType("DATETIME")).toBe("datetime");
    expect(classifyDataType("TIMESTAMP")).toBe("timestamp");
    expect(classifyDataType("INTERVAL")).toBe("interval");
    expect(classifyDataType("BYTES")).toBe("bytes");
    expect(classifyDataType("GEOGRAPHY")).toBe("geography");
    expect(classifyDataType("STRING")).toBe("string");
  });

  it("formats decoded and raw BigQuery TIMESTAMP and DATETIME values cleanly", () => {
    expect(formatTemporalDisplay("2025-01-01 00:00:00 UTC", "TIMESTAMP")).toEqual({
      main: "2025-01-01 00:00:00",
      suffix: "UTC",
    });
    expect(
      formatTemporalDisplay("2025-01-01T12:34:56.780000Z", "TIMESTAMP")
    ).toEqual({
      main: "2025-01-01 12:34:56.78",
      suffix: "UTC",
    });
    expect(formatTemporalDisplay("1.7356896E9", "TIMESTAMP")).toEqual({
      main: "2025-01-01 00:00:00",
      suffix: "UTC",
    });
    expect(
      formatTemporalDisplay("2025-03-15T09:30:45.000000", "DATETIME")
    ).toEqual({
      main: "2025-03-15 09:30:45",
    });
    expect(
      formatTemporalDisplay("2025-03-15T09:30:45.125000", "DATETIME")
    ).toEqual({
      main: "2025-03-15 09:30:45.125",
    });
  });

  it("returns distinct tabular styles per semantic category", () => {
    expect(getCellTypeStyle("integer", 42)).toEqual({
      textClass: "text-sky-300",
      tabular: true,
    });
    expect(getCellTypeStyle("decimal", "12.5")).toEqual({
      textClass: "text-pink-300",
      tabular: true,
    });
    expect(getCellTypeStyle("timestamp", "2025-01-01 00:00:00 UTC")).toEqual({
      textClass: "text-cyan-300",
      tabular: true,
    });
    expect(getCellTypeStyle("date", "2025-01-01")).toEqual({
      textClass: "text-teal-300",
      tabular: true,
    });
    expect(getCellTypeStyle("boolean", true).textClass).toBe("text-emerald-400");
    expect(getCellTypeStyle("boolean", false).textClass).toBe("text-rose-400");
  });
});
