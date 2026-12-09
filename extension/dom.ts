// How the content script names elements and finds them again.
import { customRole, hasTargetIdentity, type KnownInput, type State, type Target } from "../shared";
import { digest, sensitiveField, sensitiveValue, targetKey, template } from "./evidence";

export const editors = '[contenteditable=""],[contenteditable=true i],[contenteditable=plaintext-only i]';
const fieldSelectors = [
  "textarea",
  "input:not([type])",
  ...["text", "search", "url", "email", "tel", "number"].map(
    (type) => `input[type=${type}]`,
  ),
  editors,
];
export const fields = fieldSelectors.join(",");
export const controls = [
  "button",
  "a[href]",
  "select",
  "summary",
  ...["button", "submit", "reset", "image", "checkbox", "radio"].map(
    (type) => `input[type=${type}]`,
  ),
  ...[
    "button", "link", "checkbox", "radio", "switch", "tab", "option",
    "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "combobox",
  ].map((role) => `[role=${role}]`),
  ...fieldSelectors,
].join(",");

const explicitRoles = [
  "heading", "status", "alert", "dialog", "main", "region", "navigation",
  "form", "button", "link", "switch", "checkbox", "radio", "tab", "option",
  "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "combobox",
];
const textRoles = [
  "button", "link", "heading", "alert", "status", "tab", "option", "menuitem",
  "menuitemcheckbox", "menuitemradio", "treeitem",
];
const implicitRoles: Record<string, string> = {
  A: "link",
  NAV: "navigation",
  ASIDE: "complementary",
  SUMMARY: "button",
};
const itemContainers =
  "li,tr,article,[role=row],[role=listitem],[role=article],fieldset";
const containers =
  itemContainers +
  ",form,nav,dialog,section,main,[role=dialog],[role=region],[role=form]";
const itemMarkers =
  "h1,h2,h3,h4,h5,h6,[role=heading],a[href],strong,b,img[alt]";
const generatedId =
  /(?:^:|\d{4,}|[0-9a-f]{8}-|^react-|^radix-|^headlessui-|^mui-)/i;

export type Point = { x: number; y: number };
export type Probe = {
  count: number;
  state: State | null;
  point?: Point;
  bounds?: DOMRectInit;
  problem?: "disabled" | "covered" | "offscreen";
  cover?: string;
};
export type Aimed = Probe & { point: Point; bounds: DOMRectInit };

export const clean = (text: string | null | undefined) =>
  (text ?? "").trim().replace(/\s+/g, " ");
export const stableId = (el: Element) => (generatedId.test(el.id) ? "" : el.id);
const disabled = (el: Element) =>
  el.matches(":disabled,[aria-disabled=true]");

export function sensitive(el: Element) {
  if (el.matches("input[type=password],input[type=file]")) return true;
  const attributes = [
    el.id,
    el.getAttribute("name"),
    el.getAttribute("autocomplete"),
    name(el),
  ];
  // Split camelCase so userPassword matches but Footprint does not match otp.
  return sensitiveField(attributes.join(" "));
}
export function valueOf(el: Element) {
  if (sensitive(el)) throw Error("Sensitive control.");
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
    ? el.value
    : (el as HTMLElement).innerText;
}
export function all(selector: string, root: Document | ShadowRoot = document) {
  const hosts = root.querySelectorAll("*");
  const found = Array.from(selector === "*" ? hosts : root.querySelectorAll(selector));
  for (const host of hosts)
    if (host.shadowRoot) found.push(...all(selector, host.shadowRoot));
  return found;
}
export function safeLabel(text: string) {
  const t = clean(text);
  if (!t || t.length > 80 || sensitiveValue(t)) return "";
  if (/token|secret|password|credential/i.test(t)) return "";
  return /^[\p{L}\p{N}\p{P}\p{S} ]+$/u.test(t) ? t : "";
}
// Page text for the panel and viewer, with withheld inputs shown as {field}.
export const readable = (text: string, inputs: KnownInput[]) =>
  safeLabel(
    template(
      text,
      inputs.filter((i) => i.hidden),
      (i) => "{" + i.label + "}",
    ),
  );
