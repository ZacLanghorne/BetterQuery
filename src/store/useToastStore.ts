import { create } from "zustand";

export type ToastVariant = "info" | "success" | "error";

export interface ToastMessage {
  id: string;
  message: string;
  variant: ToastVariant;
}

interface ToastState {
  toasts: ToastMessage[];
  showToast: (
    message: string,
    variant?: ToastVariant,
    durationMs?: number
  ) => void;
  dismissToast: (id: string) => void;
}

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],

  showToast: (message, variant = "info", durationMs = 2600) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    set((prev) => ({
      toasts: [...prev.toasts.slice(-3), { id, message, variant }],
    }));
    window.setTimeout(() => {
      set((prev) => ({
        toasts: prev.toasts.filter((t) => t.id !== id),
      }));
    }, durationMs);
  },

  dismissToast: (id) =>
    set((prev) => ({
      toasts: prev.toasts.filter((t) => t.id !== id),
    })),
}));
