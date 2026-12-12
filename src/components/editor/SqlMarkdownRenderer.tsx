import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  Flame,
  Info,
  Lightbulb,
  MessageSquareWarning,
  Pencil,
} from "lucide-react";
import { Fragment, memo, useMemo, useRef } from "react";
import {
  type MarkdownBlockNode,
  type MarkdownCalloutVariant,
  type MarkdownInlineNode,
  parseMarkdownBlocks,
} from "../../lib/copilot-markdown";

export interface MarkdownCursorTarget {
  lineIndex: number;
  col: number;
}

export interface SqlMarkdownRendererProps {
  markdown: string;
  fontSize: number;
  lineRangeLabel: string;
  onEdit: (target?: MarkdownCursorTarget) => void;
  onToggleTask?: (lineIndex: number, nextChecked: boolean) => void;
}

async function openExternalSafe(href: string): Promise<void> {
  try {
    await openUrl(href);
  } catch {
    window.open(href, "_blank", "noopener,noreferrer");
  }
}

function calloutAppearance(variant: MarkdownCalloutVariant): {
  label: string;
  containerClass: string;
  titleClass: string;
  Icon: typeof Info;
} {
  switch (variant) {
    case "tip":
      return {
        label: "Tip",
        containerClass: "border-emerald-500/35 bg-emerald-500/10",
        titleClass: "text-emerald-300",
        Icon: Lightbulb,
      };
    case "important":
      return {
        label: "Important",
        containerClass: "border-violet-500/35 bg-violet-500/10",
        titleClass: "text-violet-300",
        Icon: MessageSquareWarning,
      };
    case "warning":
      return {
        label: "Warning",
        containerClass: "border-amber-500/40 bg-amber-500/10",
        titleClass: "text-amber-300",
        Icon: AlertTriangle,
      };
    case "caution":
      return {
        label: "Caution",
        containerClass: "border-rose-500/40 bg-rose-500/10",
        titleClass: "text-rose-300",
        Icon: Flame,
      };
    case "note":
    default:
      return {
        label: "Note",
        containerClass: "border-sky-500/35 bg-sky-500/10",
        titleClass: "text-sky-300",
        Icon: Info,
      };
  }
}

interface CaretHit {
  node: Node;
  offset: number;
}

function getCaretFromPoint(clientX: number, clientY: number): CaretHit | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }
  if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      return { node: pos.offsetNode, offset: pos.offset };
    }
  }
  return null;
}

function readMdAttrs(el: HTMLElement): {
  lineIndex: number;
  colStart: number;
  colEnd: number;
} | null {
  const rawLine = el.getAttribute("data-md-line");
  const rawCol = el.getAttribute("data-md-col");
  if (rawLine === null || rawCol === null) return null;
  const lineIndex = Number.parseInt(rawLine, 10);
  const colStart = Number.parseInt(rawCol, 10);
  if (!Number.isFinite(lineIndex) || !Number.isFinite(colStart)) return null;
  const rawEnd = el.getAttribute("data-md-col-end");
  const parsedEnd = rawEnd !== null ? Number.parseInt(rawEnd, 10) : colStart;
  const colEnd = Number.isFinite(parsedEnd) ? parsedEnd : colStart;
  return { lineIndex, colStart, colEnd };
}

