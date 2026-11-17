import { useEffect, useState } from "react";
import {
  defaultSaveFolder,
  pickFolder,
  setSettings,
  type ImageFormat,
  type Settings,
  type SettingsPatch,
} from "../../lib/ipc";
import { homeFrom, shortPath } from "../../lib/paths";
import { detectPlatform } from "../../lib/shortcut";

interface Props {
  settings: Settings;
  onChanged?: () => void;
}

/** Settings → Saving: folder, format (PNG / JPG + quality), also copy. */
export function SavingSettings({ settings, onChanged }: Props) {
  const saving = settings.saving;
  const [defaultFolder, setDefaultFolder] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Slider value while dragging; saved once on release.
  const [draftQuality, setDraftQuality] = useState<number | null>(null);
  const quality = draftQuality ?? saving.jpgQuality;

  useEffect(() => {
    defaultSaveFolder()
      .then(setDefaultFolder)
      .catch((err) => console.error("Could not get the default folder", err));
  }, []);

  async function save(patch: SettingsPatch["saving"]) {
    try {
      await setSettings({ saving: patch });
      setError(null);
      onChanged?.();
    } catch (err) {
      setError(String(err));
    }
  }

  async function commitQuality() {
    if (draftQuality === null) return;
    await save({ jpgQuality: draftQuality });
    setDraftQuality(null);
  }

  async function chooseFolder() {
    try {
      const folder = await pickFolder(saving.directory ?? defaultFolder ?? undefined);
      if (folder) await save({ directory: folder });
    } catch (err) {
      setError(`Could not open the folder picker: ${String(err)}`);
    }
  }

  const folder = saving.directory ?? defaultFolder;
  const home = homeFrom(defaultFolder);

  return (
    <div className="saving-grid">
      <span className="saving-label" id="saving-folder-label">
        Folder
      </span>
      <div className="saving-control">
        <span
          className="saving-folder"
          title={folder ?? undefined}
          aria-labelledby="saving-folder-label"
          data-testid="saving-folder"
        >
          {folder ? shortPath(folder, home) : "…"}
        </span>
        <button type="button" className="button-secondary" onClick={() => void chooseFolder()}>
          Choose…
        </button>
        {saving.directory !== null && (
          <button
            type="button"
            className="button-secondary"
            onClick={() => void save({ directory: null })}
          >
            Use default
          </button>
        )}
      </div>

      <span className="saving-label" id="saving-format-label">
        Format
      </span>
      <div className="saving-control" role="radiogroup" aria-labelledby="saving-format-label">
        {(["png", "jpg"] as ImageFormat[]).map((f) => (
          <label key={f} className="checkbox-row">
            <input
              type="radio"
              name="saving-format"
              value={f}
              checked={saving.format === f}
              onChange={() => void save({ format: f })}
            />
            {f.toUpperCase()}
          </label>
        ))}
        {saving.format === "jpg" && (
          <label className="saving-quality">
            Quality
            <input
              type="range"
              min={50}
              max={100}
              step={5}
              value={quality}
              aria-valuetext={`${quality}%`}
              onChange={(e) => setDraftQuality(Number(e.target.value))}
              // Save once when the slider is released, not on every step.
              onPointerUp={() => void commitQuality()}
              onKeyUp={() => void commitQuality()}
            />
            <span className="saving-quality-value">{quality}%</span>
          </label>
        )}
      </div>

      <span className="saving-label" aria-hidden="true" />
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={saving.alsoCopy}
          onChange={(e) => void save({ alsoCopy: e.target.checked })}
        />
        Also copy to clipboard after saving
      </label>

      <span className="saving-label" aria-hidden="true" />
      <div className="saving-stacked">
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={saving.standardSize}
            aria-describedby="saving-standard-size-hint"
            onChange={(e) => void save({ standardSize: e.target.checked })}
          />
          {detectPlatform() === "mac"
            ? "Save Retina screenshots at standard size"
            : "Save high-DPI screenshots at standard size"}
        </label>
        <p className="muted saving-hint" id="saving-standard-size-hint">
          Halves width and height on 2× displays: smaller files, slightly less sharp text. Also
          applies to Copy and to GIF recordings.
        </p>
      </div>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
