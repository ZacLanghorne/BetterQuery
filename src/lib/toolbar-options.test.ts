import { describe, expect, it } from "vitest";
import {
  buildGuardSelectorState,
  buildRowLimitSelectorState,
} from "./toolbar-options";

const GIB = 1024 ** 3;

function assertUniqueOptions(options: { label: string; value: string }[]) {
  const labels = options.map((o) => o.label);
  const values = options.map((o) => o.value);
  expect(new Set(labels).size).toBe(labels.length);
  expect(new Set(values).size).toBe(values.length);
}

describe("buildGuardSelectorState", () => {
  it("shows Guard: Off once with no Unlimited option when global default is unset", () => {
    const state = buildGuardSelectorState(null, null);
    assertUniqueOptions(state.options);
    expect(state.selectedValue).toBe("default");
    expect(state.options[0]).toEqual({ label: "Guard: Off", value: "default" });
    expect(
      state.options.some((o) => o.label.toLowerCase().includes("unlimited"))
    ).toBe(false);
    expect(state.options.filter((o) => o.label === "Guard: Off")).toHaveLength(1);
    expect(state.options.some((o) => o.value === "-1")).toBe(false);
  });

  it("maps tab override -1 to default when global guard is unset", () => {
    const state = buildGuardSelectorState(-1, null);
    assertUniqueOptions(state.options);
    expect(state.selectedValue).toBe("default");
  });

  it("includes Guard: Off override and omits duplicate preset when global default is 1 GiB", () => {
    const state = buildGuardSelectorState(null, 1 * GIB);
    assertUniqueOptions(state.options);
    expect(state.selectedValue).toBe("default");
    expect(state.options[0]).toEqual({
      label: "Guard: 1.00 GiB",
      value: "default",
    });
    expect(state.options[1]).toEqual({ label: "Guard: Off", value: "-1" });
    expect(state.options.some((o) => o.label === "Guard: 1 GiB")).toBe(false);
    expect(
      state.options.some((o) => o.label.toLowerCase().includes("unlimited"))
    ).toBe(false);

    const offTab = buildGuardSelectorState(-1, 1 * GIB);
    assertUniqueOptions(offTab.options);
    expect(offTab.selectedValue).toBe("-1");

    const matchingTab = buildGuardSelectorState(1 * GIB, 1 * GIB);
    assertUniqueOptions(matchingTab.options);
    expect(matchingTab.selectedValue).toBe("default");
  });

  it("handles custom global and per-tab guard values without duplicates", () => {
    const state = buildGuardSelectorState(2 * GIB, 5 * GIB);
    assertUniqueOptions(state.options);
    expect(state.options[0]).toEqual({
      label: "Guard: 5.00 GiB",
      value: "default",
    });
    expect(state.selectedValue).toBe(String(2 * GIB));
    expect(
      state.options.some(
        (o) => o.value === String(2 * GIB) && o.label === "Guard: 2.00 GiB"
      )
    ).toBe(true);
  });
});

describe("buildRowLimitSelectorState", () => {
  it("shows Limit: 200 only once when global default is 200", () => {
    const state = buildRowLimitSelectorState(null, 200);
    assertUniqueOptions(state.options);
    expect(state.selectedValue).toBe("default");
    expect(state.options[0]).toEqual({ label: "Limit: 200", value: "default" });
    expect(state.options[1]).toEqual({ label: "Limit: Unlimited", value: "-1" });
    expect(state.options.filter((o) => o.label === "Limit: 200")).toHaveLength(
      1
    );

    const matchingTab = buildRowLimitSelectorState(200, 200);
    assertUniqueOptions(matchingTab.options);
    expect(matchingTab.selectedValue).toBe("default");

    const unlimitedTab = buildRowLimitSelectorState(-1, 200);
    assertUniqueOptions(unlimitedTab.options);
    expect(unlimitedTab.selectedValue).toBe("-1");
  });

  it("shows Limit: Unlimited once with no redundant Off/Unlimited pair when global default is null", () => {
    const state = buildRowLimitSelectorState(null, null);
    assertUniqueOptions(state.options);
    expect(state.selectedValue).toBe("default");
    expect(state.options[0]).toEqual({
      label: "Limit: Unlimited",
      value: "default",
    });
    expect(state.options.some((o) => o.value === "-1")).toBe(false);
    expect(state.options.filter((o) => o.label === "Limit: 200")).toHaveLength(
      1
    );

    const unlimitedTab = buildRowLimitSelectorState(-1, null);
    assertUniqueOptions(unlimitedTab.options);
    expect(unlimitedTab.selectedValue).toBe("default");
  });

  it("supports custom global and per-tab limits cleanly", () => {
    const state = buildRowLimitSelectorState(750, 350);
    assertUniqueOptions(state.options);
    expect(state.options[0]).toEqual({ label: "Limit: 350", value: "default" });
    expect(state.selectedValue).toBe("750");
    expect(
      state.options.some((o) => o.value === "750" && o.label === "Limit: 750")
    ).toBe(true);
  });
});
