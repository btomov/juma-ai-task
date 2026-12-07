import {
  describe,
  type Check,
  type Click,
  type Landmark,
  type Observation,
  type Recording,
  type Result,
} from "../shared";

export const delay = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));
export const ask = (tabId: number, type: string, fields = {}) =>
  chrome.tabs.sendMessage(tabId, { type, ...fields });
export const inject = (tabId: number) =>
  chrome.scripting.executeScript({ target: { tabId }, files: ["page.js"] });
function occurrences(obs: Observation, item: Landmark) {
  return obs.landmarks.filter(
    (x) => x.role === item.role && x.identity === item.identity,
  ).length;
}
export async function infer(tabId: number, click: Click): Promise<Check> {
  const after: Observation = await ask(tabId, "snapshot");
  const { state } = await ask(tabId, "probe", { target: click.target });
  if (
    state &&
    click.initial &&
    state.property === click.initial.property &&
    state.value !== click.initial.value
  )
    return { kind: "state", state };
  if (
    after.origin !== click.before.origin ||
    after.pathDigest !== click.before.pathDigest
  )
    throw Error(
      "Navigation needs a destination check. Record a same-page click for this milestone.",
    );
  const added = after.landmarks.filter(
    (x) => !occurrences(click.before, x) && occurrences(after, x) === 1,
  );
  if (added.length === 1) return { kind: "appearance", landmark: added[0] };
  throw Error("Could not identify one visible result of this click.");
}

export async function replay(
  record: Recording,
  signal: AbortSignal,
  onTab: (id: number) => void,
): Promise<Result> {
  const result: Result = {
    runId: crypto.randomUUID(),
    outcome: "stopped",
    verifiedSteps: 0,
    reason: "",
  };
  let tabId: number | undefined;
  let attached = false;
  const inflight = new Set<string>();
  let lastTraffic = Date.now();
  const network = (
    src: chrome.debugger.Debuggee,
    method: string,
    params?: object,
  ) => {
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
    await chrome.tabs.update(tab, { url: record.start });
    const deadline = Date.now() + 15000;
    while (true) {
      signal.throwIfAborted();
      const info = await chrome.tabs.get(tab);
      if (info.status === "complete" && info.url !== "about:blank") break;
      if (Date.now() > deadline) throw Error("Starting page timed out.");
      await delay(100);
    }
    await inject(tab);
    await ask(tab, "progress", { name: record.name });
    const start: Observation = await ask(tab, "snapshot");
    if (
      start.origin !== record.click.before.origin ||
      start.pathDigest !== record.click.before.pathDigest
    )
      throw Error("The recorded starting page did not open.");
    const settleUntil = Date.now() + 1800;
    while (Date.now() < settleUntil) {
      signal.throwIfAborted();
      if (
        !inflight.size &&
        Date.now() - lastTraffic > 180 &&
        (await ask(tab, "quiet")) > 180
      )
        break;
      await delay(80);
    }
    const { target } = record.click;
    const probe = () => ask(tab, "probe", { target, point: true });
    const initial = await probe();
    if (initial.count !== 1)
      throw Error(
        initial.count
          ? "Ambiguous target: multiple controls match."
          : "Target control was not found.",
      );
    if (
      record.check.kind === "state" &&
      initial.state?.value === record.check.state.value &&
      initial.state?.property === record.check.state.property
    ) {
      return {
        ...result,
        outcome: "passed",
        verifiedSteps: 1,
        reason: "Recorded control state already satisfied.",
      };
    }
    if (!initial.point) throw Error("Target is disabled or covered.");
    await command("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...initial.point,
    });
    await delay(120);
    const ready = await probe();
    if (
      !ready.point ||
      ready.point.x !== initial.point.x ||
      ready.point.y !== initial.point.y
    )
      throw Error("Target moved before the click.");
    if (
      record.check.kind === "appearance" &&
      occurrences(await ask(tab, "snapshot"), record.check.landmark)
    )
      throw Error("The expected result was already visible before the click.");
    if (!(await ask(tab, "guard", { target })))
      throw Error("Target changed before the click.");
    signal.throwIfAborted();
    const mouse = { ...ready.point, button: "left", clickCount: 1 };
    await command("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...mouse,
    });
    await command("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      ...mouse,
    });
    if ((await ask(tab, "unguard")) !== "landed")
      throw Error("The click did not reach the recorded target.");
    const end = Date.now() + 10000;
    do {
      signal.throwIfAborted();
      const check = record.check;
      let passed = false;
      if (check.kind === "appearance")
        passed = occurrences(await ask(tab, "snapshot"), check.landmark) === 1;
      if (check.kind === "state") {
        const { state } = await ask(tab, "probe", { target });
        passed =
          state?.property === check.state.property &&
          state.value === check.state.value;
      }
      if (passed)
        return {
          ...result,
          outcome: "passed",
          verifiedSteps: 1,
          reason: describe(check),
        };
      await delay(125);
    } while (Date.now() < end);
    const expected =
      record.check.kind === "appearance"
        ? (record.check.landmark.label || record.check.landmark.role) +
          " did not appear"
        : "the recorded state was not observed";
    throw Error(
      "The click reached " +
        (target.label || target.role) +
        ", but " +
        expected +
        " within 10 seconds.",
    );
  } catch (error) {
    result.reason = signal.aborted
      ? "Stopped by request."
      : error instanceof Error
        ? error.message
        : "The run was interrupted.";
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
