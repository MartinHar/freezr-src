import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrameMeta } from "../../lib/ipc";
import * as ipc from "../../lib/ipc";
import { Overlay } from "./Overlay";

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();

vi.mock("../../lib/ipc", () => ({
  frameUrl: (id: number, session: number) => `freezr://localhost/frame/${id}?v=${session}`,
  cancelCapture: vi.fn(async () => {}),
  claimSelection: vi.fn(async () => {}),
  getSettings: vi.fn(async () => ({
    shortcuts: { captureScrolling: "Alt+Shift+S" },
    annotation: { tools: {}, includeRulersInExport: true },
  })),
  startScrollingCapture: vi.fn(async () => {}),
  onScrollHotkey: vi.fn(async (handler: () => void) => {
    handlers.set("scroll-hotkey", () => handler());
    return () => handlers.delete("scroll-hotkey");
  }),
  setSettings: vi.fn(async () => ({})),
  copyText: vi.fn(async () => {}),
  getFrozenFrame: vi.fn(async () => null),
  overlayReady: vi.fn(async () => {}),
  overlayPainted: vi.fn(async () => 42.4),
  overlayFailed: vi.fn(async () => {}),
  onWindowEvent: vi.fn(async (event: string, handler: Handler) => {
    handlers.set(event, handler);
    return () => handlers.delete(event);
  }),
}));

const META: FrameMeta = {
  session: 7,
  displayId: 1,
  width: 2,
  height: 1,
  scaleFactor: 2,
  showLatency: true,
  drawnNatively: false,
  scrolling: false,
};

const putImageData = vi.fn();

// jsdom has no canvas or ImageData; provide just enough.
class FakeImageData {
  constructor(
    public data: Uint8ClampedArray,
    public width: number,
    public height: number,
  ) {}
}

function mockFetch(bytes: number[] | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      bytes
        ? { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(bytes).buffer }
        : { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) },
    ),
  );
}

async function emit(event: string, payload: unknown) {
  await vi.waitFor(() => expect(handlers.has(event)).toBe(true));
  await act(async () => handlers.get(event)?.(payload));
}

describe("Overlay", () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    vi.stubGlobal("ImageData", FakeImageData);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      putImageData,
    } as unknown as CanvasRenderingContext2D);
    mockFetch([1, 2, 3, 255, 4, 5, 6, 255]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws the frame in device pixels, then asks to be shown, then reports the paint", async () => {
    render(<Overlay displayId={1} />);
    await emit("capture-ready", META);

    expect(fetch).toHaveBeenCalledWith("freezr://localhost/frame/1?v=7");
    const canvas = screen.getByLabelText("Frozen screen") as HTMLCanvasElement;
    expect([canvas.width, canvas.height]).toEqual([2, 1]);
    const image = putImageData.mock.calls[0][0] as FakeImageData;
    expect(Array.from(image.data)).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);

    expect(ipc.overlayReady).toHaveBeenCalledWith(1, 7);
    await vi.waitFor(() =>
      expect(ipc.overlayPainted).toHaveBeenCalledWith(1, 7, {
        fetchMs: expect.any(Number),
        drawMs: expect.any(Number),
      }),
    );
    expect(vi.mocked(ipc.overlayReady).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(ipc.overlayPainted).mock.invocationCallOrder[0],
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Capture latency: 42 ms");
  });

  it("does not fetch or draw a frame macOS already shows natively", async () => {
    render(<Overlay displayId={1} />);
    await emit("capture-ready", { ...META, drawnNatively: true });

    await vi.waitFor(() =>
      expect(ipc.overlayPainted).toHaveBeenCalledWith(1, 7, { fetchMs: 0, drawMs: 0 }),
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(putImageData).not.toHaveBeenCalled();
    expect(ipc.overlayReady).not.toHaveBeenCalled();
    expect(await screen.findByRole("status")).toHaveTextContent("Capture latency: 42 ms");
  });

  it("hides the latency badge when the setting is off", async () => {
    render(<Overlay displayId={1} />);
    await emit("capture-ready", { ...META, showLatency: false });
    await vi.waitFor(() => expect(ipc.overlayPainted).toHaveBeenCalled());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows a frame that was frozen before the window loaded", async () => {
    vi.mocked(ipc.getFrozenFrame).mockResolvedValueOnce(META);
    render(<Overlay displayId={1} />);
    await vi.waitFor(() => expect(ipc.overlayReady).toHaveBeenCalledWith(1, 7));
    expect(ipc.getFrozenFrame).toHaveBeenCalledWith(1);
  });

  it("Esc cancels the capture", async () => {
    const user = userEvent.setup();
    render(<Overlay displayId={1} />);
    await user.keyboard("{Escape}");
    expect(ipc.cancelCapture).toHaveBeenCalled();
  });

  it("reports a frame that cannot be loaded instead of failing silently", async () => {
    mockFetch(null);
    render(<Overlay displayId={1} />);
    await emit("capture-ready", META);
    await vi.waitFor(() => expect(ipc.overlayFailed).toHaveBeenCalled());
    expect(String(vi.mocked(ipc.overlayFailed).mock.calls[0][0])).toContain("404");
    expect(ipc.overlayReady).not.toHaveBeenCalled();
  });

  it("rejects a frame with the wrong size", async () => {
    mockFetch([1, 2, 3]);
    render(<Overlay displayId={1} />);
    await emit("capture-ready", META);
    await vi.waitFor(() => expect(ipc.overlayFailed).toHaveBeenCalled());
    expect(ipc.overlayReady).not.toHaveBeenCalled();
  });

  it("clears the badge and the canvas when the capture is cancelled", async () => {
    render(<Overlay displayId={1} />);
    await emit("capture-ready", META);
    expect(await screen.findByRole("status")).toBeInTheDocument();

    await emit("capture-cancelled", null);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    const canvas = screen.getByLabelText("Frozen screen") as HTMLCanvasElement;
    expect([canvas.width, canvas.height]).toEqual([1, 1]);
  });

  it("ignores a second capture-ready for the same session", async () => {
    render(<Overlay displayId={1} />);
    await emit("capture-ready", META);
    await vi.waitFor(() => expect(ipc.overlayPainted).toHaveBeenCalled());
    await emit("capture-ready", META);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
