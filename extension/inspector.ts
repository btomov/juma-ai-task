import { enlargeScreenshot } from "../viewer/screenshot-view";
import type { Result } from "../shared";

async function openStep() {
  const params = new URLSearchParams(location.search);
  const key = "run_" + params.get("run");
  const index = Number(params.get("step"));
  const run = (await chrome.storage.local.get(key))[key] as Result | undefined;
  const step = run?.steps?.[index];
  const shot = step?.screenshot;
  if (!step || !shot || "reason" in shot) throw Error();
  const data =
    "data" in shot
      ? shot.data
      : (await chrome.storage.local.get(shot.imageId))[shot.imageId];
  if (typeof data !== "string") throw Error();
  const title = "Step " + (index + 1) + " · " + step.action;
  document.title = title + " · Show Me Once";
  document.querySelector("p")!.hidden = true;
  enlargeScreenshot(data, shot, title, () => window.close());
}

void openStep().catch(() => {
  document.querySelector("p")!.textContent =
    "This screenshot is no longer available in run history.";
});
