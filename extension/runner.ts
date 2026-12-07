import {
  stepsOf,
  summary,
  verification,
  type Observation,
  type Saved,
  type Result,
} from "../shared";
import { destination, occurrences, errors, regionChange } from "./checks";
import { digest, targetKey, variants } from "./evidence";

export const delay = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));
async function pauseBetweenSteps(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}
export const ask = (tabId: number, type: string, fields = {}) =>
  chrome.tabs.sendMessage(tabId, { type, ...fields });
export const inject = (tabId: number) =>
  chrome.scripting.executeScript({
    target: { tabId },
    injectImmediately: true,
    files: ["page.js"],
  });
export async function replay(
  record: Saved,
  signal: AbortSignal,
  onTab: (id: number) => void,
  values: Record<string, string> = {},
  stepDelayMs = 0,
): Promise<Result> {
  const result: Result = {
    runId: crypto.randomUUID(),
    outcome: "stopped",
    verifiedSteps: 0,
    reason: "",
  };
  const steps = stepsOf(record);
  result.recordingId = record.id;
  const outcomes = steps.map((s) => ({
    action: summary(s),
    outcome: "pending" as "pending" | "passed" | "stopped" | "satisfied",
    detail: "",
  }));
  result.steps = outcomes;
  result.inputs = Object.fromEntries(
    steps.flatMap((s, i) =>
      s.action === "fill" && s.input?.example !== undefined
        ? [[String(i), values[i]]]
        : [],
    ),
  );
  let tabId: number | undefined;
  let attached = false;
  const inflight = new Set<string>();
  let lastTraffic = Date.now();
  let dialogReason = "";
  const ensureActive = () => {
    signal.throwIfAborted();
    if (dialogReason) throw Error(dialogReason);
  };
  const network = (
    src: chrome.debugger.Debuggee,
    method: string,
    params?: object,
  ) => {
    if (src.tabId === tabId && method === "Page.javascriptDialogOpening") {
      dialogReason = "A browser dialog interrupted the task.";
      void chrome.debugger
        .sendCommand(src, "Page.handleJavaScriptDialog", { accept: false })
        .catch(() => {});
      return;
    }
    if (src.tabId !== tabId || !params || !("requestId" in params)) return;
    const id = String(params.requestId);
    if (method === "Network.requestWillBeSent") inflight.add(id);
    else if (
      method === "Network.loadingFinished" ||
      method === "Network.loadingFailed"
    )
      inflight.delete(id);
    else return;
    lastTraffic = Date.now();
  };
  chrome.debugger.onEvent.addListener(network);
  try {
    tabId = (await chrome.tabs.create({ url: "about:blank", active: true }))
      .id!;
    const tab = tabId;
    onTab(tab);
    const command = (name: string, params = {}) =>
      chrome.debugger.sendCommand({ tabId: tab }, name, params);
    await chrome.debugger.attach({ tabId: tab }, "1.3");
    attached = true;
    await command("Network.enable");
    await command("Page.enable");
    await chrome.tabs.update(tab, { url: record.start });
    const deadline = Date.now() + 15000;
    while (true) {
      ensureActive();
      const info = await chrome.tabs.get(tab);
      if (info.status === "complete" && info.url !== "about:blank") break;
      if (Date.now() > deadline) throw Error("Starting page timed out.");
      await delay(100);
    }
    await inject(tab);

    const start: Observation = await ask(tab, "snapshot");
    if (
      start.origin !== steps[0].before.origin ||
      start.pathDigest !== steps[0].before.pathDigest
    )
      throw Error("The recorded starting page did not open.");
    const key = async (
      key: string,
      code: string,
      vk: number,
      text?: string,
      modifiers = 0,
    ) => {
      ensureActive();
      await command("Input.dispatchKeyEvent", {
        type: "keyDown",
        key,
        code,
        windowsVirtualKeyCode: vk,
        modifiers,
        ...(text ? { text } : {}),
      });
      await command("Input.dispatchKeyEvent", {
        type: "keyUp",
        key,
        code,
        windowsVirtualKeyCode: vk,
        modifiers,
      });
    };
    for (const [index, step] of steps.entries()) {
      if (index > 0 && stepDelayMs > 0) await pauseBetweenSteps(stepDelayMs, signal);
      ensureActive();
      const check = step.check;
      if (!check) throw Error("Step has no verification check.");
      const title =
        "Step " + (index + 1) + " of " + steps.length + " · " + summary(step);
      await chrome.storage.session.set({ running: title });
      await ask(tab, "progress", { name: title });
      const settleUntil = Date.now() + 1800;
      while (Date.now() < settleUntil) {
        ensureActive();
        if (
          !inflight.size &&
          Date.now() - lastTraffic > 180 &&
          (await ask(tab, "quiet")) > 180
        )
          break;
        await delay(80);
      }
      const target = step.target;
      const probe = () => ask(tab, "probe", { target, point: true });
      const before: Observation = await ask(tab, "snapshot");
      if (before.origin !== step.before.origin)
        throw Error("Unexpected page origin.");
      if (
        check.kind === "linked" &&
        before.route?.[check.source].includes(
          variants(values[check.input])[" "],
        )
      )
        throw Error("Expected input-linked text was already present.");
      if (
        check.kind === "available" &&
        before.controls?.includes(targetKey(check.target))
      )
        throw Error("The next control was already available.");
      if (check.kind === "appearance" && occurrences(before, check.landmark))
        throw Error(
          "The expected result was already visible before the action.",
        );
      const deadline = Date.now() + 4500;
      let ready;
      do {
        ensureActive();
        const first = await probe();
        if (first.count > 1)
          throw Error("Ambiguous target: multiple controls match.");
        if (first.point) {
          await command("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            ...first.point,
          });
          await ask(tab, "aim", { point: first.point, bounds: first.bounds });
          await pauseBetweenSteps(200, signal);
          const again = await probe();
          if (
            again.point?.x === first.point.x &&
            again.point?.y === first.point.y
          ) {
            ready = again;
            break;
          }
        } else await delay(100);
      } while (Date.now() < deadline);
      if (!ready) throw Error("Target not found, covered, or unstable.");
      if (
        check.kind === "state" &&
        ready.state?.property === check.state.property &&
        ready.state.value === check.state.value
      ) {
        outcomes[index].outcome = "satisfied";
        result.verifiedSteps++;
        result.reason = "Recorded control state already satisfied.";
        outcomes[index].detail = result.reason;
        continue;
      }
      const field = (extra = {}) => ask(tab, "field", { target, ...extra });
      if (step.action === "fill" || step.action === "click") {
        if (!(await ask(tab, "guard", { target })))
          throw Error("Target changed before the click.");
        ensureActive();
        const mouse = { ...ready.point, button: "left", clickCount: 1 };
        await command("Input.dispatchMouseEvent", {
          type: "mousePressed",
          ...mouse,
        });
        await command("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          ...mouse,
        });
        let delivery;
        try {
          delivery = await ask(tab, "unguard");
        } catch (e) {
          if (check.kind !== "navigation") throw e;
        }
        if (
          delivery === "missed" ||
          (delivery !== "landed" && check.kind !== "navigation")
        )
          throw Error("The click did not reach the recorded target.");
      }
      if (step.action === "fill") {
        if (!(await field()).focused)
          throw Error("The recorded field did not receive focus.");
        // Chrome's editing command works across OS keyboard layouts.
        await command("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "a",
          code: "KeyA",
          commands: ["selectAll"],
        });
        await command("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "a",
          code: "KeyA",
        });
        await key("Backspace", "Backspace", 8);
        for (const char of values[index]) {
          if (!(await field()).focused)
            throw Error("Field lost focus during typing.");
          await key(
            char,
            /^[a-z]$/i.test(char) ? "Key" + char.toUpperCase() : "",
            char.length === 1 ? char.toUpperCase().charCodeAt(0) : 0,
            char,
          );
        }
      }
      if (step.action === "enter") {
        if (!(await field({ focus: true })).focused)
          throw Error("Enter target could not be focused.");
        await key("Enter", "Enter", 13, "\r");
      }
      if (step.action === "select") {
        const info = await field({ focus: true, option: step.option });
        if (!info.focused || !info.option)
          throw Error("The recorded option is missing or ambiguous.");
        for (const char of info.option)
          await key(char, "", char.toUpperCase().charCodeAt(0), char);
      }
      const end = Date.now() + 10000;
      let passed = false;
      let matchingSince = 0;
      let progressDocument = before.route?.document;
      do {
        ensureActive();
        if (check.kind === "value")
          passed = (await field({ expected: digest(values[index]) })).matches;
        if (check.kind === "state") {
          const { state } = await ask(tab, "probe", { target });
          passed =
            state?.property === check.state.property &&
            state.value === check.state.value;
        }
        if (check.kind === "available")
          passed =
            (await ask(tab, "probe", { target: check.target, point: true }))
              .point != null;
        if (check.kind === "appearance")
          passed =
            occurrences(await ask(tab, "snapshot"), check.landmark) === 1;
        if (check.kind === "navigation") {
          try {
            await inject(tab);
            const after: Observation = await ask(tab, "snapshot");
            if (after.route?.document !== progressDocument) {
              await ask(tab, "progress", { name: title });
              progressDocument = after.route?.document;
            }
            passed = destination(check, before, after, values);
          } catch {
            /* The old document may disappear while committing navigation. */
          }
        }
        if (check.kind === "region")
          passed =
            regionChange(before, await ask(tab, "snapshot"), check.id) ===
            check.change;
        if (check.kind === "linked")
          passed = (await ask(tab, "snapshot")).route?.[check.source].includes(
            variants(values[check.input])[" "],
          );
        const quiet = await ask(tab, "quiet").catch(() => 0);
        matchingSince = passed ? matchingSince || Date.now() : 0;
        const settled =
          quiet >= 140 ||
          (matchingSince > 0 && Date.now() - matchingSince >= 400);
        if (settled) {
          const now: Observation = await ask(tab, "snapshot");
          const unexpected = errors(now).find(
            (e) =>
              !errors(before).includes(e) && !step.expectedErrors?.includes(e),
          );
          if (unexpected) {
            // Page errors can echo withheld arguments. Keep their contents out of persisted diagnostics.
            throw Error(
              "The page reported an unexpected alert or validation error.",
            );
          }
        }
        if (passed && settled) break;
        passed = false;
        await delay(125);
      } while (Date.now() < end);
      if (!passed) {
        if (check.kind === "appearance")
          throw Error(
            "The click reached " +
              (target.label || target.role) +
              ", but " +
              (check.landmark.label || check.landmark.role) +
              " did not appear within 10 seconds.",
          );
        throw Error("Verification timed out: " + verification(step) + ".");
      }
      result.reason = verification(step);
      if (
        check.kind === "navigation" &&
        check.segments.some(
          (s) =>
            "input" in s && !s.separator && /\s/.test(values[s.input]?.trim()),
        )
      )
        result.reason +=
          ". Input-dependent path segment omitted: the recording showed no space separator.";
      outcomes[index].outcome = "passed";
      outcomes[index].detail = result.reason;
      result.verifiedSteps++;
    }
    result.outcome = "passed";
    return result;
  } catch (error) {
    result.reason = signal.aborted
      ? "Stopped by request."
      : error instanceof Error
        ? error.message
        : "The run was interrupted.";
    if (outcomes[result.verifiedSteps]) {
      outcomes[result.verifiedSteps].outcome = "stopped";
      outcomes[result.verifiedSteps].detail = result.reason;
    }
    if (steps.length > 1)
      result.reason =
        "Step " +
        (result.verifiedSteps + 1) +
        " of " +
        steps.length +
        ": " +
        result.reason;
    return result;
  } finally {
    chrome.debugger.onEvent.removeListener(network);
    if (attached && tabId) {
      await ask(tabId, "finished").catch(() => {});
      await ask(tabId, "unguard").catch(() => {});
      await chrome.debugger.detach({ tabId }).catch(() => {});
    }
  }
}
