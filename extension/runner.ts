// Replays a saved task in a fresh tab through the Chrome debugger, verifying
// every step. A run never guesses: it stops with the reason it could not go on.
import {
  summary,
  targetName,
  verification,
  type KnownInput,
  type Observation,
  type Result,
  type State,
  type Step,
  type StepOutcome,
  type Target,
  type Task,
  type Values,
} from "../shared";
import {
  destinationMismatch,
  errors,
  occurrences,
  regionChange,
  skipsSpacedSegment,
} from "./checks";
import type { Aimed, Probe } from "./dom";
import { digest, knownInput, targetKey, variants } from "./evidence";
import { runScreenshot } from "./screenshots";
import { pressBackspace, pressEnter, selectAll, typeText } from "./keyboard";

export const delay = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));
export const ask = (tabId: number, type: string, fields = {}) =>
  chrome.tabs.sendMessage(tabId, { type, ...fields });
export const inject = (tabId: number) =>
  chrome.scripting.executeScript({
    target: { tabId },
    injectImmediately: true,
    files: ["page.js"],
  });

const START_MS = 15000;
const SETTLE_MS = 1800;
const RESOLVE_MS = 4500;
const VERIFY_MS = 10000;

type Traffic = { inflight: Set<string>; last: number };
type Run = {
  tab: number;
  task: Task;
  values: Values;
  signal: AbortSignal;
  traffic: Traffic;
  command: (method: string, params?: object) => Promise<unknown>;
  // Throws once the run was stopped, its tab closed or a dialog interrupted it.
  ensureRunning: () => void;
};

class PageError extends Error {}

const sameState = (a: State | null | undefined, b: State) =>
  a?.property === b.property && a.value === b.value;
const typed = (run: Run, input: number) =>
  variants(run.values[input] ?? "")[" "];
const title = (run: Run, step: Step, index: number) =>
  `Step ${index + 1} of ${run.task.steps.length} · ${summary(step)}`;

async function pause(ms: number, signal: AbortSignal) {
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

// Echoes of run values the page may show for steps up to `index`, so evidence
// such as “Added {input} to cart” is compared the same way it was recorded.
function known(run: Run, index: number): KnownInput[] {
  return run.task.steps.flatMap((s, i) =>
    s.action === "fill" && i <= index
      ? [
          knownInput(
            run.values[i] ?? "",
            s.target.label || "input",
            s.input?.example === undefined,
          ),
        ]
      : [],
  );
}
const look = (run: Run, index: number, availabilityTarget?: Target): Promise<Observation> =>
  ask(run.tab, "snapshot", { inputs: known(run, index), availabilityTarget });

async function openStart(run: Run) {
  await run.command("Network.enable");
  await run.command("Page.enable");
  await chrome.tabs.update(run.tab, { url: run.task.start });
  const deadline = Date.now() + START_MS;
  while (true) {
    run.ensureRunning();
    const info = await chrome.tabs.get(run.tab);
    if (info.status === "complete" && info.url !== "about:blank") break;
    if (Date.now() > deadline)
      throw Error("The starting page did not finish loading in 15 seconds.");
    await delay(100);
  }
  await inject(run.tab);
  const start = await look(run, -1);
  const recorded = run.task.steps[0].before;
  if (start.origin !== recorded.origin)
    throw Error("The starting page redirected to another site.");
  if (start.pathDigest !== recorded.pathDigest ||
      (recorded.hashPathDigest !== undefined && start.hashPathDigest !== recorded.hashPathDigest))
    throw Error(
      "The starting page redirected elsewhere, possibly to a sign-in page.",
    );
}

async function settle(run: Run) {
  const until = Date.now() + SETTLE_MS;
  while (Date.now() < until) {
    run.ensureRunning();
    const idle =
      !run.traffic.inflight.size && Date.now() - run.traffic.last > 180;
    if (idle && (await ask(run.tab, "quiet")) > 180) return;
    await delay(80);
  }
}

// A check proves a transition, so its end state must not exist beforehand.
function checkPreconditions(run: Run, step: Step, before: Observation) {
  const check = step.check!;
  if (
    check.kind === "linked" &&
    before.route?.[check.source].includes(typed(run, check.input))
  )
    throw Error("The input-linked text was on the page before the action.");
  if (
    check.kind === "available" &&
    before.controls?.includes(targetKey(check.target))
  )
    throw Error(targetName(check.target) + " was available before the action.");
  if (check.kind === "appearance" && occurrences(before, check.landmark))
    throw Error("The expected result was visible before the action.");
}

async function resolve(run: Run, step: Step): Promise<Aimed> {
  const name = targetName(step.target);
  const probe = (): Promise<Probe> =>
    ask(run.tab, "probe", {
      target: step.target, point: true,
      expectedProperty: step.check?.kind === "state" ? step.check.state.property : undefined,
    });
  const deadline = Date.now() + RESOLVE_MS;
  let last: Probe = { count: 0, state: null };
  while (Date.now() < deadline) {
    run.ensureRunning();
    last = await probe();
    // Hydration can briefly render both the old control and its replacement.
    if (!last.point) {
      await delay(100);
      continue;
    }
    await run.command("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...last.point,
    });
    await ask(run.tab, "aim", { point: last.point, bounds: last.bounds });
    await pause(200, run.signal);
    // Hover effects can redraw or move the target; only a stable one is
    // clicked.
    const again = await probe();
    if (again.point?.x === last.point.x && again.point?.y === last.point.y)
      return again as Aimed;
    last = again;
  }
  if (last.count > 1)
    throw Error(`Ambiguous target: ${last.count} controls match ${name}.`);
  if (!last.count) throw Error(`Could not find ${name} on the page.`);
  switch (last.problem) {
    case "disabled":
      throw Error(`${name} stayed disabled.`);
    case "covered":
      throw Error(`${name} is covered by ${last.cover || "another element"}.`);
    case "offscreen":
      throw Error(`${name} could not be scrolled into view.`);
  }
  throw Error(`${name} kept moving and never settled.`);
}

