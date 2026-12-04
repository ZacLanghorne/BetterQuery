import {
  Code2,
  Database,
  Keyboard,
  KeyRound,
  Monitor,
  Moon,
  PanelLeft,
  Search,
  Settings,
  Sparkles,
  Sun,
} from "lucide-react";
import { summarizeCopilotQuota } from "../lib/copilot-quota";
import { useAuthStore } from "../store/useAuthStore";
import { useCopilotStore } from "../store/useCopilotStore";
import { useExplorerStore } from "../store/useExplorerStore";
import { useSettingsStore } from "../store/useSettingsStore";

interface HeaderBarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenConnection: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
}

export function HeaderBar({
  sidebarOpen,
  onToggleSidebar,
  onOpenConnection,
  onOpenSettings,
  onOpenShortcuts,
}: HeaderBarProps) {
  const { profile, adcStatus } = useAuthStore();
  const { settings, cycleTheme } = useSettingsStore();
  const { setQuickSearchOpen } = useExplorerStore();
  const {
    status: copilotStatus,
    quota: copilotQuota,
    chatOpen,
    toggleChat,
    inlinePaused,
    threadsByTabId,
  } = useCopilotStore();

  const quotaSummary = summarizeCopilotQuota(copilotQuota);

  const anyCopilotStreaming = Object.values(threadsByTabId).some(
    (t) => t.sending
  );
  const copilotSignedIn =
    settings.copilotEnabled && copilotStatus?.authStatus === "OK";

  const billingProject = profile?.billingProjectId?.trim();
  const authLabel =
    profile?.authType === "adc"
      ? adcStatus?.found
        ? "ADC Ready"
        : "ADC Missing"
      : profile?.authType === "service_account"
        ? profile.serviceAccountPath
          ? "Service Account"
          : "SA Key Unset"
        : profile?.oauthAccountEmail
          ? profile.oauthAccountEmail
          : "OAuth2 Sign-in Needed";

  const authHealthy =
    (profile?.authType === "adc" && Boolean(adcStatus?.found) && Boolean(billingProject)) ||
    (profile?.authType === "service_account" &&
      Boolean(profile.serviceAccountPath) &&
      Boolean(billingProject)) ||
    (profile?.authType === "oauth_pkce" &&
      Boolean(profile.oauthAccountEmail) &&
      Boolean(billingProject));

  const ThemeIcon =
    settings.theme === "light"
      ? Sun
      : settings.theme === "dark-modern"
        ? Code2
        : settings.theme === "system"
          ? Monitor
          : Moon;

  const themeLabel =
    settings.theme === "dark-modern"
      ? "Dark Modern (VS Code)"
      : settings.theme === "light"
        ? "Light"
        : settings.theme === "system"
          ? "System"
          : "Dark";

  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-950 px-3">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          title="Toggle Explorer Sidebar (Ctrl+B)"
          className={`rounded-md p-1.5 transition ${
            sidebarOpen
              ? "bg-zinc-900 text-sky-400"
              : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          }`}
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
            <Database className="h-3.5 w-3.5" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-zinc-100">
            BetterQuery
          </span>
        </div>

        <div className="h-4 w-px bg-zinc-800" />

        <button
          type="button"
          onClick={onOpenConnection}
          className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 py-1 text-xs text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-900"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              authHealthy ? "bg-emerald-400" : "bg-amber-400"
            }`}
          />
          <KeyRound className="h-3.5 w-3.5 text-zinc-400" />
          <span className="font-medium">
            {billingProject ? billingProject : "Set Billing Project"}
          </span>
          <span className="text-zinc-500">·</span>
          <span className="max-w-44 truncate text-zinc-400">{authLabel}</span>
        </button>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setQuickSearchOpen(true)}
          title="Cross-Project Quick Search (Ctrl+K)"
          className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 py-1 text-xs text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="hidden md:inline">Search tables &amp; datasets...</span>
          <kbd className="rounded bg-zinc-950 px-1.5 py-0.2 text-[10px] text-zinc-500 ring-1 ring-zinc-800">
            Ctrl+K
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => toggleChat()}
          title={
            anyCopilotStreaming
              ? "GitHub Copilot (generating...) · Ctrl+Shift+I"
              : copilotSignedIn
                ? inlinePaused
                  ? "GitHub Copilot (inline paused) · Ctrl+Shift+I"
                  : `GitHub Copilot Ready${copilotStatus?.username ? ` (${copilotStatus.username})` : ""}${quotaSummary ? ` · ${quotaSummary.compactText}` : ""} · Ctrl+Shift+I`
                : "GitHub Copilot · Ctrl+Shift+I"
          }
          className={`relative rounded-md border p-1.5 transition ${
            chatOpen
              ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
              : "border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span
            className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-zinc-950 ${
              anyCopilotStreaming
                ? "animate-pulse bg-sky-400"
                : copilotSignedIn
                  ? inlinePaused
                    ? "bg-amber-400"
                    : "bg-emerald-400"
                  : "bg-zinc-600"
            }`}
          />
        </button>

        <button
          type="button"
          onClick={() => void cycleTheme()}
          title={`Theme: ${themeLabel} (click to cycle Dark / Dark Modern / Light / System)`}
          className="rounded-md border border-zinc-800 bg-zinc-900/60 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <ThemeIcon className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenShortcuts}
          title="Keyboard Shortcuts (Ctrl+/)"
          className="rounded-md border border-zinc-800 bg-zinc-900/60 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <Keyboard className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="Workspace Settings (Ctrl+,)"
          className="rounded-md border border-zinc-800 bg-zinc-900/60 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
