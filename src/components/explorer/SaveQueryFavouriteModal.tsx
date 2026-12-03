import { Folder, Star, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildFavouriteFolderTree,
  flattenFoldersWithDepth,
} from "../../lib/favourites-tree";
import { normalizeIpcError } from "../../lib/tauri-api";
import { useExplorerStore } from "../../store/useExplorerStore";
import { useToastStore } from "../../store/useToastStore";

export const SAVE_QUERY_FAV_EVENT = "betterquery:save-query-favourite";

export function openSaveQueryFavouriteModal(
  sql: string,
  suggestedName?: string
): void {
  window.dispatchEvent(
    new CustomEvent(SAVE_QUERY_FAV_EVENT, {
      detail: { sql, suggestedName },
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
  const { favourites, favouriteFolders, createQueryFavourite } =
    useExplorerStore();
  const { showToast } = useToastStore();

  const folderOptions = useMemo(() => {
    const { rootFolders } = buildFavouriteFolderTree(
      favouriteFolders,
      favourites
    );
    return flattenFoldersWithDepth(rootFolders);
  }, [favouriteFolders, favourites]);

  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [sqlText, setSqlText] = useState("");
  const [folderId, setFolderId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (
        e as CustomEvent<{ sql: string; suggestedName?: string }>
      ).detail;
      if (!detail || !detail.sql.trim()) {
        showToast("Enter a SQL query first to save as a favourite", "info");
        return;
      }
      setLabel(deriveSuggestedName(detail.sql, detail.suggestedName));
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

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!label.trim() || !sqlText.trim() || saving) return;
    setSaving(true);
    try {
      await createQueryFavourite({
        label: label.trim(),
        sqlText,
        folderId: folderId || null,
      });
      showToast(`Saved "${label.trim()}" to Favourites`, "success");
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
            <span>Save Query to Favourites</span>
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
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Favourite Name
            </label>
            <input
              ref={nameInputRef}
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Daily Revenue Summary"
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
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
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              SQL Query
            </label>
            <textarea
              rows={7}
              value={sqlText}
              onChange={(e) => setSqlText(e.target.value)}
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 p-2.5 font-mono-code text-[11px] leading-relaxed text-zinc-100 focus:border-sky-500 focus:outline-none"
            />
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
            disabled={!label.trim() || !sqlText.trim() || saving}
            className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
          >
            <Star className="h-3.5 w-3.5 fill-current" />
            <span>{saving ? "Saving..." : "Save Favourite"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
