import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { actionInfo, type ActionId } from "./historyActions";

export interface MenuEntry {
  action: ActionId;
  /** Overrides the action's label (e.g. "Delete 3 captures"). */
  label?: string;
}

interface Props {
  x: number;
  y: number;
  entries: MenuEntry[];
  onAction: (action: ActionId) => void;
  onClose: () => void;
}

/** Right-click menu: same actions as the hover bar, keyboard navigable. */
export function HistoryMenu({ x, y, entries, onAction, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const info = actionInfo();

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    });
  }, [x, y]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const blur = () => onClose();
    window.addEventListener("mousedown", close, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("blur", blur);
      before?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    e.stopPropagation();
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]"),
    );
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = (i + 1) % items.length;
    else if (e.key === "ArrowUp") next = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      onClose();
      return;
    }
    if (next !== null) {
      e.preventDefault();
      items[next]?.focus();
    }
  }

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label="Capture actions"
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {entries.map((entry) => {
        const a = info[entry.action];
        const Icon = a.icon;
        return (
          <button
            key={entry.action}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={entry.action === "delete" ? "menu-item menu-item-danger" : "menu-item"}
            onClick={() => {
              onClose();
              onAction(entry.action);
            }}
          >
            <Icon size={16} aria-hidden="true" />
            <span className="menu-label">{entry.label ?? a.label}</span>
            <span className="menu-shortcut" aria-hidden="true">
              {a.shortcut}
            </span>
          </button>
        );
      })}
    </div>
  );
}
