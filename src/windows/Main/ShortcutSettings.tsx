import { useEffect, useState } from "react";
import { getHotkeys, registerHotkey, type HotkeyAction, type HotkeyStatus } from "../../lib/ipc";
import { ShortcutRecorder } from "./ShortcutRecorder";

interface Props {
  /** Called after a combo was changed, so other views can refresh. */
  onChanged?: () => void;
}

/** Settings → Shortcuts: one row per hotkey action. */
export function ShortcutSettings({ onChanged }: Props) {
  const [rows, setRows] = useState<HotkeyStatus[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Errors from the last attempt to change a row, shown under that field.
  const [changeErrors, setChangeErrors] = useState<Partial<Record<HotkeyAction, string>>>({});

  useEffect(() => {
    getHotkeys()
      .then(setRows)
      .catch((err) => {
        console.error("Could not load shortcuts", err);
        setLoadError("Freezr could not load your shortcuts. Restart the app to try again.");
      });
  }, []);

  async function apply(action: HotkeyAction, combo: string) {
    try {
      setRows(await registerHotkey(action, combo));
      setChangeErrors((prev) => ({ ...prev, [action]: undefined }));
      onChanged?.();
    } catch (err) {
      setChangeErrors((prev) => ({ ...prev, [action]: String(err) }));
    }
  }

  if (loadError) return <p role="alert">{loadError}</p>;
  if (!rows) return null;

  return (
    <div className="shortcut-list">
      {rows.map((row) => {
        const error = changeErrors[row.action] ?? row.error;
        const errorId = `shortcut-error-${row.action}`;
        return (
          <div key={row.action} className="shortcut-row">
            <span className="shortcut-label" id={`shortcut-label-${row.action}`}>
              {row.label}
            </span>
            <ShortcutRecorder
              label={`${row.label} shortcut`}
              combo={row.combo}
              onRecord={(combo) => apply(row.action, combo)}
              describedBy={error ? errorId : undefined}
            />
            <button
              type="button"
              className="button-secondary"
              disabled={row.combo === row.defaultCombo && !error}
              aria-label={`Reset ${row.label} shortcut to default`}
              onClick={() => apply(row.action, row.defaultCombo)}
            >
              Reset
            </button>
            {error && (
              <p className="field-error" id={errorId} role="alert">
                {error}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
