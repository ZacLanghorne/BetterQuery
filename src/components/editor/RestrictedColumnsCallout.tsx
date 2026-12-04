import { Check, Copy, Lock, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import {
  formatRestrictedColumnsList,
  formatRestrictedColumnsSummary,
  formatRestrictedExceptClause,
  getUniqueRestrictedColumnNames,
  groupRestrictedColumnsByTag,
  type RestrictedColumnIssue,
} from "../../lib/bq-error-utils";
import { useToastStore } from "../../store/useToastStore";

interface RestrictedColumnsCalloutProps {
  issues: RestrictedColumnIssue[];
  compact?: boolean;
  onJumpToColumn?: (columnName: string, policyTag?: string) => void;
  onCopyFullError?: () => void;
  fullErrorCopied?: boolean;
}

type CopyActionKey = "cols" | "except" | "summary";

export function RestrictedColumnsCallout({
  issues,
  compact = false,
  onJumpToColumn,
  onCopyFullError,
  fullErrorCopied = false,
}: RestrictedColumnsCalloutProps) {
  const { showToast } = useToastStore();
  const [copiedKey, setCopiedKey] = useState<CopyActionKey | null>(null);

  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  if (issues.length === 0) return null;

  const groups = groupRestrictedColumnsByTag(issues);
  const uniqueNames = getUniqueRestrictedColumnNames(issues);
  const colsText = formatRestrictedColumnsList(issues);
  const exceptText = formatRestrictedExceptClause(issues);
  const summaryText = formatRestrictedColumnsSummary(issues);

  const handleCopy = async (
    key: CopyActionKey,
    text: string,
    toastLabel: string
  ) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    showToast(toastLabel, "success");
  };

  return (
    <div
      className={`rounded-md border border-amber-500/35 bg-amber-500/10 ${
        compact ? "p-2" : "p-2.5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-amber-300">
          <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>
            Restricted Column{uniqueNames.length === 1 ? "" : "s"} (
            {uniqueNames.length})
          </span>
          {groups.length > 1 && (
            <span className="rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-normal text-amber-200">
              {groups.length} policy tags
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() =>
              void handleCopy(
                "cols",
                colsText,
                `Copied ${uniqueNames.length} restricted column${uniqueNames.length === 1 ? "" : "s"}`
              )
            }
            title={`Copy column names: ${colsText}`}
            className="flex items-center gap-1 rounded border border-amber-500/30 bg-zinc-950/60 px-1.5 py-0.5 text-[11px] text-amber-200 transition hover:border-amber-400/50 hover:bg-amber-500/20"
          >
            {copiedKey === "cols" ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>Copy columns</span>
          </button>

          {exceptText && (
            <button
              type="button"
              onClick={() =>
                void handleCopy(
                  "except",
                  exceptText,
                  "Copied EXCEPT(...) clause"
                )
              }
              title={`Copy BigQuery exclusion snippet: ${exceptText}`}
              className="flex items-center gap-1 rounded border border-amber-500/30 bg-zinc-950/60 px-1.5 py-0.5 font-mono-code text-[11px] text-amber-200 transition hover:border-amber-400/50 hover:bg-amber-500/20"
            >
              {copiedKey === "except" ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>EXCEPT(...)</span>
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              void handleCopy(
                "summary",
                summaryText,
                "Copied restricted column summary"
              )
            }
            title="Copy structured list with tables and policy tags"
            className="flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-950/60 px-1.5 py-0.5 text-[11px] text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-800"
          >
            {copiedKey === "summary" ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>Copy summary</span>
          </button>

          {onCopyFullError && (
            <button
              type="button"
              onClick={onCopyFullError}
              title="Copy full raw BigQuery error message"
              className="flex items-center gap-1 rounded border border-rose-500/30 bg-zinc-950/60 px-1.5 py-0.5 text-[11px] text-rose-200 transition hover:border-rose-400/50 hover:bg-rose-500/20"
            >
              {fullErrorCopied ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>{fullErrorCopied ? "Copied" : "Copy error"}</span>
            </button>
          )}
        </div>
      </div>

      <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto pr-1">
        {groups.map((group) => (
          <div key={group.policyTag} className="space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] text-amber-200/90">
              <ShieldAlert className="h-3 w-3 shrink-0 text-amber-400" />
              <span className="text-zinc-400">Policy tag:</span>
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono-code text-[11px] font-medium text-amber-200">
                {group.policyTag}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5 pl-4">
              {group.issues.map((issue) => {
                const colDisplay =
                  issue.columnPath !== issue.columnName
                    ? issue.columnPath
                    : issue.columnName;
                return (
                  <button
                    key={`${issue.fullColumnRef}::${issue.policyTag}`}
                    type="button"
                    onClick={() =>
                      onJumpToColumn?.(issue.columnName, issue.policyTag)
                    }
                    title={
                      onJumpToColumn
                        ? `Highlight "${issue.columnName}" in SQL editor${
                            issue.tableRef ? ` · Table: ${issue.tableRef}` : ""
                          }`
                        : issue.fullColumnRef
                    }
                    className={`inline-flex max-w-full items-center gap-1.5 rounded border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-left text-[11px] transition ${
                      onJumpToColumn
                        ? "cursor-pointer hover:border-rose-400/60 hover:bg-rose-500/25"
                        : "cursor-default"
                    }`}
                  >
                    <span className="font-mono-code font-semibold text-rose-200">
                      {colDisplay}
                    </span>
                    {issue.tableRef && (
                      <span className="truncate font-mono-code text-[10px] text-zinc-400">
                        {issue.tableRef}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
