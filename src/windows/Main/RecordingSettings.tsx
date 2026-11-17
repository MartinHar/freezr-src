import { useState } from "react";
import { setSettings, type Settings } from "../../lib/ipc";

interface Props {
  settings: Settings;
  onChanged?: () => void;
}

type Field = "fps" | "maxSeconds" | "maxWidth";

/** Allowed ranges; Rust clamps to the same values. */
export const RECORDING_LIMITS: Record<Field, { min: number; max: number; unit: string }> = {
  fps: { min: 5, max: 30, unit: "fps" },
  maxSeconds: { min: 5, max: 300, unit: "seconds" },
  maxWidth: { min: 320, max: 3840, unit: "px" },
};

const LABELS: Record<Field, string> = {
  fps: "Frame rate",
  maxSeconds: "Maximum length",
  maxWidth: "Maximum width",
};

const HINTS: Record<Field, string> = {
  fps: "Higher is smoother but makes bigger files.",
  maxSeconds: "Recording stops by itself after this time.",
  maxWidth: "Wider recordings are scaled down to keep files small.",
};

/** Settings → Recording: frame rate, maximum length, maximum width. */
export function RecordingSettings({ settings, onChanged }: Props) {
  const [drafts, setDrafts] = useState<Partial<Record<Field, string>>>({});
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});

  async function commit(field: Field) {
    const draft = drafts[field];
    if (draft === undefined) return;
    const { min, max, unit } = RECORDING_LIMITS[field];
    const value = Number(draft);
    if (draft.trim() === "" || !Number.isInteger(value) || value < min || value > max) {
      setErrors((e) => ({ ...e, [field]: `Enter a whole number from ${min} to ${max} ${unit}.` }));
      return;
    }
    try {
      await setSettings({ recording: { [field]: value } });
      setErrors((e) => ({ ...e, [field]: undefined }));
      setDrafts((d) => ({ ...d, [field]: undefined }));
      onChanged?.();
    } catch (err) {
      setErrors((e) => ({ ...e, [field]: String(err) }));
    }
  }

  return (
    <div className="saving-grid recording-grid">
      {(Object.keys(LABELS) as Field[]).map((field) => {
        const { min, max, unit } = RECORDING_LIMITS[field];
        const id = `recording-${field}`;
        const error = errors[field];
        return (
          <div key={field} className="recording-row">
            <label className="saving-label" htmlFor={id}>
              {LABELS[field]}
            </label>
            <div className="saving-control">
              <input
                id={id}
                className="number-input"
                type="number"
                inputMode="numeric"
                min={min}
                max={max}
                step={1}
                value={drafts[field] ?? String(settings.recording[field])}
                aria-invalid={error ? true : undefined}
                aria-describedby={`${id}-hint`}
                onChange={(e) => {
                  const value = e.target.value;
                  setDrafts((d) => ({ ...d, [field]: value }));
                }}
                onBlur={() => void commit(field)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void commit(field);
                }}
              />
              <span className="muted">{unit}</span>
            </div>
            <p className="muted recording-hint" id={`${id}-hint`}>
              {HINTS[field]}
            </p>
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
