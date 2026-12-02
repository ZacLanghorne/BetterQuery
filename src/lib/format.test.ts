import { describe, expect, it } from "vitest";
import { estimateCostUsd, formatBytes, formatCostUsd, formatDurationMs } from "./format";

describe("format utilities", () => {
  it("formats IEC byte sizes cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.00 KiB");
    expect(formatBytes(1024 ** 3 * 2.5)).toBe("2.50 GiB");
    expect(formatBytes(null)).toBe("—");
  });

  it("estimates and formats USD cost at $6.25/TiB", () => {
    const oneTiB = 1024 ** 4;
    expect(estimateCostUsd(oneTiB, 6.25)).toBeCloseTo(6.25, 6);
    expect(formatCostUsd(0)).toBe("$0.00");
    expect(formatCostUsd(0.00002)).toBe("<$0.0001");
    expect(formatCostUsd(0.0042)).toBe("$0.0042");
    expect(formatCostUsd(6.25)).toBe("$6.25");
  });

  it("formats durations cleanly", () => {
    expect(formatDurationMs(420)).toBe("420 ms");
    expect(formatDurationMs(2340)).toBe("2.34 s");
    expect(formatDurationMs(65400)).toBe("1m 5.4s");
  });
});