export function visible(el: Element) {
  return (
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getClientRects().length > 0
  );
}
// Custom checkboxes hide the input and style its label: the label is what a
// person clicks, the input is what holds the state.
export function proxyLabel(el: Element) {
  if (
    !(el instanceof HTMLInputElement) ||
    !["checkbox", "radio"].includes(el.type) ||
    visible(el)
  )
    return;
  return Array.from(el.labels ?? []).find(visible);
}
export const usable = (el: Element) => visible(el) || !!proxyLabel(el);
export const enabled = (el: Element) => usable(el) && !disabled(el);

// Delegated click handlers often live above the row. A pointer inherited by
// the sender, date or snippet belongs to the surrounding clickable surface.
function customControl(el: Element): el is HTMLElement {
  if (
    !(el instanceof HTMLElement) ||
    el.matches(controls + ",label,input,body,html,main,[role=main],[contenteditable]")
  ) return false;
  if (el.matches("[aria-expanded=true],[aria-expanded=false],[onclick]")) return true;
  // Some JS widgets are exposed to the keyboard and name their panel or
  // action, but use the default cursor and delegate the actual click.
  if (el.tabIndex >= 0 && el.matches("[aria-controls],[aria-haspopup]:not([aria-haspopup=false]),[aria-pressed],[aria-selected],[aria-checked]"))
    return true;
  if (getComputedStyle(el).cursor !== "pointer") return false;
  return el.hasAttribute("tabindex") || !el.parentElement ||
    getComputedStyle(el.parentElement).cursor !== "pointer";
}

export function clickedControl(path: EventTarget[]): Element | undefined {
  const elements = path.filter((node): node is Element => node instanceof Element);
  const standard = elements.find(el =>
    el.matches(controls + ",input[type=password],input[type=file]"));
  if (standard) return standard;
  const field = elements.some(el => el.matches("input,textarea,select,[contenteditable]") ||
    (el instanceof HTMLLabelElement && el.control));
  if (field) return;
  return elements.find(customControl);
}

// Keep the original target first. Only require additional evidence when the
// demonstrated control would otherwise be unnamed or indistinguishable.
function* customTargets(el: HTMLElement): Generator<Target> {
  const preview = clean(el.innerText);
  const label = clean(referencedLabel(el)) || clean(el.getAttribute("aria-label"));
  const base: Target = {
    role: customRole,
    tag: el.localName,
    name: digest(label || preview),
    id: digest(stableId(el)),
    testId: digest(el.getAttribute("data-testid") ?? ""),
    scope: digest(el.getAttribute("aria-controls") ?? ""),
    label: el.hasAttribute("aria-expanded") ? "expandable item" : el.closest(itemContainers) ? "row" : "item",
  };
  yield base;
  const scoped = (kind: string, value: string) => ({
    ...base, scope: digest(JSON.stringify([base.scope, kind, value])),
  });
  if (label && preview && label !== preview) yield scoped("preview", preview);
  // Stay within the nearest item. A shared label on an icon can still be
  // resolved by its enclosing record, even when the page reorders the rows.
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.matches("main,body,html,table,ul,ol,[role=main],[role=list],[role=grid],[role=feed]")) break;
    const isItem = node.matches(itemContainers);
    let hasRecordId = false;
    for (const attr of node.attributes) {
      if (/^data-(?:[a-z]+-)*id$/.test(attr.name) && attr.value && !sensitiveField(attr.name)) {
        hasRecordId = true;
        yield scoped(attr.name, attr.value);
      }
    }
    if (isItem) {
      const id = stableId(node);
      if (id) yield scoped("item id", id);
      const text = clean(node.innerText);
      if (node !== el && text && text !== preview) yield scoped("item text", text);
    }
    if (isItem || hasRecordId) break;
  }
}

// A row's preview text can change as a result of the click. Keep the actual
// element for checking that action only. Future clicks always resolve afresh.
const itemFor = (el: Element) =>
  el.closest("article,li,tr,[role=listitem],[role=row],[role=article]") ?? el;
let lastCustom: { key: string; el: Element; item: Element } | undefined;
export function rememberClick(target: Target, el: Element) {
  lastCustom = target.role === customRole
    ? { key: targetKey(target), el, item: itemFor(el) }
    : undefined;
}

