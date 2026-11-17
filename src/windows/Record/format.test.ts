import { describe, expect, it } from "vitest";
import { formatBytes, formatClock, formatSeconds } from "./format";

describe("recording formats", () => {
  it("shows the timer as m:ss", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(7_999)).toBe("0:07");
    expect(formatClock(60_000)).toBe("1:00");
    expect(formatClock(125_400)).toBe("2:05");
    expect(formatClock(-5)).toBe("0:00");
  });

  it("shows durations with one decimal", () => {
    expect(formatSeconds(10_250)).toBe("10.3 s");
    expect(formatSeconds(500)).toBe("0.5 s");
  });

  it("shows file sizes in B, KB or MB", () => {
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(150 * 1024)).toBe("150 KB");
    expect(formatBytes(1.45 * 1024 * 1024)).toBe("1.4 MB");
  });
});
