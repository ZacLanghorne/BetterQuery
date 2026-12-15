import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Info,
  Loader2,
  LogIn,
  LogOut,
  Minus,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wand2,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { clampAutocompleteDebounceMs } from "../lib/bq-autocomplete-debounce";
import {
  buildFullFormatterConfigTemplate,
  formatBigQuerySqlDetailed,
  KNOWN_CUSTOM_FORMATTER_KEYS,
  parseCustomFormatterConfig,
} from "../lib/bq-sql-formatter";
import { buildChatModelPickerState } from "../lib/copilot-chat-parser";
import { summarizeCopilotQuota } from "../lib/copilot-quota";
import { normalizeIpcError } from "../lib/tauri-api";
import { useCopilotStore } from "../store/useCopilotStore";
import {
  clampEditorFontSize,
  type CopilotInlineTriggerMode,
  DEFAULT_APP_SETTINGS,
  EDITOR_FONT_SIZE_DEFAULT,
  EDITOR_FONT_SIZE_MAX,
  EDITOR_FONT_SIZE_MIN,
  formatterOptionsFromSettings,
  type ThemePreference,
  useSettingsStore,
} from "../store/useSettingsStore";
import { useToastStore } from "../store/useToastStore";
import { useUpdateStore } from "../store/useUpdateStore";
import { isTabDirty, useWorkspaceStore } from "../store/useWorkspaceStore";
import type {
  AppSettings,
  ColumnAutocompleteOrder,
  FormatterCommaStyle,
  SqlCaseStyle,
} from "../types/ipc";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const GUARD_PRESETS: { label: string; value: string }[] = [
  { label: "Off (no global guard)", value: "unlimited" },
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

const SAMPLE_FORMAT_SQL = `with paid_orders as (select user_id, cast(amount as int64) as amt_cents, total_usd from \`my-proj.analytics.orders\` where status = 'paid' and created_at >= '2026-01-01' or is_vip = true) select user_id, count(*) as orders, sum(total_usd) as revenue from paid_orders group by user_id order by revenue desc limit 100; select current_date() as run_date;`;

export type SettingsCategoryId =
  | "appearance"
  | "editor"
  | "formatter"
  | "execution"
  | "files"
  | "copilot"
  | "about";

interface CategoryDef {
  id: SettingsCategoryId;
  label: string;
  icon: ReactNode;
}

const CATEGORIES: CategoryDef[] = [
  {
    id: "appearance",
    label: "Appearance",
    icon: <Palette className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    id: "editor",
    label: "Editor",
    icon: <Code2 className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    id: "formatter",
    label: "SQL Formatter",
    icon: <Wand2 className="h-3.5 w-3.5 text-violet-400" />,
  },
  {
    id: "execution",
    label: "Query Execution",
    icon: <ShieldCheck className="h-3.5 w-3.5 text-amber-400" />,
  },
  {
    id: "files",
    label: "Files & Workspace",
    icon: <FolderOpen className="h-3.5 w-3.5 text-rose-400" />,
  },
  {
    id: "copilot",
    label: "GitHub Copilot",
    icon: <Sparkles className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    id: "about",
    label: "About",
    icon: <Info className="h-3.5 w-3.5 text-zinc-400" />,
  },
];

interface SettingEntry {
  id: string;
  category: SettingsCategoryId;
  title: string;
  description: string;
  keywords: string;
  render: () => ReactNode;
}

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
        checked
          ? "border-sky-500 bg-sky-600"
          : "border-zinc-700 bg-zinc-800 hover:border-zinc-600"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
          checked ? "translate-x-4" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-zinc-900 py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium text-zinc-100">{title}</div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
          {description}
        </p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SegmentedOption<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (val: T) => void;
}) {
  return (
    <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5">
      {options.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          onClick={() => onChange(opt.value)}
          className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
            value === opt.value
              ? "bg-sky-600 text-white shadow-xs"
              : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

interface SettingsModalProps {
  openModal: boolean;
  onClose: () => void;
  initialCategory?: SettingsCategoryId;
}

export function SettingsModal({
  openModal,
  onClose,
  initialCategory = "appearance",
}: SettingsModalProps) {
  const { settings, updateSettings } = useSettingsStore();
  const { activeTabId, triggerDryRun } = useWorkspaceStore();
  const { showToast } = useToastStore();
  const {
    status: copilotStatus,
    statusLoading: copilotStatusLoading,
    installing: copilotInstalling,
    installMessage: copilotInstallMsg,
    pendingDeviceAuth,
    initiatingSignIn: copilotInitiatingSignIn,
    confirmingSignIn,
    signingOut: copilotSigningOut,
    authError: copilotAuthError,
    models: copilotModels,
    quota: copilotQuota,
    quotaLoading: copilotQuotaLoading,
    refreshStatus: refreshCopilotStatus,
    installEngine: installCopilotEngine,
    initiateSignIn: initiateCopilotSignIn,
    confirmSignIn: confirmCopilotSignIn,
    signOut: signOutCopilot,
    loadModels: loadCopilotModels,
    loadQuota: loadCopilotQuota,
    stopEngine: stopCopilotEngine,
  } = useCopilotStore();

  const [activeCategory, setActiveCategory] =
    useState<SettingsCategoryId>(initialCategory);
  const [searchQuery, setSearchQuery] = useState("");
  const [draft, setDraft] = useState<AppSettings>({ ...DEFAULT_APP_SETTINGS });
  const [copiedCode, setCopiedCode] = useState(false);

  // Specialized preset/custom input mirrors for nullable numeric guards/limits
  const [costPerTibInput, setCostPerTibInput] = useState("6.25");
  const [guardPreset, setGuardPreset] = useState("unlimited");
  const [customGuardGib, setCustomGuardGib] = useState("5");
  const [rowLimitPreset, setRowLimitPreset] = useState("200");
  const [customRowLimit, setCustomRowLimit] = useState("200");
  const [saving, setSaving] = useState(false);
  const [startingCopilotSignIn, setStartingCopilotSignIn] = useState(false);
  const [copiedWingetCmd, setCopiedWingetCmd] = useState(false);
  const isCopilotSigningIn = copilotInitiatingSignIn || startingCopilotSignIn;

  const {
    aboutInfo,
    checking: checkingUpdate,
    updateResult,
    error: updateError,
    launchingUpgrade,
    loadAboutInfo,
    checkForUpdates,
    launchWingetUpgrade,
  } = useUpdateStore();
  const { tabs } = useWorkspaceStore();
  const dirtyTabCount = tabs.filter(isTabDirty).length;

  const hydrateDraft = (source: AppSettings) => {
    setDraft({ ...DEFAULT_APP_SETTINGS, ...source });
    setCostPerTibInput(String(source.costPerTibUsd));

    const bytes = source.defaultMaxBytesBilled;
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

    const rowLimit = source.defaultRowLimit;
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
  };

  useEffect(() => {
    if (!openModal) return;
    setSearchQuery("");
    setActiveCategory(initialCategory);
    hydrateDraft(settings);
    void refreshCopilotStatus().then((st) => {
      if (st?.authStatus === "OK") {
        void loadCopilotModels();
        void loadCopilotQuota();
      }
    });
    void loadAboutInfo();
  }, [
    openModal,
    initialCategory,
    settings,
    refreshCopilotStatus,
    loadCopilotModels,
    loadCopilotQuota,
    loadAboutInfo,
  ]);

  useEffect(() => {
    if (!openModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openModal, onClose]);

  const customConfigValidation = useMemo(
    () => parseCustomFormatterConfig(draft.formatterCustomConfig),
    [draft.formatterCustomConfig]
  );

  const formatterPreview = useMemo(
    () =>
      formatBigQuerySqlDetailed(
        SAMPLE_FORMAT_SQL,
        formatterOptionsFromSettings(draft)
      ),
    [draft]
  );

  const copilotQuotaSummary = useMemo(
    () => summarizeCopilotQuota(copilotQuota),
    [copilotQuota]
  );

  if (!openModal) return null;

  const setField = <K extends keyof AppSettings>(key: K, val: AppSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const handleResetDefaults = () => {
    hydrateDraft({
      ...DEFAULT_APP_SETTINGS,
      lastWorkspaceFolder: settings.lastWorkspaceFolder,
      recentFolders: settings.recentFolders,
    });
  };

  const handleSave = async () => {
    const parsedRate = Number.parseFloat(costPerTibInput);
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

    const parsedCustom = parseCustomFormatterConfig(draft.formatterCustomConfig);
    if (parsedCustom.error) {
      showToast(`Formatter JSON Config: ${parsedCustom.error}`, "error", 4500);
      return;
    }

    const nextSettings: AppSettings = {
      ...draft,
      lastWorkspaceFolder: settings.lastWorkspaceFolder,
      recentFolders: settings.recentFolders,
      costPerTibUsd: validRate,
      defaultMaxBytesBilled,
      defaultRowLimit,
      editorFontSize: clampEditorFontSize(draft.editorFontSize),
      dryRunDebounceMs: Math.max(
        200,
        Math.min(3000, Math.round(draft.dryRunDebounceMs || 600))
      ),
      maxResultTabs: Math.max(
        5,
        Math.min(50, Math.round(draft.maxResultTabs || 20))
      ),
      autocompleteDebounceMs: clampAutocompleteDebounceMs(
        draft.autocompleteDebounceMs
      ),
      copilotInlineDebounceMs: Math.max(
        0,
        Math.min(
          2000,
          Math.round(
            Number.isFinite(draft.copilotInlineDebounceMs)
              ? draft.copilotInlineDebounceMs
              : 0
          )
        )
      ),
      formatterCustomConfig: draft.formatterCustomConfig?.trim()
        ? draft.formatterCustomConfig.trim()
        : null,
      copilotChatModel: draft.copilotChatModel?.trim() || null,
      copilotEnterpriseUri: draft.copilotEnterpriseUri?.trim() || null,
      copilotServerPath: draft.copilotServerPath?.trim() || null,
    };

    setSaving(true);
    try {
      await updateSettings(nextSettings);
      if (!nextSettings.copilotEnabled) {
        await stopCopilotEngine();
      } else {
        const st = await refreshCopilotStatus();
        if (st?.authStatus === "OK") {
          void loadCopilotModels();
        }
      }
      showToast("Settings saved", "success");
      onClose();
      if (activeTabId && nextSettings.autoDryRun) {
        void triggerDryRun(activeTabId);
      }
    } finally {
      setSaving(false);
    }
  };

  const entries: SettingEntry[] = [
    // Appearance
    {
      id: "theme",
      category: "appearance",
      title: "Appearance Theme",
      description:
        "Synchronize the IDE chrome and Monaco SQL editor theme across Dark, Dark Modern (VS Code), Light, or Windows System mode.",
      keywords: "dark modern vscode vs code light system color theme ui",
      render: () => (
        <SegmentedOption
          value={(draft.theme as ThemePreference) || "dark"}
          options={[
            { value: "dark", label: "Dark" },
            { value: "dark-modern", label: "Dark Modern" },
            { value: "light", label: "Light" },
            { value: "system", label: "System" },
          ]}
          onChange={(v) => setField("theme", v)}
        />
      ),
    },
    {
      id: "font-size",
      category: "appearance",
      title: "Editor Font Size",
      description:
        "Font size in pixels (10–24 px) for the SQL editor and line height scaling. Adjust anytime with Ctrl+= / Ctrl+- / Ctrl+0 or Ctrl+Scroll.",
      keywords: "font size text zoom px scale ctrl scroll",
      render: () => {
        const previewSize = clampEditorFontSize(draft.editorFontSize);
        return (
          <div className="flex w-72 flex-col gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={previewSize <= EDITOR_FONT_SIZE_MIN}
                onClick={() =>
                  setField(
                    "editorFontSize",
                    clampEditorFontSize(previewSize - 1)
                  )
                }
                aria-label="Decrease editor font size"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              >
                <Minus className="h-3 w-3" />
              </button>
              <input
                type="range"
                min={EDITOR_FONT_SIZE_MIN}
                max={EDITOR_FONT_SIZE_MAX}
                step={0.5}
                value={previewSize}
                onChange={(e) =>
                  setField(
                    "editorFontSize",
                    clampEditorFontSize(Number.parseFloat(e.target.value))
                  )
                }
                aria-label="Editor Font Size"
                className="h-1.5 flex-1 cursor-pointer accent-sky-500"
              />
              <button
                type="button"
                disabled={previewSize >= EDITOR_FONT_SIZE_MAX}
                onClick={() =>
                  setField(
                    "editorFontSize",
                    clampEditorFontSize(previewSize + 1)
                  )
                }
                aria-label="Increase editor font size"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              >
                <Plus className="h-3 w-3" />
              </button>
              <span className="w-13 shrink-0 rounded border border-zinc-800 bg-zinc-950 px-1.5 py-1 text-center font-mono-code text-[11px] text-zinc-200">
                {previewSize}px
              </span>
              {previewSize !== EDITOR_FONT_SIZE_DEFAULT && (
                <button
                  type="button"
                  onClick={() =>
                    setField("editorFontSize", EDITOR_FONT_SIZE_DEFAULT)
                  }
                  className="shrink-0 text-[11px] text-sky-400 hover:text-sky-300"
                >
                  Reset
                </button>
              )}
            </div>
            <div
              style={{
                fontSize: `${previewSize}px`,
                lineHeight: `${Math.round(previewSize * 1.55)}px`,
              }}
              className="truncate rounded border border-zinc-800/80 bg-zinc-950 px-2.5 py-1.5 font-mono-code text-zinc-300"
            >
              <span className="text-sky-400">SELECT</span> id, total{" "}
              <span className="text-sky-400">FROM</span> orders{" "}
              <span className="text-sky-400">LIMIT</span> 100;
            </div>
          </div>
        );
      },
    },
    {
      id: "minimap",
      category: "appearance",
      title: "Show Editor Minimap",
      description:
        "Display a miniature code overview strip along the right edge of the SQL editor.",
      keywords: "minimap overview sidebar",
      render: () => (
        <ToggleSwitch
          checked={draft.editorShowMinimap}
          onChange={(v) => setField("editorShowMinimap", v)}
          label="Show Editor Minimap"
        />
      ),
    },

    // Editor
    {
      id: "render-markdown",
      category: "editor",
      title: "Render Markdown Comments (/*md ... */)",
      description:
        "Render standalone /*md ... */ comment blocks as formatted cards in the SQL editor. Click any card to edit plain-text source, or toggle anytime with Alt+M.",
      keywords: "markdown md comments notes cards docs render alt+m",
      render: () => (
        <ToggleSwitch
          checked={draft.editorRenderMarkdown}
          onChange={(v) => setField("editorRenderMarkdown", v)}
          label="Render Markdown Comments"
        />
      ),
    },
    {
      id: "auto-cap",
      category: "editor",
      title: "Auto-Capitalize SQL Keywords",
      description:
        "Automatically uppercase BigQuery SQL keywords (e.g. SELECT, FROM, WHERE) as soon as you type a delimiter, ignoring strings, backticks, and comments.",
      keywords: "uppercase capitalize keywords typing autocap",
      render: () => (
        <ToggleSwitch
          checked={draft.autoCapitalizeKeywords}
          onChange={(v) => setField("autoCapitalizeKeywords", v)}
          label="Auto-Capitalize SQL Keywords"
        />
      ),
    },
    {
      id: "word-wrap",
      category: "editor",
      title: "Word Wrap",
      description:
        "Wrap long SQL lines at the editor viewport width instead of scrolling horizontally.",
      keywords: "wrap line wrapping soft wrap",
      render: () => (
        <ToggleSwitch
          checked={draft.editorWordWrap}
          onChange={(v) => setField("editorWordWrap", v)}
          label="Word Wrap"
        />
      ),
    },
    {
      id: "tab-size",
      category: "editor",
      title: "Tab Size",
      description: "Number of spaces inserted when pressing Tab in the editor.",
      keywords: "indent spaces tab size",
      render: () => (
        <SegmentedOption
          value={draft.editorTabSize}
          options={[
            { value: 2, label: "2 spaces" },
            { value: 4, label: "4 spaces" },
          ]}
          onChange={(v) => setField("editorTabSize", v)}
        />
      ),
    },
    {
      id: "autocomplete",
      category: "editor",
      title: "Auto-Complete Suggestions",
      description:
        "Suggest cached projects, datasets, tables, columns, and SQL keywords automatically while typing.",
      keywords: "intellisense autocomplete suggestions",
      render: () => (
        <ToggleSwitch
          checked={draft.editorAutocomplete}
          onChange={(v) => setField("editorAutocomplete", v)}
          label="Auto-Complete Suggestions"
        />
      ),
    },
    {
      id: "autocomplete-debounce",
      category: "editor",
      title: "Auto-Complete Delay (ms)",
      description:
        "Pause after typing before showing SQL IntelliSense suggestions (0–2,000 ms; 0 = instant, Ctrl+Space always opens immediately).",
      keywords:
        "autocomplete intellisense debounce delay ms suggestions timing",
      render: () => (
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={0}
            max={2000}
            step={50}
            disabled={!draft.editorAutocomplete}
            value={draft.autocompleteDebounceMs}
            onChange={(e) => {
              const parsed = Number.parseInt(e.target.value, 10);
              setField(
                "autocompleteDebounceMs",
                Number.isNaN(parsed) ? 0 : clampAutocompleteDebounceMs(parsed)
              );
            }}
            className="w-20 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-right font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none disabled:opacity-50"
          />
          <span className="text-[11px] text-zinc-500">ms</span>
        </div>
      ),
    },
    {
      id: "autocomplete-column-order",
      category: "editor",
      title: "Column Autocomplete Order",
      description:
        "Order column suggestions in the SQL editor by their table schema position or alphabetically.",
      keywords:
        "autocomplete column order sort schema alphabetical intellisense suggestions",
      render: () => (
        <SegmentedOption<ColumnAutocompleteOrder>
          value={(draft.autocompleteColumnOrder as ColumnAutocompleteOrder) || "schema"}
          options={[
            { value: "schema", label: "Schema order" },
            { value: "alphabetical", label: "Alphabetical" },
          ]}
          onChange={(v) => setField("autocompleteColumnOrder", v)}
        />
      ),
    },
    {
      id: "ligatures",
      category: "editor",
      title: "Font Ligatures",
      description:
        "Render programming font ligatures (e.g. >=, !=, =>) when supported by your font.",
      keywords: "ligatures typography font",
      render: () => (
        <ToggleSwitch
          checked={draft.editorFontLigatures}
          onChange={(v) => setField("editorFontLigatures", v)}
          label="Font Ligatures"
        />
      ),
    },

    // SQL Formatter
    {
      id: "fmt-kw-case",
      category: "formatter",
      title: "Keyword Case",
      description: "Casing applied to SQL clauses and reserved keywords when formatting (Ctrl+Shift+F).",
      keywords: "formatter uppercase lowercase preserve keywords",
      render: () => (
        <SegmentedOption<SqlCaseStyle>
          value={draft.formatterKeywordCase}
          options={[
            { value: "upper", label: "UPPER" },
            { value: "lower", label: "lower" },
            { value: "preserve", label: "Preserve" },
          ]}
          onChange={(v) => setField("formatterKeywordCase", v)}
        />
      ),
    },
    {
      id: "fmt-fn-case",
      category: "formatter",
      title: "Function Case",
      description: "Casing applied to built-in BigQuery SQL functions such as COUNT(), SUM(), and COALESCE().",
      keywords: "formatter functions uppercase lowercase preserve",
      render: () => (
        <SegmentedOption<SqlCaseStyle>
          value={draft.formatterFunctionCase}
          options={[
            { value: "upper", label: "UPPER" },
            { value: "lower", label: "lower" },
            { value: "preserve", label: "Preserve" },
          ]}
          onChange={(v) => setField("formatterFunctionCase", v)}
        />
      ),
    },
    {
      id: "fmt-indent",
      category: "formatter",
      title: "Indent Width",
      description: "Spaces per indentation level for column lists and clause conditions.",
      keywords: "formatter indent width spaces",
      render: () => (
        <SegmentedOption
          value={draft.formatterIndentSize}
          options={[
            { value: 2, label: "2 spaces" },
            { value: 4, label: "4 spaces" },
          ]}
          onChange={(v) => setField("formatterIndentSize", v)}
        />
      ),
    },
    {
      id: "fmt-comma",
      category: "formatter",
      title: "Comma Style",
      description: "Place commas at the end of lines or aligned at the start of new lines.",
      keywords: "formatter leading trailing comma",
      render: () => (
        <SegmentedOption<FormatterCommaStyle>
          value={draft.formatterCommaStyle}
          options={[
            { value: "trailing", label: "Trailing (a,)" },
            { value: "leading", label: "Leading (, a)" },
          ]}
          onChange={(v) => setField("formatterCommaStyle", v)}
        />
      ),
    },

    // Query Execution
    {
      id: "exec-limit",
      category: "execution",
      title: "Default Row Limit (Auto LIMIT)",
      description:
        "Automatically appends LIMIT N to queries that don't specify a top-level limit.",
      keywords: "limit rows default 200 unlimited",
      render: () => (
        <div className="flex flex-col items-end gap-1.5">
          <select
            value={rowLimitPreset}
            onChange={(e) => setRowLimitPreset(e.target.value)}
            className="w-52 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
          >
            {ROW_LIMIT_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          {rowLimitPreset === "custom" && (
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step={50}
                min={1}
                value={customRowLimit}
                onChange={(e) => setCustomRowLimit(e.target.value)}
                className="w-28 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
              />
              <span className="text-[11px] text-zinc-400">rows</span>
            </div>
          )}
        </div>
      ),
    },
    {
      id: "exec-guard",
      category: "execution",
      title: "Default Bytes Billed Guard",
      description:
        "Default maximumBytesBilled safety limit across tabs unless overridden per tab.",
      keywords: "guard maximumbytesbilled safety bytes scan",
      render: () => (
        <div className="flex flex-col items-end gap-1.5">
          <select
            value={guardPreset}
            onChange={(e) => setGuardPreset(e.target.value)}
            className="w-52 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
          >
            {GUARD_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          {guardPreset === "custom" && (
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step={0.5}
                min={0.1}
                value={customGuardGib}
                onChange={(e) => setCustomGuardGib(e.target.value)}
                className="w-28 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
              />
              <span className="text-[11px] text-zinc-400">GiB</span>
            </div>
          )}
        </div>
      ),
    },
    {
      id: "exec-pricing",
      category: "execution",
      title: "On-Demand Pricing ($ USD per TiB)",
      description:
        "Used to calculate estimated query cost (default $6.25/TiB for BigQuery on-demand).",
      keywords: "cost pricing usd tib money billing",
      render: () => (
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-zinc-500">$</span>
          <input
            type="number"
            step={0.25}
            min={0}
            value={costPerTibInput}
            onChange={(e) => setCostPerTibInput(e.target.value)}
            className="w-24 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-right font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
          />
          <span className="text-[11px] text-zinc-500">/ TiB</span>
        </div>
      ),
    },
    {
      id: "exec-auto-dry-run",
      category: "execution",
      title: "Automatic Live Dry Runs",
      description:
        "Automatically run BigQuery validation and byte estimation as you edit or switch tabs.",
      keywords: "dry run automatic estimate diagnostics squiggles",
      render: () => (
        <ToggleSwitch
          checked={draft.autoDryRun}
          onChange={(v) => setField("autoDryRun", v)}
          label="Automatic Live Dry Runs"
        />
      ),
    },
    {
      id: "exec-debounce",
      category: "execution",
      title: "Dry-Run Debounce Delay",
      description:
        "How long to wait after your last keystroke before sending a dry-run request (200–3,000 ms).",
      keywords: "debounce delay dry run ms timing",
      render: () => (
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={200}
            max={3000}
            step={100}
            disabled={!draft.autoDryRun}
            value={draft.dryRunDebounceMs}
            onChange={(e) =>
              setField(
                "dryRunDebounceMs",
                Number.parseInt(e.target.value, 10) || 600
              )
            }
            className="w-24 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-right font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none disabled:opacity-50"
          />
          <span className="text-[11px] text-zinc-500">ms</span>
        </div>
      ),
    },
    {
      id: "exec-confirm-guard",
      category: "execution",
      title: "Confirm Before Exceeding Cost Guard",
      description:
        "Prompt for confirmation before executing a query whose dry run exceeds your bytes billed guard.",
      keywords: "confirm modal cost guard prompt",
      render: () => (
        <ToggleSwitch
          checked={draft.confirmBeforeExceedingGuard}
          onChange={(v) => setField("confirmBeforeExceedingGuard", v)}
          label="Confirm Before Exceeding Cost Guard"
        />
      ),
    },
    {
      id: "exec-max-results",
      category: "execution",
      title: "Max Open Result Tabs",
      description:
        "Maximum number of numbered Result tabs kept in memory before oldest tabs are evicted (5–50).",
      keywords: "result tabs buffer memory limit history",
      render: () => (
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={5}
            max={50}
            step={1}
            value={draft.maxResultTabs}
            onChange={(e) =>
              setField(
                "maxResultTabs",
                Number.parseInt(e.target.value, 10) || 20
              )
            }
            className="w-20 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-right font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
          />
          <span className="text-[11px] text-zinc-500">tabs</span>
        </div>
      ),
    },
    {
      id: "eda-auto-run-threshold",
      category: "execution",
      title: "EDA Remote Auto-Run Threshold",
      description:
        "Automatically start remote EDA profiling when the dry-run estimate is at or below this size; larger scans pause for confirmation.",
      keywords: "eda profile auto run threshold bytes gib sample cost",
      render: () => (
        <select
          value={String(draft.edaAutoRunMaxBytes ?? 1_073_741_824)}
          onChange={(e) =>
            setField(
              "edaAutoRunMaxBytes",
              Number.parseInt(e.target.value, 10) || 0
            )
          }
          className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
        >
          <option value="0">Always confirm (0 B)</option>
          <option value="104857600">100 MiB</option>
          <option value="536870912">512 MiB</option>
          <option value="1073741824">1 GiB (Default)</option>
          <option value="5368709120">5 GiB</option>
          <option value="10737418240">10 GiB</option>
        </select>
      ),
    },

    // Files & Workspace
    {
      id: "files-auto-save",
      category: "files",
      title: "Auto-Save File After Query Execution",
      description:
        "Automatically save dirty file-backed SQL tabs back to disk after running a query.",
      keywords: "autosave save run execute file disk",
      render: () => (
        <ToggleSwitch
          checked={draft.autoSaveOnRun}
          onChange={(v) => setField("autoSaveOnRun", v)}
          label="Auto-Save File After Query Execution"
        />
      ),
    },
    {
      id: "files-format-save",
      category: "files",
      title: "Format SQL on Save",
      description:
        "Run the BigQuery SQL formatter whenever saving .sql or .bqsql files to disk.",
      keywords: "format on save prettier sql file",
      render: () => (
        <ToggleSwitch
          checked={draft.formatOnSave}
          onChange={(v) => setField("formatOnSave", v)}
          label="Format SQL on Save"
        />
      ),
    },
    {
      id: "files-restore-folder",
      category: "files",
      title: "Restore Last Workspace Folder",
      description:
        "Automatically reopen your previously active local folder in the Files sidebar when BetterQuery launches.",
      keywords: "restore startup folder workspace files",
      render: () => (
        <ToggleSwitch
          checked={draft.restoreLastWorkspaceFolder}
          onChange={(v) => setField("restoreLastWorkspaceFolder", v)}
          label="Restore Last Workspace Folder"
        />
      ),
    },
    {
      id: "files-confirm-close",
      category: "files",
      title: "Confirm Before Closing Unsaved Tabs",
      description:
        "Show an unsaved-changes prompt when closing a modified file-backed tab.",
      keywords: "confirm close dirty unsaved prompt",
      render: () => (
        <ToggleSwitch
          checked={draft.confirmCloseDirtyTab}
          onChange={(v) => setField("confirmCloseDirtyTab", v)}
          label="Confirm Before Closing Unsaved Tabs"
        />
      ),
    },

    // GitHub Copilot
    {
      id: "copilot-enabled",
      category: "copilot",
      title: "Enable GitHub Copilot",
      description:
        "Turn on the local @github/copilot-language-server bridge for inline suggestions and chat. Disabled uses zero background resources.",
      keywords: "copilot ai github enable lsp",
      render: () => (
        <ToggleSwitch
          checked={draft.copilotEnabled}
          onChange={(v) => setField("copilotEnabled", v)}
          label="Enable GitHub Copilot"
        />
      ),
    },
    {
      id: "copilot-inline-enabled",
      category: "copilot",
      title: "Inline Ghost-Text Suggestions",
      description:
        "Show multi-line BigQuery SQL completions as subtle ghost text while editing scripts.",
      keywords: "copilot inline ghost text autocomplete tab",
      render: () => (
        <ToggleSwitch
          checked={draft.copilotInlineEnabled}
          onChange={(v) => setField("copilotInlineEnabled", v)}
          label="Inline Ghost-Text Suggestions"
        />
      ),
    },
    {
      id: "copilot-trigger-mode",
      category: "copilot",
      title: "Inline Suggestion Trigger Mode",
      description:
        "Automatically suggest after a brief typing pause, or wait until you press Alt+\\.",
      keywords: "copilot inline trigger auto manual alt backslash",
      render: () => (
        <SegmentedOption<CopilotInlineTriggerMode>
          value={draft.copilotInlineTriggerMode}
          onChange={(v) => setField("copilotInlineTriggerMode", v)}
          options={[
            { value: "auto", label: "Automatic" },
            { value: "manual", label: "Manual (Alt+\\)" },
          ]}
        />
      ),
    },
    {
      id: "copilot-debounce",
      category: "copilot",
      title: "Inline Suggestion Delay (ms)",
      description:
        "Pause after typing stops before requesting an automatic inline suggestion (0–2000 ms; 0 matches VS Code).",
      keywords: "copilot debounce delay ms inline timing",
      render: () => (
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={0}
            max={2000}
            step={50}
            value={draft.copilotInlineDebounceMs}
            onChange={(e) => {
              const parsed = Number.parseInt(e.target.value, 10);
              setField(
                "copilotInlineDebounceMs",
                Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(2000, parsed))
              );
            }}
            className="w-20 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-right font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
          />
          <span className="text-[11px] text-zinc-500">ms</span>
        </div>
      ),
    },
    {
      id: "copilot-chat-model",
      category: "copilot",
      title: "Default Chat Model",
      description:
        "Model used by the Copilot Chat panel (populated once signed in).",
      keywords: "copilot model chat claude gpt gemini",
      render: () => {
        const picker = buildChatModelPickerState(copilotModels);
        const selectVal =
          draft.copilotChatModel &&
          picker.explicitModels.some((m) => m.id === draft.copilotChatModel)
            ? draft.copilotChatModel
            : "";
        return (
          <select
            value={selectVal}
            onChange={(e) =>
              setField("copilotChatModel", e.target.value || null)
            }
            className="max-w-[210px] rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
          >
            <option value="">{picker.autoLabel}</option>
            {picker.explicitModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.preview ? " (Preview)" : ""}
              </option>
            ))}
          </select>
        );
      },
    },
    {
      id: "copilot-share-schema",
      category: "copilot",
      title: "Share BigQuery Schema Metadata",
      description:
        "Automatically provide table/view column names, types, descriptions, partitioning, and clustering from SQLite cache. Table row data is never shared.",
      keywords: "copilot schema metadata privacy columns table",
      render: () => (
        <ToggleSwitch
          checked={draft.copilotShareSchemaContext}
          onChange={(v) => setField("copilotShareSchemaContext", v)}
          label="Share BigQuery Schema Metadata"
        />
      ),
    },
    {
      id: "copilot-include-views",
      category: "copilot",
      title: "Include View SQL Definitions",
      description:
        "Also include cached BigQuery VIEW / MATERIALIZED VIEW SQL definitions alongside column schemas when referenced.",
      keywords: "copilot view sql definition metadata ddl",
      render: () => (
        <ToggleSwitch
          checked={draft.copilotIncludeViewDefinitions}
          onChange={(v) => setField("copilotIncludeViewDefinitions", v)}
          label="Include View SQL Definitions"
        />
      ),
    },
    {
      id: "copilot-server-path",
      category: "copilot",
      title: "Custom Language Server Path",
      description:
        "Optional override path to a local copilot-language-server executable or language-server.js script.",
      keywords: "copilot path executable node binary custom",
      render: () => (
        <input
          type="text"
          value={draft.copilotServerPath ?? ""}
          onChange={(e) =>
            setField("copilotServerPath", e.target.value || null)
          }
          placeholder="Auto-detect"
          className="w-52 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono-code text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
        />
      ),
    },
    {
      id: "copilot-enterprise-uri",
      category: "copilot",
      title: "GitHub Enterprise Server URL",
      description:
        "Optional URL for GitHub Enterprise Server accounts (e.g. https://github.company.com).",
      keywords: "copilot github enterprise ghe uri url",
      render: () => (
        <input
          type="text"
          value={draft.copilotEnterpriseUri ?? ""}
          onChange={(e) =>
            setField("copilotEnterpriseUri", e.target.value || null)
          }
          placeholder="github.com (default)"
          className="w-52 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
        />
      ),
    },
    {
      id: "about-version",
      category: "about",
      title: "Application Version",
      description: aboutInfo
        ? `BetterQuery ${aboutInfo.version} running on ${aboutInfo.platform} (${aboutInfo.arch}) · ${
            aboutInfo.installChannel === "msstore"
              ? "WinGet / Microsoft Store"
              : "Standalone / WinGet"
          }.`
        : "Installed BetterQuery build version and platform details.",
      keywords: "about version build platform architecture winget store",
      render: () => (
        <div className="flex items-center gap-1.5">
          {aboutInfo && (
            <span className="rounded-md border border-zinc-800 bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-400">
              {aboutInfo.installChannel === "msstore"
                ? "WinGet / Store"
                : "Standalone"}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono-code text-xs text-zinc-100">
            v{aboutInfo?.version ?? "—"}
          </span>
        </div>
      ),
    },
    {
      id: "about-auto-check-updates",
      category: "about",
      title: "Auto-Check Updates on Startup",
      description:
        "Quietly check for a new BetterQuery release once every 24 hours when the app starts.",
      keywords: "about update auto startup check winget",
      render: () => (
        <ToggleSwitch
          checked={draft.autoCheckUpdates}
          onChange={(v) => setField("autoCheckUpdates", v)}
          label="Auto-Check Updates"
        />
      ),
    },
    {
      id: "about-updates",
      category: "about",
      title: "Check for Updates",
      description:
        "Query GitHub Releases on demand to see whether a newer BetterQuery version is published.",
      keywords: "about update release check version github winget",
      render: () => (
        <button
          type="button"
          disabled={checkingUpdate}
          onClick={() => void checkForUpdates({ manual: true })}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`}
          />
          <span>{checkingUpdate ? "Checking..." : "Check for Updates"}</span>
        </button>
      ),
    },
    {
      id: "about-links",
      category: "about",
      title: "Project Links & Privacy",
      description:
        "Open BetterQuery release notes, issue tracker, or privacy documentation.",
      keywords: "about links github releases issues privacy policy support",
      render: () => {
        const openExternal = async (url: string) => {
          try {
            await openUrl(url);
          } catch {
            window.open(url, "_blank", "noopener,noreferrer");
          }
        };
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                void openExternal(
                  aboutInfo?.releasesUrl ??
                    "https://github.com/ZacLanghorne/BetterQuery/releases"
                )
              }
              className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
            >
              <span>Releases</span>
              <ExternalLink className="h-3 w-3 text-zinc-400" />
            </button>
            <button
              type="button"
              onClick={() =>
                void openExternal(
                  aboutInfo?.issuesUrl ??
                    "https://github.com/ZacLanghorne/BetterQuery/issues"
                )
              }
              className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
            >
              <span>Report Issue</span>
              <ExternalLink className="h-3 w-3 text-zinc-400" />
            </button>
            <button
              type="button"
              onClick={() =>
                void openExternal(
                  aboutInfo?.privacyPolicyUrl ??
                    "https://github.com/ZacLanghorne/BetterQuery/blob/main/PRIVACY.md"
                )
              }
              className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
            >
              <span>Privacy Policy</span>
              <ExternalLink className="h-3 w-3 text-zinc-400" />
            </button>
          </div>
        );
      },
    },
  ];

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const isSearching = normalizedSearch.length > 0;

  const visibleEntries = entries.filter((entry) => {
    if (!isSearching) {
      return entry.category === activeCategory;
    }
    const haystack = `${entry.title} ${entry.description} ${entry.keywords}`.toLowerCase();
    return haystack.includes(normalizedSearch);
  });

  const showFormatterPreview =
    (!isSearching && activeCategory === "formatter") ||
    (isSearching &&
      (visibleEntries.some((e) => e.category === "formatter") ||
        "formatter sql-formatter json custom config indentstyle tabularleft tabularright datatypecase identifiercase denseoperators newlinebeforesemicolon expressionwidth linesbetweenqueries logicaloperatornewline usetabs dialect"
          .includes(normalizedSearch)));

  const groupedSearchCategories = isSearching
    ? CATEGORIES.map((cat) => ({
        category: cat,
        items: visibleEntries.filter((e) => e.category === cat.id),
      })).filter((g) => g.items.length > 0)
    : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex h-[620px] max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        {/* Header + Search */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-100">Settings</h2>

          <div className="relative max-w-xs flex-1">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search settings..."
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pr-7 pl-8 text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                title="Clear search"
                className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            title="Close Settings"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two-Pane Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Category Sidebar */}
          <nav className="w-48 shrink-0 overflow-y-auto border-r border-zinc-800 bg-zinc-900/30 p-2">
            <div className="space-y-0.5">
              {CATEGORIES.map((cat) => {
                const selected = !isSearching && activeCategory === cat.id;
                const matchCount = isSearching
                  ? visibleEntries.filter((e) => e.category === cat.id).length
                  : 0;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setActiveCategory(cat.id);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition ${
                      selected
                        ? "bg-zinc-800 font-medium text-zinc-100"
                        : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      {cat.icon}
                      <span className="truncate">{cat.label}</span>
                    </span>
                    {isSearching && matchCount > 0 && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.2 text-[10px] text-zinc-300">
                        {matchCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Settings Content */}
          <div className="min-w-0 flex-1 overflow-y-auto px-6 py-4">
            {isSearching ? (
              groupedSearchCategories.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                  No settings match &quot;{searchQuery}&quot;.
                </div>
              ) : (
                <div className="space-y-6">
                  {groupedSearchCategories.map(({ category, items }) => (
                    <div key={category.id}>
                      <div className="mb-1 flex items-center gap-1.5 border-b border-zinc-800 pb-1.5 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                        {category.icon}
                        <span>{category.label}</span>
                      </div>
                      {items.map((item) => (
                        <SettingRow
                          key={item.id}
                          title={item.title}
                          description={item.description}
                        >
                          {item.render()}
                        </SettingRow>
                      ))}
                    </div>
                  ))}
                </div>
              )
            ) : (
              <div>
                <div className="mb-2 flex items-center gap-2 border-b border-zinc-800 pb-2 text-xs font-semibold text-zinc-200">
                  {CATEGORIES.find((c) => c.id === activeCategory)?.icon}
                  <span>
                    {CATEGORIES.find((c) => c.id === activeCategory)?.label}
                  </span>
                </div>
                {visibleEntries.map((item) => (
                  <SettingRow
                    key={item.id}
                    title={item.title}
                    description={item.description}
                  >
                    {item.render()}
                  </SettingRow>
                ))}

                {activeCategory === "copilot" && (
                  <div className="mt-4 space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-zinc-100">
                          Engine &amp; GitHub Account
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">
                          {copilotStatus?.engineInstalled ? (
                            <>
                              Engine ready ({copilotStatus.engineSource ?? "detected"})
                              {copilotStatus.nodeVersion
                                ? ` · Node ${copilotStatus.nodeVersion}`
                                : ""}
                            </>
                          ) : copilotStatus?.nodeVersion ? (
                            <>
                              Node {copilotStatus.nodeVersion} detected · Language server not installed yet
                            </>
                          ) : (
                            "Requires Node.js >= 20.8 on PATH or a custom binary path above."
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={copilotStatusLoading}
                          onClick={() => void refreshCopilotStatus()}
                          title="Refresh Copilot status"
                          className="rounded border border-zinc-700 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${copilotStatusLoading ? "animate-spin" : ""}`}
                          />
                        </button>
                        {!copilotStatus?.engineInstalled && (
                          <button
                            type="button"
                            disabled={copilotInstalling}
                            onClick={() => void installCopilotEngine()}
                            className="flex items-center gap-1.5 rounded bg-sky-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                          >
                            {copilotInstalling ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {copilotInstalling
                                ? "Installing..."
                                : "Install Copilot Engine"}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {copilotInstallMsg && (
                      <div className="rounded border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px] text-zinc-300">
                        {copilotInstallMsg}
                      </div>
                    )}

                    {copilotStatus?.engineInstalled && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
                        {copilotStatus.authStatus === "OK" ? (
                          <div className="w-full space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-emerald-300">
                                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                                <span>
                                  Signed in
                                  {copilotStatus.username
                                    ? ` as ${copilotStatus.username}`
                                    : ""}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={copilotQuotaLoading}
                                  onClick={() => void loadCopilotQuota()}
                                  title="Refresh Copilot credits & quota"
                                  className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`h-3 w-3 ${copilotQuotaLoading ? "animate-spin" : ""}`}
                                  />
                                  <span>Quota</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={copilotSigningOut}
                                  onClick={() => void signOutCopilot()}
                                  className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                                >
                                  {copilotSigningOut ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <LogOut className="h-3 w-3" />
                                  )}
                                  <span>
                                    {copilotSigningOut
                                      ? "Signing out..."
                                      : "Sign Out"}
                                  </span>
                                </button>
                              </div>
                            </div>

                            {copilotQuotaSummary && (
                              <div className="space-y-1.5 rounded border border-zinc-800 bg-zinc-950/70 p-2.5">
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="font-medium text-zinc-200">
                                    Copilot Quota
                                    {copilotQuota?.copilotPlan
                                      ? ` (${copilotQuota.copilotPlan})`
                                      : ""}
                                  </span>
                                  {copilotQuotaSummary.resetDateLabel && (
                                    <span className="text-[10px] text-zinc-500">
                                      {copilotQuotaSummary.resetDateLabel}
                                    </span>
                                  )}
                                </div>
                                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                                  {copilotQuotaSummary.buckets.map((b) => (
                                    <div
                                      key={b.label}
                                      className="rounded border border-zinc-800/80 bg-zinc-900/60 px-2 py-1.5"
                                    >
                                      <div className="flex items-center justify-between text-[10px] text-zinc-400">
                                        <span>{b.label}</span>
                                        <span className="font-mono-code text-zinc-200">
                                          {b.detail}
                                        </span>
                                      </div>
                                      {!b.unlimited && b.percentUsed !== null && (
                                        <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                                          <div
                                            style={{
                                              width: `${Math.min(100, Math.max(0, b.percentUsed))}%`,
                                            }}
                                            className={`h-full transition-all ${
                                              b.percentUsed >= 90
                                                ? "bg-rose-400"
                                                : b.percentUsed >= 70
                                                  ? "bg-amber-400"
                                                  : "bg-emerald-400"
                                            }`}
                                          />
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        ) : pendingDeviceAuth?.userCode ? (
                          <div className="w-full space-y-2 rounded border border-sky-500/30 bg-sky-500/10 p-2.5">
                            <div className="text-[11px] text-sky-200">
                              Enter this one-time code on GitHub, then click{" "}
                              <strong>Confirm Sign-In</strong>:
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <code className="rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono-code text-sm font-semibold tracking-wider text-zinc-100">
                                {pendingDeviceAuth.userCode}
                              </code>
                              <button
                                type="button"
                                onClick={async () => {
                                  await navigator.clipboard.writeText(
                                    pendingDeviceAuth.userCode ?? ""
                                  );
                                  setCopiedCode(true);
                                  window.setTimeout(() => setCopiedCode(false), 1800);
                                  const uri =
                                    pendingDeviceAuth.verificationUri ??
                                    "https://github.com/login/device";
                                  try {
                                    await openUrl(uri);
                                  } catch {
                                    window.open(uri, "_blank", "noopener,noreferrer");
                                  }
                                }}
                                className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
                              >
                                {copiedCode ? (
                                  <Check className="h-3 w-3" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                <span>Copy Code &amp; Open GitHub</span>
                                <ExternalLink className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={confirmingSignIn}
                                onClick={() => void confirmCopilotSignIn()}
                                className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                              >
                                {confirmingSignIn && (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                )}
                                <span>
                                  {confirmingSignIn
                                    ? "Confirming..."
                                    : "Confirm Sign-In"}
                                </span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <span className="text-[11px] text-zinc-400">
                              Not signed in to GitHub Copilot
                            </span>
                            <button
                              type="button"
                              disabled={isCopilotSigningIn}
                              onClick={async () => {
                                setStartingCopilotSignIn(true);
                                try {
                                  if (!draft.copilotEnabled) {
                                    setField("copilotEnabled", true);
                                    await updateSettings({
                                      ...draft,
                                      copilotEnabled: true,
                                    });
                                  }
                                  await initiateCopilotSignIn();
                                } finally {
                                  setStartingCopilotSignIn(false);
                                }
                              }}
                              className="flex items-center gap-1.5 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                            >
                              {isCopilotSigningIn ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <LogIn className="h-3 w-3" />
                              )}
                              <span>
                                {isCopilotSigningIn
                                  ? "Connecting to GitHub..."
                                  : "Sign in with GitHub"}
                              </span>
                            </button>
                          </>
                        )}
                      </div>
                    )}

                    {copilotAuthError && (
                      <div className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
                        {copilotAuthError}
                      </div>
                    )}
                  </div>
                )}

                {activeCategory === "about" && (updateResult || updateError) && (
                  <div className="mt-4 space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3.5 text-xs">
                    {updateError ? (
                      <div className="text-rose-300">{updateError}</div>
                    ) : updateResult?.updateAvailable ? (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-medium text-emerald-300">
                              Update available: v{updateResult.latestVersion}
                            </div>
                            <div className="text-[11px] text-zinc-400">
                              Installed: v{updateResult.currentVersion}
                              {updateResult.releaseName
                                ? ` · ${updateResult.releaseName}`
                                : ""}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={launchingUpgrade}
                              onClick={() => {
                                void launchWingetUpgrade()
                                  .then(() =>
                                    showToast(
                                      "Opened WinGet upgrade terminal. BetterQuery may close automatically while updating.",
                                      "info",
                                      5000
                                    )
                                  )
                                  .catch((err) =>
                                    showToast(
                                      normalizeIpcError(err).message,
                                      "error",
                                      6000
                                    )
                                  );
                              }}
                              className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <Terminal className="h-3 w-3" />
                              <span>
                                {launchingUpgrade
                                  ? "Launching..."
                                  : "Upgrade with WinGet"}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await openUrl(updateResult.releaseUrl);
                                } catch {
                                  window.open(
                                    updateResult.releaseUrl,
                                    "_blank",
                                    "noopener,noreferrer"
                                  );
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                            >
                              <span>Open Release Page</span>
                              <ExternalLink className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {dirtyTabCount > 0 && (
                          <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                            {dirtyTabCount} unsaved file
                            {dirtyTabCount === 1 ? "" : "s"} open — save your
                            work before running WinGet upgrade.
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2 rounded border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5">
                          <code className="min-w-0 flex-1 truncate font-mono-code text-[11px] text-zinc-300">
                            {aboutInfo?.wingetUpgradeCommand ??
                              "winget upgrade --id 9PF8J6GW2Z0D --source msstore"}
                          </code>
                          <button
                            type="button"
                            onClick={async () => {
                              const cmd =
                                aboutInfo?.wingetUpgradeCommand ??
                                "winget upgrade --id 9PF8J6GW2Z0D --source msstore";
                              await navigator.clipboard.writeText(cmd);
                              setCopiedWingetCmd(true);
                              showToast(
                                "Copied WinGet upgrade command",
                                "success"
                              );
                              window.setTimeout(
                                () => setCopiedWingetCmd(false),
                                1800
                              );
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-200 hover:bg-zinc-800"
                          >
                            {copiedWingetCmd ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3 text-zinc-400" />
                            )}
                            <span>{copiedWingetCmd ? "Copied" : "Copy"}</span>
                          </button>
                        </div>

                        {updateResult.releaseNotes && (
                          <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-950/70 p-2 text-[11px] leading-relaxed text-zinc-300">
                            {updateResult.releaseNotes}
                          </pre>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 text-emerald-300">
                        <Check className="h-4 w-4 shrink-0" />
                        <span>
                          You&apos;re up to date (v{updateResult?.currentVersion}).
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {showFormatterPreview && (
              <div className="mt-4 space-y-4">
                {/* Advanced sql-formatter JSON Config */}
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-medium text-zinc-100">
                        Advanced Config (JSON)
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-400">
                        Powered by <code className="font-mono-code text-zinc-300">sql-formatter</code> (BigQuery dialect). Non-empty JSON keys override the basic controls above.
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setField(
                            "formatterCustomConfig",
                            buildFullFormatterConfigTemplate(
                              formatterOptionsFromSettings(draft)
                            )
                          )
                        }
                        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
                      >
                        Populate All Options
                      </button>
                      <button
                        type="button"
                        disabled={
                          !draft.formatterCustomConfig?.trim() ||
                          Boolean(customConfigValidation.error)
                        }
                        onClick={() => {
                          if (!draft.formatterCustomConfig?.trim()) return;
                          try {
                            const pretty = JSON.stringify(
                              JSON.parse(draft.formatterCustomConfig),
                              null,
                              2
                            );
                            setField("formatterCustomConfig", pretty);
                          } catch {
                            // handled by live validation error
                          }
                        }}
                        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                      >
                        Format JSON
                      </button>
                      {draft.formatterCustomConfig?.trim() && (
                        <button
                          type="button"
                          onClick={() => setField("formatterCustomConfig", null)}
                          className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <textarea
                    rows={7}
                    spellCheck={false}
                    value={draft.formatterCustomConfig ?? ""}
                    onChange={(e) =>
                      setField(
                        "formatterCustomConfig",
                        e.target.value.length > 0 ? e.target.value : null
                      )
                    }
                    placeholder={`{\n  "indentStyle": "tabularLeft",\n  "dataTypeCase": "upper",\n  "logicalOperatorNewline": "before",\n  "expressionWidth": 50,\n  "denseOperators": false,\n  "linesBetweenQueries": 1\n}`}
                    className={`mt-2.5 w-full resize-y rounded-md border bg-zinc-950 p-2.5 font-mono-code text-[11px] leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:outline-none ${
                      customConfigValidation.error
                        ? "border-rose-500/60 focus:border-rose-400"
                        : "border-zinc-800 focus:border-sky-500"
                    }`}
                  />

                  {customConfigValidation.error && (
                    <div className="mt-2 rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
                      {customConfigValidation.error}
                    </div>
                  )}

                  {!customConfigValidation.error &&
                    customConfigValidation.warnings.length > 0 && (
                      <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                        {customConfigValidation.warnings.join(" ")}
                      </div>
                    )}

                  <div className="mt-2 text-[10px] leading-relaxed text-zinc-500">
                    Supported keys:{" "}
                    <span className="font-mono-code text-zinc-400">
                      {KNOWN_CUSTOM_FORMATTER_KEYS.join(", ")}
                    </span>
                  </div>
                </div>

                {/* Live Formatter Preview */}
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-zinc-400">
                    <span>Live Formatter Preview</span>
                    {formatterPreview.formatError && (
                      <span className="text-amber-300">
                        {formatterPreview.formatError}
                      </span>
                    )}
                  </div>
                  <pre className="max-h-52 overflow-auto whitespace-pre-wrap font-mono-code text-[11px] leading-relaxed text-zinc-200">
                    {formatterPreview.formatted}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800 px-5 py-3">
          <button
            type="button"
            onClick={handleResetDefaults}
            className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset to Defaults</span>
          </button>

          <div className="flex items-center gap-2">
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
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{saving ? "Saving..." : "Save Settings"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
