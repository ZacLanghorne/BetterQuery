import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
  variant?: "app" | "panel";
  title?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: "",
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || String(error) || "Unexpected render error",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("BetterQuery ErrorBoundary caught:", error, info);
  }

  private handleCopy = () => {
    void navigator.clipboard?.writeText(this.state.message).catch(() => {});
  };

  private handleReset = () => {
    if (this.props.variant === "app") {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, message: "" });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const heading =
      this.props.title ??
      (this.props.variant === "app"
        ? "BetterQuery ran into an unexpected error"
        : "This panel failed to render");

    if (this.props.variant === "panel") {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-zinc-950 p-4 text-center text-xs text-zinc-300">
          <div className="font-semibold text-rose-300">{heading}</div>
          <div className="max-w-md rounded border border-zinc-800 bg-zinc-900/70 px-3 py-2 font-mono-code text-[11px] text-zinc-400 select-text">
            {this.state.message}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={this.handleCopy}
              className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
            >
              Copy Error
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="rounded bg-sky-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
            >
              Retry
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-zinc-950 p-6 text-center text-zinc-100">
        <div className="max-w-lg space-y-2">
          <h1 className="text-base font-semibold text-rose-300">{heading}</h1>
          <p className="text-xs text-zinc-400">
            Your workspace tabs and SQLite metadata are safely preserved on disk.
          </p>
        </div>
        <pre className="max-h-48 w-full max-w-lg overflow-auto rounded-lg border border-zinc-800 bg-zinc-900 p-3 text-left font-mono-code text-[11px] text-zinc-300 select-text">
          {this.state.message}
        </pre>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={this.handleCopy}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            Copy Error
          </button>
          <button
            type="button"
            onClick={this.handleReset}
            className="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            Reload BetterQuery
          </button>
        </div>
      </div>
    );
  }
}
