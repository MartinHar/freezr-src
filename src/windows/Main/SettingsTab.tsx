// Placeholder groups. The controls are added step by step (Shortcuts in 02,
// Saving in 06, Recording in 08, History in 09, Advanced in 10).

const GROUPS: { title: string; description: string }[] = [
  { title: "Shortcuts", description: "Keyboard shortcuts for capture, recording and history." },
  { title: "Saving", description: "Where screenshots are saved and in which format." },
  { title: "History", description: "How long Freezr keeps your recent captures." },
  { title: "Recording", description: "Frame rate and limits for GIF recordings." },
  { title: "Advanced", description: "Dock icon and diagnostic options." },
];

export function SettingsTab() {
  return (
    <div className="settings">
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
