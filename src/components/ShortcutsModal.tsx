import { Keyboard, X } from "lucide-react";

interface ShortcutsModalProps {
  openModal: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: {
  title: string;
  items: { keys: string; description: string }[];
}[] = [
  {
    title: "Query Execution",
    items: [
      {
        keys: "Ctrl + Enter",
        description: "Run highlighted selection or statement under cursor",
      },
      {
        keys: "Ctrl + Shift + Enter",
        description: "Run entire script in active tab",
      },
      {
        keys: "Ctrl + Shift + D",
        description: "Trigger BigQuery dry-run byte & cost check",
      },
      {
        keys: "Ctrl + Shift + F",
        description: "Format BigQuery Standard SQL",
      },
      {
        keys: "Ctrl + Shift + M",
        description: "Insert or wrap selection in Markdown note (/*md ... */)",
      },
      {
        keys: "Alt + M",
        description: "Toggle SQL Markdown rendering (Rendered / Raw)",
      },
      {
        keys: "Ctrl + Alt + Space",
        description: "Insert favourite SQL template / snippet at cursor",
      },
      {
        keys: "Ctrl + Click",
        description: "Inspect table, view, or routine under cursor",
      },
      {
        keys: "Ctrl + = / -",
        description: "Increase or decrease SQL editor font size (or Ctrl + Scroll)",
      },
      {
        keys: "Ctrl + 0",
        description: "Reset SQL editor font size to default (13.5px)",
      },
    ],
  },
  {
    title: "Tabs & Navigation",
    items: [
      { keys: "Ctrl + T", description: "Open a new query tab" },
      { keys: "Ctrl + W", description: "Close the active tab" },
      { keys: "Middle Click Tab", description: "Close editor or result tab" },
      { keys: "Ctrl + \\", description: "Split editor right / toggle split view" },
      { keys: "Ctrl + Tab", description: "Switch to next tab" },
      { keys: "Ctrl + Shift + Tab", description: "Switch to previous tab" },
    ],
  },
  {
    title: "Files & Workspace",
    items: [
      { keys: "Ctrl + S", description: "Save active script to disk" },
      { keys: "Ctrl + Shift + S", description: "Save active script as..." },
      { keys: "Ctrl + O", description: "Open a local SQL file" },
      { keys: "Ctrl + Shift + O", description: "Open a local workspace folder" },
      { keys: "Ctrl + Shift + E", description: "Switch sidebar to local Files" },
    ],
  },
  {
    title: "Explorer & Search",
    items: [
      {
        keys: "Ctrl + K",
        description: "Open cross-project fuzzy quick search",
      },
      {
        keys: "Ctrl + B",
        description: "Toggle left sidebar",
      },
      { keys: "Ctrl + ,", description: "Open Workspace Settings" },
      { keys: "Ctrl + /", description: "Show Keyboard Shortcuts" },
    ],
  },
  {
    title: "Results Grid",
    items: [
      { keys: "Shift + Arrow Keys", description: "Extend cell selection" },
      {
        keys: "Ctrl + Shift + Arrow Keys",
        description: "Select to end of row or column",
      },
      { keys: "Ctrl + A", description: "Select entire result set" },
      { keys: "Ctrl + C", description: "Copy selected cells (values only)" },
      {
        keys: "Ctrl + Shift + C",
        description: "Copy selected cells with headers",
      },
      { keys: "Tab", description: "Toggle Record View for selected row(s)" },
    ],
  },
  {
    title: "GitHub Copilot",
    items: [
      { keys: "Ctrl + Shift + I", description: "Toggle Copilot Chat drawer" },
      { keys: "Tab", description: "Accept inline ghost-text suggestion" },
      { keys: "Ctrl + Right", description: "Accept next word of inline suggestion" },
      { keys: "Alt + \\", description: "Trigger inline suggestion manually" },
      { keys: "Esc", description: "Dismiss suggestion or close diff preview" },
    ],
  },
];

export function ShortcutsModal({ openModal, onClose }: ShortcutsModalProps) {
  if (!openModal) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5 text-xs">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
                {group.title}
              </h3>
              <div className="divide-y divide-zinc-900 rounded-lg border border-zinc-800 bg-zinc-900/40">
                {group.items.map((item) => (
                  <div
                    key={item.keys}
                    className="flex items-center justify-between gap-4 px-3 py-2"
                  >
                    <span className="text-zinc-300">{item.description}</span>
                    <kbd className="shrink-0 rounded border border-zinc-700 bg-zinc-950 px-2 py-0.5 font-mono-code text-[11px] text-zinc-200">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