async function click(run: Run, step: Step, ready: Aimed) {
  const name = targetName(step.target);
  if (!(await ask(run.tab, "guard", { target: step.target })))
    throw Error(`${name} changed just before the click.`);
  run.ensureRunning();
  const mouse = { ...ready.point, button: "left", clickCount: 1 };
  for (const type of ["mousePressed", "mouseReleased"])
    await run.command("Input.dispatchMouseEvent", { type, ...mouse });
  const navigates = step.check?.kind === "navigation";
  let delivery;
  try {
    delivery = await ask(run.tab, "unguard");
  } catch (e) {
    // The document is already gone when the click navigated.
    if (!navigates) throw e;
  }
  if (delivery === "missed" || (delivery !== "landed" && !navigates))
    throw Error(`The click did not reach ${name}; something else received it.`);
}

async function act(run: Run, step: Step, index: number, ready: Aimed) {
  const name = targetName(step.target);
  const field = (extra = {}) =>
    ask(run.tab, "field", { target: step.target, ...extra });
  const send = run.command;
  switch (step.action) {
    case "click":
      return click(run, step, ready);
    case "fill":
      await click(run, step, ready);
      if (!(await field()).focused) throw Error(`${name} did not get focus.`);
      await selectAll(send);
      await pressBackspace(send);
      return typeText(send, run.values[index] ?? "", async () => {
        run.ensureRunning();
        if (!(await field()).focused)
          throw Error(`${name} lost focus during typing.`);
      });
    case "enter":
      if (!(await field({ focus: true })).focused)
        throw Error(`${name} could not be focused to press Enter.`);
      return pressEnter(send);
    case "select": {
      const info = await field({ focus: true, option: step.option });
      if (!info.focused || !info.option)
        throw Error(`The recorded option is missing or ambiguous in ${name}.`);
      // A native select menu is a popup outside the page; type-ahead picks the
      // option without opening it.
      return typeText(send, info.option);
    }
  }
}

const performed = {
  click: "The click reached",
  fill: "Typing finished in",
  enter: "Enter was pressed in",
  select: "The option was chosen in",
};

