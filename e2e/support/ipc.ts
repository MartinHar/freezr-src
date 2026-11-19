import type { Page } from "@playwright/test";

/**
 * Typed view of the harness IPC mock (`window.__ipc`, see e2e/harness/ipc.mock.ts).
 * Every command the UI sends is recorded there; tests read it through this class.
 */
export class Ipc {
  constructor(private readonly page: Page) {}

  /** Arguments of every call of `command`, oldest first. */
  calls<T extends unknown[] = unknown[]>(command: string): Promise<T[]> {
    return this.page.evaluate(
      (n) => window.__ipc.calls.filter((c) => c.name === n).map((c) => c.args),
      command,
    ) as Promise<T[]>;
  }

  async count(command: string): Promise<number> {
    return (await this.calls(command)).length;
  }

  /** Send an event to the page, as Rust would (`window-event`). */
  emit(event: string, payload: unknown = null): Promise<void> {
    return this.page.evaluate(([e, p]) => window.__ipc.emit(e as string, p), [event, payload]);
  }

  /** Make the next call of `command` fail with `message`. */
  failNext(command: string, message: string): Promise<void> {
    return this.page.evaluate(([c, m]) => void (window.__ipc.failNext[c] = m), [command, message]);
  }

  /** RGBA of the last image sent to copyImage / saveImage, in the image's own coordinates. */
  exportedPixel(x: number, y: number): Promise<number[]> {
    return this.page.evaluate(
      ([x, y]) => {
        const img = window.__ipc.lastImage!;
        const i = (y * img.width + x) * 4;
        return Array.from(img.data.slice(i, i + 4));
      },
      [x, y],
    );
  }

  /** The last exported image (copyImage / saveImage) encoded as PNG, for snapshot comparison. */
  async exportedPng(): Promise<Buffer> {
    const dataUrl = await this.page.evaluate(() => {
      const img = window.__ipc.lastImage!;
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const data = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
      canvas.getContext("2d")!.putImageData(data, 0, 0);
      return canvas.toDataURL("image/png");
    });
    return Buffer.from(dataUrl.split(",")[1], "base64");
  }
}
