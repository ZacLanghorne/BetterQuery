import { Folder, Star, TerminalSquare, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildFavouriteFolderTree,
  flattenFoldersWithDepth,
} from "../../lib/favourites-tree";
import { validateSnippetTrigger } from "../../lib/sql-snippets";
import { normalizeIpcError } from "../../lib/tauri-api";
import { useExplorerStore } from "../../store/useExplorerStore";
import { useToastStore } from "../../store/useToastStore";
import type { FavouriteItem } from "../../types/ipc";

export const SAVE_QUERY_FAV_EVENT = "betterquery:save-query-favourite";

type QueryFavouriteModalDetail =
  | { mode: "create"; sql: string; suggestedName?: string }
  | { mode: "new" }
  | { mode: "edit"; fav: FavouriteItem };

export function openSaveQueryFavouriteModal(
  sql: string,
  suggestedName?: string
): void {
  window.dispatchEvent(
    new CustomEvent<QueryFavouriteModalDetail>(SAVE_QUERY_FAV_EVENT, {
      detail: { mode: "create", sql, suggestedName },
    })
  );
}

export function openNewQueryFavouriteModal(): void {
  window.dispatchEvent(
    new CustomEvent<QueryFavouriteModalDetail>(SAVE_QUERY_FAV_EVENT, {
      detail: { mode: "new" },
    })
  );
}

export function openEditQueryFavouriteModal(fav: FavouriteItem): void {
  window.dispatchEvent(
    new CustomEvent<QueryFavouriteModalDetail>(SAVE_QUERY_FAV_EVENT, {
      detail: { mode: "edit", fav },
    })
  );
}

function deriveSuggestedName(sql: string, suggested?: string): string {
  const cleanSuggested = suggested?.trim();
  if (cleanSuggested && !/^query\s+\d+$/i.test(cleanSuggested)) {
    return cleanSuggested;
  }
  const firstLine =
    sql
      .trim()
      .split(/\r?\n/)
      .map((l) => l.replace(/^--+\s*/, "").trim())
      .find((l) => l.length > 0) ?? "";
  if (!firstLine) return cleanSuggested || "Saved Query";
  return firstLine.length > 48 ? `${firstLine.slice(0, 45)}...` : firstLine;
}

