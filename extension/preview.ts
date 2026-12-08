import { markTarget } from "../viewer/screenshot-view";
import type { Screenshot } from "../shared";

export function preview(
  shot: Screenshot | undefined,
  runId: string,
  index: number,
) {
  const view = document.createElement("details");
  const caption = document.createElement("summary");
  caption.textContent =
    shot && !("reason" in shot) ? "View screenshot" : "Screenshot unavailable";
  view.append(caption);
  view.ontoggle = async () => {
    if (!view.open || view.childElementCount > 1) return;
    if (!shot || "reason" in shot) {
      view.append(
        document.createTextNode(
          shot?.reason ?? "No image was recorded for this step.",
        ),
      );
      return;
    }
    const data =
      "data" in shot
        ? shot.data
        : (await chrome.storage.local.get(shot.imageId))[shot.imageId];
    if (typeof data !== "string") {
      view.append(document.createTextNode("The stored image is unavailable."));
      return;
    }
    const frame = document.createElement("a");
    frame.className = "step-image";
    frame.href =
      "inspector.html?" +
      new URLSearchParams({ run: runId, step: String(index) });
    frame.target = "_blank";
    frame.rel = "noopener";
    const image = new Image();
    image.src = data;
    image.alt = "";
    const mark = document.createElement("span");
    markTarget(mark, shot);
    const caption = document.createElement("b");
    caption.textContent = "Expand screenshot ↗";
    frame.append(image, mark, caption);
    view.append(frame);
  };
  return view;
}
