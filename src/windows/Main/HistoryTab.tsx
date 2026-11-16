import type { Settings } from "../../lib/ipc";
import { detectPlatform, formatShortcut } from "../../lib/shortcut";

const DEFAULT_CAPTURE_SHORTCUT = "CmdOrCtrl+Shift+X";

export function HistoryTab({ settings }: { settings: Settings | null }) {
  const accelerator = settings?.shortcuts.captureRegion ?? DEFAULT_CAPTURE_SHORTCUT;
  const shortcut = formatShortcut(accelerator, detectPlatform());

  return (
    <div className="empty-state">
      <p>
        No captures yet. Press <kbd>{shortcut}</kbd> to take your first screenshot.
      </p>
    </div>
  );
}
