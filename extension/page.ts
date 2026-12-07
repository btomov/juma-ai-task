import type { Observation, State, Target, Step } from "../shared";

import {
  digest,
  normalized,
  sensitiveValue,
  targetKey,
  variants,
  words,
} from "./evidence";

const fields =
  "textarea,input:not([type]),input[type=text],input[type=search],input[type=url],input[type=email],input[type=tel],input[type=number],[contenteditable=true]";
const controls =
  "button,a[href],select,input[type=button],input[type=submit],input[type=checkbox],input[type=radio],[role=button],[role=link],[role=checkbox],[role=switch],[role=tab],summary," +
  fields;
const landmarks =
  "main,nav,form,aside,dialog,h1,h2,h3,h4,h5,h6,[role=heading],[role=status],[role=alert],[role=dialog],[role=main],[role=region],[role=navigation]";
const documentId = crypto.randomUUID();
function sensitive(el: Element) {
  return (
    el.matches("input[type=password],input[type=file]") ||
    /password|passcode|secret|token|otp|api.?key|cvv|one-time-code|cc-|credit.?card/i.test(
      [
        el.id,
        el.getAttribute("name"),
        el.getAttribute("autocomplete"),
        name(el),
      ].join(" "),
    )
  );
}
function valueOf(el: Element) {
  if (sensitive(el)) throw Error("Sensitive control.");
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
    ? el.value
    : (el as HTMLElement).innerText;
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
  if (sensitiveValue(text)) return "";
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
  if (el.matches(fields)) return "textbox";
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
    .map(
      (id) =>
        (el.getRootNode() as Document | ShadowRoot).getElementById(id)
          ?.textContent,
    )
    .join(" ");
  const label =
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
      ? Array.from(el.labels ?? [], (l) => l.textContent).join(" ")
      : "";
  const own = ["button", "link", "heading", "alert", "status"].includes(
    role(el),
  )
    ? el.textContent
    : "";
  return (
    refs ||
    el.getAttribute("aria-label") ||
    label ||
    el.getAttribute("placeholder") ||
    el.getAttribute("name") ||
    own ||
    ""
  )
    .trim()
    .replace(/\s+/g, " ");
}
function state(el?: Element): State | null {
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
function identify(el: Element): Target {
  const container = el.parentElement?.closest(
    "li,tr,article,[role=row],fieldset,form,nav,dialog,section,main,[role=dialog],[role=region]",
  );
  const evidence = [
    name(el),
    /(?:^:|\d{4,}|[0-9a-f]{8}-|^react-|^radix-)/i.test(el.id) ? "" : el.id,
    el.getAttribute("data-testid") ?? "",
    container
      ? name(container) ||
        (container.matches("li,tr,article,[role=row],fieldset") &&
          container
            .querySelector("legend,h1,h2,h3,h4,th,td")
            ?.textContent?.trim()) ||
        ""
      : "",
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
function snapshot(hideText = false): Observation {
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
    route: {
      parts: path.split("/").map((part) => {
        let decoded = part;
        try {
          decoded = decodeURIComponent(part);
        } catch {}
        const format = /^\d+$/.test(decoded)
          ? "integer"
          : /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(decoded)
            ? "uuid"
            : /^[a-f0-9]{16,}$/i.test(decoded)
              ? "hash"
              : "";
        return {
          digest: digest(decoded),
          folded: digest(normalized(decoded)),
          format,
        };
      }),
      query: Object.fromEntries(
        Array.from(new URLSearchParams(location.search), ([key, value]) => [
          digest(key),
          digest(normalized(value)),
        ]),
      ),
      location: digest(location.href),
      document: documentId,
      headings: all("h1,[role=heading][aria-level='1']")
        .filter(visible)
        .flatMap((el) => words(el.textContent ?? "")),
      titles: words(document.title),
    },
    regions: all("ul,ol,table,[role=list],[role=table]")
      .filter(visible)
      .map((el) => {
        const kind = el.matches("table,[role=table]") ? "Table" : "List";
        const items = Array.from(
          el.querySelectorAll(
            kind === "Table" ? "tr,[role=row]" : "li,[role=listitem]",
          ),
        )
          .filter(visible)
          .map((item) => digest(item.textContent?.trim() ?? ""));
        return { id: digest([kind, el.id, name(el)].join("|")), kind, items };
      }),
    invalid: all("[aria-invalid=true]")
      .filter(visible)
      .map((el) => targetKey(identify(el))),
    controls: all(controls)
      .filter(
        (el) => visible(el) && !el.matches(":disabled,[aria-disabled=true]"),
      )
      .map((el) => targetKey(identify(el))),
    landmarks: items.map((item) => ({
      role: item.role,
      identity: digest(item.identity),
      label: hideText ? "" : safeLabel(item.identity),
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
  let pending: Promise<unknown> = Promise.resolve();
  function send(message: object) {
    pending = chrome.runtime.sendMessage(message).catch(() => {});
  }
  let share = false;
  let hasInputs = false;
  let editing: Element | undefined;
  let previous: Element | undefined;
  let implicitSubmit = false;
  let down: { el: Element; initial: State | null } | undefined;
  const control = (e: Event) =>
    e
      .composedPath()
      .find(
        (n) =>
          n instanceof Element &&
          n.matches(controls + ",input[type=password],input[type=file]"),
      ) as Element | undefined;
  function fail(reason: string) {
    armed = false;
    editing = undefined;
    send({ type: "unsupported", reason });
  }
  function capture(
    el: Element,
    action: Step["action"],
    extra: Partial<Step> = {},
  ) {
    const target = identify(el);
    if (hasInputs && !share && !el.matches(fields + ",select"))
      target.label = "";
    const step: Step = {
      target,
      action,
      before: snapshot(hasInputs && !share),
      initial: down?.el === el ? down.initial : state(el),
      ...extra,
    };
    send({
      type: "captured",
      step,
      previousState: previous?.isConnected ? state(previous) : null,
    });
    previous = el;
  }
  function flush() {
    const el = editing;
    editing = undefined;
    if (!armed || !el) return;
    const value = valueOf(el);
    if (sensitiveValue(value)) {
      fail(
        "Sensitive value encountered. Start a new recording without credentials.",
      );
      return;
    }
    hasInputs = true;
    capture(el, "fill", {
      input: {
        variants: variants(value),
        ...(share ? { example: value } : {}),
      },
      check: { kind: "value" },
    });
  }
  window.addEventListener(
    "input",
    (e) => {
      if (!armed || !e.isTrusted) return;
      const el = control(e);
      if (!el) return;
      if (sensitive(el)) {
        fail("Sign in before recording. This step was not recorded.");
        return;
      }
      if (el.matches(fields)) {
        if (editing && editing !== el) flush();
        editing = el;
      }
    },
    true,
  );
  window.addEventListener("focusout", () => flush(), true);
  window.addEventListener("pagehide", () => flush(), true);
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (!armed || !e.isTrusted) return;
      let el = control(e);
      const label = e
        .composedPath()
        .find((n) => n instanceof HTMLLabelElement) as
        HTMLLabelElement | undefined;
      el ??= label?.control ?? undefined;
      if (el && sensitive(el)) {
        fail("Sign in before recording. This step was not recorded.");
        return;
      }
      if (editing && editing !== el) flush();
      down = el ? { el, initial: state(el) } : undefined;
    },
    true,
  );
  window.addEventListener(
    "change",
    (e) => {
      if (!armed || !e.isTrusted) return;
      const el = control(e);
      if (el instanceof HTMLSelectElement) {
        if (el.multiple) {
          fail("Multiple selection is unsupported.");
          return;
        }
        capture(el, "select", {
          option: digest(el.value),
          check: { kind: "state", state: state(el)! },
        });
      }
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (!armed || !e.isTrusted || e.key !== "Enter" || e.isComposing) return;
      const el = control(e);
      if (
        el?.matches(fields) &&
        !el.matches("textarea,[contenteditable=true]")
      ) {
        flush();
        if (armed) {
          implicitSubmit = true;
          capture(el, "enter");
          setTimeout(() => {
            implicitSubmit = false;
          }, 0);
        }
      }
    },
    true,
  );
  window.addEventListener(
    "click",
    (e) => {
      if (!armed || !e.isTrusted) return;
      const el = control(e);
      if (
        !el &&
        e.composedPath().some((n) => n instanceof HTMLLabelElement && n.control)
      )
        return;
      if (
        el?.matches(fields + ",select") ||
        (!e.detail &&
          el?.matches("button,input[type=submit]") &&
          implicitSubmit)
      )
        return;
      if (!el || e.button !== 0 || el.closest('a[target="_blank"]')) {
        fail("Unsupported click or new-tab navigation.");
        return;
      }
      flush();
      if (armed) capture(el, "click");
    },
    true,
  );
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === "flush") {
      flush();
      armed = false;
      pending.then(() => reply(true));
      return true;
    }
    if (msg.type === "field") {
      const items = matches(msg.target);
      const el = items.length === 1 ? items[0] : undefined;
      if (!el || sensitive(el)) {
        reply({});
        return;
      }
      if (msg.focus) (el as HTMLElement).focus();
      const focused =
        (el.getRootNode() as Document | ShadowRoot).activeElement === el;
      if (el instanceof HTMLSelectElement) {
        const opts = Array.from(el.options).filter(
          (o) => digest(o.value) === msg.option && !o.disabled,
        );
        reply({
          focused,
          option: opts.length === 1 ? opts[0].text : undefined,
        });
        return;
      }
      reply({
        focused,
        matches: el.matches(fields) && digest(valueOf(el)) === msg.expected,
      });
      return;
    }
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
      previous = undefined;
      editing = undefined;
      armed = true;
      share = !!msg.share;
      hasInputs = !!msg.hasInputs;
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
        ? snapshot(hasInputs && !share)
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
  void chrome.runtime.sendMessage({ type: "documentReady" }).catch(() => {});
}
