// Content script: records user actions and answers the runner's questions
// about the page. Runs in the isolated world of every recorded or replayed tab.
import { measureFrame } from "./frame";
import type { Message } from "../shared";
import {
  clickTargets,
  fields,
  matches,
  probe,
  rememberVerifiedField,
  safeLabel,
  sensitive,
  valueOf,
} from "./dom";
import { digest } from "./evidence";
import { snapshot } from "./observe";
import { createRecorder } from "./recorder";
import { createReplayOverlay } from "./replay-overlay";

type Overlay = ReturnType<typeof createReplayOverlay>;

// Focuses a field on request and reports its focus and, for a select, the
// recorded option or, for a text field, whether it holds the expected value.
function inspectField(msg: Message, overlay?: Overlay) {
  const items = matches(msg.target);
  const el = items.length === 1 ? items[0] : undefined;
  if (!el || sensitive(el)) return {};
  if (msg.focus) (el as HTMLElement).focus();
  const root = el.getRootNode() as Document | ShadowRoot;
  const focused = root.activeElement === el;
  if (el instanceof HTMLSelectElement) {
    const options = Array.from(el.options).filter(
      (o) => digest(o.value) === msg.option && !o.disabled,
    );
    const option = options.length === 1 ? options[0].text : undefined;
    if (focused && msg.focus && option) overlay?.select(el, safeLabel(option));
    return { focused, option };
  }
  const holds = el.matches(fields) && digest(valueOf(el)) === msg.expected;
  if (holds) rememberVerifiedField(el, msg.target);
  return { focused, matches: holds };
}

function install() {
  let overlay: Overlay | undefined;
  let pending: Promise<unknown> = Promise.resolve();
  const recorder = createRecorder((message) => {
    pending = chrome.runtime.sendMessage(message).catch(() => {});
  });

  let lastMutation = performance.now();
  new MutationObserver(() => {
    lastMutation = performance.now();
  }).observe(document, {
    subtree: true,
    attributes: true,
    childList: true,
    characterData: true,
  });

  // A dispatched click must land on the resolved target or the label standing
  // in for it. Anything else is cancelled before the page sees it.
  let guard: Element[] = [];
  let delivery: "pending" | "landed" | "missed" = "pending";
  for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
    window.addEventListener(
      type,
      (e) => {
        if (!guard.length || !e.isTrusted) return;
        const path = e.composedPath();
        if (delivery === "missed" || !guard.some((el) => path.includes(el))) {
          delivery = "missed";
          e.preventDefault();
          e.stopImmediatePropagation();
        } else if (type === "click") {
          delivery = "landed";
          if (e instanceof MouseEvent) overlay?.click(e.clientX, e.clientY);
        }
      },
      true,
    );
  }

  const handlers: Record<string, (msg: Message) => unknown> = {
    arm: (msg) => {
      recorder.arm({ share: !!msg.share, inputs: msg.inputs, cameraToken: msg.cameraToken, values: msg.values });
    },
    disarm: () => recorder.disarm(),
    flush: () => {
      recorder.flush();
      return pending;
    },
    measureFrame: (msg) =>
      measureFrame(msg.target, overlay?.host, msg.excludedValues, msg.sharedValues),
    captureMode: (msg) => overlay?.captureMode(!!msg.hidden),
    snapshot: (msg) => snapshot(msg.inputs ?? recorder.inputs()),
    probe: (msg) => probe(msg.target, msg.point, overlay?.clearHitPoint),
    quiet: () => performance.now() - lastMutation,
    guard: (msg) => {
      const items = matches(msg.target);
      guard = items.length === 1 ? clickTargets(items[0]) : [];
      delivery = "pending";
      return guard.length > 0;
    },
    unguard: () => {
      guard = [];
      return delivery;
    },
    field: (msg) => inspectField(msg, overlay),
    progress: (msg) => {
      overlay ??= createReplayOverlay(() => {
        void chrome.runtime.sendMessage({ type: "stopRun" });
      });
      overlay.progress(msg.name);
    },
    aim: (msg) => overlay?.aim(msg.point, msg.bounds),
    finished: () => {
      overlay?.remove();
      overlay = undefined;
    },
  };
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    const handler = handlers[msg.type];
    if (!handler) return;
    Promise.resolve()
      .then(() => handler(msg))
      .then(
        (value) => reply(value ?? true),
        () => reply(null),
      );
    return true;
  });
}

const world = globalThis as typeof globalThis & { showMeOnceReady?: boolean };
if (!world.showMeOnceReady) {
  world.showMeOnceReady = true;
  install();
  void chrome.runtime.sendMessage({ type: "documentReady" }).catch(() => {});
}
