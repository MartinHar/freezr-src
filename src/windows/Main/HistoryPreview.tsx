import { useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { historyUrl, type HistoryItem } from "../../lib/ipc";
import { actionInfo, actionsFor, type ActionId } from "./historyActions";
import { badgeLabel, dayLabel, kindNoun, sizeLabel, timeLabel } from "./historyModel";

interface Props {
  item: HistoryItem;
  index: number;
  count: number;
  /** For Today / Yesterday in the title. */
  now: number;
  onMove: (delta: -1 | 1) => void;
  onAction: (action: ActionId, item: HistoryItem, skipConfirm: boolean) => void;
  onClose: () => void;
  /** Shortcuts shared with the grid (copy, save, …); returns true if handled. */
  onShortcut: (e: React.KeyboardEvent, item: HistoryItem) => boolean;
}

/** Large preview: image (or playing GIF) fitted to the window, actions below. */
export function HistoryPreview({
  item,
  index,
  count,
  now,
  onMove,
  onAction,
  onClose,
  onShortcut,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const info = actionInfo();
  const title = `${dayLabel(item.createdAt, now)} ${timeLabel(item.createdAt)}`;
  const badge = badgeLabel(item.kind);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => before?.focus?.({ preventScroll: true });
  }, []);

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      onMove(e.key === "ArrowLeft" ? -1 : 1);
    } else if (e.key === "Tab") {
      // Focus stays inside the preview.
      const focusables = Array.from(
        e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)"),
      );
      const i = focusables.indexOf(document.activeElement as HTMLElement);
      const next = (i + (e.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
      e.preventDefault();
      focusables[next]?.focus();
    } else if (onShortcut(e, item)) {
      e.stopPropagation();
    }
  }

  return (
    <div
      ref={ref}
      className="preview"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${kindNoun(item.kind)} from ${title}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className="preview-top">
        <span className="preview-title">
          {title}
          <span className="muted"> · {sizeLabel(item)}</span>
          {badge && <span className="badge">{badge}</span>}
        </span>
        <span className="muted preview-count" aria-live="polite">
          {index + 1} of {count}
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label="Close preview"
          data-tooltip="Close · Esc"
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="preview-stage">
        <button
          type="button"
          className="icon-button preview-nav"
          aria-label="Previous capture"
          data-tooltip="Previous · ←"
          disabled={index === 0}
          onClick={() => onMove(-1)}
        >
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
        <img
          key={item.id}
          className="preview-image"
          src={historyUrl(item.historyPath)}
          alt={`${kindNoun(item.kind)}, ${sizeLabel(item)}`}
          draggable={false}
        />
        <button
          type="button"
          className="icon-button preview-nav"
          aria-label="Next capture"
          data-tooltip="Next · →"
          disabled={index >= count - 1}
          onClick={() => onMove(1)}
        >
          <ChevronRight size={22} aria-hidden="true" />
        </button>
      </div>
      <div className="preview-actions" role="toolbar" aria-label="Capture actions">
        {actionsFor(item).map((id) => {
          const a = info[id];
          const Icon = a.icon;
          return (
            <button
              key={id}
              type="button"
              className={id === "delete" ? "button-secondary preview-delete" : "button-secondary"}
              data-tooltip={a.shortcut}
              onClick={(e) => onAction(id, item, e.shiftKey)}
            >
              <Icon size={16} aria-hidden="true" />
              {a.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
