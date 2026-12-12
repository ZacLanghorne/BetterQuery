import * as monaco from "../../lib/monaco";
import { useCallback, useEffect, useRef, useState } from "react";
import { BIGQUERY_LANGUAGE_ID } from "../../lib/bq-sql-language";
import {
  blockIntersectsLineRange,
  findSqlMarkdownBlocks,
  findTaskCheckboxColumn,
  type SqlMarkdownBlock,
} from "../../lib/sql-markdown-blocks";
import {
  type MarkdownCursorTarget,
  SqlMarkdownRenderer,
} from "./SqlMarkdownRenderer";

const HIDDEN_AREA_SOURCE = "betterquery-sql-markdown";

interface MonacoEditorWithHiddenAreas {
  setHiddenAreas?: (ranges: monaco.IRange[], source?: string) => void;
}

export function setEditorHiddenAreas(
  editor: monaco.editor.IStandaloneCodeEditor | null,
  ranges: monaco.IRange[],
  source: string = HIDDEN_AREA_SOURCE
): void {
  if (!editor) return;
  try {
    (editor as unknown as MonacoEditorWithHiddenAreas).setHiddenAreas?.(
      ranges,
      source
    );
  } catch {
    // ignore if editor is disposing
  }
}

interface OverlayLayout {
  contentLeft: number;
  contentWidth: number;
  height: number;
}

interface ZoneEntry {
  zoneId: string;
  blockId: string;
  afterLineNumber: number;
  heightInPx: number;
  domNode: HTMLDivElement;
  zone: monaco.editor.IViewZone;
}

interface CachedBlockScan {
  uri: string;
  versionId: number;
  blocks: SqlMarkdownBlock[];
}

export interface SqlMarkdownLiveBlocksProps {
  editor: monaco.editor.IStandaloneCodeEditor | null;
  activeTabId: string;
  fontSize: number;
}

function estimateBlockHeight(block: SqlMarkdownBlock, fontSize: number): number {
  const lineCount = Math.max(1, block.markdown.split("\n").length);
  return Math.max(44, Math.round(lineCount * fontSize * 1.45) + 22);
}

function areBlockListsEqual(
  a: SqlMarkdownBlock[],
  b: SqlMarkdownBlock[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].rawBlock !== b[i].rawBlock) {
      return false;
    }
  }
  return true;
}

function selectCollapsedBlocks(
  blocks: SqlMarkdownBlock[],
  selections: readonly monaco.Selection[] | null,
  lineCount: number
): SqlMarkdownBlock[] {
  if (blocks.length === 0 || lineCount <= 0) return [];

  const candidates = blocks.filter((block) => {
    if (!selections || selections.length === 0) return true;
    return !selections.some((sel) =>
      blockIntersectsLineRange(block, sel.startLineNumber, sel.endLineNumber)
    );
  });

  // Monaco requires at least one visible line in the document.
  let hiddenLines = candidates.reduce(
    (sum, b) => sum + (b.endLine - b.startLine + 1),
    0
  );
  while (hiddenLines >= lineCount && candidates.length > 0) {
    const popped = candidates.pop();
    if (popped) {
      hiddenLines -= popped.endLine - popped.startLine + 1;
    }
  }
  return candidates;
}

