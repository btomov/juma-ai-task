import type { Screenshot } from "../shared";

export function preview(shot?: Screenshot) {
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
    const frame = document.createElement("div");
    frame.className = "step-image";
    const image = new Image();
    image.src = data;
    image.alt = "Page at this step";
    frame.append(image);
    if (shot.target) {
      const [x, y, w, h] = shot.target;
      const mark = document.createElement("span");
      Object.assign(mark.style, {
        left: (x / shot.width) * 100 + "%",
        top: (y / shot.height) * 100 + "%",
        width: (w / shot.width) * 100 + "%",
        height: (h / shot.height) * 100 + "%",
      });
      frame.append(mark);
    }
    view.append(frame);
  };
  return view;
}
