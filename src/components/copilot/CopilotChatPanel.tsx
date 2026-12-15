import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  Check,
  Download,
  ExternalLink,
  Eye,
  FilePlus2,
  Loader2,
  LogIn,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Table2,
  TerminalSquare,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { extractPrefetchableTables } from "../../lib/bq-sql-context";
import {
  buildChatModelPickerState,
  type CopilotSqlProposal,
  splitMarkdownSegments,
} from "../../lib/copilot-chat-parser";
import {
  formatMessageCredits,
  summarizeCopilotQuota,
} from "../../lib/copilot-quota";
import { formatBytes, formatCostUsd } from "../../lib/format";
import { tauriApi } from "../../lib/tauri-api";
import { useAuthStore } from "../../store/useAuthStore";
import {
  type CopilotProposalDryRun,
  useCopilotStore,
} from "../../store/useCopilotStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type { SearchHit } from "../../types/ipc";
import { MarkdownProse } from "./MarkdownProse";

interface CopilotChatPanelProps {
  onOpenCopilotSettings: () => void;
}

export function CopilotChatPanel({
  onOpenCopilotSettings,
}: CopilotChatPanelProps) {
  const {
    status,
    installing,
    installMessage,
    pendingDeviceAuth,
    initiatingSignIn,
    confirmingSignIn,
    authError,
    models,
    quota,
    quotaLoading,
    chatOpen,
    chatWidth,
    inlinePaused,
    inlineStatusMessage,
    threadsByTabId,
    setChatWidth,
    toggleChat,
    toggleInlinePaused,
    setInlineStatusMessage,
    installEngine,
    initiateSignIn,
    confirmSignIn,
    loadModels,
    loadQuota,
    setThreadIncludeScript,
    setThreadIncludeError,
    toggleAutoTableExcluded,
    pinTableToThread,
    unpinTableFromThread,
    sendChatMessage,
    cancelChat,
    resetChat,
    openDiffPreview,
    acceptProposal,
    declineProposal,
    dryRunProposal,
  } = useCopilotStore();

  const { settings, updateSettings } = useSettingsStore();
  const { tabs, activeTabId, createTab } = useWorkspaceStore();
  const { profile } = useAuthStore();
  const { showToast } = useToastStore();

  const [input, setInput] = useState("");
  const [startingSignIn, setStartingSignIn] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [tableQuery, setTableQuery] = useState("");
  const [tableHits, setTableHits] = useState<SearchHit[]>([]);
  const draggingRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const tab = tabs.find((t) => t.id === activeTabId) ?? null;
  const thread = tab ? threadsByTabId[tab.id] : undefined;
  const isSending = thread?.sending ?? false;

  const autoTables = useMemo(() => {
    if (!tab) return [];
    return extractPrefetchableTables(tab.sql, profile?.billingProjectId);
  }, [tab, profile?.billingProjectId]);

  const activeError = useMemo(() => {
    if (!tab) return null;
    return (
      tab.runError ??
      tab.dryRunError ??
      (tab.dryRun && !tab.dryRun.valid
        ? tab.dryRun.diagnostics.map((d) => d.message).join("\n")
        : null)
    );
  }, [tab]);

  // Drag resize from left handle
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const next = window.innerWidth - e.clientX;
      setChatWidth(next);
    };
    const onUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [setChatWidth]);

  // Auto-load models & quota once panel is opened & signed in
  useEffect(() => {
    if (!chatOpen || !settings.copilotEnabled || status?.authStatus !== "OK") {
      return;
    }
    if (models.length === 0) {
      void loadModels();
    }
    if (!quota && !quotaLoading) {
      void loadQuota();
    }
  }, [
    chatOpen,
    settings.copilotEnabled,
    status?.authStatus,
    models.length,
    loadModels,
    quota,
    quotaLoading,
    loadQuota,
  ]);

  // Scroll smoothly on new messages
  useEffect(() => {
    if (!chatOpen) return;
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatOpen, thread?.messages.length]);

  // Search local SQLite metadata cache for pinning extra table schemas
  useEffect(() => {
    if (!tablePickerOpen) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void tauriApi
        .explorerSearchResources(tableQuery, 20)
        .then((hits) => {
          if (!cancelled) setTableHits(hits);
        })
        .catch(() => {});
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tablePickerOpen, tableQuery]);

  const modelPicker = useMemo(
    () => buildChatModelPickerState(models),
    [models]
  );
  const quotaSummary = useMemo(() => summarizeCopilotQuota(quota), [quota]);

  if (!chatOpen) return null;

  const copyWithBadge = async (key: string, text: string, label: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    showToast(label, "success");
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  const selectedModelValue =
    settings.copilotChatModel &&
    modelPicker.explicitModels.some((m) => m.id === settings.copilotChatModel)
      ? settings.copilotChatModel
      : "";

  const isSignedIn =
    settings.copilotEnabled && status?.authStatus === "OK";

  const handleSubmit = () => {
    if (!tab || !input.trim() || isSending) return;
    const text = input;
    setInput("");
    void sendChatMessage(tab.id, text);
  };

  const isSigningIn = initiatingSignIn || startingSignIn;

  const handleEnableAndSignIn = async () => {
    setStartingSignIn(true);
    try {
      if (!settings.copilotEnabled) {
        await updateSettings({ ...settings, copilotEnabled: true });
      }
      await initiateSignIn();
    } finally {
      setStartingSignIn(false);
    }
  };

  const renderProposalCard = (
    messageId: string,
    proposal: CopilotSqlProposal,
    dryRun: CopilotProposalDryRun | undefined
  ) => {
    if (!tab) return null;

    return (
      <div
        key={proposal.id}
        className="mt-2 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/90"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 text-[11px]">
          <div className="flex items-center gap-1.5">
            <span className="font-medium text-zinc-200">
              {proposal.target === "selection"
                ? "Selection Edit"
                : proposal.target === "statement" && proposal.targetLineRange
                  ? `Statement Edit (lines ${proposal.targetLineRange[0]}–${proposal.targetLineRange[1]})`
                  : proposal.target === "statement"
                    ? "Statement Edit"
                    : "Script Change"}
            </span>
            <span className="rounded bg-emerald-500/15 px-1 font-mono-code text-[10px] text-emerald-300">
              +{proposal.diff.addedLines}
            </span>
            <span className="rounded bg-rose-500/15 px-1 font-mono-code text-[10px] text-rose-300">
              -{proposal.diff.removedLines}
            </span>
          </div>

          <div className="flex items-center gap-1">
            {proposal.status === "accepted" ? (
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                Accepted (Ctrl+Z to undo)
              </span>
            ) : proposal.status === "declined" ? (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                Declined
              </span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() =>
                    openDiffPreview(tab.id, messageId, proposal, dryRun)
                  }
                  title="Inspect side-by-side Monaco Diff"
                  className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-800"
                >
                  <Eye className="h-3 w-3" />
                  <span>Diff</span>
                </button>
                <button
                  type="button"
                  disabled={dryRun?.status === "running"}
                  onClick={() =>
                    void dryRunProposal(tab.id, messageId, proposal.id)
                  }
                  title="Validate proposed SQL and compare bytes scanned before accepting"
                  className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                >
                  {dryRun?.status === "running" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3 text-amber-400" />
                  )}
                  <span>Dry Run</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    declineProposal(tab.id, messageId, proposal.id)
                  }
                  className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() =>
                    acceptProposal(tab.id, messageId, proposal.id)
                  }
                  className="flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-emerald-500"
                >
                  <Check className="h-3 w-3" />
                  <span>Accept</span>
                </button>
              </>
            )}
          </div>
        </div>

        {dryRun && dryRun.status !== "idle" && dryRun.status !== "running" && (
          <div
            className={`border-b border-zinc-800 px-2.5 py-1 text-[10px] ${
              dryRun.status === "done"
                ? "bg-emerald-500/10 text-emerald-300"
                : "bg-rose-500/10 text-rose-300"
            }`}
          >
            {dryRun.status === "done" && dryRun.result ? (
              <span>
                Dry Run OK ·{" "}
                <strong>
                  {formatBytes(dryRun.result.totalBytesProcessed)}
                </strong>{" "}
                · {formatCostUsd(dryRun.result.estimatedCostUsd)}
              </span>
            ) : (
              <span className="line-clamp-2">{dryRun.error}</span>
            )}
          </div>
        )}

        {proposal.destructiveWarning && (
          <div className="flex items-start gap-1.5 border-b border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[10px] text-amber-200">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
            <span>{proposal.destructiveWarning}</span>
          </div>
        )}

        <pre className="max-h-44 overflow-auto p-2 font-mono-code text-[11px] leading-relaxed text-zinc-200 select-text">
          {proposal.sql}
        </pre>
      </div>
    );
  };

  const renderMessageContent = (
    messageId: string,
    content: string,
    proposals: CopilotSqlProposal[],
    dryRuns: Record<string, CopilotProposalDryRun>
  ) => {
    const segments = splitMarkdownSegments(content);

    return (
      <div className="space-y-2 text-xs leading-relaxed">
        {segments.map((seg, i) => {
          if (seg.kind === "prose") {
            return <MarkdownProse key={`prose-${i}`} text={seg.text} />;
          }

          const isSql =
            seg.language === "sql" ||
            seg.language === "bigquery" ||
            seg.language === "bqsql" ||
            seg.language === "";
          const matchedProposal = isSql
            ? proposals.find((p) => p.segmentIndex === i)
            : undefined;
          if (matchedProposal) {
            return renderProposalCard(
              messageId,
              matchedProposal,
              dryRuns[matchedProposal.id]
            );
          }

          const codeKey = `${messageId}-code-${i}`;
          return (
            <div
              key={codeKey}
              className="overflow-hidden rounded-md border border-zinc-800 bg-zinc-950"
            >
              <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/70 px-2 py-1 text-[10px] text-zinc-400">
                <span className="uppercase">{seg.language}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      void copyWithBadge(codeKey, seg.code, "Copied snippet")
                    }
                    className="rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    {copiedKey === codeKey ? "Copied" : "Copy"}
                  </button>
                  {isSql && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          window.dispatchEvent(
                            new CustomEvent("betterquery:insert-sql", {
                              detail: seg.code,
                            })
                          );
                        }}
                        title="Insert SQL at cursor"
                        className="flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-zinc-200"
                      >
                        <TerminalSquare className="h-2.5 w-2.5" />
                        <span>Insert</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void createTab(seg.code)}
                        title="Open in new tab"
                        className="flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-zinc-200"
                      >
                        <FilePlus2 className="h-2.5 w-2.5" />
                        <span>New Tab</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
              <pre className="max-h-48 overflow-auto p-2 font-mono-code text-[11px] text-zinc-200 select-text">
                {seg.code}
              </pre>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <>
      <div
        onMouseDown={() => {
          draggingRef.current = true;
        }}
        title="Drag to resize Copilot panel"
        className="w-1 shrink-0 cursor-col-resize bg-zinc-900 transition hover:bg-sky-500/40"
      />
      <aside
        style={{ width: chatWidth }}
        className="flex h-full shrink-0 flex-col border-l border-zinc-800 bg-zinc-950"
      >
        {/* Compact Header */}
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/40 px-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span className="text-xs font-semibold text-zinc-100">Copilot</span>
            {isSignedIn &&
              (modelPicker.explicitModels.length > 0 ? (
                <select
                  value={selectedModelValue}
                  onChange={(e) =>
                    void updateSettings({
                      ...settings,
                      copilotChatModel: e.target.value || null,
                    })
                  }
                  title="Copilot Chat Model"
                  className="max-w-[140px] truncate rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-300 focus:border-sky-500 focus:outline-none"
                >
                  <option value="">{modelPicker.autoLabel}</option>
                  {modelPicker.explicitModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span
                  title="Copilot automatically selects the best available model for your account"
                  className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-400"
                >
                  {modelPicker.autoLabel}
                </span>
              ))}
          </div>

          <div className="flex items-center gap-1">
            {isSignedIn && (
              <button
                type="button"
                onClick={toggleInlinePaused}
                title={
                  inlinePaused
                    ? "Resume inline ghost-text suggestions"
                    : "Pause inline ghost-text suggestions"
                }
                className={`rounded p-1 transition ${
                  inlinePaused
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                }`}
              >
                {inlinePaused ? (
                  <Play className="h-3.5 w-3.5" />
                ) : (
                  <Pause className="h-3.5 w-3.5" />
                )}
              </button>
            )}
            {tab && isSignedIn && (
              <button
                type="button"
                onClick={() => void resetChat(tab.id)}
                title="Start new chat thread"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onOpenCopilotSettings}
              title="Copilot Settings"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => toggleChat(false)}
              title="Collapse Copilot (Ctrl+Shift+I)"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Compact Inline Status Warning (e.g. Enterprise content exclusion or proxy issue) */}
        {isSignedIn && inlineStatusMessage && (
          <div className="flex items-start justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            <span className="min-w-0 break-words">
              <strong>Inline suggestions:</strong> {inlineStatusMessage}
            </span>
            <button
              type="button"
              onClick={() => setInlineStatusMessage(null)}
              title="Dismiss"
              className="shrink-0 rounded p-0.5 text-amber-300/80 hover:bg-amber-500/20 hover:text-amber-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Setup / Sign-in View vs Active Chat */}
        {!isSignedIn ? (
          <div className="flex flex-1 flex-col justify-center gap-4 p-4 text-xs">
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
              <div className="flex items-center gap-2 font-semibold text-zinc-100">
                <Sparkles className="h-4 w-4 text-sky-400" />
                <span>GitHub Copilot for BigQuery</span>
              </div>
              <p className="text-[11px] leading-relaxed text-zinc-400">
                Get subtle inline SQL ghost text as you type and chat with
                awareness of your active script and cached table schemas.
              </p>

              <div className="flex items-start gap-2 rounded border border-emerald-500/25 bg-emerald-500/10 p-2 text-[11px] text-emerald-200">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>
                  Metadata-only privacy: BetterQuery only shares schemas and
                  SQL text, never table row data.
                </span>
              </div>

              {!status?.engineInstalled ? (
                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    disabled={installing}
                    onClick={() => void installEngine()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md bg-sky-600 px-3 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {installing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {installing
                        ? "Installing Copilot Engine..."
                        : "Install Copilot Engine"}
                    </span>
                  </button>
                  {installMessage && (
                    <p className="text-[11px] text-zinc-400">
                      {installMessage}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={onOpenCopilotSettings}
                    className="w-full text-center text-[11px] text-zinc-400 hover:text-zinc-200"
                  >
                    Configure custom server path in Settings
                  </button>
                </div>
              ) : pendingDeviceAuth?.userCode ? (
                <div className="space-y-2 rounded border border-sky-500/30 bg-sky-500/10 p-2.5">
                  <div className="text-[11px] text-sky-200">
                    Enter this code in GitHub, then click Confirm:
                  </div>
                  <code className="block rounded border border-zinc-700 bg-zinc-950 py-1.5 text-center font-mono-code text-sm font-semibold tracking-wider text-zinc-100">
                    {pendingDeviceAuth.userCode}
                  </code>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        await copyWithBadge(
                          "device-code",
                          pendingDeviceAuth.userCode ?? "",
                          "Copied device code"
                        );
                        const uri =
                          pendingDeviceAuth.verificationUri ??
                          "https://github.com/login/device";
                        try {
                          await openUrl(uri);
                        } catch {
                          window.open(uri, "_blank", "noopener,noreferrer");
                        }
                      }}
                      className="flex flex-1 items-center justify-center gap-1 rounded bg-sky-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-sky-500"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>Copy &amp; Open</span>
                    </button>
                    <button
                      type="button"
                      disabled={confirmingSignIn}
                      onClick={() => void confirmSignIn()}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded bg-emerald-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {confirmingSignIn && (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      )}
                      <span>{confirmingSignIn ? "Confirming..." : "Confirm"}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void handleEnableAndSignIn()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-md bg-sky-600 px-3 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {isSigningIn ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <LogIn className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isSigningIn
                      ? "Connecting to GitHub..."
                      : "Sign in with GitHub Copilot"}
                  </span>
                </button>
              )}

              {authError && (
                <div className="flex items-start gap-1.5 rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-200">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{authError}</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Message Stream */}
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
              {!thread || thread.messages.length === 0 ? (
                <div className="space-y-3 pt-4 text-xs">
                  <p className="text-[11px] text-zinc-400">
                    Ask Copilot to write, explain, optimize, or fix BigQuery SQL
                    for{" "}
                    <span className="font-medium text-zinc-200">
                      {tab?.title ?? "active tab"}
                    </span>
                    .
                  </p>
                  {tab && (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void sendChatMessage(
                            tab.id,
                            "Optimize this query to minimize bytes scanned and improve BigQuery performance."
                          )
                        }
                        className="rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800"
                      >
                        Optimize query cost
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void sendChatMessage(
                            tab.id,
                            "Explain step by step what this BigQuery SQL script does."
                          )
                        }
                        className="rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800"
                      >
                        Explain query
                      </button>
                      {activeError && (
                        <button
                          type="button"
                          onClick={() =>
                            void sendChatMessage(
                              tab.id,
                              "Diagnose and fix the current BigQuery error in this script.",
                              {
                                overrideError: activeError,
                                forceIncludeError: true,
                              }
                            )
                          }
                          className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200 hover:bg-rose-500/20"
                        >
                          Fix current error
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                thread.messages.map((msg) => {
                  const creditsBadge =
                    msg.role === "assistant" && !msg.streaming
                      ? formatMessageCredits(msg)
                      : null;
                  return (
                    <div
                      key={msg.id}
                      className={`rounded-lg px-3 py-2 ${
                        msg.role === "user"
                          ? "border border-sky-500/25 bg-sky-500/10"
                          : "border border-zinc-800 bg-zinc-900/50"
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-zinc-400">
                        <span className="font-semibold uppercase">
                          {msg.role === "user" ? "You" : "Copilot"}
                        </span>
                        {msg.role === "user" &&
                          msg.contextBadges &&
                          msg.contextBadges.length > 0 && (
                            <span className="truncate text-[10px] text-zinc-500">
                              {msg.contextBadges.join(" · ")}
                            </span>
                          )}
                        {creditsBadge && (
                          <span
                            title={creditsBadge.tooltip}
                            className="shrink-0 text-[10px] tabular-nums text-zinc-500"
                          >
                            {creditsBadge.label}
                          </span>
                        )}
                      </div>
                      {msg.role === "user" ? (
                        <div className="whitespace-pre-wrap text-xs text-zinc-100 select-text">
                          {msg.content}
                        </div>
                      ) : msg.streaming && !msg.content ? (
                        <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                          <span>Thinking...</span>
                        </div>
                      ) : (
                        <>
                          {renderMessageContent(
                            msg.id,
                            msg.content,
                            msg.proposals,
                            msg.dryRunByProposalId
                          )}
                          {msg.streaming && (
                            <div className="mt-1.5 flex items-center gap-1 text-[10px] text-sky-400">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              <span>Streaming...</span>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Transparent Metadata-Only Context Bar + Composer */}
            {tab && (
              <div className="shrink-0 border-t border-zinc-800 bg-zinc-900/30 p-2.5 space-y-2">
                {/* Context Pills */}
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setThreadIncludeScript(
                        tab.id,
                        !(thread?.includeScript ?? true)
                      )
                    }
                    title="Toggle sending active SQL script context"
                    className={`rounded border px-1.5 py-0.5 text-[10px] transition ${
                      (thread?.includeScript ?? true)
                        ? "border-sky-500/40 bg-sky-500/15 text-sky-200"
                        : "border-zinc-800 bg-zinc-900 text-zinc-500 line-through"
                    }`}
                  >
                    {tab.title}
                  </button>

                  {activeError && (
                    <button
                      type="button"
                      onClick={() =>
                        setThreadIncludeError(
                          tab.id,
                          !(thread?.includeError ?? true)
                        )
                      }
                      title="Toggle attaching current error message"
                      className={`rounded border px-1.5 py-0.5 text-[10px] transition ${
                        (thread?.includeError ?? true)
                          ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                          : "border-zinc-800 bg-zinc-900 text-zinc-500 line-through"
                      }`}
                    >
                      Error
                    </button>
                  )}

                  {settings.copilotShareSchemaContext &&
                    autoTables.map((t) => {
                      const fqn = `${t.projectId}.${t.datasetId}.${t.tableName}`;
                      const excluded =
                        thread?.excludedAutoTables.includes(fqn) ?? false;
                      return (
                        <button
                          key={`auto-${fqn}`}
                          type="button"
                          onClick={() => toggleAutoTableExcluded(tab.id, fqn)}
                          title={`${
                            excluded ? "Re-attach" : "Exclude"
                          } schema metadata for ${fqn}`}
                          className={`inline-flex max-w-[160px] items-center gap-1 truncate rounded border px-1.5 py-0.5 font-mono-code text-[10px] transition ${
                            !excluded
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                              : "border-zinc-800 bg-zinc-900 text-zinc-500 line-through"
                          }`}
                        >
                          <Table2 className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">{t.tableName}</span>
                        </button>
                      );
                    })}

                  {settings.copilotShareSchemaContext &&
                    (thread?.pinnedTables ?? []).map((t) => {
                      const fqn = `${t.projectId}.${t.datasetId}.${t.resourceName}`;
                      return (
                        <button
                          key={`pin-${fqn}`}
                          type="button"
                          onClick={() => unpinTableFromThread(tab.id, fqn)}
                          title={`Remove pinned schema ${fqn}`}
                          className="inline-flex max-w-[160px] items-center gap-1 truncate rounded border border-violet-500/35 bg-violet-500/15 px-1.5 py-0.5 font-mono-code text-[10px] text-violet-200"
                        >
                          <Table2 className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">{t.resourceName}</span>
                          <X className="h-2.5 w-2.5 shrink-0" />
                        </button>
                      );
                    })}

                  {settings.copilotShareSchemaContext && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setTablePickerOpen((v) => !v)}
                        title="Attach additional table/view schema metadata"
                        className="inline-flex items-center gap-0.5 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                      >
                        <Plus className="h-2.5 w-2.5" />
                        <span>Table</span>
                      </button>

                      {tablePickerOpen && (
                        <div className="absolute right-0 bottom-7 z-40 w-64 rounded-lg border border-zinc-700 bg-zinc-950 p-2 shadow-xl">
                          <div className="relative mb-1.5">
                            <Search className="pointer-events-none absolute top-1.5 left-2 h-3 w-3 text-zinc-500" />
                            <input
                              type="text"
                              value={tableQuery}
                              onChange={(e) => setTableQuery(e.target.value)}
                              placeholder="Search cached tables..."
                              autoFocus
                              className="w-full rounded border border-zinc-800 bg-zinc-900 py-1 pr-2 pl-6 text-[11px] text-zinc-200 focus:border-sky-500 focus:outline-none"
                            />
                          </div>
                          <div className="max-h-40 overflow-y-auto">
                            {tableHits.map((hit) => (
                              <button
                                key={hit.fqn}
                                type="button"
                                onClick={() => {
                                  pinTableToThread(tab.id, {
                                    projectId: hit.projectId,
                                    datasetId: hit.datasetId,
                                    resourceName: hit.resourceName,
                                    resourceType: hit.resourceType,
                                  });
                                  setTablePickerOpen(false);
                                }}
                                className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[11px] text-zinc-300 hover:bg-zinc-900"
                              >
                                <span className="truncate font-mono-code">
                                  {hit.datasetId}.{hit.resourceName}
                                </span>
                                <span className="shrink-0 text-[9px] text-zinc-500">
                                  {hit.resourceType}
                                </span>
                              </button>
                            ))}
                            {tableHits.length === 0 && (
                              <div className="px-2 py-2 text-center text-[11px] text-zinc-500">
                                No cached tables found
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Input Box */}
                <div className="flex items-end gap-1.5">
                  <textarea
                    rows={2}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSubmit();
                      }
                    }}
                    placeholder="Ask Copilot about your SQL or schema... (Enter to send)"
                    className="min-h-[52px] max-h-32 flex-1 resize-y rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                  />
                  {isSending ? (
                    <button
                      type="button"
                      onClick={() => void cancelChat(tab.id)}
                      title="Stop generating"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                    >
                      <Square className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!input.trim()}
                      onClick={handleSubmit}
                      title="Send message (Enter)"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                  <span className="truncate">Metadata only · Table row data is never sent</span>
                  <div className="flex shrink-0 items-center gap-2">
                    {quotaSummary && (
                      <button
                        type="button"
                        onClick={() => void loadQuota()}
                        disabled={quotaLoading}
                        title={quotaSummary.tooltip}
                        className="flex items-center gap-1.5 rounded px-1 py-0.5 text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-200 disabled:opacity-60"
                      >
                        {quotaSummary.percentUsed !== null && (
                          <span className="h-1.5 w-8 overflow-hidden rounded-full bg-zinc-800">
                            <span
                              style={{
                                width: `${Math.min(100, Math.max(0, quotaSummary.percentUsed))}%`,
                              }}
                              className={`block h-full transition-all ${
                                quotaSummary.tone === "danger"
                                  ? "bg-rose-400"
                                  : quotaSummary.tone === "warn"
                                    ? "bg-amber-400"
                                    : "bg-emerald-400"
                              }`}
                            />
                          </span>
                        )}
                        <span
                          className={
                            quotaSummary.tone === "danger"
                              ? "text-rose-300"
                              : quotaSummary.tone === "warn"
                                ? "text-amber-300"
                                : "text-zinc-400"
                          }
                        >
                          {quotaSummary.compactText}
                        </span>
                      </button>
                    )}
                    {status?.username && (
                      <span className="truncate">@{status.username}</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </aside>
    </>
  );
}
