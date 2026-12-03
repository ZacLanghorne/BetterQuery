import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useToastStore } from "../../store/useToastStore";

export function ToastHost() {
  const { toasts, dismissToast } = useToastStore();

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[70] flex max-w-sm flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`pointer-events-auto flex items-center gap-2 rounded-lg border px-3 py-2 text-xs shadow-2xl ${
            toast.variant === "error"
              ? "border-rose-500/40 bg-zinc-950 text-rose-300"
              : toast.variant === "success"
                ? "border-emerald-500/40 bg-zinc-950 text-emerald-300"
                : "border-zinc-700 bg-zinc-950 text-zinc-200"
          }`}
        >
          {toast.variant === "error" ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          ) : toast.variant === "success" ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          ) : (
            <Info className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          )}
          <span className="min-w-0 flex-1 truncate">{toast.message}</span>
          <button
            type="button"
            onClick={() => dismissToast(toast.id)}
            className="rounded p-0.5 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
