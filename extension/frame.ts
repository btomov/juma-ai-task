import type { Box, Target } from "../shared";
import { matches, proxyLabel, visible } from "./dom";
import { credentialValue } from "./evidence";

export interface FrameLayout {
  documentId: string;
  origin: string;
  scroll: number[];
  width: number;
  height: number;
  masks: Box[];
  target?: Box;
}

const documentId = crypto.randomUUID();
const box = (r: DOMRect): Box => [r.x, r.y, r.width, r.height];
const inView = (r: DOMRect) =>
  r.width > 0 &&
  r.height > 0 &&
  r.right > 0 &&
  r.bottom > 0 &&
  r.left < innerWidth &&
  r.top < innerHeight;

// Check only rendered text. Adjacent spans can hold separate pieces of a key.
function visibleCredential(root: Document | ShadowRoot) {
  if (
    !/PRIVATE KEY|sk[-_]|gh[pousr]_|AKIA|eyJ/.test(
      root.textContent ?? document.body.textContent ?? "",
    )
  )
    return false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const text: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      !node.textContent?.trim() ||
      node.parentElement?.closest("script,style,noscript,template")
    )
      continue;
    if (
      node.parentElement &&
      getComputedStyle(node.parentElement).visibility === "hidden"
    )
      continue;
    range.selectNodeContents(node);
    if (Array.from(range.getClientRects()).some(inView))
      text.push(node.textContent);
  }
  return text.some(credentialValue) || credentialValue(text.join(""));
}

export function measureFrame(
  target?: Target,
  overlay?: Element,
): FrameLayout | undefined {
  if (!document.body || visualViewport?.scale !== 1) return;
  const masks: Box[] = [];
  function inspect(root: Document | ShadowRoot): boolean {
    if (visibleCredential(root)) return false;
    for (const el of root.querySelectorAll("*")) {
      if (el === overlay) continue;
      const r = el.getBoundingClientRect();
      if (
        inView(r) &&
        visible(el) &&
        ["::before", "::after"].some((part) =>
          credentialValue(getComputedStyle(el, part).content),
        )
      )
        return false;
      if (
        el.matches(
          "input,textarea,select,[contenteditable]:not([contenteditable=false]),iframe,frame,embed,object",
        )
      ) {
        if (inView(r) && visible(el)) {
          if (el.matches("input[type=password i]")) return false;
          masks.push(box(r));
        }
      } else if (el instanceof HTMLElement) {
        const shadow = el.shadowRoot ?? chrome.dom.openOrClosedShadowRoot(el);
        if (shadow && !inspect(shadow)) return false;
      }
    }
    return true;
  }
  if (!inspect(document)) return;
  const found = target && matches(target);
  const hit =
    found?.length === 1 ? (proxyLabel(found[0]) ?? found[0]) : undefined;
  return {
    documentId,
    origin: location.origin,
    scroll: [scrollX, scrollY],
    width: innerWidth,
    height: innerHeight,
    masks,
    target: hit && box(hit.getBoundingClientRect()),
  };
}
