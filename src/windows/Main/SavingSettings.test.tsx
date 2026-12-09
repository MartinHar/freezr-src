import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../../lib/ipc";
import * as ipc from "../../lib/ipc";
import { shortPath } from "../../lib/paths";
import { SavingSettings } from "./SavingSettings";

vi.mock("../../lib/ipc", () => ({
  defaultSaveFolder: vi.fn(async () => "/Users/me/Pictures/Freezr"),
  pickFolder: vi.fn(async () => "/Volumes/Work/caps"),
  setSettings: vi.fn(async () => ({})),
}));

function settings(saving: Partial<Settings["saving"]> = {}): Settings {
  return {
    shortcuts: {
      captureRegion: "",
      captureScrolling: "",
      record: "",
      captureText: "",
      captureWindow: "",
      openHistory: "",
    },
    saving: {
      directory: null,
      format: "png",
      jpgQuality: 90,
      alsoCopy: false,
      standardSize: false,
      ...saving,
    },
    history: { enabled: true, retention: "days30" },
    recording: { fps: 12, maxSeconds: 60, maxWidth: 1280 },
    annotation: { tools: {}, includeRulersInExport: true, toolbarStyle: "island" },
    appearance: { accent: null },
    advanced: { showDockIcon: false, debugLatencyOverlay: false },
  };
}

describe("SavingSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the default folder with ~ and no reset button", async () => {
    render(<SavingSettings settings={settings()} />);
    expect(await screen.findByText("~/Pictures/Freezr")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use default" })).not.toBeInTheDocument();
  });

  it("chooses a folder with the native picker and saves it", async () => {
    const onChanged = vi.fn();
    render(<SavingSettings settings={settings()} onChanged={onChanged} />);
    await userEvent.click(screen.getByRole("button", { name: "Choose folder…" }));
    expect(ipc.pickFolder).toHaveBeenCalled();
    expect(ipc.setSettings).toHaveBeenCalledWith({ saving: { directory: "/Volumes/Work/caps" } });
    expect(onChanged).toHaveBeenCalled();
  });

  it("does nothing when the picker is cancelled", async () => {
    vi.mocked(ipc.pickFolder).mockResolvedValueOnce(null);
    render(<SavingSettings settings={settings()} />);
    await userEvent.click(screen.getByRole("button", { name: "Choose folder…" }));
    expect(ipc.setSettings).not.toHaveBeenCalled();
  });

  it("resets a custom folder to the default", async () => {
    render(<SavingSettings settings={settings({ directory: "/tmp/caps" })} />);
    expect(screen.getByText("/tmp/caps")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use default" }));
    expect(ipc.setSettings).toHaveBeenCalledWith({ saving: { directory: null } });
  });

  it("switches format; quality appears only for JPG", async () => {
    const { rerender } = render(<SavingSettings settings={settings()} />);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "JPG" }));
    expect(ipc.setSettings).toHaveBeenCalledWith({ saving: { format: "jpg" } });
    rerender(<SavingSettings settings={settings({ format: "jpg" })} />);
    expect(screen.getByRole("slider")).toHaveValue("90");
    expect(screen.getByText("90%")).toBeInTheDocument();
  });

  it("toggles 'Also copy to clipboard after saving'", async () => {
    render(<SavingSettings settings={settings()} />);
    await userEvent.click(screen.getByRole("checkbox", { name: /also copy/i }));
    expect(ipc.setSettings).toHaveBeenCalledWith({ saving: { alsoCopy: true } });
  });

  it("toggles standard size for Retina screenshots and explains it", async () => {
    render(<SavingSettings settings={settings()} />);
    const box = screen.getByRole("checkbox", { name: /screenshots at standard size/ });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/Half width and height on 2× displays/);
    await userEvent.click(box);
    expect(ipc.setSettings).toHaveBeenCalledWith({ saving: { standardSize: true } });
  });

  it("shows an error when saving the setting fails", async () => {
    vi.mocked(ipc.setSettings).mockRejectedValueOnce("Could not save settings: disk full");
    render(<SavingSettings settings={settings()} />);
    await userEvent.click(screen.getByRole("checkbox", { name: /also copy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
  });
});

describe("shortPath", () => {
  it("replaces the home folder with ~", () => {
    expect(shortPath("/Users/me/Pictures/Freezr", "/Users/me")).toBe("~/Pictures/Freezr");
    expect(shortPath("/Users/meg/x", "/Users/me")).toBe("/Users/meg/x");
    expect(shortPath("C:\\Users\\me\\Pictures", null)).toBe("C:\\Users\\me\\Pictures");
  });
});
