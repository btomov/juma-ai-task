import type { Box, Target } from "../shared";
import { matches, proxyLabel, visible } from "./dom";
import { credentialHint, credentialValue, normalized } from "./evidence";

export interface FrameLayout {
  documentId: string;
  origin: string;
  scroll: number[];
  width: number;
  height: number;
  masks: Box[];
  target?: Box;
}

export type FrameMeasurement = FrameLayout | { reason: string };

const documentId = crypto.randomUUID();
const box = (r: DOMRect): Box => [r.x, r.y, r.width, r.height];
const inView = (r: DOMRect) =>
  r.width > 0 &&
  r.height > 0 &&
  r.right > 0 &&
  r.bottom > 0 &&
  r.left < innerWidth &&
  r.top < innerHeight;

// Ranges use DOM text offsets. Joining the rendered nodes lets a single value
// span several styled elements without returning any page text to the worker.
function inspectText(
  root: Document | ShadowRoot,
  patterns: RegExp[],
  masks: Box[],
) {
  // A document's own textContent is null, so read its body instead.
  const allText = root.textContent ?? document.body.textContent ?? "";
  if (!patterns.length && !credentialHint.test(allText)) return true;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const spans: { node: Node; start: number; end: number }[] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent;
    if (!value || node.parentElement?.closest("script,style,noscript,template"))
      continue;
    if (
      node.parentElement &&
      getComputedStyle(node.parentElement).visibility === "hidden"
    )
      continue;
    range.selectNodeContents(node);
    if (!Array.from(range.getClientRects()).some(inView)) continue;
    if (credentialValue(value)) return false;
    const start = text.length;
    text += value;
    spans.push({ node, start, end: text.length });
  }
  if (credentialValue(text)) return false;
  for (const pattern of patterns) {
    let first = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index!;
      const end = start + match[0].length;
      while (spans[first].end <= start) first++;
      for (let i = first; i < spans.length && spans[i].start < end; i++) {
        const span = spans[i];
        range.setStart(span.node, Math.max(0, start - span.start));
        range.setEnd(span.node, Math.min(end, span.end) - span.start);
        masks.push(
          ...Array.from(range.getClientRects()).filter(inView).map(box),
        );
      }
    }
  }
  return true;
}

const notText = [
  "checkbox", "radio", "button", "submit", "reset", "image", "range", "color",
];
const textEntry =
  `input:not(${notText.map((type) => `[type=${type} i]`).join(",")}),` +
  "textarea,[contenteditable]:not([contenteditable=false])";

// An empty field or one holding a run value the author chose to share reveals
// nothing new. Anything else, such as autofill, stays covered.
function shownValue(el: Element, shared: string[]) {
  if (el.matches("input[type=password i]")) return false;
  const value = normalized(
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      ? el.value
      : (el.textContent ?? ""),
  );
  return !value || shared.includes(value);
}

export function measureFrame(
  target?: Target,
  overlay?: Element,
  excludedValues: string[] = [],
  sharedValues: string[] = [],
  recordedElement?: Element,
): FrameMeasurement {
  if (!document.body || visualViewport?.scale !== 1)
    return { reason: "The page viewport could not be measured." };
  const masks: Box[] = [];
  const shared = sharedValues.map(normalized).filter(Boolean);
  const patterns = excludedValues
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      const words = value
        .split(/\s+/u)
        .map((word) => word.replace(/[.*+?${}()|[\]\\]/g, "\\$&"));
      return new RegExp(words.join("\\s*"), "gi");
    });
  const credentialReason =
    "Screenshot withheld because a credential pattern is visible.";
  function inspect(root: Document | ShadowRoot): string | undefined {
    if (!inspectText(root, patterns, masks)) return credentialReason;
    for (const el of root.querySelectorAll("*")) {
      if (el === overlay) continue;
      const r = el.getBoundingClientRect();
      if (inView(r) && visible(el)) {
        for (const part of ["::before", "::after"]) {
          const content = getComputedStyle(el, part).content;
          if (content === "none" || content === "normal") continue;
          if (credentialValue(content)) return credentialReason;
          if (patterns.some((pattern) => content.search(pattern) >= 0))
            return (
              "Screenshot withheld because generated page text contains " +
              "an excluded value that could not be masked."
            );
        }
      }
      if (
        (patterns.length > 0 && el.matches("canvas,video")) ||
        el.matches("iframe,frame,embed,object") ||
        (el.matches(textEntry) && !shownValue(el, shared))
      ) {
        if (inView(r) && visible(el)) {
          if (el.matches("input[type=password i]"))
            return "Screenshot withheld because a password field is visible.";
          masks.push(box(r));
        }
      } else if (el instanceof HTMLElement) {
        const shadow = el.shadowRoot ?? chrome.dom.openOrClosedShadowRoot(el);
        if (shadow) {
          const reason = inspect(shadow);
          if (reason) return reason;
        }
      }
    }
  }
  const reason = inspect(document);
  if (reason) return { reason };
  const found = target && matches(target);
  const el = recordedElement ?? (found?.length === 1 ? found[0] : undefined);
  const hit = el && (proxyLabel(el) ?? el);
  if (
    recordedElement &&
    (!hit?.isConnected || !inView(hit.getBoundingClientRect()))
  )
    return { reason: "The recorded control was outside the visible page." };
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
