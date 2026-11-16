import { ShortcutSettings } from "./ShortcutSettings";

// The remaining groups get their controls step by step (Saving in 06,
// Recording in 08, History in 09, Advanced in 10).

const GROUPS: { title: string; description: string }[] = [
  { title: "Saving", description: "Where screenshots are saved and in which format." },
  { title: "History", description: "How long Freezr keeps your recent captures." },
  { title: "Recording", description: "Frame rate and limits for GIF recordings." },
  { title: "Advanced", description: "Dock icon and diagnostic options." },
];

interface Props {
  /** Called after a setting changed, so the window can reload settings. */
  onSettingsChanged?: () => void;
}

export function SettingsTab({ onSettingsChanged }: Props) {
  return (
    <div className="settings">
      <section className="settings-group" aria-labelledby="group-Shortcuts">
        <h2 id="group-Shortcuts">Shortcuts</h2>
        <p className="muted">Click a shortcut, then press the new key combination.</p>
        <ShortcutSettings onChanged={onSettingsChanged} />
      </section>
      {GROUPS.map((group) => (
        <section
          key={group.title}
          className="settings-group"
          aria-labelledby={`group-${group.title}`}
        >
          <h2 id={`group-${group.title}`}>{group.title}</h2>
          <p className="muted">{group.description}</p>
        </section>
      ))}
    </div>
  );
}
