import type { Box, Screenshot, Target } from "../shared";
import type { FrameLayout, FramePoint } from "./frame";

type Frame = { layout: FrameLayout; data: string };
export const withheld = (reason: string): Screenshot => ({ reason });
const unavailable = () =>
  withheld("No stable, privacy-checked view was available.");

interface CaptureOptions {
  recording?: boolean;
  privateText?: boolean;
  target?: Target;
  origin?: string;
}
// Raw pixels exist only while this function is running. Mask at full resolution
// before resizing so edge interpolation cannot bring masked pixels back.
async function capture(
  tabId: number,
  options: CaptureOptions,
): Promise<Frame | undefined> {
  const measure = (): Promise<FrameLayout | null> =>
    chrome.tabs.sendMessage(tabId, {
      type: "measureFrame",
      ...options,
    });
  const before = await measure();
  if (!before?.stamp || (options.origin && before.origin !== options.origin))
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
    return { data, layout: before };
  } finally {
    bitmap.close();
  }
}

function evidence(frame: Frame, target?: Box): Screenshot {
  const { width, height } = frame.layout;
  return { data: frame.data, width, height, target };
}

export async function runScreenshot(
  tab: number,
  options: CaptureOptions,
): Promise<Screenshot> {
  try {
    await chrome.tabs.sendMessage(tab, { type: "captureMode", hidden: true });
    const frame = await capture(tab, options);
    if (frame) return evidence(frame, frame.layout.target);
  } catch {
    /* A closed or navigating tab has no dependable image. */
  } finally {
    await chrome.tabs
      .sendMessage(tab, { type: "captureMode", hidden: false })
      .catch(() => {});
  }
  return unavailable();
}

// Keep the most recent sanitized view from before a user's click. A navigation
// can destroy the document before the worker receives the click event.
export function recordingCamera(tabId: number) {
  let latest: Frame | undefined;
  const pressed = new Map<string, Screenshot>();
  let pending: Promise<void> | undefined;
  let closed = false;
  function refresh() {
    if (!pending && !closed) {
      pending = capture(tabId, { recording: true })
        .then((frame) => {
          if (!closed) latest = frame;
        })
        .catch(() => {
          latest = undefined;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }
  function matching(point: FramePoint | undefined): Screenshot | undefined {
    if (
      point &&
      latest?.layout.stamp === point.stamp &&
      JSON.stringify(latest.layout.targets[point.id]) ===
        JSON.stringify(point.box)
    )
      return evidence(latest, point.box);
  }
  const timer = setInterval(refresh, 700);
  return {
    tabId,
    refresh,
    remember(point: FramePoint) {
      const shot = matching(point);
      if (!shot) return;
      if (pressed.size >= 3) pressed.delete(pressed.keys().next().value!);
      pressed.set(JSON.stringify(point), shot);
    },
    async at(point: FramePoint, currentPoint: FramePoint): Promise<Screenshot> {
      const saved =
        pressed.get(JSON.stringify(point)) ??
        matching(point) ??
        matching(currentPoint);
      if (saved) return saved;
      await refresh();
      return matching(currentPoint) ?? unavailable();
    },
    close() {
      closed = true;
      clearInterval(timer);
      latest = undefined;
    },
  };
}