async function verify(
  run: Run,
  step: Step,
  index: number,
  before: Observation,
) {
  const check = step.check!;
  let documentId = before.route?.document;
  let mismatch = "";
  const holds = async (): Promise<boolean> => {
    switch (check.kind) {
      case "value": {
        const expected = digest(run.values[index] ?? "");
        return (await ask(run.tab, "field", { target: step.target, expected }))
          .matches;
      }
      case "state": {
        const probe = await ask(run.tab, "probe", {
          target: step.target, afterClick: step.action === "click", expectedProperty: check.state.property,
        });
        return sameState(probe.state, check.state);
      }
      case "available": {
        const probe = await ask(run.tab, "probe", {
          target: check.target,
          point: true,
        });
        return probe.point != null;
      }
      case "appearance":
        return occurrences(await look(run, index), check.landmark) === 1;
      case "region": {
        const after = await look(run, index);
        return regionChange(before, after, check.id) === check.change;
      }
      case "linked": {
        const after = await look(run, index);
        return !!after.route?.[check.source].includes(typed(run, check.input));
      }
      case "navigation": {
        await inject(run.tab);
        const after = await look(run, index);
        if (after.route?.document !== documentId) {
          documentId = after.route?.document;
          await ask(run.tab, "progress", { name: title(run, step, index) });
        }
        mismatch = destinationMismatch(
          check,
          before,
          after,
          run.values,
          run.task.steps,
        );
        return !mismatch;
      }
    }
  };
  const end = Date.now() + VERIFY_MS;
  let matchingSince = 0;
  do {
    run.ensureRunning();
    try {
      const passed = await holds();
      const quiet = await ask(run.tab, "quiet");
      matchingSince = passed ? matchingSince || Date.now() : 0;
      const settled =
        quiet >= 140 || (passed && Date.now() - matchingSince >= 400);
      if (settled) {
        const now = await look(run, index);
        const unexpected = errors(now).find(
          (e) =>
            !errors(before).includes(e) && !step.expectedErrors?.includes(e),
        );
        // errorText is scrubbed page text: withheld inputs appear as {field}.
        if (unexpected)
          throw new PageError(
            now.errorText?.[unexpected] ??
              "The page reported an unexpected alert or validation error.",
          );
      }
      if (passed && settled) return;
    } catch (e) {
      // A navigating document cannot answer; keep polling until the deadline.
      if (e instanceof PageError) throw e;
      matchingSince = 0;
    }
    await delay(125);
  } while (Date.now() < end);

  const seconds = VERIFY_MS / 1000 + " seconds";
  if (check.kind === "appearance") {
    const result = check.landmark.label
      ? `“${check.landmark.label}”`
      : "the " + check.landmark.role;
    throw Error(
      `${performed[step.action]} ${targetName(step.target)}, but ${result} did not appear within ${seconds}.`,
    );
  }
  if (check.kind === "navigation" && mismatch) throw Error(mismatch);
  if (check.kind === "value")
    throw Error(`${targetName(step.target)} does not hold the typed value.`);
  throw Error(
    `Not confirmed within ${seconds}: ${verification(step, run.task.steps)}.`,
  );
}

// Tracks network requests for settling, and turns a dialog, a closed tab or a
// cancelled debugging banner into a reason to stop.
function watchDebugger(
  tab: () => number | undefined,
  traffic: Traffic,
  interrupt: (reason: string) => void,
) {
  const onEvent = (
    source: chrome.debugger.Debuggee,
    method: string,
    params?: object,
  ) => {
    if (source.tabId !== tab()) return;
    if (method === "Page.javascriptDialogOpening") {
      interrupt(
        "A browser dialog interrupted the task. It was dismissed, not confirmed.",
      );
      void chrome.debugger
        .sendCommand(source, "Page.handleJavaScriptDialog", { accept: false })
        .catch(() => {});
      return;
    }
    if (!params || !("requestId" in params)) return;
    const id = String(params.requestId);
    if (method === "Network.requestWillBeSent") traffic.inflight.add(id);
    else if (/^Network\.loading(Finished|Failed)$/.test(method))
      traffic.inflight.delete(id);
    else return;
    traffic.last = Date.now();
  };
  const onDetach = (source: chrome.debugger.Debuggee, reason: string) => {
    if (source.tabId !== tab()) return;
    interrupt(
      reason === "target_closed"
        ? "The run tab was closed."
        : "Chrome ended the debugging session; its banner may have been cancelled.",
    );
  };
  chrome.debugger.onEvent.addListener(onEvent);
  chrome.debugger.onDetach.addListener(onDetach);
  return () => {
    chrome.debugger.onEvent.removeListener(onEvent);
    chrome.debugger.onDetach.removeListener(onDetach);
  };
}

type ReplayOptions = {
  signal: AbortSignal;
  onTab: (id: number) => void;
  stepDelayMs?: number;
  onProgress?: (verified: number, total: number) => void;
};

