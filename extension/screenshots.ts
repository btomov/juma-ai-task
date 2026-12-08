import type { Screenshot, Target } from "../shared";
import type { FrameLayout } from "./frame";

interface CaptureOptions {
  privateText?: boolean;
  target?: Target;
  origin?: string;
}
// Raw pixels exist only while this function is running. Mask at full resolution
// before resizing so edge interpolation cannot bring masked pixels back.
async function capture(
  tabId: number,
  options: CaptureOptions,
): Promise<Screenshot | undefined> {
  const measure = (): Promise<FrameLayout | null> =>
    chrome.tabs.sendMessage(tabId, {
      type: "measureFrame",
      ...options,
    });
  const before = await measure();
  if (
    !before?.documentId ||
    (options.origin && before.origin !== options.origin)
  )
    return;
  const shot = (await chrome.debugger.sendCommand(
    { tabId },
    "Page.captureScreenshot",
    {
      format: "png",
      captureBeyondViewport: false,
    },
  )) as { data: string };
  const after = await measure();
  if (JSON.stringify(before) !== JSON.stringify(after)) return;
  const sourceImage = await fetch("data:image/png;base64," + shot.data);
  const bitmap = await createImageBitmap(await sourceImage.blob());
  try {
    const { width, height, masks } = before;
    const source = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = source.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    ctx.scale(bitmap.width / width, bitmap.height / height);
    ctx.fillStyle = "#b8c2c0";
    for (const [x, y, w, h] of masks) ctx.fillRect(x - 4, y - 4, w + 8, h + 8);
    const scale = Math.min(1, 1200 / width, 900 / height);
    const small = new OffscreenCanvas(
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    );
    small.getContext("2d")!.drawImage(source, 0, 0, small.width, small.height);
    const blob = await small.convertToBlob({
      type: "image/webp",
      quality: 0.75,
    });
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { data, width, height, target: before.target };
  } finally {
    bitmap.close();
  }
}

export async function runScreenshot(
  tab: number,
  options: CaptureOptions,
): Promise<Screenshot> {
  if (options.privateText)
    return { reason: "Screenshot withheld because an earlier typed value was excluded from saved recordings and exports." };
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
    reason:
      "The view changed, was unavailable, or contained a visible credential.",
  };
}