export function SqlMarkdownLiveBlocks({
  editor,
  activeTabId,
  fontSize,
}: SqlMarkdownLiveBlocksProps) {
  const [collapsedBlocks, setCollapsedBlocks] = useState<SqlMarkdownBlock[]>(
    []
  );
  const [overlayLayout, setOverlayLayout] = useState<OverlayLayout>({
    contentLeft: 0,
    contentWidth: 0,
    height: 0,
  });

  const zonesRef = useRef<Map<string, ZoneEntry>>(new Map());
  const blockElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const topMapRef = useRef<Map<string, number>>(new Map());
  const observersRef = useRef<Map<string, ResizeObserver>>(new Map());
  const scanCacheRef = useRef<CachedBlockScan | null>(null);
  const syncPendingRef = useRef(false);

  const applyTopPosition = useCallback((blockId: string, top: number) => {
    topMapRef.current.set(blockId, top);
    const el = blockElsRef.current.get(blockId);
    if (!el) return;
    if (top < -50000) {
      el.style.visibility = "hidden";
      return;
    }
    el.style.visibility = "visible";
    el.style.transform = `translateY(${Math.round(top)}px)`;
  }, []);

  const clearAllZonesAndHiddenAreas = useCallback(() => {
    if (!editor) return;
    if (zonesRef.current.size > 0) {
      const ids = Array.from(zonesRef.current.values()).map((z) => z.zoneId);
      try {
        editor.changeViewZones((accessor) => {
          for (const id of ids) {
            accessor.removeZone(id);
          }
        });
      } catch {
        // ignore during dispose
      }
      zonesRef.current.clear();
    }
    setEditorHiddenAreas(editor, [], HIDDEN_AREA_SOURCE);
    topMapRef.current.clear();
  }, [editor]);

  const getCachedBlocks = useCallback(
    (model: monaco.editor.ITextModel): SqlMarkdownBlock[] => {
      const uri = model.uri.toString();
      const versionId = model.getVersionId();
      const cached = scanCacheRef.current;
      if (cached && cached.uri === uri && cached.versionId === versionId) {
        return cached.blocks;
      }
      const blocks = findSqlMarkdownBlocks(model.getValue());
      scanCacheRef.current = { uri, versionId, blocks };
      return blocks;
    },
    []
  );

  const syncFromEditor = useCallback(() => {
    if (!editor) {
      setCollapsedBlocks((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const info = editor.getLayoutInfo();
    const nextWidth = Math.max(
      0,
      info.contentWidth - info.verticalScrollbarWidth
    );
    setOverlayLayout((prev) =>
      prev.contentLeft === info.contentLeft &&
      prev.contentWidth === nextWidth &&
      prev.height === info.height
        ? prev
        : {
            contentLeft: info.contentLeft,
            contentWidth: nextWidth,
            height: info.height,
          }
    );

    const model = editor.getModel();
    if (!model || model.getLanguageId() !== BIGQUERY_LANGUAGE_ID) {
      clearAllZonesAndHiddenAreas();
      setCollapsedBlocks((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const blocks = getCachedBlocks(model);
    if (blocks.length === 0) {
      if (zonesRef.current.size > 0) {
        clearAllZonesAndHiddenAreas();
      } else {
        setEditorHiddenAreas(editor, [], HIDDEN_AREA_SOURCE);
      }
      setCollapsedBlocks((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const collapsed = selectCollapsedBlocks(
      blocks,
      editor.getSelections(),
      model.getLineCount()
    );

    const hiddenRanges = collapsed.map(
      (b) => new monaco.Range(b.startLine, 1, b.endLine, 1)
    );
    setEditorHiddenAreas(editor, hiddenRanges, HIDDEN_AREA_SOURCE);

    const nextById = new Map(collapsed.map((b) => [b.id, b]));
    const currentZones = zonesRef.current;

    let needsZoneUpdate = currentZones.size !== nextById.size;
    if (!needsZoneUpdate) {
      for (const [id, block] of nextById) {
        const existing = currentZones.get(id);
        const targetAfterLine = Math.max(0, block.startLine - 1);
        if (!existing || existing.afterLineNumber !== targetAfterLine) {
          needsZoneUpdate = true;
          break;
        }
      }
    }

    if (needsZoneUpdate) {
      try {
        editor.changeViewZones((accessor) => {
          for (const [id, entry] of currentZones) {
            if (!nextById.has(id)) {
              accessor.removeZone(entry.zoneId);
              currentZones.delete(id);
              topMapRef.current.delete(id);
            }
          }

          for (const [id, block] of nextById) {
            const targetAfterLine = Math.max(0, block.startLine - 1);
            const existing = currentZones.get(id);
            if (existing) {
              if (existing.afterLineNumber !== targetAfterLine) {
                existing.afterLineNumber = targetAfterLine;
                existing.zone.afterLineNumber = targetAfterLine;
                accessor.layoutZone(existing.zoneId);
              }
            } else {
              const spacer = document.createElement("div");
              const elHeight = blockElsRef.current.get(id)?.offsetHeight;
              const initialHeight =
                elHeight && elHeight > 12
                  ? elHeight
                  : estimateBlockHeight(block, fontSize);
              const zone: monaco.editor.IViewZone = {
                afterLineNumber: targetAfterLine,
                showInHiddenAreas: true,
                suppressMouseDown: false,
                heightInPx: initialHeight,
                domNode: spacer,
                onDomNodeTop: (top) => applyTopPosition(id, top),
              };
              const zoneId = accessor.addZone(zone);
              currentZones.set(id, {
                zoneId,
                blockId: id,
                afterLineNumber: targetAfterLine,
                heightInPx: initialHeight,
                domNode: spacer,
                zone,
              });
            }
          }
        });
      } catch {
        // ignore if editor is disposing
      }
    }

    setCollapsedBlocks((prev) =>
      areBlockListsEqual(prev, collapsed) ? prev : collapsed
    );
  }, [
    editor,
    fontSize,
    getCachedBlocks,
    applyTopPosition,
    clearAllZonesAndHiddenAreas,
  ]);

  const scheduleSync = useCallback(() => {
    if (syncPendingRef.current) return;
    syncPendingRef.current = true;
    queueMicrotask(() => {
      syncPendingRef.current = false;
      syncFromEditor();
    });
  }, [syncFromEditor]);

  useEffect(() => {
    if (!editor) return;
    syncFromEditor();

    const subs = [
      editor.onDidChangeModel(() => scheduleSync()),
      editor.onDidChangeModelContent(() => scheduleSync()),
      editor.onDidChangeCursorSelection(() => scheduleSync()),
      editor.onDidLayoutChange(() => {
        const info = editor.getLayoutInfo();
        const nextWidth = Math.max(
          0,
          info.contentWidth - info.verticalScrollbarWidth
        );
        setOverlayLayout((prev) =>
          prev.contentLeft === info.contentLeft &&
          prev.contentWidth === nextWidth &&
          prev.height === info.height
            ? prev
            : {
                contentLeft: info.contentLeft,
                contentWidth: nextWidth,
                height: info.height,
              }
        );
      }),
    ];

    return () => {
      for (const sub of subs) sub.dispose();
      clearAllZonesAndHiddenAreas();
    };
  }, [
    editor,
    activeTabId,
    syncFromEditor,
    scheduleSync,
    clearAllZonesAndHiddenAreas,
  ]);

  // Keep ResizeObservers attached to active collapsed block wrappers
  useEffect(() => {
    if (!editor) return;

    const activeIds = new Set(collapsedBlocks.map((b) => b.id));
    for (const [id, obs] of observersRef.current) {
      if (!activeIds.has(id)) {
        obs.disconnect();
        observersRef.current.delete(id);
      }
    }

    for (const block of collapsedBlocks) {
      const el = blockElsRef.current.get(block.id);
      if (!el) continue;

      const storedTop = topMapRef.current.get(block.id);
      if (typeof storedTop === "number") {
        applyTopPosition(block.id, storedTop);
      }

      if (!observersRef.current.has(block.id)) {
        const updateHeight = (measuredHeight: number) => {
          const entry = zonesRef.current.get(block.id);
          if (!entry) return;
          const rounded = Math.ceil(measuredHeight) + 6;
          if (Math.abs(rounded - entry.heightInPx) < 1) return;
          entry.heightInPx = rounded;
          entry.zone.heightInPx = rounded;
          try {
            editor.changeViewZones((accessor) => {
              accessor.layoutZone(entry.zoneId);
            });
          } catch {
            // ignore
          }
        };

        const observer = new ResizeObserver((entries) => {
          for (const item of entries) {
            const h =
              item.borderBoxSize?.[0]?.blockSize ?? item.contentRect.height;
            if (h > 0) {
              updateHeight(h);
            }
          }
        });
        observer.observe(el);
        observersRef.current.set(block.id, observer);
        if (el.offsetHeight > 0) {
          updateHeight(el.offsetHeight);
        }
      }
    }
  }, [editor, collapsedBlocks, applyTopPosition]);

  useEffect(() => {
    const observers = observersRef.current;
    return () => {
      for (const obs of observers.values()) {
        obs.disconnect();
      }
      observers.clear();
    };
  }, []);

  const handleEditBlock = useCallback(
    (block: SqlMarkdownBlock, target?: MarkdownCursorTarget) => {
      if (!editor) return;
      const model = editor.getModel();
      if (!model) return;
      const lineCount = model.getLineCount();

      let targetPos: monaco.IPosition;
      if (target) {
        const mappedLine =
          block.markdownLineNumbers[target.lineIndex] ?? block.contentStartLine;
        const lineNumber = Math.max(1, Math.min(lineCount, mappedLine));
        const baseOffset =
          block.markdownLineColumnOffsets[target.lineIndex] ?? 0;
        const maxCol = Math.max(1, model.getLineMaxColumn(lineNumber));
        const column = Math.max(
          1,
          Math.min(maxCol, baseOffset + target.col + 1)
        );
        targetPos = { lineNumber, column };
      } else {
        const lineNumber = Math.max(
          1,
          Math.min(lineCount, block.contentStartLine)
        );
        const column = Math.max(1, model.getLineMaxColumn(lineNumber));
        targetPos = { lineNumber, column };
      }

      editor.setPosition(targetPos);
      editor.focus();
      queueMicrotask(() => {
        editor.revealPositionInCenterIfOutsideViewport(targetPos);
        editor.focus();
      });
    },
    [editor]
  );

  const handleToggleTask = useCallback(
    (block: SqlMarkdownBlock, lineIndex: number, nextChecked: boolean) => {
      if (!editor) return;
      const model = editor.getModel();
      if (!model) return;
      const modelLine = block.markdownLineNumbers[lineIndex];
      if (!modelLine || modelLine < 1 || modelLine > model.getLineCount()) {
        return;
      }
      const lineText = model.getLineContent(modelLine);
      const baseOffset = block.markdownLineColumnOffsets[lineIndex] ?? 0;
      const bracketCol = findTaskCheckboxColumn(lineText, baseOffset);
      if (bracketCol === null) return;
      const range = new monaco.Range(
        modelLine,
        bracketCol,
        modelLine,
        bracketCol + 1
      );
      editor.pushUndoStop();
      editor.executeEdits("betterquery-md-checkbox", [
        {
          range,
          text: nextChecked ? "x" : " ",
          forceMoveMarkers: true,
        },
      ]);
      editor.pushUndoStop();
    },
    [editor]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (!editor) return;
      if (e.deltaX !== 0) {
        const scrollable = (e.target as HTMLElement | null)?.closest(
          "pre, .overflow-x-auto"
        );
        if (scrollable && scrollable.scrollWidth > scrollable.clientWidth) {
          return;
        }
      }
      if (e.deltaY !== 0) {
        editor.setScrollTop(editor.getScrollTop() + e.deltaY);
      }
      if (e.deltaX !== 0) {
        editor.setScrollLeft(editor.getScrollLeft() + e.deltaX);
      }
    },
    [editor]
  );

  if (
    !editor ||
    collapsedBlocks.length === 0 ||
    overlayLayout.contentWidth <= 0
  ) {
    return null;
  }

  return (
    <div
      style={{
        left: `${overlayLayout.contentLeft}px`,
        width: `${overlayLayout.contentWidth}px`,
        height: `${overlayLayout.height}px`,
      }}
      className="pointer-events-none absolute top-0 z-[5] overflow-hidden"
    >
      {collapsedBlocks.map((block) => {
        const lineRangeLabel =
          block.startLine === block.endLine
            ? `L${block.startLine}`
            : `L${block.startLine}–${block.endLine}`;
        const storedTop = topMapRef.current.get(block.id);
        const hiddenInitially =
          storedTop === undefined || storedTop < -50000;
        const paddingLeftPx = Math.max(
          0,
          block.indentCols * Math.round(fontSize * 0.58)
        );

        return (
          <div
            key={block.id}
            ref={(el) => {
              if (el) {
                blockElsRef.current.set(block.id, el);
              } else {
                blockElsRef.current.delete(block.id);
              }
            }}
            onWheel={handleWheel}
            style={{
              transform: `translateY(${Math.round(storedTop ?? 0)}px)`,
              visibility: hiddenInitially ? "hidden" : "visible",
              paddingLeft: `${paddingLeftPx}px`,
            }}
            className="pointer-events-auto absolute top-0 right-3 left-0 py-0.5"
          >
            <SqlMarkdownRenderer
              markdown={block.markdown}
              fontSize={fontSize}
              lineRangeLabel={lineRangeLabel}
              onEdit={(target) => handleEditBlock(block, target)}
              onToggleTask={(lineIdx, nextChecked) =>
                handleToggleTask(block, lineIdx, nextChecked)
              }
            />
          </div>
        );
      })}
    </div>
  );
}
