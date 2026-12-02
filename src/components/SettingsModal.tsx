import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { type ThemePreference, useSettingsStore } from "../store/useSettingsStore";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const GUARD_PRESETS: { label: string; value: string }[] = [
  { label: "Unlimited (no global guard)", value: "unlimited" },
  { label: "100 MiB", value: String(100 * MIB) },
  { label: "1 GiB", value: String(1 * GIB) },
  { label: "10 GiB", value: String(10 * GIB) },
  { label: "50 GiB", value: String(50 * GIB) },
  { label: "100 GiB", value: String(100 * GIB) },
  { label: "Custom (GiB)...", value: "custom" },
];

const ROW_LIMIT_PRESETS: { label: string; value: string }[] = [
  { label: "200 rows (Recommended default)", value: "200" },
  { label: "100 rows", value: "100" },
  { label: "500 rows", value: "500" },
  { label: "1,000 rows", value: "1000" },
  { label: "5,000 rows", value: "5000" },
  { label: "10,000 rows", value: "10000" },
  { label: "Unlimited (no auto LIMIT)", value: "unlimited" },
  { label: "Custom...", value: "custom" },
];

interface SettingsModalProps {
  openModal: boolean;
  onClose: () => void;
}

export function SettingsModal({ openModal, onClose }: SettingsModalProps) {
  const { settings, updateSettings } = useSettingsStore();
  const { activeTabId, triggerDryRun } = useWorkspaceStore();

  const [costPerTib, setCostPerTib] = useState("6.25");
  const [theme, setTheme] = useState<ThemePreference>("dark");
  const [guardPreset, setGuardPreset] = useState("unlimited");
  const [customGuardGib, setCustomGuardGib] = useState("5");
  const [rowLimitPreset, setRowLimitPreset] = useState("200");
  const [customRowLimit, setCustomRowLimit] = useState("200");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!openModal) return;
    setCostPerTib(String(settings.costPerTibUsd));
    setTheme((settings.theme as ThemePreference) || "dark");

    const bytes = settings.defaultMaxBytesBilled;
    if (!bytes || bytes <= 0) {
      setGuardPreset("unlimited");
    } else {
      const matched = GUARD_PRESETS.find(
        (p) =>
          p.value !== "unlimited" &&
          p.value !== "custom" &&
          Number(p.value) === bytes
      );
      if (matched) {
        setGuardPreset(matched.value);
      } else {
        setGuardPreset("custom");
        setCustomGuardGib(String(Number((bytes / GIB).toFixed(3))));
      }
    }

    const rowLimit = settings.defaultRowLimit;
    if (!rowLimit || rowLimit <= 0) {
      setRowLimitPreset("unlimited");
    } else {
      const matchedLimit = ROW_LIMIT_PRESETS.find(
        (p) =>
          p.value !== "unlimited" &&
          p.value !== "custom" &&
          Number(p.value) === rowLimit
      );
      if (matchedLimit) {
        setRowLimitPreset(matchedLimit.value);
      } else {
        setRowLimitPreset("custom");
        setCustomRowLimit(String(rowLimit));
      }
    }
  }, [openModal, settings]);

  if (!openModal) return null;

  const handleSave = async () => {
    const parsedRate = Number.parseFloat(costPerTib);
    const validRate =
      Number.isFinite(parsedRate) && parsedRate >= 0 ? parsedRate : 6.25;

    let defaultMaxBytesBilled: number | null = null;
    if (guardPreset === "custom") {
      const gibVal = Number.parseFloat(customGuardGib);
      if (Number.isFinite(gibVal) && gibVal > 0) {
        defaultMaxBytesBilled = Math.round(gibVal * GIB);
      }
    } else if (guardPreset !== "unlimited") {
      const parsed = Number.parseInt(guardPreset, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        defaultMaxBytesBilled = parsed;
      }
    }

    let defaultRowLimit: number | null = null;
    if (rowLimitPreset === "custom") {
      const parsedLimit = Number.parseInt(customRowLimit, 10);
      if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
        defaultRowLimit = parsedLimit;
      }
    } else if (rowLimitPreset !== "unlimited") {
      const parsed = Number.parseInt(rowLimitPreset, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        defaultRowLimit = parsed;
      }
    }

    setSaving(true);
    await updateSettings({
      ...settings,
      costPerTibUsd: validRate,
      defaultMaxBytesBilled,
      defaultRowLimit,
      theme,
    });
    setSaving(false);
    onClose();
    if (activeTabId) {
      void triggerDryRun(activeTabId);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-zinc-100">
            Workspace Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5 text-xs">
          <div>
            <label className="mb-1.5 block font-medium text-zinc-300">
              Appearance Theme
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "dark", label: "Dark" },
                  { id: "light", label: "Light" },
                  { id: "system", label: "System" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTheme(opt.id)}
                  className={`rounded-md border px-3 py-2 font-medium transition ${
                    theme === opt.id
                      ? "border-sky-500 bg-sky-500/15 text-sky-400"
                      : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-zinc-300">
              Default Row Limit (Auto LIMIT)
            </label>
            <select
              value={rowLimitPreset}
              onChange={(e) => setRowLimitPreset(e.target.value)}
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
            >
              {ROW_LIMIT_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>

            {rowLimitPreset === "custom" && (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="number"
                  step="50"
                  min="1"
                  value={customRowLimit}
                  onChange={(e) => setCustomRowLimit(e.target.value)}
                  className="w-32 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                />
                <span className="text-zinc-400">rows</span>
              </div>
            )}

            <p className="mt-1 text-[11px] text-zinc-500">
              Automatically appends <code className="font-mono-code">LIMIT N</code>{" "}
              to queries that don&apos;t specify a top-level limit.
            </p>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-zinc-300">
              On-Demand Pricing ($ USD per TiB)
            </label>
            <input
              type="number"
              step="0.25"
              min="0"
              value={costPerTib}
              onChange={(e) => setCostPerTib(e.target.value)}
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-zinc-500">
              Default is $6.25/TiB (standard Google BigQuery on-demand rate).
            </p>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-zinc-300">
              Default Safety Guard (maximumBytesBilled)
            </label>
            <select
              value={guardPreset}
              onChange={(e) => setGuardPreset(e.target.value)}
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
            >
              {GUARD_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>

            {guardPreset === "custom" && (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="number"
                  step="0.5"
                  min="0.1"
                  value={customGuardGib}
                  onChange={(e) => setCustomGuardGib(e.target.value)}
                  className="w-32 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                />
                <span className="text-zinc-400">GiB</span>
              </div>
            )}

            <p className="mt-1 text-[11px] text-zinc-500">
              Prevents accidental expensive scans across tabs unless overridden
              per tab.
            </p>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-zinc-800 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
