import { useEffect } from "react";
import { useEdaStore } from "../../store/useEdaStore";
import { EdaColumnDrilldown } from "./EdaColumnDrilldown";
import { EdaFilterBar } from "./EdaFilterBar";
import { EdaGroupByView } from "./EdaGroupByView";
import { EdaOverviewView } from "./EdaOverviewView";
import { EdaPreviewView } from "./EdaPreviewView";
import { EdaTopBar } from "./EdaTopBar";

export function EdaWorkspace() {
  const activeTab = useEdaStore((s) => s.activeTab);
  const drilldownColumnPath = useEdaStore((s) => s.drilldownColumnPath);
  const close = useEdaStore((s) => s.close);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (drilldownColumnPath) return; // Slide-over handles its own Escape
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLSelectElement ||
        active instanceof HTMLTextAreaElement
      ) {
        return;
      }
      void close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drilldownColumnPath, close]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-zinc-950">
      <EdaTopBar />
      <EdaFilterBar />
      {activeTab === "overview" ? (
        <EdaOverviewView />
      ) : activeTab === "group_by" ? (
        <EdaGroupByView />
      ) : (
        <EdaPreviewView />
      )}
      <EdaColumnDrilldown />
    </div>
  );
}
