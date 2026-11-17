import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../../lib/ipc";
import type { ScrollStatus } from "../../lib/ipc";
import { ScrollPanel } from "./ScrollPanel";

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();

vi.mock("../../lib/ipc", () => ({
  scrollUrl: (kind: string, v: number) => `freezr://localhost/scroll/${kind}?v=${v}`,
  getScrollStatus: vi.fn(async () => null),
  captureScrollStep: vi.fn(async () => {}),
  undoScrollStep: vi.fn(async () => {}),
  finishScrollingCapture: vi.fn(async () => {}),
  cancelScrollingCapture: vi.fn(async () => {}),
  onWindowEvent: vi.fn(async (event: string, handler: Handler) => {
    handlers.set(event, handler);
    return () => handlers.delete(event);
  }),
}));

const READY: ScrollStatus = {
  steps: 3,
  width: 1200,
  height: 4210,
  maxHeight: 30000,
  busy: false,
  message: null,
  error: false,
  preview: null,
  keysOk: true,
  scaleFactor: 2,
};

async function emit(status: ScrollStatus) {
  await act(async () => handlers.get("scroll-status")?.(status));
}

describe("ScrollPanel", () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
  });

  it("shows the step count, the size and the next action", async () => {
    render(<ScrollPanel />);
    await emit(READY);
    expect(screen.getByText("3 steps")).toBeInTheDocument();
    expect(screen.getByText("1200 × 4210")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("press Space");
  });

  it("the buttons do what the keys do", async () => {
    const user = userEvent.setup();
    render(<ScrollPanel />);
    await emit(READY);
    await user.click(screen.getByRole("button", { name: /Next step/ }));
    await user.click(screen.getByRole("button", { name: /Undo step/ }));
    await user.click(screen.getByRole("button", { name: /Finish/ }));
    await user.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(ipc.captureScrollStep).toHaveBeenCalledTimes(1);
    expect(ipc.undoScrollStep).toHaveBeenCalledTimes(1);
    expect(ipc.finishScrollingCapture).toHaveBeenCalledTimes(1);
    expect(ipc.cancelScrollingCapture).toHaveBeenCalledTimes(1);
  });

  it("disables stepping while a capture runs and before the first frame", async () => {
    render(<ScrollPanel />);
    await emit({ ...READY, steps: 0, busy: true, message: "Taking the first capture…" });
    expect(screen.getByText("Starting…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Next step/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Finish/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Cancel/ })).toBeEnabled();
  });

  it("shows stitch errors as alerts", async () => {
    render(<ScrollPanel />);
    await emit({
      ...READY,
      error: true,
      message: "No overlap found. Scroll back a little and press Space again.",
    });
    expect(screen.getByRole("alert")).toHaveTextContent("No overlap found");
  });

  it("says when the keys could not be set up", async () => {
    render(<ScrollPanel />);
    await emit({ ...READY, keysOk: false });
    expect(screen.getByRole("alert")).toHaveTextContent("Use the buttons");
  });

  it("uses the status that was sent before the window loaded", async () => {
    vi.mocked(ipc.getScrollStatus).mockResolvedValueOnce({ ...READY, steps: 1 });
    render(<ScrollPanel />);
    expect(await screen.findByText("1 step")).toBeInTheDocument();
  });
});