export function SaveQueryFavouriteModal() {
  const {
    favourites,
    favouriteFolders,
    createQueryFavourite,
    updateQueryFavourite,
  } = useExplorerStore();
  const { showToast } = useToastStore();

  const folderOptions = useMemo(() => {
    const { rootFolders } = buildFavouriteFolderTree(
      favouriteFolders,
      favourites
    );
    return flattenFoldersWithDepth(rootFolders);
  }, [favouriteFolders, favourites]);

  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [trigger, setTrigger] = useState("");
  const [sqlText, setSqlText] = useState("");
  const [folderId, setFolderId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<QueryFavouriteModalDetail>).detail;
      if (!detail) return;

      if (detail.mode === "edit") {
        setEditingId(detail.fav.id);
        setLabel(detail.fav.label?.trim() || "Saved Query");
        setTrigger(detail.fav.trigger ?? "");
        setSqlText(detail.fav.sqlText ?? "");
        setFolderId(detail.fav.folderId ?? "");
        setSaving(false);
        setOpen(true);
        return;
      }

      if (detail.mode === "new") {
        setEditingId(null);
        setLabel("");
        setTrigger("");
        setSqlText("");
        setFolderId("");
        setSaving(false);
        setOpen(true);
        return;
      }

      if (!detail.sql.trim()) {
        showToast("Enter a SQL query first to save as a favourite", "info");
        return;
      }
      setEditingId(null);
      setLabel(deriveSuggestedName(detail.sql, detail.suggestedName));
      setTrigger("");
      setSqlText(detail.sql);
      setFolderId("");
      setSaving(false);
      setOpen(true);
    };
    window.addEventListener(SAVE_QUERY_FAV_EVENT, handler);
    return () => window.removeEventListener(SAVE_QUERY_FAV_EVENT, handler);
  }, [showToast]);

  useEffect(() => {
    if (!open) return;
    window.setTimeout(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }, 0);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!open) return null;

  const triggerCheck = validateSnippetTrigger(trigger);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!label.trim() || !sqlText.trim() || !triggerCheck.valid || saving) {
      return;
    }
    setSaving(true);
    try {
      if (editingId) {
        await updateQueryFavourite({
          id: editingId,
          label: label.trim(),
          sqlText,
          folderId: folderId || null,
          trigger: triggerCheck.normalized,
        });
        showToast(`Updated "${label.trim()}"`, "success");
      } else {
        await createQueryFavourite({
          label: label.trim(),
          sqlText,
          folderId: folderId || null,
          trigger: triggerCheck.normalized,
        });
        showToast(`Saved "${label.trim()}" to Favourites`, "success");
      }
      setOpen(false);
    } catch (err) {
      showToast(normalizeIpcError(err).message, "error", 4000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[1px]"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
            <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
            <span>
              {editingId
                ? "Edit Favourite Query / Template"
                : "Save Query / Template to Favourites"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-4 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Name
              </label>
              <input
                ref={nameInputRef}
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Create Table As / Daily Revenue"
                className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 flex items-center gap-1 text-[11px] font-medium text-zinc-400">
                <TerminalSquare className="h-3 w-3 text-emerald-400" />
                <span>Trigger (optional)</span>
              </label>
              <input
                type="text"
                value={trigger}
                onChange={(e) => setTrigger(e.target.value)}
                placeholder="e.g. ct"
                className={`w-full rounded-md border bg-zinc-900 px-2.5 py-1.5 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none ${
                  triggerCheck.valid
                    ? "border-zinc-800 focus:border-emerald-500"
                    : "border-rose-500/70 focus:border-rose-500"
                }`}
              />
              {!triggerCheck.valid && triggerCheck.error && (
                <p className="mt-1 text-[10px] text-rose-400">
                  {triggerCheck.error}
                </p>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 flex items-center gap-1 text-[11px] font-medium text-zinc-400">
              <Folder className="h-3 w-3 text-indigo-400" />
              <span>Folder</span>
            </label>
            <select
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
            >
              <option value="">No folder (Root)</option>
              {folderOptions.map((opt) => (
                <option key={opt.folder.id} value={opt.folder.id}>
                  {"\u00A0\u00A0".repeat(opt.depth)}
                  {opt.displayPath}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-zinc-400">
                SQL Query / Template
              </label>
              <span className="font-mono-code text-[10px] text-zinc-500">
                Ctrl+Alt+Space to expand
              </span>
            </div>
            <textarea
              rows={7}
              value={sqlText}
              onChange={(e) => setSqlText(e.target.value)}
              placeholder="CREATE OR REPLACE TABLE `${1:project.dataset.table}` AS&#10;SELECT ${2:*}&#10;FROM `${3:project.dataset.source}`&#10;$0"
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 p-2.5 font-mono-code text-[11px] leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
            <p className="mt-1 text-[10px] text-zinc-500">
              Optional tabstops: <code className="text-zinc-400">{"${1:table}"}</code>,{" "}
              <code className="text-zinc-400">{"${2:col}"}</code>, and{" "}
              <code className="text-zinc-400">$0</code> or{" "}
              <code className="text-zinc-400">{"${cursor}"}</code> for final cursor position.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-4 py-2.5">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={
              !label.trim() || !sqlText.trim() || !triggerCheck.valid || saving
            }
            className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
          >
            <Star className="h-3.5 w-3.5 fill-current" />
            <span>
              {saving
                ? "Saving..."
                : editingId
                  ? "Save Changes"
                  : "Save Favourite"}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
