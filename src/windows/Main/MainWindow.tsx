import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  getSettings,
  onCaptureError,
  onNavigate,
  type MainTab,
  type Settings,
} from "../../lib/ipc";
import { Keyboard } from "lucide-react";
import { ShortcutSheet } from "../../components/ShortcutSheet";
import { HistoryTab } from "./HistoryTab";
import { SettingsTab } from "./SettingsTab";

const TABS: { id: MainTab; label: string }[] = [
  { id: "history", label: "History" },
  { id: "settings", label: "Settings" },
];

export function MainWindow() {
  const [tab, setTab] = useState<MainTab>("history");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const tabRefs = useRef<Record<MainTab, HTMLButtonElement | null>>({
    history: null,
    settings: null,
  });

  function reloadSettings() {
    getSettings()
      .then(setSettings)
      .catch((err) => console.error("Could not load settings", err));
  }

  useEffect(() => {
    reloadSettings();

    const unlisteners = [onNavigate(setTab), onCaptureError(setCaptureError)];
    return () => {
      for (const p of unlisteners) p.then((fn) => fn()).catch(() => {});
    };
  }, []);

  // `?` opens the keyboard shortcuts (not while typing or recording a shortcut).
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== "?" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, [role=dialog], [role=alertdialog]")) return;
      if (document.querySelector("[data-recording]")) return;
      event.preventDefault();
      setSheetOpen(true);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // WAI-ARIA tabs: arrow keys, Home and End move between tabs.
  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.findIndex((t) => t.id === tab);
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    const id = TABS[next].id;
    setTab(id);
    tabRefs.current[id]?.focus();
  }

  return (
    <div className="main-window">
      {captureError && (
        <div className="banner banner-error" role="alert">
          <span>{captureError}</span>
          <button type="button" className="button-secondary" onClick={() => setCaptureError(null)}>
            Dismiss
          </button>
        </div>
      )}
      <div className="topbar">
        <div
          className="tablist segmented"
          role="tablist"
          aria-label="Freezr"
          onKeyDown={onTabKeyDown}
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[t.id] = el;
              }}
              id={`tab-${t.id}`}
              role="tab"
              type="button"
              className="tab segment"
              aria-selected={tab === t.id}
              aria-controls={`panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-button topbar-help"
          aria-label="Keyboard shortcuts"
          data-tooltip="Keyboard shortcuts · ?"
          onClick={() => setSheetOpen(true)}
        >
          <Keyboard size={18} aria-hidden="true" />
        </button>
      </div>

      <div
        id={`panel-${tab}`}
        className={tab === "history" ? "tabpanel tabpanel-history" : "tabpanel"}
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        tabIndex={0}
      >
        {tab === "history" ? (
          <HistoryTab settings={settings} onSettingsChanged={reloadSettings} />
        ) : (
          <SettingsTab
            settings={settings}
            onSettingsChanged={reloadSettings}
            onShowShortcuts={() => setSheetOpen(true)}
          />
        )}
      </div>
      {sheetOpen && (
        <ShortcutSheet hotkeys={settings?.shortcuts} onClose={() => setSheetOpen(false)} />
      )}
    </div>
  );
}
