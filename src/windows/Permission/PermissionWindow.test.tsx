import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import * as ipc from "../../lib/ipc";
import { PermissionWindow } from "./PermissionWindow";

vi.mock("../../lib/ipc", () => ({
  openScreenRecordingSettings: vi.fn(async () => {}),
  restartApp: vi.fn(async () => {}),
  closeWindow: vi.fn(async () => {}),
}));

describe("PermissionWindow", () => {
  it("focuses Open System Settings and closes with Esc", async () => {
    const user = userEvent.setup();
    render(<PermissionWindow />);
    expect(screen.getByRole("button", { name: "Open System Settings" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(ipc.closeWindow).toHaveBeenCalled();
  });
});
