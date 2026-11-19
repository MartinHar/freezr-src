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
import { SettingRow, Switch } from "./SettingRow";

interface Props {
  settings: Settings;
  onChanged?: () => void;
}

/** Settings → Saving: folder, format (PNG / JPG + quality), also copy, standard size. */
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
    <>
      <div className="card">
        <SettingRow
          id="saving-folder-label"
          label="Folder"
          hint={
            <span className="srow-path" title={folder ?? undefined} data-testid="saving-folder">
              {folder ? shortPath(folder, home) : "…"}
            </span>
          }
        >
          {saving.directory !== null && (
            <button
              type="button"
              className="button-secondary"
              onClick={() => void save({ directory: null })}
            >
              Use default
            </button>
          )}
          <button type="button" className="button-secondary" onClick={() => void chooseFolder()}>
            Choose folder…
          </button>
        </SettingRow>
        <SettingRow
          id="saving-format-label"
          label="Format"
          hint="PNG keeps every pixel; JPG is smaller."
        >
          <div className="segmented" role="radiogroup" aria-labelledby="saving-format-label">
            {(["png", "jpg"] as ImageFormat[]).map((f) => (
              <label key={f} className="segment">
                <input
                  type="radio"
                  name="saving-format"
                  value={f}
                  checked={saving.format === f}
                  onChange={() => void save({ format: f })}
                />
                <span>{f.toUpperCase()}</span>
              </label>
            ))}
          </div>
        </SettingRow>
        {saving.format === "jpg" && (
          <SettingRow id="saving-quality-label" label="JPG quality" htmlFor="saving-quality">
            <input
              id="saving-quality"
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
          </SettingRow>
        )}
        <SettingRow id="saving-also-copy" label="Also copy to clipboard after saving">
          <Switch
            labelledBy="saving-also-copy"
            checked={saving.alsoCopy}
            onChange={(alsoCopy) => void save({ alsoCopy })}
          />
        </SettingRow>
        <SettingRow
          id="saving-standard-size"
          label={
            detectPlatform() === "mac"
              ? "Save Retina screenshots at standard size"
              : "Save high-DPI screenshots at standard size"
          }
          hint="Half width and height on 2× displays: smaller files, slightly softer text. Also for Copy and GIFs."
        >
          <Switch
            labelledBy="saving-standard-size"
            describedBy="saving-standard-size-hint"
            checked={saving.standardSize}
            onChange={(standardSize) => void save({ standardSize })}
          />
        </SettingRow>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
