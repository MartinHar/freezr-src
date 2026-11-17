import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../../lib/ipc";
import type { RecordStatus } from "../../lib/ipc";
import { RecordResult } from "./RecordResult";

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();

vi.mock("../../lib/ipc", () => ({
  recordingUrl: (v: number) => `freezr://localhost/rec/result.gif?v=${v}`,
  getRecordingStatus: vi.fn(async () => null),
  saveRecording: vi.fn(async () => "/Users/me/Pictures/Freezr/rec.gif"),
  copyRecordingFile: vi.fn(async () => {}),
  cancelRecording: vi.fn(async () => {}),
  onWindowEvent: vi.fn(async (event: string, handler: Handler) => {
    handlers.set(event, handler);
    return () => handlers.delete(event);
  }),
}));

vi.mock("../../lib/shortcut", () => ({ detectPlatform: () => "mac" }));

const ENCODING: RecordStatus = {
  phase: "encoding",
  elapsedMs: 10_000,
  maxMs: 60_000,
  done: 0,
  total: 40,
  result: null,
  message: null,
};

const READY: RecordStatus = {
  ...ENCODING,
  phase: "ready",
  done: 40,
  result: {
    version: 3,
    width: 800,
    height: 600,
    bytes: 1.4 * 1024 * 1024,
    durationMs: 10_200,
    frames: 37,
  },
};

async function emit(event: string, payload: unknown) {
  await vi.waitFor(() => expect(handlers.has(event)).toBe(true));
  await act(async () => handlers.get(event)?.(payload));
}

describe("RecordResult", () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
  });

  it("shows encoding progress", async () => {
    render(<RecordResult />);
    await emit("recording-status", ENCODING);
    await emit("recording-progress", { done: 10, total: 40 });
    expect(screen.getByText("Creating GIF… 25%")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "25");
  });

  it("shows the looping preview, size and file size", async () => {
    render(<RecordResult />);
    await emit("recording-status", READY);
    expect(screen.getByRole("img")).toHaveAttribute("src", "freezr://localhost/rec/result.gif?v=3");
    expect(screen.getByTestId("rr-info")).toHaveTextContent("800 × 600 · 10.2 s · 1.4 MB");
  });

  it("shows the maximum-length notice", async () => {
    render(<RecordResult />);
    await emit("recording-status", { ...READY, message: "Recording stopped at the 60 s limit." });
    expect(screen.getByText("Recording stopped at the 60 s limit.")).toBeInTheDocument();
  });

  it("buttons and keys save, save as, copy and discard", async () => {
    const user = userEvent.setup();
    render(<RecordResult />);
    await emit("recording-status", READY);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(ipc.saveRecording).toHaveBeenLastCalledWith(false);
    await user.click(screen.getByRole("button", { name: "Save as…" }));
    expect(ipc.saveRecording).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Copy file" }));
    expect(ipc.copyRecordingFile).toHaveBeenCalledTimes(1);
    await user.keyboard("{Meta>}s{/Meta}");
    expect(ipc.saveRecording).toHaveBeenCalledTimes(3);
    await user.keyboard("{Meta>}{Shift>}s{/Shift}{/Meta}");
    expect(ipc.saveRecording).toHaveBeenLastCalledWith(true);
    await user.keyboard("{Meta>}c{/Meta}");
    expect(ipc.copyRecordingFile).toHaveBeenCalledTimes(2);
    await user.keyboard("{Escape}");
    expect(ipc.cancelRecording).toHaveBeenCalled();
  });

  it("shows a save error and stays open", async () => {
    vi.mocked(ipc.saveRecording).mockRejectedValueOnce("Freezr cannot write to ~/Pictures.");
    const user = userEvent.setup();
    render(<RecordResult />);
    await emit("recording-status", READY);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("cannot write");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("a failed recording explains why and can be closed", async () => {
    const user = userEvent.setup();
    render(<RecordResult />);
    await emit("recording-status", {
      ...ENCODING,
      phase: "failed",
      message: "The display was disconnected, so the recording stopped.",
    });
    expect(screen.getByRole("alert")).toHaveTextContent("disconnected");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(ipc.cancelRecording).toHaveBeenCalled();
  });
});
