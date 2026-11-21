import { useState } from "react";
import { setSettings, type Settings, type ToolbarStyle } from "../../lib/ipc";

interface Props {
  settings: Settings;
  onChanged?: () => void;
}

const STYLES: { id: ToolbarStyle; label: string; hint: string }[] = [
  {
    id: "arc",
    label: "Arc fan",
    hint: "Tools fan out on a half ring, away from your selection.",
  },
  {
    id: "radial",
    label: "Radial bloom",
    hint: "Tools open in a small ring around a round button.",
  },
  {
    id: "island",
    label: "Island",
    hint: "A round button stretches into the full toolbar.",
  },
];

/** Small static picture of each style (decorative; the label says what it is). */
function Preview({ id }: { id: ToolbarStyle }) {
  const dots = (points: [number, number][]) =>
    points.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={3.2} className="tsp-dot" />);
  return (
    <svg className="tsp" viewBox="0 0 120 64" aria-hidden="true">
      <rect className="tsp-sel" x={4} y={4} width={112} height={id === "arc" ? 18 : 56} rx={2} />
      {id === "arc" && (
        <>
          <path className="tsp-band" d="M 34 30 A 26 26 0 0 0 86 30" />
          {dots(
            Array.from({ length: 7 }, (_, i) => {
              const a = ((166 - (i * 152) / 6) * Math.PI) / 180;
              return [60 + 26 * Math.cos(a), 30 + 26 * Math.sin(a)] as [number, number];
            }),
          )}
        </>
      )}
      {id === "radial" && (
        <>
          <circle className="tsp-disc" cx={92} cy={38} r={22} />
          {dots(
            Array.from({ length: 8 }, (_, i) => {
              const a = (i * Math.PI) / 4;
              return [92 + 15 * Math.cos(a), 38 + 15 * Math.sin(a)] as [number, number];
            }),
          )}
        </>
      )}
      {id === "island" && (
        <>
          <rect className="tsp-disc" x={22} y={44} width={90} height={14} rx={7} />
          {dots([30, 42, 52, 62, 72, 82].map((x) => [x, 51] as [number, number]))}
          <rect className="tsp-primary" x={90} y={47} width={18} height={8} rx={4} />
        </>
      )}
      <circle
        className="tsp-hub"
        cx={id === "radial" ? 92 : id === "arc" ? 60 : 30}
        cy={id === "radial" ? 38 : id === "arc" ? 30 : 51}
        r={id === "island" ? 5 : 6}
      />
    </svg>
  );
}

/** Settings → Toolbar: how the annotation toolbar looks next to a selection. */
export function ToolbarSettings({ settings, onChanged }: Props) {
  const [error, setError] = useState<string | null>(null);
  const current = settings.annotation.toolbarStyle;

  async function choose(toolbarStyle: ToolbarStyle) {
    try {
      await setSettings({ annotation: { toolbarStyle } });
      setError(null);
      onChanged?.();
    } catch (err) {
      setError(`Could not save the toolbar style: ${String(err)}`);
    }
  }

  return (
    <>
      <fieldset className="toolbar-styles">
        <legend className="sr-only">Toolbar style</legend>
        {STYLES.map((s) => (
          <label key={s.id} className="toolbar-style" data-style={s.id}>
            <input
              type="radio"
              name="toolbar-style"
              value={s.id}
              checked={current === s.id}
              aria-describedby={`toolbar-style-${s.id}-hint`}
              onChange={() => void choose(s.id)}
            />
            <Preview id={s.id} />
            <span className="toolbar-style-label">{s.label}</span>
            <span className="toolbar-style-hint" id={`toolbar-style-${s.id}-hint`}>
              {s.hint}
            </span>
          </label>
        ))}
      </fieldset>
      <p className="muted toolbar-styles-note">
        Applies from the next capture. The scrolling-capture editor always uses the bar.
      </p>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
