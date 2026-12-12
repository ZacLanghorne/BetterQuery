import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment } from "react";
import {
  type MarkdownBlockNode,
  type MarkdownInlineNode,
  parseMarkdownBlocks,
} from "../../lib/copilot-markdown";

async function openExternalSafe(href: string): Promise<void> {
  try {
    await openUrl(href);
  } catch {
    window.open(href, "_blank", "noopener,noreferrer");
  }
}

function renderInlineNodes(
  nodes: MarkdownInlineNode[],
  keyPrefix: string
): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.kind) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "code":
        return (
          <code
            key={key}
            className="rounded bg-zinc-800/80 px-1 py-0.5 font-mono-code text-[11px] text-sky-200"
          >
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={key} className="font-semibold text-zinc-100">
            {renderInlineNodes(node.children, key)}
          </strong>
        );
      case "em":
        return (
          <em key={key} className="italic text-zinc-200">
            {renderInlineNodes(node.children, key)}
          </em>
        );
      case "del":
        return (
          <del key={key} className="line-through text-zinc-400">
            {renderInlineNodes(node.children, key)}
          </del>
        );
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            onClick={(e) => {
              e.preventDefault();
              void openExternalSafe(node.href);
            }}
            title={node.href}
            className="text-sky-400 underline hover:text-sky-300"
          >
            {node.label}
          </a>
        );
    }
  });
}

function renderBlockNode(block: MarkdownBlockNode, key: string): React.ReactNode {
  switch (block.kind) {
    case "heading": {
      const cls =
        block.level === 1
          ? "text-sm font-semibold text-zinc-100"
          : block.level === 2
            ? "text-[13px] font-semibold text-zinc-100"
            : "text-xs font-semibold text-zinc-100";
      return (
        <div key={key} className={cls}>
          {renderInlineNodes(block.children, key)}
        </div>
      );
    }
    case "paragraph":
      return (
        <p key={key} className="leading-relaxed text-zinc-200">
          {block.lines.map((lineSpan, lineIdx) => (
            <Fragment key={`${key}-l-${lineIdx}`}>
              {lineIdx > 0 && <br />}
              {renderInlineNodes(lineSpan.nodes, `${key}-l-${lineIdx}`)}
            </Fragment>
          ))}
        </p>
      );
    case "ul":
      return (
        <ul key={key} className="list-disc space-y-0.5 pl-4 text-zinc-200">
          {block.items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>
              {renderInlineNodes(item.nodes, `${key}-li-${idx}`)}
            </li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol
          key={key}
          start={block.start}
          className="list-decimal space-y-0.5 pl-4 text-zinc-200"
        >
          {block.items.map((item, idx) => (
            <li key={`${key}-oi-${idx}`}>
              {renderInlineNodes(item.nodes, `${key}-oi-${idx}`)}
            </li>
          ))}
        </ol>
      );
    case "blockquote":
      return (
        <blockquote
          key={key}
          className="space-y-1 border-l-2 border-zinc-700 pl-2.5 text-zinc-400"
        >
          {block.blocks.map((inner, idx) =>
            renderBlockNode(inner, `${key}-bq-${idx}`)
          )}
        </blockquote>
      );
    case "callout":
      return (
        <div
          key={key}
          className="space-y-1 rounded border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-zinc-200"
        >
          <div className="text-[10px] font-semibold uppercase tracking-wide text-sky-300">
            {block.variant}
          </div>
          {block.blocks.map((inner, idx) =>
            renderBlockNode(inner, `${key}-co-${idx}`)
          )}
        </div>
      );
    case "task_list":
      return (
        <ul key={key} className="space-y-0.5 pl-1 text-zinc-200">
          {block.items.map((item, idx) => (
            <li key={`${key}-tl-${idx}`} className="flex items-start gap-1.5">
              <input
                type="checkbox"
                checked={item.checked}
                readOnly
                className="mt-0.5 h-3 w-3 rounded border-zinc-600 accent-sky-500"
              />
              <span className={item.checked ? "line-through text-zinc-400" : ""}>
                {renderInlineNodes(item.children, `${key}-tl-${idx}`)}
              </span>
            </li>
          ))}
        </ul>
      );
    case "code_block":
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded border border-zinc-800 bg-zinc-950/90 px-2.5 py-1.5 font-mono-code text-[11px] text-zinc-200"
        >
          <code>{block.code}</code>
        </pre>
      );
    case "hr":
      return <hr key={key} className="border-zinc-800" />;
    case "table":
      return (
        <div key={key} className="overflow-x-auto rounded border border-zinc-800">
          <table className="w-full border-collapse text-left text-[11px]">
            <thead className="bg-zinc-900/80 text-zinc-200">
              <tr>
                {block.headers.map((h, idx) => (
                  <th
                    key={`${key}-th-${idx}`}
                    className="border-b border-zinc-800 px-2 py-1 font-semibold"
                  >
                    {renderInlineNodes(h.nodes, `${key}-th-${idx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {block.rows.map((row, rIdx) => (
                <tr key={`${key}-tr-${rIdx}`}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={`${key}-td-${rIdx}-${cIdx}`}
                      className="px-2 py-1 text-zinc-300"
                    >
                      {renderInlineNodes(cell.nodes, `${key}-td-${rIdx}-${cIdx}`)}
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

interface MarkdownProseProps {
  text: string;
}

export function MarkdownProse({ text }: MarkdownProseProps) {
  const blocks = parseMarkdownBlocks(text);
  if (blocks.length === 0) return null;
  return (
    <div className="space-y-1.5 text-xs select-text">
      {blocks.map((block, idx) => renderBlockNode(block, `mb-${idx}`))}
    </div>
  );
}
