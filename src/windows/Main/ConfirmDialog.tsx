import { useEffect, useRef } from "react";

interface Props {
  title: string;
  detail?: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Small modal confirmation. Enter confirms, Esc cancels, focus returns afterwards. */
export function ConfirmDialog({ title, detail, confirmLabel, onConfirm, onCancel }: Props) {
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    confirmRef.current?.focus();
    return () => before?.focus?.({ preventScroll: true });
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={detail ? "confirm-detail" : undefined}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Tab") {
            // Keep focus inside the two buttons.
            const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = (i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
            e.preventDefault();
            buttons[next]?.focus();
          }
        }}
      >
        <h2 id="confirm-title" className="dialog-title">
          {title}
        </h2>
        {detail && (
          <p id="confirm-detail" className="muted">
            {detail}
          </p>
        )}
        <div className="dialog-buttons">
          <button type="button" className="button-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button ref={confirmRef} type="button" className="button-danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