function resolveClickTargetFromDom(
  clientX: number,
  clientY: number,
  eventTarget: EventTarget | null,
  containerEl: HTMLElement | null
): MarkdownCursorTarget | null {
  if (!containerEl) return null;

  // 1. Exact character hit via caretRangeFromPoint when clicking on rendered text
  const caret = getCaretFromPoint(clientX, clientY);
  if (caret && containerEl.contains(caret.node)) {
    const hostEl =
      caret.node.nodeType === Node.TEXT_NODE
        ? caret.node.parentElement
        : (caret.node as HTMLElement | null);
    const mdEl = hostEl?.closest<HTMLElement>("[data-md-line][data-md-col]");
    if (
      mdEl &&
      containerEl.contains(mdEl) &&
      !mdEl.closest("[data-md-ignore='true']") &&
      caret.node.nodeType === Node.TEXT_NODE
    ) {
      const attrs = readMdAttrs(mdEl);
      if (attrs) {
        return {
          lineIndex: attrs.lineIndex,
          col: attrs.colStart + Math.max(0, caret.offset),
        };
      }
    }
  }

  // 2. Fallback to the closest line/cell container (e.g. empty table cell or padding)
  const targetEl =
    eventTarget instanceof HTMLElement ? eventTarget : null;
  const closestMd = targetEl?.closest<HTMLElement>("[data-md-line][data-md-col]");
  if (
    closestMd &&
    containerEl.contains(closestMd) &&
    !closestMd.closest("[data-md-ignore='true']")
  ) {
    const attrs = readMdAttrs(closestMd);
    if (attrs) {
      const rect = closestMd.getBoundingClientRect();
      const nearStart = clientX <= rect.left + 12;
      return {
        lineIndex: attrs.lineIndex,
        col: nearStart ? attrs.colStart : attrs.colEnd,
      };
    }
  }

  // 3. Card padding / inter-block gap: find vertically nearest [data-md-line] element
  const candidates = containerEl.querySelectorAll<HTMLElement>(
    "[data-md-line][data-md-col]"
  );
  let bestEl: HTMLElement | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const el of candidates) {
    if (el.closest("[data-md-ignore='true']")) continue;
    const rect = el.getBoundingClientRect();
    const dist =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
    if (dist < bestDist) {
      bestDist = dist;
      bestEl = el;
      if (dist === 0) break;
    }
  }
  if (bestEl) {
    const attrs = readMdAttrs(bestEl);
    if (attrs) {
      const rect = bestEl.getBoundingClientRect();
      return {
        lineIndex: attrs.lineIndex,
        col: clientX <= rect.left + 12 ? attrs.colStart : attrs.colEnd,
      };
    }
  }

  return null;
}

function renderInlineNodes(
  nodes: MarkdownInlineNode[],
  keyPrefix: string,
  lineIndex: number,
  colStart: number
): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    const nodeCol = colStart + node.sourceOffset;
    switch (node.kind) {
      case "text":
        return (
          <span key={key} data-md-line={lineIndex} data-md-col={nodeCol}>
            {node.text}
          </span>
        );
      case "code":
        return (
          <code
            key={key}
            data-md-line={lineIndex}
            data-md-col={nodeCol}
            className="rounded border border-zinc-800/80 bg-zinc-900/90 px-1 py-0.2 font-mono-code text-[0.9em] text-sky-300"
          >
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={key} className="font-semibold text-zinc-100">
            {renderInlineNodes(node.children, key, lineIndex, colStart)}
          </strong>
        );
      case "em":
        return (
          <em key={key} className="italic text-zinc-200">
            {renderInlineNodes(node.children, key, lineIndex, colStart)}
          </em>
        );
      case "del":
        return (
          <del key={key} className="line-through text-zinc-500">
            {renderInlineNodes(node.children, key, lineIndex, colStart)}
          </del>
        );
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            data-md-line={lineIndex}
            data-md-col={nodeCol}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void openExternalSafe(node.href);
            }}
            title={node.href}
            className="text-sky-400 underline decoration-sky-500/50 underline-offset-2 hover:text-sky-300"
          >
            {node.label}
          </a>
        );
    }
  });
}