export function role(el: Element): string {
  // A text input is a text field even with role=combobox: pages add that role
  // when they enhance the box with suggestions, sometimes mid-typing.
  if (el.matches(fields)) return "textbox";
  const explicit = el.getAttribute("role");
  if (explicit && explicitRoles.includes(explicit)) return explicit;
  if (/^H[1-6]$/.test(el.tagName)) return "heading";
  if (el instanceof HTMLInputElement)
    return ["checkbox", "radio"].includes(el.type) ? el.type : "button";
  return implicitRoles[el.tagName] ?? el.localName;
}
function referencedLabel(el: Element) {
  const root = el.getRootNode() as Document | ShadowRoot;
  return (el.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => root.getElementById(id)?.textContent ?? "")
    .join(" ");
}
export function name(el: Element): string {
  const labels =
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
      ? Array.from(el.labels ?? [], (l) => l.textContent)
      : [];
  const input = el instanceof HTMLInputElement ? el : undefined;
  const buttonText = ["submit", "button", "reset"].includes(input?.type ?? "")
    ? input!.value
    : input?.type === "image"
      ? input.alt
      : "";
  const candidates = [
    referencedLabel(el),
    el.getAttribute("aria-label"),
    labels.join(" "),
    textRoles.includes(role(el)) ? el.textContent : "",
    buttonText,
    el.getAttribute("placeholder"),
    el.getAttribute("aria-placeholder"),
    el.querySelector("img[alt]")?.getAttribute("alt"),
    el.querySelector("svg title")?.textContent,
    el.getAttribute("title"),
    el.getAttribute("name"),
  ];
  for (const candidate of candidates) {
    const text = clean(candidate);
    if (text) return text;
  }
  return "";
}
// Replay must read the recorded property even if a linked panel has since appeared.
export function state(el?: Element, expectedProperty?: string): State | null {
  if (!el || (!el.isConnected && lastCustom?.el !== el)) return null;
  if (el instanceof HTMLSelectElement)
    return { property: "selected option", value: digest(el.value) };
  if (el instanceof HTMLInputElement && ["radio", "checkbox"].includes(el.type))
    return { property: "checked", value: el.type === "checkbox" && el.indeterminate ? "mixed" : String(el.checked) };
  for (const property of [
    "aria-selected",
    "aria-checked",
    "aria-expanded",
    "aria-pressed",
  ]) {
    const value = el.isConnected && el.getAttribute(property);
    if (value === "true" || value === "false" ||
        (value === "mixed" && (property === "aria-checked" || property === "aria-pressed")))
      return { property, value };
  }
  if (el.localName === "summary" && el.parentElement instanceof HTMLDetailsElement &&
      el.parentElement.querySelector(":scope > summary") === el)
    return { property: "disclosure open", value: String(el.parentElement.open) };
  if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) {
    const popover = el.popoverTargetElement;
    if (popover?.hasAttribute("popover"))
      return { property: "popover open", value: String(popover.matches(":popover-open")) };
  }
  const controlled = el.getAttribute("aria-controls")?.trim();
  if (controlled && expectedProperty !== "visible item text" && !/\s/.test(controlled) && el.isConnected) {
    const root = el.getRootNode() as Document | ShadowRoot;
    const panels = root.querySelectorAll("#" + CSS.escape(controlled));
    if (panels.length === 1)
      return { property: "controlled panel visible", value: String(visible(panels[0])) };
  }
  if (customControl(el) || lastCustom?.el === el) {
    const item = lastCustom?.el === el ? lastCustom.item : itemFor(el);
    if (item instanceof HTMLElement && visible(item))
      return { property: "visible item text", value: digest(clean(item.innerText)) };
  }
  return null;
}

// Group names belong to the fieldset itself. Suggestion lists often insert
// headings, images and tables into an otherwise unnamed search fieldset.
function fieldsetName(group: Element) {
  return (
    clean(referencedLabel(group)) ||
    clean(group.getAttribute("aria-label")) ||
    clean(group.querySelector(":scope > legend")?.textContent) ||
    clean(group.getAttribute("title"))
  );
}

