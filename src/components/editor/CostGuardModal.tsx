import { ShieldAlert, X } from "lucide-react";
import { formatBytes, formatCostUsd } from "../../lib/format";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

export function CostGuardModal() {
  const {
    pendingGuardConfirmation,
    dismissGuardConfirmation,
    confirmGuardExecution,
  } = useWorkspaceStore();

  if (!pendingGuardConfirmation) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border border-amber-500/40 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2 text-amber-400">
            <ShieldAlert className="h-4 w-4" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Query Exceeds Bytes Billed Guard
            </h2>
          </div>
          <button
            type="button"
            onClick={dismissGuardConfirmation}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-5 text-xs text-zinc-300">
          <p className="leading-relaxed">
            Dry-run estimation indicates this query will scan more data than your
            configured <code className="font-mono-code text-zinc-100">maximumBytesBilled</code>{" "}
            safety guard.
          </p>

          <div className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 font-mono-code">
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">Estimated Scan:</span>
              <span className="font-semibold text-rose-400">
                {formatBytes(pendingGuardConfirmation.estimatedBytes)} (
                {formatCostUsd(pendingGuardConfirmation.estimatedCostUsd)})
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">Active Guard Limit:</span>
              <span className="font-semibold text-emerald-400">
                {formatBytes(pendingGuardConfirmation.limitBytes)}
              </span>
            </div>
          </div>

          <p className="text-[11px] text-zinc-500">
            Running with the guard enforced lets BigQuery reject the job before
            billing if actual bytes exceed the cap.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-800 px-5 py-3">
          <button
            type="button"
            onClick={dismissGuardConfirmation}
            className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void confirmGuardExecution(false)}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            Run with Guard
          </button>
          <button
            type="button"
            onClick={() => void confirmGuardExecution(true)}
            className="rounded-md bg-amber-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
          >
            Run Once (Bypass Guard)
          </button>
        </div>
      </div>
    </div>
  );
}
