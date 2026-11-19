import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../../lib/ipc";
import { WelcomeWindow } from "./WelcomeWindow";

const captureRow = (combo: string) => ({
  action: "capture_region" as const,
  label: "Capture region",
  combo,
  defaultCombo: "CmdOrCtrl+Shift+X",
  error: null,
});

vi.mock("../../lib/ipc", () => ({
  getHotkeys: vi.fn(),
  registerHotkey: vi.fn(),
  pauseHotkeys: vi.fn(async () => {}),
  screenPermission: vi.fn(),
  requestScreenPermission: vi.fn(),
  openScreenRecordingSettings: vi.fn(async () => {}),
  restartApp: vi.fn(async () => {}),
  closeWindow: vi.fn(async () => {}),
}));

describe("WelcomeWindow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipc.getHotkeys).mockResolvedValue([captureRow("Alt+Shift+K")]);
    vi.mocked(ipc.screenPermission).mockResolvedValue("denied");
    vi.mocked(ipc.requestScreenPermission).mockResolvedValue("denied");
  });

  it("shows one sentence, the capture shortcut and the permission step", async () => {
    render(<WelcomeWindow />);
    expect(screen.getByRole("heading", { name: "Welcome to Freezr" })).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /Capture an area shortcut/ }),
    ).toHaveTextContent(/K$/);
    expect(
      await screen.findByRole("button", { name: "Allow screen recording" }),
    ).toBeInTheDocument();
  });

  it("changes the capture shortcut in place", async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.registerHotkey).mockResolvedValue([captureRow("Alt+Shift+J")]);
    render(<WelcomeWindow />);
    await user.click(await screen.findByRole("button", { name: /Capture an area shortcut/ }));
    await user.keyboard("{Alt>}{Shift>}j{/Shift}{/Alt}");
    expect(ipc.registerHotkey).toHaveBeenCalledWith("capture_region", expect.stringMatching(/J$/));
    expect(
      await screen.findByRole("button", { name: /Capture an area shortcut/ }),
    ).toHaveTextContent(/J$/);
  });

  it("asks for permission, opens System Settings, then offers a restart", async () => {
    const user = userEvent.setup();
    render(<WelcomeWindow />);
    await user.click(await screen.findByRole("button", { name: "Allow screen recording" }));
    expect(ipc.requestScreenPermission).toHaveBeenCalled();
    expect(ipc.openScreenRecordingSettings).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Restart Freezr" })).toBeInTheDocument();
  });

  it("re-checks the permission when the window gets focus again", async () => {
    render(<WelcomeWindow />);
    await screen.findByRole("button", { name: "Allow screen recording" });
    vi.mocked(ipc.screenPermission).mockResolvedValue("granted");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await screen.findByText("Allowed")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Allow screen recording" }),
    ).not.toBeInTheDocument();
  });

  it("closes with Esc, but Esc while recording a shortcut only cancels the recording", async () => {
    const user = userEvent.setup();
    render(<WelcomeWindow />);
    await user.click(await screen.findByRole("button", { name: /Capture an area shortcut/ }));
    await user.keyboard("{Escape}");
    expect(ipc.closeWindow).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(ipc.closeWindow).toHaveBeenCalledTimes(1);
  });

  it("hides the permission step where none is needed (Windows) and closes on Start", async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.screenPermission).mockResolvedValue("notNeeded");
    render(<WelcomeWindow />);
    await screen.findByRole("button", { name: /Capture an area shortcut/ });
    expect(screen.queryByText("Screen Recording")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start using Freezr" }));
    expect(ipc.closeWindow).toHaveBeenCalled();
  });
});
