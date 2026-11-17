import { useCallback, useEffect, useState } from "react";
import {
  historyClear,
  historyUsage,
  onHistoryChanged,
  setSettings,
  type HistoryRetention,
  type HistoryUsage,
  type Settings,
} from "../../lib/ipc";
import { ConfirmDialog } from "./ConfirmDialog";
import { formatBytes } from "./historyModel";

const RETENTION: { value: HistoryRetention; label: string }[] = [
  { value: "days7", label: "7 days" },
  { value: "days30", label: "30 days" },
  { value: "last100", label: "Last 100 captures" },
  { value: "forever", label: "Forever" },
];

interface Props {
  settings: Settings;
  onChanged?: () => void;
}

/** Settings → History: retention, disk usage, clear, and "Don't keep history". */
export function HistorySettings({ settings, onChanged }: Props) {
  const [usage, setUsage] = useState<HistoryUsage | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    historyUsage()
      .then(setUsage)
      .catch(() => setUsage(null));
  }, []);

  useEffect(() => {
    refresh();
    const unlisten = onHistoryChanged(refresh);
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [refresh]);

  async function update(patch: Partial<Settings["history"]>) {
    try {
      await setSettings({ history: patch });
      setError(null);
      onChanged?.();
    } catch (err) {
      setError(String(err));
    }
  }

  async function clear() {
    setConfirmClear(false);
    try {
      await historyClear();
      setError(null);
      refresh();
    } catch (err) {
      setError(String(err));
    }
  }

  const keep = settings.history.enabled;

  return (
    <div className="history-settings">
      <fieldset className="radio-row" disabled={!keep}>
        <legend className="saving-label">Keep history</legend>
        {RETENTION.map((r) => (
          <label key={r.value} className="checkbox-row">
            <input
              type="radio"
              name="history-retention"
              value={r.value}
              checked={settings.history.retention === r.value}
              onChange={() => void update({ retention: r.value })}
            />
            {r.label}
          </label>
        ))}
      </fieldset>
      <div className="history-usage">
        <span>
          {usage
            ? `History uses ${formatBytes(usage.bytes)} (${usage.count} ${usage.count === 1 ? "capture" : "captures"})`
            : "History uses …"}
        </span>
        <button
          type="button"
          className="button-secondary"
          disabled={!usage || usage.count === 0}
          onClick={() => setConfirmClear(true)}
        >
          Clear history…
        </button>
      </div>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={!keep}
          aria-describedby="history-off-hint"
          onChange={(e) => void update({ enabled: !e.target.checked })}
        />
        Don&apos;t keep history
      </label>
      <p className="muted" id="history-off-hint">
        Captures can contain passwords or personal data. When this is on, new captures are not
        stored.
      </p>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {confirmClear && usage && (
        <ConfirmDialog
          title="Clear history?"
          detail={`This deletes all ${usage.count} ${usage.count === 1 ? "capture" : "captures"} in history. Files you saved to a folder are kept.`}
          confirmLabel="Clear history"
          onConfirm={() => void clear()}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