function containerScope(el: Element) {
  const c = el.parentElement?.closest(containers);
  if (!c) return "";
  if (c.matches("fieldset")) return fieldsetName(c);
  const item = c.matches(itemContainers)
    ? c.querySelector("legend,h1,h2,h3,h4,h5,h6,th,td")?.textContent
    : "";
  return name(c) || clean(item);
}
// For repeated controls such as “Add to cart” in product cards: the nearest
// heading or link around the control, without crossing into a sibling item.
function itemScope(el: Element) {
  const r = role(el);
  const n = name(el);
  let a = el.parentElement;
  for (let depth = 0; a && a !== document.body && depth < 6; depth++) {
    const sibling = Array.from(a.querySelectorAll(controls)).some(
      (c) => c !== el && role(c) === r && name(c) === n && usable(c),
    );
    if (sibling) return "";
    for (const m of a.querySelectorAll(itemMarkers)) {
      if (m === el || m.contains(el) || el.contains(m)) continue;
      const text = clean(
        m instanceof HTMLImageElement ? m.alt : m.textContent,
      );
      if (text) return text.slice(0, 80);
    }
    a = a.parentElement;
  }
  return "";
}

// Counts of controls by role and name, cached for one synchronous pass.
let duplicateCache: Map<string, number> | undefined;
function repeated(r: string, n: string) {
  if (!duplicateCache) {
    duplicateCache = new Map();
    for (const c of all(controls))
      if (usable(c)) {
        const key = role(c) + "\n" + name(c);
        duplicateCache.set(key, (duplicateCache.get(key) ?? 0) + 1);
      }
    queueMicrotask(() => (duplicateCache = undefined));
  }
  return (duplicateCache.get(r + "\n" + n) ?? 0) > 1;
}

export function identify(el: Element): Target {
  const r = role(el);
  const n = name(el);
  const scope = (n && repeated(r, n) && itemScope(el)) || containerScope(el);
  return {
    role: r,
    name: digest(n),
    id: digest(stableId(el)),
    testId: digest(el.getAttribute("data-testid") ?? ""),
    scope: digest(scope),
    label: "",
  };
}

// The same scan supplies the "next control became available" check and tells
// us which descriptions identify the clicked row uniquely. Counts include
// disabled rows because replay can see them too.
export function recordTarget(
  clicked: Element,
  inputs: KnownInput[],
): { target: Target; availableKeys: string[] } | { error: string } {
  const availableKeys: string[] = [];
  const visibleCounts = new Map<string, number>();
  let clickedDescriptions: Target[] = [];

  for (const el of all("*")) {
    if (el.matches(controls)) {
      if (enabled(el)) availableKeys.push(targetKey(identify(el)));
      continue;
    }
    if (!customControl(el) || !visible(el)) continue;
    const descriptions = Array.from(customTargets(el));
    if (el === clicked) clickedDescriptions = descriptions;
    const available = !disabled(el);
    for (const key of new Set(descriptions.map(targetKey))) {
      visibleCounts.set(key, (visibleCounts.get(key) ?? 0) + 1);
      if (available) availableKeys.push(key);
    }
  }

  if (!customControl(clicked)) {
    const target = { ...identify(clicked), label: readable(name(clicked), inputs) };
    return { target, availableKeys };
  }
  if (!clickedDescriptions.length)
    return { error: "Recording stopped: the recorder could not find the clicked item again as a visible control." };

  const candidates = clickedDescriptions.filter(hasTargetIdentity);
  if (!candidates.length)
    return { error: "Recording stopped: this clickable item has no usable label, preview, or enclosing row identifier." };

  const matchCount = (target: Target) => visibleCounts.get(targetKey(target))!;
  const unique = candidates.find(target => matchCount(target) === 1);
  if (unique) return { target: unique, availableKeys };

  const count = Math.min(...candidates.map(matchCount));
  return { error: `Recording stopped: ${count} visible clickable items match this click, even after checking the preview and enclosing row.` };
}

