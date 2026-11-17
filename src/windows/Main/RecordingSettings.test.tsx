import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../../lib/ipc";
import type { Settings } from "../../lib/ipc";
import { RecordingSettings } from "./RecordingSettings";

vi.mock("../../lib/ipc", () => ({
  setSettings: vi.fn(async () => ({})),
}));

const SETTINGS = {
  recording: { fps: 12, maxSeconds: 60, maxWidth: 1280 },
} as Settings;

describe("RecordingSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the current values", () => {
    render(<RecordingSettings settings={SETTINGS} />);
    expect(screen.getByLabelText("Frame rate")).toHaveValue(12);
    expect(screen.getByLabelText("Maximum length")).toHaveValue(60);
    expect(screen.getByLabelText("Maximum width")).toHaveValue(1280);
  });

  it("saves a valid value on Enter", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    render(<RecordingSettings settings={SETTINGS} onChanged={onChanged} />);
    const fps = screen.getByLabelText("Frame rate");
    await user.clear(fps);
    await user.type(fps, "15{Enter}");
    expect(ipc.setSettings).toHaveBeenCalledWith({ recording: { fps: 15 } });
    expect(onChanged).toHaveBeenCalled();
  });

  it("rejects a value outside the range and says why", async () => {
    const user = userEvent.setup();
    render(<RecordingSettings settings={SETTINGS} />);
    const length = screen.getByLabelText("Maximum length");
    await user.clear(length);
    await user.type(length, "900");
    await user.tab();
    expect(ipc.setSettings).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("from 5 to 300 seconds");
    expect(length).toHaveAttribute("aria-invalid", "true");
  });
});
