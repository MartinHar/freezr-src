import type { ReactNode } from "react";

interface Props {
  /** Id of the label element, for `aria-labelledby` on the control. */
  id: string;
  label: ReactNode;
  /** Short help under the label (its id is `${id}-hint`). */
  hint?: ReactNode;
  /** Label for a native control (`<label for>`); otherwise a plain text label. */
  htmlFor?: string;
  children: ReactNode;
}

/** One settings row: label and help on the left, the control on the right. */
export function SettingRow({ id, label, hint, htmlFor, children }: Props) {
  return (
    <div className="srow">
      <div className="srow-text">
        {htmlFor ? (
          <label className="srow-label" id={id} htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="srow-label" id={id}>
            {label}
          </span>
        )}
        {hint && (
          <span className="srow-hint" id={`${id}-hint`}>
            {hint}
          </span>
        )}
      </div>
      <div className="srow-control">{children}</div>
    </div>
  );
}

/** A labelled on/off switch (a checkbox styled as a switch). */
export function Switch({
  labelledBy,
  describedBy,
  checked,
  onChange,
}: {
  labelledBy: string;
  describedBy?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      className="switch"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
