// Turns trusted user events in one document into recorded steps.
import type { KnownInput, State, Step } from "../shared";
import {
  clickedControl,
  controls,
  editors,
  fields,
  name,
  readable,
  recordTarget,
  role,
  rememberClick,
  sensitive,
  state,
  valueOf,
} from "./dom";
import { digest, knownInput, sensitiveValue, variants } from "./evidence";
import { measureFrame, type FrameLayout } from "./frame";
import { snapshot } from "./observe";

type Arm = {
  share: boolean;
  inputs?: KnownInput[];
  cameraToken?: string;
  values?: string[];
};

// The recording debugger takes the compositor image at this exact instruction.
// Keep the request as an argument in the extension's isolated world.
function pauseForStepImage(request: { token: string; id: string; layout: FrameLayout }) {
  debugger;
  return request.id;
}
type Pressed = { el: Element; initial: State | null };

const SIGN_IN = "Sign in before recording. This step was not recorded.";

export function createRecorder(send: (message: object) => void) {
  let armed = false;
  let share = false;
  let cameraToken: string | undefined;
  let values = new Set<string>();
  let inputs: KnownInput[] = [];
  let editing: Element | undefined;
  let previous: Element | undefined;
  let lastFill: { el: Element; key: string } | undefined;
  let pressed: Pressed | undefined;
  let implicitSubmit = false;

  // Remembered while a field is attached: a removed input loses its <label>.
  const keys = new WeakMap<Element, string>();
  const keyOf = (el: Element) => {
    if (!keys.has(el)) keys.set(el, role(el) + "\n" + name(el));
    return keys.get(el)!;
  };
  const control = (e: Event) =>
    e
      .composedPath()
      .find(
        (n) =>
          n instanceof Element &&
          n.matches(controls + ",input[type=password],input[type=file]"),
      ) as Element | undefined;
  const looksClickable = (e: Event) =>
    e
      .composedPath()
      .slice(0, 6)
      .some(
        (n) =>
          n instanceof HTMLElement &&
          (n.hasAttribute("onclick") ||
            getComputedStyle(n).cursor === "pointer"),
      );

  function fail(reason: string) {
    values.clear();
    armed = false;
    editing = undefined;
    send({ type: "unsupported", reason });
  }

  function stepImage(el: Element): { frameId?: string; screenshot?: Step["screenshot"] } {
    if (!cameraToken) return {};
    try {
      const known = [...values];
      const [excluded, shared] = share ? [[], known] : [known, []];
      const measure = () =>
        measureFrame(undefined, undefined, excluded, shared, el);
      const layout = measure();
      if ("reason" in layout) return { screenshot: layout };
      const frameId = pauseForStepImage({
        token: cameraToken,
        id: crypto.randomUUID(),
        layout,
      });
      const reason = "The page changed while the recording image was captured.";
      if (JSON.stringify(measure()) !== JSON.stringify(layout))
        return { frameId, screenshot: { reason } };
      return { frameId };
    } catch {
      return { screenshot: { reason: "The recording viewport could not be measured." } };
    }
  }
  let fillImages = new WeakMap<Element, ReturnType<typeof stepImage>>();

  function capture(
    el: Element,
    action: Step["action"],
    extra: Partial<Step> = {},
    replacesPrevious = false,
    typedValue?: string,
  ) {
    const recorded = recordTarget(el, inputs);
    if ("error" in recorded) return fail(recorded.error);
    const step: Step = {
      target: recorded.target,
      action,
      before: snapshot(inputs, recorded.availableKeys),
      initial: pressed?.el === el ? pressed.initial : state(el),
      ...extra,
    };
    const previousState = state(previous);
    if (action === "click") rememberClick(step.target, el);
    if (typedValue) values.add(typedValue);
    const prepared = action === "fill" ? fillImages.get(el) : undefined;
    const image = replacesPrevious ? {} : prepared ?? stepImage(el);
    if (action === "fill") fillImages.delete(el);
    if (image.screenshot) step.screenshot = image.screenshot;
    const frameId = image.frameId;
    send({
      type: "captured",
      step,
      frameId,
      typedValue,
      replacesPrevious,
      previousState,
    });
    previous = el;
    if (action !== "fill") lastFill = undefined;
  }

  function flush() {
    const el = editing;
    editing = undefined;
    if (!armed || !el) return;
    const value = valueOf(el);
    if (sensitiveValue(value)) {
      fail("Sensitive value found. Start a new recording without credentials.");
      return;
    }
    // Pages such as Wikipedia swap the focused field for a new element
    // mid-typing; the new capture then supersedes the old one.
    const key = keyOf(el);
    const replaces =
      !!lastFill &&
      lastFill.el !== el &&
      !lastFill.el.isConnected &&
      lastFill.key === key;
    const label = readable(name(el), inputs) || "input";
    const known = knownInput(value, label, !share);
    const input = {
      variants: variants(value),
      ...(el.matches("textarea," + editors) && { multiline: true }),
      words: known.words,
      echo: known.digest,
      ...(share ? { example: value } : {}),
    };
    capture(el, "fill", { input, check: { kind: "value" } }, replaces, value);
    // Added after capture: a step's evidence only knows inputs typed before it.
    if (replaces) inputs[inputs.length - 1] = known;
    else inputs.push(known);
    lastFill = { el, key };
  }

  function onInput(e: Event) {
    const el = control(e);
    if (!el) return;
    if (sensitive(el)) return fail(SIGN_IN);
    if (!el.matches(fields)) return;
    keyOf(el);
    const replaced =
      editing && !editing.isConnected && keyOf(editing) === keyOf(el);
    if (editing && editing !== el && !replaced) flush();
    editing = el;
  }

  function onPointerDown(e: Event) {
    const label = e
      .composedPath()
      .find((n): n is HTMLLabelElement => n instanceof HTMLLabelElement);
    const el = clickedControl(e.composedPath()) ?? label?.control ?? undefined;
    if (el && sensitive(el)) return fail(SIGN_IN);
    if (editing && editing !== el) flush();
    pressed = el ? { el, initial: state(el) } : undefined;
  }

  function onChange(e: Event) {
    const el = control(e);
    if (!(el instanceof HTMLSelectElement)) return;
    if (el.multiple) return fail("Multiple selection is unsupported.");
    capture(el, "select", {
      option: digest(el.value),
      check: { kind: "state", state: state(el)! },
    });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Enter" || e.isComposing) return;
    const el = control(e);
    if (!el?.matches(fields) || el.matches("textarea," + editors))
      return;
    flush();
    if (!armed) return;
    // Enter in a form also fires a click on its submit button; that click is
    // part of this step.
    implicitSubmit = true;
    capture(el, "enter");
    setTimeout(() => (implicitSubmit = false), 0);
  }

  function onClick(e: MouseEvent) {
    const el = clickedControl(e.composedPath());
    if (!el) {
      const label = e
        .composedPath()
        .some((n) => n instanceof HTMLLabelElement && n.control);
      // The label's click is followed by one on its control, recorded then.
      // Clicks on text or empty space are ignored.
      if (!label && looksClickable(e))
        fail("This element is not a standard control, so it cannot be recorded yet.");
      return;
    }
    // A click into a text field only focuses it; the fill step replays it.
    // Read-only fields act like menus, so their clicks are recorded.
    const focusOnly = el.matches(fields) && !el.matches("[readonly]");
    const submitFromEnter =
      !e.detail && el.matches("button,input[type=submit]") && implicitSubmit;
    if (focusOnly || el instanceof HTMLSelectElement || submitFromEnter) return;
    if (e.button !== 0 || el.closest('a[target="_blank"]'))
      return fail("Unsupported click or new-tab navigation.");
    flush();
    if (armed) capture(el, "click");
  }

  const listen = <E extends Event>(type: string, handler: (e: E) => void) =>
    window.addEventListener(
      type,
      (e) => {
        if (armed && e.isTrusted) handler(e as E);
      },
      true,
    );
  // A page may replace a search field in the middle of typing. Take its image
  // before the edit so focus transfer and subsequent keystrokes can complete.
  listen("beforeinput", (e) => {
    const el = control(e);
    if (!el?.matches(fields) || sensitive(el) || fillImages.has(el)) return;
    if (editing && !editing.isConnected && keyOf(editing) === keyOf(el)) {
      const first = fillImages.get(editing);
      if (first) { fillImages.set(el, first); return; }
    }
    if (lastFill && !lastFill.el.isConnected && lastFill.key === keyOf(el)) return;
    fillImages.set(el, stepImage(el));
  });
  listen("input", onInput);
  listen("pointerdown", onPointerDown);
  listen("change", onChange);
  listen("keydown", onKeyDown);
  listen("click", onClick);
  window.addEventListener("focusout", flush, true);
  window.addEventListener("pagehide", flush, true);

  return {
    arm(options: Arm) {
      if (armed && cameraToken === options.cameraToken) return;
      fillImages = new WeakMap();
      previous = editing = lastFill = pressed = undefined;
      share = options.share;
      cameraToken = options.cameraToken;
      values = new Set(options.values);
      inputs = options.inputs ?? [];
      armed = true;
    },
    disarm() {
      values.clear();
      cameraToken = undefined;
      armed = false;
    },
    flush() {
      flush();
      values.clear();
      armed = false;
    },
    inputs: () => inputs,
  };
}