function renderBlockNode(
  block: MarkdownBlockNode,
  key: string,
  baseFontPx: number,
  onToggleTask?: (lineIndex: number, nextChecked: boolean) => void
): React.ReactNode {
  switch (block.kind) {
    case "heading": {
      const sizeMap: Record<1 | 2 | 3 | 4 | 5 | 6, number> = {
        1: Math.round(baseFontPx * 1.38),
        2: Math.round(baseFontPx * 1.2),
        3: Math.round(baseFontPx * 1.08),
        4: baseFontPx,
        5: Math.max(11, baseFontPx - 1),
        6: Math.max(11, baseFontPx - 1),
      };
      const weightClass =
        block.level <= 2
          ? "font-semibold tracking-tight text-zinc-100"
          : "font-semibold text-zinc-200";
      return (
        <div
          key={key}
          data-md-line={block.lineIndex}
          data-md-col={block.colStart}
          data-md-col-end={block.colEnd}
          style={{ fontSize: `${sizeMap[block.level]}px`, lineHeight: 1.35 }}
          className={weightClass}
        >
          {renderInlineNodes(
            block.children,
            key,
            block.lineIndex,
            block.colStart
          )}
        </div>
      );
    }
    case "paragraph":
      return (
        <p key={key} className="leading-relaxed text-zinc-200">
          {block.lines.map((lineSpan, lineIdx) => (
            <Fragment key={`${key}-l-${lineIdx}`}>
              {lineIdx > 0 && <br />}
              <span
                data-md-line={lineSpan.lineIndex}
                data-md-col={lineSpan.colStart}
                data-md-col-end={lineSpan.colEnd}
              >
                {renderInlineNodes(
                  lineSpan.nodes,
                  `${key}-l-${lineIdx}`,
                  lineSpan.lineIndex,
                  lineSpan.colStart
                )}
              </span>
            </Fragment>
          ))}
        </p>
      );
    case "ul":
      return (
        <ul key={key} className="list-disc space-y-0.5 pl-5 text-zinc-200">
          {block.items.map((item, idx) => (
            <li
              key={`${key}-li-${idx}`}
              data-md-line={item.lineIndex}
              data-md-col={item.colStart}
              data-md-col-end={item.colEnd}
            >
              {renderInlineNodes(
                item.nodes,
                `${key}-li-${idx}`,
                item.lineIndex,
                item.colStart
              )}
            </li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol
          key={key}
          start={block.start}
          className="list-decimal space-y-0.5 pl-5 text-zinc-200"
        >
          {block.items.map((item, idx) => (
            <li
              key={`${key}-oi-${idx}`}
              data-md-line={item.lineIndex}
              data-md-col={item.colStart}
              data-md-col-end={item.colEnd}
            >
              {renderInlineNodes(
                item.nodes,
                `${key}-oi-${idx}`,
                item.lineIndex,
                item.colStart
              )}
            </li>
          ))}
        </ol>
      );
    case "task_list":
      return (
        <ul key={key} className="space-y-1 pl-0.5 text-zinc-200">
          {block.items.map((item, idx) => (
            <li key={`${key}-tl-${idx}`} className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={item.checked}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onChange={() => onToggleTask?.(item.lineIndex, !item.checked)}
                className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-zinc-600 accent-sky-500"
              />
              <span
                data-md-line={item.lineIndex}
                data-md-col={item.colStart}
                data-md-col-end={item.colEnd}
                className={
                  item.checked ? "text-zinc-400 line-through" : "text-zinc-200"
                }
              >
                {renderInlineNodes(
                  item.children,
                  `${key}-tl-${idx}`,
                  item.lineIndex,
                  item.colStart
                )}
              </span>
            </li>
          ))}
        </ul>
      );
    case "code_block":
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded border border-zinc-800 bg-zinc-950/90 px-3 py-2 font-mono-code text-[0.9em] leading-snug text-zinc-200"
        >
          <code>
            {block.lines.map((codeLine, idx) => (
              <div
                key={`${key}-cl-${idx}`}
                data-md-line={codeLine.lineIndex}
                data-md-col={codeLine.colStart}
                data-md-col-end={codeLine.colStart + codeLine.text.length}
                className="min-h-[1.25em]"
              >
                {codeLine.text || "\n"}
              </div>
            ))}
          </code>
        </pre>
      );
    case "blockquote":
      return (
        <blockquote
          key={key}
          className="space-y-1 border-l-2 border-zinc-700 pl-3 text-zinc-400"
        >
          {block.blocks.map((inner, idx) =>
            renderBlockNode(inner, `${key}-bq-${idx}`, baseFontPx, onToggleTask)
          )}
        </blockquote>
      );
    case "callout": {
      const style = calloutAppearance(block.variant);
      const Icon = style.Icon;
      return (
        <div
          key={key}
          className={`space-y-1 rounded-md border px-3 py-2 ${style.containerClass}`}
        >
          <div
            className={`flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide ${style.titleClass}`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span>{style.label}</span>
          </div>
          <div className="space-y-1 text-zinc-200">
            {block.blocks.map((inner, idx) =>
              renderBlockNode(
                inner,
                `${key}-co-${idx}`,
                baseFontPx,
                onToggleTask
              )
            )}
          </div>
        </div>
      );
    }
    case "hr":
      return (
        <hr
          key={key}
          data-md-line={block.lineIndex}
          data-md-col={0}
          data-md-col-end={3}
          className="my-1 border-zinc-800"
        />
      );
    case "table":
      return (
        <div
          key={key}
          className="overflow-x-auto rounded-md border border-zinc-800"
        >
          <table className="w-full border-collapse text-left text-[0.92em]">
            <thead className="bg-zinc-900/90 text-zinc-200">
              <tr>
                {block.headers.map((h, idx) => (
                  <th
                    key={`${key}-th-${idx}`}
                    data-md-line={h.lineIndex}
                    data-md-col={h.colStart}
                    data-md-col-end={h.colEnd}
                    className="border-b border-zinc-800 px-2.5 py-1.5 font-semibold"
                  >
                    {renderInlineNodes(
                      h.nodes,
                      `${key}-th-${idx}`,
                      h.lineIndex,
                      h.colStart
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {block.rows.map((row, rIdx) => (
                <tr key={`${key}-tr-${rIdx}`} className="hover:bg-zinc-900/40">
                  {row.map((cell, cIdx) => (
                    <td
                      key={`${key}-td-${rIdx}-${cIdx}`}
                      data-md-line={cell.lineIndex}
                      data-md-col={cell.colStart}
                      data-md-col-end={cell.colEnd}
                      className="px-2.5 py-1.5 text-zinc-300"
                    >
                      {cell.nodes.length > 0 ? (
                        renderInlineNodes(
                          cell.nodes,
                          `${key}-td-${rIdx}-${cIdx}`,
                          cell.lineIndex,
                          cell.colStart
                        )
                      ) : (
                        <span className="inline-block min-w-[1ch]">&nbsp;</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

export const SqlMarkdownRenderer = memo(function SqlMarkdownRenderer({
  markdown,
  fontSize,
  lineRangeLabel,
  onEdit,
  onToggleTask,
}: SqlMarkdownRendererProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);
  const baseFontPx = Math.max(11, Math.min(18, Math.round(fontSize * 0.96)));

  return (
    <div
      ref={cardRef}
      role="region"
      aria-label={`Markdown note ${lineRangeLabel}`}
      onClick={(e) => {
        const selection = window.getSelection();
        if (selection && selection.toString().length > 0) {
          return;
        }
        const target = resolveClickTargetFromDom(
          e.clientX,
          e.clientY,
          e.target,
          cardRef.current
        );
        onEdit(target ?? undefined);
      }}
      style={{ fontSize: `${baseFontPx}px` }}
      className="group relative max-w-4xl cursor-text select-text rounded-md border border-zinc-800/90 bg-zinc-900/55 px-3.5 py-2.5 shadow-2xs transition-colors hover:border-zinc-700/90"
    >
      <div
        data-md-ignore="true"
        className="pointer-events-none absolute top-1.5 right-2 z-10 flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950/90 px-1.5 py-0.5 text-[10px] text-zinc-400 opacity-0 shadow-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100"
      >
        <span className="font-mono-code text-zinc-500">{lineRangeLabel}</span>
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          title="Edit plain-text Markdown comment"
          className="inline-flex items-center gap-1 rounded px-1 py-0.2 text-sky-300 hover:bg-zinc-800 hover:text-sky-200"
        >
          <Pencil className="h-2.5 w-2.5" />
          <span>Edit</span>
        </button>
      </div>

      {blocks.length === 0 ? (
        <div className="text-xs italic text-zinc-500">
          Empty Markdown note — click to edit
        </div>
      ) : (
        <div className="space-y-1.5">
          {blocks.map((block, idx) =>
            renderBlockNode(block, `sql-md-${idx}`, baseFontPx, onToggleTask)
          )}
        </div>
      )}
    </div>
  );
});
