import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MainTab, Settings } from "../../lib/ipc";
import { MainWindow } from "./MainWindow";

let navigate: ((tab: MainTab) => void) | null = null;

vi.mock("../../lib/ipc", () => ({
  getSettings: vi.fn(async (): Promise<Settings> => ({
    shortcuts: {
      captureRegion: "Alt+Shift+K",
      captureScrolling: "Alt+Shift+S",
      record: "Alt+Shift+R",
      openHistory: "Alt+Shift+H",
    },
    saving: { directory: null, format: "png" },
    history: { enabled: true, retention: "days30" },
    recording: { fps: 15 },
    advanced: { showDockIcon: false, debugLatencyOverlay: false },
  })),
  getHotkeys: vi.fn(async () => []),
  registerHotkey: vi.fn(),
  pauseHotkeys: vi.fn(async () => {}),
  onNavigate: vi.fn(async (handler: (tab: MainTab) => void) => {
    navigate = handler;
    return () => {};
  }),
}));

describe("MainWindow", () => {
  beforeEach(() => {
    navigate = null;
  });

  it("opens on the History tab with the capture shortcut in the empty state", async () => {
    render(<MainWindow />);
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("No captures yet.", { exact: false })).toBeInTheDocument();
    expect(await screen.findByText(/K$/)).toBeInTheDocument();
  });

  it("switches tabs by click and by arrow keys", async () => {
    const user = userEvent.setup();
    render(<MainWindow />);

    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("heading", { name: "Shortcuts" })).toBeInTheDocument();
    for (const name of ["Saving", "History", "Recording", "Advanced"]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "History" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");
  });

  it("follows navigate events from the tray", async () => {
    render(<MainWindow />);
    await vi.waitFor(() => expect(navigate).not.toBeNull());
    act(() => navigate?.("settings"));
    expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  });
});
