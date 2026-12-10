import {
  AlertCircle,
  Check,
  Columns2,
  Loader2,
  Rows2,
  Sparkles,
  X,
} from "lucide-react";
import * as monaco from "../../lib/monaco";
import { useEffect, useRef, useState } from "react";
import {
  BIGQUERY_LANGUAGE_ID,
  ensureMonacoBigQuerySetup,
  monacoThemeForEffectiveTheme,
} from "../../lib/bq-sql-language";
import { formatBytes, formatCostUsd } from "../../lib/format";
import { useCopilotStore } from "../../store/useCopilotStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

export function SqlDiffPreviewOverlay() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [sideBySide, setSideBySide] = useState(true);

  const { pendingDiff, closeDiffPreview, acceptProposal, declineProposal, dryRunProposal } =
    useCopilotStore();
  const { activeTabId, tabs } = useWorkspaceStore();
  const { effectiveTheme } = useSettingsStore();

  const visible = Boolean(pendingDiff && pendingDiff.tabId === activeTabId);
  const currentTab = tabs.find((t) => t.id === activeTabId);

  useEffect(() => {
    if (!visible || !pendingDiff || !containerRef.current) return;

    ensureMonacoBigQuerySetup();
    const diffEditor = monaco.editor.createDiffEditor(containerRef.current, {
      theme: monacoThemeForEffectiveTheme(effectiveTheme),
      automaticLayout: true,
      readOnly: true,
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: false,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontSize: 13,
      fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
    });
    diffEditorRef.current = diffEditor;

    const origModel = monaco.editor.createModel(
      pendingDiff.originalSql,
      BIGQUERY_LANGUAGE_ID
    );
    const modModel = monaco.editor.createModel(
      pendingDiff.proposedSql,
      BIGQUERY_LANGUAGE_ID
    );
    diffEditor.setModel({ original: origModel, modified: modModel });
    if (pendingDiff.targetLineRange) {
      diffEditor
        .getModifiedEditor()
        .revealLineInCenter(pendingDiff.targetLineRange[0]);
    }

    return () => {
      diffEditor.setModel(null);
      diffEditor.dispose();
      origModel.dispose();
      modModel.dispose();
      diffEditorRef.current = null;
    };
  }, [
    visible,
    pendingDiff?.proposalId,
    pendingDiff?.originalSql,
    pendingDiff?.proposedSql,
    effectiveTheme,
  ]);

  useEffect(() => {
    diffEditorRef.current?.updateOptions({
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: false,
    });
  }, [sideBySide]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeDiffPreview();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, closeDiffPreview]);

  if (!visible || !pendingDiff) return null;

  const dryRun = pendingDiff.dryRun;
  const baselineBytes = currentTab?.dryRun?.valid
    ? currentTab.dryRun.totalBytesProcessed
    : null;
  const proposedBytes =
    dryRun.status === "done" && dryRun.result?.valid
      ? dryRun.result.totalBytesProcessed
      : null;

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-zinc-950">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/90 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-sky-400" />
          <span className="font-medium text-zinc-100">
            Copilot Proposed Change (
            {pendingDiff.target === "selection"
              ? "Selection"
              : pendingDiff.target === "statement" && pendingDiff.targetLineRange
                ? `Statement · lines ${pendingDiff.targetLineRange[0]}–${pendingDiff.targetLineRange[1]}`
                : pendingDiff.target === "statement"
                  ? "Statement"
                  : "Full Script"}
            )
          </span>
          <span className="rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 font-mono-code text-[10px] text-emerald-300">
            +{pendingDiff.addedLines}
          </span>
          <span className="rounded border border-rose-500/30 bg-rose-500/15 px-1.5 py-0.5 font-mono-code text-[10px] text-rose-300">
            -{pendingDiff.removedLines}
          </span>

          {dryRun.status === "running" && (
            <span className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              Checking cost...
            </span>
          )}
          {dryRun.status === "done" && dryRun.result && (
            <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300">
              {baselineBytes !== null && proposedBytes !== null ? (
                <>
                  {formatBytes(baselineBytes)} →{" "}
                  <strong>{formatBytes(proposedBytes)}</strong> (
                  {formatCostUsd(dryRun.result.estimatedCostUsd)})
                </>
              ) : (
                <>
                  Dry run OK ·{" "}
                  <strong>{formatBytes(dryRun.result.totalBytesProcessed)}</strong>{" "}
                  ({formatCostUsd(dryRun.result.estimatedCostUsd)})
                </>
              )}
            </span>
          )}
          {dryRun.status === "error" && (
            <span
              title={dryRun.error ?? undefined}
              className="flex max-w-xs items-center gap-1 truncate rounded border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[11px] text-rose-200"
            >
              <AlertCircle className="h-3 w-3 shrink-0" />
              <span className="truncate">{dryRun.error}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSideBySide((s) => !s)}
            title={sideBySide ? "Switch to inline diff" : "Switch to side-by-side diff"}
            className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
          >
            {sideBySide ? (
              <Rows2 className="h-3 w-3" />
            ) : (
              <Columns2 className="h-3 w-3" />
            )}
            <span>{sideBySide ? "Inline" : "Side-by-Side"}</span>
          </button>

          <button
            type="button"
            disabled={dryRun.status === "running"}
            onClick={() =>
              void dryRunProposal(
                pendingDiff.tabId,
                pendingDiff.messageId,
                pendingDiff.proposalId
              )
            }
            className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3 text-amber-400" />
            <span>Dry Run</span>
          </button>

          <button
            type="button"
            onClick={() =>
              declineProposal(
                pendingDiff.tabId,
                pendingDiff.messageId,
                pendingDiff.proposalId
              )
            }
            className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
          >
            <X className="h-3 w-3" />
            <span>Decline</span>
          </button>

          <button
            type="button"
            onClick={() =>
              acceptProposal(
                pendingDiff.tabId,
                pendingDiff.messageId,
                pendingDiff.proposalId
              )
            }
            className="flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
          >
            <Check className="h-3 w-3" />
            <span>Accept Changes</span>
          </button>
        </div>
      </div>

      {pendingDiff.destructiveWarning && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/35 bg-amber-500/12 px-3 py-1.5 text-xs text-amber-200">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>{pendingDiff.destructiveWarning}</span>
        </div>
      )}

      <div ref={containerRef} className="min-h-0 flex-1" />
    </div>
  );
}
