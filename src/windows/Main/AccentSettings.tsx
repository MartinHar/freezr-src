import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ACCENT_PRESETS, applyAccent, isHexColor } from "../../lib/accent";
import { setSettings, type Settings } from "../../lib/ipc";
import { SettingRow } from "./SettingRow";

interface Props {
  settings: Settings;
  onChanged?: () => void;
}

/** While the custom colour well is dragged, save at most this often. */
const SAVE_DELAY_MS = 150;

/** Settings → Appearance: accent colour (presets and a custom colour). */
export function AccentSettings({ settings, onChanged }: Props) {
  const stored = settings.appearance?.accent ?? null;
  // The choice not yet reflected in `settings` (saving, or the well is dragged).
  const [pending, setPending] = useState<{ accent: string | null } | null>(null);
  const accent = pending ? pending.accent : stored;
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const preset = ACCENT_PRESETS.find((p) => p.hex?.toLowerCase() === accent?.toLowerCase());
  const isCustom = accent !== null && !preset;
  const wellValue = accent && isHexColor(accent) ? accent : "#0a84ff";

  async function save(next: string | null) {
    try {
      await setSettings({ appearance: { accent: next } });
      setError(null);
      onChanged?.();
    } catch (err) {
      setError(`Could not save the accent colour: ${String(err)}`);
      applyAccent(stored);
      setPending(null);
    }
  }

  function choose(next: string | null) {
    window.clearTimeout(timer.current);
    setPending({ accent: next });
    applyAccent(next); // at once here; other windows follow the event
    void save(next);
  }

  function chooseCustom(next: string) {
    setPending({ accent: next });
    applyAccent(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(next), SAVE_DELAY_MS);
  }

  return (
    <>
      <div className="card">
        <SettingRow
          id="accent-label"
          label="Accent colour"
          hint="Buttons, switches, the selection and the toolbar's Copy and Save."
        >
          <div className="accent-swatches" role="radiogroup" aria-labelledby="accent-label">
            {ACCENT_PRESETS.map((p) => (
              <label key={p.name} className="accent-swatch" title={p.name}>
                <input
                  type="radio"
                  name="accent"
                  aria-label={p.hex === null ? `${p.name} (default)` : p.name}
                  checked={preset === p}
                  onChange={() => choose(p.hex)}
                />
                <span className="accent-dot" style={{ background: p.swatch }} aria-hidden="true" />
              </label>
            ))}
            <label className="accent-swatch accent-custom" title="Custom colour">
              <input
                type="radio"
                name="accent"
                aria-label="Custom colour"
                checked={isCustom}
                onChange={() => choose(wellValue)}
              />
              <span
                className="accent-dot accent-dot-custom"
                style={isCustom ? { background: wellValue } : undefined}
                aria-hidden="true"
              >
                {!isCustom && <Plus size={14} />}
              </span>
            </label>
            <input
              type="color"
              className="accent-well"
              aria-label="Pick a custom colour"
              value={wellValue}
              onChange={(e) => chooseCustom(e.target.value)}
            />
          </div>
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