export function matches(target: Target): Element[] {
  if (target.role === customRole) {
    if (!target.tag || !hasTargetIdentity(target)) return [];
    const key = targetKey(target);
    return all(CSS.escape(target.tag)).filter((el) => {
      if (target.id && digest(stableId(el)) !== target.id) return false;
      if (!customControl(el) || !visible(el)) return false;
      for (const candidate of customTargets(el)) {
        if (target.name !== candidate.name || target.testId !== candidate.testId || target.id !== candidate.id)
          return false;
        if (targetKey(candidate) === key) return true;
      }
      return false;
    });
  }
  let found = all(controls).filter((el) => {
    if (role(el) !== target.role || !usable(el)) return false;
    if (target.name && digest(name(el)) !== target.name) return false;
    const testId = () => digest(el.getAttribute("data-testid") ?? "");
    if (target.testId && testId() !== target.testId) return false;
    return !!(target.name || target.testId) || digest(stableId(el)) === target.id;
  });
  if (target.scope)
    found = found.filter(
      (el) =>
        digest(containerScope(el)) === target.scope ||
        digest(itemScope(el)) === target.scope,
    );
  if (target.id) {
    const byId = found.filter((el) => digest(stableId(el)) === target.id);
    if (byId.length) return byId;
    // A redraw can drop an ID. A different stable ID identifies another control.
    if (found.length === 1 && stableId(found[0])) return [];
  }
  return found;
}

function describeCover(hit: Element | null) {
  if (hit?.closest("dialog,[role=dialog],[role=alertdialog]")) return "a dialog";
  if (hit?.closest("header,[role=banner]")) return "a header";
  if (hit?.closest("footer,[role=contentinfo]")) return "a footer";
  return "another element";
}
function hitTest(aim: Element, el: Element, avoid?: (p: Point) => void) {
  const bounds = aim.getBoundingClientRect();
  const left = Math.max(0, bounds.left);
  const right = Math.min(innerWidth, bounds.right);
  const top = Math.max(0, bounds.top);
  const bottom = Math.min(innerHeight, bounds.bottom);
  if (right <= left || bottom <= top) return { problem: "offscreen" as const };
  // The centre of a row may be a separate action (e.g. a star button).
  // Only aim at a point owned by the same control that was demonstrated.
  let hit: Element | null = null;
  const custom = customControl(el);
  for (const fraction of custom ? [0.5, 0.25, 0.75] : [0.5]) {
    const point = { x: left + (right - left) * fraction, y: (top + bottom) / 2 };
    avoid?.(point);
    hit = document.elementFromPoint(point.x, point.y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (hit && (aim.contains(hit) || el.contains(hit))) {
      if (custom) {
        const path: Element[] = [];
        for (let node: Element | null = hit; node; node = node.parentElement) {
          path.push(node);
          if (node === el) break;
        }
        if (clickedControl(path) !== el) continue;
      }
      return { point, bounds: bounds.toJSON() as DOMRectInit };
    }
  }
  return { problem: "covered" as const, cover: describeCover(hit) };
}
async function scrollToControl(el: Element) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({
    block: "center",
    inline: "center",
    behavior: reduced ? "instant" : "smooth",
  });
  if (reduced) return;

  // The target rect follows both the document and nested scrolling containers.
  // Give native scrolling time to settle before the runner aims its pointer.
  let previous = el.getBoundingClientRect();
  let stillSince = performance.now();
  const deadline = stillSince + 1200;
  while (el.isConnected && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rect = el.getBoundingClientRect();
    if (rect.left !== previous.left || rect.top !== previous.top)
      stillSince = performance.now();
    else if (performance.now() - stillSince >= 100) break;
    previous = rect;
  }
}

export async function probe(
  target: Target,
  point: boolean,
  avoid?: (p: Point) => void,
  afterClick = false,
  expectedProperty?: string,
): Promise<Probe> {
  if (afterClick && lastCustom?.item.isConnected && lastCustom.key === targetKey(target)) {
    const observed = state(lastCustom.el, expectedProperty);
    if (observed) return { count: 1, state: observed };
  }
  const items = matches(target);
  if (items.length !== 1) return { count: items.length, state: null };
  const el = items[0];
  const result = { count: 1, state: state(el, expectedProperty) };
  if (!point) return result;
  if (disabled(el)) return { ...result, problem: "disabled" };
  const aim = proxyLabel(el) ?? el;
  const spot = hitTest(aim, el, avoid);
  if (!("point" in spot)) {
    await scrollToControl(aim);
    // Scrolling can redraw the page. The next probe resolves the target anew.
  }
  return { ...result, ...spot };
}
// The elements a dispatched click may land on: the control, or the labels
// that stand in for a hidden checkbox.
export const clickTargets = (el: Element) =>
  proxyLabel(el) ? [el, ...((el as HTMLInputElement).labels ?? [])] : [el];
