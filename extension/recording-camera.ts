// Take one frame per recorded action. The content script pauses inside the
// trusted event handler, so its original default action can navigate normally.
import type { Screenshot } from "../shared";
import type { FrameLayout } from "./frame";
import { capturePixels, maskScreenshot } from "./screenshots";

type Pause = {
  callFrames: {
    callFrameId: string;
    functionName: string;
    location: { scriptId: string };
  }[];
};
type FrameRequest = { token: string; id: string; layout: FrameLayout };
const missing: Screenshot = {
  reason: "The recording frame was unavailable or changed during capture.",
};
let active: { tab: number; token: string; values: Set<string> } | undefined;
const scripts = new Set<string>();
const frames = new Map<string, Promise<Screenshot>>();

export async function startCamera(tab: number) {
  await chrome.debugger.attach({ tabId: tab }, "1.3");
  active = { tab, token: crypto.randomUUID(), values: new Set() };
  try {
    await chrome.debugger.sendCommand({ tabId: tab }, "Debugger.enable");
  } catch (error) {
    await stopCamera();
    throw error;
  }
}
export function cameraState(tab: number) {
  return active?.tab === tab ? active : undefined;
}
export async function stopCamera() {
  const camera = active;
  active = undefined;
  scripts.clear();
  frames.clear();
  if (camera)
    await chrome.debugger.detach({ tabId: camera.tab }).catch(() => {});
}

export async function takeFrame(id: string | undefined) {
  const frame = id && frames.get(id);
  if (id) frames.delete(id);
  return frame ? await frame : missing;
}

async function capturePause(source: chrome.debugger.Debuggee, event: Pause) {
  const top = event.callFrames[0];
  const command = (method: string, params = {}) =>
    chrome.debugger.sendCommand(source, method, params);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (
      !active ||
      top?.functionName !== "pauseForStepImage" ||
      !scripts.has(top.location.scriptId)
    )
      return;
    const { result } = (await command("Debugger.evaluateOnCallFrame", {
      callFrameId: top.callFrameId,
      expression: "arguments[0]",
      returnByValue: true,
      throwOnSideEffect: true,
      timeout: 500,
    })) as { result: { value?: FrameRequest } };
    const request = result.value;
    if (!request || request.token !== active?.token) return;
    const png = await Promise.race([
      capturePixels(source.tabId!),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("Capture timed out")), 1500);
      }),
    ]);
    // Encoding can finish after the page resumes. Only the matching action
    // can claim these sanitized pixels, using its one-time id.
    if (request.token !== active?.token) return;
    frames.set(
      request.id,
      maskScreenshot(png, request.layout).catch(() => missing),
    );
  } finally {
    clearTimeout(timer);
    await command("Debugger.resume").catch(() => {});
  }
}

chrome.debugger.onEvent.addListener((source, method, data) => {
  if (!active || source.tabId !== active.tab) return;
  if (method === "Debugger.scriptParsed") {
    const script = data as {
      url: string;
      scriptId: string;
      hasSourceURL?: boolean;
    };
    if (!script.hasSourceURL && script.url === chrome.runtime.getURL("page.js"))
      scripts.add(script.scriptId);
  }
  if (method === "Debugger.paused")
    void capturePause(source, data as Pause).catch(() => {});
});
