import { describe, expect, it } from "vitest";
import { frameUrl } from "./ipc";

describe("frameUrl", () => {
  it("uses the freezr:// scheme on macOS", () => {
    expect(frameUrl(69733382, 3, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(
      "freezr://localhost/frame/69733382?v=3",
    );
  });

  it("uses http://freezr.localhost on Windows", () => {
    expect(frameUrl(5, 1, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "http://freezr.localhost/frame/5?v=1",
    );
  });
});