export async function replay(
  task: Task,
  values: Values,
  { signal, onTab, stepDelayMs = 0, onProgress }: ReplayOptions,
): Promise<Result> {
  const steps = task.steps;
  const outcomes = steps.map(
    (s): StepOutcome => ({
      action: summary(s),
      outcome: "pending",
      detail: "",
    }),
  );
  const result: Result = {
    runId: crypto.randomUUID(),
    recordingId: task.id,
    startedAt: new Date().toISOString(),
    recording: {
      ...task,
      steps: steps.map(({ screenshot, input, ...step }) => ({
        ...step,
        ...(input ? { input: { variants: {} } } : {}),
      })),
    },
    outcome: "stopped",
    verifiedSteps: 0,
    reason: "",
    steps: outcomes,
    // Only values whose retention the author allowed are kept with the run.
    inputs: Object.fromEntries(
      steps.flatMap((s, i) =>
        s.action === "fill" && s.input?.example !== undefined
          ? [[String(i), values[i]]]
          : [],
      ),
    ),
  };
  // These values live only in this replay. The content script returns mask
  // rectangles, so neither the text nor a list of matches enters the archive.
  const runValues = (shared: boolean) => [
    ...new Set(
      steps.flatMap((step, index) =>
        step.action === "fill" &&
        (step.input?.example !== undefined) === shared &&
        values[index]
          ? [values[index]]
          : [],
      ),
    ),
  ];
  const excludedValues = runValues(false);
  const sharedValues = runValues(true);
  let tab: number | undefined;
  let interruption = "";
  const traffic: Traffic = { inflight: new Set(), last: Date.now() };
  const unwatch = watchDebugger(
    () => tab,
    traffic,
    (reason) => (interruption ||= reason),
  );
  try {
    signal.throwIfAborted();
    tab = (await chrome.tabs.create({ url: "about:blank", active: true })).id!;
    onTab(tab);
    const target = { tabId: tab };
    await chrome.debugger.attach(target, "1.3");
    const run: Run = {
      tab,
      task,
      values,
      signal,
      traffic,
      command: (method, params = {}) =>
        chrome.debugger.sendCommand(target, method, params),
      ensureRunning: () => {
        signal.throwIfAborted();
        if (interruption) throw Error(interruption);
      },
    };
    await openStart(run);
    for (const [index, step] of steps.entries()) {
      if (index > 0 && stepDelayMs > 0) await pause(stepDelayMs, signal);
      run.ensureRunning();
      const check = step.check;
      if (!check) throw Error("This step has no verification check.");
      const name = title(run, step, index);
      await chrome.storage.session.set({ running: name });
      await ask(tab, "progress", { name });
      await settle(run);
      const before = await look(run, index, step.check?.kind === "available" ? step.check.target : undefined);
      if (before.origin !== step.before.origin)
        throw Error("The task left the recorded site.");
      checkPreconditions(run, step, before);
      const ready = await resolve(run, step);
      outcomes[index].screenshot = await runScreenshot(tab, {
        excludedValues,
        sharedValues,
        origin: step.before.origin,
        target: step.target,
      });
      run.ensureRunning();
      if (check.kind === "state" && sameState(ready.state, check.state)) {
        outcomes[index].outcome = "satisfied";
        outcomes[index].detail = "Already in the recorded state.";
      } else {
        await act(run, step, index, ready);
        await verify(run, step, index, before);
        outcomes[index].outcome = "passed";
        outcomes[index].detail = verification(step, steps);
        if (check.kind === "navigation" && skipsSpacedSegment(check, values))
          outcomes[index].detail +=
            ". The path was not compared: the recording never showed how this site writes spaces";
      }
      result.verifiedSteps++;
      onProgress?.(result.verifiedSteps, steps.length);
    }
    const endTab = await chrome.tabs.get(tab).catch(() => undefined);
    if (endTab?.url && /^https?:/.test(endTab.url))
      result.finalOrigin = new URL(endTab.url).origin;
    result.outcome = "passed";
    const plural = steps.length === 1 ? "" : "s";
    result.reason = `All ${steps.length} step${plural} verified. ${outcomes.at(-1)!.detail}`;
    return result;
  } catch (error) {
    result.reason = signal.aborted
      ? "Stopped by request."
      : interruption ||
        (error instanceof Error ? error.message : "The run was interrupted.");
    const failed = outcomes[result.verifiedSteps];
    if (failed) {
      if (!failed.screenshot && tab && !signal.aborted && !interruption)
        failed.screenshot = await runScreenshot(tab, {
          excludedValues,
          sharedValues,
          origin: steps[result.verifiedSteps].before.origin,
          target: steps[result.verifiedSteps].target,
        });
      failed.outcome = "stopped";
      failed.detail = result.reason;
    }
    if (steps.length > 1)
      result.reason = `Step ${result.verifiedSteps + 1} of ${steps.length}: ${result.reason}`;
    return result;
  } finally {
    unwatch();
    if (tab) {
      await ask(tab, "finished").catch(() => {});
      await ask(tab, "unguard").catch(() => {});
      await chrome.debugger.detach({ tabId: tab }).catch(() => {});
    }
  }
}
