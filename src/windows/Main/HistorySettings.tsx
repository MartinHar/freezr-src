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
import { SettingRow, Switch } from "./SettingRow";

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
  const count = usage?.count ?? 0;

  return (
    <>
      <div className="card">
        <SettingRow
          id="history-off-label"
          label="Don't keep history"
          hint="Captures can contain passwords or personal data and are stored unencrypted on this computer. When on, new captures are not stored."
        >
          <Switch
            labelledBy="history-off-label"
            describedBy="history-off-label-hint"
            checked={!keep}
            onChange={(off) => void update({ enabled: !off })}
          />
        </SettingRow>
        <SettingRow
          id="history-retention-label"
          htmlFor="history-retention"
          label="Keep captures for"
          hint="Older captures are removed at start-up and once a day."
        >
          <select
            id="history-retention"
            className="select"
            disabled={!keep}
            value={settings.history.retention}
            onChange={(e) => void update({ retention: e.target.value as HistoryRetention })}
          >
            {RETENTION.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow
          id="history-usage-label"
          label="Disk usage"
          hint={
            usage
              ? `History uses ${formatBytes(usage.bytes)} (${count} ${count === 1 ? "capture" : "captures"})`
              : "History uses …"
          }
        >
          <button
            type="button"
            className="button-secondary button-danger-text"
            disabled={!usage || count === 0}
            onClick={() => setConfirmClear(true)}
          >
            Clear history…
          </button>
        </SettingRow>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {confirmClear && usage && (
        <ConfirmDialog
          title="Clear history?"
          detail={`This deletes all ${count} ${count === 1 ? "capture" : "captures"} in history. Files you saved to a folder are kept.`}
          confirmLabel="Clear history"
          onConfirm={() => void clear()}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </>
  );
}
