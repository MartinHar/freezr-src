import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../../lib/ipc";
import type { RecordStatus } from "../../lib/ipc";
import { RecordControl } from "./RecordControl";

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();

vi.mock("../../lib/ipc", () => ({
  getRecordingStatus: vi.fn(async () => null),
  getSettings: vi.fn(async () => ({ shortcuts: { record: "Alt+Shift+R" } })),
  stopRecording: vi.fn(async () => {}),
  cancelRecording: vi.fn(async () => {}),
  onWindowEvent: vi.fn(async (event: string, handler: Handler) => {
    handlers.set(event, handler);
    return () => handlers.delete(event);
  }),
}));

const RECORDING: RecordStatus = {
  phase: "recording",
  elapsedMs: 7_000,
  maxMs: 60_000,
  done: 0,
  total: 0,
  result: null,
  message: null,
};

async function emit(status: RecordStatus) {
  await vi.waitFor(() => expect(handlers.has("recording-status")).toBe(true));
  await act(async () => handlers.get("recording-status")?.(status));
}

describe("RecordControl", () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
  });

  it("shows the timer against the limit", async () => {
    render(<RecordControl />);
    await emit(RECORDING);
    expect(screen.getByRole("timer")).toHaveTextContent("0:07 / 1:00");
  });

  it("waits for the first frame before Stop works", async () => {
    render(<RecordControl />);
    await emit({ ...RECORDING, phase: "starting", elapsedMs: 0 });
    expect(screen.getByRole("timer")).toHaveTextContent("Starting…");
    expect(screen.getByRole("button", { name: /Stop/ })).toBeDisabled();
  });

  it("Stop and Discard call Rust", async () => {
    const user = userEvent.setup();
    render(<RecordControl />);
    await emit(RECORDING);
    await user.click(screen.getByRole("button", { name: /Stop/ }));
    expect(ipc.stopRecording).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Discard recording" }));
    expect(ipc.cancelRecording).toHaveBeenCalled();
  });
});
