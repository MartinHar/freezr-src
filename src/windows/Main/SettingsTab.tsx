import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Keyboard } from "lucide-react";
import {
  appVersion,
  openReleasesPage,
  setSettings,
  type Settings,
  type SettingsPatch,
} from "../../lib/ipc";
import { detectPlatform } from "../../lib/shortcut";
import { HistorySettings } from "./HistorySettings";
import { RecordingSettings } from "./RecordingSettings";
import { SavingSettings } from "./SavingSettings";
import { SettingRow, Switch } from "./SettingRow";
import { ShortcutSettings } from "./ShortcutSettings";
import { AccentSettings } from "./AccentSettings";
import { ToolbarSettings } from "./ToolbarSettings";

export type SettingsSection =
  "shortcuts" | "toolbar" | "saving" | "recording" | "history" | "advanced";

const SECTIONS: { id: SettingsSection; label: string; description: string }[] = [
  {
    id: "shortcuts",
    label: "Shortcuts",
    description: "Click a shortcut, then press the new key combination.",
  },
  {
    id: "toolbar",
    label: "Appearance",
    description: "Accent colour, and how the tools open next to your selection.",
  },
  {
    id: "saving",
    label: "Saving",
    description: "Where Save puts your captures, and in which format.",
  },
  { id: "recording", label: "Recording", description: "Frame rate and limits for GIF recordings." },
  { id: "history", label: "History", description: "How long Freezr keeps your recent captures." },
  {
    id: "advanced",
    label: "Advanced",
    description: "Dock icon, diagnostic options and the app version.",
  },
];

interface Props {
  settings: Settings | null;
  /** Called after a setting changed, so the window can reload settings. */
  onSettingsChanged?: () => void;
  /** Open the keyboard shortcuts cheat sheet. */
  onShowShortcuts?: () => void;
}

/**
 * Settings: one section at a time (Shortcuts, Appearance, Saving, Recording,
 * History, Advanced), so each fits the window without scrolling (SPEC §4a rule 8).
 */
export function SettingsTab({ settings, onSettingsChanged, onShowShortcuts }: Props) {
  const [section, setSection] = useState<SettingsSection>("shortcuts");
  const refs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});
  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = SECTIONS.findIndex((s) => s.id === section);
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % SECTIONS.length;
    if (event.key === "ArrowLeft") next = (index - 1 + SECTIONS.length) % SECTIONS.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = SECTIONS.length - 1;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const id = SECTIONS[next].id;
    setSection(id);
    refs.current[id]?.focus();
  }

  return (
    <div className="settings">
      <div
        className="segmented settings-sections"
        role="tablist"
        aria-label="Settings sections"
        onKeyDown={onKeyDown}
      >
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            ref={(el) => {
              refs.current[s.id] = el;
            }}
            id={`section-${s.id}`}
            type="button"
            role="tab"
            className="segment"
            aria-selected={section === s.id}
            aria-controls={`section-panel-${s.id}`}
            tabIndex={section === s.id ? 0 : -1}
            onClick={() => setSection(s.id)}
          >
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      <section
        id={`section-panel-${current.id}`}
        className="settings-panel"
        role="tabpanel"
        aria-labelledby={`section-${current.id}`}
      >
        <header className="settings-head">
          <h2>{current.label}</h2>
          <p className="muted">{current.description}</p>
        </header>
        {section === "shortcuts" && (
          <>
            <ShortcutSettings onChanged={onSettingsChanged} />
            <button type="button" className="button-secondary with-icon" onClick={onShowShortcuts}>
              <Keyboard size={16} aria-hidden="true" />
              Show all shortcuts
            </button>
          </>
        )}
        {section === "toolbar" && settings && (
          <>
            <AccentSettings settings={settings} onChanged={onSettingsChanged} />
            <h3 className="settings-subhead">Toolbar</h3>
            <ToolbarSettings settings={settings} onChanged={onSettingsChanged} />
          </>
        )}
        {section === "saving" && settings && (
          <SavingSettings settings={settings} onChanged={onSettingsChanged} />
        )}
        {section === "recording" && settings && (
          <RecordingSettings settings={settings} onChanged={onSettingsChanged} />
        )}
        {section === "history" && settings && (
          <HistorySettings settings={settings} onChanged={onSettingsChanged} />
        )}
        {section === "advanced" && settings && (
          <AdvancedSettings settings={settings} onChanged={onSettingsChanged} />
        )}
      </section>
    </div>
  );
}

function AdvancedSettings({ settings, onChanged }: { settings: Settings; onChanged?: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const mac = detectPlatform() === "mac";

  useEffect(() => {
    appVersion()
      .then(setVersion)
      .catch((err) => console.error("Could not read the app version", err));
  }, []);

  async function update(patch: SettingsPatch["advanced"]) {
    try {
      await setSettings({ advanced: patch });
      setError(null);
      onChanged?.();
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <>
      <div className="card">
        {mac && (
          <SettingRow
            id="advanced-dock"
            label="Show Freezr in the Dock"
            hint="Off: Freezr lives only in the menu bar."
          >
            <Switch
              labelledBy="advanced-dock"
              describedBy="advanced-dock-hint"
              checked={settings.advanced.showDockIcon}
              onChange={(showDockIcon) => void update({ showDockIcon })}
            />
          </SettingRow>
        )}
        <SettingRow
          id="advanced-latency"
          label="Show capture latency"
          hint="Shows timings on screen (capture, History first paint)."
        >
          <Switch
            labelledBy="advanced-latency"
            describedBy="advanced-latency-hint"
            checked={settings.advanced.debugLatencyOverlay}
            onChange={(debugLatencyOverlay) => void update({ debugLatencyOverlay })}
          />
        </SettingRow>
        <SettingRow
          id="advanced-version"
          label="Version"
          hint={
            <span data-testid="app-version">
              Freezr {version ?? "…"}. Freezr never checks for updates by itself.
            </span>
          }
        >
          <button
            type="button"
            className="button-secondary"
            onClick={() => openReleasesPage().catch((err) => setError(String(err)))}
          >
            Releases on GitHub
          </button>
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
