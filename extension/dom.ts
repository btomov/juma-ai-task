// How the content script names elements and finds them again.
import type { KnownInput, State, Target } from "../shared";
import { digest, sensitiveField, sensitiveValue, template } from "./evidence";

const fieldSelectors = [
  "textarea",
  "input:not([type])",
  ...["text", "search", "url", "email", "tel", "number"].map(
    (type) => `input[type=${type}]`,
  ),
  "[contenteditable=true]",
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
  const found = Array.from(root.querySelectorAll(selector));
  for (const host of root.querySelectorAll("*"))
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
export function state(el?: Element): State | null {
  if (!el) return null;
  if (el instanceof HTMLSelectElement)
    return { property: "selected option", value: digest(el.value) };
  if (el instanceof HTMLInputElement && ["radio", "checkbox"].includes(el.type))
    return { property: "checked", value: String(el.checked) };
  for (const property of [
    "aria-selected",
    "aria-checked",
    "aria-expanded",
    "aria-pressed",
  ]) {
    const value = el.getAttribute(property);
    if (value === "true" || value === "false") return { property, value };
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
    ...(scope ? { strictScope: true as const } : {}),
    label: "",
  };
}
export const describe = (el: Element, inputs: KnownInput[]): Target => ({
  ...identify(el),
  label: readable(name(el), inputs),
});

// Older recordings could use a suggestion heading as the fieldset's name.
// Only recover that scope from a uniquely identified textbox. Its verified
// value then anchors sibling actions to the very same unnamed fieldset.
const verifiedFieldsets = new WeakMap<Element, string>();
function unnamedFieldset(el: Element) {
  const group = el.parentElement?.closest(containers);
  return group?.matches("fieldset") && !fieldsetName(group) ? group : undefined;
}

export function rememberVerifiedField(el: Element, target: Target) {
  if (
    target.strictScope || target.role !== "textbox" || !target.id ||
    !target.scope || digest(stableId(el)) !== target.id
  ) return;
  const group = unnamedFieldset(el);
  if (group) verifiedFieldsets.set(group, target.scope);
}

export function matches(target: Target): Element[] {
  const candidates = all(controls).filter((el) => {
    if (role(el) !== target.role || !usable(el)) return false;
    if (target.name && digest(name(el)) !== target.name) return false;
    if (target.testId && digest(el.getAttribute("data-testid") ?? "") !== target.testId) return false;
    return !!(target.name || target.testId) || digest(stableId(el)) === target.id;
  });
  let found = candidates;
  if (target.scope) {
    found = candidates.filter((el) =>
      digest(containerScope(el)) === target.scope || digest(itemScope(el)) === target.scope
    );
    if (!found.length && !target.strictScope) {
      found = candidates.filter((el) => {
        const group = unnamedFieldset(el);
        if (!group) return false;
        if (verifiedFieldsets.get(group) === target.scope) return true;
        return candidates.length === 1 && target.role === "textbox" &&
          !!target.name && !!target.id && digest(stableId(el)) === target.id;
      });
    }
  }
  if (found.length > 1 && target.id) {
    const byId = found.filter((el) => digest(stableId(el)) === target.id);
    if (byId.length === 1) found = byId;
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
  const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
  avoid?.(point);
  let hit = document.elementFromPoint(point.x, point.y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (hit && (aim.contains(hit) || el.contains(hit)))
    return { point, bounds: bounds.toJSON() as DOMRectInit };
  return { problem: "covered" as const, cover: describeCover(hit) };
}
export function probe(
  target: Target,
  point: boolean,
  avoid?: (p: Point) => void,
): Probe {
  const items = matches(target);
  if (items.length !== 1) return { count: items.length, state: null };
  const el = items[0];
  const result = { count: 1, state: state(el) };
  if (!point) return result;
  if (disabled(el)) return { ...result, problem: "disabled" };
  const aim = proxyLabel(el) ?? el;
  let spot = hitTest(aim, el, avoid);
  if (!("point" in spot)) {
    // Centred, the target clears sticky headers and fixed cookie bars.
    aim.scrollIntoView({
      block: "center",
      inline: "center",
      behavior: "instant",
    });
    spot = hitTest(aim, el, avoid);
  }
  return { ...result, ...spot };
}
// The elements a dispatched click may land on: the control, or the labels
// that stand in for a hidden checkbox.
export const clickTargets = (el: Element) =>
  proxyLabel(el) ? [el, ...((el as HTMLInputElement).labels ?? [])] : [el];
