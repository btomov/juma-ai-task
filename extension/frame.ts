// Measurements stay in CSS viewport coordinates, including on high-DPI screens.
import type { Box, Target } from "../shared";
import { controls, matches, proxyLabel, sensitive } from "./dom";
import { sensitiveField, sensitiveValue } from "./evidence";

export interface FrameLayout {
  stamp: string;
  origin: string;
  width: number;
  height: number;
  masks: Box[];
  target?: Box;
  targets: Record<number, Box>;
}
export type FramePoint = { stamp: string; id: number; box: Box };
const documentId = crypto.randomUUID();
const ids = new WeakMap<Element, number>();
let sequence = 0;
let revision = 0;
export const changedFrame = () => {
  revision++;
};
const observer = new MutationObserver(() => revision++);
const observe = (root: Document | ShadowRoot) =>
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
observe(document);
window.addEventListener("scroll", changedFrame, true);
function stamp() {
  if (observer.takeRecords().length) revision++;
  return [
    documentId,
    revision,
    scrollX,
    scrollY,
    innerWidth,
    innerHeight,
    devicePixelRatio,
  ].join("/");
}
const box = (r: DOMRect): Box => [r.x, r.y, r.width, r.height];
export function framePoint(el: Element): FramePoint {
  if (!ids.has(el)) ids.set(el, ++sequence);
  return {
    stamp: stamp(),
    id: ids.get(el)!,
    box: box((proxyLabel(el) ?? el).getBoundingClientRect()),
  };
}

const opaque =
  "img,svg,iframe,frame,canvas,video,object,embed,input,textarea,select,[contenteditable]:not([contenteditable=false])";

// After a withheld input, mask all rendered text. This also covers partial,
// transformed and cross-node echoes without retaining the original string.
export function measureFrame(
  privateText: boolean,
  overlayHost?: Element,
  target?: Target,
): FrameLayout | undefined {
  if (
    !document.body ||
    visualViewport?.scale !== 1 ||
    innerWidth < 1 ||
    innerHeight < 1
  )
    return;
  const masks: Box[] = [];
  const targets: Record<number, Box> = {};
  let inspected = 0;
  function scan(root: Document | ShadowRoot): boolean {
    const reader = document.createTreeWalker(
      root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    );
    for (let node = reader.nextNode(); node; node = reader.nextNode()) {
      if (++inspected > 18000) return false;
      if (node instanceof Text) {
        if (
          !node.textContent?.trim() ||
          node.parentElement?.closest("script,style,noscript,template")
        )
          continue;
        if (
          !privateText &&
          !sensitiveValue(node.data) &&
          !sensitiveField(node.data)
        )
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (!inView(r)) continue;
          if (
            !privateText ||
            sensitiveValue(node.data) ||
            sensitiveField(node.data)
          )
            return false;
          masks.push(box(r));
        }
        continue;
      }
      if (!(node instanceof Element) || node === overlayHost) continue;
      if (node.shadowRoot) {
        observe(node.shadowRoot);
        if (!scan(node.shadowRoot)) return false;
      }
      if (
        !node.shadowRoot &&
        node instanceof HTMLElement &&
        !node.matches(opaque) &&
        chrome.dom.openOrClosedShadowRoot(node)
      )
        return false;
      // A zero-size host can still paint positioned pseudo-elements and shadow children.
      const generated = ["::before", "::after"].some((part) => {
        const value = getComputedStyle(node, part).content;
        if (value === "none" || value === "normal" || value === '""')
          return false;
        // A public literal glyph is inspectable. A generated image, counter or
        // private string can paint outside its host's box.
        return (
          !/^"[^"]*"$/.test(value) ||
          privateText ||
          sensitiveValue(value) ||
          sensitiveField(value)
        );
      });
      if (generated) return false;
      const r = node.getBoundingClientRect();
      if (!inView(r)) continue;
      if (node.matches(controls)) {
        const point = framePoint(node);
        targets[point.id] = point.box;
      }
      if (
        node.matches("input,textarea,[contenteditable=true]") &&
        sensitive(node)
      )
        return false;
      const style = getComputedStyle(node);
      if (
        style.filter !== "none" ||
        (privateText && style.textShadow !== "none")
      )
        return false;
      const paint = [
        style.backgroundImage,
        style.borderImageSource,
        style.listStyleImage,
        style.content,
      ].join(" ");
      if (node.matches(opaque) || /url\(|image-set\(|paint\(/i.test(paint))
        masks.push(box(r));
    }
    if (root instanceof ShadowRoot) {
      for (const child of root.children) {
        if (
          child instanceof HTMLElement &&
          !child.matches("style,script") &&
          (sensitiveValue(child.innerText) || sensitiveField(child.innerText))
        )
          return false;
      }
    }
    return true;
  }
  if (!scan(document)) return;
  // innerText joins adjacent inline nodes, including a token split over spans.
  if (
    sensitiveValue(document.body.innerText) ||
    sensitiveField(document.body.innerText)
  )
    return;
  const found = target && matches(target);
  const hit = found?.length === 1 ? framePoint(found[0]).box : undefined;
  return {
    stamp: stamp(),
    origin: location.origin,
    width: innerWidth,
    height: innerHeight,
    masks,
    targets,
    target: hit,
  };
}

function inView(r: DOMRect) {
  return (
    r.width > 0 &&
    r.height > 0 &&
    r.right > 0 &&
    r.bottom > 0 &&
    r.left < innerWidth &&
    r.top < innerHeight
  );
}
