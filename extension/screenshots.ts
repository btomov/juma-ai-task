import type { Screenshot, Target } from "../shared";
import type { FrameLayout, FrameMeasurement } from "./frame";

interface CaptureOptions {
  excludedValues: string[];
  sharedValues: string[];
  target?: Target;
  origin?: string;
}
// Raw pixels exist only while this function is running. Mask at full resolution
// before resizing so edge interpolation cannot bring masked pixels back.
async function capture(
  tabId: number,
  options: CaptureOptions,
): Promise<Screenshot | undefined> {
  const measure = (): Promise<FrameMeasurement | null> =>
    chrome.tabs.sendMessage(tabId, {
      type: "measureFrame",
      ...options,
    });
  const before = await measure();
  if (before && "reason" in before) return before;
  if (
    !before?.documentId ||
    (options.origin && before.origin !== options.origin)
  )
    return;
  const png = await capturePixels(tabId);
  const after = await measure();
  if (after && "reason" in after) return after;
  if (JSON.stringify(before) !== JSON.stringify(after)) return;
  return maskScreenshot(png, before);
}

export async function capturePixels(tabId: number) {
  const shot = (await chrome.debugger.sendCommand(
    { tabId },
    "Page.captureScreenshot",
    {
      format: "png",
      captureBeyondViewport: false,
    },
  )) as { data: string };
  return shot.data;
}

export async function maskScreenshot(
  png: string,
  layout: FrameLayout,
): Promise<Screenshot> {
  const sourceImage = await fetch("data:image/png;base64," + png);
  const bitmap = await createImageBitmap(await sourceImage.blob());
  try {
    const { width, height, masks } = layout;
    const source = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = source.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    ctx.scale(bitmap.width / width, bitmap.height / height);
    ctx.fillStyle = "#b8c2c0";
    for (const [x, y, w, h] of masks) ctx.fillRect(x - 4, y - 4, w + 8, h + 8);
    // Keep fine text readable when the screenshot is opened in its own tab.
    const scale = Math.min(1, 2560 / bitmap.width, 1600 / bitmap.height);
    let output = source;
    if (scale < 1) {
      output = new OffscreenCanvas(
        Math.max(1, Math.round(bitmap.width * scale)),
        Math.max(1, Math.round(bitmap.height * scale)),
      );
      output.getContext("2d")!.drawImage(source, 0, 0, output.width, output.height);
    }
    const blob = await output.convertToBlob({
      type: "image/webp",
      quality: 0.85,
    });
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { data, width, height, target: layout.target };
  } finally {
    bitmap.close();
  }
}

export async function runScreenshot(
  tab: number,
  options: CaptureOptions,
): Promise<Screenshot> {
  try {
    await chrome.tabs.sendMessage(tab, { type: "captureMode", hidden: true });
    const frame = await capture(tab, options);
    if (frame) return frame;
  } catch {
    /* A closed or navigating tab has no dependable image. */
  } finally {
    await chrome.tabs
      .sendMessage(tab, { type: "captureMode", hidden: false })
      .catch(() => {});
  }
  return {
    reason: "The page was unavailable or changed during capture.",
  };
}
