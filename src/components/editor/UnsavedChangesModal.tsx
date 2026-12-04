import { AlertTriangle, X } from "lucide-react";
import { tauriApi } from "../../lib/tauri-api";
import { isTabDirty, useWorkspaceStore } from "../../store/useWorkspaceStore";

export function UnsavedChangesModal() {
  const {
    tabs,
    pendingCloseDirtyTabId,
    pendingAppClose,
    confirmCloseDirtyTab,
    confirmAppClose,
  } = useWorkspaceStore();

  if (pendingAppClose) {
    const dirtyTabs = tabs.filter(isTabDirty);
    const runAppAction = async (
      action: "save_all" | "discard_all" | "cancel"
    ) => {
      const shouldClose = await confirmAppClose(action);
      if (shouldClose) {
        await tauriApi.windowConfirmClose().catch(() => {});
      }
    };

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
        <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
          <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
            <div className="flex items-center gap-2 text-amber-400">
              <AlertTriangle className="h-4 w-4" />
              <h2 className="text-sm font-semibold text-zinc-100">
                Unsaved File Changes
              </h2>
            </div>
            <button
              type="button"
              onClick={() => void runAppAction("cancel")}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-2.5 p-5 text-xs text-zinc-300">
            <p>
              You have{" "}
              <strong className="text-zinc-100">{dirtyTabs.length}</strong>{" "}
              unsaved disk-backed {dirtyTabs.length === 1 ? "file" : "files"}.
              Save before quitting BetterQuery?
            </p>
            <ul className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-zinc-800 bg-zinc-900/50 p-2">
              {dirtyTabs.map((t) => (
                <li key={t.id} className="truncate font-mono-code text-[11px]">
                  <span className="text-zinc-100">{t.title}</span>
                  {t.filePath && (
                    <span className="ml-2 text-zinc-500">{t.filePath}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-5 py-3">
            <button
              type="button"
              onClick={() => void runAppAction("cancel")}
              className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void runAppAction("discard_all")}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
            >
              Discard All &amp; Quit
            </button>
            <button
              type="button"
              onClick={() => void runAppAction("save_all")}
              className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
            >
              Save All &amp; Quit
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!pendingCloseDirtyTabId) return null;
  const tab = tabs.find((t) => t.id === pendingCloseDirtyTabId);
  if (!tab) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2 text-amber-400">
            <AlertTriangle className="h-4 w-4" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Unsaved Changes
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void confirmCloseDirtyTab("cancel")}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2 p-5 text-xs text-zinc-300">
          <p>
            Save changes to <strong className="text-zinc-100">{tab.title}</strong>{" "}
            before closing?
          </p>
          {tab.filePath && (
            <p className="truncate font-mono-code text-[11px] text-zinc-500">
              {tab.filePath}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-5 py-3">
          <button
            type="button"
            onClick={() => void confirmCloseDirtyTab("cancel")}
            className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void confirmCloseDirtyTab("discard")}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            Discard
          </button>
          <button
            type="button"
            onClick={() => void confirmCloseDirtyTab("save")}
            className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            Save &amp; Close
          </button>
        </div>
      </div>
    </div>
  );
}
