import { act, fireEvent, render, screen } from "@testing-library/react";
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
    annotation: { tools: {}, includeRulersInExport: true, toolbarStyle: "island" },
  })),
  startScrollingCapture: vi.fn(async () => {}),
  startRecording: vi.fn(async () => {}),
  onRecordHotkey: vi.fn(async (handler: () => void) => {
    handlers.set("record-hotkey", () => handler());
    return () => handlers.delete("record-hotkey");
  }),
  onScrollHotkey: vi.fn(async (handler: () => void) => {
    handlers.set("scroll-hotkey", () => handler());
    return () => handlers.delete("scroll-hotkey");
  }),
  onTextHotkey: vi.fn(async (handler: () => void) => {
    handlers.set("text-hotkey", () => handler());
    return () => handlers.delete("text-hotkey");
  }),
  copyImageText: vi.fn(async () => {}),
  getWindowRects: vi.fn(async () => null),
  onWindowHotkey: vi.fn(async () => () => {}),
  recognizeWords: vi.fn(async () => []),
  recognizeScreenWords: vi.fn(async () => []),
  copySelectedText: vi.fn(async () => {}),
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
  recording: false,
  text: false,
  window: false,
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

  describe("recording", () => {
    const RECORD_META: FrameMeta = {
      ...META,
      width: 400,
      height: 300,
      drawnNatively: true,
      recording: true,
      showLatency: false,
    };

    async function selectAllAndConfirm() {
      render(<Overlay displayId={1} />);
      await emit("capture-ready", RECORD_META);
      expect(await screen.findByTestId("scroll-hint")).toHaveTextContent("Record GIF");
      fireEvent.keyDown(window, { key: "a", metaKey: true, ctrlKey: true });
      vi.useFakeTimers();
      fireEvent.keyDown(window, { key: "Enter" });
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("counts down 3-2-1, then records the selection", async () => {
      await selectAllAndConfirm();
      expect(screen.getByTestId("countdown")).toHaveTextContent("3");
      await act(async () => vi.advanceTimersByTime(1000));
      expect(screen.getByTestId("countdown")).toHaveTextContent("2");
      expect(ipc.startRecording).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(1000));
      expect(screen.getByTestId("countdown")).toHaveTextContent("1");
      await act(async () => vi.advanceTimersByTime(1000));
      expect(ipc.startRecording).toHaveBeenCalledWith({
        displayId: 1,
        x: 0,
        y: 0,
        width: 400,
        height: 300,
      });
      expect(screen.queryByTestId("countdown")).not.toBeInTheDocument();
    });

    it("Esc during the countdown keeps the overlay and the selection", async () => {
      await selectAllAndConfirm();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("countdown")).not.toBeInTheDocument();
      await act(async () => vi.advanceTimersByTime(4000));
      expect(ipc.startRecording).not.toHaveBeenCalled();
      expect(ipc.cancelCapture).not.toHaveBeenCalled();
      expect(screen.getByTestId("selection")).toHaveAttribute("data-width", "400");
    });

    it("the record hotkey records the current selection", async () => {
      // ⌘A opens the editor (toolbar on selection); jsdom has no 2D canvas.
      const noop = new Proxy({}, { get: () => () => {} });
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        noop as unknown as CanvasRenderingContext2D,
      );
      render(<Overlay displayId={1} />);
      await emit("capture-ready", { ...RECORD_META, recording: false });
      fireEvent.keyDown(window, { key: "a", metaKey: true, ctrlKey: true });
      await emit("record-hotkey", null);
      expect(screen.getByTestId("countdown")).toHaveTextContent("3");
    });
  });
});
