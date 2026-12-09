import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MainTab, Settings } from "../../lib/ipc";
import * as ipc from "../../lib/ipc";
import { MainWindow } from "./MainWindow";

let navigate: ((tab: MainTab) => void) | null = null;
let captureError: ((message: string) => void) | null = null;

async function getSettingsValue(): Promise<Settings> {
  return {
    shortcuts: {
      captureRegion: "Alt+Shift+K",
      captureScrolling: "Alt+Shift+S",
      captureText: "Alt+Shift+T",
      captureWindow: "Alt+Shift+W",
      record: "Alt+Shift+R",
      openHistory: "Alt+Shift+H",
    },
    saving: {
      directory: null,
      format: "png",
      jpgQuality: 90,
      alsoCopy: false,
      standardSize: false,
    },
    history: { enabled: true, retention: "days30" },
    recording: { fps: 12, maxSeconds: 60, maxWidth: 1280 },
    annotation: { tools: {}, includeRulersInExport: true, toolbarStyle: "island" },
    appearance: { accent: null },
    advanced: { showDockIcon: false, debugLatencyOverlay: false },
  };
}

vi.mock("../../lib/ipc", () => ({
  getSettings: vi.fn(getSettingsValue),
  getHotkeys: vi.fn(async () => []),
  historyList: vi.fn(async () => ({ items: [], total: 0 })),
  historyUsage: vi.fn(async () => ({ bytes: 0, count: 0 })),
  onHistoryChanged: vi.fn(async () => () => {}),
  historyUrl: (p: string) => `freezr://localhost/history/${p}`,
  registerHotkey: vi.fn(),
  pauseHotkeys: vi.fn(async () => {}),
  defaultSaveFolder: vi.fn(async () => "/Users/me/Pictures/Freezr"),
  pickFolder: vi.fn(async () => null),
  appVersion: vi.fn(async () => "0.1.0"),
  openReleasesPage: vi.fn(async () => {}),
  setSettings: vi.fn(async (patch: Partial<Settings>) => ({
    ...(await getSettingsValue()),
    advanced: { showDockIcon: false, debugLatencyOverlay: true, ...patch.advanced },
  })),
  onCaptureError: vi.fn(async (handler: (message: string) => void) => {
    captureError = handler;
    return () => {};
  }),
  onNavigate: vi.fn(async (handler: (tab: MainTab) => void) => {
    navigate = handler;
    return () => {};
  }),
}));

describe("MainWindow", () => {
  beforeEach(() => {
    navigate = null;
    captureError = null;
  });

  it("opens on the History tab with the capture shortcut in the empty state", async () => {
    render(<MainWindow />);
    expect(
      within(screen.getByRole("tablist", { name: "Freezr" })).getByRole("tab", { name: "History" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("No captures yet.", { exact: false })).toBeInTheDocument();
    expect(await screen.findByText(/K$/)).toBeInTheDocument();
  });

  it("switches tabs by click and by arrow keys", async () => {
    const user = userEvent.setup();
    render(<MainWindow />);

    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("heading", { name: "Shortcuts" })).toBeInTheDocument();
    const sections = within(screen.getByRole("tablist", { name: "Settings sections" }));
    for (const name of ["Shortcuts", "Appearance", "Saving", "Recording", "History", "Advanced"]) {
      expect(sections.getByRole("tab", { name })).toBeInTheDocument();
    }
    // One section at a time.
    await user.click(sections.getByRole("tab", { name: "Recording" }));
    expect(screen.getByRole("heading", { name: "Recording" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Shortcuts" })).not.toBeInTheDocument();

    const main = within(screen.getByRole("tablist", { name: "Freezr" }));
    main.getByRole("tab", { name: "Settings" }).focus();
    await user.keyboard("{ArrowLeft}");
    expect(main.getByRole("tab", { name: "History" })).toHaveFocus();
    expect(main.getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");
  });

  it("says when History could not load and offers to try again", async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.historyList).mockRejectedValueOnce(
      "Freezr could not read History. Restart Freezr and try again.",
    );
    render(<MainWindow />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Freezr could not load History.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No captures yet.", { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("follows navigate events from the tray", async () => {
    render(<MainWindow />);
    await vi.waitFor(() => expect(navigate).not.toBeNull());
    act(() => navigate?.("settings"));
    expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  });

  it("shows a capture error as a banner that can be dismissed", async () => {
    const user = userEvent.setup();
    render(<MainWindow />);
    await vi.waitFor(() => expect(captureError).not.toBeNull());
    act(() => captureError?.("Freezr could not capture the screen. Try again."));

    expect(screen.getByRole("alert")).toHaveTextContent("could not capture the screen");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("toggles Show capture latency in Settings → Advanced", async () => {
    const user = userEvent.setup();
    render(<MainWindow />);
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.click(screen.getByRole("tab", { name: "Advanced" }));
    const box = await screen.findByRole("checkbox", { name: "Show capture latency" });
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(ipc.setSettings).toHaveBeenCalledWith({ advanced: { debugLatencyOverlay: true } });
  });

  it("shows the version in Settings → Advanced and opens the Releases page", async () => {
    const user = userEvent.setup();
    render(<MainWindow />);
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.click(screen.getByRole("tab", { name: "Advanced" }));
    expect(await screen.findByTestId("app-version")).toHaveTextContent("Freezr 0.1.0");
    await user.click(screen.getByRole("button", { name: "Releases on GitHub" }));
    expect(ipc.openReleasesPage).toHaveBeenCalledTimes(1);
  });
});

describe("Keyboard shortcuts sheet", () => {
  it("opens with ? and from Settings, and closes with Esc", async () => {
    const user = userEvent.setup();
    render(<MainWindow />);
    await user.keyboard("?");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByText("Capture an area")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.click(await screen.findByRole("button", { name: "Show all shortcuts" }));
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });
});
