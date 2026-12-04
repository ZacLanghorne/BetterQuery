import {
  CornerDownLeft,
  Folder,
  Plus,
  Search,
  Star,
  TerminalSquare,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { resolveFavouriteDisplay } from "../../lib/favourites-tree";
import { rankFavouriteSnippets } from "../../lib/sql-snippets";
import { useExplorerStore } from "../../store/useExplorerStore";
import { openNewQueryFavouriteModal } from "./SaveQueryFavouriteModal";

export function TemplatePickerModal() {
  const {
    favourites,
    favouriteFolders,
    templatePicker,
    closeTemplatePicker,
  } = useExplorerStore();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!templatePicker.open) return;
    setQuery(templatePicker.initialQuery);
    setActiveIndex(0);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
  }, [templatePicker.initialQuery, templatePicker.open]);

  const ranked = useMemo(
    () => rankFavouriteSnippets(favourites, favouriteFolders, query),
    [favourites, favouriteFolders, query]
  );

  useEffect(() => {
    setActiveIndex((prev) =>
      ranked.length === 0 ? 0 : Math.min(prev, ranked.length - 1)
    );
  }, [ranked.length]);

  useEffect(() => {
    if (!templatePicker.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeTemplatePicker();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closeTemplatePicker, templatePicker.open]);

  if (!templatePicker.open) return null;

  const totalQueryFavs = favourites.filter((f) => f.kind === "query").length;
  const highlighted = ranked[activeIndex] ?? null;

  const chooseSnippet = (sqlText: string) => {
    const replaceWord = templatePicker.replaceWord;
    closeTemplatePicker();
    window.dispatchEvent(
      new CustomEvent("betterquery:insert-snippet", {
        detail: { sql: sqlText, replaceWord },
      })
    );
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(0, ranked.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && ranked.length > 0) {
      e.preventDefault();
      const target = ranked[activeIndex];
      if (target?.fav.sqlText) {
        chooseSnippet(target.fav.sqlText);
      }
    }
  };

  return (
    <div
      onClick={closeTemplatePicker}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-4 pt-20 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-zinc-800 px-3.5 py-2.5">
          <TerminalSquare className="h-4 w-4 text-emerald-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="Type trigger or favourite query name (e.g. ct)..."
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono-code text-[10px] text-zinc-400">
            Ctrl+Alt+Space
          </span>
          <button
            type="button"
            onClick={closeTemplatePicker}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-64 overflow-y-auto divide-y divide-zinc-900/70">
          {ranked.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-xs text-zinc-500">
              <span>
                {totalQueryFavs === 0
                  ? "You have no saved query favourites / templates yet."
                  : `No saved query favourites match "${query.trim()}".`}
              </span>
              <button
                type="button"
                onClick={() => {
                  closeTemplatePicker();
                  openNewQueryFavouriteModal();
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-emerald-300 hover:border-zinc-700 hover:bg-zinc-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Create SQL Template / Query
              </button>
            </div>
          ) : (
            ranked.map(({ fav, folderPath }, idx) => {
              const isSelected = idx === activeIndex;
              const display = resolveFavouriteDisplay(fav);
              return (
                <div
                  key={fav.id}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => fav.sqlText && chooseSnippet(fav.sqlText)}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs ${
                    isSelected ? "bg-sky-500/15" : "hover:bg-zinc-900/60"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {fav.trigger && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 font-mono-code text-[11px] font-medium text-emerald-300">
                            {fav.trigger}
                          </span>
                        )}
                        <span className="truncate font-medium text-zinc-100">
                          {display.primaryName}
                        </span>
                        {folderPath && (
                          <span className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.2 text-[10px] text-indigo-300">
                            <Folder className="h-2.5 w-2.5" />
                            {folderPath}
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono-code text-[11px] text-zinc-500">
                        {display.subtitle}
                      </div>
                    </div>
                  </div>
                  {isSelected && (
                    <span className="shrink-0 text-[10px] text-sky-300">
                      Enter
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>

        {highlighted?.fav.sqlText && (
          <div className="border-t border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5">
            <div className="mb-1 flex items-center justify-between text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
              <span>Preview</span>
              <span className="font-mono-code normal-case text-zinc-500">
                Supports ${"{1:tabstops}"} &amp; $0
              </span>
            </div>
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded border border-zinc-800/80 bg-zinc-950 p-2 font-mono-code text-[11px] leading-relaxed text-zinc-200">
              {highlighted.fav.sqlText}
            </pre>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-900/40 px-3.5 py-1.5 text-[11px] text-zinc-500">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <CornerDownLeft className="h-3 w-3" /> Insert Snippet
            </span>
            <span className="flex items-center gap-1">
              <Search className="h-3 w-3" /> Matches triggers, names, folders &amp; SQL
            </span>
          </div>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
