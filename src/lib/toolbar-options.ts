import { formatBytes } from "./format";

export interface ToolbarOption {
  label: string;
  value: string;
}

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

const GUARD_PRESETS: readonly { numericValue: number; label: string }[] = [
  { numericValue: 100 * MIB, label: "100 MiB" },
  { numericValue: 1 * GIB, label: "1 GiB" },
  { numericValue: 10 * GIB, label: "10 GiB" },
  { numericValue: 50 * GIB, label: "50 GiB" },
  { numericValue: 100 * GIB, label: "100 GiB" },
];

const ROW_LIMIT_PRESETS: readonly { numericValue: number; label: string }[] = [
  { numericValue: 100, label: "100" },
  { numericValue: 200, label: "200" },
  { numericValue: 500, label: "500" },
  { numericValue: 1000, label: "1,000" },
  { numericValue: 5000, label: "5,000" },
  { numericValue: 10000, label: "10,000" },
  { numericValue: 50000, label: "50,000" },
];

function buildSelectorState(params: {
  tabValue: number | null;
  globalDefault: number | null;
  prefix: string;
  unsetLabel: string;
  presets: readonly { numericValue: number; label: string }[];
  formatValue: (value: number) => string;
}): { options: ToolbarOption[]; selectedValue: string } {
  const { tabValue, globalDefault, prefix, unsetLabel, presets, formatValue } =
    params;

  const effectiveDefault =
    globalDefault !== null && globalDefault > 0 ? globalDefault : null;

  const options: ToolbarOption[] = [
    {
      value: "default",
      label: effectiveDefault
        ? `${prefix}: ${formatValue(effectiveDefault)}`
        : `${prefix}: ${unsetLabel}`,
    },
  ];

  if (effectiveDefault !== null) {
    options.push({
      value: "-1",
      label: `${prefix}: ${unsetLabel}`,
    });
  }

  for (const preset of presets) {
    if (preset.numericValue !== effectiveDefault) {
      options.push({
        value: String(preset.numericValue),
        label: `${prefix}: ${preset.label}`,
      });
    }
  }

  let selectedValue: string;
  if (tabValue === null) {
    selectedValue = "default";
  } else if (tabValue < 0) {
    selectedValue = effectiveDefault !== null ? "-1" : "default";
  } else if (effectiveDefault !== null && tabValue === effectiveDefault) {
    selectedValue = "default";
  } else {
    selectedValue = String(tabValue);
    if (!options.some((opt) => opt.value === selectedValue)) {
      options.push({
        value: selectedValue,
        label: `${prefix}: ${formatValue(tabValue)}`,
      });
    }
  }

  return { options, selectedValue };
}

/** Builds deduplicated dropdown options and active selection for the tab bytes-billed guard. */
export function buildGuardSelectorState(
  tabMaxBytesBilled: number | null,
  defaultMaxBytesBilled: number | null
): { options: ToolbarOption[]; selectedValue: string } {
  return buildSelectorState({
    tabValue: tabMaxBytesBilled,
    globalDefault: defaultMaxBytesBilled,
    prefix: "Guard",
    unsetLabel: "Off",
    presets: GUARD_PRESETS,
    formatValue: formatBytes,
  });
}

/** Builds deduplicated dropdown options and active selection for the tab auto row limit. */
export function buildRowLimitSelectorState(
  tabRowLimit: number | null,
  defaultRowLimit: number | null
): { options: ToolbarOption[]; selectedValue: string } {
  return buildSelectorState({
    tabValue: tabRowLimit,
    globalDefault: defaultRowLimit,
    prefix: "Limit",
    unsetLabel: "Unlimited",
    presets: ROW_LIMIT_PRESETS,
    formatValue: (value) => value.toLocaleString(),
  });
}
