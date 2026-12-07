import type { Click, Observation, State, Target } from "../shared";

import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";

const controls =
  "button,a[href],input[type=button],input[type=submit],input[type=checkbox],input[type=radio],[role=button],[role=link],[role=checkbox],[role=switch],summary";
const landmarks =
  "main,nav,form,aside,dialog,h1,h2,h3,h4,h5,h6,[role=heading],[role=status],[role=alert],[role=dialog],[role=main],[role=region],[role=navigation]";
const encoder = new TextEncoder();
function digest(text: string) {
  return text ? bytesToHex(sha256(encoder.encode(text))) : "";
}
function all(
  selector: string,
  root: Document | ShadowRoot = document,
): Element[] {
  const found = Array.from(root.querySelectorAll(selector));
  for (const host of root.querySelectorAll("*")) {
    if (host.shadowRoot) found.push(...all(selector, host.shadowRoot));
  }
  return found;
}
function safeLabel(text: string) {
  return /^[\p{L}][\p{L} .!?'-]{0,60}$/u.test(text) &&
    !/token|secret|password|credential/i.test(text)
    ? text
    : "";
}
function visible(el: Element) {
  return (
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getClientRects().length > 0
  );
}
function role(el: Element): string {
  const explicit = el.getAttribute("role");
  const roles = [
    "heading",
    "status",
    "alert",
    "dialog",
    "main",
    "region",
    "navigation",
    "form",
    "button",
    "link",
    "switch",
    "checkbox",
    "radio",
  ];
  if (explicit && roles.includes(explicit)) return explicit;
  if (/^H[1-6]$/.test(el.tagName)) return "heading";
  if (el instanceof HTMLInputElement)
    return ["checkbox", "radio"].includes(el.type) ? el.type : "button";
  return (
    (
      {
        A: "link",
        NAV: "navigation",
        ASIDE: "complementary",
        SUMMARY: "button",
      } as Record<string, string>
    )[el.tagName] ?? el.localName
  );
}
function name(el: Element) {
  const refs = el
    .getAttribute("aria-labelledby")
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");
  const label =
    el instanceof HTMLInputElement
      ? Array.from(el.labels ?? [], (l) => l.textContent).join(" ")
      : "";
  const own = ["button", "link", "heading", "alert", "status"].includes(
    role(el),
  )
    ? el.textContent
    : "";
  return (refs || el.getAttribute("aria-label") || label || own || "")
    .trim()
    .replace(/\s+/g, " ");
}
function state(el?: Element): State | null {
  if (!el) return null;
  if (el instanceof HTMLInputElement && ["radio", "checkbox"].includes(el.type))
    return { property: "checked", value: String(el.checked) };
  for (const property of ["aria-checked", "aria-expanded", "aria-pressed"]) {
    const value = el.getAttribute(property);
    if (value === "true" || value === "false") return { property, value };
  }
  return null;
}
function identify(el: Element): Target {
  const container = el.parentElement?.closest(
    "form,nav,dialog,section,main,[role=dialog],[role=region]",
  );
  const evidence = [
    name(el),
    el.id,
    el.getAttribute("data-testid") ?? "",
    container ? name(container) : "",
  ];
  const [label, id, testId, scope] = evidence.map(digest);
  return {
    role: role(el),
    name: label,
    label: safeLabel(name(el)),
    id,
    testId,
    scope,
  };
}
function snapshot(): Observation {
  const origin = location.origin;
  const path = location.pathname;
  const items = all(landmarks)
    .filter(visible)
    .map((el) => ({
      role: role(el),
      identity: name(el) || el.id || "",
    }));
  return {
    origin,
    pathDigest: digest(path),
    landmarks: items.map((item) => ({
      role: item.role,
      identity: digest(item.identity),
      label: safeLabel(item.identity),
    })),
  };
}
function matches(target: Target) {
  const candidates = all(controls).filter(
    (el) => role(el) === target.role && visible(el),
  );
  const evidence = candidates.map(identify);
  return candidates.filter((_, i) =>
    (["name", "id", "testId", "scope"] as const).every(
      (k) => !target[k] || target[k] === evidence[i][k],
    ),
  );
}
function probe(target: Target, point: boolean) {
  const items = matches(target);
  if (items.length !== 1) return { count: items.length, state: null };
  const el = items[0];
  const result = { count: 1, state: state(el) };
  if (!point || el.matches(":disabled,[aria-disabled=true]")) return result;
  el.scrollIntoView({
    block: "nearest",
    inline: "nearest",
    behavior: "instant",
  });
  const rect = () => {
    const b = el.getBoundingClientRect();
    return {
      x: (Math.max(0, b.left) + Math.min(innerWidth, b.right)) / 2,
      y: (Math.max(0, b.top) + Math.min(innerHeight, b.bottom)) / 2,
    };
  };
  const b = rect();
  let hit = document.elementFromPoint(b.x, b.y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(b.x, b.y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (!el.contains(hit)) return result;
  return { ...result, point: b };
}

function install() {
  let overlay: HTMLElement | undefined;
  let armed = false;
  let guard: Element | undefined;
  let delivery = "pending";
  let lastMutation = performance.now();
  const observer = new MutationObserver(() => {
    lastMutation = performance.now();
  });
  observer.observe(document, {
    subtree: true,
    attributes: true,
    childList: true,
    characterData: true,
  });
  for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
    window.addEventListener(
      type,
      (e) => {
        if (!guard || !e.isTrusted) return;
        if (!e.composedPath().includes(guard) || delivery === "missed") {
          delivery = "missed";
          e.preventDefault();
          e.stopImmediatePropagation();
        } else if (type === "click") delivery = "landed";
      },
      true,
    );
  }
  let down: { el: Element; initial: State | null } | undefined;
  const control = (e: Event) =>
    e
      .composedPath()
      .find((node) => node instanceof Element && node.matches(controls)) as
      Element | undefined;
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (!armed || !e.isTrusted) return;
      const el = control(e);
      down = el ? { el, initial: state(el) } : undefined;
    },
    true,
  );
  window.addEventListener(
    "click",
    (e) => {
      if (!armed || !e.isTrusted) return;
      armed = false;
      const el = control(e);
      if (!el || e.button !== 0 || !down || down.el !== el) {
        void chrome.runtime.sendMessage({ type: "unsupported" });
        return;
      }
      const initial = down.initial;
      const click: Click = {
        target: identify(el),
        before: snapshot(),
        initial,
      };
      void chrome.runtime.sendMessage({ type: "captured", click });
    },
    true,
  );
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === "progress") {
      overlay?.remove();
      overlay = document.createElement("div");
      overlay.style.cssText =
        "all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;pointer-events:none";
      const shadow = overlay.attachShadow({ mode: "closed" });
      const bar = document.createElement("div");
      bar.style.cssText =
        "background:#173e32;color:white;font:14px system-ui;padding:10px 12px;border-radius:8px;display:flex;align-items:center;gap:12px";
      bar.textContent = "Running · " + msg.name;
      const stop = document.createElement("button");
      stop.textContent = "Stop";
      stop.style.cssText = "pointer-events:auto;font:inherit;cursor:pointer";
      stop.onclick = (e) => {
        if (e.isTrusted) void chrome.runtime.sendMessage({ type: "stopRun" });
      };
      bar.append(stop);
      shadow.append(bar);
      document.documentElement.append(overlay);
      reply(true);
      return;
    }
    if (msg.type === "finished") {
      overlay?.remove();
      overlay = undefined;
      reply(true);
      return;
    }
    if (msg.type === "guard") {
      const items = matches(msg.target);
      guard = items.length === 1 ? items[0] : undefined;
      delivery = "pending";
      reply(!!guard);
      return;
    }
    if (msg.type === "unguard") {
      guard = undefined;
      reply(delivery);
      return;
    }
    if (msg.type === "quiet") {
      reply(performance.now() - lastMutation);
      return;
    }
    if (msg.type === "arm") {
      armed = true;
      down = undefined;
      reply(true);
      return;
    }
    if (msg.type === "disarm") {
      armed = false;
      reply(true);
      return;
    }
    const task =
      msg.type === "snapshot"
        ? snapshot()
        : msg.type === "probe"
          ? probe(msg.target, msg.point)
          : null;
    if (!task) return;
    Promise.resolve(task).then(reply, () => reply(null));
    return true;
  });
}
const world = globalThis as typeof globalThis & { showMeOnceReady?: boolean };
if (!world.showMeOnceReady) {
  world.showMeOnceReady = true;
  install();
}
