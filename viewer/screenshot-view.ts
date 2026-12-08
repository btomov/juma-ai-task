import type { Box } from "../shared";
import styles from "./screenshot-view.css";

type ImageGeometry = { width: number; height: number; target?: Box };

export function markTarget(mark: HTMLElement, shot: ImageGeometry) {
  const box = shot.target;
  mark.hidden =
    !Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite);
  if (mark.hidden || !box) return;
  const [x, y, w, h] = box;
  Object.assign(mark.style, {
    left: (100 * x) / shot.width + "%",
    top: (100 * y) / shot.height + "%",
    width: (100 * w) / shot.width + "%",
    height: (100 * h) / shot.height + "%",
  });
}

export function enlargeScreenshot(
  src: string,
  shot: ImageGeometry,
  title: string,
  onClose?: () => void,
) {
  const dialog = document.createElement("dialog");
  dialog.className = "screenshot-inspector";
  dialog.setAttribute("aria-label", title);
  const style = document.createElement("style");
  style.textContent = styles;
  dialog.innerHTML = `
    <div class="shot-tools">
      <strong></strong>
      <select aria-label="Screenshot zoom">
        <option value="fit">Fit to window</option><option value="1">100%</option><option value="2">200%</option>
      </select>
      <button type="button" autofocus>Close</button>
    </div>
    <div class="shot-scroll" tabindex="0" role="region" aria-label="Screenshot">
      <div class="shot-paper"><img alt="Browser viewport at this step"><span aria-hidden="true"></span></div>
    </div>`;
  dialog.prepend(style);
  dialog.querySelector("strong")!.textContent = title;
  const paper = dialog.querySelector<HTMLElement>(".shot-paper")!;
  const image = dialog.querySelector("img")!;
  const zoom = dialog.querySelector("select")!;
  const resize = () => {
    paper.style.width =
      zoom.value === "fit"
        ? `min(100cqw, calc(100cqh * ${shot.width / shot.height}))`
        : (image.naturalWidth || shot.width) * Number(zoom.value) + "px";
  };
  markTarget(paper.querySelector("span")!, shot);
  zoom.onchange = resize;
  image.onload = resize;
  image.src = src;
  resize();
  dialog.querySelector("button")!.onclick = () => dialog.close();
  dialog.onclose = () => {
    dialog.remove();
    onClose?.();
  };
  document.body.append(dialog);
  dialog.showModal();
}
