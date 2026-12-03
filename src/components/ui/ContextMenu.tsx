import { ChevronRight } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  clampMenuPosition,
  clampSubmenuPosition,
  type MenuPosition,
  type ParentMenuRect,
  shouldDismissOnScroll,
} from "../../lib/context-menu-utils";

export type ContextMenuItem =
  | {
      kind: "action";
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect?: () => void | Promise<unknown>;
      children?: ContextMenuItem[];
    }
  | {
      kind: "separator";
      id: string;
    }
  | {
      kind: "header";
      id: string;
      label: string;
    };

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

interface SubmenuPanelProps {
  items: ContextMenuItem[];
  parentRect: ParentMenuRect;
  onCloseAll: () => void;
}

function SubmenuPanel({ items, parentRect, onCloseAll }: SubmenuPanelProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<MenuPosition>({
    left: parentRect.right - 2,
    top: parentRect.top - 4,
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(
      clampSubmenuPosition(
        parentRect,
        rect.width,
        rect.height,
        window.innerWidth,
        window.innerHeight
      )
    );
  }, [parentRect, items]);

  return (
    <div
      ref={ref}
      data-context-menu="true"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-[61] min-w-44 max-w-72 rounded-lg border border-zinc-800 bg-zinc-950 py-1 text-xs text-zinc-200 shadow-2xl"
    >
      {items.map((item) => {
        if (item.kind === "separator") {
          return <div key={item.id} className="my-1 h-px bg-zinc-800" />;
        }
        if (item.kind === "header") {
          return (
            <div
              key={item.id}
              className="px-3 py-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase"
            >
              {item.label}
            </div>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return;
              onCloseAll();
              void item.onSelect?.();
            }}
            className={`flex w-full items-center justify-between gap-4 px-3 py-1.5 text-left transition ${
              item.disabled
                ? "cursor-not-allowed text-zinc-600"
                : item.danger
                  ? "text-rose-400 hover:bg-rose-500/15"
                  : "text-zinc-200 hover:bg-zinc-900"
            }`}
          >
            <span className="flex min-w-0 items-center gap-2">
              {item.icon && <span className="shrink-0">{item.icon}</span>}
              <span className="truncate">{item.label}</span>
            </span>
            {item.shortcut && (
              <span className="shrink-0 font-mono-code text-[10px] text-zinc-500">
                {item.shortcut}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const openedAtRef = useRef(0);

  const [pos, setPos] = useState<MenuPosition>({ left: 0, top: 0 });
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  const [openSubmenu, setOpenSubmenu] = useState<{
    id: string;
    items: ContextMenuItem[];
    rect: ParentMenuRect;
  } | null>(null);

  useLayoutEffect(() => {
    if (!menu) return;
    openedAtRef.current = performance.now();
    setFocusedIndex(-1);
    setOpenSubmenu(null);
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(
      clampMenuPosition(
        menu.x,
        menu.y,
        rect.width,
        rect.height,
        window.innerWidth,
        window.innerHeight
      )
    );
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest('[data-context-menu="true"]')) return;
      onCloseRef.current();
    };

    const handleWheel = (e: WheelEvent) => {
      const target = e.target as Element | null;
      if (target?.closest('[data-context-menu="true"]')) return;
      onCloseRef.current();
    };

    const handleScroll = (e: Event) => {
      const target = e.target;
      const isInsideMenu = Boolean(
        target instanceof Element && target.closest('[data-context-menu="true"]')
      );
      const targetTagName = target instanceof Element ? target.tagName : null;
      const elapsed = performance.now() - openedAtRef.current;
      if (shouldDismissOnScroll(isInsideMenu, targetTagName, elapsed)) {
        onCloseRef.current();
      }
    };

    const handleWindowBlur = () => onCloseRef.current();
    const handleWindowResize = () => onCloseRef.current();

    const handleKeyDown = (e: KeyboardEvent) => {
      const actionableIndices = menu.items
        .map((item, idx) =>
          item.kind === "action" && !item.disabled ? idx : -1
        )
        .filter((idx) => idx >= 0);

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (actionableIndices.length === 0) return;
        const posInList = actionableIndices.indexOf(focusedIndex);
        const nextIdx =
          posInList < 0
            ? actionableIndices[0]
            : actionableIndices[(posInList + 1) % actionableIndices.length];
        setFocusedIndex(nextIdx);
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (actionableIndices.length === 0) return;
        const posInList = actionableIndices.indexOf(focusedIndex);
        const prevIdx =
          posInList < 0
            ? actionableIndices[actionableIndices.length - 1]
            : actionableIndices[
                (posInList - 1 + actionableIndices.length) %
                  actionableIndices.length
              ];
        setFocusedIndex(prevIdx);
        return;
      }

      if (e.key === "ArrowLeft" && openSubmenu) {
        e.preventDefault();
        setOpenSubmenu(null);
        return;
      }

      if (e.key === "Enter" && focusedIndex >= 0) {
        const item = menu.items[focusedIndex];
        if (item?.kind === "action" && !item.disabled && !item.children) {
          e.preventDefault();
          onCloseRef.current();
          void item.onSelect?.();
        }
      }
    };

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("wheel", handleWheel, { capture: true, passive: true });
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("resize", handleWindowResize);
    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("wheel", handleWheel, true);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("resize", handleWindowResize);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [menu, focusedIndex, openSubmenu]);

  if (!menu) return null;

  return createPortal(
    <>
      <div
        ref={menuRef}
        data-context-menu="true"
        role="menu"
        style={{ left: pos.left, top: pos.top }}
        onContextMenu={(e) => e.preventDefault()}
        onClick={(e) => e.stopPropagation()}
        className="fixed z-[60] min-w-52 max-w-72 rounded-lg border border-zinc-800 bg-zinc-950 py-1 text-xs text-zinc-200 shadow-2xl select-none"
      >
        {menu.items.map((item, idx) => {
          if (item.kind === "separator") {
            return <div key={item.id} className="my-1 h-px bg-zinc-800" />;
          }
          if (item.kind === "header") {
            return (
              <div
                key={item.id}
                className="truncate px-3 py-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase"
              >
                {item.label}
              </div>
            );
          }

          const hasChildren = Boolean(item.children && item.children.length > 0);
          const isFocused = focusedIndex === idx;

          return (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onMouseEnter={(e) => {
                setFocusedIndex(idx);
                if (hasChildren && !item.disabled && item.children) {
                  const r = e.currentTarget.getBoundingClientRect();
                  setOpenSubmenu({
                    id: item.id,
                    items: item.children,
                    rect: { left: r.left, right: r.right, top: r.top },
                  });
                } else {
                  setOpenSubmenu(null);
                }
              }}
              onClick={(e) => {
                if (item.disabled) return;
                if (hasChildren && item.children) {
                  const r = e.currentTarget.getBoundingClientRect();
                  setOpenSubmenu({
                    id: item.id,
                    items: item.children,
                    rect: { left: r.left, right: r.right, top: r.top },
                  });
                  return;
                }
                onClose();
                void item.onSelect?.();
              }}
              className={`flex w-full items-center justify-between gap-4 px-3 py-1.5 text-left transition ${
                item.disabled
                  ? "cursor-not-allowed text-zinc-600"
                  : item.danger
                    ? isFocused
                      ? "bg-rose-500/15 text-rose-300"
                      : "text-rose-400 hover:bg-rose-500/15"
                    : isFocused || openSubmenu?.id === item.id
                      ? "bg-zinc-900 text-zinc-100"
                      : "text-zinc-200 hover:bg-zinc-900"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                {item.icon && <span className="shrink-0">{item.icon}</span>}
                <span className="truncate">{item.label}</span>
              </span>
              {hasChildren ? (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              ) : item.shortcut ? (
                <span className="shrink-0 font-mono-code text-[10px] text-zinc-500">
                  {item.shortcut}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {openSubmenu && (
        <SubmenuPanel
          items={openSubmenu.items}
          parentRect={openSubmenu.rect}
          onCloseAll={onClose}
        />
      )}
    </>,
    document.body
  );
}
