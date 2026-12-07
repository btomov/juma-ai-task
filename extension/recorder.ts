// Turns trusted user events in one document into recorded steps.
import type { KnownInput, State, Step } from "../shared";
import {
  controls,
  describe,
  fields,
  name,
  role,
  sensitive,
  state,
  valueOf,
} from "./dom";
import { digest, knownInput, sensitiveValue, variants } from "./evidence";
import { snapshot } from "./observe";
import { changedFrame, framePoint, type FramePoint } from "./frame";

type Arm = { share: boolean; inputs?: KnownInput[] };
type Pressed = { el: Element; initial: State | null; point: FramePoint };

const SIGN_IN = "Sign in before recording. This step was not recorded.";

export function createRecorder(send: (message: object) => void) {
  let armed = false;
  let share = false;
  let privateText = false;
  let fieldPoint: FramePoint | undefined;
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
    armed = false;
    editing = undefined;
    send({ type: "unsupported", reason });
  }

  function capture(
    el: Element,
    action: Step["action"],
    extra: Partial<Step> = {},
    replacesPrevious = false,
  ) {
    const step: Step = {
      target: describe(el, inputs),
      action,
      before: snapshot(inputs),
      initial: pressed?.el === el ? pressed.initial : state(el),
      ...extra,
    };
    const previousState = previous?.isConnected ? state(previous) : null;
    const point = action === "fill" && fieldPoint ? fieldPoint :
      pressed?.el === el && action === "click" ? pressed.point : framePoint(el);
    send({
      type: "captured", step, point,
      currentPoint: action === "fill" ? framePoint(el) : point,
      replacesPrevious, previousState,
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
    const label = describe(el, inputs).label || "input";
    const known = knownInput(value, label, !share);
    const input = {
      variants: variants(value),
      words: known.words,
      echo: known.digest,
      ...(share ? { example: value } : {}),
    };
    capture(el, "fill", { input, check: { kind: "value" } }, replaces);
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
    if (!editing && !replaced) fieldPoint = pressed?.el === el ? pressed.point : framePoint(el);
    if (!share) privateText = true;
    changedFrame();
    editing = el;
  }

  function onPointerDown(e: Event) {
    const label = e
      .composedPath()
      .find((n): n is HTMLLabelElement => n instanceof HTMLLabelElement);
    const el = control(e) ?? label?.control ?? undefined;
    if (el && sensitive(el)) return fail(SIGN_IN);
    if (editing && editing !== el) flush();
    pressed = el ? { el, initial: state(el), point: framePoint(el) } : undefined;
    if (pressed) send({ type: "rememberFrame", point: pressed.point });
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
    if (!el?.matches(fields) || el.matches("textarea,[contenteditable=true]"))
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
    const el = control(e);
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
  listen("input", onInput);
  listen("pointerdown", onPointerDown);
  listen("change", onChange);
  listen("keydown", onKeyDown);
  listen("click", onClick);
  window.addEventListener("focusout", flush, true);
  window.addEventListener("pagehide", flush, true);

  return {
    arm(options: Arm) {
      previous = editing = lastFill = pressed = undefined;
      share = options.share;
      inputs = options.inputs ?? [];
      changedFrame();
      privateText = inputs.some((input) => input.hidden);
      armed = true;
    },
    disarm() {
      armed = false;
    },
    flush() {
      flush();
      armed = false;
    },
    inputs: () => inputs,
    privateText: () => privateText,
    armed: () => armed,
  };
}
