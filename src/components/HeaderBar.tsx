import {
  Check,
  ChevronDown,
  Code2,
  Database,
  Keyboard,
  KeyRound,
  Loader2,
  Monitor,
  Moon,
  PanelLeft,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { summarizeCopilotQuota } from "../lib/copilot-quota";
import { normalizeIpcError } from "../lib/tauri-api";
import { useAuthStore } from "../store/useAuthStore";
import { useCopilotStore } from "../store/useCopilotStore";
import { useExplorerStore } from "../store/useExplorerStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useToastStore } from "../store/useToastStore";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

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
  const { profile, profiles, adcStatus, gcloudLoggingIn, switchProfile, gcloudAdcLogin } =
    useAuthStore();
  const { settings, cycleTheme } = useSettingsStore();
  const { setQuickSearchOpen } = useExplorerStore();
  const { showToast } = useToastStore();
  const { activeTabId, setTabLocation } = useWorkspaceStore();
  const {
    status: copilotStatus,
    quota: copilotQuota,
    chatOpen,
    toggleChat,
    inlinePaused,
    threadsByTabId,
  } = useCopilotStore();

  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        profileMenuRef.current &&
        !profileMenuRef.current.contains(event.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [profileMenuOpen]);

  const quotaSummary = summarizeCopilotQuota(copilotQuota);

  const anyCopilotStreaming = Object.values(threadsByTabId).some(
    (t) => t.sending
  );
  const copilotSignedIn =
    settings.copilotEnabled && copilotStatus?.authStatus === "OK";

  const billingProject = profile?.billingProjectId?.trim();
  const authLabel =
    profile?.authType === "adc"
      ? gcloudLoggingIn
        ? "gcloud login..."
        : adcStatus?.found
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

  const handleRunGcloudAdcLogin = () => {
    setProfileMenuOpen(false);
    showToast(
      "Opening browser for gcloud auth application-default login...",
      "info",
      4000
    );
    void gcloudAdcLogin()
      .then((status) => {
        if (status.found) {
          showToast("Google ADC credentials updated.", "success");
        } else {
          showToast(status.message, "info", 4500);
        }
      })
      .catch((err) => {
        const normalized = normalizeIpcError(err);
        showToast(normalized.message, "error", 6000);
      });
  };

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

        <div ref={profileMenuRef} className="relative flex items-center">
          <button
            type="button"
            onClick={onOpenConnection}
            className="flex items-center gap-2 rounded-l-md border border-r-0 border-zinc-800 bg-zinc-900/70 px-2.5 py-1 text-xs text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-900"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                profile?.authType === "adc" && gcloudLoggingIn
                  ? "animate-pulse bg-sky-400"
                  : authHealthy
                    ? "bg-emerald-400"
                    : "bg-amber-400"
              }`}
            />
            <KeyRound className="h-3.5 w-3.5 text-zinc-400" />
            {(profiles.length > 1 ||
              (profile?.name && profile.name !== "Default")) && (
              <span className="rounded bg-sky-500/15 px-1.5 py-0.2 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/30">
                {profile?.name}
              </span>
            )}
            <span className="font-medium">
              {billingProject ? billingProject : "Set Billing Project"}
            </span>
            <span className="text-zinc-500">·</span>
            <span className="max-w-44 truncate text-zinc-400">{authLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => setProfileMenuOpen((v) => !v)}
            title="Connection menu"
            aria-label="Open connection menu"
            className="flex h-[26px] items-center rounded-r-md border border-zinc-800 bg-zinc-900/70 px-1.5 text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>

          {profileMenuOpen && (
            <div className="absolute top-full left-0 z-40 mt-1.5 w-72 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 py-1 shadow-xl">
              {profiles.length > 1 && (
                <>
                  <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                    Connection Profiles
                  </div>
                  <div className="max-h-60 overflow-y-auto">
                    {profiles.map((p) => {
                      const isCurrent = p.id === profile?.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            if (isCurrent) return;
                            void switchProfile(p.id)
                              .then((switched) => {
                                if (activeTabId) {
                                  setTabLocation(
                                    activeTabId,
                                    switched.defaultLocation || "US"
                                  );
                                }
                                showToast(
                                  `Switched profile to "${switched.name}"`,
                                  "success"
                                );
                              })
                              .catch((err) => {
                                showToast(
                                  err instanceof Error ? err.message : String(err),
                                  "error"
                                );
                              });
                          }}
                          className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition ${
                            isCurrent
                              ? "bg-sky-500/10 text-sky-200"
                              : "text-zinc-300 hover:bg-zinc-900"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{p.name}</div>
                            <div className="truncate font-mono-code text-[10px] text-zinc-500">
                              {p.billingProjectId.trim() || "No billing project"} ·{" "}
                              {p.defaultLocation}
                            </div>
                          </div>
                          {isCurrent && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              <div className={profiles.length > 1 ? "mt-1 border-t border-zinc-800 pt-1" : ""}>
                <button
                  type="button"
                  onClick={handleRunGcloudAdcLogin}
                  disabled={gcloudLoggingIn}
                  className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {gcloudLoggingIn ? (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                  ) : (
                    <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {gcloudLoggingIn
                        ? "Waiting for browser login..."
                        : "Run gcloud ADC Login"}
                    </div>
                    <div className="truncate font-mono-code text-[10px] text-zinc-500">
                      gcloud auth application-default login
                    </div>
                  </div>
                </button>
              </div>

              <div className="mt-1 border-t border-zinc-800 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    onOpenConnection();
                  }}
                  className="w-full px-2.5 py-1.5 text-left text-xs text-sky-400 hover:bg-zinc-900"
                >
                  {profiles.length > 1
                    ? "Manage Profiles..."
                    : "Connection Settings..."}
                </button>
              </div>
            </div>
          )}
        </div>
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
