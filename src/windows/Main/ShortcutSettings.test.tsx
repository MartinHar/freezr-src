import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HotkeyStatus } from "../../lib/ipc";
import * as ipc from "../../lib/ipc";
import { ShortcutSettings } from "./ShortcutSettings";

vi.mock("../../lib/ipc", () => ({
  getHotkeys: vi.fn(),
  registerHotkey: vi.fn(),
  pauseHotkeys: vi.fn(async () => {}),
}));

// Tests run in jsdom, whose user agent is not macOS, so labels use Windows style.
const ROWS: HotkeyStatus[] = [
  {
    action: "capture_region",
    label: "Capture region",
    combo: "CmdOrCtrl+Shift+X",
    defaultCombo: "CmdOrCtrl+Shift+X",
    error: null,
  },
  {
    action: "open_history",
    label: "Open history",
    combo: "Alt+Shift+H",
    defaultCombo: "Alt+Shift+H",
    error: null,
  },
];

function withCombo(action: string, combo: string): HotkeyStatus[] {
  return ROWS.map((r) => (r.action === action ? { ...r, combo } : r));
}

describe("ShortcutSettings", () => {
  beforeEach(() => {
    vi.mocked(ipc.getHotkeys).mockResolvedValue(ROWS);
    vi.mocked(ipc.registerHotkey).mockReset();
    vi.mocked(ipc.pauseHotkeys).mockClear();
  });

  it("lists one field per action with its current combo", async () => {
    render(<ShortcutSettings />);
    expect(await screen.findByText("Capture region")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Capture region shortcut: Ctrl+Shift+X" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open history shortcut: Alt+Shift+H" }),
    ).toBeInTheDocument();
  });

  it("records a new combo, pausing hotkeys while recording", async () => {
    vi.mocked(ipc.registerHotkey).mockResolvedValue(withCombo("capture_region", "Ctrl+Alt+K"));
    const onChanged = vi.fn();
    const user = userEvent.setup();
    render(<ShortcutSettings onChanged={onChanged} />);

    await user.click(await screen.findByRole("button", { name: /^Capture region shortcut/ }));
    expect(ipc.pauseHotkeys).toHaveBeenCalledWith(true);
    expect(screen.getByText("Press a shortcut…")).toBeInTheDocument();

    await user.keyboard("{Control>}{Alt>}k{/Alt}{/Control}");
    expect(ipc.registerHotkey).toHaveBeenCalledWith("capture_region", "Ctrl+Alt+K");
    expect(await screen.findByText("Ctrl+Alt+K")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("Esc cancels recording and keeps the old combo", async () => {
    const user = userEvent.setup();
    render(<ShortcutSettings />);

    await user.click(await screen.findByRole("button", { name: /^Capture region shortcut/ }));
    await user.keyboard("{Escape}");

    expect(ipc.registerHotkey).not.toHaveBeenCalled();
    expect(ipc.pauseHotkeys).toHaveBeenLastCalledWith(false);
    expect(screen.getByText("Ctrl+Shift+X")).toBeInTheDocument();
  });

  it("clicking elsewhere cancels recording", async () => {
    render(<ShortcutSettings />);
    const field = await screen.findByRole("button", { name: /^Capture region shortcut/ });
    fireEvent.click(field);
    fireEvent.pointerDown(document.body);
    expect(ipc.pauseHotkeys).toHaveBeenLastCalledWith(false);
    expect(screen.getByText("Ctrl+Shift+X")).toBeInTheDocument();
  });

  it("switching to another app cancels recording", async () => {
    render(<ShortcutSettings />);
    const field = await screen.findByRole("button", { name: /^Capture region shortcut/ });
    fireEvent.click(field);
    fireEvent.blur(window);
    expect(ipc.pauseHotkeys).toHaveBeenLastCalledWith(false);
    expect(screen.getByText("Ctrl+Shift+X")).toBeInTheDocument();
  });

  it("records keys even when the field did not get focus (WebKit)", async () => {
    vi.mocked(ipc.registerHotkey).mockResolvedValue(withCombo("capture_region", "Ctrl+Alt+K"));
    render(<ShortcutSettings />);
    const field = await screen.findByRole("button", { name: /^Capture region shortcut/ });
    fireEvent.click(field);
    field.blur(); // WebKit leaves focus on the body after a click.
    expect(screen.getByText("Press a shortcut…")).toBeInTheDocument();

    const keys = { ctrlKey: true, altKey: true };
    fireEvent.keyDown(document.body, { key: "Control", code: "ControlLeft", ctrlKey: true });
    expect(screen.getByText("Ctrl+")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "˚", code: "KeyK", ...keys });
    expect(ipc.registerHotkey).toHaveBeenCalledWith("capture_region", "Ctrl+Alt+K");
    expect(await screen.findByText("Ctrl+Alt+K")).toBeInTheDocument();
  });

  it("shows a conflict message under the field and keeps the old combo", async () => {
    vi.mocked(ipc.registerHotkey).mockRejectedValue(
      'This shortcut is already used for "Open history".',
    );
    const user = userEvent.setup();
    render(<ShortcutSettings />);

    const field = await screen.findByRole("button", { name: /^Capture region shortcut/ });
    await user.click(field);
    await user.keyboard("{Alt>}{Shift>}h{/Shift}{/Alt}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent('already used for "Open history"');
    expect(field).toHaveAccessibleDescription(/already used/);
    expect(field).toHaveTextContent("Ctrl+Shift+X");
  });

  it("shows a start-up registration error and lets Reset retry", async () => {
    vi.mocked(ipc.getHotkeys).mockResolvedValue([
      { ...ROWS[0], error: "This shortcut is already used by the system or another app." },
      ROWS[1],
    ]);
    vi.mocked(ipc.registerHotkey).mockResolvedValue(ROWS);
    const user = userEvent.setup();
    render(<ShortcutSettings />);

    expect(await screen.findByRole("alert")).toHaveTextContent("another app");
    await user.click(
      screen.getByRole("button", { name: "Reset Capture region shortcut to default" }),
    );
    expect(ipc.registerHotkey).toHaveBeenCalledWith("capture_region", "CmdOrCtrl+Shift+X");
    await vi.waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("Reset restores the default combo and is disabled when already default", async () => {
    vi.mocked(ipc.getHotkeys).mockResolvedValue(withCombo("open_history", "Ctrl+Alt+H"));
    vi.mocked(ipc.registerHotkey).mockResolvedValue(ROWS);
    const user = userEvent.setup();
    render(<ShortcutSettings />);

    const reset = await screen.findByRole("button", {
      name: "Reset Open history shortcut to default",
    });
    expect(
      screen.getByRole("button", { name: "Reset Capture region shortcut to default" }),
    ).toBeDisabled();
    await user.click(reset);
    expect(ipc.registerHotkey).toHaveBeenCalledWith("open_history", "Alt+Shift+H");
    expect(await screen.findByText("Alt+Shift+H")).toBeInTheDocument();
  });
});
