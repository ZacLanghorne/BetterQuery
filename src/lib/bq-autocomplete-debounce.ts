export const AUTOCOMPLETE_DEBOUNCE_MIN_MS = 0;
export const AUTOCOMPLETE_DEBOUNCE_MAX_MS = 2000;
export const MONACO_DEFAULT_QUICK_SUGGESTIONS_DELAY_MS = 10;

export interface CompletionCancellationToken {
  isCancellationRequested: boolean;
  onCancellationRequested: (listener: () => void) => { dispose(): void };
}

export function clampAutocompleteDebounceMs(
  value: number | null | undefined
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return AUTOCOMPLETE_DEBOUNCE_MIN_MS;
  }
  return Math.max(
    AUTOCOMPLETE_DEBOUNCE_MIN_MS,
    Math.min(AUTOCOMPLETE_DEBOUNCE_MAX_MS, Math.round(value))
  );
}

export function resolveQuickSuggestionsDelayMs(
  debounceMs: number | null | undefined
): number {
  const clamped = clampAutocompleteDebounceMs(debounceMs);
  return clamped > 0 ? clamped : MONACO_DEFAULT_QUICK_SUGGESTIONS_DELAY_MS;
}

export function waitForAutocompleteDebounce(
  delayMs: number,
  token?: CompletionCancellationToken
): Promise<boolean> {
  if (token?.isCancellationRequested) {
    return Promise.resolve(false);
  }
  const clamped = clampAutocompleteDebounceMs(delayMs);
  if (clamped <= 0) {
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let cancelDisposable: { dispose(): void } | undefined;

    const finish = (proceed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cancelDisposable?.dispose();
      resolve(proceed);
    };

    const timer = setTimeout(() => finish(true), clamped);
    cancelDisposable = token?.onCancellationRequested(() => finish(false));
  });
}
