import { useState } from "react";
import { setSettings, type Settings } from "../../lib/ipc";
import { HistorySettings } from "./HistorySettings";
import { RecordingSettings } from "./RecordingSettings";
import { SavingSettings } from "./SavingSettings";
import { ShortcutSettings } from "./ShortcutSettings";

interface Props {
  settings: Settings | null;
  /** Called after a setting changed, so the window can reload settings. */
  onSettingsChanged?: () => void;
}

export function SettingsTab({ settings, onSettingsChanged }: Props) {
  return (
    <div className="settings">
      <section className="settings-group" aria-labelledby="group-Shortcuts">
        <h2 id="group-Shortcuts">Shortcuts</h2>
        <p className="muted">Click a shortcut, then press the new key combination.</p>
        <ShortcutSettings onChanged={onSettingsChanged} />
      </section>
      <section className="settings-group" aria-labelledby="group-Saving">
        <h2 id="group-Saving">Saving</h2>
        <p className="muted">Where Save (⌘S / Ctrl+S) puts screenshots, and in which format.</p>
        {settings && <SavingSettings settings={settings} onChanged={onSettingsChanged} />}
      </section>
      <section className="settings-group" aria-labelledby="group-Recording">
        <h2 id="group-Recording">Recording</h2>
        <p className="muted">Frame rate and limits for GIF recordings.</p>
        {settings && <RecordingSettings settings={settings} onChanged={onSettingsChanged} />}
      </section>
      <section className="settings-group" aria-labelledby="group-History">
        <h2 id="group-History">History</h2>
        <p className="muted">How long Freezr keeps your recent captures.</p>
        {settings && <HistorySettings settings={settings} onChanged={onSettingsChanged} />}
      </section>
      <section className="settings-group" aria-labelledby="group-Advanced">
        <h2 id="group-Advanced">Advanced</h2>
        <p className="muted">Dock icon and diagnostic options.</p>
        <AdvancedSettings settings={settings} onChanged={onSettingsChanged} />
      </section>
    </div>
  );
}

function AdvancedSettings({
  settings,
  onChanged,
}: {
  settings: Settings | null;
  onChanged?: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  if (!settings) return null;

  async function toggleLatency(checked: boolean) {
    try {
      await setSettings({ advanced: { debugLatencyOverlay: checked } });
      setError(null);
      onChanged?.();
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <div className="setting-rows">
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={settings.advanced.debugLatencyOverlay}
          onChange={(e) => void toggleLatency(e.target.checked)}
        />
        Show capture latency
      </label>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
