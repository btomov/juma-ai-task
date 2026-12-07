import {
  isTask,
  manualStepDelay,
  type Draft,
  type KnownInput,
  type Message,
  type Step,
  type Task,
  type Values,
} from "../shared";
import { startBridge } from "./bridge";
import { inferStep } from "./checks";
import { sensitiveValue } from "./evidence";
import { ask, inject, replay } from "./runner";
import { startUrl, toTask } from "./save";

const local = chrome.storage.local;
const session = chrome.storage.session;
const library = async (): Promise<Task[]> =>
  (((await local.get("recordings")).recordings ?? []) as unknown[]).filter(
    isTask,
  );
const draft = async (): Promise<Draft | undefined> =>
  (await session.get("draft")).draft as Draft | undefined;
let active: AbortController | undefined;
let runTab: number | undefined;

async function execute(id: string, values: Values = {}, stepDelayMs = 0) {
  if (active) throw Error("Another run is active.");
  const controller = new AbortController();
  active = controller;
  try {
    if (await draft()) throw Error("Finish the current recording first.");
    const task = (await library()).find((r) => r.id === id);
    if (!task) throw Error("Recording no longer exists.");
    const missing = task.steps.some(
      (step, i) =>
        step.action === "fill" &&
        (typeof values[i] !== "string" || sensitiveValue(values[i])),
    );
    if (missing) throw Error("Supply a non-sensitive value for each input.");
    await session.set({ running: task.name });
    const onTab = (tab: number) => (runTab = tab);
    const result = await replay(
      task,
      controller.signal,
      onTab,
      values,
      stepDelayMs,
    );
    await local.set({ lastRun: result, ["run_" + result.runId]: result });
    return result;
  } finally {
    runTab = undefined;
    active = undefined;
    await session.remove("running");
  }
}

const publish = startBridge({
  // Tasks that take text inputs run from the panel until parameterized
  // tools land.
  tools: async () =>
    (await library())
      .filter((r) => !r.steps.some((s) => s.action === "fill"))
      .map(({ id, name }) => ({ id, name })),
  run: (id) => execute(id),
  cancel: () => active?.abort(),
});
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// Registered at document_start while recording, so clicks made right after a
// navigation are not lost while the script is injected.
const RECORDER = "recorder";
async function startRecorderScript() {
  await stopRecorderScript();
  await chrome.scripting.registerContentScripts([
    {
      id: RECORDER,
      js: ["page.js"],
      matches: ["http://*/*", "https://*/*"],
      runAt: "document_start",
      persistAcrossSessions: false,
    },
  ]);
}
const stopRecorderScript = () =>
  chrome.scripting
    .unregisterContentScripts({ ids: [RECORDER] })
    .catch(() => {});

const knownInputs = (d: Draft): KnownInput[] =>
  d.steps.flatMap((s) =>
    s.action === "fill" && s.input
      ? [
          {
            digest: s.input.echo ?? "",
            words: s.input.words ?? 0,
            label: s.target.label || "input",
            hidden: !d.share,
          },
        ]
      : [],
  );
const recording = (d: Draft | undefined, tabId?: number): d is Draft =>
  !!d && d.tabId === tabId && !d.reviewed && !d.issue;
const arm = (d: Draft) =>
  ask(d.tabId, "arm", { share: d.share, inputs: knownInputs(d) });

chrome.webNavigation.onCommitted.addListener(async (event) => {
  if (event.frameId === 0 && recording(await draft(), event.tabId))
    await inject(event.tabId).catch(() => {});
});

let writes = Promise.resolve();
function enqueue(fn: () => Promise<void>) {
  const job = writes.then(fn);
  writes = job.catch(() => {});
  return job;
}

function addStep(d: Draft, msg: Message) {
  const step: Step = msg.step;
  if (!step.target.name && !step.target.id && !step.target.testId) {
    d.issue = "This control has no name or stable attribute to find it again.";
    return;
  }
  // The page replaced the field mid-typing; the new capture supersedes it.
  if (msg.replacesPrevious && d.steps.at(-1)?.action === "fill") d.steps.pop();
  const last = d.steps.at(-1);
  if (last) {
    const { before, target } = step;
    last.check = inferStep(d.steps, before, msg.previousState, target);
  }
  d.steps.push(step);
}

async function fromPage(msg: Message, tab: chrome.tabs.Tab) {
  if (msg.type === "stopRun" && tab.id === runTab) return active?.abort();
  if (msg.type === "documentReady") {
    const current = await draft();
    if (recording(current, tab.id)) await arm(current);
    return;
  }
  return enqueue(async () => {
    const current = await draft();
    if (!recording(current, tab.id)) return;
    if (msg.type === "unsupported")
      current.issue = msg.reason || "Unsupported interaction.";
    if (msg.type === "captured") addStep(current, msg);
    await session.set({ draft: current });
  });
}

async function fromPanel(msg: Message) {
  switch (msg.type) {
    case "record": {
      if (active || (await draft()))
        throw Error("Another operation is active.");
      const tab = await chrome.tabs.get(msg.tabId);
      const fresh: Draft = {
        tabId: msg.tabId,
        start: startUrl(tab.url!),
        steps: [],
        share: !!msg.share,
      };
      await startRecorderScript();
      await inject(msg.tabId);
      await session.set({ draft: fresh });
      try {
        await arm(fresh);
      } catch (e) {
        await session.remove("draft");
        await stopRecorderScript();
        throw e;
      }
      return;
    }
    case "review": {
      const current = await draft();
      if (!current) throw Error("No active recording.");
      await ask(current.tabId, "flush");
      return enqueue(async () => {
        const d = (await draft())!;
        if (d.issue) throw Error(d.issue);
        const last = d.steps.at(-1);
        if (!last) {
          await arm(d);
          throw Error("Perform an action first.");
        }
        const after = await ask(d.tabId, "snapshot");
        const probe = await ask(d.tabId, "probe", { target: last.target });
        last.check = inferStep(d.steps, after, probe.state);
        d.reviewed = true;
        await session.set({ draft: d });
        await stopRecorderScript();
      });
    }
    case "save": {
      const current = await draft();
      const unchecked = current?.steps.some((s) => !s.check);
      if (!current?.reviewed || current.issue || unchecked)
        throw Error("Review the verification check first.");
      const name = String(msg.name).trim().slice(0, 60);
      if (!name) throw Error("Name the recording.");
      const recordings = await library();
      recordings.push(toTask(current, name, msg.withheld ?? []));
      await local.set({ recordings });
      await session.remove("draft");
      return publish();
    }
    case "discard": {
      const d = await draft();
      if (d) await ask(d.tabId, "disarm").catch(() => {});
      await session.remove("draft");
      return stopRecorderScript();
    }
    case "delete": {
      const recordings = (await library()).filter((r) => r.id !== msg.id);
      await local.set({ recordings });
      return publish();
    }
    case "run": {
      const { stepDelayMs } = await local.get("stepDelayMs");
      return execute(msg.id, msg.values, manualStepDelay(stepDelayMs));
    }
    case "stop":
      active?.abort();
      return;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const panel = sender.url?.startsWith(chrome.runtime.getURL(""));
  const handled = panel
    ? fromPanel(msg)
    : sender.tab
      ? fromPage(msg, sender.tab)
      : Promise.reject(Error("Unknown sender."));
  handled.then(
    (value) => reply({ value }),
    (error) => reply({ error: error.message }),
  );
  return true;
});
